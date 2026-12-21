// Regression checks for the portable packaging command.
//
//   node --test scripts/portable.test.mjs
//
// The suite needs no build and no network: it assembles a fixture checkout from
// the real launcher, MCP and WebAssembly files plus a stand-in editor bundle, so
// it runs before `animator/editor/dist` exists and never touches the shared
// build output. Everything it writes stays under $TMPDIR and is removed again.
//
// The one optional check — actually launching the portable folder — starts a
// loopback server, so it only runs when PORTABLE_LAUNCHER_SMOKE=1 is set.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { writeZip, readZip, crc32 } from "./portable-zip.mjs";
import {
  LAUNCHER_FILES,
  MCP_FILES,
  REVIEW_FILES,
  WASM_FILES,
  PORTABLE_FOLDER,
  PORTABLE_START,
  collectPortable,
  buildPortableArchive,
  buildManifest,
  portablePackageJson,
} from "./portable-layout.mjs";
import { main as packMain, parseArgs } from "./pack-editor.mjs";
import { resolveSidecar } from "../animator/mcp/native-preview-discovery.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();

/** Example packs that ship upstream terms, as the notices link to them. */
const LICENSED_PACKS = ["mix-and-match", "owl", "raptor", "spineboy", "stretchyman", "tank", "vine"];

/** Glue, module and package marker every lazy GPU package carries. */
const GPU_JS = "export function initSync() { return {}; }\nexport function __wbg_init() { return initSync(); }\n";
const GPU_WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const GPU_MARKER = '{ "type": "module" }\n';

/** One 8-bit RGBA PNG chunk with its CRC, as the asset fixture needs. */
function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const body = Buffer.concat([head.subarray(4), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** One solid RGBA PNG the standalone asset tool can bind and preview. */
function solidPng(width, height, [r, g, b, a]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = [];
  for (let y = 0; y < height; y += 1) {
    raw.push(Buffer.from([0]));
    for (let x = 0; x < width; x += 1) raw.push(Buffer.from([r, g, b, a]));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(raw))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function sha256Bytes(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** The manifest a production build emits beside one served package. */
function gpuManifest(jsData = GPU_JS, wasmData = GPU_WASM) {
  const files = [
    { name: "avengine_animator_wasm_render.js", bytes: Buffer.byteLength(jsData), sha256: sha256Bytes(jsData) },
    { name: "avengine_animator_wasm_render_bg.wasm", bytes: wasmData.length, sha256: sha256Bytes(wasmData) },
    { name: "package.json", bytes: Buffer.byteLength(GPU_MARKER), sha256: sha256Bytes(GPU_MARKER) },
  ];
  return `${JSON.stringify(
    { format: 1, entry: "avengine_animator_wasm_render.js", wasm: "avengine_animator_wasm_render_bg.wasm", files },
    null,
    2,
  )}\n`;
}

/**
 * One prebuilt crate package and the bundle copy a production build emits from
 * it. Both sides carry the same bytes because the fixture stands for a checkout
 * that built the renderer before packing.
 */
async function writeGpuPackage(root, served, sourceRel) {
  const write = async (relativePath, data) => {
    const absPath = path.join(root, relativePath);
    await mkdir(path.dirname(absPath), { recursive: true });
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

async function tempDir(prefix) {
  return mkdtemp(path.join(TMP_ROOT, prefix));
}

/**
 * Copy the real runtime files into a fixture checkout and add a stand-in
 * production bundle, mirroring the inputs a built checkout has.
 */
async function makeFixture(prefix = "portable-fixture-") {
  const root = await tempDir(prefix);
  for (const relativeDir of ["animator/launcher", "animator/mcp", "animator/review", "animator/crates/wasm/pkg", "animator/editor/dist/assets"]) {
    await mkdir(path.join(root, relativeDir), { recursive: true });
  }
  for (const name of LAUNCHER_FILES) {
    await cp(path.join(REPO_ROOT, "animator/launcher", name), path.join(root, "animator/launcher", name));
  }
  for (const name of MCP_FILES) {
    await cp(path.join(REPO_ROOT, "animator/mcp", name), path.join(root, "animator/mcp", name));
  }
  for (const name of REVIEW_FILES) {
    const target = path.join(root, "animator/review", name);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(REPO_ROOT, "animator/review", name), target);
  }
  for (const name of WASM_FILES) {
    await cp(path.join(REPO_ROOT, "animator/crates/wasm/pkg", name), path.join(root, "animator/crates/wasm/pkg", name));
  }
  await cp(path.join(REPO_ROOT, "THIRD_PARTY_NOTICES.md"), path.join(root, "THIRD_PARTY_NOTICES.md"));
  for (const pack of LICENSED_PACKS) {
    await mkdir(path.join(root, "examples", pack), { recursive: true });
    await cp(
      path.join(REPO_ROOT, "examples", pack, "license.txt"),
      path.join(root, "examples", pack, "license.txt"),
    );
  }
  // One unlicensed pack with a project file proves nothing else under examples travels.
  await mkdir(path.join(root, "examples/orbit/textures"), { recursive: true });
  await writeFile(path.join(root, "examples/orbit/animator.ron"), "(fixture)\n");
  await writeFile(path.join(root, "examples/orbit/textures/fixture.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await cp(path.join(REPO_ROOT, "package.json"), path.join(root, "package.json"));
  await writeFile(path.join(root, "animator/editor/dist/index.html"), "<!doctype html><title>animator</title>");
  await writeFile(path.join(root, "animator/editor/dist/assets/index-abc123.js"), "console.log('bundle');\n");
  await writeFile(path.join(root, "animator/editor/dist/assets/rig.woff2"), Buffer.from([0x77, 0x4f, 0x46, 0x32]));
  // The production bundle embeds its own copy of the WebAssembly module as one
  // hashed asset; the packer refuses a bundle whose copy differs from `pkg`.
  await cp(
    path.join(REPO_ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
    path.join(root, "animator/editor/dist/assets/avengine_animator_wasm_bg-fixture.wasm"),
  );
  // The portable folder serves the browser bundle, so both lazy renderer
  // packages are part of every built folder and their emitted bytes must match
  // the prebuilt directories this fixture checkout carries.
  await writeGpuPackage(root, "webgpu", "animator/crates/wasm-render/pkg");
  await writeGpuPackage(root, "webgl2", "animator/crates/wasm-render/pkg-webgl");
  await mkdir(path.join(root, "animator/mcp/tests"), { recursive: true });
  await writeFile(path.join(root, "animator/mcp/tests/protocol.test.mjs"), "export const devOnly = true;\n");
  await writeFile(path.join(root, "animator/mcp/tests/fixture.json"), "{}\n");
  await writeFile(path.join(root, "animator/editor/dist/.animator-external-inputs.json"), "[]\n");
  return root;
}

function shippedPaths(files) {
  return files.map((file) => file.path);
}

test("zip writer and reader round-trip with verified CRCs", () => {
  const entries = [
    { name: "b/second.txt", data: Buffer.from("second\n") },
    { name: "a/first.txt", data: Buffer.from("first\n") },
  ];
  const buffer = writeZip(entries);
  const read = readZip(buffer);
  assert.deepEqual(
    read.map((entry) => entry.name),
    ["a/first.txt", "b/second.txt"],
  );
  assert.equal(read[0].data.toString(), "first\n");
  assert.equal(read[0].mode, 0o644);
  assert.equal(crc32(Buffer.from("first\n")), read[0].crc);

  const stored = readZip(writeZip(entries, { compression: "store" }));
  assert.deepEqual(
    stored.map((entry) => entry.name),
    ["a/first.txt", "b/second.txt"],
  );

  const corrupted = Buffer.from(buffer);
  const central = corrupted.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(central > 0, "fixture archive has a central directory");
  corrupted[central + 16] ^= 0xff;
  assert.throws(() => readZip(corrupted), /CRC mismatch/);
});

test("zip writer is deterministic and names entries with the archive folder", async () => {
  const left = writeZip([{ name: "x/y.txt", data: Buffer.from("y") }]);
  const right = writeZip([{ name: "x/y.txt", data: Buffer.from("y") }]);
  assert.deepEqual(left, right);
  assert.throws(() => writeZip([{ name: "../escape.txt", data: Buffer.from("") }]), /relative component/);
  assert.throws(() => writeZip([{ name: "/abs.txt", data: Buffer.from("") }]), /forward-slash relative/);

  const root = await makeFixture("portable-det-");
  try {
    const first = await buildPortableArchive({ root });
    const second = await buildPortableArchive({ root });
    assert.deepEqual(first.buffer, second.buffer, "repacking unchanged input must be byte-identical");
    for (const entry of readZip(first.buffer)) {
      assert.ok(entry.name.startsWith(`${PORTABLE_FOLDER}/`), entry.name);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("collects only the allowlisted runtime set", async () => {
  const root = await makeFixture();
  try {
    const { files } = await collectPortable({ root });
    const paths = shippedPaths(files);
    for (const required of [
      "package.json",
      "start.mjs",
      "README.md",
      "THIRD_PARTY_NOTICES.md",
      "animator/launcher/start.mjs",
      "animator/launcher/server.mjs",
      "animator/launcher/build.mjs",
      "animator/mcp/server.mjs",
      "animator/mcp/standalone.mjs",
      "animator/mcp/targets.mjs",
      "animator/mcp/tools.json",
      "animator/mcp/parametric-motion.mjs",
      "animator/mcp/project.mjs",
      "animator/mcp/assets.mjs",
      "animator/mcp/image-alpha.mjs",
      "animator/mcp/review-export.mjs",
      "animator/mcp/review-jobs.mjs",
      ...REVIEW_FILES.map((name) => `animator/review/${name}`),
      "animator/crates/wasm/pkg/avengine_animator_wasm.js",
      "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm",
      "animator/crates/wasm/pkg/package.json",
      "animator/editor/dist/index.html",
      "animator/editor/dist/assets/index-abc123.js",
      "animator/editor/dist/webgpu/manifest.json",
      "animator/editor/dist/webgpu/avengine_animator_wasm_render.js",
      "animator/editor/dist/webgpu/avengine_animator_wasm_render_bg.wasm",
      "animator/editor/dist/webgpu/package.json",
      "animator/editor/dist/webgl2/manifest.json",
      "animator/editor/dist/webgl2/avengine_animator_wasm_render.js",
      "animator/editor/dist/webgl2/avengine_animator_wasm_render_bg.wasm",
      "animator/editor/dist/webgl2/package.json",
    ]) {
      assert.ok(paths.includes(required), `missing ${required}`);
    }
    for (const forbidden of paths) {
      assert.ok(!forbidden.includes("/tests/"), `test file shipped: ${forbidden}`);
      assert.ok(!forbidden.endsWith(".test.mjs"), `test file shipped: ${forbidden}`);
      assert.ok(!forbidden.endsWith(".map"), `source map shipped: ${forbidden}`);
      assert.ok(!forbidden.includes(".animator-external-inputs.json"), `build stamp shipped: ${forbidden}`);
      assert.ok(!forbidden.startsWith("animator/editor/src/"), `editor source shipped: ${forbidden}`);
      assert.ok(!forbidden.startsWith("animator/crates/schema/"), `crate source shipped: ${forbidden}`);
      assert.ok(!forbidden.includes("/node_modules/"), `unexpected node_modules entry: ${forbidden}`);
    }
    const singleStart = paths.filter((value) => value === "start.mjs");
    assert.equal(singleStart.length, 1);
    const startFile = files.find((file) => file.path === "start.mjs");
    assert.deepEqual(startFile.data, Buffer.from(PORTABLE_START, "utf8"));
    const manifest = buildManifest(files);
    assert.ok(manifest.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256)));
    assert.ok(!manifest.files.some((file) => file.path === "PORTABLE-MANIFEST.json"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ships every MCP module the shipped entry points import", async () => {
  // `server.mjs` imports the project and asset owners by name, so a module that
  // is missing from the allowlist turns the portable folder into a server that
  // exits on its first import. Walk the real graph instead of trusting the list.
  const shipped = new Set(MCP_FILES);
  const seen = new Set();
  const queue = ["server.mjs"];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const source = await readFile(path.join(REPO_ROOT, "animator/mcp", name), "utf8");
    for (const match of source.matchAll(/from\s+["']\.\/([A-Za-z0-9._-]+\.mjs)["']/g)) {
      const target = match[1];
      assert.ok(shipped.has(target), `animator/mcp/${name} imports ${target}, which MCP_FILES does not ship`);
      queue.push(target);
    }
  }
  assert.ok(seen.has("project.mjs"), "the project owner must stay reachable from server.mjs");
  assert.ok(seen.has("assets.mjs"), "the standalone asset owner must stay reachable from server.mjs");
  assert.ok(seen.has("image-alpha.mjs"), "the asset owner needs its PNG alpha reader");
  assert.ok(seen.has("atlas.mjs"), "the atlas reader must stay reachable from server.mjs");
});

test("ships the shared live-WASM review runtime and excludes its tests", async () => {
  const root = await makeFixture();
  try {
    await mkdir(path.join(root, "animator/review/tests"), { recursive: true });
    await writeFile(path.join(root, "animator/review/tests/fixture.test.mjs"), "export const dev = true;\n");
    const { files } = await collectPortable({ root });
    const paths = shippedPaths(files);
    for (const name of REVIEW_FILES) {
      const relativePath = `animator/review/${name}`;
      assert.ok(paths.includes(relativePath), `missing ${relativePath}`);
      const shipped = files.find((file) => file.path === relativePath);
      assert.deepEqual(shipped.data, await readFile(path.join(REPO_ROOT, relativePath)), `${relativePath} bytes changed`);
    }
    for (const forbidden of paths) {
      assert.ok(!forbidden.startsWith("animator/review/tests/"), `review test shipped: ${forbidden}`);
      assert.ok(!forbidden.endsWith(".test.mjs"), `test module shipped: ${forbidden}`);
    }
    for (const name of ["review-export.mjs", "review-jobs.mjs"]) {
      assert.ok(MCP_FILES.includes(name), `${name} must be in the portable MCP allowlist`);
    }
    // Unlisted review modules and assets are refused, keeping the allowlist in step with code.
    await writeFile(path.join(root, "animator/review/core/extra.mjs"), "export const extra = true;\n");
    await assert.rejects(() => collectPortable({ root }), /unlisted module animator\/review\/core\/extra\.mjs/);
    await rm(path.join(root, "animator/review/core/extra.mjs"));
    await writeFile(path.join(root, "animator/review/assets/extra.js"), "export const extra = true;\n");
    await assert.rejects(() => collectPortable({ root }), /unlisted review asset animator\/review\/assets\/extra\.js/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("generated package.json carries launch entry points only", () => {
  const parsed = JSON.parse(portablePackageJson({ version: "0.0.0" }));
  assert.deepEqual(Object.keys(parsed.scripts).sort(), ["animator", "mcp"]);
  assert.equal(parsed.type, "module");
  assert.equal(parsed.engines.node, ">=22.12");
  assert.ok(!JSON.stringify(parsed).includes("test"));
});

test("refuses a Pages bundle, a missing dist and a missing WebAssembly package", async () => {
  const root = await makeFixture();
  const dist = path.join(root, "animator/editor/dist");
  try {
    await writeFile(path.join(dist, ".nojekyll"), "");
    await assert.rejects(() => collectPortable({ root }), /GitHub Pages bundle/);
    await rm(path.join(dist, ".nojekyll"));

    await rm(path.join(root, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"));
    await assert.rejects(() => collectPortable({ root }), /missing required portable file/);
    await cp(
      path.join(REPO_ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
      path.join(root, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
    );

    await writeFile(path.join(root, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"), "not wasm");
    await assert.rejects(() => collectPortable({ root }), /not a WebAssembly module/);
    await cp(
      path.join(REPO_ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
      path.join(root, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
    );

    await rm(dist, { recursive: true, force: true });
    await assert.rejects(() => collectPortable({ root }), /no editor production build/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses a bundle whose WebAssembly asset is missing, duplicated or stale", async () => {
  const root = await makeFixture();
  const dist = path.join(root, "animator/editor/dist");
  const bundled = path.join(dist, "assets/avengine_animator_wasm_bg-fixture.wasm");
  try {
    await rm(bundled);
    await assert.rejects(() => collectPortable({ root }), /carries no WebAssembly asset/);

    await cp(path.join(REPO_ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"), bundled);
    await cp(
      path.join(REPO_ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
      path.join(dist, "assets/avengine_animator_wasm_bg-otheredit.wasm"),
    );
    await assert.rejects(() => collectPortable({ root }), /carries 2 WebAssembly assets/);
    await rm(path.join(dist, "assets/avengine_animator_wasm_bg-otheredit.wasm"));

    await writeFile(bundled, Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d]), Buffer.from("stale")]));
    await assert.rejects(() => collectPortable({ root }), /the editor build is stale: .*sha256/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses a renderer package that is missing, stale or foreign to this checkout", async () => {
  const cases = [
    {
      what: "the bundle has no fallback package",
      breakIt: (root) => rm(path.join(root, "animator/editor/dist/webgl2"), { recursive: true, force: true }),
      message: /portable editor build has no webgl2\/manifest\.json: .*build-webgl\.sh/,
    },
    {
      what: "the checkout never built the WebGPU host",
      breakIt: (root) => rm(path.join(root, "animator/crates/wasm-render/pkg"), { recursive: true, force: true }),
      message: /carries webgpu\/ but animator\/crates\/wasm-render\/pkg is absent/,
    },
    {
      what: "the module changed after its manifest was written",
      breakIt: (root) =>
        writeFile(
          path.join(root, "animator/editor/dist/webgpu/avengine_animator_wasm_render_bg.wasm"),
          Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x02]),
        ),
      message: /changed after its manifest was written/,
    },
    {
      what: "the bundle carries a renderer this checkout did not build",
      breakIt: async (root) => {
        const stale = "export default 1;\n";
        await writeFile(path.join(root, "animator/editor/dist/webgpu/avengine_animator_wasm_render.js"), stale);
        await writeFile(path.join(root, "animator/editor/dist/webgpu/manifest.json"), gpuManifest(stale));
      },
      message: /webgpu\/avengine_animator_wasm_render\.js is not the package animator\/crates\/wasm-render\/pkg built/,
    },
    {
      what: "the package directory carries a file the studio never fetches",
      breakIt: (root) =>
        writeFile(path.join(root, "animator/editor/dist/webgl2/notes.md"), "extra\n"),
      message: /refusing to ship .*webgl2\/notes\.md: webgl2\/ ships only its manifest/,
    },
  ];
  for (const { what, breakIt, message } of cases) {
    const root = await makeFixture();
    try {
      await breakIt(root);
      await assert.rejects(() => collectPortable({ root }), message, what);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("ships the dependencies animator/mcp declares and refuses a native add-on", async () => {
  const root = await makeFixture();
  const mcpDir = path.join(root, "animator/mcp");
  try {
    await writeFile(
      path.join(mcpDir, "package.json"),
      `${JSON.stringify({ name: "animator-mcp", private: true, type: "module", dependencies: { "tiny-dep": "1.0.0" } }, null, 2)}\n`,
    );
    await assert.rejects(() => collectPortable({ root }), /node_modules is missing; run npm ci/);

    await mkdir(path.join(mcpDir, "node_modules/tiny-dep/lib"), { recursive: true });
    await writeFile(
      path.join(mcpDir, "node_modules/tiny-dep/package.json"),
      `${JSON.stringify({ name: "tiny-dep", version: "1.0.0", main: "lib/index.js" })}\n`,
    );
    await writeFile(path.join(mcpDir, "node_modules/tiny-dep/lib/index.js"), "export const tiny = 1;\n");
    const { files } = await collectPortable({ root });
    const paths = shippedPaths(files);
    assert.ok(paths.includes("animator/mcp/package.json"));
    assert.ok(paths.includes("animator/mcp/node_modules/tiny-dep/package.json"));
    assert.ok(paths.includes("animator/mcp/node_modules/tiny-dep/lib/index.js"));

    await writeFile(path.join(mcpDir, "node_modules/tiny-dep/lib/addon.node"), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    await assert.rejects(() => collectPortable({ root }), /denied extension \.node/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses symbolic links, unlisted modules, source maps and private paths", async () => {
  const root = await makeFixture();
  const dist = path.join(root, "animator/editor/dist");
  try {
    await writeFile(path.join(dist, "assets/index-abc123.js.map"), "{}\n");
    await assert.rejects(() => collectPortable({ root }), /build maps are development artifacts/);
    await rm(path.join(dist, "assets/index-abc123.js.map"));

    await symlink("index.html", path.join(dist, "alias.html"));
    await assert.rejects(() => collectPortable({ root }), /symbolic link/);
    await rm(path.join(dist, "alias.html"));

    await writeFile(path.join(root, "animator/mcp/extra-runtime.mjs"), "export const runtime = true;\n");
    await assert.rejects(() => collectPortable({ root }), /unlisted module animator\/mcp\/extra-runtime.mjs/);
    await rm(path.join(root, "animator/mcp/extra-runtime.mjs"));

    await writeFile(path.join(dist, "assets/leak.js"), `const buildRoot = ${JSON.stringify(root)};\n`);
    await assert.rejects(() => collectPortable({ root }), /contains the private path/);
    await rm(path.join(dist, "assets/leak.js"));

    // A build can also record the checkout through a symlink, so the spelling
    // the caller used must be refused even when it is not the resolved one.
    const linkedRoot = path.join(root, "linked-root");
    await symlink(root, linkedRoot);
    await writeFile(path.join(dist, "assets/leak.js"), `const buildRoot = ${JSON.stringify(linkedRoot)};\n`);
    await assert.rejects(() => collectPortable({ root: linkedRoot }), /contains the private path/);
    await rm(path.join(dist, "assets/leak.js"));
    await rm(linkedRoot, { force: true });

    await writeFile(path.join(dist, "assets/key.pem"), "-----BEGIN PRIVATE KEY-----\n");
    await assert.rejects(() => collectPortable({ root }), /denied extension \.pem/);
    await rm(path.join(dist, "assets/key.pem"));

    await writeFile(
      path.join(root, "animator/mcp/protocol-stdio.mjs"),
      'const usage = `socket path` and `node`;\n',
    );
    await assert.rejects(() => collectPortable({ root }), /refusing to ship animator\/mcp\/protocol-stdio\.mjs: it does not parse/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the generated manifest lists the shipped launcher and MCP modules", async () => {
  const root = await makeFixture();
  const workspace = await tempDir("portable-identity-");
  try {
    const { buffer } = await buildPortableArchive({ root });
    const folder = path.join(workspace, PORTABLE_FOLDER);
    for (const entry of readZip(buffer)) {
      const target = path.join(workspace, ...entry.name.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, entry.data);
    }
    const manifest = JSON.parse(await readFile(path.join(folder, "PORTABLE-MANIFEST.json"), "utf8"));
    const inventory = new Map(manifest.files.map((file) => [file.path, file]));
    for (const relativePath of [
      "animator/launcher/start.mjs",
      "animator/launcher/server.mjs",
      "animator/launcher/build.mjs",
      "animator/mcp/server.mjs",
      "animator/mcp/tools.json",
    ]) {
      assert.ok(inventory.has(relativePath), `manifest does not list ${relativePath}`);
      assert.match(inventory.get(relativePath).sha256, /^[0-9a-f]{64}$/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test("archive extracts under a path with spaces and the standalone MCP answers", async () => {
  const root = await makeFixture();
  const workspace = await tempDir("portable-extract-");
  const folder = path.join(workspace, "directory with spaces", "portable build");
  try {
    const { buffer } = await buildPortableArchive({ root });
    for (const entry of readZip(buffer)) {
      const target = path.join(folder, ...entry.name.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, entry.data);
    }
    const portableRoot = path.join(folder, PORTABLE_FOLDER);
    assert.deepEqual(
      JSON.parse(await readFile(path.join(portableRoot, "package.json"), "utf8")).engines,
      { node: ">=22.12" },
    );
    const manifest = JSON.parse(await readFile(path.join(portableRoot, "PORTABLE-MANIFEST.json"), "utf8"));
    assert.ok(manifest.files.length > 10);

    const plainParent = await tempDir("portable-plain-");
    const plainFolder = path.join(plainParent, PORTABLE_FOLDER);
    try {
      for (const entry of readZip(buffer)) {
        const target = path.join(plainParent, ...entry.name.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, entry.data);
      }
      const answer = await callStdio(path.join(plainFolder, "animator/mcp/server.mjs"), [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "portable-test", version: "1" } },
        },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "animator_export_html", arguments: { operation: "capabilities" } },
        },
      ]);
      assert.equal(answer[0].result.serverInfo.name, "avengine-animator-mcp");
      // Standalone mode advertises the document, target, checkpoint, reach and
      // variant tools, the standalone-only native preview, motion library,
      // parametric motion and filesystem project tools, the shared asset tool,
      // and the storyboard and
      // comparison tools; the bridge-only names belong to the live-browser
      // transport. Assert by name instead of by count so a new tool does not
      // need this fixture updated.
      const discovered = answer[1].result.tools.map((tool) => tool.name);
      for (const expected of [
        "animator_native_preview",
        "animator_motion_library",
        "animator_motion",
        "animator_project",
        "animator_assets",
        "animator_storyboard",
        "animator_compare",
        "animator_export_html",
      ]) {
        assert.ok(discovered.includes(expected), `${expected} is missing from a standalone session`);
      }
      for (const bridgeOnly of ["animator_view", "animator_library", "animator_screenshot"]) {
        assert.ok(!discovered.includes(bridgeOnly));
      }
      assert.equal(new Set(discovered).size, discovered.length, "tool names must be unique");
      const capabilities = answer[2].result;
      assert.equal(capabilities.isError, false);
      const parsedCapabilities = JSON.parse(capabilities.content[0].text);
      assert.equal(parsedCapabilities.ok, true);
      assert.deepEqual(parsedCapabilities.modes, { interactive: true, gif: false, wasmAlias: "interactive" });
      assert.equal(parsedCapabilities.runtime.available, true, JSON.stringify(parsedCapabilities.runtime));
      assert.deepEqual(
        parsedCapabilities.runtime.packages.map((entry) => entry.id),
        ["adapter", "render-webgl2"],
      );
      assert.ok(!JSON.stringify(parsedCapabilities).includes(plainParent), "capabilities must not leak the host path");
    } finally {
      await rm(plainParent, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test("the extracted package saves a project asset that a fresh process reopens", async () => {
  // The portability path a user takes: one extracted folder, a project folder
  // beside it, one process that binds and saves, then a second process that
  // opens the same files. No file is shared through memory between them.
  const root = await makeFixture();
  const workspace = await tempDir("portable-handoff-");
  const folder = path.join(workspace, "handed off");
  const projectDir = path.join(workspace, "project");
  try {
    const { buffer } = await buildPortableArchive({ root });
    for (const entry of readZip(buffer)) {
      const target = path.join(folder, ...entry.name.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, entry.data);
    }
    const serverPath = path.join(folder, PORTABLE_FOLDER, "animator/mcp/server.mjs");
    await mkdir(path.join(projectDir, "textures"), { recursive: true });
    // The tracked Orbit folder is the one example project a portable package
    // documents, so the handoff copies exactly those committed files.
    await cp(path.join(REPO_ROOT, "examples/orbit"), projectDir, { recursive: true });
    const probePng = solidPng(4, 4, [220, 30, 40, 255]);
    await writeFile(path.join(projectDir, "textures/probe.png"), probePng);
    const env = { ...process.env, AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir };
    delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;

    const initialize = {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "portable-handoff", version: "1" } },
    };
    const call = (id, name, args) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });

    const first = await callStdio(
      serverPath,
      [
        initialize,
        call(1, "animator_project", { operation: "open", path: "animator.ron" }),
        call(2, "animator_assets", { action: "bind", base_revision: 0, asset: "probe", path: "textures/probe.png" }),
        call(3, "animator_project", { operation: "save", base_revision: 1, path: "animator.ron" }),
      ],
      env,
    );
    const firstBody = (index) => JSON.parse(first[index].result.content[0].text);
    assert.equal(firstBody(1).ok, true, JSON.stringify(firstBody(1)));
    assert.equal(firstBody(1).format, "ron");
    assert.equal(firstBody(2).ok, true, JSON.stringify(firstBody(2)));
    assert.equal(firstBody(2).revision, 1);
    assert.equal(firstBody(3).ok, true, JSON.stringify(firstBody(3)));
    assert.match(await readFile(path.join(projectDir, "animator.ron"), "utf8"), /textures/);

    const second = await callStdio(
      serverPath,
      [
        initialize,
        call(1, "animator_project", { operation: "open", path: "animator.ron" }),
        call(2, "animator_assets", { action: "list", include_sha256: true }),
      ],
      env,
    );
    assert.equal(JSON.parse(second[1].result.content[0].text).revision, 0);
    const listed = JSON.parse(second[2].result.content[0].text);
    assert.equal(listed.ok, true, JSON.stringify(listed));
    const probe = listed.assets.find((asset) => asset.asset === "probe");
    assert.ok(probe, "the bound probe asset must survive the handoff");
    assert.equal(probe.path, "textures/probe.png");
    assert.equal(probe.bound, true);
    assert.equal(probe.native_preview, true);
    assert.equal(probe.sha256, sha256Bytes(probePng));
    assert.ok(listed.assets.some((asset) => asset.asset === "orbit.chest"), "the orbit textures stay declared");

    // With a built sidecar the handed-off folder also renders that project, so
    // the native preview reads the same files the second process just listed.
    const sidecar = await resolveSidecar({ roots: [REPO_ROOT] });
    if (sidecar.ok) {
      const rendered = await callStdio(
        serverPath,
        [
          initialize,
          call(1, "animator_project", { operation: "open", path: "animator.ron" }),
          call(2, "animator_native_preview", {
            project: ".",
            times_s: [0],
            cell_width: 128,
            cell_height: 128,
            columns: 1,
            framing: "document",
          }),
        ],
        {
          ...env,
          AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar.binary,
          AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: projectDir,
        },
      );
      assert.equal(JSON.parse(rendered[1].result.content[0].text).ok, true, "the fresh process opens the handed-off project");
      assert.notEqual(rendered[2].result.isError, true, JSON.stringify(rendered[2].result));
      const image = rendered[2].result.content.find((part) => part.type === "image");
      assert.ok(image, "native preview returns a PNG block");
      assert.deepEqual(
        [...Buffer.from(image.data, "base64").subarray(0, 8)],
        [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test("extracted portable package decodes WebP textures for asset and atlas pixel tools", async () => {
  const root = await makeFixture();
  const workspace = await tempDir("portable-webp-");
  const folder = path.join(workspace, "extracted build with spaces");
  const projectDir = path.join(workspace, "webp project");
  try {
    const { buffer } = await buildPortableArchive({ root });
    const entries = readZip(buffer);
    const prefix = `${PORTABLE_FOLDER}/`;
    for (const entry of entries) {
      assert.ok(entry.name.startsWith(prefix), `${entry.name} escapes the portable folder`);
      assert.ok(!entry.name.includes("/node_modules/"), `${entry.name} requires an installed dependency`);
      assert.ok(!entry.name.endsWith(".node"), `${entry.name} is a native add-on`);
      assert.ok(!entry.name.includes("/target/"), `${entry.name} is build output`);
    }
    const notices = entries
      .find((entry) => entry.name === `${prefix}THIRD_PARTY_NOTICES.md`)
      .data.toString("utf8");
    assert.match(notices, /image-webp/);
    assert.match(notices, /byteorder-lite/);

    for (const entry of entries) {
      const target = path.join(folder, ...entry.name.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, entry.data);
    }
    const fixtureDir = path.join(REPO_ROOT, "animator/crates/image/tests/fixtures");
    const heroWebp = await readFile(path.join(fixtureDir, "lossless_alpha.webp"));
    const sheetWebp = await readFile(path.join(fixtureDir, "lossy_alpha.webp"));
    await mkdir(path.join(projectDir, "textures"), { recursive: true });
    await writeFile(path.join(projectDir, "textures/hero.webp"), heroWebp);
    await writeFile(path.join(projectDir, "sheet.webp"), sheetWebp);
    await writeFile(
      path.join(projectDir, "animator.json"),
      JSON.stringify({
        schema_version: 1,
        name: "WebP asset project",
        units: { pixels_per_unit: 1 },
        skeleton: {
          nodes: [
            {
              id: "root",
              name: "Root",
              parent: null,
              rest: {
                translation: { x: 0, y: 0 },
                rotation_rad: 0,
                scale: { x: 1, y: 1 },
              },
              local: {
                translation: { x: 0, y: 0 },
                rotation_rad: 0,
                scale: { x: 1, y: 1 },
              },
              length: null,
            },
          ],
        },
        slots: [
          {
            id: "body",
            name: "Body",
            bone: "root",
            layer: "base",
            default_attachment: "body_image",
            draw_order: 0,
          },
        ],
        skins: [
          {
            id: "default",
            name: "Default",
            slots: [
              {
                slot: "body",
                attachments: [
                  {
                    id: "body_image",
                    name: "Body",
                    pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
                    kind: {
                      kind: "image",
                      asset: "hero",
                      region: null,
                      size: { x: 4, y: 3 },
                    },
                  },
                ],
              },
            ],
          },
        ],
        default_skin: "default",
        constraints: [],
        layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
        masks: [],
        clips: [
          {
            id: "hold",
            name: "Hold",
            duration_s: 1,
            looping: false,
            mask: null,
            transform_tracks: [],
            attachment_tracks: [],
            draw_order_tracks: [],
            events: [],
          },
        ],
        poses: [],
        segment_masses: [],
        contact_points: [],
        textures: { hero: "textures/hero.webp" },
      }),
    );
    await writeFile(
      path.join(projectDir, "atlas.json"),
      JSON.stringify({
        format: "avengine.texture-atlas",
        version: 1,
        image: "sheet.webp",
        size: { width: 8, height: 8 },
        padding: 0,
        regions: [{ asset: "quad", x: 0, y: 0, width: 4, height: 4, source: { width: 4, height: 4 } }],
      }),
    );

    const serverPath = path.join(folder, PORTABLE_FOLDER, "animator/mcp/server.mjs");
    // Clean-machine environment: no installed dependencies, no host PATH
    // lookup, no bridge and no native preview sidecar. WebP pixels must come
    // from the WebAssembly package inside the extracted folder.
    const env = {
      ...process.env,
      AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir,
      PATH: "",
    };
    delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
    delete env.AVENGINE_ANIMATOR_NATIVE_PREVIEW;
    delete env.AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT;
    delete env.NODE_PATH;

    const initialize = {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "portable-webp", version: "1" } },
    };
    const call = (id, name, args) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const answer = await callStdio(
      serverPath,
      [
        initialize,
        call(1, "animator_project", { operation: "open", path: "animator.json" }),
        call(2, "animator_assets", { action: "list", include_sha256: true }),
        call(3, "animator_assets", {
          action: "convert",
          base_revision: 0,
          slot: "body",
          attachment: "body_image",
          threshold: 0.4,
          grid_step: 1,
        }),
        call(4, "animator_inspect", { mode: "snapshot" }),
        call(5, "animator_atlas", { operation: "regions", paths: ["atlas.json"] }),
        call(6, "animator_atlas", { operation: "suggest", path: "atlas.json", min_area: 1 }),
        call(7, "animator_atlas", {
          operation: "preview",
          paths: ["atlas.json"],
          regions: ["atlas.json#quad"],
          cell_width: 64,
          cell_height: 64,
          columns: 1,
        }),
      ],
      env,
    );
    const body = (index) => JSON.parse(answer[index].result.content[0].text);

    const opened = body(1);
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.revision, 0);
    const listed = body(2);
    assert.equal(listed.ok, true, JSON.stringify(listed));
    const hero = listed.assets.find((asset) => asset.asset === "hero");
    assert.ok(hero, "the WebP texture is listed");
    assert.equal(hero.mime, "image/webp");
    assert.equal(hero.bound, true);
    assert.deepEqual([hero.width, hero.height], [4, 3]);
    assert.equal(hero.sha256, sha256Bytes(heroWebp));

    const converted = body(3);
    assert.equal(converted.ok, true, JSON.stringify(converted));
    assert.equal(converted.revision, 1);
    assert.deepEqual(converted.mask, { width: 4, height: 3 });
    assert.ok(converted.vertices > 0);
    const snapshot = body(4);
    assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
    assert.equal(snapshot.document.skins[0].slots[0].attachments[0].kind.kind, "mesh");

    const regions = body(5);
    assert.equal(regions.ok, true, JSON.stringify(regions));
    assert.deepEqual(regions.rows[0].alpha, { covered: 16, opaque: 16, coverage: 1, bbox: [0, 0, 4, 4] });
    const suggestions = body(6);
    assert.equal(suggestions.ok, true, JSON.stringify(suggestions));
    assert.deepEqual(suggestions.sheet, { path: "sheet.webp", width: 8, height: 8 });
    assert.ok(suggestions.total >= 1);
    for (const row of suggestions.rows) {
      assert.ok(row.rect.x + row.rect.width <= 8);
      assert.ok(row.rect.y + row.rect.height <= 8);
    }
    const preview = body(7);
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.returned, 1);
    assert.deepEqual(preview.cells[0].alpha.bbox, [0, 0, 4, 4]);
    const image = answer[7].result.content.find((part) => part.type === "image");
    assert.ok(image, "the WebP atlas preview returns a PNG image");
    const png = Buffer.from(image.data, "base64");
    assert.deepEqual(
      [...png.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    );
    assert.equal(png.readUInt32BE(16), preview.sheet.width);
    assert.equal(png.readUInt32BE(20), preview.sheet.height);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test("extracted portable package generates a pose preset, previews it natively and undoes without a browser", async (t) => {
  // `process.env` lets a host that built the sidecar run this check; without an
  // override, discovery still searches only this checkout's build outputs.
  const sidecar = await resolveSidecar({ roots: [REPO_ROOT] });
  if (!sidecar.ok) {
    t.skip(`native preview sidecar not built: ${sidecar.message}`);
    return;
  }
  const root = await makeFixture();
  const workspace = await tempDir("portable-native-");
  const folder = path.join(workspace, "extracted package");
  try {
    const { buffer } = await buildPortableArchive({ root });
    for (const entry of readZip(buffer)) {
      const target = path.join(folder, ...entry.name.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, entry.data);
    }
    const portableRoot = path.join(folder, PORTABLE_FOLDER);
    const serverPath = path.join(portableRoot, "animator/mcp/server.mjs");
    const rigText = await readFile(path.join(REPO_ROOT, "reference/humanoid/animator.ron"), "utf8");
    const env = {
      ...process.env,
      AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar.binary,
      AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: REPO_ROOT,
    };

    const discovery = spawnSync(
      process.execPath,
      [path.join(portableRoot, "animator/mcp/native-preview-discovery.mjs")],
      { env, encoding: "utf8" },
    );
    assert.equal(discovery.status, 0, discovery.stderr);
    const report = JSON.parse(discovery.stdout);
    assert.equal(report.ok, true, "the extracted package finds its configured sidecar");
    assert.equal(report.sidecar.source, "override");
    assert.equal(report.capabilities.protocol, 1);

    const answer = await callStdio(
      serverPath,
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "portable-native", version: "1" } },
        },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "animator_open", arguments: { content: rigText } } },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "animator_motion", arguments: { operation: "catalogue" } } },
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "animator_motion", arguments: { operation: "apply", base_revision: 0, preset: "neutral" } },
        },
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "animator_native_preview",
            arguments: { project: "reference/humanoid", times_s: [0], cell_width: 128, cell_height: 128, columns: 1, framing: "document" },
          },
        },
        { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "animator_undo", arguments: { base_revision: 1 } } },
      ],
      env,
    );

    const body = (index) => JSON.parse(answer[index].result.content[0].text);
    assert.equal(body(1).ok, true, JSON.stringify(body(1)));
    assert.equal(body(1).revision, 0, "opening the rig starts at revision zero");
    assert.ok(Array.isArray(body(2).templates) && body(2).templates.length > 0);
    assert.equal(body(3).ok, true, JSON.stringify(body(3)));
    assert.equal(body(3).revision, 1, "one pose preset writes one revision");
    assert.notEqual(answer[4].result.isError, true, JSON.stringify(answer[4].result));
    const image = answer[4].result.content.find((part) => part.type === "image");
    assert.ok(image, "native preview returns a PNG block");
    assert.deepEqual([...Buffer.from(image.data, "base64").subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(body(5).ok, true, JSON.stringify(body(5)));
    assert.equal(body(5).revision, 2, "undo restores the pre-preset document");
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test(
  "standalone MCP also answers when the extracted folder path has spaces",
  async () => {
    const root = await makeFixture();
    const workspace = await tempDir("portable-spaces-");
    const folder = path.join(workspace, "a directory with spaces");
    try {
      const { buffer } = await buildPortableArchive({ root });
      for (const entry of readZip(buffer)) {
        const target = path.join(folder, ...entry.name.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, entry.data);
      }
      const answer = await callStdio(path.join(folder, PORTABLE_FOLDER, "animator/mcp/server.mjs"), [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "portable-test", version: "1" } },
        },
      ]);
      assert.equal(answer[0].result.serverInfo.name, "avengine-animator-mcp");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(workspace, { recursive: true, force: true });
    }
  },
);

test("pack CLI writes one archive, verifies it and refuses to overwrite silently", async () => {
  const root = await makeFixture();
  const workspace = await tempDir("portable-cli-");
  const output = path.join(workspace, "nested dir", "animator-portable.zip");
  try {
    const stdout = [];
    const stderr = [];
    const code = await packMain([output, "--root", root], {
      stdout: { write: (chunk) => stdout.push(String(chunk)) },
      stderr: { write: (chunk) => stderr.push(String(chunk)) },
    });
    assert.equal(code, 0, stderr.join(""));
    const first = await readFile(output);
    assert.ok(first.length > 0);
    const entries = readZip(first);
    assert.ok(entries.length > 10);

    const again = [];
    const refused = await packMain([output, "--root", root], {
      stdout: { write: () => {} },
      stderr: { write: (chunk) => again.push(String(chunk)) },
    });
    assert.equal(refused, 1);
    assert.match(again.join(""), /already exists; pass --force/);

    const forced = [];
    const forcedCode = await packMain([output, "--root", root, "--force"], {
      stdout: { write: (chunk) => forced.push(String(chunk)) },
      stderr: { write: () => {} },
    });
    assert.equal(forcedCode, 0);
    assert.deepEqual(await readFile(output), first, "a forced repack of unchanged input is byte-identical");

    const listOut = [];
    const listCode = await packMain([output, "--root", root, "--list"], {
      stdout: { write: (chunk) => listOut.push(String(chunk)) },
      stderr: { write: () => {} },
    });
    assert.equal(listCode, 0);
    assert.match(listOut.join(""), /animator\/mcp\/server\.mjs/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test("pack CLI argument handling", () => {
  assert.throws(() => parseArgs(["out.zip", "--bogus"]), /unknown option/);
  assert.throws(() => parseArgs(["out.zip", "--level", "11"]), /--level/);
  const parsed = parseArgs(["/abs/out.zip", "--root", "/tmp/root", "--force"]);
  assert.equal(parsed.output, "/abs/out.zip");
  assert.equal(parsed.root, "/tmp/root");
  assert.equal(parsed.force, true);
});

test("ships every licensed pack's exact terms and no other example file", async () => {
  const root = await makeFixture();
  try {
    const expected = LICENSED_PACKS.map((pack) => `examples/${pack}/license.txt`);
    const { files } = await collectPortable({ root });
    const examplePaths = files.filter((file) => file.path.startsWith("examples/")).map((file) => file.path);
    assert.deepEqual(examplePaths, expected, "the portable set does not carry exactly one license.txt per licensed pack");
    for (const file of files.filter((entry) => entry.path.startsWith("examples/"))) {
      assert.deepEqual(file.data, await readFile(path.join(REPO_ROOT, file.path)), `${file.path} was rewritten`);
    }

    const { buffer, manifest } = await buildPortableArchive({ root });
    const entries = readZip(buffer).filter((entry) => entry.name.includes("/examples/"));
    assert.deepEqual(
      entries.map((entry) => entry.name),
      expected.map((relative) => `${PORTABLE_FOLDER}/${relative}`),
      "the archive is missing a licensed pack's terms",
    );
    for (const entry of entries) {
      const relative = entry.name.slice(PORTABLE_FOLDER.length + 1);
      assert.deepEqual(entry.data, await readFile(path.join(REPO_ROOT, relative)), `${entry.name} was rewritten`);
    }
    assert.deepEqual(
      manifest.files.filter((file) => file.path.startsWith("examples/")).map((file) => file.path),
      expected,
      "the manifest omits a licensed pack's terms",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  "the portable folder serves a loopback origin from any working directory",
  { skip: process.env.PORTABLE_LAUNCHER_SMOKE !== "1" ? "set PORTABLE_LAUNCHER_SMOKE=1 to run" : false },
  async () => {
    const root = await makeFixture();
    const workspace = await tempDir("portable-smoke-");
    try {
      const { buffer } = await buildPortableArchive({ root });
      for (const entry of readZip(buffer)) {
        const target = path.join(workspace, ...entry.name.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, entry.data);
      }
      const startScript = path.join(workspace, PORTABLE_FOLDER, "start.mjs");
      const child = spawn(process.execPath, [startScript, "--no-open", "--port", "0"], {
        cwd: os.tmpdir(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let log = "";
      let errors = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        errors += chunk;
      });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(), 30_000);
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
          log += chunk;
          if (log.includes("[animator] editor")) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.on("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`launcher exited before serving (code ${code}): stdout ${JSON.stringify(log)} stderr ${JSON.stringify(errors)}`));
        });
      });
      assert.match(log, /\[animator\] editor {3}http:\/\/127\.0\.0\.1:\d+\//);
      child.kill("SIGINT");
      const exitCode = await new Promise((resolve) => child.on("exit", (code) => resolve(code)));
      assert.ok(exitCode === 0 || exitCode === null, `launcher exit code ${exitCode}`);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(workspace, { recursive: true, force: true });
    }
  },
);

/** Send JSON-RPC lines to a stdio MCP server and collect the answers. */
async function callStdio(serverPath, requests, env = process.env) {
  const child = spawn(process.execPath, [serverPath], { stdio: ["pipe", "pipe", "pipe"], env });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdin.end(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 0, `server exited ${code}: ${stderr}`);
  return stdout
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}
