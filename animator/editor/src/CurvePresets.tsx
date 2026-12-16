import type { Interpolation } from "./session/types";
import "./curvePresets.css";

type Cubic = Extract<Interpolation, { mode: "cubic_bezier" }>;
function cubic(x1: number, y1: number, x2: number, y2: number): Cubic {
  return {
    mode: "cubic_bezier",
    control1: { x: x1, y: y1 },
    control2: { x: x2, y: y2 },
  };
}

export const defaultCubic = cubic(0.33, 0, 0.67, 1);
const presets = [
  ["Ease In", cubic(0.42, 0, 1, 1)],
  ["Ease Out", cubic(0, 0, 0.58, 1)],
  ["Ease In Out", cubic(0.42, 0, 0.58, 1)],
  ["Smooth", defaultCubic],
  ["Snappy", cubic(0.18, 0.95, 0.24, 1)],
  ["Subtle Overshoot", cubic(0.3, 0.8, 0.48, 1.28)],
] as const;

export function CurvePresets({
  curve,
  pause,
  apply,
}: {
  curve?: Interpolation;
  pause: () => void;
  apply: (value: Cubic) => void;
}) {
  const selected = presets.find(([, { control1, control2 }]) =>
    curve?.mode === "cubic_bezier" &&
    curve.control1.x === control1.x && curve.control1.y === control1.y &&
    curve.control2.x === control2.x && curve.control2.y === control2.y,
  )?.[0];
  const feedback = curve?.mode === "cubic_bezier" ? selected ?? "Custom" : "Presets";
  return (
    <div className="curvePresets" role="group" aria-label="Curve presets">
      {presets.map(([name, value]) => {
        const { control1: a, control2: b } = value;
        const pressed = selected === name;
        return (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={pressed}
            disabled={!curve}
            onFocus={pause}
            onClick={() => {
              if (!pressed) apply(value);
            }}
          >
            <svg aria-hidden="true" viewBox="0 0 24 22">
              <path d={`M2 19 C${2 + 20 * a.x} ${19 - 15 * a.y} ${2 + 20 * b.x} ${19 - 15 * b.y} 22 4`} />
            </svg>
          </button>
        );
      })}
      <span aria-live="polite">{feedback}</span>
    </div>
  );
}
