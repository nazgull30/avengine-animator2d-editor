// Browser asset source for the live Rust WASM Review Player export.
//
// The editor bundles the committed Review Player shell, stylesheet and player
// scripts as raw text, bundles the committed JSON adapter glue as raw text and
// its wasm as a hashed URL asset, and fetches the production-built WebGL2
// renderer package emitted beside the editor bundle under `webgl2/`. The shared
// browser-safe assembler in `animator/review/builder/assets.mjs` builds the
// same `runtimeGlue` / `runtime` bundle that the standalone MCP loader builds,
// so both export paths embed identical package ids and inline glue factories.

import shell from "../../../review/assets/shell.html?raw";
import style from "../../../review/assets/deck.css?raw";
import stateScript from "../../../review/assets/player/state.js?raw";
import wasmModeScript from "../../../review/assets/player/wasm-mode.js?raw";
import uiScript from "../../../review/assets/player/ui.js?raw";
import bootstrapScript from "../../../review/assets/player/bootstrap.js?raw";
import jsonAdapterGlue from "../../../crates/wasm/pkg/avengine_animator_wasm.js?raw";
import jsonAdapterWasmUrl from "../../../crates/wasm/pkg/avengine_animator_wasm_bg.wasm?url";

import {
  buildReviewAssets,
  loadReviewWebgl2Package,
  reviewAssetError,
} from "../../../review/builder/assets.mjs";

/** Runtime package entry embedded in the exported deck. */
export type ReviewRuntimePackage = {
  id: string;
  bytes: Uint8Array;
  mime: string;
};

/** Complete asset bundle consumed by `assembleReviewHtml` / `buildReviewDeck`. */
export type ReviewPlayerAssets = {
  shell: string;
  style: string;
  scripts: {
    state: string;
    wasmMode: string;
    ui: string;
    bootstrap: string;
  };
  runtimeGlue: string;
  runtime: {
    profile: string;
    jsonAdapter: string;
    packages: ReviewRuntimePackage[];
    glue: { bytes: Uint8Array; mime: string };
  };
};

/** One raw wasm-bindgen package (glue source plus wasm bytes). */
export type ReviewBrowserPackage = {
  glueSource: string;
  wasmBytes: Uint8Array;
};

/** Steps completed while loading the default browser asset bundle. */
export type BrowserReviewAssetProgress = {
  readonly completed: number;
  readonly total: number;
  readonly step: string;
};

/** Number of default asset artifacts + runtime build actually executed. */
export function browserReviewAssetWorkUnits(
  options: Pick<LoadBrowserReviewAssetsOptions, "adapterWasm" | "renderer"> = {},
): number {
  return (options.adapterWasm === undefined ? 1 : 0) + (options.renderer === undefined ? 3 : 0) + 1;
}

/** Default runtime payload count: JSON adapter, WebGL2 renderer and glue. */
export const BROWSER_REVIEW_DEFAULT_RUNTIME_PAYLOAD_COUNT = 3;

/** Options for loading the complete browser asset bundle. */
export type LoadBrowserReviewAssetsOptions = {
  /** Document base used to resolve `webgl2/`; defaults to `document.baseURI`. */
  baseUrl?: string | URL;
  /** Explicit trusted host directory holding the built WebGL2 package. */
  rendererBaseUrl?: string | URL;
  /** Injectable fetch used for the adapter wasm and renderer package. */
  fetchImpl?: typeof fetch;
  /** Abort signal forwarded to the package loads. */
  signal?: AbortSignal;
  /** Explicit trusted host overrides for tests or packaging. */
  adapterGlue?: string;
  adapterWasm?: Uint8Array;
  renderer?: ReviewBrowserPackage;
  /** Called as each executed artifact/runtime step completes. */
  progress?: (update: BrowserReviewAssetProgress) => void;
};

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError");
}

async function fetchAdapterWasm(
  url: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetchImpl(url, { cache: "no-store", signal });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw reviewAssetError("JSON adapter", "the bundled wasm could not be loaded");
  }
  if (!response.ok) {
    throw reviewAssetError("JSON adapter", `the bundled wasm is missing (HTTP ${response.status})`);
  }
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw reviewAssetError("JSON adapter", "the bundled wasm could not be read");
  }
}

function resolveRendererBase(options: LoadBrowserReviewAssetsOptions): string | URL | undefined {
  if (options.rendererBaseUrl !== undefined) return options.rendererBaseUrl;
  const base =
    options.baseUrl ?? (typeof document !== "undefined" ? document.baseURI : undefined);
  if (base === undefined) return undefined;
  return new URL("webgl2/", base);
}

/**
 * Load the complete live Review Player asset bundle in the editor.
 *
 * The adapter and Renderer packages are embedded exactly once each: the JSON
 * adapter comes from the committed `animator/crates/wasm/pkg` package and the
 * WebGL2 renderer from the production-built `webgl2/` package served beside
 * the editor bundle (or an explicit trusted host override for tests). No WebGPU
 * package is included, so the exported deck has no duplicate renderer payloads.
 */
export async function loadBrowserReviewAssets(
  options: LoadBrowserReviewAssetsOptions = {},
): Promise<ReviewPlayerAssets> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw reviewAssetError("JSON adapter", "no fetch implementation is available");
  }
  const total = browserReviewAssetWorkUnits(options);
  let completed = 0;
  const report = (step: string) => {
    completed += 1;
    options.progress?.({ completed, total, step });
  };
  const adapterGlue = options.adapterGlue ?? jsonAdapterGlue;
  let adapterWasm = options.adapterWasm;
  if (adapterWasm === undefined) {
    adapterWasm = await fetchAdapterWasm(
      jsonAdapterWasmUrl,
      fetchImpl,
      options.signal,
    );
    report("adapter-wasm");
  }
  let renderer = options.renderer;
  if (renderer === undefined) {
    renderer = await loadReviewWebgl2Package({
      baseUrl: resolveRendererBase(options),
      fetchImpl,
      signal: options.signal,
      onStep: (step) => report(`webgl2-${step}`),
    });
  }
  const assets = buildReviewAssets({
    shell,
    style,
    scripts: {
      state: stateScript,
      wasmMode: wasmModeScript,
      ui: uiScript,
      bootstrap: bootstrapScript,
    },
    adapter: { glueSource: adapterGlue, wasmBytes: adapterWasm },
    renderer,
  }) as ReviewPlayerAssets;
  report("runtime-build");
  return assets;
}

/** Alias matching the shared Node loader's name for export adapters. */
export const loadReviewAssets = loadBrowserReviewAssets;
