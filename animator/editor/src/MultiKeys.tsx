import { useLayoutEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, ClipboardPaste, Copy, Trash2, X } from "lucide-react";
import type { AnimDocument } from "./session/types";
import {
  EMPTY_KEY_CLIPBOARD, EMPTY_KEY_SELECTION, applyKeyBatch, clipKeyIds, copyKeys,
  keyId, keySelection, laneKeyIds, parseKeyId, planDeleteKeys, planMoveKeys,
  planPasteKeys, planRescaleKeys, planSnapKeys, rangeKeys, selectKeys, toggleKey,
  writtenKeyIds,
  type KeyBatchPlan, type KeyBatchTarget, type KeySelection, type TransformChannel,
} from "./keyBatch";
import { resolveShortcut } from "./shortcuts";
import "./multiKeys.css";

type Context = {
  doc: AnimDocument;
  session: KeyBatchTarget;
  revision: number;
  mutate: (action: () => void) => void;
  fps: number;
  choose: (channel: TransformChannel, time: number) => void;
  node: string;
  time_s: number;
  clip?: string;
};

type Modifiers = Pick<MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">;

export function useMultiKeys({
  doc, session, revision, mutate, fps, choose, node, time_s, clip = "",
}: Context) {
  const [picked, setPicked] = useState<{ clip: string; revision: number; selection: KeySelection }>();
  const [clipboard, setClipboard] = useState(EMPTY_KEY_CLIPBOARD);
  const clear = () => setPicked(undefined);
  const valid = picked?.clip === clip && picked.revision === revision;
  useLayoutEffect(() => {
    if (!valid) clear();
  }, [valid, clip, revision]);
  const selection = valid ? picked.selection : EMPTY_KEY_SELECTION;
  const { ids, anchor } = selection;
  const source = { clip, revision, ids };
  const byNode = useMemo(() => {
    const result = new Map<string, number[]>();
    for (const id of ids) {
      const ref = parseKeyId(id)!;
      if (!result.has(ref.node)) result.set(ref.node, []);
      result.get(ref.node)!.push(ref.time_s);
    }
    return result;
  }, [ids]);
  const identify = (channel: TransformChannel, time_s: number) => keyId({ clip, node, channel, time_s });
  const has = (channel: TransformChannel, time: number) => ids.includes(identify(channel, time));
  function single(channel: TransformChannel, time: number, next = revision) {
    const id = identify(channel, time);
    setPicked({ clip, revision: next, selection: keySelection([id], id) });
  }
  function pick(channel: TransformChannel, time: number, e: Modifiers) {
    choose(channel, time);
    const id = identify(channel, time);
    const add = e.ctrlKey || e.metaKey;
    if (e.shiftKey) {
      const start = anchor && parseKeyId(anchor);
      const sameLane = start && start.node === node && start.channel === channel;
      const order = sameLane ? laneKeyIds(doc, { clip, node, channel }) : clipKeyIds(doc, clip);
      setPicked({ clip, revision, selection: rangeKeys(selection, order, id, add ? "add" : "replace") });
    } else if (add) {
      setPicked({ clip, revision, selection: toggleKey(selection, id) });
    } else if (!ids.includes(id)) single(channel, time);
  }
  // A track summary dot addresses every channel keyed at that exact time.
  function pickTime(
    target: string,
    time: number,
    e?: Pick<MouseEvent, "ctrlKey" | "metaKey">,
  ) {
    const time_s = Number(time);
    if (!Number.isFinite(time_s)) return;
    const found = clipKeyIds(doc, clip).filter((id) => {
      const ref = parseKeyId(id);
      return !!ref && ref.node === target && ref.time_s === time_s;
    });
    if (!found.length) return;
    const add = !!e && (e.ctrlKey || e.metaKey);
    const merged = add
      ? selectKeys(selection, found, "add")
      : keySelection(found, found[found.length - 1]);
    setPicked({ clip, revision, selection: merged });
  }
  function commit(build: () => KeyBatchPlan) {
    mutate(() => {
      const plan = build();
      if (!plan.commands.length) return;
      const next = applyKeyBatch(session, plan, revision);
      // A timing scale leaves its pivot untouched; keep it in the selection.
      const removed = new Set(plan.removed.map(keyId));
      const keep = plan.kind === "paste" ? [] : ids.filter(id => !removed.has(id));
      const after = [...keep, ...writtenKeyIds(plan)];
      setPicked({ clip, revision: next, selection: keySelection(after, after[0]) });
    });
  }
  const shift = (frames: number) => commit(() => planMoveKeys(doc, { ...source, delta_s: frames / fps }));
  const scale = (
    factor: number,
    pivot: "earliest" | "playhead" = "earliest",
  ) => commit(() => {
    // Canonical key order is joint-first, not chronological across tracks.
    const anchor_s = pivot === "playhead"
      ? time_s
      : ids.reduce((min, id) => Math.min(min, parseKeyId(id)!.time_s), Infinity);
    return planRescaleKeys(doc, { ...source, factor, anchor_s });
  });
  // One batch, so aligning a selection with an audio marker is one undo step.
  const snap = (to_s: number) => {
    if (!ids.length) return;
    commit(() => planSnapKeys(doc, { ...source, to_s }));
  };
  const remove = () => commit(() => planDeleteKeys(doc, source));
  const copy = () => setClipboard(copyKeys(doc, source));
  const paste = () => commit(() => planPasteKeys(doc, { ...source, clipboard, playhead_s: time_s }));
  function shortcut(e: KeyboardEvent) {
    if (e.defaultPrevented || document.querySelector("dialog[open]") ||
        (e.target instanceof Element && e.target.closest("[role=textbox], [contenteditable]"))) return false;
    const action = e.key === "Escape" && ids.length ? "clearKeys" : resolveShortcut(e);
    let run: (() => void) | undefined;
    if (action === "clearKeys") run = clear;
    else if (action === "copyKeys" && ids.length && !window.getSelection()?.toString()) run = copy;
    else if (action === "pasteKeys" && clipboard.keys.length) run = paste;
    else if (action === "deleteKeys" && ids.length) run = remove;
    else if (action === "nudgeKeysBack" && ids.length) run = () => shift(-1);
    else if (action === "nudgeKeysForward" && ids.length) run = () => shift(1);
    if (!run) return false;
    e.preventDefault();
    run();
    return true;
  }
  return { count: ids.length, copied: clipboard.keys.length, byNode, single, pick,
    pickTime, has, shift, scale, snap, remove, copy, paste, clear, shortcut };
}

export type MultiKeys = ReturnType<typeof useMultiKeys>;

export function KeyToolbar({ multi }: { multi: MultiKeys }) {
  const [factor, setFactor] = useState("1.5");
  const [pivot, setPivot] = useState<"earliest" | "playhead">("earliest");
  const { count, copied, shift, scale, copy, paste, remove, clear } = multi;
  return (
    <div className="multiKeys" role="group" aria-label="Key editing">
      <strong aria-live="polite">{count} {count === 1 ? "key" : "keys"} selected</strong>
      <button title="Copy selected keys (Ctrl/⌘ C)" disabled={!count} onClick={copy}><Copy size={14} />Copy</button>
      <button title="Paste at playhead (Ctrl/⌘ V)" disabled={!copied} onClick={paste}><ClipboardPaste size={14} />Paste{copied ? ` (${copied})` : ""}</button>
      <button aria-label="Nudge keys left" title="Move one frame earlier" disabled={!count} onClick={() => shift(-1)}><ArrowLeft size={15} /></button>
      <button aria-label="Nudge keys right" title="Move one frame later" disabled={!count} onClick={() => shift(1)}><ArrowRight size={15} /></button>
      <select
        aria-label="Timing pivot"
        title="Frame holds the current playhead still; Earliest key holds the first selected time"
        value={pivot}
        onChange={e => setPivot(e.target.value as "earliest" | "playhead")}
      >
        <option value="earliest">Earliest key</option>
        <option value="playhead">Frame</option>
      </select>
      <input type="number" aria-label="Timing factor" min="0" step="0.1" value={factor} onChange={e => setFactor(e.target.value)} />×
      <button
        title={pivot === "playhead" ? "Scale time around the playhead frame" : "Scale time from earliest key"}
        disabled={count < 2 || !(+factor > 0) || +factor === 1}
        onClick={() => scale(+factor, pivot)}
      >Scale time</button>
      <button aria-label="Delete selected keys" title="Delete selected keys" disabled={!count} onClick={remove}><Trash2 size={14} /></button>
      <button aria-label="Clear key selection" title="Clear selection (Esc)" disabled={!count} onClick={clear}><X size={15} /></button>
      <span>Ctrl/⌘ click to toggle · Shift click for range</span>
    </div>
  );
}
