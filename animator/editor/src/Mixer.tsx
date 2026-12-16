import { Rehearsal, type RehearsalContext } from "./rehearsal/Rehearsal";
import { SlidersHorizontal } from "lucide-react";
import type { AnimatorSession } from "./session";
import type { Clip, Mask } from "./session/types";
import type { MixLayerMode } from "./session/commands";
import { mixForStage } from "./sampleForStage";

type Mix = {
  second: string;
  mode: "crossfade" | MixLayerMode;
  weight: number;
  offset: number;
  mask: string;
};

export const solo: Mix = {
  second: "",
  mode: "crossfade",
  weight: 0.5,
  offset: 0,
  mask: "",
};

export function mixSample(
  session: AnimatorSession,
  clip: string,
  skin: string,
  time: number,
  mix: Mix,
) {
  const { second, mode, weight, offset, mask } = mix;
  const common = {
    pose: null,
    skin,
    discrete_policy: "topmost_active_layer",
  } as const;
  const secondTime = time + offset;
  if (mode === "crossfade") {
    return mixForStage(session, {
      ...common,
      from_clip: clip,
      from_time_s: time,
      to_clip: second,
      to_time_s: secondTime,
      blend: weight,
      mask: mask || null,
    });
  }
  return mixForStage(session, {
    ...common,
    layers: [
      { clip, time_s: time, weight: 1, mode: "override" },
      { clip: second, time_s: secondTime, weight, mode, mask: mask || null },
    ],
  });
}

export function Mixer({
  clips,
  primary,
  masks,
  mix,
  change,
  time,
  ...context
}: RehearsalContext & {
  clips: Clip[];
  primary?: Clip;
  masks: Mask[];
  mix: Mix;
  change: (mix: Mix) => void;
  time: number;
}) {
  const options = clips.filter((c) => c !== primary);
  return (
    <aside className="mixer" aria-label="Clip mixer">
      <h2>
        <SlidersHorizontal />
        Clip mixer
      </h2>
      {clips.some(c => c.duration_s > 0) && (
        <Rehearsal key={context.revision} {...context} clips={clips} primary={primary} />
      )}
      {!options.length ? (
        <p>Mixing needs two clips. Create or duplicate a clip in Animate.</p>
      ) : (
        <div className="mixFields">
          <label>
            Second clip
            <select
              value={mix.second}
              onChange={(e) => change({ ...mix, second: e.target.value })}
            >
              <option value="">Off · primary only</option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name || c.id}
                </option>
              ))}
            </select>
          </label>
          {mix.second && (
            <>
              <label>
                Blend mode
                <select
                  value={mix.mode}
                  onChange={(e) =>
                    change({ ...mix, mode: e.target.value as Mix["mode"] })
                  }
                >
                  <option value="crossfade">Crossfade</option>
                  <option value="override">Override</option>
                  <option value="additive">Additive</option>
                </select>
              </label>
              <label>
                Blend weight <output>{Math.round(mix.weight * 100)}%</output>
                <input
                  aria-label="Blend weight"
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={mix.weight}
                  onChange={(e) =>
                    change({ ...mix, weight: e.target.valueAsNumber })
                  }
                />
              </label>
              <label>
                Second offset (s)
                <input
                  type="number"
                  step="0.01"
                  defaultValue={mix.offset}
                  onChange={(e) =>
                    change({ ...mix, offset: e.target.valueAsNumber || 0 })
                  }
                  onBlur={(e) => {
                    e.target.value = String(mix.offset);
                  }}
                />
              </label>
              <small>Second time · {(time + mix.offset).toFixed(3)} s</small>
              {masks.length > 0 && (
                <label>
                  Mask ·{" "}
                  {mix.mode === "crossfade" ? "both clips" : "second clip"}
                  <select
                    aria-label="Blend mask"
                    value={mix.mask}
                    onChange={(e) => change({ ...mix, mask: e.target.value })}
                  >
                    <option value="">No extra mask</option>
                    {masks.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name || m.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
