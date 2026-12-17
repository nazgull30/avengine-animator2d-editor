// Real Chromium acceptance for the four authoring lock families over the
// loopback MCP bridge.
//
//   NODE_PATH=<playwright-core node_modules> CHROMIUM_PATH=<chromium> \
//     node animator/editor/tests/locks-bridge.mjs
//
// `standalone-locks.mjs` covers the same rules without a browser. This test
// starts the actual MCP server bridge, serves the editor through Vite and loads
// `tests/bridge.browser.ts` in Chromium, so `animator_apply` writes the locks
// into the browser WASM session. It checks that each family is advertised,
// enforced and explicitly unlockable, that a refusal changes neither the
// document nor the revision, and that one batch can unlock, edit and re-lock.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";
import { spawnServer } from "./mcp-process.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = resolve(editorRoot, "../crates/wasm/pkg");
const ORBIT_JSON = await readFile(join(editorRoot, "demo/orbit.json"), "utf8");
const CLIP = "wave";
const MASKED_ORBIT_JSON = (() => {
  const document = JSON.parse(ORBIT_JSON);
  const idle = structuredClone(document.clips[0]);
  idle.id = "idle";
  idle.name = "Idle";
  document.clips.push(idle);
  document.masks = [
    { id: "wave.mask", name: "arm", nodes: ["forearm.R"], slots: [], invert: false },
  ];
  document.clips[0].mask = "wave.mask";
  return JSON.stringify(document);
})();


const freePort = () =>
  new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close(() => (port ? resolvePort(port) : reject(Error("no loopback port"))));
    });
  });

function spawnBridge({ port, origin, secret }) {
  const child = spawnServer({
    env: {
      ...process.env,
      AVENGINE_ANIMATOR_MCP_BRIDGE: "1",
      AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: origin,
      AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: secret,
      AVENGINE_ANIMATOR_MCP_BRIDGE_PORT: String(port),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  const pending = new Map();
  let nextId = 1;
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim() !== "") {
        const message = JSON.parse(line);
        const waiter = pending.get(message.id);
        if (waiter) {
          pending.delete(message.id);
          waiter(message);
        }
      }
      index = buffer.indexOf("\n");
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  const request = (method, params) =>
    new Promise((resolveResponse) => {
      const id = nextId;
      nextId += 1;
      pending.set(id, resolveResponse);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const notified = (method) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  const answer = async (name, args) => {
    const response = await request("tools/call", { name, arguments: args });
    return JSON.parse(response.result.content[0].text);
  };
  const call = async (name, args) => {
    const body = await answer(name, args);
    assert.equal(body.ok, true, `${name} failed: ${JSON.stringify(body)}`);
    return body;
  };
  return {
    request,
    notified,
    call,
    answer,
    waitReady: () =>
      new Promise((resolveReady, reject) => {
        const timer = setTimeout(
          () => reject(Error(`bridge did not listen: ${stderr}`)),
          10000,
        );
        const check = () => {
          const match = /bridge listening on ws:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(stderr);
          if (match) {
            clearTimeout(timer);
            resolveReady(Number(match[1]));
          } else {
            setTimeout(check, 25);
          }
        };
        check();
      }),
    async stop() {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await new Promise((resolveExit) => child.once("exit", resolveExit));
    },
  };
}

const results = [];
const pass = (message) => {
  results.push(message);
  console.log(`PASS ${message}`);
};

const keyframe = (node, time, value) => ({
  type: "set_keyframe",
  clip: CLIP,
  node,
  channel: "rotation",
  time_s: time,
  value,
  interpolation: { mode: "linear" },
});

const rotationKeys = (document, node = "forearm.R") =>
  document.clips
    .find((clip) => clip.id === CLIP)
    .transform_tracks.find((track) => track.node === node)
    .rotation;

const rotationTimes = (document, node = "forearm.R") =>
  rotationKeys(document, node).map((key) => key.time_s);

const rotationKey = (document, time_s, node = "forearm.R") =>
  rotationKeys(document, node).find((key) => key.time_s === time_s);


let vite;
let bridge;
let browser;
try {
  for (const file of ["avengine_animator_wasm.js", "avengine_animator_wasm_bg.wasm"]) {
    await readFile(join(pkgDir, file));
  }
  assert.ok(process.env.CHROMIUM_PATH, "Set CHROMIUM_PATH to a Chromium executable");

  const vitePort = await freePort();
  vite = await createServer({
    root: editorRoot,
    server: {
      host: "127.0.0.1",
      port: vitePort,
      strictPort: true,
      open: false,
      fs: { allow: [editorRoot, resolve(editorRoot, "..")] },
    },
  });
  await vite.listen();
  const origin = `http://127.0.0.1:${vitePort}`;

  const bridgePort = await freePort();
  const secret = randomBytes(32).toString("hex");
  bridge = spawnBridge({ port: bridgePort, origin, secret });
  assert.equal(await bridge.waitReady(), bridgePort);
  pass(`bridge bound to isolated loopback port ${bridgePort}`);

  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      "--enable-unsafe-swiftshader",
      `--unsafely-treat-insecure-origin-as-secure=${origin}`,
      `--ip-address-space-overrides=127.0.0.1:${vitePort}=public,127.0.0.1:${bridgePort}=public`,
    ],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
    console.error(`pageerror: ${error.message}`);
  });
  await page.route("**/locks-bridge-test.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
  );
  await page.goto(`${origin}/locks-bridge-test.html`);
  const started = await page.evaluate(
    async ({ text, port, secret: key }) => {
      const mod = await import("/tests/bridge.browser.ts");
      return mod.start(text, port, key);
    },
    { text: ORBIT_JSON, port: bridgePort, secret },
  );
  assert.equal(started.status?.state, "connected");
  assert.equal(started.revision, 0);
  pass("Chromium loaded Orbit and connected over the loopback bridge");

  await bridge.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "locks-bridge-browser-test", version: "0.1.0" },
  });
  bridge.notified("notifications/initialized");

  const snapshot = async () => {
    const body = await bridge.call("animator_inspect", { mode: "snapshot" });
    return body.document;
  };
  const apply = (baseRevision, command) => bridge.call("animator_apply", { base_revision: baseRevision, command });
  const refused = async (baseRevision, command) => {
    const body = await bridge.answer("animator_apply", { base_revision: baseRevision, command });
    assert.equal(body.ok, false, `expected a refusal: ${JSON.stringify(command)}`);
    assert.equal(body.revision, baseRevision);
    assert.equal(body.error.code, "invalid_argument");
    return body.error.message;
  };

  // 1. Bone lock: the browser session protects the whole bone.
  assert.deepEqual(await apply(0, { type: "set_locked_bones", nodes: ["chest"] }), {
    ok: true,
    revision: 1,
  });
  const boneLocked = await snapshot();
  assert.deepEqual(boneLocked.locked_bones, ["chest"]);
  const beforeRefusal = boneLocked;
  const boneMessage = await refused(1, keyframe("chest", 0.3, 0.1));
  assert.match(boneMessage, /bone "chest" is locked; unlock it with set_locked_bones/);
  assert.deepEqual(await snapshot(), beforeRefusal);
  pass("bone lock refused a chest key and left revision 1 unchanged through the browser session");

  // 2. Track lock: one clip/node pair only.
  assert.deepEqual(
    await apply(1, { type: "set_locked_tracks", tracks: [{ clip: CLIP, node: "head" }] }),
    { ok: true, revision: 2 },
  );
  assert.match(await refused(2, keyframe("head", 0.25, 0.1)), /track "head" of clip "wave" is locked/);
  assert.deepEqual(await apply(2, keyframe("upper_arm.L", 0.25, 0.1)), { ok: true, revision: 3 });
  pass("track lock refused the head track while another node in the same clip stayed editable");

  // 3. Key lock: one exact address only.
  const lockedKey = { clip: CLIP, node: "head", channel: "rotation", time_s: 0.5 };
  // Release the track lock and add the key lock in one atomic revision.
  assert.deepEqual(
    await bridge.call("animator_apply", {
      base_revision: 3,
      commands: [
        { type: "set_locked_tracks", tracks: [] },
        { type: "set_locked_keys", keys: [lockedKey] },
      ],
    }),
    { ok: true, revision: 4 },
  );
  assert.match(await refused(4, keyframe("head", 0.5, 0.9)), /is locked; unlock it with set_locked_keys/);
  assert.match(
    await refused(4, {
      type: "move_keyframe",
      clip: CLIP,
      node: "head",
      channel: "rotation",
      from_time_s: 0.5,
      to_time_s: 1.25,
    }),
    /is locked; unlock it with set_locked_keys/,
  );
  assert.deepEqual(await apply(4, keyframe("head", 0.75, 0.4)), { ok: true, revision: 5 });
  pass("key lock refused the locked key while a sibling key stayed editable");

  // 4. Time range lock: in-range times only.
  assert.deepEqual(
    await apply(5, {
      type: "set_locked_time_ranges",
      ranges: [{ clip: CLIP, start_s: 0.5, end_s: 1.0 }],
    }),
    { ok: true, revision: 6 },
  );
  assert.match(
    await refused(6, keyframe("head", 0.6, 0.1)),
    /is inside locked time range 0\.5\.\.=1 of clip wave/,
  );
  assert.deepEqual(await apply(6, keyframe("head", 1.25, 0.2)), { ok: true, revision: 7 });
  pass("time range lock refused an in-range insertion while an out-of-range key stayed editable");

  // 5. A mixed batch is atomic, and unlock, edit and re-lock is one revision.
  const beforeBatch = await snapshot();
  const failedBatch = await bridge.answer("animator_apply", {
    base_revision: 7,
    commands: [keyframe("head", 0.6, 0.1), keyframe("chest", 0.3, 0.1)],
  });
  assert.equal(failedBatch.ok, false);
  assert.equal(failedBatch.revision, 7);
  assert.equal(failedBatch.error.code, "invalid_argument");
  assert.deepEqual(await snapshot(), beforeBatch);
  assert.equal((await bridge.answer("animator_undo", { base_revision: 7 })).ok, true);
  // The refused batch did not join history: this undo removes the last real
  // revision, so redo brings the time range lock back.
  assert.equal((await bridge.answer("animator_redo", { base_revision: 8 })).ok, true);

  assert.deepEqual(
    await bridge.call("animator_apply", {
      base_revision: 9,
      commands: [
        { type: "set_locked_time_ranges", ranges: [] },
        { type: "set_locked_keys", keys: [] },
        { type: "set_locked_tracks", tracks: [] },
        { type: "set_locked_bones", nodes: [] },
        keyframe("chest", 0.3, 0.1),
        { type: "set_locked_bones", nodes: ["chest"] },
      ],
    }),
    { ok: true, revision: 10 },
  );
  const committed = await snapshot();
  assert.deepEqual(committed.locked_bones, ["chest"]);
  assert.equal(committed.locked_tracks, undefined);
  assert.equal(committed.locked_keys, undefined);
  assert.equal(committed.locked_time_ranges, undefined);
  assert.equal((await bridge.call("animator_undo", { base_revision: 10 })).ok, true);
  assert.deepEqual(await snapshot(), beforeBatch);
  pass("a failed mixed batch wrote nothing and unlock, edit and re-lock committed as one undo step");

  // A fresh masked session covers a manual correction in a locked range while
  // an agent regenerates: the range lock protects timing, a key lock protects
  // the exact value, a track lock protects the whole track, and both refusals
  // and the atomic batch leave the document, revision and history untouched.
  await page.evaluate(async () => {
    const mod = await import("/tests/bridge.browser.ts");
    mod.setGuardMode("allow");
  });
  const reopened = await bridge.call("animator_open", { content: MASKED_ORBIT_JSON });
  assert.equal(reopened.revision, 0);

  const rangeLock = {
    type: "set_locked_time_ranges",
    ranges: [{ clip: CLIP, start_s: 0.5, end_s: 1.0 }],
  };
  const variantRequest = {
    clip: CLIP,
    skin: "orbit",
    seed: 5,
    count: 2,
    key_interval_s: 0.5,
    channels: [
      {
        node: "forearm.R",
        translation_units: { x: 0.15, y: 0 },
        rotation_rad: 0.1,
      },
    ],
    support: { node: "forearm.R" },
    sample_count: 21,
  };
  const regeneration = {
    type: "bake_motion_variant",
    request: variantRequest,
    variant: 0,
    start_s: 0.5,
    end_s: 1.5,
    fps: 20,
  };
  const manualEdit = async (baseRevision, value) =>
    page.evaluate(
      async ({ baseRevision: base, value: next }) => {
        try {
          const mod = await import("/tests/bridge.browser.ts");
          return { ok: true, ...mod.browserEdit(base, next) };
        } catch (error) {
          return { ok: false, message: String(error?.message ?? error) };
        }
      },
      { baseRevision, value },
    );

  assert.deepEqual(await apply(0, rangeLock), { ok: true, revision: 1 });
  const manual = await manualEdit(1, 0.4);
  assert.equal(manual.ok, true, JSON.stringify(manual));
  assert.equal(manual.revision, 2);
  const afterManual = await snapshot();
  const manualTimes = rotationTimes(afterManual);
  assert.deepEqual(manualTimes, [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  const corrected = afterManual.clips
    .find((clip) => clip.id === CLIP)
    .transform_tracks.find((track) => track.node === "forearm.R")
    .rotation.find((key) => key.time_s === 0.75);
  assert.equal(corrected.value, 0.4);
  pass("a manual in-range value correction kept every protected key time exact");

  const refusedRegeneration = await bridge.answer("animator_apply", {
    base_revision: 2,
    command: regeneration,
  });
  assert.equal(refusedRegeneration.ok, false);
  assert.equal(refusedRegeneration.revision, 2);
  assert.equal(refusedRegeneration.error.code, "invalid_argument");
  assert.match(
    refusedRegeneration.error.message,
    /is inside locked time range 0\.5\.\.=1 of clip wave; unlock it with set_locked_time_ranges/,
  );
  assert.deepEqual(await snapshot(), afterManual);
  pass("agent regeneration across the locked range was refused with the manual value intact");

  assert.deepEqual(await apply(2, keyframe("forearm.R", 0.25, 0.5)), {
    ok: true,
    revision: 3,
  });
  assert.deepEqual(
    await apply(3, {
      type: "set_locked_keys",
      keys: [{ clip: CLIP, node: "forearm.R", channel: "rotation", time_s: 0.75 }],
    }),
    { ok: true, revision: 4 },
  );
  assert.deepEqual(rotationTimes(await snapshot()), [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  const keyLocked = await snapshot();
  const keyRefused = await manualEdit(4, 0.6);
  assert.equal(keyRefused.ok, false);
  assert.match(keyRefused.message, /is locked; unlock it with set_locked_keys/);
  assert.deepEqual(await snapshot(), keyLocked);
  assert.equal((await page.evaluate(async () => (await import("/tests/bridge.browser.ts")).getState().value)), 0.4);
  pass("a key lock refused the same manual value and left the exact document unchanged");

  assert.deepEqual(await bridge.call("animator_undo", { base_revision: 4 }), {
    ok: true,
    revision: 5,
  });
  const afterOutside = await snapshot();
  assert.deepEqual(rotationTimes(afterOutside), [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  assert.equal((await manualEdit(5, 0.6)).revision, 6);
  assert.deepEqual(
    await apply(6, { type: "set_locked_tracks", tracks: [{ clip: CLIP, node: "forearm.R" }] }),
    { ok: true, revision: 7 },
  );
  const trackLocked = await snapshot();
  const trackRefused = await manualEdit(7, 0.7);
  assert.equal(trackRefused.ok, false);
  assert.match(trackRefused.message, /track "forearm\.R" of clip "wave" is locked/);
  assert.deepEqual(await snapshot(), trackLocked);
  pass("a track lock refused the manual value at both the locked key and an in-range sibling");

  assert.deepEqual(
    await apply(7, { type: "set_locked_tracks", tracks: [] }),
    { ok: true, revision: 8 },
  );
  const beforeRegenerationBatch = await snapshot();
  const failedRegenerationBatch = await bridge.answer("animator_apply", {
    base_revision: 8,
    commands: [regeneration, keyframe("head", 0.5, 0.9)],
  });
  assert.equal(failedRegenerationBatch.ok, false);
  assert.equal(failedRegenerationBatch.revision, 8);
  assert.equal(failedRegenerationBatch.error.code, "invalid_argument");
  assert.deepEqual(await snapshot(), beforeRegenerationBatch);
  assert.deepEqual(await bridge.call("animator_undo", { base_revision: 8 }), {
    ok: true,
    revision: 9,
  });
  assert.deepEqual(await snapshot(), trackLocked);
  pass("a refused regeneration batch rolled back and did not join the undo history");

  // 6. A range lock guards timing while a key lock guards one exact value, so an
  //    agent regenerates the editable interval beside a manual correction that
  //    keeps its precise key time, value and interpolation, and one undo removes
  //    only the regeneration.
  assert.deepEqual(
    await apply(9, { type: "set_locked_tracks", tracks: [] }),
    { ok: true, revision: 10 },
  );
  const beforeTimingOnly = await snapshot();
  const timingOnlyEdit = await manualEdit(10, 0.45);
  assert.equal(timingOnlyEdit.ok, true, JSON.stringify(timingOnlyEdit));
  assert.equal(timingOnlyEdit.revision, 11);
  const timingOnly = await snapshot();
  assert.deepEqual(rotationTimes(timingOnly), rotationTimes(beforeTimingOnly));
  assert.equal(rotationKey(timingOnly, 0.75).value, 0.45);
  pass("a range lock alone accepted the in-range value correction and kept every key time exact");

  assert.deepEqual(
    await apply(11, {
      type: "set_locked_keys",
      keys: [{ clip: CLIP, node: "forearm.R", channel: "rotation", time_s: 0.75 }],
    }),
    { ok: true, revision: 12 },
  );
  const keyProtected = await snapshot();
  const valueRefused = await manualEdit(12, 0.5);
  assert.equal(valueRefused.ok, false);
  assert.match(valueRefused.message, /is locked; unlock it with set_locked_keys/);
  assert.deepEqual(await snapshot(), keyProtected);
  pass("a key lock refused the same value that the timing-only range lock accepted");

  const protectedKey = rotationKey(keyProtected, 0.75);
  const protectedTimes = rotationTimes(keyProtected).filter((time) => time >= 0.5 && time <= 1);
  const outsideBake = await apply(12, { ...regeneration, start_s: 1.5, end_s: 2.0 });
  assert.equal(outsideBake.ok, true, JSON.stringify(outsideBake));
  assert.equal(outsideBake.revision, 13);
  const regeneratedOutside = await snapshot();
  assert.deepEqual(rotationKey(regeneratedOutside, 0.75), protectedKey);
  assert.deepEqual(
    rotationTimes(regeneratedOutside).filter((time) => time >= 0.5 && time <= 1),
    protectedTimes,
  );
  const rewrittenOutside = rotationKeys(regeneratedOutside).filter((key) => {
    if (key.time_s >= 0.5 && key.time_s <= 1) return false;
    const authored = rotationKeys(keyProtected).find((entry) => entry.time_s === key.time_s);
    return !authored || authored.value !== key.value;
  });
  assert.ok(
    rewrittenOutside.length > 0,
    "the regeneration must write editable motion outside the protection",
  );
  pass(`the regeneration rewrote ${rewrittenOutside.length} keys outside the protected range and kept the manual key exact`);

  assert.deepEqual(await bridge.call("animator_undo", { base_revision: 13 }), {
    ok: true,
    revision: 14,
  });
  const afterRegenerationUndo = await snapshot();
  assert.deepEqual(afterRegenerationUndo, keyProtected, "one undo removes the regeneration and keeps the manual fix");
  assert.equal(rotationKey(afterRegenerationUndo, 0.75).value, 0.45);
  pass("a single undo removed only the regeneration and preserved the manual correction");


  const state = await page.evaluate(async () => {
    const mod = await import("/tests/bridge.browser.ts");
    return mod.getState();
  });
  assert.equal(state.revision, 14);
  assert.deepEqual(pageErrors, []);
  pass("the browser session ended at revision 14 with no page errors");
} finally {
  if (browser) await browser.close().catch(() => {});
  if (bridge) await bridge.stop().catch(() => {});
  if (vite) await vite.close().catch(() => {});
}
console.log(`authoring lock bridge: ${results.length} checks passed`);
