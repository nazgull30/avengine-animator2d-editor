// Live rehearsal monitor drawn from the shared Rust offscreen renderer.
//
// One `<canvas>` presents every side of the rehearsal side by side, but the
// artwork is no longer painted by a second PixiJS application: each side is a
// real frame of the shared Rust renderer, read back from its own colour target
// and blitted into the visible canvas. Bones are the same renderer-independent
// Canvas2D overlay description the editing stage uses, projected through the
// camera the frames were captured with.
//
// The camera fits one expanding document-space envelope per rehearse group, so
// motion inside the same group never re-centres either half. A repaint is
// generation-guarded: only the newest request reaches the canvas, and the
// `data-request`/`data-paint` pair lets a browser check wait for real pixels.

import { useLayoutEffect, useRef, useState } from "react";
import type { ImageAssets } from "../imageAssets";
import { toStageSample, type Sample } from "../session/types";
import {
  skeletonFromSample,
  type SkeletonBoneLength,
} from "../renderer/overlays/live";
import { skeletalOverlay } from "../renderer/overlays/skeletal";
import { paintOverlay } from "../renderer/overlays/canvas";
import { RehearsalCapture, type RehearsalSide } from "./capture";

/** The stage caps its backing store at two device pixels per CSS pixel. */
const MAX_RATIO = 2;

export type MonitorProps = {
  images: ImageAssets;
  /** Current document as RON; the offscreen renderer loads it once. */
  ron: string;
  /** Selected skin, used by a plan that names it. */
  skin: string;
  /** Document pixels per rig unit, multiplied in by the renderer. */
  pixelsPerUnit: number;
  /** One plan and playhead per side, in presentation order. */
  sides: readonly RehearsalSide[];
  /** The same poses, for the bones overlay. */
  samples: readonly Sample[];
  /** Envelope key: a new group resets the expanding fit. */
  group: string;
  bones: boolean;
  /** Authored bone lengths, so the skeletal overlay draws real bones. */
  skeleton?: readonly SkeletonBoneLength[];
};

function ratioNow() {
  const ratio = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  return Math.min(Math.max(ratio, 1), MAX_RATIO);
}

/** Reusable cell canvas that blits one readback into the visible surface. */
function blitter(ctx: CanvasRenderingContext2D) {
  const cell = document.createElement("canvas");
  const cellContext = cell.getContext("2d");
  if (!cellContext) throw Error("Canvas unavailable");
  return (rgba: Uint8Array, width: number, height: number, x: number) => {
    if (cell.width !== width || cell.height !== height) {
      cell.width = width;
      cell.height = height;
    }
    cellContext.putImageData(
      new ImageData(new Uint8ClampedArray(rgba), width, height),
      0,
      0,
    );
    ctx.drawImage(cell, x, 0);
  };
}

export function Monitor({
  images,
  ron,
  skin,
  pixelsPerUnit,
  sides,
  samples,
  group,
  bones,
  skeleton,
}: MonitorProps) {
  const surface = useRef<HTMLCanvasElement>(null);
  const capture = useRef<RehearsalCapture | null>(null);
  const [error, fail] = useState("");
  const frame = useRef({ ron, skin, pixelsPerUnit, sides, samples, group, bones, skeleton });
  const request = useRef(0);
  /** One render runs at a time; a request during it asks for one more pass. */
  const busy = useRef(false);
  const dirty = useRef(false);

  /**
   * Repaint the monitor, coalescing requests.
   *
   * A rehearsal scrubs and plays faster than an offscreen frame is read back, so
   * a queued render per request would fall minutes behind. Instead one render
   * runs at a time and a request that arrives during it marks the monitor dirty:
   * the loop then renders exactly one more frame, which is always the newest
   * pose, so the queue never grows past one and the canvas never shows stale
   * work.
   */
  async function paint() {
    if (busy.current) {
      dirty.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        dirty.current = false;
        await render();
      } while (dirty.current);
    } finally {
      busy.current = false;
    }
  }

  async function render() {
    const current = frame.current;
    const canvas = surface.current;
    const engine = capture.current;
    if (!canvas || !engine || current.sides.length === 0) return;
    const generation = request.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return fail("Canvas unavailable");
    const ratio = ratioNow();
    const count = current.sides.length;
    const width = Math.floor(canvas.clientWidth * ratio / count);
    const height = Math.floor(canvas.clientHeight * ratio);
    if (!width || !height) return;
    if (canvas.width !== width * count || canvas.height !== height) {
      canvas.width = width * count;
      canvas.height = height;
    }
    try {
      const rendered = await engine.render(
        {
          ron: current.ron,
          skin: current.skin,
          sides: current.sides,
          cell_width: width,
          cell_height: height,
          group: current.group,
          assets: {
            ids: () => images.ids(),
            file: (id) => images.blob(id),
            decoded: (id) => images.decoded(id),
          },
        },
        current.pixelsPerUnit,
      );
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const blit = blitter(ctx);
      rendered.frames.forEach((frame, index) => {
        const x = index * width;
        blit(frame.rgba, frame.width, frame.height, x);
        const sample = current.samples[index];
        if (!sample) return;
        // A rig without artwork still shows its skeleton, exactly like the
        // canvas painter this replaced.
        if (!current.bones && sample.drawables.length) return;
        const { bones: drawn, joints } = skeletonFromSample(
          toStageSample(sample),
          current.skeleton,
          "",
        );
        paintOverlay(
          ctx,
          skeletalOverlay({
            view: {
              x: rendered.camera.origin_px[0] + x,
              // The renderer flips once around the cell height, so the overlay
              // origin sits one cell height above the presentation offset.
              y: height - rendered.camera.origin_px[1],
              scale: rendered.unit,
            },
            bones: drawn,
            joints,
          }),
          { ratio: 1 },
        );
      });
      canvas.dataset.paint = String(generation);
      canvas.dataset.backend = rendered.backend;
      fail("");
    } catch (cause) {
      fail(String(cause));
    }
  }

  /** Mark one new request and return the generation it owns. */
  function schedule() {
    request.current += 1;
    const canvas = surface.current;
    if (canvas) canvas.dataset.request = String(request.current);
    void paint();
    return request.current;
  }

  useLayoutEffect(() => {
    frame.current = { ron, skin, pixelsPerUnit, sides, samples, group, bones, skeleton };
    if (capture.current) schedule();
  });

  useLayoutEffect(() => {
    const canvas = surface.current!;
    const engine = new RehearsalCapture();
    capture.current = engine;
    const observer = new ResizeObserver(() => schedule());
    const unsubscribe = images.subscribe(() => {
      engine.invalidate();
      schedule();
    });
    observer.observe(canvas);
    schedule();
    return () => {
      observer.disconnect();
      unsubscribe();
      engine.close();
      capture.current = null;
    };
    // The engine lives for the component's lifetime; documents, poses and the
    // toggles reach it through `frame.current`, so this effect never reopens a
    // device just because a clip, playhead or skin changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images]);

  return <div className="rhMonitor">
    <canvas ref={surface} aria-label="Character preview" />
    {samples.length === 2 && <div className="rhDivider" />}
    {error && <span role="alert">{error}</span>}
  </div>;
}
