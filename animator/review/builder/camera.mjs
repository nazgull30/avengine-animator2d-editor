// Fixed review camera provider shared by the browser editor and the standalone
// MCP server.
//
// This module is browser- and Node-safe plain ESM: no `node:*` imports, no
// Buffer and no runtime dependencies. Pose evaluation is delegated to an
// injected engine (see `createWasmPoseEngine`), which in production wraps the
// committed Rust WASM JSON adapter (`avengine_animator_wasm`). The provider is
// read-only and deterministic: it never mutates a project, and the same
// document text, clips, capture options and budgets always produce the same
// camera values.

import { reviewError } from "../core/errors.mjs";

/** Camera modes understood by this provider. `explicit` is passed through. */
export const CAMERA_FITS = Object.freeze(["artwork", "document", "explicit"]);

/** Default sampling budgets for one camera computation. */
export const DEFAULT_CAMERA_BUDGETS = Object.freeze({
  maxSamples: 200000,
  maxMillis: 120000,
});

const MAX_CAMERA_SCALE = 1e6;
const MIN_CAMERA_SCALE = 1e-6;
const MAX_CAMERA_ORIGIN = 1e7;
const PROGRESS_BUCKETS = 100;

function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function finitePoint(x, y) {
  return finite(x) && finite(y);
}

function cancelError(message = "Review camera computation was cancelled") {
  return reviewError("cancelled", message, { phase: "camera" });
}

function throwIfAborted(signal) {
  if (!signal || !signal.aborted) return;
  const reason = signal.reason;
  if (reason && typeof reason === "object" && typeof reason.code === "string") {
    throw reviewError(
      reason.code,
      typeof reason.message === "string" && reason.message
        ? reason.message
        : "Review camera computation was cancelled",
      reason.details && typeof reason.details === "object" ? reason.details : { phase: "camera" },
    );
  }
  throw cancelError();
}

function normalizePadding(value) {
  if (value === undefined || value === null) return 16;
  if (!finite(value) || value < 0) {
    throw reviewError("invalid_argument", "capture.camera.paddingPx must be a finite non-negative number", {
      paddingPx: value,
    });
  }
  return value;
}

function normalizeWidthHeight(capture) {
  if (!capture || typeof capture !== "object") {
    throw reviewError("invalid_argument", "plan.capture is required for camera computation", {});
  }
  const width = capture.width;
  const height = capture.height;
  if (!finite(width) || width <= 0 || !finite(height) || height <= 0) {
    throw reviewError("invalid_argument", "capture width and height must be finite positive numbers", {
      width,
      height,
    });
  }
  const stepMs =
    finite(capture.stepMs) && capture.stepMs > 0
      ? capture.stepMs
      : finite(capture.fps) && capture.fps > 0
        ? 1000 / capture.fps
        : null;
  if (stepMs === null) {
    throw reviewError("invalid_argument", "capture.stepMs or capture.fps must be a finite positive number", {
      stepMs: capture.stepMs,
      fps: capture.fps,
    });
  }
  return { width, height, stepMs };
}

function normalizeBudgets(raw) {
  const budgets = { ...DEFAULT_CAMERA_BUDGETS };
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== "object") {
      throw reviewError("invalid_argument", "Camera budgets must be an object", {});
    }
    for (const key of ["maxSamples", "maxMillis"]) {
      if (raw[key] === undefined) continue;
      if (!finite(raw[key]) || raw[key] <= 0) {
        throw reviewError("invalid_argument", `Camera budget ${key} must be a finite positive number`, {
          budget: key,
          value: raw[key],
        });
      }
      budgets[key] = raw[key];
    }
  }
  return budgets;
}

/** Bounds in document space, Y-up rig units. */
export function unionCameraBounds(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function extendPoint(bounds, x, y) {
  if (!finitePoint(x, y)) return bounds;
  if (!bounds) return { minX: x, minY: y, maxX: x, maxY: y };
  if (x < bounds.minX) bounds.minX = x;
  if (x > bounds.maxX) bounds.maxX = x;
  if (y < bounds.minY) bounds.minY = y;
  if (y > bounds.maxY) bounds.maxY = y;
  return bounds;
}

function transformPoint(matrix, x, y) {
  if (!matrix || typeof matrix !== "object") return null;
  const px = matrix.m11 * x + matrix.m12 * y + matrix.tx;
  const py = matrix.m21 * x + matrix.m22 * y + matrix.ty;
  return finitePoint(px, py) ? { x: px, y: py } : null;
}

function includeDrawableGeometry(bounds, drawable, meshes, context) {
  const kind = drawable?.kind;
  if (!kind || typeof kind !== "object") return bounds;
  if (kind.kind === "mesh" || kind.kind === "linked_mesh") {
    const mesh = (meshes ?? []).find(
      (candidate) =>
        candidate &&
        candidate.slot === drawable.slot &&
        candidate.attachment === drawable.attachment_id,
    );
    if (!mesh) {
      throw reviewError(
        "render_failed",
        "A visible mesh drawable has no matching mesh geometry from the WASM pose evaluator",
        { ...context, slot: drawable.slot, attachment: drawable.attachment_id },
      );
    }
    for (const point of mesh.positions ?? []) {
      if (point) bounds = extendPoint(bounds, point.x, point.y);
    }
    return bounds;
  }
  const matrix = drawable.attachment_world;
  switch (kind.kind) {
    case "rect":
    case "image": {
      const size = kind.size;
      if (!size || !finite(size.x) || !finite(size.y)) return bounds;
      const hx = Math.abs(size.x) / 2;
      const hy = Math.abs(size.y) / 2;
      for (const [x, y] of [
        [-hx, -hy],
        [hx, -hy],
        [hx, hy],
        [-hx, hy],
      ]) {
        const point = transformPoint(matrix, x, y);
        if (point) bounds = extendPoint(bounds, point.x, point.y);
      }
      return bounds;
    }
    case "circle": {
      const radius = kind.radius;
      if (!finite(radius) || !matrix) return bounds;
      if (!finitePoint(matrix.tx, matrix.ty)) return bounds;
      const r = Math.abs(radius);
      const ex = r * Math.hypot(matrix.m11, matrix.m12);
      const ey = r * Math.hypot(matrix.m21, matrix.m22);
      if (!finite(ex) || !finite(ey)) return bounds;
      bounds = extendPoint(bounds, matrix.tx - ex, matrix.ty - ey);
      bounds = extendPoint(bounds, matrix.tx + ex, matrix.ty + ey);
      return bounds;
    }
    case "polygon": {
      for (const point of kind.points ?? []) {
        if (!point) continue;
        const world = transformPoint(matrix, point.x, point.y);
        if (world) bounds = extendPoint(bounds, world.x, world.y);
      }
      return bounds;
    }
    default:
      return bounds;
  }
}

/**
 * Node ids that carry visible artwork in one evaluated pose: every bone of a
 * drawn, visible slot and its ancestor chain. A slot with no drawable or with
 * `visible: false` contributes nothing.
 */
function visibleArtworkNodeIds(sample, slots) {
  const nodes = Array.isArray(sample.nodes) ? sample.nodes : [];
  const parents = new Map();
  for (const node of nodes) {
    if (node && typeof node.id === "string") {
      parents.set(node.id, typeof node.parent === "string" ? node.parent : null);
    }
  }
  const visibleSlotIds = new Set();
  for (const drawable of sample.drawables ?? []) {
    if (!drawable || typeof drawable.slot !== "string") continue;
    const slot = slots.get(drawable.slot);
    if (slot && slot.visible === false) continue;
    visibleSlotIds.add(drawable.slot);
  }
  const ids = new Set();
  for (const slotId of visibleSlotIds) {
    const slot = slots.get(slotId);
    if (!slot || typeof slot.bone !== "string" || !slot.bone) continue;
    let current = slot.bone;
    const guard = new Set();
    while (typeof current === "string" && current && !guard.has(current)) {
      guard.add(current);
      ids.add(current);
      current = parents.get(current) ?? null;
    }
  }
  return ids;
}

/**
 * Document-space bounds of one evaluated pose.
 *
 * `artwork` frames visible drawables plus IK target nodes that are visibly
 * drawn in the pose (a visible slot bound to that bone or one of its
 * descendants); driven-but-invisible IK nodes such as off-clip control targets
 * are excluded. It falls back to skeleton origins when the clip has neither.
 * `document` also unions every skeleton node origin. Debug guides (poles,
 * paths, bone sticks) and hidden slots never contribute.
 */
export function boundsFromPose({
  sample,
  meshes = [],
  mode = "artwork",
  ikTargets = [],
  context = {},
} = {}) {
  if (!sample || typeof sample !== "object") {
    throw reviewError("invalid_argument", "boundsFromPose requires an evaluated sample", {});
  }
  let bounds = null;
  const slots = new Map();
  for (const slot of sample.slots ?? []) {
    if (slot && typeof slot.id === "string") slots.set(slot.id, slot);
  }
  const visibleNodes = mode === "artwork" ? visibleArtworkNodeIds(sample, slots) : null;
  for (const drawable of sample.drawables ?? []) {
    if (!drawable) continue;
    const slot = slots.get(drawable.slot);
    if (slot && slot.visible === false) continue;
    bounds = includeDrawableGeometry(bounds, drawable, meshes, context);
  }
  if (mode === "document") {
    for (const node of sample.nodes ?? []) {
      const world = node?.world;
      if (world) bounds = extendPoint(bounds, world.tx, world.ty);
    }
    return bounds;
  }
  let targetBounds = null;
  if (Array.isArray(ikTargets) && ikTargets.length > 0) {
    const targets = new Set(ikTargets);
    for (const node of sample.nodes ?? []) {
      if (!node || !targets.has(node.id) || !visibleNodes.has(node.id)) continue;
      const world = node.world;
      if (world) targetBounds = extendPoint(targetBounds, world.tx, world.ty);
    }
  }
  if (targetBounds) bounds = unionCameraBounds(bounds, targetBounds);
  if (bounds) return bounds;
  // A rig with no visible artwork or IK target still has a measurable extent.
  for (const node of sample.nodes ?? []) {
    const world = node?.world;
    if (world) bounds = extendPoint(bounds, world.tx, world.ty);
  }
  return bounds;
}

/**
 * Fit document-space bounds into a capture frame with a fixed camera.
 *
 * Camera convention (shared with the live player and capture path):
 *   screenX = originPx[0] + worldX * scale
 *   screenY = originPx[1] - worldY * scale
 * where `originPx` is in capture pixel space.
 */
export function computeCameraFromBounds(
  bounds,
  { width, height, paddingPx = 16, context = {} } = {},
) {
  if (!finite(width) || width <= 0 || !finite(height) || height <= 0) {
    throw reviewError("invalid_argument", "Camera target width and height must be finite positive numbers", {
      width,
      height,
    });
  }
  if (bounds && (!finite(bounds.minX) || !finite(bounds.minY) || !finite(bounds.maxX) || !finite(bounds.maxY))) {
    throw reviewError("render_failed", "Evaluated artwork bounds are not finite", {
      ...context,
      bounds,
    });
  }
  const padding = normalizePadding(paddingPx);
  const inset = padding * 2;
  const usableWidth = Math.max(1, width - inset);
  const usableHeight = Math.max(1, height - inset);
  let centerX = 0;
  let centerY = 0;
  let scale = 1;
  if (bounds) {
    const spanX = bounds.maxX - bounds.minX;
    const spanY = bounds.maxY - bounds.minY;
    centerX = (bounds.minX + bounds.maxX) / 2;
    centerY = (bounds.minY + bounds.maxY) / 2;
    if (Object.is(centerX, -0)) centerX = 0;
    if (Object.is(centerY, -0)) centerY = 0;
    if (spanX > 0 && spanY > 0) {
      scale = Math.min(usableWidth / spanX, usableHeight / spanY);
    } else if (spanX > 0) {
      scale = usableWidth / spanX;
    } else if (spanY > 0) {
      scale = usableHeight / spanY;
    }
    if (!finite(scale) || scale <= 0) scale = 1;
    scale = Math.min(MAX_CAMERA_SCALE, Math.max(MIN_CAMERA_SCALE, scale));
  }
  let originX = width / 2 - centerX * scale;
  let originY = height / 2 + centerY * scale;
  if (Object.is(originX, -0)) originX = 0;
  if (Object.is(originY, -0)) originY = 0;
  if (!finitePoint(originX, originY)) {
    throw reviewError("render_failed", "The fitted camera origin is not finite", {
      ...context,
      bounds,
      scale,
    });
  }
  if (Math.abs(originX) > MAX_CAMERA_ORIGIN || Math.abs(originY) > MAX_CAMERA_ORIGIN) {
    throw reviewError("render_failed", "The fitted camera origin exceeds the supported coordinate range", {
      ...context,
      originPx: [originX, originY],
    });
  }
  return { scale, originPx: [originX, originY] };
}

function validateCamera(camera, context) {
  if (
    !camera ||
    !finite(camera.scale) ||
    camera.scale < MIN_CAMERA_SCALE ||
    camera.scale > MAX_CAMERA_SCALE ||
    !Array.isArray(camera.originPx) ||
    camera.originPx.length !== 2 ||
    !camera.originPx.every((value) => finite(value) && Math.abs(value) <= MAX_CAMERA_ORIGIN)
  ) {
    throw reviewError("render_failed", "The fitted camera is outside the supported range", context);
  }
  return { scale: camera.scale, originPx: [camera.originPx[0], camera.originPx[1]] };
}

/**
 * Sampling schedule for one clip at `stepMs`: motion grid plus the exact end
 * (non-looping) or just-before-wrap (looping). Hold time adds no new pose.
 */
export function createClipSampling(clip, stepMs) {
  if (!clip || typeof clip !== "object") {
    throw reviewError("invalid_argument", "A clip object is required for camera sampling", {});
  }
  if (!finite(stepMs) || stepMs <= 0) {
    throw reviewError("invalid_argument", "Camera sampling step must be a finite positive number", { stepMs });
  }
  const durationMs = clip.durationMs;
  if (!finite(durationMs) || durationMs < 0) {
    throw reviewError("invalid_argument", "clip.durationMs must be a finite non-negative number", {
      clipId: clip.id,
      durationMs,
    });
  }
  if (clip.still === true || durationMs <= 0) {
    return { count: 1, durationMs, looping: Boolean(clip.looping), timeAt: () => 0 };
  }
  const looping = Boolean(clip.looping);
  const epsilon = Math.min(1e-3, stepMs * 1e-3);
  const limit = durationMs - epsilon;
  let gridCount = limit > 0 ? Math.floor(limit / stepMs) + 1 : 1;
  if (!Number.isFinite(gridCount) || gridCount < 1) gridCount = 1;
  const lastGrid = (gridCount - 1) * stepMs;
  const endpoint = looping ? Math.max(0, durationMs - epsilon) : durationMs;
  const hasEndpoint = endpoint > lastGrid + 1e-9;
  const count = gridCount + (hasEndpoint ? 1 : 0);
  const timeAt = (index) => {
    if (index < gridCount) return index * stepMs;
    return endpoint;
  };
  return { count, durationMs, looping, timeAt };
}

/** Convenience array form of `createClipSampling`, mainly for tests/tools. */
export function sampleTimesForClip(clip, stepMs) {
  const sampling = createClipSampling(clip, stepMs);
  const times = new Array(sampling.count);
  for (let index = 0; index < sampling.count; index += 1) {
    times[index] = sampling.timeAt(index);
  }
  return times;
}

function ikTargetNodeIds(document) {
  const ids = new Set();
  const constraints = Array.isArray(document?.constraints) ? document.constraints : [];
  for (const constraint of constraints) {
    if (!constraint || constraint.enabled === false) continue;
    const kind = constraint.kind;
    if (!kind || typeof kind !== "object") continue;
    if ((kind.kind === "ik" || kind.kind === "two_bone_ik") && typeof kind.target === "string") {
      ids.add(kind.target);
    }
  }
  return [...ids];
}

function explicitCamera(plan, projects, contextDetails = {}) {
  const explicit = plan?.capture?.camera?.explicit;
  if (!explicit || !finite(explicit.scale) || !Array.isArray(explicit.originPx) || explicit.originPx.length !== 2) {
    throw reviewError("invalid_argument", "capture.camera.explicit is required when fit is explicit", {});
  }
  const camera = validateCamera(
    { scale: explicit.scale, originPx: [explicit.originPx[0], explicit.originPx[1]] },
    { phase: "camera", fit: "explicit", ...contextDetails },
  );
  return buildCameraMap(projects, () => camera);
}

function buildCameraMap(projects, cameraFor) {
  const map = Object.create(null);
  for (const project of projects) {
    const entry = Object.create(null);
    let firstCamera = null;
    for (const clip of project.clips ?? []) {
      const camera = cameraFor(project, clip);
      if (!firstCamera) firstCamera = camera;
      entry[clip.id] = { scale: camera.scale, originPx: [camera.originPx[0], camera.originPx[1]] };
    }
    map[project.id] = entry;
  }
  return map;
}

function resolveEngine(input, options) {
  const engine = options.engine ?? input?.engine;
  if (!engine || typeof engine.openDocument !== "function") {
    throw reviewError(
      "render_unavailable",
      "A WASM pose engine is required to compute review cameras",
      { phase: "camera" },
    );
  }
  return engine;
}

/**
 * Compute one fixed camera per clip (or per project when scope is "project").
 *
 * `input = { plan, facts?, projects, signal?, progress?, engine? }`
 * `options = { engine?, budgets?, now? }`
 *
 * Returns `{ [projectId]: { [clipId]: { scale, originPx: [x, y] } } }`.
 * `progress` receives updates with a local `fraction` in [0, 1].
 */
export async function computeReviewCameras(input, options = {}) {
  if (!input || typeof input !== "object") {
    throw reviewError("invalid_argument", "Camera computation requires an input object", {});
  }
  const plan = input.plan;
  if (!plan || typeof plan !== "object") {
    throw reviewError("invalid_argument", "Camera computation requires a review plan", {});
  }
  const projects = input.projects;
  if (!Array.isArray(projects) || projects.length === 0) {
    throw reviewError("invalid_argument", "Camera computation requires resolved projects", {});
  }
  const capture = normalizeWidthHeight(plan.capture);
  const cameraOptions = plan.capture.camera;
  if (!cameraOptions || typeof cameraOptions !== "object") {
    throw reviewError("invalid_argument", "plan.capture.camera is required for camera computation", {});
  }
  const fit = cameraOptions.fit ?? "artwork";
  if (!CAMERA_FITS.includes(fit)) {
    throw reviewError("invalid_argument", `Unsupported camera fit "${String(fit)}"`, { fit });
  }
  const scope = cameraOptions.scope ?? "clip";
  if (scope !== "clip" && scope !== "project") {
    throw reviewError("invalid_argument", `Unsupported camera scope "${String(scope)}"`, { scope });
  }
  const paddingPx = normalizePadding(cameraOptions.paddingPx);
  if (fit === "explicit") return explicitCamera(plan, projects);

  const engine = resolveEngine(input, options);
  const budgets = normalizeBudgets(options.budgets ?? input.budgets);
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const signal = input.signal;
  const progress = typeof input.progress === "function" ? input.progress : null;
  const yieldToTask =
    typeof options.yield === "function" ? options.yield : typeof input.yield === "function" ? input.yield : null;
  const context = { phase: "camera", fit, scope };

  // Build the sampling plan and enforce the sample budget before opening WASM.
  let totalSamples = 0;
  const entries = [];
  for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
    const project = projects[projectIndex];
    if (!project || typeof project !== "object" || typeof project.id !== "string") {
      throw reviewError("invalid_argument", "Each camera project needs a string id", { projectIndex });
    }
    const clips = project.clips;
    if (!Array.isArray(clips) || clips.length === 0) {
      throw reviewError("invalid_argument", `Project "${project.id}" has no clips to frame`, {
        projectId: project.id,
      });
    }
    const clipsPlan = [];
    for (let clipIndex = 0; clipIndex < clips.length; clipIndex += 1) {
      const clip = clips[clipIndex];
      if (!clip || typeof clip !== "object" || typeof clip.id !== "string") {
        throw reviewError("invalid_argument", "Each camera clip needs a string id", {
          projectId: project.id,
          clipIndex,
        });
      }
      const sampling = createClipSampling(clip, capture.stepMs);
      totalSamples += sampling.count;
      if (totalSamples > budgets.maxSamples) {
        throw reviewError("budget_exceeded", "The camera sampling budget was exceeded", {
          ...context,
          projectId: project.id,
          clipId: clip.id,
          samples: totalSamples,
          maxSamples: budgets.maxSamples,
        });
      }
      clipsPlan.push({ clip, clipIndex, sampling });
    }
    entries.push({ project, projectIndex, clipsPlan });
  }

  const startedAt = now();
  let completedSamples = 0;
  let lastReportedBucket = -1;
  const progressStride = Math.max(1, Math.floor(totalSamples / PROGRESS_BUCKETS));
  const report = (projectIndex, clipIndex, frameIndex, frameCount, force = false) => {
    if (!progress) return false;
    if (!force && completedSamples !== totalSamples && completedSamples % progressStride !== 0) return false;
    const bucket = totalSamples > 0 ? Math.floor((completedSamples / totalSamples) * PROGRESS_BUCKETS) : PROGRESS_BUCKETS;
    if (!force && bucket === lastReportedBucket) return false;
    lastReportedBucket = bucket;
    progress({
      ...context,
      projectIndex,
      projectCount: projects.length,
      clipIndex,
      clipCount: entries[projectIndex].clipsPlan.length,
      frameIndex,
      frameCount,
      completedSamples,
      totalSamples,
      fraction: totalSamples > 0 ? Math.min(1, completedSamples / totalSamples) : 1,
    });
    return true;
  };
  const checkTime = (projectId, clipId) => {
    const elapsedMs = now() - startedAt;
    if (elapsedMs <= budgets.maxMillis) return;
    throw reviewError("budget_exceeded", "The camera time budget was exceeded", {
      ...context,
      projectId,
      clipId,
      elapsedMs,
      maxMillis: budgets.maxMillis,
    });
  };

  throwIfAborted(signal);
  const cameras = Object.create(null);
  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const { project, projectIndex, clipsPlan } = entries[entryIndex];
    throwIfAborted(signal);
    checkTime(project.id, clipsPlan[0]?.clip?.id);
    let documentHandle;
    try {
      documentHandle = await engine.openDocument({
        format: project.document?.format,
        text: project.document?.text,
        projectId: project.id,
      });
    } catch (error) {
      if (error && typeof error.code === "string") throw error;
      throw reviewError("render_failed", "The WASM pose engine could not open the project document", {
        ...context,
        projectId: project.id,
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    if (
      !documentHandle ||
      typeof documentHandle.sample !== "function" ||
      typeof documentHandle.meshes !== "function"
    ) {
      try {
        documentHandle?.dispose?.();
      } catch {
        // Best effort cleanup for a malformed engine handle.
      }
      throw reviewError("render_failed", "The WASM pose engine returned an invalid document handle", {
        ...context,
        projectId: project.id,
      });
    }
    try {
      const mode = fit;
      const ikTargets = ikTargetNodeIds(documentHandle.document);
      const projectCameras = Object.create(null);
      let projectBounds = null;
      for (let plannedIndex = 0; plannedIndex < clipsPlan.length; plannedIndex += 1) {
        const { clip, clipIndex, sampling } = clipsPlan[plannedIndex];
        throwIfAborted(signal);
        checkTime(project.id, clip.id);
        if (report(projectIndex, clipIndex, 0, sampling.count, true) && yieldToTask) {
          await yieldToTask();
        }
        let clipBounds = null;
        for (let sampleIndex = 0; sampleIndex < sampling.count; sampleIndex += 1) {
          throwIfAborted(signal);
          checkTime(project.id, clip.id);
          const timeMs = sampling.timeAt(sampleIndex);
          const details = { ...context, projectId: project.id, clipId: clip.id, timeMs };
          let sample;
          try {
            sample = await documentHandle.sample({ clipId: clip.id, timeMs });
          } catch (error) {
            if (error && typeof error.code === "string") throw error;
            throw reviewError("render_failed", "The WASM pose evaluator failed to sample a pose", {
              ...details,
              cause: error instanceof Error ? error.message : String(error),
            });
          }
          let meshes = [];
          const needsMeshes = (sample?.drawables ?? []).some(
            (drawable) =>
              drawable &&
              (drawable.kind?.kind === "mesh" || drawable.kind?.kind === "linked_mesh") &&
              (sample.slots ?? []).every(
                (slot) => slot.id !== drawable.slot || slot.visible !== false,
              ),
          );
          if (needsMeshes) {
            try {
              meshes = await documentHandle.meshes({ clipId: clip.id, timeMs });
            } catch (error) {
              if (error && typeof error.code === "string") throw error;
              throw reviewError("render_failed", "The WASM pose evaluator failed to evaluate meshes", {
                ...details,
                cause: error instanceof Error ? error.message : String(error),
              });
            }
            if (!Array.isArray(meshes)) {
              throw reviewError("render_failed", "The WASM pose evaluator returned no mesh array", details);
            }
          }
          const poseBounds = boundsFromPose({
            sample,
            meshes,
            mode,
            ikTargets,
            context: details,
          });
          clipBounds = unionCameraBounds(clipBounds, poseBounds);
          completedSamples += 1;
          if (report(projectIndex, clipIndex, sampleIndex + 1, sampling.count, false) && yieldToTask) {
            await yieldToTask();
          }
          throwIfAborted(signal);
        }
        projectBounds = unionCameraBounds(projectBounds, clipBounds);
        const camera = validateCamera(
          computeCameraFromBounds(clipBounds, {
            width: capture.width,
            height: capture.height,
            paddingPx,
            context: { ...context, projectId: project.id, clipId: clip.id },
          }),
          { ...context, projectId: project.id, clipId: clip.id },
        );
        projectCameras[clip.id] = { camera, bounds: clipBounds };
        if (report(projectIndex, clipIndex, sampling.count, sampling.count, true) && yieldToTask) {
          await yieldToTask();
        }
      }
      if (scope === "project") {
        const projectCamera = validateCamera(
          computeCameraFromBounds(projectBounds, {
            width: capture.width,
            height: capture.height,
            paddingPx,
            context: { ...context, projectId: project.id },
          }),
          { ...context, projectId: project.id },
        );
        const entry = Object.create(null);
        for (const planned of clipsPlan) {
          entry[planned.clip.id] = {
            scale: projectCamera.scale,
            originPx: [projectCamera.originPx[0], projectCamera.originPx[1]],
          };
        }
        cameras[project.id] = entry;
      } else {
        const entry = Object.create(null);
        for (const planned of clipsPlan) {
          const { camera } = projectCameras[planned.clip.id];
          entry[planned.clip.id] = { scale: camera.scale, originPx: [camera.originPx[0], camera.originPx[1]] };
        }
        cameras[project.id] = entry;
      }
    } finally {
      try {
        await documentHandle.dispose?.();
      } catch {
        // Disposal is best effort; bounds and cameras are already computed.
      }
    }
  }
  const lastEntry = entries[entries.length - 1];
  const lastClip = lastEntry.clipsPlan[lastEntry.clipsPlan.length - 1];
  report(
    entries.length - 1,
    lastEntry.clipsPlan.length - 1,
    lastClip.sampling.count,
    lastClip.sampling.count,
    true,
  );
  throwIfAborted(signal);
  return cameras;
}

/**
 * Build a browser- and Node-safe pose engine around a compiled wasm-bindgen
 * JSON adapter module (`Animator`, `initSync`) and its explicit wasm bytes.
 */
export function createWasmPoseEngine(options = {}) {
  const module = options.module ?? null;
  const Animator = options.Animator ?? module?.Animator;
  const initSync = options.initSync ?? module?.initSync;
  const wasmBytes = options.wasmBytes ?? options.bytes;
  if (typeof Animator !== "function" || typeof initSync !== "function") {
    throw reviewError(
      "wasm_package_unavailable",
      "The review camera engine needs the compiled Animator constructor and initSync function",
      { component: "json-adapter" },
    );
  }
  if (!(wasmBytes instanceof Uint8Array) || wasmBytes.byteLength === 0) {
    throw reviewError(
      "wasm_package_unavailable",
      "The review camera engine needs non-empty WASM bytes",
      { component: "json-adapter" },
    );
  }
  let initialized = false;
  const label = options.label ?? "rust-wasm-json-adapter";
  const ensureReady = () => {
    if (initialized) return;
    try {
      initSync({ module: wasmBytes });
    } catch (error) {
      throw reviewError(
        "wasm_package_unavailable",
        "The committed JSON adapter WASM package could not be initialized",
        { component: "json-adapter", cause: error instanceof Error ? error.message : String(error) },
      );
    }
    initialized = true;
  };
  const parseEnvelope = (raw, action, details) => {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw reviewError("render_failed", `The JSON adapter returned a non-JSON response during ${action}`, details);
    }
    if (!parsed || typeof parsed !== "object" || parsed.ok !== true) {
      const adapterError = parsed && typeof parsed === "object" ? parsed.error : null;
      const adapterCode =
        adapterError && typeof adapterError.code === "string" ? adapterError.code : "adapter_error";
      const message =
        adapterError && typeof adapterError.message === "string" && adapterError.message
          ? adapterError.message
          : "the adapter rejected the request";
      throw reviewError("render_failed", `The JSON adapter failed during ${action}: ${message}`, {
        ...details,
        adapterCode,
        ...(adapterError && typeof adapterError.kind === "string" ? { adapterKind: adapterError.kind } : {}),
      });
    }
    return parsed;
  };
  return {
    get label() {
      return label;
    },
    async openDocument({ format, text, projectId } = {}) {
      if (format !== "ron" && format !== "json") {
        throw reviewError("invalid_argument", "A project document format must be \"ron\" or \"json\"", {
          phase: "camera",
          projectId,
          format,
        });
      }
      if (typeof text !== "string" || text.length === 0) {
        throw reviewError("invalid_argument", "A project document text is required for camera evaluation", {
          phase: "camera",
          projectId,
          format,
        });
      }
      ensureReady();
      const animator = new Animator();
      const baseDetails = { phase: "camera", projectId };
      try {
        let loadRaw;
        try {
          loadRaw = format === "json" ? animator.load_json(text) : animator.load_ron(text);
        } catch (error) {
          throw reviewError("render_failed", "The JSON adapter failed to load the project document", {
            ...baseDetails,
            cause: error instanceof Error ? error.message : String(error),
          });
        }
        parseEnvelope(loadRaw, "document load", baseDetails);
        let snapshotRaw;
        try {
          snapshotRaw = animator.snapshot_json();
        } catch (error) {
          throw reviewError("render_failed", "The JSON adapter failed to return the project snapshot", {
            ...baseDetails,
            cause: error instanceof Error ? error.message : String(error),
          });
        }
        const snapshot = parseEnvelope(snapshotRaw, "snapshot", baseDetails);
        let document = snapshot.document;
        if (typeof document === "string") {
          try {
            document = JSON.parse(document);
          } catch {
            throw reviewError("render_failed", "The JSON adapter snapshot document is not valid JSON", baseDetails);
          }
        }
        if (!document || typeof document !== "object") {
          throw reviewError("render_failed", "The JSON adapter snapshot has no document", baseDetails);
        }
        const skin =
          typeof document.default_skin === "string" && document.default_skin
            ? document.default_skin
            : Array.isArray(document.skins) && typeof document.skins[0]?.id === "string"
              ? document.skins[0].id
              : null;
        if (!skin) {
          throw reviewError("render_failed", "The project document has no skin to evaluate", baseDetails);
        }
        let disposed = false;
        const request = (clipId, timeMs) => {
          if (typeof clipId !== "string" || clipId.length === 0) {
            throw reviewError("invalid_argument", "Camera sampling needs a clip id", { ...baseDetails, clipId });
          }
          if (!finite(timeMs) || timeMs < 0) {
            throw reviewError("invalid_argument", "Camera sampling needs a finite non-negative time", {
              ...baseDetails,
              clipId,
              timeMs,
            });
          }
          return JSON.stringify({ clip: clipId, pose: null, skin, time_s: timeMs / 1000 });
        };
        const handle = {
          document,
          skin,
          ikTargets: ikTargetNodeIds(document),
          sample({ clipId, timeMs }) {
            if (disposed) {
              throw reviewError("render_failed", "The WASM pose document handle was already disposed", baseDetails);
            }
            const details = { ...baseDetails, clipId, timeMs };
            let raw;
            try {
              raw = animator.sample_json(request(clipId, timeMs));
            } catch (error) {
              throw reviewError("render_failed", "The JSON adapter failed to sample a pose", {
                ...details,
                cause: error instanceof Error ? error.message : String(error),
              });
            }
            const envelope = parseEnvelope(raw, "sampling", details);
            if (!envelope.sample || typeof envelope.sample !== "object") {
              throw reviewError("render_failed", "The JSON adapter sampling response has no sample", details);
            }
            return envelope.sample;
          },
          meshes({ clipId, timeMs }) {
            if (disposed) {
              throw reviewError("render_failed", "The WASM pose document handle was already disposed", baseDetails);
            }
            const details = { ...baseDetails, clipId, timeMs };
            let raw;
            try {
              raw = animator.mesh_json(request(clipId, timeMs));
            } catch (error) {
              throw reviewError("render_failed", "The JSON adapter failed to evaluate meshes", {
                ...details,
                cause: error instanceof Error ? error.message : String(error),
              });
            }
            const envelope = parseEnvelope(raw, "mesh sampling", details);
            if (!Array.isArray(envelope.meshes)) {
              throw reviewError("render_failed", "The JSON adapter mesh response has no meshes array", details);
            }
            return envelope.meshes;
          },
          dispose() {
            if (disposed) return;
            disposed = true;
            try {
              animator.free();
            } catch {
              // WASM free is best effort; the handle is unusable either way.
            }
          },
        };
        return handle;
      } catch (error) {
        try {
          animator.free();
        } catch {
          // The adapter may already be freed or unusable.
        }
        throw error;
      }
    },
  };
}
