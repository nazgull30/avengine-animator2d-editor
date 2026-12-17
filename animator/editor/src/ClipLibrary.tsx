import { useLayoutEffect, useRef, useState } from "react";
import { RetargetDialog, type TransferTarget } from "./RetargetDialog";
import { GenerateDialog } from "./GenerateDialog";
import {
  Copy,
  Import,
  Plus,
  Settings2,
  Shuffle,
  Timer,
  Trash2,
  WandSparkles,
} from "lucide-react";
import type { AnimDocument, Clip, ClipTimeMap } from "./session/types";
import { MAX_TIME_MAP_SPEED, MIN_TIME_MAP_SPEED, segmentTimeMap } from "./timeMap";

type Action = "New clip" | "Duplicate clip" | "Clip settings";

type Props = {
  target: TransferTarget;
  clips: Clip[];
  clip?: Clip;
  pause: () => void;
  variants: () => void;
  commit: (clips: Clip[], selected?: string, schemaVersion?: AnimDocument["schema_version"]) => void;
};

export function ClipLibrary({ target, clips, clip, pause, variants, commit }: Props) {
  type LibraryAction = Action | "Transfer clip" | "Generate clip" | "Time map";
  const [action, open] = useState<LibraryAction | null>(null);
  function start(next: LibraryAction) {
    pause();
    open(next);
  }
  return (
    <div className="clipLibrary">
      <button
        title="New clip"
        aria-label="New clip"
        onClick={() => start("New clip")}
      >
        <Plus size={16} />
        {!clip && "New clip"}
      </button>
      {clip && (
        <>
          <button
            title="Duplicate clip"
            aria-label="Duplicate clip"
            onClick={() => start("Duplicate clip")}
          >
            <Copy size={15} />
          </button>
          <button
            title="Clip settings"
            aria-label="Clip settings"
            onClick={() => start("Clip settings")}
          >
            <Settings2 size={16} />
          </button>
          <button
            title="Time map · Playback speed for a segment"
            aria-label="Time map"
            onClick={() => start("Time map")}
          >
            <Timer size={16} />
          </button>
        </>
      )}
      <button
        title="Transfer clip from another project"
        aria-label="Transfer clip"
        onClick={() => start("Transfer clip")}
      >
        <Import size={15} />
      </button>
      <button
        title="Generate clip · Breathing or walk cycle"
        aria-label="Generate clip"
        onClick={() => start("Generate clip")}
      >
        <WandSparkles size={16} />
      </button>
      <button
        title="Motion variants · Compare and bake an interval"
        aria-label="Motion variants"
        onClick={() => {
          pause();
          variants();
        }}
      >
        <Shuffle size={16} />
      </button>
      {action === "Generate clip" ? (
        <GenerateDialog
          target={target}
          insert={(result) => commit([...clips, result], result.id)}
          close={() => open(null)}
        />
      ) : action === "Transfer clip" ? (
        <RetargetDialog
          target={target}
          insert={(result, version) => commit([...clips, result], result.id, version)}
          close={() => open(null)}
        />
      ) : action === "Time map" ? (
        clip && (
          <TimeMapDialog
            clip={clip}
            clips={clips}
            schemaVersion={target.snapshot.document.schema_version}
            commit={commit}
            close={() => open(null)}
          />
        )
      ) : (
        action && (
          <ClipDialog
            action={action}
            clips={clips}
            source={action === "New clip" ? undefined : clip}
            commit={commit}
            close={() => open(null)}
          />
        )
      )}
    </div>
  );
}

function TimeMapDialog({
  clip,
  clips,
  schemaVersion,
  commit,
  close,
}: {
  clip: Clip;
  clips: Clip[];
  schemaVersion: AnimDocument["schema_version"];
  commit: Props["commit"];
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, report] = useState("");
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  function replace(time_map: ClipTimeMap | undefined, version?: AnimDocument["schema_version"]) {
    try {
      commit(
        clips.map((item) => (item === clip ? { ...item, time_map } : item)),
        clip.id,
        version,
      );
      close();
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    }
  }

  function apply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const map = segmentTimeMap(
        clip.duration_s,
        Number(data.get("start")),
        Number(data.get("end")),
        Number(data.get("speed")),
      );
      replace(map, Math.max(schemaVersion, 5) as AnimDocument["schema_version"]);
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <dialog ref={dialog} className="timeMapDialog" aria-label="Time map" onCancel={close}>
      <form onSubmit={apply} noValidate>
        <strong>Time map</strong>
        <small>{clip.id}</small>
        <p>
          Retime one authored segment without moving its keys or events. The
          selected segment plays at the chosen speed; the rest of the clip is
          retimed so its duration and endpoints stay fixed. Reference audio is a
          separate session track and is not retimed.
        </p>
        <p className="timeMapStatus">
          {clip.time_map
            ? `Active · ${clip.time_map.points.length} tie points`
            : "Inactive · keys play at 1×"}
        </p>
        <label>
          Segment start (s)
          <input
            type="number"
            name="start"
            step="any"
            min="0"
            max={clip.duration_s}
            defaultValue={0}
          />
        </label>
        <label>
          Segment end (s)
          <input
            type="number"
            name="end"
            step="any"
            min="0"
            max={clip.duration_s}
            defaultValue={clip.duration_s}
          />
        </label>
        <label>
          Speed (×)
          <input
            type="number"
            name="speed"
            step="any"
            min={MIN_TIME_MAP_SPEED}
            max={MAX_TIME_MAP_SPEED}
            defaultValue={1}
          />
        </label>
        {error && <div role="alert">{error}</div>}
        <div className="clipActions">
          <button
            type="button"
            disabled={!clip.time_map}
            onClick={() => replace(undefined)}
          >
            Reset time map
          </button>
          <div className="space" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit">Apply time map</button>
        </div>
      </form>
    </dialog>
  );
}

function ClipDialog({
  action,
  clips,
  source,
  commit,
  close,
}: {
  action: Action;
  source?: Clip;
  clips: Clip[];
  commit: Props["commit"];
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, report] = useState("");
  const editing = action === "Clip settings";
  const label = source?.name || source?.id || "New clip";
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    modal.querySelector("input")?.select();
    return () => modal.close();
  }, []);

  function apply(next: Clip[], id?: string) {
    try {
      // The session validates all track types and the exclusive event boundary
      // for loops before recording the single replacement in history.
      commit(next, id);
      close();
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    }
  }
  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name")).trim();
    const duration_s = Number(data.get("duration"));
    const looping = data.has("looping");
    if (!name) return report("Enter a clip name.");
    if (!Number.isFinite(duration_s) || duration_s <= 0)
      return report("Duration must be greater than zero.");
    if (source) {
      const outside = (key: { time_s: number }) => key.time_s > duration_s;
      if (
        source.transform_tracks.some((track) =>
          [track.translation, track.rotation, track.scale].some((keys) =>
            keys.some(outside),
          ),
        ) ||
        source.attachment_tracks.some((track) => track.keys.some(outside)) ||
        source.draw_order_tracks.some((track) => track.keys.some(outside))
      )
        return report(
          "A key falls after the new end. Move the key or increase the duration.",
        );
      const event = source.events.find(
        (key) => outside(key) || (looping && key.time_s === duration_s),
      );
      if (event)
        return report(
          `Event “${event.id}” at ${event.time_s}s must be ${looping ? "before" : "at or before"} the end of the clip.`,
        );
    }
    const fields = { name, duration_s, looping };
    if (editing && source) {
      if (
        source.name === name &&
        source.duration_s === duration_s &&
        source.looping === looping
      )
        return close();
      return apply(
        clips.map((c) => (c === source ? { ...c, ...fields } : c)),
        source.id,
      );
    }
    let id: string;
    do {
      const words = crypto.getRandomValues(new Uint32Array(4));
      id = `clip-${Array.from(words, (n) => n.toString(16).padStart(8, "0")).join("")}`;
    } while (clips.some((c) => c.id === id));
    const base = source ?? {
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
    };
    apply([...clips, { ...base, ...fields, id }], id);
  }
  return (
    <dialog ref={dialog} aria-label={action} onCancel={close}>
      <form onSubmit={save} noValidate>
        <strong>{action}</strong>
        {source && <small>{source.id}</small>}
        <label>
          Clip name
          <input
            name="name"
            defaultValue={action === "Duplicate clip" ? `${label} copy` : label}
          />
        </label>
        <label>
          Duration (seconds)
          <input
            type="number"
            name="duration"
            step="any"
            defaultValue={source?.duration_s ?? 1}
          />
        </label>
        <label>
          <input
            type="checkbox"
            name="looping"
            defaultChecked={source?.looping ?? false}
          />{" "}
          Authored looping
        </label>
        {error && <div role="alert">{error}</div>}
        <div className="clipActions">
          {editing && source && (
            <button
              type="button"
              onClick={() => {
                if (
                  !window.confirm(
                    `Delete “${label}” and all its keys and events?`,
                  )
                )
                  return;
                const next = clips.filter((c) => c !== source);
                apply(next, (next[clips.indexOf(source)] ?? next.at(-1))?.id);
              }}
            >
              <Trash2 size={14} />
              Delete clip
            </button>
          )}
          <div className="space" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit">
            {editing ? "Save changes" : "Create clip"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
