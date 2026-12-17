import { Application, Bounds } from "pixi.js";
import { scene, type Camera } from "../Stage";
import type { ImageAssets } from "../imageAssets";
import { toStageSample, type AnimatorSession } from "../session";
import { sampleForStage } from "../sampleForStage";

export type PreviewOptions = {
  clip?: string;
  skin?: string;
  times_s: readonly number[];
  cell_width: number;
  cell_height: number;
  columns: number;
  bones: boolean;
};

/** Render normalized requests without touching the editor's canvas or state. */
export async function renderPreview(
  session: AnimatorSession,
  images: ImageAssets,
  current: { clip: string | null; skin: string },
  options: PreviewOptions,
): Promise<string> {
  const { cell_width: width, cell_height: height, times_s, bones } = options;
  const columns = Math.min(options.columns, times_s.length);
  const footer = times_s.length > 1 ? 18 : 0;
  const viewport = height - footer;
  const clip = options.clip ?? current.clip;
  const skin = options.skin ?? current.skin;
  const poses = times_s.map((time_s) => ({
    time_s,
    sample: toStageSample(sampleForStage(session, { clip, skin, pose: null, time_s })),
  }));
  const sheet = document.createElement("canvas");
  sheet.width = columns * width;
  sheet.height = Math.ceil(poses.length / columns) * height;
  const ctx = sheet.getContext("2d");
  if (!ctx) throw Error("Preview requires Canvas 2D");
  ctx.fillStyle = "#20242c";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.fillStyle = "#f1f5ff";
  ctx.font = "12px monospace";
  ctx.textAlign = "center";

  const app = new Application();
  await app.init({
    width,
    height: viewport,
    resolution: 1,
    preference: "webgl",
    antialias: true,
    backgroundAlpha: 0,
    autoStart: false,
  });
  try {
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
    // Measure Stage art, not just joint origins. Ignore screen-sized markers
    // during fitting, but leave room for them even at the smallest cell size.
    const bounds = new Bounds();
    const camera: Camera = { x: 0, y: 0, zoom: 1 };
    for (const { sample } of poses) {
      // Fit unclipped artwork: inverse stencils don't bound the visible pixels.
      draw({ ...props, camera, sample: { ...sample, slot_clips: undefined }, bones: false });
      const art = app.stage.getLocalBounds();
      if (art.isValid) bounds.addBounds(art);
      for (const { world } of sample.nodes) {
        bounds.addFrame(world.tx, -world.ty, world.tx, -world.ty);
      }
    }
    if (bounds.isValid) {
      camera.center = {
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height / 2,
      };
      const zoom = Math.min(
        (width - 16) / bounds.width,
        (viewport - 16) / bounds.height,
      );
      if (Number.isFinite(zoom)) camera.zoom = zoom;
    }
    poses.forEach(({ sample, time_s }, index) => {
      const x = (index % columns) * width;
      const y = Math.floor(index / columns) * height;
      draw({ ...props, camera, sample, bones });
      ctx.drawImage(app.canvas, x, y);
      const label = `${Number(time_s.toFixed(3))}s`;
      if (footer) {
        ctx.fillStyle = "#f1f5ff";
        ctx.fillText(label, x + width / 2, y + height - 5, width - 4);
      } else {
        // A single selected frame keeps the full-height fitted pose, so overlay
        // the timestamp on its lower edge instead of reserving a footer.
        const bar = Math.min(width - 8, Math.ceil(ctx.measureText(label).width) + 12);
        ctx.fillStyle = "rgba(24, 28, 36, 0.82)";
        ctx.fillRect(x + (width - bar) / 2, y + height - 23, bar, 17);
        ctx.fillStyle = "#f1f5ff";
        ctx.fillText(label, x + width / 2, y + height - 10, width - 20);
      }
    });
    const png = sheet.toDataURL("image/png").split(",")[1];
    if (!png) throw Error("Could not encode preview PNG");
    return png;
  } finally {
    // The session's ImageAssets owns sprite textures and their sources.
    app.destroy(true, { children: true });
    sheet.width = sheet.height = 0;
  }
}
