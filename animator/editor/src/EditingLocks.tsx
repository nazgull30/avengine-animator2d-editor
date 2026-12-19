import { useState } from "react";
import type {
  AnimDocument,
  Clip,
  LockedKey,
  LockedTimeRange,
  LockedTrack,
  NodeId,
} from "./session/types";
import { channelKeys } from "./keyBatch";
import type { LockCommand, TransformChannel } from "./session/commands";

type Props = {
  doc: AnimDocument;
  clip: Clip;
  selected: NodeId;
  time_s: number;
  apply: (command: LockCommand) => void;
};

const channels: TransformChannel[] = [
  "translation",
  "rotation",
  "scale",
  "shear",
];
const channelLabels: Record<TransformChannel, string> = {
  translation: "Position",
  rotation: "Rotation",
  scale: "Scale",
  shear: "Shear",
};

function nameOf(doc: AnimDocument, id: NodeId) {
  return doc.skeleton.nodes.find((node) => node.id === id)?.name || id;
}

function clipLabel(doc: AnimDocument, id: string) {
  return doc.clips.find((clip) => clip.id === id)?.name || id;
}

function seconds(value: number) {
  return `${Number(value.toFixed(4))}s`;
}

function sameKey(a: LockedKey, b: LockedKey) {
  return (
    a.clip === b.clip &&
    a.node === b.node &&
    a.channel === b.channel &&
    a.time_s === b.time_s
  );
}

function sameTrack(a: LockedTrack, b: LockedTrack) {
  return a.clip === b.clip && a.node === b.node;
}

export function EditingLocks({ doc, clip, selected, time_s, apply }: Props) {
  const bones = doc.locked_bones ?? [];
  const tracks = doc.locked_tracks ?? [];
  const keys = doc.locked_keys ?? [];
  const ranges = doc.locked_time_ranges ?? [];
  const colorKeys = doc.locked_color_keys ?? [];
  const [start, setStart] = useState(() => String(Number(time_s.toFixed(4))));
  const [end, setEnd] = useState(() =>
    String(Number(Math.min(clip.duration_s, time_s + 1).toFixed(4))),
  );

  const boneLocked = bones.includes(selected);
  const currentTrack = clip.transform_tracks.find(
    (track) => track.node === selected,
  );
  const trackLocked = tracks.some(
    (track) => track.clip === clip.id && track.node === selected,
  );
  const currentKeys = currentTrack
    ? channels
        .flatMap((channel) =>
          channelKeys(currentTrack, channel).map((key) => ({
            channel,
            time_s: key.time_s,
          })),
        )
        .sort(
          (a, b) =>
            a.time_s - b.time_s || a.channel.localeCompare(b.channel),
        )
    : [];
  const lockedElsewhere = keys.filter(
    (key) => key.clip !== clip.id || key.node !== selected,
  );

  const startValue = Number(start);
  const endValue = Number(end);
  const rangeError =
    start.trim() === "" || end.trim() === ""
      ? "Enter both range bounds."
      : !Number.isFinite(startValue) || !Number.isFinite(endValue)
        ? "Enter finite seconds for both bounds."
        : startValue < 0 || endValue > clip.duration_s + 1e-9
          ? `Keep the range inside 0–${seconds(clip.duration_s)}.`
          : startValue > endValue
            ? "Start must be at or before end."
            : ranges.some(
                  (range) =>
                    range.clip === clip.id &&
                    range.start_s === startValue &&
                    range.end_s === endValue,
                )
              ? "That range is already protected."
              : "";

  function toggleBone(locked: boolean, node = selected) {
    apply({
      type: "set_locked_bones",
      nodes: locked
        ? [...bones.filter((item) => item !== node), node]
        : bones.filter((item) => item !== node),
    });
  }

  function toggleTrack(locked: boolean) {
    const track = { clip: clip.id, node: selected };
    apply({
      type: "set_locked_tracks",
      tracks: locked
        ? [...tracks.filter((item) => !sameTrack(item, track)), track]
        : tracks.filter((item) => !sameTrack(item, track)),
    });
  }

  function toggleKey(
    channel: TransformChannel,
    time_s: number,
    locked: boolean,
  ) {
    const key = { clip: clip.id, node: selected, channel, time_s };
    apply({
      type: "set_locked_keys",
      keys: locked
        ? [...keys.filter((item) => !sameKey(item, key)), key]
        : keys.filter((item) => !sameKey(item, key)),
    });
  }

  function unlockKey(key: LockedKey) {
    apply({
      type: "set_locked_keys",
      keys: keys.filter((item) => !sameKey(item, key)),
    });
  }

  function protectRange() {
    if (rangeError) return;
    apply({
      type: "set_locked_time_ranges",
      ranges: [
        ...ranges,
        { clip: clip.id, start_s: startValue, end_s: endValue },
      ],
    });
  }

  function unlockRange(range: LockedTimeRange) {
    apply({
      type: "set_locked_time_ranges",
      ranges: ranges.filter(
        (item) =>
          item.clip !== range.clip ||
          item.start_s !== range.start_s ||
          item.end_s !== range.end_s,
      ),
    });
  }

  function keysInside(range: LockedTimeRange) {
    const target = doc.clips.find((item) => item.id === range.clip);
    return (target?.transform_tracks ?? []).reduce(
      (count, track) =>
        count +
        [...track.translation, ...track.rotation, ...track.scale, ...(track.shear ?? [])].filter(
          (key) => range.start_s <= key.time_s && key.time_s <= range.end_s,
        ).length,
      0,
    );
  }

  return (
    <section className="editingLocks" aria-label="Editing locks">
      <h3>
        Editing locks
        <small>Independent per bone, track, key and range</small>
      </h3>

      <div className="lockGroup">
        <h4>
          Protected bones <small>{bones.length}</small>
        </h4>
        <button type="button" onClick={() => toggleBone(!boneLocked)}>
          {boneLocked ? "Unlock selected bone" : "Lock selected bone"}
        </button>
        {bones.length > 0 && (
          <ul>
            {bones.map((node) => (
              <li key={node}>
                <span>{nameOf(doc, node)}</span>
                <button
                  type="button"
                  aria-label={`Unlock bone ${nameOf(doc, node)}`}
                  onClick={() => toggleBone(false, node)}
                >
                  Unlock
                </button>
              </li>
            ))}
          </ul>
        )}
        <small>
          A bone lock protects the node record, every clip track and every pose
          entry.
        </small>
      </div>

      <div className="lockGroup">
        <h4>
          Protected tracks <small>{tracks.length}</small>
        </h4>
        <button type="button" onClick={() => toggleTrack(!trackLocked)}>
          {trackLocked ? "Unlock selected track" : "Lock selected track"}
        </button>
        {!currentTrack && (
          <small>
            No track yet. A track lock still refuses creating one in this clip.
          </small>
        )}
        {tracks.length > 0 && (
          <ul>
            {tracks.map((track) => (
              <li key={`${track.clip}:${track.node}`}>
                <span>
                  {nameOf(doc, track.node)} · {clipLabel(doc, track.clip)}
                </span>
                <button
                  type="button"
                  aria-label={`Unlock track ${nameOf(doc, track.node)} in ${clipLabel(doc, track.clip)}`}
                  onClick={() =>
                    apply({
                      type: "set_locked_tracks",
                      tracks: tracks.filter((item) => !sameTrack(item, track)),
                    })
                  }
                >
                  Unlock
                </button>
              </li>
            ))}
          </ul>
        )}
        <small>
          A track lock protects one node in one clip without locking the bone
          record elsewhere.
        </small>
      </div>

      <div className="lockGroup">
        <h4>
          Protected keys <small>{keys.length}</small>
        </h4>
        {currentKeys.length === 0 ? (
          <small>No transform keys on the selected track.</small>
        ) : (
          <ul>
            {currentKeys.map((key) => {
              const locked = keys.some((item) =>
                sameKey(item, {
                  clip: clip.id,
                  node: selected,
                  channel: key.channel,
                  time_s: key.time_s,
                }),
              );
              const label = `${channelLabels[key.channel]} key at ${seconds(key.time_s)}`;
              return (
                <li key={`${key.channel}:${key.time_s}`}>
                  <span>
                    {channelLabels[key.channel]} · {seconds(key.time_s)}
                  </span>
                  <button
                    type="button"
                    aria-pressed={locked}
                    aria-label={`${locked ? "Unlock" : "Lock"} ${label}`}
                    onClick={() => toggleKey(key.channel, key.time_s, !locked)}
                  >
                    {locked ? "Unlock" : "Lock"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <small>
          Key locks pin one value and its interpolation. Other keys on the same
          channel stay editable.
        </small>
        {lockedElsewhere.length > 0 && (
          <>
            <h4>
              Keys in other tracks <small>{lockedElsewhere.length}</small>
            </h4>
            <ul>
              {lockedElsewhere.map((key) => (
                <li key={`${key.clip}:${key.node}:${key.channel}:${key.time_s}`}>
                  <span>
                    {nameOf(doc, key.node)} · {clipLabel(doc, key.clip)} ·{" "}
                    {channelLabels[key.channel]} · {seconds(key.time_s)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Unlock ${channelLabels[key.channel]} key at ${seconds(key.time_s)} for ${nameOf(doc, key.node)} in ${clipLabel(doc, key.clip)}`}
                    onClick={() => unlockKey(key)}
                  >
                    Unlock
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="lockGroup">
        <h4>
          Protected color keys <small>{colorKeys.length}</small>
        </h4>
        {colorKeys.length > 0 ? (
          <ul>
            {colorKeys.map((lock) => (
              <li key={`${lock.clip}:${lock.slot}:${lock.layer}:${lock.time_s}`}>
                <span>
                  {lock.slot} · {lock.layer} · {seconds(lock.time_s)} ·{" "}
                  {clipLabel(doc, lock.clip)}
                </span>
                <button
                  type="button"
                  aria-label={`Unlock ${lock.layer} tint key at ${seconds(lock.time_s)} for ${lock.slot} in ${clipLabel(doc, lock.clip)}`}
                  onClick={() =>
                    apply({
                      type: "set_locked_color_keys",
                      keys: colorKeys.filter((item) => item !== lock),
                    })
                  }
                >
                  Unlock
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <small>No protected color keys.</small>
        )}
        <small>
          A color key lock pins one light or dark tint value and its
          interpolation. The other tint end and sibling times stay editable.
          Lock and unlock a key from its row in the Slot keys panel.
        </small>
      </div>

      <div className="lockGroup">
        <h4>
          Protected time ranges <small>{ranges.length}</small>
        </h4>
        {ranges.length > 0 ? (
          <ul>
            {ranges.map((range) => {
              const inside = keysInside(range);
              return (
                <li key={`${range.clip}:${range.start_s}:${range.end_s}`}>
                  <span>
                    {clipLabel(doc, range.clip)} · {seconds(range.start_s)} –{" "}
                    {seconds(range.end_s)} · {inside} key{inside === 1 ? "" : "s"}
                  </span>
                  <button
                    type="button"
                    aria-label={`Unlock time range ${seconds(range.start_s)} to ${seconds(range.end_s)} in ${clipLabel(doc, range.clip)}`}
                    onClick={() => unlockRange(range)}
                  >
                    Unlock
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <small>No protected ranges.</small>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            protectRange();
          }}
        >
          <label>
            Start
            <input
              aria-label="Range start"
              type="number"
              step="0.001"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </label>
          <label>
            End
            <input
              aria-label="Range end"
              type="number"
              step="0.001"
              value={end}
              onChange={(event) => setEnd(event.target.value)}
            />
          </label>
          <button type="submit" disabled={!!rangeError}>
            Protect time range
          </button>
        </form>
        {rangeError && <small role="alert">{rangeError}</small>}
        <small>
          Timing only: keys inside the range cannot be inserted, removed or
          moved across a boundary, while values at already keyed times stay
          editable.
        </small>
      </div>
    </section>
  );
}
