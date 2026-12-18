// Lazy loader for the optional browser WebGPU renderer package.
//
// Nothing here runs unless the user chose WebGPU: the manifest is the first
// request, and the multi-megabyte wasm module is imported only after it lists a
// real package. A build without the package, a browser without WebGPU and a
// fetch failure all raise the same typed error so the caller can fall back to
// PixiJS with one localized message.
//
// The URLs are resolved against `document.baseURI`, so the studio works at the
// site root, under a nested Pages path and from an unpacked ZIP alike.

import type { RendererFailure } from "./choice";
import { backendPackageUrl, loadFallbackPackage } from "./backends";
import type { FallbackModule, RustBackend } from "./backends";

/** Directory the Vite plugin emits into, beside the built bundle. */
export const WEBGPU_PACKAGE_URL = "webgpu/";

/** Manifest name inside that directory. */
export const WEBGPU_MANIFEST = "manifest.json";

/** Format version this build understands. */
const WEBGPU_MANIFEST_VERSION = 1;

type ManifestFile = { name: string; bytes: number; sha256: string };

/** Manifest the build writes beside the package. */
export type WebgpuManifest = {
  format: number;
  entry: string;
  wasm: string;
  files: ManifestFile[];
};

/** Integer receipt for one encoded frame, straight from the shared Rust frame. */
export type GpuFrameReceipt = {
  items: number;
  quads: number;
  meshes: number;
  mesh_vertices: number;
  mesh_indices: number;
  planned_draws: number;
  /** Playhead time the shared sampler actually used, after loop wrapping. */
  time_s: number;
};

/** One mixed layer, with its time as an offset from the playhead. */
export type GpuPlanLayer = {
  clip: string;
  offset_s: number;
  weight: number;
  mode: "override" | "additive";
  mask: string | null;
  enabled: boolean;
};

/** A crossfade partner, with its time as an offset from the playhead. */
export type GpuPlanCrossfade = {
  clip: string;
  offset_s: number;
  weight: number;
  mask: string | null;
};

/**
 * One evaluation plan: active skin, named pose, primary clip and optional mix.
 *
 * The plan carries no time. The studio sends it once per skin, pose, clip or
 * mix edit, so a moving playhead only passes primitives to
 * `encode_plan_frame`. No mesh data is part of it.
 */
export type GpuPlan = {
  skin: string;
  pose: string | null;
  clip: string | null;
  layers: GpuPlanLayer[];
  crossfade: GpuPlanCrossfade | null;
};

/** Narrow renderer surface the studio uses. Nothing per-frame is JSON. */
export type GpuRenderer = {
  adapter_name: string;
  adapter_backend: string;
  surface_format: string;
  /** Alpha mode the canvas surface presents with; empty offscreen. */
  canvas_alpha_mode: string;
  presents_to_canvas: boolean;
  device_is_lost: boolean;
  device_lost_message: string;
  /** WebGL2 canvas context lost; the generation has to be rebuilt. */
  context_lost: boolean;
  /** Largest texture side the device accepts; bounds the canvas surface. */
  max_texture_dimension: number;
  /**
   * Textured batches the last `draw()` presented on the white texel because
   * the document named artwork this stage never uploaded.
   *
   * A missing image is a placeholder silhouette, not a failure: the count is
   * what keeps that state visible instead of silent.
   */
  missing_texture_batches: number;
  load_ron(source: string): void;
  /** Present a draft document from a live gizmo drag, without committing. */
  preview_ron(source: string): void;
  /** Return the next frame to the committed document. */
  clear_preview(): void;
  previewing: boolean;
  upload_texture(
    asset: string,
    width: number,
    height: number,
    rgba8: Uint8Array,
  ): void;
  encode_frame(
    clip: string,
    time_s: number,
    scale: number,
    origin_x: number,
    origin_y: number,
  ): GpuFrameReceipt;
  /** Load the plan once per skin, pose, clip or mix edit; validated in Rust. */
  set_plan(plan: string): void;
  clear_plan(): void;
  /**
   * Set the pane presentation a plan frame is built with.
   *
   * `scale` is the camera zoom times the device ratio; the renderer multiplies
   * the document's own `pixels_per_unit` in. The offset and the frame height are
   * device pixels, so the single Y flip lands on the drawn pixels, and the two
   * mirror signs carry the shared camera transform instead of a second copy.
   */
  set_presentation(
    scale: number,
    origin_x: number,
    origin_y: number,
    frame_height: number,
    mirror_x: boolean,
    mirror_y: boolean,
  ): void;
  /** Sample the loaded plan at one playhead time; primitives only. */
  encode_plan_frame(
    time_s: number,
    scale: number,
    origin_x: number,
    origin_y: number,
  ): GpuFrameReceipt;
  /** `0` presented, `1` lost surface, `2` timeout, `3` no canvas texture, `4` device lost. */
  draw(): number;
  resize(width: number, height: number): void;
  recover_surface(): boolean;
  clear_frames(): void;
  free(): void;
};

/** The wasm-bindgen package as this build expects it. */
export type GpuModule = {
  default(): Promise<unknown>;
  webgpu_available(): boolean;
  BrowserRenderer: {
    /** Offscreen colour target for readback; the capture path's entry. */
    create(width: number, height: number): Promise<GpuRenderer>;
    create_for_canvas(
      canvas: HTMLCanvasElement,
      width: number,
      height: number,
    ): Promise<GpuRenderer>;
  };
};

/** Typed loader failure; `failure` selects the localized fallback sentence. */
export class GpuPackageError extends Error {
  constructor(
    readonly failure: RendererFailure,
    message: string,
  ) {
    super(message);
    this.name = "GpuPackageError";
  }
}

/** Whether this browser exposes the WebGPU entry point at all. */
export function webgpuSupported(
  navigatorLike: object | undefined = globalThis.navigator,
): boolean {
  return Boolean(navigatorLike && "gpu" in navigatorLike);
}

function packageBase(): URL {
  return new URL(WEBGPU_PACKAGE_URL, document.baseURI);
}

/** Read and validate the manifest; a missing one means "not in this build". */
export async function readWebgpuManifest(
  base: URL = packageBase(),
  fetchLike: typeof fetch = fetch,
): Promise<WebgpuManifest> {
  const response = await fetchLike(new URL(WEBGPU_MANIFEST, base), {
    cache: "no-store",
  });
  if (!response.ok) {
    throw new GpuPackageError(
      "package",
      `webgpu manifest: HTTP ${response.status}`,
    );
  }
  const manifest = (await response.json()) as WebgpuManifest;
  if (
    manifest.format !== WEBGPU_MANIFEST_VERSION ||
    typeof manifest.entry !== "string" ||
    !Array.isArray(manifest.files)
  ) {
    throw new GpuPackageError("package", "webgpu manifest is not understood");
  }
  return manifest;
}

let pending: Promise<GpuModule> | undefined;

/**
 * Import the package behind the manifest, once per page.
 *
 * The import specifier is a runtime URL, so no bundler can pull GPU code into
 * the default path; a failure is cached too, so a broken build reports one
 * message instead of retrying on every render.
 */
export function loadGpuPackage(): Promise<GpuModule> {
  pending ??= (async () => {
    if (!webgpuSupported()) {
      throw new GpuPackageError("unsupported", "navigator.gpu is unavailable");
    }
    const base = packageBase();
    const manifest = await readWebgpuManifest(base);
    const entry = new URL(manifest.entry, base).href;
    let module: GpuModule;
    try {
      module = (await import(/* @vite-ignore */ entry)) as GpuModule;
    } catch (error) {
      throw new GpuPackageError("package", `webgpu import failed: ${error}`);
    }
    try {
      await module.default();
    } catch (error) {
      throw new GpuPackageError("package", `webgpu init failed: ${error}`);
    }
    if (!module.webgpu_available()) {
      throw new GpuPackageError(
        "unsupported",
        "webgpu_available() returned false",
      );
    }
    return module;
  })().catch((error) => {
    // Keep the rejection cached so repeated renders do not refetch the package.
    throw error;
  });
  return pending;
}

/** One Rust renderer opened on the canvas that belongs to its attempt. */
export type RustRenderer = {
  backend: RustBackend;
  module: GpuModule | FallbackModule;
  renderer: GpuRenderer;
};

/** Open the WebGPU generation on `canvas`; the loader's failures stay typed. */
export async function openWebgpuRenderer(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): Promise<{ module: GpuModule; renderer: GpuRenderer }> {
  const module = await loadGpuPackage();
  const renderer = await module.BrowserRenderer.create_for_canvas(
    canvas,
    width,
    height,
  );
  return { module, renderer };
}

/**
 * Open one Rust backend's generation on the canvas `selectBackend` gave it.
 *
 * WebGPU and the WebGL2 fallback share this one entry point, so the stage
 * never branches on a package shape. The WebGL2 canvas is always a fresh one:
 * a canvas that handed out a WebGPU context never returns a WebGL2 context,
 * and reusing it would report "no WebGL2" on a browser that has it.
 */
export async function openRustRenderer(
  backend: RustBackend,
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): Promise<RustRenderer> {
  if (backend === "webgl2") {
    // The fallback package is fetched behind its own manifest, so a build
    // without it reports one localized sentence instead of a broken import.
    const module = await loadFallbackPackage(backendPackageUrl("webgl2"));
    const renderer = await module.BrowserRenderer.create_webgl2_for_canvas(
      canvas,
      width,
      height,
    );
    return { backend, module, renderer };
  }
  const { module, renderer } = await openWebgpuRenderer(canvas, width, height);
  return { backend, module, renderer };
}
