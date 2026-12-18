// Lazy WebGL2 fallback package for the production browser bundle.
//
// This is the fallback twin of [`./vite.webgpu.ts`](./vite.webgpu.ts): the same
// reproducible collection, hashing, manifest format and dev-server rules, built
// from the same Rust crate with the `webgl` feature on top. It ships as its own
// directory because a browser without WebGPU must fetch only the code it can
// run, and because a browser with WebGPU must never download a GL backend it
// does not select.
//
// The package is emitted under `webgl2/` beside the bundle, so the studio
// resolves it relatively at the site root, under a nested Pages path and from an
// unpacked ZIP. Nothing is emitted when the prebuilt directory is absent: a
// checkout that did not build the fallback keeps PixiJS and reports the
// localized "package unavailable" fallback instead of a 404 mid-render.

import path from "node:path";

import {
  GPU_MANIFEST,
  GPU_MANIFEST_VERSION,
  collectGpuPackage,
  gpuPackagePlugin,
  runtimeFiles,
} from "./vite.gpuPackage";

/** Directory the fallback package is served from, relative to the document base. */
export const WEBGL2_PACKAGE_DIR = "webgl2";

/** Manifest name inside that directory; same format as the WebGPU package. */
export const WEBGL2_MANIFEST = GPU_MANIFEST;

/** Format version of the emitted manifest. */
export const WEBGL2_MANIFEST_VERSION = GPU_MANIFEST_VERSION;

/** wasm-bindgen artifact this package builds; the crate shares one name. */
const WEBGL2_ARTIFACT = "avengine_animator_wasm_render";

/** Runtime files of the fallback package: the same glue and wasm names. */
export const WEBGL2_RUNTIME_FILES = runtimeFiles(WEBGL2_ARTIFACT);

/** Read the prebuilt WebGL2 package, or `null` when it was never built. */
export function collectWebgl2Package(directory: string) {
  return collectGpuPackage(directory, WEBGL2_ARTIFACT);
}

/**
 * Emit the fallback package into a bundle and serve it in dev.
 *
 * `source` defaults to the crate's `pkg-webgl` directory relative to the editor,
 * which `build-webgl.sh` writes. Nothing is emitted when it is absent.
 */
export function webgl2Package({
  source = path.resolve(import.meta.dirname, "../crates/wasm-render/pkg-webgl"),
}: { source?: string } = {}) {
  return gpuPackagePlugin({
    served: WEBGL2_PACKAGE_DIR,
    artifact: WEBGL2_ARTIFACT,
    source,
  });
}
