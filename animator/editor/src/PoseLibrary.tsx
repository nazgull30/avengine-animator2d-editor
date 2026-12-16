import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Diamond, X } from "lucide-react";
import type { AnimDocument, Clip, Sample } from "./session/types";
import {
  capturePose,
  deletePose,
  PoseOpsError,
  renamePose,
  stampPose,
} from "./poses";

type Props = {
  doc: AnimDocument;
  sample?: Sample;
  selected: string;
  clip?: Clip;
  time: number;
  poseId: string;
  pause: () => void;
  commit: (doc: AnimDocument, id: string) => void;
};

// Remount on context changes so a draft or replacement cannot target a new snapshot.
export function PoseLibrary(props: Props) {
  const [open, show] = useState(false);
  return (
    <>
      <button
        className="poseLaunch"
        aria-label="Pose library"
        aria-haspopup="dialog"
        onClick={() => {
          props.pause();
          show(true);
        }}
      >
        <BookOpen /> Poses
      </button>
      {open &&
        createPortal(
          <LibraryDialog {...props} close={() => show(false)} />,
          document.body,
        )}
    </>
  );
}

function LibraryDialog({
  doc,
  sample,
  selected,
  clip,
  time,
  poseId,
  commit,
  close,
}: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const [id, choose] = useState(poseId);
  const current = doc.poses.find((p) => p.id === id) ?? doc.poses[0];
  const [name, setName] = useState("");
  const [subset, setSubset] = useState(false);
  const [title, setTitle] = useState(current?.name ?? "");
  const [error, report] = useState("");
  const [confirm, ask] = useState<"delete" | "replace" | null>(null);
  const blocked = doc.constraints.some((c) => c.enabled);
  function reset() {
    report("");
    ask(null);
  }
  function apply(operation: () => AnimDocument) {
    reset();
    try {
      const next = operation();
      if (next === doc) return;
      const added = next.poses.length > doc.poses.length;
      commit(
        next,
        added ? next.poses[next.poses.length - 1].id : (current?.id ?? ""),
      );
    } catch (e) {
      if (e instanceof PoseOpsError && e.code === "key_collision") {
        report(
          `A ${e.details.channel} key already exists on ${e.details.node}. Replace all overlapping keys at this time?`,
        );
        ask("replace");
      } else report(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <dialog
      ref={dialog}
      className="poseLibrary"
      aria-label="Pose library"
      onCancel={close}
    >
      <div className="poseHeading">
        <BookOpen size={18} /> Pose library
        <button aria-label="Close pose library" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="poseContext">
        <span>{clip ? clip.name || clip.id : "Base pose"}</span>
        <code title={`${time} s`}>{Number(time.toFixed(6))} s</code>
      </div>
      <div className="poseColumns">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            apply(() =>
              capturePose(doc, {
                name,
                sample,
                nodes: subset ? [selected] : null,
              }),
            );
          }}
        >
          <strong>Capture current pose</strong>
          <label>
            Pose name
            <input
              value={name}
              placeholder="e.g. Reach"
              onChange={(e) => {
                reset();
                setName(e.target.value);
              }}
            />
          </label>
          <label>
            Joints
            <select
              aria-label="Joints"
              value={subset ? "selected" : "all"}
              onChange={(e) => {
                reset();
                setSubset(e.target.value === "selected");
              }}
            >
              <option value="all">
                Whole rig · {doc.skeleton.nodes.length}
              </option>
              <option value="selected" disabled={!selected}>
                Selected · {selected || "None"}
              </option>
            </select>
          </label>
          {blocked ? (
            <small>
              Disable active constraints in Setup before capturing a pose.
            </small>
          ) : (
            !sample && <small>Current sample unavailable.</small>
          )}
          <button
            className="posePrimary"
            disabled={
              blocked || !sample || !name.trim() || !doc.skeleton.nodes.length
            }
          >
            Capture pose
          </button>
        </form>
        <div className="poseSaved">
          <strong>Saved poses · {doc.poses.length}</strong>
          {!current ? (
            <small>
              Capture a pose to reuse its local transforms in any clip.
            </small>
          ) : (
            <>
              <select
                aria-label="Saved poses"
                value={current.id}
                onChange={(e) => {
                  reset();
                  choose(e.target.value);
                  setTitle(doc.poses[e.target.selectedIndex].name);
                }}
              >
                {doc.poses.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.id}
                  </option>
                ))}
              </select>
              <small className="poseNodes">
                {current.nodes.map((n) => n.node).join(", ")}
              </small>
              <input
                aria-label="Rename pose"
                value={title}
                onChange={(e) => {
                  reset();
                  setTitle(e.target.value);
                }}
              />
              <div className="poseActions">
                <button
                  disabled={!title.trim() || title.trim() === current.name}
                  onClick={() =>
                    apply(() =>
                      renamePose(doc, { pose: current.id, name: title }),
                    )
                  }
                >
                  Rename
                </button>
                <button
                  onClick={() => {
                    if (confirm === "delete")
                      apply(() => deletePose(doc, { pose: current.id }));
                    else {
                      report(
                        "Delete this saved pose? Stamped keys will stay in their clips.",
                      );
                      ask("delete");
                    }
                  }}
                >
                  {confirm === "delete" ? "Confirm delete" : "Delete"}
                </button>
              </div>
              <button
                className="posePrimary"
                disabled={!clip}
                onClick={() =>
                  clip &&
                  apply(() =>
                    stampPose(doc, {
                      pose: current.id,
                      clip: clip.id,
                      time_s: time,
                      collision: confirm === "replace" ? "replace" : "reject",
                    }),
                  )
                }
              >
                <Diamond size={14} />
                {!clip
                  ? "Select a clip to stamp"
                  : confirm === "replace"
                    ? "Replace keys"
                    : "Stamp at playhead"}
              </button>
            </>
          )}
        </div>
      </div>
      {error && <div role="alert">{error}</div>}
    </dialog>
  );
}
