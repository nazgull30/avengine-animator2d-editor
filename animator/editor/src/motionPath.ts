// Pure motion path measurements and speed colors shared by the stage overlay,
// the legend and the numeric regression tests. World positions are sampled on
// a uniform grid; speeds use the same one-sided endpoint and central interior
// differences as runtime motion diagnostics, in world units per second (u/s).

export type PathPosition = { x: number; y: number };

export type MotionPathPoint = {
  time_s: number;
  x: number;
  y: number;
  speed_units_per_s: number;
  speed_ratio: number;
  color: number;
};

export type MotionPath = {
  points: MotionPathPoint[];
  min_speed_units_per_s: number;
  max_speed_units_per_s: number;
  peak_time_s: number;
  stationary: boolean;
  error?: string;
};

export const SPEED_STOPS = [
  { ratio: 0, color: 0x56caff },
  { ratio: 0.35, color: 0x6ce1bc },
  { ratio: 0.65, color: 0xffd166 },
  { ratio: 1, color: 0xff6b6b },
] as const;

export function hexColor(color: number): string {
  return `#${color.toString(16).padStart(6, "0")}`;
}

export function speedRatio(speed: number, maxSpeed: number): number {
  if (
    !Number.isFinite(speed) ||
    !Number.isFinite(maxSpeed) ||
    speed <= 0 ||
    maxSpeed <= 0
  )
    return 0;
  return Math.min(1, speed / maxSpeed);
}

export function colorForRatio(ratio: number): number {
  const t = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  for (let i = 1; i < SPEED_STOPS.length; i++) {
    const left = SPEED_STOPS[i - 1],
      right = SPEED_STOPS[i];
    if (t > right.ratio) continue;
    const span = right.ratio - left.ratio;
    const mix = span === 0 ? 0 : (t - left.ratio) / span;
    const channel = (shift: number) => {
      const a = (left.color >> shift) & 0xff,
        b = (right.color >> shift) & 0xff;
      return Math.round(a + (b - a) * mix);
    };
    return (channel(16) << 16) | (channel(8) << 8) | channel(0);
  }
  return SPEED_STOPS[SPEED_STOPS.length - 1].color;
}

export const speedGradientCss = `linear-gradient(to right, ${SPEED_STOPS.map(
  ({ ratio, color }) => `${hexColor(color)} ${Number((ratio * 100).toFixed(1))}%`,
).join(", ")})`;

export function formatSpeed(speed: number): string {
  if (!Number.isFinite(speed) || speed === 0) return "0";
  return String(Number(speed.toPrecision(4)));
}

function emptyPath(): MotionPath {
  return {
    points: [],
    min_speed_units_per_s: 0,
    max_speed_units_per_s: 0,
    peak_time_s: 0,
    stationary: true,
  };
}

export function motionPathFromPositions(
  positions: readonly PathPosition[],
  duration_s: number,
): MotionPath {
  if (!positions.length) return emptyPath();
  for (const { x, y } of positions)
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw new Error("Motion path requires finite world positions.");
  const count = positions.length;
  const finiteDuration = Number.isFinite(duration_s) && duration_s > 0;
  const times = positions.map((_, index) =>
    count === 1 || !finiteDuration
      ? 0
      : index + 1 === count
        ? duration_s
        : (index * duration_s) / (count - 1),
  );
  const speeds = positions.map((_, index) => {
    if (count < 2 || !finiteDuration) return 0;
    const dt = duration_s / (count - 1);
    if (index === 0) {
      const dx = positions[1].x - positions[0].x,
        dy = positions[1].y - positions[0].y;
      return Math.hypot(dx, dy) / dt;
    }
    if (index + 1 === count) {
      const dx = positions[count - 1].x - positions[count - 2].x,
        dy = positions[count - 1].y - positions[count - 2].y;
      return Math.hypot(dx, dy) / dt;
    }
    const dx = positions[index + 1].x - positions[index - 1].x,
      dy = positions[index + 1].y - positions[index - 1].y;
    return Math.hypot(dx, dy) / (2 * dt);
  });
  let min = speeds[0],
    max = speeds[0],
    peakIndex = 0;
  for (let i = 1; i < count; i++) {
    if (speeds[i] < min) min = speeds[i];
    if (speeds[i] > max) {
      max = speeds[i];
      peakIndex = i;
    }
  }
  const stationary = max === 0;
  const points = positions.map(({ x, y }, index) => {
    const ratio = speedRatio(speeds[index], max);
    return {
      time_s: times[index],
      x,
      y,
      speed_units_per_s: speeds[index],
      speed_ratio: ratio,
      color: colorForRatio(ratio),
    };
  });
  return {
    points,
    min_speed_units_per_s: min,
    max_speed_units_per_s: max,
    peak_time_s: times[peakIndex],
    stationary,
  };
}
