// Influence palette shared by the PixiJS weight overlay and the
// renderer-independent mesh overlay. Colours are packed 0xRRGGBB values so a
// renderer can unpack them once per primitive.

export const weightColors = ["#2563eb", "#22d3ee", "#fde047", "#fb923c", "#ef4444"];

/** Interpolate the five-stop influence palette for a 0..1 vertex weight. */
export function influenceColor(weight: number) {
  const t = Math.max(0, Math.min(1, weight)) * (weightColors.length - 1);
  const i = Math.min(Math.floor(t), weightColors.length - 2);
  const a = parseInt(weightColors[i].slice(1), 16);
  const b = parseInt(weightColors[i + 1].slice(1), 16);
  let rgb = 0;
  for (const shift of [16, 8, 0]) {
    const from = (a >> shift) & 255;
    rgb |= Math.round(from + (((b >> shift) & 255) - from) * (t - i)) << shift;
  }
  return rgb;
}
