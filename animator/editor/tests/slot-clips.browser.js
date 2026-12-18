import { ImageAssets } from "../src/imageAssets";
import { createAnimatorSession } from "../src/session";
import { renderPreview } from "../src/preview";
import { sampleForStage } from "../src/sampleForStage";
import { exportVideo } from "../src/video/exportVideo";
import { paintPose } from "./fixtures/posePainter.mjs";

const pt = (x, y) => ({ x, y });
const colors = ["#ffffff", "#0000ff", "#ff0000", "#00ff00"];
function fixture(mode) {
  const slots = ["paper", "mesh", "image", "stripe"].map((id, draw_order) => ({
    id, name: id, draw_order, layer: "base", bone: "root", default_attachment: id,
  }));
  const nodes = ["root", "carrier"].map((id, i) => {
    const local = i
      ? { translation: pt(10, -30), rotation_rad: Math.PI / 2, scale: pt(1, 2) }
      : { translation: pt(0, 0), rotation_rad: 0, scale: pt(1, 1) };
    return { id, name: id, parent: i ? "root" : null, rest: local, local, length: null };
  });
  const kinds = [pt(338, 180), null, pt(150, 160), pt(16, 180)].map((size, i) => {
    const asset = slots[i].id;
    return size ? { kind: "image", asset, size } : {
      kind: "mesh", asset, vertices: [pt(-150, -80), pt(0, -80), pt(0, 80), pt(-150, 80)],
      uvs: [pt(0, 1), pt(1, 1), pt(1, 0), pt(0, 0)], triangles: [[0, 1, 2], [0, 2, 3]], bone_influences: [],
    };
  });
  return {
    schema_version: mode === "legacy" ? 2 : 4, name: "Pennant", units: { pixels_per_unit: 1 },
    skeleton: { nodes }, slots, default_skin: "default",
    skins: [{ id: "default", name: "Default", slots: slots.map(({ id }, i) => ({
      slot: id, attachments: [{ id, name: id, kind: kinds[i],
        pivot: { offset: pt([0, 0, 75, -135][i], 0), rotation_rad: 0 } }],
    })) }],
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
    clips: [{ id: "hold", name: "Hold", duration_s: 0.125, looping: false, mask: null,
      transform_tracks: [], attachment_tracks: [], draw_order_tracks: [], events: [] }],
    slot_range_masks: mode === "legacy" ? undefined : [{
      id: "window", bone: "carrier", range: { first: "mesh", last: "image" }, invert: mode === "inverse",
      // World corners (-120,-70), (140,-70), (10,70) after rotation, scale and translation.
      polygon: [pt(-40, 65), pt(-40, -65), pt(100, 0)],
    }],
  };
}

export function movingFixture() {
  const doc = fixture("legacy");
  doc.clips[0].transform_tracks.push({ node: "carrier", rotation: [], scale: [],
    translation: [10, 140].map((x, i) => ({ time_s: i * 0.125, value: pt(x, -30), interpolation: { mode: "linear" } })) });
  return doc;
}

async function decode(blob, ctx, count) {
  // Read the opaque WebM writer's SimpleBlocks directly: real-time playback can
  // skip frames on a busy machine. This short clip has one zero-based cluster.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const frames = [];
  let offset = 0, failure;
  function vint(id) {
    const first = bytes[offset++];
    if (!first) throw Error("Invalid WebM element");
    const extra = Math.clz32(first) - 24;
    let value = id ? first : first & (127 >> extra);
    for (let i = 0; i < extra; i++) value = value * 256 + bytes[offset++];
    return value;
  }
  const decoder = new VideoDecoder({
    error: error => { failure = error; },
    output(frame) {
      try {
        if (frame.displayWidth !== 360 || frame.displayHeight !== 360) throw Error("Unexpected decoded frame size");
        const mediaTime = frame.timestamp / 1e6;
        const time_s = frames.length / 24;
        if (Math.abs(mediaTime - time_s) > 0.001) throw Error(`Expected ${time_s}s, got ${mediaTime}s`);
        ctx.drawImage(frame, 0, 0);
        frames.push({ time_s, mediaTime, decoded: ctx.getImageData(0, 0, 360, 360).data });
      } catch (error) { failure = error; } finally { frame.close(); }
    },
  });
  try {
    const header = new TextDecoder().decode(bytes.subarray(0, 512));
    decoder.configure({ codec: header.includes("V_VP9") ? "vp09.00.10.08" : "vp8" });
    while (offset < bytes.length) {
      const id = vint(true), size = vint(false);
      if (id === 0x18538067 || id === 0x1f43b675) continue; // Segment, Cluster
      if (id === 0xa3) decoder.decode(new EncodedVideoChunk({
        type: bytes[offset + 3] & 128 ? "key" : "delta",
        timestamp: view.getInt16(offset + 1) * 1000,
        data: bytes.subarray(offset + 4, offset + size),
      }));
      offset += size;
    }
    await decoder.flush();
    if (failure) throw failure;
    if (frames.length !== count) throw Error(`Decoded ${frames.length}/${count} frames`);
    return frames;
  } finally {
    if (decoder.state !== "closed") decoder.close();
  }
}

export async function compare(authored) {
  const session = await createAnimatorSession();
  const images = new ImageAssets();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const results = [];
  try {
    canvas.width = canvas.height = 16;
    for (const [i, slot] of fixture("legacy").slots.entries()) {
      ctx.fillStyle = colors[i];
      ctx.fillRect(0, 0, 16, 16);
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      await images.load(slot.id, new File([png], `${slot.id}.png`, { type: "image/png" }));
    }
    canvas.width = canvas.height = 360;
    // The offscreen document render is the only frame source left. A 354 px
    // cell drawn at 3,3 keeps the framing the deleted live stage produced.
    const sheetOf = async (request) => {
      const png = new Image();
      png.src = "data:image/png;base64," + await renderPreview(session, images, request, {
        times_s: [0], cell_width: 354, cell_height: 354, columns: 1, bones: false,
      });
      await png.decode();
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, 360, 360);
      ctx.drawImage(png, 3, 3);
      return ctx.getImageData(0, 0, 360, 360).data;
    };
    // The default live preview is replaced by the neutral Canvas2D painter, which
    // shares only the sample and the camera: the probes below stay independent
    // expectations, and the encoded frame is compared against this surface.
    const previewCanvas = document.createElement("canvas");
    previewCanvas.width = previewCanvas.height = 360;
    const previewOf = (time_s) => {
      const sample = sampleForStage(session, { skin: "default", clip: "hold", pose: null, time_s });
      paintPose(previewCanvas, sample, images, {
        camera: { x: 0, y: 0, zoom: 1, center: pt(0, 0) },
      });
      return previewCanvas.getContext("2d").getImageData(0, 0, 360, 360).data;
    };
    checkMotion();
    for (const mode of ["normal", "inverse", "legacy"]) {
      session.loadJson(JSON.stringify(fixture(mode)));
      const request = { skin: "default", clip: "hold" };
      const preview = previewOf(0);
      // The sheet is the offscreen render of the same request, so the probes
      // below compare the painter surface with the encoded frame source.
      const sheet = await sheetOf(request);
      // Probe both sides of both sloping edges and both untagged slots, on the
      // painter surface and on the PNG sheet.
      for (const [x, y, color] of [[45, 130, 3], [340, 140, 0], [100, 130, 1], [260, 130, 2],
        [100, 225, 1], [260, 225, 2], [160, 170, 1], [210, 170, 2]]) {
        const inside = y > 200 || Math.abs(x - 190) <= 30;
        const visible = mode === "legacy" || (mode === "normal") === inside;
        const expected = colors[color === 0 || color === 3 || visible ? color : 0];
        const at = (y * 360 + x) * 4;
        for (const [label, pixels] of [["stage", preview], ["PNG", sheet]]) {
          const rgb = pixels.slice(at, at + 3);
          if (rgb.some((v, i) => v !== parseInt(expected.slice(1 + i * 2, 3 + i * 2), 16))) {
            throw Error(`${label} ${mode} ${x},${y}: ${rgb} expected ${expected}`);
          }
        }
      }
      const blob = await exportVideo(session, images, { clip: "hold", skin: "default", format: "webm",
        preset: "compact", background: "#000000", repeats: 1 }, new AbortController().signal, () => {});
      const [frame] = await decode(blob, ctx, 3);
      comparePixels(mode, preview, frame);
    }

    // Gray backing makes multiply, screen and additive distinguishable from normal.
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 360, 360);
    const gray = await new Promise(resolve => canvas.toBlob(resolve));
    await images.load("paper", new File([gray], "paper.png", { type: "image/png" }));
    const doc = structuredClone(authored);
    doc.slots[1].blend_mode = "multiply";
    doc.slots[2].blend_mode = "screen";
    doc.slots[3].blend_mode = "additive";
    session.loadJson(JSON.stringify(doc));
    session.loadRon(session.exportRon().document);
    const previews = [];
    for (const time_s of [0, 1 / 24, 2 / 24]) {
      const preview = previewOf(time_s);
      for (const [x, expected] of [[45, "128,255,128"], [340, "128,128,128"],
        [160, time_s === 0 ? "0,0,128" : "128,128,128"],
        [270, time_s === 0 ? "128,128,128" : "255,128,128"]]) {
        const at = (170 * 360 + x) * 4;
        const rgb = preview.slice(at, at + 3);
        if (String(rgb) !== expected) throw Error(`Blended ${time_s} at ${x}: ${rgb} expected ${expected}`);
      }
      previews.push(preview);
    }
    const blob = await exportVideo(session, images, { clip: "hold", skin: "default", format: "webm",
      preset: "compact", background: "#000000", repeats: 1 }, new AbortController().signal, () => {});
    const frames = await decode(blob, ctx, 3);
    frames.forEach((frame, i) => comparePixels("moving blends", previews[i], frame));
    return results;
  } finally {
    images.dispose();
    session.dispose();
  }

  function comparePixels(mode, preview, { decoded, mediaTime }) {
    let sum = 0, different = 0;
    for (let i = 0; i < preview.length; i += 4) {
      let peak = 0;
      for (let j = i; j < i + 3; j++) {
        const error = Math.abs(preview[j] - decoded[j]);
        sum += error;
        peak = Math.max(peak, error);
      }
      if (peak > 32) different++;
    }
    const mae = sum / (360 * 360 * 3);
    if (mae > 4 || different > 360 * 360 * 0.03) throw Error(`${mode} at ${mediaTime}: MAE ${mae}, ${different} pixels >32`);
    results.push({ mode, mediaTime, mae, different });
  }

  async function checkMotion() {
    session.loadJson(JSON.stringify(authored));
    for (const time_s of [0, 0.125]) {
      const preview = previewOf(time_s);
      for (const [x, y, expected] of [[45, 130, "0,255,0"], [340, 140, "255,255,255"],
        [160, 170, time_s ? "255,255,255" : "0,0,255"]]) {
        const at = (y * 360 + x) * 4;
        const rgb = preview.slice(at, at + 3);
        if (String(rgb) !== expected) throw Error(`Animated ${time_s} at ${x},${y}: ${rgb}`);
      }
    }
  }
}
