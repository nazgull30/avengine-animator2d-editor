import { useLayoutEffect, useState } from "react";
import { Diamond, Trash2 } from "lucide-react";
import type { Command, MeshKeyCommand } from "./session/commands";
import type { AnimDocument, Clip, Interpolation, SlotSample } from "./session/types";

/// Straight RGBA tint typed for the editor's color and opacity controls.
type Tint = { r: number; g: number; b: number; a: number };
const WHITE: Tint = { r: 1, g: 1, b: 1, a: 1 };

function hexOf({ r, g, b }: Tint) {
  const channel = (value: number) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

function tintOf(hex: string, alpha: number, fallback: Tint): Tint {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return fallback;
  return {
    r: parseInt(hex.slice(1, 3), 16) / 255,
    g: parseInt(hex.slice(3, 5), 16) / 255,
    b: parseInt(hex.slice(5, 7), 16) / 255,
    a: Math.min(1, Math.max(0, alpha)),
  };
}
// A null key removes the entry; a key with a null attachment explicitly hides it.
function change<K extends { time_s: number }>(
  tracks: { slot: string; keys: K[] }[],
  slot: string,
  time: number,
  key: K | null,
) {
  const track = tracks.find((t) => t.slot === slot);
  const keys = track?.keys.filter((k) => k.time_s !== time) ?? [];
  if (key) keys.push(key);
  keys.sort((a, b) => a.time_s - b.time_s);
  if (!keys.length) return tracks.filter((t) => t !== track);
  if (!track) return [...tracks, { slot, keys }];
  return tracks.map((t) => (t === track ? { ...t, keys } : t));
}

function label({ id, name }: { id: string; name: string }) {
  return name && name !== id ? `${name} · ${id}` : id;
}

type Props = {
  doc: AnimDocument;
  clip: Clip;
  bone: string;
  skin: string;
  samples: SlotSample[];
  revision: number;
  time: number;
  pause: () => void;
  seek: (time: number) => void;
  commit: (clip: Clip) => void;
  previewMesh: (command?: MeshKeyCommand) => void;
  apply: (command: Command) => void;
  editMesh: (command: MeshKeyCommand) => void;
};

export function SlotKeys({
  doc,
  clip,
  bone,
  skin,
  samples,
  revision,
  time,
  pause,
  seek,
  previewMesh,
  editMesh,
  apply,
  commit,
}: Props) {
  const [selected, select] = useState("");
  const slots = doc.slots.filter((s) => s.bone === bone);
  const slot = slots.find((s) => s.id === selected) ?? slots[0];
  if (!slot) return null;
  const { id } = slot;
  const sample = samples.find((s) => s.id === id);
  const layer = doc.layers.find((l) => l.id === slot.layer);
  if (!layer || !sample) return null;
  const excluded = (maskId: string | null) => {
    const mask = doc.masks.find((m) => m.id === maskId);
    return mask && mask.slots.includes(id) === mask.invert;
  };
  const blocked = layer.locked
    ? "Layer locked"
    : excluded(clip.mask)
      ? "Excluded by clip mask"
      : excluded(layer.mask)
        ? "Excluded by layer mask"
        : "";
  const attachments =
    doc.skins.find((s) => s.id === skin)?.slots.find((s) => s.slot === id)
      ?.attachments ?? [];
  const mesh = attachments.find((a) => a.id === sample.attachment_id);
  const art = clip.attachment_tracks.find((t) => t.slot === id)?.keys ?? [];
  const order = clip.draw_order_tracks.find((t) => t.slot === id)?.keys ?? [];
  const rows = [
    ...art.map((k) => ({
      time: k.time_s,
      channel: "Attachment" as const,
      value: k.attachment ?? "Hide",
    })),
    ...order.map((k) => ({
      time: k.time_s,
      channel: "Order" as const,
      value: String(k.draw_order),
    })),
  ].sort((a, b) => a.time - b.time);
  function edit(channel: "Attachment" | "Order", at: number, value?: string) {
    if (blocked) return;
    if (channel === "Attachment") {
      commit({
        ...clip,
        attachment_tracks: change(
          clip.attachment_tracks,
          id,
          at,
          value === undefined
            ? null
            : { time_s: at, attachment: value || null },
        ),
      });
    } else {
      commit({
        ...clip,
        draw_order_tracks: change(
          clip.draw_order_tracks,
          id,
          at,
          value === undefined
            ? null
            : { time_s: at, draw_order: Number(value) },
        ),
      });
    }
  }
  const action = (channel: string) => {
    const keyed = rows.some((r) => r.channel === channel && r.time === time);
    const label = `${keyed ? "Change" : "Add"} ${channel.toLowerCase()} key`;
    return (
      <button aria-label={label} title={label} disabled={!!blocked}>
        <Diamond size={12} fill={keyed ? "currentColor" : "none"} />
        {keyed ? "Change" : "Key"}
      </button>
    );
  };
  return (
    <section
      className="properties slotKeys"
      aria-label="Slot keys"
      onFocus={pause}
    >
      <h3>
        Slot keys <small>{rows.length}</small>
      </h3>
      <label>
        Slot
        <select value={id} onChange={(e) => select(e.target.value)}>
          {slots.map((s) => (
            <option key={s.id} value={s.id}>
              {label(s)}
            </option>
          ))}
        </select>
      </label>
      {blocked && <small>{blocked}</small>}
      {!layer.visible && <small>Layer hidden</small>}
      <div key={JSON.stringify([id, skin, time, revision])}>
        {(["Attachment", "Order"] as const).map((channel) => (
          <form
            key={channel}
            onSubmit={(e) => {
              e.preventDefault();
              edit(
                channel,
                time,
                String(new FormData(e.currentTarget).get("value")),
              );
            }}
          >
            <label>
              {channel}
              {channel === "Attachment" ? (
                <select
                  name="value"
                  defaultValue={sample.attachment_id ?? ""}
                  disabled={!!blocked}
                >
                  <option value="">Hide</option>
                  {attachments.map((a) => (
                    <option key={a.id} value={a.id}>
                      {label(a)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  name="value"
                  type="number"
                  required
                  min={-2147483648}
                  max={2147483647}
                  defaultValue={sample.draw_order}
                  disabled={!!blocked}
                />
              )}
            </label>
            {action(channel)}
          </form>
        ))}
      </div>
      {rows.map((r) => (
        <div className="slotKeyRow" key={`${r.channel}:${r.time}`}>
          <button
            aria-current={r.time === time}
            title={`${r.time}s · ${r.channel}: ${r.value}`}
            onClick={() => seek(r.time)}
          >
            <span>{Number(r.time.toFixed(5))}s</span>
            <span>
              {r.channel === "Order" ? "Order " : ""}
              {r.value}
            </span>
          </button>
          <button
            disabled={!!blocked}
            aria-label={`Delete ${r.channel.toLowerCase()} key at ${r.time}s`}
            onClick={() => edit(r.channel, r.time)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      ))}
      <TintKeys
        key={`tint:${id}`}
        doc={doc}
        clip={clip}
        slot={id}
        darkStatic={!!slot.dark_tint}
        sample={sample}
        time={time}
        blocked={!!blocked}
        seek={seek}
        apply={apply}
      />
      {mesh?.kind.kind === "mesh" && (
        <MeshKeys key={mesh.id} attachment={mesh.id} count={mesh.kind.vertices.length}
          {...{ clip, time, revision, seek, previewMesh, editMesh }} disabled={!!blocked} />
      )}
    </section>
  );
}

function MeshKeys({ attachment, count, clip, time, revision, seek, previewMesh, editMesh, disabled }:
  Pick<Props, "clip" | "time" | "revision" | "seek" | "previewMesh" | "editMesh"> &
  { attachment: string; count: number; disabled: boolean }) {
  const [vertex, select] = useState(0);
  const [error, report] = useState("");
  const keys = clip.mesh_deform_tracks?.find(t => t.attachment === attachment)?.keys ?? [];
  const current = keys.find(k => k.time_s === time);
  const offset = current?.offsets.find(o => o.vertex === vertex)?.offset;
  const target = { clip: clip.id, attachment };
  // Drafts belong to one vertex at one playhead position, never to history.
  useLayoutEffect(() => {
    report("");
    return () => previewMesh();
  }, [revision, time, vertex]);
  function candidate(form: HTMLFormElement): MeshKeyCommand {
    const data = new FormData(form);
    const offset = { x: Number(data.get("x")), y: Number(data.get("y")) };
    return { type: "set_mesh_deform_key", ...target, time_s: time, offsets: [{ vertex, offset }] };
  }
  return (
    <div role="group" aria-label="Mesh deformation">
      <h3>Mesh deformation <small>{keys.length}</small></h3>
      <label>Vertex
        <select value={vertex} disabled={disabled} onChange={e => select(Number(e.target.value))}>
          {Array.from({ length: count }, (_, i) => <option key={i}>{i}</option>)}
        </select>
      </label>
      <small>Local offsets from rest · {time.toFixed(3)}s</small>
      <form key={`${revision}:${time}:${vertex}`} onChange={e => {
        const form = e.currentTarget;
        try {
          previewMesh(form.checkValidity() ? candidate(form) : undefined);
          report("");
        } catch (err) {
          previewMesh();
          report(String(err));
        }
      }} onSubmit={e => {
        e.preventDefault();
        editMesh(candidate(e.currentTarget));
      }} onReset={() => { previewMesh(); report(""); }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {(["x", "y"] as const).map(axis => (
            <label key={axis}>Offset {axis.toUpperCase()}
              <input name={axis} type="number" step="any" required disabled={disabled}
                defaultValue={offset?.[axis] ?? 0} />
            </label>
          ))}
        </div>
        <div>
          <button disabled={disabled || !!error}>{current ? "Update" : "Set key"}</button>
          <button type="reset" disabled={disabled}>Cancel</button>
        </div>
      </form>
      {error && <small role="alert">{error}</small>}
      {current && <form key={`move:${time}`} onSubmit={e => {
        e.preventDefault();
        const to_time_s = Number(new FormData(e.currentTarget).get("destination"));
        if (to_time_s !== time) editMesh({ type: "move_mesh_deform_key", ...target, from_time_s: time, to_time_s });
      }}>
        <label>Move to (s)
          <input type="number" name="destination" step="any" min={0} max={clip.duration_s}
            defaultValue={time} required disabled={disabled} />
        </label>
        <button disabled={disabled}>Move</button>
      </form>}
      {keys.map(k => (
        <div className="slotKeyRow" key={k.time_s}>
          <button aria-current={k.time_s === time} onClick={() => seek(k.time_s)}>
            <span>{k.time_s}s</span><span>{k.offsets.length} offsets</span>
          </button>
          <button disabled={disabled} aria-label={`Delete mesh key at ${k.time_s}s`}
            onClick={() => editMesh({ type: "remove_mesh_deform_key", ...target, time_s: k.time_s })}>
            <Trash2 size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

const LAYERS = ["Light", "Dark"] as const;
type TintLayer = (typeof LAYERS)[number];
const layerColors: Record<TintLayer, string> = {
  Light: "#fac371",
  Dark: "#89b6ff",
};
const CUBIC: Interpolation = {
  mode: "cubic_bezier",
  control1: { x: 0.42, y: 0 },
  control2: { x: 0.58, y: 1 },
};

function interpolationOf(mode: string): Interpolation {
  if (mode === "stepped") return { mode: "stepped" };
  if (mode === "cubic_bezier") return CUBIC;
  return { mode: "linear" };
}

/// Two-color tint authoring: one key per tint end at the playhead plus both
/// ordered key lists. Values are straight RGBA; the runtime interpolates them,
/// so the stage shows the evaluated palette map without an extra preview pass.
/// A key addresses its layer explicitly, so a light key and a dark key at the
/// same time stay independent. Every write is one store command and one undo
/// step; `reset_slot_tint` is scoped to both ends and every clip and therefore
/// stays a separate, explicit action.
function TintKeys({
  doc,
  clip,
  slot,
  darkStatic,
  sample,
  time,
  blocked,
  seek,
  apply,
}: {
  doc: AnimDocument;
  clip: Clip;
  slot: string;
  darkStatic: boolean;
  sample: SlotSample;
  time: number;
  blocked: boolean;
  seek: (time: number) => void;
  apply: (command: Command) => void;
}) {
  const [layer, choose] = useState<TintLayer>("Light");
  const tracks = clip.color_tracks ?? [];
  const trackOf = (end: TintLayer) =>
    tracks.find(
      (track) => track.slot === slot && (track.layer ?? "Light") === end,
    );
  const keys = trackOf(layer)?.keys ?? [];
  const current = keys.find((key) => key.time_s === time);
  const shown =
    (layer === "Dark" ? sample.dark_tint ?? sample.tint : sample.tint) ??
    current?.color ??
    WHITE;
  const locks = doc.locked_color_keys ?? [];
  const lockOf = (end: TintLayer, at: number) =>
    locks.find(
      (lock) =>
        lock.clip === clip.id &&
        lock.slot === slot &&
        lock.layer === end &&
        lock.time_s === at,
    );
  const locked = !!lockOf(layer, time);
  const readOnly = blocked || locked;
  const countOf = (end: TintLayer) => trackOf(end)?.keys.length ?? 0;
  function key(color: Tint, interpolation: Interpolation) {
    apply({
      type: "set_slot_color_key",
      clip: clip.id,
      slot,
      layer,
      time_s: time,
      color,
      interpolation,
    });
  }
  function remove(end: TintLayer, at: number) {
    apply({
      type: "remove_slot_color_key",
      clip: clip.id,
      slot,
      layer: end,
      time_s: at,
    });
  }
  function toggleLock(end: TintLayer, at: number) {
    const held = lockOf(end, at);
    const target = { clip: clip.id, slot, layer: end, time_s: at };
    apply({
      type: "set_locked_color_keys",
      keys: held
        ? locks.filter((lock) => lock !== held)
        : locks.filter(
            (lock) =>
              !(
                lock.clip === target.clip &&
                lock.slot === target.slot &&
                lock.layer === target.layer &&
                lock.time_s === target.time_s
              ),
          ).concat(target),
    });
  }
  return (
    <div role="group" aria-label="Slot tint">
      <h3>
        Slot tint <small>{countOf("Light") + countOf("Dark")}</small>
      </h3>
      <div role="group" aria-label="Tint end">
        {LAYERS.map((end) => (
          <button
            key={end}
            type="button"
            aria-pressed={layer === end}
            onClick={() => choose(end)}
          >
            <span style={{ color: layerColors[end] }}>◆</span>
            {end}
            <small>{countOf(end)}</small>
          </button>
        ))}
      </div>
      <small>
        Straight RGBA palette ends · {layer} · {time.toFixed(3)}s
      </small>
      {layer === "Dark" && !darkStatic && (
        <small>
          No dark setup color: the dark end follows the light end until you
          set one in Setup → Slots.
        </small>
      )}
      <form
        key={`${clip.id}:${slot}:${layer}:${time}:${current ? "key" : "new"}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (readOnly) return;
          const form = new FormData(event.currentTarget);
          key(
            tintOf(
              String(form.get("color")),
              Number(form.get("alpha")),
              shown,
            ),
            interpolationOf(String(form.get("interpolation"))),
          );
        }}
        onReset={() => {
          if (!blocked && current) remove(layer, current.time_s);
        }}
      >
        <label>
          Color
          <input
            name="color"
            type="color"
            defaultValue={hexOf(shown)}
            disabled={readOnly}
          />
        </label>
        <label>
          Opacity
          <input
            name="alpha"
            type="number"
            step="any"
            min={0}
            max={1}
            required
            defaultValue={shown.a}
            disabled={readOnly}
          />
        </label>
        <label>
          Interpolation
          <select
            name="interpolation"
            defaultValue={current?.interpolation.mode ?? "linear"}
            disabled={readOnly}
          >
            <option value="linear">Linear</option>
            <option value="stepped">Stepped</option>
            <option value="cubic_bezier">Cubic</option>
          </select>
        </label>
        <button disabled={readOnly}>
          {current ? "Update key" : "Key tint"}
        </button>
        {current && !locked && (
          <button type="reset" disabled={blocked}>
            Remove key
          </button>
        )}
      </form>
      {current && (
        <button
          type="button"
          aria-pressed={locked}
          aria-label={`${locked ? "Unlock" : "Lock"} ${layer} tint key at ${time}s`}
          onClick={() => toggleLock(layer, time)}
        >
          {locked ? "Unlock key" : "Lock key"}
        </button>
      )}
      {keys.length > 0 && (
        <button
          type="button"
          disabled={blocked}
          aria-label={`Clear ${layer} tint track`}
          onClick={() =>
            apply({
              type: "batch",
              commands: keys.map((entry) => ({
                type: "remove_slot_color_key" as const,
                clip: clip.id,
                slot,
                layer,
                time_s: entry.time_s,
              })),
            })
          }
        >
          Clear {layer} track
        </button>
      )}
      {keys.map((entry) => {
        const held = !!lockOf(layer, entry.time_s);
        return (
          <div className="slotKeyRow" key={entry.time_s}>
            <button
              aria-current={entry.time_s === time}
              onClick={() => seek(entry.time_s)}
            >
              <span>{Number(entry.time_s.toFixed(5))}s</span>
              <span>
                {hexOf(entry.color)} · a {Number(entry.color.a.toFixed(3))} ·{" "}
                {entry.interpolation.mode}
              </span>
            </button>
            <button
              aria-pressed={held}
              aria-label={`${held ? "Unlock" : "Lock"} ${layer} tint key at ${entry.time_s}s`}
              onClick={() => toggleLock(layer, entry.time_s)}
            >
              {held ? "Unlock" : "Lock"}
            </button>
            <button
              disabled={blocked || held}
              aria-label={`Delete ${layer} tint key at ${entry.time_s}s`}
              onClick={() => remove(layer, entry.time_s)}
            >
              <Trash2 size={13} />
            </button>
          </div>
        );
      })}
      <div role="group" aria-label="Slot tint scope">
        {darkStatic && (
          <button
            type="button"
            disabled={blocked}
            aria-label="Remove dark tint"
            onClick={() =>
              apply({ type: "set_slot_dark_tint", slot, dark_tint: null })
            }
          >
            Remove dark end
          </button>
        )}
        <button
          type="button"
          disabled={blocked}
          aria-label="Reset slot tint in all clips"
          onClick={() => apply({ type: "reset_slot_tint", slot })}
        >
          Reset tint everywhere
        </button>
        <small>
          Reset clears this slot's light and dark setup colors and every light
          and dark key in all {doc.clips.length} clips as one undo step. Use
          Remove dark end to drop only the dark setup color.
        </small>
      </div>
    </div>
  );
}
