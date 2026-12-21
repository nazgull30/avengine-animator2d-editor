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
//   5. the extracted package also exports single and multiple character live
//      Review Player reports through `animator_export_html` with no developer
//      overrides: the archive's own WebGL2 runtime bytes are embedded, the text
//      result stays compact, and both reports load offline in Chromium when
//      Playwright and a built renderer package are available.
//
// By default the suite reports packaging gaps as diagnostics rather than
// failures: the fixture checkout supplies a stand-in bundle and the render step
// is skipped when no sidecar was built. `ANIMATOR_RELEASE_VERIFY=1` turns the
// suite into the release gate instead: it packs this real checkout, refuses a
// missing built editor bundle, renderer package or native sidecar with the
// command that rebuilds it, and checks the extracted archive against the bytes
// this checkout built.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, describe, test } from "node:test";

import { SIDECAR_BIN_NAME, resolveSidecar } from "../native-preview-discovery.mjs";
import {
  LAUNCHER_FILES,
  MCP_FILES,
  REVIEW_FILES,
  WASM_FILES,
  PORTABLE_FOLDER,
  buildPortableArchive,
} from "../../../scripts/portable-layout.mjs";
import { readZip } from "../../../scripts/portable-zip.mjs";
import { parseEmbeddedDeck } from "../../review/core/safe-json.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, "../../..");
const TMP_ROOT = process.env.TMPDIR || tmpdir();
const CLIP = "wave";
const SKIN = "orbit";

/** Example packs that ship upstream terms, as the notices link to them. */
const LICENSED_PACKS = ["mix-and-match", "owl", "raptor", "spineboy", "stretchyman", "tank", "vine"];

/**
 * Release gate: pack this checkout and refuse a missing real artifact.
 *
 * The default run must work in a bare checkout, so it builds a fixture with a
 * stand-in editor bundle and reports gaps. A release run is the opposite: it
 * packs the real checkout, requires both renderer packages and the native
 * preview helper, and records no stand-in as acceptable.
 */
const RELEASE_MODE = process.env.ANIMATOR_RELEASE_VERIFY === "1";

/** Bundle file only the fixture stand-in emits, never a production build. */
const STANDIN_BUNDLE = "assets/index-abc123.js";
/** Index document the fixture stand-in emits, never a production build. */
const STANDIN_INDEX = "<!doctype html><title>animator</title>";

/** Glue, module and package marker every lazy browser GPU package carries. */
const GPU_JS = "export default async () => {};\n";
const GPU_WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const GPU_MARKER = '{ "type": "module" }\n';

const sha256Bytes = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Whether a file can be read, without throwing. */
async function present(absPath) {
  try {
    await readFile(absPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Refuse a release verification run that lacks the real artifacts.
 *
 * Every problem is collected with the build command that fixes it, so a release
 * gate reports the whole gap instead of the first missing file. The extracted
 * archive is checked against these same bytes in its own test.
 */
async function assertReleaseArtifacts(sidecar) {
  const dist = join(REPO_ROOT, "animator/editor/dist");
  const problems = [];
  for (const [buildScript, served] of [
    ["animator/crates/wasm-render/build.sh", "webgpu"],
    ["animator/crates/wasm-render/build-webgl.sh", "webgl2"],
  ]) {
    for (const name of ["manifest.json", "avengine_animator_wasm_render.js", "avengine_animator_wasm_render_bg.wasm", "package.json"]) {
      if (!(await present(join(dist, served, name)))) {
        problems.push(`animator/editor/dist/${served}/${name} is missing; run ${buildScript} then npm --prefix animator/editor run build`);
      }
    }
  }
  let assets = [];
  try {
    assets = await readdir(join(dist, "assets"));
  } catch {
    problems.push("animator/editor/dist/assets is missing; run npm --prefix animator/editor run build");
  }
  const wasmAssets = assets.filter((name) => /^avengine_animator_wasm_bg.*\.wasm$/.test(name));
  if (wasmAssets.length !== 1) {
    problems.push(
      `animator/editor/dist carries ${wasmAssets.length} embedded WebAssembly assets, expected one; rebuild with npm --prefix animator/editor run build`,
    );
  } else {
    const builtModule = await readFile(join(dist, "assets", wasmAssets[0]));
    const trackedModule = await readFile(join(REPO_ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"));
    if (!builtModule.equals(trackedModule)) {
      problems.push(
        "the editor build embeds a different WebAssembly module than animator/crates/wasm/pkg; rebuild with npm --prefix animator/editor run build",
      );
    }
  }
  if (!(await present(join(dist, "index.html")))) {
    problems.push("animator/editor/dist/index.html is missing; run npm --prefix animator/editor run build");
  }
  if (problems.length > 0) {
    assert.fail(`ANIMATOR_RELEASE_VERIFY=1 needs real release artifacts:\n- ${problems.join("\n- ")}`);
  }
  if (!sidecar.ok) {
    assert.fail(
      "ANIMATOR_RELEASE_VERIFY=1 needs the real native preview helper: build it with " +
        "CARGO_BUILD_JOBS=2 cargo build --offline --manifest-path consumers/native-preview/Cargo.toml " +
        `or set AVENGINE_ANIMATOR_NATIVE_PREVIEW to an absolute binary path; ${sidecar.message}`,
    );
  }
}

/** Fail in release mode; report a diagnostic in a bare-checkout run. */
function requireReal(t, message) {
  if (RELEASE_MODE) assert.fail(`ANIMATOR_RELEASE_VERIFY=1: ${message}`);
  t.diagnostic(message);
  return false;
}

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

/** Copy the real built WebGL2 package from the read-only editor dist. */
async function installRealWebgl2(root) {
  const distRelative = "animator/editor/dist/webgl2";
  const sourceRelative = "animator/crates/wasm-render/pkg-webgl";
  const distFiles = [
    "manifest.json",
    "avengine_animator_wasm_render.js",
    "avengine_animator_wasm_render_bg.wasm",
    "package.json",
  ];
  const runtimeFiles = ["avengine_animator_wasm_render.js", "avengine_animator_wasm_render_bg.wasm"];
  for (const name of distFiles) {
    if (!(await present(join(REPO_ROOT, distRelative, name)))) return false;
  }
  for (const name of runtimeFiles) {
    if (!(await present(join(REPO_ROOT, sourceRelative, name)))) return false;
  }
  const copy = async (relative, names) => {
    const directory = join(root, relative);
    await mkdir(directory, { recursive: true });
    for (const name of names) {
      await cp(join(REPO_ROOT, relative, name), join(directory, name));
    }
  };
  await copy(distRelative, distFiles);
  await copy(sourceRelative, runtimeFiles);
  return true;
}

/**
 * A checkout the packer accepts, built from the real launcher, MCP, Review
 * Player and WebAssembly files plus a stand-in editor bundle. The editor bundle
 * is the one input a checkout without a built `animator/editor/dist` cannot
 * supply; the portable MCP server never reads it, so the stand-in keeps the
 * packaged runtime honest while the suite reports the missing build output as
 * a gap. A real built WebGL2 package is copied read-only from the editor dist
 * whenever it exists so the Review Player export is exercised with production
 * runtime bytes; otherwise the suite records the missing package as a gap too.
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
  for (const name of REVIEW_FILES) {
    const target = join(root, "animator/review", name);
    await mkdir(dirname(target), { recursive: true });
    await cp(join(REPO_ROOT, "animator/review", name), target);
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
  const realWebgl2 = await installRealWebgl2(root);
  if (!realWebgl2) {
    await writeGpuPackage(root, "webgl2", "animator/crates/wasm-render/pkg-webgl");
  }
  return { realWebgl2 };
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
  delete env.AVENGINE_ANIMATOR_REVIEW_WEBGL2_PACKAGE;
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
  let archive;
  let warnings;
  let exportReady = false;

  before(async () => {
    workspace = await mkdtemp(join(TMP_ROOT, "animator-portable-e2e-"));
    sidecar = await resolveSidecar({ roots: [REPO_ROOT] });
    if (RELEASE_MODE) {
      await assertReleaseArtifacts(sidecar);
      checkout = null;
      exportReady = true;
    } else {
      checkout = await mkdtemp(join(TMP_ROOT, "animator-portable-checkout-"));
      const fixture = await makeCheckout(checkout);
      exportReady = fixture.realWebgl2;
    }
    archive = await buildPortableArchive({ root: RELEASE_MODE ? REPO_ROOT : checkout });
    warnings = archive.warnings;
    const destination = join(workspace, "unpacked folder", "portable build");
    await extract(archive.buffer, destination);
    portableRoot = join(destination, PORTABLE_FOLDER);
    serverPath = join(portableRoot, "animator/mcp/server.mjs");
    projectDir = join(workspace, "handed off project");
    await cp(join(REPO_ROOT, "examples/orbit"), projectDir, { recursive: true });
    await cp(join(REPO_ROOT, "examples/fabric"), join(projectDir, "fabric"), { recursive: true });
    await cp(join(REPO_ROOT, "examples/ribbon"), join(projectDir, "ribbon"), { recursive: true });
    await mkdir(join(projectDir, "exports"), { recursive: true });
    await mkdir(join(projectDir, "media"), { recursive: true });
    probeBytes = solidPng(6, 6, [40, 150, 210, 255]);
    await writeFile(join(projectDir, "media/probe.png"), probeBytes);
  });

  after(async () => {
    await rm(workspace, { recursive: true, force: true }).catch(() => {});
    if (checkout !== null) await rm(checkout, { recursive: true, force: true }).catch(() => {});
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
      if (RELEASE_MODE) {
        for (const served of ["webgpu", "webgl2"]) {
          assert.ok(
            shipped.has(`animator/editor/dist/${served}/manifest.json`),
            `release archive carries the ${served} renderer package`,
          );
        }
      }
    } catch (error) {
      if (RELEASE_MODE) assert.fail(`ANIMATOR_RELEASE_VERIFY=1: no built editor bundle: ${error.message}`);
      t.diagnostic(
        "packaged editor bundle is a stand-in: this checkout has no built animator/editor/dist, and the packaged MCP runtime never reads it",
      );
    }
    await assert.rejects(readFile(join(portableRoot, "animator/mcp/package.json")));

    // The native preview is the one runtime the folder cannot carry: it is a
    // platform binary, so the host has to name it. Without that override the
    // package reports the exact search it did and refuses to render.
    const discovery = join(portableRoot, "animator/mcp/native-preview-discovery.mjs");
    const unconfigured = spawnSync(process.execPath, [discovery], {
      env: baseEnv({ PATH: "" }),
      encoding: "utf8",
    });
    const missing = JSON.parse(unconfigured.stdout);
    assert.equal(unconfigured.status, 1, unconfigured.stderr);
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "native_preview_unavailable");
    assert.match(missing.error.message, /AVENGINE_ANIMATOR_NATIVE_PREVIEW/);
    assert.match(missing.error.message, /avengine-animator-native-preview/);
    assert.ok(missing.sidecar.searched.length > 0, "the failure lists the paths it searched");
    t.diagnostic(`native preview error is actionable: ${missing.error.message}`);
    if (!sidecar.ok) {
      requireReal(t, `native preview sidecar not built, render checks are skipped: ${sidecar.message}`);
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
        requireReal(t, "render skipped: no native preview sidecar was built");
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
        requireReal(t, "render skipped: no native preview sidecar was built");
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
      // Every guarded write reports the caller's base_revision as `expected`
      // and the live project revision as `actual`, so this stale save names
      // 0 against 1 rather than the other way round.
      assert.equal(conflict.expected, 0);
      assert.equal(conflict.actual, 1);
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

  test("the documented trusted helper installation works without a dev checkout", async (t) => {
    if (!sidecar.ok) {
      requireReal(t, `native preview sidecar not built: ${sidecar.message}`);
      return;
    }
    const trustedBin = join(workspace, "trusted helper bin");
    await mkdir(trustedBin, { recursive: true });
    const helper = join(trustedBin, SIDECAR_BIN_NAME);
    await cp(sidecar.binary, helper);
    await chmod(helper, 0o755);

    const discovery = join(portableRoot, "animator/mcp/native-preview-discovery.mjs");
    const unavailable = spawnSync(process.execPath, [discovery], {
      env: baseEnv({ PATH: "" }),
      encoding: "utf8",
    });
    assert.equal(unavailable.status, 1, unavailable.stderr);
    const missing = JSON.parse(unavailable.stdout);
    assert.equal(missing.error.code, "native_preview_unavailable");
    assert.match(missing.error.message, /AVENGINE_ANIMATOR_NATIVE_PREVIEW/);
    assert.match(missing.error.message, /avengine-animator-native-preview/);
    assert.ok(missing.sidecar.searched.length > 0);
    t.diagnostic(`unavailable helper explains the fix: ${missing.error.message}`);

    // The documented install is an absolute override or the bare binary on
    // PATH. Nothing under the extracted folder's build directories exists, so
    // this proves the PATH install works without a dev checkout beside it.
    const byPath = spawnSync(process.execPath, [discovery], {
      env: baseEnv({ PATH: trustedBin }),
      encoding: "utf8",
    });
    assert.equal(byPath.status, 0, byPath.stderr);
    const found = JSON.parse(byPath.stdout);
    assert.equal(found.ok, true);
    assert.equal(found.sidecar.source, "path");
    assert.equal(basename(found.sidecar.binary), SIDECAR_BIN_NAME);
    assert.equal(found.capabilities.protocol, 1);
    assert.ok(
      !found.sidecar.searched.some((candidate) => candidate.startsWith(REPO_ROOT)),
      "discovery reads only the extracted folder and the host PATH",
    );
    t.diagnostic(`trusted helper found on PATH: ${found.sidecar.binary}`);

    const session = await startPackage(
      serverPath,
      baseEnv({
        AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: projectDir,
        PATH: trustedBin,
      }),
    );
    try {
      okOf(await session.call("animator_project", { operation: "open", path: "animator.ron" }));
      const rendered = await session.callRaw("animator_native_preview", {
        project: ".",
        clip: CLIP,
        times_s: [0.75],
        cell_width: 128,
        cell_height: 128,
        columns: 1,
      });
      assert.notEqual(rendered.result.isError, true, rendered.text);
      assert.ok(
        rendered.result.content.some((part) => part.type === "image"),
        "the PATH-installed helper renders through the packaged server",
      );
    } finally {
      await session.close();
    }
  });

  test("release verification packs the real bundle and renderer packages", { skip: !RELEASE_MODE }, async (t) => {
    const entries = readZip(archive.buffer);
    const names = entries.map((entry) => entry.name);
    const root = `${PORTABLE_FOLDER}/`;
    for (const name of names) {
      assert.ok(name.startsWith(root), `${name} escapes the single portable folder`);
      assert.ok(!name.includes("\\"), `${name} is not a forward-slash path`);
      assert.ok(!name.endsWith(".node"), `${name} is a platform binary`);
      assert.ok(!name.includes("/target/"), `${name} is build output`);
      assert.ok(!name.includes(SIDECAR_BIN_NAME), `${name} bundles a platform helper the host must supply`);
    }
    t.diagnostic(`archive is platform neutral: ${names.length} entries under ${root}`);

    const manifest = JSON.parse(await readFile(join(portableRoot, "PORTABLE-MANIFEST.json"), "utf8"));
    const shipped = new Map(manifest.files.map((file) => [file.path, file]));
    for (const [served, source] of [
      ["webgpu", "animator/crates/wasm-render/pkg"],
      ["webgl2", "animator/crates/wasm-render/pkg-webgl"],
    ]) {
      assert.ok(shipped.has(`animator/editor/dist/${served}/manifest.json`), `${served} manifest ships`);
      for (const name of ["avengine_animator_wasm_render.js", "avengine_animator_wasm_render_bg.wasm"]) {
        const shippedPath = `animator/editor/dist/${served}/${name}`;
        const shippedBytes = await readFile(join(portableRoot, shippedPath));
        const sourceBytes = await readFile(join(REPO_ROOT, source, name));
        assert.deepEqual(shippedBytes, sourceBytes, `${shippedPath} is not the package this checkout built`);
        assert.equal(shipped.get(shippedPath).sha256, sha256Bytes(shippedBytes));
      }
      t.diagnostic(`${served} matches ${source}`);
    }

    // The production bundle, not the fixture stand-in, and exactly one embedded
    // module equal to the tracked package the MCP server reads.
    assert.notEqual(await readFile(join(portableRoot, "animator/editor/dist/index.html"), "utf8"), STANDIN_INDEX);
    assert.equal(shipped.has(`animator/editor/dist/${STANDIN_BUNDLE}`), false);
    const embedded = manifest.files
      .map((file) => file.path)
      .filter((path) => /^animator\/editor\/dist\/assets\/avengine_animator_wasm_bg.*\.wasm$/.test(path));
    assert.equal(embedded.length, 1, "the bundle embeds exactly one WebAssembly asset");
    assert.deepEqual(
      await readFile(join(portableRoot, embedded[0])),
      await readFile(join(REPO_ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm")),
    );
    t.diagnostic(`release archive ships ${manifest.files.length} real build files`);
  });

  test("the extracted package exports single and multiple character live reports without overrides", { timeout: 240000 }, async (t) => {
    if (!exportReady) {
      requireReal(
        t,
        "portable Review Player export needs a built WebGL2 package in animator/editor/dist/webgl2 and animator/crates/wasm-render/pkg-webgl; export and playback checks skipped",
      );
      return;
    }
    const env = baseEnv({
      AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir,
      PATH: "",
    });
    assert.equal(env.AVENGINE_ANIMATOR_REVIEW_WEBGL2_PACKAGE, undefined);
    const forbidden = [REPO_ROOT, workspace, portableRoot, projectDir];
    const assertNoLeak = (value, label) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      for (const token of forbidden) {
        assert.ok(!text.includes(token), `${label} must not contain host path ${token}`);
      }
      assert.ok(!text.includes("runs/"), `${label} must not contain a runs path`);
    };
    const assertCompactText = (text, label) => {
      assert.ok(!/<!doctype\s+html/i.test(text), `${label} must not embed the HTML document`);
      assert.ok(!/data-payload=/.test(text), `${label} must not embed player payloads`);
      assert.ok(!/[A-Za-z0-9+/]{200,}={0,2}/.test(text), `${label} must not embed base64 data`);
    };
    const session = await startPackage(serverPath, env);
    try {
      const capabilities = await session.call("animator_export_html", { operation: "capabilities" });
      assert.equal(capabilities.isError, false, capabilities.text);
      const cap = capabilities.body;
      assert.equal(cap.runtime.available, true, JSON.stringify(cap.runtime));
      assert.equal(cap.runtime.webgl2Required, true);
      assert.deepEqual(cap.runtime.packages.map((entry) => entry.id), ["adapter", "render-webgl2"]);
      assertNoLeak(capabilities.text, "capabilities");
      assert.ok(!capabilities.text.includes("offline-wasm-proof"));
      const packagedRenderer = await readFile(
        join(portableRoot, "animator/editor/dist/webgl2/avengine_animator_wasm_render_bg.wasm"),
      );
      const packagedAdapter = await readFile(
        join(portableRoot, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
      );
      assert.equal(cap.runtime.packages[0].bytes, packagedAdapter.byteLength);
      assert.equal(cap.runtime.packages[0].sha256, sha256Bytes(packagedAdapter));
      assert.equal(cap.runtime.packages[1].bytes, packagedRenderer.byteLength);
      assert.equal(cap.runtime.packages[1].sha256, sha256Bytes(packagedRenderer));
      assert.deepEqual(
        packagedRenderer,
        await readFile(join(REPO_ROOT, "animator/editor/dist/webgl2/avengine_animator_wasm_render_bg.wasm")),
        "the portable archive carries the real built WebGL2 module",
      );

      const cases = [
        {
          label: "single character",
          output: "exports/orbit-single.html",
          title: "Orbit single",
          projects: [
            {
              path: "animator.ron",
              id: "orbit",
              name: "Orbit",
              clips: [{ id: "wave", label: "Orbit Wave", holdMs: 150, looping: true }],
            },
          ],
          expectedProjects: [["orbit", "Orbit", 1]],
          expectedClips: [["orbit", "wave", "Orbit Wave", 150, true]],
          playText: ["Orbit", "Orbit Wave"],
        },
        {
          label: "multiple characters",
          output: "exports/two-characters.html",
          title: "Fabric and Ribbon",
          projects: [
            {
              path: "fabric/animator.ron",
              id: "fabric",
              name: "Fabric",
              clips: [{ id: "breeze", label: "Fabric Breeze", holdMs: 120, looping: false }],
            },
            {
              path: "ribbon/animator.ron",
              id: "ribbon",
              name: "Ribbon",
              clips: [{ id: "travel", label: "Ribbon Travel", holdMs: 200, looping: true }],
            },
          ],
          expectedProjects: [
            ["fabric", "Fabric", 1],
            ["ribbon", "Ribbon", 1],
          ],
          expectedClips: [
            ["fabric", "breeze", "Fabric Breeze", 120, false],
            ["ribbon", "travel", "Ribbon Travel", 200, true],
          ],
          playText: ["Fabric", "Ribbon", "Fabric Breeze"],
          switchTo: { projectId: "ribbon", text: "Ribbon Travel" },
        },
      ];
      const htmlPaths = [];
      for (const fixture of cases) {
        const exported = await session.call("animator_export_html", {
          operation: "export",
          source: "projects",
          mode: "interactive",
          projects: fixture.projects,
          title: fixture.title,
          language: "en",
          background: "#f1eee6",
          capture: {
            width: 320,
            height: 240,
            fps: 5,
            camera: { scope: "clip", fit: "artwork" },
          },
          output: fixture.output,
          overwrite: true,
          wait_ms: 120000,
        });
        const body = okOf(exported);
        assert.equal(body.state, "done");
        assert.equal(body.mode, "interactive");
        assert.equal(body.format, "avengine.animator.review");
        assert.equal(body.version, 1);
        assert.equal(body.output.path, fixture.output);
        assert.equal(body.counts.projects, fixture.expectedProjects.length);
        assert.equal(body.counts.clips, fixture.expectedClips.length);
        assert.equal(body.counts.frames, 0);
        assert.deepEqual(
          body.projects.map((project) => [project.id, project.name, project.clipCount]),
          fixture.expectedProjects,
        );
        assert.deepEqual(
          body.durations.map((entry) => [entry.projectId, entry.clipId, entry.label, entry.holdMs, entry.looping]),
          fixture.expectedClips,
        );
        assert.deepEqual(body.runtime, {
          profile: "webgpu-then-webgl2",
          jsonAdapter: "committed-pkg",
          packages: ["adapter", "render-webgl2"],
          glue: "rt-glue-js",
        });
        assert.ok(body.warnings.some((warning) => warning.code === "interactive_extractable"));
        assertCompactText(exported.text, `${fixture.label} result`);
        assertNoLeak(exported.text, `${fixture.label} result`);

        const htmlPath = join(projectDir, fixture.output);
        const htmlBytes = await readFile(htmlPath);
        assert.equal(body.output.bytes, htmlBytes.byteLength);
        assert.equal(body.output.sha256, sha256Bytes(htmlBytes));
        const html = htmlBytes.toString("utf8");
        assert.ok(html.includes('id="review-deck"'));
        assert.ok(!html.includes("<!--REVIEW_"));
        assertNoLeak(html, `${fixture.label} HTML`);
        const { deck, payloads } = parseEmbeddedDeck(html);
        assert.equal(deck.mode, "interactive");
        assert.equal(deck.title, fixture.title);
        assert.deepEqual(
          deck.projects.map((project) => [project.id, project.name, project.clips.length]),
          fixture.expectedProjects,
        );
        assert.deepEqual(
          deck.projects.flatMap((project) =>
            project.clips.map((clip) => [project.id, clip.id, clip.label, clip.holdMs, clip.looping]),
          ),
          fixture.expectedClips,
        );
        for (const project of deck.projects) {
          assert.equal(project.source.kind, "mcp-project");
          assert.equal(typeof project.source.path, "string");
          assert.ok(!project.source.path.startsWith("/"));
          assert.ok(!project.source.path.includes(".."));
          assert.ok(!project.source.path.includes("runs"));
          assert.ok(payloads.has(project.document.payload));
        }
        assert.ok(!deck.payloads.some((entry) => entry.kind === "gif"));
        for (const entry of deck.payloads) {
          const bytes = payloads.get(entry.id);
          assert.ok(bytes instanceof Uint8Array, `missing embedded payload ${entry.id}`);
          assert.equal(bytes.byteLength, entry.byteLength);
          assert.equal(sha256Bytes(bytes), entry.sha256);
        }
        assert.equal(payloads.size, deck.payloads.length);
        assert.deepEqual(
          payloads.get("rt-render-webgl2-wasm"),
          new Uint8Array(packagedRenderer),
          "the embedded WebGL2 module matches the extractable package",
        );
        assert.deepEqual(payloads.get("rt-adapter-wasm"), new Uint8Array(packagedAdapter));
        assert.ok(payloads.get("rt-glue-js")?.byteLength > 0);
        htmlPaths.push({ path: htmlPath, fixture });
      }

      let chromium;
      try {
        ({ chromium } = createRequire(import.meta.url)("playwright"));
      } catch (error) {
        t.diagnostic(
          `offline Chromium playback skipped: Playwright is unavailable (${String(error.message).split("\n")[0]})`,
        );
        return;
      }
      let browser;
      try {
        browser = await chromium.launch({
          executablePath: process.env.CHROMIUM_PATH,
          args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        });
      } catch (error) {
        t.diagnostic(
          `offline Chromium playback skipped: Chromium could not start (${String(error.message).split("\n")[0]})`,
        );
        return;
      }
      try {
        for (const { path: htmlPath, fixture } of htmlPaths) {
          const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
          page.setDefaultTimeout(60000);
          const errors = [];
          const external = [];
          page.on("pageerror", (error) => errors.push(error.message));
          page.on("request", (request) => {
            if (!request.url().startsWith("file:")) external.push(request.url());
          });
          await page.goto(pathToFileURL(htmlPath).href);
          const canvas = page.locator("#review-root canvas").first();
          await canvas.waitFor();
          const box = await canvas.boundingBox();
          assert.ok(box && box.width > 100 && box.height > 100, `${fixture.label} canvas has a visible frame`);
          await page.waitForFunction(
            () => document.getElementById("review-root")?.dataset.reviewState === "ready",
            undefined,
            { timeout: 60000 },
          );
          const text = await page.locator("#review-root").innerText();
          for (const expected of fixture.playText) {
            assert.ok(text.includes(expected), `${fixture.label} player shows "${expected}"`);
          }
          if (fixture.switchTo) {
            await page.locator(`[data-project-id="${fixture.switchTo.projectId}"]`).click();
            await page.waitForFunction(
              (projectId) => {
                const root = document.getElementById("review-root");
                return root?.dataset.reviewProject === projectId && root.dataset.reviewState === "ready";
              },
              fixture.switchTo.projectId,
              { timeout: 60000 },
            );
            const switched = await page.locator("#review-root").innerText();
            assert.ok(
              switched.includes(fixture.switchTo.text),
              `${fixture.label} player shows "${fixture.switchTo.text}" after switching character`
            );
          }
          assert.deepEqual(external, [], `${fixture.label} player makes no network requests`);
          assert.deepEqual(errors, [], `${fixture.label} player has no page errors`);
          await page.close();
          t.diagnostic(`offline Chromium rendered ${fixture.label}: ${basename(htmlPath)}`);
        }
      } finally {
        await browser.close();
      }
    } finally {
      await session.close();
    }
  });
});
