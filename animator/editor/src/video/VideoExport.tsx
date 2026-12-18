import { useLayoutEffect, useRef, useState } from "react";
import { Download, Film, X } from "lucide-react";
import type { Project } from "../ProjectFiles";
import type { ImageAssets } from "../imageAssets";
import type { GifTimeline } from "./codec/gif";
import type { WebpTimeline } from "./codec/webp";
import type { PreviewPose, VideoOptions } from "./exportVideo";
import type { SheetInfo } from "./sheet/exportSheet";
import { MAX_PADDING, MAX_CELL, MIN_CELL, type SheetOptions } from "./sheet/plan";
import {
  DEFAULT_EXPORT_SETTINGS,
  MAX_PROFILE_NAME,
  defaultSheetDefaults,
  deleteExportProfile,
  saveExportProfile,
  selectExportProfile,
  useExportProfiles,
  type ExportFormat,
  type ExportProfileSettings,
} from "./profiles";
import "./video.css";

type Props = {
  project: Project;
  images: ImageAssets;
  clips: readonly { id: string; duration_s: number }[];
  clipLabels: string[];
  clip?: string;
  previewPose?: PreviewPose;
  skins: readonly { id: string }[];
  skinLabels: string[];
  skin: string;
  pause: () => void;
};

const presets: Record<VideoOptions["preset"], string> = {
  compact: "Compact · 360 × 360 · 24 fps",
  standard: "Standard · 512 × 512 · 30 fps",
  high: "High · 720 × 720 · 60 fps",
};
/** One label per profile format, so a new format cannot ship unlabelled. */
const formats: Record<ExportFormat, string> = {
  mp4: "MP4",
  webm: "WebM",
  gif: "GIF",
  webp: "WebP",
  png: "PNG sequence",
  sheet: "Sprite sheet",
};
const isStatic = (format: ExportFormat) => format === "png" || format === "sheet";
const maxBytes = 64 * 1024 * 1024;

/** Dialog field text for a profile's KB limit; blank means the ceiling. */
function limitField(value: number | null): string {
  return value === null ? "" : String(value);
}

export function VideoExport(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="videoLaunch"
        aria-label="Export Video"
        aria-haspopup="dialog"
        onClick={() => {
          props.pause();
          setOpen(true);
        }}
      >
        <Film size={16} aria-hidden /> Export Video
      </button>
      {open && <VideoDialog {...props} dismiss={() => setOpen(false)} />}
    </>
  );
}

// The parent keys this dialog by revision and remounts the workspace on open.
function VideoDialog({
  project: { session, filename },
  images,
  clips,
  clipLabels,
  clip: current,
  previewPose,
  skins,
  skinLabels,
  skin: active,
  dismiss,
}: Props & { dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const job = useRef<AbortController | null>(null);
  const [clip, setClip] = useState(current ?? "");
  const [skin, setSkin] = useState(active);
  const [usePreview, setUsePreview] = useState(true);
  const matchingPreview = previewPose?.clip === clip ? previewPose : undefined;
  const [format, setFormat] = useState<ExportFormat>(DEFAULT_EXPORT_SETTINGS.format);
  const [preset, setPreset] = useState<VideoOptions["preset"]>(
    DEFAULT_EXPORT_SETTINGS.preset,
  );
  const [cellWidth, setCellWidth] = useState(
    String(DEFAULT_EXPORT_SETTINGS.sheet.cellWidth),
  );
  const [cellHeight, setCellHeight] = useState(
    String(DEFAULT_EXPORT_SETTINGS.sheet.cellHeight),
  );
  const [padding, setPadding] = useState(
    String(DEFAULT_EXPORT_SETTINGS.sheet.padding),
  );
  const [columns, setColumns] = useState("");
  const [color, setColor] = useState(DEFAULT_EXPORT_SETTINGS.background);
  const [alpha, setAlpha] = useState(DEFAULT_EXPORT_SETTINGS.alpha);
  const transparent = alpha && format !== "mp4";
  const [repeats, setRepeats] = useState(String(DEFAULT_EXPORT_SETTINGS.repeats));
  const [limit, setLimit] = useState(limitField(DEFAULT_EXPORT_SETTINGS.limitKb));
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    url: string;
    bytes: number;
    gif?: GifTimeline;
    webp?: WebpTimeline;
    png?: { frames: number };
    sheet?: SheetInfo;
  }>();
  const url = useRef<string | null>(null);
  const busy = progress !== null;
  const { profiles, selected } = useExportProfiles();
  const [nameDraft, setNameDraft] = useState("");
  const [profileNotice, setProfileNotice] = useState("");

  function revoke() {
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
  }
  function stop() {
    job.current?.abort();
    job.current = null;
  }
  function reset() {
    stop();
    revoke();
    setProgress(null);
    setError("");
    setResult(undefined);
  }
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const unsubscribe = images.subscribe(() => {
      reset();
      setError(
        "Project images changed. Export again to use the latest artwork.",
      );
    });
    return () => {
      unsubscribe();
      stop();
      revoke();
      modal.close();
    };
  }, [images]);

  const bytes = limit === "" ? undefined : Math.round(Number(limit) * 1000);
  const base = filename.replace(/\.(ron|json)$/i, "");
  const name = `${base}-${clip || "reel"}`
    .replace(/[^\p{L}\p{N}_.-]+/gu, "_")
    .slice(0, 100);
  const seconds =
    clips.reduce(
      (sum, item) => (!clip || item.id === clip ? sum + item.duration_s : sum),
      0,
    ) * Number(repeats);
  // An empty column field means the near-square auto grid.
  const sheetColumns = columns.trim() === "" ? null : Number(columns);

  /** Current dialog fields as a profile; the clip and skin stay out. */
  function settingsFromFields(): ExportProfileSettings {
    return {
      format,
      preset,
      background: color,
      alpha,
      repeats: Number(repeats),
      limitKb: limit.trim() === "" ? null : Number(limit),
      sheet: {
        cellWidth: Number(cellWidth),
        cellHeight: Number(cellHeight),
        padding: Number(padding),
        columns: sheetColumns,
      },
    };
  }

  function applySettings(settings: ExportProfileSettings) {
    setFormat(settings.format);
    setPreset(settings.preset);
    setColor(settings.background);
    setAlpha(settings.alpha);
    setRepeats(String(settings.repeats));
    setLimit(limitField(settings.limitKb));
    setCellWidth(String(settings.sheet.cellWidth));
    setCellHeight(String(settings.sheet.cellHeight));
    setPadding(String(settings.sheet.padding));
    setColumns(
      settings.sheet.columns === null ? "" : String(settings.sheet.columns),
    );
    setProfileNotice("");
    reset();
  }

  function selectProfile(name: string) {
    if (name === "") {
      selectExportProfile(null);
      setNameDraft("");
      applySettings(DEFAULT_EXPORT_SETTINGS);
      return;
    }
    const profile = profiles.find((entry) => entry.name === name);
    if (!profile) return;
    selectExportProfile(profile.name);
    setNameDraft(profile.name);
    applySettings(profile);
  }

  function saveProfile() {
    const saved = saveExportProfile(nameDraft, settingsFromFields());
    if (!saved) return;
    setNameDraft(saved.name);
    setProfileNotice(`Saved “${saved.name}” in this browser.`);
  }

  function deleteProfile() {
    if (!selected) return;
    deleteExportProfile(selected);
    setProfileNotice(`Deleted “${selected}”.`);
  }

  /**
   * The PNG archive: the capture path when WebGPU is selected, else PixiJS.
   *
   * A capture that cannot run (no package, no adapter, a lost device) is not a
   * user error, so it falls back to the stage adapter exactly like the stage
   * does. The settings and the entry names are shared by both paths.
   */
  async function pngWithCapture(
    settings: VideoOptions,
    signal: AbortSignal,
    progress: (fraction: number) => void,
  ) {
    const { captureSelected, captureUnavailable, exportCapturePngZip } = await import(
      "../capture/export"
    );
    if (captureSelected()) {
      try {
        return await exportCapturePngZip(session, images, settings, signal, progress);
      } catch (reason) {
        if (signal.aborted || !captureUnavailable(reason)) throw reason;
      }
    }
    const { exportVideo } = await import("./exportVideo");
    return exportVideo(session, images, settings, signal, progress, undefined);
  }

  /** The sprite sheet: the capture path when WebGPU is selected, else PixiJS. */
  async function sheetWithCapture(
    options: SheetOptions,
    signal: AbortSignal,
    progress: (fraction: number) => void,
    preview?: PreviewPose,
  ) {
    const { captureSelected, captureUnavailable, exportCaptureSheet } = await import(
      "../capture/export"
    );
    if (captureSelected() && !preview) {
      try {
        return await exportCaptureSheet(session, images, options, signal, progress);
      } catch (reason) {
        if (signal.aborted || !captureUnavailable(reason)) throw reason;
      }
    }
    const { exportSpriteSheet } = await import("./sheet/exportSheet");
    return exportSpriteSheet(session, images, options, signal, progress, preview);
  }

  async function render() {
    if (job.current || result || !clips.length) return;
    reset();
    const controller = new AbortController();
    const { signal } = controller;
    job.current = controller;
    setProgress(0);
    const report = (fraction: number) => {
      if (job.current === controller)
        setProgress(Math.max(0, Math.min(1, fraction)));
    };
    // The editor-only Preview pose (mix layers, angle preset, mirroring) has no
    // capture-plan equivalent yet, so a selected capture stays off while it is
    // in play and the stage adapter keeps its existing pixels.
    const preview = usePreview ? matchingPreview : undefined;
    try {
      if (format === "sheet") {
        const blob = await sheetWithCapture(
          {
            clip: clip || null,
            skin: skin || null,
            preset,
            repeats: Number(repeats),
            background: transparent ? "transparent" : color,
            cellWidth: Number(cellWidth),
            cellHeight: Number(cellHeight),
            padding: Number(padding),
            columns: sheetColumns,
          },
          signal,
          report,
          preview,
        );
        if (signal.aborted) return;
        if (!blob.size || blob.size > maxBytes) {
          throw Error(
            "No file fits this limit. Raise the limit or shorten the animation.",
          );
        }
        url.current = URL.createObjectURL(blob);
        setResult({ url: url.current, bytes: blob.size, sheet: blob.sheet });
        return;
      }
      const { exportSelectedVideo } = await import("./capture/select");
      if (signal.aborted) return;
      const settings: VideoOptions = {
        clip: clip || null,
        skin: skin || null,
        format,
        preset,
        stem: name,
        repeats: Number(repeats),
        background: transparent ? "transparent" : color,
        maxBytes: isStatic(format) ? undefined : bytes,
      };
      // PNG sequences keep their offscreen worker unless a Preview pose is in
      // play; every video format goes through the shared export selector, which
      // prefers the clean capture path and falls back to the PixiJS stage.
      const blob =
        format === "png" && !preview
          ? await pngWithCapture(settings, signal, report)
          : await exportSelectedVideo({
              session,
              images,
              options: settings,
              signal,
              progress: report,
              previewPose: preview,
            });
      if (signal.aborted) return;
      const cap = isStatic(format) ? maxBytes : (bytes ?? maxBytes);
      if (!blob.size || blob.size > cap) {
        throw Error(
          "No file fits this limit. Raise the limit or shorten the animation.",
        );
      }
      url.current = URL.createObjectURL(blob);
      setResult({
        url: url.current,
        bytes: blob.size,
        gif: blob.gif,
        webp: blob.webp,
        png: blob.png,
      });
    } catch (reason) {
      if (!signal.aborted)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (job.current === controller) {
        job.current = null;
        setProgress(null);
      }
    }
  }

  return (
    <dialog
      className="videoDialog"
      ref={dialog}
      aria-labelledby="videoTitle"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="videoHeading">
        <Film size={20} aria-hidden />{" "}
        <strong id="videoTitle">Export Video</strong>
        <button aria-label="Close video export" onClick={dismiss}>
          <X size={18} />
        </button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void render();
        }}
      >
        <div className="videoBody">
          <fieldset disabled={busy} onChange={reset}>
            <div className="videoProfiles">
              <label>
                Export profile
                <select
                  value={selected ?? ""}
                  onChange={(event) => selectProfile(event.target.value)}
                >
                  <option value="">Defaults</option>
                  {profiles.map((profile) => (
                    <option key={profile.name} value={profile.name}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Profile name
                <input
                  type="text"
                  value={nameDraft}
                  maxLength={MAX_PROFILE_NAME}
                  placeholder="New profile"
                  onChange={(event) => setNameDraft(event.target.value)}
                />
              </label>
              <div className="videoProfileActions">
                <button
                  type="button"
                  disabled={nameDraft.trim() === ""}
                  onClick={saveProfile}
                >
                  Save profile
                </button>
                {selected && (
                  <button type="button" onClick={deleteProfile}>
                    Delete profile
                  </button>
                )}
              </div>
              <small>
                {profileNotice ||
                  "Saved in this browser only. A profile never stores a clip or skin."}
              </small>
            </div>
            <label>
              Clip
              <select
                value={clip}
                onChange={(event) => setClip(event.target.value)}
              >
                <option value="">All clips · one reel</option>
                {clips.map(({ id }, i) => (
                  <option key={id} value={id}>
                    {clipLabels[i]}
                    {id === current ? " (current)" : ""}
                  </option>
                ))}
              </select>
            </label>
            {matchingPreview && (
              <div className="videoBackground">
                <label>
                  <input
                    type="checkbox"
                    checked={usePreview}
                    onChange={(event) => setUsePreview(event.target.checked)}
                  />
                  Use Preview
                </label>
              </div>
            )}
            <div className="videoPair">
              <label>
                Skin
                <select
                  value={skin}
                  onChange={(event) => setSkin(event.target.value)}
                >
                  {skins.map(({ id }, i) => (
                    <option key={id} value={id}>
                      {skinLabels[i]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Repeats per clip
                <input
                  type="number"
                  required
                  min={1}
                  max={10}
                  step={1}
                  value={repeats}
                  onChange={(event) => setRepeats(event.target.value)}
                />
              </label>
            </div>
            <div className="videoFormats" role="radiogroup" aria-label="Format">
              {Object.entries(formats).map(([id, label]) => (
                <label key={id}>
                  <input
                    type="radio"
                    name="format"
                    value={id}
                    checked={format === id}
                    onChange={() => {
                      const next = id as ExportFormat;
                      setFormat(next);
                      // Static PNG products start with the alpha channel kept.
                      if (isStatic(next)) setAlpha(true);
                      if (next === "sheet") {
                        const cells = defaultSheetDefaults(preset);
                        setCellWidth(String(cells.cellWidth));
                        setCellHeight(String(cells.cellHeight));
                      }
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
            <label>
              Preset
              <select
                value={preset}
                onChange={(event) => {
                  const next = event.target.value as VideoOptions["preset"];
                  setPreset(next);
                  setLimit(next === "compact" ? "300" : "");
                  if (format === "sheet") {
                    const cells = defaultSheetDefaults(next);
                    setCellWidth(String(cells.cellWidth));
                    setCellHeight(String(cells.cellHeight));
                  }
                }}
              >
                {Object.entries(presets).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {format === "sheet" && (
              <>
                <div className="videoPair">
                  <label>
                    Cell width (px)
                    <input
                      type="number"
                      required
                      min={MIN_CELL}
                      max={MAX_CELL}
                      step={1}
                      value={cellWidth}
                      onChange={(event) => setCellWidth(event.target.value)}
                    />
                  </label>
                  <label>
                    Cell height (px)
                    <input
                      type="number"
                      required
                      min={MIN_CELL}
                      max={MAX_CELL}
                      step={1}
                      value={cellHeight}
                      onChange={(event) => setCellHeight(event.target.value)}
                    />
                  </label>
                </div>
                <div className="videoPair">
                  <label>
                    Padding (px)
                    <input
                      type="number"
                      required
                      min={0}
                      max={MAX_PADDING}
                      step={1}
                      value={padding}
                      onChange={(event) => setPadding(event.target.value)}
                    />
                  </label>
                  <label>
                    Columns
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={columns}
                      placeholder="Auto grid"
                      onChange={(event) => setColumns(event.target.value)}
                    />
                  </label>
                </div>
              </>
            )}
            {format === "png" ? (
              <small id="limitHint">
                PNG frames are lossless and stored at the preset size. The ZIP is
                not size-limited but must stay under the 64 MiB ceiling.
              </small>
            ) : format === "sheet" ? (
              <small id="limitHint">
                One lossless PNG: frames run left to right, then down, at the cell
                size and preset fps. Padding surrounds every cell and the sheet;
                unused cells of a partial last row stay empty. No atlas metadata.
                The sheet is not size-limited but must stay under the 64 MiB ceiling.
              </small>
            ) : (
              <>
                <label>
                  File limit (KB)
                  <input
                    type="number"
                    min="0.001"
                    max={maxBytes / 1000}
                    step="0.001"
                    value={limit}
                    placeholder="Optional"
                    aria-describedby="limitHint"
                    onChange={(event) => setLimit(event.target.value)}
                  />
                </label>
                <small id="limitHint">
                  1 KB = 1,000 bytes. Leave blank for the 64 MiB ceiling.
                  {format === "gif" && limit !== "" && (
                    <>
                      <br />
                      To fit the limit, GIF may use fewer colours and a lower frame
                      rate without changing the duration.
                    </>
                  )}
                </small>
              </>
            )}
            <div className="videoBackground">
              <label>
                Background{" "}
                <input
                  type="color"
                  value={color}
                  disabled={transparent}
                  onChange={(event) => setColor(event.target.value)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={transparent}
                  disabled={format === "mp4"}
                  onChange={(event) => setAlpha(event.target.checked)}
                />{" "}
                Transparent
              </label>
            </div>
            {format === "mp4" && (
              <small>For transparency, choose WebM, GIF, WebP or PNG sequence.</small>
            )}
          </fieldset>
          <div className="videoOutput">
            <div
              className="videoPreview"
              style={{ background: transparent ? undefined : color }}
            >
              {result ? (
                error ? (
                  <span>Preview unavailable</span>
                ) : format === "png" ? (
                  <span>{result.png?.frames ?? 0} PNG frames in a ZIP</span>
                ) : format === "sheet" ? (
                  <span>
                    {result.sheet?.width ?? 0}×{result.sheet?.height ?? 0} sprite sheet
                  </span>
                ) : format === "gif" || format === "webp" ? (
                  <img
                    src={result.url}
                    alt={format === "gif" ? "Exported GIF preview" : "Exported WebP preview"}
                  />
                ) : (
                  <video
                    src={result.url}
                    controls
                    muted
                    playsInline
                    loop
                    aria-label="Exported video preview"
                    onError={() => {
                      if (url.current === result.url) {
                        setError(
                          "This video could not be decoded. Try another format or download it to check in another player.",
                        );
                      }
                    }}
                  />
                )
              ) : (
                <span>{busy ? "Rendering…" : "Preview after export"}</span>
              )}
            </div>
            <div role="status">
              {busy ? (
                <>
                  <progress
                    aria-label="Export progress"
                    value={progress}
                    max={1}
                  />{" "}
                  {Math.floor(progress * 100)}%
                </>
              ) : result ? (
                <b>
                  {(result.bytes / 1000).toFixed(3)} KB ·{" "}
                  {result.bytes.toLocaleString()} bytes
                  {result.png && (
                    <>
                      <br />
                      PNG sequence: {result.png.frames}{" "}
                      {result.png.frames === 1 ? "frame" : "frames"} in a ZIP
                    </>
                  )}
                  {result.gif && (
                    <>
                      <br />
                      Actual GIF: {result.gif.size}×{result.gif.size} ·{" "}
                      {result.gif.frames} {result.gif.frames === 1 ? "frame" : "frames"} ·{" "}
                      {((result.gif.frames * 100) / result.gif.centiseconds).toFixed(2)} fps avg
                    </>
                  )}
                  {result.webp && (
                    <>
                      <br />
                      Actual WebP: {result.webp.size}×{result.webp.size} ·{" "}
                      {result.webp.frames} {result.webp.frames === 1 ? "frame" : "frames"} ·{" "}
                      {(result.webp.milliseconds / 1000).toFixed(2)} s
                    </>
                  )}
                  {result.sheet && (
                    <>
                      <br />
                      Sprite sheet: {result.sheet.width}×{result.sheet.height} px ·{" "}
                      {result.sheet.frames}{" "}
                      {result.sheet.frames === 1 ? "frame" : "frames"} ·{" "}
                      {result.sheet.columns}×{result.sheet.rows}{" "}
                      {result.sheet.rows === 1 ? "cell" : "cells"} of{" "}
                      {result.sheet.cellWidth}×{result.sheet.cellHeight} ·{" "}
                      {result.sheet.padding} px padding
                    </>
                  )}
                </b>
              ) : (
                `${clip ? "1 clip" : `${clips.length} clips in project order`} · ${seconds.toFixed(2)} s`
              )}
            </div>
            <small>Rendered locally. No editor overlays or uploads.</small>
          </div>
        </div>
        {!clips.length && <p role="alert">Create a clip before exporting.</p>}
        {error && <p role="alert">{error}</p>}
        <div className="videoActions">
          {busy ? (
            <button key="cancel" type="button" onClick={reset}>
              Cancel export
            </button>
          ) : (
            <>
              <button type="button" onClick={dismiss}>
                Close
              </button>
              {result ? (
                <a
                  download={
                    format === "png"
                      ? `${name}.zip`
                      : format === "sheet"
                        ? `${name}-sheet.png`
                        : `${name}.${format}`
                  }
                  href={result.url}
                >
                  <Download size={15} /> Download {formats[format]}
                </a>
              ) : (
                <button type="submit" disabled={!clips.length}>
                  Export {formats[format]}
                </button>
              )}
            </>
          )}
        </div>
      </form>
    </dialog>
  );
}
