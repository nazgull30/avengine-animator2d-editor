// Pure playback-speed segment scheduling over an optional clip time map.
//
// A time map retimes how the playback clock reads authored source seconds, so
// keys, events and their payloads are never rewritten. This module only builds
// the four tie points a selected authored segment needs; validation and
// sampling stay in the shared Rust schema and runtime.

import type { ClipTimeMap, ClipTimePoint } from "./session/types";

/** Smallest accepted playback speed for one selected segment. */
export const MIN_TIME_MAP_SPEED = 0.1;
/** Largest accepted playback speed for one selected segment. */
export const MAX_TIME_MAP_SPEED = 4;

const EPSILON = 1e-9;

/**
 * Build the map that plays `start_s..end_s` authored seconds at `speed`.
 *
 * Segment boundaries are authored source seconds, so keys and events keep
 * their times. The clip duration and endpoints stay fixed: when the segment
 * reaches the clip end, the earlier content is compressed or expanded to make
 * room. A segment that cannot fit in the remaining playback time is rejected
 * instead of producing a map that another serializer would refuse.
 */
export function segmentTimeMap(
  duration_s: number,
  start_s: number,
  end_s: number,
  speed: number,
): ClipTimeMap {
  if (!Number.isFinite(duration_s) || duration_s <= 0)
    throw Error("The clip duration must be greater than zero.");
  if (!Number.isFinite(start_s) || start_s < 0)
    throw Error("Segment start must be zero or greater.");
  if (!Number.isFinite(end_s) || end_s > duration_s + EPSILON)
    throw Error("Segment end must be at most the clip duration.");
  if (!(end_s > start_s + EPSILON))
    throw Error("Segment end must be after its start.");
  if (!Number.isFinite(speed) || speed <= 0)
    throw Error("Speed must be greater than zero.");
  if (speed < MIN_TIME_MAP_SPEED - EPSILON || speed > MAX_TIME_MAP_SPEED + EPSILON)
    throw Error(
      `Speed must be between ${MIN_TIME_MAP_SPEED} and ${MAX_TIME_MAP_SPEED}.`,
    );

  const length = end_s - start_s;
  const playbackLength = length / speed;
  if (end_s === duration_s) {
    if (start_s === 0 && speed !== 1)
      throw Error(
        "Whole-clip speed changes need a new duration. Select a segment that ends before the clip end.",
      );
    const segmentStart = duration_s - playbackLength;
    if (start_s > 0 && segmentStart <= 0)
      throw Error(
        "This speed needs more playback time than the clip has. Choose a shorter segment or a faster speed.",
      );
    return {
      points: compact([
        point(0, 0),
        segmentStart > EPSILON ? point(segmentStart, start_s) : undefined,
        point(duration_s, duration_s),
      ]),
    };
  }

  const segmentEnd = start_s + playbackLength;
  if (!(segmentEnd < duration_s - EPSILON))
    throw Error(
      "This speed needs more playback time than the clip has. Choose a shorter segment or a faster speed.",
    );
  return {
    points: compact([
      point(0, 0),
      start_s > EPSILON ? point(start_s, start_s) : undefined,
      point(segmentEnd, end_s),
      point(duration_s, duration_s),
    ]),
  };
}

function point(playback_s: number, source_s: number): ClipTimePoint {
  return { playback_s, source_s };
}

function compact(points: (ClipTimePoint | undefined)[]): ClipTimePoint[] {
  const result: ClipTimePoint[] = [];
  for (const candidate of points) {
    if (!candidate) continue;
    const previous = result.at(-1);
    if (
      previous &&
      Math.abs(previous.playback_s - candidate.playback_s) <= EPSILON &&
      Math.abs(previous.source_s - candidate.source_s) <= EPSILON
    )
      continue;
    result.push(candidate);
  }
  return result;
}
