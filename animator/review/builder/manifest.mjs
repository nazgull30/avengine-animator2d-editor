import { reviewError } from "../core/errors.mjs";
import { DEFAULT_REVIEW_LIMITS } from "../core/limits.mjs";
import { REVIEW_FORMAT, REVIEW_VERSION, REVIEW_WIRE, INTERACTIVE_MODE, validateDeck } from "../core/format.mjs";
import { sha256Hex, sha256HexAsync } from "../core/sha256.mjs";

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function bad(message, details = {}, code = "invalid_argument") {
  throw reviewError(code, message, details);
}

function requireObject(value, path) {
  if (!isPlainObject(value)) bad(`${path} must be an object`, { path });
  return value;
}

function requireBytes(value, path) {
  if (!(value instanceof Uint8Array)) bad(`${path} must be a Uint8Array`, { path });
  return value;
}

function cloneCamera(camera, path) {
  requireObject(camera, path);
  if (typeof camera.scale !== "number" || !Number.isFinite(camera.scale) || camera.scale <= 0) {
    bad(`${path}.scale must be a positive finite number`, { path });
  }
  if (!Array.isArray(camera.originPx) || camera.originPx.length !== 2) {
    bad(`${path}.originPx must be [x, y]`, { path });
  }
  for (let i = 0; i < 2; i += 1) {
    if (typeof camera.originPx[i] !== "number" || !Number.isFinite(camera.originPx[i])) {
      bad(`${path}.originPx[${i}] must be finite`, { path });
    }
  }
  return { scale: camera.scale, originPx: [camera.originPx[0], camera.originPx[1]] };
}

function payloadEntry(id, kind, mime, bytes) {
  return {
    meta: {
      id,
      kind,
      mime,
      byteLength: bytes.length,
      sha256: sha256Hex(bytes),
      encoding: "base64",
    },
    record: { id, kind, mime, bytes },
  };
}

function projectSourcePathMatchesInput(inputPath, sourcePath) {
  if (typeof inputPath !== "string" || typeof sourcePath !== "string") return false;
  if (sourcePath === inputPath) return true;
  return sourcePath === `${inputPath}/animator.ron` || sourcePath === `${inputPath}/animator.json`;
}

function assertProjectSourceMatchesInput(project, input, base) {
  const source = project.source;
  if (input.source === "current") {
    if (source.kind !== "editor-current") {
      bad(`${base}.source.kind must be "editor-current" for the current document`, { path: `${base}.source.kind` });
    }
  } else if (input.source === "project") {
    if (source.kind !== "mcp-project") {
      bad(`${base}.source.kind must be "mcp-project" for a project input`, { path: `${base}.source.kind` });
    }
    if (!projectSourcePathMatchesInput(input.path, source.path)) {
      bad(`${base}.source.path does not match the requested project path`, {
        path: `${base}.source.path`,
        expected: input.path,
        actual: source.path,
      });
    }
  }
  if (input.baseRevision !== undefined && source.revision !== input.baseRevision) {
    throw reviewError("stale_revision", `${base}.source.revision ${source.revision} does not match expected revision ${input.baseRevision}`, {
      path: `${base}.source.revision`,
      expected: input.baseRevision,
      actual: source.revision,
    });
  }
}

export function buildReviewDeck({ plan, projects, runtime, warnings = [], limits = plan?.limits ?? DEFAULT_REVIEW_LIMITS, progress } = {}) {
  if (!isPlainObject(plan)) bad("buildReviewDeck requires a normalized plan");
  if (plan.mode !== INTERACTIVE_MODE) {
    throw reviewError("unsupported_mode", "Only interactive live WASM decks can be built", { mode: plan.mode });
  }
  if (!Array.isArray(projects) || projects.length !== plan.inputs.length) {
    bad("projects must align with plan.inputs", {
      expected: plan.inputs.length,
      actual: Array.isArray(projects) ? projects.length : null,
    });
  }
  requireObject(runtime, "runtime");
  if (!Array.isArray(runtime.packages) || runtime.packages.length === 0) {
    bad("runtime.packages must be a non-empty array", { path: "runtime.packages" });
  }

  const entries = [];
  const seenPayloadIds = new Set();
  const report = typeof progress === "function" ? progress : null;
  let totalPayloads = projects.length + runtime.packages.length + (runtime.glue !== undefined && runtime.glue !== null ? 1 : 0);
  for (const project of projects) {
    if (project && Array.isArray(project.textures)) totalPayloads += project.textures.length;
  }
  let completedPayloads = 0;
  function addPayload(id, kind, mime, bytes) {
    if (seenPayloadIds.has(id)) bad(`Duplicate generated payload id: ${id}`, { id });
    seenPayloadIds.add(id);
    const entry = payloadEntry(id, kind, mime, requireBytes(bytes, `payload ${id}`));
    entries.push(entry);
    completedPayloads += 1;
    report?.({ completed: completedPayloads, total: totalPayloads, id, kind });
    return entry;
  }

  const deckProjects = [];
  for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
    const project = projects[projectIndex];
    const base = `projects[${projectIndex}]`;
    requireObject(project, base);
    const input = plan.inputs[projectIndex];
    if (project.id !== input.id) {
      bad(`${base}.id "${project.id}" does not match plan input id "${input.id}"`, { path: `${base}.id` });
    }
    requireObject(project.source, `${base}.source`);
    assertProjectSourceMatchesInput(project, input, base);
    requireObject(project.document, `${base}.document`);
    if (project.document.format !== "json" && project.document.format !== "ron") {
      bad(`${base}.document.format must be "json" or "ron"`, { path: `${base}.document.format` });
    }
    if (project.source.documentFormat !== project.document.format) {
      bad(`${base}.document.format "${project.document.format}" does not match source documentFormat "${project.source.documentFormat}"`, {
        path: `${base}.document.format`,
      });
    }
    const documentBytes = new TextEncoder().encode(String(project.document.text ?? ""));
    if (documentBytes.length === 0) bad(`${base}.document.text must not be empty`, { path: `${base}.document.text` });
    const documentPayloadId = `p${projectIndex}-doc`;
    const documentEntry = addPayload(
      documentPayloadId,
      "document",
      project.document.format === "json" ? "application/json" : "text/plain",
      documentBytes,
    );
    if (project.source.documentSha256 !== documentEntry.meta.sha256) {
      bad(`${base}.source.documentSha256 does not match document bytes`, {
        path: `${base}.source.documentSha256`,
        expected: project.source.documentSha256 ?? null,
        actual: documentEntry.meta.sha256,
      });
    }

    if (!Array.isArray(project.textures)) bad(`${base}.textures must be an array`, { path: `${base}.textures` });
    const deckTextures = [];
    for (let textureIndex = 0; textureIndex < project.textures.length; textureIndex += 1) {
      const texture = project.textures[textureIndex];
      const textureBase = `${base}.textures[${textureIndex}]`;
      requireObject(texture, textureBase);
      const payloadId = `p${projectIndex}-tex${textureIndex}`;
      const bytes = requireBytes(texture.bytes, `${textureBase}.bytes`);
      const textureEntry = addPayload(payloadId, "texture", texture.mime, bytes);
      deckTextures.push({
        asset: texture.asset,
        mime: texture.mime,
        payload: payloadId,
        width: texture.width ?? 0,
        height: texture.height ?? 0,
        sha256: textureEntry.meta.sha256,
      });
    }

    if (!Array.isArray(project.clips) || project.clips.length === 0) {
      bad(`${base}.clips must be a non-empty array`, { path: `${base}.clips` });
    }
    const deckClips = [];
    for (let clipIndex = 0; clipIndex < project.clips.length; clipIndex += 1) {
      const clip = project.clips[clipIndex];
      const clipBase = `${base}.clips[${clipIndex}]`;
      requireObject(clip, clipBase);
      let camera = clip.camera;
      if (camera === undefined || camera === null) {
        if (plan.capture.camera.fit === "explicit" && plan.capture.camera.explicit) {
          camera = plan.capture.camera.explicit;
        } else {
          bad(`${clipBase}.camera is required for fit "${plan.capture.camera.fit}"`, { path: `${clipBase}.camera` });
        }
      }
      deckClips.push({
        id: clip.id,
        label: clip.label,
        durationMs: clip.durationMs,
        holdMs: clip.holdMs ?? 0,
        looping: clip.looping,
        still: clip.still,
        camera: cloneCamera(camera, `${clipBase}.camera`),
      });
    }

    let portrait = null;
    if (project.portrait !== undefined && project.portrait !== null) {
      requireObject(project.portrait, `${base}.portrait`);
      portrait = {
        clipId: project.portrait.clipId,
        box: Array.isArray(project.portrait.box) ? [...project.portrait.box] : project.portrait.box,
      };
    }

    deckProjects.push({
      id: project.id,
      name: project.name,
      source: {
        kind: project.source.kind,
        path: project.source.path ?? null,
        revision: project.source.revision,
        documentFormat: project.source.documentFormat,
        documentVersion: project.source.documentVersion,
        documentSha256: project.source.documentSha256,
      },
      portrait,
      clips: deckClips,
      document: {
        payload: documentPayloadId,
        format: project.document.format,
        encoding: "utf-8",
      },
      textures: deckTextures,
    });
  }

  const packageIds = new Set();
  const deckPackages = [];
  for (let packageIndex = 0; packageIndex < runtime.packages.length; packageIndex += 1) {
    const rawPackage = runtime.packages[packageIndex];
    const base = `runtime.packages[${packageIndex}]`;
    requireObject(rawPackage, base);
    if (typeof rawPackage.id !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(rawPackage.id)) {
      bad(`${base}.id must be a simple identifier`, { path: `${base}.id` });
    }
    if (packageIds.has(rawPackage.id)) bad(`Duplicate runtime package id: ${rawPackage.id}`, { path: `${base}.id` });
    packageIds.add(rawPackage.id);
    const bytes = requireBytes(rawPackage.bytes, `${base}.bytes`);
    const payloadId = rawPackage.payloadId ?? `rt-${rawPackage.id}-wasm`;
    addPayload(payloadId, "wasm", rawPackage.mime ?? "application/wasm", bytes);
    deckPackages.push({ id: rawPackage.id, payload: payloadId });
  }
  let glueId = null;
  if (runtime.glue !== undefined && runtime.glue !== null) {
    requireObject(runtime.glue, "runtime.glue");
    const bytes = requireBytes(runtime.glue.bytes, "runtime.glue.bytes");
    glueId = runtime.glue.payloadId ?? "rt-glue-js";
    addPayload(glueId, "glue", runtime.glue.mime ?? "text/javascript", bytes);
  }

  const projectById = new Map(deckProjects.map((project) => [project.id, project]));
  let defaultProject = plan.player.defaultProject;
  if (defaultProject === undefined || defaultProject === null) {
    defaultProject = deckProjects[0].id;
  } else if (!projectById.has(defaultProject)) {
    throw reviewError("unknown_id", `Default project "${defaultProject}" is not in the deck`, { projectId: defaultProject });
  }
  const defaultProjectEntry = projectById.get(defaultProject);
  let defaultClip = plan.player.defaultClip;
  if (defaultClip === undefined || defaultClip === null) {
    defaultClip = defaultProjectEntry.clips[0].id;
  } else if (!defaultProjectEntry.clips.some((clip) => clip.id === defaultClip)) {
    throw reviewError("unknown_id", `Default clip "${defaultClip}" is not in project "${defaultProject}"`, {
      projectId: defaultProject,
      clipId: defaultClip,
    });
  }

  const mergedWarnings = [];
  const seenWarnings = new Set();
  for (const warning of warnings ?? []) {
    if (!isPlainObject(warning)) bad("warnings entries must be objects", { path: "warnings" });
    const key = `${warning.code}|${warning.projectId ?? ""}|${warning.clipId ?? ""}|${warning.message}`;
    if (seenWarnings.has(key)) continue;
    seenWarnings.add(key);
    mergedWarnings.push({
      code: warning.code,
      message: warning.message,
      ...(warning.projectId !== undefined ? { projectId: warning.projectId } : {}),
      ...(warning.clipId !== undefined ? { clipId: warning.clipId } : {}),
    });
  }

  const deck = {
    format: REVIEW_FORMAT,
    version: REVIEW_VERSION,
    wire: REVIEW_WIRE,
    mode: INTERACTIVE_MODE,
    title: plan.title,
    language: plan.language,
    background: plan.background,
    capture: {
      width: plan.capture.width,
      height: plan.capture.height,
      fps: plan.capture.fps,
      stepMs: plan.capture.stepMs,
      camera: {
        scope: plan.capture.camera.scope,
        fit: plan.capture.camera.fit,
        paddingPx: plan.capture.camera.paddingPx,
        explicit: plan.capture.camera.explicit ? { ...plan.capture.camera.explicit, originPx: [...plan.capture.camera.explicit.originPx] } : null,
      },
    },
    player: {
      defaultProject,
      defaultClip,
      loopDefault: plan.player.loopDefault,
      speeds: [...plan.player.speeds],
    },
    projects: deckProjects,
    runtime: {
      profile: runtime.profile ?? "webgpu-then-webgl2",
      jsonAdapter: runtime.jsonAdapter ?? "committed-pkg",
      packages: deckPackages,
      glue: glueId,
    },
    payloads: entries.map((entry) => entry.meta),
    warnings: mergedWarnings,
    annotations: [],
    comparison: null,
  };

  const validated = validateDeck(deck, { limits });
  const payloads = entries.map((entry) => entry.record);
  const summary = summarizeDeck(validated, { limits });
  return { deck: validated, payloads, summary };
}

async function payloadEntryAsync(id, kind, mime, bytes, digestCache) {
  let pending;
  if (digestCache) {
    pending = digestCache.get(bytes);
  }
  if (pending === undefined) {
    const hashing = sha256HexAsync(bytes);
    if (digestCache) {
      pending = hashing.catch((error) => {
        digestCache.delete(bytes);
        throw error;
      });
      digestCache.set(bytes, pending);
    } else {
      pending = hashing;
    }
  }
  const sha256 = await pending;
  return {
    meta: {
      id,
      kind,
      mime,
      byteLength: bytes.length,
      sha256,
      encoding: "base64",
    },
    record: { id, kind, mime, bytes },
  };
}

/**
 * Async twin of `buildReviewDeck` for hosts that compute SHA-256 with
 * WebCrypto. It produces the exact same deck, payloads and summary, awaits an
 * optional `progress` callback between payloads and accepts a `digestCache`
 * so the following HTML assembly can reuse each payload digest.
 */
export async function buildReviewDeckAsync({
  plan,
  projects,
  runtime,
  warnings = [],
  limits = plan?.limits ?? DEFAULT_REVIEW_LIMITS,
  progress,
  digestCache,
} = {}) {
  if (!isPlainObject(plan)) bad("buildReviewDeck requires a normalized plan");
  if (plan.mode !== INTERACTIVE_MODE) {
    throw reviewError("unsupported_mode", "Only interactive live WASM decks can be built", { mode: plan.mode });
  }
  if (!Array.isArray(projects) || projects.length !== plan.inputs.length) {
    bad("projects must align with plan.inputs", {
      expected: plan.inputs.length,
      actual: Array.isArray(projects) ? projects.length : null,
    });
  }
  requireObject(runtime, "runtime");
  if (!Array.isArray(runtime.packages) || runtime.packages.length === 0) {
    bad("runtime.packages must be a non-empty array", { path: "runtime.packages" });
  }

  const entries = [];
  const seenPayloadIds = new Set();
  const report = typeof progress === "function" ? progress : null;
  let totalPayloads = projects.length + runtime.packages.length + (runtime.glue !== undefined && runtime.glue !== null ? 1 : 0);
  for (const project of projects) {
    if (project && Array.isArray(project.textures)) totalPayloads += project.textures.length;
  }
  let completedPayloads = 0;
  async function addPayload(id, kind, mime, bytes) {
    if (seenPayloadIds.has(id)) bad(`Duplicate generated payload id: ${id}`, { id });
    seenPayloadIds.add(id);
    const entry = await payloadEntryAsync(id, kind, mime, requireBytes(bytes, `payload ${id}`), digestCache);
    entries.push(entry);
    completedPayloads += 1;
    await report?.({ completed: completedPayloads, total: totalPayloads, id, kind });
    return entry;
  }

  const deckProjects = [];
  for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
    const project = projects[projectIndex];
    const base = `projects[${projectIndex}]`;
    requireObject(project, base);
    const input = plan.inputs[projectIndex];
    if (project.id !== input.id) {
      bad(`${base}.id "${project.id}" does not match plan input id "${input.id}"`, { path: `${base}.id` });
    }
    requireObject(project.source, `${base}.source`);
    assertProjectSourceMatchesInput(project, input, base);
    requireObject(project.document, `${base}.document`);
    if (project.document.format !== "json" && project.document.format !== "ron") {
      bad(`${base}.document.format must be "json" or "ron"`, { path: `${base}.document.format` });
    }
    if (project.source.documentFormat !== project.document.format) {
      bad(`${base}.document.format "${project.document.format}" does not match source documentFormat "${project.source.documentFormat}"`, {
        path: `${base}.document.format`,
      });
    }
    const documentBytes = new TextEncoder().encode(String(project.document.text ?? ""));
    if (documentBytes.length === 0) bad(`${base}.document.text must not be empty`, { path: `${base}.document.text` });
    const documentPayloadId = `p${projectIndex}-doc`;
    const documentEntry = await addPayload(
      documentPayloadId,
      "document",
      project.document.format === "json" ? "application/json" : "text/plain",
      documentBytes,
    );
    if (project.source.documentSha256 !== documentEntry.meta.sha256) {
      bad(`${base}.source.documentSha256 does not match document bytes`, {
        path: `${base}.source.documentSha256`,
        expected: project.source.documentSha256 ?? null,
        actual: documentEntry.meta.sha256,
      });
    }

    if (!Array.isArray(project.textures)) bad(`${base}.textures must be an array`, { path: `${base}.textures` });
    const deckTextures = [];
    for (let textureIndex = 0; textureIndex < project.textures.length; textureIndex += 1) {
      const texture = project.textures[textureIndex];
      const textureBase = `${base}.textures[${textureIndex}]`;
      requireObject(texture, textureBase);
      const payloadId = `p${projectIndex}-tex${textureIndex}`;
      const bytes = requireBytes(texture.bytes, `${textureBase}.bytes`);
      const textureEntry = await addPayload(payloadId, "texture", texture.mime, bytes);
      deckTextures.push({
        asset: texture.asset,
        mime: texture.mime,
        payload: payloadId,
        width: texture.width ?? 0,
        height: texture.height ?? 0,
        sha256: textureEntry.meta.sha256,
      });
    }

    if (!Array.isArray(project.clips) || project.clips.length === 0) {
      bad(`${base}.clips must be a non-empty array`, { path: `${base}.clips` });
    }
    const deckClips = [];
    for (let clipIndex = 0; clipIndex < project.clips.length; clipIndex += 1) {
      const clip = project.clips[clipIndex];
      const clipBase = `${base}.clips[${clipIndex}]`;
      requireObject(clip, clipBase);
      let camera = clip.camera;
      if (camera === undefined || camera === null) {
        if (plan.capture.camera.fit === "explicit" && plan.capture.camera.explicit) {
          camera = plan.capture.camera.explicit;
        } else {
          bad(`${clipBase}.camera is required for fit "${plan.capture.camera.fit}"`, { path: `${clipBase}.camera` });
        }
      }
      deckClips.push({
        id: clip.id,
        label: clip.label,
        durationMs: clip.durationMs,
        holdMs: clip.holdMs ?? 0,
        looping: clip.looping,
        still: clip.still,
        camera: cloneCamera(camera, `${clipBase}.camera`),
      });
    }

    let portrait = null;
    if (project.portrait !== undefined && project.portrait !== null) {
      requireObject(project.portrait, `${base}.portrait`);
      portrait = {
        clipId: project.portrait.clipId,
        box: Array.isArray(project.portrait.box) ? [...project.portrait.box] : project.portrait.box,
      };
    }

    deckProjects.push({
      id: project.id,
      name: project.name,
      source: {
        kind: project.source.kind,
        path: project.source.path ?? null,
        revision: project.source.revision,
        documentFormat: project.source.documentFormat,
        documentVersion: project.source.documentVersion,
        documentSha256: project.source.documentSha256,
      },
      portrait,
      clips: deckClips,
      document: {
        payload: documentPayloadId,
        format: project.document.format,
        encoding: "utf-8",
      },
      textures: deckTextures,
    });
  }

  const packageIds = new Set();
  const deckPackages = [];
  for (let packageIndex = 0; packageIndex < runtime.packages.length; packageIndex += 1) {
    const rawPackage = runtime.packages[packageIndex];
    const base = `runtime.packages[${packageIndex}]`;
    requireObject(rawPackage, base);
    if (typeof rawPackage.id !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(rawPackage.id)) {
      bad(`${base}.id must be a simple identifier`, { path: `${base}.id` });
    }
    if (packageIds.has(rawPackage.id)) bad(`Duplicate runtime package id: ${rawPackage.id}`, { path: `${base}.id` });
    packageIds.add(rawPackage.id);
    const bytes = requireBytes(rawPackage.bytes, `${base}.bytes`);
    const payloadId = rawPackage.payloadId ?? `rt-${rawPackage.id}-wasm`;
    await addPayload(payloadId, "wasm", rawPackage.mime ?? "application/wasm", bytes);
    deckPackages.push({ id: rawPackage.id, payload: payloadId });
  }
  let glueId = null;
  if (runtime.glue !== undefined && runtime.glue !== null) {
    requireObject(runtime.glue, "runtime.glue");
    const bytes = requireBytes(runtime.glue.bytes, "runtime.glue.bytes");
    glueId = runtime.glue.payloadId ?? "rt-glue-js";
    await addPayload(glueId, "glue", runtime.glue.mime ?? "text/javascript", bytes);
  }

  const projectById = new Map(deckProjects.map((project) => [project.id, project]));
  let defaultProject = plan.player.defaultProject;
  if (defaultProject === undefined || defaultProject === null) {
    defaultProject = deckProjects[0].id;
  } else if (!projectById.has(defaultProject)) {
    throw reviewError("unknown_id", `Default project "${defaultProject}" is not in the deck`, { projectId: defaultProject });
  }
  const defaultProjectEntry = projectById.get(defaultProject);
  let defaultClip = plan.player.defaultClip;
  if (defaultClip === undefined || defaultClip === null) {
    defaultClip = defaultProjectEntry.clips[0].id;
  } else if (!defaultProjectEntry.clips.some((clip) => clip.id === defaultClip)) {
    throw reviewError("unknown_id", `Default clip "${defaultClip}" is not in project "${defaultProject}"`, {
      projectId: defaultProject,
      clipId: defaultClip,
    });
  }

  const mergedWarnings = [];
  const seenWarnings = new Set();
  for (const warning of warnings ?? []) {
    if (!isPlainObject(warning)) bad("warnings entries must be objects", { path: "warnings" });
    const key = `${warning.code}|${warning.projectId ?? ""}|${warning.clipId ?? ""}|${warning.message}`;
    if (seenWarnings.has(key)) continue;
    seenWarnings.add(key);
    mergedWarnings.push({
      code: warning.code,
      message: warning.message,
      ...(warning.projectId !== undefined ? { projectId: warning.projectId } : {}),
      ...(warning.clipId !== undefined ? { clipId: warning.clipId } : {}),
    });
  }

  const deck = {
    format: REVIEW_FORMAT,
    version: REVIEW_VERSION,
    wire: REVIEW_WIRE,
    mode: INTERACTIVE_MODE,
    title: plan.title,
    language: plan.language,
    background: plan.background,
    capture: {
      width: plan.capture.width,
      height: plan.capture.height,
      fps: plan.capture.fps,
      stepMs: plan.capture.stepMs,
      camera: {
        scope: plan.capture.camera.scope,
        fit: plan.capture.camera.fit,
        paddingPx: plan.capture.camera.paddingPx,
        explicit: plan.capture.camera.explicit ? { ...plan.capture.camera.explicit, originPx: [...plan.capture.camera.explicit.originPx] } : null,
      },
    },
    player: {
      defaultProject,
      defaultClip,
      loopDefault: plan.player.loopDefault,
      speeds: [...plan.player.speeds],
    },
    projects: deckProjects,
    runtime: {
      profile: runtime.profile ?? "webgpu-then-webgl2",
      jsonAdapter: runtime.jsonAdapter ?? "committed-pkg",
      packages: deckPackages,
      glue: glueId,
    },
    payloads: entries.map((entry) => entry.meta),
    warnings: mergedWarnings,
    annotations: [],
    comparison: null,
  };

  const validated = validateDeck(deck, { limits });
  const payloads = entries.map((entry) => entry.record);
  const summary = summarizeDeck(validated, { limits });
  return { deck: validated, payloads, summary };
}

export function summarizeDeck(input, options = {}) {
  const limits = options.limits ?? DEFAULT_REVIEW_LIMITS;
  const deck = validateDeck(input, { limits });
  const payloadBytes = deck.payloads.reduce((total, entry) => total + entry.byteLength, 0);
  let textureCount = 0;
  const durations = [];
  for (const project of deck.projects) {
    textureCount += project.textures.length;
    for (const clip of project.clips) {
      durations.push({
        projectId: project.id,
        clipId: clip.id,
        label: clip.label,
        durationMs: clip.durationMs,
        holdMs: clip.holdMs,
        looping: clip.looping,
        still: clip.still,
        camera: {
          scale: clip.camera.scale,
          originPx: [...clip.camera.originPx],
        },
      });
    }
  }
  return {
    format: deck.format,
    version: deck.version,
    mode: deck.mode,
    title: deck.title,
    language: deck.language,
    background: deck.background,
    capture: {
      width: deck.capture.width,
      height: deck.capture.height,
      fps: deck.capture.fps,
      stepMs: deck.capture.stepMs,
      camera: {
        scope: deck.capture.camera.scope,
        fit: deck.capture.camera.fit,
        paddingPx: deck.capture.camera.paddingPx,
        explicit: deck.capture.camera.explicit
          ? { scale: deck.capture.camera.explicit.scale, originPx: [...deck.capture.camera.explicit.originPx] }
          : null,
      },
    },
    counts: {
      projects: deck.projects.length,
      clips: durations.length,
      frames: 0,
      textures: textureCount,
      payloads: deck.payloads.length,
      payloadBytes,
    },
    projects: deck.projects.map((project) => ({
      id: project.id,
      name: project.name,
      source: {
        kind: project.source.kind,
        path: project.source.path,
        revision: project.source.revision,
        documentFormat: project.source.documentFormat,
        documentVersion: project.source.documentVersion,
        documentSha256: project.source.documentSha256,
      },
      clipCount: project.clips.length,
      clips: project.clips.map((clip) => clip.id),
      textureCount: project.textures.length,
    })),
    durations,
    runtime: {
      profile: deck.runtime.profile,
      jsonAdapter: deck.runtime.jsonAdapter,
      packages: deck.runtime.packages.map((entry) => ({ id: entry.id, payload: entry.payload })),
      glue: deck.runtime.glue,
    },
    warnings: deck.warnings.map((warning) => ({ ...warning })),
    payloads: deck.payloads.map((entry) => ({ ...entry })),
  };
}

export function summaryPage(summary, options = {}) {
  const items = Array.isArray(summary?.durations) ? summary.durations : [];
  const cursor = options.cursor === undefined ? 0 : options.cursor;
  const limit = options.limit === undefined ? 50 : options.limit;
  if (!Number.isInteger(cursor) || cursor < 0) bad("cursor must be a non-negative integer", { cursor });
  if (!Number.isInteger(limit) || limit <= 0 || limit > 500) bad("limit must be an integer between 1 and 500", { limit });
  const page = items.slice(cursor, cursor + limit);
  const next = cursor + page.length;
  return {
    cursor,
    limit,
    total: items.length,
    items: page,
    nextCursor: next < items.length ? next : null,
  };
}
