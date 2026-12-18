// Aligned browser captures for the native frame-parity comparison.
//
// The video exporter's own offscreen stage is driven directly, without the
// editor UI, so the comparison controls the camera, the frame size and the
// background exactly. One stage per case renders every requested clip time at a
// single camera fitted over the artwork and joint origins of those times, and
// reports the fitted camera in document rig units so the native host can build
// an identical `Camera`. Nothing here inspects an image by eye; the stage canvas
// is returned as PNG base64 and the native comparison reduces both products to
// the same text metrics.
import { ImageAssets } from "../src/imageAssets";
import { sampleForStage } from "../src/sampleForStage";
import { createAnimatorSession } from "../src/session";
import { fitCameraIn, unionBounds, unionPoint, type BoundsRect } from "../src/video/render/fit";
import { openStage, type StageRenderer } from "../src/video/render/stage";

/** One texture entry of a portable project, as bytes the browser can decode. */
export type ParityAsset = { path: string; base64: string };

/** Camera the native host must reproduce, in document rig units. */
export type ParityCamera = {
  /** Pixels per rig unit, the stage `zoom` with `pixelsPerUnit` left at 1. */
  zoom: number;
  /** Document-space centre that maps to the middle of the frame. */
  centerX: number;
  centerY: number;
};

export type ParityFrame = {
  time_s: number;
  /** PNG base64 of the stage canvas, transparent background. */
  png: string;
  /** Renderer diagnostics reported by the production scene, empty on success. */
  diagnostics: string[];
};

export type ParityCaseResult = {
  camera: ParityCamera;
  frames: ParityFrame[];
};

export type ParityCase = {
  id: string;
  /** Portable project RON text. */
  ron: string;
  /** Texture bytes the document's `textures` map refers to. */
  assets: ParityAsset[];
  clip: string;
  times: number[];
  width: number;
  height: number;
};

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function stageCamera(x: number, y: number, zoom: number) {
  return { x: 0, y: 0, zoom, center: { x, y } };
}

/**
 * Render one case and return the fitted camera plus every PNG frame.
 *
 * The stage is torn down before returning, so repeated calls start from the
 * same empty offscreen application.
 */
export async function captureCase(request: ParityCase): Promise<ParityCaseResult> {
  const session = await createAnimatorSession();
  let images: ImageAssets | null = null;
  let stage: StageRenderer | null = null;
  try {
    session.loadRon(request.ron);
    const { document } = session.snapshot();
    const skin = document.default_skin;
    if (typeof skin !== "string" || !skin) throw Error("document has no default skin");
    const byPath = new Map(request.assets.map((asset) => [asset.path, asset.base64]));

    images = new ImageAssets();
    for (const [id, relative] of Object.entries(document.textures ?? {})) {
      const base64 = byPath.get(relative);
      if (!base64) throw Error(`missing bytes for texture ${id} at ${relative}`);
      const name = relative.split("/").at(-1) ?? relative;
      const loaded = await images.load(
        id,
        new File([bytesOf(base64)], name, { type: "image/png" }),
      );
      if (!loaded) throw Error(`cannot decode texture ${id} at ${relative}`);
    }

    stage = await openStage({ width: request.width, height: request.height }, images);

    const samples = request.times.map((time_s) =>
      sampleForStage(session, { clip: request.clip, skin, pose: null, time_s }),
    );

    // The exporter's rule: union the artwork bounds and the joint origins of
    // the frames the case draws, then fit one camera to that union.
    let union: BoundsRect | null = null;
    for (const sample of samples) {
      const measured = stage.measure(sample);
      if (measured.diagnostics.length) throw Error(measured.diagnostics.join("; "));
      union = unionBounds(union, measured.bounds);
      for (const { world } of sample.nodes) union = unionPoint(union, world.tx, -world.ty);
    }
    if (!union) throw Error("the case draws nothing visible");
    const fit = fitCameraIn(union, request.width, request.height);

    // `center` is Y-down stage space, so the document-space centre negates Y.
    const camera: ParityCamera = {
      zoom: fit.zoom,
      centerX: fit.center.x,
      centerY: -fit.center.y,
    };
    stage.setCamera(stageCamera(fit.center.x, fit.center.y, fit.zoom));

    const frames: ParityFrame[] = [];
    for (const [index, sample] of samples.entries()) {
      const diagnostics = [...stage.paint(sample)];
      frames.push({
        time_s: request.times[index],
        png: stage.canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""),
        diagnostics,
      });
    }
    return { camera, frames };
  } finally {
    stage?.dispose();
    images?.dispose();
    session.dispose();
  }
}
