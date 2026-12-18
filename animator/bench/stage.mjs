//! Backend and GPU-timing reports for the stage the browser probe measures.
//!
//! The Chromium probes used to assume the PixiJS stage: a `.stage canvas` with a
//! WebGL2 context and `EXT_disjoint_timer_query_webgl2`. The studio now
//! presents only through the Rust renderer, on WebGPU or its WebGL2 fallback, and
//! that stage exposes neither a second context nor timestamp queries. Asking a
//! presented canvas for another context would create one (or, worse, report a
//! false negative on a canvas that already owns a WebGPU context), and timing a
//! query on a context the stage owns would mutate its state mid-playback.
//!
//! So the probe reads only what the stage publishes: the container's
//! `data-renderer-backend`, the paint and draw receipts, the canvas backing
//! store and the status line. Anything the DOM cannot answer stays explicitly
//! unavailable rather than being inferred. These helpers hold the mapping and
//! the text so the probe and its tests share one definition.

/** GPU timings the probe reports when no query is asked for or resolved. */
export const GPU_TIMING_REASON =
  "the Rust stage exposes no GPU timestamp query and the probe creates and mutates no canvas context";

/** Every stage a probe can request, in the editor's own terms. */
export const STAGE_RENDERERS = {
  /** Whatever the studio chooses by itself: the Rust stage, on WebGPU or its WebGL2 fallback. */
  auto: { label: "default renderer", query: null, shadow_webgpu: false, expects: null },
  webgpu: { label: "Rust WebGPU", query: "webgpu", shadow_webgpu: false, expects: "webgpu" },
  /** The Rust renderer on a page without `navigator.gpu`, so the fallback runs. */
  webgl2: { label: "Rust WebGL2", query: "webgpu", shadow_webgpu: true, expects: "webgl2" },
};

/** One requested renderer, normalized. */
export function stageRequest(name = "auto") {
  const entry = STAGE_RENDERERS[name];
  if (!entry) {
    throw new Error(
      `unknown renderer ${JSON.stringify(name)}; expected one of ${Object.keys(STAGE_RENDERERS).join(", ")}`,
    );
  }
  return { name, ...entry };
}

/** The preview URL for one request: an explicit `?renderer=` wins in the page. */
export function stageUrl(previewUrl, name = "auto") {
  const request = stageRequest(name);
  if (!request.query) return previewUrl;
  const url = new URL(previewUrl);
  url.searchParams.set("renderer", request.query);
  return url.toString();
}

/** Parse one dataset counter, keeping a missing receipt missing. */
function counter(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * The adapter the status line ends with, when it prints one.
 *
 * The Rust status line reads `<backend> stage · <adapter or format>`, and a
 * recovered generation inserts one extra sentence before the identity. A renderer
 * that reports no adapter name prints its surface format there, which is why the
 * record calls it `adapter_or_format` rather than guessing which one it is. The
 * localized backend words are filtered by shape rather than by language, so a
 * missing or unexpected line yields `null` instead of a guessed string.
 */
export function adapterFromStatus(text) {
  if (typeof text !== "string") return null;
  const segments = text
    .split("·")
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length < 2) return null;
  const identity = segments.slice(1).find((segment) => !/stage$/.test(segment) && !/recovered/i.test(segment));
  return identity ?? null;
}

/** The explicit GPU-timing record: no query is asked for and none is invented. */
export function gpuTimingReport() {
  return {
    available: false,
    reason: GPU_TIMING_REASON,
    extension_advertised: null,
    queries_resolved: 0,
    positive_ms: 0,
    median_ms: null,
  };
}

/** A stage record from DOM facts, with the backend that actually published itself. */
export function stageReport({ requested = "auto", host = null, canvas = null, status = null, webgpu = false } = {}) {
  const backend = host?.backend ?? status?.backend ?? null;
  return {
    requested,
    backend,
    // Only the stage that presented publishes an identity. A page without the
    // Rust stage reports `null` here rather than naming a renderer that no
    // longer exists, so a missing stage stays visible in the record.
    backend_source: host?.backend ? "stage-container" : status?.backend ? "status-line" : "no-rust-stage",
    backend_expected: stageRequest(requested).expects,
    backend_matches:
      stageRequest(requested).expects === null ? null : backend === stageRequest(requested).expects,
    canvas: Boolean(canvas),
    width: canvas?.width ?? null,
    height: canvas?.height ?? null,
    adapter_or_format: adapterFromStatus(status?.text ?? null),
    status: status?.text ?? null,
    webgpu_available: Boolean(webgpu),
    stage: {
      present: Boolean(host),
      backend: host?.backend ?? null,
      generation: counter(host?.generation),
      paints: counter(host?.paints),
      draws: counter(host?.draws),
      meshes: counter(host?.meshes),
      frame_time_s: counter(host?.frame_time_s),
      // Textured batches presented on the white texel because the document
      // named artwork the stage never received: the placeholder silhouette is
      // a receipt, not an error the probe should hide.
      missing_textures: counter(host?.missing_textures),
    },
    gpu_timing: gpuTimingReport(),
  };
}

/** Fate of a painter between two receipts; `null` when either is missing. */
export function paintDelta(before, after) {
  const from =
    before === null || before === undefined || before === "" ? NaN : Number(before);
  const to =
    after === null || after === undefined || after === "" ? NaN : Number(after);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  return to - from;
}

/** One readable line describing the stage and its GPU-timing availability. */
export function formatStageLine(report) {
  const size = report.width && report.height ? `, canvas ${report.width}x${report.height}` : "";
  const adapter = report.adapter_or_format ? `, adapter or format ${report.adapter_or_format}` : "";
  const backend = report.backend ? `${report.backend} (requested ${report.requested})` : `no published backend (requested ${report.requested})`;
  return `stage ${backend}${size}${adapter}; GPU timing ${report.gpu_timing.available ? "reported" : `unavailable: ${report.gpu_timing.reason}`}`;
}
