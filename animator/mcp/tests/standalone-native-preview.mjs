// Native preview receipts for the standalone MCP tool.
//
// The real sidecar has its own Cargo tests; these tests pin the Node contract:
// strict arguments, one trusted binary and asset root, containment, bounded
// output, explicit unavailable/backend failures and an immutable private store.
// A stub sidecar stands in so the tests need no GPU and can record the exact
// request the Node owner sent.
//
// Run with: node --test animator/mcp/tests/standalone-native-preview.mjs

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { after, before, test } from "node:test";
import { spawnSync } from "node:child_process";

import { composeNativePreview, NATIVE_PREVIEW_TOOL, parseNativePreviewArgs } from "../native-preview.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const fixture = await readFile(
  join(repoRoot, "animator/editor/demo/orbit.json"),
  "utf8",
);

/** CRC-32 for one PNG chunk. */
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** One opaque white RGBA PNG of the requested size. */
function png(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const row = Buffer.alloc(1 + width * 4, 0xff);
  row[0] = 0;
  const rows = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const { deflateSync } = require("node:zlib");
function crc32(bytes){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let i=0;i<8;i+=1)crc=(crc>>>1)^(0xedb88320&-(crc&1));}return (crc^0xffffffff)>>>0;}
function chunk(type,data){const n=Buffer.alloc(4);n.writeUInt32BE(data.length);const body=Buffer.concat([Buffer.from(type,"ascii"),data]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(body));return Buffer.concat([n,body,c]);}
function png(w,h){const hd=Buffer.alloc(13);hd.writeUInt32BE(w,0);hd.writeUInt32BE(h,4);hd[8]=8;hd[9]=6;const row=Buffer.alloc(1+w*4,0xff);row[0]=0;const rows=Buffer.concat(Array.from({length:h},()=>row));return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk("IHDR",hd),chunk("IDAT",deflateSync(rows)),chunk("IEND",Buffer.alloc(0))]);}
let raw = "";
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  const request = JSON.parse(raw);
  if (process.env.STUB_CAPTURE) fs.writeFileSync(process.env.STUB_CAPTURE, raw);
  const mode = process.env.STUB_MODE || "ok";
  if (mode === "fail") {
    process.stdout.write(JSON.stringify({ ok: false, error: { code: "native_preview_unavailable", message: "no adapter (stub)" } }));
    process.exit(1);
  }
  if (mode === "garbage") {
    process.stdout.write("not a png");
    process.exit(0);
  }
  if (mode === "hang") {
    setTimeout(() => {}, 60_000);
    return;
  }
  const rows = Math.ceil(request.times_s.length / request.columns);
  if (mode === "wrongsize") {
    process.stdout.write(png(request.columns * request.cell_width + 1, rows * request.cell_height));
    return;
  }
  process.stdout.write(png(request.columns * request.cell_width, rows * request.cell_height));
});
`;

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text).error;
};

let root;
let stub;
let capture;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "animator-native-preview-"));
  stub = join(root, "stub-sidecar.cjs");
  capture = join(root, "request.json");
  await writeFile(stub, STUB);
  await chmod(stub, 0o755);
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

function env(extra = {}) {
  return {
    ...process.env,
    AVENGINE_ANIMATOR_NATIVE_PREVIEW: stub,
    AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: join(repoRoot, "examples"),
    STUB_CAPTURE: capture,
    ...extra,
  };
}

async function open(privateTools) {
  const tools = composeNativePreview(privateTools, { env: env() });
  envelopeOf(await tools.call("animator_open", { content: fixture }));
  return tools;
}

test("a preview renders the current unsaved revision and never writes it", async () => {
  const privateTools = await createStandalone();
  const tools = await open(privateTools);
  const edit = envelopeOf(
    await tools.call("animator_apply", {
      base_revision: 0,
      command: {
        type: "set_keyframe",
        clip: "wave",
        node: "head",
        channel: "rotation",
        time_s: 0.5,
        value: 0.1,
        interpolation: { mode: "linear" },
      },
    }),
  );
  assert.equal(edit.revision, 1);
  const before = envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));

  const result = await tools.call(NATIVE_PREVIEW_TOOL, {
    project: "orbit",
    clip: "wave",
    times_s: [0, 0.5],
    cell_width: 128,
    cell_height: 96,
    columns: 2,
  });
  const envelope = envelopeOf(result);
  assert.equal(envelope.revision, 1);
  assert.deepEqual(envelope.times_s, [0, 0.5]);
  assert.equal(result.content[1].type, "image");
  assert.equal(result.content[1].mimeType, "image/png");
  const bytes = Buffer.from(result.content[1].data, "base64");
  assert.equal(bytes.readUInt32BE(16), 256);
  assert.equal(bytes.readUInt32BE(20), 96);

  const sent = JSON.parse(await readFile(capture, "utf8"));
  assert.deepEqual(JSON.parse(sent.document), before.document);
  assert.equal(sent.project_root, join(repoRoot, "examples/orbit"));
  assert.equal(sent.clip, "wave");

  const after = envelopeOf(await tools.call("animator_inspect", { mode: "snapshot" }));
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.document, before.document);
  await tools.close();
});

test("framed samples convert at 24 fps and default to four columns", async () => {
  const tools = await open(await createStandalone());
  const result = await tools.call(NATIVE_PREVIEW_TOOL, {
    project: "orbit",
    frames: [0, 12, 24],
    cell_width: 64,
    cell_height: 64,
  });
  const envelope = envelopeOf(result);
  assert.deepEqual(envelope.times_s, [0, 0.5, 1]);
  const sent = JSON.parse(await readFile(capture, "utf8"));
  assert.equal(sent.columns, 3);
  assert.equal(sent.cell_width, 64);
});

test("bad arguments are refused before the sidecar starts", async () => {
  const tools = await open(await createStandalone());
  await rm(capture, { force: true });
  const cases = [
    [{ times_s: [0] }, "invalid_argument", "project"],
    [{ project: "/etc", times_s: [0] }, "invalid_argument", "relative"],
    [{ project: "..", times_s: [0] }, "unsafe_asset", "inside"],
    [{ project: "orbit", times_s: [0], frames: [0] }, "invalid_argument", "not both"],
    [{ project: "orbit", times_s: [] }, "invalid_argument", "1 to 12"],
    [{ project: "orbit", times_s: Array(13).fill(0) }, "invalid_argument", "1 to 12"],
    [{ project: "orbit", times_s: [0], cell_width: 63 }, "invalid_argument", "cell_width"],
    [{ project: "orbit", times_s: [0], cell_height: 513 }, "invalid_argument", "cell_height"],
    [{ project: "orbit", times_s: [0], columns: 7 }, "invalid_argument", "columns"],
    [{ project: "orbit", times_s: [0], overlays: ["bones"] }, "invalid_argument", "overlays"],
    [{ project: "orbit", times_s: [0], bones: true }, "invalid_argument", "bones"],
    [{ project: "orbit", times_s: [0], node: "head" }, "invalid_argument", "node"],
    [{ project: "orbit", times_s: [Number.NaN] }, "invalid_argument", "finite"],
  ];
  for (const [args, code, message] of cases) {
    const error = failureOf(await tools.call(NATIVE_PREVIEW_TOOL, args));
    assert.equal(error.code, code, JSON.stringify(args));
    assert.match(error.message, new RegExp(message), JSON.stringify(args));
  }
  await assert.rejects(readFile(capture), "the sidecar must not start for bad arguments");
});

test("a symlinked project cannot leave the allowed root", async () => {
  const tools = await open(await createStandalone());
  const link = join(repoRoot, "examples", "native-preview-escape-link");
  await symlink(tmpdir(), link);
  try {
    const error = failureOf(await tools.call(NATIVE_PREVIEW_TOOL, { project: "native-preview-escape-link", times_s: [0] }));
    assert.equal(error.code, "unsafe_asset");
    assert.match(error.message, /outside/);
  } finally {
    await rm(link, { force: true });
  }
});

test("a missing sidecar or root is an explicit unavailable error", async () => {
  const tools = composeNativePreview(await createStandalone(), { env: env({ AVENGINE_ANIMATOR_NATIVE_PREVIEW: "" }) });
  envelopeOf(await tools.call("animator_open", { content: fixture }));
  let error = failureOf(await tools.call(NATIVE_PREVIEW_TOOL, { project: "orbit", times_s: [0] }));
  assert.equal(error.code, "native_preview_unavailable");
  assert.match(error.message, /AVENGINE_ANIMATOR_NATIVE_PREVIEW/);

  const noRoot = composeNativePreview(await createStandalone(), {
    env: env({ AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: "" }),
  });
  envelopeOf(await noRoot.call("animator_open", { content: fixture }));
  error = failureOf(await noRoot.call(NATIVE_PREVIEW_TOOL, { project: "orbit", times_s: [0] }));
  assert.equal(error.code, "native_preview_unavailable");
  assert.match(error.message, /ROOT/);
});

test("a missing adapter and a broken response stay explicit", async () => {
  const backing = composeNativePreview(await createStandalone(), { env: env({ STUB_MODE: "fail" }) });
  envelopeOf(await backing.call("animator_open", { content: fixture }));
  let error = failureOf(await backing.call(NATIVE_PREVIEW_TOOL, { project: "orbit", times_s: [0] }));
  assert.equal(error.code, "native_preview_unavailable");
  assert.match(error.message, /no adapter/);

  const broken = composeNativePreview(await createStandalone(), { env: env({ STUB_MODE: "garbage" }) });
  envelopeOf(await broken.call("animator_open", { content: fixture }));
  error = failureOf(await broken.call(NATIVE_PREVIEW_TOOL, { project: "orbit", times_s: [0] }));
  assert.equal(error.code, "native_preview_failed");
  assert.match(error.message, /no PNG/);

  const wrong = composeNativePreview(await createStandalone(), { env: env({ STUB_MODE: "wrongsize" }) });
  envelopeOf(await wrong.call("animator_open", { content: fixture }));
  error = failureOf(await wrong.call(NATIVE_PREVIEW_TOOL, { project: "orbit", times_s: [0], cell_width: 64, cell_height: 64 }));
  assert.equal(error.code, "native_preview_failed");
  assert.match(error.message, /expected 64x64/);
});

test("the render timeout is bounded and explicit", async () => {
  const tools = composeNativePreview(await createStandalone(), {
    env: env({ STUB_MODE: "hang", AVENGINE_ANIMATOR_NATIVE_PREVIEW_TIMEOUT_MS: "50" }),
  });
  envelopeOf(await tools.call("animator_open", { content: fixture }));
  const error = failureOf(await tools.call(NATIVE_PREVIEW_TOOL, { project: "orbit", times_s: [0] }));
  assert.equal(error.code, "native_preview_failed");
  assert.match(error.message, /exceeded 50 ms/);
});

test("the real stdio server advertises and dispatches the native tool", () => {
  const request = (id, method, params) =>
    JSON.stringify(params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params });
  const input = [
    request(1, "initialize", { protocolVersion: "2025-06-18" }),
    request(2, "tools/list"),
    request(3, "tools/call", { name: "animator_open", arguments: { content: fixture } }),
    request(4, "tools/call", {
      name: NATIVE_PREVIEW_TOOL,
      arguments: { project: "orbit", times_s: [0], cell_width: 64, cell_height: 64 },
    }),
  ].join("\n") + "\n";
  const result = spawnSync(process.execPath, [join(repoRoot, "animator/mcp/server.mjs")], {
    input,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, AVENGINE_ANIMATOR_MCP_BRIDGE: "", ...env() },
  });
  assert.equal(result.status, 0, result.stderr);
  const messages = result.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const names = messages[1].result.tools.map((tool) => tool.name);
  assert.ok(names.includes(NATIVE_PREVIEW_TOOL));
  assert.ok(!names.includes("animator_preview"), "standalone hides the browser preview");
  assert.equal(messages[3].result.isError, false, messages[3].result.content[0].text);
  assert.equal(messages[3].result.content[1].type, "image");
});

test("the parser mirrors the preview bounds", () => {
  assert.equal(parseNativePreviewArgs({}).ok, false);
  assert.deepEqual(parseNativePreviewArgs({ project: "a", frames: [24] }).request.times_s, [1]);
  assert.equal(parseNativePreviewArgs({ project: "a", times_s: [0], columns: 0 }).ok, false);
});
