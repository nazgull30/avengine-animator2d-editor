// Suggested regions of an unmarked atlas page.
//
// The panel presents one preview owned by the viewer: the proposals the shared
// alpha segmentation found, their confidence and ambiguity, the components it
// filtered out, and the explicit corrections a person can apply before anything
// is written. Every control leaves as a declarative correction or one apply,
// so the panel itself never touches the document, a lock or a revision.
//
// Bounds, split lines and merges are whole page pixels. The panel says what it
// will do and leaves the write to the viewer, which sends one atomic batch.

import { useEffect, useId, useMemo, useState } from "react";
import { X } from "lucide-react";
import type {
  SuggestionRect,
  SuggestionRegion,
  SuggestionResult,
} from "./atlasSuggestions";
import "./atlasSuggestion.css";

export type SuggestionLanguage = "en" | "ru";

const COPY = {
  title: { en: "Suggested regions", ru: "Предложенные области" },
  open: { en: "Suggest regions", ru: "Предложить области" },
  close: { en: "Close suggestions", ru: "Закрыть предложения" },
  reset: { en: "Reset proposals", ru: "Сбросить предложения" },
  hint: {
    en: "This page has no authored regions. Segment its alpha to preview whole regions before creating any attachment.",
    ru: "На этой странице нет размеченных областей. Разделите её альфу, чтобы увидеть области до создания вложений.",
  },
  counts: {
    en: "{kept} {keptWord} · {filtered} filtered · {corrections} {correctionsWord}",
    ru: "Предложений: {kept} · отфильтровано: {filtered} · правок: {corrections}",
  },
  filteredHint: {
    en: "Filtered components are smaller than the minimum area; nothing is dropped silently.",
    ru: "Отфильтрованные компоненты меньше минимальной площади; ничего не теряется молча.",
  },
  truncated: {
    en: "Only the largest filtered components are listed.",
    ru: "Показаны только самые крупные отфильтрованные компоненты.",
  },
  confidence: { en: "Confidence", ru: "Уверенность" },
  ambiguities: { en: "Ambiguity", ru: "Неоднозначность" },
  bounds: { en: "Editable bounds", ru: "Границы области" },
  boundsX: { en: "X", ru: "X" },
  boundsY: { en: "Y", ru: "Y" },
  boundsWidth: { en: "W", ru: "Ш" },
  boundsHeight: { en: "H", ru: "В" },
  boundsHint: {
    en: "The rectangle keeps the ink inside it; type whole page pixels.",
    ru: "Прямоугольник сохраняет пиксели внутри; введите целые пиксели страницы.",
  },
  applyBounds: { en: "Apply bounds", ru: "Применить границы" },
  split: { en: "Split", ru: "Разделить" },
  splitAxis: { en: "Split axis", ru: "Ось разделения" },
  splitAt: { en: "Split at", ru: "Линия разделения" },
  axisX: { en: "Vertical cut", ru: "Вертикальный разрез" },
  axisY: { en: "Horizontal cut", ru: "Горизонтальный разрез" },
  splitBad: {
    en: "The cut must leave ink on both sides of the proposal.",
    ru: "Разрез должен оставить пиксели по обе стороны области.",
  },
  merge: { en: "Merge {count}", ru: "Объединить {count}" },
  mergeHint: {
    en: "Check two or more proposals to merge them into one.",
    ru: "Отметьте две или более области, чтобы объединить их в одну.",
  },
  reject: { en: "Reject", ru: "Отклонить" },
  select: { en: "Select proposal", ru: "Выбрать предложение" },
  slot: { en: "Target slot", ru: "Целевой слот" },
  apply: { en: "Apply {count} {regionWord}", ru: "Применить областей: {count}" },
  noSlot: {
    en: "This project declares no slot, so accepted regions can only be saved as declarations.",
    ru: "В проекте нет слотов, поэтому принятые области можно только сохранить как объявления.",
  },
  declare: { en: "Save as declarations", ru: "Сохранить как объявления" },
  declareHint: {
    en: "No slot is needed: the accepted regions go into the project atlas record as unplaced declarations, and nothing is attached.",
    ru: "Слот не нужен: принятые области попадают в атласный файл проекта как неразмещённые объявления, и ничего не привязывается.",
  },
  declared: {
    en: "Staged declarations: {count} in {path}; nothing was placed.",
    ru: "Объявлений: {count} в {path}; ничего не размещено.",
  },
  download: { en: "Download record", ru: "Скачать файл" },
  preview: {
    en: "Nothing is written until Apply. A rejected proposal is not created, and Apply writes every kept proposal as one revision that undo removes.",
    ru: "До «Применить» ничего не записывается. Отклонённая область не создаётся, а «Применить» записывает все оставшиеся одной ревизией, которую убирает отмена.",
  },
  previewStaged: {
    en: "The staged declarations stay in the project atlas record as unplaced rows: Apply is what places and attaches regions, and saving the project is what writes that record to disk.",
    ru: "Объявленные области остаются в атласном файле проекта как неразмещённые строки: «Применить» размещает и привязывает области, а на диск файл записывает сохранение проекта.",
  },
  previewOnly: {
    en: "Preview only: these rectangles come from alpha, so no pose, pivot or slot is inferred.",
    ru: "Только предпросмотр: прямоугольники получены из альфы, поэтому поза, пивот и слот не выводятся.",
  },
  tooLarge: {
    en: "The page is larger than the engine segments in the browser, so it cannot be suggested here.",
    ru: "Страница больше, чем движок разделяет в браузере, поэтому предложить области здесь нельзя.",
  },
  unreadable: {
    en: "The page bytes cannot be decoded, so there is no alpha to segment.",
    ru: "Байты страницы не декодируются, поэтому альфы для разделения нет.",
  },
  missing: {
    en: "Bind this page in Setup; without its bytes there is no alpha to segment.",
    ru: "Привяжите страницу в разделе настройки; без её байтов нет альфы.",
  },
  empty: {
    en: "The alpha holds no region above the minimum area.",
    ru: "В альфе нет области больше минимальной площади.",
  },
  confidenceValue: { en: "{percent}%", ru: "{percent}%" },
} as const;

type Copy = { readonly [K in keyof typeof COPY]: string };

function copyOf(language: SuggestionLanguage): Copy {
  return Object.fromEntries(
    Object.entries(COPY).map(([key, value]) => [key, value[language]]),
  ) as Copy;
}

function fill(text: string, values: Readonly<Record<string, string | number>>) {
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/**
 * Whole-word form for a count.
 *
 * English needs a singular and a plural; the Russian interface uses neutral
 * count labels instead, so a number is never followed by a wrong form.
 */
function countWord(
  count: number,
  forms: readonly [string, string],
  language: SuggestionLanguage,
) {
  if (language === "ru") return forms[1];
  return count === 1 ? forms[0] : forms[1];
}

/** Localized name of one stability code the shared module reports. */
function ambiguityLabel(code: string, language: SuggestionLanguage) {
  const labels: Record<string, { en: string; ru: string }> = {
    touching: { en: "touching", ru: "касание" },
    adjacent: { en: "adjacent", ru: "рядом" },
    diagonal_contact: { en: "corner contact", ru: "угловое касание" },
    fragmented: { en: "fragmented", ru: "фрагменты" },
    faint: { en: "faint", ru: "бледная" },
    clipped: { en: "clipped", ru: "обрезана краем" },
    hairline: { en: "hairline", ru: "волосяная" },
    manual_merge: { en: "merged", ru: "объединена" },
    manual_split: { en: "split", ru: "разделена" },
    manual_rect: { en: "bounded", ru: "границы заданы" },
    below_min_area: { en: "small", ru: "малая" },
  };
  return labels[code]?.[language] ?? code;
}

function rectText(rect: SuggestionRect) {
  return `${rect.x}, ${rect.y}, ${rect.width} × ${rect.height}`;
}

/** Whole-pixel fields of one editable proposal rectangle. */
function RectFields({
  rect,
  labels,
  disabled,
  onChange,
}: {
  rect: SuggestionRect;
  labels: { x: string; y: string; width: string; height: string };
  disabled: boolean;
  onChange(rect: SuggestionRect): void;
}) {
  const id = useId();
  const field = (key: keyof SuggestionRect, label: string, minimum: number) => (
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
    <div className="atlasSuggestionFields">
      {field("x", labels.x, 0)}
      {field("y", labels.y, 0)}
      {field("width", labels.width, 1)}
      {field("height", labels.height, 1)}
    </div>
  );
}

export type AtlasSuggestionPanelProps = {
  readonly language: SuggestionLanguage;
  readonly asset: string;
  readonly pageSize: { readonly width: number; readonly height: number };
  readonly slots: readonly { readonly id: string; readonly name: string }[];
  readonly slot: string;
  /** Why the page cannot be segmented: `too_large`, `unreadable` or `missing`. */
  readonly unavailable: string | null;
  /** Whether the panel is showing a preview; the Suggest control sets it. */
  readonly open: boolean;
  readonly result: SuggestionResult | null;
  readonly active: SuggestionRegion | null;
  readonly checked: readonly string[];
  readonly corrections: number;
  readonly busy: boolean;
  readonly error: string | null;
  /** Whether the mount can stage a project record file. */
  readonly canDeclare: boolean;
  /** The record this batch was staged in, and how many rows it added. */
  readonly declaration: { readonly path: string; readonly added: number } | null;
  onSlot(slot: string): void;
  onSuggest(): void;
  onClose(): void;
  onActive(id: string): void;
  onCheck(id: string, checked: boolean): void;
  onMerge(): void;
  onSplit(axis: "x" | "y", at: number): void;
  onReject(): void;
  onBounds(rect: SuggestionRect): void;
  onReset(): void;
  onApply(): void;
  onDeclare(): void;
  onDownloadDeclaration(): void;
};

export function AtlasSuggestionPanel(props: AtlasSuggestionPanelProps) {
  const text = useMemo(() => copyOf(props.language), [props.language]);
  const { pageSize, result, active, checked, open, busy, unavailable } = props;
  /** The typed rectangle and the proposal it belongs to, so a new active row
   *  never shows another row's numbers, not even for one frame. */
  const [bounds, setBounds] = useState<{ id: string; rect: SuggestionRect } | null>(null);
  const [axis, setAxis] = useState<"x" | "y">("x");
  /** The typed split line and the proposal it belongs to. */
  const [split, setSplit] = useState<{ id: string; at: number } | null>(null);

  // Transient input belongs to the proposal it was typed for: a correction
  // replaces ids and geometry, so the fields follow the new active proposal.
  const activeId = active?.id ?? "";
  useEffect(() => {
    setBounds(active ? { id: active.id, rect: { ...active.rect } } : null);
    if (!active) return;
    setAxis("x");
    setSplit({
      id: active.id,
      at: active.rect.x + Math.floor(active.rect.width / 2),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  const counts = result
    ? {
        kept: result.regions.length,
        keptWord: countWord(result.regions.length, ["proposal", "proposals"], props.language),
        filtered: result.stats.dropped,
        corrections: result.stats.corrections,
        correctionsWord: countWord(
          result.stats.corrections,
          ["correction", "corrections"],
          props.language,
        ),
      }
    : { kept: 0, keptWord: "proposals", filtered: 0, corrections: 0, correctionsWord: "corrections" };
  const confidently = (region: SuggestionRegion) =>
    `${Math.round(region.confidence * 100)}%`;
  const ambiguities = (region: SuggestionRegion) =>
    region.ambiguities.length
      ? region.ambiguities
          .map((entry) => ambiguityLabel(entry.code, props.language))
          .join(" · ")
      : "—";
  // A fresh row reads its own centre immediately; a typed line stays with the
  // proposal it was typed for.
  const at =
    active === null
      ? 0
      : split !== null && split.id === active.id
        ? split.at
        : active.rect.x + Math.floor(active.rect.width / 2);
  const splitReady =
    !!active &&
    Number.isInteger(at) &&
    (axis === "x"
      ? at > active.rect.x && at < active.rect.x + active.rect.width
      : at > active.rect.y && at < active.rect.y + active.rect.height);
  // The draft is available as soon as a proposal is active: a fresh row reads
  // its own rectangle, and an edited one keeps the typed numbers.
  const draft =
    active === null
      ? null
      : bounds !== null && bounds.id === active.id
        ? bounds.rect
        : active.rect;
  const boundsReady =
    !!draft &&
    draft.width >= 1 &&
    draft.height >= 1 &&
    draft.x >= 0 &&
    draft.y >= 0 &&
    draft.x + draft.width <= pageSize.width &&
    draft.y + draft.height <= pageSize.height;
  const blocked = busy || !!unavailable;

  return (
    <section className="atlasSuggestions" aria-label={text.title}>
      <div className="atlasSuggestionsHead">
        <h3>{text.title}</h3>
        {open ? (
          <>
            <button type="button" disabled={busy} onClick={props.onReset}>
              {text.reset}
            </button>
            <button
              type="button"
              aria-label={text.close}
              title={text.close}
              onClick={props.onClose}
            >
              <X size={13} />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="atlasSuggestionsPrimary"
            disabled={blocked}
            title={text.hint}
            onClick={props.onSuggest}
          >
            {text.open}
          </button>
        )}
      </div>
      {!open && <p className="atlasSuggestionsNote">{text.hint}</p>}
      {!open && unavailable === "too_large" && (
        <p className="atlasSuggestionsError" role="status">
          {text.tooLarge}
        </p>
      )}
      {!open && unavailable === "unreadable" && (
        <p className="atlasSuggestionsError" role="status">
          {text.unreadable}
        </p>
      )}
      {!open && unavailable === "missing" && (
        <p className="atlasSuggestionsError" role="status">
          {text.missing}
        </p>
      )}
      {open && result && (
        <>
          <p className="atlasSuggestionsCounts" role="status">
            {fill(text.counts, counts)}
          </p>
          <p className="atlasSuggestionsNote">{text.filteredHint}</p>
          {result.droppedTruncated && (
            <p className="atlasSuggestionsNote">{text.truncated}</p>
          )}
          {result.regions.length === 0 ? (
            <p className="atlasSuggestionsNote">{text.empty}</p>
          ) : (
            <ul
              className="atlasSuggestionsList"
              role="listbox"
              aria-label={text.title}
            >
              {result.regions.map((region) => (
                <li key={region.id}>
                  <div className="atlasSuggestionsRow">
                    <input
                      type="checkbox"
                      checked={checked.includes(region.id)}
                      aria-label={`${text.select} ${rectText(region.rect)}`}
                      onChange={(event) =>
                        props.onCheck(region.id, event.target.checked)
                      }
                    />
                    <button
                      type="button"
                      role="option"
                      aria-selected={region.id === active?.id}
                      title={region.ambiguities
                        .map((entry) => `${entry.code}: ${entry.detail}`)
                        .join("\n")}
                      onClick={() => props.onActive(region.id)}
                    >
                      <span className="atlasSuggestionsRect">
                        {rectText(region.rect)}
                      </span>
                      <span className="atlasSuggestionsMeta">
                        {text.confidence} {confidently(region)} ·{" "}
                        {text.ambiguities}: {ambiguities(region)}
                      </span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {props.error && (
            <p className="atlasSuggestionsError" role="alert">
              {props.error}
            </p>
          )}
          <div className="atlasSuggestionsButtons">
            <button
              type="button"
              disabled={busy || checked.length < 2}
              title={text.mergeHint}
              onClick={props.onMerge}
            >
              {fill(text.merge, { count: checked.length })}
            </button>
            <span className="atlasSuggestionsNote">{text.mergeHint}</span>
          </div>
          {active && draft && (
            <div className="atlasSuggestionsBlock">
              <h4>{text.bounds}</h4>
              <RectFields
                rect={draft}
                labels={{
                  x: text.boundsX,
                  y: text.boundsY,
                  width: text.boundsWidth,
                  height: text.boundsHeight,
                }}
                disabled={busy}
                onChange={(rect) => setBounds({ id: active.id, rect })}
              />
              <p className="atlasSuggestionsNote">{text.boundsHint}</p>
              <div className="atlasSuggestionsButtons">
                <button
                  type="button"
                  disabled={busy || !boundsReady}
                  onClick={() => props.onBounds(draft!)}
                >
                  {text.applyBounds}
                </button>
              </div>
              <div className="atlasSuggestionsButtons">
                <label className="atlasSuggestionsField">
                  <span>{text.splitAxis}</span>
                  <select
                    value={axis}
                    disabled={busy}
                    onChange={(event) =>
                      setAxis(event.target.value === "y" ? "y" : "x")
                    }
                  >
                    <option value="x">{text.axisX}</option>
                    <option value="y">{text.axisY}</option>
                  </select>
                </label>
                <label className="atlasSuggestionsField">
                  <span>{text.splitAt}</span>
                  <input
                    type="number"
                    step={1}
                    value={at}
                    disabled={busy}
                    onChange={(event) =>
                      setSplit({
                        id: active?.id ?? "",
                        at: Math.round(Number(event.target.value)),
                      })
                    }
                  />
                </label>
              </div>
              {!splitReady && (
                <p className="atlasSuggestionsNote">{text.splitBad}</p>
              )}
              <div className="atlasSuggestionsButtons">
                <button
                  type="button"
                  disabled={busy || !splitReady}
                  onClick={() => props.onSplit(axis, at)}
                >
                  {text.split}
                </button>
                <button type="button" disabled={busy} onClick={props.onReject}>
                  {text.reject}
                </button>
              </div>
            </div>
          )}
          <div className="atlasSuggestionsApply">
            <label className="atlasSuggestionsField">
              <span>{text.slot}</span>
              <select
                value={props.slot}
                disabled={busy || props.slots.length === 0}
                onChange={(event) => props.onSlot(event.target.value)}
              >
                {props.slots.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {slot.name} ({slot.id})
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="atlasSuggestionsPrimary"
              disabled={busy || !result.regions.length || props.slots.length === 0}
              onClick={props.onApply}
            >
              {fill(text.apply, {
                count: result.regions.length,
                regionWord: countWord(
                  result.regions.length,
                  ["region", "regions"],
                  props.language,
                ),
              })}
            </button>
          </div>
          {props.slots.length === 0 && (
            <p className="atlasSuggestionsNote" role="status">
              {text.noSlot}
            </p>
          )}
          {props.canDeclare && (
            <div className="atlasSuggestionsButtons">
              <button
                type="button"
                disabled={busy || !result.regions.length}
                title={text.declareHint}
                onClick={props.onDeclare}
              >
                {text.declare}
              </button>
              {props.declaration && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={props.onDownloadDeclaration}
                >
                  {text.download}
                </button>
              )}
            </div>
          )}
          {props.canDeclare && (
            <p className="atlasSuggestionsNote">{text.declareHint}</p>
          )}
          {props.declaration && (
            <p className="atlasSuggestionsCounts" role="status">
              {fill(text.declared, {
                count: props.declaration.added,
                path: props.declaration.path,
              })}
            </p>
          )}
          <p className="atlasSuggestionsNote">
            {props.declaration ? text.previewStaged : text.preview}
          </p>
          <p className="atlasSuggestionsNote">{text.previewOnly}</p>
        </>
      )}
    </section>
  );
}
