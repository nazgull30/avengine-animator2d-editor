// Reproducible lazy GPU package for the production browser bundle.
//
// The studio keeps PixiJS as its default renderer and must not download a byte
// of GPU code unless the user explicitly chooses one, so each browser renderer
// ships as a separate, multi-megabyte WASM package beside the bundle and is
// imported lazily by URL:
//
// - `collectGpuPackage` reads one prebuilt package directory and produces the
//   exact files and the manifest a build ships. Same inputs, same output, no
//   timestamps, ordered file list and SHA-256 per file.
// - `gpuPackagePlugin` emits those files under a served directory beside the
//   bundle, so a Pages build served from any nested path resolves them
//   relatively, and answers the same URLs from the same directory in dev.
//
// A checkout without the prebuilt package emits nothing: the studio then keeps
// PixiJS, and choosing that renderer reports the localized "package
// unavailable" fallback instead of a 404 mid-render.

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

/** Manifest name inside every served package directory. */
export const GPU_MANIFEST = "manifest.json";

/** Format version of the emitted manifest. */
export const GPU_MANIFEST_VERSION = 1;

/** The glue is an ES module; every package root says so explicitly. */
const PACKAGE_MARKER = '{\n  "type": "module"\n}\n';

/** One package to emit into a bundle. */
export type GpuPackageSpec = {
  /** Directory the package is served from, relative to the document base. */
  served: string;
  /** wasm-bindgen artifact name without its extension. */
  artifact: string;
  /** Prebuilt package directory the build reads. */
  source: string;
};

/**
 * Files the wasm-bindgen glue needs at runtime.
 *
 * The TypeScript declarations stay out on purpose: they are a development aid,
 * they are denied by the static bundle allowlist, and shipping them would put
 * source-looking files in a release.
 */
export function runtimeFiles(artifact: string) {
  return [`${artifact}.js`, `${artifact}_bg.wasm`] as const;
}

/** One emitted file with the evidence a build receipt needs. */
export type GpuPackageFile = {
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
export type GpuPackage = {
  files: GpuPackageFile[];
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
export async function collectGpuPackage(
  directory: string,
  artifact: string,
): Promise<GpuPackage | null> {
  const info = await stat(directory).catch(() => null);
  if (!info?.isDirectory()) return null;
  const runtime = runtimeFiles(artifact);
  const files: GpuPackageFile[] = [];
  for (const name of runtime) {
    const source = await readIfPresent(directory, name);
    if (!source) {
      throw new Error(
        `the GPU package at ${directory} is incomplete: ${name} is missing`,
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
      format: GPU_MANIFEST_VERSION,
      entry: runtime[0],
      wasm: runtime[1],
      files: files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
    },
  };
}

/**
 * Emit one package into a bundle and serve it in dev.
 *
 * Nothing is emitted when the prebuilt directory is absent, which is the
 * documented state of a checkout that has not built the opt-in package.
 */
export function gpuPackagePlugin({ served, artifact, source }: GpuPackageSpec) {
  let cached: GpuPackage | null | undefined;
  const load = async () => {
    if (cached === undefined) cached = await collectGpuPackage(source, artifact);
    return cached;
  };
  return {
    name: `avengine-gpu-package-${served}`,
    async generateBundle(this: PluginContext) {
      const pkg = await load();
      if (!pkg) {
        this.warn(
          `no GPU package at ${source}; the studio ships PixiJS only and the renderer choice reports it as unavailable`,
        );
        return;
      }
      for (const file of pkg.files) {
        this.emitFile({
          type: "asset",
          fileName: `${served}/${file.name}`,
          source: file.source,
        });
      }
      this.emitFile({
        type: "asset",
        fileName: `${served}/${GPU_MANIFEST}`,
        source: `${JSON.stringify(pkg.manifest, null, 2)}\n`,
      });
    },
    configureServer(server: DevServerLike) {
      // Registration stays synchronous: a slow first read must not lose the race
      // with the dev server answering requests. The package is loaded on the
      // first request and cached for the session.
      let loading: Promise<GpuPackage | null> | undefined;
      const prefix = `/${served}/`;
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
          if (name === GPU_MANIFEST) {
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
    },
  };
}

/** The two hook objects this plugin touches, so no bundler type is required. */
type PluginContext = {
  warn(message: string): void;
  emitFile(file: {
    type: "asset";
    fileName: string;
    source: Uint8Array | string;
  }): void;
};

type DevServerLike = {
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
};
