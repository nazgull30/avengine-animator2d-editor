// Exercise the built editor through its visible controls and real stdio MCP only.
import assert from "node:assert/strict";
import { spawnServer } from "./mcp-process.mjs";
import { diffDocuments, summarizeDocumentDiff } from "../../mcp/preview.mjs";
import { sortedValue } from "../src/session/preview.ts";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/connect.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
// A deterministic binding fixture: one solid opaque magenta 8x8 PNG, so the
// bound preview is visibly distinct from the white missing-asset texel.
const bindingPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGO8o7HlPwMewIRPcvgoAADO2gLHliJwLgAAAABJRU5ErkJggg==",
  "base64",
);
await writeFile(join(dir, "binding.png"), bindingPng);
async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}
async function bounded(promise) {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error("MCP timeout")), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
const port = await freePort();
const host = "127.0.0.1";
const vite = await preview({ preview: { host, port, strictPort: true } });
const origin = `http://${host}:${port}`;
const secret = randomBytes(32).toString("hex");
const logs = [],
  errors = [];
let child, browser, exit;
try {
  const bridgePort = await freePort();
  child = spawnServer({
    env: {
      ...process.env,
      AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
      AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: String(bridgePort),
      AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret,
      AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: origin,
    },
  });
  exit = once(child, "exit");
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  let id = 0;
  const send = (msg) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  async function rpc(method, params) {
    send({ id: ++id, method, params });
    const { value } = await bounded(lines.next());
    logs.push(value);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    return response;
  }
  async function tool(name, args = {}) {
    const { result } = await rpc("tools/call", {
      name: `animator_${name}`,
      arguments: args,
    });
    const body = JSON.parse(result.content[0].text);
    assert.equal(body.ok, !result.isError);
    return body;
  }
  assert(
    (
      await rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "connect-test", version: "1" },
      })
    ).result,
  );
  send({ method: "notifications/initialized" });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      // Enables WebGPU in automation. The software ANGLE backend keeps the
      // composited stage stable while the test reads its canvas: on a real
      // Metal adapter the first capture can lose the device before the
      // screenshots below finish.
      "--enable-unsafe-webgpu",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      `--unsafely-treat-insecure-origin-as-secure=${origin}`,
      `--ip-address-space-overrides=${host}:${port}=public,${host}:${bridgePort}=public`,
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  await page.context().grantPermissions(["local-network-access"], { origin });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    logs.push(msg.text());
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.goto(origin);
  // A canvas read composites the page area under the element, so any DOM
  // surface painted above the stage lands in the pixels. The editor's hint
  // popover is exactly that: closing the MCP panel moves its Connect button
  // away and the stationary pointer then lands on the tree row underneath, so
  // a hint appears about 420 ms after Connect and overlaps the stage's left
  // edge (measured: 2292/289560 pixels, max delta 73, box [0,175,28,265]) with
  // no renderer activity at all. Hide only that popover, so every read below is
  // the stage surface itself. The stage, camera and playhead are untouched.
  await page.addStyleTag({ content: ".animatorHint { display: none }" });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const rotation = page.getByLabel("Rotation", { exact: true });
  const canvas = page.locator(".stage canvas");
  await canvas.waitFor();
  const canvasShot = async () => {
    const box = await canvas.boundingBox();
    assert(box, "the stage canvas has a box");
    return page.screenshot({ animations: "disabled", clip: box });
  };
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
  await button("MCP · Disconnected").click();
  await page.getByLabel("MCP port").fill(String(bridgePort));
  const password = page.getByLabel("MCP secret");
  assert.equal(await password.getAttribute("type"), "password");
  await password.fill("cancelled");
  await page.keyboard.press("Escape");
  await button("MCP · Disconnected").click();
  assert.equal(await password.inputValue(), "");
  await password.evaluate((el, text) => {
    el.value = text;
  }, secret);
  await button("Connect").click();
  await button("MCP · Connected").waitFor();
  assert.equal(await password.count(), 0);
  await page.keyboard.press("Escape");
  assert.equal((await tool("inspect")).summary.name, "Orbit");
  console.log(`Connected ${origin} to loopback ${bridgePort}, Orbit r0`);
  const capture = async (name) => {
    assert(
      !JSON.stringify(await page.context().storageState()).includes(secret),
    );
    assert(
      !(await page.evaluate(
        (s) =>
          document.documentElement.outerHTML.includes(s) ||
          Object.values(sessionStorage).some((v) => v.includes(s)) ||
          [...document.querySelectorAll("input")].some((i) =>
            i.value.includes(s),
          ),
        secret,
      )),
    );
    const pixels = await canvasShot();
    await page.screenshot({ animations: "disabled", path: join(dir, `${name}.png`) });
    return pixels;
  };
  // The editor does not redraw between these reads, so a canvas comparison
  // should come back bit-identical. It does not on a GPU-composited stage: the
  // page alternates between two composites roughly every 100 ms, and they
  // differ by one channel step on about 116 of 257640 pixels along a thin
  // antialiased edge. Measured on Chromium 1259 with a real Metal adapter, every
  // stage layer alternates identically, while no DOM element, CSS animation or
  // stage paint moves between the reads, so the step belongs to the capture and
  // not to the stage. A comparison therefore passes only while no pixel moved by
  // more than one step: a late paint, a camera move or an edit exceeds that.
  const assertNoVisibleChange = (diff, message) =>
    assert(
      diff.maxDelta <= 1,
      `${message} (${diff.differing}/${diff.total} pixels, max delta ${diff.maxDelta})`,
    );
  const canvasDiff = (a, b) =>
    page.evaluate(
      async ([left, right]) => {
        const load = async (value) =>
          createImageBitmap(
            await (await fetch("data:image/png;base64," + value)).blob(),
          );
        const [ia, ib] = await Promise.all([load(left), load(right)]);
        const width = Math.max(ia.width, ib.width);
        const height = Math.max(ia.height, ib.height);
        const sheet = new OffscreenCanvas(width, height);
        const ctx = sheet.getContext("2d");
        const read = (image) => {
          ctx.clearRect(0, 0, width, height);
          ctx.drawImage(image, 0, 0);
          return ctx.getImageData(0, 0, width, height).data;
        };
        const leftPixels = read(ia);
        const rightPixels = read(ib);
        const points = [];
        let differing = 0,
          maxDelta = 0;
        for (let i = 0; i < leftPixels.length; i += 4) {
          const delta = Math.max(
            Math.abs(leftPixels[i] - rightPixels[i]),
            Math.abs(leftPixels[i + 1] - rightPixels[i + 1]),
            Math.abs(leftPixels[i + 2] - rightPixels[i + 2]),
            Math.abs(leftPixels[i + 3] - rightPixels[i + 3]),
          );
          if (delta) {
            differing++;
            maxDelta = Math.max(maxDelta, delta);
            if (points.length < 32)
              points.push([(i / 4) % width, Math.floor(i / 4 / width), delta]);
          }
        }
        return {
          size: [ia.width, ia.height],
          other: [ib.width, ib.height],
          differing,
          maxDelta,
          points,
          total: leftPixels.length / 4,
        };
      },
      [a.toString("base64"), b.toString("base64")],
    );
  const baseline = async (name) => {
    const first = await canvasShot();
    const second = await canvasShot();
    const diff = await canvasDiff(first, second);
    assert.deepEqual(diff.size, diff.other, `${name}: canvas size changed`);
    if (diff.differing)
      assertNoVisibleChange(diff, `${name}: pre-preview canvas is not stable`);
    return first;
  };
  const assertCanvasSame = async (after, before, name) => {
    const diff = await canvasDiff(before, after);
    assert.deepEqual(diff.size, diff.other, `${name}: canvas size changed`);
    if (!diff.differing) return;
    assertNoVisibleChange(diff, `${name}: canvas content changed`);
  };
  const assertCanvasChanged = async (after, before, name) => {
    const diff = await canvasDiff(before, after);
    assert.deepEqual(diff.size, diff.other, `${name}: canvas size changed`);
    assert(
      diff.differing > 1 && diff.maxDelta > 1,
      `${name}: canvas content did not change (${diff.differing}/${diff.total} pixels, max delta ${diff.maxDelta})`,
    );
  };
  // The first paint of the connected document must already be the final one.
  // Nothing here touches the document, camera or playhead: each read has to
  // match the first frame under the same one-step capture rule, so a paint
  // that lands later fails instead of being tolerated by a quiet window.
  const assertFirstPaintFinal = async (name, reads = 8) => {
    const first = await canvasShot();
    for (let read = 0; read < reads; read += 1) {
      await page.waitForTimeout(100);
      const diff = await canvasDiff(
        first,
        await canvasShot(),
      );
      assert.deepEqual(diff.size, diff.other, `${name}: canvas size changed`);
      if (diff.differing)
        assertNoVisibleChange(
          diff,
          `${name}: canvas kept changing after the first paint`,
        );
    }
  };
  // The displayed playhead is the ruler slider plus the transport readout
  // ("Seconds : frames" and "F nn"). Both must show a real value before and
  // after every preview, and the two displays must agree.
  const playhead = page.getByRole("slider", { name: "Frame", exact: true });
  const transportTime = page.locator(".transport output");
  const transportFrame = page.locator(".transport code");
  const state = async () => {
    const frame = await playhead.getAttribute("aria-valuenow");
    const min = await playhead.getAttribute("aria-valuemin");
    const max = await playhead.getAttribute("aria-valuemax");
    const time = (await transportTime.innerText()).trim();
    const code = (await transportFrame.innerText()).trim();
    assert.match(frame ?? "", /^\d+$/, "playhead frame is displayed");
    assert.match(time, /^\d{2}:\d{2}$/, "playhead time is displayed");
    assert.match(min ?? "", /^\d+$/, "playhead minimum is displayed");
    assert.match(max ?? "", /^\d+$/, "playhead maximum is displayed");
    const value = Number(frame);
    assert(
      value >= Number(min) && value <= Number(max),
      `playhead frame ${value} within ${min}..${max}`,
    );
    assert.equal(
      code,
      `F ${String(value).padStart(2, "0")}`,
      "frame and time displays agree",
    );
    return {
      frame: value,
      time,
      joint: await page.locator(".tree .selected").innerText(),
      snapshot: await tool("inspect", { mode: "snapshot" }),
    };
  };
  async function previewPng(name, revision, args, width = 256, height = 256) {
    const prior = await state();
    const before = await baseline(name);
    const { result } = await rpc("tools/call", {
      name: "animator_preview",
      arguments: args,
    });
    assert(!result.isError, result.content[0].text);
    assert.deepEqual(JSON.parse(result.content[0].text), {
      ok: true,
      revision,
      times_s: args.times_s,
    });
    assert.equal(result.content.length, 2);
    const { type, mimeType, data } = result.content[1];
    assert.equal(type, "image");
    assert.equal(mimeType, "image/png");
    const png = Buffer.from(data, "base64");
    assert.equal(png.readUInt32BE(16), width);
    assert.equal(png.readUInt32BE(20), height);
    await writeFile(join(dir, `${name}.png`), png);
    const after = await state();
    assert.deepEqual(after, prior);
    await assertCanvasSame(await baseline(name), before, name);
    console.log(
      `${name} r${revision} ${width}x${height}: frame ${prior.frame} at ${prior.time}, ${prior.joint}, snapshot and canvas unchanged`,
    );
    return png;
  }
  const single = { times_s: [0] };
  // The bounded clip-key page runs through the real bridge scope layer, which
  // slices the editor snapshot server-side and leaves the view untouched.
  const keysPage = await tool("inspect", { mode: "clip_keys", clip: "wave", limit: 4 });
  assert.equal(keysPage.ok, true);
  assert.equal(keysPage.revision, 0);
  assert.equal(keysPage.clip, "wave");
  assert.ok(keysPage.total > 0);
  assert.equal(keysPage.returned, Math.min(keysPage.total, 4));
  assert.equal(keysPage.truncated, keysPage.returned < keysPage.total);
  assert.equal(keysPage.channels.length, 4);
  for (const entry of keysPage.keys) {
    assert.equal(typeof entry.node, "string");
    assert.equal(typeof entry.time_s, "number");
    assert.equal(typeof entry.locked, "boolean");
  }
  console.log(
    `clip_keys r0 page ${keysPage.returned}/${keysPage.total}, ${keysPage.channels.length} channels`
  );
  await assertFirstPaintFinal("wave");
  const wave = await previewPng("wave", 0, single);
  assert.notDeepEqual(
    await previewPng("bones", 0, { ...single, bones: true }),
    wave,
  );
  const diamonds = page.locator(".trackDot");
  const initial = await diamonds.count();
  const before = await capture("before");
  await rotation.fill("77"); // uncommitted draft must not survive the new base
  const key = {
    type: "set_keyframe",
    clip: "wave",
    node: "root",
    channel: "rotation",
    time_s: 0,
    value: Math.PI / 6,
    interpolation: { mode: "stepped" },
  };
  assert.deepEqual(
    await tool("apply", {
      base_revision: 0,
      commands: [key, { ...key, time_s: 0.5, value: 0 }],
    }),
    { ok: true, revision: 1 },
  );
  assert.equal(await rotation.inputValue(), "30");
  const checkpoint = (operation, name, base_revision) =>
    tool("checkpoint", { operation, name, base_revision });
  assert.equal((await checkpoint("save", "agent")).checkpoint.revision, 1);
  assert.equal(await diamonds.count(), initial + 1);
  await assertCanvasChanged(await capture("after"), before, "after");
  assert.notDeepEqual(await previewPng("wave-edited", 1, single), wave);
  await button("Undo").click();
  const sample = () =>
    tool("sample", { clip: "wave", skin: "orbit", time_s: 0, nodes: ["root"] });
  const undone = await sample();
  assert.equal(undone.revision, 2);
  assert.equal(undone.sample.nodes[0].local.rotation_rad, 0);
  assert.equal(await diamonds.count(), initial);
  await assertCanvasSame(await baseline("undo"), before, "undo");
  assert.deepEqual(await previewPng("wave-undone", 2, single), wave);
  await rotation.fill("45");
  await rotation.press("Enter");
  const edited = await sample();
  assert.equal(edited.revision, 3);
  assert(
    Math.abs(edited.sample.nodes[0].local.rotation_rad - Math.PI / 4) < 1e-5,
  );
  console.log(
    "MCP batch r1 updated canvas, keys and inspector; UI undo r2 restored canvas; UI edit r3 sampled by MCP",
  );
  assert.notDeepEqual(await previewPng("wave-ui-edited", 3, single), wave);
  assert.equal((await checkpoint("save", "manual")).checkpoint.revision, 3);
  const agentComparison = await tool("checkpoint", { operation: "compare", name: "agent" });
  assert.equal(agentComparison.ok, true);
  assert.equal(agentComparison.revision, 3);
  assert.deepEqual(agentComparison.target, { kind: "document", revision: 3 });
  assert.deepEqual(agentComparison.changed_node_ids, ["root"]);
  assert.deepEqual(agentComparison.clips[0].node_ids, ["root"]);
  assert.equal(agentComparison.clips[0].clip, "wave");
  assert.equal(Object.hasOwn(agentComparison, "document"), false);
  const pairComparison = await tool("checkpoint", {
    operation: "compare", name: "agent", against: "manual",
  });
  assert.deepEqual(pairComparison.target, {
    kind: "checkpoint", revision: 3, name: "manual",
  });
  assert.deepEqual(pairComparison.changed_node_ids, ["root"]);
  assert.equal(pairComparison.revision, 3);
  assert.match((await checkpoint("save", "agent")).error.message, /already exists/);
  const staleRestore = await checkpoint("restore", "agent", 1);
  assert.equal(staleRestore.error.code, "stale_revision");
  assert.equal(staleRestore.revision, 3);
  assert.deepEqual(await sample(), edited);
  const orbit = JSON.parse(await readFile("demo/orbit.json", "utf8"));
  orbit.skins[0].slots[0].attachments[0].kind = {
    kind: "image",
    asset: "local",
    region: null,
    size: { x: 36, y: 70 },
  };
  const replacement = {
    content: JSON.stringify({ ...orbit, name: "Replacement" }),
  };
  page.once("dialog", (dialog) => dialog.dismiss());
  const denied = await tool("open", replacement);
  assert.equal(denied.error.code, "invalid_argument");
  assert.equal(denied.revision, 3);
  assert.deepEqual(await sample(), edited);
  assert.equal(await rotation.inputValue(), "45");
  assert.equal((await tool("undo", { base_revision: 3 })).revision, 4);
  assert.equal(await rotation.inputValue(), "0");
  assert.deepEqual(await previewPng("wave-before-redo", 4, single), wave);
  // Exceed the change-list bound with a batch that visibly rotates the rig.
  const commands = Array.from({ length: 40 }, (_, i) => ({
    ...key, time_s: i / 32,
  }));
  const selectTrack = (name) => page.locator(".trackNames")
    .getByRole("button", { name, exact: true }).click();
  await selectTrack("Pelvis");
  const prior = await state();
  assert.equal(prior.joint, "Pelvis");
  assert.equal(prior.snapshot.revision, 4);
  const stage = await baseline("apply-preview");
  async function propose(overrides = {}) {
    const result = await tool("apply", {
      base_revision: 4, commands, preview: true, ...overrides,
    });
    assert.deepEqual(await state(), prior);
    await assertCanvasSame(await baseline("apply-preview"), stage, "apply-preview");
    return result;
  }
  const proposal = await propose();
  assert.equal(proposal.changes.length, 32);
  assert.equal(proposal.truncated, true);
  assert.deepEqual(await propose(), proposal);
  const stale = await propose({ base_revision: 3 });
  assert.equal(stale.error.code, "stale_revision");
  assert.equal(stale.error.expected, 3);
  assert.equal(stale.error.actual, 4);
  const invalid = await propose({ commands: [key, { ...key, node: "missing" }] });
  assert.equal(invalid.error.code, "unknown_id");
  for (const rejection of [stale, invalid]) {
    assert.equal(rejection.ok, false);
    assert.equal(rejection.revision, 4);
    assert(!("changes" in rejection));
  }
  await selectTrack("Root");
  assert.equal((await tool("redo", { base_revision: 4 })).revision, 5);
  assert.equal(await rotation.inputValue(), "45");
  // Replay from the same document after proving the pending redo still works.
  assert.equal((await tool("undo", { base_revision: 5 })).revision, 6);
  await selectTrack("Pelvis");
  assert.deepEqual((await state()).snapshot.document, prior.snapshot.document);
  assert.deepEqual(await tool("apply", { base_revision: 6, commands }), {
    ok: true, revision: 7,
  });
  const committed = await state();
  assert.equal(committed.snapshot.revision, 7);
  // The reply carries the bounded change list plus the compact summary over it,
  // so the expectation is built the same way the server builds it.
  const committedDiff = diffDocuments(
    sortedValue(prior.snapshot.document),
    sortedValue(committed.snapshot.document),
  );
  assert.deepEqual(proposal, {
    ok: true, preview: true, revision: 4, next_revision: 5,
    change_count: committedDiff.change_count,
    ...summarizeDocumentDiff(committedDiff),
    changes: committedDiff.changes,
  });
  await assertCanvasChanged(await baseline("apply-commit"), stage, "apply-commit");
  console.log("Repeated, stale and invalid apply previews preserved UI, snapshot and redo; bounded diff matched commit");
  const names = async () => (await checkpoint("list")).checkpoints.map(entry => entry.name);
  await selectTrack("Root");
  assert.deepEqual(await names(), ["agent", "manual"]);
  assert.equal((await checkpoint("restore", "agent", 7)).revision, 8);
  assert.equal(await rotation.inputValue(), "30");
  await button("Undo").click();
  assert.deepEqual((await state()).snapshot.document, committed.snapshot.document);
  await button("Redo").click();
  assert.equal((await sample()).revision, 10);
  assert.equal(await diamonds.count(), initial + 1);
  assert.equal(await rotation.inputValue(), "30");
  assert.equal((await checkpoint("restore", "manual", 10)).revision, 11);
  assert.equal(await rotation.inputValue(), "45");
  assert.equal((await checkpoint("drop", "agent")).ok, true);
  assert.deepEqual(await names(), ["manual"]);
  await selectTrack("Pelvis");
  await page.locator(".identity small").filter({ hasText: /^pelvis$/ }).waitFor();
  page.once("dialog", (dialog) => dialog.accept());
  assert.equal((await tool("open", replacement)).revision, 0);
  await page.getByText("Replacement", { exact: true }).waitFor();
  assert.equal(await page.locator(".identity small").innerText(), "root");
  assert.equal(await rotation.inputValue(), "0");
  assert.equal((await tool("inspect")).summary.name, "Replacement");
  assert.deepEqual(await names(), []);
  assert.equal((await checkpoint("save", "replacement")).ok, true);
  await button("Setup").click();
  // The example document asks for several images, and the replacement slot's
  // `local` asset is not the first required id. Select it explicitly so the
  // bytes below bind the attachment that the preview actually draws.
  await page.getByLabel("Asset ID", { exact: true }).selectOption("local");
  await page
    .locator('.image-bindings input[type="file"]')
    .setInputFiles(join(dir, "binding.png"));
  // The count of required assets moves with the example document, so only the
  // bound one is pinned.
  await page.getByText(/^1 \/ \d+ bound$/).waitFor();
  await button("Animate").click();
  const bound = await previewPng("bound", 0, single);
  // Hand-bound images are unsaved changes even at revision zero. A rejected
  // open also returns revision zero, so verify acceptance before checking reset.
  page.once("dialog", (dialog) => dialog.accept());
  const reopened = await tool("open", replacement);
  assert.equal(reopened.ok, true);
  assert.equal(reopened.revision, 0);
  assert.deepEqual(await names(), []);
  assert.equal((await checkpoint("save", "before-local-open")).ok, true);
  await button("Setup").click();
  await page.getByText(/^0 \/ \d+ bound$/).waitFor();
  await button("Animate").click();
  assert.notDeepEqual(await previewPng("unbound", 0, single), bound);
  await page.getByLabel("Project file").setInputFiles("demo/orbit.json");
  await page.locator(".documentName", { hasText: "Orbit" }).waitFor();
  assert.equal((await tool("inspect")).summary.name, "Orbit");
  assert.deepEqual(await names(), []);
  console.log(
    "Rejected dirty open preserved r3 and undo/redo; approved open reset selection and assets at r0; local open retargeted MCP",
  );
  await page
    .locator(".trackNames")
    .getByRole("button", { name: "Pelvis", exact: true })
    .click();
  await page
    .locator(".identity small")
    .filter({ hasText: /^pelvis$/ })
    .waitFor();
  await page.locator(".lanes").click({ position: { x: 180, y: 10 } });
  // A nonzero playhead must survive the offscreen preview with the same frame
  // and time shown before and after it.
  const scrubbed = await state();
  assert(scrubbed.frame > 0, "scrub moved the playhead to a nonzero frame");
  await previewPng(
    "wave-sheet",
    0,
    {
      clip: "wave",
      skin: "orbit",
      times_s: Array.from({ length: 12 }, (_, i) => i / 6),
      columns: 4,
      cell_width: 240,
      cell_height: 200,
    },
    960,
    600,
  );
  const held = await state();
  assert(held.frame > 0, "playhead still shows a nonzero frame");
  assert.deepEqual(
    { frame: held.frame, time: held.time },
    { frame: scrubbed.frame, time: scrubbed.time },
  );
  // Use only MCP and visible controls, including the actual downloaded file.
  const annotations = [
    { target: { kind: "node", id: "root" }, roles: ["origin"], tags: ["hero"] },
    { target: { kind: "slot", id: "slot.thigh.L" }, roles: ["contact"], tags: ["hero"] },
    { target: { kind: "clip", id: "wave" }, roles: ["contact"], tags: ["gesture"] },
  ];
  const select = async (filters = {}) => {
    const result = await tool("select", { kinds: ["annotation"], ...filters });
    assert(result.ok, JSON.stringify(result.error));
    return result.targets.map(({ target: { kind, id }, roles, tags }) => ({
      target: { kind, id }, roles, tags,
    }));
  };
  const patched = await tool("patch", {
    base_revision: 0,
    operations: annotations.map((entry) => ({ op: "set_annotation", ...entry })),
  });
  assert.equal(patched.revision, 1, JSON.stringify(patched));
  assert.deepEqual(await select({ role: "contact" }), annotations.slice(1));
  assert.deepEqual(await select({ tag: "hero" }), annotations.slice(0, 2));
  assert.deepEqual(await select({ role: "contact", tag: "hero" }), [annotations[1]]);
  await button("Setup").click();
  await button("Head").click();
  const inherit = page.getByLabel("Inherit rotation", { exact: true });
  await inherit.uncheck();
  assert.deepEqual(await select(), annotations);
  await button("Undo").click();
  assert(await inherit.isChecked());
  assert.deepEqual(await select(), annotations);
  await button("Redo").click();
  assert(!(await inherit.isChecked()));
  assert.deepEqual(await select(), annotations);
  const download = page.waitForEvent("download");
  await button("Save RON").click();
  const saved = join(dir, "annotated.ron");
  await (await download).saveAs(saved);
  const removed = await tool("patch", {
    base_revision: 4,
    operations: [{ op: "remove_annotation", target: annotations[1].target }],
  });
  assert.equal(removed.revision, 5, JSON.stringify(removed));
  assert.deepEqual(await select(), [annotations[0], annotations[2]]);
  await button("Undo").click();
  assert.deepEqual(await select(), annotations);
  await button("Redo").click();
  assert.deepEqual(await select(), [annotations[0], annotations[2]]);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByLabel("Project file").setInputFiles(saved);
  await page.locator(".rigSetup").waitFor({ state: "hidden" });
  assert.equal((await tool("inspect")).revision, 0);
  assert.deepEqual(await select(), annotations);
  console.log("Orbit annotations survived Setup, history and Save RON/reopen");
  await page
    .getByLabel("Project file")
    .setInputFiles("../crates/schema/tests/fixtures/rig_v1.json");
  await page
    .locator(".documentName", { hasText: "geometric_rig_v1" })
    .waitFor();
  const ik = { times_s: [0.5], bones: true };
  const base = await previewPng("ik", 0, ik);
  await page.getByLabel("Skin", { exact: true }).selectOption("alt");
  const alt = await previewPng("ik-alt", 0, ik);
  assert.notDeepEqual(alt, base);
  assert.deepEqual(
    await previewPng("ik-override", 0, { ...ik, skin: "default" }),
    base,
  );
  await button("MCP · Connected").click();
  await button("Disconnect").click();
  await button("MCP · Disconnected").waitFor();
  assert.equal(await password.inputValue(), "");
  const offline = await rpc("tools/call", {
    name: "animator_inspect",
    arguments: {},
  });
  assert.match(JSON.stringify(offline), /bridge.unavailable/i);
  child.stdin.end();
  assert.deepEqual(await bounded(exit), [0, null]);
  assert.equal(errors.length, 0, "Unexpected browser errors");
  console.log(
    "Disconnected; no fallback store, MCP EOF exit 0, no browser errors",
  );
} finally {
  if (child?.exitCode === null) {
    child.kill();
    await bounded(exit).catch(() => {});
  }
  await browser?.close();
  await vite.close();
  const raw = logs.join("\n");
  assert(!raw.includes(secret), "Secret found in output; refusing to write");
  await writeFile(join(dir, "transport.log"), raw);
}
