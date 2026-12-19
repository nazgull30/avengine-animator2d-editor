// Real Chromium acceptance for strict scoped editing over the loopback MCP
// bridge.
//
//   NODE_PATH=<playwright-core node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/scope-bridge.mjs
//
// The test starts the real launcher with the built editor and the bundled MCP
// server, sets `AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1` for the bridge child,
// opens a fixture through the editor's own Open dialog and drives the real Clip
// selector and Clip mixer in Chromium. `standalone-scope-notes.mjs` covers the
// same strict rules without a browser.
//
// Checks:
//   1. the authorized clip is the editor's live selection, so an edit of
//      another clip is `out_of_scope` and changing the UI selection moves the
//      authorization;
//   2. a mixer stack that lists one clip twice, with and without a mask, does
//      not widen or replace the selected clip's document mask;
//   3. direct commands, replacement, mixed batches, undo, redo, checkpoint
//      restore, patch and even `animator_view` are refused as unprovable and
//      leave the document, revision and undo history untouched;
//   4. clip notes and one clip's transform keys stay readable and bounded, and
//   5. one typed selected edit inside the clip mask commits exactly one undo
//      step that the editor's own Undo button reverts.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { resolvePaths } from "../../launcher/build.mjs";
import { startAnimator } from "../../launcher/server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(editorRoot, "../..");
const CAPTURE_DIR = join(repoRoot, "runs", "scope-bridge");
const FIXTURE = join(CAPTURE_DIR, "scope-fixture.json");
const CLIP = "wave";
const OTHER = "idle";
const MASKED_NODE = "upper_arm.R";
const UNMASKED_NODE = "root";

process.env.AVENGINE_ANIMATOR_MCP_SCOPED_EDITING = "1";

const { editorDist, mcpServer, mcpBin } = resolvePaths();

const scopedEdit = (clip, node, time = 0.15) => ({
  type: "apply_proposed_edits",
  edits: [{ kind: "set", clip, node, channel: "rotation", time_s: time, value: 0.2 }],
  selections: [{ clip, node, channels: ["rotation"], start_s: 0, end_s: 1 }],
});

const pass = (message) => console.log(`PASS ${message}`);

async function fixtureJson() {
  const orbit = JSON.parse(await readFile(join(editorRoot, "demo/orbit.json"), "utf8"));
  await mkdir(CAPTURE_DIR, { recursive: true });
  const idle = structuredClone(orbit.clips[0]);
  idle.id = OTHER;
  idle.name = "Idle";
  orbit.clips.push(idle);
  orbit.masks = [
    { id: "wave.mask", name: "arm", nodes: [MASKED_NODE], slots: [], invert: false },
  ];
  orbit.clips[0].mask = "wave.mask";
  orbit.clip_notes = [
    { clip: CLIP, time_s: 0.2, text: "wave first" },
    { clip: CLIP, time_s: 0.6, text: "wave second" },
    { clip: OTHER, time_s: 0, text: "idle note" },
  ];
  await writeFile(FIXTURE, JSON.stringify(orbit));
}

const launcher = await (async () => {
  await fixtureJson();
  return startAnimator({ distDir: editorDist, mcpServer, mcpBin });
})();

const call = async (name, args) => {
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(repoRoot, "animator/launcher/call.mjs"), name, JSON.stringify(args)],
      {
        timeout: 30000,
        env: { ...process.env, AVENGINE_ANIMATOR_LAUNCHER_SOCKET: launcher.ipcSocket },
      },
    );
    return JSON.parse(stdout);
  } catch (error) {
    // A refused tool call exits 1 with the canonical envelope on stdout.
    if (typeof error.stdout === "string" && error.stdout.trim() !== "") {
      return JSON.parse(error.stdout);
    }
    throw error;
  }
};

const refuse = async (name, args, code) => {
  const body = await call(name, args);
  assert.equal(body.ok, false, `${name} should be refused: ${JSON.stringify(body)}`);
  assert.equal(body.error.code, code, `${name}: ${JSON.stringify(body.error)}`);
  return body;
};

let browser;
try {
  assert.ok(process.env.CHROMIUM_PATH, "Set CHROMIUM_PATH to a Chromium executable");

  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    // Let Chromium pick its own graphics backend; the only flag enables WebGPU
    // in automation, as the other stage tests do.
    args: ["--enable-unsafe-webgpu"],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  context.setDefaultTimeout(15000);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const clipSelect = () => page.getByLabel("Clip", { exact: true });

  await page.goto(launcher.url);
  await page.locator(".stage canvas").waitFor();
  // The status line leaves `loading` only once the Rust stage has opened its
  // device, so wait for the presented backend instead of racing that state.
  await page.waitForFunction(
    () =>
      document.querySelector("[data-renderer-status]")?.dataset.rendererBackend ===
      "webgpu",
    undefined,
    { timeout: 60_000 },
  );
  assert.equal(
    await page.locator("[data-renderer-status]").getAttribute("data-renderer-backend"),
    "webgpu",
    "the launcher presents the WebGPU backend on the actual stage canvas",
  );
  await button("MCP · Connected").waitFor();
  const connectedRevision = (await call("animator_inspect", { mode: "summary" })).revision;
  assert.equal(connectedRevision, 0);
  pass("the real editor connected to the strict bridge over loopback");

  // Open the fixture through the editor's own file dialog so the document is a
  // user action, not an MCP write that strict mode would refuse.
  const chooser = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await chooser).setFiles(FIXTURE);
  // The opened document replaces the example in place; the stage keeps its
  // canvas, so the Clip selector is what proves the fixture is live.
  await page.waitForFunction(
    (clip) => document.querySelector('select[aria-label="Clip"]')?.value === clip,
    CLIP,
    { timeout: 60_000 },
  );
  assert.equal(await clipSelect().inputValue(), CLIP);
  let snapshot = (await call("animator_inspect", { mode: "snapshot" })).document;
  assert.equal(snapshot.clips.find((clip) => clip.id === CLIP).mask, "wave.mask");
  pass("Chromium opened the masked two-clip fixture and selected the masked clip");

  // A mixer stack that lists the second clip twice must not become the scope.
  await button("Preview").click();
  await button("Add layer").click();
  await button("Add layer").click();
  await page.getByLabel("Layer 1 clip", { exact: true }).selectOption(OTHER);
  await page.getByLabel("Layer 2 clip", { exact: true }).selectOption(OTHER);
  await page.getByLabel("Layer 1 mask", { exact: true }).selectOption("wave.mask");
  assert.equal(await page.getByLabel("Layer 1 clip", { exact: true }).inputValue(), OTHER);
  assert.equal(await page.getByLabel("Layer 2 clip", { exact: true }).inputValue(), OTHER);
  assert.equal(await page.getByLabel("Layer 2 mask", { exact: true }).inputValue(), "");
  await button("Animate").click();
  pass("the real mixer holds one clip twice, with and without a mask");

  const before = await call("animator_inspect", { mode: "snapshot" });
  const base = before.revision;
  const refusals = [
    ["animator_apply", { base_revision: base, command: { type: "set_keyframe", clip: CLIP, node: UNMASKED_NODE, channel: "rotation", time_s: 0.1, value: 0.1 } }, "unscoped_write"],
    ["animator_apply", { base_revision: base, command: { type: "replace_document", document: before.document } }, "unscoped_write"],
    ["animator_apply", { base_revision: base, commands: [scopedEdit(CLIP, MASKED_NODE), { type: "set_locked_bones", nodes: ["chest"] }] }, "mixed_batch"],
    ["animator_undo", { base_revision: base }, "unscoped_write"],
    ["animator_redo", { base_revision: base }, "unscoped_write"],
    ["animator_checkpoint", { operation: "restore", name: "baseline", base_revision: base }, "unscoped_write"],
    ["animator_patch", { base_revision: base, operations: [{ op: "update", kind: "clip", id: CLIP, fields: { name: "Renamed" } }] }, "unscoped_write"],
    ["animator_view", { clip: OTHER }, "unscoped_write"],
    ["animator_library", { action: "search", query: "wave" }, "unscoped_write"],
  ];
  for (const [name, args, code] of refusals) await refuse(name, args, code);
  assert.deepEqual(
    await call("animator_inspect", { mode: "snapshot" }),
    before,
    "no refusal may change the document or its revision",
  );
  pass("direct command, replacement, mixed batch, history, patch and view refusals wrote nothing");

  // Notes stay readable through the strict gate and keep their own cursor
  // boundary; the mixer's second clip is not the authorized note default.
  const notes = await call("animator_inspect", { mode: "clip_notes", limit: 1 });
  assert.equal(notes.clip, CLIP);
  assert.equal(notes.total, 2);
  assert.equal(notes.returned, 1);
  assert.equal(notes.truncated, true);
  const otherNotes = await call("animator_inspect", { mode: "clip_notes", clip: OTHER });
  assert.equal(otherNotes.total, 1);
  assert.equal(otherNotes.notes[0].text, "idle note");
  await refuse(
    "animator_inspect",
    { mode: "clip_notes", clip: OTHER, cursor: notes.next_cursor },
    "invalid_cursor",
  );
  pass("bounded clip notes read at the selected clip under strict scope");
  // The bounded transform-key page crosses the same gate without the document
  // body, and its cursor is bound to this clip's key order.
  const keys = await call("animator_inspect", { mode: "clip_keys", clip: CLIP, limit: 2 });
  assert.equal(keys.clip, CLIP);
  assert.ok(keys.total > 0);
  assert.equal(keys.returned, Math.min(keys.total, 2));
  assert.equal(keys.truncated, keys.returned < keys.total);
  assert.equal(keys.channels.length, 4);
  for (const entry of keys.keys) {
    assert.equal(typeof entry.node, "string");
    assert.equal(typeof entry.time_s, "number");
    assert.equal(typeof entry.locked, "boolean");
  }
  pass("bounded clip-key page read at the selected clip under strict scope");

  // The clip mask still narrows the authorized nodes of the selected layer.
  await refuse("animator_apply", { base_revision: base, command: scopedEdit(CLIP, UNMASKED_NODE) }, "out_of_scope");
  await refuse("animator_apply", { base_revision: base, command: scopedEdit(OTHER, UNMASKED_NODE) }, "out_of_scope");
  assert.deepEqual(await call("animator_inspect", { mode: "snapshot" }), before);
  const edited = await call("animator_apply", {
    base_revision: base,
    command: scopedEdit(CLIP, MASKED_NODE),
  });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.equal(edited.revision, base + 1);
  pass("the selected clip's document mask authorized the in-mask node only");

  // The editor's own Undo reverts the one committed step; refused writes did
  // not join history.
  const previousStep = await call("animator_inspect", { mode: "snapshot" });
  await button("Undo").click();
  let undone = previousStep;
  for (let attempt = 0; attempt < 100 && undone.revision === previousStep.revision; attempt += 1) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    undone = await call("animator_inspect", { mode: "snapshot" });
  }
  assert.ok(undone.revision > previousStep.revision, "the editor Undo must commit a new revision");
  assert.deepEqual(
    undone.document.clips,
    before.document.clips,
    "one Undo must restore the pre-edit clips",
  );
  pass("one editor Undo reverted the committed edit and no refusal joined history");

  // The live Clip selector is the authorization: switching it moves the scope.
  await clipSelect().selectOption(OTHER);
  const idleDocument = await call("animator_inspect", { mode: "snapshot" });
  const idleBase = idleDocument.revision;
  await refuse(
    "animator_apply",
    { base_revision: idleBase, command: scopedEdit(CLIP, MASKED_NODE) },
    "out_of_scope",
  );
  const idleEdit = await call("animator_apply", {
    base_revision: idleBase,
    command: scopedEdit(OTHER, UNMASKED_NODE),
  });
  assert.equal(idleEdit.ok, true, JSON.stringify(idleEdit));
  assert.equal(idleEdit.revision, idleBase + 1);
  const idleNotes = await call("animator_inspect", { mode: "clip_notes" });
  assert.equal(idleNotes.clip, OTHER);
  pass("the editor's actual layer selection moved the strict scope to the other clip");

  assert.deepEqual(pageErrors, []);
  pass("the browser session ended without page errors");
} finally {
  if (browser) await browser.close().catch(() => {});
  await launcher.close().catch(() => {});
}
console.log("strict scope bridge: all checks passed");
