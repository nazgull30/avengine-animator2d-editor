import React, { useEffect, useRef, useState } from "react";
import { Flag, Plus, Trash2, X } from "lucide-react";
import type { AnimatorSession, Clip, EventKey, PlaybackEvent } from "./session";
import { fps } from "./model";

// Keep the event cursor absolute, independent of the rounded display frame.
export function usePlayback(
  session: AnimatorSession,
  revision: number,
  clip: Clip | undefined,
  loop: boolean,
  setFrame: (frame: number) => void,
  report: (message: string) => void,
) {
  const [playing, play] = useState(false);
  const [recent, show] = useState<PlaybackEvent[]>([]);
  const cursor = useRef<number | null>(null);
  function reset() {
    cursor.current = null;
    play(false);
  }
  React.useLayoutEffect(() => {
    reset();
    show([]);
  }, [session, revision, clip?.id]);
  function toggle(time: number) {
    if (!clip?.duration_s) return;
    if (!playing && cursor.current === null) {
      const start = time >= clip.duration_s ? 0 : time;
      try {
        show(
          start === 0
            ? session
                .startEvents({ clip: clip.id, base_revision: revision })
                .batch.events.slice(-12)
            : [],
        );
        cursor.current = start;
        setFrame(Math.floor(start * fps));
      } catch (error) {
        report(String(error));
        return;
      }
    }
    play(!playing);
  }
  useEffect(() => {
    if (!playing || !clip || cursor.current === null) return;
    const initial = cursor.current,
      start = performance.now(),
      duration = clip.duration_s;
    const request = { clip: clip.id, base_revision: revision };
    const stop = (Math.floor(initial / duration) + 1) * duration;
    let id: number;
    const tick = (now: number) => {
      const from = cursor.current;
      if (from === null) return;
      const elapsed = initial + (now - start) / 1000;
      const to = loop ? elapsed : Math.min(stop, elapsed);
      if (to > from) {
        try {
          const advance = (from_s: number, to_s: number) =>
            session.advanceEvents({ ...request, from_s, to_s }).batch.events;
          let emitted: PlaybackEvent[] = [];
          if (clip.looping) {
            emitted = advance(from, to);
          } else {
            // Transport repeat on a one-shot clip restarts the WASM player.
            const finalCycle = Math.floor(to / duration);
            if (!Number.isSafeInteger(finalCycle))
              throw new Error("Playback exceeds the safe repeat count.");
            // Only the last twelve occurrences can be displayed. After a long
            // suspended tab, twelve full repeats cover every nonempty clip.
            let cycle = Math.max(Math.floor(from / duration), finalCycle - 12);
            let local = Math.max(0, from - cycle * duration);
            const append = (events: PlaybackEvent[]) => {
              emitted = emitted
                .concat(
                  events.map((e) => ({
                    ...e,
                    occurrence_s: cycle * duration + e.occurrence_s,
                  })),
                )
                .slice(-12);
            };
            while ((cycle + 1) * duration <= to) {
              if (local < duration) append(advance(local, duration));
              cycle++;
              local = 0;
              if (loop) append(session.startEvents(request).batch.events);
            }
            const end = to - cycle * duration;
            if (end > local) append(advance(local, end));
          }
          if (emitted.length)
            show((previous) => previous.concat(emitted).slice(-12));
          cursor.current = to;
        } catch (error) {
          report(String(error));
          play(false);
          return;
        }
        if (!loop && to >= stop) {
          setFrame(Math.ceil(duration * fps));
          reset();
          return;
        }
        setFrame(Math.floor((to % duration) * fps));
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, loop, clip, revision, session]);
  return { playing, play, reset, toggle, recent };
}

export function EventMarkers({
  events,
  position,
  select,
}: {
  events: EventKey[];
  position: (time: number) => string;
  select: (index: number) => void;
}) {
  const groups = new Map<number, number[]>();
  events.forEach(({ time_s }, index) => {
    if (!groups.has(time_s)) groups.set(time_s, []);
    groups.get(time_s)!.push(index);
  });
  return (
    <div className="lane eventLane">
      {Array.from(groups, ([time, indices]) => {
        const label = `${indices.map((i) => events[i].id).join(", ")} at ${time}s`;
        return (
          <button
            key={time}
            title={label}
            aria-label={`Events: ${label}`}
            style={{ left: position(time) }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => select(indices[0])}
          >
            <Flag size={14} fill="currentColor" />
            {indices.length > 1 && indices.length}
          </button>
        );
      })}
    </div>
  );
}

export function EventLabel({
  events,
  select,
}: {
  events: EventKey[];
  select: (index: number) => void;
}) {
  return (
    <div className="eventLabel">
      <button onClick={() => select(events.length ? 0 : -1)}>
        <Flag size={14} /> Events · {events.length}
      </button>
      <button
        aria-label="Add event"
        title="Add event at playhead"
        onClick={() => select(-1)}
      >
        <Plus size={15} />
      </button>
    </div>
  );
}

export function RecentEvents({ recent }: { recent: PlaybackEvent[] }) {
  const last = recent.at(-1);
  const log = useRef<HTMLDivElement>(null);
  function follow() {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }
  useEffect(follow, [recent]);
  return (
    <details className="recentEvents" onToggle={follow}>
      <summary title="Recent events">
        <Flag size={13} />
        <span>{last?.id ?? "Recent events"}</span>
      </summary>
      <div ref={log}>
        <strong>Recent events · absolute time</strong>
        {!last && <small>No events emitted</small>}
        {recent.map((e, i) => (
          <div key={i} title={JSON.stringify(e.payload)}>
            <code>{e.occurrence_s}s</code> {e.id}{" "}
            <small>{JSON.stringify(e.payload)}</small>
          </div>
        ))}
      </div>
    </details>
  );
}

export function EventEditor({
  clip,
  index,
  time,
  select,
  close,
  save,
}: {
  clip: Clip;
  index: number;
  time: number;
  select: (index: number) => void;
  close: () => void;
  save: (key: EventKey | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const event = clip.events[index];
  const [error, fail] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      className="eventEditor"
      ref={dialog}
      onCancel={close}
      aria-label="Clip event"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          try {
            const payload = JSON.parse(String(data.get("payload")));
            if (
              !payload ||
              typeof payload !== "object" ||
              Array.isArray(payload) ||
              Object.values(payload).some((v) => typeof v !== "string")
            )
              throw new Error(
                "Payload must be a JSON object with string values.",
              );
            const id = String(data.get("id"));
            if (id !== event?.id && clip.events.some((key) => key.id === id))
              throw new Error(`Event ID “${id}” is already used in this clip.`);
            save({
              id,
              time_s: Number(data.get("time")),
              payload,
            });
          } catch (err) {
            fail(String(err));
          }
        }}
      >
        <div>
          <Flag size={16} />{" "}
          <strong>{event ? "Edit event" : "Add event"}</strong>
          <span className="space" />
          <button type="button" aria-label="Close event" onClick={close}>
            <X size={16} />
          </button>
        </div>
        {!!clip.events.length && (
          <select
            aria-label="Clip events"
            value={index}
            onChange={(e) => select(Number(e.target.value))}
          >
            <option value={-1}>New event</option>
            {clip.events.map((key, i) => (
              <option key={i} value={i}>
                #{i + 1} · {key.time_s}s · {key.id}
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
            defaultValue={event?.time_s ?? time}
          />
        </label>
        <label>
          Event ID
          <input name="id" required defaultValue={event?.id} />
        </label>
        <label>
          Payload · JSON string map
          <textarea
            name="payload"
            required
            rows={4}
            defaultValue={JSON.stringify(event?.payload ?? {}, null, 2)}
          />
        </label>
        {error && <small role="alert">{error}</small>}
        <div>
          {event && (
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
              <Trash2 size={14} /> Delete event
            </button>
          )}
          <span className="space" />
          <button type="submit">Save event</button>
        </div>
      </form>
    </dialog>
  );
}
