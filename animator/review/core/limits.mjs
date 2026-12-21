import { reviewError } from "./errors.mjs";

const MIB = 1024 * 1024;

export const DEFAULT_REVIEW_LIMITS = Object.freeze({
  maxProjects: 32,
  maxTotalClips: 512,
  maxSide: 2048,
  maxPixels: 4194304,
  maxHtmlBytes: 256 * MIB,
  maxTextureBytes: 32 * MIB,
  maxTextureSide: 2048,
  maxTotalTextureBytes: 128 * MIB,
  maxConcurrentJobs: 2,
  jobTtlMs: 15 * 60 * 1000,
  maxJobRuntimeMs: 10 * 60 * 1000,
  cancelGraceMs: 5000,
  maxPathLength: 1024,
  maxTitleLength: 200,
  maxNameLength: 200,
  maxClipDurationMs: 24 * 60 * 60 * 1000,
  maxSpeeds: 12,
});

const ENV_KEYS = Object.freeze({
  AVENGINE_ANIMATOR_REVIEW_MAX_PROJECTS: "maxProjects",
  AVENGINE_ANIMATOR_REVIEW_MAX_TOTAL_CLIPS: "maxTotalClips",
  AVENGINE_ANIMATOR_REVIEW_MAX_SIDE: "maxSide",
  AVENGINE_ANIMATOR_REVIEW_MAX_PIXELS: "maxPixels",
  AVENGINE_ANIMATOR_REVIEW_MAX_HTML_BYTES: "maxHtmlBytes",
  AVENGINE_ANIMATOR_REVIEW_MAX_TEXTURE_BYTES: "maxTextureBytes",
  AVENGINE_ANIMATOR_REVIEW_MAX_TEXTURE_SIDE: "maxTextureSide",
  AVENGINE_ANIMATOR_REVIEW_MAX_TOTAL_TEXTURE_BYTES: "maxTotalTextureBytes",
  AVENGINE_ANIMATOR_REVIEW_MAX_CONCURRENT_JOBS: "maxConcurrentJobs",
  AVENGINE_ANIMATOR_REVIEW_JOB_TTL_MS: "jobTtlMs",
  AVENGINE_ANIMATOR_REVIEW_MAX_JOB_RUNTIME_MS: "maxJobRuntimeMs",
  AVENGINE_ANIMATOR_REVIEW_CANCEL_GRACE_MS: "cancelGraceMs",
  AVENGINE_ANIMATOR_REVIEW_MAX_PATH_LENGTH: "maxPathLength",
});

function assertPositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw reviewError("invalid_argument", `Limit ${name} must be a positive integer`, { name, value });
  }
  return value;
}

export function resolveReviewLimits(env = {}, overrides = {}) {
  const limits = { ...DEFAULT_REVIEW_LIMITS };

  if (env && typeof env === "object") {
    const rawJson = env.AVENGINE_ANIMATOR_REVIEW_LIMITS;
    if (typeof rawJson === "string" && rawJson.trim() !== "") {
      let parsed;
      try {
        parsed = JSON.parse(rawJson);
      } catch (error) {
        throw reviewError("invalid_argument", `Invalid AVENGINE_ANIMATOR_REVIEW_LIMITS JSON: ${error.message}`);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw reviewError("invalid_argument", "AVENGINE_ANIMATOR_REVIEW_LIMITS must be a JSON object");
      }
      for (const [key, value] of Object.entries(parsed)) {
        if (!(key in limits)) {
          throw reviewError("invalid_argument", `Unknown review limit: ${key}`);
        }
        limits[key] = assertPositiveInteger(value, key);
      }
    }
    for (const [envKey, key] of Object.entries(ENV_KEYS)) {
      const raw = env[envKey];
      if (raw === undefined || raw === null || raw === "") continue;
      if (!/^\d+$/.test(String(raw).trim())) {
        throw reviewError("invalid_argument", `${envKey} must be a positive integer`, { env: envKey });
      }
      limits[key] = assertPositiveInteger(Number(String(raw).trim()), envKey);
    }
  }

  if (overrides && typeof overrides === "object") {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) continue;
      if (!(key in limits)) {
        throw reviewError("invalid_argument", `Unknown review limit: ${key}`);
      }
      limits[key] = assertPositiveInteger(value, key);
    }
  }

  for (const key of Object.keys(DEFAULT_REVIEW_LIMITS)) {
    assertPositiveInteger(limits[key], key);
  }
  return limits;
}

export function describeReviewLimits(limits = DEFAULT_REVIEW_LIMITS) {
  return { ...limits };
}
