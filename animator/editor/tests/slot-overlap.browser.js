import { Application } from "pixi.js";
import { scene } from "../src/Stage";
import { ImageAssets } from "../src/imageAssets";
import { createAnimatorSession } from "../src/session";
import { sampleForStage } from "../src/sampleForStage";
import { renderPreview } from "../src/preview";
import { openStage } from "../src/video/render/stage";
import { exportVideo } from "../src/video/exportVideo";

const back = [32, 96, 224], front = [224, 160, 32];
const alpha = [0, 128, 255];
const size = 300;
const pose = { translation: { x: 0, y: 145 }, rotation_rad: 0, scale: { x: 1, y: 1 } };
const slots = ["back", "front"].map((id, draw_order) => ({
  id, name: id, bone: "root", layer: "base", default_attachment: id, draw_order,
}));
const rig = {
  schema_version: 2, name: "Overlap", units: { pixels_per_unit: 1 },
  skeleton: { nodes: [{ id: "root", name: "Root", parent: null, rest: pose, local: pose, length: null }] },
  clips: [{ id: "hold", name: "Hold", duration_s: 0.1, looping: false, mask: null,
    transform_tracks: [], attachment_tracks: [], draw_order_tracks: [], events: [] }],
  slots, default_skin: "default",
  skins: [{ id: "default", name: "Default", slots: slots.map(({ id }) => ({
    slot: id, attachments: [{ id, name: id, pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
      kind: { kind: "image", asset: id, size: { x: size, y: size }, region: null } }],
  })) }],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
};

// Straight RGBA oracle, independent of Pixi and browser compositing.
function reference(mode, x, y, background) {
  const f = alpha[y] / 255, b = alpha[x] / 255;
  const a = mode === "additive" ? Math.min(1, f + b) : f + b * (1 - f);
  const rgb = front.map((v, i) => {
    const w = back[i];
    const mixed = mode === "multiply" ? v * w / 255 :
      mode === "screen" ? v + w - v * w / 255 : v;
    const c = mode === "additive" ? Math.min(255, v * f + w * b) :
      mixed * f * b + v * f * (1 - b) + w * b * (1 - f);
    return Math.round(background ? c + background[i] * (1 - a) : a ? c / a : 0);
  });
  return [...rgb, background ? 255 : Math.round(255 * a)];
}

export async function testOverlap(video) {
  const captures = {};
  for (const mode of ["normal", "additive", "multiply", "screen"]) {
    Object.assign(captures, await testMode(mode, video));
  }
  return captures;
}

async function testMode(mode, video) {
  const app = new Application();
  await app.init({ width: size, height: size, autoStart: false, preference: "webgl", backgroundAlpha: 0 });
  const session = await createAnimatorSession();
  const images = new ImageAssets();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const captures = {};
  function compare(name, source, background, tolerance = 2) {
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(source, 0, 0, size, size);
    name += `-${mode}`;
    captures[name] = canvas.toDataURL();
    let max = [0, 0, 0, 0];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
      const expected = reference(mode, x, y, background);
      const actual = ctx.getImageData(60 + x * 90, 60 + y * 90, 1, 1).data;
      max = expected.map((v, i) => Math.max(max[i], Math.abs(actual[i] - v)));
      if (Math.max(...max) > tolerance) throw Error(`${name} ${x},${y}: ${actual} expected ${expected} ±${tolerance}`);
    }
    console.log(`${name} max RGBA error: ${max}`);
  }
  try {
    const grid = ctx.createImageData(3, 3);
    for (let i = 0; i < 9; i++) grid.data.set(reference(mode, i % 3, Math.floor(i / 3)), i * 4);
    ctx.putImageData(grid, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, 0, 0, 3, 3, 0, 0, size, size);
    captures[`overlap-reference-${mode}`] = canvas.toDataURL();
    ctx.imageSmoothingEnabled = true;
    session.loadJson(JSON.stringify({ ...rig, slots: [slots[0], { ...slots[1], blend_mode: mode }] }));
    for (const { id, draw_order } of slots) {
      ctx.clearRect(0, 0, size, size);
      alpha.forEach((a, i) => {
        ctx.fillStyle = `rgba(${draw_order ? front : back},${a / 255})`;
        if (draw_order) ctx.fillRect(0, i * 100, size, 100);
        else ctx.fillRect(i * 100, 0, 100, size);
      });
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      await images.load(id, new File([png], `${id}.png`, { type: "image/png" }));
    }
    const request = { skin: "default", clip: "hold", pose: null, time_s: 0 };
    const sample = sampleForStage(session, request);
    const draw = scene(app);
    const props = { images, preview: true, bones: false, select() {}, camera: { x: 0, y: 0, zoom: 1 } };
    // Reuse the same display objects as when switching modes or undoing an edit.
    const previous = mode === "multiply" ? "additive" : "multiply";
    draw({ ...props, sample: { ...sample, slots: sample.slots.map(slot =>
      slot.id === "front" ? { ...slot, blend_mode: previous } : slot) } });
    draw({ ...props, sample });
    compare("overlap-preview", app.canvas);
    const stage = await openStage(size, images);
    try {
      stage.paint(sample);
      compare("overlap-video", stage.canvas);
    } finally { stage.dispose(); }
    const png = new Image();
    png.src = "data:image/png;base64," + await renderPreview(session, images, request, {
      times_s: [0], cell_width: size, cell_height: size, columns: 1, bones: false,
    });
    await png.decode();
    compare("overlap-png", png, [32, 36, 44]);
    for (const format of video ? ["gif", "webm", "mp4"] : ["gif"]) {
      const blob = await exportVideo(session, images, {
        clip: "hold", skin: "default", format, preset: "compact", background: "#101418", repeats: 1,
      }, new AbortController().signal, () => {});
      const url = URL.createObjectURL(blob);
      try {
        const media = format === "gif" ? new Image() : document.createElement("video");
        await new Promise((resolve, reject) => {
          media[format === "gif" ? "onload" : "onloadeddata"] = resolve;
          media.onerror = () => reject(Error(`Could not decode ${format}`));
          media.src = url;
        });
        if (format !== "gif") {
          // Wait for a presented frame, not just loaded metadata.
          await new Promise((resolve, reject) => {
            media.onseeked = resolve;
            media.onerror = () => reject(Error(`Could not seek ${format}`));
            media.currentTime = 0.04;
          });
        }
        compare(`overlap-${format}`, media, [16, 20, 24], 12);
      } finally { URL.revokeObjectURL(url); }
    }
    return captures;
  } finally {
    app.destroy(true, { children: true });
    session.dispose();
    images.dispose();
  }
}
