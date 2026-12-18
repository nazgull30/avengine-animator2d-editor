// Opt-in browser harness for avengine-animator-wasm-render.
//
// The page is served with three mounts: `/` is this directory, `/pkg/` is the
// built wasm-bindgen package and `/project/` is examples/fabric. The harness
// checks `navigator.gpu` before importing anything, so a browser without WebGPU
// never fetches the GPU module. Everything it reports is text metrics; the
// pixels stay in this page.

const TARGET_WIDTH = 320;
const TARGET_HEIGHT = 160;
const INSTANCE_SCALE = 0.4;
const CLEAR = [10, 13, 18, 255];
const INSTANCES = [
  { clip: "breeze", time_s: 0.5, origin_px: [80, 100] },
  { clip: "gust", time_s: 0.5, origin_px: [240, 100] },
];

function report(payload) {
  window.__renderResult = payload;
  const out = document.getElementById("out");
  if (out) out.textContent = JSON.stringify(payload, null, 2);
}

function fnv1a(bytes) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function pixelAt(pixels, width, x, y) {
  const index = (y * width + x) * 4;
  return [pixels[index], pixels[index + 1], pixels[index + 2], pixels[index + 3]];
}

function samePixel(a, b) {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

const covered = (pixel) => !samePixel(pixel, CLEAR);
const bright = (pixel) =>
  covered(pixel) && pixel[3] > 200 && pixel[0] > 150 && pixel[1] > 150 && pixel[2] > 120;
const dark = (pixel) =>
  covered(pixel) && pixel[3] > 200 && pixel[0] < 90 && pixel[1] < 90 && pixel[2] < 120;

function metrics(pixels, width, height) {
  const half = width / 2;
  const halves = [
    { from: 0, to: half },
    { from: half, to: width },
  ];
  const counts = halves.map(({ from, to }) => {
    let coverage = 0;
    let brightPixels = 0;
    let darkPixels = 0;
    for (let x = from; x < to; x += 1) {
      for (let y = 0; y < height; y += 1) {
        const pixel = pixelAt(pixels, width, x, y);
        if (covered(pixel)) coverage += 1;
        if (bright(pixel)) brightPixels += 1;
        if (dark(pixel)) darkPixels += 1;
      }
    }
    return { coverage, bright: brightPixels, dark: darkPixels };
  });
  let differing = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < half; x += 1) {
      if (!samePixel(pixelAt(pixels, width, x, y), pixelAt(pixels, width, half + x, y))) {
        differing += 1;
      }
    }
  }
  const corners = [
    pixelAt(pixels, width, 0, 0),
    pixelAt(pixels, width, width - 1, 0),
    pixelAt(pixels, width, 0, height - 1),
    pixelAt(pixels, width, width - 1, height - 1),
  ];
  return {
    width,
    height,
    coverage: counts.map((count) => count.coverage),
    bright: counts.map((count) => count.bright),
    dark: counts.map((count) => count.dark),
    differing,
    corners_clear: corners.every((pixel) => samePixel(pixel, CLEAR)),
    checksum: fnv1a(pixels),
  };
}

async function decodeProjectImage(projectUrl, asset) {
  const url = `${projectUrl}/parts/${asset}.png`;
  const blob = await fetch(url).then((response) => {
    if (!response.ok) throw new Error(`fetch ${url}: ${response.status}`);
    return response.blob();
  });
  const bitmap = await createImageBitmap(blob);
  const canvas =
    typeof OffscreenCanvas === "function"
      ? new OffscreenCanvas(bitmap.width, bitmap.height)
      : Object.assign(document.createElement("canvas"), {
          width: bitmap.width,
          height: bitmap.height,
        });
  const context = canvas.getContext("2d");
  context.drawImage(bitmap, 0, 0);
  const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
  return { width: bitmap.width, height: bitmap.height, data: new Uint8Array(data.buffer) };
}

async function main() {
  const params = new URLSearchParams(location.search);
  const projectUrl = params.get("project") ?? "../project";
  const asset = params.get("asset") ?? "fabric";

  if (!navigator.gpu) {
    report({ status: "unavailable", reason: "navigator.gpu is undefined" });
    return;
  }

  let module;
  try {
    module = await import("./pkg/avengine_animator_wasm_render.js");
    await module.default();
  } catch (error) {
    report({ status: "unavailable", reason: `module init failed: ${error}` });
    return;
  }
  if (!module.webgpu_available()) {
    report({
      status: "unavailable",
      reason: "webgpu_available() returned false after the module loaded",
    });
    return;
  }

  const documentRon = await fetch(`${projectUrl}/animator.ron`).then((response) => {
    if (!response.ok) throw new Error(`fetch animator.ron: ${response.status}`);
    return response.text();
  });
  const image = await decodeProjectImage(projectUrl, asset);

  const createStart = performance.now();
  const renderer = await module.BrowserRenderer.create(TARGET_WIDTH, TARGET_HEIGHT);
  const initMs = performance.now() - createStart;
  renderer.load_ron(documentRon);
  renderer.upload_texture(asset, image.width, image.height, image.data);

  const encodeStart = performance.now();
  const receipts = INSTANCES.map((instance) => {
    const receipt = renderer.encode_frame(
      instance.clip,
      instance.time_s,
      INSTANCE_SCALE,
      instance.origin_px[0],
      instance.origin_px[1],
    );
    return {
      clip: instance.clip,
      items: receipt.items,
      quads: receipt.quads,
      meshes: receipt.meshes,
      mesh_vertices: receipt.mesh_vertices,
      mesh_indices: receipt.mesh_indices,
      planned_draws: receipt.planned_draws,
    };
  });
  const encodeMs = performance.now() - encodeStart;

  const drawStart = performance.now();
  renderer.draw();
  const drawMs = performance.now() - drawStart;

  const readStart = performance.now();
  const pixels = await renderer.read_pixels();
  const readbackMs = performance.now() - readStart;

  renderer.draw();
  const repeat = await renderer.read_pixels();
  let repeatIdentical = pixels.length === repeat.length;
  if (repeatIdentical) {
    for (let index = 0; index < pixels.length; index += 1) {
      if (pixels[index] !== repeat[index]) {
        repeatIdentical = false;
        break;
      }
    }
  }

  report({
    status: "ok",
    adapter: renderer.adapter_name,
    backend: renderer.adapter_backend,
    driver: renderer.adapter_driver,
    max_texture_dimension: renderer.max_texture_dimension,
    target: [renderer.width, renderer.height],
    prepared_frames: renderer.prepared_frames,
    batches: renderer.last_batches,
    uploads: renderer.texture_uploads,
    resident: renderer.resident_textures,
    receipts,
    pixel_bytes: pixels.length,
    repeat_identical: repeatIdentical,
    timings_ms: {
      create: Number(initMs.toFixed(1)),
      encode_two_frames: Number(encodeMs.toFixed(1)),
      draw: Number(drawMs.toFixed(1)),
      readback: Number(readbackMs.toFixed(1)),
    },
    metrics: metrics(pixels, TARGET_WIDTH, TARGET_HEIGHT),
  });
}

main().catch((error) => {
  report({ status: "error", reason: String(error && error.stack ? error.stack : error) });
});
