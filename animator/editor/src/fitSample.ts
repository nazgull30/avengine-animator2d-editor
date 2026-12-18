/**
 * Even frames sampled once for an open or requested fit of the live clip.
 *
 * The fit always samples the same fixed number of times, so a long clip costs
 * no more work than a short one, and the current frame is always included so
 * the pose on screen stays framed.
 */
export const FIT_SAMPLE_INTERVALS = 16;

export function fitSampleTimes(duration: number, current: number) {
  const end = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const times = new Set<number>([Math.min(Math.max(current, 0), end)]);
  for (let i = 0; i <= FIT_SAMPLE_INTERVALS; i++)
    times.add((end * i) / FIT_SAMPLE_INTERVALS);
  return [...times].sort((a, b) => a - b);
}
