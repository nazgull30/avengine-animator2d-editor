// Shared, browser-safe assembly of the live Rust WASM Review Player assets.
//
// Both the standalone MCP loader (`assets.node.mjs`) and the editor bundle
// (`editor/src/review/browserAssets.ts`) use this module so the player shell,
// player scripts, embedded JSON adapter and WebGL2 renderer package are
// packaged identically. It has no Node imports: strings and byte arrays are
// supplied by the host and transformed into the exact `assets` / `runtime`
// shape consumed by `assembleReviewHtml` and `buildReviewDeck`.
//
// Scope is live Rust WASM only: one JSON adapter package and one WebGL2
// renderer package, one inline runtime glue source, no GIF assets, no second
// renderer package (no duplicate wasm payloads) and no external fetches from
// the generated player.

import { reviewError } from "../core/errors.mjs";
import { buildRuntimeScript, isWasmBindgenGlue } from "./wasm-inline.mjs";

/** Committed Review Player files, relative to the repository root. */
export const REVIEW_PLAYER_FILES = Object.freeze({
  shell: "animator/review/assets/shell.html",
  style: "animator/review/assets/deck.css",
  scripts: Object.freeze({
    state: "animator/review/assets/player/state.js",
    wasmMode: "animator/review/assets/player/wasm-mode.js",
    ui: "animator/review/assets/player/ui.js",
    bootstrap: "animator/review/assets/player/bootstrap.js",
  }),
});

/** Required player script keys in the deck execution order. */
export const REVIEW_REQUIRED_SCRIPTS = Object.freeze(["state", "wasmMode", "ui", "bootstrap"]);

/** Runtime package ids agreed with the player's `wasm-mode.js`. */
export const REVIEW_RUNTIME = Object.freeze({
  profile: "webgpu-then-webgl2",
  jsonAdapter: "committed-pkg",
  adapterPackageId: "adapter",
  rendererPackageId: "render-webgl2",
  adapterAlias: "adapter",
  rendererAlias: "renderer",
});

/** wasm-bindgen artifact names of the two embedded packages. */
export const REVIEW_JSON_ADAPTER_ARTIFACT = "avengine_animator_wasm";
export const REVIEW_WEBGL2_ARTIFACT = "avengine_animator_wasm_render";

/** Manifest emitted beside the built WebGL2 package by the editor build. */
export const REVIEW_GPU_MANIFEST = "manifest.json";
export const REVIEW_GPU_MANIFEST_VERSION = 1;

/** Error helper: names the component, never a host path. */
export function reviewAssetError(component, reason) {
  const label = String(component || "Review player asset");
  return reviewError("wasm_package_unavailable", `${label} is unavailable: ${reason}`, {
    component: label,
  });
}

/** Cache of WebAssembly.validate results keyed by the exact byte array instance. */
const wasmValidationCache = new WeakMap();

/**
 * Validate real WebAssembly module bytes once per byte-array instance. Throws a
 * path-free `wasm_package_unavailable` error naming the component when the
 * bytes are empty or not a valid WebAssembly module.
 *
 * @param {Uint8Array} bytes
 * @param {string} [component]
 * @returns {Uint8Array}
 */
export function validateRuntimeWasmBytes(bytes, component = "Review runtime package") {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw reviewAssetError(component, "wasm bytes are missing or empty");
  }
  let valid = wasmValidationCache.get(bytes);
  if (valid === undefined) {
    try {
      valid =
        typeof WebAssembly === "object" &&
        typeof WebAssembly.validate === "function" &&
        WebAssembly.validate(bytes) === true;
    } catch {
      valid = false;
    }
    wasmValidationCache.set(bytes, valid);
  }
  if (!valid) {
    throw reviewAssetError(component, "wasm bytes are not a valid WebAssembly module");
  }
  return bytes;
}

function requireText(value, component, what) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw reviewAssetError(component, `${what} is missing or empty`);
  }
  return value;
}

function requireBytes(value, component, what) {
  let bytes = null;
  if (value instanceof Uint8Array) bytes = value;
  else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
  else if (ArrayBuffer.isView(value)) {
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (!bytes || bytes.byteLength === 0) {
    throw reviewAssetError(component, `${what} is missing or empty`);
  }
  return bytes;
}

function requirePlainObject(value, component, what) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw reviewAssetError(component, `${what} is missing`);
  }
  return value;
}

/**
 * Build the inline runtime glue and the runtime package table from raw package
 * parts. Exactly one JSON adapter and one WebGL2 renderer are accepted, so a
 * deck never carries duplicate wasm payloads.
 *
 * @param {{
 *   adapter?: {glueSource?: string, wasmBytes?: Uint8Array},
 *   renderer?: {glueSource?: string, wasmBytes?: Uint8Array},
 *   profile?: string,
 *   jsonAdapter?: string,
 * }} [input]
 * @returns {{
 *   runtimeGlue: string,
 *   runtime: {
 *     profile: string,
 *     jsonAdapter: string,
 *     packages: {id: string, bytes: Uint8Array, mime: string}[],
 *     glue: {bytes: Uint8Array, mime: string},
 *   },
 * }}
 */
export function buildReviewRuntime(input = {}) {
  const adapter = requirePlainObject(input.adapter, "JSON adapter", "wasm package");
  const renderer = requirePlainObject(input.renderer, "WebGL2 renderer", "wasm package");
  const adapterGlue = requireText(adapter.glueSource, "JSON adapter", "wasm glue source");
  const rendererGlue = requireText(renderer.glueSource, "WebGL2 renderer", "wasm glue source");
  const adapterBytes = validateRuntimeWasmBytes(
    requireBytes(adapter.wasmBytes, "JSON adapter", "wasm bytes"),
    "JSON adapter",
  );
  const rendererBytes = validateRuntimeWasmBytes(
    requireBytes(renderer.wasmBytes, "WebGL2 renderer", "wasm bytes"),
    "WebGL2 renderer",
  );

  if (!isWasmBindgenGlue(adapterGlue)) {
    throw reviewAssetError("JSON adapter", "wasm glue is not wasm-bindgen --target web glue");
  }
  if (!isWasmBindgenGlue(rendererGlue)) {
    throw reviewAssetError("WebGL2 renderer", "wasm glue is not wasm-bindgen --target web glue");
  }

  let runtimeGlue;
  try {
    runtimeGlue = buildRuntimeScript({
      adapter: {
        key: REVIEW_RUNTIME.adapterPackageId,
        alias: REVIEW_RUNTIME.adapterAlias,
        glueSource: adapterGlue,
        label: "JSON adapter",
      },
      renderer: {
        key: REVIEW_RUNTIME.rendererPackageId,
        alias: REVIEW_RUNTIME.rendererAlias,
        glueSource: rendererGlue,
        label: "WebGL2 renderer",
      },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw reviewAssetError("Review player runtime glue", `the inline glue transform failed (${detail})`);
  }

  const packages = [
    {
      id: REVIEW_RUNTIME.adapterPackageId,
      bytes: adapterBytes,
      mime: "application/wasm",
    },
    {
      id: REVIEW_RUNTIME.rendererPackageId,
      bytes: rendererBytes,
      mime: "application/wasm",
    },
  ];
  const seen = new Set();
  for (const entry of packages) {
    if (seen.has(entry.id)) {
      throw reviewAssetError("Review player runtime packages", "duplicate package ids were supplied");
    }
    seen.add(entry.id);
  }

  return {
    runtimeGlue,
    runtime: {
      profile: typeof input.profile === "string" && input.profile ? input.profile : REVIEW_RUNTIME.profile,
      jsonAdapter:
        typeof input.jsonAdapter === "string" && input.jsonAdapter
          ? input.jsonAdapter
          : REVIEW_RUNTIME.jsonAdapter,
      packages,
      glue: {
        bytes: new TextEncoder().encode(runtimeGlue),
        mime: "text/javascript",
      },
    },
  };
}

/**
 * Assemble the complete asset bundle for `assembleReviewHtml`.
 *
 * @param {{
 *   shell?: string,
 *   style?: string,
 *   scripts?: {state?: string, wasmMode?: string, ui?: string, bootstrap?: string},
 *   adapter?: {glueSource?: string, wasmBytes?: Uint8Array},
 *   renderer?: {glueSource?: string, wasmBytes?: Uint8Array},
 *   profile?: string,
 *   jsonAdapter?: string,
 * }} [input]
 * @returns {{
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
 * }}
 */
export function buildReviewAssets(input = {}) {
  const shell = requireText(input.shell, "Review Player shell", "shell source");
  const style = requireText(input.style, "Review Player style", "style source");
  const scriptsInput = requirePlainObject(input.scripts, "Review Player scripts", "player scripts");
  if (scriptsInput.gifMode !== undefined || scriptsInput.encoder !== undefined) {
    throw reviewError("invalid_argument", "GIF player assets are not supported", {
      path: scriptsInput.gifMode !== undefined ? "scripts.gifMode" : "scripts.encoder",
    });
  }
  const scripts = {};
  for (const key of REVIEW_REQUIRED_SCRIPTS) {
    const label =
      key === "state"
        ? "Review Player state script"
        : key === "wasmMode"
          ? "Review Player wasm mode script"
          : key === "ui"
            ? "Review Player UI script"
            : "Review Player bootstrap script";
    scripts[key] = requireText(scriptsInput[key], label, "script source");
  }
  const runtimeParts = buildReviewRuntime({
    adapter: input.adapter,
    renderer: input.renderer,
    profile: input.profile,
    jsonAdapter: input.jsonAdapter,
  });
  return {
    shell,
    style,
    scripts,
    runtimeGlue: runtimeParts.runtimeGlue,
    runtime: runtimeParts.runtime,
  };
}

function safePackageFileName(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 200 &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) &&
    name !== ".." &&
    !name.endsWith("..")
  );
}

/**
 * Validate the WebGL2 package manifest emitted under the editor's `webgl2/`
 * directory. Only file names and descriptors are inspected; file bytes stay
 * separate.
 *
 * @param {string|object} input
 * @returns {{format: number, entry: string, wasm: string, files: {name: string, bytes: number, sha256: string}[]}}
 */
export function normalizeReviewPackageManifest(input) {
  const component = "WebGL2 renderer package manifest";
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch {
      throw reviewAssetError(component, "the manifest is not valid JSON");
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw reviewAssetError(component, "the manifest is not an object");
  }
  if (value.format !== REVIEW_GPU_MANIFEST_VERSION) {
    throw reviewAssetError(component, `unsupported manifest format ${JSON.stringify(value.format)}`);
  }
  if (!safePackageFileName(value.entry)) {
    throw reviewAssetError(component, "the manifest entry name is not a safe file name");
  }
  if (!safePackageFileName(value.wasm)) {
    throw reviewAssetError(component, "the manifest wasm name is not a safe file name");
  }
  if (!Array.isArray(value.files) || value.files.length === 0) {
    throw reviewAssetError(component, "the manifest lists no files");
  }
  const files = [];
  const names = new Set();
  for (const file of value.files) {
    if (!file || typeof file !== "object" || !safePackageFileName(file.name)) {
      throw reviewAssetError(component, "the manifest lists an unsafe file name");
    }
    if (names.has(file.name)) {
      throw reviewAssetError(component, "the manifest lists a duplicate file name");
    }
    names.add(file.name);
    files.push({
      name: file.name,
      bytes: Number.isSafeInteger(file.bytes) && file.bytes >= 0 ? file.bytes : 0,
      sha256: typeof file.sha256 === "string" ? file.sha256 : "",
    });
  }
  if (!names.has(value.entry) || !names.has(value.wasm)) {
    throw reviewAssetError(component, "the manifest does not list its entry and wasm files");
  }
  return { format: REVIEW_GPU_MANIFEST_VERSION, entry: value.entry, wasm: value.wasm, files };
}

function normalizeBaseUrl(baseUrl) {
  if (baseUrl instanceof URL) {
    const copy = new URL(baseUrl.href);
    if (!copy.pathname.endsWith("/")) copy.pathname += "/";
    return copy;
  }
  if (typeof baseUrl !== "string" || baseUrl.trim().length === 0) {
    throw reviewError("invalid_argument", "a base URL is required to load the built WebGL2 package");
  }
  const text = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  try {
    return new URL(text);
  } catch {
    throw reviewError("invalid_argument", "the WebGL2 package base URL is not an absolute URL");
  }
}

function isAbortError(error) {
  return Boolean(error && typeof error === "object" && error.name === "AbortError");
}

async function fetchResponse(url, fetchImpl, signal, component, what) {
  let response;
  try {
    response = await fetchImpl(url, { cache: "no-store", signal });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw reviewAssetError(component, `${what} request failed`);
  }
  if (!response || typeof response !== "object" || typeof response.ok !== "boolean") {
    throw reviewAssetError(component, `${what} request returned no response`);
  }
  return response;
}

/**
 * Fetch the built WebGL2 package served from a host directory such as the
 * editor's emitted `webgl2/` package. The manifest names the glue and wasm;
 * when a trusted host directory has no manifest, the standard wasm-bindgen
 * artifact names are used directly. Only the glue and wasm files are fetched.
 *
 * @param {{
 *   baseUrl?: string|URL,
 *   fetchImpl?: typeof fetch,
 *   signal?: AbortSignal,
 *   allowDirectArtifacts?: boolean,
 *   onStep?: (step: string) => void,
 * }} [options]
 * @returns {Promise<{
 *   glueSource: string,
 *   wasmBytes: Uint8Array,
 *   manifest: {format: number, entry: string, wasm: string, files: {name: string, bytes: number, sha256: string}[]} | null,
 * }>}
 */
export async function loadReviewWebgl2Package(options = {}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw reviewAssetError("WebGL2 renderer", "no fetch implementation is available");
  }
  const signal = options.signal;
  const allowDirectArtifacts = options.allowDirectArtifacts !== false;
  const component = "WebGL2 renderer";
  const onStep = typeof options.onStep === "function" ? options.onStep : null;

  const manifestUrl = new URL(REVIEW_GPU_MANIFEST, baseUrl).href;
  const manifestResponse = await fetchResponse(manifestUrl, fetchImpl, signal, component, "manifest");
  let manifest = null;
  let entryName = `${REVIEW_WEBGL2_ARTIFACT}.js`;
  let wasmName = `${REVIEW_WEBGL2_ARTIFACT}_bg.wasm`;
  if (manifestResponse.ok) {
    let text;
    try {
      text = await manifestResponse.text();
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw reviewAssetError(component, "the package manifest could not be read");
    }
    manifest = normalizeReviewPackageManifest(text);
    entryName = manifest.entry;
    wasmName = manifest.wasm;
  } else if (!(allowDirectArtifacts && manifestResponse.status === 404)) {
    throw reviewAssetError(component, `the package manifest request failed with HTTP ${manifestResponse.status}`);
  }
  onStep?.("manifest");

  const glueUrl = new URL(entryName, baseUrl).href;
  const glueResponse = await fetchResponse(glueUrl, fetchImpl, signal, component, "glue");
  if (!glueResponse.ok) {
    throw reviewAssetError(component, `the package glue is missing (HTTP ${glueResponse.status})`);
  }
  let glueSource;
  try {
    glueSource = await glueResponse.text();
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw reviewAssetError(component, "the package glue could not be read");
  }
  requireText(glueSource, component, "wasm glue source");
  onStep?.("glue");

  const wasmUrl = new URL(wasmName, baseUrl).href;
  const wasmResponse = await fetchResponse(wasmUrl, fetchImpl, signal, component, "wasm");
  if (!wasmResponse.ok) {
    throw reviewAssetError(component, `the package wasm is missing (HTTP ${wasmResponse.status})`);
  }
  let buffer;
  try {
    buffer = await wasmResponse.arrayBuffer();
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw reviewAssetError(component, "the package wasm could not be read");
  }
  const wasmBytes = requireBytes(new Uint8Array(buffer), component, "wasm bytes");
  onStep?.("wasm");
  return { glueSource, wasmBytes, manifest };
}
