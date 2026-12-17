import { useSyncExternalStore } from "react";

export type ShortcutBinding = {
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
};

type Action = {
  id: string;
  label: string;
  detail: string;
  binding: string;
};

// Keep this list ordered by dispatch priority. A contextual command such as
// nudging selected keys is more specific than plain frame stepping, but their
// default combinations differ, so order only matters for malformed storage.
const ACTIONS = [
  {
    id: "undo",
    label: "Undo",
    detail: "Step back through the shared edit history",
    binding: "Mod+Z",
  },
  {
    id: "redo",
    label: "Redo",
    detail: "Step forward through the shared edit history",
    binding: "Mod+Shift+Z",
  },
  {
    id: "playPause",
    label: "Play or pause",
    detail: "Toggle playback of the active clip",
    binding: "Space",
  },
  {
    id: "frameBack",
    label: "Previous frame",
    detail: "Step the playhead one frame back",
    binding: "ArrowLeft",
  },
  {
    id: "frameForward",
    label: "Next frame",
    detail: "Step the playhead one frame forward",
    binding: "ArrowRight",
  },
  {
    id: "copyKeys",
    label: "Copy keys",
    detail: "Copy the selected channel keys",
    binding: "Mod+C",
  },
  {
    id: "pasteKeys",
    label: "Paste keys",
    detail: "Paste copied keys at the playhead",
    binding: "Mod+V",
  },
  {
    id: "deleteKeys",
    label: "Delete keys",
    detail: "Remove the selected channel keys",
    binding: "Delete",
  },
  {
    id: "nudgeKeysBack",
    label: "Nudge keys left",
    detail: "Move selected keys one frame earlier",
    binding: "Shift+ArrowLeft",
  },
  {
    id: "nudgeKeysForward",
    label: "Nudge keys right",
    detail: "Move selected keys one frame later",
    binding: "Shift+ArrowRight",
  },
  {
    id: "help",
    label: "Open help",
    detail: "Open the Animator Help guide",
    binding: "F1",
  },
] as const satisfies readonly Action[];

export type ShortcutId = (typeof ACTIONS)[number]["id"];
export type ShortcutAction = (typeof ACTIONS)[number];

export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = ACTIONS;
export const SHORTCUT_STORAGE_KEY = "avengine.animator.shortcuts.v1";

const namedKeys: Record<string, string> = {
  " ": "Space",
  space: "Space",
  spacebar: "Space",
  esc: "Escape",
  escape: "Escape",
  left: "ArrowLeft",
  right: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  delete: "Delete",
  del: "Delete",
  backspace: "Backspace",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
};

const displayKeys: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Space: "Space",
  Escape: "Escape",
};

function normalizeKeyName(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const named = namedKeys[trimmed.toLowerCase()];
  if (named) return named;
  if (/^f(?:[1-9]|1[0-2])$/i.test(trimmed)) return trimmed.toUpperCase();
  if (trimmed.length === 1) return trimmed.toLowerCase();
  return null;
}

export function keyFromEvent(event: KeyboardEvent): string | null {
  if (event.key === " " || event.key === "Spacebar") return "Space";
  return normalizeKeyName(event.key);
}

export function parseBinding(text: string): ShortcutBinding | null {
  const parts = text.split("+").map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return null;
  const binding: ShortcutBinding = { mod: false, alt: false, shift: false, key: "" };
  for (const part of parts) {
    const token = part.toLowerCase();
    if (token === "mod" || token === "ctrl" || token === "cmd" || token === "meta") {
      binding.mod = true;
      continue;
    }
    if (token === "alt" || token === "option") {
      binding.alt = true;
      continue;
    }
    if (token === "shift") {
      binding.shift = true;
      continue;
    }
    if (binding.key) return null;
    const key = normalizeKeyName(part);
    if (!key) return null;
    binding.key = key;
  }
  return binding.key ? binding : null;
}

export function bindingFromEvent(event: KeyboardEvent): ShortcutBinding | null {
  const key = keyFromEvent(event);
  if (!key) return null;
  return {
    mod: event.ctrlKey || event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey,
    key,
  };
}

export function encodeBinding(binding: ShortcutBinding): string {
  const parts: string[] = [];
  if (binding.mod) parts.push("Mod");
  if (binding.alt) parts.push("Alt");
  if (binding.shift) parts.push("Shift");
  parts.push(binding.key);
  return parts.join("+");
}

function canonical(binding: ShortcutBinding): string {
  // Delete keeps accepting Backspace for compatibility, so both conflict.
  const key = binding.key === "Backspace" ? "Delete" : binding.key;
  return encodeBinding({ ...binding, key });
}

function platformMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

export function formatBinding(binding: ShortcutBinding): string {
  const mac = platformMac();
  const parts: string[] = [];
  if (binding.mod) parts.push(mac ? "Cmd" : "Ctrl");
  if (binding.alt) parts.push(mac ? "Option" : "Alt");
  if (binding.shift) parts.push(mac ? "Shift" : "Shift");
  parts.push(displayKeys[binding.key] ?? (binding.key.length === 1 ? binding.key.toUpperCase() : binding.key));
  return parts.join(" + ");
}

function defaultBindings(): Record<ShortcutId, ShortcutBinding> {
  const result = {} as Record<ShortcutId, ShortcutBinding>;
  for (const action of ACTIONS) result[action.id] = parseBinding(action.binding)!;
  return result;
}

export function defaultBinding(id: ShortcutId): ShortcutBinding {
  return defaultBindings()[id];
}

export function matchBinding(binding: ShortcutBinding, event: KeyboardEvent): boolean {
  if (event.altKey !== binding.alt || event.shiftKey !== binding.shift) return false;
  if ((event.ctrlKey || event.metaKey) !== binding.mod) return false;
  const key = keyFromEvent(event);
  if (!key) return false;
  if (binding.key === "Delete" && key === "Backspace") return true;
  return key === binding.key;
}

export type ShortcutConflict = {
  ids: ShortcutId[];
  binding: ShortcutBinding;
};

export function shortcutConflicts(
  bindings: Record<ShortcutId, ShortcutBinding>,
): ShortcutConflict[] {
  const grouped = new Map<string, ShortcutId[]>();
  for (const action of ACTIONS) {
    const key = canonical(bindings[action.id]);
    const list = grouped.get(key);
    if (list) list.push(action.id);
    else grouped.set(key, [action.id]);
  }
  const result: ShortcutConflict[] = [];
  for (const [key, ids] of grouped) {
    if (ids.length > 1) result.push({ ids, binding: parseBinding(key)! });
  }
  return result;
}

let ignoredStoredConflicts: ShortcutId[] = [];

/** Browser storage, or `null` when the page has none (private mode, tests). */
function browserStorage(): Storage | null {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    return storage && typeof storage.getItem === "function" ? storage : null;
  } catch {
    // Accessing `localStorage` throws when storage is blocked by policy.
    return null;
  }
}

function loadBindings(): Record<ShortcutId, ShortcutBinding> {
  const defaults = defaultBindings();
  const storage = browserStorage();
  if (!storage) return defaults;
  let stored: unknown;
  try {
    const raw = storage.getItem(SHORTCUT_STORAGE_KEY);
    if (!raw) return defaults;
    stored = JSON.parse(raw);
  } catch {
    return defaults;
  }
  if (!stored || typeof stored !== "object") return defaults;
  const source =
    "bindings" in stored && stored.bindings && typeof stored.bindings === "object"
      ? (stored.bindings as Record<string, unknown>)
      : (stored as Record<string, unknown>);
  const result = {} as Record<ShortcutId, ShortcutBinding>;
  const used = new Set<string>();
  ignoredStoredConflicts = [];
  for (const action of ACTIONS) {
    const raw = source[action.id];
    const binding = typeof raw === "string" ? parseBinding(raw) : null;
    if (!binding || binding.key === "Escape" || used.has(canonical(binding))) {
      if (binding) ignoredStoredConflicts.push(action.id);
      continue;
    }
    result[action.id] = binding;
    used.add(canonical(binding));
  }
  for (const action of ACTIONS) {
    if (result[action.id]) continue;
    const binding = defaults[action.id];
    result[action.id] = binding;
    used.add(canonical(binding));
  }
  return result;
}

let bindings = loadBindings();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function persist() {
  const storage = browserStorage();
  if (!storage) return;
  try {
    const encoded: Record<string, string> = {};
    for (const action of ACTIONS) encoded[action.id] = encodeBinding(bindings[action.id]);
    storage.setItem(
      SHORTCUT_STORAGE_KEY,
      JSON.stringify({ version: 1, bindings: encoded }),
    );
  } catch {
    // A private window can refuse storage. Keep the in-memory binding.
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function shortcutBindings(): Record<ShortcutId, ShortcutBinding> {
  return bindings;
}

export function useShortcutBindings(): Record<ShortcutId, ShortcutBinding> {
  return useSyncExternalStore(subscribe, shortcutBindings, shortcutBindings);
}

export function ignoredShortcutConflicts(): readonly ShortcutId[] {
  return ignoredStoredConflicts;
}

export function shortcutLabel(id: ShortcutId): string {
  return ACTIONS.find((action) => action.id === id)?.label ?? id;
}

export function resolveShortcut(event: KeyboardEvent): ShortcutId | undefined {
  for (const action of ACTIONS) {
    if (matchBinding(bindings[action.id], event)) return action.id;
  }
  return undefined;
}

export type AssignResult =
  | { ok: true }
  | { ok: false; conflict: ShortcutId }
  | { ok: false; reserved: string };

export function assignShortcut(id: ShortcutId, binding: ShortcutBinding): AssignResult {
  if (binding.key === "Escape")
    return { ok: false, reserved: "Escape closes dialogs and cancels a drag." };
  const key = canonical(binding);
  for (const action of ACTIONS) {
    if (action.id !== id && canonical(bindings[action.id]) === key)
      return { ok: false, conflict: action.id };
  }
  bindings = { ...bindings, [id]: binding };
  persist();
  notify();
  return { ok: true };
}

export function resetShortcut(id: ShortcutId) {
  bindings = { ...bindings, [id]: defaultBinding(id) };
  persist();
  notify();
}

export function resetAllShortcuts() {
  bindings = defaultBindings();
  ignoredStoredConflicts = [];
  persist();
  notify();
}
