// Independent clean capture through the shared Rust WASM offscreen renderer.
//
// This path never touches the editor's stage, canvas, camera or transport. One
// offscreen `BrowserRenderer` is created for a target size, the document text is
// loaded once, asset textures are uploaded once, and then every requested frame
// is encoded, recorded and read back from the renderer's own colour target.
// There is no canvas to snapshot, so a capture cannot lag a seek, a loop wrap or
// a document edit: the pixels are exactly the frame the request named.
//
// The returned receipt keeps the integer counts from the shared Rust frame. No
// draw list, vertex, index or tint crosses the boundary.

import { loadGpuPackage } from "../renderer/gpuPackage";
import {
  backendPackageUrl,
  loadFallbackPackage,
  probeCapabilities,
} from "../renderer/backends";
import { uploadBytes } from "../renderer/textures";
import { decodeImage, type DecodedImage } from "../decodedImage";
import { applyBackgroundAlpha } from "./alpha";
import {
  CAPTURE_FLIP_HEIGHT,
  CaptureRequestError,
  normalizeCaptureRequest,
  type CaptureRequest,
  type CaptureRequestInput,
} from "./request";

/** Integer receipt for one encoded frame, straight from the shared Rust frame. */
export type CaptureReceipt = {
  items: number;
  quads: number;
  meshes: number;
  mesh_vertices: number;
  mesh_indices: number;
  planned_draws: number;
  /** Playhead time the shared sampler actually used, after loop wrapping. */
  time_s: number;
};

/** Image assets a document may reference; the caller owns them. */
export type CaptureAssets = {
  ids(): readonly string[];
  file(id: string): Blob | undefined;
  /**
   * Already decoded image the editor shares with its stage, when it holds one.
   * The session uploads these texels instead of decoding the blob a second
   * time; `file` stays the fallback for a source without a decoder registry.
   */
  decoded?(id: string): DecodedImage | undefined;
};

/** The document text and assets one capture session renders. */
export type CaptureSource = {
  /** Current document as RON, including unsaved edits. */
  readonly ron: string;
  readonly assets: CaptureAssets;
  /**
   * Identity and publish generation of the asset store. A document can keep the
   * same text and revision while its local image bindings change, so a hosted
   * capture compares these too and reloads its textures.
   */
  readonly assetOwner?: unknown;
  readonly assetGeneration?: number;
};

/** One captured frame after the requested background alpha. */
export type CaptureFrame = {
  readonly width: number;
  readonly height: number;
  /** Playhead the shared sampler used, from the receipt. */
  readonly time_s: number;
  /** Background alpha that was applied. */
  readonly alpha: number;
  /** Pixels that matched the shared clear colour before the alpha pass. */
  readonly background: number;
  readonly receipt: CaptureReceipt;
  /** Top-down RGBA8, `width * height * 4` bytes. */
  readonly rgba: Uint8Array;
};

/** Renderer generation that owns an offscreen capture device. */
export type CaptureBackend = "webgpu" | "webgl2";

/** The narrow offscreen surface this module uses from the WASM package. */
type OffscreenRenderer = {
  readonly adapter_name: string;
  readonly resident_textures: number;
  readonly device_is_lost: boolean;
  readonly device_lost_message: string;
  load_ron(source: string): void;
  upload_texture(asset: string, width: number, height: number, rgba8: Uint8Array): void;
  set_plan(plan: string): void;
  clear_frames(): void;
  encode_plan_frame(
    time_s: number,
    scale: number,
    origin_x: number,
    origin_y: number,
  ): CaptureReceipt;
  draw(): number;
  read_pixels(): Promise<Uint8Array>;
  resize(width: number, height: number): void;
  /** Optional in an older package: the capture falls back to its default flip. */
  set_presentation?(
    scale: number,
    origin_x: number,
    origin_y: number,
    frame_height: number,
    mirror_x: boolean,
    mirror_y: boolean,
  ): void;
  free(): void;
};

/** The part of the loaded WASM package an offscreen capture needs. */
type OffscreenModule = {
  BrowserRenderer: {
    create?(width: number, height: number): Promise<OffscreenRenderer>;
    create_webgl2?(width: number, height: number): Promise<OffscreenRenderer>;
  };
};

/** One reusable capture session: one device, one document, many frames. */
export type CaptureSession = {
  /** Adapter the browser granted, for the receipt. */
  readonly adapter: string;
  /** Renderer generation that opened the offscreen device. */
  readonly backend: CaptureBackend;
  /** Current target size in pixels. */
  readonly width: number;
  readonly height: number;
  /** Textures resident for the loaded document and its uploads. */
  readonly resident_textures: number;
  /** Capture one frame through the loaded offscreen renderer. */
  frame(request: CaptureRequestInput): Promise<CaptureFrame>;
  /** Replace the document and its textures; the device and session stay. */
  reload(source: CaptureSource): Promise<void>;
  /** Release the device, target and staging buffers. */
  close(): void;
};

/** Session options: the target size and a loaded-package test seam. */
export type CaptureOptions = {
  readonly width: number;
  readonly height: number;
  /**
   * Already loaded WASM package; the default loads the built one lazily and
   * picks WebGPU or the WebGL2 fallback from what the page can run. A module
   * without `create` is treated as the fallback generation.
   */
  readonly module?: unknown;
};

/** One opened offscreen device and the generation that owns it. */
type OffscreenHost = {
  readonly backend: CaptureBackend;
  readonly renderer: OffscreenRenderer;
};

function factoryOf(module: unknown): {
  backend: CaptureBackend;
  create(width: number, height: number): Promise<OffscreenRenderer>;
} {
  const browser = (module as OffscreenModule).BrowserRenderer;
  if (typeof browser?.create === "function") {
    return {
      backend: "webgpu",
      create: (width, height) => browser.create!(width, height),
    };
  }
  if (typeof browser?.create_webgl2 === "function") {
    return {
      backend: "webgl2",
      create: (width, height) => browser.create_webgl2!(width, height),
    };
  }
  throw new CaptureRequestError(
    "unsupported",
    "the loaded capture package exposes no offscreen renderer",
  );
}

/**
 * Open the offscreen generation this page can actually run.
 *
 * WebGPU is asked for only when the browser exposes `navigator.gpu`, and a
 * missing package, adapter or device falls through to the WebGL2 fallback when
 * the page can create a WebGL2 context. Both generations share the same Rust
 * frame, presentation, uploads and readback, so a capture request is identical
 * on either and only the host underneath differs. A caller that passes a loaded
 * module keeps control of that choice, which is how the pixel checks drive both.
 */
async function openOffscreen(
  module: unknown,
  width: number,
  height: number,
): Promise<OffscreenHost> {
  if (module) {
    const factory = factoryOf(module);
    return { backend: factory.backend, renderer: await factory.create(width, height) };
  }
  const capabilities = probeCapabilities();
  const failures: unknown[] = [];
  if (capabilities.webgpu) {
    try {
      const loaded = await loadGpuPackage();
      const renderer = (await loaded.BrowserRenderer.create(
        width,
        height,
      )) as unknown as OffscreenRenderer;
      return { backend: "webgpu", renderer };
    } catch (error) {
      failures.push(error);
    }
  }
  if (capabilities.webgl2) {
    try {
      const loaded = await loadFallbackPackage(backendPackageUrl("webgl2"));
      const renderer = (await loaded.BrowserRenderer.create_webgl2(
        width,
        height,
      )) as unknown as OffscreenRenderer;
      return { backend: "webgl2", renderer };
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[failures.length - 1];
  throw new CaptureRequestError(
    "unsupported",
    "this browser offers neither WebGPU nor WebGL2 for a clean capture",
  );
}

/**
 * Open one offscreen capture session for a document.
 *
 * The device, the colour target and every resident texture live for the whole
 * session, so a video worker seeking across a clip creates one device and pays
 * one upload, not one per frame.
 */
export async function openCapture(
  source: CaptureSource,
  options: CaptureOptions,
): Promise<CaptureSession> {
  const opened = await openOffscreen(options.module, options.width, options.height);
  const renderer = opened.renderer;
  const backend = opened.backend;
  let current: CaptureSource = source;
  let width = options.width;
  let height = options.height;
  let uploaded = new Set<string>();
  let plan: string | null = null;
  let closed = false;

  const upload = async () => {
    for (const id of current.assets.ids()) {
      if (uploaded.has(id)) continue;
      const shared = current.assets.decoded?.(id);
      if (shared && !shared.disposed) {
        const image = await uploadBytes(shared);
        renderer.upload_texture(id, image.width, image.height, image.data);
        uploaded.add(id);
        continue;
      }
      const file = current.assets.file(id);
      if (!file) continue;
      const decoded = await decodeImage(file);
      try {
        const image = await uploadBytes(decoded);
        renderer.upload_texture(id, image.width, image.height, image.data);
      } finally {
        decoded.dispose();
      }
      uploaded.add(id);
    }
  };

  const load = async (next: CaptureSource) => {
    try {
      renderer.load_ron(next.ron);
    } catch (error) {
      throw new CaptureRequestError(
        "invalid_request",
        `capture document: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    current = next;
    uploaded = new Set();
    plan = null;
    await upload();
  };

  const installPlan = (json: string) => {
    try {
      renderer.set_plan(json);
    } catch (error) {
      throw new CaptureRequestError(
        "invalid_request",
        `capture plan: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    plan = json;
  };

  await load(source);

  return {
    get adapter() {
      return renderer.adapter_name;
    },
    get backend() {
      return backend;
    },
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get resident_textures() {
      return renderer.resident_textures;
    },
    async frame(input: CaptureRequestInput): Promise<CaptureFrame> {
      if (closed) {
        throw new CaptureRequestError("readback_failed", "the capture session is closed");
      }
      const request: CaptureRequest = normalizeCaptureRequest(input);
      if (renderer.device_is_lost) {
        throw new CaptureRequestError(
          "device_lost",
          renderer.device_lost_message || "the WebGPU device is lost",
        );
      }
      if (request.width !== width || request.height !== height) {
        renderer.resize(request.width, request.height);
        width = request.width;
        height = request.height;
      }
      const nextPlan = request.plan;
      if (nextPlan !== plan) installPlan(nextPlan);
      // A package with `set_presentation` frames the pane the host drew, so the
      // target's own height carries the single Y flip and a mirrored stage
      // reflects about the same origin. Without it the shared entry keeps its
      // fixed flip height and only an explicit origin works.
      const presented = typeof renderer.set_presentation === "function";
      if (!presented && request.camera.mirror_x === true) {
        throw new CaptureRequestError(
          "unsupported",
          "this WebGPU package cannot mirror a clean capture",
        );
      }
      let receipt: CaptureReceipt;
      try {
        renderer.clear_frames();
        if (presented) {
          renderer.set_presentation!(
            request.camera.scale,
            request.camera.origin_px[0],
            request.camera.origin_px[1],
            request.height,
            request.camera.mirror_x === true,
            false,
          );
        }
        receipt = renderer.encode_plan_frame(
          request.time_s,
          request.camera.scale,
          request.camera.origin_px[0],
          // The shared entry flips around its own frame height, so the caller's
          // target-local origin is shifted back onto that fixed axis.
          request.camera.origin_px[1] +
            (presented ? 0 : CAPTURE_FLIP_HEIGHT - request.height),
        );
      } catch (error) {
        throw new CaptureRequestError(
          "invalid_request",
          `capture frame: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const code = renderer.draw();
      if (code !== 0) {
        throw new CaptureRequestError(
          code === 4 ? "device_lost" : "draw_failed",
          `offscreen draw returned ${code}`,
        );
      }
      const pixels = await renderer.read_pixels();
      const expected = request.width * request.height * 4;
      if (pixels.length !== expected) {
        throw new CaptureRequestError(
          "readback_failed",
          `readback returned ${pixels.length} bytes, expected ${expected}`,
        );
      }
      const { background } = applyBackgroundAlpha(pixels, request.alpha);
      return {
        width: request.width,
        height: request.height,
        time_s: receipt.time_s,
        alpha: request.alpha,
        background,
        receipt,
        rgba: pixels,
      };
    },
    async reload(next: CaptureSource): Promise<void> {
      if (closed) {
        throw new CaptureRequestError("readback_failed", "the capture session is closed");
      }
      await load(next);
    },
    close(): void {
      if (closed) return;
      closed = true;
      uploaded.clear();
      try {
        renderer.free();
      } catch {
        // A lost device has nothing left to release.
      }
    },
  };
}

/**
 * Capture exactly one frame and release the device.
 *
 * A single PNG capture does not need a reusable session; a video or sheet worker
 * that seeks repeatedly should call [`openCapture`] once instead.
 */
export async function captureFrame(
  source: CaptureSource,
  request: CaptureRequestInput,
  options: { module?: unknown } = {},
): Promise<CaptureFrame> {
  const normalized = normalizeCaptureRequest(request);
  const session = await openCapture(source, {
    width: normalized.width,
    height: normalized.height,
    module: options.module,
  });
  try {
    return await session.frame(normalized);
  } finally {
    session.close();
  }
}
