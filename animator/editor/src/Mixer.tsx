import { Rehearsal, type RehearsalContext } from "./rehearsal/Rehearsal";
import { Versions, type VersionsContext } from "./versions";
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import type { AnimatorSession } from "./session";
import type { Clip, Mask } from "./session/types";
import { mixForStage } from "./sampleForStage";
import type { MixLayerState, MixState } from "./mixer/store";

/** A fresh layer over one clip, at a midpoint weight. */
export function newMixLayer(clip: string): MixLayerState {
  return { clip, mode: "override", weight: 0.5, offset: 0, mask: "", enabled: true };
}

export function mixSample(
  session: AnimatorSession,
  clip: string,
  skin: string,
  time: number,
  mix: MixState,
) {
  const common = {
    pose: null,
    skin,
    discrete_policy: "topmost_active_layer",
  } as const;
  const [first, ...rest] = mix.layers;
  // The shipped WASM binding predates `MixLayer.enabled`, so visibility is
  // applied here: a hidden layer is left out of the request, which samples
  // exactly like the runtime's `enabled: false` (inert, weight kept).
  const visible = mix.layers.filter((layer) => layer.enabled);
  // One visible crossfade layer blends the primary with that clip on both
  // sides; every other stack is an ordered list over the full-weight primary.
  if (first && first.mode === "crossfade" && first.enabled && rest.length === 0) {
    return mixForStage(session, {
      ...common,
      from_clip: clip,
      from_time_s: time,
      to_clip: first.clip,
      to_time_s: time + first.offset,
      blend: first.weight,
      mask: first.mask || null,
    });
  }
  return mixForStage(session, {
    ...common,
    layers: [
      { clip, time_s: time, weight: 1, mode: "override" },
      ...visible.map((layer) => ({
        clip: layer.clip,
        time_s: time + layer.offset,
        weight: layer.weight,
        mode: layer.mode === "additive" ? ("additive" as const) : ("override" as const),
        mask: layer.mask || null,
      })),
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
  versions,
  ...context
}: RehearsalContext & {
  clips: Clip[];
  primary?: Clip;
  masks: Mask[];
  mix: MixState;
  change: (mix: MixState) => void;
  time: number;
  versions: Pick<VersionsContext, "current" | "baseline" | "replaceBaseline">;
}) {
  const options = clips.filter((c) => c !== primary);
  const update = (index: number, patch: Partial<MixLayerState>) =>
    change({
      layers: mix.layers.map((layer, at) =>
        at === index ? { ...layer, ...patch } : layer,
      ),
    });
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= mix.layers.length) return;
    const layers = mix.layers.slice();
    [layers[index], layers[target]] = [layers[target], layers[index]];
    change({ layers });
  };
  const add = () => {
    const used = new Set(mix.layers.map((layer) => layer.clip));
    const next = options.find((option) => !used.has(option.id)) ?? options[0];
    if (next) change({ layers: [...mix.layers, newMixLayer(next.id)] });
  };
  const single = mix.layers.length === 1;
  return (
    <aside className="mixer" aria-label="Clip mixer">
      <h2>
        <SlidersHorizontal />
        Clip mixer
      </h2>
      {clips.some(c => c.duration_s > 0) && (
        <>
          <Rehearsal key={context.revision} {...context} clips={clips} primary={primary} />
          <Versions
            images={context.images}
            skin={context.skin}
            clip={primary?.id ?? null}
            pause={context.pause}
            {...versions}
          />
        </>
      )}
      {!options.length ? (
        <p>Mixing needs two clips. Create or duplicate a clip in Animate.</p>
      ) : (
        <>
          <div className="mixLayers" role="list">
            {mix.layers.map((layer, index) => {
              const clip = clips.find((c) => c.id === layer.clip);
              return (
                <div className="mixLayer" role="listitem" key={index}>
                  <div className="mixLayerBar">
                    <button className="mixEye" aria-pressed={layer.enabled}
                      aria-label={`Layer ${index + 1} visible`}
                      title={layer.enabled ? "Hide layer" : "Show layer"}
                      onClick={() => update(index, { enabled: !layer.enabled })}>
                      {layer.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <strong>
                      Layer {index + 1}
                      <small>{clip?.name || layer.clip}</small>
                    </strong>
                    <button aria-label={`Move layer ${index + 1} up`} disabled={index === 0}
                      onClick={() => move(index, -1)}><ArrowUp size={13} /></button>
                    <button aria-label={`Move layer ${index + 1} down`}
                      disabled={index === mix.layers.length - 1}
                      onClick={() => move(index, 1)}><ArrowDown size={13} /></button>
                    <button aria-label={`Remove layer ${index + 1}`}
                      onClick={() => change({ layers: mix.layers.filter((_, at) => at !== index) })}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <label>
                    Clip
                    <select aria-label={`Layer ${index + 1} clip`} value={layer.clip}
                      onChange={(e) => update(index, { clip: e.target.value })}>
                      {options.map((c) => (
                        <option key={c.id} value={c.id}>{c.name || c.id}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Blend mode
                    <select aria-label={`Layer ${index + 1} mode`} value={layer.mode}
                      onChange={(e) => update(index, { mode: e.target.value as MixLayerState["mode"] })}>
                      {single && <option value="crossfade">Crossfade</option>}
                      <option value="override">Override</option>
                      <option value="additive">Additive</option>
                    </select>
                  </label>
                  <label>
                    Blend weight <output>{Math.round(layer.weight * 100)}%</output>
                    <input aria-label={`Layer ${index + 1} weight`} type="range"
                      min="0" max="1" step="0.01" value={layer.weight}
                      onChange={(e) => update(index, {
                        weight: Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0,
                      })} />
                  </label>
                  <label>
                    Offset (s)
                    <input aria-label={`Layer ${index + 1} offset`} type="number" step="0.01"
                      value={layer.offset}
                      onChange={(e) => update(index, {
                        offset: Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0,
                      })} />
                  </label>
                  <small>Layer time · {(time + layer.offset).toFixed(3)} s</small>
                  {masks.length > 0 && (
                    <label>
                      Mask · {layer.mode === "crossfade" ? "both clips" : "this layer"}
                      <select aria-label={`Layer ${index + 1} mask`} value={layer.mask}
                        onChange={(e) => update(index, { mask: e.target.value })}>
                        <option value="">No extra mask</option>
                        {masks.map((m) => (
                          <option key={m.id} value={m.id}>{m.name || m.id}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              );
            })}
          </div>
          {mix.layers.length === 0 && (
            <p>Primary clip alone. Add a layer to mix another clip over it.</p>
          )}
          <button className="mixAdd" aria-label="Add layer" onClick={add}>
            <Plus size={14} /> Add layer
          </button>
        </>
      )}
    </aside>
  );
}
