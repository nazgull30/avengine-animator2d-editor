import { reviewError } from "./errors.mjs";
import { DEFAULT_REVIEW_LIMITS } from "./limits.mjs";

export const REVIEW_FORMAT = "avengine.animator.review";
export const REVIEW_VERSION = 1;
export const REVIEW_WIRE = 1;
export const INTERACTIVE_MODE = "interactive";
export const PAYLOAD_KINDS = Object.freeze(["document", "texture", "wasm", "glue"]);
export const DEFAULT_SPEEDS = Object.freeze([0.25, 0.5, 1, 2]);

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const PAYLOAD_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const BACKGROUND = /^#[0-9a-fA-F]{6}$/;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function fail(message, details = {}, code = "invalid_deck") {
  throw reviewError(code, message, details);
}

function budget(message, details = {}) {
  throw reviewError("budget_exceeded", message, details);
}

function requireObject(value, path) {
  if (!isPlainObject(value)) fail(`${path} must be an object`, { path });
  return value;
}

function requireString(value, path, { min = 0, max = 4096, pattern, noControl = true } = {}) {
  if (typeof value !== "string") fail(`${path} must be a string`, { path });
  if (value.length < min) fail(`${path} is too short`, { path });
  if (value.length > max) budget(`${path} exceeds ${max} characters`, { path, length: value.length, max });
  if (noControl && CONTROL_CHARS.test(value)) fail(`${path} contains control characters`, { path });
  if (pattern && !pattern.test(value)) fail(`${path} has an invalid value`, { path });
  return value;
}

function requireFinite(value, path, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(`${path} must be a finite number`, { path });
  }
  if (integer && !Number.isInteger(value)) fail(`${path} must be an integer`, { path });
  if (value < min) fail(`${path} must be >= ${min}`, { path, value, min });
  if (value > max) {
    if (max === Infinity) fail(`${path} is out of range`, { path, value });
    budget(`${path} exceeds ${max}`, { path, value, max });
  }
  return value;
}

function requireBoolean(value, path) {
  if (typeof value !== "boolean") fail(`${path} must be a boolean`, { path });
  return value;
}

function requireSha256(value, path) {
  if (typeof value !== "string" || !SHA256_HEX.test(value)) {
    fail(`${path} must be a 64-character lowercase hex SHA-256`, { path });
  }
  return value;
}

function requirePayloadId(value, path) {
  if (typeof value !== "string" || !PAYLOAD_ID.test(value)) {
    fail(`${path} must be a generated payload id`, { path });
  }
  return value;
}

function requireId(value, path) {
  requireString(value, path, { min: 1, max: 128, noControl: true });
  return value;
}

export function normalizeReviewMode(mode) {
  if (mode === undefined || mode === null || mode === "") return INTERACTIVE_MODE;
  if (mode === "wasm" || mode === "interactive") return INTERACTIVE_MODE;
  throw reviewError("unsupported_mode", `Unsupported review mode: ${String(mode)}. Only live WASM (interactive) is supported`, {
    mode,
  });
}

export function safeRelativePath(value) {
  if (typeof value !== "string" || value.length === 0) {
    throw reviewError("invalid_argument", "Path must be a non-empty string");
  }
  if (value.length > 4096) {
    throw reviewError("invalid_argument", "Path is too long");
  }
  if (CONTROL_CHARS.test(value) || value.includes("\u0000")) {
    throw reviewError("invalid_argument", "Path contains control characters");
  }
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.startsWith("\\")) {
    throw reviewError("path_escape", "Absolute paths are not allowed", { path: value });
  }
  if (value.includes("\\")) {
    throw reviewError("path_escape", "Backslashes are not allowed in relative paths", { path: value });
  }
  const segments = value.split("/");
  const normalized = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      throw reviewError("path_escape", "Path traversal is not allowed", { path: value });
    }
    normalized.push(segment);
  }
  if (normalized.length === 0) {
    throw reviewError("invalid_argument", "Path resolves to an empty relative path", { path: value });
  }
  return normalized.join("/");
}

function normalizeCamera(camera, path) {
  requireObject(camera, path);
  const scope = camera.scope;
  if (scope !== "clip" && scope !== "project") {
    fail(`${path}.scope must be "clip" or "project"`, { path });
  }
  const fit = camera.fit;
  if (fit !== "artwork" && fit !== "document" && fit !== "explicit") {
    fail(`${path}.fit must be "artwork", "document" or "explicit"`, { path });
  }
  const paddingPx = camera.paddingPx === undefined
    ? 0
    : requireFinite(camera.paddingPx, `${path}.paddingPx`, { min: 0, max: 4096 });
  let explicit = null;
  if (fit === "explicit") {
    if (!isPlainObject(camera.explicit)) {
      fail(`${path}.explicit is required when fit is "explicit"`, { path });
    }
    const scale = requireFinite(camera.explicit.scale, `${path}.explicit.scale`, { min: 1e-6, max: 1e6 });
    if (!Array.isArray(camera.explicit.originPx) || camera.explicit.originPx.length !== 2) {
      fail(`${path}.explicit.originPx must be [x, y]`, { path });
    }
    const originPx = camera.explicit.originPx.map((entry, index) =>
      requireFinite(entry, `${path}.explicit.originPx[${index}]`, { min: -1e7, max: 1e7 }),
    );
    explicit = { scale, originPx };
  } else if (camera.explicit !== undefined && camera.explicit !== null) {
    requireObject(camera.explicit, `${path}.explicit`);
  }
  return { scope, fit, paddingPx, explicit };
}

function normalizeClipCamera(camera, path) {
  requireObject(camera, path);
  const scale = requireFinite(camera.scale, `${path}.scale`, { min: 1e-6, max: 1e6 });
  if (!Array.isArray(camera.originPx) || camera.originPx.length !== 2) {
    fail(`${path}.originPx must be [x, y]`, { path });
  }
  const originPx = camera.originPx.map((entry, index) =>
    requireFinite(entry, `${path}.originPx[${index}]`, { min: -1e7, max: 1e7 }),
  );
  return { scale, originPx };
}

function cloneJson(value, path) {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (error) {
    fail(`${path} is not JSON serializable: ${error.message}`, { path });
  }
}

export function validateDeck(input, options = {}) {
  const limits = options.limits ?? DEFAULT_REVIEW_LIMITS;
  if (!isPlainObject(input)) fail("Deck must be an object");
  if (input.format !== REVIEW_FORMAT) {
    throw reviewError("unsupported_format", `Unsupported review deck format: ${String(input.format)}`, {
      format: input.format,
      expected: REVIEW_FORMAT,
    });
  }
  if (input.version !== REVIEW_VERSION) {
    throw reviewError("unsupported_format", `Unsupported review deck version: ${String(input.version)}`, {
      version: input.version,
      expected: REVIEW_VERSION,
    });
  }
  if (input.wire !== REVIEW_WIRE) {
    throw reviewError("unsupported_format", `Unsupported review deck wire version: ${String(input.wire)}`, {
      wire: input.wire,
      expected: REVIEW_WIRE,
    });
  }
  if (input.mode !== INTERACTIVE_MODE) {
    throw reviewError("unsupported_mode", `Review deck mode must be "interactive"; GIF mode is not supported`, {
      mode: input.mode,
    });
  }

  const title = requireString(input.title ?? "", "deck.title", { max: limits.maxTitleLength });
  const language = requireString(input.language ?? "en", "deck.language", { min: 1, max: 64 });
  const backgroundRaw = input.background ?? "#F1EEE6";
  if (typeof backgroundRaw !== "string" || !BACKGROUND.test(backgroundRaw)) {
    fail("deck.background must be #RRGGBB", { path: "deck.background" });
  }
  const background = backgroundRaw.toUpperCase();

  requireObject(input.capture, "deck.capture");
  const captureInput = input.capture;
  const width = requireFinite(captureInput.width, "deck.capture.width", { min: 1, max: limits.maxSide, integer: true });
  const height = requireFinite(captureInput.height, "deck.capture.height", { min: 1, max: limits.maxSide, integer: true });
  if (width * height > limits.maxPixels) {
    budget("Capture resolution exceeds the pixel budget", {
      width,
      height,
      pixels: width * height,
      maxPixels: limits.maxPixels,
    });
  }
  const fps = requireFinite(captureInput.fps, "deck.capture.fps", { min: 0.1, max: 1000 });
  const stepMs = requireFinite(captureInput.stepMs, "deck.capture.stepMs", { min: 0.001, max: 100000 });
  const camera = normalizeCamera(captureInput.camera, "deck.capture.camera");
  const capture = { width, height, fps, stepMs, camera };

  if (!Array.isArray(input.projects) || input.projects.length === 0) {
    fail("deck.projects must be a non-empty array", { path: "deck.projects" });
  }
  if (input.projects.length > limits.maxProjects) {
    budget("Deck exceeds the project budget", { projects: input.projects.length, maxProjects: limits.maxProjects });
  }

  const referenced = new Map();
  function reference(id, kind, path) {
    requirePayloadId(id, path);
    if (!referenced.has(id)) referenced.set(id, { kind, path });
    else if (referenced.get(id).kind !== kind) {
      fail(`${path} references payload ${id} with conflicting kind`, { path, id });
    }
    return id;
  }

  const projectIds = new Set();
  const projects = [];
  let totalClips = 0;
  let totalTextures = 0;

  for (let projectIndex = 0; projectIndex < input.projects.length; projectIndex += 1) {
    const rawProject = input.projects[projectIndex];
    const base = `deck.projects[${projectIndex}]`;
    requireObject(rawProject, base);
    if ("gif" in rawProject && rawProject.gif !== undefined) {
      fail(`${base}.gif is not supported in interactive decks`, { path: `${base}.gif` });
    }
    const id = requireId(rawProject.id, `${base}.id`);
    if (projectIds.has(id)) fail(`Duplicate project id: ${id}`, { path: `${base}.id`, id });
    projectIds.add(id);
    const name = requireString(rawProject.name, `${base}.name`, { max: limits.maxNameLength });

    requireObject(rawProject.source, `${base}.source`);
    const rawSource = rawProject.source;
    if (rawSource.kind !== "editor-current" && rawSource.kind !== "mcp-project") {
      fail(`${base}.source.kind must be "editor-current" or "mcp-project"`, { path: `${base}.source.kind` });
    }
    let sourcePath = null;
    if (rawSource.path !== undefined && rawSource.path !== null) {
      try {
        sourcePath = safeRelativePath(rawSource.path);
      } catch (error) {
        fail(`${base}.source.path is not a safe relative path: ${error.message}`, { path: `${base}.source.path` }, error.code);
      }
      if (sourcePath.length > limits.maxPathLength) {
        budget(`${base}.source.path exceeds the path length budget`, { path: `${base}.source.path`, maxPathLength: limits.maxPathLength });
      }
    }
    if (rawSource.kind === "mcp-project" && !sourcePath) {
      fail(`${base}.source.path is required for mcp-project sources`, { path: `${base}.source.path` });
    }
    if (rawSource.kind === "editor-current" && sourcePath !== null) {
      fail(`${base}.source.path must be null for editor-current sources`, { path: `${base}.source.path` });
    }
    const revision = requireFinite(rawSource.revision, `${base}.source.revision`, { min: 0, integer: true });
    if (rawSource.documentFormat !== "ron" && rawSource.documentFormat !== "json") {
      fail(`${base}.source.documentFormat must be "ron" or "json"`, { path: `${base}.source.documentFormat` });
    }
    const documentVersion = requireFinite(rawSource.documentVersion, `${base}.source.documentVersion`, { min: 0, integer: true });
    const documentSha256 = requireSha256(rawSource.documentSha256, `${base}.source.documentSha256`);
    const source = {
      kind: rawSource.kind,
      path: sourcePath,
      revision,
      documentFormat: rawSource.documentFormat,
      documentVersion,
      documentSha256,
    };

    if (!Array.isArray(rawProject.clips) || rawProject.clips.length === 0) {
      fail(`${base}.clips must be a non-empty array`, { path: `${base}.clips` });
    }
    totalClips += rawProject.clips.length;
    if (totalClips > limits.maxTotalClips) {
      budget("Deck exceeds the clip budget", { totalClips, maxTotalClips: limits.maxTotalClips });
    }
    const clipIds = new Set();
    const clips = [];
    for (let clipIndex = 0; clipIndex < rawProject.clips.length; clipIndex += 1) {
      const rawClip = rawProject.clips[clipIndex];
      const clipBase = `${base}.clips[${clipIndex}]`;
      requireObject(rawClip, clipBase);
      if ("gif" in rawClip && rawClip.gif !== undefined) {
        fail(`${clipBase}.gif is not supported in interactive decks`, { path: `${clipBase}.gif` });
      }
      const clipId = requireId(rawClip.id, `${clipBase}.id`);
      if (clipIds.has(clipId)) fail(`Duplicate clip id "${clipId}" in project "${id}"`, { path: `${clipBase}.id`, id: clipId });
      clipIds.add(clipId);
      const label = requireString(rawClip.label, `${clipBase}.label`, { max: limits.maxNameLength });
      const durationMs = requireFinite(rawClip.durationMs, `${clipBase}.durationMs`, {
        min: 0,
        max: limits.maxClipDurationMs,
      });
      const holdMs = requireFinite(rawClip.holdMs ?? 0, `${clipBase}.holdMs`, {
        min: 0,
        max: limits.maxClipDurationMs,
      });
      const looping = requireBoolean(rawClip.looping, `${clipBase}.looping`);
      const still = requireBoolean(rawClip.still, `${clipBase}.still`);
      const clipCamera = normalizeClipCamera(rawClip.camera, `${clipBase}.camera`);
      clips.push({
        id: clipId,
        label,
        durationMs,
        holdMs,
        looping,
        still,
        camera: clipCamera,
      });
    }

    let portrait = null;
    if (rawProject.portrait !== undefined && rawProject.portrait !== null) {
      requireObject(rawProject.portrait, `${base}.portrait`);
      const portraitClipId = requireId(rawProject.portrait.clipId, `${base}.portrait.clipId`);
      if (!clipIds.has(portraitClipId)) {
        fail(`${base}.portrait.clipId references an unknown clip`, { path: `${base}.portrait.clipId`, clipId: portraitClipId });
      }
      if (!Array.isArray(rawProject.portrait.box) || rawProject.portrait.box.length !== 4) {
        fail(`${base}.portrait.box must be [x, y, w, h]`, { path: `${base}.portrait.box` });
      }
      const box = rawProject.portrait.box.map((entry, index) =>
        requireFinite(entry, `${base}.portrait.box[${index}]`, { min: -1e7, max: 1e7 }),
      );
      if (box[2] < 0 || box[3] < 0) fail(`${base}.portrait.box width/height must be non-negative`, { path: `${base}.portrait.box` });
      portrait = { clipId: portraitClipId, box };
    }

    requireObject(rawProject.document, `${base}.document`);
    const rawDocument = rawProject.document;
    if (rawDocument.format !== "json" && rawDocument.format !== "ron") {
      fail(`${base}.document.format must be "json" or "ron"`, { path: `${base}.document.format` });
    }
    if (rawDocument.format !== rawSource.documentFormat) {
      fail(`${base}.document.format "${rawDocument.format}" does not match source.documentFormat "${rawSource.documentFormat}"`, {
        path: `${base}.document.format`,
      });
    }
    if (rawDocument.encoding !== "utf-8") {
      fail(`${base}.document.encoding must be "utf-8"`, { path: `${base}.document.encoding` });
    }
    const document = {
      payload: reference(rawDocument.payload, "document", `${base}.document.payload`),
      format: rawDocument.format,
      encoding: "utf-8",
    };

    if (!Array.isArray(rawProject.textures)) {
      fail(`${base}.textures must be an array`, { path: `${base}.textures` });
    }
    const textureAssets = new Set();
    const textures = [];
    for (let textureIndex = 0; textureIndex < rawProject.textures.length; textureIndex += 1) {
      const rawTexture = rawProject.textures[textureIndex];
      const textureBase = `${base}.textures[${textureIndex}]`;
      requireObject(rawTexture, textureBase);
      const asset = requireString(rawTexture.asset, `${textureBase}.asset`, { min: 1, max: 256 });
      if (textureAssets.has(asset)) {
        fail(`Duplicate texture asset "${asset}" in project "${id}"`, { path: `${textureBase}.asset`, asset });
      }
      textureAssets.add(asset);
      if (rawTexture.mime !== "image/png" && rawTexture.mime !== "image/webp") {
        fail(`${textureBase}.mime must be "image/png" or "image/webp"`, { path: `${textureBase}.mime` });
      }
      const textureWidth = requireFinite(rawTexture.width ?? 0, `${textureBase}.width`, {
        min: 0,
        max: limits.maxTextureSide,
        integer: true,
      });
      const textureHeight = requireFinite(rawTexture.height ?? 0, `${textureBase}.height`, {
        min: 0,
        max: limits.maxTextureSide,
        integer: true,
      });
      const sha256 = requireSha256(rawTexture.sha256, `${textureBase}.sha256`);
      textures.push({
        asset,
        mime: rawTexture.mime,
        payload: reference(rawTexture.payload, "texture", `${textureBase}.payload`),
        width: textureWidth,
        height: textureHeight,
        sha256,
      });
    }
    totalTextures += textures.length;

    projects.push({
      id,
      name,
      source,
      portrait,
      clips,
      document,
      textures,
    });
  }

  requireObject(input.runtime, "deck.runtime");
  const rawRuntime = input.runtime;
  const profile = requireString(rawRuntime.profile ?? "webgpu-then-webgl2", "deck.runtime.profile", { min: 1, max: 64 });
  const jsonAdapter = requireString(rawRuntime.jsonAdapter ?? "committed-pkg", "deck.runtime.jsonAdapter", { min: 1, max: 64 });
  if (!Array.isArray(rawRuntime.packages) || rawRuntime.packages.length === 0) {
    fail("deck.runtime.packages must be a non-empty array", { path: "deck.runtime.packages" });
  }
  const packageIds = new Set();
  const packages = [];
  for (let packageIndex = 0; packageIndex < rawRuntime.packages.length; packageIndex += 1) {
    const rawPackage = rawRuntime.packages[packageIndex];
    const packageBase = `deck.runtime.packages[${packageIndex}]`;
    requireObject(rawPackage, packageBase);
    const packageId = requireString(rawPackage.id, `${packageBase}.id`, { min: 1, max: 64, pattern: /^[A-Za-z0-9._-]+$/ });
    if (packageIds.has(packageId)) fail(`Duplicate runtime package id: ${packageId}`, { path: `${packageBase}.id` });
    packageIds.add(packageId);
    packages.push({
      id: packageId,
      payload: reference(rawPackage.payload, "wasm", `${packageBase}.payload`),
    });
  }
  let glue = null;
  if (rawRuntime.glue !== undefined && rawRuntime.glue !== null) {
    glue = reference(rawRuntime.glue, "glue", "deck.runtime.glue");
  }
  const runtime = { profile, jsonAdapter, packages, glue };

  if (!Array.isArray(input.payloads) || input.payloads.length === 0) {
    fail("deck.payloads must be a non-empty array", { path: "deck.payloads" });
  }
  const payloadMap = new Map();
  const payloads = [];
  let payloadBytes = 0;
  let textureBytes = 0;
  for (let payloadIndex = 0; payloadIndex < input.payloads.length; payloadIndex += 1) {
    const rawPayload = input.payloads[payloadIndex];
    const base = `deck.payloads[${payloadIndex}]`;
    requireObject(rawPayload, base);
    const id = requirePayloadId(rawPayload.id, `${base}.id`);
    if (payloadMap.has(id)) fail(`Duplicate payload id: ${id}`, { path: `${base}.id`, id });
    if (!PAYLOAD_KINDS.includes(rawPayload.kind)) {
      fail(`${base}.kind must be one of ${PAYLOAD_KINDS.join(", ")}`, { path: `${base}.kind` });
    }
    const mime = requireString(rawPayload.mime, `${base}.mime`, { min: 1, max: 100 });
    const byteLength = requireFinite(rawPayload.byteLength, `${base}.byteLength`, { min: 0, integer: true });
    const sha256 = requireSha256(rawPayload.sha256, `${base}.sha256`);
    if (rawPayload.encoding !== "base64") {
      fail(`${base}.encoding must be "base64"`, { path: `${base}.encoding` });
    }
    if (rawPayload.kind === "texture" && byteLength > limits.maxTextureBytes) {
      budget(`Texture payload ${id} exceeds the texture byte budget`, {
        payload: id,
        byteLength,
        maxTextureBytes: limits.maxTextureBytes,
      });
    }
    if (rawPayload.kind === "texture") textureBytes += byteLength;
    payloadBytes += byteLength;
    const entry = { id, kind: rawPayload.kind, mime, byteLength, sha256, encoding: "base64" };
    payloadMap.set(id, entry);
    payloads.push(entry);
  }
  if (textureBytes > limits.maxTotalTextureBytes) {
    budget("Total texture bytes exceed the budget", {
      textureBytes,
      maxTotalTextureBytes: limits.maxTotalTextureBytes,
    });
  }
  if (payloadBytes > limits.maxHtmlBytes) {
    budget("Payload bytes exceed the HTML budget", { payloadBytes, maxHtmlBytes: limits.maxHtmlBytes });
  }
  for (const [id, info] of referenced) {
    const entry = payloadMap.get(id);
    if (!entry) fail(`Payload "${id}" referenced at ${info.path} is missing from deck.payloads`, { id, path: info.path });
    if (entry.kind !== info.kind) {
      fail(`Payload "${id}" has kind "${entry.kind}" but ${info.path} expects "${info.kind}"`, {
        id,
        expectedKind: info.kind,
        actualKind: entry.kind,
      });
    }
  }
  for (const entry of payloads) {
    if (!referenced.has(entry.id)) {
      fail(`Payload "${entry.id}" is not referenced by the deck`, { id: entry.id });
    }
  }

  for (const project of projects) {
    const documentPayload = payloadMap.get(project.document.payload);
    if (!documentPayload) continue;
    if (project.source.documentSha256 !== documentPayload.sha256) {
      fail(`Document payload for project "${project.id}" does not match source.documentSha256`, {
        projectId: project.id,
        payload: project.document.payload,
        expected: project.source.documentSha256,
        actual: documentPayload.sha256,
      });
    }
  }

  const rawPlayer = input.player === undefined ? {} : requireObject(input.player, "deck.player");
  let defaultProject = rawPlayer.defaultProject;
  if (defaultProject === undefined || defaultProject === null) defaultProject = projects[0].id;
  requireString(defaultProject, "deck.player.defaultProject", { min: 1, max: 128 });
  const defaultProjectEntry = projects.find((project) => project.id === defaultProject);
  if (!defaultProjectEntry) fail("deck.player.defaultProject references an unknown project", { defaultProject });
  let defaultClip = rawPlayer.defaultClip;
  if (defaultClip === undefined || defaultClip === null) defaultClip = defaultProjectEntry.clips[0].id;
  requireString(defaultClip, "deck.player.defaultClip", { min: 1, max: 128 });
  if (!defaultProjectEntry.clips.some((clip) => clip.id === defaultClip)) {
    fail("deck.player.defaultClip references an unknown clip", { defaultProject, defaultClip });
  }
  const loopDefault = rawPlayer.loopDefault === undefined ? true : requireBoolean(rawPlayer.loopDefault, "deck.player.loopDefault");
  let speeds;
  if (rawPlayer.speeds === undefined) {
    speeds = [...DEFAULT_SPEEDS];
  } else {
    if (!Array.isArray(rawPlayer.speeds) || rawPlayer.speeds.length === 0) {
      fail("deck.player.speeds must be a non-empty array", { path: "deck.player.speeds" });
    }
    if (rawPlayer.speeds.length > limits.maxSpeeds) {
      budget("Too many playback speeds", { count: rawPlayer.speeds.length, maxSpeeds: limits.maxSpeeds });
    }
    speeds = [];
    const seen = new Set();
    for (let i = 0; i < rawPlayer.speeds.length; i += 1) {
      const speed = requireFinite(rawPlayer.speeds[i], `deck.player.speeds[${i}]`, { min: 0.01, max: 1000 });
      if (seen.has(speed)) fail("deck.player.speeds contains duplicates", { speed });
      seen.add(speed);
      speeds.push(speed);
    }
  }
  const player = { defaultProject, defaultClip, loopDefault, speeds };

  let warnings = [];
  if (input.warnings !== undefined) {
    if (!Array.isArray(input.warnings)) fail("deck.warnings must be an array", { path: "deck.warnings" });
    if (input.warnings.length > 10000) budget("Too many deck warnings", { count: input.warnings.length });
    for (let i = 0; i < input.warnings.length; i += 1) {
      const rawWarning = input.warnings[i];
      const base = `deck.warnings[${i}]`;
      requireObject(rawWarning, base);
      const code = requireString(rawWarning.code, `${base}.code`, { min: 1, max: 100 });
      const message = requireString(rawWarning.message, `${base}.message`, { min: 1, max: 2000 });
      const warning = { code, message };
      if (rawWarning.projectId !== undefined && rawWarning.projectId !== null) {
        const projectId = requireString(rawWarning.projectId, `${base}.projectId`, { min: 1, max: 128 });
        const project = projects.find((candidate) => candidate.id === projectId);
        if (!project) fail(`${base}.projectId references an unknown project`, { path: `${base}.projectId`, projectId });
        warning.projectId = projectId;
        if (rawWarning.clipId !== undefined && rawWarning.clipId !== null) {
          const clipId = requireString(rawWarning.clipId, `${base}.clipId`, { min: 1, max: 128 });
          if (!project.clips.some((clip) => clip.id === clipId)) {
            fail(`${base}.clipId references an unknown clip`, { path: `${base}.clipId`, projectId, clipId });
          }
          warning.clipId = clipId;
        }
      } else if (rawWarning.clipId !== undefined && rawWarning.clipId !== null) {
        fail(`${base}.clipId requires projectId`, { path: `${base}.clipId` });
      }
      warnings.push(warning);
    }
  }

  let annotations = [];
  if (input.annotations !== undefined) {
    if (!Array.isArray(input.annotations)) fail("deck.annotations must be an array", { path: "deck.annotations" });
    annotations = cloneJson(input.annotations, "deck.annotations");
  }
  let comparison = null;
  if (input.comparison !== undefined && input.comparison !== null) {
    if (!isPlainObject(input.comparison)) fail("deck.comparison must be null or an object", { path: "deck.comparison" });
    comparison = cloneJson(input.comparison, "deck.comparison");
  }

  return {
    format: REVIEW_FORMAT,
    version: REVIEW_VERSION,
    wire: REVIEW_WIRE,
    mode: INTERACTIVE_MODE,
    title,
    language,
    background,
    capture,
    player,
    projects,
    runtime,
    payloads,
    warnings,
    annotations,
    comparison,
  };
}
