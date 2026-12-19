// Pose validation: the sampled pose checks the editor runs on one clip.
//
// Everything here is pure. It reads the shared runtime `PoseDiagnosticReport`
// and turns it into the rows, frame strip and correction targets the dialog
// shows; it never measures geometry itself, so a defect's kind, measurement,
// threshold and stable id stay the runtime's. Localized copy lives here too,
// because the stage already follows the Help language toggle and a finding has
// to read as a sentence in both languages.

import type {
  AnimDocument,
  PoseDefect,
  PoseDefectCounts,
  PoseDefectKind,
  PoseDiagnosticReport,
  PoseDiagnosticRequest,
  PoseDiagnosticThresholds,
  SlotId,
} from "./session/types";

export type PoseLanguage = "en" | "ru";

/** Sample budget of one request, mirroring the runtime's own limits. */
export const POSE_SAMPLE_LIMITS = { min: 1, max: 512 } as const;

/** Findings one report can carry; counts stay complete beyond it. */
export const MAX_POSE_FINDINGS = 64;

/** Representative poses the frame strip and the contact sheet show at most. */
export const MAX_REPRESENTATIVE_POSES = 8;

/** The runtime defaults, repeated so the form can show them as placeholders. */
export const DEFAULT_POSE_THRESHOLDS: PoseDiagnosticThresholds = {
  max_gap_units: 0.5,
  max_detachment_growth_units: 0.5,
  min_overlap_area_units2: 0.01,
  max_stretch_ratio: 2,
  max_weight_gradient: 1.5,
};

export const POSE_THRESHOLD_FIELDS: readonly (readonly [
  keyof PoseDiagnosticThresholds,
  { en: string; ru: string },
])[] = [
  ["max_gap_units", { en: "Max gap (u)", ru: "Макс. разрыв (u)" }],
  [
    "max_detachment_growth_units",
    { en: "Max detachment growth (u)", ru: "Макс. рост отрыва (u)" },
  ],
  [
    "min_overlap_area_units2",
    { en: "Min overlap area (u²)", ru: "Мин. площадь наложения (u²)" },
  ],
  ["max_stretch_ratio", { en: "Max stretch ratio", ru: "Макс. растяжение" }],
  [
    "max_weight_gradient",
    { en: "Max weight gradient", ru: "Макс. градиент весов" },
  ],
];

export const POSE_DEFECT_LABELS: Record<
  PoseDefectKind,
  { en: string; ru: string }
> = {
  gap: { en: "Seam gap", ru: "Разрыв шва" },
  detached_part: { en: "Detached part", ru: "Отрыв части" },
  clipping: { en: "Clipping", ru: "Наложение" },
  inverted_triangle: { en: "Inverted triangle", ru: "Вывернутый треугольник" },
  unstable_weights: {
    en: "Unstable weights",
    ru: "Нестабильные веса",
  },
};

/** Every sentence of the dialog, in the editor's two languages. */
export const POSE_COPY = {
  launch: { en: "Pose checks", ru: "Проверки поз" },
  title: { en: "Pose defect checks", ru: "Проверки дефектов поз" },
  close: { en: "Close pose checks", ru: "Закрыть проверки поз" },
  intro: {
    en: "Sample one clip on a uniform grid and evaluate every pose through the shared runtime geometry. Nothing in the document changes.",
    ru: "Clip сэмплируется на равномерной сетке, и каждая поза оценивается общей геометрией runtime. Документ не меняется.",
  },
  samples: { en: "Samples", ru: "Сэмплы" },
  clipping: { en: "Check clipping", ru: "Проверять наложения" },
  thresholds: { en: "Thresholds", ru: "Пороги" },
  thresholdHint: {
    en: "Leave a field blank to use the default shown. Zero flags any excess.",
    ru: "Оставьте поле пустым, чтобы взять значение по умолчанию. Ноль помечает любое превышение.",
  },
  run: { en: "Run pose checks", ru: "Запустить проверки" },
  running: { en: "Sampling poses…", ru: "Сэмплирование поз…" },
  empty: {
    en: "Run the checks to sample this clip's poses.",
    ru: "Запустите проверки, чтобы сэмплировать позы clip.",
  },
  healthy: {
    en: "Healthy: every configured check ran and found nothing.",
    ru: "Здорово: все включённые проверки выполнены и ничего не нашли.",
  },
  counts: { en: "Findings", ru: "Находки" },
  truncated: {
    en: "Partial results: the list is shorter than the measured counts.",
    ru: "Частичные результаты: список короче измеренных значений.",
  },
  sheet: {
    en: "Representative poses",
    ru: "Показательные позы",
  },
  sheetGap: {
    en: "The contact sheet needs the offscreen renderer package; the frame strip below still navigates.",
    ru: "Контактному листу нужен пакет offscreen-рендерера; полоса кадров ниже всё равно работает.",
  },
  strip: { en: "Frame strip", ru: "Полоса кадров" },
  stripHint: {
    en: "Each frame is clickable and seeks the stage to that sample.",
    ru: "Каждый кадр кликабелен и переводит сцену на этот сэмпл.",
  },
  findingHint: {
    en: "Select a finding to seek its time and open the affected part in the mesh weight tools.",
    ru: "Выберите находку, чтобы перейти на её время и открыть затронутую часть в инструментах весов.",
  },
  locked: {
    en: "locked",
    ru: "заблокировано",
  },
  lockedHint: {
    en: "The layer is locked, so the time moves but the mesh weight tools stay closed.",
    ru: "Слой заблокирован: время меняется, но инструменты весов закрыты.",
  },
  lockedNote: {
    en: "Layer “{layer}” is locked: the time moves to this sample, the mesh weight tools stay closed. Unlock the layer to correct this part.",
    ru: "Слой «{layer}» заблокирован: время переходит на этот сэмпл, инструменты весов закрыты. Разблокируйте слой, чтобы исправить эту часть.",
  },
  noFindings: {
    en: "No findings in these samples.",
    ru: "В этих сэмплах находок нет.",
  },
  healthyControl: {
    en: "Healthy control",
    ru: "Здоровая контрольная поза",
  },
  total: { en: "total", ru: "всего" },
  time: { en: "Time", ru: "Время" },
  part: { en: "Part", ru: "Часть" },
  measurement: { en: "Measured / limit", ru: "Измерено / предел" },
  navigate: {
    en: "Seek and open the affected part",
    ru: "Перейти и открыть затронутую часть",
  },
  gapPart: { en: "vertices", ru: "вершины" },
  islandPart: { en: "islands", ru: "острова" },
  edgePart: { en: "edge", ru: "ребро" },
  trianglePart: { en: "triangle", ru: "треугольник" },
} as const;

export type PoseCopyKey = keyof typeof POSE_COPY;

/** One localized sentence from the dialog's copy table. */
export function poseText(key: PoseCopyKey, language: PoseLanguage) {
  return POSE_COPY[key][language];
}

/**
 * The locked-layer explanation with the layer it names filled in.
 *
 * English and Russian both keep the layer id verbatim, because the id is what
 * the layer list shows, and both name the part, the time change and the unlock
 * step in the same order, so neither locale reads as a fragment.
 */
export function poseLockedNote(layer: string, language: PoseLanguage) {
  return poseText("lockedNote", language).replace("{layer}", layer || "—");
}

const number = (value: unknown) => String(Number(Number(value).toPrecision(4)));

/** Sum of every kind, including findings the list may have dropped. */
export function poseDefectTotal(counts: PoseDefectCounts) {
  return (
    counts.gap +
    counts.detached_part +
    counts.clipping +
    counts.inverted_triangle +
    counts.unstable_weights
  );
}

/** Counts as one ordered row of non-zero kinds. */
export function poseCountRows(counts: PoseDefectCounts) {
  const kinds: PoseDefectKind[] = [
    "gap",
    "detached_part",
    "clipping",
    "inverted_triangle",
    "unstable_weights",
  ];
  return kinds
    .map((kind) => ({ kind, count: counts[kind] }))
    .filter((row) => row.count > 0);
}

/** The part a finding names: the owning slot, its attachment and a vertex. */
export type PosePart = {
  slot: SlotId;
  attachment: string;
  /** Mesh vertex a weight tool can open on, when the finding names one. */
  vertex?: number;
};

/** Which slot and attachment one finding addresses. */
export function posePartOf(finding: PoseDefect): PosePart {
  switch (finding.kind) {
    case "clipping":
      return {
        slot: finding.first.slot,
        attachment: finding.first.attachment,
        vertex: finding.first.vertices[0],
      };
    case "inverted_triangle":
    case "detached_part":
      return {
        slot: finding.slot,
        attachment: finding.attachment,
      };
    default:
      return {
        slot: finding.slot,
        attachment: finding.attachment,
        vertex: finding.first_vertex,
      };
  }
}

/** One finding's location inside its part, as a short localized phrase. */
export function poseLocationText(
  finding: PoseDefect,
  language: PoseLanguage,
) {
  const label = (key: PoseCopyKey) => poseText(key, language);
  switch (finding.kind) {
    case "gap":
      return `${label("gapPart")} ${finding.first_vertex}–${finding.second_vertex}`;
    case "detached_part":
      return `${label("islandPart")} ${finding.first_island}–${finding.second_island}`;
    case "clipping":
      return `${label("trianglePart")} ${finding.first.slot}/${finding.first.attachment} ${finding.first.triangle} ↔ ${finding.second.slot}/${finding.second.attachment} ${finding.second.triangle}`;
    case "inverted_triangle":
      return `${label("trianglePart")} ${finding.triangle}`;
    case "unstable_weights":
      return `${label("edgePart")} ${finding.first_vertex}–${finding.second_vertex}`;
  }
}

/** The measured value, its limit and the unit a finding reports. */
export function poseMeasurement(finding: PoseDefect): {
  value: number;
  threshold: number | null;
  unit: "u" | "u²" | "ratio";
} {
  switch (finding.kind) {
    case "gap":
      return {
        value: finding.posed_distance_units,
        threshold: finding.threshold_units,
        unit: "u",
      };
    case "detached_part":
      return {
        value: finding.growth_units,
        threshold: finding.threshold_units,
        unit: "u",
      };
    case "clipping":
      return {
        value: finding.overlap_area_units2,
        threshold: finding.threshold_units2,
        unit: "u²",
      };
    case "inverted_triangle":
      return {
        value: finding.signed_area_units2,
        threshold: null,
        unit: "u²",
      };
    case "unstable_weights":
      return {
        value: finding.stretch_ratio,
        threshold: finding.max_stretch_ratio,
        unit: "ratio",
      };
  }
}

/** One finding's measurement as `value / limit unit`, or just the value. */
export function poseMeasurementText(finding: PoseDefect) {
  const { value, threshold, unit } = poseMeasurement(finding);
  const suffix = unit === "ratio" ? "" : ` ${unit}`;
  return threshold === null
    ? `${number(value)}${suffix}`
    : `${number(value)} / ${number(threshold)}${suffix}`;
}

/** Identity of one finding: the runtime's stable id plus its sample time. */
export function poseFindingKey(finding: PoseDefect) {
  return `${finding.id}@${finding.time_s}`;
}

/** One evaluated sample with findings, in the report's chronological order. */
export type PoseSampleFindings = {
  time_s: number;
  counts: PoseDefectCounts;
  findings: PoseDefect[];
};

/** Group a report's findings by sample time, keeping the report's order. */
export function poseFindingsByTime(
  report: PoseDiagnosticReport,
): PoseSampleFindings[] {
  const samples = new Map<number, PoseSampleFindings>();
  for (const finding of report.findings) {
    const sample = samples.get(finding.time_s);
    if (!sample) {
      const counts: PoseDefectCounts = {
        gap: 0,
        detached_part: 0,
        clipping: 0,
        inverted_triangle: 0,
        unstable_weights: 0,
      };
      samples.set(finding.time_s, {
        time_s: finding.time_s,
        counts,
        findings: [finding],
      });
    } else {
      sample.findings.push(finding);
    }
    samples.get(finding.time_s)!.counts[finding.kind] += 1;
  }
  return [...samples.values()].sort((a, b) => a.time_s - b.time_s);
}

/**
 * Representative poses for the sheet: the samples with the most findings first,
 * then the earliest and latest sampled times so a strip still shows the clip's
 * range when only one sample carries a defect. Duplicated times are dropped and
 * the result is chronological, so the sheet reads left to right.
 */
export function poseRepresentativeTimes(
  report: PoseDiagnosticReport,
  limit = MAX_REPRESENTATIVE_POSES,
): number[] {
  if (limit <= 0) return [];
  const grouped = poseFindingsByTime(report);
  const ranked = [...grouped].sort(
    (a, b) =>
      poseDefectTotal(b.counts) - poseDefectTotal(a.counts) ||
      a.time_s - b.time_s,
  );
  const chosen = new Set<number>();
  for (const sample of ranked) {
    if (chosen.size >= limit) break;
    chosen.add(sample.time_s);
  }
  const first = report.sample_count > 1 ? 0 : report.findings[0]?.time_s;
  const last = report.sample_count > 1 ? report.duration_s : undefined;
  for (const edge of [first, last])
    if (edge !== undefined && chosen.size < limit) chosen.add(edge);
  return [...chosen].sort((a, b) => a - b);
}

/** Whether the slot's layer is authored locked, as the weight tools read it. */
export function posePartLock(doc: AnimDocument, slot: SlotId) {
  const owner = doc.slots.find((entry) => entry.id === slot);
  const layer = owner?.layer;
  const locked =
    layer !== undefined &&
    doc.layers.some((entry) => entry.id === layer && entry.locked);
  return { layer: layer ?? "", locked };
}

/**
 * One pose diagnostics request from the dialog's form values.
 *
 * A blank threshold keeps the runtime default; a present one must be a finite,
 * non-negative number, so the runtime's own validation is never the first line
 * of defence against a typo.
 */
export function poseRequest(options: {
  clip: string;
  skin: string;
  pose?: string | null;
  sampleCount: number;
  thresholds?: PoseDiagnosticThresholds;
  clipping?: boolean;
}): PoseDiagnosticRequest {
  const count = Math.trunc(options.sampleCount);
  if (!Number.isFinite(count) || count < POSE_SAMPLE_LIMITS.min || count > POSE_SAMPLE_LIMITS.max)
    throw Error(
      `Samples must be a whole number from ${POSE_SAMPLE_LIMITS.min} to ${POSE_SAMPLE_LIMITS.max}.`,
    );
  return {
    clip: options.clip,
    pose: options.pose ?? null,
    skin: options.skin,
    sample_count: count,
    thresholds: options.thresholds ?? { ...DEFAULT_POSE_THRESHOLDS },
    clipping: options.clipping ?? true,
  };
}

/** Read one threshold field, falling back to the runtime default when blank. */
export function readPoseThresholds(data: FormData): PoseDiagnosticThresholds {
  const thresholds = { ...DEFAULT_POSE_THRESHOLDS };
  for (const [name, label] of POSE_THRESHOLD_FIELDS) {
    const text = String(data.get(name) ?? "").trim();
    if (!text) continue;
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0)
      throw Error(`${label.en} must be a finite, non-negative number.`);
    thresholds[name] = value;
  }
  return thresholds;
}

/** Sample count from the form, reported in the same units the field shows. */
export function readPoseSampleCount(data: FormData): number {
  const value = Number(String(data.get("samples") ?? "").trim());
  if (
    !Number.isFinite(value) ||
    Math.trunc(value) !== value ||
    value < POSE_SAMPLE_LIMITS.min ||
    value > POSE_SAMPLE_LIMITS.max
  )
    throw Error(
      `Samples must be a whole number from ${POSE_SAMPLE_LIMITS.min} to ${POSE_SAMPLE_LIMITS.max}.`,
    );
  return value;
}
