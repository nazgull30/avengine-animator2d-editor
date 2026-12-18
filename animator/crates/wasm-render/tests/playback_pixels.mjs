// Browser pixels for plans: skins, setup pose, mixing, path motion and tint.
//
//   NODE_PATH=<playwright node_modules> \
//   AVENGINE_WASM_RENDER_PKG=<built package> node animator/crates/wasm-render/tests/playback_pixels.mjs
//
// The page loads the production WebGPU package, an example project and its PNG
// parts, then evaluates each plan through `set_plan` + `encode_plan_frame` and
// reads the offscreen target back. Every value printed or asserted is a text
// metric from those pixels; no image is written or read by a person.
//
// A presenting canvas is not captured here: this harness measures the same
// shared Rust evaluation the studio stage presents, at the same presentation
// numbers, so plan identity and pixels stay reproducible.

import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CRATE = resolve(HERE, "..");
const ROOT = resolve(CRATE, "../../..");
const PKG = resolve(process.env.AVENGINE_WASM_RENDER_PKG ?? join(CRATE, "pkg"));
const STAGE = join(ROOT, "runs/wasm-render-playback");

const BUILD_HINT =
  `CARGO_TARGET_DIR="$PWD/runs/animator/target" AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" ` +
  `animator/crates/wasm-render/build.sh "$PWD/animator/crates/wasm-render/pkg"`;

if (!existsSync(join(PKG, "avengine_animator_wasm_render.js"))) {
  console.log(`skipped: the WebGPU package is not built at ${PKG}`);
  console.log(`build it with: ${BUILD_HINT}`);
  process.exit(0);
}

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch (error) {
  console.log(`skipped: playwright is unavailable (${error.message.split("\n")[0]})`);
  process.exit(0);
}

/** Extract every `"asset" : "parts/file.png"` pair from a RON textures map. */
function texturesOf(source) {
  const at = source.indexOf("textures: {");
  if (at < 0) return {};
  const open = source.indexOf("{", at);
  let depth = 0;
  let end = open;
  for (; end < source.length; end += 1) {
    if (source[end] === "{") depth += 1;
    else if (source[end] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const block = source.slice(open, end + 1);
  const map = {};
  for (const match of block.matchAll(/"([^"]+)"\s*:\s*"([^"]+\.(?:png|webp))"/g)) {
    map[match[1]] = match[2];
  }
  return map;
}

const projects = {};
for (const name of ["mix-and-match", "fabric", "vine"]) {
  const source = await readFile(join(ROOT, "examples", name, "animator.ron"), "utf8");
  projects[name] = { source, textures: texturesOf(source) };
}

const plans = {
  outfitBlue: JSON.stringify({ skin: "mix-and-match", pose: null, clip: "idle" }),
  outfitWinter: JSON.stringify({
    skin: "mix-and-match:winter-red-cape",
    pose: null,
    clip: "idle",
  }),
  setupBlue: JSON.stringify({ skin: "mix-and-match", pose: null, clip: null }),
  breeze: JSON.stringify({ skin: "fabric", pose: null, clip: "breeze" }),
  gust: JSON.stringify({ skin: "fabric", pose: null, clip: "gust" }),
  breezeWrapped: JSON.stringify({ skin: "fabric", pose: null, clip: "breeze" }),
  gustLayer: JSON.stringify({
    skin: "fabric",
    pose: null,
    clip: "breeze",
    layers: [
      { clip: "gust", offset_s: 0, weight: 1, mode: "override", mask: null, enabled: true },
    ],
  }),
  fadeStart: JSON.stringify({
    skin: "fabric",
    pose: null,
    clip: "breeze",
    crossfade: { clip: "gust", offset_s: 0, weight: 0, mask: null },
  }),
  fadeEnd: JSON.stringify({
    skin: "fabric",
    pose: null,
    clip: "breeze",
    crossfade: { clip: "gust", offset_s: 0, weight: 1, mask: null },
  }),
  vineStart: JSON.stringify({ skin: "vine", pose: null, clip: "grow" }),
  vineGrown: JSON.stringify({ skin: "vine", pose: null, clip: "grow" }),
};

mkdirSync(STAGE, { recursive: true });
const harness = `
import init, { BrowserRenderer } from "/pkg/avengine_animator_wasm_render.js";

async function report() {
  const config = await (await fetch("/config.json" + location.search)).json();
  await init();
  const project = config.project;
  const document = await (await fetch("/project/" + project + "/animator.ron")).text();
  const renderer = await BrowserRenderer.create(320, 160);
  renderer.load_ron(document);
  for (const [asset, path] of Object.entries(config.textures)) {
    const blob = await (await fetch("/project/" + project + "/" + path)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    renderer.upload_texture(asset, bitmap.width, bitmap.height, new Uint8Array(data.buffer));
  }
  const runs = [];
  for (const item of config.cases) {
    renderer.clear_frames();
    renderer.set_plan(item.plan);
    const receipt = renderer.encode_plan_frame(item.time, 0.4, 160, 80);
    const code = renderer.draw();
    const pixels = await renderer.read_pixels();
    let painted = 0;
    let r = 0, g = 0, b = 0;
    for (let at = 0; at < pixels.length; at += 4) {
      const key = (pixels[at] << 16) | (pixels[at + 1] << 8) | pixels[at + 2];
      if (key === config.clear) continue;
      painted += 1;
      r += pixels[at]; g += pixels[at + 1]; b += pixels[at + 2];
    }
    const digest = await crypto.subtle.digest("SHA-256", pixels);
    const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    runs.push({
      label: item.label,
      code,
      items: receipt.items,
      quads: receipt.quads,
      meshes: receipt.meshes,
      time_s: receipt.time_s,
      planned_draws: receipt.planned_draws,
      painted,
      mean: painted ? [r / painted, g / painted, b / painted].map((v) => Number(v.toFixed(2))) : [0, 0, 0],
      hash,
    });
  }
  window.__result = {
    status: "ok",
    adapter: renderer.adapter_name,
    backend: renderer.adapter_backend,
    runs,
  };
}

report().catch((error) => {
  window.__result = { status: "failed", reason: String(error) };
});
`;

writeFileSync(
  join(STAGE, "index.html"),
  '<!doctype html><meta charset="utf-8"><script type="module" src="/harness.js"></script>\n',
);
writeFileSync(join(STAGE, "harness.js"), harness);

const config = {
  project: "fabric",
  textures: projects["fabric"].textures,
  clear: (10 << 16) | (13 << 8) | 18,
  cases: [
    { label: "fabric-breeze", plan: plans.breeze, time: 0.5 },
    { label: "fabric-breeze-wrapped", plan: plans.breezeWrapped, time: 2.5 },
    { label: "fabric-gust", plan: plans.gust, time: 0.5 },
    { label: "fabric-gust-layer", plan: plans.gustLayer, time: 0.5 },
    { label: "fabric-fade-start", plan: plans.fadeStart, time: 0.5 },
    { label: "fabric-fade-end", plan: plans.fadeEnd, time: 0.5 },
  ],
};
const vineConfig = {
  project: "vine",
  textures: projects["vine"].textures,
  clear: (10 << 16) | (13 << 8) | 18,
  cases: [
    { label: "vine-start", plan: plans.vineStart, time: 0 },
    { label: "vine-grown", plan: plans.vineGrown, time: 10.4 },
  ],
};

const outfitsConfig = {
  project: "mix-and-match",
  textures: projects["mix-and-match"].textures,
  clear: (10 << 16) | (13 << 8) | 18,
  cases: [
    { label: "outfit-blue", plan: plans.outfitBlue, time: 0.25 },
    { label: "outfit-winter", plan: plans.outfitWinter, time: 0.25 },
    { label: "setup-blue", plan: plans.setupBlue, time: 0.25 },
  ],
};

const current = { fabric: config, vine: vineConfig, outfits: outfitsConfig };

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ron": "text/plain; charset=utf-8",
  ".json": "application/json",
};

function serveFile(response, path) {
  return stat(path).then(
    (info) => {
      if (!info.isFile()) throw new Error("not a file");
      response.writeHead(200, {
        "content-type": MIME[extname(path)] ?? "application/octet-stream",
        "content-length": info.size,
      });
      createReadStream(path).pipe(response);
    },
    () => {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
    },
  );
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const pathname = url.pathname;
  if (pathname === "/config.json") {
    const selected = current[url.searchParams.get("project")] ?? config;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(selected));
    return;
  }
  if (pathname.startsWith("/pkg/")) {
    return serveFile(response, join(PKG, pathname.slice("/pkg/".length)));
  }
  if (pathname.startsWith("/project/")) {
    return serveFile(response, join(ROOT, "examples", pathname.slice("/project/".length)));
  }
  if (pathname === "/harness.js") {
    return serveFile(response, join(STAGE, "harness.js"));
  }
  return serveFile(response, join(STAGE, "index.html"));
});

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}

const launchOptions = { headless: true, args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan"] };
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

let browser;
try {
  browser = await chromium.launch(launchOptions);
} catch (error) {
  console.log(`skipped: Chromium did not start (${error.message.split("\n")[0]})`);
  server.close();
  process.exit(0);
}

try {
  const page = await browser.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page console: ${message.text()}`);
  });

  const run = async (project) => {
    await page.goto(`${origin}/index.html?project=${project}`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(() => window.__result !== undefined, null, {
      timeout: 180_000,
    });
    const result = await page.evaluate(() => window.__result);
    if (result.status === "unavailable") {
      console.log(`skipped: the browser has no usable WebGPU adapter (${result.reason})`);
      return null;
    }
    if (result.status !== "ok") {
      throw new Error(`the harness reported ${result.status}: ${result.reason}`);
    }
    return result;
  };

  const byLabel = (result) =>
    Object.fromEntries(result.runs.map((entry) => [entry.label, entry]));

  const fabric = await run("fabric");
  if (fabric) {
    const runs = byLabel(fabric);
    for (const entry of fabric.runs) {
      check(entry.code === 0, `${entry.label}: presented (code ${entry.code})`);
      check(entry.items > 0, `${entry.label}: items ${entry.items}`);
      check(entry.painted > 100, `${entry.label}: painted ${entry.painted}`);
    }
    check(
      Math.abs(runs["fabric-breeze"].time_s - 0.5) < 1e-9,
      `breeze time ${runs["fabric-breeze"].time_s}`,
    );
    check(
      Math.abs(runs["fabric-breeze-wrapped"].time_s - 0.5) < 1e-9,
      `2.5 s wrapped to ${runs["fabric-breeze-wrapped"].time_s}`,
    );
    check(
      runs["fabric-breeze"].hash === runs["fabric-breeze-wrapped"].hash,
      "a loop wraps once and renders the same frame",
    );
    check(
      runs["fabric-breeze"].hash !== runs["fabric-gust"].hash,
      "two clips render different pixels",
    );
    check(
      runs["fabric-gust-layer"].hash === runs["fabric-gust"].hash,
      "a unit override layer renders the same pixels as the clip alone",
    );
    check(
      runs["fabric-fade-start"].hash === runs["fabric-breeze"].hash,
      "crossfade blend 0 renders the from clip",
    );
    check(
      runs["fabric-fade-end"].hash === runs["fabric-gust"].hash,
      "crossfade blend 1 renders the to clip",
    );
    console.log(
      `fabric: ${fabric.runs
        .map((entry) => `${entry.label} ${entry.painted}px t=${entry.time_s.toFixed(3)}`)
        .join("; ")}; loop and mix hashes match their plain clips`,
    );
  }

  const vine = await run("vine");
  if (vine) {
    const runs = byLabel(vine);
    for (const entry of vine.runs) {
      check(entry.code === 0, `${entry.label}: presented (code ${entry.code})`);
      check(entry.items > 0, `${entry.label}: items ${entry.items}`);
    }
    check(
      runs["vine-start"].hash !== runs["vine-grown"].hash,
      "the path spacing moves the drawn vine",
    );
    const shift = runs["vine-grown"].mean.reduce(
      (total, value, index) => total + Math.abs(value - runs["vine-start"].mean[index]),
      0,
    );
    check(shift > 3, `the slot colour track tints the vine (${shift.toFixed(2)} levels)`);
    check(runs["vine-grown"].painted > 500, `grown vine painted ${runs["vine-grown"].painted}`);
    console.log(
      `vine: ${runs["vine-start"].painted}px -> ${runs["vine-grown"].painted}px, ` +
        `tint shift ${shift.toFixed(2)} levels, hashes differ`,
    );
  }

  const outfits = await run("outfits");
  if (outfits) {
    const runs = byLabel(outfits);
    for (const entry of outfits.runs) {
      check(entry.code === 0, `${entry.label}: presented (code ${entry.code})`);
      check(entry.items > 0, `${entry.label}: items ${entry.items}`);
    }
    check(
      runs["outfit-blue"].hash !== runs["outfit-winter"].hash,
      "two outfits render different art",
    );
    check(
      runs["setup-blue"].hash !== runs["outfit-blue"].hash,
      "the setup pose renders a different frame than the clip",
    );
    check(runs["outfit-blue"].meshes > 0, "the outfit draws mesh slots");
    console.log(
      `outfits: blue ${runs["outfit-blue"].painted}px / winter ${runs["outfit-winter"].painted}px / ` +
        `setup ${runs["setup-blue"].painted}px, hashes all differ; adapter ${outfits.adapter} (${outfits.backend})`,
    );
  }

  if (failures.length > 0) {
    for (const failure of failures) console.log(`failed: ${failure}`);
    process.exitCode = 1;
  } else {
    console.log("ok: WebGPU plan pixels for skins, setup, mixing, paths and tint passed");
  }
} finally {
  await browser.close();
  server.close();
}
