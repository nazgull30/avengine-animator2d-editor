// Shared validation of the lazy browser GPU renderer packages.
//
// The studio presents with the Rust renderer only, so every produced bundle that
// can start a stage must carry both lazy packages beside it: `webgpu/` for the
// WebGPU host and `webgl2/` for its fallback. The editor build emits each one
// from the prebuilt directory this checkout built, and nothing inside the bundle
// records where those bytes came from, so both packers run the same checks:
//
// - every package directory carries exactly the manifest, the glue, the wasm
//   module and the ESM package marker;
// - the emitted `manifest.json` names the shared glue and module and hashes the
//   files shipped beside it;
// - the glue and module are byte-identical to `crates/wasm-render/pkg` and
//   `pkg-webgl`, with the build command that refreshes each when it is absent or
//   different.
//
// A bundle built before its package was refreshed would serve a renderer older
// than the source it ships, and one built without a package would present a
// stage that can never start. Both are refused here instead of being published
// or packed.

import { readFile, lstat } from "node:fs/promises";
import path from "node:path";

/** wasm-bindgen artifact shared by both browser renderers. */
export const GPU_ARTIFACT = "avengine_animator_wasm_render";

/** Runtime files of one package: the glue and the module it instantiates. */
export const GPU_RUNTIME_FILES = [`${GPU_ARTIFACT}.js`, `${GPU_ARTIFACT}_bg.wasm`];

/** The exact files a served package directory may contain. */
export const GPU_PACKAGE_FILE_NAMES = [
  "manifest.json",
  ...GPU_RUNTIME_FILES,
  // The wasm-bindgen glue is an ES module; the marker says so explicitly.
  "package.json",
];

/**
 * Both lazy packages: the directory each is served from, the prebuilt directory
 * it is emitted from in a checkout, and the command that refreshes it.
 */
export const GPU_PACKAGES = [
  {
    served: "webgpu",
    source: "animator/crates/wasm-render/pkg",
    build: "animator/crates/wasm-render/build.sh",
  },
  {
    served: "webgl2",
    source: "animator/crates/wasm-render/pkg-webgl",
    build: "animator/crates/wasm-render/build-webgl.sh",
  },
];

async function lstatOrNull(absPath) {
  try {
    return await lstat(absPath);
  } catch {
    return null;
  }
}

/**
 * Require both lazy GPU packages in a shipped bundle to be the ones this
 * checkout built.
 *
 * @param {object} options Validation inputs.
 * @param {string} options.root Source checkout root.
 * @param {Array<{path: string, data: Buffer, sha256: string}>} options.files
 *   Files of the built bundle, by path relative to the shipped root.
 * @param {string} [options.basePath] Prefix of the built editor bundle inside
 *   `files` (empty for a static web bundle, `animator/editor/dist/` for a
 *   portable folder).
 * @param {string} options.label What is being packed, used in messages.
 * @param {string} options.rebuild Command that rebuilds the bundle.
 * @param {(message: string) => Error} options.error Error constructor of the
 *   calling packer, so each packer keeps its own error code.
 */
export async function assertGpuPackages({ root, files, basePath = "", label, rebuild, error }) {
  const shipped = new Map(files.map((file) => [file.path, file]));
  for (const { served, source, build } of GPU_PACKAGES) {
    const directory = `${basePath}${served}/`;
    for (const name of GPU_PACKAGE_FILE_NAMES) {
      if (!shipped.has(`${directory}${name}`)) {
        throw error(
          `${label} has no ${served}/${name}: build ${source} with ${build}, then rerun ${rebuild}`,
        );
      }
    }
    for (const shippedPath of shipped.keys()) {
      if (!shippedPath.startsWith(directory)) continue;
      if (!GPU_PACKAGE_FILE_NAMES.includes(shippedPath.slice(directory.length))) {
        throw error(
          `refusing to ship ${shippedPath}: ${served}/ ships only its manifest, glue, wasm module and package marker`,
        );
      }
    }
    let manifest;
    try {
      manifest = JSON.parse(shipped.get(`${directory}manifest.json`).data.toString("utf8"));
    } catch (manifestError) {
      throw error(`${served}/manifest.json is not valid JSON: ${manifestError.message}`);
    }
    if (manifest?.format !== 1) {
      throw error(`${served}/manifest.json carries format ${manifest?.format}, not the supported 1`);
    }
    if (!GPU_RUNTIME_FILES.includes(manifest.entry) || !GPU_RUNTIME_FILES.includes(manifest.wasm)) {
      throw error(`${served}/manifest.json does not name the shared glue and wasm module`);
    }
    for (const entry of Array.isArray(manifest.files) ? manifest.files : []) {
      const file = shipped.get(`${directory}${entry?.name}`);
      if (file === undefined) {
        throw error(`${served}/manifest.json lists ${entry?.name}, which the bundle does not ship`);
      }
      if (entry.sha256 !== file.sha256 || entry.bytes !== file.data.length) {
        throw error(
          `${served}/${entry.name} changed after its manifest was written; rerun ${rebuild}`,
        );
      }
    }
    const sourceDir = path.join(root, source);
    const sourceInfo = await lstatOrNull(sourceDir);
    if (sourceInfo === null || !sourceInfo.isDirectory()) {
      throw error(
        `${label} carries ${served}/ but ${source} is absent: build it with ${build} before packing so the release ships its own renderer`,
      );
    }
    for (const name of GPU_RUNTIME_FILES) {
      const prebuiltPath = path.join(sourceDir, name);
      if ((await lstatOrNull(prebuiltPath)) === null) {
        throw error(
          `${source}/${name} is absent: build ${source} with ${build} before packing so the release ships its own renderer`,
        );
      }
      const prebuilt = await readFile(prebuiltPath);
      if (!prebuilt.equals(shipped.get(`${directory}${name}`).data)) {
        throw error(
          `${served}/${name} is not the package ${source} built: rebuild it with ${build} and rerun ${rebuild}`,
        );
      }
    }
  }
}
