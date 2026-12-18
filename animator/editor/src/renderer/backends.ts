// Independent backend selection for the Rust renderer.
//
// Rust mode has two browser generations of the same host: WebGPU, and the
// WebGL2 fallback built from the same crate. This module owns the order and the
// generation rules, and nothing else: it does not mount a stage, does not read
// the document and does not change the remembered choice.
//
// Two facts shape it:
//
// - WebGPU is tried first because it is the richer surface, but a browser
//   without `navigator.gpu` never asks for it at all.
// - WebGL2 gets a **fresh canvas** of its own. A canvas that already handed out
//   a WebGPU context never returns a WebGL2 one, so reusing the WebGPU canvas
//   would report "no WebGL2" on a browser that has it.
//
// PixiJS stays the default for the whole migration: this module is only reached
// once the user has chosen a Rust renderer, and every failure path returns to
// PixiJS with a localized sentence from [`./choice.ts`](./choice.ts).

import type { GpuRenderer } from "./gpuPackage";
import type { RendererFailure } from "./choice";

/** Directory the WebGPU package is served from, relative to the document base. */
export const WEBGPU_PACKAGE_DIR = "webgpu";

/** Directory the WebGL2 fallback package is served from. */
export const WEBGL2_PACKAGE_DIR = "webgl2";

/** Manifest name inside either package directory. */
export const GPU_MANIFEST = "manifest.json";

/** Manifest format this build understands. */
const MANIFEST_VERSION = 1;

/**
 * How long one backend may take to open before the next is tried.
 *
 * A browser that exposes `navigator.gpu` can still leave `requestAdapter`,
 * `requestDevice` or a wasm future pending forever; without a budget the
 * stage would stay on "starting" with no way to reach WebGL2 or PixiJS.
 */
export const BACKEND_START_TIMEOUT_MS = 8_000;

/** Every renderer the stage can present with. */
export type BackendKind = "webgpu" | "webgl2" | "pixi";

/** A renderer backed by the shared Rust frame preparation. */
export type RustBackend = Exclude<BackendKind, "pixi">;

/** What the page can offer, measured once per attempt. */
export type BackendCapabilities = {
  /** `navigator.gpu` exists. */
  webgpu: boolean;
  /** A throwaway canvas handed out a `webgl2` context. */
  webgl2: boolean;
};

/** One attempted backend, whether it produced a renderer or not. */
export type BackendAttempt = {
  backend: RustBackend;
  ok: boolean;
  /** Localized failure code when `ok` is false. */
  failure?: RendererFailure;
  /** Untranslated detail for the status line and the build log. */
  detail?: string;
};

/** The manifest the build writes beside a package. */
export type GpuManifest = {
  format: number;
  entry: string;
  wasm: string;
  files: { name: string; bytes: number; sha256: string }[];
};

/** Narrow fallback surface; the bindings are the crate's WebGL2 generation. */
export type FallbackRenderer = GpuRenderer;

/** The WebGL2 package as this build expects it. */
export type FallbackModule = {
  default(): Promise<unknown>;
  webgl2_available(): boolean;
  BrowserRenderer: {
    create_webgl2(width: number, height: number): Promise<FallbackRenderer>;
    create_webgl2_for_canvas(
      canvas: HTMLCanvasElement,
      width: number,
      height: number,
    ): Promise<FallbackRenderer>;
  };
};

/** Typed fallback-package failure; `failure` selects the localized sentence. */
export class BackendPackageError extends Error {
  constructor(
    readonly failure: RendererFailure,
    message: string,
  ) {
    super(message);
    this.name = "BackendPackageError";
  }
}

/**
 * The order Rust mode tries backends in.
 *
 * A missing capability is dropped rather than attempted, so a WebGPU-only
 * browser never creates the fallback canvas and a browser without either
 * reports PixiJS without loading a package.
 */
export function backendOrder(capabilities: BackendCapabilities): RustBackend[] {
  const order: RustBackend[] = [];
  if (capabilities.webgpu) order.push("webgpu");
  if (capabilities.webgl2) order.push("webgl2");
  return order;
}

/** Served directory, manifest URL and module base for one backend. */
export function backendPackageUrl(
  backend: RustBackend,
  base: string = document.baseURI,
): URL {
  return new URL(
    backend === "webgpu" ? `${WEBGPU_PACKAGE_DIR}/` : `${WEBGL2_PACKAGE_DIR}/`,
    base,
  );
}

/**
 * A detached canvas for one backend attempt.
 *
 * It is never attached to the page: the caller decides where it presents, and a
 * failed attempt leaves no hidden element behind. The backing store is sized
 * before a context is requested, because a canvas context keeps the size it was
 * created with.
 */
export function createFreshCanvas(
  width: number,
  height: number,
  documentLike: Pick<Document, "createElement"> = document,
): HTMLCanvasElement {
  const canvas = documentLike.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/** Measure what this page can offer, using one throwaway canvas for WebGL2. */
export function probeCapabilities(
  options: {
    navigatorLike?: object | undefined;
    documentLike?: Pick<Document, "createElement">;
  } = {},
): BackendCapabilities {
  const navigatorLike =
    "navigatorLike" in options ? options.navigatorLike : globalThis.navigator;
  return {
    webgpu: Boolean(navigatorLike && "gpu" in navigatorLike),
    webgl2: webgl2Supported(options.documentLike),
  };
}

/** Whether one throwaway canvas can hand out a `webgl2` context. */
export function webgl2Supported(
  documentLike: Pick<Document, "createElement"> = document,
): boolean {
  try {
    const canvas = documentLike.createElement("canvas");
    const context = canvas.getContext("webgl2");
    return Boolean(context);
  } catch {
    return false;
  }
}

/** Which failure code one rejected attempt reports. */
export function attemptFailure(error: unknown): {
  failure: RendererFailure;
  detail: string;
} {
  const coded = error as { failure?: RendererFailure } | null;
  const failure = coded?.failure ?? "exception";
  return { failure, detail: error instanceof Error ? error.message : String(error) };
}

/** Rejection for an attempt that exceeded its start budget. */
function stalledAttempt(backend: RustBackend, timeoutMs: number) {
  return Object.assign(
    new Error(`${backend} did not start within ${timeoutMs} ms`),
    { failure: "timeout" as RendererFailure },
  );
}

/** Result of the ordered selection. */
export type BackendSelection<TRenderer> =
  | {
      kind: RustBackend;
      renderer: TRenderer;
      canvas: HTMLCanvasElement;
      attempts: BackendAttempt[];
    }
  | {
      kind: "pixi";
      attempts: BackendAttempt[];
      failure: RendererFailure;
      detail: string;
    };

/**
 * Try the Rust backends in order and return the first that presents, or PixiJS.
 *
 * `open` receives the backend and a canvas that belongs to that attempt alone.
 * It may await the package, create the host and reject with anything: every
 * rejection becomes an attempt record and the next backend is tried. Nothing
 * here reads or writes the document, so a fallback cannot lose an edit.
 *
 * An attempt that never settles is abandoned after `timeoutMs` and counts as a
 * `timeout` failure, so a browser whose WebGPU adapter or wasm future never
 * resolves reaches the next backend instead of staying on the status line.
 * The abandoned attempt is not cancelled - a hung browser call cannot be - so
 * a host that arrives late is handed to `release` and never adopted.
 */
export async function selectBackend<TRenderer>({
  capabilities,
  open,
  size = { width: 1, height: 1 },
  documentLike,
  timeoutMs = BACKEND_START_TIMEOUT_MS,
  release,
}: {
  capabilities: BackendCapabilities;
  open: (backend: RustBackend, canvas: HTMLCanvasElement) => Promise<TRenderer>;
  size?: { width: number; height: number };
  documentLike?: Pick<Document, "createElement">;
  /** Budget for one attempt; `0` waits indefinitely. */
  timeoutMs?: number;
  /** Free a host that settled after its attempt was abandoned. */
  release?: (renderer: TRenderer) => void;
}): Promise<BackendSelection<TRenderer>> {
  const attempts: BackendAttempt[] = [];
  for (const backend of backendOrder(capabilities)) {
    const canvas = createFreshCanvas(
      size.width,
      size.height,
      documentLike ?? document,
    );
    const attempt = open(backend, canvas);
    let abandoned = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline =
      timeoutMs > 0
        ? new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              abandoned = true;
              reject(stalledAttempt(backend, timeoutMs));
            }, timeoutMs);
          })
        : undefined;
    try {
      const renderer = await (deadline ? Promise.race([attempt, deadline]) : attempt);
      attempts.push({ backend, ok: true });
      return { kind: backend, renderer, canvas, attempts };
    } catch (error) {
      const { failure, detail } = attemptFailure(error);
      attempts.push({ backend, ok: false, failure, detail });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (abandoned) {
        // The stalled call may still open a device: free it instead of
        // leaking it or letting it present on a canvas nobody adopted.
        void attempt.then(
          (renderer) => {
            try {
              release?.(renderer);
            } catch {
              // An abandoned host that refuses to free is already gone.
            }
          },
          () => {
            // Its rejection arrived after the deadline; the fallback owns
            // the failure and there is no host to release.
          },
        );
      }
    }
  }
  const last = attempts[attempts.length - 1];
  return {
    kind: "pixi",
    attempts,
    failure: last?.failure ?? "unsupported",
    detail: last?.detail ?? "no Rust renderer is available in this browser",
  };
}

let pendingFallback: Promise<FallbackModule> | undefined;

/**
 * Import the WebGL2 package behind its manifest, once per page.
 *
 * The import specifier is a runtime URL, so no bundler can pull GL code into
 * the default path. A rejection is cached too, so a build without the package
 * reports one sentence instead of retrying on every render.
 */
export function loadFallbackPackage(
  base: URL = backendPackageUrl("webgl2"),
  fetchLike: typeof fetch = fetch,
): Promise<FallbackModule> {
  pendingFallback ??= (async () => {
  // A package directory URL always ends with a slash, so `manifest.json` and the
  // manifest's entry resolve inside the package under a nested base.
  const directory = base.href.endsWith("/") ? base : new URL(`${base.href}/`);
    const response = await fetchLike(new URL(GPU_MANIFEST, directory), {
      cache: "no-store",
    });
    if (!response.ok) {
      throw new BackendPackageError(
        "package",
        `webgl2 manifest: HTTP ${response.status}`,
      );
    }
    const manifest = (await response.json()) as GpuManifest;
    if (
      manifest.format !== MANIFEST_VERSION ||
      typeof manifest.entry !== "string" ||
      !Array.isArray(manifest.files)
    ) {
      throw new BackendPackageError("package", "webgl2 manifest is not understood");
    }
    const entry = new URL(manifest.entry, directory).href;
    let module: FallbackModule;
    try {
      module = (await import(/* @vite-ignore */ entry)) as FallbackModule;
    } catch (error) {
      throw new BackendPackageError("package", `webgl2 import failed: ${error}`);
    }
    try {
      await module.default();
    } catch (error) {
      throw new BackendPackageError("package", `webgl2 init failed: ${error}`);
    }
    if (!module.webgl2_available()) {
      throw new BackendPackageError(
        "unsupported",
        "webgl2_available() returned false",
      );
    }
    return module;
  })();
  return pendingFallback;
}

/** Forget a cached fallback load; only a test needs this. */
export function resetFallbackPackageCache() {
  pendingFallback = undefined;
}
