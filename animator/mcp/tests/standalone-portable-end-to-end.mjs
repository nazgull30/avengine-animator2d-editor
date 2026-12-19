// Independent end-to-end regression for one extracted portable package.
//
//   node --test animator/mcp/tests/standalone-portable-end-to-end.mjs
//
// A user unpacks one portable folder and talks to the MCP server it carries.
// This suite takes exactly that path: it packs a checkout through the real
// packer, extracts the archive below a directory whose name has spaces, and
// starts the extracted `animator/mcp/server.mjs` as separate stdio processes.
// No editor, no browser, no Playwright, no dev server and no bridge peer is
// involved; the only renderer is the prebuilt native preview sidecar.
//
// Coverage in one continuous workflow:
//
//   1. the archive carries the launcher, the MCP modules, the WebAssembly
//      package and the manifest, and it names the dependencies it does not
//      ship — the native preview binary is host-provided;
//   2. one process opens a real project, binds an image asset from the project
//      folder, animates one clip, diagnoses the motion and renders frames
//      through the native sidecar, then saves atomically;
//   3. a second process in a fresh server starts from the saved bytes and sees
//      the asset, the keyframes and the same render, so persistence is a file
//      contract rather than shared memory;
//   4. two live processes that opened the same file cannot overwrite each
//      other: the second save answers `external_edit`, the file stays as the
//      first writer left it, and a stale `base_revision` answers
//      `revision_conflict` instead of writing.
//
// The suite reports packaging gaps as diagnostics rather than failures: the
// portable folder ships no browser bundle in a checkout without a built editor
// output, and no native sidecar binary, so the fixture checkout supplies a
// stand-in bundle and the render step is skipped when nothing was built. Those
// are stated in the test output and left for the final verification pass.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { resolveSidecar } from "../native-preview-discovery.mjs";
import {
  LAUNCHER_FILES,
  MCP_FILES,
  WASM_FILES,
  PORTABLE_FOLDER,
  buildPortableArchive,
} from "../../../scripts/portable-layout.mjs";
import { readZip } from "../../../scripts/portable-zip.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../../..");
const TMP_ROOT = process.env.TMPDIR || tmpdir();
const CLIP = "wave";
const SKIN = "orbit";

/** Example packs that ship upstream terms, as the notices link to them. */
const LICENSED_PACKS = ["mix-and-match", "owl", "raptor", "spineboy", "stretchyman", "tank", "vine"];

/** Glue, module and package marker every lazy browser GPU package carries. */
const GPU_JS = "export default async () => {};\n";
const GPU_WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const GPU_MARKER = '{ "type": "module" }\n';

const sha256Bytes = (bytes) => createHash("sha256").update(bytes).digest("hex");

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

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** One solid RGBA PNG the asset tool can bind and the sidecar can render. */
function solidPng(width, height, [r, g, b, a]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x += 1) {
      row[1 + x * 4] = r;
      row[2 + x * 4] = g;
      row[3 + x * 4] = b;
      row[4 + x * 4] = a;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function gpuManifest() {
  return `${JSON.stringify(
    {
      format: 1,
      entry: "avengine_animator_wasm_render.js",
      wasm: "avengine_animator_wasm_render_bg.wasm",
      files: [
        { name: "avengine_animator_wasm_render.js", bytes: Buffer.byteLength(GPU_JS), sha256: sha256Bytes(GPU_JS) },
        { name: "avengine_animator_wasm_render_bg.wasm", bytes: GPU_WASM.length, sha256: sha256Bytes(GPU_WASM) },
        { name: "package.json", bytes: Buffer.byteLength(GPU_MARKER), sha256: sha256Bytes(GPU_MARKER) },
      ],
    },
    null,
    2,
  )}\n`;
}

async function writeGpuPackage(root, served, sourceRel) {
  const write = async (relativePath, data) => {
    const absPath = join(root, relativePath);
    await mkdir(dirname(absPath), { recursive: true });
    await writeFile(absPath, data);
  };
  for (const [name, data] of [
    ["avengine_animator_wasm_render.js", GPU_JS],
    ["avengine_animator_wasm_render_bg.wasm", GPU_WASM],
    ["package.json", GPU_MARKER],
  ]) {
    await write(`${sourceRel}/${name}`, data);
    await write(`animator/editor/dist/${served}/${name}`, data);
  }
  await write(`animator/editor/dist/${served}/manifest.json`, gpuManifest());
}

/**
 * A checkout the packer accepts, built from the real launcher, MCP and
 * WebAssembly files plus a stand-in editor bundle. The editor bundle is the one
 * input a checkout without a built `animator/editor/dist` cannot supply; the
 * portable MCP server never reads it, so the stand-in keeps the packaged
 * runtime honest while the suite reports the missing build output as a gap.
 */
async function makeCheckout(root) {
  for (const relativeDir of ["animator/launcher", "animator/mcp", "animator/crates/wasm/pkg", "animator/editor/dist/assets"]) {
    await mkdir(join(root, relativeDir), { recursive: true });
  }
  for (const name of LAUNCHER_FILES) {
    await cp(join(REPO_ROOT, "animator/launcher", name), join(root, "animator/launcher", name));
  }
  for (const name of MCP_FILES) {
    await cp(join(REPO_ROOT, "animator/mcp", name), join(root, "animator/mcp", name));
  }
  for (const name of WASM_FILES) {
    await cp(join(REPO_ROOT, "animator/crates/wasm/pkg", name), join(root, "animator/crates/wasm/pkg", name));
  }
  await cp(join(REPO_ROOT, "THIRD_PARTY_NOTICES.md"), join(root, "THIRD_PARTY_NOTICES.md"));
  for (const pack of LICENSED_PACKS) {
    await mkdir(join(root, "examples", pack), { recursive: true });
    await cp(join(REPO_ROOT, "examples", pack, "license.txt"), join(root, "examples", pack, "license.txt"));
  }
  await cp(join(REPO_ROOT, "package.json"), join(root, "package.json"));
  await mkdir(join(root, "examples/orbit"), { recursive: true });
  await writeFile(join(root, "examples/orbit/animator.ron"), "(fixture)\n");
  await writeFile(join(root, "animator/editor/dist/index.html"), "<!doctype html><title>animator</title>");
  await writeFile(join(root, "animator/editor/dist/assets/index-abc123.js"), "console.log('bundle');\n");
  await writeFile(join(root, "animator/editor/dist/.animator-external-inputs.json"), "[]\n");
  await cp(
    join(REPO_ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
    join(root, "animator/editor/dist/assets/avengine_animator_wasm_bg-fixture.wasm"),
  );
  await writeGpuPackage(root, "webgpu", "animator/crates/wasm-render/pkg");
  await writeGpuPackage(root, "webgl2", "animator/crates/wasm-render/pkg-webgl");
}

/** Extract one archive entry by entry; the zip has no directory entries. */
async function extract(buffer, destination) {
  for (const entry of readZip(buffer)) {
    const target = join(destination, ...entry.name.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, entry.data);
  }
}

/**
 * Start one packaged stdio server and keep it alive for several calls.
 *
 * Every request and reply here is the newline-delimited JSON-RPC envelope an
 * MCP client receives, so two of these processes are genuine independent
 * sessions over the same files.
 */
async function startPackage(serverPath, env) {
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map();
  const stderr = [];
  let buffer = "";
  let nextId = 1;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let cut = buffer.indexOf("\n");
    while (cut >= 0) {
      const line = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      if (line) {
        const message = JSON.parse(line);
        const settle = pending.get(message.id);
        if (settle) {
          pending.delete(message.id);
          settle(message);
        }
      }
      cut = buffer.indexOf("\n");
    }
  });
  const exited = new Promise((resolveExit) => child.on("exit", resolveExit));
  const send = (method, params) =>
    new Promise((resolveReply, rejectReply) => {
      const id = nextId++;
      pending.set(id, resolveReply);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      setTimeout(() => {
        if (pending.delete(id)) rejectReply(new Error(`no reply to ${method}: ${stderr.join("")}`));
      }, 60_000).unref();
    });

  const initialized = await send("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "portable-end-to-end", version: "1" },
  });
  assert.equal(initialized.result?.serverInfo?.name, "avengine-animator-mcp", stderr.join(""));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  async function callRaw(name, args) {
    const reply = await send("tools/call", { name, arguments: args });
    const result = reply.result;
    const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
    return { isError: result.isError === true, text, result };
  }

  /** One tool call with its decoded JSON envelope. */
  async function call(name, args = {}) {
    const raw = await callRaw(name, args);
    const body = raw.text.length > 0 ? JSON.parse(raw.text) : null;
    return { ...raw, body };
  }

  async function close() {
    child.stdin.end();
    const code = await Promise.race([
      exited,
      new Promise((resolveTimeout) => setTimeout(() => resolveTimeout(null), 15_000).unref()),
    ]);
    if (code === null) child.kill("SIGKILL");
  }

  return { call, callRaw, close, stderr };
}

/** A successful envelope, asserted with the full text on failure. */
function okOf(call) {
  assert.equal(call.isError, false, call.text);
  assert.equal(call.body?.ok, true, call.text);
  return call.body;
}

/** A refused envelope: the tool reports `ok: false` and the call is an error. */
function failureOf(call) {
  assert.equal(call.isError, true, call.text);
  assert.equal(call.body?.ok, false, call.text);
  return call.body.error;
}

const baseEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
  delete env.AVENGINE_ANIMATOR_NATIVE_PREVIEW;
  delete env.AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT;
  return { ...env, ...extra };
};

const readProject = async (projectDir, name = "animator.ron") =>
  readFile(join(projectDir, name), "utf8");

describe("extracted portable package end to end", () => {
  let workspace;
  let portableRoot;
  let serverPath;
  let projectDir;
  let probeBytes;
  let sidecar;
  let checkout;
  let warnings;

  before(async () => {
    workspace = await mkdtemp(join(TMP_ROOT, "animator-portable-e2e-"));
    checkout = await mkdtemp(join(TMP_ROOT, "animator-portable-checkout-"));
    await makeCheckout(checkout);
    const built = await buildPortableArchive({ root: checkout });
    warnings = built.warnings;
    const destination = join(workspace, "unpacked folder", "portable build");
    await extract(built.buffer, destination);
    portableRoot = join(destination, PORTABLE_FOLDER);
    serverPath = join(portableRoot, "animator/mcp/server.mjs");
    projectDir = join(workspace, "handed off project");
    await cp(join(REPO_ROOT, "examples/orbit"), projectDir, { recursive: true });
    await mkdir(join(projectDir, "media"), { recursive: true });
    probeBytes = solidPng(6, 6, [40, 150, 210, 255]);
    await writeFile(join(projectDir, "media/probe.png"), probeBytes);
    sidecar = await resolveSidecar({ roots: [REPO_ROOT] });
  });

  after(async () => {
    await rm(workspace, { recursive: true, force: true }).catch(() => {});
    await rm(checkout, { recursive: true, force: true }).catch(() => {});
  });

  test("the extracted folder carries its runtime and names the dependencies it does not ship", async (t) => {
    for (const relativePath of [
      "start.mjs",
      "package.json",
      "PORTABLE-MANIFEST.json",
      "animator/mcp/server.mjs",
      "animator/mcp/native-preview-discovery.mjs",
      "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm",
    ]) {
      await readFile(join(portableRoot, relativePath));
    }
    const manifest = JSON.parse(await readFile(join(portableRoot, "PORTABLE-MANIFEST.json"), "utf8"));
    const shipped = new Set(manifest.files.map((file) => file.path));
    for (const relativePath of ["animator/mcp/server.mjs", "animator/crates/wasm/pkg/avengine_animator_wasm.js"]) {
      assert.ok(shipped.has(relativePath), `${relativePath} is missing from the manifest`);
    }
    assert.deepEqual(
      JSON.parse(await readFile(join(portableRoot, "package.json"), "utf8")).engines,
      { node: ">=22.12" },
    );

    // The MCP server declares no third-party dependency, so an extracted folder
    // needs no install step; the packer says so instead of shipping an empty
    // node_modules tree.
    const declared = warnings.filter((warning) => warning.includes("animator/mcp"));
    t.diagnostic(`packer dependency report: ${declared.join("; ") || "none"}`);
    try {
      await readFile(join(REPO_ROOT, "animator/editor/dist/index.html"));
    } catch {
      t.diagnostic(
        "packaged editor bundle is a stand-in: this checkout has no built animator/editor/dist, and the packaged MCP runtime never reads it",
      );
    }
    await assert.rejects(readFile(join(portableRoot, "animator/mcp/package.json")));

    // The native preview is the one runtime the folder cannot carry: it is a
    // platform binary, so the host has to name it. Without that override the
    // package reports the exact search it did and refuses to render.
    const discovery = join(portableRoot, "animator/mcp/native-preview-discovery.mjs");
    const unconfigured = spawnSync(process.execPath, [discovery], { env: baseEnv(), encoding: "utf8" });
    const missing = JSON.parse(unconfigured.stdout);
    assert.equal(unconfigured.status, 1, unconfigured.stderr);
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "native_preview_unavailable");
    t.diagnostic(`native preview without a host override: ${missing.error.code}`);
    if (!sidecar.ok) {
      t.diagnostic(`native preview sidecar not built, render checks are skipped: ${sidecar.message}`);
      return;
    }
    const configured = spawnSync(process.execPath, [discovery], {
      env: baseEnv({ AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar.binary }),
      encoding: "utf8",
    });
    assert.equal(configured.status, 0, configured.stderr);
    const found = JSON.parse(configured.stdout);
    assert.equal(found.ok, true);
    assert.equal(found.sidecar.source, "override");
    assert.equal(found.capabilities.protocol, 1);
    t.diagnostic(`native preview supplied by the host: ${sidecar.binary}`);
  });

  test("one packaged session opens, edits an asset, animates, diagnoses, renders and saves", async (t) => {
    const env = baseEnv({
      AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir,
      ...(sidecar.ok
        ? {
            AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar.binary,
            AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: projectDir,
          }
        : {}),
    });
    const session = await startPackage(serverPath, env);
    try {
      const opened = okOf(await session.call("animator_project", { operation: "open", path: "animator.ron" }));
      assert.equal(opened.revision, 0);
      assert.equal(opened.format, "ron");
      const originalSha = opened.sha256;

      const bound = okOf(
        await session.call("animator_assets", {
          action: "bind",
          base_revision: 0,
          asset: "probe",
          path: "media/probe.png",
        }),
      );
      assert.equal(bound.revision, 1);
      const listed = okOf(await session.call("animator_assets", { action: "list", include_sha256: true }));
      const probe = listed.assets.find((asset) => asset.asset === "probe");
      assert.ok(probe, "the bound probe asset is listed");
      assert.equal(probe.path, "media/probe.png");
      assert.equal(probe.bound, true);
      assert.equal(probe.sha256, sha256Bytes(probeBytes));

      const animated = okOf(
        await session.call("animator_apply", {
          base_revision: 1,
          command: {
            type: "set_keyframe",
            clip: CLIP,
            node: "head",
            channel: "rotation",
            time_s: 0.75,
            value: 0.4,
            interpolation: { mode: "linear" },
          },
        }),
      );
      assert.equal(animated.revision, 2);

      const keys = okOf(
        await session.call("animator_inspect", {
          mode: "clip_keys",
          clip: CLIP,
          node: "head",
          channels: ["rotation"],
          limit: 64,
        }),
      );
      const authored = keys.keys.find((key) => key.time_s === 0.75);
      assert.ok(authored, "the authored key is readable in the same session");
      assert.equal(authored.value, 0.4);
      assert.equal(authored.interpolation.mode, "linear");

      const diagnosis = okOf(
        await session.call("animator_analyze", {
          clip: CLIP,
          skin: SKIN,
          sample_count: 16,
          target: "motion",
          mode: "report",
        }),
      );
      assert.ok(Array.isArray(diagnosis.report.checks) && diagnosis.report.checks.length > 0);

      if (sidecar.ok) {
        const rendered = await session.callRaw("animator_native_preview", {
          project: ".",
          clip: CLIP,
          times_s: [0, 0.75],
          cell_width: 128,
          cell_height: 128,
          columns: 2,
        });
        assert.notEqual(rendered.result.isError, true, rendered.text);
        const image = rendered.result.content.find((part) => part.type === "image");
        assert.ok(image, "native preview returns a PNG block");
        assert.deepEqual(
          [...Buffer.from(image.data, "base64").subarray(0, 8)],
          [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        );
      } else {
        t.diagnostic("render skipped: no native preview sidecar in this checkout");
      }

      const saved = okOf(await session.call("animator_project", { operation: "save", base_revision: 2 }));
      assert.equal(saved.ok, true, JSON.stringify(saved));
      const text = await readProject(projectDir);
      assert.match(text, /media\/probe\.png/);
      assert.match(text, /0\.75/);
      assert.notEqual(sha256Bytes(Buffer.from(text, "utf8")), originalSha);
    } finally {
      await session.close();
    }
  });

  test("a fresh packaged process reopens the saved project from its bytes", async (t) => {
    const env = baseEnv({
      AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir,
      ...(sidecar.ok
        ? {
            AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar.binary,
            AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: projectDir,
          }
        : {}),
    });
    const savedBytes = await readFile(join(projectDir, "animator.ron"));
    const session = await startPackage(serverPath, env);
    try {
      const opened = okOf(await session.call("animator_project", { operation: "open", path: "animator.ron" }));
      assert.equal(opened.revision, 0, "a fresh process starts at revision zero");
      assert.equal(opened.sha256, sha256Bytes(savedBytes));

      const context = okOf(await session.call("animator_project", { operation: "context" }));
      assert.equal(context.loaded, true);
      assert.equal(context.dirty, false);
      assert.equal(context.changed_on_disk, false);
      assert.equal(context.path, "animator.ron");

      const keys = okOf(
        await session.call("animator_inspect", {
          mode: "clip_keys",
          clip: CLIP,
          node: "head",
          channels: ["rotation"],
          limit: 64,
        }),
      );
      const persisted = keys.keys.find((key) => key.time_s === 0.75);
      assert.ok(persisted, "the authored key survived the process boundary");
      assert.equal(persisted.value, 0.4);
      assert.equal(persisted.interpolation.mode, "linear");

      const listed = okOf(await session.call("animator_assets", { action: "list", include_sha256: true }));
      const probe = listed.assets.find((asset) => asset.asset === "probe");
      assert.ok(probe, "the bound asset survived the process boundary");
      assert.equal(probe.sha256, sha256Bytes(probeBytes));
      assert.equal(probe.bound, true);

      if (sidecar.ok) {
        const rendered = await session.callRaw("animator_native_preview", {
          project: ".",
          clip: CLIP,
          times_s: [0.75],
          cell_width: 128,
          cell_height: 128,
          columns: 1,
        });
        assert.notEqual(rendered.result.isError, true, rendered.text);
        assert.ok(rendered.result.content.some((part) => part.type === "image"));
      } else {
        t.diagnostic("render skipped: no native preview sidecar in this checkout");
      }
    } finally {
      await session.close();
    }
  });

  test("two live packaged sessions cannot overwrite each other", async () => {
    const env = baseEnv({ AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir });
    const first = await startPackage(serverPath, env);
    const second = await startPackage(serverPath, env);
    try {
      const [firstOpen, secondOpen] = await Promise.all([
        first.call("animator_project", { operation: "open", path: "animator.ron" }),
        second.call("animator_project", { operation: "open", path: "animator.ron" }),
      ]);
      assert.equal(okOf(firstOpen).sha256, okOf(secondOpen).sha256, "both sessions start from the same bytes");

      okOf(
        await first.call("animator_apply", {
          base_revision: 0,
          command: {
            type: "set_keyframe",
            clip: CLIP,
            node: "pelvis",
            channel: "rotation",
            time_s: 0.3,
            value: 0.2,
            interpolation: { mode: "linear" },
          },
        }),
      );
      okOf(await first.call("animator_project", { operation: "save", base_revision: 1 }));
      const afterFirst = await readFile(join(projectDir, "animator.ron"));

      const stale = failureOf(await second.call("animator_project", { operation: "save", base_revision: 0 }));
      assert.equal(stale.code, "external_edit");
      assert.deepEqual(await readFile(join(projectDir, "animator.ron")), afterFirst, "the first writer's bytes stay");

      const context = okOf(await second.call("animator_project", { operation: "context" }));
      assert.equal(context.changed_on_disk, true);

      const reopened = okOf(await second.call("animator_project", { operation: "open", path: "animator.ron" }));
      assert.equal(reopened.sha256, sha256Bytes(afterFirst));

      okOf(
        await second.call("animator_apply", {
          base_revision: 0,
          command: {
            type: "set_keyframe",
            clip: CLIP,
            node: "chest",
            channel: "rotation",
            time_s: 0.35,
            value: 0.15,
            interpolation: { mode: "linear" },
          },
        }),
      );
      const conflict = failureOf(await second.call("animator_project", { operation: "save", base_revision: 0 }));
      assert.equal(conflict.code, "revision_conflict");
      assert.equal(conflict.expected, 1);
      assert.equal(conflict.actual, 0);
      okOf(await second.call("animator_project", { operation: "save", base_revision: 1 }));
    } finally {
      await first.close();
      await second.close();
    }

    const verifier = await startPackage(serverPath, env);
    try {
      okOf(await verifier.call("animator_project", { operation: "open", path: "animator.ron" }));
      for (const [node, time] of [
        ["pelvis", 0.3],
        ["chest", 0.35],
      ]) {
        const keys = okOf(
          await verifier.call("animator_inspect", {
            mode: "clip_keys",
            clip: CLIP,
            node,
            channels: ["rotation"],
            limit: 64,
          }),
        );
        assert.ok(
          keys.keys.some((key) => key.time_s === time),
          `${node} key at ${time}s persisted through two writers`,
        );
      }
      const listed = okOf(await verifier.call("animator_assets", { action: "list" }));
      assert.ok(listed.assets.some((asset) => asset.asset === "probe" && asset.bound === true));
    } finally {
      await verifier.close();
    }
  });
});
