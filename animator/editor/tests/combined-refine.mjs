// Manual refinement and undo in the real editor after MCP authoring.
//
//   node tests/combined-refine.mjs <capture-dir>
//
// The combined project (animated range mask, constrained shear, keyed path
// placement and deformation, two-color tint) is authored through the standalone
// MCP server, exactly as `combined-stage.mjs` and the MCP acceptance do. This
// check then hands that export to the built editor and refines two of the four
// features by hand: a shear value typed at the playhead and a mask outline
// dragged in Animate. Each refinement must be its own undo step, and two Undos
// must restore the MCP document byte for byte while Redo replays both. Every
// judgment reads the saved JSON, so no image is inspected.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preview } from "vite";

import { composeTargets } from "../../mcp/server.mjs";
import { createStandalone } from "../../mcp/standalone.mjs";
import {
  MASK,
  combinedBatch,
  createMask,
  document as combinedDocument,
} from "../../mcp/tests/combined-project.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/combined-refine.mjs <capture-dir>");
await mkdir(dir, { recursive: true });

/// Author the combined project over the MCP server and return its JSON export.
async function authorJson() {
  const tools = composeTargets(await createStandalone());
  try {
    const body = (call) => {
      assert.equal(call.isError, false, call.content[0].text);
      return JSON.parse(call.content[0].text);
    };
    const opened = body(
      await tools.call("animator_open", { content: JSON.stringify(combinedDocument()) }),
    );
    assert.equal(opened.ok, true);
    const created = body(
      await tools.call("animator_patch", { base_revision: 0, operations: [createMask] }),
    );
    assert.equal(created.revision, 1);
    const applied = body(
      await tools.call("animator_apply", {
        base_revision: 1,
        command: { type: "batch", commands: combinedBatch() },
      }),
    );
    assert.equal(applied.revision, 2);
    const exported = body(await tools.call("animator_export", { format: "json" }));
    return JSON.parse(exported.document);
  } finally {
    await tools.close();
  }
}

const authored = await authorJson();
const maskOf = (doc) => doc.slot_range_masks.find((mask) => mask.id === MASK);
const maskTrack = (doc) => maskOf(doc).clip_tracks.find((track) => track.clip === "wave");
const shearOf = (doc, node) =>
  doc.clips[0].transform_tracks.find((track) => track.node === node)?.shear;
const authoredMask = maskTrack(authored).keys;

const scratch = await mkdtemp(join(tmpdir(), "combined-refine-"));
process.once("exit", () => rm(scratch, { recursive: true, force: true }));
await writeFile(`${scratch}/combined.json`, JSON.stringify(authored));

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--enable-unsafe-webgpu",
      "--enable-features=Vulkan",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
    ],
  });
  console.log(browser.version());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const canvas = page.locator(".rustStagePane canvas").first();
  const handles = () => page.locator(".maskHandles .maskVertex");
  const save = async (label) => {
    const pending = page.waitForEvent("download");
    await click("Save JSON");
    const path = `${dir}/${label}.json`;
    await (await pending).saveAs(path);
    return JSON.parse(await readFile(path, "utf8"));
  };
  const seek = async (frame) => {
    await click("First frame");
    for (let step = 0; step < frame; step += 1) await click("Next frame");
  };
  const set = async (name, value) => {
    await field(name).fill(String(value));
    await field(name).press("Enter");
  };

  await page.goto(server.resolvedUrls.local[0]);
  await field("Project file").waitFor({ state: "attached" });
  await field("Project file").setInputFiles({
    name: "combined.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(authored)),
  });
  await page.locator('.documentName[title="combined.json"]').waitFor();
  await canvas.waitFor();
  await click("Animate");

  // The MCP document opens with its own revision ahead of any local edit.
  const baseline = await save("baseline");
  assert.deepEqual(baseline, authored, "the MCP export must load unchanged");

  // Manual refinement one: the shear of the off-chain `flap` bone at 0.75 s.
  await page.locator(".tree").getByText("flap", { exact: true }).click();
  await seek(18);
  await set("Shear X", 0.6);
  const sheared = await save("sheared");
  const shearKeys = shearOf(sheared, "flap");
  assert.deepEqual(
    shearKeys.map((key) => [key.time_s, key.value.x]),
    [[0, 0], [0.75, 0.6], [1.5, 0.4]],
    "typing a shear value at 0.75 s authors one key there",
  );
  assert.deepEqual(maskTrack(sheared).keys, authoredMask, "a shear edit leaves the mask keys alone");

  // Manual refinement two: drag a mask vertex on the key at 1.5 s.
  await seek(36);
  await field("Animate mask").selectOption(MASK);
  await handles().first().waitFor();
  const box = await page.getByRole("button", { name: "Mask vertex 2" }).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  const refined = await save("refined");
  const refinedKeys = maskTrack(refined).keys;
  assert.deepEqual(
    refinedKeys.map((key) => key.time_s),
    authoredMask.map((key) => key.time_s),
    "the drag retimes no mask key",
  );
  assert.notDeepEqual(
    refinedKeys.at(-1).offsets,
    authoredMask.at(-1).offsets,
    "the dragged vertex moves the active key's offsets",
  );
  assert.deepEqual(
    refinedKeys.slice(0, -1).map((key) => key.offsets),
    authoredMask.slice(0, -1).map((key) => key.offsets),
    "earlier mask keys keep their offsets",
  );
  assert.deepEqual(shearOf(refined, "flap"), shearKeys, "the mask drag keeps the refined shear");

  // Undo restores each refinement in turn and ends on the MCP document.
  await click("Undo");
  assert.deepEqual(await save("undo-mask"), sheared, "the first undo reverses only the mask drag");
  await click("Undo");
  assert.deepEqual(await save("undo-shear"), authored, "the second undo reverses only the shear key");

  // Redo replays both refinements as separate steps.
  await click("Redo");
  assert.deepEqual(await save("redo-shear"), sheared);
  await click("Redo");
  assert.deepEqual(await save("redo-mask"), refined);
  assert.deepEqual(shearOf(await save("replayed"), "flap"), shearKeys);

  assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
} finally {
  await browser?.close();
  await server.close();
}
