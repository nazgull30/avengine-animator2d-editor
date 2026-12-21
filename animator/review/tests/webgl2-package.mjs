// Test-only helpers for locating the live Review Player's WebGL2 renderer package.
//
// Product discovery lives in `builder/assets.node.mjs` and never reads run directories:
// it checks the explicit host override, then `animator/editor/dist/webgl2`, then
// `animator/crates/wasm-render/pkg-webgl`. Tests either use that production
// loader directly or pass a trusted prebuilt package through the documented
// override. The older browser-test override name is accepted as an alias here.

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { REVIEW_WEBGL2_PACKAGE_ENV, loadReviewAssets } from "../builder/assets.node.mjs";

export const REVIEW_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const WEBGL2_PACKAGE_ENV = REVIEW_WEBGL2_PACKAGE_ENV;
export const LEGACY_WEBGL2_PACKAGE_ENV = "AVENGINE_ANIMATOR_REVIEW_RENDER_PKG";
export const PRODUCTION_WEBGL2_DIRS = Object.freeze([
  "animator/editor/dist/webgl2",
  "animator/crates/wasm-render/pkg-webgl",
]);
export const OFFICIAL_WEBGL2_DIR = "animator/crates/wasm-render/pkg-webgl";

const PACKAGE_ARTIFACTS = Object.freeze([
  "avengine_animator_wasm_render.js",
  "avengine_animator_wasm_render_bg.wasm",
]);

function hasPackageFiles(directory) {
  return PACKAGE_ARTIFACTS.every((name) => existsSync(join(directory, name)));
}

/** Normalize the explicit test override without mutating the caller's env. */
export function normalizeTestReviewEnv(env = process.env) {
  const normalized = { ...env };
  const explicit =
    typeof normalized[WEBGL2_PACKAGE_ENV] === "string" ? normalized[WEBGL2_PACKAGE_ENV].trim() : "";
  const legacy =
    typeof normalized[LEGACY_WEBGL2_PACKAGE_ENV] === "string"
      ? normalized[LEGACY_WEBGL2_PACKAGE_ENV].trim()
      : "";
  if (!explicit && legacy) normalized[WEBGL2_PACKAGE_ENV] = legacy;
  return normalized;
}

/** First complete production-built package in the loader's documented order. */
export function resolveProductionWebgl2Dir(root = REVIEW_ROOT) {
  for (const relative of PRODUCTION_WEBGL2_DIRS) {
    const directory = resolve(root, relative);
    if (hasPackageFiles(directory)) return directory;
  }
  return null;
}

/** Directory selected by an explicit override or production discovery. */
export function resolveTestWebgl2Dir({ env = process.env, root = REVIEW_ROOT } = {}) {
  const normalized = normalizeTestReviewEnv(env);
  const explicit =
    typeof normalized[WEBGL2_PACKAGE_ENV] === "string" ? normalized[WEBGL2_PACKAGE_ENV].trim() : "";
  if (explicit) return resolve(explicit);
  return resolveProductionWebgl2Dir(root);
}

/** Like resolveTestWebgl2Dir but throws an actionable message when missing. */
export function requireTestWebgl2Dir(options = {}) {
  const directory = resolveTestWebgl2Dir(options);
  if (directory) return directory;
  throw new Error(
    `no built WebGL2 Review Player package is available under ${PRODUCTION_WEBGL2_DIRS.join(" or ")}; ` +
      `build it with animator/crates/wasm-render/build-webgl.sh or set ${WEBGL2_PACKAGE_ENV} ` +
      `(legacy ${LEGACY_WEBGL2_PACKAGE_ENV}) to a prebuilt package directory`,
  );
}

/** Load complete Review Player assets through the production Node loader. */
export async function loadTestReviewAssets({ env = process.env } = {}) {
  try {
    return await loadReviewAssets({ env: normalizeTestReviewEnv(env) });
  } catch (error) {
    const detail = error && typeof error.message === "string" ? error.message : String(error);
    const failure = new Error(
      `no usable built WebGL2 Review Player package: ${detail}. ` +
        `Build animator/crates/wasm-render/pkg-webgl (build-webgl.sh) or animator/editor/dist/webgl2, ` +
        `or set ${WEBGL2_PACKAGE_ENV} (legacy ${LEGACY_WEBGL2_PACKAGE_ENV}) to a prebuilt package directory.`,
    );
    if (error && typeof error === "object" && error.code) failure.code = error.code;
    throw failure;
  }
}

/** Return the renderer package from a loadReviewAssets() result. */
export function rendererPackageFromAssets(assets) {
  const renderer = assets.runtime.packages.find((entry) => entry.id === "render-webgl2");
  if (!renderer) throw new Error("loaded Review Player assets contain no WebGL2 renderer package");
  return renderer;
}
