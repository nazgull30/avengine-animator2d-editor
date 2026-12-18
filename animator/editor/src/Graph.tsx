import { useRef, useState } from "react";
import { transformFields } from "./live";
import { channelKeys } from "./keyBatch";
import type { Clip, Interpolation, Vec2 } from "./session/types";
import type { TransformChannel } from "./session/commands";
import "./graph.css";
import { CurvePresets, defaultCubic } from "./CurvePresets";
import type { MultiKeys } from "./MultiKeys";

type Cubic = Extract<Interpolation, { mode: "cubic_bezier" }>;
type Props = {
  identity: string;
  name: string;
  track?: Clip["transform_tracks"][number];
  duration: number;
  time: number;
  active: TransformChannel;
  activate: (channel: TransformChannel) => void;
  choose: (channel: TransformChannel, time: number) => void;
  scrub: (seconds: number) => void;
  pause: () => void;
  multi: MultiKeys;
  fps: number;
  commit: (
    channel: TransformChannel,
    index: number,
    curve: Interpolation,
  ) => void;
};
const percent = (n: number) => `${100 * n}%`;
const label = (n: number) => Number(n.toPrecision(5));
const clamp = (x: number) => Math.max(0, Math.min(1, x));

export function CurveEditor(props: Props) {
  const { active, track, name } = props;
  const [axis, setAxis] = useState<"x" | "y">("x");
  const field = transformFields.find(
    ([, channel, component]) =>
      channel === active && (!component || component === axis),
  )!;
  const keys = channelKeys(track, active);
  // Between keys, edit the segment containing the playhead.
  const next = keys.findIndex((k) => k.time_s > props.time);
  const index = next === -1 ? keys.length - 1 : Math.max(0, next - 1);
  return (
    <div className="curves">
      <div className="curveChannels">
        <h4 title={name}>{name}</h4>
        {transformFields.map((f) => {
          const [title, channel, component] = f;
          return (
            <button
              key={title}
              aria-label={title}
              aria-pressed={field === f}
              onClick={() => {
                props.pause();
                props.activate(channel);
                if (component) setAxis(component);
              }}
            >
              {title}
              <small>{channelKeys(track, channel).length}</small>
            </button>
          );
        })}
      </div>
      <CurveDetail
        key={`${props.identity}:${field[0]}`}
        {...props}
        field={field}
        index={index}
      />
    </div>
  );
}

// Draw authored geometry directly. An affine transform of the normalized
// Bézier also handles falling and flat spans; playback stays in WASM.
function project(a: Vec2, b: Vec2, control: Vec2) {
  return { x: a.x + (b.x - a.x) * control.x, y: a.y + (b.y - a.y) * control.y };
}
function CurveDetail({
  field,
  index,
  active,
  track,
  time,
  duration,
  scrub,
  commit,
  pause,
  multi,
  fps,
}: Props & {
  field: (typeof transformFields)[number];
  index: number;
}) {
  const [draft, preview] = useState<Cubic>();
  const [ghost, setGhost] = useState<{ x: number; frame: number }>();
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(
    null,
  );
  const dragged = useRef(false);
  const [title, , axis, unit] = field;
  const keys = channelKeys(track, active);
  const selected = keys[index];
  const next = keys[index + 1];
  const curve = draft ?? selected?.interpolation;
  const points = keys.map((k) => ({
    x: k.time_s / duration,
    y: typeof k.value === "number" ? k.value * (180 / Math.PI) : k.value[axis!],
  }));
  let min = Infinity,
    max = -Infinity;
  function include(p: Vec2) {
    min = Math.min(min, p.y);
    max = Math.max(max, p.y);
    return p;
  }
  const segments = points.slice(1).map((b, i) => {
    const a = points[i];
    const easing = i === index ? curve : keys[i].interpolation;
    if (easing.mode !== "cubic_bezier") return { a, b, mode: easing.mode };
    return {
      a,
      b,
      mode: easing.mode,
      c: include(project(a, b, easing.control1)),
      d: include(project(a, b, easing.control2)),
    };
  });
  points.forEach(include);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const top = (p: Vec2) => (max - p.y) / (max - min);
  const xy = (p: Vec2) => `${100 * p.x} ${100 * top(p)}`;
  function seek(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    scrub(duration * clamp((e.clientX - rect.left) / rect.width));
  }
  return (
    <>
      <div className="curveArea">
        {!selected ? (
          <p>No {title} keys. Add a key in Animate.</p>
        ) : (
          <div
            className="curvePlot"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              seek(e);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e);
            }}
          >
            {[0, 0.25, 0.5, 0.75, 1].map((n) => (
              <div key={n}>
                <span className="curveTime" style={{ left: percent(n) }}>
                  {label(duration * n)}s
                </span>
                <span className="curveValue" style={{ top: percent(n) }}>
                  {label(max - (max - min) * n)}
                  {unit}
                </span>
              </div>
            ))}
            <svg
              className="graph"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
            >
              <path
                d={`M0 ${100 * top(points[0])} H${100 * points[0].x} M${xy(points[points.length - 1])} H100`}
              />
              {segments.map(({ a, b, c, d, mode }, i) => (
                <path
                  key={i}
                  data-mode={mode}
                  className={index === i ? "outgoing" : ""}
                  d={
                    `M${xy(a)} ` +
                    (c && d
                      ? `C${xy(c)} ${xy(d)} ${xy(b)}`
                      : mode === "linear"
                        ? `L${xy(b)}`
                        : `H${100 * b.x} V${100 * top(b)}`)
                  }
                />
              ))}
            </svg>
            <div
              className="playhead"
              style={{ left: percent(time / duration) }}
            />
            {points.map((p, i) => {
              const seconds = keys[i].time_s;
              const picked = multi.has(active, seconds);
              const group = picked && multi.count > 1;
              function cancel() {
                drag.current = null;
                setGhost(undefined);
              }
              return (
                <button
                  className="curveKey"
                  key={seconds}
                  aria-label={`${title} key at ${seconds}s`}
                  title={`${seconds}s · ${p.y}${unit} · Ctrl/⌘ click to toggle, Shift click for range, drag or Shift + ←/→ to move`}
                  aria-pressed={picked}
                  style={{ left: percent(p.x), top: percent(top(p)) }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    if (e.button !== 0 || !e.isPrimary) return;
                    dragged.current = false;
                    multi.pick(active, seconds, e);
                    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drag.current = {
                      pointer: e.pointerId,
                      x: e.clientX,
                      width: e.currentTarget.parentElement!.clientWidth,
                    };
                  }}
                  onPointerMove={(e) => {
                    const start = drag.current;
                    if (start?.pointer !== e.pointerId) return;
                    const dx = e.clientX - start.x;
                    if (Math.abs(dx) < 3) {
                      setGhost(undefined);
                      return;
                    }
                    const at = seconds + (dx * duration) / start.width;
                    setGhost({ x: at, frame: at * fps });
                  }}
                  onLostPointerCapture={cancel}
                  onPointerCancel={cancel}
                  onPointerUp={(e) => {
                    const start = drag.current;
                    if (start?.pointer !== e.pointerId) return;
                    const dx = e.clientX - start.x;
                    cancel();
                    if (Math.abs(dx) < 3) return;
                    dragged.current = true;
                    const frames = Math.round(
                      (dx * duration * fps) / start.width,
                    );
                    if (frames !== 0) multi.shift(frames);
                  }}
                  onClick={(e) => {
                    if (!e.detail) multi.pick(active, seconds, e);
                    else if (
                      group &&
                      !dragged.current &&
                      !(e.ctrlKey || e.metaKey || e.shiftKey)
                    )
                      multi.single(active, seconds);
                  }}
                />
              );
            })}
            {ghost && (
              <span
                className="keyGhost"
                style={{ left: percent(clamp(ghost.x / duration)) }}
              >
                F {+ghost.frame.toFixed(3)}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="curveSettings">
        <h4>
          Outgoing{" "}
          {selected && (
            <span title={`${selected.time_s}s`}>
              {selected.time_s}s · {label(points[index].y)}
              {unit}
            </span>
          )}
        </h4>
        <CurvePresets
          curve={next ? curve : undefined}
          pause={pause}
          apply={(value) => commit(active, index, value)}
        />
        {!next ? (
          <p>
            {selected
              ? "Last key · no outgoing segment"
              : "No segment selected"}
          </p>
        ) : (
          <>
            <select
              aria-label="Outgoing interpolation"
              value={curve.mode}
              onFocus={pause}
              onChange={(e) => {
                const mode = e.target.value;
                commit(
                  active,
                  index,
                  mode === "cubic_bezier"
                    ? defaultCubic
                    : { mode: mode === "linear" ? mode : "stepped" },
                );
              }}
            >
              <option value="stepped">Stepped</option>
              <option value="linear">Linear</option>
              <option value="cubic_bezier">Cubic Bézier</option>
            </select>
            {curve.mode === "cubic_bezier" ? (
              <Handles
                key={index}
                curve={curve}
                pause={pause}
                preview={preview}
                save={(value) => commit(active, index, value)}
              />
            ) : (
              <p>
                {curve.mode === "linear"
                  ? "Interpolate at a constant rate"
                  : "Hold this value"}{" "}
                until {next.time_s}s.
              </p>
            )}
            {axis && <small>Shared by X and Y</small>}
          </>
        )}
      </div>
    </>
  );
}

function Handles({
  curve,
  preview,
  pause,
  save,
}: {
  curve: Cubic;
  preview: (value?: Cubic) => void;
  pause: () => void;
  save: (curve: Cubic) => void;
}) {
  // Freeze the scale for the gesture, even when a handle crosses 0 or 1.
  const [[low, high]] = useState(() => [
    Math.min(-0.3, curve.control1.y, curve.control2.y),
    Math.max(1.3, curve.control1.y, curve.control2.y),
  ]);
  const top = (y: number) => (high - y) / (high - low);
  const xy = (p: Vec2) => `${100 * p.x} ${100 * top(p.y)}`;
  const a = xy({ x: 0, y: 0 }),
    b = xy({ x: 1, y: 1 });
  const c = xy(curve.control1),
    d = xy(curve.control2);
  const controls = ["control1", "control2"] as const;
  return (
    <div className="curveHandles">
      <div className="easePlot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          <path className="baseline" d={`M${a} L${b}`} />
          <path className="arms" d={`M${a} L${c} M${b} L${d}`} />
          <path d={`M${a} C${c} ${d} ${b}`} />
        </svg>
        {controls.map((key, i) => {
          const point = curve[key];
          return (
            <div
              key={key}
              className="easeHandle"
              aria-label={`Control ${i + 1}`}
              style={{ left: percent(point.x), top: percent(top(point.y)) }}
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                pause();
                const handle = e.currentTarget;
                const rect = handle.parentElement!.getBoundingClientRect();
                const startX = e.clientX,
                  startY = e.clientY;
                handle.setPointerCapture(e.pointerId);
                let value = curve;
                handle.onpointermove = (move) => {
                  if (move.pointerId !== e.pointerId) return;
                  const x = clamp(
                    point.x + (move.clientX - startX) / rect.width,
                  );
                  const y =
                    point.y -
                    ((move.clientY - startY) * (high - low)) / rect.height;
                  if (!Number.isFinite(y)) return;
                  value = { ...curve, [key]: { x, y } };
                  preview(value);
                };
                handle.onpointerup = (up) => {
                  if (up.pointerId !== e.pointerId) return;
                  if (value[key].x !== point.x || value[key].y !== point.y)
                    save(value);
                };
                handle.onlostpointercapture = () => {
                  handle.onpointermove =
                    handle.onpointerup =
                    handle.onlostpointercapture =
                      null;
                  preview();
                };
              }}
            />
          );
        })}
      </div>
      <div className="easeNumbers">
        {controls.map((key, i) => (
          <div key={key}>
            {(["x", "y"] as const).map((axis) => {
              const value = curve[key][axis];
              return (
                <label key={axis}>
                  {axis.toUpperCase()}
                  {i + 1}
                  <input
                    key={value}
                    aria-label={`Control ${i + 1} ${axis.toUpperCase()}`}
                    type="number"
                    step="any"
                    min={axis === "x" ? 0 : undefined}
                    max={axis === "x" ? 1 : undefined}
                    defaultValue={value}
                    onFocus={pause}
                    onKeyDown={(e) => {
                      if (e.key === "Escape")
                        e.currentTarget.value = String(value);
                      if (e.key === "Enter" || e.key === "Escape")
                        e.currentTarget.blur();
                    }}
                    onBlur={(e) => {
                      const n = e.currentTarget.valueAsNumber;
                      e.currentTarget.value = String(value);
                      if (!Number.isFinite(n)) return;
                      const next = axis === "x" ? clamp(n) : n;
                      if (next !== value)
                        save({
                          ...curve,
                          [key]: { ...curve[key], [axis]: next },
                        });
                    }}
                  />
                </label>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
