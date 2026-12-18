// Lazy WebGPU renderer package for the production bundle.
//
// The browser WebGPU renderer is a separate, multi-megabyte WASM package
// (`animator/crates/wasm-render`). The studio keeps PixiJS as its default
// renderer and must not download a byte of GPU code unless the user explicitly
// chooses WebGPU, so the package is never imported statically:
//
// - `collectWebgpuPackage` reads the prebuilt package directory and produces
//   the exact files and the manifest a build ships. Same inputs, same output,
//   no timestamps.
// - The Vite plugin emits those files under `webgpu/` beside the bundle, so a
//   Pages build served from any nested path resolves them relatively.
// - The dev server answers the same URLs from the same directory, so the
//   renderer choice behaves identically in `npm run dev` and in a build.
//
// A checkout without the prebuilt package emits nothing: the studio then keeps
// PixiJS, and choosing WebGPU reports the localized "package unavailable"
// fallback instead of a 404 mid-render.

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

/** Directory the package is served from, relative to the document base. */
export const WEBGPU_PACKAGE_DIR = "webgpu";

/** Manifest name inside that directory. */
export const WEBGPU_MANIFEST = "manifest.json";

/** Format version of the emitted manifest. */
export const WEBGPU_MANIFEST_VERSION = 1;

/**
 * Files the wasm-bindgen glue needs at runtime.
 *
 * The TypeScript declarations stay out on purpose: they are a development aid,
 * they are denied by the static bundle allowlist, and shipping them would put
 * source-looking files in a release.
 */
export const WEBGPU_RUNTIME_FILES = [
  "avengine_animator_wasm_render.js",
  "avengine_animator_wasm_render_bg.wasm",
] as const;

/** The glue is an ES module; the package root says so explicitly. */
const PACKAGE_MARKER = '{\n  "type": "module"\n}\n';

/** One emitted file with the evidence a build receipt needs. */
export type WebgpuPackageFile = {
  /** Name inside the served directory. */
  name: string;
  /** Exact bytes written. */
  bytes: number;
  /** Lowercase hex SHA-256 of the bytes. */
  sha256: string;
  /** File contents. */
  source: Uint8Array;
};

/** Emitted package: files plus the manifest describing them. */
export type WebgpuPackage = {
  files: WebgpuPackageFile[];
  manifest: {
    format: number;
    entry: string;
    wasm: string;
    files: { name: string; bytes: number; sha256: string }[];
  };
};

async function readIfPresent(directory: string, name: string) {
  try {
    const source = await readFile(path.join(directory, name));
    return new Uint8Array(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Read the prebuilt package, or return `null` when it was never built.
 *
 * A partial package is an error rather than a quiet omission: shipping glue
 * without its wasm would make the renderer choice fail at runtime with no
 * build-time evidence.
 */
export async function collectWebgpuPackage(
  directory: string,
): Promise<WebgpuPackage | null> {
  const info = await stat(directory).catch(() => null);
  if (!info?.isDirectory()) return null;
  const files: WebgpuPackageFile[] = [];
  for (const name of WEBGPU_RUNTIME_FILES) {
    const source = await readIfPresent(directory, name);
    if (!source) {
      throw new Error(
        `the WebGPU package at ${directory} is incomplete: ${name} is missing`,
      );
    }
    files.push({
      name,
      bytes: source.byteLength,
      sha256: createHash("sha256").update(source).digest("hex"),
      source,
    });
  }
  files.push({
    name: "package.json",
    bytes: Buffer.byteLength(PACKAGE_MARKER),
    sha256: createHash("sha256").update(PACKAGE_MARKER).digest("hex"),
    source: new TextEncoder().encode(PACKAGE_MARKER),
  });
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    files,
    manifest: {
      format: WEBGPU_MANIFEST_VERSION,
      entry: WEBGPU_RUNTIME_FILES[0],
      wasm: WEBGPU_RUNTIME_FILES[1],
      files: files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
    },
  };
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
  let cached: WebgpuPackage | null | undefined;
  const load = async () => {
    if (cached === undefined) cached = await collectWebgpuPackage(source);
    return cached;
  };
  return {
    name: "avengine-webgpu-package",
    async generateBundle() {
      const pkg = await load();
      if (!pkg) {
        this.warn(
          `no WebGPU package at ${source}; the studio ships PixiJS only and the renderer choice reports it as unavailable`,
        );
        return;
      }
      for (const file of pkg.files) {
        this.emitFile({
          type: "asset",
          fileName: `${WEBGPU_PACKAGE_DIR}/${file.name}`,
          source: file.source,
        });
      }
      this.emitFile({
        type: "asset",
        fileName: `${WEBGPU_PACKAGE_DIR}/${WEBGPU_MANIFEST}`,
        source: `${JSON.stringify(pkg.manifest, null, 2)}\n`,
      });
    },
    configureServer(server: {
      middlewares: {
        use: (
          handler: (
            request: { url?: string },
            response: {
              statusCode: number;
              setHeader(name: string, value: string): void;
              end(body?: Uint8Array | string): void;
            },
            next: () => void,
          ) => void,
        ) => void;
      };
    }) {
      // Registration stays synchronous: a slow first read must not lose the race
      // with the dev server answering requests. The package is loaded on the
      // first `/webgpu/` request and cached for the session.
      let loading: Promise<WebgpuPackage | null> | undefined;
      const prefix = `/${WEBGPU_PACKAGE_DIR}/`;
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url ?? "").split("?")[0];
        if (!pathname.startsWith(prefix)) return next();
        const name = pathname.slice(prefix.length);
        loading ??= load();
        void loading.then((pkg) => {
          if (!pkg) {
            response.statusCode = 404;
            response.end();
            return;
          }
          if (name === WEBGPU_MANIFEST) {
            response.setHeader("Content-Type", "application/json");
            response.end(`${JSON.stringify(pkg.manifest, null, 2)}\n`);
            return;
          }
          const file = pkg.files.find((candidate) => candidate.name === name);
          if (!file) {
            response.statusCode = 404;
            response.end();
            return;
          }
          response.setHeader(
            "Content-Type",
            name.endsWith(".wasm") ? "application/wasm" : "text/javascript",
          );
          response.end(file.source);
        });
      });
    }
  };
}
