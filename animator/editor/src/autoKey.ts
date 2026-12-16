import type { Interpolation } from "./session/types";

// Call once per changed channel. A null result blocks implicit authoring;
// preflight all channels before batching a coupled gesture into one undo step.
export function authorInterpolation(
  autoKey: boolean,
  time_s: number,
  keys?: readonly { time_s: number; interpolation: Interpolation }[],
): Interpolation | null {
  const existing = keys?.find((key) => key.time_s === time_s);
  return existing?.interpolation ?? (autoKey ? { mode: "stepped" } : null);
}
