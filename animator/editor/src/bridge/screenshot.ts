// Screenshot result envelopes for the live bridge.
//
// The pixels themselves come from the shared clean capture path
// (`capture/bridge.ts`): the Rust offscreen pass renders the current document at
// the requested playhead and paints the requested Canvas2D overlays over the
// readback, so no presented canvas is copied and no PixiJS object is involved.
// This module only keeps the failure envelope shared by the screenshot route and
// the editor's own stage checks.

import type { BridgeToolResult } from "./client";

/** One screenshot failure envelope, shared by every screenshot route. */
export function screenshotFailure(
  revision: number,
  code: string,
  message: string,
): BridgeToolResult {
  const text = JSON.stringify({ ok: false, revision, error: { code, message } });
  return { isError: true, content: [{ type: "text", text }] };
}

/**
 * Transitional registration kept only until the live Pixi stage is deleted.
 *
 * A screenshot no longer reads a presented canvas, so there is nothing to
 * register: the call is accepted and ignored. The live stage and its caller
 * are removed by the stage change, which drops this export with it.
 */
export function registerScreenshotStage(_app: unknown): void {}
