import type { Application } from "pixi.js";
import type { AnimatorSession } from "../session";
import type { BridgeToolResult } from "./client";

// Register only Stage's Pixi canvas. In particular, never accept a selector,
// image URL, backdrop or arbitrary capture callback from a tool request.
const stages = new WeakMap<HTMLCanvasElement, Application>();

export function registerScreenshotStage(app: Application): void {
  const canvas = app.canvas;
  if (canvas instanceof HTMLCanvasElement) stages.set(canvas, app);
}

const limit = 1024;
const pngPrefix = "data:image/png;base64,";

/** One screenshot failure envelope, shared by the canvas and clean routes. */
export function screenshotFailure(
  revision: number,
  code: string,
  message: string,
): BridgeToolResult {
  const text = JSON.stringify({ ok: false, revision, error: { code, message } });
  return { isError: true, content: [{ type: "text", text }] };
}

export function toolScreenshot(
  session: Pick<AnimatorSession, "loaded" | "revision">,
  args: Record<string, unknown>,
): BridgeToolResult {
  const revision = session.loaded ? session.revision : 0;
  function fail(code: string, message: string): BridgeToolResult {
    return screenshotFailure(revision, code, message);
  }
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length) {
    // The canvas route copies whatever the presented stage already drew, so it
    // cannot honour a requested overlay set. Only the Rust stage renders one.
    const requestedOverlay =
      typeof args === "object" &&
      args !== null &&
      !Array.isArray(args) &&
      (args.bones === true || Array.isArray(args.overlays));
    if (requestedOverlay) {
      return fail(
        "unsupported",
        "Requested overlays need the Rust renderer.",
      );
    }
    return fail("invalid_arguments", "Screenshot accepts only an empty object.");
  }
  if (!session.loaded) return fail("not_loaded", "No document is loaded.");
  const canvases = document.querySelectorAll<HTMLCanvasElement>(".stage > canvas");
  const canvas = canvases[0];
  const app = stages.get(canvas);
  if (canvases.length !== 1 || !app || !canvas.clientWidth || !canvas.clientHeight ||
      !canvas.width || !canvas.height || document.hidden) {
    return fail("stage_unavailable", "A single visible editor stage is required.");
  }
  if (!window.confirm("Share the current stage with the connected MCP client? This includes visible project artwork and stage overlays, but not the reference backdrop or editor panels.")) {
    return fail("permission_denied", "Stage screenshot was not approved.");
  }
  try {
    // WebGL can discard its drawing buffer after presentation. Repaint the
    // existing display tree and copy synchronously, without resampling the rig.
    app.render();
    const scale = Math.min(1, limit / Math.max(canvas.width, canvas.height));
    const output = document.createElement("canvas");
    const width = output.width = Math.max(1, Math.round(canvas.width * scale));
    const height = output.height = Math.max(1, Math.round(canvas.height * scale));
    const context = output.getContext("2d");
    if (!context) throw new Error();
    context.drawImage(canvas, 0, 0, width, height);
    const url = output.toDataURL("image/png");
    if (!url.startsWith(pngPrefix) || url.length <= pngPrefix.length) throw new Error();
    // Base64 is ASCII. Leave at least 2 MiB for framing under the 8 MiB cap.
    if (url.length > 6 * 1024 * 1024) return fail("too_large", "Stage PNG exceeds the capture limit.");
    const text = JSON.stringify({ ok: true, revision, mode: "stage", width, height });
    return {
      isError: false,
      content: [
        { type: "text", text },
        { type: "image", mimeType: "image/png", data: url.slice(pngPrefix.length) },
      ],
    };
  } catch {
    return fail("capture_failed", "Cannot capture the editor stage.");
  }
}
