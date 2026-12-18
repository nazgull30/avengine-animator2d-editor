import { authorInterpolation } from "./autoKey";
import type {
  Clip,
  Interpolation,
  Node,
  Transform2d,
  Vec2,
} from "./session/types";

const rounded = (n: number) => Number(n.toFixed(4));
export const degrees = (radians: number) => rounded((radians * 180) / Math.PI);

function jointColor(id: string) {
  if (id.endsWith(".R")) return "#ff927d";
  if (id.endsWith(".L")) return "#89b6ff";
  return id === "head" ? "#fac371" : "#66e2bf";
}

export function timelineRows(nodes: Node[], clip?: Clip) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parents = new Set(nodes.map((node) => node.parent));
  const tracks = new Map(
    clip?.transform_tracks.map((track) => [track.node, track]),
  );
  return new Map(
    nodes.map((node) => {
      const ancestors: string[] = [];
      for (let p = node.parent; p !== null; p = byId.get(p)!.parent)
        ancestors.push(p);
      const track = tracks.get(node.id);
      const times = track
        ? [
            ...new Set(
              [...track.translation, ...track.rotation, ...track.scale, ...(track.shear ?? [])].map(
                (k) => k.time_s,
              ),
            ),
          ]
        : [];
      return [
        node.id,
        {
          ...node,
          color: jointColor(node.id),
          ancestors,
          hasChildren: parents.has(node.id),
          track,
          rotation: track?.rotation ?? [],
          times,
        },
      ];
    }),
  );
}

type Change =
  | { channel: "rotation"; value: number }
  | { channel: "translation" | "scale" | "shear"; value: Vec2 };

/** Value a channel falls back to while a legacy node omits it. */
const ZERO_VEC2: Vec2 = { x: 0, y: 0 };

export const transformFields = [
  ["Position X", "translation", "x", "u"],
  ["Position Y", "translation", "y", "u"],
  ["Rotation", "rotation", null, "°"],
  ["Scale X", "scale", "x", "×"],
  ["Scale Y", "scale", "y", "×"],
  ["Shear X", "shear", "x", ""],
  ["Shear Y", "shear", "y", ""],
] as const;

export function TransformFields({
  local,
  track,
  autoKey,
  insert,
  time_s,
  frame,
  pause,
  commit,
}: {
  local: Transform2d;
  track?: Clip["transform_tracks"][number];
  autoKey: boolean;
  insert: (channel: Change["channel"]) => void;
  time_s: number;
  frame: number;
  pause: () => void;
  commit: (edit: Change, interpolation: Interpolation) => void;
}) {
  const atPlayhead = (key: { time_s: number }) => key.time_s === time_s;
  const keys = {
    translation: track?.translation.find(atPlayhead),
    rotation: track?.rotation.find(atPlayhead),
    scale: track?.scale.find(atPlayhead),
    shear: track?.shear?.find(atPlayhead),
  };
  return (
    <div className="properties">
      <h3>
        Transform <small>Local · F {frame}</small>
      </h3>
      {!autoKey &&
        (!keys.translation ||
          !keys.rotation ||
          !keys.scale ||
          !keys.shear) && (
        <div className="autoKeyManual">
          Key a sampled channel to edit it:
          <div>
            {(["translation", "rotation", "scale", "shear"] as const).map(
              (channel) =>
                !keys[channel] && (
                  <button key={channel} onClick={() => insert(channel)}>
                    Key{" "}
                    {channel === "translation"
                      ? "Position"
                      : channel === "rotation"
                        ? "Rotation"
                        : channel === "scale"
                          ? "Scale"
                          : "Shear"}
                  </button>
                ),
            )}
          </div>
        </div>
      )}
      {transformFields.map(([label, channel, axis, unit]) => {
        const key = keys[channel];
        const interpolation = authorInterpolation(autoKey, time_s, track?.[channel]);
        const solved =
          channel === "rotation"
            ? degrees(local.rotation_rad)
            : rounded((local[channel] ?? ZERO_VEC2)[axis]);
        const value =
          channel === "rotation"
            ? degrees(keys.rotation?.value ?? local.rotation_rad)
            : rounded((keys[channel]?.value ?? local[channel] ?? ZERO_VEC2)[axis]);
        const sourceId = `source-${channel}-${axis}`;
        return (
          <label className="field" key={label}>
            <span className="field-name">
              {label}
              <small className={key ? "keyed" : ""} id={sourceId}>
                {key ? "Key" : "Sampled"}
              </small>
            </span>
            <span className="field-value">
              <input
                key={value}
                type="number"
                aria-label={label}
                aria-describedby={sourceId}
                step={channel === "scale" || channel === "shear" ? 0.01 : 1}
                defaultValue={value}
                readOnly={!interpolation}
                title={!interpolation ? "Key this channel first or turn on Auto Key" : undefined}
                onFocus={pause}
                onKeyDown={(e) => {
                  if (e.key === "Escape") e.currentTarget.value = String(value);
                  if (e.key === "Enter" || e.key === "Escape")
                    e.currentTarget.blur();
                }}
                onBlur={(e) => {
                  const next = e.currentTarget.valueAsNumber;
                  e.currentTarget.value = String(value);
                  if (!interpolation || !Number.isFinite(next) || next === value) return;
                  if (channel === "rotation")
                    commit(
                      { channel, value: (next * Math.PI) / 180 },
                      interpolation,
                    );
                  else {
                    const vector =
                      keys[channel]?.value ?? local[channel] ?? ZERO_VEC2;
                    commit(
                      { channel, value: { ...vector, [axis]: next } },
                      interpolation,
                    );
                  }
                }}
              />
              {unit}
            </span>
            {value !== solved && (
              <strong className="solved" aria-label={`Solved local ${label}`}>
                Solved local · {solved}
                {unit}
              </strong>
            )}
          </label>
        );
      })}
    </div>
  );
}
