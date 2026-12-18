// Primary stage host reuse across project opens.
//
// Opening a project remounts the whole workspace, so the stage component goes
// away between two projects. The primary stage keeps one host alive across
// those remounts: the same canvas, surface and GPU device present the next
// project after its document and textures have been replaced. Only the primary
// stage uses this cache; previews and captures own their renderers.
//
// A host is reusable while its device and, on WebGL2, its canvas context are
// alive. A lost host is freed instead of being handed to the next project, so a
// real loss always requests a new device rather than presenting through a dead
// generation. A browser restoring the canvas context does not change that: the
// loss already destroyed the device and its textures, so only a rebuilt
// generation presents again.

import type { FallbackModule, RustBackend } from "./backends";
import type { GpuModule, GpuRenderer } from "./gpuPackage";

/** One primary-stage generation that can present the next opened project. */
export type StageHost = {
  backend: RustBackend;
  module: GpuModule | FallbackModule;
  renderer: GpuRenderer;
  canvas: HTMLCanvasElement;
};

let primary: StageHost | undefined;

function free(host: StageHost) {
  host.canvas.remove();
  try {
    host.renderer.free();
  } catch {
    // A lost device may already be gone; the host is unreachable regardless.
  }
}

/**
 * Whether a host can present another project without a new device or context.
 *
 * A WebGL2 context the browser restored is still excluded: the loss destroyed the
 * GL device and every resource behind it, so the renderer reports the loss for
 * the rest of its life and only a new generation can present again.
 */
export function usableStageHost(host: StageHost): boolean {
  return !host.renderer.device_is_lost && !host.renderer.context_lost;
}

/** Take the cached host for one backend, or `undefined` when none is usable. */
export function takeStageHost(backend: RustBackend): StageHost | undefined {
  const host = primary;
  if (!host || host.backend !== backend) return undefined;
  primary = undefined;
  if (!usableStageHost(host)) {
    free(host);
    return undefined;
  }
  return host;
}

/** Keep one generation for the next project open, replacing the previous. */
export function keepStageHost(host: StageHost) {
  if (primary && primary !== host) free(primary);
  primary = undefined;
  if (!usableStageHost(host)) {
    free(host);
    return;
  }
  primary = host;
}

/** Free the cached host; the studio no longer presents with a Rust backend. */
export function releaseStageHost() {
  const host = primary;
  primary = undefined;
  if (host) free(host);
}

/** Tests only: the host currently kept for the next project open. */
export function cachedStageHost(): StageHost | undefined {
  return primary;
}
