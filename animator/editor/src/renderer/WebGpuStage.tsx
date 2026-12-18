// Isolated WebGPU canvas for the studio stage.
//
// The component owns one `<canvas>` and nothing else: the document, its
// revision and every unsaved edit stay in the editor session, so choosing a
// renderer never reloads, resets or dirties a project. It presents through the
// browser surface — `draw()` records into the canvas texture and presents it —
// so no frame is read back to the CPU.
//
// The same camera transform that places the PixiJS stage also builds the frame
// presentation and inverts pointer positions, so drawing, hit testing and every
// zoom, pan, resize or device-pixel-ratio change stay aligned by construction.
// Pointer selection and panning live here; editing overlays stay on the PixiJS
// stage for the dedicated overlay tasks.
//
// Recovery is explicit and bounded:
// - a lost or outdated surface is reconfigured in place, keeping the document
//   and resident textures;
// - a lost device falls back to PixiJS with a localized sentence, because a
//   device generation cannot be reused;
// - a missing package, a missing adapter or an exception also fall back,
//   leaving every edit untouched.

import React from "react";
import type { RendererFailure, RendererStatus } from "./choice";
import {
  GpuPackageError,
  loadGpuPackage,
  type GpuModule,
  type GpuRenderer,
} from "./gpuPackage";
import { uploadBytes } from "./textures";
import type { DecodedImage } from "../decodedImage";
import { pickDrawable } from "./pick";
import {
  presentationOf,
  screenToWorld,
  stageView,
  zoomBy,
  type Camera,
  type Screen,
} from "../editorCamera";
import type { StageSample } from "../sampleStage";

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
  /** Editor camera shared with the PixiJS stage and the hit test. */
  camera: Camera;
  /** Document rig units per CSS pixel conversion. */
  pixels_per_unit: number;
  /** Preview reflection, exactly as the PixiJS stage applies it. */
  mirrored?: boolean;
  /** Pan tool or preview: no pointer selection, the same as the PixiJS stage. */
  pan?: boolean;
  preview?: boolean;
  /** Sample the hit test walks; the same runtime sample the plan evaluates. */
  sample?: StageSample;
  select(id: string): void;
  setCamera(camera: Camera): void;
  onStatus(status: RendererStatus): void;
  onFallback(failure: RendererFailure, detail: string): void;
};

type Generation = {
  module: GpuModule;
  renderer: GpuRenderer;
  uploaded: Set<string>;
  pending: Promise<void>;
  /** Textures and the first plan are loaded; only then may a frame present. */
  ready: boolean;
};

/** Capped device pixel ratio, matching the PixiJS stage. */
function ratio() {
  return Math.min(globalThis.devicePixelRatio || 1, 2);
}

export function WebGpuStage(props: WebGpuStageProps) {
  const host = React.useRef<HTMLDivElement | null>(null);
  const canvas = React.useRef<HTMLCanvasElement | null>(null);
  const generation = React.useRef<Generation | null>(null);
  const present = React.useRef<() => void>(() => {});
  const props_ = React.useRef(props);
  props_.current = props;
  const drag = React.useRef<{ camera: Camera; x: number; y: number } | null>(null);

  const size = () => {
    const element = host.current;
    const scale = ratio();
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
      ratio(),
      !!props_.current.mirrored,
    );
  };

  // The surface size follows the canvas backing store, so it is set here and
  // nowhere else; CSS only scales it to the pane.
  const applySize = () => {
    const target = canvas.current;
    if (!target) return undefined;
    const next = size();
    if (target.width !== next.width || target.height !== next.height) {
      target.width = next.width;
      target.height = next.height;
    }
    return next;
  };

  React.useEffect(() => {
    const element = canvas.current;
    const container = host.current;
    if (!element || !container) return;
    let stopped = false;
    let observer: ResizeObserver | undefined;
    let media: MediaQueryList | undefined;
    const alive = () => !stopped;

    const drop = () => {
      const current = generation.current;
      generation.current = null;
      try {
        current?.renderer.free();
      } catch {
        // The device may already be gone; nothing to release.
      }
    };

    const fail = (failure: RendererFailure, detail: string) => {
      if (!alive()) return;
      if (host.current) host.current.dataset.failure = detail;
      stopped = true;
      drop();
      props_.current.onFallback(failure, detail);
    };

    // One decoded image per asset feeds both the GPU upload and the Pixi
    // adapter, so this path never decodes the file a second time.
    const upload = async (current: Generation, id: string) => {
      const image = props_.current.assets.decoded(id);
      if (!image) return;
      const bytes = await uploadBytes(image);
      if (!alive() || generation.current !== current) return;
      current.renderer.upload_texture(id, bytes.width, bytes.height, bytes.data);
      current.uploaded.add(id);
    };

    // Upload every asset once per generation; a document reload resets the set.
    const uploadAll = async (current: Generation) => {
      for (const id of props_.current.assets.ids()) {
        if (current.uploaded.has(id)) continue;
        try {
          await upload(current, id);
        } catch (error) {
          fail("exception", String(error));
          return;
        }
        if (!alive() || generation.current !== current) return;
      }
    };

    const paint = () => {
      const current = generation.current;
      // A frame prepared before its textures are resident would ask the host
      // for a missing asset, so a generation paints only once it is ready.
      if (!alive() || !current || !current.ready) return;
      const frame = view();
      const time = props_.current.time_s;
      // One playhead step paints one frame: the stage owns no clock, so the
      // editor's transport cannot be advanced twice per animation frame.
      const record = (receipt: ReturnType<GpuRenderer["encode_plan_frame"]>, code: number) => {
        if (!host.current) return;
        host.current.dataset.drawCode = String(code);
        host.current.dataset.frameTime = String(receipt.time_s);
        host.current.dataset.items = String(receipt.items);
        host.current.dataset.meshes = String(receipt.meshes);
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
        current.renderer.set_presentation(
          presentation.scale,
          presentation.offsetX,
          presentation.offsetY,
          presentation.frameHeight,
          presentation.mirrorX,
          false,
        );
        const encode = () => {
          current.renderer.clear_frames();
          const receipt = current.renderer.encode_plan_frame(
            time,
            presentation.scale,
            presentation.offsetX,
            presentation.offsetY,
          );
          return receipt;
        };
        const receipt = encode();
        const code = current.renderer.draw();
        // Surface status for the receipt: 0 presented, 1 lost, 2 timeout,
        // 3 no canvas texture, 4 device lost.
        record(receipt, code);
        if (code === 4) {
          fail("device-lost", current.renderer.device_lost_message);
          return;
        }
        if (code !== 0) {
          // A lost or outdated surface costs one reconfigure, not a device.
          current.renderer.recover_surface();
          const recovered = encode();
          record(recovered, current.renderer.draw());
          props_.current.onStatus({
            kind: "recovered",
            adapter: current.renderer.adapter_name,
            format: current.renderer.surface_format,
          });
        }
      } catch (error) {
        fail("surface-lost", String(error));
      }
    };
    let scheduled = 0;
    const schedule = () => {
      if (scheduled || !alive()) return;
      scheduled = requestAnimationFrame(() => {
        scheduled = 0;
        paint();
      });
    };
    present.current = schedule;

    // A lost device has no frame of its own, so the watchdog is the only way to
    // notice one while the studio is idle: one boolean read, no readback.
    const watchdog = setInterval(() => {
      const current = generation.current;
      if (!current || !alive()) return;
      if (current.renderer.device_is_lost) {
        fail("device-lost", current.renderer.device_lost_message);
      }
    }, 250);

    const resize = () => {
      const next = generation.current;
      if (!next || !alive()) return;
      const sized = applySize();
      const width = sized?.width ?? 1;
      const height = sized?.height ?? 1;
      try {
        next.renderer.resize(width, height);
      } catch (error) {
        fail("surface-lost", String(error));
        return;
      }
      paint();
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

    const start = async () => {
      try {
        const module = await loadGpuPackage();
        if (!alive()) return;
        const sized = applySize();
        const { width, height } = sized ?? size();
        const renderer = await module.BrowserRenderer.create_for_canvas(
          element,
          width,
          height,
        );
        if (!alive()) {
          renderer.free();
          return;
        }
        const current: Generation = {
          module,
          renderer,
          uploaded: new Set(),
          pending: Promise.resolve(),
          ready: false,
        };
        generation.current = current;
        renderer.load_ron(props_.current.ron);
        try {
          renderer.set_plan(props_.current.plan);
        } catch (error) {
          fail("exception", String(error));
          return;
        }
        if (host.current) host.current.dataset.plan = props_.current.plan;
        current.pending = uploadAll(current);
        await current.pending;
        if (!alive()) return;
        current.ready = true;
        props_.current.onStatus({
          kind: "webgpu",
          adapter: renderer.adapter_name,
          format: renderer.surface_format,
        });
        paint();
        observer = new ResizeObserver(resize);
        observer.observe(container);
        watchRatio();
      } catch (error) {
        if (!alive()) return;
        const failure: RendererFailure =
          error instanceof GpuPackageError ? error.failure : "adapter";
        fail(failure, error instanceof Error ? error.message : String(error));
      }
    };
    void start();

    return () => {
      stopped = true;
      clearInterval(watchdog);
      if (scheduled) cancelAnimationFrame(scheduled);
      observer?.disconnect();
      media?.removeEventListener("change", onRatio);
      present.current = () => {};
      drop();
    };
    // One device per mount: document and playhead changes go through the refs
    // below instead of rebuilding the surface.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reload the document only when its text really changed, keeping the device.
  const renderedRon = React.useRef<string | null>(null);
  React.useEffect(() => {
    const current = generation.current;
    if (!current || current === null) {
      renderedRon.current = props.ron;
      return;
    }
    if (renderedRon.current === null) {
      // The mount effect already loaded this text.
      renderedRon.current = props.ron;
      return;
    }
    if (renderedRon.current === props.ron) return;
    renderedRon.current = props.ron;
    try {
      current.renderer.load_ron(props.ron);
      current.uploaded.clear();
      const previous = current.pending;
      current.pending = previous
        .then(() => {
          if (generation.current !== current) return;
          return props_.current.assets.ids().reduce(async (chain, id) => {
            await chain;
            if (generation.current !== current) return;
            if (current.uploaded.has(id)) return;
            const image = props_.current.assets.decoded(id);
            if (!image) return;
            const bytes = await uploadBytes(image);
            if (generation.current !== current) return;
            current.renderer.upload_texture(id, bytes.width, bytes.height, bytes.data);
            current.uploaded.add(id);
          }, Promise.resolve());
        })
        .then(() => {
          if (generation.current !== current) return;
          try {
            current.renderer.set_plan(props_.current.plan);
          } catch (error) {
            props_.current.onFallback("exception", String(error));
            return;
          }
          if (host.current) host.current.dataset.plan = props_.current.plan;
          present.current();
        });
    } catch (error) {
      props.onFallback("exception", String(error));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.ron]);

  // A skin, clip, setup-pose or mix edit reloads one plan, never a device or
  // the document, so every unsaved edit is preserved across the switch.
  React.useEffect(() => {
    const current = generation.current;
    if (!current) return;
    try {
      current.renderer.set_plan(props.plan);
    } catch (error) {
      props.onFallback("exception", String(error));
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

  // Zoom and pan paint from the same shared transform as the PixiJS stage.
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
    if (host.current) {
      host.current.dataset.pick = JSON.stringify({
        bone: hit?.slot.bone ?? "",
        slot: hit?.drawable.slot ?? "",
        attachment: hit?.drawable.attachment_id ?? "",
        kind: hit?.drawable.kind.kind ?? "",
        x: at.x,
        y: at.y,
        world: [world.x, world.y],
        originY: shared.originY,
        unit: shared.unit,
        zoom: shared.zoom,
        count: props.sample.drawables.length,
        time: props.time_s,
        nearest: (() => {
          let best = null;
          for (const drawable of props.sample.drawables) {
            const m = drawable.attachment_world;
            const distance = Math.hypot(m.tx - world.x, m.ty - world.y);
            if (!best || distance < best.distance) {
              best = {
                distance: Math.round(distance * 10) / 10,
                kind: drawable.kind.kind,
                size:
                  drawable.kind.kind === "rect" || drawable.kind.kind === "image"
                    ? [drawable.kind.size.x, drawable.kind.size.y]
                    : null,
                origin: [Math.round(m.tx), Math.round(m.ty)],
              };
            }
          }
          return best;
        })(),
      });
    }
    if (hit?.slot.bone) props.select(hit.slot.bone);
  };

  return (
    <div
      className={"stage webgpuStage" + (props.pan ? " hand" : "")}
      ref={host}
      data-renderer="webgpu"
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
        if (event.button === 0) selectAt(event);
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
      <canvas ref={canvas} className="webgpuCanvas" />
    </div>
  );
}
