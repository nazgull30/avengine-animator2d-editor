// Lazy WebGPU renderer package for the production bundle.
//
// The browser WebGPU renderer is a separate, multi-megabyte WASM package
// (`animator/crates/wasm-render`). It is the studio's only browser renderer
// but it is never imported statically: it is emitted under `webgpu/` beside the
// bundle and loaded lazily, and the release packer refuses a bundle that carries
// neither this package nor its fallback. The collection, hashing and dev-server
// rules live in
// [`./vite.gpuPackage.ts`](./vite.gpuPackage.ts) and are shared with the WebGL2
// fallback in [`./vite.webgl2.ts`](./vite.webgl2.ts).

import path from "node:path";

import {
  GPU_MANIFEST,
  GPU_MANIFEST_VERSION,
  collectGpuPackage,
  gpuPackagePlugin,
  runtimeFiles,
} from "./vite.gpuPackage";

/** Directory the package is served from, relative to the document base. */
export const WEBGPU_PACKAGE_DIR = "webgpu";

/** Manifest name inside that directory. */
export const WEBGPU_MANIFEST = GPU_MANIFEST;

/** Format version of the emitted manifest. */
export const WEBGPU_MANIFEST_VERSION = GPU_MANIFEST_VERSION;

/** wasm-bindgen artifact this package builds. */
const WEBGPU_ARTIFACT = "avengine_animator_wasm_render";

/**
 * Files the wasm-bindgen glue needs at runtime.
 *
 * The TypeScript declarations stay out on purpose: they are a development aid,
 * they are denied by the static bundle allowlist, and shipping them would put
 * source-looking files in a release.
 */
export const WEBGPU_RUNTIME_FILES = runtimeFiles(WEBGPU_ARTIFACT);

/** Read the prebuilt WebGPU package, or `null` when it was never built. */
export function collectWebgpuPackage(directory: string) {
  return collectGpuPackage(directory, WEBGPU_ARTIFACT);
}

/**
 * Emit the package into a bundle and serve it in dev.
 *
 * `source` defaults to the crate's `pkg` directory relative to the editor.
 * Nothing is emitted when that directory is absent, which is the documented
 * state of a checkout that has not built the opt-in package.
 */
export function webgpuPackage({
  source = path.resolve(import.meta.dirname, "../crates/wasm-render/pkg"),
}: { source?: string } = {}) {
  return gpuPackagePlugin({
    served: WEBGPU_PACKAGE_DIR,
    artifact: WEBGPU_ARTIFACT,
    source,
  });
}
