// Peak data for the session reference waveform.
//
// The data test can load this module directly, so the mapping and the peak
// lookup stay data-only. The windows follow the same `mapSourceTime` mapping
// the transport uses, so offset, speed and a loop mean the same picture on the
// ruler and in the sound; the data test checks both against the guide.
import type { GuideSamples, GuideSettings } from "./reference.ts";

/** Samples per peak bucket in the fine level. */
export const bucketSamples = 16;
/** Buckets per coarse bucket, used when a column covers much more source. */
export const coarseFactor = 256;

/** One decoded track reduced to absolute peaks, so drawing never scans samples. */
export type WavePeaks = {
  /** Stable identity of the decoded file, as in `GuideSamples.id`. */
  id: string;
  duration_s: number;
  /** Seconds covered by one fine bucket. */
  bucket_s: number;
  fine: Float32Array;
  coarse: Float32Array;
  /** Largest peak anywhere in the track; zero for digital silence. */
  max: number;
};

/** One row of columns to draw, in editor seconds. */
export type WaveView = {
  /** Editor time of the left edge, in seconds. */
  start_s: number;
  /** Horizontal scale; one column covers `1 / px_per_s` editor seconds. */
  px_per_s: number;
  /** Number of columns to build. */
  count: number;
};

/** Reduce every channel to one absolute peak per bucket. */
export function wavePeaks(samples: GuideSamples): WavePeaks {
  const frames = samples.channels[0]?.length ?? 0;
  const length = Math.max(1, Math.ceil(frames / bucketSamples));
  const fine = new Float32Array(length);
  for (const channel of samples.channels) {
    for (let bucket = 0; bucket < length; bucket++) {
      const start = bucket * bucketSamples;
      const end = Math.min(channel.length, start + bucketSamples);
      let peak = fine[bucket];
      for (let index = start; index < end; index++) {
        const value = channel[index];
        const level = value < 0 ? -value : value;
        if (level > peak) peak = level;
      }
      fine[bucket] = peak;
    }
  }
  const coarse = new Float32Array(Math.max(1, Math.ceil(length / coarseFactor)));
  for (let bucket = 0; bucket < length; bucket++) {
    const slot = (bucket / coarseFactor) | 0;
    if (fine[bucket] > coarse[slot]) coarse[slot] = fine[bucket];
  }
  let max = 0;
  for (let bucket = 0; bucket < length; bucket++) if (fine[bucket] > max) max = fine[bucket];
  return {
    id: samples.id,
    duration_s: samples.duration_s,
    bucket_s: bucketSamples / (samples.sample_rate || 1),
    fine,
    coarse,
    max,
  };
}

/**
 * Source intervals covered while editor time advances by `span_s`.
 *
 * A loop splits the interval at the source end, so the same draw call also
 * shows repeated cycles. Without a loop the interval is clamped and an interval
 * outside the sound is empty, which is what the transport hears.
 */
export function sourceWindows(time_s: number, span_s: number, duration_s: number,
  settings: Pick<GuideSettings, "offset_s" | "speed" | "loop">): [number, number][] {
  const speed = settings.speed;
  if (!(duration_s > 0) || !(speed > 0) || !(span_s > 0)) return [];
  const start = time_s * speed + settings.offset_s;
  const end = (time_s + span_s) * speed + settings.offset_s;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  if (!settings.loop) {
    const from = Math.max(0, start);
    const to = Math.min(duration_s, end);
    return to > from ? [[from, to]] : [];
  }
  const windows: [number, number][] = [];
  let cursor = start % duration_s;
  if (cursor < 0) cursor += duration_s;
  let remaining = end - start;
  while (remaining > 0) {
    const take = Math.min(remaining, duration_s - cursor);
    windows.push([cursor, cursor + take]);
    remaining -= take;
    cursor = 0;
    if (!(take > 0)) break;
  }
  return windows;
}

/** Largest peak in a source interval; coarse buckets keep wide columns cheap. */
export function windowPeak(peaks: WavePeaks, from_s: number, to_s: number) {
  const fine = peaks.fine;
  // A window narrower than a bucket has no interior to average; the bucket that
  // holds its midpoint answers, so a click stays in one column at any zoom.
  if (to_s - from_s < peaks.bucket_s * 1.5) {
    const mesh = Math.floor((from_s + to_s) / 2 / peaks.bucket_s);
    return fine[Math.min(fine.length - 1, Math.max(0, mesh))] ?? 0;
  }
  const first = Math.floor(from_s / peaks.bucket_s);
  const last = Math.ceil(to_s / peaks.bucket_s);
  if (last <= first) {
    const bucket = Math.min(fine.length - 1, Math.max(0, first));
    return fine[bucket] ?? 0;
  }
  let peak = 0;
  if (last - first <= coarseFactor) {
    const to = Math.min(fine.length, last);
    for (let bucket = Math.max(0, first); bucket < to; bucket++) {
      if (fine[bucket] > peak) peak = fine[bucket];
    }
    return peak;
  }
  const coarse = peaks.coarse;
  const firstCoarse = Math.floor(from_s / peaks.bucket_s / coarseFactor);
  const lastCoarse = Math.ceil(to_s / peaks.bucket_s / coarseFactor);
  const to = Math.min(coarse.length, lastCoarse);
  for (let bucket = Math.max(0, firstCoarse); bucket < to; bucket++) {
    if (coarse[bucket] > peak) peak = coarse[bucket];
  }
  return peak;
}

/** Normalized 0..1 columns for one draw, aligned to the playhead scale. */
export function waveColumns(peaks: WavePeaks, settings: GuideSettings, view: WaveView) {
  const count = Math.max(0, Math.floor(view.count));
  const levels = new Float32Array(count);
  const span = view.px_per_s > 0 ? 1 / view.px_per_s : 0;
  if (!span || !(peaks.max > 0)) return levels;
  for (let column = 0; column < count; column++) {
    const time_s = view.start_s + column / view.px_per_s;
    let peak = 0;
    for (const [from, to] of sourceWindows(time_s, span, peaks.duration_s, settings)) {
      const level = windowPeak(peaks, from, to);
      if (level > peak) peak = level;
    }
    levels[column] = peak / peaks.max;
  }
  return levels;
}

/** Earliest editor time of a source time; later cycles repeat while looping. */
export function editorTimeOf(source_s: number, settings: GuideSettings, audio_s: number) {
  const speed = settings.speed;
  if (!(audio_s > 0) || !(speed > 0)) return undefined;
  const time_s = (source_s - settings.offset_s) / speed;
  if (!settings.loop) return time_s;
  const period = audio_s / speed;
  return ((time_s % period) + period) % period;
}