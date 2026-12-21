// Node disk loader for the live Rust WASM Review Player assets.
//
// Reads the committed shell/style/player scripts, the committed JSON adapter
// package and a production-built WebGL2 renderer package, then hands the raw
// parts to the shared browser-safe assembler in `assets.mjs`. Production
// discovery uses only built package locations (the editor dist `webgl2/`
// directory and the crate's `pkg-webgl` directory); tests may point a trusted
// host override at another prebuilt package directory. No local run directory
// is part of the product discovery order and no host path appears in errors.

import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  REVIEW_GPU_MANIFEST,
  REVIEW_JSON_ADAPTER_ARTIFACT,
  REVIEW_PLAYER_FILES,
  REVIEW_WEBGL2_ARTIFACT,
  buildReviewAssets,
  normalizeReviewPackageManifest,
  reviewAssetError,
} from "./assets.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const JSON_ADAPTER_DIR = resolve(REPO_ROOT, "animator/crates/wasm/pkg");

/** Directory names inside the repo that can hold a built WebGL2 package. */
const RENDERER_DISCOVERY_DIRS = Object.freeze([
  resolve(REPO_ROOT, "animator/editor/dist/webgl2"),
  resolve(REPO_ROOT, "animator/crates/wasm-render/pkg-webgl"),
]);

/** Explicit trusted host override (directory holding the prebuilt WebGL2 package). */
export const REVIEW_WEBGL2_PACKAGE_ENV = "AVENGINE_ANIMATOR_REVIEW_WEBGL2_PACKAGE";

function assetFile(relative) {
  return resolve(REPO_ROOT, relative);
}

async function readText(path, component, what) {
  try {
    const text = await readFile(path, "utf8");
    if (text.trim().length === 0) throw reviewAssetError(component, `${what} is empty`);
    return text;
  } catch (error) {
    if (error && typeof error === "object" && error.code === "wasm_package_unavailable") throw error;
    if (error && typeof error === "object" && error.code === "ENOENT") {
      throw reviewAssetError(component, `${what} is missing`);
    }
    throw reviewAssetError(component, `${what} could not be read`);
  }
}

async function readBytes(path, component, what) {
  try {
    const bytes = await readFile(path);
    if (bytes.byteLength === 0) throw reviewAssetError(component, `${what} is empty`);
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "wasm_package_unavailable") throw error;
    if (error && typeof error === "object" && error.code === "ENOENT") {
      throw reviewAssetError(component, `${what} is missing`);
    }
    throw reviewAssetError(component, `${what} could not be read`);
  }
}

async function readOptionalText(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return null;
    throw error;
  }
}

function rendererNames(manifestText) {
  if (manifestText === null) {
    return {
      entry: `${REVIEW_WEBGL2_ARTIFACT}.js`,
      wasm: `${REVIEW_WEBGL2_ARTIFACT}_bg.wasm`,
    };
  }
  const manifest = normalizeReviewPackageManifest(manifestText);
  return { entry: manifest.entry, wasm: manifest.wasm };
}

async function readRendererPackage(directory, strict) {
  const component = "WebGL2 renderer";
  try {
    const manifestText = await readOptionalText(join(directory, REVIEW_GPU_MANIFEST));
    const names = rendererNames(manifestText);
    const glueSource = await readFile(join(directory, names.entry), "utf8");
    const wasmRaw = await readFile(join(directory, names.wasm));
    if (glueSource.trim().length === 0 || wasmRaw.byteLength === 0) {
      throw reviewAssetError(component, "the built package is incomplete");
    }
    return {
      glueSource,
      wasmBytes: new Uint8Array(wasmRaw.buffer, wasmRaw.byteOffset, wasmRaw.byteLength),
    };
  } catch (error) {
    if (strict) {
      if (error && typeof error === "object" && error.code === "wasm_package_unavailable") throw error;
      if (error && typeof error === "object" && error.code === "ENOENT") {
        throw reviewAssetError(component, "the built package is missing required files");
      }
      throw reviewAssetError(component, "the built package could not be read");
    }
    return null;
  }
}

async function loadRenderer(env) {
  const override =
    env && typeof env[REVIEW_WEBGL2_PACKAGE_ENV] === "string"
      ? env[REVIEW_WEBGL2_PACKAGE_ENV].trim()
      : "";
  if (override.length > 0) {
    return readRendererPackage(resolve(override), true);
  }
  for (const directory of RENDERER_DISCOVERY_DIRS) {
    const pkg = await readRendererPackage(directory, false);
    if (pkg !== null) return pkg;
  }
  throw reviewAssetError(
    "WebGL2 renderer",
    "no built WebGL2 package is available in the editor dist or wasm-render package directory",
  );
}

/**
 * Load the complete Review Player asset bundle from disk.
 *
 * @param {{env?: Record<string, string|undefined>, limits?: object}} [options]
 * @returns {Promise<{
 *   shell: string,
 *   style: string,
 *   scripts: {state: string, wasmMode: string, ui: string, bootstrap: string},
 *   runtimeGlue: string,
 *   runtime: {
 *     profile: string,
 *     jsonAdapter: string,
 *     packages: {id: string, bytes: Uint8Array, mime: string}[],
 *     glue: {bytes: Uint8Array, mime: string},
 *   },
 * }>}
 */
export async function loadReviewAssets(options = {}) {
  const env = options.env ?? process.env;
  const [shell, style, state, wasmMode, ui, bootstrap, adapterGlue, adapterWasm, renderer] =
    await Promise.all([
      readText(assetFile(REVIEW_PLAYER_FILES.shell), "Review Player shell", "shell source"),
      readText(assetFile(REVIEW_PLAYER_FILES.style), "Review Player style", "style source"),
      readText(assetFile(REVIEW_PLAYER_FILES.scripts.state), "Review Player state script", "script source"),
      readText(
        assetFile(REVIEW_PLAYER_FILES.scripts.wasmMode),
        "Review Player wasm mode script",
        "script source",
      ),
      readText(assetFile(REVIEW_PLAYER_FILES.scripts.ui), "Review Player UI script", "script source"),
      readText(
        assetFile(REVIEW_PLAYER_FILES.scripts.bootstrap),
        "Review Player bootstrap script",
        "script source",
      ),
      readText(
        join(JSON_ADAPTER_DIR, `${REVIEW_JSON_ADAPTER_ARTIFACT}.js`),
        "JSON adapter",
        "wasm glue source",
      ),
      readBytes(
        join(JSON_ADAPTER_DIR, `${REVIEW_JSON_ADAPTER_ARTIFACT}_bg.wasm`),
        "JSON adapter",
        "wasm bytes",
      ),
      loadRenderer(env),
    ]);

  return buildReviewAssets({
    shell,
    style,
    scripts: { state, wasmMode, ui, bootstrap },
    adapter: { glueSource: adapterGlue, wasmBytes: adapterWasm },
    renderer,
  });
}
