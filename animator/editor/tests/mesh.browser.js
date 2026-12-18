import { influenceTargets } from "../src/influence";
import { ImageAssets } from "../src/imageAssets";
import { createAnimatorSession } from "../src/session";
import {
  angleForStage,
  mixForStage,
  sampleForStage,
} from "../src/sampleForStage";
import { renderPreview } from "../src/preview";
import { exportVideo } from "../src/video/exportVideo";
import { cameraProjection } from "../src/editorCamera";
import { pickBone } from "../src/renderer/pick";
import { meshOverlay } from "../src/renderer/overlays/mesh.ts";
import { paintOverlay } from "../src/renderer/overlays/canvas.ts";
import { paintPose } from "./fixtures/posePainter.mjs";

function check(ok, label) {
  if (!ok) throw Error(label);
}

const point = (x, y) => ({ x, y });
const transform = (x, y) => ({ translation: point(x, y), rotation_rad: 0, scale: point(1, 1) });
function fixture(weighted) {
  const mesh = {
    kind: "mesh", asset: "atlas", region: [16, 8, 32, 32],
    vertices: [point(-80, -50), point(80, -50), point(80, 50), point(-80, 50)],
    uvs: [point(0, 1), point(1, 1), point(1, 0), point(0, 0)],
    triangles: [[0, 1, 2], [0, 2, 3]],
    bone_influences: weighted ? [
      { bone: "root", weights: [1, 0.25, 0.25, 1] },
      { bone: "tip", weights: [0, 0.75, 0.75, 0] },
    ] : [],
  };
  const image = (size) => ({ kind: "image", asset: "atlas", size, region: [0, 0, 8, 8] });
  const kinds = [image(point(200, 40)), mesh, image(point(16, 16))];
  const slots = ["back", "cloth", "front"].map((id, draw_order) => ({
    id, name: id, bone: "root", layer: "base", default_attachment: id, draw_order,
  }));
  return {
    schema_version: 2, name: "Swatch", units: { pixels_per_unit: 1 },
    skeleton: { nodes: [
      { id: "root", name: "Root", parent: null, rest: transform(20, 145), local: transform(20, 145), length: null },
      { id: "tip", name: "Tip", parent: "root", rest: transform(80, 0), local: transform(80, 80), length: null },
    ] },
    clips: [{
      id: "hold", name: "Hold", duration_s: 0.08, looping: false, mask: null,
      transform_tracks: [], attachment_tracks: [], draw_order_tracks: [], events: [],
    }],
    slots, default_skin: "default",
    skins: [{ id: "default", name: "Default", slots: slots.map(({ id }, i) => ({
      slot: id, attachments: [{ id, name: id, pivot: { offset: point(0, 0), rotation_rad: 0 }, kind: kinds[i] }],
    })) }],
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  };
}

const camera = { x: 0, y: 0, zoom: 1 };

export async function testMesh() {
  const session = await createAnimatorSession();
  const images = new ImageAssets();
  const captures = {};
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 320;
  document.body.replaceChildren(canvas);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const projected = cameraProjection(camera);
  const view = { x: 160 + projected.x, y: 160 + projected.y, scale: projected.scale };
  const capture = (name) => {
    captures[name] = canvas.toDataURL();
  };
  const pixel = (x, y, expected, tolerance = 5) => {
    const actual = ctx.getImageData(x, y, 1, 1).data;
    check(expected.every((v, i) => Math.abs(actual[i] - v) < tolerance), `${x},${y}: ${actual} expected ${expected}`);
  };
  function overlay(sample, target, bone) {
    const mesh = sample.meshes?.find((entry) => entry.attachment === target?.id);
    if (!mesh) return { primitives: [], markers: [] };
    const visible = sample.drawables.find(
      (drawable) => drawable.attachment_id === target.id,
    );
    const slot = sample.slots.find((entry) => entry.id === visible?.slot);
    if (!visible || !slot?.visible) return { primitives: [], markers: [] };
    return meshOverlay({
      positions: mesh.positions,
      triangles: mesh.indices.reduce(
        (rows, index, at) =>
          at % 3 ? rows : [...rows, mesh.indices.slice(at, at + 3)],
        [],
      ),
      view,
      weights: {
        bone_influences: target.kind.bone_influences ?? [],
        bone_weight_locks: target.kind.bone_weight_locks,
      },
      bone,
    });
  }
  const render = (sample, { selected, preview = false, influenceMesh } = {}) => {
    const diagnostics = paintPose(canvas, sample, images, { camera });
    if (influenceMesh && !preview) {
      const drawn = overlay(sample, influenceMesh, selected);
      paintOverlay(ctx, drawn);
    }
    return diagnostics;
  };
  try {
    // A magenta border makes both a double-applied region and no crop obvious.
    ctx.fillStyle = "#f0f";
    ctx.fillRect(0, 0, 320, 320);
    ["#f00", "#0f0", "#00f", "#ff0"].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.fillRect(16 + (i % 2) * 16, 8 + Math.floor(i / 2) * 16, 16, 16);
    });
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const request = { skin: "default", clip: null, pose: null, time_s: 0 };
    session.loadJson(JSON.stringify(fixture(false)));
    const rigid = sampleForStage(session, request);
    check(render(rigid).some(d => d.includes("cloth") && d.includes("missing image")), "missing mesh");
    capture("mesh-missing");
    pixel(130, 130, [137, 182, 255]);
    await images.load("atlas", new File([png], "atlas.png", { type: "image/png" }));
    check(!render(rigid).length, "rigid diagnostics");
    capture("mesh-rigid");
    pixel(130, 130, [255, 0, 0]);
    pixel(230, 130, [0, 255, 0]);
    pixel(130, 190, [0, 0, 255]);
    pixel(230, 190, [255, 255, 0]);
    pixel(130, 150, [255, 0, 0]);
    pixel(180, 160, [255, 0, 255]);
    check(
      rigid.drawables.map((drawable) => drawable.attachment_id).join() ===
        "back,cloth,front",
      "draw order",
    );
    // Screen (130, 130) is document (-30, 175) under the default camera.
    check(pickBone(rigid, { x: -30, y: 175 }) === "root", "select mesh slot bone");
    const cloth = fixture(true);
    cloth.skins[0].slots[1].attachments[0].kind.bone_weight_locks = [{ bone: "root", vertices: [2] }];
    cloth.clips.push({ ...cloth.clips[0], id: "lower", name: "Lower", transform_tracks: [{
      node: "tip", rotation: [], scale: [],
      translation: [{ time_s: 0, value: point(80, -80), interpolation: { mode: "linear" } }],
    }] });
    session.loadJson(JSON.stringify(cloth));
    const weighted = sampleForStage(session, request);
    check(!render(weighted).length, "weighted diagnostics");
    capture("mesh-weighted");
    pixel(230, 90, [0, 255, 0]);
    pixel(130, 130, [255, 0, 0]);
    const [target] = influenceTargets(session.snapshot().document, "default");
    const inspect = (selected, preview = false) =>
      render(weighted, { selected, preview, influenceMesh: target });
    inspect("root");
    capture("influence-root");
    pixel(100, 110, [239, 68, 68]);
    pixel(260, 50, [34, 211, 238]);
    pixel(267, 50, [255, 255, 255]);
    inspect("tip");
    capture("influence-tip");
    pixel(100, 110, [37, 99, 235]);
    pixel(260, 50, [251, 146, 60]);
    pixel(267, 50, [0, 0, 0]);
    inspect("root", true);
    capture("influence-preview");
    check(captures["influence-preview"] === captures["mesh-weighted"], "preview excludes influence");
    render(weighted);
    capture("influence-off");
    check(captures["influence-off"] === captures["mesh-weighted"], "off restores original pixels");
    // The neutral overlay describes the same markers and locks as data, so a
    // missing or moved vertex cannot hide behind a repaint.
    const rootMarkers = overlay(weighted, target, "root").markers;
    const tipMarkers = overlay(weighted, target, "tip").markers;
    check(
      rootMarkers.length === 4 &&
        rootMarkers.every((marker, index) =>
          index === 2 ? marker.locked : !marker.locked) &&
        tipMarkers.every((marker) => !marker.locked),
      "influence markers carry the lock rows",
    );
    // At x=230 the swatch is 13/16 across. Its right edge follows 75% of
    // the tip displacement, so the green quadrant moves with each blend.
    const composed = { skin: "default", pose: null, discrete_policy: "topmost_active_layer", base_revision: 0 };
    const mixed = mixForStage(session, { ...composed,
      layers: [{ clip: "lower", time_s: 0, weight: 0.5, mode: "override" }],
    });
    const faded = mixForStage(session, { ...composed,
      from_clip: "hold", from_time_s: 0, to_clip: "lower", to_time_s: 0, blend: 0.75, mask: null,
    });
    const turned = angleForStage(session, { ...request, clip: "hold", time_s: 0.04 }, {
      version: 1, clip: "hold", joints: [{ node: "root", weight: 1, min_deg: 0, max_deg: 90 }],
    }, 90);
    for (const [mode, sample, x, y] of [
      ["mix", mixed, 230, 130], ["crossfade", faded, 230, 175],
      // A quarter turn maps the weighted green point about (180,160).
      ["angle", turned, 110, 110],
    ]) {
      check(!render(sample).length, `${mode} diagnostics`);
      capture(`mesh-${mode}`);
      pixel(x, y, [0, 255, 0]);
      pixel(180, 160, [255, 0, 255]);
      check(sample.drawables.map((drawable) => drawable.attachment_id).join() ===
        "back,cloth,front", `${mode} layering`);
    }
    const reused = overlay(weighted, target, "root").markers.map((marker) => marker.point);
    overlay(weighted, target, "root");
    check(
      JSON.stringify(overlay(weighted, target, "root").markers.map((marker) => marker.point)) ===
        JSON.stringify(reused),
      "reuse mesh markers",
    );
    weighted.slots.find(s => s.id === "cloth").visible = false;
    inspect("root");
    capture("mesh-hidden");
    pixel(260, 50, [0, 0, 0]);
    pixel(130, 150, [255, 0, 255]);
    captures["mesh-preview"] = "data:image/png;base64," + await renderPreview(session, images, request, {
      times_s: [0], cell_width: 320, cell_height: 320, columns: 1, bones: false,
    });
    const preview = new Image();
    preview.src = captures["mesh-preview"];
    await preview.decode();
    ctx.drawImage(preview, 0, 0);
    pixel(230, 90, [0, 255, 0]);
    // The video stage is gone: the offscreen document render is the shared
    // frame source now, so paint the same request and probe the same pixel.
    paintPose(canvas, sampleForStage(session, request), images, { camera });
    pixel(230, 90, [0, 255, 0]);
    const gif = await exportVideo(session, images, {
      clip: "hold", skin: "default", format: "gif", preset: "compact", background: "#101418", repeats: 1,
    }, new AbortController().signal, () => {});
    const frame = await createImageBitmap(gif);
    ctx.drawImage(frame, 0, 0, 320, 320);
    frame.close();
    captures["mesh-gif"] = canvas.toDataURL();
    pixel(220, 80, [0, 255, 0], 16); // Allow GIF palette quantization.
    // A second skin borrows the weighted swatch but shifts its pivot and
    // samples a cyan tile in a different atlas, surrounded by orange.
    cloth.schema_version = 3;
    cloth.skins.push({ id: "summer", name: "Summer", slots: [{ slot: "cloth", attachments: [{
      id: "silk", name: "Silk", pivot: { offset: point(12, 0), rotation_rad: 0 },
      kind: { kind: "linked_mesh", source: "cloth", asset: "dyes", region: [64, 32, 32, 32] },
    }] }] });
    cloth.clips.push({ ...cloth.clips[0], id: "swap", name: "Swap",
      attachment_tracks: [{ slot: "cloth", keys: [{ time_s: 0, attachment: "silk" }] }] });
    ctx.fillStyle = "orange";
    ctx.fillRect(0, 0, 320, 320);
    ctx.fillStyle = "cyan";
    ctx.fillRect(64, 32, 32, 32);
    const dyes = await new Promise(resolve => canvas.toBlob(resolve));
    await images.load("dyes", new File([dyes], "dyes.png", { type: "image/png" }));
    session.loadJson(JSON.stringify(cloth));
    const swap = { ...request, skin: "summer", clip: "swap" };
    const silk = sampleForStage(session, swap);
    const [link] = influenceTargets(session.snapshot().document, swap.skin);
    check(link.id === "silk" && link.source === "cloth", "linked selector resolves inactive source");
    check(!render(silk).length, "linked diagnostics");
    capture("linked");
    pixel(230, 90, [0, 255, 255]);
    pixel(106, 130, [0, 0, 0]);
    render(silk, { selected: "root", influenceMesh: link });
    capture("linked-lock");
    pixel(272, 50, [34, 211, 238]);
    pixel(279, 50, [255, 255, 255]);
    render(sampleForStage(session, request));
    capture("linked-original");
    check(captures["linked-original"] === captures["mesh-weighted"], "switch back restores source");
    preview.src = "data:image/png;base64," + await renderPreview(session, images, swap, {
      times_s: [0], cell_width: 320, cell_height: 320, columns: 1, bones: false,
    });
    await preview.decode();
    ctx.clearRect(0, 0, 320, 320);
    ctx.drawImage(preview, 0, 0);
    capture("linked-preview");
    pixel(220, 100, [0, 255, 255]);
    const exported = await exportVideo(session, images, {
      clip: "swap", skin: "summer", format: "gif", preset: "compact", background: "#101418", repeats: 1,
    }, new AbortController().signal, () => {});
    const first = await createImageBitmap(exported);
    ctx.drawImage(first, 0, 0, 320, 320);
    first.close();
    captures["linked-gif"] = canvas.toDataURL();
    pixel(220, 100, [0, 255, 255], 16);
    session.apply(session.snapshot().revision, { type: "detach_linked_mesh_attachment", slot: "cloth", attachment: "silk" });
    const [detached] = influenceTargets(session.snapshot().document, swap.skin);
    check(detached.source === "silk", "detached swatch owns weights");
    render(sampleForStage(session, swap), { selected: "root", influenceMesh: detached });
    capture("linked-detached");
    check(captures["linked-detached"] === captures["linked-lock"], "detach retains texture, pivot, weights and locks");
    check(!images.decoded("atlas").disposed, "stages leave shared artwork alive");
    return captures;
  } finally {
    session.dispose();
    images.dispose();
  }
}
