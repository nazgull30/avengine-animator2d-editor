// Named export profiles that outlive a dialog and a page reload.
//
// Export Video used to start from the same defaults on every open, so a sheet
// grid tuned for a project had to be retyped each time. This module owns the
// durable shape: named settings for format, preset, background, repeats, the
// file limit and the sprite sheet grid.
//
// Scope and compatibility:
// - Storage is one browser-wide `localStorage` entry, never project data. A
//   profile carries no clip or skin id, so the same profile applies to any
//   project and the stored selection of clips stays a per-project choice.
// - A missing, unreadable, foreign or older entry falls back to the defaults
//   and only that profile list is lost; the editor keeps working.
// - Numbers are clamped to the ranges the dialog accepts, unknown ids behind a
//   future format are reduced to the documented defaults and a profile with no
//   usable name is dropped.
// - Storage is best effort: a quota or private-window failure keeps the
//   in-memory list and only the next reload falls back to the defaults, and a
//   page that blocks `localStorage` access outright still opens the dialog on
//   the defaults instead of failing while the store initializes.

import { useSyncExternalStore } from "react";
import {
  MAX_REPEATS,
  MIN_REPEATS,
  PRESETS,
  type VideoPreset,
} from "./render/plan";
import { MAX_CELL, MAX_PADDING, MAX_SHEET_CELLS, MIN_CELL } from "./sheet/plan";

/**
 * Formats a profile can record, in dialog order. A build that adds a format
 * (AVIF, for example) extends this list and the radio group together; a stored
 * profile naming a format this build does not know keeps its other settings and
 * falls back to `DEFAULT_EXPORT_SETTINGS.format`.
 */
export const EXPORT_FORMATS = ["mp4", "webm", "gif", "webp", "png", "sheet"] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Browser-wide key: profiles are editor preferences, not project data. */
export const EXPORT_PROFILES_STORAGE_KEY = "avengine.animator.exportProfiles";

/** Payload version written by this build. */
export const EXPORT_PROFILES_STORAGE_VERSION = 1;

/** Upper bound on stored profiles, so one entry cannot grow without limit. */
export const MAX_EXPORT_PROFILES = 20;

/** Longest accepted profile name after trimming. */
export const MAX_PROFILE_NAME = 40;

/** File limit bounds in KB, matching the dialog's 1 KB = 1,000 bytes field. */
export const MIN_LIMIT_KB = 0.001;
export const MAX_LIMIT_KB = 67_108.864;

/** Sprite sheet grid of a profile, in the units the dialog shows. */
export type SheetDefaults = {
  cellWidth: number;
  cellHeight: number;
  /** Gutter between cells and around the sheet, in pixels. */
  padding: number;
  /** Fixed columns, or `null` for the near-square auto grid. */
  columns: number | null;
};

/** Portable part of an export profile; deliberately no clip or skin id. */
export type ExportProfileSettings = {
  format: ExportFormat;
  preset: VideoPreset;
  /** `#rrggbb` fill behind an opaque export. */
  background: string;
  /** Keep the alpha channel; MP4 ignores it, exactly like the dialog. */
  alpha: boolean;
  repeats: number;
  /** File limit in KB, or `null` for the 64 MiB ceiling. */
  limitKb: number | null;
  sheet: SheetDefaults;
};

export type ExportProfile = ExportProfileSettings & { name: string };

/** One loaded profile list and the profile last applied. */
export type ExportProfilesState = {
  profiles: ExportProfile[];
  selected: string | null;
};

/** Sheet grid the preset offers until the user edits a cell field. */
export function defaultSheetDefaults(preset: VideoPreset): SheetDefaults {
  const { size } = PRESETS[preset];
  return { cellWidth: size, cellHeight: size, padding: 0, columns: null };
}

/** Documented starting point of a fresh dialog, and of **Defaults**. */
export const DEFAULT_EXPORT_SETTINGS: ExportProfileSettings = {
  format: "mp4",
  preset: "compact",
  background: "#20242c",
  alpha: false,
  repeats: 1,
  limitKb: 300,
  sheet: defaultSheetDefaults("compact"),
};

const COLOR = /^#[0-9a-fA-F]{6}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function range(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback;
}

function preset(value: unknown): VideoPreset {
  return typeof value === "string" && value in PRESETS
    ? (value as VideoPreset)
    : DEFAULT_EXPORT_SETTINGS.preset;
}

function format(value: unknown): ExportFormat {
  return typeof value === "string" &&
    (EXPORT_FORMATS as readonly string[]).includes(value)
    ? (value as ExportFormat)
    : DEFAULT_EXPORT_SETTINGS.format;
}

function limit(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < MIN_LIMIT_KB || value > MAX_LIMIT_KB) return null;
  return value;
}

function columns(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return typeof value === "number" && Number.isFinite(value)
    ? range(value, 1, 1, MAX_SHEET_CELLS)
    : null;
}

function sheet(value: unknown, fallback: SheetDefaults): SheetDefaults {
  if (!isObject(value)) return { ...fallback };
  return {
    cellWidth: range(value.cellWidth, fallback.cellWidth, MIN_CELL, MAX_CELL),
    cellHeight: range(value.cellHeight, fallback.cellHeight, MIN_CELL, MAX_CELL),
    padding: range(value.padding, fallback.padding, 0, MAX_PADDING),
    columns: columns(value.columns),
  };
}

/** Trimmed profile name, or `null` when nothing usable is left. */
export function profileName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed && trimmed.length <= MAX_PROFILE_NAME ? trimmed : null;
}

/**
 * Validate one stored or user-typed profile. Unknown values fall back to the
 * documented defaults instead of rejecting the whole entry, so a profile from a
 * newer build still applies what this build understands.
 */
export function normalizeExportProfile(value: unknown): ExportProfile | null {
  if (!isObject(value)) return null;
  const name = profileName(value.name);
  if (!name) return null;
  const chosen = preset(value.preset);
  return {
    name,
    format: format(value.format),
    preset: chosen,
    background:
      typeof value.background === "string" && COLOR.test(value.background)
        ? value.background.toLowerCase()
        : DEFAULT_EXPORT_SETTINGS.background,
    alpha: typeof value.alpha === "boolean" ? value.alpha : DEFAULT_EXPORT_SETTINGS.alpha,
    repeats: range(
      value.repeats,
      DEFAULT_EXPORT_SETTINGS.repeats,
      MIN_REPEATS,
      MAX_REPEATS,
    ),
    limitKb: limit(value.limitKb),
    sheet: sheet(value.sheet, defaultSheetDefaults(chosen)),
  };
}

/**
 * Recover a whole payload. Duplicate names (case-insensitive) keep the first
 * entry, the list is capped and the selected name must exist in the list.
 */
export function normalizeExportProfilesState(value: unknown): ExportProfilesState {
  if (!isObject(value)) return { profiles: [], selected: null };
  const raw = Array.isArray(value.profiles) ? value.profiles : [];
  const profiles: ExportProfile[] = [];
  const names = new Set<string>();
  for (const entry of raw) {
    const profile = normalizeExportProfile(entry);
    if (!profile || names.has(profile.name.toLowerCase())) continue;
    if (profiles.length >= MAX_EXPORT_PROFILES) break;
    names.add(profile.name.toLowerCase());
    profiles.push(profile);
  }
  const wanted = profileName(value.selected);
  const selected = profiles.find((profile) => profile.name === wanted)?.name ?? null;
  return { profiles, selected };
}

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

function load(): ExportProfilesState {
  const storage = browserStorage();
  if (!storage) return { profiles: [], selected: null };
  try {
    const raw = storage.getItem(EXPORT_PROFILES_STORAGE_KEY);
    if (!raw) return { profiles: [], selected: null };
    return normalizeExportProfilesState(JSON.parse(raw));
  } catch {
    return { profiles: [], selected: null };
  }
}

let state = load();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function commit(next: ExportProfilesState) {
  state = next;
  const storage = browserStorage();
  if (storage) {
    try {
      storage.setItem(
        EXPORT_PROFILES_STORAGE_KEY,
        JSON.stringify({
          version: EXPORT_PROFILES_STORAGE_VERSION,
          profiles: state.profiles,
          selected: state.selected,
        }),
      );
    } catch {
      // A full or blocked store keeps the list for this session only.
    }
  }
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function exportProfiles(): ExportProfilesState {
  return state;
}

export function useExportProfiles(): ExportProfilesState {
  return useSyncExternalStore(subscribe, exportProfiles, exportProfiles);
}

/**
 * Save the current dialog settings under `name`, replacing a profile of the
 * same name regardless of case, and select it.
 */
export function saveExportProfile(
  name: string,
  settings: ExportProfileSettings,
): ExportProfile | null {
  const profile = normalizeExportProfile({ ...settings, name });
  if (!profile) return null;
  const profiles = state.profiles.filter(
    (existing) => existing.name.toLowerCase() !== profile.name.toLowerCase(),
  );
  profiles.push(profile);
  if (profiles.length > MAX_EXPORT_PROFILES) profiles.shift();
  commit({ profiles, selected: profile.name });
  return profile;
}

export function deleteExportProfile(name: string): void {
  const profiles = state.profiles.filter((profile) => profile.name !== name);
  commit({
    profiles,
    selected: state.selected === name ? null : state.selected,
  });
}

export function selectExportProfile(name: string | null): void {
  const selected =
    name === null
      ? null
      : (state.profiles.find((profile) => profile.name === name)?.name ?? null);
  if (selected === state.selected) return;
  commit({ profiles: state.profiles, selected });
}
