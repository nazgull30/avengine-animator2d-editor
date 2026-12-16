import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bone, Download, FlipHorizontal2, Plus, RotateCcw, Upload, X } from "lucide-react";
import type { AnglePreset } from "./session/session";
import type { AnimDocument } from "./session/types";
import "./angle.css";

const neutral = { degrees: 0, mirrored: false, bones: false };
const limits = [
  { field: "weight", label: "Weight", min: -2, max: 2, step: 0.01 },
  { field: "min_deg", label: "Min °", min: -180, max: 0, step: "any" },
  { field: "max_deg", label: "Max °", min: 0, max: 180, step: "any" },
] as const;

// The project generation remounts this hook. Keep companion files across ordinary
// key edits, but retire a preset if history removes its clip or a referenced ID.
export function useAngle(doc: AnimDocument, clip: string | undefined, preview: boolean) {
  const [enabled, enable] = useState(false);
  const [view, setView] = useState(neutral);
  const [files, setFiles] = useState(new Map<string, AnglePreset>());
  const active = preview && enabled && clip !== undefined;
  useLayoutEffect(() => {
    if (!preview || clip === undefined) enable(false);
    setView(neutral);
  }, [preview, clip]);
  const presets = useMemo(() => {
    const nodes = new Set(doc.skeleton.nodes.map(n => n.id));
    const clips = new Set(doc.clips.map(c => c.id));
    const valid = new Map(files);
    for (const [id, file] of files) {
      if (!clips.has(id) || file.joints.some(j => !nodes.has(j.node))) valid.delete(id);
    }
    return valid.size === files.size ? files : valid;
  }, [files, doc]);
  useLayoutEffect(() => { if (presets !== files) setFiles(presets); }, [presets, files]);
  const preset = useMemo<AnglePreset | undefined>(() => active
    ? presets.get(clip) ?? { version: 1, clip, joints: [] }
    : undefined, [active, clip, presets]);
  return {
    active, enable, view, setView, preset,
    save(next: AnglePreset) { setFiles(new Map(presets).set(next.clip, next)); },
  };
}

function inRange(value: unknown, min: number, max: number) {
  return typeof value === "number" && value >= min && value <= max;
}

function parse(text: string, clip: string, nodes: Set<string>): AnglePreset {
  const file = JSON.parse(text);
  if (file?.version !== 1 || !Array.isArray(file.joints) ||
      Object.keys(file).some(key => !["version", "clip", "joints", "fade_fraction"].includes(key)))
    throw Error("Expected a version 1 angle preset.");
  if (file.clip !== clip) throw Error(`Preset does not target “${clip}”. Switch clips first.`);
  if ("fade_fraction" in file && !inRange(file.fade_fraction, 0, 0.5))
    throw Error("Fade fraction must be a number from 0 to 0.5.");
  for (const joint of file.joints) {
    if (!nodes.delete(joint?.node)) throw Error("Unknown or repeated joint.");
    if (Object.keys(joint).length !== 4 || limits.some(({ field, min, max }) =>
      !inRange(joint[field], min, max)))
      throw Error("Check weights (−2…2) and limits (−180…0…180°).");
  }
  return file;
}

function download(preset: AnglePreset) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(preset, null, 2) + "\n"], { type: "application/json" }));
  link.download = `${preset.clip}.angle.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function NumberField({ name, value, min, max, step, change, title }: {
  title?: string;
  name: string; value: number; min: number; max: number; step: number | "any"; change: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return <input type="number" aria-label={name} title={title ?? `${name} · ${min} to ${max}`}
    min={min} max={max} step={step} value={draft ?? value}
    onChange={e => {
      setDraft(e.target.value);
      if (inRange(e.target.valueAsNumber, min, max)) change(e.target.valueAsNumber);
    }}
    onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
    onBlur={() => setDraft(undefined)} />;
}

export function AnglePanel({ angle, nodes }: {
  angle: ReturnType<typeof useAngle>;
  nodes: AnimDocument["skeleton"]["nodes"];
}) {
  const { view, setView, save } = angle;
  const preset = angle.preset!;
  const { joints, clip } = preset;
  const [choice, choose] = useState("");
  const [error, report] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef(0);
  useLayoutEffect(() => () => { pending.current++; }, []);
  const available = nodes.filter(n => !joints.some(j => j.node === n.id));
  const selected = available.find(n => n.id === choice) ?? available[0];
  function replace(next: AnglePreset) {
    pending.current++;
    report("");
    save(next);
  }
  function update(next: typeof joints) {
    replace({ ...preset, joints: next });
  }
  async function load(file: File) {
    report("");
    const token = ++pending.current;
    try {
      const text = await file.text();
      if (pending.current !== token) return;
      replace(parse(text, clip, new Set(nodes.map(n => n.id))));
    } catch (e) {
      if (pending.current === token) report(e instanceof SyntaxError ? "Invalid JSON." : String(e));
    }
  }
  const degrees = (degrees: number) => setView({ ...view, degrees });
  return <aside className="anglePanel" aria-label="Angle modifier">
    <h2>Angle modifier <small title={clip}>{clip}</small></h2>
    <div className="angleControls">
      <div className="angleLine">
        <strong>Angle (°)</strong>
        <NumberField name="Angle degrees" value={view.degrees} min={-180} max={180} step={1} change={degrees} />
        <button aria-label="Reset angle" onClick={() => degrees(0)}><RotateCcw size={15} /></button>
      </div>
      <input type="range" aria-label="Preview angle" min={-180} max={180} step={1} value={view.degrees}
        onChange={e => degrees(e.target.valueAsNumber)} />
      <div className="angleScale"><span>−180°</span><span>0°</span><span>+180°</span></div>
      <div className="angleLine">
        <button aria-pressed={view.mirrored} onClick={() => setView({ ...view, mirrored: !view.mirrored })}>
          <FlipHorizontal2 size={15} />Mirror</button>
        <button aria-pressed={view.bones} onClick={() => setView({ ...view, bones: !view.bones })}>
          <Bone size={15} />Joints</button>
      </div>
      <label className="angleLine">
        <strong>Fade %</strong>
        <NumberField name="Fade %" min={0} max={50} step="any"
          title="Smoothly fade the angle in and out over 0–50% of the clip at each end. 0 disables fading."
          value={Number(((preset.fade_fraction ?? 0) * 100).toPrecision(15))}
          change={percent => replace({ ...preset, fade_fraction: percent / 100 })} />
      </label>
      <small>Positive angles tilt up. Preview only.</small>
    </div>
    <div className="angleControls">
      <strong>Affected joints · {joints.length}</strong>
      <div className="angleLine">
        <select aria-label="Angle joint" disabled={!selected} value={selected?.id ?? ""} onChange={e => choose(e.target.value)}>
          {!selected && <option value="">All joints added</option>}
          {available.map(n => <option key={n.id} value={n.id}>{n.id}</option>)}
        </select>
        <button aria-label="Add angle joint" disabled={!selected} onClick={() => update([...joints,
          { node: selected.id, weight: 1, min_deg: -180, max_deg: 180 }])}><Plus size={16} /></button>
      </div>
      {joints.map(joint => <div className="angleCard" key={joint.node}>
        <div className="angleLine">
          <strong title={joint.node}>{joint.node}</strong>
          <button aria-label={`Remove angle joint · ${joint.node}`} onClick={() => update(joints.filter(j => j !== joint))}><X size={14} /></button>
        </div>
        <div className="angleLimits">
          {limits.map(({ field, label, min, max, step }) => (
            <label key={field}>{label}
              <NumberField name={`${joint.node} ${label}`} min={min} max={max} step={step}
                value={joint[field]}
                change={n => update(joints.map(j => j === joint ? { ...j, [field]: n } : j))} />
            </label>
          ))}
        </div>
      </div>)}
    </div>
    <div className="angleControls">
      <div className="angleLine">
        <input hidden ref={picker} type="file" accept=".json,application/json" onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void load(file);
        }} />
        <button aria-label="Import angle preset" onClick={() => picker.current?.click()}><Upload size={14} />Import</button>
        <button aria-label="Export angle preset" onClick={() => download(preset)}><Download size={14} />Export</button>
      </div>
      <small>Save this clip’s preset separately as JSON before closing the project.</small>
      {error && <div role="alert">{error}</div>}
    </div>
  </aside>;
}
