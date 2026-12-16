import { useLayoutEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { createAnimatorSession, type AnimatorSession } from "./session";
import type { Clip, Sample } from "./session/types";
import type { TransferTarget } from "./RetargetDialog";
import { Stage, type Camera } from "./Stage";

const curves = {
  Smooth: { control1: { x: 0.37, y: 0 }, control2: { x: 0.63, y: 1 } },
  Linear: { control1: { x: 0, y: 0 }, control2: { x: 1, y: 1 } },
  "Ease in": { control1: { x: 0.42, y: 0 }, control2: { x: 1, y: 1 } },
  "Ease out": { control1: { x: 0, y: 0 }, control2: { x: 0.58, y: 1 } },
};

function generate(target: TransferTarget, walk: boolean, data: FormData) {
  const {
    session,
    snapshot: { document: doc, revision },
  } = target;
  const text = (key: string) => String(data.get(key) ?? "");
  const number = (key: string) => Number(text(key));
  const radians = (key: string) => (number(key) * Math.PI) / 180;
  const name = text("name").trim();
  if (!name) throw Error("Enter a clip name.");
  const base = walk ? "walk" : "breathing";
  let clip = base;
  for (let i = 2; doc.clips.some((c) => c.id === clip); i++)
    clip = `${base}_${i}`;
  const common = {
    base_revision: revision,
    clip,
    name,
    duration_s: number("duration"),
    easing: curves[text("curve") as keyof typeof curves],
  };
  const torso = text("torso");
  const offset = { x: number("x"), y: number("y") };
  if (!walk)
    return session.generateBreathing({
      ...common,
      torso,
      torso_translation_units: offset,
      torso_rotation_rad: radians("rotation"),
    }).clip;
  const bindings = {
    left_leg: text("left_leg"),
    right_leg: text("right_leg"),
    left_arm: text("left_arm"),
    right_arm: text("right_arm"),
    torso: torso || null,
  };
  const ids = Object.values(bindings).filter(Boolean);
  if (new Set(ids).size < ids.length)
    throw Error("Choose a different joint for each role.");
  return session.generateWalkCycle({
    ...common,
    bindings,
    leg_swing_rad: radians("legs"),
    arm_swing_rad: radians("arms"),
    torso_bob_units: offset,
    phases: {
      leg_phase_offset_cycles: number("legPhase") / 100,
      arm_phase_offset_cycles: number("armPhase") / 100,
      torso_phase_offset_cycles: number("bobPhase") / 100,
    },
  }).clip;
}

export function GenerateDialog({
  target,
  insert,
  close,
}: {
  target: TransferTarget;
  insert: (clip: Clip) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { document: doc } = target.snapshot;
  const [walk, setWalk] = useState(false);
  const [bob, setBob] = useState(false);
  const [scratch, setScratch] = useState<AnimatorSession>();
  const [clip, setClip] = useState<Clip>();
  const [sample, show] = useState<Sample>();
  const [rest, setRest] = useState<Sample>();
  const [time, seek] = useState(0);
  const [playing, play] = useState(false);
  const [error, report] = useState("");
  const [camera, setCamera] = useState<Camera>({
    x: 0,
    y: 0,
    zoom: 1,
    fit: "open",
  });

  // ClipLibrary remounts on project, revision, selection or skin changes.
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    try {
      setRest(
        target.session.sample({
          clip: null,
          pose: null,
          skin: target.skin,
          time_s: 0,
        }),
      );
    } catch (e) {
      report(String(e));
    }
    let closed = false;
    let store: AnimatorSession | undefined;
    createAnimatorSession()
      .then((session) => {
        if (closed) return session.dispose();
        store = session;
        setScratch(session);
      })
      .catch((e) => {
        if (!closed) report(String(e));
      });
    return () => {
      closed = true;
      store?.dispose();
      modal.close();
    };
  }, []);

  function reset() {
    play(false);
    setClip(undefined);
    show(undefined);
    report("");
  }
  function scrub(candidate: Clip, time_s: number) {
    show(
      scratch!.sample({
        clip: candidate.id,
        pose: null,
        skin: target.skin,
        time_s,
      }),
    );
    seek(time_s);
  }
  function fail(e: unknown) {
    reset();
    report(e instanceof Error ? e.message : String(e));
  }
  useLayoutEffect(() => {
    if (!playing || !clip) return;
    const start = performance.now() - time * 1000;
    let frame = requestAnimationFrame(tick);
    function tick(now: number) {
      try {
        scrub(clip!, (Math.max(0, now - start) / 1000) % clip!.duration_s);
        frame = requestAnimationFrame(tick);
      } catch (e) {
        fail(e);
      }
    }
    return () => cancelAnimationFrame(frame);
  }, [playing, clip]);

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!scratch) return;
    try {
      if (clip) {
        insert(clip);
        close();
        return;
      }
      const candidate = generate(target, walk, new FormData(e.currentTarget));
      scratch.loadJson(
        JSON.stringify({ ...doc, clips: [...doc.clips, candidate] }),
      );
      scrub(candidate, 0);
      setClip(candidate);
      report("");
      play(true);
    } catch (e) {
      fail(e);
    }
  }
  function joint(key: string, label: string, optional = false) {
    return (
      <label>
        {label}
        <select
          aria-label={label}
          name={key}
          required={!optional}
          defaultValue=""
          onChange={optional ? (e) => setBob(!!e.target.value) : undefined}
        >
          <option value="">{optional ? "None" : "Choose joint…"}</option>
          {doc.skeleton.nodes.map(({ id, name }) => (
            <option key={id} value={id}>
              {name} · {id}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function numeric(
    key: string,
    label: string,
    value: number,
    disabled = false,
  ) {
    return (
      <label>
        {label}
        <input
          name={key}
          type="number"
          step="any"
          required
          defaultValue={value}
          disabled={disabled}
        />
      </label>
    );
  }
  const lift = Number((3 / doc.units.pixels_per_unit).toPrecision(4));
  const displayed = sample ?? rest;
  return (
    <dialog
      ref={dialog}
      className="transfer generator"
      aria-label="Generate clip"
      onCancel={close}
    >
      <strong>Generate clip</strong>
      <form onSubmit={submit}>
        <div className="generateGrid">
          <fieldset onChange={reset}>
            <div className="generateFields">
              <label>
                Motion
                <select
                  aria-label="Motion"
                  value={walk ? "Walk cycle" : "Breathing"}
                  onChange={(e) => {
                    setWalk(e.target.value === "Walk cycle");
                    setBob(false);
                  }}
                >
                  <option>Breathing</option>
                  <option>Walk cycle</option>
                </select>
              </label>
              <label>
                Easing
                <select name="curve" aria-label="Easing">
                  {Object.keys(curves).map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="generateFields" key={String(walk)}>
              <label>
                Clip name
                <input
                  name="name"
                  required
                  defaultValue={walk ? "Walk cycle" : "Breathing"}
                />
              </label>
              {numeric("duration", "Duration (s)", walk ? 1 : 3)}
              {walk && (
                <>
                  {joint("left_leg", "Left leg")}
                  {joint("right_leg", "Right leg")}
                  {joint("left_arm", "Left arm")}
                  {joint("right_arm", "Right arm")}
                  {numeric("legs", "Leg swing (°)", 22)}
                  {numeric("arms", "Arm swing (°)", 18)}
                  {numeric("legPhase", "Leg phase (%)", 50)}
                  {numeric("armPhase", "Arm offset from legs (%)", 50)}
                </>
              )}
              {joint("torso", walk ? "Torso (optional)" : "Torso", walk)}
              {walk
                ? numeric("bobPhase", "Bob phase (%)", 0, !bob)
                : numeric("rotation", "Torso tilt (°)", 2)}
              {numeric("x", "X lift (rig units)", 0, walk && !bob)}
              {numeric("y", "Y lift (rig units)", lift, walk && !bob)}
            </div>
            <p>
              {walk
                ? "Bind four different limbs. Add a torso for lift. Phase is a percentage of one cycle."
                : "Choose a torso joint to lift and tilt around its local pose."}
            </p>
          </fieldset>
          <div className="transferPreview">
            {displayed && (
              <Stage
                sample={displayed}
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
            )}
            {clip ? (
              <div className="generateTime">
                <button
                  type="button"
                  aria-label={playing ? "Pause motion" : "Play motion"}
                  onClick={() => play(!playing)}
                >
                  {playing ? <Pause size={16} /> : <Play size={16} />}
                </button>
                <input
                  type="range"
                  aria-label="Motion time"
                  min={0}
                  max={clip.duration_s}
                  step="any"
                  value={time}
                  onChange={(e) => {
                    play(false);
                    try {
                      scrub(clip, e.target.valueAsNumber);
                    } catch (e) {
                      fail(e);
                    }
                  }}
                />
                {time.toFixed(2)} s
              </div>
            ) : (
              <div className="generateHint">
                Base pose · Preview motion to see the loop
              </div>
            )}
          </div>
        </div>
        {error && <div role="alert">{error}</div>}
        <div className="clipActions">
          <span>
            {clip
              ? `${clip.transform_tracks.length} transform tracks · Loop`
              : "No changes until insertion"}
          </span>
          <div className="space" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={!scratch}>
            {clip ? "Insert clip" : "Preview motion"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
