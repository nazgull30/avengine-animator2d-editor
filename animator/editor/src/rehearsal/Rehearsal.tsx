import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, Columns2, ListVideo, Pause, Play, Plus, RotateCcw, Trash2, X } from "lucide-react";
import type { ImageAssets } from "../imageAssets";
import type { Clip, Sample } from "../session/types";
import {
  comparePlayhead,
  compileSequence,
  frameAt,
  sampleComparison,
  type ComparisonPlan,
  type RehearsalFrame,
  type RehearsalEasing,
  type RehearsalSampler,
} from "./clock";
import { Monitor } from "./Monitor";
import type { RehearsalSide } from "./capture";
import "./rehearsal.css";

export type RehearsalContext = {
  session: RehearsalSampler & {
    /** Current document as RON, for the offscreen preview renderer. */
    exportRon(): { document: string };
    /** Snapshot of the loaded document, for its pixels-per-unit and bones. */
    snapshot(): {
      document: {
        units?: { pixels_per_unit?: number };
        skeleton: { nodes: { id: string; length: number | null }[] };
      };
    };
  };
  images: ImageAssets;
  skin: string;
  revision: number;
  pause: () => void;
};
type Props = RehearsalContext & { clips: Clip[]; primary?: Clip };
type Mode = "Transitions" | "Compare";
const modes = ["Transitions", "Compare"] as const;
const icon = { Transitions: ListVideo, Compare: Columns2 };
const seconds = (value: number) => `${value.toFixed(3)} s`;
const timed = (c: Clip) => ({ clip: c.id, duration_s: c.duration_s, looping: c.looping });

export function Rehearsal(props: Props) {
  const [open, show] = useState<Mode>();
  const clips = props.clips.filter(c => c.duration_s > 0);
  return <div className="rhLaunch" onKeyDown={e => e.stopPropagation()}>
    {modes.map(mode => {
      const Icon = icon[mode];
      return <button key={mode} aria-haspopup="dialog" onClick={() => {
        props.pause();
        show(mode);
      }}><Icon />{mode}</button>;
    })}
    {open && createPortal(<Studio {...props} clips={clips} initial={open} close={() => show(undefined)} />, document.body)}
  </div>;
}

function slot(clip: Clip, key: number) {
  return { clip, key, fade: "0.2", easing: "smooth" as RehearsalEasing };
}

/** Evaluation plan one clean clip is sampled with at the playhead. */
function clipPlan(skin: string, clip: string) {
  return JSON.stringify({ skin, pose: null, clip, layers: [], crossfade: null });
}

/**
 * Evaluation plan for a crossfade pair: the outgoing clip sits at the playhead
 * and the incoming clip is offset onto it, exactly like the rehearsal clock's
 * own `crossfade` call, so the rendered pose and the reported blend agree.
 */
function blendPlan(
  skin: string,
  from: string,
  to: string,
  offset_s: number,
  weight: number,
) {
  return JSON.stringify({
    skin,
    pose: null,
    clip: from,
    layers: [],
    crossfade: { clip: to, offset_s, weight, mask: null },
  });
}

/** One side of the monitor from one resolved rehearsal frame. */
function frameSide(skin: string, frame: RehearsalFrame): RehearsalSide {
  const [from, to] = frame.layers;
  if (!to || !(to.weight > 0 && to.weight < 1))
    return { plan: clipPlan(skin, from.clip), time_s: from.local_time_s };
  return {
    plan: blendPlan(
      skin,
      from.clip,
      to.clip,
      to.local_time_s - from.local_time_s,
      to.weight,
    ),
    time_s: from.local_time_s,
  };
}

function Studio({ initial, close, clips, primary, session, images, skin, revision }: Props & { initial: Mode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const first = primary && clips.includes(primary) ? primary : clips[0];
  const second = clips.find(c => c !== first) ?? first;
  const [mode, switchMode] = useState(initial);
  const [rows, setRows] = useState(() => [slot(first, 0), slot(second, 1)]);
  const next = useRef(2);
  const [add, pick] = useState(first);
  const [a, setA] = useState(first), [b, setB] = useState(second);
  const [absolute, setAbsolute] = useState(false), [offset, setOffset] = useState("0");
  const [bones, setBones] = useState(false);
  const [time, seek] = useState(0), [running, run] = useState(false);
  const comparing = mode === "Compare";
  const sequence = useMemo(() => compileSequence(rows.map(({ clip, fade, easing }, i) => ({
    clip: clip.id, duration_s: clip.duration_s, easing, fade_in_s: i ? Math.max(0, Number(fade)) : 0,
  }))), [rows]);
  const duration = comparing ? a.duration_s : sequence.duration_s;
  const group = JSON.stringify(comparing ? [mode, a.id, b.id] : [mode, ...rows.map(r => r.clip.id)]);
  const labels = useMemo(() => {
    const names = clips.map(c => c.name || c.id);
    return new Map(clips.map((c, i) => [c.id, names.indexOf(names[i]) === names.lastIndexOf(names[i])
      ? names[i] : `${names[i]} · ${c.id}`]));
  }, [clips]);
  function select(label: string, value: Clip, change: (c: Clip) => void) {
    return <select aria-label={label} value={value.id} onChange={e => change(clips[e.target.selectedIndex])}>
      {clips.map(c => <option key={c.id} value={c.id}>{labels.get(c.id)}</option>)}
    </select>;
  }
  function scrub(t: number) { run(false); seek(t); }
  function edit(nextRows: typeof rows) {
    scrub(0);
    setRows(nextRows);
  }
  function move(i: number, step: number) {
    const copy = rows.slice();
    copy.splice(i + step, 0, ...copy.splice(i, 1));
    edit(copy);
  }
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // Removing a focused row can send subsequent keys to the document body.
    const guard = (e: KeyboardEvent) => {
      if (e.target === document.body && el.open) e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", guard, true);
    return () => {
      window.removeEventListener("keydown", guard, true);
      el.close();
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let request = requestAnimationFrame(tick);
    function tick(now: number) {
      const elapsed = Math.max(0, now - last) / 1000;
      last = now;
      seek(t => Math.min(duration, t + elapsed));
      request = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(request);
  }, [duration, running]);
  useEffect(() => { if (time >= duration) run(false); }, [time, duration]);

  /** Document text, pixels-per-unit and bone lengths the monitor renders with. */
  const source = useMemo(() => {
    try {
      return {
        ron: session.exportRon().document,
        pixelsPerUnit: session.snapshot().document.units?.pixels_per_unit ?? 1,
        skeleton: session.snapshot().document.skeleton.nodes.map((node) => ({
          id: node.id,
          length: node.length ?? null,
        })),
      };
    } catch {
      return { ron: "", pixelsPerUnit: 1, skeleton: [] };
    }
  }, [session, revision]);

  const preview = useMemo((): {
    samples?: readonly Sample[];
    sides: readonly RehearsalSide[];
    frame?: RehearsalFrame;
    plan?: ComparisonPlan;
    error?: string;
  } => {
    try {
      const stage = { skin, pose: null };
      if (!comparing) {
        const frame = frameAt(sequence, time, stage, session);
        return { samples: [frame.sample], sides: [frameSide(skin, frame)], frame };
      }
      const plan = comparePlayhead(timed(a), timed(b), time, absolute
        ? { mode: "seconds", offset_s: Number(offset) } : { mode: "normalized" });
      const pair = sampleComparison(plan, stage, session);
      return {
        samples: [pair.primary, pair.secondary],
        sides: [
          { plan: clipPlan(skin, a.id), time_s: plan.primary.time_s },
          { plan: clipPlan(skin, b.id), time_s: plan.secondary.time_s },
        ],
        plan,
      };
    } catch (e) { return { sides: [], error: String(e) }; }
  }, [skin, comparing, sequence, time, session, a, b, absolute, offset]);
  const { frame, plan } = preview;
  return <dialog ref={dialog} className="rhStudio" aria-label="Clip rehearsal" onCancel={close}
    onKeyDown={e => e.stopPropagation()}>
    <div className="rhHeader">
      <strong>Rehearsal</strong>
      <div className="rhTabs">{modes.map(m => <button key={m} aria-pressed={mode === m}
        onClick={() => { if (mode !== m) { scrub(0); switchMode(m); } }}>{m}</button>)}</div>
      <button aria-label="Close rehearsal" onClick={close}><X /></button>
    </div>
    <div className={'rhWorkspace' + (comparing ? ' rhCompare' : '')}>
      <div className="rhViewer">
        {comparing && <div className="rhPair">{[a, b].map((c, i) => {
          const side = i ? plan?.secondary : plan?.primary;
          return <div key={i}><b>{i ? 'B' : 'A'}</b>
            {select(i ? 'Clip B' : 'Clip A', c, value => {
              if (i) { run(false); setB(value); } else { scrub(0); setA(value); }
            })}
            {side && <output>{seconds(side.time_s)} · {Math.round(side.progress * 100)}%</output>}
          </div>;
        })}</div>}
        {preview.samples ? <Monitor images={images} ron={source.ron} skin={skin}
            pixelsPerUnit={source.pixelsPerUnit} skeleton={source.skeleton}
            sides={preview.sides} samples={preview.samples} group={group} bones={bones} />
          : <p role="alert">{preview.error}</p>}
        <div className="rhCaption">
          <span>{frame ? frame.layers.map(l => `${labels.get(l.clip)} ${Math.round(l.weight * 100)}%`).join(' → ') : 'Shared camera'}</span>
          <label><input type="checkbox" checked={bones} onChange={e => setBones(e.target.checked)} /> Bones</label>
        </div>
        {comparing && <div className="rhTiming">
          <label>Timing <select value={absolute ? 'seconds' : 'normalized'} onChange={e => setAbsolute(e.target.value === 'seconds')}>
            <option value="normalized">Normalized</option><option value="seconds">Absolute seconds</option>
          </select></label>
          <label>B offset (s) <input type="number" step="0.01" disabled={!absolute} value={offset}
            onChange={e => setOffset(e.target.value)} onBlur={() => { if (!offset) setOffset('0'); }} /></label>
          <small>{absolute ? 'B follows A’s seconds plus the offset.' : 'Match progress across different lengths.'}</small>
        </div>}
      </div>
      {!comparing && <div className="rhQueue">
        <div className="rhAdd">{select('Clip to add', add, pick)}
          <button onClick={() => {
            edit([...rows, slot(add, next.current++)]);
            requestAnimationFrame(() => list.current?.lastElementChild?.scrollIntoView({ block: 'nearest' }));
          }}><Plus />Add clip</button>
        </div>
        <ol ref={list}>{rows.map((row, i) => {
          const boundary = sequence.boundaries[i - 1];
          const patch = (change: Partial<typeof row>) => {
            run(false);
            setRows(rows.map(r => r === row ? { ...r, ...change } : r));
          };
          return <li key={row.key} aria-current={frame?.index === i}>
            {boundary && <div className="rhFade">
              <label>Fade (s) <input aria-label={`Fade into ${i+1} (s)`} type="number" min="0" step="0.01" value={row.fade}
                onChange={e => patch({ fade: e.target.value })}
                onBlur={() => { if (!row.fade || Number(row.fade) < 0) patch({ fade: '0' }); }} /></label>
              <select aria-label={`Easing into ${i+1}`} value={row.easing} onChange={e => patch({ easing: e.target.value as RehearsalEasing })}>
                <option value="linear">Linear</option><option value="smooth">Smooth</option>
              </select>
              {boundary.limited_by.length > 0 && <small>Limited to {seconds(boundary.fade_s)}</small>}
            </div>}
            <div className="rhRow">
              <button onClick={() => scrub(sequence.starts_s[i])} title={`Seek to ${seconds(sequence.starts_s[i])}`}>
                <b>{i + 1}</b><span>{labels.get(row.clip.id)}</span><small>{seconds(row.clip.duration_s)}</small>
              </button>
              <button aria-label={`Move ${i+1} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp /></button>
              <button aria-label={`Move ${i+1} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown /></button>
              <button aria-label={`Remove ${i+1}`} disabled={rows.length === 1} onClick={() => edit(rows.filter(r => r !== row))}><Trash2 /></button>
            </div>
          </li>;
        })}</ol>
      </div>}
    </div>
    <div className="rhTransport">
      <button aria-label={running ? 'Pause' : 'Play'} onClick={() => {
        if (time >= duration) seek(0);
        run(!running);
      }}>{running ? <Pause /> : <Play />}</button>
      <button aria-label="Replay" onClick={() => { seek(0); run(true); }}><RotateCcw /></button>
      <input type="range" aria-label="Rehearsal time" min={0} max={duration} step="any" value={time} onChange={e => scrub(e.target.valueAsNumber)} />
      <output>{seconds(time)} / {seconds(duration)}</output>
    </div>
    <div className="rhNote">Preview only · Closing discards this rehearsal. Your clips stay unchanged.</div>
  </dialog>;
}
