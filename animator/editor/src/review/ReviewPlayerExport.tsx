// Export → Review Player (.html): current-character review player dialog.
//
// The browser editor exports one character with one, many or all clips as a
// single self-contained HTML file whose player renders live through the embedded
// Rust WASM runtime (WebGL2). The dialog follows the editor's existing export
// dialog patterns: modal <dialog>, abortable progress, Blob download anchor and
// local UI copy in English/Russian. It never touches the document, history,
// selection, playhead, locks or bound image bytes.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Download, Play, X } from "lucide-react";
import { useEditorLanguage } from "../editorLanguage";
import type { ImageAssets } from "../imageAssets";
import type { AnimatorSession } from "../session";
import { loadBrowserReviewAssets, type ReviewPlayerAssets } from "./browserAssets";
import { exportReviewPlayer, estimateEditorReview } from "./exportReview";
import {
  collectEditorReviewFacts,
  type EditorReviewFacts,
  type ReviewTextureCache,
} from "./source";
import "../video/video.css";
import "./reviewPlayer.css";

type DialogClip = {
  readonly id: string;
  readonly name?: string;
  readonly duration_s: number;
  readonly looping?: boolean;
};

type Props = {
  readonly session: AnimatorSession;
  readonly images: ImageAssets;
  readonly filename: string;
  readonly name?: string;
  readonly clips: readonly DialogClip[];
  readonly currentClip?: string;
  readonly pause: () => void;
};

type ClipRow = {
  readonly id: string;
  readonly originalLabel: string;
  readonly durationMs: number;
  readonly looping: boolean;
  label: string;
  holdMs: string;
  selected: boolean;
};

type ReviewPrepared = {
  facts?: EditorReviewFacts;
  assets?: ReviewPlayerAssets;
  error?: string;
  loading: boolean;
};

type ExportResult = {
  readonly url: string;
  readonly bytes: number;
  readonly filename: string;
  readonly clips: number;
  readonly projects: number;
  readonly payloads: number;
  readonly textures: number;
};

type ProgressBasis = {
  readonly completedUnits: number;
  readonly totalUnits: number;
  readonly phaseCompleted: number;
  readonly phaseTotal: number;
  readonly phaseUnit: string;
};

const COPY = {
  en: {
    launch: "Review Player (.html)",
    title: "Review Player (.html)",
    closeDialog: "Close review player export",
    intro:
      "Export this character as one HTML file. Recipients open it in a browser and view the clips live through the embedded Rust WASM runtime.",
    titleLabel: "Title",
    backgroundLabel: "Background",
    languageLabel: "Player language",
    languageEn: "English",
    languageRu: "Русский",
    presetLabel: "Resolution preset",
    presetHd: "HD · 1280 × 960",
    presetFhd: "Full HD · 1920 × 1080",
    presetCustom: "Custom",
    widthLabel: "Width (px)",
    heightLabel: "Height (px)",
    fpsLabel: "Stepping FPS",
    fpsHint: "Frame stepping and timeline precision in the player.",
    marginLabel: "Margin (px)",
    scopeLabel: "Fixed camera scope",
    scopeClip: "Each clip",
    scopeProject: "Whole character",
    fitLabel: "Fixed camera fit",
    fitArtwork: "Artwork",
    fitDocument: "Document",
    clipsLegend: "Clips",
    selectAll: "Select all",
    selectNone: "Clear",
    includeClip: (label: string) => `Include ${label}`,
    clipLabel: (label: string) => `Label for ${label}`,
    holdLabel: (label: string) => `Hold before repeat (ms) for ${label}`,
    holdShort: "Hold (ms)",
    duration: (seconds: string) => `${seconds} s`,
    current: "current",
    moveUp: (label: string) => `Move ${label} up`,
    moveDown: (label: string) => `Move ${label} down`,
    noSelected: "Select at least one clip to export.",
    invalidSettings: "Check the resolution, stepping FPS, margin and per-clip hold values.",
    noClips: "Create a clip before exporting a Review Player.",
    warningExtract:
      "Interactive review embeds the rig document and textures. Anyone who receives the HTML file can extract the character, its animations and the artwork; share it only with trusted recipients.",
    warningRuntime:
      "Live rendering needs WebGL2 in the recipient's browser. Nothing is uploaded or fetched from the network.",
    preparing: "Preparing review runtime…",
    preparingStatus: "Reading the current character and embedded WASM runtime…",
    estimate: (selected: number, total: number, size: string) =>
      `${selected} of ${total} clips selected · estimated HTML size ~${size}`,
    exportButton: "Export Review Player",
    cancelExport: "Cancel export",
    close: "Close",
    progressLabel: "Review Player export progress",
    progressBasis: (completed: number, total: number, phaseCompleted: number, phaseTotal: number, unit: string) =>
      `${completed} of ${total} work units · ${phaseCompleted} of ${phaseTotal} ${unit}`,
    progressBasisHint:
      "Progress counts completed work units: document snapshot, texture reads and checks, runtime steps, budget checks, camera pose samples, deck payloads and HTML steps. Stages that do not run are skipped.",
    unitLabels: {
      "collect-steps": "collect steps",
      "runtime-steps": "runtime steps",
      "budget-checks": "budget checks",
      "camera-samples": "camera samples",
      "deck-steps": "deck steps",
      payloads: "payloads",
      "html-steps": "HTML steps",
    },
    phases: {
      collect: "Reading current character",
      assets: "Loading embedded WASM runtime",
      estimate: "Checking budgets",
      camera: "Fitting fixed camera",
      deck: "Building review deck",
      assemble: "Writing HTML file",
      done: "Done",
    },
    resultLine: (size: string, clips: number, payloads: number, textures: number) =>
      `${size} · ${clips} ${clips === 1 ? "clip" : "clips"} · ${payloads} payloads · ${textures} ${textures === 1 ? "texture" : "textures"} · live Rust WASM`,
    download: "Download HTML",
    cancelled: "Export cancelled.",
    runtimeUnavailable: (detail: string) => `Review Player runtime is unavailable: ${detail}`,
    snapshotUnavailable: (detail: string) => `Cannot read the current character: ${detail}`,
    localNote: "Built locally in this browser. The exported file makes no network requests.",
  },
  ru: {
    launch: "Плеер обзора (.html)",
    title: "Плеер обзора (.html)",
    closeDialog: "Закрыть экспорт плеера обзора",
    intro:
      "Экспортирует персонажа одним HTML-файлом. Получатели открывают его в браузере и смотрят клипы вживую через встроенную среду Rust WASM.",
    titleLabel: "Заголовок",
    backgroundLabel: "Фон",
    languageLabel: "Язык плеера",
    languageEn: "English",
    languageRu: "Русский",
    presetLabel: "Пресет разрешения",
    presetHd: "HD · 1280 × 960",
    presetFhd: "Full HD · 1920 × 1080",
    presetCustom: "Другой",
    widthLabel: "Ширина (px)",
    heightLabel: "Высота (px)",
    fpsLabel: "FPS шага",
    fpsHint: "Точность пошагового перемотки и шкалы времени в плеере.",
    marginLabel: "Поля (px)",
    scopeLabel: "Область фиксированной камеры",
    scopeClip: "Каждый клип",
    scopeProject: "Весь персонаж",
    fitLabel: "Кадрирование камеры",
    fitArtwork: "Графика",
    fitDocument: "Документ",
    clipsLegend: "Клипы",
    selectAll: "Выбрать все",
    selectNone: "Снять",
    includeClip: (label: string) => `Включить ${label}`,
    clipLabel: (label: string) => `Название для ${label}`,
    holdLabel: (label: string) => `Пауза перед повтором (мс) для ${label}`,
    holdShort: "Пауза (мс)",
    duration: (seconds: string) => `${seconds} с`,
    current: "текущий",
    moveUp: (label: string) => `Поднять ${label}`,
    moveDown: (label: string) => `Опустить ${label}`,
    noSelected: "Выберите хотя бы один клип для экспорта.",
    invalidSettings: "Проверьте разрешение, FPS шага, поля и паузы клипов.",
    noClips: "Создайте клип перед экспортом плеера обзора.",
    warningExtract:
      "Интерактивный обзор содержит документ рига и текстуры. Любой, кто получит HTML-файл, сможет извлечь персонажа, его анимации и графику; передавайте файл только доверенным получателям.",
    warningRuntime:
      "Для живого рендера нужен WebGL2 в браузере получателя. Ничего не загружается и не отправляется по сети.",
    preparing: "Подготовка среды плеера обзора…",
    preparingStatus: "Чтение текущего персонажа и встроенной среды WASM…",
    estimate: (selected: number, total: number, size: string) =>
      `Выбрано клипов: ${selected} из ${total} · примерный размер HTML ~${size}`,
    exportButton: "Экспортировать плеер обзора",
    cancelExport: "Отменить экспорт",
    close: "Закрыть",
    progressLabel: "Ход экспорта плеера обзора",
    progressBasis: (completed: number, total: number, phaseCompleted: number, phaseTotal: number, unit: string) =>
      `${completed} из ${total} единиц работы · ${phaseCompleted} из ${phaseTotal} ${unit}`,
    progressBasisHint:
      "Прогресс считает завершённые единицы работы: снимок документа, чтение и проверка текстур, шаги среды, проверки лимитов, отсчёты камеры, полезные нагрузки колоды и шаги HTML. Невыполненные этапы пропускаются.",
    unitLabels: {
      "collect-steps": "шагов чтения",
      "runtime-steps": "шагов среды",
      "budget-checks": "проверок лимитов",
      "camera-samples": "отсчётов камеры",
      "deck-steps": "шагов колоды",
      payloads: "полезных нагрузок",
      "html-steps": "шагов HTML",
    },
    phases: {
      collect: "Чтение текущего персонажа",
      assets: "Загрузка встроенной среды WASM",
      estimate: "Проверка лимитов",
      camera: "Подбор фиксированной камеры",
      deck: "Сборка колоды обзора",
      assemble: "Запись HTML-файла",
      done: "Готово",
    },
    resultLine: (size: string, clips: number, payloads: number, textures: number) =>
      `${size} · клипов: ${clips} · полезных нагрузок: ${payloads} · текстур: ${textures} · живой Rust WASM`,
    download: "Скачать HTML",
    cancelled: "Экспорт отменён.",
    runtimeUnavailable: (detail: string) => `Среда плеера обзора недоступна: ${detail}`,
    snapshotUnavailable: (detail: string) => `Не удалось прочитать текущего персонажа: ${detail}`,
    localNote: "Собрано локально в этом браузере. Экспортированный файл не обращается к сети.",
  },
} as const;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function errorMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message) return reason.message;
  return String(reason);
}

function initialRows(clips: readonly DialogClip[]): ClipRow[] {
  return clips.map((clip) => ({
    id: clip.id,
    originalLabel: clip.name?.trim() || clip.id,
    durationMs: Math.max(0, Math.round(clip.duration_s * 1_000_000) / 1000),
    looping: Boolean(clip.looping),
    label: clip.name?.trim() || clip.id,
    holdMs: "0",
    selected: true,
  }));
}

export function ReviewPlayerExport(props: Props) {
  const [open, setOpen] = useState(false);
  const copy = COPY[useEditorLanguage()];
  return (
    <>
      <button
        className="videoLaunch"
        aria-label={copy.launch}
        aria-haspopup="dialog"
        title={!props.clips.length ? copy.noClips : undefined}
        onClick={() => {
          props.pause();
          setOpen(true);
        }}
      >
        <Play size={16} aria-hidden /> {copy.launch}
      </button>
      {open && (
        <ReviewDialog
          {...props}
          dismiss={() => setOpen(false)}
        />
      )}
    </>
  );
}

function ReviewDialog({
  session,
  images,
  filename,
  name,
  clips,
  currentClip,
  dismiss,
}: Props & { dismiss: () => void }) {
  const editorLanguage = useEditorLanguage();
  const copy = COPY[editorLanguage];
  const dialog = useRef<HTMLDialogElement>(null);
  const job = useRef<AbortController | null>(null);
  const preview = useRef<string | null>(null);
  const textureCacheRef = useRef<ReviewTextureCache | null>(null);
  if (!textureCacheRef.current) textureCacheRef.current = new WeakMap<File, Uint8Array>();
  const textureCache = textureCacheRef.current;

  const [prepared, setPrepared] = useState<ReviewPrepared>({ loading: true });
  const [title, setTitle] = useState(
    () =>
      name?.trim() ||
      filename.replace(/\.(ron|json)$/i, "") ||
      "Animation Review",
  );
  const [playerLanguage, setPlayerLanguage] = useState<"en" | "ru">(editorLanguage);
  const [background, setBackground] = useState("#f1eee6");
  const [preset, setPreset] = useState<"hd" | "fhd" | "custom">("hd");
  const [width, setWidth] = useState("1280");
  const [height, setHeight] = useState("960");
  const [fps, setFps] = useState("50");
  const [margin, setMargin] = useState("16");
  const [cameraScope, setCameraScope] = useState<"clip" | "project">("clip");
  const [cameraFit, setCameraFit] = useState<"artwork" | "document">("artwork");
  const [rows, setRows] = useState<ClipRow[]>(() => initialRows(clips));
  const [progress, setProgress] = useState<number | null>(null);
  const [phase, setPhase] = useState<keyof typeof copy.phases>("collect");
  const [progressBasis, setProgressBasis] = useState<ProgressBasis | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<ExportResult>();
  const busy = progress !== null;

  function revoke() {
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = null;
  }
  function stop() {
    job.current?.abort();
    job.current = null;
  }
  function reset() {
    stop();
    revoke();
    setProgress(null);
    setProgressBasis(null);
    setError("");
    setNotice("");
    setResult(undefined);
  }

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const unsubscribe = images.subscribe(() => {
      reset();
      setError(copy.snapshotUnavailable(copy.localNote));
    });
    return () => {
      unsubscribe();
      stop();
      revoke();
      modal.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images]);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    setPrepared({ loading: true });
    (async () => {
      let facts: EditorReviewFacts;
      try {
        facts = await collectEditorReviewFacts(session, images, {
          projectId: "p0",
          name,
          textureCache,
          signal: controller.signal,
        });
      } catch (reason) {
        if (!alive || controller.signal.aborted) return;
        setPrepared({
          loading: false,
          error: JSON.stringify({ kind: "snapshot", detail: errorMessage(reason) }),
        });
        return;
      }
      if (!alive) return;
      let assets: ReviewPlayerAssets;
      try {
        assets = await loadBrowserReviewAssets({ signal: controller.signal });
      } catch (reason) {
        if (!alive || controller.signal.aborted) return;
        setPrepared({
          facts,
          loading: false,
          error: JSON.stringify({ kind: "runtime", detail: errorMessage(reason) }),
        });
        return;
      }
      if (!alive) return;
      setPrepared({ facts, assets, loading: false });
      const fact = facts.projects[0];
      if (fact?.name) setTitle((current) => current || fact.name);
    })();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [session, images, name]);

  useEffect(() => {
    if (result) reset();
    // Field edits reset the finished result; reset is stable for this purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    rows,
    title,
    playerLanguage,
    background,
    preset,
    width,
    height,
    fps,
    margin,
    cameraScope,
    cameraFit,
  ]);

  let preparedError = "";
  if (prepared.error) {
    try {
      const parsed = JSON.parse(prepared.error) as { kind?: string; detail?: string };
      const detail = parsed.detail ?? prepared.error;
      preparedError =
        parsed.kind === "snapshot"
          ? copy.snapshotUnavailable(detail)
          : copy.runtimeUnavailable(detail);
    } catch {
      preparedError = prepared.error;
    }
  }

  const built = useMemo(() => {
    if (!prepared.facts) return { error: "", request: undefined as unknown };
    const selected = rows.filter((row) => row.selected);
    if (!selected.length) return { error: copy.noSelected, request: undefined };
    const widthValue = Number(width);
    const heightValue = Number(height);
    const fpsValue = Number(fps);
    const marginValue = Number(margin);
    const parsedRows = selected.map((row) => ({
      id: row.id,
      label: row.label.trim(),
      holdMs: row.holdMs.trim() === "" ? 0 : Number(row.holdMs),
      looping: row.looping,
    }));
    if (parsedRows.some((row) => !Number.isFinite(row.holdMs) || row.holdMs < 0)) {
      return { error: copy.invalidSettings, request: undefined };
    }
    if (
      !Number.isInteger(widthValue) ||
      !Number.isInteger(heightValue) ||
      !Number.isFinite(fpsValue) ||
      fpsValue <= 0 ||
      !Number.isFinite(marginValue) ||
      marginValue < 0
    ) {
      return { error: copy.invalidSettings, request: undefined };
    }
    const defaultClip = selected.some((row) => row.id === currentClip)
      ? currentClip
      : selected[0].id;
    const fact = prepared.facts.projects[0];
    const request = {
      mode: "interactive",
      title: title.trim() || fact.name || "Animation Review",
      language: playerLanguage,
      background,
      capture: {
        width: widthValue,
        height: heightValue,
        fps: fpsValue,
        camera: {
          scope: cameraScope,
          fit: cameraFit,
          paddingPx: marginValue,
        },
      },
      inputs: [
        {
          source: "current",
          baseRevision: fact.source.revision,
          id: fact.id,
          name: fact.name,
          clips: parsedRows.map((row) => ({
            id: row.id,
            ...(row.label ? { label: row.label } : {}),
            holdMs: row.holdMs,
            looping: row.looping,
          })),
        },
      ],
      player: {
        defaultClip,
        loopDefault: true,
      },
    };
    try {
      const evaluated = estimateEditorReview(prepared.facts, request, {
        assets: prepared.assets,
      });
      return {
        error: "",
        request,
        estimate: evaluated.estimate,
        selectedCount: selected.length,
      };
    } catch (reason) {
      return { error: errorMessage(reason), request: undefined };
    }
  }, [
    prepared.facts,
    prepared.assets,
    rows,
    title,
    playerLanguage,
    background,
    width,
    height,
    fps,
    margin,
    cameraScope,
    cameraFit,
    currentClip,
    copy,
  ]);

  const ready = Boolean(prepared.facts && prepared.assets && !prepared.loading);
  const estimate = "estimate" in built ? built.estimate : undefined;
  const fieldError = preparedError || built.error;
  const exportDisabled =
    !ready || busy || Boolean(built.error) || !built.request || !clips.length;
  const outputName =
    `${filename.replace(/\.(ron|json)$/i, "") || "character"}-review`
      .replace(/[^\p{L}\p{N}_.-]+/gu, "_")
      .slice(0, 100) + ".html";

  function updateRow(id: string, patch: Partial<ClipRow>) {
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }
  function moveRow(index: number, step: -1 | 1) {
    setRows((current) => {
      const target = index + step;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  async function run() {
    if (busy || result || !ready || !built.request) return;
    reset();
    const controller = new AbortController();
    job.current = controller;
    setProgress(0);
    setPhase("collect");
    try {
      const exported = await exportReviewPlayer(session, images, built.request, {
        signal: controller.signal,
        assets: prepared.assets,
        textureCache,
        progress: (fraction, update) => {
          if (job.current !== controller) return;
          setProgress(Math.max(0, Math.min(1, fraction)));
          setPhase(update.phase);
          if (
            typeof update.completedUnits === "number" &&
            typeof update.totalUnits === "number" &&
            typeof update.phaseCompleted === "number" &&
            typeof update.phaseTotal === "number" &&
            typeof update.phaseUnit === "string"
          ) {
            setProgressBasis({
              completedUnits: update.completedUnits,
              totalUnits: update.totalUnits,
              phaseCompleted: update.phaseCompleted,
              phaseTotal: update.phaseTotal,
              phaseUnit: update.phaseUnit,
            });
          }
        },
      });
      if (controller.signal.aborted || job.current !== controller) return;
      preview.current = URL.createObjectURL(exported.blob);
      setResult({
        url: preview.current,
        bytes: exported.byteLength,
        filename: outputName,
        clips: exported.summary.counts.clips,
        projects: exported.summary.counts.projects,
        payloads: exported.summary.counts.payloads,
        textures: exported.summary.counts.textures,
      });
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason));
    } finally {
      if (job.current === controller) {
        job.current = null;
        setProgress(null);
      }
    }
  }

  function cancel() {
    if (!job.current) return;
    stop();
    setProgress(null);
    setProgressBasis(null);
    setNotice(copy.cancelled);
  }

  function changePreset(value: "hd" | "fhd" | "custom") {
    setPreset(value);
    if (value === "hd") {
      setWidth("1280");
      setHeight("960");
    } else if (value === "fhd") {
      setWidth("1920");
      setHeight("1080");
    }
  }

  const selectedCount = rows.filter((row) => row.selected).length;
  const sizeText = estimate ? formatBytes(estimate.htmlEstimatedBytes) : "—";
  const displayPercent = progress === null ? 0 : Math.min(99, Math.floor(progress * 100));
  const progressUnitLabel = progressBasis
    ? ((copy.unitLabels as Record<string, string>)[progressBasis.phaseUnit] ?? progressBasis.phaseUnit)
    : "";

  return (
    <dialog
      className="videoDialog reviewDialog"
      ref={dialog}
      aria-labelledby="reviewTitle"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="videoHeading">
        <Play size={20} aria-hidden />{" "}
        <strong id="reviewTitle">{copy.title}</strong>
        <button aria-label={copy.closeDialog} onClick={dismiss}>
          <X size={18} />
        </button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <div className="videoBody reviewBody">
          <fieldset disabled={busy}>
            <p className="reviewIntro">{copy.intro}</p>
            <label>
              {copy.titleLabel}
              <input
                type="text"
                value={title}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <div className="videoPair">
              <label>
                {copy.languageLabel}
                <select
                  value={playerLanguage}
                  onChange={(event) =>
                    setPlayerLanguage(event.target.value as "en" | "ru")
                  }
                >
                  <option value="en">{copy.languageEn}</option>
                  <option value="ru">{copy.languageRu}</option>
                </select>
              </label>
              <label>
                {copy.backgroundLabel}
                <input
                  type="color"
                  value={background}
                  onChange={(event) => setBackground(event.target.value)}
                />
              </label>
            </div>
            <div className="videoPair">
              <label>
                {copy.presetLabel}
                <select
                  value={preset}
                  onChange={(event) =>
                    changePreset(event.target.value as "hd" | "fhd" | "custom")
                  }
                >
                  <option value="hd">{copy.presetHd}</option>
                  <option value="fhd">{copy.presetFhd}</option>
                  {preset === "custom" && (
                    <option value="custom">{copy.presetCustom}</option>
                  )}
                </select>
              </label>
              <label>
                {copy.fpsLabel}
                <input
                  type="number"
                  required
                  min={1}
                  max={1000}
                  step={1}
                  value={fps}
                  aria-describedby="reviewFpsHint"
                  onChange={(event) => setFps(event.target.value)}
                />
              </label>
            </div>
            <small id="reviewFpsHint">{copy.fpsHint}</small>
            <div className="reviewPairThree">
              <label>
                {copy.widthLabel}
                <input
                  type="number"
                  required
                  min={1}
                  max={2048}
                  step={1}
                  value={width}
                  onChange={(event) => {
                    setPreset("custom");
                    setWidth(event.target.value);
                  }}
                />
              </label>
              <label>
                {copy.heightLabel}
                <input
                  type="number"
                  required
                  min={1}
                  max={2048}
                  step={1}
                  value={height}
                  onChange={(event) => {
                    setPreset("custom");
                    setHeight(event.target.value);
                  }}
                />
              </label>
              <label>
                {copy.marginLabel}
                <input
                  type="number"
                  required
                  min={0}
                  max={4096}
                  step={1}
                  value={margin}
                  onChange={(event) => setMargin(event.target.value)}
                />
              </label>
            </div>
            <div className="videoPair">
              <label>
                {copy.scopeLabel}
                <select
                  value={cameraScope}
                  onChange={(event) =>
                    setCameraScope(event.target.value as "clip" | "project")
                  }
                >
                  <option value="clip">{copy.scopeClip}</option>
                  <option value="project">{copy.scopeProject}</option>
                </select>
              </label>
              <label>
                {copy.fitLabel}
                <select
                  value={cameraFit}
                  onChange={(event) =>
                    setCameraFit(event.target.value as "artwork" | "document")
                  }
                >
                  <option value="artwork">{copy.fitArtwork}</option>
                  <option value="document">{copy.fitDocument}</option>
                </select>
              </label>
            </div>
            <div className="reviewClips">
              <div className="reviewClipsHead">
                <strong>{copy.clipsLegend}</strong>
                <div>
                  <button
                    type="button"
                    onClick={() =>
                      setRows((current) =>
                        current.map((row) => ({ ...row, selected: true })),
                      )
                    }
                  >
                    {copy.selectAll}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setRows((current) =>
                        current.map((row) => ({ ...row, selected: false })),
                      )
                    }
                  >
                    {copy.selectNone}
                  </button>
                </div>
              </div>
              {!clips.length && <p role="alert">{copy.noClips}</p>}
              <ul className="reviewClipList">
                {rows.map((row, index) => (
                  <li key={row.id} className={row.selected ? "" : "isOff"}>
                    <input
                      type="checkbox"
                      checked={row.selected}
                      aria-label={copy.includeClip(row.originalLabel)}
                      onChange={(event) =>
                        updateRow(row.id, { selected: event.target.checked })
                      }
                    />
                    <div className="reviewClipName">
                      <input
                        type="text"
                        value={row.label}
                        maxLength={200}
                        aria-label={copy.clipLabel(row.originalLabel)}
                        onChange={(event) =>
                          updateRow(row.id, { label: event.target.value })
                        }
                      />
                      <small>
                        {copy.duration((row.durationMs / 1000).toFixed(2))}
                        {row.id === currentClip ? ` · ${copy.current}` : ""}
                      </small>
                    </div>
                    <label className="reviewHold">
                      <span>{copy.holdShort}</span>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={row.holdMs}
                        aria-label={copy.holdLabel(row.originalLabel)}
                        onChange={(event) =>
                          updateRow(row.id, { holdMs: event.target.value })
                        }
                      />
                    </label>
                    <div className="reviewOrder">
                      <button
                        type="button"
                        aria-label={copy.moveUp(row.originalLabel)}
                        disabled={index === 0}
                        onClick={() => moveRow(index, -1)}
                      >
                        <ArrowUp size={13} aria-hidden />
                      </button>
                      <button
                        type="button"
                        aria-label={copy.moveDown(row.originalLabel)}
                        disabled={index === rows.length - 1}
                        onClick={() => moveRow(index, 1)}
                      >
                        <ArrowDown size={13} aria-hidden />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </fieldset>
          <div className="videoOutput reviewOutput">
            <div className="reviewWarnings">
              <p className="reviewWarning" role="note">
                {copy.warningExtract}
              </p>
              <p className="reviewHint">{copy.warningRuntime}</p>
            </div>
            <div
              role="status"
              className="reviewStatus"
              data-review-progress-phase={busy ? phase : undefined}
              data-review-progress-completed={progressBasis?.completedUnits}
              data-review-progress-total={progressBasis?.totalUnits}
              data-review-basis-completed={progressBasis?.phaseCompleted}
              data-review-basis-total={progressBasis?.phaseTotal}
              data-review-basis-unit={progressBasis?.phaseUnit}
            >
              {busy ? (
                <>
                  <progress
                    aria-label={copy.progressLabel}
                    value={progress ?? 0}
                    max={1}
                  />{" "}
                  {displayPercent}% · {copy.phases[phase]}
                  {progressBasis && (
                    <>
                      {" · "}
                      <span className="reviewProgressBasis">
                        {copy.progressBasis(
                          progressBasis.completedUnits,
                          progressBasis.totalUnits,
                          progressBasis.phaseCompleted,
                          progressBasis.phaseTotal,
                          progressUnitLabel,
                        )}
                      </span>
                    </>
                  )}
                </>
              ) : result ? (
                <b>
                  {copy.resultLine(
                    formatBytes(result.bytes),
                    result.clips,
                    result.payloads,
                    result.textures,
                  )}
                </b>
              ) : prepared.loading ? (
                copy.preparingStatus
              ) : (
                <>
                  {copy.estimate(
                    selectedCount,
                    rows.length,
                    sizeText,
                  )}
                  {notice && (
                    <>
                      <br />
                      <span>{notice}</span>
                    </>
                  )}
                </>
              )}
            </div>
            {busy && <small className="reviewBasisHint">{copy.progressBasisHint}</small>}
            {prepared.loading && <small>{copy.preparing}</small>}
            <small>{copy.localNote}</small>
          </div>
        </div>
        {fieldError && <p role="alert">{fieldError}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="videoActions">
          {busy ? (
            <button key="cancel" type="button" onClick={cancel}>
              {copy.cancelExport}
            </button>
          ) : (
            <>
              <button type="button" onClick={dismiss}>
                {copy.close}
              </button>
              {result ? (
                <a download={result.filename} href={result.url}>
                  <Download size={15} aria-hidden /> {copy.download}
                </a>
              ) : (
                <button type="submit" disabled={exportDisabled}>
                  {copy.exportButton}
                </button>
              )}
            </>
          )}
        </div>
      </form>
    </dialog>
  );
}
