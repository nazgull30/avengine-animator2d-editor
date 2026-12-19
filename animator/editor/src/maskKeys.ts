// Animated slot range mask keys: the editor's typed view of one clip's track.
//
// The runtime owns the authoritative sampling (`sample_mask_track` in
// `animator/crates/runtime/src/lib.rs`). This module mirrors exactly that rule
// for authoring surfaces, so the polygon handles, the timeline lane and the
// saved document agree with the previewed frame: the last key at or before the
// sample time holds the stepped `active` flag, vertex offsets are added to the
// static polygon and interpolated linearly, an empty offset list means zero
// offsets, and an outline that is non-finite or area-less falls back to the
// static polygon.
//
// Everything here is pure and takes the document state as an argument, so the
// key lanes and the viewport never keep a second copy that can drift.

import type {
  ClipId,
  ClipMaskId,
  MaskClipKey,
  MaskClipTrack,
  SlotRangeMask,
  Vec2,
} from "./session/types";

/** Smallest outline area the runtime accepts before falling back. */
const MIN_AREA = 1e-12;

/** One sampled mask state: stepped activation plus the local-space outline. */
export type MaskState = { active: boolean; polygon: Vec2[] };

/** The clip's mask track, or undefined while the clip animates nothing. */
export function maskTrack(
  mask: SlotRangeMask,
  clip: ClipId | undefined,
): MaskClipTrack | undefined {
  if (!clip) return undefined;
  return (mask.clip_tracks ?? []).find((track) => track.clip === clip);
}

/** Keys of one clip in document order (the document already sorts them). */
export function maskKeys(mask: SlotRangeMask, clip: ClipId | undefined) {
  return maskTrack(mask, clip)?.keys ?? [];
}

/** The key authored at exactly `time_s`, or undefined. */
export function maskKeyAt(
  mask: SlotRangeMask,
  clip: ClipId | undefined,
  time_s: number,
): MaskClipKey | undefined {
  return maskKeys(mask, clip).find((key) => key.time_s === time_s);
}

/** A keyed outline offset per vertex; length always matches the polygon. */
export function maskOffsets(polygon: readonly Vec2[], outline: readonly Vec2[]) {
  return polygon.map((point, index) => ({
    x: (outline[index]?.x ?? point.x) - point.x,
    y: (outline[index]?.y ?? point.y) - point.y,
  }));
}

/**
 * Drop an all-zero offset list so a key that only toggles activation stays
 * compact: an empty list is exactly the schema's "no movement" value.
 */
export function compactOffsets(offsets: readonly Vec2[]) {
  return offsets.some((offset) => offset.x !== 0 || offset.y !== 0) ? [...offsets] : [];
}

/** Apply one key's offsets (or none) to the static polygon. */
export function maskOutline(polygon: readonly Vec2[], offsets: readonly Vec2[]) {
  return polygon.map((point, index) => ({
    x: point.x + (offsets[index]?.x ?? 0),
    y: point.y + (offsets[index]?.y ?? 0),
  }));
}

function usable(polygon: readonly Vec2[]) {
  if (polygon.length < 3) return false;
  if (polygon.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)))
    return false;
  let area = 0;
  for (let i = 0; i < polygon.length; i++) {
    const next = polygon[(i + 1) % polygon.length];
    area += polygon[i].x * next.y - next.x * polygon[i].y;
  }
  return Math.abs(area * 0.5) > MIN_AREA;
}

/**
 * Sample one mask at `time_s`.
 *
 * A clip without a track uses the static outline and stays active, exactly as
 * the runtime leaves an unanimated mask in place.
 */
export function maskState(
  mask: SlotRangeMask,
  clip: ClipId | undefined,
  time_s: number,
): MaskState {
  const keys = maskKeys(mask, clip);
  if (!keys.length) return { active: true, polygon: mask.polygon };
  const first = keys[0];
  const last = keys[keys.length - 1];
  let left = first;
  let right = first;
  let u = 0;
  if (time_s > first.time_s && time_s < last.time_s) {
    const index = keys.findIndex((key) => key.time_s > time_s);
    left = keys[index - 1];
    right = keys[index];
    u = (time_s - left.time_s) / (right.time_s - left.time_s);
  } else if (time_s >= last.time_s) {
    left = last;
    right = last;
  }
  const from = left.offsets ?? [];
  const to = right.offsets ?? [];
  const polygon =
    !from.length && !to.length
      ? mask.polygon
      : mask.polygon.map((point, index) => ({
          x: point.x + (from[index]?.x ?? 0) + ((to[index]?.x ?? 0) - (from[index]?.x ?? 0)) * u,
          y: point.y + (from[index]?.y ?? 0) + ((to[index]?.y ?? 0) - (from[index]?.y ?? 0)) * u,
        }));
  return { active: left.active ?? true, polygon: usable(polygon) ? polygon : mask.polygon };
}

/** Every clip id that animates this mask, in document order. */
export function maskClips(mask: SlotRangeMask) {
  return (mask.clip_tracks ?? []).map((track) => track.clip);
}

/** The mask addressed by id, or undefined after a removal. */
export function maskById(masks: readonly SlotRangeMask[], id: ClipMaskId | undefined) {
  return id ? masks.find((mask) => mask.id === id) : undefined;
}
