/**
 * Detached stage for video frames: one Pixi application renders sampled
 * geometry at a fixed camera, exactly like the PNG preview does, and its canvas
 * is copied onto the encoder frame. Nothing here touches the editor canvas,
 * camera or selection.
 */
import { Application } from "pixi.js";
import { destroyApp } from "../../pixiApp";
import { scene, type Camera } from "../../Stage";
import type { ImageAssets } from "../../imageAssets";
import type { StageSample } from "../../sampleStage";
import type { BoundsRect } from "./fit";
import { VideoExportError } from "./plan";

export type StageMeasure = {
  /** Union of the rendered artwork bounds at unit zoom, `null` when empty. */
  bounds: BoundsRect | null;
  /** Renderer diagnostics, e.g. a missing sprite texture. */
  diagnostics: readonly string[];
};

export type StageRenderer = {
  /** The encoder frame source; size x size, transparent background. */
  readonly canvas: HTMLCanvasElement;
  setCamera(camera: Camera): void;
  measure(sample: StageSample): StageMeasure;
  paint(sample: StageSample): readonly string[];
  dispose(): void;
};

const IDENTITY: Camera = { x: 0, y: 0, zoom: 1 };

/** Open one offscreen stage at `size` for the whole export. */
export async function openStage(
  size: number,
  images: ImageAssets,
): Promise<StageRenderer> {
  const app = new Application();
  try {
    await app.init({
      width: size,
      height: size,
      resolution: 1,
      preference: "webgl",
      antialias: true,
      backgroundAlpha: 0,
      autoStart: false,
    });
  } catch (error) {
    throw new VideoExportError(
      "render_failed",
      `Cannot open the offscreen stage: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  let camera: Camera = IDENTITY;
  const draw = scene(app);
  const props = {
    images,
    selected: "",
    select: () => {},
    setCamera: () => {},
    grid: false,
    pan: false,
    preview: false,
  };
  let disposed = false;

  const render = (sample: StageSample, view: Camera): readonly string[] => {
    if (disposed) throw new VideoExportError("render_failed", "The offscreen stage is closed");
    return draw({ ...props, camera: view, sample, bones: false });
  };

  return {
    canvas: app.canvas,
    setCamera(next: Camera) {
      camera = next;
    },
    measure(sample: StageSample): StageMeasure {
      // Measure at unit zoom so the fitted camera later only scales the union.
      // Pixi intersects bounds with even an inverse stencil. Fit the full art.
      const diagnostics = render({ ...sample, slot_clips: undefined }, IDENTITY);
      const local = app.stage.getLocalBounds();
      const bounds = local.isValid
        ? { x: local.x, y: local.y, width: local.width, height: local.height }
        : null;
      return { bounds, diagnostics };
    },
    paint(sample: StageSample): readonly string[] {
      return render(sample, camera);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      // The caller owns ImageAssets and its textures; only the stage goes away.
      destroyApp(app);
    },
  };
}
