// Timeline control for one mask's animated keys in the current clip.
//
// The lane draws every authored key at its frame and shades each interval where
// the stepped activation flag is off, so an inactive stretch is visible without
// seeking. The controls author exactly two things, in the same command path as
// the viewport handles: a key at the playhead carrying the currently sampled
// offsets (inserting never moves the outline), the activation flag of the key
// at the playhead, and the removal of that key. A time range lock refuses each
// of them through the same document command, and the refusal is reported.

import { Trash2 } from "lucide-react";
import { compactOffsets, maskKeyAt, maskKeys, maskOffsets, maskState } from "./maskKeys";
import type { MaskKeyCommand } from "./session/commands";
import type { ClipId, SlotRangeMask, Vec2 } from "./session/types";

const roundedOffsets = (offsets: Vec2[]) =>
  compactOffsets(offsets.map(({ x, y }) => ({ x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) })));

type Props = {
  mask: SlotRangeMask;
  clip: ClipId;
  time_s: number;
  end: number;
  position: (frame: number) => string;
  frameOf: (time_s: number) => number;
  choose: (mask: string, time_s: number) => void;
  apply: (command: MaskKeyCommand) => void;
};

/** Frames between consecutive keys, half-open, as the runtime steps them. */
export function maskIntervals(
  mask: SlotRangeMask,
  clip: ClipId,
  frameOf: (time_s: number) => number,
  end: number,
) {
  const keys = maskKeys(mask, clip);
  return keys.flatMap((key, index) => {
    if (key.active !== false) return [];
    const from = frameOf(key.time_s);
    const next = keys[index + 1];
    const to = next ? frameOf(next.time_s) : end;
    return [{ from, to }];
  });
}

export function MaskKeyLane({
  mask,
  clip,
  time_s,
  end,
  position,
  frameOf,
  choose,
  apply,
}: Props) {
  const keys = maskKeys(mask, clip);
  const key = maskKeyAt(mask, clip, time_s);
  const state = maskState(mask, clip, time_s);
  const set = (active: boolean, offsets = key?.offsets ?? []) =>
    apply({ type: "set_mask_key", mask: mask.id, clip, time_s, active, offsets });
  return (
    <div
      className={`lane maskLane ${state.active ? "" : "off"}`}
      aria-label="Mask keys"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {maskIntervals(mask, clip, frameOf, end).map(({ from, to }) => (
        <i
          key={`${from}-${to}`}
          className="maskOff"
          style={{ left: position(from), width: `${((100 * (to - from)) / end).toFixed(3)}%` }}
          aria-hidden="true"
        />
      ))}
      {keys.map((entry) => (
        <button
          key={entry.time_s}
          className={`timelineKey maskKey ${entry.active === false ? "inactive" : ""}`}
          style={{ left: position(frameOf(entry.time_s)), color: entry.active === false ? "#8d99a6" : "#78cdff" }}
          aria-label={`Mask key at ${entry.time_s}s`}
          aria-pressed={entry.time_s === time_s}
          title={`${entry.active === false ? "Inactive" : "Active"} mask key at ${entry.time_s}s${
            entry.offsets?.length ? " · offsets stored" : ""
          }`}
          onClick={() => choose(mask.id, entry.time_s)}
        >
          ◆
        </button>
      ))}
      <div className="maskKeyTools">
        <button
          title="Insert a mask key at the playhead with the current outline"
          disabled={!!key}
          onClick={() =>
            key ? undefined : set(state.active, roundedOffsets(maskOffsets(mask.polygon, state.polygon)))}
        >
          Key mask
        </button>
        <button
          aria-pressed={key ? key.active !== false : state.active}
          disabled={!key}
          title={key ? "Toggle this key's activation" : "Insert a key to animate activation"}
          onClick={() => key && set(key.active === false)}
        >
          {state.active ? "Active" : "Off"}
        </button>
        <button
          aria-label="Remove mask key"
          disabled={!key}
          title="Remove the mask key at the playhead"
          onClick={() => apply({ type: "remove_mask_key", mask: mask.id, clip, time_s })}
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}
