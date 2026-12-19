// Parity between the real browser editor session and one standalone session
// for the same MCP request sequence.
//
// Both sessions receive the identical isolated fixture and the identical calls:
// open, inspect, sample, analyze, single and batch writes (including an atomic
// refusal), undo and redo, exports, read failures and document replacement.
// Every tool envelope must agree after JSON parsing and recursive key sorting,
// which normalizes only the wire shape: standalone emits sorted keys while the
// browser serializes its envelope object directly.
//
// The browser session differs in two ways that are explicit here rather than
// silently normalized: it starts with the demo document loaded, so the fixture
// open is what aligns the two sessions, and it asks its own approval callback
// before replacing a loaded document, so the page accepts that dialog. Every
// result document, revision, sampled pose and failure stays comparable.
//
// The launcher editor presents WebGPU by default, so Chromium runs on its own
// supported backend: forcing ANGLE to SwiftShader disables WebGPU and leaves the
// stage without a canvas. The presented backend is asserted, while the explicit
// WebGL2 and software-rasteriser coverage stays in its own stage tests.
//
// Run from `animator/editor` after `npm run build`, with Playwright on
// NODE_PATH and a Chromium executable:
//   NODE_PATH=<playwright node_modules> CHROMIUM_PATH=<chromium> \
//     node --test tests/mcp-session-parity.mjs

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { resolvePaths } from "../../launcher/build.mjs";
import { requestIpc } from "../../launcher/ipc.mjs";
import { startAnimator } from "../../launcher/server.mjs";
import { createStandalone } from "../../mcp/standalone.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");

const CLIP = "wave";
const SKIN = "default";
const NODE = "arm";

const node = (id, parent, y) => ({
  id,
  name: id,
  parent,
  rest: {
    translation: { x: 0, y },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  },
  local: {
    translation: { x: 0, y },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  },
  length: 1,
});

const key = (time_s, value) => ({
  time_s,
  value,
  interpolation: { mode: "linear" },
});

const setKey = (time_s, value) => ({
  type: "set_keyframe",
  clip: CLIP,
  node: NODE,
  channel: "rotation",
  time_s,
  value,
  interpolation: { mode: "linear" },
});

/// One small document with a single transform clip, created per session so no
/// fixture file or shared store leaks between the browser and standalone runs.
const fixture = () => ({
  schema_version: 1,
  name: "Session Parity",
  units: { pixels_per_unit: 1 },
  default_skin: SKIN,
  skeleton: { nodes: [node("root", null, 0), node(NODE, "root", 10)] },
  slots: [],
  skins: [{ id: SKIN, name: "Default", slots: [] }],
  layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
  constraints: [],
  masks: [],
  poses: [],
  clips: [
    {
      id: CLIP,
      name: "Wave",
      duration_s: 1,
      looping: true,
      mask: null,
      transform_tracks: [
        { node: NODE, translation: [], rotation: [key(0, 0), key(1, 0.5)], scale: [] },
      ],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
    },
  ],
});

const content = () => JSON.stringify(fixture());

/// The identical script both sessions run, with the revision and failure state
/// each step must leave behind. A batch that removes a missing key is refused
/// atomically, so the failed steps keep the revision of the previous success.
const sequence = [
  { name: "animator_open", args: { content: content() }, revision: 0, isError: false },
  { name: "animator_inspect", args: { mode: "summary" }, revision: 0, isError: false },
  { name: "animator_inspect", args: { mode: "snapshot" }, revision: 0, isError: false },
  { name: "animator_sample", args: { clip: CLIP, skin: SKIN, time_s: 0.25 }, revision: 0, isError: false },
  { name: "animator_sample", args: { clip: CLIP, skin: SKIN, time_s: 0.5, nodes: [NODE] }, revision: 0, isError: false },
  { name: "animator_analyze", args: { clip: CLIP, skin: SKIN, sample_count: 5 }, revision: 0, isError: false },
  { name: "animator_apply", args: { base_revision: 0, command: setKey(0.5, 0.25) }, revision: 1, isError: false },
  {
    name: "animator_apply",
    args: {
      base_revision: 1,
      commands: [
        setKey(0.75, -0.1),
        { type: "remove_keyframe", clip: CLIP, node: NODE, channel: "rotation", time_s: 9 },
      ],
    },
    revision: 1,
    isError: true,
  },
  { name: "animator_apply", args: { base_revision: 2, command: setKey(0, 0) }, revision: 1, isError: true },
  { name: "animator_undo", args: { base_revision: 1 }, revision: 2, isError: false },
  { name: "animator_redo", args: { base_revision: 2 }, revision: 3, isError: false },
  { name: "animator_inspect", args: { mode: "snapshot" }, revision: 3, isError: false },
  { name: "animator_export", args: { format: "json" }, revision: 3, isError: false },
  { name: "animator_export", args: { format: "ron" }, revision: 3, isError: false },
  { name: "animator_sample", args: { clip: CLIP, skin: "missing", time_s: 0.5 }, revision: 3, isError: true },
  { name: "animator_open", args: { content: "not a document" }, revision: 3, isError: true },
  { name: "animator_open", args: { content: '{"schema_version":1}' }, revision: 3, isError: true },
  { name: "animator_open", args: { content: "  " }, revision: 3, isError: true },
  { name: "animator_open", args: { content: content() }, revision: 0, isError: false },
  { name: "animator_inspect", args: { mode: "snapshot" }, revision: 0, isError: false },
];

/// Recursively sorted copy: object key order and negative zero are the only
/// accepted wire differences. Standalone emits a sorted tree that keeps `-0.0`,
/// while the browser serializes its envelope with JSON, which writes `-0` as
/// `0`; the two values compare equal before serialization.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return Object.is(value, -0) ? 0 : value;
}

const envelopeOf = (result) => {
  assert.equal(typeof result.text, "string", `${result.name} returned text content`);
  return JSON.parse(result.text);
};

const read = async (tools) => {
  const results = [];
  for (const step of sequence) {
    const result = await tools.call(step.name, step.args);
    results.push({ name: step.name, isError: result.isError === true, text: result.content[0].text });
  }
  return results;
};

test("identical MCP sequences agree between the real browser and standalone sessions", async () => {
  const standalone = await createStandalone();
  let launcher;
  let browser;
  const browserResults = [];
  const pageErrors = [];
  try {
    const standaloneResults = await read(standalone);

    const { editorDist, mcpServer, mcpBin } = resolvePaths();
    launcher = await startAnimator({ distDir: editorDist, mcpServer, mcpBin });
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      // Let Chromium pick its own graphics backend; the only flag enables WebGPU
      // in automation, as the other stage tests do.
      args: ["--enable-unsafe-webgpu"],
    });
    const page = await browser.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    // The editor asks before replacing a loaded document from MCP; approving
    // here is the browser session's own transport policy, not a tool result.
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto(launcher.url);
    await page.locator(".stage canvas").waitFor();
    await page.getByRole("button", { name: "MCP · Connected", exact: true }).waitFor();
    assert.equal(
      await page.locator("[data-renderer-status]").getAttribute("data-renderer-backend"),
      "webgpu",
      "the launcher presents the WebGPU backend",
    );

    for (const step of sequence) {
      const reply = await requestIpc(
        launcher.ipcSocket,
        { op: "call", tool: step.name, arguments: step.args },
        { timeoutMs: 60_000 },
      );
      const result = reply.result.result;
      browserResults.push({
        name: step.name,
        isError: result.isError === true,
        text: result.content[0].text,
      });
    }

    assert.deepEqual(pageErrors, [], "the browser session must stay free of page errors");

    for (const [index, step] of sequence.entries()) {
      const actual = browserResults[index];
      const expected = standaloneResults[index];
      assert.equal(actual.name, step.name);
      assert.equal(actual.isError, step.isError, `${step.name} #${index} isError`);
      assert.equal(expected.isError, step.isError, `${step.name} #${index} standalone isError`);
      const actualEnvelope = envelopeOf(actual);
      const expectedEnvelope = envelopeOf(expected);
      assert.equal(actualEnvelope.revision, step.revision, `${step.name} #${index} revision`);
      assert.equal(expectedEnvelope.revision, step.revision, `${step.name} #${index} standalone revision`);
      assert.deepEqual(
        canonical(actualEnvelope),
        canonical(expectedEnvelope),
        `${step.name} #${index} envelopes differ`,
      );
    }

    const initial = envelopeOf(standaloneResults[2]).document;
    const edited = envelopeOf(standaloneResults[11]).document;
    const reopened = envelopeOf(standaloneResults[19]).document;
    const browserReopened = envelopeOf(browserResults[19]).document;
    assert.deepEqual(reopened, initial, "a refused write followed by reopen restores the fixture");
    assert.deepEqual(browserReopened, reopened, "both sessions reopen the same document");
    assert.deepEqual(
      edited.clips[0].transform_tracks[0].rotation.find((entry) => entry.time_s === 0.5),
      key(0.5, 0.25),
      "redo restores the committed key",
    );

    const first = envelopeOf(standaloneResults[3]).sample;
    assert.equal(first.nodes.find((item) => item.id === NODE).local.rotation_rad, 0.125);
    assert.equal(first.nodes.find((item) => item.id === NODE).parent, "root");
    assert.equal(first.skin, SKIN);
    assert.equal(envelopeOf(standaloneResults[14]).error.code, "sample_error");
    for (const index of [15, 16, 17]) {
      assert.equal(envelopeOf(standaloneResults[index]).error.code, "parse_error");
    }
  } finally {
    await browser?.close().catch(() => {});
    await launcher?.close().catch(() => {});
    await standalone.close();
  }
});
