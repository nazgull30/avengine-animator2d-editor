import { useState } from "react";
import { Diamond, Trash2 } from "lucide-react";
import type { AnimDocument, Clip, SlotSample } from "./session/types";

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
    </section>
  );
}
