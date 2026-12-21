// Node wrapper for the shared fixed-camera provider.
//
// It loads the committed JSON adapter WASM package (the same package shipped
// with the editor) from explicit URLs, initializes it with the explicit wasm
// bytes (never fetch), and injects the resulting pose engine into the
// browser-safe engine in `camera.mjs`.

import { readFile } from "node:fs/promises";

import { reviewError } from "../core/errors.mjs";
import {
  computeReviewCameras as computeWithEngine,
  createWasmPoseEngine,
} from "./camera.mjs";

const ADAPTER_MODULE_URL = new URL(
  "../../crates/wasm/pkg/avengine_animator_wasm.js",
  import.meta.url,
);
const ADAPTER_WASM_URL = new URL(
  "../../crates/wasm/pkg/avengine_animator_wasm_bg.wasm",
  import.meta.url,
);

let enginePromise = null;

async function loadNodeEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      let module;
      let bytes;
      try {
        module = await import(ADAPTER_MODULE_URL.href);
        bytes = new Uint8Array(await readFile(ADAPTER_WASM_URL));
      } catch {
        throw reviewError(
          "wasm_package_unavailable",
          "The committed JSON adapter WASM package is unavailable for camera evaluation",
          { component: "json-adapter" },
        );
      }
      return createWasmPoseEngine({
        Animator: module.Animator,
        initSync: module.initSync,
        wasmBytes: bytes,
      });
    })();
    enginePromise.catch(() => {
      enginePromise = null;
    });
  }
  return enginePromise;
}

/**
 * Node entry point used by the standalone MCP assembler.
 *
 * `input = { plan, facts?, projects, owner?, signal?, progress? }`
 * `options = { engine?, budgets?, now?, progressScale? }`
 *
 * By default the camera phase maps its local progress fraction into the MCP
 * progress window [0.15, 0.25). Pass `progressScale: null` to receive the raw
 * local camera fraction.
 */
export async function computeReviewCameras(input, options = {}) {
  const fit = input?.plan?.capture?.camera?.fit;
  const explicitEngine = options.engine ?? input?.engine ?? null;
  const engine = explicitEngine ?? (fit === "explicit" ? null : await loadNodeEngine());
  const progressScale =
    options.progressScale === undefined
      ? { base: 0.15, span: 0.1 }
      : options.progressScale;
  const progress = typeof input?.progress === "function" ? input.progress : null;
  const wrappedProgress =
    progress && progressScale && typeof progressScale === "object"
      ? (update) => {
          if (update && typeof update.fraction === "number" && Number.isFinite(update.fraction)) {
            progress({
              ...update,
              fraction:
                (Number.isFinite(progressScale.base) ? progressScale.base : 0) +
                (Number.isFinite(progressScale.span) ? progressScale.span : 0) * update.fraction,
            });
          } else {
            progress(update);
          }
        }
      : progress;
  const nextInput = wrappedProgress
    ? { ...input, progress: wrappedProgress }
    : input;
  return computeWithEngine(nextInput, { ...options, engine });
}
