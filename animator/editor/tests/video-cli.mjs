// End-to-end animator video export: the production editor build served by the
// local launcher, its real browser bridge, the bundled Node MCP server and the
// agent download path (`npm run animator:call -- animator_export_video …
// --out`). Nothing here is mocked: the browser runs `src/video/exportVideo.ts`
// against the bundled Orbit project, the launcher relays the transfer through
// the bridge-only tool, and the CLI assembles and verifies the file on disk.
//
// Numeric metadata only: sizes, digests, container magic bytes and the CLI
// receipt line. The test never decodes an image, never opens a frame and never
// judges pixels; the encoder's own suites own frame content.
//
//   CHROMIUM_PATH=... NODE_PATH=... node tests/video-cli.mjs <evidence-dir>
//
// Prerequisites, all checked below and none produced by this test:
//   * `npm run build` in `animator/editor` so `dist/` is newer than `src/`,
//   * the bundled MCP server (or an explicit AVENGINE_ANIMATOR_MCP_BIN),
//   * the external Playwright Chromium named by CHROMIUM_PATH.
//
// Every session path is unique under the evidence directory, the launcher owns
// its own loopback port and a private IPC socket, and both are closed again.
//
// Caps: `compact` is 360 px at 24 fps for the 2 s Wave clip (48 frames).
// A cap smaller than the GIF header must still fail
// cleanly, so one such case is kept on purpose. MP4 is H.264 only: where the
// browser exposes no H.264 encoder the export must fail with an explicit
// `codec_unavailable` error and no file at all — never an AV1-in-MP4 or a
// silently substituted WebM.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolvePaths } from "../../launcher/build.mjs";
import { startAnimator } from "../../launcher/server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const EVIDENCE = process.argv[2];
assert(
  EVIDENCE,
  "Usage: node tests/video-cli.mjs <evidence-dir> (hold the produced files)",
);

/** The cap the compact preset has to meet for every required format. */
const COMPACT_BYTES = 300_000;
/**
 * Below the size of any GIF file, so the
 * refusal path stays covered: no file, no temp file, bounded error.
 */
const IMPOSSIBLE_BYTES = 1;
/** Per-export wall clock for the CLI process, above its own 180 s deadline. */
const CLI_TIMEOUT_MS = 300_000;

const paths = resolvePaths({ root: REPO_ROOT });
assert(
  existsSync(path.join(paths.editorDist, "index.html")),
  `no production editor build in ${paths.editorDist}: run \`npm run build\` in animator/editor`,
);
assert(
  existsSync(paths.mcpBin ?? paths.mcpServer),
  `missing MCP entry point: ${paths.mcpBin ?? paths.mcpServer}`,
);
assert(
  process.env.CHROMIUM_PATH,
  "CHROMIUM_PATH must name the Playwright headless Chromium",
);
assert(
  process.env.NODE_PATH,
  "NODE_PATH must expose the playwright package installed outside the checkout",
);

await fsp.mkdir(EVIDENCE, { recursive: true });
const outDir = path.join(EVIDENCE, "out");
await fsp.rm(outDir, { recursive: true, force: true });
await fsp.mkdir(outDir, { recursive: true });
// A unique per-run session: launcher socket, checkout root and any temp file.
const session = await fsp.mkdtemp(path.join(EVIDENCE, `session-${process.pid}-`));
const socketPath = path.join(session, "launcher.sock");

/** Newest mtime of the inputs `vite build` reads, in ms. */
async function newestSourceMtime() {
  const roots = [
    path.join(REPO_ROOT, "animator", "editor", "src"),
    path.join(REPO_ROOT, "animator", "editor", "index.html"),
    path.join(REPO_ROOT, "animator", "editor", "package.json"),
    path.join(REPO_ROOT, "animator", "editor", "vite.config.ts"),
  ];
  let newest = 0;
  const walk = async (target) => {
    const stat = await fsp.lstat(target).catch(() => null);
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const entry of await fsp.readdir(target)) {
        await walk(path.join(target, entry));
      }
      return;
    }
    newest = Math.max(newest, stat.mtimeMs);
  };
  for (const root of roots) await walk(root);
  return newest;
}

const source = await newestSourceMtime();
const built = (await fsp.stat(path.join(paths.editorDist, "index.html"))).mtimeMs;
assert(
  built >= source,
  `the production build (${paths.editorDist}) is older than animator/editor/src: run \`npm run build\` in animator/editor`,
);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

const MAGIC = {
  gif: (bytes) => {
    const head = bytes.subarray(0, 6).toString("latin1");
    return /^GIF8[79]a$/.test(head) ? head : undefined;
  },
  webm: (bytes) =>
    bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
      ? "1a45dfa3"
      : undefined,
  mp4: (bytes) => (bytes.subarray(4, 8).toString("latin1") === "ftyp" ? "ftyp" : undefined),
};
const MIME = { gif: "image/gif", webm: "video/webm", mp4: "video/mp4" };
/** A payload base64 run is far longer than any receipt field. */
const BASE64_RUN = /[A-Za-z0-9+/]{200,}={0,2}/;

/** One `npm run animator:call` invocation bound to this session's socket. */
function runCli(args, timeoutMs = CLI_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "npm",
      ["run", "animator:call", "--silent", "--", ...args],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          AVENGINE_ANIMATOR_LAUNCHER_SOCKET: socketPath,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(Error(`npm run animator:call exceeded ${timeoutMs} ms`));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

/** The receipt must be one JSON line and must never carry file bytes. */
function parseReceipt(run, label) {
  const lines = run.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(lines.length, 1, `${label}: stdout must be exactly one receipt line`);
  assert(!BASE64_RUN.test(run.stdout), `${label}: stdout carries no base64 payload`);
  const receipt = JSON.parse(lines[0]);
  assert.equal(receipt.ok, true, `${label}: receipt is ok`);
  return receipt;
}

const cases = [];
const problems = [];

async function record(entry) {
  cases.push(entry);
  console.log(
    Object.entries(entry)
      .map(([key, value]) => `${key}=${value}`)
      .join(" "),
  );
}

/** Run one export through the CLI; never throws, returns the raw process run. */
async function exportOnce({ format, maxBytes, label, clip = "wave", background = "#101820" }) {
  const out = path.join(outDir, `${label}.${format}`);
  const options = {
    clip,
    skin: null,
    format,
    preset: "compact",
    background,
    repeats: 1,
    ...(maxBytes === undefined ? {} : { maxBytes }),
  };
  const run = await runCli([
    "animator_export_video",
    JSON.stringify(options),
    "--out",
    out,
  ]);
  return { out, options, run, label };
}

/**
 * The MP4 sample entry, read from the container's own box structure rather
 * than by decoding a picture. H.264 is `avc1`; AV1-in-MP4 would be `av01`.
 * `fastStart: "in-memory"` puts `moov` before `mdat`, so a sample description
 * appearing before the media data is the file's real codec.
 */
function mp4VideoCodec(bytes) {
  const latin = bytes.toString("latin1");
  const mdat = latin.indexOf("mdat");
  const limit = mdat === -1 ? latin.length : mdat;
  const av01 = latin.indexOf("av01");
  return {
    avc1: latin.indexOf("avc1"),
    av01: av01 !== -1 && av01 < limit,
  };
}

/** Verify one successful download: receipt, size, digest, magic, no leftovers. */
async function verifySuccess({ out, options, run, label }, expectedCap) {
  assert.equal(run.signal, null, `${label}: the CLI was not killed`);
  assert.equal(
    run.code,
    0,
    `${label}: exit ${run.code}, stderr: ${run.stderr.trim().slice(0, 400)}`,
  );
  const receipt = parseReceipt(run, label);
  assert.equal(receipt.path, out, `${label}: receipt names the output path`);
  assert.equal(receipt.format, options.format, `${label}: receipt format`);
  assert.equal(receipt.preset, "compact", `${label}: receipt preset`);
  assert.equal(receipt.mime, MIME[options.format], `${label}: receipt mime`);
  assert.match(receipt.sha256, /^[0-9a-f]{64}$/, `${label}: lowercase hex digest`);

  const bytes = await fsp.readFile(out);
  assert.equal(bytes.length, receipt.bytes, `${label}: receipt size matches the file`);
  assert.equal(sha256(bytes), receipt.sha256, `${label}: digest matches the file`);
  assert(bytes.length > 0, `${label}: the file is not empty`);
  assert(
    bytes.length <= expectedCap,
    `${label}: ${bytes.length} bytes is within the ${expectedCap} byte cap`,
  );
  const magic = MAGIC[options.format](bytes);
  assert(magic, `${label}: container magic of ${options.format}`);
  if (options.format === "mp4") {
    const codec = mp4VideoCodec(bytes);
    assert.notEqual(codec.avc1, -1, `${label}: the MP4 sample entry is H.264 (avc1)`);
    assert.equal(codec.av01, false, `${label}: the MP4 sample entry is not AV1 (av01)`);
  }

  const leftovers = (await fsp.readdir(outDir)).filter((name) => name.endsWith(".part"));
  assert.deepEqual(leftovers, [], `${label}: no temp file is left behind`);

  await record({
    label,
    format: options.format,
    background: options.background,
    cap: expectedCap,
    bytes: bytes.length,
    magic,
    sha256: receipt.sha256,
    mime: receipt.mime,
    exit: run.code,
    file: out,
  });
}

/** Verify one clean refusal: non-zero exit, no file, bounded message, no bytes. */
async function verifyCapFailure({ out, run, label }, { format, maxBytes, code }) {
  assert.equal(run.code, 1, `${label}: exit 1, got ${run.code}`);
  assert.equal(run.stdout.trim(), "", `${label}: no receipt on stdout`);
  assert(!BASE64_RUN.test(run.stderr), `${label}: stderr carries no base64 payload`);
  assert(
    run.stderr.length < 2_000,
    `${label}: the error stays bounded (${run.stderr.length} bytes)`,
  );
  assert.match(
    run.stderr,
    new RegExp(code),
    `${label}: stderr names ${code}, got ${run.stderr.trim().slice(0, 400)}`,
  );
  await assert.rejects(fsp.stat(out), /ENOENT/, `${label}: no output file`);
  const leftovers = (await fsp.readdir(outDir)).filter((name) => name.endsWith(".part"));
  assert.deepEqual(leftovers, [], `${label}: no temp file is left behind`);
  const message = run.stderr.trim().replace(/\s+/g, " ");
  await record({
    label,
    format,
    cap: maxBytes,
    exit: run.code,
    error: message.slice(0, 240),
  });
}

/**
 * The only acceptable MP4 failure on a browser without H.264: an explicit
 * `codec_unavailable` error naming the codec requirement, no output file, no
 * temp file and no substitute format. A size refusal or an AV1 result is a real
 * failure here.
 */
async function verifyCodecUnavailable({ out, run, options, label }) {
  assert.equal(
    run.code,
    1,
    `${label}: exit 1 on an unavailable codec, got ${run.code} (${run.stderr.trim().slice(0, 300)})`,
  );
  assert.equal(run.stdout.trim(), "", `${label}: no receipt on stdout`);
  assert(!BASE64_RUN.test(run.stderr), `${label}: stderr carries no base64 payload`);
  assert(
    run.stderr.length < 2_000,
    `${label}: the error stays bounded (${run.stderr.length} bytes)`,
  );
  assert.match(
    run.stderr,
    /codec_unavailable/,
    `${label}: stderr names codec_unavailable, got ${run.stderr.trim().slice(0, 300)}`,
  );
  assert.match(
    run.stderr,
    /H\.264/,
    `${label}: stderr names the missing H.264 encoder, got ${run.stderr.trim().slice(0, 300)}`,
  );
  assert.doesNotMatch(
    run.stderr,
    /av01|AV1/,
    `${label}: no AV1 substitute was attempted, got ${run.stderr.trim().slice(0, 300)}`,
  );
  await assert.rejects(fsp.stat(out), /ENOENT/, `${label}: no output file`);
  const leftovers = (await fsp.readdir(outDir)).filter((name) => name.endsWith(".part"));
  assert.deepEqual(leftovers, [], `${label}: no temp file is left behind`);
  const files = (await fsp.readdir(outDir)).filter((name) => name !== `${label}.mp4`);
  assert(
    !files.some((name) => /\.(webm|gif|mp4)$/.test(name) && name.includes(label)),
    `${label}: no substitute container was produced`,
  );
  await record({
    label,
    format: options.format,
    background: options.background,
    skipped: "codec_unavailable",
    exit: run.code,
    error: run.stderr.trim().replace(/\s+/g, " ").slice(0, 240),
  });
}

const launcher = await startAnimator({
  distDir: paths.editorDist,
  mcpServer: paths.mcpServer,
  mcpBin: paths.mcpBin,
  checkoutRoot: session,
  port: 0,
  ipcSocket: socketPath,
  logger: (line) => {
    if (!line.includes("ipc error")) console.log(`launcher: ${line}`);
  },
});

let browser;
const pageErrors = [];
const offOriginRequests = [];
const requested = [];
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  // Any request leaving this loopback origin would be an upload, not an export.
  page.on("request", (request) => {
    const url = request.url();
    if (/^(data|blob|devtools|about):/i.test(url)) return;
    if (!url.startsWith(launcher.origin)) offOriginRequests.push(url);
    requested.push(url);
  });

  await page.goto(launcher.url);
  await page.locator(".stage canvas").waitFor();
  // The hover popover would overlap dialogue targets; hide only that surface.
  await page.addStyleTag({ content: ".animatorHint { display: none }" });

  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  const clip = page.getByLabel("Clip", { exact: true });
  const footer = () => page.locator("footer").innerText();

  // The launcher injects its marker, so the editor connects by itself through
  // POST /__animator/session: no port, secret or URL parameter from this test.
  await page.locator('.connection[data-state="connected"]').waitFor();
  assert.equal(await launcher.bridgeState(), "ready");

  // Open the bundled Orbit project through the normal Help dialogue.
  await click("Help");
  await page.locator(".helpList button").filter({ hasText: /Orbit:/ }).click();
  await click("Open Orbit example");
  await page.locator('footer .documentName[title="orbit.ron"]').waitFor();
  await clip.waitFor();
  await page.waitForFunction(
    () => document.querySelector('select[aria-label="Clip"]')?.value === "wave",
  );
  assert.equal(await clip.inputValue(), "wave");
  assert.doesNotMatch(await footer(), /missing|Cannot/, "the Orbit project loaded");
  const documentBefore = await footer();

  // Every case runs even when an earlier one fails, so one run yields the whole
  // picture; the failures are raised together below. `compact` is 360 px at
  // 24 fps; the GIF threshold is met by the encoder's own ladder, so a required
  // format that exceeds the cap is a real failure, not a budget note.
  const attempts = [
    {
      format: "gif",
      maxBytes: COMPACT_BYTES,
      cap: COMPACT_BYTES,
      label: "orbit-wave-compact-gif-opaque",
    },
    {
      format: "webm",
      maxBytes: COMPACT_BYTES,
      cap: COMPACT_BYTES,
      label: "orbit-wave-compact-webm-opaque",
    },
    {
      format: "webm",
      maxBytes: COMPACT_BYTES,
      cap: COMPACT_BYTES,
      label: "orbit-wave-compact-webm-alpha",
      background: "transparent",
    },
    {
      format: "mp4",
      maxBytes: COMPACT_BYTES,
      cap: COMPACT_BYTES,
      label: "orbit-wave-compact-mp4-opaque",
    },
  ];
  for (const attempt of attempts) {
    const pending = await exportOnce(attempt);
    // MP4 is H.264 only. Where Chromium exposes no H.264 encoder the export must
    // say so explicitly and produce nothing; a different container or AV1 is
    // never an acceptable substitute.
    if (attempt.format === "mp4" && pending.run.code !== 0) {
      try {
        await verifyCodecUnavailable(pending);
      } catch (error) {
        problems.push(`mp4 compact: ${error.message}`);
      }
      continue;
    }
    try {
      await verifySuccess(pending, attempt.cap);
    } catch (error) {
      problems.push(`${attempt.format} compact: ${error.message}`);
      await record({
        label: attempt.label,
        format: attempt.format,
        background: attempt.background ?? "#101820",
        cap: attempt.cap,
        failed: error.message.replace(/\s+/g, " ").slice(0, 200),
      });
    }
  }

  // A cap below every attempt's output must fail cleanly: exit 1, no file, no
  // temp file, and a bounded message that names the reason without any payload
  // bytes.
  try {
    await verifyCapFailure(
      await exportOnce({
        format: "gif",
        maxBytes: IMPOSSIBLE_BYTES,
        label: "orbit-wave-cap-refused",
      }),
      { format: "gif", maxBytes: IMPOSSIBLE_BYTES, code: "size_limit_exceeded" },
    );
  } catch (error) {
    problems.push(`gif cap refusal: ${error.message}`);
  }

  // The export is read-only: the document revision and selection are unchanged,
  // the page raised no error and nothing left the loopback origin.
  assert.equal(await footer(), documentBefore, "the export left the document unchanged");
  assert.equal(await clip.inputValue(), "wave", "the export left the selection unchanged");
  assert.deepEqual(pageErrors, [], `no page error: ${pageErrors.join(" | ")}`);
  assert.deepEqual(offOriginRequests, [], "no request left the launcher origin");
  assert.equal(await launcher.bridgeState(), "ready", "the bridge survived every transfer");
  const webgpuBuilt = existsSync(path.join(paths.editorDist, "webgpu", "manifest.json"));
  if (webgpuBuilt) {
    assert(
      requested.some((url) => url.includes("/webgpu/manifest.json")),
      "the built WebGPU package was resolved for the video export",
    );
  }

  const evidence = {
    origin: launcher.origin,
    socket: socketPath,
    mcpServer: paths.mcpBin ? null : paths.mcpServer,
    mcpBin: paths.mcpBin,
    dist: paths.editorDist,
    bridge: await launcher.bridgeState(),
    webgpuBuilt,
    cases,
    problems,
  };
  await fsp.writeFile(
    path.join(EVIDENCE, "receipts.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  console.log(`Evidence written to ${EVIDENCE}`);
  assert.deepEqual(problems, [], `export failures:\n${problems.join("\n")}`);
} finally {
  await browser?.close().catch(() => {});
  await launcher.close().catch(() => {});
  await fsp.rm(session, { recursive: true, force: true });
}
