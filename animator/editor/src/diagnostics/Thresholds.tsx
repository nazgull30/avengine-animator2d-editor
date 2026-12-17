import type { MotionDiagnosticsRequest } from "../session/commands";
import "./thresholds.css";

const checks = [
  ["joint_break_units", "Joint break (u)"],
  ["loop_gap_units", "Loop gap (u)"],
  ["loop_velocity_units_per_s", "Loop velocity (u/s)"],
  ["speed_units_per_s", "Speed (u/s)"],
  ["rotation_rad_per_s", "Rotation speed (°/s)"],
  ["jerk_units_per_s3", "Jerk (u/s³)"],
] as const;

// A numeric field that is present must parse to a finite number. Blank fields
// are skipped by the caller; nothing here guesses a value.
function finiteThreshold(value: FormDataEntryValue, label: string) {
  const text = String(value).trim();
  const number = Number(text);
  if (!text || !Number.isFinite(number)) {
    throw new Error(`${label} must be a finite number.`);
  }
  return number;
}

export function readThresholds(data: FormData) {
  const thresholds: NonNullable<MotionDiagnosticsRequest["thresholds"]> = {};
  for (const [name, label] of checks) {
    const value = data.get(name);
    if (value) {
      const number = finiteThreshold(value, label);
      thresholds[name] = name === "rotation_rad_per_s"
        ? number * (Math.PI / 180)
        : number;
    }
  }
  const floor = String(data.get("floor") ?? "").trim();
  const nodes = data.getAll("groundNode").map(String);
  if (floor || nodes.length) {
    if (!floor || !nodes.length) {
      throw new Error("Set Floor Y and choose at least one floor joint.");
    }
    // Floor Y is a signed world Y coordinate: Y is up, so a negative floor is a
    // floor below the origin. Any finite number is accepted; the server keeps
    // rejecting non-finite limits.
    thresholds.ground_y_units = finiteThreshold(floor, "Floor Y");
    thresholds.ground_nodes = nodes;
  }
  return Object.keys(thresholds).length ? thresholds : undefined;
}

export function Thresholds({ joints }: { joints: string[] }) {
  return (
    <details className="motionThresholds" onInvalid={(e) => { e.currentTarget.open = true; }}>
      <summary>Issue thresholds</summary>
      <p>Leave blank to skip. Zero flags any excess.</p>
      {checks.map(([name, label]) => (
        <label key={name}>
          {label}
          <input type="number" name={name} min={0} step="any" />
        </label>
      ))}
      <label>
        Floor Y (u)
        <input type="number" name="floor" step="any" />
      </label>
      <p>Floor joints · check below Y</p>
      <div role="group" aria-label="Floor joints">
        {joints.map((id) => (
          <label key={id}>
            <input type="checkbox" name="groundNode" value={id} /> {id}
          </label>
        ))}
      </div>
    </details>
  );
}
