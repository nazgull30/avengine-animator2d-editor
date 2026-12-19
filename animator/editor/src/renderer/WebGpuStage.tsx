// Isolated Rust canvas for the studio stage.
//
// The component owns one `<canvas>` and nothing else: the document, its
// revision and every unsaved edit stay in the editor session, so choosing a
// renderer never reloads, resets or dirties a project. It presents through the
// browser surface — `draw()` records into the canvas texture and presents it —
// so no frame is read back to the CPU.
//
// The backend is chosen once per generation by `selectBackend`: WebGPU first,
// then the WebGL2 fallback package on a canvas of its own. The studio presents
// with one of those two; a generation that cannot start reports a fallback
// instead of drawing.
//
// The shared camera transform also builds the frame presentation and inverts
// pointer positions, so drawing, hit testing and every zoom, pan, resize or
// device-pixel-ratio change stay aligned by construction. Pointer selection and
// panning live here; editing overlays are painted by the Canvas2D layers.
//
// Recovery is explicit and bounded:
// - a lost or outdated surface is reconfigured in place, keeping the document
//   and resident textures;
// - a lost canvas context is acknowledged and the generation is rebuilt from
//   the current document and playhead through `lifecycle.ts`;
// - a lost device is rebuilt on a fresh device: the cache never hands a dead
//   generation to the next project, and the current document, plan and
//   playhead are replayed into the replacement;
// - the primary stage keeps its canvas, surface and device between project
//   opens, so a remount only replaces the document and its textures;
// - a missing package, a missing adapter or an exception fall back, leaving
//   every edit untouched.

import React from "react";
import type { RendererFailure, RendererStatus } from "./choice";
import {
  BackendPackageError,
  probeCapabilities,
  selectBackend,
} from "./backends";
import {
  openRustRenderer,
  type GpuRenderer,
  type RustRenderer,
} from "./gpuPackage";
import {
  createStageLifecycle,
  watchContext,
  type StageLifecycle,
  type StageSnapshot,
} from "./lifecycle";
import { keepStageHost, takeStageHost } from "./stageHost";
import { uploadBytes } from "./textures";
import type { DecodedImage } from "../decodedImage";
import { pickDrawable } from "./pick";
import { boneHitAt, boneHits } from "./overlays/bones";
import {
  boundedBackingRatio,
  presentationOf,
  screenToWorld,
  overlayTransform,
  stageView,
  zoomBy,
  type Camera,
  type Screen,
} from "../editorCamera";
import type { StageSample } from "../sampleStage";

/**
 * A thrown value that carries the localized failure it stands for.
 *
 * The lifecycle turns a rejected build, an apply or a paint into one
 * `onFallback` call, so a lost surface, a lost device and a package error use
 * the same path as a failed selection.
 */
function staged(error: unknown, failure: RendererFailure) {
  const coded = error instanceof Error ? error : new Error(String(error));
  const code = (error as { failure?: RendererFailure } | null)?.failure ?? failure;
  return Object.assign(coded, { failure: code });
}

/** Presentation numbers the shared renderer needs besides the document. */
export type WebGpuStageProps = {
  /** Current document as RON, including unsaved edits. */
  ron: string;
  /**
   * One evaluation plan: active skin, named pose, primary clip and mix.
   *
   * JSON with no time, so a moving playhead never re-sends it. The stage
   * applies it on change and per document reload; the shared Rust sampler
   * then evaluates skin, pose, clip, mix and every track at `time_s`.
   */
  plan: string;
  /** Playhead in seconds; the studio's single clock owns this value. */
  time_s: number;
  /** Image assets the document may reference. */
  assets: {
    ids(): readonly string[];
    decoded(id: string): DecodedImage | undefined;
  };
  /**
   * Image-asset generation: bumps when a file binds or finishes decoding.
   *
   * The stage uploads art as it becomes available, so artwork bound after
   * the generation opened still reaches the pixels instead of leaving the
   * slot on the host's white placeholder for the rest of the generation.
   */
  assets_generation?: number;
  /** Editor camera shared with the Canvas2D overlays and the hit test. */
  camera: Camera;
  /** Document rig units per CSS pixel conversion. */
  pixels_per_unit: number;
  /** Preview reflection, exactly as the overlays apply it. */
  mirrored?: boolean;
  /** Pan tool or preview: no pointer selection, the same as a preview. */
  pan?: boolean;
  preview?: boolean;
  /** Sample the hit test walks; the same runtime sample the plan evaluates. */
  sample?: StageSample;
  /** Draft document a live gizmo drag previews; `undefined` is committed. */
  draftRon?: string;
  /** Editor revision this stage presents, exposed for browser checks. */
  revision?: number;
  /** Authored lengths, so a bone the stage cannot name is still hit-testable. */
  skeleton?: readonly { id: string; length?: number | null }[];
  /**
   * Let the drawn skeleton take the pointer before the artwork. The setup
   * select tool sets this; a pose drag and preview leave it off.
   */
  boneTargets?: boolean;
  /**
   * Place a joint at a clicked stage point instead of selecting one.
   *
   * The setup skeleton panel arms this; the same camera projection the
   * overlays use turns the click into rig units, so the joint lands under the
   * pointer rather than at a rounded transform field.
   */
  place?(world: { x: number; y: number }): void;
  select(id: string): void;
  setCamera(camera: Camera): void;
  onStatus(status: RendererStatus): void;
  onFallback(failure: RendererFailure, detail: string): void;
};

type Generation = RustRenderer & {
  /** Canvas this generation owns; a WebGL2 attempt never reuses a GPU one. */
  canvas: HTMLCanvasElement;
  uploaded: Set<string>;
  /** Textures and the first plan are loaded; only then may a frame present. */
  ready: boolean;
};

/** Capped device pixel ratio, matching the overlay surfaces. */
function ratio() {
  return Math.min(globalThis.devicePixelRatio || 1, 2);
}

export function WebGpuStage(props: WebGpuStageProps) {
  const host = React.useRef<HTMLDivElement | null>(null);
  const canvas = React.useRef<HTMLCanvasElement | null>(null);
  /** The generation the lifecycle presents; `null` until it is built. */
  const active = React.useRef<Generation | null>(null);
  const life = React.useRef<StageLifecycle<Generation> | null>(null);
  /** Uploads for one generation, so a paint waits for its textures. */
  const uploads = React.useRef<Promise<void>>(Promise.resolve());
  const present = React.useRef<() => void>(() => {});
  /** Take artwork that decoded after the generation opened. */
  const refreshAssets = React.useRef<() => void>(() => {});
  /**
   * Stop the presentation with the renderer's own message.
   *
   * Document, plan and draft reloads report a rejection here instead of
   * handing a bare "exception" to the status line: the message reaches the
   * dataset and the banner, and a dead device still rebuilds rather than
   * ending the presentation.
   */
  const report = React.useRef<(error: unknown) => void>(() => {});
  const props_ = React.useRef(props);
  props_.current = props;
  const paints = React.useRef(0);
  const drag = React.useRef<{ camera: Camera; x: number; y: number } | null>(null);
  /**
   * Largest texture side the surface may use.
   *
   * The WebGL2 host negotiates the documented 2048 envelope, which a wide
   * pane at ratio 2 can exceed; the renderer's own limit replaces this one as
   * soon as it opens, so a WebGPU pane is only capped until it reports back.
   */
  const surfaceLimit = React.useRef(2048);

  /** Device-pixel ratio the pane can actually present at, surface included. */
  const backingRatio = () => {
    const element = host.current;
    return boundedBackingRatio(
      ratio(),
      surfaceLimit.current,
      element?.clientWidth ?? 1,
      element?.clientHeight ?? 1,
    );
  };

  const size = () => {
    const element = host.current;
    const scale = backingRatio();
    return {
      width: Math.max(1, Math.round((element?.clientWidth ?? 1) * scale)),
      height: Math.max(1, Math.round((element?.clientHeight ?? 1) * scale)),
      scale,
    };
  };

  /** Shared presentation for the current pane, camera and mirror state. */
  const view = () => {
    const element = host.current;
    return stageView(
      props_.current.camera,
      props_.current.pixels_per_unit,
      element?.clientWidth ?? 1,
      element?.clientHeight ?? 1,
      backingRatio(),
      !!props_.current.mirrored,
    );
  };

  // The surface size follows the canvas backing store, so it is set here and
  // nowhere else; CSS only scales it to the pane.
  const applySize = (target: HTMLCanvasElement) => {
    const next = size();
    if (target.width !== next.width || target.height !== next.height) {
      target.width = next.width;
      target.height = next.height;
    }
    return next;
  };

  React.useEffect(() => {
    const container = host.current;
    if (!container) return;
    let stopped = false;
    let observer: ResizeObserver | undefined;
    let media: MediaQueryList | undefined;
    let detach: (() => void) | undefined;
    let scheduled = 0;
    let rebuilding = false;
    // A rebuild that exists because the device went away: when it cannot
    // produce a replacement, the fallback has to name the loss rather than the
    // adapter error the replacement attempt happened to raise.
    let replacingDevice = false;
    const alive = () => !stopped;

    // A real loss cannot be recovered in place: rebuild the generation, which
    // frees the dead host and requests a new device, then replays the editor's
    // current document, plan and playhead into it.
    const recoverDevice = () => {
      if (rebuilding || !alive()) return;
      rebuilding = true;
      replacingDevice = true;
      void life.current?.rebuild("device-lost").finally(() => {
        rebuilding = false;
        replacingDevice = false;
      });
    };

    const fail = (failure: RendererFailure, detail: string) => {
      if (!alive()) return;
      if (host.current) host.current.dataset.failure = detail;
      stopped = true;
      life.current?.dispose();
      life.current = null;
      detach?.();
      detach = undefined;
      props_.current.onFallback(failure, detail);
    };

    report.current = (error: unknown) => {
      const generation = active.current;
      if (!generation || !alive()) return;
      // A device destroyed between the plan and the draw throws here too, and
      // the loss still owns the path: replace the device instead of stopping.
      if (generation.renderer.device_is_lost) {
        recoverDevice();
        return;
      }
      fail("exception", error instanceof Error ? error.message : String(error));
    };

    // One decoded image per asset feeds the GPU upload directly, so this path
    // never decodes the file a second time.
    const upload = async (generation: Generation, id: string) => {
      const image = props_.current.assets.decoded(id);
      if (!image) return;
      const bytes = await uploadBytes(image);
      if (!alive() || active.current !== generation) return;
      generation.renderer.upload_texture(id, bytes.width, bytes.height, bytes.data);
      generation.uploaded.add(id);
    };

    // Upload every asset once per generation; a rebuilt generation starts empty
    // and is replayed from the same decoded images.
    const uploadAll = async (generation: Generation) => {
      for (const id of props_.current.assets.ids()) {
        if (generation.uploaded.has(id)) continue;
        await upload(generation, id);
        if (!alive() || active.current !== generation) return;
      }
    };

    /** Paint one frame; the returned code is the renderer's presentation status. */
    const paint = (snapshot: StageSnapshot): number => {
      const generation = active.current;
      // A frame prepared before its textures are resident would ask the host
      // for a missing asset, so a generation paints only once it is ready.
      if (!alive() || !generation || !generation.ready) return 0;
      const frame = view();
      const time = snapshot.time_s;
      // One playhead step paints one frame: the stage owns no clock, so the
      // editor's transport cannot be advanced twice per animation frame.
      const record = (
        receipt: ReturnType<GpuRenderer["encode_plan_frame"]>,
        code: number,
      ) => {
        if (!host.current) return;
        host.current.dataset.drawCode = String(code);
        host.current.dataset.frameTime = String(receipt.time_s);
        host.current.dataset.items = String(receipt.items);
        paints.current += 1;
        host.current.dataset.paints = String(paints.current);
        host.current.dataset.meshes = String(receipt.meshes);
        // How the canvas composites: an opaque surface cannot show the guide
        // layer or the stage chrome behind it, so a probe can tell them apart.
        host.current.dataset.surfaceAlpha = generation.renderer.canvas_alpha_mode;
        // A document may name artwork this stage never received; the count is
        // published so a placeholder silhouette stays visible to a probe.
        host.current.dataset.missingTextures = String(
          generation.renderer.missing_texture_batches,
        );
        host.current.dataset.view = JSON.stringify({
          width: frame.width,
          height: frame.height,
          ratio: frame.ratio,
          scale: frame.scale,
          unit: frame.unit,
          offsetX: frame.offsetX,
          offsetY: frame.offsetY,
          frameHeight: frame.frameHeight,
          pivotX: frame.pivotX,
          pivotY: frame.pivotY,
          originX: frame.originX,
          originY: frame.originY,
          mirrored: frame.mirrored,
        });
      };
      const presentation = presentationOf(frame);
      try {
        generation.renderer.set_presentation(
          presentation.scale,
          presentation.offsetX,
          presentation.offsetY,
          presentation.frameHeight,
          presentation.mirrorX,
          false,
        );
        const encode = () => {
          generation.renderer.clear_frames();
          return generation.renderer.encode_plan_frame(
            time,
            presentation.scale,
            presentation.offsetX,
            presentation.offsetY,
          );
        };
        const receipt = encode();
        const code = generation.renderer.draw();
        // Surface status for the receipt: 0 presented, 1 lost, 2 timeout,
        // 3 no canvas texture, 4 device lost.
        record(receipt, code);
        if (code === 4) {
          // The device is gone; request a replacement instead of staying on a
          // lost generation or dropping the remembered renderer choice.
          recoverDevice();
          return code;
        }
        if (code === 5) {
          // The canvas context is gone, and neither the surface nor the device
          // can be reconfigured in place. The browser's restore event rebuilds
          // the generation, so this generation only stops presenting; a
          // fallback here would drop a backend the restore brings back.
          return code;
        }
        if (code !== 0) {
          // A lost or outdated surface costs one reconfigure, not a device.
          generation.renderer.recover_surface();
          const recovered = encode();
          record(recovered, generation.renderer.draw());
          props_.current.onStatus({
            kind: "recovered",
            backend: generation.backend,
            adapter: generation.renderer.adapter_name,
            format: generation.renderer.surface_format,
          });
        }
        return code;
      } catch (error) {
        // A device destroyed between the plan and the draw throws before `draw`
        // gets to report code 4, and the loss still owns the path: replace the
        // device instead of ending the presentation on an exception.
        if (generation.renderer.device_is_lost) {
          recoverDevice();
          return 4;
        }
        // A lost surface and a lost device come back as return codes; anything
        // thrown here is neither. Naming it `surface-lost` would offer a
        // reconfigure for a defect it cannot repair, so it is reported as the
        // unexpected stop it is and the document stays untouched.
        throw staged(error, "exception");
      }
    };

    const schedule = () => {
      if (scheduled || !alive()) return;
      scheduled = requestAnimationFrame(() => {
        scheduled = 0;
        life.current?.present();
      });
    };
    present.current = schedule;

    // Artwork can become available after a generation opened: a bound file
    // decodes asynchronously and a restored project may hand over its images
    // later. Upload whatever became resident since the last pass and repaint,
    // so a palette-mapped slot never samples the white placeholder - whose
    // unit luminance would resolve the two-color tint to its light end - for
    // the rest of the generation.
    const uploadDecoded = () => {
      const generation = active.current;
      if (!alive() || !generation || !generation.ready) return;
      const pending = props_.current.assets
        .ids()
        .filter(
          (id) =>
            !generation.uploaded.has(id) &&
            props_.current.assets.decoded(id) !== undefined,
        );
      if (pending.length === 0) return;
      uploads.current = uploads.current
        .then(async () => {
          for (const id of pending) {
            if (active.current !== generation) return;
            if (generation.uploaded.has(id)) continue;
            await upload(generation, id);
          }
        })
        .then(() => {
          if (active.current === generation) schedule();
        });
    };
    refreshAssets.current = uploadDecoded;

    const resize = () => {
      const generation = active.current;
      if (!generation || !alive()) return;
      const sized = applySize(generation.canvas);
      try {
        generation.renderer.resize(sized.width, sized.height);
      } catch (error) {
        fail("surface-lost", String(error));
        return;
      }
      schedule();
    };

    // A window moved between displays changes the device pixel ratio without a
    // pane resize; the backing store follows it exactly like a resize.
    const watchRatio = () => {
      if (!alive()) return;
      media?.removeEventListener("change", onRatio);
      media = globalThis.matchMedia?.(`(resolution: ${globalThis.devicePixelRatio}dppx)`);
      media?.addEventListener("change", onRatio);
    };
    const onRatio = () => {
      resize();
      watchRatio();
    };

    // Rust mode asks for WebGPU first and opens the WebGL2 generation on a
    // canvas of its own when that attempt is declined. A browser with neither,
    // or a build without the package, reports the failure in one sentence.
    const lifecycle = createStageLifecycle<Generation>({
      create: async () => {
        const { width, height } = size();
        const selection = await selectBackend<Generation>({
          capabilities: probeCapabilities(),
          size: { width, height },
          open: async (backend, target) => {
            // A project open remounts this component: adopt the host the
            // previous mount kept rather than creating a second device.
            const cached = takeStageHost(backend);
            if (cached) {
              cached.canvas.className = "webgpuCanvas";
              return {
                ...cached,
                canvas: cached.canvas,
                uploaded: new Set<string>(),
                ready: false,
              };
            }
            target.className = "webgpuCanvas";
            const opened = await openRustRenderer(backend, target, width, height);
            return { ...opened, canvas: target, uploaded: new Set(), ready: false };
          },
          // A stalled backend is abandoned for the next one. If its host ever
          // arrives, free it here: the stage never mounted that canvas, so a
          // late device must not stay resident behind another presentation.
          release: (generation) => {
            generation.canvas.remove();
            try {
              generation.renderer.free();
            } catch {
              // Already freed or lost; nothing else owns it.
            }
          },
        });
        if (selection.kind === "unavailable") {
          throw new BackendPackageError(selection.failure, selection.detail);
        }
        const generation = selection.renderer;
        // The surface, its backing store and the frame camera all follow this
        // limit, so the next resize never asks for a texture the device rejects.
        if (generation.renderer.max_texture_dimension > 0) {
          surfaceLimit.current = generation.renderer.max_texture_dimension;
        }
        // A rebuilt generation publishes its own receipts. The counts belong to
        // the generation that published them, so inheriting them here would let
        // a restore look painted while the new canvas has presented nothing.
        if (host.current) {
          delete host.current.dataset.drawCode;
          delete host.current.dataset.frameTime;
          delete host.current.dataset.items;
          delete host.current.dataset.paints;
          delete host.current.dataset.meshes;
          delete host.current.dataset.missingTextures;
        }
        // The pane presents one canvas at a time, and a rebuilt generation
        // replaces the surface of the one it replayed.
        container.replaceChildren(generation.canvas);
        canvas.current = generation.canvas;
        active.current = generation;
        detach?.();
        detach = watchContext(generation.canvas, lifecycle);
        return generation;
      },
      snapshot: () => ({
        ron: props_.current.ron,
        plan: props_.current.plan,
        time_s: props_.current.time_s,
        width: size().width,
        height: size().height,
        assets: props_.current.assets.ids(),
      }),
      apply: async (generation, snapshot) => {
        // A reused host still holds the previous project's document, plan and
        // textures. Drop all three before the new project uploads its own.
        generation.uploaded.clear();
        generation.ready = false;
        generation.renderer.load_ron(snapshot.ron);
        const sized = applySize(generation.canvas);
        generation.renderer.resize(sized.width, sized.height);
        generation.renderer.set_plan(snapshot.plan);
        if (host.current) host.current.dataset.plan = snapshot.plan;
        uploads.current = uploadAll(generation);
        await uploads.current;
        if (active.current !== generation) return;
        generation.ready = true;
        // An image that decoded while the generation was still opening was
        // skipped by the first pass; take it before the first paint.
        uploadDecoded();
        observer ??= new ResizeObserver(resize);
        observer.observe(container);
        watchRatio();
      },
      paint: (_generation, snapshot) => paint(snapshot),
      release: (generation) => {
        if (active.current === generation) active.current = null;
        detach?.();
        detach = undefined;
        // Keep the canvas, surface and device for the next project open. A
        // lost generation is freed by the cache instead of being reused.
        keepStageHost({
          backend: generation.backend,
          module: generation.module,
          renderer: generation.renderer,
          canvas: generation.canvas,
        });
      },
      onStatus: (generation, state) => {
        const live = active.current;
        if (!live || state !== "ready") return;
        // The first generation is the requested backend; a later one exists
        // because a lost surface was rebuilt from the current document.
        props_.current.onStatus({
          kind: generation === 1 ? "webgpu" : "recovered",
          backend: live.backend,
          adapter: live.renderer.adapter_name,
          format: live.renderer.surface_format,
        });
        if (host.current) {
          host.current.dataset.rendererBackend = live.backend;
          host.current.dataset.rendererGeneration = String(generation);
        }
        schedule();
      },
      onFallback: (failure, detail) =>
        fail(replacingDevice ? "device-lost" : failure, detail),
    });
    life.current = lifecycle;
    void lifecycle.start();

    // A lost device has no frame of its own, so the watchdog is the only way to
    // notice one while the studio is idle: one boolean read, no readback.
    const watchdog = setInterval(() => {
      const generation = active.current;
      if (!generation || !alive()) return;
      if (generation.renderer.device_is_lost) recoverDevice();
    }, 250);

    return () => {
      stopped = true;
      clearInterval(watchdog);
      if (scheduled) cancelAnimationFrame(scheduled);
      observer?.disconnect();
      media?.removeEventListener("change", onRatio);
      detach?.();
      detach = undefined;
      present.current = () => {};
      report.current = () => {};
      life.current?.dispose();
      life.current = null;
    };
    // One device per mount: document and playhead changes go through the refs
    // below instead of rebuilding the surface.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reload the document only when its text really changed, keeping the device.
  const renderedRon = React.useRef<string | null>(null);
  React.useEffect(() => {
    const current = active.current;
    if (!current) {
      renderedRon.current = props.ron;
      return;
    }
    if (renderedRon.current === null || renderedRon.current === props.ron) {
      // The mount effect already loaded this text.
      renderedRon.current = props.ron;
      return;
    }
    renderedRon.current = props.ron;
    try {
      current.renderer.load_ron(props.ron);
      current.uploaded.clear();
      uploads.current = uploads.current
        .then(() => {
          if (active.current !== current) return;
          return props_.current.assets.ids().reduce(async (chain, id) => {
            await chain;
            if (active.current !== current) return;
            if (current.uploaded.has(id)) return;
            const image = props_.current.assets.decoded(id);
            if (!image) return;
            const bytes = await uploadBytes(image);
            if (active.current !== current) return;
            current.renderer.upload_texture(id, bytes.width, bytes.height, bytes.data);
            current.uploaded.add(id);
          }, Promise.resolve());
        })
        .then(() => {
          if (active.current !== current) return;
          try {
            current.renderer.set_plan(props_.current.plan);
          } catch (error) {
            report.current(error);
            return;
          }
          if (host.current) host.current.dataset.plan = props_.current.plan;
          present.current();
        })
        // A texture the device refused, or a plan that no longer matches the
        // document, must name itself instead of leaving the stage silent.
        .catch((error: unknown) => report.current(error));
    } catch (error) {
      report.current(error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.ron]);

  // A skin, clip, setup-pose or mix edit reloads one plan, never a device or
  // the document, so every unsaved edit is preserved across the switch.
  React.useEffect(() => {
    const current = active.current;
    if (!current) return;
    try {
      current.renderer.set_plan(props.plan);
    } catch (error) {
      report.current(error);
      return;
    }
    // Expose which plan is loaded so a browser check can wait for the edit
    // instead of racing the next presented frame.
    if (host.current) host.current.dataset.plan = props.plan;
    present.current();
  }, [props.plan]);

  React.useEffect(() => {
    present.current();
  }, [props.time_s]);

  // A live gizmo drag presents its draft document while the pointer is down:
  // the artwork and the overlay read one pose, and the committed revision and
  // its undo step stay untouched until the release applies that command.
  React.useEffect(() => {
    const current = active.current;
    if (!current) return;
    try {
      if (props.draftRon) current.renderer.preview_ron(props.draftRon);
      else current.renderer.clear_preview();
    } catch (error) {
      report.current(error);
      return;
    }
    if (host.current) host.current.dataset.draft = props.draftRon ? "1" : "0";
    present.current();
  }, [props.draftRon]);

  React.useEffect(() => {
    if (host.current) host.current.dataset.revision = String(props.revision ?? 0);
  }, [props.revision]);

  // Artwork that decodes after the generation opened - a freshly bound file, a
  // restored project, a re-imported asset - is uploaded here instead of
  // staying a white placeholder. A missing texture flattens the two-color
  // tint, so an un-uploaded image turns a keyed dark end into a document-only
  // change while its light end keeps drawing.
  React.useEffect(() => {
    refreshAssets.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.assets_generation]);

  // Zoom and pan paint from the same shared transform as the overlays.
  const cameraKey = JSON.stringify([
    props.camera.x,
    props.camera.y,
    props.camera.zoom,
    props.camera.center,
    props.pixels_per_unit,
    props.mirrored,
  ]);
  React.useEffect(() => {
    present.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraKey]);

  const pointer = (event: React.PointerEvent): Screen => {
    const box = canvas.current?.getBoundingClientRect();
    return {
      x: event.clientX - (box?.left ?? 0),
      y: event.clientY - (box?.top ?? 0),
    };
  };

  const selectAt = (event: React.PointerEvent) => {
    if (props.pan || props.preview || !props.sample) return;
    const at = pointer(event);
    const shared = view();
    const world = screenToWorld(shared, at);
    const hit = pickDrawable(props.sample, world);
    // Setup has no pose gizmo, so a joint has to be reachable from the stage
    // itself: the nearest bone the skeletal layer draws wins over the artwork,
    // which cannot name a joint without a slot and cannot name the joint under
    // an overlapping sprite at all.
    const bone = props.boneTargets
      ? boneHitAt(
          boneHits(props.skeleton, props.sample.nodes, overlayTransform(shared)),
          at,
        )
      : null;
    if (host.current) {
      host.current.dataset.pick = JSON.stringify({
        bone: hit?.slot.bone ?? "",
        slot: hit?.drawable.slot ?? "",
        attachment: hit?.drawable.attachment_id ?? "",
        kind: hit?.drawable.kind.kind ?? "",
        x: at.x,
        y: at.y,
        world: [world.x, world.y],
      });
      // What the pointer resolved, for browser checks: the bone the stage
      // selected, or the drawn skeleton's own verdict when it took the click.
      host.current.dataset.pickBone = bone || (hit?.slot.bone ?? "");
    }
    const target = bone ?? hit?.slot.bone;
    if (target) props.select(target);
  };

  return (
    <div
      className={"stage webgpuStage" + (props.pan ? " hand" : "") + (props.place ? " placing" : "")}
      ref={host}
      data-renderer="webgpu"
      data-camera={JSON.stringify({
        x: props.camera.x,
        y: props.camera.y,
        zoom: props.camera.zoom,
        center: props.camera.center ?? null,
        pixelsPerUnit: props.pixels_per_unit,
        mirrored: !!props.mirrored,
      })}
      data-draft="0"
      data-placing={props.place ? "1" : "0"}
      role="img"
      aria-label="WebGPU stage"
      onWheel={(event) => {
        props.setCamera({
          ...zoomBy(
            props.camera,
            Math.exp(-Math.max(-500, Math.min(500, event.deltaY)) * 0.0015),
          ),
          follow: false,
        });
      }}
      onPointerDown={(event) => {
        if (props.pan || event.button === 1 || event.altKey) {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            camera: { ...props.camera, follow: false },
            x: event.clientX,
            y: event.clientY,
          };
          return;
        }
        if (event.button === 0) {
          // Placement owns the click while the skeleton panel is armed: the
          // same projection the overlays draw with turns it into rig units.
          if (!props.pan && props.place) {
            event.preventDefault();
            props.place(screenToWorld(view(), pointer(event)));
            return;
          }
          selectAt(event);
        }
      }}
      onPointerMove={(event) => {
        const started = drag.current;
        if (!started) return;
        props.setCamera({
          ...started.camera,
          x: started.camera.x + event.clientX - started.x,
          y: started.camera.y + event.clientY - started.y,
        });
      }}
      onLostPointerCapture={() => (drag.current = null)}
    >
    </div>
  );
}
