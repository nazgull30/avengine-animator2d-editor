import { Copy, Star } from "lucide-react";
import type { AnimDocument, Skin } from "./session/types";

export type Commit = (
  doc: AnimDocument,
  done?: () => void,
  active?: string,
) => void;

function attachmentIds(doc: AnimDocument) {
  const ids = new Set(
    doc.skins.flatMap((s) =>
      s.slots.flatMap((g) => g.attachments.map((a) => a.id)),
    ),
  );
  let i = 0;
  return () => {
    do i++;
    while (ids.has(`art_${i}`));
    return `art_${i}`;
  };
}

function duplicate(doc: AnimDocument, skin: Skin): Skin {
  let i = 1;
  while (doc.skins.some((s) => s.id === `skin_${i}`)) i++;
  const id = `skin_${i}`;
  const next = attachmentIds(doc);
  const defaults = new Map(doc.slots.map((s) => [s.id, s.default_attachment]));
  return {
    id,
    name: `${skin.name || skin.id} copy ${i}`,
    slots: skin.slots.map((group) => {
      // A skin has no separate defaults. Put copied setup art first so
      // promoting this copy will preserve the source's setup appearance.
      const preferred = defaults.get(group.slot);
      const attachments = [...group.attachments].sort(
        (a, b) => Number(b.id === preferred) - Number(a.id === preferred),
      );
      return {
        ...group,
        attachments: attachments.map((a) => ({ ...a, id: next() })),
      };
    }),
  };
}

export function SkinSetup({
  doc,
  skin,
  commit,
}: {
  doc: AnimDocument;
  skin: Skin;
  commit: Commit;
}) {
  const current = skin.id === doc.default_skin;
  const first = new Map(skin.slots.map((g) => [g.slot, g.attachments[0]?.id]));
  const locked = new Set(doc.layers.filter((l) => l.locked).map((l) => l.id));
  const blocked = doc.slots.find(
    (s) => s.default_attachment && (locked.has(s.layer) || !first.get(s.id)),
  );
  function promote() {
    if (blocked || current) return;
    commit({
      ...doc,
      default_skin: skin.id,
      slots: doc.slots.map((s) =>
        s.default_attachment
          ? { ...s, default_attachment: first.get(s.id)! }
          : s,
      ),
    });
  }
  return (
    <div className="skinSetup">
      <small>
        {current ? "Default skin" : "Active skin"} · {skin.id}
      </small>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(
            new FormData(e.currentTarget).get("skinName"),
          ).trim();
          if (name && name !== skin.name)
            commit({
              ...doc,
              skins: doc.skins.map((s) => (s === skin ? { ...s, name } : s)),
            });
        }}
      >
        <input
          aria-label="Skin name"
          name="skinName"
          defaultValue={skin.name}
          required
          pattern=".*\S.*"
        />
        <button>Rename skin</button>
      </form>
      <div className="skinActions">
        <button
          onClick={() => {
            const copy = duplicate(doc, skin);
            commit({ ...doc, skins: [...doc.skins, copy] }, undefined, copy.id);
          }}
        >
          <Copy size={12} />
          Duplicate skin
        </button>
        {!current && (
          <button disabled={!!blocked} onClick={promote}>
            <Star size={12} />
            Make default
          </button>
        )}
      </div>
      {!current && (
        <small>
          {blocked
            ? `Cannot switch defaults: ${blocked.name || blocked.id} ${locked.has(blocked.layer) ? "is locked" : "needs artwork"}.`
            : "Make default uses the first attachment for each slot with a default. Clip keys stay unchanged."}
        </small>
      )}
    </div>
  );
}
