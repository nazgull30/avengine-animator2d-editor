// Bake the illustrated Orbit parts into portable PNG artwork.
//
//   NODE_PATH=<playwright-modules> node tools/orbit-artwork/generate.mjs
//
// The editor's default project and the `orbit` example are the same rig drawn
// from procedural envelopes; the shell paints them with `src/orbitArt.ts`. That
// painter is the only illustration, so this tool renders it through the editor's
// own build and writes one texture per attachment. The documents then name those
// textures in their `textures` map, which is the same mechanism every other
// example pack uses: no renderer-specific special case and no Pixi dependency at
// run time.
//
// The script is idempotent: it rewrites the PNGs and the two documents, keeps
// every id, pivot, size, layer, slot and animation key, and prints the paths it
// touched. Re-run it only when the drawing in `src/orbitArt.ts` changes.

import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repo = resolve(editor, "../..");
const demoPath = join(editor, "demo/orbit.json");
const exampleDir = join(repo, "examples/orbit");
const examplePath = join(exampleDir, "animator.ron");
const partsDir = join(exampleDir, "parts");

/** Attachment id -> `orbitArt` index, from the documented shell mapping. */
const ORDER = [
  "root",
  "pelvis",
  "chest",
  "head",
  "upper_arm.L",
  "forearm.L",
  "upper_arm.R",
  "forearm.R",
  "thigh.L",
  "shin.L",
  "thigh.R",
  "shin.R",
];
const ART = new Map(ORDER.map((joint, index) => [`orbit.${joint}`, index]));

const server = await createServer({
  root: editor,
  configFile: join(editor, "vite.config.ts"),
  server: { port: 5179, strictPort: false, host: "127.0.0.1" },
  logLevel: "error",
});
await server.listen();
const port = server.httpServer.address().port;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--enable-unsafe-webgpu"],
});
const page = await browser.newPage();
const failures = [];
page.on("pageerror", (error) => failures.push(String(error)));
await page.goto(`http://127.0.0.1:${port}/tools/orbit-artwork/`);
await page.waitForFunction(() => window.artworkReady === true, undefined, {
  timeout: 120_000,
});

const demo = JSON.parse(await readFile(demoPath, "utf8"));
const draws = new Map();
for (const skin of demo.skins) {
  for (const slot of skin.slots) {
    for (const attachment of slot.attachments) {
      const index = ART.get(attachment.id);
      if (index === undefined || index === 0) continue;
      draws.set(attachment.id, {
        index,
        size: attachment.kind.size,
        pivot: attachment.pivot.offset,
      });
    }
  }
}
if (draws.size !== 11) {
  throw Error(`expected 11 illustrated parts, found ${draws.size}`);
}

await mkdir(partsDir, { recursive: true });
const written = new Map();
for (const [id, { index, size, pivot }] of draws) {
  const width = Math.round(size.x);
  const height = Math.round(size.y);
  const url = await page.evaluate(
    ([i, w, h, ox, oy]) => window.drawPart(i, w, h, ox, oy),
    [index, width, height, -pivot.x, pivot.y],
  );
  if (!url.startsWith("data:image/png;base64,")) {
    throw Error(`${id}: generator returned no PNG`);
  }
  const png = Buffer.from(url.slice("data:image/png;base64,".length), "base64");
  const name = `orbit.${id.replace(/^orbit\./, "")}.png`;
  await writeFile(join(partsDir, name), png);
  written.set(id, { path: `parts/${name}`, width, height });
}
await browser.close();
await server.close();
if (failures.length) throw Error(`page errors: ${failures.join("; ")}`);

// JSON demo: an image attachment per illustrated part, same size and pivot.
const demoArt = structuredClone(demo);
demoArt.textures = Object.fromEntries(
  [...written].map(([id, { path }]) => [id, path]),
);
for (const skin of demoArt.skins) {
  for (const slot of skin.slots) {
    for (const attachment of slot.attachments) {
      const art = written.get(attachment.id);
      if (!art) continue;
      attachment.kind = {
        kind: "image",
        asset: attachment.id,
        size: attachment.kind.size,
      };
    }
  }
}
await writeFile(demoPath, `${JSON.stringify(demoArt, null, 2)}\n`);

// RON example: canonical rewrite through the committed WASM adapter, so the
// committed bytes stay the serializer's own output.
const pkg = join(repo, "animator/crates/wasm/pkg");
const glue = join(pkg, "avengine_animator_wasm.js");
const wasm = await import(pathToFileURL(glue).href);
wasm.initSync({ module: await readFile(join(pkg, "avengine_animator_wasm_bg.wasm")) });
let text = await readFile(examplePath, "utf8");
const loader = new wasm.Animator();
const opened = JSON.parse(loader.load_ron(text));
if (!opened.ok) throw Error(`examples/orbit: ${opened.error}`);
const exported = JSON.parse(loader.export_json());
if (!exported.ok) throw Error(`examples/orbit: ${exported.error}`);
const example = JSON.parse(exported.document);
example.textures = Object.fromEntries(
  [...written].map(([id, { path }]) => [id, path]),
);
for (const skin of example.skins) {
  for (const slot of skin.slots) {
    for (const attachment of slot.attachments) {
      const art = written.get(attachment.id);
      if (!art) continue;
      if (attachment.kind.kind !== "rect") {
        throw Error(`${attachment.id}: expected a rect envelope`);
      }
      attachment.kind = {
        kind: "image",
        asset: attachment.id,
        size: attachment.kind.size,
      };
    }
  }
}
const animator = new wasm.Animator();
const loaded = JSON.parse(animator.load_json(JSON.stringify(example)));
if (!loaded.ok) throw Error(`examples/orbit: ${loaded.error}`);
const canonical = JSON.parse(animator.export_ron());
if (!canonical.ok) throw Error(`examples/orbit: ${canonical.error}`);
await writeFile(examplePath, canonical.document);

console.log(`wrote ${written.size} parts to ${partsDir}`);
console.log(`rewrote ${demoPath}`);
console.log(`rewrote ${examplePath}`);
