import { Application, Mesh } from "pixi.js";
import { scene } from "../src/Stage";
import { ImageAssets } from "../src/imageAssets";
import { createAnimatorSession } from "../src/session";
import { angleForStage, mixForStage, sampleForStage } from "../src/sampleForStage";
import { renderPreview } from "../src/preview";
import { openStage } from "../src/video/render/stage";
import { exportVideo } from "../src/video/exportVideo";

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

export async function testMesh() {
  const app = new Application();
  await app.init({ width: 320, height: 320, autoStart: false, preference: "webgl" });
  const session = await createAnimatorSession();
  const images = new ImageAssets();
  const captures = {};
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 320;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const capture = (name, source = app.canvas) => {
    ctx.clearRect(0, 0, 320, 320);
    ctx.drawImage(source, 0, 0);
    captures[name] = canvas.toDataURL();
  };
  const pixel = (x, y, expected, tolerance = 5) => {
    const actual = ctx.getImageData(x, y, 1, 1).data;
    check(expected.every((v, i) => Math.abs(actual[i] - v) < tolerance), `${x},${y}: ${actual} expected ${expected}`);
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
    const render = scene(app);
    const request = { skin: "default", clip: null, pose: null, time_s: 0 };
    let selected;
    const draw = (sample) => render({ sample, images, select: id => selected = id,
      camera: { x: 0, y: 0, zoom: 1 }, bones: false });
    session.loadJson(JSON.stringify(fixture(false)));
    const rigid = sampleForStage(session, request);
    check(draw(rigid).some(d => d.includes("cloth") && d.includes("missing image")), "missing mesh");
    capture("mesh-missing");
    pixel(130, 130, [137, 182, 255]);
    await images.load("atlas", new File([png], "atlas.png", { type: "image/png" }));
    check(!draw(rigid).length, "rigid diagnostics");
    capture("mesh-rigid");
    pixel(130, 130, [255, 0, 0]);
    pixel(230, 130, [0, 255, 0]);
    pixel(130, 190, [0, 0, 255]);
    pixel(230, 190, [255, 255, 0]);
    pixel(130, 150, [255, 0, 0]);
    pixel(180, 160, [255, 0, 255]);
    const mesh = app.stage.getChildByLabel("cloth", true);
    check(mesh instanceof Mesh && mesh.parent.children.map(v => v.label).join() === "back,cloth,front", "draw order");
    mesh.onpointerdown({ button: 0 });
    check(selected === "root", "select mesh slot bone");
    const cloth = fixture(true);
    cloth.skins[0].slots[1].attachments[0].kind.bone_weight_locks = [{ bone: "root", vertices: [2] }];
    cloth.clips.push({ ...cloth.clips[0], id: "lower", name: "Lower", transform_tracks: [{
      node: "tip", rotation: [], scale: [],
      translation: [{ time_s: 0, value: point(80, -80), interpolation: { mode: "linear" } }],
    }] });
    session.loadJson(JSON.stringify(cloth));
    const weighted = sampleForStage(session, request);
    check(!draw(weighted).length, "weighted diagnostics");
    capture("mesh-weighted");
    pixel(230, 90, [0, 255, 0]);
    pixel(130, 130, [255, 0, 0]);
    const inspect = (selected, preview = false) => render({ sample: weighted, images, selected, preview,
      camera: { x: 0, y: 0, zoom: 1 }, bones: false, influenceMesh: "cloth" });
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
    draw(weighted);
    capture("influence-off");
    check(captures["influence-off"] === captures["mesh-weighted"], "off restores original pixels");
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
      check(!draw(sample).length, `${mode} diagnostics`);
      capture(`mesh-${mode}`);
      pixel(x, y, [0, 255, 0]);
      pixel(180, 160, [255, 0, 255]);
      check(mesh.parent.children.map(v => v.label).join() === "back,cloth,front", `${mode} layering`);
    }
    check(app.stage.getChildByLabel("cloth", true) === mesh, "reuse mesh");
    const geometry = mesh.geometry;
    weighted.slots.find(s => s.id === "cloth").visible = false;
    inspect("root");
    capture("mesh-hidden");
    pixel(260, 50, [0, 0, 0]);
    pixel(130, 150, [255, 0, 255]);
    check(mesh.destroyed && !geometry.buffers, "hidden mesh and its buffers released");
    captures["mesh-preview"] = "data:image/png;base64," + await renderPreview(session, images, request, {
      times_s: [0], cell_width: 320, cell_height: 320, columns: 1, bones: false,
    });
    const preview = new Image();
    preview.src = captures["mesh-preview"];
    await preview.decode();
    ctx.drawImage(preview, 0, 0);
    pixel(220, 55, [0, 255, 0]);
    const stage = await openStage(320, images);
    try {
      check(!stage.paint(sampleForStage(session, request)).length, "video paint");
      capture("mesh-video", stage.canvas);
      pixel(230, 90, [0, 255, 0]);
    } finally {
      stage.dispose();
    }
    const gif = await exportVideo(session, images, {
      clip: "hold", skin: "default", format: "gif", preset: "compact", background: "#101418", repeats: 1,
    }, new AbortController().signal, () => {});
    const frame = await createImageBitmap(gif);
    ctx.drawImage(frame, 0, 0, 320, 320);
    frame.close();
    captures["mesh-gif"] = canvas.toDataURL();
    pixel(220, 80, [0, 255, 0], 16); // Allow GIF palette quantization.
    check(!images.resolve("atlas").destroyed, "stages leave shared artwork alive");
    return captures;
  } finally {
    app.destroy(true, { children: true });
    session.dispose();
    images.dispose();
  }
}
