import { reviewError } from "../core/errors.mjs";
import { DEFAULT_REVIEW_LIMITS } from "../core/limits.mjs";
import { DEFAULT_SPEEDS, INTERACTIVE_MODE, normalizeReviewMode, safeRelativePath } from "../core/format.mjs";
import { sha256Hex } from "../core/sha256.mjs";

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const BACKGROUND = /^#[0-9a-fA-F]{6}$/;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function bad(message, details = {}, code = "invalid_argument") {
  throw reviewError(code, message, details);
}

function budget(message, details = {}) {
  throw reviewError("budget_exceeded", message, details);
}

function requireObject(value, path) {
  if (!isPlainObject(value)) bad(`${path} must be an object`, { path });
  return value;
}

function requireString(value, path, { min = 0, max = 4096, pattern, noControl = true } = {}) {
  if (typeof value !== "string") bad(`${path} must be a string`, { path });
  if (value.length < min) bad(`${path} is too short`, { path });
  if (value.length > max) bad(`${path} exceeds ${max} characters`, { path, length: value.length, max });
  if (noControl && CONTROL_CHARS.test(value)) bad(`${path} contains control characters`, { path });
  if (pattern && !pattern.test(value)) bad(`${path} has an invalid value`, { path });
  return value;
}

function requireFinite(value, path, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value)) bad(`${path} must be a finite number`, { path });
  if (integer && !Number.isInteger(value)) bad(`${path} must be an integer`, { path });
  if (value < min) bad(`${path} must be >= ${min}`, { path, value, min });
  if (value > max) bad(`${path} exceeds ${max}`, { path, value, max });
  return value;
}

function requireBoolean(value, path) {
  if (typeof value !== "boolean") bad(`${path} must be a boolean`, { path });
  return value;
}

function normalizeRequestCamera(rawCamera, path) {
  const raw = rawCamera === undefined || rawCamera === null ? {} : requireObject(rawCamera, path);
  const scope = raw.scope === undefined ? "clip" : raw.scope;
  if (scope !== "clip" && scope !== "project") bad(`${path}.scope must be "clip" or "project"`, { path });
  const fit = raw.fit === undefined ? "artwork" : raw.fit;
  if (fit !== "artwork" && fit !== "document" && fit !== "explicit") {
    bad(`${path}.fit must be "artwork", "document" or "explicit"`, { path });
  }
  const paddingPx = raw.paddingPx === undefined ? 16 : requireFinite(raw.paddingPx, `${path}.paddingPx`, { min: 0, max: 4096 });
  let explicit = null;
  if (fit === "explicit") {
    if (!isPlainObject(raw.explicit)) bad(`${path}.explicit is required when fit is "explicit"`, { path });
    const scale = requireFinite(raw.explicit.scale, `${path}.explicit.scale`, { min: 1e-6, max: 1e6 });
    if (!Array.isArray(raw.explicit.originPx) || raw.explicit.originPx.length !== 2) {
      bad(`${path}.explicit.originPx must be [x, y]`, { path });
    }
    const originPx = raw.explicit.originPx.map((entry, index) =>
      requireFinite(entry, `${path}.explicit.originPx[${index}]`, { min: -1e7, max: 1e7 }),
    );
    explicit = { scale, originPx };
  } else if (raw.explicit !== undefined && raw.explicit !== null) {
    requireObject(raw.explicit, `${path}.explicit`);
  }
  return { scope, fit, paddingPx, explicit };
}

function normalizeClipsSelection(rawClips, path, limits) {
  if (rawClips === undefined || rawClips === null) return null;
  if (!Array.isArray(rawClips)) bad(`${path} must be an array`, { path });
  if (rawClips.length === 0) bad(`${path} must not be empty; omit it to select all clips`, { path });
  const seen = new Set();
  const clips = [];
  for (let i = 0; i < rawClips.length; i += 1) {
    const entry = rawClips[i];
    const itemPath = `${path}[${i}]`;
    let id;
    let label;
    let holdMs;
    let looping;
    if (typeof entry === "string") {
      id = requireString(entry, itemPath, { min: 1, max: 128 });
    } else {
      requireObject(entry, itemPath);
      id = requireString(entry.id, `${itemPath}.id`, { min: 1, max: 128 });
      if (entry.label !== undefined && entry.label !== null) {
        label = requireString(entry.label, `${itemPath}.label`, { max: limits.maxNameLength });
      }
      if (entry.holdMs !== undefined && entry.holdMs !== null) {
        holdMs = requireFinite(entry.holdMs, `${itemPath}.holdMs`, { min: 0, max: limits.maxClipDurationMs });
      }
      if (entry.looping !== undefined && entry.looping !== null) {
        looping = requireBoolean(entry.looping, `${itemPath}.looping`);
      }
    }
    if (seen.has(id)) bad(`Duplicate clip id "${id}" in selection`, { path: itemPath, clipId: id });
    seen.add(id);
    const normalized = { id };
    if (label !== undefined) normalized.label = label;
    if (holdMs !== undefined) normalized.holdMs = holdMs;
    if (looping !== undefined) normalized.looping = looping;
    clips.push(normalized);
  }
  return clips;
}

export function normalizeReviewRequest(request, limits = DEFAULT_REVIEW_LIMITS) {
  if (!isPlainObject(request)) bad("Review request must be an object");
  const mode = normalizeReviewMode(request.mode);

  const title = request.title === undefined || request.title === null
    ? "Animation Review"
    : requireString(request.title, "request.title", { max: limits.maxTitleLength });
  const language = request.language === undefined || request.language === null
    ? "en"
    : requireString(request.language, "request.language", { min: 1, max: 64 });
  const backgroundRaw = request.background === undefined || request.background === null
    ? "#F1EEE6"
    : request.background;
  if (typeof backgroundRaw !== "string" || !BACKGROUND.test(backgroundRaw)) {
    bad("request.background must be #RRGGBB", { path: "request.background" });
  }
  const background = backgroundRaw.toUpperCase();

  const rawCapture = request.capture === undefined || request.capture === null
    ? {}
    : requireObject(request.capture, "request.capture");
  const width = rawCapture.width === undefined
    ? 1280
    : requireFinite(rawCapture.width, "request.capture.width", { min: 1, max: Infinity, integer: true });
  const height = rawCapture.height === undefined
    ? 960
    : requireFinite(rawCapture.height, "request.capture.height", { min: 1, max: Infinity, integer: true });
  if (width > limits.maxSide || height > limits.maxSide || width * height > limits.maxPixels) {
    budget("Capture resolution exceeds the resolution budget", {
      width,
      height,
      pixels: width * height,
      maxSide: limits.maxSide,
      maxPixels: limits.maxPixels,
    });
  }
  const fps = rawCapture.fps === undefined
    ? 50
    : requireFinite(rawCapture.fps, "request.capture.fps", { min: 0.1, max: 1000 });
  const camera = normalizeRequestCamera(rawCapture.camera, "request.capture.camera");
  const capture = { width, height, fps, stepMs: 1000 / fps, camera };

  if (!Array.isArray(request.inputs) || request.inputs.length === 0) {
    bad("request.inputs must be a non-empty array", { path: "request.inputs" });
  }
  if (request.inputs.length > limits.maxProjects) {
    budget("Request exceeds the project budget", {
      projects: request.inputs.length,
      maxProjects: limits.maxProjects,
    });
  }
  const usedIds = new Set();
  const inputs = [];
  let explicitClipCount = 0;
  for (let i = 0; i < request.inputs.length; i += 1) {
    const raw = request.inputs[i];
    const path = `request.inputs[${i}]`;
    requireObject(raw, path);
    if (raw.source !== "current" && raw.source !== "project") {
      bad(`${path}.source must be "current" or "project"`, { path: `${path}.source` });
    }
    let inputPath = null;
    if (raw.source === "project") {
      if (typeof raw.path !== "string" || raw.path.length === 0) {
        bad(`${path}.path is required for project inputs`, { path: `${path}.path` });
      }
      try {
        inputPath = safeRelativePath(raw.path);
      } catch (error) {
        throw reviewError(error.code || "path_escape", error.message, { ...error.details, path: `${path}.path` });
      }
      if (inputPath.length > limits.maxPathLength) {
        budget(`${path}.path exceeds the path length budget`, {
          path: `${path}.path`,
          maxPathLength: limits.maxPathLength,
        });
      }
    } else if (raw.path !== undefined && raw.path !== null) {
      bad(`${path}.path must be omitted for the current document`, { path: `${path}.path` });
    }
    let baseRevision;
    if (raw.baseRevision !== undefined && raw.baseRevision !== null) {
      baseRevision = requireFinite(raw.baseRevision, `${path}.baseRevision`, { min: 0, integer: true });
    }
    if (raw.source === "current" && baseRevision === undefined) {
      bad(`${path}.baseRevision is required for the current document`, { path: `${path}.baseRevision` });
    }
    let id = `p${i}`;
    if (raw.id !== undefined && raw.id !== null) {
      id = requireString(raw.id, `${path}.id`, { min: 1, max: 128 });
    }
    if (usedIds.has(id)) bad(`Duplicate input id "${id}"`, { path: `${path}.id`, id });
    usedIds.add(id);
    let name;
    if (raw.name !== undefined && raw.name !== null) {
      name = requireString(raw.name, `${path}.name`, { max: limits.maxNameLength });
    }
    const clips = normalizeClipsSelection(raw.clips, `${path}.clips`, limits);
    if (clips) {
      explicitClipCount += clips.length;
      if (explicitClipCount > limits.maxTotalClips) {
        budget("Request exceeds the clip budget", {
          clips: explicitClipCount,
          maxTotalClips: limits.maxTotalClips,
        });
      }
    }
    const input = { index: i, source: raw.source, id, clips };
    if (name !== undefined) input.name = name;
    if (inputPath !== null) input.path = inputPath;
    if (baseRevision !== undefined) input.baseRevision = baseRevision;
    inputs.push(input);
  }

  const rawPlayer = request.player === undefined || request.player === null
    ? {}
    : requireObject(request.player, "request.player");
  const player = {
    loopDefault: rawPlayer.loopDefault === undefined ? true : requireBoolean(rawPlayer.loopDefault, "request.player.loopDefault"),
    speeds: [...DEFAULT_SPEEDS],
  };
  if (rawPlayer.defaultProject !== undefined && rawPlayer.defaultProject !== null) {
    player.defaultProject = requireString(rawPlayer.defaultProject, "request.player.defaultProject", { min: 1, max: 128 });
  }
  if (rawPlayer.defaultClip !== undefined && rawPlayer.defaultClip !== null) {
    player.defaultClip = requireString(rawPlayer.defaultClip, "request.player.defaultClip", { min: 1, max: 128 });
  }
  if (rawPlayer.speeds !== undefined && rawPlayer.speeds !== null) {
    if (!Array.isArray(rawPlayer.speeds) || rawPlayer.speeds.length === 0) {
      bad("request.player.speeds must be a non-empty array", { path: "request.player.speeds" });
    }
    if (rawPlayer.speeds.length > limits.maxSpeeds) {
      budget("Too many playback speeds", { count: rawPlayer.speeds.length, maxSpeeds: limits.maxSpeeds });
    }
    const seen = new Set();
    player.speeds = rawPlayer.speeds.map((speed, index) => {
      const value = requireFinite(speed, `request.player.speeds[${index}]`, { min: 0.01, max: 1000 });
      if (seen.has(value)) bad("request.player.speeds contains duplicates", { speed: value });
      seen.add(value);
      return value;
    });
  }

  let output = null;
  if (request.output !== undefined && request.output !== null) {
    requireObject(request.output, "request.output");
    if (typeof request.output.path !== "string") bad("request.output.path must be a string", { path: "request.output.path" });
    let outputPath;
    try {
      outputPath = safeRelativePath(request.output.path);
    } catch (error) {
      throw reviewError(error.code || "path_escape", error.message, { ...error.details, path: "request.output.path" });
    }
    if (outputPath.length > limits.maxPathLength) {
      budget("request.output.path exceeds the path length budget", {
        path: "request.output.path",
        maxPathLength: limits.maxPathLength,
      });
    }
    const overwrite = request.output.overwrite === undefined
      ? false
      : requireBoolean(request.output.overwrite, "request.output.overwrite");
    output = { path: outputPath, overwrite };
  }

  return {
    version: 1,
    mode: INTERACTIVE_MODE,
    title,
    language,
    background,
    capture,
    inputs,
    player,
    output,
    limits,
  };
}

function validateFactSource(source, projectPath) {
  requireObject(source, `${projectPath}.source`);
  if (source.kind !== "editor-current" && source.kind !== "mcp-project") {
    bad(`${projectPath}.source.kind must be "editor-current" or "mcp-project"`, { path: `${projectPath}.source.kind` });
  }
  let path = null;
  if (source.path !== undefined && source.path !== null) {
    try {
      path = safeRelativePath(source.path);
    } catch (error) {
      throw reviewError(error.code || "path_escape", error.message, { ...error.details, path: `${projectPath}.source.path` });
    }
  }
  if (source.kind === "mcp-project" && !path) bad(`${projectPath}.source.path is required`, { path: `${projectPath}.source.path` });
  if (source.kind === "editor-current" && path !== null) bad(`${projectPath}.source.path must be null`, { path: `${projectPath}.source.path` });
  const revision = requireFinite(source.revision, `${projectPath}.source.revision`, { min: 0, integer: true });
  const format = source.format ?? source.documentFormat;
  if (format !== "ron" && format !== "json") bad(`${projectPath}.source.format must be "ron" or "json"`, { path: `${projectPath}.source.format` });
  const version = source.version ?? source.documentVersion;
  const documentVersion = requireFinite(version, `${projectPath}.source.version`, { min: 0, integer: true });
  const sha256Raw = source.sha256 ?? source.documentSha256;
  if (typeof sha256Raw !== "string" || !SHA256_HEX.test(sha256Raw.toLowerCase())) {
    bad(`${projectPath}.source.sha256 must be a hex SHA-256`, { path: `${projectPath}.source.sha256` });
  }
  return {
    kind: source.kind,
    path,
    revision,
    documentFormat: format,
    documentVersion,
    documentSha256: sha256Raw.toLowerCase(),
  };
}

function projectSourcePathMatchesInput(inputPath, sourcePath) {
  if (typeof inputPath !== "string" || typeof sourcePath !== "string") return false;
  if (sourcePath === inputPath) return true;
  return sourcePath === `${inputPath}/animator.ron` || sourcePath === `${inputPath}/animator.json`;
}

function assertSourceIdentity(input, source, path) {
  if (input.source === "current") {
    if (source.kind !== "editor-current") {
      bad(`${path}.source.kind must be "editor-current" for the current document`, { path: `${path}.source.kind` });
    }
  } else if (input.source === "project") {
    if (source.kind !== "mcp-project") {
      bad(`${path}.source.kind must be "mcp-project" for a project input`, { path: `${path}.source.kind` });
    }
    if (!projectSourcePathMatchesInput(input.path, source.path)) {
      bad(`${path}.source.path does not match the requested project path`, {
        path: `${path}.source.path`,
        expected: input.path,
        actual: source.path,
      });
    }
  }
  if (input.baseRevision !== undefined && source.revision !== input.baseRevision) {
    throw reviewError("stale_revision", `${path}.source.revision ${source.revision} does not match expected revision ${input.baseRevision}`, {
      path: `${path}.source.revision`,
      expected: input.baseRevision,
      actual: source.revision,
    });
  }
}

export function resolveReviewProjects(plan, facts, options = {}) {
  const limits = options.limits ?? plan.limits ?? DEFAULT_REVIEW_LIMITS;
  const factsProjects = Array.isArray(facts) ? facts : facts && facts.projects;
  if (!Array.isArray(factsProjects)) bad("facts.projects must be an array", { path: "facts.projects" });
  if (factsProjects.length !== plan.inputs.length) {
    bad(`facts.projects length ${factsProjects.length} does not match ${plan.inputs.length} inputs`, {
      expected: plan.inputs.length,
      actual: factsProjects.length,
    });
  }
  let totalClips = 0;
  let totalTextureBytes = 0;
  const resolved = [];
  for (let index = 0; index < plan.inputs.length; index += 1) {
    const input = plan.inputs[index];
    const fact = factsProjects[index];
    const path = `facts.projects[${index}]`;
    requireObject(fact, path);
    if (fact.id !== undefined && fact.id !== null && fact.id !== input.id) {
      bad(`facts.projects[${index}].id "${fact.id}" does not match plan input id "${input.id}"`, {
        path: `${path}.id`,
        expected: input.id,
        actual: fact.id,
      });
    }
    const name = input.name ?? fact.name ?? input.id;
    requireString(name, `${path}.name`, { max: limits.maxNameLength });
    const source = validateFactSource(fact.source, path);
    assertSourceIdentity(input, source, path);

    requireObject(fact.document, `${path}.document`);
    const documentFormat = fact.document.format;
    if (documentFormat !== "ron" && documentFormat !== "json") {
      bad(`${path}.document.format must be "ron" or "json"`, { path: `${path}.document.format` });
    }
    if (documentFormat !== source.documentFormat) {
      bad(`${path}.document.format "${documentFormat}" does not match source format "${source.documentFormat}"`, {
        path: `${path}.document.format`,
      });
    }
    const documentText = requireString(fact.document.text, `${path}.document.text`, { min: 1, max: 256 * 1024 * 1024, noControl: false });
    const documentDigestCache = options.documentDigestCache;
    let documentSha256 = documentDigestCache?.get(documentText);
    if (documentSha256 === undefined) {
      documentSha256 = sha256Hex(new TextEncoder().encode(documentText));
      documentDigestCache?.set(documentText, documentSha256);
    }
    if (documentSha256 !== source.documentSha256) {
      bad(`${path}.document.text does not match source.sha256`, {
        path: `${path}.source.sha256`,
        expected: source.documentSha256,
        actual: documentSha256,
      });
    }
    const document = { format: documentFormat, text: documentText };

    if (!Array.isArray(fact.textures)) bad(`${path}.textures must be an array`, { path: `${path}.textures` });
    const textureAssets = new Set();
    const textures = [];
    for (let textureIndex = 0; textureIndex < fact.textures.length; textureIndex += 1) {
      const rawTexture = fact.textures[textureIndex];
      const texturePath = `${path}.textures[${textureIndex}]`;
      requireObject(rawTexture, texturePath);
      const asset = requireString(rawTexture.asset, `${texturePath}.asset`, { min: 1, max: 256 });
      if (textureAssets.has(asset)) bad(`Duplicate texture asset "${asset}"`, { path: `${texturePath}.asset`, asset });
      textureAssets.add(asset);
      if (rawTexture.mime !== "image/png" && rawTexture.mime !== "image/webp") {
        bad(`${texturePath}.mime must be "image/png" or "image/webp"`, { path: `${texturePath}.mime` });
      }
      if (!(rawTexture.bytes instanceof Uint8Array)) bad(`${texturePath}.bytes must be a Uint8Array`, { path: `${texturePath}.bytes` });
      const width = rawTexture.width === undefined ? 0 : requireFinite(rawTexture.width, `${texturePath}.width`, { min: 0, integer: true });
      const height = rawTexture.height === undefined ? 0 : requireFinite(rawTexture.height, `${texturePath}.height`, { min: 0, integer: true });
      if (width > limits.maxTextureSide || height > limits.maxTextureSide) {
        budget(`Texture "${asset}" exceeds the texture side budget`, {
          projectId: input.id,
          asset,
          width,
          height,
          maxTextureSide: limits.maxTextureSide,
        });
      }
      if (rawTexture.bytes.length > limits.maxTextureBytes) {
        budget(`Texture "${asset}" exceeds the texture byte budget`, {
          projectId: input.id,
          asset,
          bytes: rawTexture.bytes.length,
          maxTextureBytes: limits.maxTextureBytes,
        });
      }
      totalTextureBytes += rawTexture.bytes.length;
      if (totalTextureBytes > limits.maxTotalTextureBytes) {
        budget("Total texture bytes exceed the budget", {
          projectId: input.id,
          asset,
          totalTextureBytes,
          maxTotalTextureBytes: limits.maxTotalTextureBytes,
        });
      }
      textures.push({
        asset,
        mime: rawTexture.mime,
        bytes: rawTexture.bytes,
        width,
        height,
      });
    }

    if (!Array.isArray(fact.clips)) bad(`${path}.clips must be an array`, { path: `${path}.clips` });
    const factClips = new Map();
    for (let clipIndex = 0; clipIndex < fact.clips.length; clipIndex += 1) {
      const rawClip = fact.clips[clipIndex];
      const clipPath = `${path}.clips[${clipIndex}]`;
      requireObject(rawClip, clipPath);
      const clipId = requireString(rawClip.id, `${clipPath}.id`, { min: 1, max: 128 });
      if (factClips.has(clipId)) bad(`Duplicate clip id "${clipId}" in project "${input.id}"`, { path: `${clipPath}.id`, clipId });
      const label = requireString(rawClip.label ?? clipId, `${clipPath}.label`, { max: limits.maxNameLength });
      const durationMs = requireFinite(rawClip.durationMs, `${clipPath}.durationMs`, { min: 0, max: limits.maxClipDurationMs });
      const holdMs = requireFinite(rawClip.holdMs ?? 0, `${clipPath}.holdMs`, { min: 0, max: limits.maxClipDurationMs });
      const looping = requireBoolean(rawClip.looping ?? false, `${clipPath}.looping`);
      const still = requireBoolean(rawClip.still ?? false, `${clipPath}.still`);
      factClips.set(clipId, { id: clipId, label, durationMs, holdMs, looping, still });
    }

    let selectedClips;
    if (input.clips === null) {
      selectedClips = [...factClips.values()];
    } else {
      selectedClips = [];
      for (const selection of input.clips) {
        const factClip = factClips.get(selection.id);
        if (!factClip) {
          throw reviewError("unknown_id", `Clip "${selection.id}" was not found in project "${input.id}"`, {
            projectId: input.id,
            clipId: selection.id,
          });
        }
        selectedClips.push({
          id: factClip.id,
          label: selection.label ?? factClip.label,
          durationMs: factClip.durationMs,
          holdMs: selection.holdMs ?? factClip.holdMs,
          looping: selection.looping ?? factClip.looping,
          still: factClip.still,
        });
      }
    }
    if (selectedClips.length === 0) {
      bad(`Project "${input.id}" resolved to zero clips`, { projectId: input.id });
    }
    totalClips += selectedClips.length;
    if (totalClips > limits.maxTotalClips) {
      budget("Request exceeds the clip budget", {
        projectId: input.id,
        totalClips,
        maxTotalClips: limits.maxTotalClips,
      });
    }

    let portrait = null;
    if (fact.portrait !== undefined && fact.portrait !== null) {
      requireObject(fact.portrait, `${path}.portrait`);
      const portraitClipId = requireString(fact.portrait.clipId, `${path}.portrait.clipId`, { min: 1, max: 128 });
      if (!factClips.has(portraitClipId)) bad(`${path}.portrait.clipId references an unknown clip`, { path: `${path}.portrait.clipId` });
      if (!Array.isArray(fact.portrait.box) || fact.portrait.box.length !== 4) {
        bad(`${path}.portrait.box must be [x, y, w, h]`, { path: `${path}.portrait.box` });
      }
      const box = fact.portrait.box.map((entry, boxIndex) =>
        requireFinite(entry, `${path}.portrait.box[${boxIndex}]`, { min: -1e7, max: 1e7 }),
      );
      if (box[2] < 0 || box[3] < 0) bad(`${path}.portrait.box width/height must be non-negative`, { path: `${path}.portrait.box` });
      portrait = { clipId: portraitClipId, box };
    }

    resolved.push({
      id: input.id,
      name,
      source,
      document,
      textures,
      clips: selectedClips,
      portrait,
    });
  }
  return resolved;
}

export function estimateReview(plan, facts, options = {}) {
  const limits = options.limits ?? plan.limits ?? DEFAULT_REVIEW_LIMITS;
  const runtimeBytes = options.runtimeBytes ?? (facts && facts.runtimeBytes) ?? 0;
  if (!Number.isSafeInteger(runtimeBytes) || runtimeBytes < 0) {
    bad("runtimeBytes must be a non-negative integer", { runtimeBytes });
  }
  const resolvedProjects = resolveReviewProjects(plan, facts, { ...options, limits });
  const warnings = [
    {
      code: "interactive_extractable",
      message: "Interactive review player embeds rig data and textures that recipients can extract.",
    },
  ];
  let documentBytes = 0;
  let textureBytes = 0;
  for (const project of resolvedProjects) {
    documentBytes += new TextEncoder().encode(project.document.text).length;
    for (const texture of project.textures) textureBytes += texture.bytes.length;
  }
  const estimatedBytes = documentBytes + textureBytes + runtimeBytes;
  const base64Bytes = Math.ceil(estimatedBytes / 3) * 4;
  const overheadBytes = 128 * 1024;
  const htmlEstimatedBytes = base64Bytes + overheadBytes;
  if (estimatedBytes > limits.maxHtmlBytes || htmlEstimatedBytes > limits.maxHtmlBytes) {
    budget("Estimated interactive HTML exceeds the HTML byte budget", {
      estimatedBytes,
      htmlEstimatedBytes,
      maxHtmlBytes: limits.maxHtmlBytes,
    });
  }
  return {
    mode: INTERACTIVE_MODE,
    estimatedBytes,
    htmlEstimatedBytes,
    frames: 0,
    warnings,
    resolvedProjects,
  };
}
