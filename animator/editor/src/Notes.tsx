import { useEffect, useRef, useState } from "react";
import { StickyNote, Plus, Trash2, X } from "lucide-react";
import type { Clip, ClipNote } from "./session";

/** Largest accepted note text, mirroring the schema bound. */
export const MAX_NOTE_LEN = 2000;

function label(note: ClipNote) {
  return `${note.text} at ${note.time_s}s`;
}

export function NoteMarkers({
  notes,
  position,
  select,
}: {
  notes: ClipNote[];
  position: (time: number) => string;
  select: (index: number) => void;
}) {
  return (
    <div className="lane noteLane">
      {notes.map((note, index) => (
        <button
          key={index}
          title={label(note)}
          aria-label={`Note: ${label(note)}`}
          style={{ left: position(note.time_s) }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => select(index)}
        >
          <StickyNote size={14} fill="currentColor" />
        </button>
      ))}
    </div>
  );
}

export function NoteLabel({
  notes,
  select,
}: {
  notes: ClipNote[];
  select: (index: number) => void;
}) {
  return (
    <div className="noteLabel">
      <button onClick={() => select(notes.length ? 0 : -1)}>
        <StickyNote size={14} /> Notes · {notes.length}
      </button>
      <button
        aria-label="Add note"
        title="Add note at playhead"
        onClick={() => select(-1)}
      >
        <Plus size={15} />
      </button>
    </div>
  );
}

export function NoteEditor({
  clip,
  notes,
  index,
  time,
  select,
  close,
  save,
}: {
  clip: Clip;
  notes: ClipNote[];
  index: number;
  time: number;
  select: (index: number) => void;
  close: () => void;
  save: (note: ClipNote | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const note = notes[index];
  const [error, fail] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      className="noteEditor"
      ref={dialog}
      onCancel={close}
      aria-label="Clip note"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          try {
            const time_s = Number(data.get("time"));
            const text = String(data.get("text")).trim();
            if (!Number.isFinite(time_s) || time_s < 0 || time_s > clip.duration_s)
              throw new Error(`Time must be within 0..=${clip.duration_s}.`);
            if (!text) throw new Error("Note text is required.");
            if (text.length > MAX_NOTE_LEN)
              throw new Error(`Note text is limited to ${MAX_NOTE_LEN} bytes.`);
            save({ clip: clip.id, time_s, text });
          } catch (err) {
            fail(String(err));
          }
        }}
      >
        <div>
          <StickyNote size={16} />{" "}
          <strong>{note ? "Edit note" : "Add note"}</strong>
          <span className="space" />
          <button type="button" aria-label="Close note" onClick={close}>
            <X size={16} />
          </button>
        </div>
        {!!notes.length && (
          <select
            aria-label="Clip notes"
            value={index}
            onChange={(e) => select(Number(e.target.value))}
          >
            <option value={-1}>New note</option>
            {notes.map((entry, i) => (
              <option key={i} value={i}>
                #{i + 1} · {entry.time_s}s · {entry.text}
              </option>
            ))}
          </select>
        )}
        <label>
          Time (s)
          <input
            name="time"
            type="number"
            min="0"
            max={clip.duration_s}
            step="any"
            required
            defaultValue={note?.time_s ?? time}
          />
        </label>
        <label>
          Note text
          <textarea
            name="text"
            required
            rows={4}
            maxLength={MAX_NOTE_LEN}
            defaultValue={note?.text ?? ""}
          />
        </label>
        {error && <small role="alert">{error}</small>}
        <div>
          {note && (
            <button
              type="button"
              onClick={() => {
                try {
                  save(null);
                } catch (err) {
                  fail(String(err));
                }
              }}
            >
              <Trash2 size={14} /> Delete note
            </button>
          )}
          <span className="space" />
          <button type="submit">Save note</button>
        </div>
      </form>
    </dialog>
  );
}
