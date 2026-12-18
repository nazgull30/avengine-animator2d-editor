// Lifecycle of the Rust renderer behind the studio stage.
//
// The stage is presentation only. A generation is one host, its surface, its
// loaded document, its plan and its uploaded textures; the document, the
// revision, the history and every unsaved edit stay in the editor session. This
// module owns the generation rules, so a canvas that loses its context can be
// rebuilt without the document noticing:
//
// - `start()` builds one generation and applies the editor's current snapshot.
// - `rebuild()` drops the generation, builds a new one and **replays the current
//   state into it**: the document as it is now, not as it was when the lost
//   context was created. Replay reads state through `snapshot()` and never
//   writes it, so a restore cannot reload a project, dirty a revision or lose an
//   edit made while the surface was gone.
// - `present()` paints the editor's current playhead. The editor transport is
//   the single clock; a generation owns no timer and a frame is one submission
//   with no readback.
//
// `watchContext()` connects the two to a real canvas: a `webglcontextlost` is
// acknowledged so the browser may restore it, and `webglcontextrestored`
// triggers `rebuild()`. Neither handler touches the document.

import type { RendererFailure } from "./choice";

/** Everything a generation needs from the editor, read-only. */
export type StageSnapshot = {
  /** Current document as RON, including unsaved edits. */
  ron: string;
  /** One evaluation plan: skin, pose, clip and mix, with no time. */
  plan: string;
  /** Playhead in seconds, owned by the editor transport. */
  time_s: number;
  /** Canvas backing store the generation presents into. */
  width: number;
  height: number;
  /** Image asset ids the document references; each is uploaded once. */
  assets: readonly string[];
};

/** Where one generation currently is. */
export type StageState = "idle" | "building" | "ready" | "failed" | "disposed";

/** Why a generation was rebuilt; a restore is the case this module exists for. */
export type RebuildReason =
  | "start"
  | "context-restored"
  | "device-lost"
  | "surface-lost"
  | "resize";

export type StageLifecycleOptions<TRenderer> = {
  /** Build one generation. A rejection is a fallback, not a crash. */
  create(): Promise<TRenderer>;
  /** Read the editor's current state; never writes it. */
  snapshot(): StageSnapshot;
  /** Apply document, plan and assets to a fresh generation. */
  apply(renderer: TRenderer, snapshot: StageSnapshot): Promise<void> | void;
  /** Paint one frame from the snapshot; returns the renderer's draw code. */
  paint(renderer: TRenderer, snapshot: StageSnapshot): number;
  /** Free a generation; called once per generation, including on failures. */
  release?(renderer: TRenderer): void;
  /** Generation and state changes, for the localized status line. */
  onStatus?(generation: number, state: StageState, detail?: string): void;
  /** A generation could not be built or applied. */
  onFallback?(failure: RendererFailure, detail: string): void;
};

export type StageLifecycle<TRenderer> = {
  state(): StageState;
  /** Monotonic generation number; `0` before the first build. */
  generation(): number;
  renderer(): TRenderer | undefined;
  start(): Promise<boolean>;
  rebuild(reason?: RebuildReason): Promise<boolean>;
  present(): number | undefined;
  dispose(): void;
};

/** A rejected build becomes the localized fallback code. */
function failureOf(error: unknown): RendererFailure {
  return (error as { failure?: RendererFailure } | null)?.failure ?? "exception";
}

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One lifecycle per stage.
 *
 * Builds are serialized: a second `start()` or `rebuild()` joins the build in
 * flight instead of creating a competing device, which is what a burst of
 * `resize` or restore events would otherwise do.
 */
export function createStageLifecycle<TRenderer>(
  options: StageLifecycleOptions<TRenderer>,
): StageLifecycle<TRenderer> {
  let state: StageState = "idle";
  let disposed = false;
  let generation = 0;
  let current: { number: number; renderer: TRenderer } | undefined;
  let building: Promise<boolean> | undefined;

  const setState = (next: StageState, detail?: string) => {
    state = next;
    options.onStatus?.(generation, state, detail);
  };

  const drop = () => {
    const previous = current;
    current = undefined;
    if (!previous) return;
    try {
      options.release?.(previous.renderer);
    } catch {
      // A lost device may refuse to release; the generation is gone regardless.
    }
  };

  const build = async (): Promise<boolean> => {
    if (disposed) return false;
    drop();
    generation += 1;
    const mine = generation;
    setState("building");
    let renderer: TRenderer;
    try {
      renderer = await options.create();
    } catch (error) {
      setState("failed", detailOf(error));
      options.onFallback?.(failureOf(error), detailOf(error));
      return false;
    }
    if (disposed || mine !== generation) {
      // The stage went away, or another build superseded this one, while the
      // host was being created: release it instead of adopting it.
      try {
        options.release?.(renderer);
      } catch {
        // Nothing to release.
      }
      return false;
    }
    current = { number: mine, renderer };
    try {
      await options.apply(renderer, options.snapshot());
    } catch (error) {
      drop();
      setState("failed", detailOf(error));
      options.onFallback?.(failureOf(error), detailOf(error));
      return false;
    }
    if (disposed || mine !== generation) {
      drop();
      return false;
    }
    setState("ready");
    return true;
  };

  const run = (build_: () => Promise<boolean>): Promise<boolean> => {
    if (building) return building;
    building = build_().finally(() => {
      building = undefined;
    });
    return building;
  };

  return {
    state: () => state,
    generation: () => generation,
    renderer: () => current?.renderer,
    start: () => {
      if (state === "ready") return Promise.resolve(true);
      return run(build);
    },
    rebuild: (reason: RebuildReason = "context-restored") => {
      if (disposed) return Promise.resolve(false);
      if (building) return building;
      // A rebuild always replays the current snapshot, so a document edited
      // while the surface was lost is what the new generation presents.
      return run(async () => {
        options.onStatus?.(generation, state, reason);
        return build();
      });
    },
    present: () => {
      if (state !== "ready" || !current) return undefined;
      const mine = current;
      const snapshot = options.snapshot();
      try {
        return options.paint(mine.renderer, snapshot);
      } catch (error) {
        options.onFallback?.(failureOf(error), detailOf(error));
        setState("failed", detailOf(error));
        drop();
        return undefined;
      }
    },
    dispose: () => {
      disposed = true;
      generation += 1;
      drop();
      setState("disposed");
    },
  };
}

/** The canvas events a presenting generation has to survive. */
export type ContextEvents = {
  lost?(): void;
  restored?(): void;
};

/**
 * Rebuild a lifecycle when its canvas context is restored.
 *
 * `webglcontextlost` is acknowledged with `preventDefault()` — without it the
 * browser never restores the context — and the lifecycle is only marked
 * unavailable, keeping the document and the snapshot untouched.
 * `webglcontextrestored` then rebuilds the generation and replays the current
 * state into it. The returned function removes both listeners.
 */
export function watchContext<TRenderer>(
  canvas: HTMLCanvasElement,
  lifecycle: StageLifecycle<TRenderer>,
  events: ContextEvents = {},
): () => void {
  const lost = (event: Event) => {
    event.preventDefault();
    events.lost?.();
  };
  const restored = () => {
    events.restored?.();
    void lifecycle.rebuild("context-restored");
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);
  return () => {
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.removeEventListener("webglcontextrestored", restored);
  };
}
