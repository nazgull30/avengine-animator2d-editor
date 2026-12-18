import { ImageAssets } from "../src/imageAssets";
import { createAnimatorSession } from "../src/session";
import { renderPreview } from "../src/preview";
import { exportVideo } from "../src/video/exportVideo";
import { CAPTURE_CLEAR_RGBA8 } from "../src/capture/request";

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

// Straight RGBA oracle, independent of any renderer and browser compositing.
//
// The shared capture pass clears its target to one opaque colour, so both slots
// composite over that base instead of over transparent black. Only a pixel no
// artwork touched stays exactly the clear colour, and the export's transparent
// alpha pass turns it into the caller fill; everything else stays opaque.
function reference(mode, x, y, background) {
  const f = alpha[y] / 255, b = alpha[x] / 255;
  const clear = CAPTURE_CLEAR_RGBA8.map((value) => value / 255);
  const dst = clear.map((base, i) => (back[i] / 255) * b + base * (1 - b));
  const rgb = front.map((v, i) => {
    const src = (v / 255) * f;
    const d = dst[i];
    const c = mode === "normal" ? src + d * (1 - f) :
      mode === "additive" ? Math.min(1, src + d) :
      mode === "multiply" ? d * (src + 1 - f) :
      1 - (1 - d) * (1 - src);
    return Math.round(255 * c);
  });
  if (f === 0 && b === 0) return background ? [...background, 255] : [0, 0, 0, 0];
  return [...rgb, 255];
}

export async function testOverlap(video) {
  const captures = {};
  for (const mode of ["normal", "additive", "multiply", "screen"]) {
    Object.assign(captures, await testMode(mode, video));
  }
  return captures;
}

async function testMode(mode, video) {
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
    // The shared offscreen renderer is the only surface left: the removed live
    // preview and video stage used to be compared here too. Blend coverage stays
    // on the encoded formats below.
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
        // Encoded frames carry palette and chroma-subsampling error on top of the
        // straight-RGBA oracle; the loose tolerance is the codec's, not the blend's.
        compare(`overlap-${format}`, media, [16, 20, 24], 12);
      } finally { URL.revokeObjectURL(url); }
    }
    return captures;
  } finally {
    session.dispose();
    images.dispose();
  }
}
