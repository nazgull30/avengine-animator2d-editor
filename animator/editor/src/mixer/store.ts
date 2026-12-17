// Persisted editor-side animation layer stack.
//
// The runtime already mixes an ordered list of clip layers
// (`MixLayer`/`MixRequest` in `session/commands` and the Rust runtime's
// `mix.rs`), but the editor used to keep a single second clip in React state and
// threw it away when Preview closed or another project opened. This module owns
// the durable shape instead: order, weight, mask, offset and visibility per
// layer, validated on the way back in so a stale browser entry can never break
// the editor.
//
// Storage is the editor's own `localStorage`, keyed by the opened project's file
// name. Nothing here writes to the document, the history or the project file,
// matching the documented rule that the mixer is preview-only project data.
//
// Compatibility:
// - The previous editor kept `{ second, mode, weight, offset, mask }` in memory.
//   `migrateMix` accepts that shape as one layer, so a browser entry written by
//   an older build still opens the same mix.
// - Unknown clips and masks are pruned against the opened document instead of
//   failing, so a layer whose clip or mask was deleted (or a stack saved with
//   another project file name) opens with the remaining valid layers.
// - Unreadable, non-object and partially invalid entries fall back to the empty
//   stack, never to an exception.

import type { MixLayerMode } from "../session/commands";

/** One ordered mixed layer, expressed the way the Mixer panel edits it. */
export type MixLayerState = {
  /** Clip id sampled by this layer. */
  clip: string;
  /** `crossfade` joins the primary clip and this clip on both sides. */
  mode: MixLayerMode | "crossfade";
  /** Contribution weight in the inclusive range `0..=1`. */
  weight: number;
  /** Seconds added to the primary clip's time for this layer. */
  offset: number;
  /** Optional existing mask id, or `""` for no mask. */
  mask: string;
  /** Visibility: a hidden layer is inert but keeps its authored weight. */
  enabled: boolean;
};

/** The persisted mixer state for one project. */
export type MixState = { layers: MixLayerState[] };

/** The storage surface a mix needs; `localStorage` satisfies it. */
export type MixStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** Key prefix; the project file name follows it. */
export const MIX_STORAGE_PREFIX = "avengine.animator.mix.";

/** Payload version written by this build. */
export const MIX_STORAGE_VERSION = 2;

/** No mixed layers: the primary clip plays alone. */
export const emptyMix: MixState = { layers: [] };

const MODES: readonly MixLayerState["mode"][] = ["crossfade", "override", "additive"];

/** Storage key for one opened project. */
export function mixStorageKey(filename: string): string {
  return MIX_STORAGE_PREFIX + filename;
}

/** Browser storage, or `null` when the page has none (private mode, tests). */
export function browserMixStorage(): MixStorage | null {
  try {
    const storage = (globalThis as { localStorage?: MixStorage }).localStorage;
    return storage && typeof storage.getItem === "function" ? storage : null;
  } catch {
    // Accessing `localStorage` throws when storage is blocked by policy.
    return null;
  }
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clipped(value: unknown): number {
  return Math.min(1, Math.max(0, finite(value, 1)));
}

function modeOf(value: unknown): MixLayerState["mode"] {
  return MODES.includes(value as MixLayerState["mode"])
    ? (value as MixLayerState["mode"])
    : "override";
}

function layerOf(raw: unknown): MixLayerState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const clip = typeof source.clip === "string" ? source.clip.trim() : "";
  if (!clip) return null;
  return {
    clip,
    mode: modeOf(source.mode),
    weight: clipped(source.weight),
    offset: finite(source.offset, 0),
    mask: typeof source.mask === "string" ? source.mask : "",
    enabled: source.enabled === undefined ? true : source.enabled === true,
  };
}

/** Decode a stored or in-memory payload into the current stack shape. */
export function migrateMix(raw: unknown): MixState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyMix;
  const source = raw as Record<string, unknown>;
  const layers = Array.isArray(source.layers) ? source.layers : [];
  const decoded: MixLayerState[] = [];
  for (const entry of layers) {
    const layer = layerOf(entry);
    if (layer) decoded.push(layer);
  }
  if (decoded.length === 0 && source.layers === undefined && typeof source.second === "string") {
    // A stack saved by the single-second-clip editor.
    const legacy = layerOf({ ...source, clip: source.second });
    if (legacy) decoded.push(legacy);
  }
  return decoded.length === 0 ? emptyMix : { layers: decoded };
}

/**
 * Drop layers whose clip no longer exists and masks that do not resolve, so a
 * stack saved before an edit (or with another project) never sends an unknown
 * id to the runtime. Returns the input object when nothing changes.
 */
export function pruneMix(
  mix: MixState,
  document: {
    clips: readonly { id: string }[];
    masks: readonly { id: string }[];
  },
): MixState {
  const clips = new Set(document.clips.map((clip) => clip.id));
  const masks = new Set(document.masks.map((mask) => mask.id));
  let changed = false;
  const layers: MixLayerState[] = [];
  for (const layer of mix.layers) {
    if (!clips.has(layer.clip)) {
      changed = true;
      continue;
    }
    if (layer.mask && !masks.has(layer.mask)) {
      changed = true;
      layers.push({ ...layer, mask: "" });
      continue;
    }
    layers.push(layer);
  }
  return changed ? { layers } : mix;
}

/** Decode stored text for a known document, or the empty stack. */
export function decodeMix(
  text: string | null,
  document: {
    clips: readonly { id: string }[];
    masks: readonly { id: string }[];
  },
): MixState {
  if (!text) return emptyMix;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return emptyMix;
  }
  return pruneMix(migrateMix(raw), document);
}

/** Read one project's persisted stack. Never throws. */
export function loadMix(
  storage: MixStorage | null,
  filename: string,
  document: {
    clips: readonly { id: string }[];
    masks: readonly { id: string }[];
  },
): MixState {
  if (!storage) return emptyMix;
  try {
    return decodeMix(storage.getItem(mixStorageKey(filename)), document);
  } catch {
    return emptyMix;
  }
}

/**
 * Write one project's stack. A quota failure is ignored: the mixer keeps
 * working for this session and simply does not survive the next open.
 */
export function saveMix(
  storage: MixStorage | null,
  filename: string,
  mix: MixState,
): void {
  if (!storage) return;
  try {
    storage.setItem(
      mixStorageKey(filename),
      JSON.stringify({ version: MIX_STORAGE_VERSION, layers: mix.layers }),
    );
  } catch {
    // Storage full or blocked: persistence is best effort, editing continues.
  }
}
