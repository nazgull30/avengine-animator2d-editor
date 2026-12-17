import { useEffect, useMemo, useRef, useState } from "react";
import { MotionPreview } from "./MotionPreview";
import { Library, Plus, Trash2 } from "lucide-react";
import type { TransferTarget } from "../RetargetDialog";
import { bundledMotions, categoryOf, type MotionSource } from "./catalog";
import { libraries, readLibrary } from "./projectLibrary";
import {
  createMotionLibraryStore,
  MOTION_CATEGORIES,
  MOTION_CATEGORY_LABELS,
  type MotionCategory,
  type MotionRecordMeta,
} from "./store";
import "./library.css";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function MotionLibrary({
  target,
  selected,
  pick,
  clear,
}: {
  target: TransferTarget;
  selected?: string;
  pick: (motion: MotionSource) => void;
  clear: () => void;
}) {
  const doc = target.snapshot.document;
  const [store] = useState(() => createMotionLibraryStore());
  const [bundled, setBundled] = useState<MotionSource[]>([]);
  const [packKey, selectPack] = useState("");
  const pack = libraries.get(packKey);
  const picker = useRef<HTMLInputElement>(null);
  const ticket = useRef(0);
  const [category, browse] = useState<MotionCategory>("other");
  const [entries, list] = useState<MotionRecordMeta[]>([]);
  const [editing, edit] = useState(false);
  const [busy, lock] = useState(false);
  const [error, report] = useState("");
  const [notice, notify] = useState("");
  const [clip, choose] = useState(doc.clips[0]);
  const [label, rename] = useState(clip?.name ?? "");
  const [group, classify] = useState(categoryOf(clip?.id ?? ""));
  const [query, search] = useState("");

  useEffect(() => {
    let active = true;
    bundledMotions()
      .then(({ entries, skipped }) => {
        if (!active) return;
        setBundled(entries);
        if (skipped.length) report(`Could not read: ${skipped.join(", ")}.`);
      })
      .catch((e) => {
        if (active) report(message(e));
      });
    store
      .list()
      .then(({ entries, skipped }) => {
        if (!active) return;
        list(entries);
        if (skipped.length)
          report(`${skipped.length} saved motions could not be read.`);
      })
      .catch((e) => {
        if (active) report(message(e));
      });
    return () => {
      active = false;
      ticket.current++;
      store.close();
    };
  }, [store]);

  const [hover, setHover] = useState<string>();
  const [focus, setFocus] = useState<string>();
  function switchTo(next: MotionCategory) {
    setHover(undefined);
    setFocus(undefined);
    clear();
    browse(next);
    notify("");
  }

  function showLibrary(key: string) {
    switchTo(category);
    report("");
    selectPack(key);
  }

  async function loadLibrary(file: File) {
    const request = ++ticket.current;
    lock(true);
    report("");
    notify("");
    try {
      const next = await readLibrary(file);
      if (request !== ticket.current) return next.close();
      libraries.set(next.key, next);
      showLibrary(next.key);
    } catch (e) {
      if (request === ticket.current) report(message(e));
    } finally {
      if (request === ticket.current) lock(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    lock(true);
    report("");
    try {
      const snapshot = target.session.exportRon();
      if (snapshot.revision !== target.snapshot.revision)
        throw Error(
          "The project changed. Reopen Transfer clip to save the latest version.",
        );
      const { entry } = await store.save({
        label,
        category: group,
        clip_id: clip.id,
        ron: snapshot.document,
        summary: {
          clip_name: clip.name,
          clip_duration_s: clip.duration_s,
          node_count: doc.skeleton.nodes.length,
          clip_count: doc.clips.length,
        },
      });
      list((prev) => [entry, ...prev]);
      edit(false);
      selectPack("");
      switchTo(group);
      notify(`Saved “${entry.label}” in this browser.`);
    } catch (e) {
      report(message(e));
    } finally {
      lock(false);
    }
  }

  async function remove(entry: MotionRecordMeta) {
    if (
      !window.confirm(
        `Delete “${entry.label}” from this browser’s Motion library? This cannot be undone.`,
      )
    )
      return;
    lock(true);
    report("");
    try {
      await store.remove(entry.id);
      if (selected === entry.id) clear();
      list((prev) => prev.filter((other) => other.id !== entry.id));
      notify(`Deleted “${entry.label}”.`);
    } catch (e) {
      report(message(e));
    } finally {
      lock(false);
    }
  }

  const saved = useMemo(
    () =>
      entries.map((entry) => ({
        entry,
        motion: {
          key: entry.id,
          category: entry.category,
          label: entry.label,
          clipId: entry.clip_id,
          read: async () => {
            const record = await store.get(entry.id);
            if (record.updated_at !== entry.updated_at)
              throw Error(
                "Saved motion changed. Reopen Transfer clip to refresh the library.",
              );
            return record.document.ron;
          },
        },
      })),
    [entries, store],
  );
  const personal = saved.filter(({ entry }) => entry.category === category);
  const presets = bundled.filter((motion) => motion.category === category);
  // A query searches every category of the current source, not just the open one.
  const queryText = query.trim().toLowerCase();
  const found = (motion: MotionSource) =>
    !queryText ||
    `${motion.label} ${motion.clipId ?? ""}`.toLowerCase().includes(queryText);
  const savedMatches = saved.filter(({ motion }) => found(motion));
  const presetMatches = bundled.filter(found);
  const motions = queryText
    ? pack
      ? pack.motions.filter(found)
      : [...savedMatches.map((item) => item.motion), ...presetMatches]
    : (pack?.motions ?? [
        ...personal.map((item) => item.motion),
        ...presets,
      ]);
  const preview = [hover, focus, selected]
    .map((key) => motions.find((m) => m.key === key))
    .find(Boolean);
  const rows = queryText ? savedMatches : personal;
  const choices = pack
    ? queryText
      ? pack.motions.filter(found)
      : pack.motions
    : queryText
      ? presetMatches
      : presets;
  function button(motion: MotionSource) {
    return (
      <button
        key={motion.key}
        title={motion.label}
        onPointerEnter={() => setHover(motion.key)}
        onPointerLeave={() => setHover(undefined)}
        onFocus={() => {
          setFocus(motion.key);
          setHover(undefined);
        }}
        onBlur={() => setFocus(undefined)}
        aria-pressed={motion.key === selected}
        onClick={() => {
          notify("");
          pick(motion);
        }}
      >
        {motion.label}
      </button>
    );
  }
  return (
    <div role="region" className="motionShelf" aria-label="Motion library">
      <div className="shelfHeading">
        <Library size={16} />
        <b>Motion library</b>
        {!editing && (
          <>
            <input
              hidden
              type="file"
              accept=".zip,application/zip"
              ref={picker}
              aria-label="Library project ZIP"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void loadLibrary(file);
              }}
            />
            <button
              disabled={busy}
              title="Add an Animator project ZIP for this tab only"
              onClick={() => picker.current?.click()}
            >
              Load library
            </button>
          </>
        )}
        <button
          disabled={busy || !clip}
          aria-expanded={editing}
          onClick={() => {
            if (!editing) clear();
            edit(!editing);
            report("");
            notify("");
          }}
        >
          {!editing && <Plus size={14} />}
          {editing ? "Back to library" : "Save current clip"}
        </button>
      </div>
      {editing ? (
        <form onSubmit={save}>
          <span>
            Save a project snapshot in this browser only. Image files are not
            included.
          </span>
          <div className="motionFields">
            <label>
              Project clip
              <select
                aria-label="Project clip"
                value={clip.id}
                onChange={(e) => {
                  const next = doc.clips[e.target.selectedIndex];
                  choose(next);
                  rename(next.name);
                  classify(categoryOf(next.id));
                }}
              >
                {doc.clips.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Label
              <input
                required
                value={label}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <label>
              Category
              <select
                aria-label="Category"
                value={group}
                onChange={(e) => classify(e.target.value as MotionCategory)}
              >
                {MOTION_CATEGORIES.map((id) => (
                  <option key={id} value={id}>
                    {MOTION_CATEGORY_LABELS[id]}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={busy || !label.trim()}>
              Save motion
            </button>
          </div>
        </form>
      ) : (
        <>
          {libraries.size > 0 && (
            <div className="motionPacks">
              <select
                aria-label="Motion source"
                value={packKey}
                disabled={busy}
                onChange={(e) => showLibrary(e.target.value)}
              >
                <option value="">Saved &amp; bundled motions</option>
                {[...libraries.values()].map(({ key, label, motions }) => (
                  <option key={key} value={key}>
                    {label} ({motions.length})
                  </option>
                ))}
              </select>
              {pack && (
                <button
                  disabled={busy}
                  title="Remove from this tab only"
                  onClick={() => {
                    libraries.delete(pack.key);
                    pack.close();
                    showLibrary("");
                  }}
                >
                  <Trash2 size={14} /> Remove library
                </button>
              )}
            </div>
          )}
          {!pack && (
            <div
              className="motionCategories"
              role="group"
              aria-label="Motion categories"
            >
              {MOTION_CATEGORIES.map((id) => (
                <button
                  key={id}
                  aria-pressed={category === id}
                  onClick={() => switchTo(id)}
                >
                  {MOTION_CATEGORY_LABELS[id]}
                </button>
              ))}
            </div>
          )}
          <div className="motionSearch">
            <input
              type="search"
              aria-label="Search motions"
              placeholder="Search motions"
              value={query}
              disabled={busy}
              onChange={(e) => {
                search(e.target.value);
                setHover(undefined);
                setFocus(undefined);
                notify("");
              }}
            />
            {queryText && (
              <span role="status">
                {motions.length} {motions.length === 1 ? "match" : "matches"}
              </span>
            )}
          </div>
          <div className="motionChoices">
            {!pack &&
              rows.map(({ entry, motion }) => (
                <div className="personalMotion" key={entry.id}>
                  {button(motion)}
                  <button
                    aria-label={`Delete ${entry.label}`}
                    disabled={busy}
                    onClick={() => void remove(entry)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            {choices.map(button)}
            {!motions.length && (
              <span>
                {queryText
                  ? "No motions match this search."
                  : "No motions here yet. Load a project ZIP or save a clip."}
              </span>
            )}
          </div>
          <aside className="motionMonitor">
            {preview ? (
              <MotionPreview key={preview.key} motion={preview} />
            ) : (
              <span>Hover or focus a motion to preview</span>
            )}
          </aside>
        </>
      )}
      {error && <div role="alert">{error}</div>}
      {notice && <div role="status">{notice}</div>}
    </div>
  );
}
