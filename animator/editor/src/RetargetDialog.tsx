import { useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { ArrowRight, FileUp } from "lucide-react";
import { suggestJointMap, type JointMap, type MatchBasis } from "./jointMap";
import {
  DEFAULT_TRANSFER_SETTINGS,
  TransferOptions,
} from "./motionLibrary/TransferOptions";
import { needsSourceBake, TransferStack } from "./TransferStack";
import { supportedSchemaVersion } from "./bridge/schemaVersions";
import "./retargetDialog.css";
import { MotionLibrary } from "./motionLibrary/MotionLibrary";
import type { MotionSource } from "./motionLibrary/catalog";
import {
  createAnimatorSession,
  SessionError,
  type AnimatorSession,
} from "./session";
import type { AnimDocument, Clip, Snapshot, Sample } from "./session/types";
import type { ImageAssets } from "./imageAssets";
import { Stage, type Camera } from "./Stage";

export type TransferTarget = {
  session: AnimatorSession;
  snapshot: Snapshot;
  images: ImageAssets;
  skin: string;
};

type Candidate = { clip: Clip; version: AnimDocument["schema_version"] };
type Insert = (clip: Clip, version: Candidate["version"]) => void;

type Source = {
  text: string;
  format: "ron" | "json";
  doc: AnimDocument;
  scratch: AnimatorSession;
};

function ids(doc: AnimDocument) {
  return {
    Joint: doc.skeleton.nodes.map((n) => n.id),
    Slot: doc.slots.map((s) => s.id),
    Attachment: [
      ...new Set(
        doc.skins.flatMap((s) =>
          s.slots.flatMap((slot) => slot.attachments.map((a) => a.id)),
        ),
      ),
    ],
    Mask: doc.masks.map((m) => m.id),
  };
}

function explain(e: unknown) {
  if (!(e instanceof SessionError)) return String(e);
  if (e.constraint && e.document === "target")
    return `Target modifier “${e.constraint}” is enabled. Choose Live or Suppress on this clip.`;
  if (e.kind === "IncompatibleHierarchy")
    return `${e.message}. Map each parent to the corresponding target parent, up to the root.`;
  return [e.message, e.reason].filter(Boolean).join(" · ");
}

// Project generation, revision and selection key the enclosing library. Only
// the current file read may publish a scratch store into this dialog.
export function RetargetDialog({
  target,
  insert,
  close,
}: {
  target: TransferTarget;
  insert: Insert;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const read = useRef(0);
  const [source, setSource] = useState<Source>();
  const [error, report] = useState("");
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => {
      read.current++;
      modal.close();
    };
  }, []);
  useLayoutEffect(() => () => source?.scratch.dispose(), [source]);

  const picker = useRef<HTMLInputElement>(null);

  const [selected, select] = useState<string>();
  function clear() {
    read.current++;
    select(undefined);
    setSource(undefined);
    setBusy(false);
    report("");
    if (picker.current) picker.current.value = "";
  }

  async function load(input: File | MotionSource) {
    const motion = "read" in input ? input : undefined;
    select(motion?.key);
    if (motion) picker.current!.value = "";
    const ticket = ++read.current;
    setSource(undefined);
    report("");
    setBusy(true);
    let scratch: AnimatorSession | undefined;
    try {
      const text = "read" in input ? await input.read() : await input.text();
      if (ticket !== read.current) return;
      const format =
        "read" in input || /\.ron$/i.test(input.name) ? "ron" : "json";
      scratch = await createAnimatorSession();
      if (ticket !== read.current) return;
      scratch.load(text, format);
      const { document: doc } = scratch.snapshot();
      if (!doc.clips.length)
        throw Error("No clips in this file. Choose another project.");
      const clips = motion?.clipId
        ? doc.clips.filter((c) => c.id === motion.clipId)
        : doc.clips;
      if (!clips.length)
        throw Error(`Clip “${motion?.clipId}” is missing from this snapshot.`);
      setSource({
        text,
        format,
        doc: { ...doc, clips },
        scratch,
      });
      scratch = undefined;
    } catch (e) {
      if (ticket === read.current) report(explain(e));
    } finally {
      scratch?.dispose();
      if (ticket === read.current) setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="transfer retargetDialog"
      aria-label="Transfer clip"
      onCancel={close}
    >
      <strong>Transfer clip</strong>
      <p>
        Copy motion into <b>{target.snapshot.document.name}</b> without opening
        the source project.
      </p>
      <MotionLibrary
        target={target}
        selected={selected}
        pick={load}
        clear={clear}
      />
      <label className="sourceFile">
        <FileUp size={16} /> Source project
        <input
          ref={picker}
          type="file"
          aria-label="Source project"
          accept=".json,.ron"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void load(file);
          }}
        />
      </label>
      {busy && <p>Reading project…</p>}
      {error && <p role="alert">{error}</p>}
      {source ? (
        <Transfer
          key={read.current}
          source={source}
          target={target}
          insert={insert}
          close={close}
        />
      ) : (
        <div className="clipActions">
          <small>RON or JSON</small>
          <div className="space" />
          <button onClick={close}>Cancel</button>
        </div>
      )}
    </dialog>
  );
}

function Transfer({
  source,
  target,
  insert,
  close,
}: {
  source: Source;
  target: TransferTarget;
  insert: Insert;
  close: () => void;
}) {
  const { document: doc, revision } = target.snapshot;
  const [clip, choose] = useState(source.doc.clips[0]);
  const [result, preview] = useState<Candidate>();
  const [bake, setBake] = useState(false);
  const sourceActive = needsSourceBake(source.doc, clip);
  const targetActive = doc.constraints.some(c => c.enabled);
  const baking = sourceActive && bake;
  const [settings, configure] = useState(DEFAULT_TRANSFER_SETTINGS);
  const selected = settings.included_nodes && new Set(settings.included_nodes);
  // Only requested tracks animate, but their parents still establish hierarchy.
  const required = new Set(selected);
  const parents = new Map(source.doc.skeleton.nodes.map((n) => [n.id, n.parent]));
  for (const key of required) {
    const parent = parents.get(key);
    if (parent) required.add(parent);
  }
  const tracks = selected
    ? clip.transform_tracks.filter((track) => selected.has(track.node))
    : clip.transform_tracks;
  const [error, report] = useState("");
  const [time, seek] = useState(0);
  const [sample, show] = useState<Sample>();
  const [camera, setCamera] = useState<Camera>({
    x: 0,
    y: 0,
    zoom: 1,
    fit: "open",
  });
  const from = ids(source.doc),
    to = ids(doc);
  type Group = keyof typeof from;
  // Joints seed from the pure suggestion once; a manual choice later stays in
  // `joints` and is never overwritten by a re-suggestion.
  const [suggestion] = useState(() =>
    suggestJointMap(source.doc.skeleton.nodes, doc.skeleton.nodes),
  );
  const [joints, setJoints] = useState<JointMap>(suggestion.map);
  // Feedback follows the current selections, not the initial suggestion, so an
  // edited, cleared or manually mapped row is reported as it now stands.
  const states = from.Joint.map((key) => {
    const picked = joints[key] ?? "";
    const suggested = suggestion.map[key];
    let state: "automatic" | "changed" | "manual" | "cleared" | "missing";
    if (!picked) state = suggested === undefined ? "missing" : "cleared";
    else if (suggested === undefined) state = "manual";
    else if (suggested === picked) state = "automatic";
    else state = "changed";
    return { key, picked, suggested, state };
  });
  const basisOf = new Map<string, MatchBasis | null>(
    suggestion.matches.map((match) => [match.source, match.basis]),
  );
  const active = selected ? states.filter(({ key }) => required.has(key)) : states;
  const automatic = active.filter((entry) => entry.state === "automatic");
  const count = (basis: MatchBasis) =>
    automatic.filter((entry) => basisOf.get(entry.key) === basis).length;
  const mapped = active.filter((entry) => entry.picked).length;
  const cleared = active.filter((entry) => entry.state === "cleared").length;
  const changed = active.filter((entry) => entry.state === "changed").length;
  const summary = [
    `${mapped} of ${active.length} joints mapped`,
    automatic.length
      ? `${automatic.length} still automatic (${[
          count("id") ? `${count("id")} by ID` : "",
          count("name") ? `${count("name")} by name` : "",
          count("role") ? `${count("role")} by role` : "",
        ]
          .filter(Boolean)
          .join(", ")})`
      : "",
    changed ? `${changed} changed` : "",
    cleared ? `${cleared} cleared` : "",
    active.length - mapped ? `${active.length - mapped} left to map` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const compatibility =
    active.length === 0
      ? `Incompatible rig: ${doc.name} has no joints to map.`
      : mapped === 0
        ? `Incompatible rig: no source joint matches ${doc.name}. Map joints manually or choose another motion.`
        : mapped < active.length
          ? `Partly compatible rig: ${mapped} of ${active.length} joints map to ${doc.name}.`
          : `Compatible rig: all ${active.length} source joints map to ${doc.name}.`;
  function note(key: string) {
    const entry = states.find((candidate) => candidate.key === key)!;
    const basis = basisOf.get(key);
    const how = basis === "id" ? "ID" : basis;
    switch (entry.state) {
      case "automatic":
        return `${key} → ${entry.picked} (automatic ${how} match)`;
      case "changed":
        return `${key} → ${entry.picked} (changed; the suggestion was ${entry.suggested})`;
      case "cleared":
        return `${key}: suggestion ${entry.suggested} cleared, pick a target or leave it unmapped`;
      case "manual":
        return `${key} → ${entry.picked} (mapped manually)`;
      default: {
        const ambiguous = suggestion.ambiguous.find(
          (candidate) => candidate.source === key,
        );
        return ambiguous
          ? `${key}: ambiguous (${ambiguous.candidates.join(", ")}), map it manually`
          : `${key}: no automatic match, map it manually`;
      }
    }
  }
  const suggested = `${clip.id}_copy`;
  let id = suggested;
  for (let i = 2; doc.clips.some((c) => c.id === id); i++) {
    id = `${suggested}_${i}`;
  }

  function scrub(candidate: Candidate, time_s: number) {
    try {
      show(
        source.scratch.sample({
          clip: candidate.clip.id,
          pose: null,
          skin: target.skin,
          time_s,
        }),
      );
      seek(time_s);
      report("");
      preview(candidate);
    } catch (e) {
      report(explain(e));
    }
  }
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (selected?.size === 0) return;
    try {
      if (result) {
        insert(result.clip, result.version);
        close();
        return;
      }
      const values = new FormData(e.currentTarget);
      function map(group: Group) {
        const used = new Set<string>();
        return Object.fromEntries(
          from[group].flatMap((key, i) => {
            if (selected && group === "Joint" && !required.has(key)) return [];
            const value = String(values.get(`${group}${i}`) ?? "");
            if (!value) return [];
            if (used.has(value))
              throw Error(
                `${group} “${value}” is mapped twice. Choose a different target or clear one mapping.`,
              );
            used.add(value);
            return [[key, value]];
          }),
        );
      }
      if (sourceActive && !bake)
        throw Error("Choose Bake source motion to transfer active modifiers.");
      const stack = values.get("targetStack");
      let text = source.text;
      if (baking) {
        // Scratch may contain the previous target preview. Always restart
        // from the original bytes, never from a previous bake or preview.
        const base = source.scratch.load(source.text, source.format);
        source.scratch.apply(base, {
          type: "bake_modifiers",
          clip: clip.id,
          fps: Number(values.get("sourceFps")),
        });
        text = source.scratch.exportJson().document;
      }
      const transfer = target.session.retarget({
        base_revision: revision,
        source: text,
        source_format: baking ? "json" : source.format,
        target_stack: stack === "live" || stack === "suppress" ? stack : undefined,
        source_clip: clip.id,
        target_clip: String(values.get("id")).trim(),
        translation_scale: {
          x: Number(values.get("x")),
          y: Number(values.get("y")),
        },
        node_map: map("Joint"),
        ...settings,
        slot_map: selected ? {} : map("Slot"),
        attachment_map: selected ? {} : map("Attachment"),
        mask_map: baking ? {} : map("Mask"),
      });
      const candidate = transfer.clip;
      const version = Math.max(doc.schema_version, transfer.schema_version) as AnimDocument["schema_version"];
      if (!supportedSchemaVersion(version))
        throw Error("Unsupported transfer schema version.");
      source.scratch.loadJson(
        JSON.stringify({ ...doc, schema_version: version, clips: [...doc.clips, candidate] }),
      );
      scrub({ clip: candidate, version }, 0);
    } catch (e) {
      report(explain(e));
    }
  }
  function rows(group: Group) {
    return from[group].map((key, i) => {
      const value: React.SelectHTMLAttributes<HTMLSelectElement> =
        group === "Joint"
          ? {
              value: joints[key] ?? "",
              onChange: (e: ChangeEvent<HTMLSelectElement>) =>
                setJoints({ ...joints, [key]: e.target.value }),
            }
          : { defaultValue: to[group].includes(key) ? key : "" };
      const status = group === "Joint" && selected && !selected.has(key)
        ? required.has(key) ? "Parent only" : "Excluded"
        : "";
      return (
        <label key={group + i} title={group === "Joint" ? note(key) : key}>
          <span>{key}{status && <em>{status}</em>}</span>
          <ArrowRight size={13} />
          <select
            aria-label={`${group} ${key}`}
            disabled={status === "Excluded"}
            name={`${group}${i}`}
            {...value}
          >
            <option value="">
              {group === "Mask" ? "Same ID" : "Not mapped"}
            </option>
            {to[group].map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
      );
    });
  }
  return (
    <form onSubmit={submit} onChange={() => { if (!result) report(""); }}>
      <div className="transferGrid">
        <fieldset disabled={!!result}>
          <label>
            Source clip
            <select
              aria-label="Source clip"
              value={clip.id}
              onChange={(e) => {
                choose(source.doc.clips[e.target.selectedIndex]);
                setBake(false);
                report("");
              }}
            >
              {source.doc.clips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            New clip ID
            <input key={clip.id} name="id" defaultValue={id} required />
          </label>
          <div>Translation factors</div>
          <div className="factors">
            {["x", "y"].map((axis) => (
              <label key={axis}>
                {axis.toUpperCase()}
                <input
                  aria-label={`Translation ${axis.toUpperCase()}`}
                  name={axis}
                  type="number"
                  step="any"
                  required
                  defaultValue="1"
                />
              </label>
            ))}
          </div>
          <p>
            Scales motion from each joint’s rest position. Map parent joints too.
          </p>
        </fieldset>
        <div className="transferSettings">
          <TransferStack
            sourceActive={sourceActive}
            targetActive={targetActive}
            masked={clip.mask !== null}
            bake={bake}
            setBake={setBake}
            locked={!!result}
          />
          <TransferOptions
            nodes={source.doc.skeleton.nodes}
            value={settings}
            onChange={(next) => {
              configure(next);
              preview(undefined);
              report("");
            }}
          />
          {selected && (
            <p>
              Only selected transform tracks transfer. Slots, draw order and
              events are skipped. Map parents for hierarchy only.
            </p>
          )}
        </div>
        <div className="transferMaps" hidden={!!result}>
          <b>Joints · source → target</b>
          <p className="rigCompatibility" role="status">
            {compatibility}
          </p>
          <small>{summary}</small>
          {rows("Joint")}
          {(["Slot", "Attachment", "Mask"] as const).map(
            (group) =>
              from[group].length > 0 && (
                <details key={group} hidden={group === "Mask" ? baking : !!selected}>
                  <summary>
                    {group}s · {from[group].length}
                  </summary>
                  {rows(group)}
                </details>
              ),
          )}
        </div>
        {result && sample && (
          <div className="transferPreview">
            <Stage
              sample={sample}
              camera={camera}
              setCamera={setCamera}
              pixelsPerUnit={doc.units.pixels_per_unit}
              images={target.images}
              selected=""
              select={() => {}}
              grid
              bones
              pan
              preview={false}
            />
            <label>
              Preview · {time.toFixed(3)} / {result.clip.duration_s} s
              <input
                type="range"
                aria-label="Preview time"
                min={0}
                max={result.clip.duration_s}
                step="any"
                value={time}
                onChange={(e) => scrub(result, e.target.valueAsNumber)}
              />
            </label>
          </div>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="clipActions">
        <span>
          Transform tracks: {result?.clip.transform_tracks.length ??
            (baking ? selected?.size ?? from.Joint.length : tracks.length)} · Events:{" "}
          {selected ? 0 : clip.events.length}
        </span>
        <div className="space" />
        <button type="button" onClick={close}>
          Cancel
        </button>
        {result && (
          <button
            type="button"
            onClick={() => {
              preview(undefined);
              report("");
            }}
          >
            Edit mapping
          </button>
        )}
        <button type="submit" disabled={selected?.size === 0 || (!!result && !!error)}>
          {result ? "Insert clip" : "Preview transfer"}
        </button>
      </div>
    </form>
  );
}
