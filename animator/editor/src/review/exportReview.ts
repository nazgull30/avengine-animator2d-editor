// Browser export adapter for the live Rust WASM Review Player.
//
// The editor is a single-project adapter: it collects the current character's
// revision, clips and bound textures without touching editor state, lets the
// shared camera provider freeze one fixed camera per clip or project, and then
// feeds the shared builder (`normalizeReviewRequest` -> `estimateReview` ->
// `buildReviewDeck` -> `assembleReviewHtml`) exactly like the standalone MCP
// adapter. The result is one self-contained HTML file whose player renders the
// embedded Rust WASM runtime live; there is no GIF mode or prerecorded frames.

import { normalizeReviewRequest, estimateReview } from "../../../review/builder/collect.mjs";
import { buildReviewDeck } from "../../../review/builder/manifest.mjs";
import { assembleReviewHtml } from "../../../review/builder/assemble-html.mjs";
import { reviewError } from "../../../review/core/errors.mjs";
import { DEFAULT_REVIEW_LIMITS } from "../../../review/core/limits.mjs";
import { loadBrowserReviewAssets, type ReviewPlayerAssets } from "./browserAssets";
import { createCameraProgressPacer } from "./progressPacing";
import {
  editorReviewCameras,
  type EditorReviewPlan,
  type ReviewCamera,
  type ReviewResolvedProject,
} from "./camera";
import {
  collectEditorReviewFacts,
  type EditorReviewFacts,
  type ReviewTextureCache,
} from "./source";
import type { ImageAssets } from "../imageAssets";
import type { AnimatorSession } from "../session";


type NormalizeReviewRequest = (
  request: unknown,
  limits?: ReviewLimits,
) => Record<string, any>;
type EstimateReview = (
  plan: Record<string, any>,
  facts: unknown,
  options: { limits: ReviewLimits; runtimeBytes: number },
) => {
  estimatedBytes: number;
  htmlEstimatedBytes: number;
  warnings: ReviewExportWarning[];
  resolvedProjects: ReviewResolvedProject[];
};
type BuildReviewDeck = (input: {
  plan: Record<string, any>;
  projects: readonly unknown[];
  runtime: unknown;
  warnings: readonly ReviewExportWarning[];
  limits: ReviewLimits;
}) => {
  deck: ReviewPlayerDeck;
  payloads: readonly unknown[];
  summary: ReviewExportSummary;
};
type AssembleReviewHtml = (input: {
  deck: ReviewPlayerDeck;
  payloads: readonly unknown[];
  assets: ReviewPlayerAssets;
  limits: ReviewLimits;
}) => {
  html: string;
  bytes: Uint8Array;
  byteLength: number;
  sha256: string;
};

const normalizeRequest = normalizeReviewRequest as unknown as NormalizeReviewRequest;
const estimateWithPlan = estimateReview as unknown as EstimateReview;
const buildDeck = buildReviewDeck as unknown as BuildReviewDeck;
const assembleHtml = assembleReviewHtml as unknown as AssembleReviewHtml;

export type ReviewExportPhase =
  | "collect"
  | "assets"
  | "estimate"
  | "camera"
  | "deck"
  | "assemble"
  | "done";

export type ReviewExportProgress = {
  readonly phase: ReviewExportPhase;
  readonly fraction: number;
  readonly projectIndex?: number;
  readonly projectCount?: number;
  readonly clipIndex?: number;
  readonly clipCount?: number;
  readonly frameIndex?: number;
  readonly frameCount?: number;
};

export type ReviewExportWarning = {
  readonly code: string;
  readonly message: string;
  readonly projectId?: string;
  readonly clipId?: string;
};

export type ReviewLimits = {
  readonly maxProjects: number;
  readonly maxTotalClips: number;
  readonly maxSide: number;
  readonly maxPixels: number;
  readonly maxHtmlBytes: number;
  readonly maxTextureBytes: number;
  readonly maxTextureSide: number;
  readonly maxTotalTextureBytes: number;
  readonly maxConcurrentJobs: number;
  readonly jobTtlMs: number;
  readonly maxJobRuntimeMs: number;
  readonly cancelGraceMs: number;
  readonly maxPathLength: number;
  readonly maxTitleLength: number;
  readonly maxNameLength: number;
  readonly maxClipDurationMs: number;
  readonly maxSpeeds: number;
};

type ReviewProgressUpdate = Omit<ReviewExportProgress, "fraction">;

export type ReviewExportSummary = {
  readonly format: string;
  readonly version: number;
  readonly mode: string;
  readonly title: string;
  readonly language: string;
  readonly background: string;
  readonly capture: Record<string, unknown>;
  readonly counts: {
    readonly projects: number;
    readonly clips: number;
    readonly frames: number;
    readonly textures: number;
    readonly payloads: number;
    readonly payloadBytes: number;
  };
  readonly projects: readonly {
    readonly id: string;
    readonly name: string;
    readonly clipCount: number;
    readonly textureCount: number;
    readonly source: Record<string, unknown>;
  }[];
  readonly durations: readonly {
    readonly projectId: string;
    readonly clipId: string;
    readonly label: string;
    readonly durationMs: number;
    readonly holdMs: number;
    readonly looping: boolean;
    readonly still: boolean;
    readonly camera: ReviewCamera;
  }[];
  readonly warnings: readonly ReviewExportWarning[];
  readonly payloads: readonly {
    readonly id: string;
    readonly kind: string;
    readonly mime: string;
    readonly byteLength: number;
    readonly sha256: string;
  }[];
};

export type ReviewPlayerDeck = {
  readonly format: string;
  readonly version: number;
  readonly mode: string;
  readonly [key: string]: unknown;
};

export type ReviewExportResult = {
  readonly blob: Blob;
  readonly summary: ReviewExportSummary;
  readonly deck: ReviewPlayerDeck;
  readonly html: string;
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly sha256: string;
};

export type ReviewCompatibilityStatus = {
  readonly modes: { readonly interactive: boolean };
  readonly packages: { readonly jsonAdapter: boolean; readonly webgl2: boolean };
  readonly reasons: readonly unknown[];
  readonly assets?: ReviewPlayerAssets;
};

export type ExportReviewOptions = {
  /** Abort signal checked between phases and forwarded to camera sampling. */
  readonly signal?: AbortSignal;
  /** Called with a monotonic fraction in [0, 1] and the phase details. */
  readonly progress?: (fraction: number, update: ReviewExportProgress) => void;
  /** Preloaded review assets; the default loads the editor's WebGL2 package. */
  readonly assets?: ReviewPlayerAssets;
  /** Bounds one texture file read so a stalled File cannot freeze the dialog. */
  readonly readTimeoutMs?: number;
  /** Reuses validated bytes only for the same immutable File identity. */
  readonly textureCache?: ReviewTextureCache;
  /** Optional resolved review limits; defaults to the shared defaults. */
  readonly limits?: Record<string, number>;
};

export type EstimateReviewOptions = {
  readonly limits?: Record<string, number>;
  readonly assets?: ReviewPlayerAssets;
  /** Runtime payload bytes when no loaded asset bundle is supplied. */
  readonly runtimeBytes?: number;
};

function abortError(): Error {
  return new DOMException("Review export aborted", "AbortError");
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
}

/** Yield to a browser task so React progress updates can paint between phases. */
function yieldToBrowserTask(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => finish(abortError());
    timer = setTimeout(() => finish(), 0);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function clampFraction(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** Exact runtime payload bytes embedded by the shared builder. */
export function reviewRuntimeBytes(assets: ReviewPlayerAssets): number {
  let total = assets.runtime.glue?.bytes?.byteLength ?? 0;
  for (const pkg of assets.runtime.packages) total += pkg.bytes.byteLength;
  return total;
}

/**
 * Preflight one editor request against collected facts without rendering or
 * loading assets. The dialog calls this for its size estimate and warnings.
 */
export function estimateEditorReview(
  facts: EditorReviewFacts,
  request: unknown,
  options: EstimateReviewOptions = {},
) {
  const limits = (options.limits ?? DEFAULT_REVIEW_LIMITS) as unknown as ReviewLimits;
  const plan = normalizeRequest(request, limits);
  const runtimeBytes =
    options.runtimeBytes ?? (options.assets ? reviewRuntimeBytes(options.assets) : 0);
  const estimate = estimateWithPlan(plan, facts, { limits, runtimeBytes });
  return { plan, estimate, runtimeBytes };
}

/** Probe whether the browser has the asset bundle needed to export a player. */
export async function inspectReviewSupport(
  options: { readonly signal?: AbortSignal; readonly assets?: ReviewPlayerAssets } = {},
): Promise<ReviewCompatibilityStatus> {
  let assets = options.assets;
  const reasons: unknown[] = [];
  if (!assets) {
    try {
      assets = await loadBrowserReviewAssets({ signal: options.signal });
    } catch (error) {
      reasons.push(error);
    }
  }
  const packages = assets?.runtime.packages ?? [];
  return {
    modes: { interactive: Boolean(assets) },
    packages: {
      jsonAdapter: packages.some((entry) => entry.id === "adapter"),
      webgl2: packages.some((entry) => entry.id === "render-webgl2"),
    },
    reasons,
    ...(assets ? { assets } : {}),
  };
}

/**
 * Export the editor's current character as one live Rust WASM Review Player.
 *
 * Only `source: "current"` inputs are accepted; the browser editor exports the
 * current character with one, many or all clips. Multi-project exports belong to
 * the standalone MCP server. The editor document, history, selection, playhead,
 * locks and bound images are never modified.
 */
export async function exportReviewPlayer(
  session: AnimatorSession,
  images: ImageAssets,
  request: unknown,
  options: ExportReviewOptions = {},
): Promise<ReviewExportResult> {
  const signal = options.signal;
  const progress = options.progress;
  const limits = (options.limits ?? DEFAULT_REVIEW_LIMITS) as unknown as ReviewLimits;
  const report = (fraction: number, update: ReviewProgressUpdate) => {
    const clamped = clampFraction(fraction);
    progress?.(clamped, { ...update, fraction: clamped });
  };
  const cameraPacer = createCameraProgressPacer<ReviewProgressUpdate>({
    report: (fraction, update) => report(fraction, update),
    yieldTask: () => yieldToBrowserTask(signal),
    checkAbort: () => throwIfAborted(signal),
  });
  const reportPhase = async (fraction: number, update: ReviewProgressUpdate) => {
    report(fraction, update);
    await yieldToBrowserTask(signal);
    cameraPacer.markResumed();
  };

  throwIfAborted(signal);
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw reviewError("invalid_argument", "Review request must be an object");
  }
  const raw = request as Record<string, unknown>;
  const rawInputs = raw.inputs;
  if (!Array.isArray(rawInputs) || rawInputs.length !== 1) {
    throw reviewError(
      "invalid_argument",
      "The browser editor exports the current character only; use the standalone MCP server for multiple projects",
      { path: "request.inputs" },
    );
  }
  const input = rawInputs[0] as Record<string, unknown>;
  if (input?.source !== "current") {
    throw reviewError(
      "invalid_argument",
      "The browser editor exports the current character only; folder or file project inputs are available through the standalone MCP server",
      { path: "request.inputs[0].source" },
    );
  }
  const plan = normalizeRequest(request, limits);
  const currentInput = plan.inputs[0] as unknown as { id: string; baseRevision: number };

  await reportPhase(0.03, { phase: "collect", projectIndex: 0, projectCount: 1 });
  const facts = await collectEditorReviewFacts(session, images, {
    projectId: currentInput.id,
    readTimeoutMs: options.readTimeoutMs,
    textureCache: options.textureCache,
    signal,
  });
  const fact = facts.projects[0];
  if (fact.source.revision !== currentInput.baseRevision) {
    throw reviewError(
      "stale_revision",
      "The document changed after the review dialog opened; reopen it and export again",
      { expected: currentInput.baseRevision, actual: fact.source.revision },
    );
  }
  throwIfAborted(signal);

  await reportPhase(0.1, { phase: "assets", projectIndex: 0, projectCount: 1 });
  const assets =
    options.assets ?? (await loadBrowserReviewAssets({ signal }));
  throwIfAborted(signal);

  await reportPhase(0.18, { phase: "estimate", projectIndex: 0, projectCount: 1 });
  const estimate = estimateWithPlan(plan, facts, {
    limits,
    runtimeBytes: reviewRuntimeBytes(assets),
  });
  throwIfAborted(signal);

  const clipCount = estimate.resolvedProjects.reduce(
    (total: number, project: ReviewResolvedProject) => total + project.clips.length,
    0,
  );
  await reportPhase(0.22, {
    phase: "camera",
    projectIndex: 0,
    projectCount: 1,
    clipIndex: 0,
    clipCount,
    frameIndex: 0,
    frameCount: 0,
  });
  const cameras = await editorReviewCameras({
    plan: plan as unknown as EditorReviewPlan,
    facts,
    projects: estimate.resolvedProjects,
    assets,
    yield: () => cameraPacer.yieldIfDue().then(() => undefined),
    signal,
    progress: (update) => {
      cameraPacer.post(0.22 + 0.42 * clampFraction(update.fraction ?? 0), {
        phase: "camera",
        projectIndex: update.projectIndex ?? 0,
        projectCount: update.projectCount ?? 1,
        clipIndex: update.clipIndex,
        clipCount: update.clipCount ?? clipCount,
        frameIndex: update.frameIndex,
        frameCount: update.frameCount,
      });
    },
  });
  throwIfAborted(signal);

  const projects = estimate.resolvedProjects.map((project: ReviewResolvedProject) => ({
    ...project,
    clips: project.clips.map((clip) => {
      const camera = cameras[project.id]?.[clip.id];
      if (!camera) {
        throw reviewError(
          "render_failed",
          `No camera was computed for clip "${clip.id}"`,
          { projectId: project.id, clipId: clip.id },
        );
      }
      return { ...clip, camera };
    }),
  }));

  await reportPhase(0.7, { phase: "deck", projectIndex: 0, projectCount: 1, clipCount });
  throwIfAborted(signal);
  const built = buildDeck({
    plan,
    projects,
    runtime: assets.runtime,
    warnings: estimate.warnings,
    limits,
  });

  await reportPhase(0.85, { phase: "assemble", projectIndex: 0, projectCount: 1, clipCount });
  throwIfAborted(signal);
  const assembled = assembleHtml({
    deck: built.deck,
    payloads: built.payloads,
    assets,
    limits,
  });
  throwIfAborted(signal);

  const bytes = assembled.bytes;
  const blob = new Blob(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    { type: "text/html" },
  );
  await reportPhase(1, { phase: "done", projectIndex: 0, projectCount: 1, clipCount });
  return {
    blob,
    summary: built.summary,
    deck: built.deck,
    html: assembled.html,
    bytes,
    byteLength: assembled.byteLength,
    sha256: assembled.sha256,
  };
}
