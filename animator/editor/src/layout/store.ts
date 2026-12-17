// Persisted editor panel layout.
//
// The editor kept the hierarchy width, inspector width and timeline height in
// React state only, so every reload restored the defaults and a hidden panel
// had no way back. This module owns the durable shape: the three panel sizes
// and which panels are hidden, validated against the current viewport on the
// way back in. Nothing here enters the document, its history or a download.
//
// Compatibility and recovery:
// - A missing, unreadable or non-object entry falls back to the defaults.
// - Unknown panel ids are dropped, so a stale entry can never hide a panel this
//   build does not render.
// - Sizes are clamped to their drag bounds and to the space the current window
//   leaves for the stage, so a layout saved on a large monitor stays usable in
//   a smaller window instead of pushing the stage out of view.
// - Storage is best effort: a quota failure keeps the session working and only
//   the next reload falls back to the defaults.

/** A resizable panel with its own placement. */
export type PanelId = "hierarchy" | "inspector" | "timeline";

/** The window size a stored layout is recovered against. */
export type Viewport = { width: number; height: number };

/** Durable panel placement for the editor. */
export type LayoutState = {
  /** Hierarchy width in CSS pixels. */
  left: number;
  /** Inspector width in CSS pixels. */
  right: number;
  /** Timeline height in CSS pixels. */
  bottom: number;
  /** Panels the user hid, in a stable order. */
  hidden: PanelId[];
};

/** The storage surface a layout needs; `localStorage` satisfies it. */
export type LayoutStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** One browser-wide key: the layout is not project data. */
export const LAYOUT_STORAGE_KEY = "avengine.animator.layout";

/** Payload version written by this build. */
export const LAYOUT_STORAGE_VERSION = 1;

/** Drag bounds, matching the dividers in `main.tsx`. */
export const LAYOUT_LIMITS = {
  left: [204, 360],
  right: [230, 370],
  bottom: [154, Number.POSITIVE_INFINITY],
} as const;

/** Space kept for the stage and its two dividers in a narrow window. */
const STAGE_MIN_WIDTH = 324;

/** Space kept for the stage above the timeline, header included. */
const STAGE_MIN_HEIGHT = 254;

/** Panels in the order the menu lists them. */
export const PANELS: readonly PanelId[] = ["hierarchy", "inspector", "timeline"];

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Default placement for the given window. */
export function defaultLayout(viewport: Viewport): LayoutState {
  return clampLayout(
    {
      left: 249,
      right: 267,
      bottom: Math.round(Math.max(0, viewport.height) * 0.3),
      hidden: [],
    },
    viewport,
  );
}

/** Drop duplicates and unknown ids, keeping the documented order. */
export function normalizeHidden(raw: unknown): PanelId[] {
  if (!Array.isArray(raw)) return [];
  const wanted = new Set<PanelId>();
  for (const value of raw) {
    if (PANELS.includes(value as PanelId)) wanted.add(value as PanelId);
  }
  return PANELS.filter((panel) => wanted.has(panel));
}

/**
 * Clamp a layout to the drag bounds and to what the window can spare. On a
 * narrow window the side panels shrink before the stage does; on a short one
 * the timeline does. The result is always safe to apply.
 */
export function clampLayout(layout: LayoutState, viewport: Viewport): LayoutState {
  const width = Math.max(0, viewport.width);
  const height = Math.max(0, viewport.height);
  const leftMin = LAYOUT_LIMITS.left[0];
  const leftMax = Math.min(
    LAYOUT_LIMITS.left[1],
    width - LAYOUT_LIMITS.right[0] - STAGE_MIN_WIDTH,
  );
  const left = clamp(layout.left, leftMin, Math.max(leftMin, leftMax));
  const rightMax = Math.min(
    LAYOUT_LIMITS.right[1],
    width - left - STAGE_MIN_WIDTH,
  );
  const right = clamp(layout.right, LAYOUT_LIMITS.right[0], Math.max(LAYOUT_LIMITS.right[0], rightMax));
  const bottomMax = Math.max(
    LAYOUT_LIMITS.bottom[0],
    Math.min(height * 0.55, height - STAGE_MIN_HEIGHT),
  );
  const bottom = clamp(layout.bottom, LAYOUT_LIMITS.bottom[0], bottomMax);
  return { left, right, bottom, hidden: normalizeHidden(layout.hidden) };
}

/** Decode stored text for this viewport, or the defaults. */
export function decodeLayout(text: string | null, viewport: Viewport): LayoutState {
  if (!text) return defaultLayout(viewport);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return defaultLayout(viewport);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaultLayout(viewport);
  }
  const source = raw as Record<string, unknown>;
  const base = defaultLayout(viewport);
  // A payload written by this build or an older one with fewer fields keeps
  // whatever it does carry; each missing or unusable size keeps its default.
  return clampLayout(
    {
      left: finite(source.left, base.left),
      right: finite(source.right, base.right),
      bottom: finite(source.bottom, base.bottom),
      hidden: normalizeHidden(source.hidden),
    },
    viewport,
  );
}

/** Encode a layout for storage. */
export function encodeLayout(layout: LayoutState): string {
  return JSON.stringify({
    version: LAYOUT_STORAGE_VERSION,
    left: layout.left,
    right: layout.right,
    bottom: layout.bottom,
    hidden: normalizeHidden(layout.hidden),
  });
}

/** Browser storage, or `null` when the page has none (private mode, tests). */
export function browserLayoutStorage(): LayoutStorage | null {
  try {
    const storage = (globalThis as { localStorage?: LayoutStorage })
      .localStorage;
    return storage && typeof storage.getItem === "function" ? storage : null;
  } catch {
    // Accessing `localStorage` throws when storage is blocked by policy.
    return null;
  }
}

/** Read the persisted layout. Never throws. */
export function loadLayout(
  storage: LayoutStorage | null,
  viewport: Viewport,
): LayoutState {
  if (!storage) return defaultLayout(viewport);
  try {
    return decodeLayout(storage.getItem(LAYOUT_STORAGE_KEY), viewport);
  } catch {
    return defaultLayout(viewport);
  }
}

/** Write the layout; a quota failure only loses it for the next reload. */
export function saveLayout(
  storage: LayoutStorage | null,
  layout: LayoutState,
): void {
  if (!storage) return;
  try {
    storage.setItem(LAYOUT_STORAGE_KEY, encodeLayout(layout));
  } catch {
    // Storage full or blocked: persistence is best effort, editing continues.
  }
}
