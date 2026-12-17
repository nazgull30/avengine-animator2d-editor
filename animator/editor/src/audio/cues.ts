// Audio cue markers for the session reference track.
//
// A marker names one moment of the decoded sound in *source* seconds, and the
// same `editorTimeOf` inverse the waveform uses turns it back into editor time.
// An offset, a speed change or a loop therefore moves a marker exactly where
// that hit is heard; a loop repeats it once per cycle so every audible pass is
// visible and selectable. Markers travel with the decoded track (session state),
// never with the document, so nothing here touches a revision or the undo
// history until a key is deliberately snapped to one.

import { editorTimeOf } from "./peaks.ts";
import { guideTime, type GuideSettings } from "./reference.ts";

/** Markers one track may hold; the panel and the strip stay bounded. */
export const maxCues = 64;
/** Occurrences drawn per marker; a fast loop still stops somewhere sensible. */
export const maxCueOccurrences = 256;
/** Two markers closer than this in the source name the same hit. */
const sameHit_s = 1e-4;

/** One marker as the strip draws it and the panel can select it. */
export type CueMark = { source_s: number; cycle: number; time_s: number };
/** One selection: a marker and which of its repetitions was clicked. */
export type CuePick = { source_s: number; cycle: number };

/** Editor-time seconds with a fixed precision, for labels and alerts. */
export function cueSeconds(value: number) {
  return `${Number(value.toFixed(3))} s`;
}

/** Source time under the playhead, exactly as the transport maps it. */
export function cueAtPlayhead(time_s: number, settings: GuideSettings, duration_s: number) {
  return guideTime(time_s, duration_s, settings);
}

/**
 * Editor times where one marker is heard, earliest first.
 *
 * Looping repeats the hit once per source cycle, so the marker follows the same
 * wrap the waveform draws. Without a loop only one pass can be heard, and a hit
 * before the audible start maps to no time at all.
 */
export function cueOccurrences(
  source_s: number,
  settings: GuideSettings,
  duration_s: number,
  clip_s: number,
): number[] {
  const first = editorTimeOf(source_s, settings, duration_s);
  if (first === undefined || !Number.isFinite(clip_s) || clip_s < 0) return [];
  const period = settings.loop && settings.speed > 0 ? duration_s / settings.speed : 0;
  if (!(period > 0)) return first >= 0 && first <= clip_s ? [first] : [];
  const times: number[] = [];
  for (let cycle = 0; cycle < maxCueOccurrences; cycle++) {
    const time_s = first + cycle * period;
    if (time_s > clip_s) break;
    times.push(time_s);
  }
  return times;
}

/** The single editor time a selection refers to, if it is still audible there. */
export function cueTime(
  pick: CuePick,
  settings: GuideSettings,
  duration_s: number,
  clip_s: number,
) {
  return cueOccurrences(pick.source_s, settings, duration_s, clip_s)[pick.cycle];
}

/**
 * Marks to draw for the visible window.
 *
 * Occurrences thinner than `min_gap_s` on the current scale are thinned out, so
 * a zoomed-out loop stays legible; the selected repetition is always kept even
 * when it is scrolled out of the window, so its pressed state never vanishes.
 */
export function cueMarks(input: {
  cues: readonly number[];
  settings: GuideSettings;
  duration_s: number;
  clip_s: number;
  from_s: number;
  to_s: number;
  min_gap_s: number;
  pick?: CuePick;
}): CueMark[] {
  const marks: CueMark[] = [];
  for (const source_s of input.cues) {
    let kept: number | undefined;
    const times = cueOccurrences(source_s, input.settings, input.duration_s, input.clip_s);
    for (let cycle = 0; cycle < times.length; cycle++) {
      const time_s = times[cycle];
      const picked = input.pick?.source_s === source_s && input.pick.cycle === cycle;
      const visible = time_s >= input.from_s && time_s <= input.to_s;
      if (!picked && !visible) continue;
      if (!picked && kept !== undefined && time_s - kept < input.min_gap_s) continue;
      marks.push({ source_s, cycle, time_s });
      kept = time_s;
    }
  }
  return marks.sort((a, b) => a.time_s - b.time_s);
}

/** Markers in source order, refusing a repeat of one hit and a full track. */
export function addCue(cues: readonly number[], source_s: number): readonly number[] {
  if (!Number.isFinite(source_s) || source_s < 0) {
    throw new Error("The playhead is not over any part of this reference.");
  }
  if (cues.length >= maxCues) {
    throw new Error(`This reference already has ${maxCues} markers; remove one first.`);
  }
  if (cues.some((cue) => Math.abs(cue - source_s) < sameHit_s)) {
    throw new Error(`An audio marker already sits at ${cueSeconds(source_s)}.`);
  }
  return [...cues, source_s].sort((a, b) => a - b);
}

/** Drop one marker; every other marker keeps its source time. */
export function removeCue(cues: readonly number[], source_s: number): readonly number[] {
  return cues.filter((cue) => cue !== source_s);
}
