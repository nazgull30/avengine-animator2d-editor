// Isolated WebGPU canvas for the studio stage.
//
// The component owns one `<canvas>` and nothing else: the document, its
// revision and every unsaved edit stay in the editor session, so choosing a
// renderer never reloads, resets or dirties a project. It presents through the
// browser surface — `draw()` records into the canvas texture and presents it —
// so no frame is read back to the CPU.
//
// Recovery is explicit and bounded:
// - a lost or outdated surface is reconfigured in place, keeping the document
//   and resident textures;
// - a lost device falls back to PixiJS with a localized sentence, because a
//   device generation cannot be reused;
// - a missing package, a missing adapter or an exception also falls back,
//   leaving every edit untouched.

import React from "react";
import type { RendererFailure, RendererStatus } from "./choice";
import {
  GpuPackageError,
  loadGpuPackage,
  type GpuModule,
  type GpuRenderer,
} from "./gpuPackage";
import { decodeRgba8 } from "./textures";

/** Presentation numbers the shared renderer needs besides the document. */
export type WebGpuStageProps = {
  /** Current document as RON, including unsaved edits. */
  ron: string;
  /** Clip to sample; `undefined` samples the rest pose. */
  clip?: string;
  /** Playhead in seconds. */
  time_s: number;
  /** Document units to CSS pixels. */
  pixelsPerUnit: number;
  /** Image assets the document may reference. */
  assets: {
    ids(): readonly string[];
    file(id: string): Blob | undefined;
  };
  onStatus(status: RendererStatus): void;
  onFallback(failure: RendererFailure, detail: string): void;
};

type Generation = {
  module: GpuModule;
  renderer: GpuRenderer;
  uploaded: Set<string>;
  pending: Promise<void>;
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

  const size = () => {
    const element = host.current;
    const scale = ratio();
    return {
      width: Math.max(1, Math.round((element?.clientWidth ?? 1) * scale)),
      height: Math.max(1, Math.round((element?.clientHeight ?? 1) * scale)),
      scale,
    };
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
      stopped = true;
      drop();
      props_.current.onFallback(failure, detail);
    };

    // Upload every asset once per generation; a document reload resets the set.
    const uploadAll = async (current: Generation) => {
      for (const id of props_.current.assets.ids()) {
        if (current.uploaded.has(id)) continue;
        const file = props_.current.assets.file(id);
        if (!file) continue;
        try {
          const image = await decodeRgba8(file);
          if (!alive() || generation.current !== current) return;
          current.renderer.upload_texture(id, image.width, image.height, image.data);
          current.uploaded.add(id);
        } catch (error) {
          fail("exception", String(error));
          return;
        }
      }
    };

    const paint = () => {
      const current = generation.current;
      if (!alive() || !current) return;
      const { width, height, scale } = size();
      const { clip, time_s: time, pixelsPerUnit } = props_.current;
      try {
        current.renderer.clear_frames();
        if (clip) {
          current.renderer.encode_frame(
            clip,
            time,
            pixelsPerUnit * scale,
            width / 2,
            height / 2,
          );
        }
        const code = current.renderer.draw();
        // Surface status for the receipt: 0 presented, 1 lost, 2 timeout,
        // 3 no canvas texture, 4 device lost.
        if (host.current) host.current.dataset.drawCode = String(code);
        if (code === 4) {
          fail("device-lost", current.renderer.device_lost_message);
          return;
        }
        if (code !== 0) {
          // A lost or outdated surface costs one reconfigure, not a device.
          current.renderer.recover_surface();
          current.renderer.clear_frames();
          if (clip) {
            current.renderer.encode_frame(
              clip,
              time,
              pixelsPerUnit * scale,
              width / 2,
              height / 2,
            );
          }
          current.renderer.draw();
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
    present.current = paint;

    // A lost device has no frame of its own, so the watchdog is the only way to
    // notice one while the studio is idle: one boolean read, no readback.
    const watchdog = setInterval(() => {
      const current = generation.current;
      if (!current || !alive()) return;
      if (current.renderer.device_is_lost) {
        fail("device-lost", current.renderer.device_lost_message);
      }
    }, 250);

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
        };
        generation.current = current;
        renderer.load_ron(props_.current.ron);
        current.pending = uploadAll(current);
        await current.pending;
        if (!alive()) return;
        props_.current.onStatus({
          kind: "webgpu",
          adapter: renderer.adapter_name,
          format: renderer.surface_format,
        });
        paint();
        observer = new ResizeObserver(() => {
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
        });
        observer.observe(container);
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
      observer?.disconnect();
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
            const file = props_.current.assets.file(id);
            if (!file || current.uploaded.has(id)) return;
            const image = await decodeRgba8(file);
            if (generation.current !== current) return;
            current.renderer.upload_texture(id, image.width, image.height, image.data);
            current.uploaded.add(id);
          }, Promise.resolve());
        })
        .then(() => {
          if (generation.current === current) present.current();
        });
    } catch (error) {
      props.onFallback("exception", String(error));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.ron]);

  React.useEffect(() => {
    present.current();
  }, [props.clip, props.time_s, props.pixelsPerUnit]);

  return (
    <div
      className="stage webgpuStage"
      ref={host}
      data-renderer="webgpu"
      role="img"
      aria-label="WebGPU stage"
    >
      <canvas ref={canvas} className="webgpuCanvas" />
    </div>
  );
}
