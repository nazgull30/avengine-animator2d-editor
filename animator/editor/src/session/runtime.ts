import init, {
  Animator as WasmAnimator,
  type InitInput,
} from "../../../crates/wasm/pkg/avengine_animator_wasm.js";
import wasmUrl from "../../../crates/wasm/pkg/avengine_animator_wasm_bg.wasm?url";

export type BackendAnimator = WasmAnimator;
export type { InitInput };

let runtime: Promise<void> | null = null;

/**
 * Initialize the generated browser WASM module once for this page. Each
 * session still creates its own Rust `Animator` and store.
 */
export function ensureAnimatorRuntime(
  moduleOrPath: InitInput = wasmUrl,
): Promise<void> {
  if (!runtime) {
    runtime = init({ module_or_path: moduleOrPath })
      .then(() => undefined)
      .catch((error: unknown) => {
        runtime = null;
        throw error;
      });
  }
  return runtime;
}

export function createBackendAnimator(): BackendAnimator {
  return new WasmAnimator();
}
