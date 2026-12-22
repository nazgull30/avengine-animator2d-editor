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
import { buildReviewDeckAsync } from "../../../review/builder/manifest.mjs";
import { assembleReviewHtmlAsync } from "../../../review/builder/assemble-html.mjs";
import { createClipSampling } from "../../../review/builder/camera.mjs";
import { reviewError } from "../../../review/core/errors.mjs";
import { DEFAULT_REVIEW_LIMITS } from "../../../review/core/limits.mjs";
import {
  BROWSER_REVIEW_DEFAULT_RUNTIME_PAYLOAD_COUNT,
  browserReviewAssetWorkUnits,
  loadBrowserReviewAssets,
  type ReviewPlayerAssets,
} from "./browserAssets";
import { createCameraProgressPacer } from "./progressPacing";
import {
  countUncachedTextureReads,
  createReviewProgressTracker,
  planReviewWork,
  selectReviewClipFacts,
  type ReviewProgressState,
  type ReviewProgressTracker,
  type ReviewWorkPlan,
} from "./exportProgress";
import {
  editorReviewCameras,
  type EditorReviewPlan,
  type ReviewCamera,
  type ReviewCameraUpdate,
  type ReviewResolvedProject,
} from "./camera";
import {
  collectEditorReviewFacts,
  editorReviewClipFacts,
  type CollectReviewProgress,
  type CollectReviewSnapshot,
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
  options: { limits: ReviewLimits; runtimeBytes: number; documentDigestCache?: Map<string, string> },
) => {
  estimatedBytes: number;
  htmlEstimatedBytes: number;
  warnings: ReviewExportWarning[];
  resolvedProjects: ReviewResolvedProject[];
};
type DeckProgress = { readonly completed: number; readonly total: number; readonly id?: string; readonly kind?: string };
type BuildReviewDeck = (input: {
  plan: Record<string, any>;
  projects: readonly unknown[];
  runtime: unknown;
  warnings: readonly ReviewExportWarning[];
  limits: ReviewLimits;
  progress?: (update: DeckProgress) => void | Promise<void>;
  digestCache?: WeakMap<Uint8Array, string | Promise<string>>;
}) => Promise<{
  deck: ReviewPlayerDeck;
  payloads: readonly unknown[];
  summary: ReviewExportSummary;
}>;
type AssembleReviewHtml = (input: {
  deck: ReviewPlayerDeck;
  payloads: readonly unknown[];
  assets: ReviewPlayerAssets;
  limits: ReviewLimits;
  progress?: (update: DeckProgress) => void | Promise<void>;
  signal?: AbortSignal;
  yieldToTask?: () => Promise<void>;
  digestCache?: WeakMap<Uint8Array, string | Promise<string>>;
}) => Promise<{
  html: string;
  bytes: Uint8Array;
  byteLength: number;
  sha256: string;
}>;

const normalizeRequest = normalizeReviewRequest as unknown as NormalizeReviewRequest;
const estimateWithPlan = estimateReview as unknown as EstimateReview;
const buildDeck = buildReviewDeckAsync as unknown as BuildReviewDeck;
const assembleHtml = assembleReviewHtmlAsync as unknown as AssembleReviewHtml;

const preflightDocumentDigests = new WeakMap<object, Map<string, string>>();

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
  /** Completed countable work units for the whole export. */
  readonly completedUnits?: number;
  /** Total countable work units planned for the executed export path. */
  readonly totalUnits?: number;
  /** Completed units in the current phase. */
  readonly phaseCompleted?: number;
  /** Total units in the current phase. */
  readonly phaseTotal?: number;
  /** Localized-by-UI unit token for the current phase. */
  readonly phaseUnit?: string;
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
  let documentDigestCache = preflightDocumentDigests.get(facts as object);
  if (!documentDigestCache) {
    documentDigestCache = new Map<string, string>();
    preflightDocumentDigests.set(facts as object, documentDigestCache);
  }
  const estimate = estimateWithPlan(plan, facts, { limits, runtimeBytes, documentDigestCache });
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
  let tracker = null as unknown as ReviewProgressTracker;
  let workPlan = null as unknown as ReviewWorkPlan;
  let clipCount = 0;

  const emitProgress = (fraction: number, state: ReviewProgressState) => {
    const clamped = clampFraction(fraction);
    progress?.(clamped, { ...(state as unknown as ReviewExportProgress), fraction: clamped });
  };

  const reportCameraProgress = (update: ReviewCameraUpdate) => {
    if (!tracker || !workPlan) return;
    const total = workPlan.cameraSamples;
    const completed =
      typeof update.completedSamples === "number"
        ? update.completedSamples
        : Math.round(clampFraction(update.fraction ?? 0) * total);
    tracker.progressTo("camera", Math.min(total, Math.max(0, completed)), total, "camera-samples", {
      projectIndex: update.projectIndex ?? 0,
      projectCount: update.projectCount ?? 1,
      clipIndex: update.clipIndex,
      clipCount: update.clipCount ?? clipCount,
      frameIndex: update.frameIndex,
      frameCount: update.frameCount,
    });
  };

  const cameraPacer = createCameraProgressPacer<ReviewCameraUpdate>({
    report: (_fraction, update) => {
      reportCameraProgress(update);
    },
    yieldTask: () => yieldToBrowserTask(signal),
    checkAbort: () => throwIfAborted(signal),
  });

  const settlePhase = async () => {
    await yieldToBrowserTask(signal);
    cameraPacer.markResumed();
    // A second timer task gives the browser a paint opportunity before a
    // following synchronous stage starts; still timer-only for Safari.
    await yieldToBrowserTask(signal);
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

  const facts = await collectEditorReviewFacts(session, images, {
    projectId: currentInput.id,
    readTimeoutMs: options.readTimeoutMs,
    textureCache: options.textureCache,
    signal,
    onSnapshot: (snapshot: CollectReviewSnapshot) => {
      const textureAssets = snapshot.textureAssets;
      const assetUnits = options.assets ? 0 : browserReviewAssetWorkUnits();
      const runtimePayloadCount = options.assets
        ? options.assets.runtime.packages.length +
          (options.assets.runtime.glue !== undefined && options.assets.runtime.glue !== null ? 1 : 0)
        : BROWSER_REVIEW_DEFAULT_RUNTIME_PAYLOAD_COUNT;
      const payloadCount = 1 + textureAssets.length + runtimePayloadCount;
      let uncachedTextureReads = 0;
      let cameraSamples = 0;
      try {
        uncachedTextureReads = countUncachedTextureReads(
          textureAssets,
          (asset) => images.file(asset),
          options.textureCache,
        );
        if (plan.capture.camera.fit !== "explicit") {
          const clipFacts = editorReviewClipFacts(snapshot.document);
          const selection = (plan.inputs[0] as { clips?: readonly { id: string }[] | null } | undefined)?.clips;
          const selectedClips = selectReviewClipFacts(clipFacts, selection);
          for (const clip of selectedClips) {
            try {
              const sampling = createClipSampling(clip, plan.capture.stepMs);
              if (Number.isSafeInteger(sampling?.count) && sampling.count > 0) cameraSamples += sampling.count;
            } catch {
              // A malformed clip fails later in estimation; keep planning non-throwing.
            }
          }
        }
      } catch {
        uncachedTextureReads = 0;
        cameraSamples = 0;
      }
      workPlan = planReviewWork({
        textureCount: textureAssets.length,
        uncachedTextureReads,
        payloadCount,
        assetUnits,
        cameraSamples,
      });
      tracker = createReviewProgressTracker({ plan: workPlan, emit: emitProgress });
    },
    progress: (_update: CollectReviewProgress) => {
      if (!tracker || !workPlan) return;
      tracker.advance("collect", 1, workPlan.collectUnits, "collect-steps", {
        projectIndex: 0,
        projectCount: 1,
      });
    },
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
  if (!tracker || !workPlan) {
    throw reviewError("render_failed", "Review export work plan was not initialized", {});
  }
  tracker.progressTo("collect", workPlan.collectUnits, workPlan.collectUnits, "collect-steps", {
    projectIndex: 0,
    projectCount: 1,
  });
  await settlePhase();

  let assets: ReviewPlayerAssets;
  if (options.assets) {
    assets = options.assets;
    throwIfAborted(signal);
  } else {
    assets = await loadBrowserReviewAssets({
      signal,
      progress: (update) => {
        if (!tracker || !workPlan) return;
        tracker.progressTo("assets", update.completed, workPlan.assetUnits, "runtime-steps", {
          projectIndex: 0,
          projectCount: 1,
        });
      },
    });
    throwIfAborted(signal);
    await settlePhase();
  }

  const estimateDocumentDigests = new Map<string, string>();
  if (fact.document?.text && typeof fact.source.documentSha256 === "string") {
    estimateDocumentDigests.set(fact.document.text, fact.source.documentSha256);
  }
  const estimate = estimateWithPlan(plan, facts, {
    limits,
    runtimeBytes: reviewRuntimeBytes(assets),
    documentDigestCache: estimateDocumentDigests,
  });
  throwIfAborted(signal);
  tracker.advance("estimate", 1, 1, "budget-checks", {
    projectIndex: 0,
    projectCount: 1,
  });
  await settlePhase();

  clipCount = estimate.resolvedProjects.reduce(
    (total: number, project: ReviewResolvedProject) => total + project.clips.length,
    0,
  );
  let cameras: Record<string, Record<string, ReviewCamera>>;
  if (plan.capture.camera.fit !== "explicit" && workPlan.cameraSamples > 0) {
    tracker.progressTo("camera", 0, workPlan.cameraSamples, "camera-samples", {
      projectIndex: 0,
      projectCount: 1,
      clipIndex: 0,
      clipCount,
      frameIndex: 0,
      frameCount: 0,
    });
    await settlePhase();
    cameras = await editorReviewCameras({
      plan: plan as unknown as EditorReviewPlan,
      facts,
      projects: estimate.resolvedProjects,
      assets,
      yield: () => cameraPacer.yieldIfDue().then(() => undefined),
      signal,
      progress: (update) => {
        cameraPacer.post(clampFraction(update.fraction ?? 0), update);
      },
    });
    throwIfAborted(signal);
    cameraPacer.flush();
    tracker.progressTo("camera", workPlan.cameraSamples, workPlan.cameraSamples, "camera-samples", {
      projectIndex: 0,
      projectCount: 1,
      clipCount,
    });
    await settlePhase();
  } else {
    cameras = await editorReviewCameras({
      plan: plan as unknown as EditorReviewPlan,
      facts,
      projects: estimate.resolvedProjects,
      assets,
      signal,
    });
    throwIfAborted(signal);
  }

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

  throwIfAborted(signal);
  const digestCache = new WeakMap<Uint8Array, string | Promise<string>>();
  const built = await buildDeck({
    plan,
    projects,
    runtime: assets.runtime,
    warnings: estimate.warnings,
    limits,
    digestCache,
    progress: async (update) => {
      if (!tracker || !workPlan) return;
      tracker.progressTo("deck", update.completed, workPlan.deckUnits, "deck-steps", {
        projectIndex: 0,
        projectCount: 1,
        clipCount,
      });
      await yieldToBrowserTask(signal);
    },
  });
  throwIfAborted(signal);
  tracker.progressTo("deck", workPlan.deckUnits, workPlan.deckUnits, "deck-steps", {
    projectIndex: 0,
    projectCount: 1,
    clipCount,
  });
  await settlePhase();
  throwIfAborted(signal);

  const assembled = await assembleHtml({
    deck: built.deck,
    payloads: built.payloads,
    assets,
    limits,
    signal,
    digestCache,
    yieldToTask: () => yieldToBrowserTask(signal),
    progress: async (update) => {
      if (!tracker || !workPlan) return;
      tracker.progressTo("assemble", update.completed, workPlan.assembleUnits, "payloads", {
        projectIndex: 0,
        projectCount: 1,
        clipCount,
      });
      await yieldToBrowserTask(signal);
    },
  });
  throwIfAborted(signal);
  tracker.progressTo("assemble", workPlan.assembleUnits, workPlan.assembleUnits, "payloads", {
    projectIndex: 0,
    projectCount: 1,
    clipCount,
  });
  await settlePhase();
  throwIfAborted(signal);

  const bytes = assembled.bytes;
  const blob = new Blob(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    { type: "text/html" },
  );
  tracker.finish("done", 1, "html-steps", {
    projectIndex: 0,
    projectCount: 1,
    clipCount,
  });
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
