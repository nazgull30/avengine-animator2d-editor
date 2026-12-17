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

/** Square edge, or an explicit rectangle for non-square sheet cells. */
export type StageSize = number | { readonly width: number; readonly height: number };

export type StageRenderer = {
  /** The encoder frame source; transparent background. */
  readonly canvas: HTMLCanvasElement;
  readonly frameWidth: number;
  readonly frameHeight: number;
  setCamera(camera: Camera): void;
  measure(sample: StageSample): StageMeasure;
  paint(sample: StageSample): readonly string[];
  dispose(): void;
};

const IDENTITY: Camera = { x: 0, y: 0, zoom: 1 };

/**
 * Open one offscreen stage for the whole export. A number opens a square
 * stage; `{ width, height }` opens a rectangular one for non-square cells.
 */
export async function openStage(
  size: StageSize,
  images: ImageAssets,
): Promise<StageRenderer> {
  const width = typeof size === "number" ? size : size.width;
  const height = typeof size === "number" ? size : size.height;
  const app = new Application();
  try {
    await app.init({
      width,
      height,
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
    frameWidth: width,
    frameHeight: height,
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
