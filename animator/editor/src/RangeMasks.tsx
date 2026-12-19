import { useState } from "react";
import type { AnimDocument, SlotRangeMask } from "./session/types";
import type { RangeMaskCommand } from "./session/commands";

type Props = {
  doc: AnimDocument;
  bone: string;
  /** Mask whose polygon handles the stage shows, if any. */
  selected?: string;
  select: (id?: string) => void;
  apply: (command: RangeMaskCommand) => void;
};

export function RangeMasks({ doc, bone, selected, select, apply }: Props) {
  const masks = doc.slot_range_masks ?? [];
  const [draft, edit] = useState<SlotRangeMask>();
  const [points, setPoints] = useState("");
  const slots = doc.slots;
  if (!slots.length) return <small>Add a slot before creating a range mask.</small>;

  function start(mask: SlotRangeMask) {
    select(mask.id);
    edit(mask);
    setPoints(mask.polygon.map(({ x, y }) => `${x}, ${y}`).join("\n"));
  }
  function create() {
    let n = 1;
    while (masks.some(m => m.id === `range_${n}`)) n++;
    const slot = slots.find(s => s.bone === bone) ?? slots[0];
    start({ id: `range_${n}`, name: `Range ${n}`, bone, invert: false,
      range: { first: slot.id, last: slot.id },
      polygon: [{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 0, y: 50 }] });
  }
  if (!draft) return <div className="rangeMasks">
    {masks.map(mask => <button key={mask.id} aria-pressed={mask.id === selected}
      onClick={() => start(mask)}>
      Edit {mask.name || mask.id} · {mask.range.first} – {mask.range.last}
    </button>)}
    <button onClick={create}>Add range mask</button>
  </div>;

  const { range, ...mask } = draft;
  const index = (id: string) => slots.findIndex(slot => slot.id === id);
  const first = index(range.first), last = index(range.last);
  const overlap = masks.find(m => m.id !== mask.id && index(m.range.first) <= last && index(m.range.last) >= first);
  const polygon = points.trim().split("\n").map(line => {
    const pair = line.split(",").map(s => s.trim() ? Number(s) : NaN);
    return { x: pair.length === 2 ? pair[0] : NaN, y: pair[1] };
  });
  const error = first > last ? "End slot must be at or after start in document order."
    : overlap ? `Range overlaps ${overlap.name || overlap.id}. Choose separate slots.`
    : polygon.length < 3 || polygon.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))
      ? "Enter at least three points, one x, y pair per line." : "";
  return <form className="rangeMask" onSubmit={e => {
    e.preventDefault();
    if (!error) apply({ type: "set_slot_range_mask", ...mask, ...range, polygon });
  }}>
    <label>Name<input value={mask.name} onChange={e => edit({ ...draft, name: e.target.value })} /></label>
    <label>Bone<select value={mask.bone} onChange={e => edit({ ...draft, bone: e.target.value })}>
      {doc.skeleton.nodes.map(n => <option key={n.id} value={n.id}>{n.name || n.id}</option>)}
    </select></label>
    {(["first", "last"] as const).map(key => <label key={key}>
      {key === "first" ? "Start slot" : "End slot"}
      <select value={range[key]} onChange={e => edit({ ...draft, range: { ...range, [key]: e.target.value } })}>
        {slots.map(s => <option key={s.id} value={s.id}>{s.id}</option>)}
      </select>
    </label>)}
    <label className="wide">Bone-local polygon (x, y per line)
      <textarea rows={4} value={points} onChange={e => setPoints(e.target.value)} />
    </label>
    <label className="wide"><input type="checkbox" checked={mask.invert}
      onChange={e => edit({ ...draft, invert: e.target.checked })} /> Invert</label>
    {error && <small className="wide" role="alert">{error}</small>}
    <button disabled={!!error}>Apply range mask</button>
    <div className="wide maskHint">Drag the polygon handles in the stage to move one vertex.</div>
    <button type="button" onClick={() => { edit(undefined); select(undefined); }}>Cancel</button>
    {masks.some(m => m.id === mask.id) && <button type="button" className="removeSlot"
      onClick={() => { apply({ type: "remove_slot_range_mask", id: mask.id }); select(undefined); }}>Remove range mask</button>}
  </form>;
}
