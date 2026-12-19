// Region authoring controls of the texture atlas viewer.
//
// The panel is presentational: the viewer owns the drawing draft and the
// selection, and every edit leaves this file as one typed document command.
// What the panel owns is the transient input of one edit — the rectangle
// numbers, the crop rectangle, the asset rename text and the parsed metadata
// preview — so nothing half-typed ever reaches the document.
//
// An import is always previewed before it is applied: the parsed record is
// validated against the schema crate's own rules, every region is listed with
// the attachment it creates or updates, and the apply control stays disabled
// while any entry is invalid. Nothing here resolves trim or rotation; the whole
// record is sent to the store, which resolves it into region, size and pivot.

import { useEffect, useId, useMemo, useState } from "react";
import {
  Crop,
  Download,
  PencilLine,
  RotateCcw,
  RotateCw,
  Trash2,
} from "lucide-react";
import type { Command } from "../session/commands";
import type { Vec2 } from "../session/types";
import type { AtlasPageRegion } from "./atlasPages";
import {
  cropCommand,
  importCommand,
  setLockedAttachmentsCommand,
  toggleAttachmentLock,
  importPlan,
  parseAtlasMetadata,
  rectProblem,
  renameCommand,
  type AuthoringIssue,
  type ExistingAttachment,
  type ImportPlan,
  type PageSize,
  type Rect,
} from "./atlasAuthoring";
import "./atlasAuthoring.css";

export type Language = "en" | "ru";

/** A rectangle the viewer is showing but has not written yet. */
export type DraftRegion = {
  readonly rect: Rect;
  /** Where the draft came from: a fresh draw or a drag of the selection. */
  readonly source: "draw" | "adjust";
};

const COPY = {
  edit: { en: "Edit regions", ru: "Правка областей" },
  drawing: { en: "Draw region", ru: "Нарисовать область" },
  drawHint: {
    en: "Drag on the page to draw a rectangle, then apply it.",
    ru: "Проведите по странице, чтобы нарисовать прямоугольник, затем примените.",
  },
  undo: { en: "Undo", ru: "Отменить" },
  redo: { en: "Redo", ru: "Повторить" },
  draft: { en: "New rectangle", ru: "Новый прямоугольник" },
  adjustDraft: { en: "Adjusted region", ru: "Изменённая область" },
  apply: { en: "Apply", ru: "Применить" },
  cancel: { en: "Cancel", ru: "Отмена" },
  x: { en: "X", ru: "X" },
  y: { en: "Y", ru: "Y" },
  width: { en: "W", ru: "Ш" },
  height: { en: "H", ru: "В" },
  slot: { en: "Slot", ru: "Слот" },
  sizeUnits: { en: "Rig size", ru: "Размер в проекте" },
  outside: {
    en: "The rectangle leaves the page or has no area.",
    ru: "Прямоугольник выходит за страницу или не имеет площади.",
  },
  adjust: { en: "Adjust region", ru: "Изменить область" },
  adjustHint: {
    en: "Drag the selection's handles on the page, or type whole pixels here.",
    ru: "Тяните маркеры выделения на странице или введите целые пиксели здесь.",
  },
  crop: { en: "Crop region", ru: "Обрезать область" },
  cropHint: {
    en: "A crop keeps the sampled pixels where they are on the stage.",
    ru: "Обрезка сохраняет место пикселей на сцене.",
  },
  cropApply: { en: "Crop", ru: "Обрезать" },
  cropOutside: {
    en: "The crop must stay inside the current region and change something.",
    ru: "Обрезка должна оставаться внутри текущей области и что-то менять.",
  },
  rename: { en: "Rename asset", ru: "Переименовать ассет" },
  renameHint: {
    en: "Renames the asset in the textures map and in every attachment.",
    ru: "Переименовывает ассет в карте текстур и во всех вложениях.",
  },
  renameApply: { en: "Rename", ru: "Переименовать" },
  renameTaken: {
    en: "That asset id is already used or does not match the id grammar.",
    ru: "Этот идентификатор уже занят или не соответствует правилам.",
  },
  regions: { en: "Regions", ru: "Области" },
  readOnly: {
    en: "This viewer was opened without edit access, so it only reads.",
    ru: "Просмотр открыт без доступа к правке, поэтому только читает.",
  },
  lockedKind: {
    en: "This region belongs to a mesh, whose geometry this editor leaves alone.",
    ru: "Эта область принадлежит мешу; его геометрию редактор не меняет.",
  },
  lockedWhole: {
    en: "This attachment samples the whole image, so it has no stored rectangle to adjust or crop.",
    ru: "Вложение использует всё изображение, поэтому сохранённого прямоугольника нет.",
  },
  lockedAttachment: {
    en: "This attachment is locked, so its region, size, pivot and asset stay untouched. Unlock it to edit.",
    ru: "Вложение заблокировано, поэтому его область, размер, пивот и ассет не меняются. Снимите блокировку для правки.",
  },
  lock: { en: "Lock attachment", ru: "Заблокировать вложение" },
  unlock: { en: "Unlock attachment", ru: "Снять блокировку" },
  lockHint: {
    en: "A lock covers this attachment only: its name, pivot, region, size and sampled asset. Other attachments of the same sheet stay editable.",
    ru: "Блокировка касается только этого вложения: имя, пивот, область, размер и ассет. Другие вложения того же листа остаются доступны.",
  },
  lockedRows: {
    en: "Unlock the locked attachments before importing.",
    ru: "Перед импортом снимите блокировку с вложений.",
  },
  importDone: {
    en: "Imported {count} regions in one revision.",
    ru: "Импортировано {count} областей одной ревизией.",
  },
  importDoneHint: {
    en: "Open the record file again to preview another import; the placed regions are now in the document and undo removes them.",
    ru: "Откройте файл записи заново, чтобы увидеть следующий импорт; размещённые области уже в документе, отмена их уберёт.",
  },
  loaded: { en: "Loaded record", ru: "Загруженная запись" },
  loadedFile: { en: "File", ru: "Файл" },
  loadedFormat: { en: "Record", ru: "Запись" },
  loadedSheet: { en: "Sheet", ru: "Лист" },
  loadedTarget: { en: "Target", ru: "Цель" },
  loadedRegions: { en: "Regions", ru: "Области" },
  recordOutside: {
    en: "The packed record stays a file you opened: the document stores the placed regions, not the sheet record. Applying an import consumes the preview, so open the file again to apply it or another record; undo still removes the placements.",
    ru: "Упакованная запись остаётся открытым файлом: документ хранит размещённые области, а не запись листа. Применение импорта расходует предпросмотр, поэтому откройте файл заново, чтобы применить его снова или взять другую запись; отмена по-прежнему убирает размещения.",
  },
  import: { en: "Import metadata", ru: "Импорт метаданных" },
  importHint: {
    en: "Open a packed .atlas.json file to preview every region before applying.",
    ru: "Откройте упакованный .atlas.json, чтобы увидеть области до применения.",
  },
  importSheet: { en: "Sheet asset", ru: "Ассет листа" },
  importSheetPath: { en: "Sheet path", ru: "Путь листа" },
  importSkin: { en: "Skin", ru: "Скин" },
  importSlot: { en: "Target slot", ru: "Целевой слот" },
  importApply: {
    en: "Import {count} regions",
    ru: "Импортировать {count} областей",
  },
  importNone: {
    en: "The file declares no region to import.",
    ru: "Файл не объявляет ни одной области для импорта.",
  },
  importBad: {
    en: "Fix the invalid entries first; nothing will be written.",
    ru: "Сначала исправьте неверные записи; ничего не будет записано.",
  },
  importReady: {
    en: "{create} new and {update} updated attachments in one revision.",
    ru: "{create} новых и {update} обновлённых вложений в одной ревизии.",
  },
  unplacedNote: {
    en: "{count} asset declaration(s) name no region: they stay in the record and no attachment is created for them.",
    ru: "{count} объявлений ассетов не имеют области: они остаются в записи, а вложение не создаётся.",
  },
  tableAsset: { en: "Asset", ru: "Ассет" },
  tableCell: { en: "Cell", ru: "Ячейка" },
  tableTrim: { en: "Trim", ru: "Обрезка" },
  tableTurn: { en: "Turn", ru: "Поворот" },
  tableTarget: { en: "Attachment", ru: "Вложение" },
  tableStatus: { en: "Status", ru: "Состояние" },
  create: { en: "create", ru: "создать" },
  update: { en: "update", ru: "обновить" },
  invalid: { en: "invalid", ru: "неверно" },
  unplaced: { en: "unplaced", ru: "не размещено" },
  problems: { en: "Problems", ru: "Проблемы" },
  clear: { en: "Clear file", ru: "Убрать файл" },
  selected: { en: "Selected region", ru: "Выбранная область" },
  none: { en: "Select a region first.", ru: "Сначала выберите область." },
  refused: {
    en: "The document store refused the edit.",
    ru: "Хранилище документа отклонило правку.",
  },
  issues: {
    en: "{count} of {total} entries would be refused.",
    ru: "{count} из {total} записей будут отклонены.",
  },
  lockedAttachmentRefused: {
    en: "Locked attachment {id}: the edit was refused, so nothing changed. Unlock it to change its region, size, pivot or asset.",
    ru: "Вложение {id} заблокировано: правка отклонена, ничего не изменилось. Снимите блокировку, чтобы изменить его область, размер, пивот или ассет.",
  },
  lockedAssetRefused: {
    en: "Locked texture {id}: the edit was refused, so nothing changed. Unlock the texture to change its regions.",
    ru: "Текстура {id} заблокирована: правка отклонена, ничего не изменилось. Снимите блокировку с текстуры, чтобы изменить её области.",
  },
};

function fill(text: string, values: Readonly<Record<string, string | number>>) {
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** A lock refusal the panel can name, or null for a diagnostic it must not hide. */
export type LockRefusal = {
  readonly kind: "attachment" | "asset";
  readonly id: string;
};

const LOCK_REFUSALS = [
  { kind: "attachment", command: "set_locked_attachments" },
  { kind: "asset", command: "set_locked_assets" },
] as const;

/**
 * Recognize the store's own sentence for a refused write to a locked record.
 *
 * A locked attachment and a locked whole texture each produce one fixed
 * message naming the id and the command that unlocks it, so the panel can say
 * the same thing in the interface language instead of dropping raw English
 * Rust text into it. Every other refusal is left exactly as it arrived: a
 * diagnostic nobody here understands is still worth reading.
 */
export function lockRefusal(error: string): LockRefusal | null {
  for (const { kind, command } of LOCK_REFUSALS) {
    const head = `${kind} "`;
    const tail = `" is locked; unlock it with ${command} before editing`;
    if (!error.startsWith(head) || !error.endsWith(tail)) continue;
    const printed = error.slice(head.length, error.length - tail.length);
    return { kind, id: printedId(printed) };
  }
  return null;
}

/** Rust prints the id through `{:?}`, which escapes a quote or a backslash. */
function printedId(printed: string): string {
  if (!printed.includes("\\")) return printed;
  try {
    return JSON.parse(`"${printed}"`) as string;
  } catch {
    return printed;
  }
}

type Copy = { readonly [K in keyof typeof COPY]: string };

function copyOf(language: Language): Copy {
  return Object.fromEntries(
    Object.entries(COPY).map(([key, value]) => [key, value[language]]),
  ) as Copy;
}

function rectText(rect: Rect | null) {
  return rect ? `${rect.x}, ${rect.y}, ${rect.width} × ${rect.height}` : "—";
}

/** Whole-pixel rectangle fields; one group edits one rectangle. */
function RectFields({
  rect,
  labels,
  disabled,
  onChange,
}: {
  rect: Rect;
  labels: { x: string; y: string; width: string; height: string };
  disabled: boolean;
  onChange(rect: Rect): void;
}) {
  const id = useId();
  const field = (key: keyof Rect, label: string, minimum: number) => (
    <label key={key} htmlFor={`${id}-${key}`}>
      <span>{label}</span>
      <input
        id={`${id}-${key}`}
        type="number"
        step={1}
        min={minimum}
        value={rect[key]}
        disabled={disabled}
        onChange={(event) => {
          const value = Number(event.target.value);
          if (!Number.isFinite(value)) return;
          onChange({ ...rect, [key]: Math.round(value) });
        }}
      />
    </label>
  );
  return (
    <div className="atlasAuthoringFields">
      {field("x", labels.x, 0)}
      {field("y", labels.y, 0)}
      {field("width", labels.width, 1)}
      {field("height", labels.height, 1)}
    </div>
  );
}

export type AtlasAuthoringPanelProps = {
  readonly language: Language;
  readonly asset: string;
  readonly assetPath: string | null;
  readonly pageSize: PageSize | null;
  readonly skin: string;
  readonly skins: readonly { id: string; name: string }[];
  readonly slots: readonly { id: string; name: string }[];
  readonly assets: readonly string[];
  readonly selected: AtlasPageRegion | null;
  readonly draft: DraftRegion | null;
  readonly editing: boolean;
  readonly drawing: boolean;
  readonly busy: boolean;
  readonly writable: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly message: string | null;
  readonly error: string | null;
  readonly newSlot: string;
  readonly newSize: Vec2;
  /** Attachment ids the document locks against authoring. */
  readonly lockedAttachments: readonly string[];
  /** Texture asset ids the document locks as a whole. */
  readonly lockedAssets?: readonly string[];
  /** Attachments already in one slot of the target skin, for import matching. */
  slotAttachments(slot: string): readonly ExistingAttachment[];
  onEditing(value: boolean): void;
  onDrawing(value: boolean): void;
  onDraft(rect: Rect | null, source?: DraftRegion["source"]): void;
  onApplyDraft(): void;
  onCancelDraft(): void;
  onNewSlot(slot: string): void;
  onNewSize(size: Vec2): void;
  onCommand(command: Command): boolean;
  onUndo(): void;
  onRedo(): void;
};

export function AtlasAuthoringPanel(props: AtlasAuthoringPanelProps) {
  const text = useMemo(() => copyOf(props.language), [props.language]);
  const {
    asset,
    pageSize,
    selected,
    draft,
    editing,
    drawing,
    busy,
    writable,
    onCommand,
  } = props;
  const [renameTo, setRenameTo] = useState("");
  const [renameProblem, setRenameProblem] = useState<string | null>(null);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [cropProblem, setCropProblem] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  /**
   * What the last successful import wrote. A consumed record is cleared, so
   * the same preview can never be applied twice and cannot mint duplicate
   * suffixed attachment ids after the document already changed.
   */
  const [consumed, setConsumed] = useState<{ regions: number } | null>(null);
  const [target, setTarget] = useState<{
    sheet: string;
    sheetPath: string | null;
    skin: string;
    slot: string;
  } | null>(null);

  // Only an explicit region can be adjusted or cropped: an attachment that
  // samples the whole image records no rectangle, and the store refuses both
  // edits for it.
  const selectedRect =
    selected?.explicit && selected.source ? { ...selected.source } : null;
  const selectedKey = selected?.attachment ?? "";

  // Transient input belongs to the selection it was typed for.
  useEffect(() => {
    setRenameTo("");
    setCropProblem(null);
    setCrop(selectedRect ? { ...selectedRect } : null);
    setRenameProblem(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);

  const parsed = useMemo(() => {
    if (!file) return null;
    const { metadata, issues } = parseAtlasMetadata(file.text);
    return { metadata, issues };
  }, [file]);

  const plan: ImportPlan | null = useMemo(() => {
    if (!parsed?.metadata || !target) return null;
    return importPlan(
      parsed.metadata,
      {
        sheet: target.sheet,
        sheetPath: target.sheetPath,
        skin: target.skin,
        slot: target.slot,
        attachments: props.slotAttachments(target.slot),
        locked: props.lockedAttachments,
        lockedAssets: props.lockedAssets,
      },
      parsed.issues,
    );
    // The plan is a pure function of the file, the target and the document the
    // parent passes, so a fresh document rebuilds it.
  }, [parsed, target, props]);

  const draftLabels = {
    x: text.x,
    y: text.y,
    width: text.width,
    height: text.height,
  };
  const draftProblem =
    draft && pageSize ? rectProblem(draft.rect, pageSize) : null;
  const selectedLocked = Boolean(
    selected && props.lockedAttachments.includes(selected.attachment),
  );
  const adjustLocked =
    !writable ||
    busy ||
    selectedLocked ||
    !selected ||
    selected.kind !== "image" ||
    !selectedRect;
  const renameProblemText =
    renameProblem === "taken"
      ? text.renameTaken
      : renameProblem === "grammar"
        ? text.renameTaken
        : null;
  const invalidRows = plan
    ? plan.rows.filter((row) => row.status === "invalid")
    : [];
  /** A store refusal the panel can name; anything else keeps its raw text. */
  const refusedLock = props.error ? lockRefusal(props.error) : null;

  return (
    <section className="atlasAuthoring" aria-label={text.edit}>
      <div className="atlasAuthoringHead">
        <label className="atlasAuthoringToggle">
          <input
            type="checkbox"
            checked={editing}
            disabled={!writable || busy}
            onChange={(event) => props.onEditing(event.target.checked)}
          />
          <PencilLine size={13} aria-hidden="true" />
          <span>{text.edit}</span>
        </label>
        {editing && (
          <>
            <button
              type="button"
              aria-pressed={drawing}
              title={text.drawHint}
              disabled={!writable || busy}
              onClick={() => props.onDrawing(!drawing)}
            >
              {text.drawing}
            </button>
            <button
              type="button"
              aria-label={text.undo}
              title={text.undo}
              disabled={!props.canUndo || busy}
              onClick={props.onUndo}
            >
              <RotateCcw size={13} />
            </button>
            <button
              type="button"
              aria-label={text.redo}
              title={text.redo}
              disabled={!props.canRedo || busy}
              onClick={props.onRedo}
            >
              <RotateCw size={13} />
            </button>
          </>
        )}
      </div>
      {!writable && (
        <p className="atlasAuthoringNote" role="status">
          {text.readOnly}
        </p>
      )}
      {props.message && (
        <p className="atlasAuthoringNote" role="status">
          {props.message}
        </p>
      )}
      {props.error && (
        <p
          className="atlasAuthoringError"
          role="alert"
          data-refusal={refusedLock ? refusedLock.kind : "unknown"}
        >
          {refusedLock ? (
            fill(
              refusedLock.kind === "attachment"
                ? text.lockedAttachmentRefused
                : text.lockedAssetRefused,
              { id: refusedLock.id },
            )
          ) : (
            <>
              <strong>{text.refused}</strong> {props.error}
            </>
          )}
        </p>
      )}
      {editing && drawing && !draft && (
        <p className="atlasAuthoringNote" role="status">
          {text.drawHint}
        </p>
      )}
      {editing && draft && (
        <div className="atlasAuthoringBlock">
          <h3>{draft.source === "draw" ? text.draft : text.adjustDraft}</h3>
          <RectFields
            rect={draft.rect}
            labels={draftLabels}
            disabled={busy}
            onChange={(rect) => props.onDraft(rect, draft.source)}
          />
          {draftProblem && (
            <p className="atlasAuthoringError" role="alert">
              {text.outside}
            </p>
          )}
          {draft.source === "draw" && (
            <>
              <label className="atlasAuthoringRow">
                <span>{text.slot}</span>
                <select
                  value={props.newSlot}
                  disabled={busy}
                  aria-label={text.slot}
                  onChange={(event) => props.onNewSlot(event.target.value)}
                >
                  {props.slots.map((slot) => (
                    <option key={slot.id} value={slot.id}>
                      {slot.name} ({slot.id})
                    </option>
                  ))}
                </select>
              </label>
              <div className="atlasAuthoringFields">
                <label>
                  <span>{text.sizeUnits}</span>
                  <input
                    type="number"
                    step={0.25}
                    min={0.01}
                    value={props.newSize.x}
                    disabled={busy}
                    aria-label={`${text.sizeUnits} X`}
                    onChange={(event) =>
                      props.onNewSize({
                        ...props.newSize,
                        x: Number(event.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  <span aria-hidden="true">&nbsp;</span>
                  <input
                    type="number"
                    step={0.25}
                    min={0.01}
                    value={props.newSize.y}
                    disabled={busy}
                    aria-label={`${text.sizeUnits} Y`}
                    onChange={(event) =>
                      props.onNewSize({
                        ...props.newSize,
                        y: Number(event.target.value),
                      })
                    }
                  />
                </label>
              </div>
            </>
          )}
          <div className="atlasAuthoringButtons">
            <button
              type="button"
              className="atlasAuthoringPrimary"
              disabled={busy || !writable || draftProblem !== null}
              onClick={props.onApplyDraft}
            >
              {text.apply}
            </button>
            <button type="button" disabled={busy} onClick={props.onCancelDraft}>
              {text.cancel}
            </button>
          </div>
        </div>
      )}
      {editing && (
        <div className="atlasAuthoringBlock">
          <h3>{text.selected}</h3>
          {!selected ? (
            <p className="atlasAuthoringNote">{text.none}</p>
          ) : (
            <>
              <p className="atlasAuthoringMeta">
                {selected.name || selected.attachment} · {selected.slotName} ·{" "}
                {selected.kind}
              </p>
              <p className="atlasAuthoringMeta">
                {text.regions}: {rectText(selectedRect)}
              </p>
              {selectedLocked && (
                <p className="atlasAuthoringNote" role="status">
                  {text.lockedAttachment}
                </p>
              )}
              <p className="atlasAuthoringNote">{text.lockHint}</p>
              <div className="atlasAuthoringButtons">
                <button
                  type="button"
                  aria-pressed={selectedLocked}
                  disabled={!writable || busy}
                  onClick={() =>
                    onCommand(
                      setLockedAttachmentsCommand(
                        toggleAttachmentLock(
                          props.lockedAttachments,
                          selected.attachment,
                        ),
                      ),
                    )
                  }
                >
                  {selectedLocked ? text.unlock : text.lock}
                </button>
              </div>
              {selected.kind !== "image" && (
                <p className="atlasAuthoringNote">{text.lockedKind}</p>
              )}
              {selected.kind === "image" && !selectedRect && (
                <p className="atlasAuthoringNote">{text.lockedWhole}</p>
              )}
              {selected.kind === "image" && selectedRect && (
                <>
                  <h4>{text.adjust}</h4>
                  <p className="atlasAuthoringNote">{text.adjustHint}</p>
                  <div className="atlasAuthoringButtons">
                    <button
                      type="button"
                      disabled={adjustLocked}
                      onClick={() =>
                        props.onDraft({ ...selectedRect }, "adjust")
                      }
                    >
                      {text.adjust}
                    </button>
                  </div>
                  <h4>
                    <Crop size={12} aria-hidden="true" /> {text.crop}
                  </h4>
                  <p className="atlasAuthoringNote">{text.cropHint}</p>
                  {crop && (
                    <RectFields
                      rect={crop}
                      labels={draftLabels}
                      disabled={busy || adjustLocked}
                      onChange={(rect) => {
                        setCrop(rect);
                        setCropProblem(null);
                      }}
                    />
                  )}
                  {cropProblem && (
                    <p className="atlasAuthoringError" role="alert">
                      {text.cropOutside}
                    </p>
                  )}
                  <div className="atlasAuthoringButtons">
                    <button
                      type="button"
                      disabled={busy || adjustLocked || !crop}
                      onClick={() => {
                        const result = cropCommand({
                          slot: selected.slot,
                          attachment: selected.attachment,
                          crop: crop ?? selectedRect,
                          current: selectedRect,
                          kind: selected.kind,
                        });
                        if ("problem" in result) {
                          setCropProblem("outside");
                          return;
                        }
                        setCropProblem(null);
                        onCommand(result.command);
                      }}
                    >
                      {text.cropApply}
                    </button>
                  </div>
                </>
              )}
              <h4>{text.rename}</h4>
              <p className="atlasAuthoringNote">{text.renameHint}</p>
              <div className="atlasAuthoringFields">
                <label>
                  <span>{text.rename}</span>
                  <input
                    type="text"
                    value={renameTo}
                    placeholder={asset}
                    disabled={!writable || busy || selectedLocked}
                    aria-label={text.rename}
                    onChange={(event) => {
                      setRenameTo(event.target.value);
                      setRenameProblem(null);
                    }}
                  />
                </label>
              </div>
              {renameProblemText && (
                <p className="atlasAuthoringError" role="alert">
                  {renameProblemText}
                </p>
              )}
              <div className="atlasAuthoringButtons">
                <button
                  type="button"
                  disabled={
                    !writable || busy || selectedLocked || !renameTo.trim()
                  }
                  onClick={() => {
                    const result = renameCommand(
                      asset,
                      renameTo.trim(),
                      props.assets,
                    );
                    if ("problem" in result) {
                      setRenameProblem(
                        props.assets.includes(renameTo.trim())
                          ? "taken"
                          : "grammar",
                      );
                      return;
                    }
                    setRenameTo("");
                    onCommand(result.command);
                  }}
                >
                  {text.renameApply}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="atlasAuthoringBlock">
        <h3>
          <Download size={12} aria-hidden="true" /> {text.import}
        </h3>
        <p className="atlasAuthoringNote">{text.importHint}</p>
        <p className="atlasAuthoringNote">{text.recordOutside}</p>
        <input
          type="file"
          accept=".json,application/json"
          aria-label={text.import}
          disabled={!writable || busy}
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            event.target.value = "";
            if (!chosen) return;
            void chosen.text().then((content) => {
              setConsumed(null);
              setFile({ name: chosen.name, text: content });
              setTarget({
                sheet: asset,
                sheetPath: props.assetPath,
                skin: props.skin || props.skins[0]?.id || "",
                slot: props.newSlot || props.slots[0]?.id || "",
              });
            });
          }}
        />
        {file && target && (
          <>
            <dl className="atlasAuthoringLoaded" aria-label={text.loaded}>
              <dt>{text.loadedFile}</dt>
              <dd title={file.name}>{file.name}</dd>
              <dt>{text.loadedFormat}</dt>
              <dd title={parsed?.metadata?.format}>
                {parsed?.metadata
                  ? `${parsed.metadata.format} · v${parsed.metadata.version}`
                  : "—"}
              </dd>
              <dt>{text.loadedSheet}</dt>
              <dd title={target.sheet}>{target.sheet}</dd>
              <dt>{text.loadedTarget}</dt>
              <dd title={`${target.skin} · ${target.slot}`}>
                {target.skin} · {target.slot}
              </dd>
              <dt>{text.loadedRegions}</dt>
              <dd>{plan ? plan.rows.length : "—"}</dd>
            </dl>
            <div className="atlasAuthoringFields">
              <label>
                <span>{text.importSheet}</span>
                <input
                  type="text"
                  value={target.sheet}
                  disabled={busy}
                  aria-label={text.importSheet}
                  onChange={(event) =>
                    setTarget({ ...target, sheet: event.target.value })
                  }
                />
              </label>
              <label>
                <span>{text.importSheetPath}</span>
                <input
                  type="text"
                  value={target.sheetPath ?? ""}
                  disabled={busy}
                  aria-label={text.importSheetPath}
                  onChange={(event) =>
                    setTarget({
                      ...target,
                      sheetPath: event.target.value || null,
                    })
                  }
                />
              </label>
            </div>
            <div className="atlasAuthoringFields">
              <label>
                <span>{text.importSkin}</span>
                <select
                  value={target.skin}
                  disabled={busy}
                  aria-label={text.importSkin}
                  onChange={(event) =>
                    setTarget({ ...target, skin: event.target.value })
                  }
                >
                  {props.skins.map((skin) => (
                    <option key={skin.id} value={skin.id}>
                      {skin.name} ({skin.id})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{text.importSlot}</span>
                <select
                  value={target.slot}
                  disabled={busy}
                  aria-label={text.importSlot}
                  onChange={(event) =>
                    setTarget({ ...target, slot: event.target.value })
                  }
                >
                  {props.slots.map((slot) => (
                    <option key={slot.id} value={slot.id}>
                      {slot.name} ({slot.id})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {parsed && parsed.issues.length > 0 && (
              <div className="atlasAuthoringErrors">
                <h4>{text.problems}</h4>
                <ul>
                  {parsed.issues.map((issue: AuthoringIssue, index) => (
                    <li key={`${issue.code}-${index}`}>
                      <code>{issue.code}</code> {issue.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {plan && plan.rows.length > 0 && (
              <>
                <table className="atlasAuthoringTable">
                  <caption>
                    {invalidRows.length
                      ? fill(text.issues, {
                          count: invalidRows.length,
                          total: plan.rows.length,
                        })
                      : fill(text.importReady, {
                          create: plan.rows.filter(
                            (row) => row.status === "create",
                          ).length,
                          update: plan.rows.filter(
                            (row) => row.status === "update",
                          ).length,
                        })}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{text.tableAsset}</th>
                      <th scope="col">{text.tableCell}</th>
                      <th scope="col">{text.tableTrim}</th>
                      <th scope="col">{text.tableTurn}</th>
                      <th scope="col">{text.tableTarget}</th>
                      <th scope="col">{text.tableStatus}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.rows.map((row) => (
                      <tr
                        key={`${row.index}-${row.asset}`}
                        data-status={row.status}
                        title={row.reason ?? undefined}
                      >
                        <td>{row.asset}</td>
                        <td>{rectText(row.cell)}</td>
                        <td>{rectText(row.trim)}</td>
                        <td>{row.rotated}°</td>
                        <td>{row.attachment}</td>
                        <td>{text[row.status]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {invalidRows.length > 0 && (
                  <p className="atlasAuthoringError" role="alert">
                    {text.importBad}
                  </p>
                )}
                {invalidRows.some((row) => /locked/.test(row.reason ?? "")) && (
                  <p className="atlasAuthoringNote" role="status">
                    {text.lockedRows}
                  </p>
                )}
                {plan.unplaced > 0 && (
                  <p className="atlasAuthoringNote" role="status">
                    {fill(text.unplacedNote, { count: plan.unplaced })}
                  </p>
                )}
                <div className="atlasAuthoringButtons">
                  <button
                    type="button"
                    className="atlasAuthoringPrimary"
                    disabled={!writable || busy || !plan.ready || !parsed?.metadata}
                    onClick={() => {
                      if (!parsed?.metadata) return;
                      const written = onCommand(
                        importCommand(parsed.metadata, target, plan),
                      );
                      if (!written) return;
                      // One import is one record: consume the preview so the
                      // same rows cannot be applied a second time.
                      setConsumed({ regions: plan.placements.length });
                      setFile(null);
                      setTarget(null);
                    }}
                  >
                    {fill(text.importApply, { count: plan.placements.length })}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setFile(null);
                      setTarget(null);
                      setConsumed(null);
                    }}
                  >
                    <Trash2 size={12} aria-hidden="true" /> {text.clear}
                  </button>
                </div>
              </>
            )}
            {plan && plan.rows.length === 0 && (
              <p className="atlasAuthoringNote">{text.importNone}</p>
            )}
          </>
        )}
      </div>
      {consumed && (
        <div className="atlasAuthoringBlock" role="status">
          <p className="atlasAuthoringDone">
            {fill(text.importDone, { count: consumed.regions })}
          </p>
          <p className="atlasAuthoringNote">{text.importDoneHint}</p>
        </div>
      )}
    </section>
  );
}
