import { useLayoutEffect, useRef, useState } from "react";
import { Download, Film, X } from "lucide-react";
import type { Project } from "../ProjectFiles";
import type { ImageAssets } from "../imageAssets";
import type { GifTimeline } from "./codec/gif";
import type { WebpTimeline } from "./codec/webp";
import type { PreviewPose, VideoOptions } from "./exportVideo";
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

const presets = {
  compact: "Compact · 360 × 360 · 24 fps",
  standard: "Standard · 512 × 512 · 30 fps",
  high: "High · 720 × 720 · 60 fps",
};
const formats = { mp4: "MP4", webm: "WebM", gif: "GIF", webp: "WebP", png: "PNG sequence" };
const maxBytes = 64 * 1024 * 1024;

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
  const [format, setFormat] = useState<VideoOptions["format"]>("mp4");
  const [preset, setPreset] = useState<VideoOptions["preset"]>("compact");
  const [color, setColor] = useState("#20242c");
  const [alpha, setAlpha] = useState(false);
  const transparent = alpha && format !== "mp4";
  const [repeats, setRepeats] = useState("1");
  const [limit, setLimit] = useState("300");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{
    url: string;
    bytes: number;
    gif?: GifTimeline;
    webp?: WebpTimeline;
    png?: { frames: number };
  }>();
  const url = useRef<string | null>(null);
  const busy = progress !== null;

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

  async function render() {
    if (job.current || result || !clips.length) return;
    reset();
    const controller = new AbortController();
    const { signal } = controller;
    job.current = controller;
    setProgress(0);
    try {
      const { exportVideo } = await import("./exportVideo");
      if (signal.aborted) return;
      const blob = await exportVideo(
        session,
        images,
        {
          clip: clip || null,
          skin: skin || null,
          format,
          preset,
          stem: name,
          repeats: Number(repeats),
          background: transparent ? "transparent" : color,
          maxBytes: format === "png" ? undefined : bytes,
        },
        signal,
        (fraction) => {
          if (job.current === controller)
            setProgress(Math.max(0, Math.min(1, fraction)));
        },
        usePreview ? matchingPreview : undefined,
      );
      if (signal.aborted) return;
      const cap = format === "png" ? maxBytes : (bytes ?? maxBytes);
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
                      const next = id as VideoOptions["format"];
                      setFormat(next);
                      // A PNG sequence keeps RGBA unless the caller opts out.
                      if (next === "png") setAlpha(true);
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
                }}
              >
                {Object.entries(presets).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {format === "png" ? (
              <small id="limitHint">
                PNG frames are lossless and stored at the preset size. The ZIP is
                not size-limited but must stay under the 64 MiB ceiling.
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
                  download={format === "png" ? `${name}.zip` : `${name}.${format}`}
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
