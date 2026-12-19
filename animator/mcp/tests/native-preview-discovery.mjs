// Native sidecar discovery, explicit override and capability receipts.
//
// The Rust sidecar has its own Cargo tests and the render contract is covered by
// `standalone-native-preview.mjs`. These tests pin the host side instead:
//
//   1. discovery order: an explicit override always decides, then the install's
//      own build outputs, then `PATH`, and a missing binary is one explicit
//      failure that names the searched paths;
//   2. the override is never a relative path, an empty value stays an explicit
//      "no native preview" instead of a search, and a project can never add an
//      executable because nothing reads a tool argument or the current
//      directory;
//   3. capability diagnostics report the sidecar, its source, the allowed root,
//      the timeout and the backend without rendering, and the CLI prints the
//      same object;
//   4. one real textured PNG arrives through stdio with no override configured,
//      so the server found the sidecar itself, and with no browser, launcher
//      HTTP server or Playwright involved.
//
//   node --test animator/mcp/tests/native-preview-discovery.mjs
//
// Steps 1-3 need no GPU. Step 4 skips when the sidecar has not been built.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { decodePng } from "../image-labels.mjs";
import {
  SIDECAR_BIN_NAME,
  SIDECAR_PROTOCOL,
  buildCandidates,
  configuredBackend,
  nativePreviewDiagnosticsCli,
  pathCandidates,
  probeSidecar,
  resolveSidecar,
} from "../native-preview-discovery.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const examplesRoot = join(repoRoot, "examples");
const STUB_BODY = JSON.stringify({
  ok: true,
  capabilities: { name: SIDECAR_BIN_NAME, protocol: SIDECAR_PROTOCOL, backend: "stub", adapters: [] },
});

/** A stand-in sidecar that answers a capability probe and nothing else. */
const STUB = `#!/bin/sh
cat > /dev/null
printf '%s' '${STUB_BODY}'
`;

let scratch;

before(async () => {
  scratch = await mkdtemp(join(tmpdir(), "animator-sidecar-discovery-"));
});

after(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** Write one executable stub into a directory and return its path. */
async function stubAt(directory) {
  await mkdir(directory, { recursive: true });
  const binary = join(directory, SIDECAR_BIN_NAME);
  await writeFile(binary, STUB);
  await chmod(binary, 0o755);
  return binary;
}

function capturingSink() {
  const chunks = [];
  return { chunks, stream: { write: (chunk) => chunks.push(String(chunk)) } };
}

describe("sidecar discovery", () => {
  test("an explicit override always decides", async () => {
    const override = await stubAt(join(scratch, "override"));
    const buildRoot = join(scratch, "install");
    await stubAt(join(buildRoot, "runs/target/debug"));
    const found = await resolveSidecar({
      env: { AVENGINE_ANIMATOR_NATIVE_PREVIEW: override },
      roots: [buildRoot],
    });
    assert.equal(found.ok, true);
    assert.equal(found.source, "override");
    assert.equal(found.binary, await realpath(override));
    assert.deepEqual(found.searched, [override]);
  });

  test("an empty or relative override is one explicit failure", async () => {
    const buildRoot = join(scratch, "install-empty");
    await stubAt(join(buildRoot, "runs/target/debug"));
    const empty = await resolveSidecar({
      env: { AVENGINE_ANIMATOR_NATIVE_PREVIEW: "" },
      roots: [buildRoot],
    });
    assert.equal(empty.ok, false);
    assert.equal(empty.code, "native_preview_unavailable");
    assert.match(empty.message, /AVENGINE_ANIMATOR_NATIVE_PREVIEW/);
    assert.deepEqual(empty.searched, [], "an explicit value is never a search");

    const relative = await resolveSidecar({
      env: { AVENGINE_ANIMATOR_NATIVE_PREVIEW: "runs/target/debug/x" },
      roots: [buildRoot],
    });
    assert.equal(relative.ok, false);
    assert.match(relative.message, /absolute/);

    const missing = await resolveSidecar({
      env: { AVENGINE_ANIMATOR_NATIVE_PREVIEW: join(scratch, "no-such-binary") },
      roots: [buildRoot],
    });
    assert.equal(missing.ok, false);
    assert.match(missing.message, /executable file/);
  });

  test("the install build output and then PATH are searched in order", async () => {
    const install = join(scratch, "install-order");
    const built = await stubAt(join(install, "target/debug"));
    const build = await resolveSidecar({ env: {}, roots: [install] });
    assert.equal(build.ok, true);
    assert.equal(build.source, "build", "the install build output wins over PATH");
    assert.equal(build.binary, await realpath(built));
    assert.ok(buildCandidates([install]).includes(join(install, "runs/target/debug", SIDECAR_BIN_NAME)));

    const pathDirectory = join(scratch, "path-bin");
    const onPath = await stubAt(pathDirectory);
    const fromPath = await resolveSidecar({ env: { PATH: pathDirectory }, roots: [join(scratch, "empty")] });
    assert.equal(fromPath.ok, true);
    assert.equal(fromPath.source, "path");
    assert.equal(fromPath.binary, await realpath(onPath));
    assert.deepEqual(pathCandidates(pathDirectory), [onPath]);
  });

  test("a missing binary reports every searched path", async () => {
    const install = join(scratch, "install-missing");
    const missing = await resolveSidecar({ env: {}, roots: [install] });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, "native_preview_unavailable");
    assert.match(missing.message, /AVENGINE_ANIMATOR_NATIVE_PREVIEW/);
    assert.match(missing.message, /native preview sidecar not found/);
    assert.deepEqual(missing.searched, buildCandidates([install]));
    assert.ok(missing.searched.length > 0);
  });

  test("the backend normalizes like the sidecar host", () => {
    assert.equal(configuredBackend({}), "metal");
    assert.equal(configuredBackend({ AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND: " Vulkan " }), "vulkan");
    assert.equal(configuredBackend({ AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND: "gles" }), "gl");
    assert.equal(configuredBackend({ AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND: "webgpu" }), "metal");
  });
});

describe("capability diagnostics", () => {
  test("a found sidecar reports its source, root and bounded configuration", async () => {
    const override = await stubAt(join(scratch, "diagnostics"));
    const { describeNativePreview } = await import("../native-preview-discovery.mjs");
    const report = await describeNativePreview({
      env: {
        AVENGINE_ANIMATOR_NATIVE_PREVIEW: override,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: examplesRoot,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND: "vulkan",
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_TIMEOUT_MS: "2500",
      },
      probe: false,
    });
    assert.equal(report.ok, true);
    assert.equal(report.sidecar.binary, await realpath(override));
    assert.equal(report.sidecar.source, "override");
    assert.equal(report.configuration.override, true);
    assert.equal(report.configuration.root, examplesRoot);
    assert.equal(report.configuration.root_usable, true);
    assert.equal(report.configuration.timeout_ms, 2500);
    assert.equal(report.configuration.timeout_error, null);
    assert.equal(report.configuration.backend, "vulkan");
    assert.equal(report.capabilities, null, "no probe was requested");
    assert.equal(report.error, null);
  });

  test("a missing sidecar and an invalid timeout stay explicit", async () => {
    const { describeNativePreview } = await import("../native-preview-discovery.mjs");
    const report = await describeNativePreview({
      env: {
        AVENGINE_ANIMATOR_NATIVE_PREVIEW: join(scratch, "absent"),
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_TIMEOUT_MS: "0",
      },
      probe: false,
    });
    assert.equal(report.ok, false);
    assert.equal(report.error.code, "native_preview_unavailable");
    assert.match(report.error.message, /executable file/);
    assert.match(report.configuration.timeout_error, /1\.\.120000/);
  });

  test("a probe reads the capability report from stdin", async () => {
    const override = await stubAt(join(scratch, "probe"));
    const answered = await probeSidecar({ binary: override });
    assert.equal(answered.ok, true);
    assert.equal(answered.capabilities.protocol, SIDECAR_PROTOCOL);
    assert.equal(answered.capabilities.name, SIDECAR_BIN_NAME);
  });

  test("the CLI prints one JSON report and refuses unknown arguments", async () => {
    const override = await stubAt(join(scratch, "cli"));
    const out = capturingSink();
    const err = capturingSink();
    const code = await nativePreviewDiagnosticsCli({
      env: { AVENGINE_ANIMATOR_NATIVE_PREVIEW: override },
      args: ["--no-probe"],
      stdout: out.stream,
      stderr: err.stream,
    });
    assert.equal(code, 0);
    assert.equal(err.chunks.length, 0);
    const report = JSON.parse(out.chunks.join(""));
    assert.equal(report.ok, true);
    assert.equal(report.sidecar.source, "override");

    const usage = capturingSink();
    const refused = await nativePreviewDiagnosticsCli({
      env: {},
      args: ["--unknown"],
      stdout: capturingSink().stream,
      stderr: usage.stream,
    });
    assert.equal(refused, 2);
    assert.match(usage.chunks.join(""), /unknown argument --unknown/);

    const missing = capturingSink();
    const failed = await nativePreviewDiagnosticsCli({
      env: { AVENGINE_ANIMATOR_NATIVE_PREVIEW: join(scratch, "absent") },
      args: ["--no-probe"],
      stdout: missing.stream,
      stderr: capturingSink().stream,
    });
    assert.equal(failed, 1);
    assert.equal(JSON.parse(missing.chunks.join("")).ok, false);
  });
});

const found = await resolveSidecar();
const available = found.ok;

describe("real textured PNG through stdio", () => {

  test("discovery finds the built sidecar without an override", { skip: !available && found.message }, () => {
    assert.equal(found.source, "build");
    assert.match(found.binary, /runs\/target\/debug\/avengine-animator-native-preview$/);
  });

  test("the capability probe enumerates adapters without rendering", { skip: !available && "no sidecar" }, async () => {
    const answered = await probeSidecar(found);
    assert.equal(answered.ok, true, answered.ok ? "" : answered.error.message);
    const capabilities = answered.capabilities;
    assert.equal(capabilities.protocol, SIDECAR_PROTOCOL);
    assert.equal(capabilities.name, SIDECAR_BIN_NAME);
    assert.equal(capabilities.png, "8-bit RGBA");
    assert.deepEqual(capabilities.framings, ["clip", "document"]);
    assert.equal(capabilities.limits.max_samples, 12);
    assert.ok(Array.isArray(capabilities.adapters));
    assert.ok(capabilities.adapters.length > 0, "the measured host enumerates an adapter");
    assert.equal(typeof capabilities.backend, "string");
  });

  test("the server renders a textured sheet with only the root configured", { skip: !available && "no sidecar" }, async () => {
    const document = await readFile(join(examplesRoot, "fabric/animator.ron"), "utf8");
    const request = (id, method, params) =>
      JSON.stringify(params === undefined ? { jsonrpc: "2.0", id, method } : { jsonrpc: "2.0", id, method, params });
    const input =
      [
        request(1, "initialize", { protocolVersion: "2025-06-18" }),
        request(2, "tools/call", { name: "animator_open", arguments: { content: document } }),
        request(3, "tools/call", {
          name: "animator_native_preview",
          arguments: { project: "fabric", clip: "breeze", times_s: [0.3, 0.6] },
        }),
      ].join("\n") + "\n";
    const env = { ...process.env, AVENGINE_ANIMATOR_MCP_BRIDGE: "" };
    // No override: the server has to find the sidecar itself, and discovery
    // must not read the current directory or any tool argument.
    delete env.AVENGINE_ANIMATOR_NATIVE_PREVIEW;
    env.AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT = examplesRoot;
    const result = spawnSync(process.execPath, [join(repoRoot, "animator/mcp/server.mjs")], {
      input,
      encoding: "utf8",
      timeout: 120_000,
      env,
    });
    assert.equal(result.status, 0, result.stderr);
    const messages = result.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const rendered = messages[2].result;
    assert.equal(rendered.isError, false, rendered.content[0].text);
    const body = JSON.parse(rendered.content[0].text);
    assert.equal(body.ok, true);
    assert.equal(body.revision, 0);
    assert.equal(body.framing, "clip");
    assert.deepEqual(body.times_s, [0.3, 0.6]);

    const image = rendered.content.find((item) => item?.type === "image");
    assert.ok(image, "the render returned one PNG image item");
    const bytes = Buffer.from(image.data, "base64");
    assert.ok(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
    const decoded = decodePng(bytes);
    assert.deepEqual([decoded.width, decoded.height], [512, 256]);

    // The decoded texture reached the GPU: both palette families and their
    // mixed edge pixels survived the render.
    let cream = 0;
    let navy = 0;
    for (let index = 0; index < decoded.pixels.length; index += 4) {
      if (decoded.pixels[index + 3] === 0) continue;
      const [r, g, b] = decoded.pixels.subarray(index, index + 3);
      if (r > 200 && g > 180 && b > 140) cream += 1;
      if (r < 80 && g < 80 && b < 120) navy += 1;
    }
    assert.ok(cream > 100, `cream family reached the GPU: ${cream} pixels`);
    assert.ok(navy > 100, `navy family reached the GPU: ${navy} pixels`);
    console.log(`native discovery: ${found.binary} (${found.source}), textured 512x256, cream ${cream} navy ${navy}`);
  });
});
