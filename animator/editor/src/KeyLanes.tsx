import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { DiamondPlus, Trash2 } from "lucide-react";
import type { TransformChannel } from "./session/commands";
import type { Clip } from "./session/types";
import type { MultiKeys } from "./MultiKeys";

import { channelKeys } from "./keyBatch";

const channels = ["translation", "rotation", "scale", "shear"] as const;
const labels = {
  translation: "Position",
  rotation: "Rotation",
  scale: "Scale",
  shear: "Shear",
};
const colors = {
  translation: "#89b6ff",
  rotation: "#66e2bf",
  scale: "#fac371",
  shear: "#c79bff",
};

type Selection = {
  track?: Clip["transform_tracks"][number];
  active: TransformChannel;
  time: number;
  choose: (channel: TransformChannel, time: number) => void;
  remove: (channel: TransformChannel, time: number) => void;
};

export function KeyLabels({
  track,
  active,
  time,
  choose,
  remove,
  insert,
  sampled,
}: Selection & {
  insert: (channel: TransformChannel) => void;
  sampled: boolean;
}) {
  return channels.map((channel) => {
    const keyed = channelKeys(track, channel).some((k) => k.time_s === time);
    const label = labels[channel];
    return (
      <div
        key={channel}
        className={`keyLabel ${active === channel ? "selected" : ""}`}
      >
        <button
          aria-pressed={active === channel}
          onClick={() => choose(channel, time)}
        >
          <span style={{ color: colors[channel] }}>◆</span>
          {label}
        </button>
        <button
          title={`Insert ${label} key`}
          aria-label={`Insert ${label} key`}
          disabled={!sampled || keyed}
          onClick={() => insert(channel)}
        >
          <DiamondPlus size={14} />
        </button>
        <button
          title={`Delete ${label} key`}
          aria-label={`Delete ${label} key`}
          disabled={!keyed}
          onClick={() => remove(channel, time)}
        >
          <Trash2 size={13} />
        </button>
      </div>
    );
  });
}

export function KeyLanes({
  track,
  active,
  time,
  choose,
  remove,
  position,
  move,
  multi,
  end,
  frameOf,
}: Selection & {
  multi: MultiKeys;
  position: (time: number) => string;
  frameOf: (time: number) => number;
  end: number;
  move: (channel: TransformChannel, from: number, frame: number) => void;
}) {
  const drag = useRef<{ x: number; pointer: number; width: number } | null>(
    null,
  );
  const dragged = useRef(false);
  const [ghost, preview] = useState<{
    channel: TransformChannel;
    frame: number;
  } | null>(null);
  function cancel() {
    drag.current = null;
    preview(null);
  }
  return channels.map((channel) => (
    <div
      key={channel}
      className={`lane keyLane ${channel === active ? "selected" : ""}`}
      onPointerDown={() => choose(channel, time)}
    >
      {channelKeys(track, channel).map(({ time_s, interpolation }) => {
        const label = `${labels[channel]} key at ${time_s}s`;
        const frame = frameOf(time_s);
        const picked = multi.has(channel, time_s);
        const group = picked && multi.count > 1;
        function moveAndFocus(button: HTMLButtonElement, target: number) {
          // A successful move replaces the source button with a new time identity,
          // and the revision in the lane list's key remounts every channel lane,
          // so the search has to run on the still-live lane container afterwards.
          // It stays scoped to the channel lanes: the collapsed joint row above
          // them draws a pressed summary dot that would otherwise win the search.
          const lanes = button.closest(".lanes")!;
          flushSync(() => {
            if (group) multi.shift(Math.round(target - frame));
            else move(channel, time_s, target);
          });
          lanes.querySelector<HTMLButtonElement>(".keyLane [aria-pressed=true]")?.focus();
        }
        return (
          <button
            key={time_s}
            className="timelineKey"
            style={{ left: position(time_s), color: colors[channel] }}
            aria-label={label}
            aria-pressed={picked}
            title={`${label} · ${interpolation.mode} · Drag or Shift + ←/→ to move · Delete`}
            onClick={(e) => {
              if (!e.detail) multi.pick(channel, time_s, e);
              else if (group && !dragged.current && !(e.ctrlKey || e.metaKey || e.shiftKey))
                multi.single(channel, time_s);
            }}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (e.button !== 0 || !e.isPrimary) return;
              dragged.current = false;
              multi.pick(channel, time_s, e);
              if (e.ctrlKey || e.metaKey || e.shiftKey) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = {
                pointer: e.pointerId,
                x: e.clientX,
                width: e.currentTarget.parentElement!.clientWidth,
              };
            }}
            onPointerMove={(e) => {
              const start = drag.current;
              if (start?.pointer !== e.pointerId) return;
              const dx = e.clientX - start.x;
              preview(
                Math.abs(dx) < 3
                  ? null
                  : {
                      channel,
                      frame: group ? frame + Math.round((dx * end) / start.width) : Math.max(
                        0,
                        Math.min(
                          end,
                          Math.round(frame + (dx * end) / start.width),
                        ),
                      ),
                    },
              );
            }}
            onLostPointerCapture={cancel}
            onPointerCancel={cancel}
            onPointerUp={(e) => {
              if (drag.current?.pointer !== e.pointerId) return;
              if (ghost) {
                dragged.current = true;
                moveAndFocus(e.currentTarget, ghost.frame);
              }
              cancel();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                dragged.current = true;
                cancel();
                e.currentTarget.blur();
              }
              if (e.code === "Space") e.stopPropagation();
              if (multi.count > 1 || (multi.count && !picked)) return;
              if (e.key === "Delete" || e.key === "Backspace") {
                e.preventDefault();
                remove(channel, time_s);
              }
              if (
                e.shiftKey &&
                (e.key === "ArrowLeft" || e.key === "ArrowRight")
              ) {
                e.stopPropagation();
                e.preventDefault();
                const next =
                  e.key === "ArrowLeft"
                    ? Math.ceil(frame) - 1
                    : Math.floor(frame) + 1;
                if (next < 0 || next > end) return;
                moveAndFocus(e.currentTarget, next);
              }
            }}
          />
        );
      })}
      {ghost?.channel === channel && (
        <span
          className="keyGhost"
          style={{ left: `${(100 * ghost.frame) / (end || 1)}%` }}
        >
          F {+ghost.frame.toFixed(3)}
        </span>
      )}
    </div>
  ));
}
