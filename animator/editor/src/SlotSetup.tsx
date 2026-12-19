import { useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { RangeMasks } from "./RangeMasks";
import type { RangeMaskCommand } from "./session/commands";
import { SkinPreview } from "./SkinPreview";
import { SkinSetup, type Commit } from "./SkinSetup";
import { ImageBindings, meshArtworkRegions } from "./assets/ImageBindings";
import type { ImageAssets } from "./imageAssets";
import type { AnimDocument, Attachment, Slot } from "./session/types";

const TINT_VERSION = 7;

function tintHex(color: { r: number; g: number; b: number }) {
  const channel = (value: number) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

function readTint(hex: string, alpha: number) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return undefined;
  const color = {
    r: parseInt(hex.slice(1, 3), 16) / 255,
    g: parseInt(hex.slice(3, 5), 16) / 255,
    b: parseInt(hex.slice(5, 7), 16) / 255,
    a: Math.min(1, Math.max(0, alpha)),
  };
  return color.r === 1 && color.g === 1 && color.b === 1 && color.a === 1
    ? undefined
    : color;
}

function removalBlock(doc: AnimDocument, slot: Slot) {
  if (doc.slot_range_masks?.some(({ range }) => range.first === slot.id || range.last === slot.id))
    return "Change the range mask endpoint before removing this slot.";
  const uses = doc.skins.flatMap((s) =>
    s.slots.filter((g) => g.slot === slot.id),
  );
  if (uses.length !== 1 || uses[0].attachments.length !== 1)
    return "Other attachments or skins use this slot.";
  if (doc.masks.some((m) => m.slots.includes(slot.id)))
    return "Used by a mask.";
  if (
    doc.clips.some(
      (c) =>
        c.draw_order_tracks.some((t) => t.slot === slot.id) ||
        c.attachment_tracks.some(
          (t) =>
            t.slot === slot.id ||
            t.keys.some((k) => k.attachment === slot.default_attachment),
        ),
    )
  )
    return "Used by a clip track.";
}

type Props = {
  doc: AnimDocument;
  bone: string;
  revision: number;
  images: ImageAssets;
  imageIds: readonly string[];
  skinId: string;
  commit: Commit;
  applyMask: (command: RangeMaskCommand) => void;
  mask: string | undefined;
  selectMask: (id?: string) => void;
  children: ReactNode;
};

export function SlotSetup({
  children,
  skinId,
  doc,
  bone,
  revision,
  images,
  imageIds,
  applyMask,
  mask,
  selectMask,
  commit,
}: Props) {
  const [editing, edit] = useState(false);
  const [choice, choose] = useState<string>();
  const slots = doc.slots.filter((s) => s.bone === bone);
  const slot =
    choice === ""
      ? undefined
      : (slots.find((s) => s.id === choice) ?? slots[0]);
  const skin = doc.skins.find((s) => s.id === skinId)!;
  const current = skin.id === doc.default_skin;
  const group = skin.slots.find((g) => g.slot === slot?.id);
  const [picked, pick] = useState<string>();
  const [draft, start] = useState<string>();
  const draftKey = JSON.stringify([revision, skinId, slot?.id]);
  const adding = !!slot && draft === draftKey;
  const arts = group?.attachments ?? [];
  const attachment = adding
    ? undefined
    : (arts.find((a) => a.id === picked) ??
      arts.find((a) => a.id === slot?.default_attachment) ??
      arts[0]);
  function selectSlot(id?: string) {
    choose(id);
    pick(undefined);
    start(undefined);
  }
  const asset =
    editing && attachment?.kind.kind === "image"
      ? attachment.kind.asset
      : undefined;
  const locked = doc.layers.find((l) => l.id === slot?.layer)?.locked;
  const blocked = slot && removalBlock(doc, slot);
  const layer =
    doc.layers.find((l) => !l.locked && l.visible && !l.mask) ??
    doc.layers.find((l) => !l.locked);
  function prefer(slot: Slot, art: Attachment) {
    commit({
      ...doc,
      slots: current
        ? doc.slots.map((s) =>
            s === slot ? { ...s, default_attachment: art.id } : s,
          )
        : doc.slots,
      skins: doc.skins.map((s) =>
        s === skin
          ? {
              ...s,
              slots: s.slots.map((g) =>
                g === group
                  ? {
                      ...g,
                      attachments: [art, ...arts.filter((a) => a !== art)],
                    }
                  : g,
              ),
            }
          : s,
      ),
    });
  }
  function update(next?: Slot, art?: Attachment) {
    const groups =
      !group && next && art
        ? [...skin.slots, { slot: next.id, attachments: [art] }]
        : skin.slots.flatMap((g) => {
            if (g !== group) return [g];
            if (!art) return [];
            return [
              {
                ...g,
                attachments: !attachment
                  ? [...g.attachments, art]
                  : g.attachments.map((a) => (a === attachment ? art : a)),
              },
            ];
          });
    commit(
      {
        ...doc,
        schema_version: next?.tint || next?.dark_tint
          ? (doc.schema_version < TINT_VERSION ? TINT_VERSION : doc.schema_version)
          : doc.schema_version,
        slots:
          !slot && next
            ? [...doc.slots, next]
            : doc.slots.flatMap((s) => (s !== slot ? [s] : next ? [next] : [])),
        skins: doc.skins.map((s) => (s === skin ? { ...s, slots: groups } : s)),
      },
      () => {
        selectSlot(next?.id);
        pick(art?.id);
      },
    );
  }
  return (
    <>
      <div className="setupTabs">
        <button aria-pressed={!editing} onClick={() => edit(false)}>
          Joint
        </button>
        <button aria-pressed={editing} onClick={() => edit(true)}>
          Slots · {slots.length}
        </button>
      </div>
      {!editing ? (
        children
      ) : (
        <section className="properties slotSetup">
          <details>
            <summary>Range masks · {doc.slot_range_masks?.length ?? 0}</summary>
            <RangeMasks key={revision} doc={doc} bone={bone} selected={mask}
              select={selectMask} apply={applyMask} />
          </details>
          <SkinSetup
            key={JSON.stringify([revision, skinId])}
            {...{ doc, skin, commit }}
          />
          <h3>
            {slot ? "Joint slot" : "New slot"}
            {slot && current && (
              <button onClick={() => selectSlot("")}>
                <Plus size={14} />
                Add slot
              </button>
            )}
          </h3>
          {slots.length > 0 && (
            <select
              aria-label="Joint slot"
              value={slot?.id ?? ""}
              onChange={(e) => selectSlot(e.target.value)}
            >
              {!slot && <option value="">New slot</option>}
              {slots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {s.id}
                </option>
              ))}
            </select>
          )}
          {slot && arts.length > 0 && (
            <label className="skinArt">
              Attachment
              <select
                value={attachment?.id ?? ""}
                onChange={(e) => {
                  start(undefined);
                  pick(e.target.value);
                }}
              >
                {adding && <option value="">New attachment</option>}
                {arts.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.name} · {a.id}
                    {a.id === slot.default_attachment ? " ★" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {locked || !layer ? (
            <small>No editable layer for this slot.</small>
          ) : !slot && !current ? (
            <small>Add new slots in the default skin.</small>
          ) : (
            <>
              {slot && attachment && (
                <div className="skinActions">
                  <button onClick={() => start(draftKey)}>
                    <Plus size={12} />
                    Add alternate
                  </button>
                  <button
                    disabled={
                      current
                        ? attachment.id === slot.default_attachment
                        : attachment === arts[0]
                    }
                    onClick={() => prefer(slot, attachment)}
                  >
                    {current
                      ? attachment.id === slot.default_attachment
                        ? "★ Default"
                        : "Set default"
                      : attachment === arts[0]
                        ? "First"
                        : "Move first"}
                  </button>
                </div>
              )}
              {slot &&
                attachment &&
                attachment.id !== slot.default_attachment && (
                  <SkinPreview attachment={attachment} images={images} />
                )}
              <SlotForm
                key={JSON.stringify([
                  revision,
                  skinId,
                  slot?.id,
                  attachment?.id,
                ])}
                {...{ doc, bone, slot, attachment, images, imageIds, update }}
                layer={layer.id}
              />
              {slot && current && attachment && (
                <>
                  <button
                    className="removeSlot"
                    disabled={!!blocked}
                    onClick={() => !blocked && update()}
                  >
                    <Trash2 size={13} />
                    Delete slot
                  </button>
                  {blocked && <small>{blocked}</small>}
                </>
              )}
            </>
          )}
        </section>
      )}
      <ImageBindings
        key={asset}
        images={images}
        requiredIds={asset ? [asset, ...imageIds] : imageIds}
        meshArtwork={meshArtworkRegions(doc)}
      />
    </>
  );
}

function SlotForm({
  doc,
  bone,
  slot,
  attachment,
  images,
  imageIds,
  update,
  layer,
}: Pick<Props, "doc" | "bone" | "images" | "imageIds"> & {
  slot?: Slot;
  attachment?: Attachment;
  layer: string;
  update: (slot: Slot, attachment: Attachment) => void;
}) {
  const [kind, setKind] = useState(attachment?.kind.kind ?? "image");
  const original = attachment?.kind;
  const size = original && "size" in original ? original.size : undefined;
  const pivot = attachment?.pivot;
  const angle = Number(
    (((pivot?.rotation_rad ?? 0) * 180) / Math.PI).toFixed(5),
  );
  const unit = 80 / doc.units.pixels_per_unit;
  let i = 1;
  if (!attachment) {
    const ids = new Set([
      ...imageIds,
      ...doc.slots.map((s) => s.id),
      ...doc.skins.flatMap((s) =>
        s.slots.flatMap((g) => g.attachments.map((a) => a.id)),
      ),
    ]);
    // A deleted slot's local binding may still be needed by Undo.
    while (
      ids.has(`art_${i}`) ||
      ids.has(`slot_${i}`) ||
      ids.has(`image_${i}`) ||
      images.file(`image_${i}`)
    )
      i++;
  }
  const name = slot?.name ?? `Slot ${i}`;
  const alternate = !!slot && !attachment;
  function field(label: string, key: string, value: number, positive = false) {
    return (
      <label key={key}>
        {label}
        <input
          type="number"
          step="any"
          required
          min={positive ? Number.MIN_VALUE : undefined}
          name={key}
          defaultValue={value}
        />
      </label>
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const text = (key: string) => String(data.get(key));
        const num = (key: string) => Number(text(key));
        const label = text("label") === name ? name : text("label").trim();
        const dimensions = { x: num("width"), y: num("height") };
        const art: Attachment = {
          id: attachment?.id ?? `art_${i}`,
          name: slot
            ? text("artName") === attachment?.name
              ? attachment.name
              : text("artName").trim()
            : label,
          pivot: {
            offset: { x: num("px"), y: num("py") },
            rotation_rad:
              pivot && num("degrees") === angle
                ? pivot.rotation_rad
                : (num("degrees") * Math.PI) / 180,
          },
          kind:
            original?.kind === "polygon" || original?.kind === "mesh" || original?.kind === "linked_mesh"
              ? original
              : kind === "circle"
                ? { kind, radius: num("radius") }
                : kind === "image"
                  ? {
                      kind,
                      size: dimensions,
                      asset: text("asset"),
                      region:
                        original?.kind === "image" ? original.region : null,
                    }
                  : { kind: "rect", size: dimensions },
        };
        update(
          {
            id: slot?.id ?? `slot_${i}`,
            name: label,
            bone,
            layer: text("layer"),
            draw_order: num("order"),
            blend_mode: text("blend") as Slot["blend_mode"],
            default_attachment: slot ? slot.default_attachment : art.id,
            tint: readTint(text("tintColor"), num("tintAlpha")),
            dark_tint: data.get("darkEnabled")
              ? readTint(text("darkTintColor"), num("darkTintAlpha"))
              : undefined,
          },
          art,
        );
      }}
    >
      <label>
        Label
        <input name="label" required pattern=".*\S.*" defaultValue={name} />
      </label>
      {slot && (
        <label>
          Attachment name
          <input
            name="artName"
            defaultValue={attachment?.name ?? `Variant ${i}`}
            required={alternate}
            pattern={alternate ? ".*\\S.*" : undefined}
          />
        </label>
      )}
      {attachment ? (
        <small className="wide">
          {kind} · {attachment.id}
        </small>
      ) : (
        <label className={alternate ? "wide" : undefined}>
          Artwork
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="image">Image</option>
            <option value="rect">Rectangle</option>
            <option value="circle">Circle</option>
          </select>
        </label>
      )}
      {kind === "image" && (
        <>
          <label className="wide">
            Image asset ID
            <input
              name="asset"
              required
              maxLength={128}
              pattern="[A-Za-z_][A-Za-z0-9_.:\-]{0,127}"
              defaultValue={
                original?.kind === "image" ? original.asset : `image_${i}`
              }
            />
          </label>
          <small>
            Apply, then bind PNG/WebP below. Projects store IDs only. Rebind
            files after opening.
          </small>
        </>
      )}
      {kind === "circle"
        ? field(
            "Radius",
            "radius",
            original?.kind === "circle" ? original.radius : unit / 2,
            true,
          )
        : (kind === "rect" || kind === "image") && (
            <>
              {field("Width", "width", size?.x ?? unit, true)}
              {field("Height", "height", size?.y ?? unit, true)}
            </>
          )}
      {field("Pivot X", "px", pivot?.offset.x ?? 0)}
      {field("Pivot Y", "py", pivot?.offset.y ?? 0)}
      {field("Rotation °", "degrees", angle)}
      <label>
        Draw order
        <input
          type="number"
          name="order"
          required
          min={-2147483648}
          max={2147483647}
          defaultValue={slot?.draw_order ?? 0}
        />
      </label>
      <label>
        Blend mode
        <select name="blend" defaultValue={slot?.blend_mode ?? "normal"}>
          <option value="normal">Normal</option>
          <option value="additive">Additive</option>
          <option value="multiply">Multiply</option>
          <option value="screen">Screen</option>
        </select>
      </label>
      <label>
        Tint
        <input
          name="tintColor"
          type="color"
          defaultValue={tintHex(slot?.tint ?? { r: 1, g: 1, b: 1 })}
        />
      </label>
      <label>
        Opacity
        <input
          name="tintAlpha"
          type="number"
          step="any"
          min={0}
          max={1}
          required
          defaultValue={slot?.tint?.a ?? 1}
        />
      </label>
      <label>
        Dark end
        <input
          name="darkEnabled"
          type="checkbox"
          defaultChecked={!!slot?.dark_tint}
        />
      </label>
      <label>
        Dark tint
        <input
          name="darkTintColor"
          type="color"
          defaultValue={tintHex(
            slot?.dark_tint ?? slot?.tint ?? { r: 1, g: 1, b: 1 }
          )}
        />
      </label>
      <label>
        Dark opacity
        <input
          name="darkTintAlpha"
          type="number"
          step="any"
          min={0}
          max={1}
          required
          defaultValue={slot?.dark_tint?.a ?? 1}
        />
      </label>
      <label className="wide">
        Layer
        <select name="layer" defaultValue={slot?.layer ?? layer}>
          {doc.layers.map((l) => (
            <option key={l.id} value={l.id} disabled={l.locked}>
              {l.name} · {l.id}
              {!l.visible && " (hidden)"}
              {l.mask && " (masked)"}
            </option>
          ))}
        </select>
      </label>
      <button type="submit">
        {alternate ? "Create attachment" : slot ? "Apply slot" : "Create slot"}
      </button>
    </form>
  );
}
