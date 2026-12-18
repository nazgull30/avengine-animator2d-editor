import { Application } from "pixi.js";
import { ImageAssets } from "../src/imageAssets";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { scene, Stage } from "../src/Stage";

function check(ok, label) {
  if (!ok) throw Error(label);
}

// Tiny headers only: the declared dimensions exceed the limit, so a decoder
// must never be reached and no real allocation is needed.
function pngHeader(width, height) {
  const bytes = new Uint8Array(30);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function webpHeader(width, height) {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x58], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, 10, true);
  const w = width - 1;
  const h = height - 1;
  bytes.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff], 24);
  bytes.set([h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 27);
  return bytes;
}

async function fixture(type) {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 32;
  const ctx = canvas.getContext("2d");
  for (const [i, color] of ["red", "lime", "blue", "yellow"].entries()) {
    ctx.fillStyle = type === "image/png" ? color : "magenta";
    ctx.fillRect((i % 2) * 32, Math.floor(i / 2) * 16, 32, 16);
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type));
  check(blob.type === type, type);
  return new File([blob], "fixture", { type });
}

async function checkStage(sample, png) {
  const host = document.body.appendChild(document.createElement("div"));
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent =
    ".stage { width: 960px; height: 540px; position: relative; }";
  const root = createRoot(host);
  const images = new ImageAssets();
  async function expectStatus(text) {
    for (let frame = 0; frame < 120; frame++) {
      await new Promise(requestAnimationFrame);
      const status = host.querySelector('[role="status"]');
      if (text ? status?.textContent.includes(text) : !status) return;
    }
    throw Error(`Stage diagnostic expected: ${text}, got ${host.textContent}`);
  }
  try {
    root.render(
      createElement(Stage, {
        sample,
        images,
        selected: "joint",
        camera: { x: 0, y: 0, zoom: 1 },
      }),
    );
    await expectStatus("missing image");
    await images.load("sheet", png);
    await expectStatus("");
    images.dispose();
    await expectStatus("missing image");
  } finally {
    root.unmount();
    images.dispose();
    host.remove();
    style.remove();
  }
}

export async function test() {
  const app = new Application();
  await app.init({
    width: 960,
    height: 540,
    autoStart: false,
    preference: "webgl",
  });
  const assets = new ImageAssets();
  const render = scene(app);
  const world = { m11: 1, m12: 0, m21: 0, m22: 1, tx: -260, ty: 145 };
  const sample = {
    nodes: [{ id: "joint", world }],
    slots: [],
    drawables: [],
  };
  function add(id, matrix, region) {
    sample.slots.push({ id, bone: "joint", visible: true });
    const d = {
      slot: id,
      attachment_id: id,
      attachment_world: matrix,
      pivot: { offset: { x: 43, y: -14 }, rotation_rad: 1 },
      kind: { kind: "image", asset: "sheet", region, size: { x: 200, y: 120 } },
    };
    sample.drawables.push(d);
    return d;
  }
  add("orbit.head", world, null);
  const crop = add("crop", { ...world, tx: 0 }, [32, 16, 32, 16]);
  add("turned", { ...world, tx: 260, m11: 0, m12: -1, m21: 1, m22: 0.5 });
  const draw = (images = assets) =>
    render({ sample, images, camera: { x: 0, y: 0, zoom: 1 }, bones: false });
  const captures = {};
  const canvas = document.createElement("canvas");
  canvas.width = 960;
  canvas.height = 540;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  function capture(name) {
    ctx.drawImage(app.canvas, 0, 0);
    if (name) captures[name] = canvas.toDataURL();
  }
  function pixel(x, y, expected) {
    const data = ctx.getImageData(x, y, 1, 1).data;
    check(
      expected.every((v, i) => Math.abs(data[i] - v) <= 5),
      `${x},${y}: ${data} expected ${expected}`,
    );
  }
  const flat = [137, 182, 255],
    yellow = [255, 255, 0],
    red = [255, 0, 0];
  try {
    check(
      draw(null).every((s) => s.includes("missing image")) &&
        draw().length === 3,
      "missing",
    );
    capture("missing");
    pixel(220, 270, flat);
    const bad = new File(["not an image"], "fake.png", { type: "image/png" });
    await assets.load("sheet", bad).then(
      () => check(false, "fake"),
      (e) => check(e.message.includes("invalid"), "invalid file"),
    );
    check(draw()[0].includes("invalid PNG/WebP"), "decode diagnostic");
    const png = await fixture("image/png");
    await checkStage(sample, png);
    await assets.load("sheet", png);
    check(assets.file("sheet") === png, "original file");
    check(draw().length === 0, "valid");
    capture("loaded");
    pixel(170, 240, red);
    pixel(270, 240, [0, 255, 0]);
    pixel(170, 300, [0, 0, 255]);
    pixel(270, 300, yellow);
    pixel(119, 270, [0, 0, 0]);
    pixel(120, 210, red);
    pixel(319, 329, yellow);
    pixel(320, 270, [0, 0, 0]);
    pixel(385, 215, yellow);
    pixel(575, 325, yellow);
    pixel(710, 305, red);
    pixel(770, 235, yellow);
    pixel(790, 370, [0, 0, 255]);
    const texture = assets.resolve("sheet");
    for (const [name, bytes] of [
      ["oversize.png", pngHeader(8193, 1)],
      ["pixels.png", pngHeader(8192, 4097)],
      ["oversize.webp", webpHeader(8193, 1)],
      ["pixels.webp", webpHeader(8192, 4097)],
    ]) {
      const original = window.createImageBitmap;
      let decoded = 0;
      window.createImageBitmap = (...args) => {
        decoded++;
        return original.apply(window, args);
      };
      try {
        await assets.load("sheet", new File([bytes], name)).then(
          () => check(false, name),
          (error) => check(error.message.includes("invalid"), name),
        );
      } finally {
        window.createImageBitmap = original;
      }
      check(decoded === 0, `${name} must not reach the decoder`);
      check(assets.resolve("sheet") === texture, `${name} preserves the texture`);
    }
    const bitmap = texture.source.resource;
    const frame = assets.resolve("sheet", crop.kind.region);
    check(frame === assets.resolve("sheet", crop.kind.region), "reuse frame");
    for (const invalid of [
      [-1, 0, 1, 1],
      [0, 0, 0, 1],
      [1, 1, 1.5, 2],
      [0, 0, 1],
      [32, 16, 33, 16],
      [32, 16, 32, 17],
    ]) {
      crop.kind.region = invalid;
      check(draw()[0]?.includes("invalid image region"), "bounds");
    }
    capture("invalid");
    pixel(480, 270, flat);
    crop.kind.region = [32, 16, 32, 16];
    crop.attachment_world = world;
    draw();
    capture();
    pixel(170, 240, yellow);
    sample.drawables.reverse();
    draw();
    capture();
    pixel(170, 240, red);
    crop.attachment_world = { ...world, tx: 0 };
    const webp = await fixture("image/webp");
    const stale = assets.load("sheet", png);
    const current = assets.load("sheet", webp);
    check(!(await stale) && (await current), "last load wins");
    check(
      texture.destroyed && frame.destroyed && !bitmap.width,
      "old resources released",
    );
    draw();
    capture("replaced");
    pixel(480, 270, [255, 0, 255]);
    const next = assets.resolve("sheet");
    const nextBitmap = next.source.resource;
    const pending = assets.load("sheet", png);
    assets.dispose();
    check(
      !(await pending) &&
        next.destroyed &&
        !nextBitmap.width &&
        !assets.file("sheet"),
      "dispose",
    );
    check(draw().length === 3, "disposed fallback");
    capture();
    pixel(220, 270, flat);
    const neutral = new ImageAssets();
    const alphaCanvas = document.createElement("canvas");
    alphaCanvas.width = 4;
    alphaCanvas.height = 2;
    const alphaContext = alphaCanvas.getContext("2d");
    alphaContext.fillStyle = "rgba(255, 0, 0, 0.5)";
    alphaContext.fillRect(0, 0, 4, 2);
    alphaContext.clearRect(0, 0, 1, 1);
    const alphaBlob = await new Promise((resolve) =>
      alphaCanvas.toBlob(resolve, "image/png"),
    );
    try {
      await neutral.load(
        "alpha",
        new File([alphaBlob], "alpha.png", { type: "image/png" }),
      );
      const decoded = neutral.decoded("alpha");
      check(decoded.width === 4 && decoded.height === 2, "decode dimensions");
      check(decoded.alpha === "premultiplied", "decoder alpha layout");
      const rgba = await decoded.rgba8();
      check((await decoded.rgba8()) === rgba, "rgba8 cached");
      check(
        Math.abs(rgba.data[4] - 255) <= 2 && Math.abs(rgba.data[7] - 128) <= 3,
        "straight alpha half red",
      );
      check(rgba.data[3] === 0, "transparent pixel keeps zero alpha");
      const adapter = neutral.resolve("alpha");
      check(adapter.source.resource === decoded.bitmap, "adapter shares decode");
      await neutral.load("alpha", await fixture("image/png"));
      check(decoded.disposed, "replacement releases the decode");
      let stale = false;
      try {
        await decoded.rgba8();
      } catch {
        stale = true;
      }
      check(stale, "released decode serves no bytes");
      check(
        neutral.decoded("alpha")?.bitmap ===
          neutral.resolve("alpha").source.resource,
        "replacement still shares one bitmap",
      );
    } finally {
      neutral.dispose();
    }
    return captures;
  } finally {
    assets.dispose();
    app.destroy(true, { children: true });
  }
}
