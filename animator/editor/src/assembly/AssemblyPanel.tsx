// Manual layered-assembly controls: placing separate PNGs and packed atlas
// parts over the pose the stage is showing, editing a pivot without touching
// the pose, moving one attachment to another slot and restacking the slots.
//
// The panel is presentational. It holds only the half-typed input of one edit
// and leaves every write as one typed document command, so a refused edit comes
// back from the store unchanged and undo removes exactly one step. While the
// form is valid the panel proposes the same command on a scratch session and
// hands the draft document to the stage, which draws it over the reference
// overlay; the committed revision only moves when the apply control is used.
//
// The reference pose is the editor's own reference overlay: open it from the
// stage toolbar and place artwork against it while the panel is open. Nothing
// here reads or writes the reference media itself.

import { useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, Boxes, X } from "lucide-react";
import type { ImageAssets } from "../imageAssets";
import { browserLanguage, subscribeLanguage } from "../renderer/choice";
import { previewGesture } from "../gizmo/pose";
import type { Command } from "../session/commands";
import type { AnimDocument, Attachment, Clip, Snapshot } from "../session/types";
import {
  createPlacedCommand,
  defaultScale,
  drawOrderCommand,
  imageKind,
  nextAttachmentId,
  pivotCommand,
  placementCommand,
  placementGeometry,
  placementProblem,
  pivotOf,
  reorderSlots,
  reassignCommand,
  reassignProblem,
  slotHolding,
  slotOrder,
  turnsOf,
  type PlacedAttachment,
  type PlacementRegion,
  type ProblemLanguage,
  type SourcePlacement,
} from "./placement";
import "./assembly.css";

export type AssemblyLanguage = "en" | "ru";

/** One apply that reports the store's own refusal instead of throwing. */
export type AssemblyApply = (
  command: Command,
) => { ok: boolean; message?: string };

type Props = {
  doc: AnimDocument;
  revision: number;
  skin: string;
  images: ImageAssets;
  imageIds: readonly string[];
  clip: Clip | null;
  time_s: number;
  snapshot: Snapshot;
  apply: AssemblyApply;
  onPreview: (ron: string | undefined) => void;
  pause: () => void;
};

const COPY = {
  launch: { en: "Layered assembly", ru: "Сборка слоёв" },
  title: { en: "Layered assembly", ru: "Сборка слоёв" },
  close: { en: "Close layered assembly", ru: "Закрыть сборку слоёв" },
  pose: {
    en: "Edits preview over the pose on the stage, so show the reference overlay to place against it.",
    ru: "Правки показываются поверх позы на сцене; включите референс, чтобы выравнивать по нему.",
  },
  place: { en: "Place artwork", ru: "Разместить графику" },
  placeHint: {
    en: "Numbers are source pixels. The store derives the displayed size, pivot offset and rotation, so trimming and turning keep the visible artwork in place.",
    ru: "Числа заданы в пикселях источника. Хранилище само выводит размер, смещение пивота и поворот, поэтому обрезка и поворот сохраняют место видимой графики.",
  },
  slot: { en: "Slot", ru: "Слот" },
  artwork: { en: "Artwork", ru: "Вложение" },
  newArtwork: { en: "New attachment", ru: "Новое вложение" },
  asset: { en: "PNG asset", ru: "Ассет PNG" },
  name: { en: "Attachment name", ru: "Имя вложения" },
  source: { en: "Source", ru: "Источник" },
  sourceWidth: { en: "Source width px", ru: "Ширина источника, px" },
  sourceHeight: { en: "Source height px", ru: "Высота источника, px" },
  pivot: { en: "Pivot", ru: "Пивот" },
  pivotX: { en: "Pivot X px", ru: "Пивот X, px" },
  pivotY: { en: "Pivot Y px", ru: "Пивот Y, px" },
  turn: { en: "Quarter turn", ru: "Поворот на четверть" },
  scale: { en: "Rig units per pixel", ru: "Единиц проекта на пиксель" },
  cell: { en: "Visible cell", ru: "Видимая ячейка" },
  cellHint: {
    en: "Off samples the whole untrimmed source, which is a separate PNG. On samples one page cell of a packed sheet.",
    ru: "Выключено — берётся весь необрезанный источник, то есть отдельный PNG. Включено — берётся одна ячейка упакованного листа.",
  },
  cellX: { en: "Cell X px", ru: "Ячейка X, px" },
  cellY: { en: "Cell Y px", ru: "Ячейка Y, px" },
  cellWidth: { en: "Cell width px", ru: "Ширина ячейки, px" },
  cellHeight: { en: "Cell height px", ru: "Высота ячейки, px" },
  placeApply: { en: "Place artwork", ru: "Разместить" },
  updateApply: { en: "Update placement", ru: "Обновить размещение" },
  derived: {
    en: "Size {width} x {height} · offset {x}, {y} · rotation {degrees}°",
    ru: "Размер {width} x {height} · смещение {x}, {y} · поворот {degrees}°",
  },
  noImages: {
    en: "No bound PNG yet. Bind files in Setup, Images, then return here.",
    ru: "Нет привязанных PNG. Привяжите файлы в Setup, Images, и вернитесь сюда.",
  },
  pivotOffset: { en: "Pivot offset", ru: "Смещение пивота" },
  offsetX: { en: "Offset X", ru: "Смещение X" },
  offsetY: { en: "Offset Y", ru: "Смещение Y" },
  rotation: { en: "Rotation °", ru: "Поворот °" },
  pivotHint: {
    en: "Moves only this attachment's registration: region, size and every clip key stay untouched, so the pose on the stage does not move.",
    ru: "Меняет только привязку этого вложения: область, размер и все ключи клипов остаются нетронутыми, поэтому поза на сцене не меняется.",
  },
  pivotApply: { en: "Update pivot", ru: "Обновить пивот" },
  reassign: { en: "Move to another slot", ru: "Перенести в другой слот" },
  reassignHint: {
    en: "The attachment keeps its id, name, pivot, region, size and every clip track; only the owning slot changes.",
    ru: "Вложение сохраняет id, имя, пивот, область, размер и все дорожки клипов; меняется только владеющий слот.",
  },
  targetSlot: { en: "Target slot", ru: "Целевой слот" },
  reassignApply: { en: "Move attachment", ru: "Перенести вложение" },
  order: { en: "Draw order", ru: "Порядок отрисовки" },
  orderHint: {
    en: "Lowest draws first. Each move is one revision and one undo step.",
    ru: "Меньшее значение рисуется первым. Каждый сдвиг — одна ревизия и один шаг отмены.",
  },
  earlier: { en: "Move {slot} earlier", ru: "Сдвинуть {slot} раньше" },
  later: { en: "Move {slot} later", ru: "Сдвинуть {slot} позже" },
  refused: { en: "Store refusal", ru: "Отказ хранилища" },
  applied: { en: "Applied in one revision.", ru: "Применено одной ревизией." },
  locked: {
    en: "A lock, stale revision or clip guard can still refuse this write; nothing is changed then.",
    ru: "Блокировка, устаревшая ревизия или защита клипа всё ещё могут отклонить запись; тогда ничего не меняется.",
  },
  pickArtwork: {
    en: "Pick an existing attachment to move.",
    ru: "Выберите существующее вложение для переноса.",
  },
} as const;

type CopyKey = keyof typeof COPY;

function fill(text: string, values: Readonly<Record<string, string | number>>) {
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function useLanguage(): AssemblyLanguage {
  const [language, setLanguage] = useState<AssemblyLanguage>(browserLanguage);
  useEffect(() => subscribeLanguage(setLanguage), []);
  return language;
}

type Form = {
  slot: string;
  target: string;
  asset: string;
  name: string;
  sourceWidth: string;
  sourceHeight: string;
  pivotX: string;
  pivotY: string;
  turns: string;
  scale: string;
  cell: boolean;
  cellX: string;
  cellY: string;
  cellWidth: string;
  cellHeight: string;
  moveTo: string;
  offsetX: string;
  offsetY: string;
  rotation: string;
};

function round(value: number, digits = 3) {
  return Number(value.toFixed(digits));
}

function imageSize(images: ImageAssets, asset: string) {
  const view = images.view(asset);
  return typeof view === "string" ? null : view;
}

/**
 * The form one slot and attachment open with: a separate PNG defaults to its
 * whole decoded image, while a stored region becomes the visible cell and the
 * scale and pivot are read back out of the attachment's derived geometry.
 */
function formFor(
  doc: AnimDocument,
  images: ImageAssets,
  imageIds: readonly string[],
  skinId: string,
  slotId: string,
  targetId: string,
): Form {
  const group = doc.skins
    .find((skin) => skin.id === skinId)
    ?.slots.find((entry) => entry.slot === slotId);
  const attachment = group?.attachments.find((entry) => entry.id === targetId);
  const image = imageKind(attachment);
  const unit = defaultScale(doc.units.pixels_per_unit);
  const asset = image?.asset ?? imageIds[0] ?? "";
  const view = imageSize(images, asset);
  const region = image?.region ?? null;
  const source = view
    ? {
        width: Math.max(view.width, region?.[2] ?? 0),
        height: Math.max(view.height, region?.[3] ?? 0),
      }
    : {
        width: region?.[2] ?? Math.round((image?.size.x ?? 32) / unit),
        height: region?.[3] ?? Math.round((image?.size.y ?? 32) / unit),
      };
  const scale = image
    ? region
      ? image.size.x / region[2]
      : image.size.x / source.width
    : unit;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : unit;
  const pivot = image
    ? pivotOf(attachment!.pivot.offset, source, safeScale)
    : { x: source.width / 2, y: source.height / 2 };
  const slots = doc.slots;
  const moveTo =
    slots.find((entry) => entry.id !== slotId)?.id ?? slots[0]?.id ?? "";
  return {
    slot: slotId,
    target: attachment?.id ?? "",
    asset,
    name: attachment?.name ?? (asset ? `${slotId}.${asset}` : ""),
    sourceWidth: String(round(source.width, 0)),
    sourceHeight: String(round(source.height, 0)),
    pivotX: String(round(pivot.x)),
    pivotY: String(round(pivot.y)),
    turns: String(attachment ? turnsOf(attachment.pivot.rotation_rad) : 0),
    scale: String(round(safeScale, 4)),
    cell: !!region,
    cellX: String(region?.[0] ?? 0),
    cellY: String(region?.[1] ?? 0),
    cellWidth: String(region?.[2] ?? source.width),
    cellHeight: String(region?.[3] ?? source.height),
    moveTo,
    offsetX: String(round(attachment?.pivot.offset.x ?? 0)),
    offsetY: String(round(attachment?.pivot.offset.y ?? 0)),
    rotation: String(
      round(attachment ? (attachment.pivot.rotation_rad * 180) / Math.PI : 0),
    ),
  };
}

type Resolution =
  | { kind: "problem"; problem: string }
  | {
      kind: "placement";
      placement: SourcePlacement;
      command: Command;
      geometry: ReturnType<typeof placementGeometry>;
      attachment: Attachment | undefined;
    };

/** Parse the form into the command the apply control would send, or a reason. */
function resolve(
  form: Form,
  doc: AnimDocument,
  imageIds: readonly string[],
  language: ProblemLanguage,
): Resolution {
  if (!doc.slots.some((slot) => slot.id === form.slot))
    return {
      kind: "problem",
      problem:
        language === "ru"
          ? `Неизвестный слот ${form.slot}.`
          : `Unknown slot ${form.slot}.`,
    };
  const number = (text: string) => Number(text);
  const region: PlacementRegion | null = form.cell
    ? [number(form.cellX), number(form.cellY), number(form.cellWidth), number(form.cellHeight)]
    : null;
  const placement: SourcePlacement = {
    source: { width: number(form.sourceWidth), height: number(form.sourceHeight) },
    pivot: { x: number(form.pivotX), y: number(form.pivotY) },
    turns: number(form.turns),
    scale: number(form.scale),
    region,
  };
  const problem = placementProblem(placement, language);
  if (problem) return { kind: "problem", problem };
  if (form.target) {
    const planned = placementCommand(
      {
        ...placement,
        slot: form.slot,
        attachment: form.target,
      },
      language,
    );
    if ("problem" in planned) return { kind: "problem", problem: planned.problem };
    const attachment = doc.skins
      .flatMap((skin) => skin.slots)
      .flatMap((group) => group.attachments)
      .find((entry) => entry.id === form.target);
    return {
      kind: "placement",
      placement,
      command: planned.command,
      geometry: placementGeometry(placement),
      attachment,
    };
  }
  if (!imageIds.includes(form.asset))
    return {
      kind: "problem",
      problem:
        language === "ru"
          ? `Неизвестный или непривязанный ассет PNG ${form.asset}.`
          : `Unknown or unbound PNG asset ${form.asset}.`,
    };
  const id = nextAttachmentId(doc, form.slot, form.asset);
  const placed: PlacedAttachment = {
    ...placement,
    slot: form.slot,
    id,
    name: form.name.trim() || id,
    asset: form.asset,
  };
  const planned = createPlacedCommand(placed, language);
  if ("problem" in planned) return { kind: "problem", problem: planned.problem };
  return {
    kind: "placement",
    placement,
    command: planned.command,
    geometry: placementGeometry(placement),
    attachment: undefined,
  };
}

/**
 * One live stage draft for the pending placement. The scratch session applies
 * the same command to the committed snapshot, so a refused edit blanks the
 * draft instead of showing a pose the store would never write.
 */
function useStageDraft(
  open: boolean,
  command: Command | undefined,
  snapshot: Snapshot,
  clip: Clip | null,
  skin: string,
  time_s: number,
  revision: number,
  onPreview: (ron: string | undefined) => void,
) {
  useEffect(() => {
    // A closed panel owns no draft; the close control clears its own.
    if (!open) return;
    if (!command) {
      onPreview(undefined);
      return;
    }
    const timer = setTimeout(() => {
      let scratch: ReturnType<typeof previewGesture> | undefined;
      try {
        scratch = previewGesture({ snapshot, clip, skin, time_s });
        onPreview(scratch.preview(command).ron);
      } catch {
        onPreview(undefined);
      } finally {
        scratch?.dispose();
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      onPreview(undefined);
    };
    // The command is compared by value so an unrelated render keeps one draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, JSON.stringify(command), revision, skin, time_s]);
}

export function AssemblyPanel({
  doc,
  revision,
  skin,
  images,
  imageIds,
  clip,
  time_s,
  snapshot,
  apply,
  onPreview,
  pause,
}: Props) {
  const language = useLanguage();
  const [open, show] = useState(false);
  const order = useMemo(() => slotOrder(doc), [doc]);
  const [slotId, setSlotId] = useState(() => order[0] ?? "");
  const [targetId, setTargetId] = useState("");
  const [form, setForm] = useState<Form>(() =>
    formFor(doc, images, imageIds, skin, order[0] ?? "", ""),
  );
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string }>();

  // A slot or attachment can disappear under the panel (undo, another edit).
  useEffect(() => {
    if (!doc.slots.some((slot) => slot.id === slotId)) setSlotId(order[0] ?? "");
  }, [doc, order, slotId]);
  useEffect(() => {
    if (!targetId) return;
    const exists = doc.skins
      .flatMap((entry) => entry.slots)
      .flatMap((group) => group.attachments)
      .some((entry) => entry.id === targetId);
    if (!exists) setTargetId("");
  }, [doc, targetId]);
  // Re-read the selected record after every write so the form shows the store's
  // own derived values rather than the numbers that were typed.
  useEffect(() => {
    setForm(formFor(doc, images, imageIds, skin, slotId, targetId));
  }, [doc, images, imageIds, skin, slotId, targetId]);

  const copy = (key: CopyKey) => COPY[key][language];
  const resolution = useMemo(
    () => resolve(form, doc, imageIds, language),
    [form, doc, imageIds, language],
  );
  const command = resolution.kind === "placement" ? resolution.command : undefined;
  useStageDraft(open, command, snapshot, clip, skin, time_s, revision, onPreview);

  const group = doc.skins
    .find((entry) => entry.id === skin)
    ?.slots.find((entry) => entry.slot === slotId);
  const artworks = group?.attachments ?? [];
  const moveProblem = targetId
    ? reassignProblem(doc, slotId, targetId, form.moveTo, language)
    : copy("pickArtwork");
  const heldSlot = targetId ? slotHolding(doc, skin, targetId) : null;

  function update<K extends keyof Form>(key: K, value: Form[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function chooseSlot(id: string) {
    setSlotId(id);
    setTargetId("");
    setMessage(undefined);
  }

  /** A new PNG asset brings its decoded size, a centred pivot and no turn. */
  function chooseAsset(id: string) {
    const view = imageSize(images, id);
    const unit = defaultScale(doc.units.pixels_per_unit);
    setForm((current) => {
      const width = (view?.width ?? Number(current.sourceWidth)) || 32;
      const height = (view?.height ?? Number(current.sourceHeight)) || 32;
      const fallback = `${current.slot}.${current.asset}`;
      return {
        ...current,
        asset: id,
        name: current.name === fallback ? `${current.slot}.${id}` : current.name,
        sourceWidth: String(width),
        sourceHeight: String(height),
        pivotX: String(round(width / 2)),
        pivotY: String(round(height / 2)),
        turns: "0",
        scale: String(round(unit, 4)),
        cell: false,
        cellX: "0",
        cellY: "0",
        cellWidth: String(width),
        cellHeight: String(height),
      };
    });
  }

  function submit() {
    if (resolution.kind === "problem") return;
    if (!resolution.attachment) {
      const created = nextAttachmentId(doc, form.slot, form.asset);
      const result = apply(resolution.command);
      if (!result.ok) {
        setMessage({ tone: "error", text: result.message ?? "" });
        return;
      }
      setTargetId(created);
    } else {
      const result = apply(resolution.command);
      if (!result.ok) {
        setMessage({ tone: "error", text: result.message ?? "" });
        return;
      }
    }
    setMessage({ tone: "ok", text: copy("applied") });
  }

  function move() {
    if (moveProblem) return;
    const planned = reassignCommand(doc, slotId, targetId, form.moveTo, language);
    if ("problem" in planned) {
      setMessage({ tone: "error", text: planned.problem });
      return;
    }
    const result = apply(planned.command);
    if (!result.ok) {
      setMessage({ tone: "error", text: result.message ?? "" });
      return;
    }
    setSlotId(form.moveTo);
    setTargetId(targetId);
    setMessage({ tone: "ok", text: copy("applied") });
  }

  /** Pivot-only edit: region, size and every clip key stay untouched. */
  function updatePivot() {
    if (!targetId) return;
    const planned = pivotCommand(
      {
        slot: slotId,
        attachment: targetId,
        offset: { x: Number(form.offsetX), y: Number(form.offsetY) },
        rotation_rad: (Number(form.rotation) * Math.PI) / 180,
      },
      language,
    );
    if ("problem" in planned) {
      setMessage({ tone: "error", text: planned.problem });
      return;
    }
    const result = apply(planned.command);
    setMessage(
      result.ok
        ? { tone: "ok", text: copy("applied") }
        : { tone: "error", text: result.message ?? "" },
    );
  }

  function moveSlot(id: string, delta: number) {
    const next = reorderSlots(doc, id, delta);
    if (!next) return;
    const planned = drawOrderCommand(doc, next, language);
    if ("problem" in planned) {
      setMessage({ tone: "error", text: planned.problem });
      return;
    }
    const result = apply(planned.command);
    setMessage(
      result.ok
        ? { tone: "ok", text: copy("applied") }
        : { tone: "error", text: result.message ?? "" },
    );
  }

  return (
    <>
      <button
        type="button"
        className="assemblyLaunch tool"
        title={copy("launch")}
        aria-label={copy("launch")}
        aria-haspopup="dialog"
        onClick={() => {
          pause();
          show(true);
        }}
      >
        <Boxes size={16} />
      </button>
      {open &&
        createPortal(
          <Dialog
            {...{
              doc,
              order,
              language,
              copy,
              slotId,
              targetId,
              form,
              resolution,
              artworks,
              moveProblem,
              heldSlot,
              message,
              imageIds,
            }}
            chooseSlot={chooseSlot}
            chooseArtwork={(id) => {
              setTargetId(id);
              setMessage(undefined);
            }}
            chooseAsset={chooseAsset}
            update={update}
            submit={submit}
            move={move}
            moveSlot={moveSlot}
            updatePivot={updatePivot}
            close={() => {
              onPreview(undefined);
              show(false);
            }}
          />,
          document.body,
        )}
    </>
  );
}

type DialogProps = {
  doc: AnimDocument;
  order: readonly string[];
  language: AssemblyLanguage;
  copy: (key: CopyKey) => string;
  slotId: string;
  targetId: string;
  form: Form;
  resolution: Resolution;
  artworks: readonly Attachment[];
  moveProblem: string | null;
  heldSlot: { id: string; name: string } | null;
  message?: { tone: "ok" | "error"; text: string };
  imageIds: readonly string[];
  chooseSlot: (id: string) => void;
  chooseArtwork: (id: string) => void;
  chooseAsset: (id: string) => void;
  update: <K extends keyof Form>(key: K, value: Form[K]) => void;
  submit: () => void;
  move: () => void;
  moveSlot: (id: string, delta: number) => void;
  updatePivot: () => void;
  close: () => void;
};

function Dialog({
  doc,
  order,
  copy,
  slotId,
  targetId,
  form,
  resolution,
  artworks,
  moveProblem,
  heldSlot,
  message,
  imageIds,
  chooseSlot,
  chooseArtwork,
  chooseAsset,
  update,
  submit,
  move,
  moveSlot,
  close,
  updatePivot,
}: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const text = (key: CopyKey) => `${copy(key)}`;
  const number = (
    label: string,
    key: keyof Form,
    value: string,
    step = "any",
  ) => (
    <label>
      {label}
      <input
        type="number"
        step={step}
        required
        name={key}
        value={value}
        onChange={(event) => update(key, event.target.value as never)}
      />
    </label>
  );
  const slotName = (id: string) =>
    doc.slots.find((slot) => slot.id === id)?.name || id;
  return (
    <dialog
      ref={dialog}
      className="assemblyPanel"
      aria-label={text("title")}
      onCancel={close}
    >
      <div className="assemblyBar">
        <Boxes size={17} />
        <strong>{text("title")}</strong>
        <button aria-label={text("close")} onClick={close}>
          <X size={16} />
        </button>
      </div>
      <p className="assemblyPose">{text("pose")}</p>
      <form
        className="assemblyBody"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <fieldset>
          <legend>{text("place")}</legend>
          <p>{text("placeHint")}</p>
          <div className="assemblyRow">
            <label>
              {text("slot")}
              <select
                aria-label={text("slot")}
                value={slotId}
                onChange={(event) => chooseSlot(event.target.value)}
              >
                {order.map((id) => (
                  <option key={id} value={id}>
                    {slotName(id)} · {id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {text("artwork")}
              <select
                aria-label={text("artwork")}
                value={targetId}
                onChange={(event) => chooseArtwork(event.target.value)}
              >
                <option value="">{text("newArtwork")}</option>
                {artworks.map((attachment) => (
                  <option key={attachment.id} value={attachment.id}>
                    {attachment.name} · {attachment.id}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!targetId && (
            <div className="assemblyRow">
              <label>
                {text("asset")}
                <select
                  aria-label={text("asset")}
                  value={form.asset}
                  onChange={(event) => chooseAsset(event.target.value)}
                >
                  {imageIds.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {text("name")}
                <input
                  name="name"
                  value={form.name}
                  onChange={(event) => update("name", event.target.value)}
                />
              </label>
            </div>
          )}
          {!targetId && imageIds.length === 0 && (
            <p role="status">{text("noImages")}</p>
          )}
          <div className="assemblyRow">
            {number(text("sourceWidth"), "sourceWidth", form.sourceWidth, "1")}
            {number(text("sourceHeight"), "sourceHeight", form.sourceHeight, "1")}
          </div>
          <div className="assemblyRow">
            {number(text("pivotX"), "pivotX", form.pivotX)}
            {number(text("pivotY"), "pivotY", form.pivotY)}
          </div>
          <div className="assemblyRow">
            <label>
              {text("turn")}
              <select
                aria-label={text("turn")}
                value={form.turns}
                onChange={(event) => update("turns", event.target.value)}
              >
                {[0, 90, 180, 270].map((degrees) => (
                  <option key={degrees} value={degrees}>
                    {degrees}°
                  </option>
                ))}
              </select>
            </label>
            {number(text("scale"), "scale", form.scale)}
          </div>
          <label className="assemblyToggle">
            <input
              type="checkbox"
              checked={form.cell}
              onChange={(event) => update("cell", event.target.checked)}
            />
            {text("cell")}
          </label>
          <small>{text("cellHint")}</small>
          {form.cell && (
            <div className="assemblyRow">
              {number(text("cellX"), "cellX", form.cellX, "1")}
              {number(text("cellY"), "cellY", form.cellY, "1")}
              {number(text("cellWidth"), "cellWidth", form.cellWidth, "1")}
              {number(text("cellHeight"), "cellHeight", form.cellHeight, "1")}
            </div>
          )}
          {resolution.kind === "placement" ? (
            <output className="assemblyDerived">
              {fill(text("derived"), {
                width: round(resolution.geometry.size.x),
                height: round(resolution.geometry.size.y),
                x: round(resolution.geometry.offset.x),
                y: round(resolution.geometry.offset.y),
                degrees: round((resolution.geometry.rotation_rad * 180) / Math.PI),
              })}
            </output>
          ) : (
            <p className="assemblyProblem" role="alert">
              {resolution.problem}
            </p>
          )}
          <button
            type="submit"
            className="assemblyPrimary"
            disabled={resolution.kind === "problem"}
          >
            {targetId ? text("updateApply") : text("placeApply")}
          </button>
        </fieldset>
        {targetId && (
          <fieldset>
            <legend>{text("pivotOffset")}</legend>
            <p>{text("pivotHint")}</p>
            <div className="assemblyRow">
              {number(text("offsetX"), "offsetX", form.offsetX)}
              {number(text("offsetY"), "offsetY", form.offsetY)}
              {number(text("rotation"), "rotation", form.rotation)}
              <button type="button" onClick={updatePivot}>
                {text("pivotApply")}
              </button>
            </div>
          </fieldset>
        )}
        {targetId && (
          <fieldset>
            <legend>{text("reassign")}</legend>
            <p>{text("reassignHint")}</p>
            <div className="assemblyRow">
              <label>
                {text("targetSlot")}
                <select
                  aria-label={text("targetSlot")}
                  value={form.moveTo}
                  onChange={(event) => update("moveTo", event.target.value)}
                >
                  {doc.slots
                    .filter((slot) => slot.id !== slotId)
                    .map((slot) => (
                      <option key={slot.id} value={slot.id}>
                        {slot.name} · {slot.id}
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                onClick={move}
                disabled={!!moveProblem}
                aria-label={text("reassignApply")}
              >
                {text("reassignApply")}
              </button>
            </div>
            {moveProblem ? (
              <p className="assemblyProblem" role="alert">
                {moveProblem}
              </p>
            ) : (
              <small>
                {heldSlot ? `${heldSlot.name} · ${heldSlot.id} → ${form.moveTo}` : ""}
              </small>
            )}
          </fieldset>
        )}
        <fieldset>
          <legend>{text("order")}</legend>
          <p>{text("orderHint")}</p>
          <ol className="assemblyOrder">
            {order.map((id, index) => {
              const slot = doc.slots.find((entry) => entry.id === id)!;
              return (
                <li key={id}>
                  <span>
                    {slot.draw_order} · {slot.name}
                    <small>{slot.id}</small>
                  </span>
                  <button
                    type="button"
                    aria-label={fill(text("earlier"), { slot: slot.name || slot.id })}
                    disabled={index === 0}
                    onClick={() => moveSlot(id, -1)}
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={fill(text("later"), { slot: slot.name || slot.id })}
                    disabled={index === order.length - 1}
                    onClick={() => moveSlot(id, 1)}
                  >
                    <ArrowDown size={14} />
                  </button>
                </li>
              );
            })}
          </ol>
          <small>{text("locked")}</small>
        </fieldset>
        {message && (
          <p
            className={
              message.tone === "error" ? "assemblyProblem" : "assemblyApplied"
            }
            role={message.tone === "error" ? "alert" : "status"}
          >
            {message.tone === "error"
              ? `${text("refused")}: ${message.text}`
              : message.text}
          </p>
        )}
      </form>
    </dialog>
  );
}
