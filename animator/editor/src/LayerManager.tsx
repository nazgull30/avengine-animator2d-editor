import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, Eye, EyeOff, Layers, Lock, Plus, X } from "lucide-react";
import type { AnimDocument, Clip, Mask } from "./session/types";
import {
  assignClipMask, assignLayerMask, createLayer, createMask, editMask,
  LayerOpsError, removeLayer, removeMask, renameLayer, reorderLayer,
  setLayerLocked, setLayerVisible,
} from "./layers";

type Props = {
  doc: AnimDocument;
  revision: number;
  clip?: Clip;
  pause: () => void;
  commit: (next: AnimDocument) => void;
};

export function LayerManager(props: Props) {
  const [open, show] = useState(false);
  return <>
    <button className="layerLaunch" title="Layers and masks" aria-label="Layers and masks"
      aria-haspopup="dialog" onClick={() => { props.pause(); show(true); }}>
      <Layers size={16} />
    </button>
    {open && createPortal(<Manager {...props} close={() => show(false)} />, document.body)}
  </>;
}

function Manager({ doc, clip, revision, commit, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const [target, select] = useState({ kind: "layer", id: doc.layers[0]?.id ?? "" });
  const [error, report] = useState("");
  const layer = doc.layers.find(l => l.id === target.id);
  const index = layer ? doc.layers.indexOf(layer) : -1;
  const mask = doc.masks.find(m => m.id === target.id);
  // A revision or selection can replace the focused form. Keep keyboard
  // navigation inside the dialog even after that control has unmounted.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) dialog.current?.focus();
  }, [revision, target]);
  function choose(kind: string, id = "") {
    report("");
    select({ kind, id });
  }
  function apply(operation: () => AnimDocument) {
    report("");
    try {
      const next = operation();
      if (next === doc) return;
      commit(next);
      if (next.layers.length > doc.layers.length) choose("layer", next.layers[doc.layers.length].id);
      if (next.layers.length < doc.layers.length) choose("layer", next.layers[0]?.id);
      if (next.masks.length > doc.masks.length) choose("mask", next.masks[doc.masks.length].id);
      if (next.masks.length < doc.masks.length) choose("mask", next.masks[0]?.id);
    } catch (e) {
      const help = e instanceof LayerOpsError && (
        e.code === "layer_locked" ? "Unlock the layer first." :
        e.code === "layer_in_use" ? "Move its slots in Setup before deleting." :
        e.code === "mask_in_use" ? "Clear the assignment on the layer or active clip first." : ""
      );
      report(`${e instanceof Error ? e.message : String(e)} ${help || ""}`);
    }
  }
  const assignment = (label: string, value: string | null, change: (id: string | null) => AnimDocument) => (
    <label>{label}
      <select aria-label={label} value={value ?? ""} onChange={e => apply(() => change(e.target.value || null))}>
        <option value="">No mask</option>
        {doc.masks.map(m => <option key={m.id} value={m.id}>{m.name} · {m.id}</option>)}
      </select>
    </label>
  );
  return (
    <dialog ref={dialog} className="layerManager" aria-label="Layers and masks" onCancel={close}>
      <div className="lmBar"><Layers size={17} /><strong>Layers and masks</strong>
        <button aria-label="Close layers and masks" onClick={close}><X size={16} /></button>
      </div>
      <div className="lmBody">
        <div className="lmList">
          <div className="lmBar">Layers · back to front
            <button aria-label="New layer" title="New layer" onClick={() => choose("layer")}><Plus size={16} /></button>
          </div>
          {doc.layers.map(l => <button key={l.id} aria-pressed={target.kind === "layer" && l === layer}
            onClick={() => choose("layer", l.id)}>
            {l.visible ? <Eye size={14} aria-label="Visible" /> : <EyeOff size={14} aria-label="Hidden" />}
            <span>{l.name}<small>{l.id}</small></span>{l.locked && <Lock size={14} aria-label="Locked" />}
          </button>)}
          <div className="lmBar">Masks
            <button aria-label="New mask" title="New mask" onClick={() => choose("mask")}><Plus size={16} /></button>
          </div>
          {doc.masks.map(m => <button key={m.id} aria-pressed={target.kind === "mask" && m === mask}
            onClick={() => choose("mask", m.id)}><span>{m.name}<small>{m.id}</small></span></button>)}
        </div>
        <div className="lmDetails">
          {target.kind === "layer" ? <>
            <form key={JSON.stringify([revision, target])} onSubmit={e => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get("name"));
              apply(() => layer ? renameLayer(doc, { layer: layer.id, name }) : createLayer(doc, { name }));
            }}>
              <label>Layer name<input name="name" defaultValue={layer?.name} /></label>
              <button className="lmSave">{layer ? "Rename layer" : "Create layer"}</button>
            </form>
            {layer && <>
              <div className="lmBar">
                <label><input type="checkbox" checked={layer.visible} onChange={() => apply(() =>
                  setLayerVisible(doc, { layer: layer.id, visible: !layer.visible }))} /> Visible</label>
                <label><input type="checkbox" checked={layer.locked} onChange={() => apply(() =>
                  setLayerLocked(doc, { layer: layer.id, locked: !layer.locked }))} /> Locked</label>
              </div>
              <div className="lmBar">
                <button disabled={!index} onClick={() => apply(() => reorderLayer(doc, { layer: layer.id, index: index - 1 }))}>
                  <ArrowUp size={14} /> Move back</button>
                <button disabled={index === doc.layers.length - 1} onClick={() => apply(() => reorderLayer(doc, { layer: layer.id, index: index + 1 }))}>
                  <ArrowDown size={14} /> Move forward</button>
              </div>
              {assignment("Layer mask", layer.mask, id => assignLayerMask(doc, { layer: layer.id, mask: id }))}
              <small>Only allowed slots render. Locking protects edits, not playback.</small>
              <button className="lmDelete" onClick={() => apply(() => removeLayer(doc, { layer: layer.id }))}>Delete layer</button>
            </>}
          </> : <MaskForm key={JSON.stringify([revision, target])} {...{ doc, mask, apply }} />}
        </div>
      </div>
      {error && <div role="alert">{error}</div>}
      {clip && <div className="lmClip">
        {assignment("Active clip mask", clip.mask, id => assignClipMask(doc, { clip: clip.id, mask: id }))}
        <small>{clip.name} · {clip.id} — excluded joints use local transforms.</small>
      </div>}
    </dialog>
  );
}

function MaskForm({ doc, mask, apply }: {
  doc: AnimDocument;
  mask?: Mask;
  apply: (operation: () => AnimDocument) => void;
}) {
  const [nodes, setNodes] = useState(mask?.nodes ?? []);
  const [slots, setSlots] = useState(mask?.slots ?? []);
  function members(label: string, items: { id: string; name: string }[], ids: string[], update: (ids: string[]) => void) {
    return <fieldset><legend>{label} · {ids.length}</legend><div>
      {items.map(({ id, name }) => <label key={id}>
        <input type="checkbox" checked={ids.includes(id)} onChange={e =>
          update(e.target.checked ? [...ids, id] : ids.filter(other => other !== id))} />
        <span>{name}<small>{id}</small></span>
      </label>)}
    </div></fieldset>;
  }
  return <form className="lmMask" onSubmit={e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const fields = { name: String(data.get("name")), invert: data.has("invert"), nodes };
    // Do not request a slot membership edit for a rename or inversion on a locked layer.
    const unchanged = mask && slots.length === mask.slots.length && slots.every((id, i) => id === mask.slots[i]);
    apply(() => mask ? editMask(doc, { mask: mask.id, ...fields, ...(unchanged ? {} : { slots }) })
      : createMask(doc, { ...fields, slots }));
  }}>
    <label>Mask name<input name="name" defaultValue={mask?.name} /></label>
    <label><input type="checkbox" name="invert" defaultChecked={mask?.invert} /> Invert membership</label>
    <div className="lmMembers">
      {members("Joints", doc.skeleton.nodes, nodes, setNodes)}
      {members("Slots", doc.slots, slots, setSlots)}
    </div>
    <div className="lmBar">
      {mask && <button type="button" className="lmDelete" onClick={() => apply(() => removeMask(doc, { mask: mask.id }))}>Delete mask</button>}
      <button className="lmSave">{mask ? "Save mask" : "Create mask"}</button>
    </div>
  </form>;
}
