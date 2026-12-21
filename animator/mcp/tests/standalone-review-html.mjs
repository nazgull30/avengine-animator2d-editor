// End-to-end acceptance for the standalone `animator_export_html` tool.
//
// Every case drives the shipped `server.mjs` process through the standard
// newline-delimited JSON-RPC text client in `stdio-client.mjs`, with real
// repository projects and textures below the configured project root and the
// built WebGL2 package discovered through production outputs (or an explicit
// trusted host override). Nothing here mocks the assembly boundary or builds
// Rust/WebAssembly.
//
// Covered:
//   1. capabilities/discovery reports the live-WASM-only surface, exact
//      limits, write state, the extractable warning and the real package
//      hashes of the adapter and WebGL2 renderer, without host paths;
//   2. a current dirty snapshot from a real project exports the patched
//      revision through the `wasm` alias, embeds the edited document and the
//      explicit clip camera, keeps the file on disk untouched and leaves the
//      session dirty at the same revision;
//   3. two ordered real projects with selected clips, labels and holds export
//      through the auto-fit camera provider, keep project order and clip order,
//      return compact hashed results, paginate `result` by cursor and embed a
//      valid interactive deck with matching payload digests;
//   4. cooperative cancellation stops a real export, preserves a previous
//      target and leaves no staging file;
//   5. unsupported modes, stale revisions, missing textures and existing
//      targets fail cleanly and preserve the previous target, and strict
//      scoped editing refuses the export with `unscoped_write`;
//   6. inputs and the open dirty session are unchanged after all exports.
//
// Example outputs and compact receipts are saved under `runs/review-mcp/`
// unless AVENGINE_ANIMATOR_REVIEW_OUT_DIR selects an isolated directory.
// Run with: node --test animator/mcp/tests/standalone-review-html.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { after, before, describe, test } from "node:test";

import { parseEmbeddedDeck } from "../../review/core/safe-json.mjs";
import {
  WEBGL2_PACKAGE_ENV,
  requireTestWebgl2Dir,
} from "../../review/tests/webgl2-package.mjs";
import { openMcpServer, repoRoot } from "./stdio-client.mjs";

const ROOT = await realpath(repoRoot);
const WEBGL2_PACKAGE = requireTestWebgl2Dir({ env: process.env, root: ROOT });
const REVIEW_DIR = resolve(
  ROOT,
  process.env.AVENGINE_ANIMATOR_REVIEW_OUT_DIR || "runs/review-mcp",
);
const REVIEW_REL = relative(ROOT, REVIEW_DIR).split(sep).join("/");
assert.ok(
  REVIEW_REL && !REVIEW_REL.startsWith("../") && REVIEW_REL !== ".." && !REVIEW_REL.startsWith("/"),
  "AVENGINE_ANIMATOR_REVIEW_OUT_DIR must resolve below the repository root",
);
const TEMP_REL = `${REVIEW_REL}/.tmp-acceptance-${process.pid}`;
const TEMP_ABS = join(ROOT, TEMP_REL);
const ENV = {
  AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: ROOT,
  [WEBGL2_PACKAGE_ENV]: WEBGL2_PACKAGE,
};
const FABRIC = "examples/fabric/animator.ron";
const RIBBON = "examples/ribbon/animator.ron";
const MIX = "examples/mix-and-match/animator.ron";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fileSha(relative) {
  return sha256(await readFile(join(ROOT, relative)));
}

/** Call one tool and decode the canonical JSON envelope from its text content. */
async function invoke(server, name, args) {
  const result = await server.callRaw(name, args);
  assert.ok(result && Array.isArray(result.content), `${name} must return content`);
  assert.equal(result.content[0].type, "text");
  return { isError: result.isError === true, body: JSON.parse(result.content[0].text) };
}

function assertNoHostPath(value, label) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  assert.ok(!text.includes(ROOT), `${label} must not leak the configured project root`);
  assert.ok(!text.includes(TEMP_ABS), `${label} must not leak a staging path`);
}

function assertCompact(value, label) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  assert.ok(!/<!doctype\s+html/i.test(text), `${label} must not embed the HTML document`);
  assert.ok(!/data-payload=/.test(text), `${label} must not embed player payloads`);
  assert.ok(!/[A-Za-z0-9+/]{200,}={0,2}/.test(text), `${label} must not embed base64 data`);
}

async function assertNoStaging(directory) {
  const entries = await readdir(directory);
  assert.ok(
    !entries.some((name) => name.endsWith(".tmp")),
    `staging temporary file remained in ${directory}`,
  );
}

let server;
let inputDigests;
let strictServer;

before(async () => {
  await mkdir(REVIEW_DIR, { recursive: true });
  await mkdir(TEMP_ABS, { recursive: true });
  inputDigests = {
    fabric: await fileSha(FABRIC),
    ribbon: await fileSha(RIBBON),
    mix: await fileSha(MIX),
  };
  server = await openMcpServer({ env: ENV });
});

after(async () => {
  try {
    if (strictServer) await strictServer.close();
  } catch {
    // The strict server may already be closed by its test.
  }
  try {
    if (server) await server.close();
  } catch {
    // The main server may already have exited after a failed test.
  }
  await rm(TEMP_ABS, { recursive: true, force: true });
});

describe("standalone animator_export_html acceptance", () => {
  test("capabilities discovers the live WASM surface, limits and real package hashes", { timeout: 60000 }, async () => {
    const { isError, body } = await invoke(server, "animator_export_html", {
      operation: "capabilities",
    });
    assert.equal(isError, false, JSON.stringify(body));
    assert.equal(body.tool, "animator_export_html");
    assert.deepEqual(body.operations, ["capabilities", "export", "status", "cancel", "result"]);
    assert.deepEqual(body.modes, { interactive: true, gif: false, wasmAlias: "interactive" });
    assert.deepEqual(body.format, {
      format: "avengine.animator.review",
      version: 1,
      wire: 1,
    });
    assert.deepEqual(body.write, {
      enabled: true,
      configured: true,
      strictScopedEditing: false,
    });
    assert.equal(body.limits.maxProjects, 32);
    assert.equal(body.limits.maxTotalClips, 512);
    assert.equal(body.limits.maxSide, 2048);
    assert.equal(body.limits.maxPixels, 4194304);
    assert.equal(body.limits.maxHtmlBytes, 256 * 1024 * 1024);
    assert.equal(body.limits.maxConcurrentJobs, 2);
    assert.equal(body.limits.jobTtlMs, 900000);
    assert.equal(body.limits.maxJobRuntimeMs, 600000);
    assert.deepEqual(body.options.cameraFits, ["artwork", "document", "explicit"]);
    assert.deepEqual(body.options.modes, ["interactive", "wasm"]);
    assert.ok(body.warnings.some((warning) => warning.code === "interactive_extractable"));

    assert.equal(body.runtime.available, true);
    assert.equal(body.runtime.profile, "webgpu-then-webgl2");
    assert.equal(body.runtime.webgl2Required, true);
    assert.deepEqual(
      body.runtime.packages.map((entry) => entry.id),
      ["adapter", "render-webgl2"],
    );

    const adapterBytes = await readFile(
      join(ROOT, "animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm"),
    );
    const rendererBytes = await readFile(
      join(WEBGL2_PACKAGE, "avengine_animator_wasm_render_bg.wasm"),
    );
    assert.equal(body.runtime.packages[0].bytes, adapterBytes.byteLength);
    assert.equal(body.runtime.packages[0].sha256, sha256(adapterBytes));
    assert.equal(body.runtime.packages[1].bytes, rendererBytes.byteLength);
    assert.equal(body.runtime.packages[1].sha256, sha256(rendererBytes));
    assert.ok(body.runtime.glue.bytes > 0);
    assert.match(body.runtime.glue.sha256, /^[0-9a-f]{64}$/);

    assertNoHostPath(body, "capabilities");
    await writeFile(join(REVIEW_DIR, "capabilities.json"), `${JSON.stringify(body, null, 2)}\n`);
  });

  test("current dirty snapshot exports the patched revision and preserves the file and session", { timeout: 120000 }, async () => {
    const opened = await invoke(server, "animator_project", {
      operation: "open",
      path: FABRIC,
    });
    assert.equal(opened.isError, false, JSON.stringify(opened.body));
    assert.equal(opened.body.revision, 0);

    const patch = await invoke(server, "animator_patch", {
      base_revision: 0,
      operations: [
        {
          op: "update",
          kind: "node",
          id: "root",
          fields: {
            local: {
              translation: { x: 25, y: 0 },
              rotation_rad: 0,
              scale: { x: 1, y: 1 },
            },
          },
        },
      ],
    });
    assert.equal(patch.isError, false, JSON.stringify(patch.body));
    assert.equal(patch.body.revision, 1);

    const context = await invoke(server, "animator_project", { operation: "context" });
    assert.equal(context.isError, false, JSON.stringify(context.body));
    assert.equal(context.body.dirty, true);
    assert.equal(context.body.revision, 1);
    assert.equal(context.body.saved_revision, 0);
    assert.equal(context.body.path, FABRIC);

    const staleRel = `${TEMP_REL}/stale-target.html`;
    await writeFile(join(ROOT, staleRel), "KEEP-STALE");
    const stale = await invoke(server, "animator_export_html", {
      operation: "export",
      source: "current",
      base_revision: 0,
      output: staleRel,
      overwrite: true,
      wait_ms: 60000,
    });
    assert.equal(stale.isError, true, JSON.stringify(stale.body));
    assert.equal(stale.body.error.code, "stale_revision");
    assert.equal(stale.body.error.expected, 0);
    assert.equal(stale.body.error.actual, 1);
    assert.equal(await readFile(join(ROOT, staleRel), "utf8"), "KEEP-STALE");
    assertNoHostPath(stale.body, "stale refusal");

    const outputRel = `${REVIEW_REL}/current-dirty.html`;
    const exported = await invoke(server, "animator_export_html", {
      operation: "export",
      source: "current",
      mode: "wasm",
      base_revision: 1,
      clips: [
        { id: "breeze", label: "Breeze dirty", holdMs: 125, looping: false },
        { id: "gust", label: "Gust dirty", holdMs: 0, looping: true },
      ],
      title: "Current dirty snapshot",
      language: "en",
      background: "#f1eee6",
      capture: {
        width: 640,
        height: 480,
        fps: 10,
        camera: {
          scope: "clip",
          fit: "explicit",
          explicit: { scale: 1.5, originPx: [320, 240] },
        },
      },
      player: { loopDefault: false },
      output: outputRel,
      overwrite: true,
      wait_ms: 60000,
    });
    assert.equal(exported.isError, false, JSON.stringify(exported.body));
    const result = exported.body;
    assert.equal(result.ok, true);
    assert.equal(result.state, "done");
    assert.equal(result.mode, "interactive", "the wasm alias normalizes to interactive");
    assert.equal(result.format, "avengine.animator.review");
    assert.equal(result.version, 1);
    assert.equal(result.output.path, outputRel);
    assert.deepEqual(result.projects, [
      {
        id: "p0",
        name: "Fabric",
        revision: 1,
        documentSha256: result.projects[0].documentSha256,
        clipCount: 2,
        textures: 1,
      },
    ]);
    assert.match(result.projects[0].documentSha256, /^[0-9a-f]{64}$/);
    assert.notEqual(result.projects[0].documentSha256, inputDigests.fabric);
    assert.deepEqual(result.counts, { projects: 1, clips: 2, frames: 0, textures: 1 });
    assert.equal(result.capture.width, 640);
    assert.equal(result.capture.height, 480);
    assert.equal(result.capture.fps, 10);
    assert.equal(result.capture.stepMs, 100);
    assert.deepEqual(result.capture.camera, {
      scope: "clip",
      fit: "explicit",
      paddingPx: 16,
      explicit: { scale: 1.5, originPx: [320, 240] },
    });
    assert.deepEqual(
      result.durations.map((entry) => ({
        projectId: entry.projectId,
        clipId: entry.clipId,
        label: entry.label,
        durationMs: entry.durationMs,
        holdMs: entry.holdMs,
        looping: entry.looping,
        still: entry.still,
        camera: entry.camera,
      })),
      [
        {
          projectId: "p0",
          clipId: "breeze",
          label: "Breeze dirty",
          durationMs: 2000,
          holdMs: 125,
          looping: false,
          still: false,
          camera: { scale: 1.5, originPx: [320, 240] },
        },
        {
          projectId: "p0",
          clipId: "gust",
          label: "Gust dirty",
          durationMs: 1000,
          holdMs: 0,
          looping: true,
          still: false,
          camera: { scale: 1.5, originPx: [320, 240] },
        },
      ],
    );
    assert.ok(result.warnings.some((warning) => warning.code === "interactive_extractable"));
    assert.deepEqual(result.runtime, {
      profile: "webgpu-then-webgl2",
      jsonAdapter: "committed-pkg",
      packages: ["adapter", "render-webgl2"],
      glue: "rt-glue-js",
    });

    const outputAbs = join(ROOT, outputRel);
    const htmlBytes = await readFile(outputAbs);
    assert.equal(result.output.bytes, htmlBytes.byteLength);
    assert.equal(result.output.sha256, sha256(htmlBytes));
    assert.equal((await stat(outputAbs)).size, htmlBytes.byteLength);
    const html = htmlBytes.toString("utf8");
    assert.ok(html.includes('id="review-deck"'));
    assert.ok(!html.includes("<!--REVIEW_"));
    assertNoHostPath(html, "current exported HTML");
    assertCompact(result, "current compact result");

    const { deck, payloads } = parseEmbeddedDeck(html);
    assert.equal(deck.mode, "interactive");
    assert.equal(deck.title, "Current dirty snapshot");
    assert.equal(deck.projects.length, 1);
    const project = deck.projects[0];
    assert.equal(project.id, "p0");
    assert.equal(project.name, "Fabric");
    assert.equal(project.source.kind, "editor-current");
    assert.equal(project.source.path, null);
    assert.equal(project.source.revision, 1);
    assert.equal(project.source.documentFormat, "json");
    assert.equal(project.source.documentSha256, result.projects[0].documentSha256);
    assert.equal(project.document.format, "json");
    assert.equal(project.document.payload, "p0-doc");
    assert.deepEqual(
      project.clips.map((clip) => [clip.id, clip.label, clip.holdMs, clip.looping, clip.camera]),
      [
        ["breeze", "Breeze dirty", 125, false, { scale: 1.5, originPx: [320, 240] }],
        ["gust", "Gust dirty", 0, true, { scale: 1.5, originPx: [320, 240] }],
      ],
    );
    assert.equal(project.textures.length, 1);
    assert.equal(project.textures[0].asset, "fabric");
    assert.equal(project.textures[0].mime, "image/png");

    const documentBytes = payloads.get(project.document.payload);
    assert.ok(documentBytes instanceof Uint8Array);
    assert.equal(sha256(documentBytes), project.source.documentSha256);
    const document = JSON.parse(new TextDecoder("utf-8").decode(documentBytes));
    assert.equal(document.name, "Fabric");
    const rootNode = document.skeleton.nodes.find((node) => node.id === "root");
    assert.ok(rootNode, "patched root node must be present in the embedded document");
    assert.equal(rootNode.local.translation.x, 25);
    assert.equal(rootNode.local.translation.y, 0);

    for (const entry of deck.payloads) {
      const bytes = payloads.get(entry.id);
      assert.ok(bytes instanceof Uint8Array, `missing embedded payload ${entry.id}`);
      assert.equal(bytes.byteLength, entry.byteLength, `payload length ${entry.id}`);
      assert.equal(sha256(bytes), entry.sha256, `payload sha256 ${entry.id}`);
    }
    assert.equal(deck.payloads.length, payloads.size);
    assert.ok(!JSON.stringify(deck).includes("gif"));

    const afterContext = await invoke(server, "animator_project", { operation: "context" });
    assert.equal(afterContext.isError, false, JSON.stringify(afterContext.body));
    assert.equal(afterContext.body.dirty, true);
    assert.equal(afterContext.body.revision, 1);
    assert.equal(afterContext.body.saved_revision, 0);
    assert.equal(afterContext.body.path, FABRIC);
    assert.equal(await fileSha(FABRIC), inputDigests.fabric);

    await writeFile(
      join(REVIEW_DIR, "current-dirty.result.json"),
      `${JSON.stringify(result, null, 2)}\n`,
    );
  });

  test("two ordered real projects export selected clips, auto-fit cameras, status and paged results", { timeout: 120000 }, async () => {
    const outputRel = `${REVIEW_REL}/two-projects.html`;
    const started = await invoke(server, "animator_export_html", {
      operation: "export",
      source: "projects",
      mode: "interactive",
      projects: [
        {
          path: RIBBON,
          id: "ribbon",
          name: "Ribbon",
          clips: [{ id: "travel", label: "Travel review", holdMs: 200, looping: false }],
        },
        {
          path: FABRIC,
          id: "fabric",
          name: "Fabric",
          clips: [
            { id: "gust", label: "Gust review", holdMs: 150, looping: false },
            "breeze",
          ],
        },
      ],
      title: "Review acceptance",
      language: "ru",
      background: "#101820",
      capture: {
        width: 640,
        height: 480,
        fps: 10,
        camera: { scope: "project", fit: "artwork" },
      },
      player: { defaultProject: "fabric", defaultClip: "gust", loopDefault: false },
      output: outputRel,
      overwrite: true,
      wait_ms: 0,
    });
    assert.equal(started.isError, false, JSON.stringify(started.body));
    const jobId = started.body.job_id;
    assert.match(jobId, /^rv-/);
    assert.ok(["queued", "running"].includes(started.body.state));
    assert.ok(started.body.progress && typeof started.body.progress.phase === "string");
    assertNoHostPath(started.body, "started export");

    const status = await invoke(server, "animator_export_html", {
      operation: "status",
      job_id: jobId,
      wait_ms: 90000,
    });
    assert.equal(status.isError, false, JSON.stringify(status.body));
    assert.equal(status.body.job_id, jobId);
    assert.equal(status.body.state, "done");
    const result = status.body.result;
    assert.equal(result.format, "avengine.animator.review");
    assert.equal(result.version, 1);
    assert.equal(result.mode, "interactive");
    assert.equal(result.output.path, outputRel);
    assert.deepEqual(
      result.projects.map((project) => [project.id, project.name, project.revision, project.clipCount, project.textures]),
      [
        ["ribbon", "Ribbon", 0, 1, 3],
        ["fabric", "Fabric", 0, 2, 1],
      ],
    );
    assert.equal(result.projects[0].documentSha256, inputDigests.ribbon);
    assert.equal(result.projects[1].documentSha256, inputDigests.fabric);
    assert.deepEqual(result.counts, { projects: 2, clips: 3, frames: 0, textures: 4 });
    assert.equal(result.capture.width, 640);
    assert.equal(result.capture.height, 480);
    assert.equal(result.capture.fps, 10);
    assert.equal(result.capture.stepMs, 100);
    assert.deepEqual(result.capture.camera, {
      scope: "project",
      fit: "artwork",
      paddingPx: 16,
      explicit: null,
    });

    const durations = result.durations;
    assert.deepEqual(
      durations.map((entry) => [
        entry.projectId,
        entry.clipId,
        entry.label,
        entry.durationMs,
        entry.holdMs,
        entry.looping,
        entry.still,
      ]),
      [
        ["ribbon", "travel", "Travel review", 4000, 200, false, false],
        ["fabric", "gust", "Gust review", 1000, 150, false, false],
        ["fabric", "breeze", "Breeze", 2000, 0, true, false],
      ],
    );
    for (const entry of durations) {
      assert.ok(Number.isFinite(entry.camera.scale) && entry.camera.scale > 0);
      assert.equal(entry.camera.originPx.length, 2);
      assert.ok(entry.camera.originPx.every((value) => Number.isFinite(value)));
    }
    assert.deepEqual(durations[1].camera, durations[2].camera, "project scope shares one camera per project");
    assert.ok(result.warnings.some((warning) => warning.code === "interactive_extractable"));
    assert.deepEqual(result.runtime, {
      profile: "webgpu-then-webgl2",
      jsonAdapter: "committed-pkg",
      packages: ["adapter", "render-webgl2"],
      glue: "rt-glue-js",
    });

    const outputAbs = join(ROOT, outputRel);
    const htmlBytes = await readFile(outputAbs);
    assert.equal(result.output.bytes, htmlBytes.byteLength);
    assert.equal(result.output.sha256, sha256(htmlBytes));
    assert.equal((await stat(outputAbs)).size, htmlBytes.byteLength);
    const html = htmlBytes.toString("utf8");
    assert.ok(html.includes('id="review-deck"'));
    assert.ok(!html.includes("<!--REVIEW_"));
    assertNoHostPath(html, "multi-project exported HTML");
    assertCompact(result, "multi-project compact result");

    const { deck, payloads } = parseEmbeddedDeck(html);
    assert.equal(deck.mode, "interactive");
    assert.equal(deck.title, "Review acceptance");
    assert.equal(deck.language, "ru");
    assert.equal(deck.background, "#101820");
    assert.deepEqual(
      deck.projects.map((project) => [project.id, project.name, project.source.path, project.source.kind]),
      [
        ["ribbon", "Ribbon", RIBBON, "mcp-project"],
        ["fabric", "Fabric", FABRIC, "mcp-project"],
      ],
    );
    assert.equal(deck.projects[0].source.documentSha256, inputDigests.ribbon);
    assert.equal(deck.projects[1].source.documentSha256, inputDigests.fabric);
    assert.deepEqual(
      deck.projects[0].clips.map((clip) => [clip.id, clip.label, clip.holdMs, clip.looping, clip.camera]),
      [["travel", "Travel review", 200, false, durations[0].camera]],
    );
    assert.deepEqual(
      deck.projects[1].clips.map((clip) => [clip.id, clip.label, clip.holdMs, clip.looping, clip.camera]),
      [
        ["gust", "Gust review", 150, false, durations[1].camera],
        ["breeze", "Breeze", 0, true, durations[2].camera],
      ],
    );
    assert.deepEqual(deck.projects[0].document.format, "ron");
    assert.deepEqual(deck.projects[1].document.format, "ron");
    assert.deepEqual(
      deck.runtime.packages.map((entry) => entry.id),
      ["adapter", "render-webgl2"],
    );
    assert.equal(deck.runtime.glue, "rt-glue-js");
    assert.equal(deck.player.defaultProject, "fabric");
    assert.equal(deck.player.defaultClip, "gust");
    assert.equal(deck.player.loopDefault, false);
    for (const entry of deck.payloads) {
      const bytes = payloads.get(entry.id);
      assert.ok(bytes instanceof Uint8Array, `missing embedded payload ${entry.id}`);
      assert.equal(bytes.byteLength, entry.byteLength, `payload length ${entry.id}`);
      assert.equal(sha256(bytes), entry.sha256, `payload sha256 ${entry.id}`);
    }
    assert.equal(deck.payloads.length, payloads.size);
    const ribbonDocument = new TextDecoder("utf-8").decode(payloads.get(deck.projects[0].document.payload));
    const fabricDocument = new TextDecoder("utf-8").decode(payloads.get(deck.projects[1].document.payload));
    assert.ok(ribbonDocument.includes("Ribbon"));
    assert.ok(fabricDocument.includes("Fabric"));
    assert.ok(!JSON.stringify(deck).includes("gif"));

    const pageOne = await invoke(server, "animator_export_html", {
      operation: "result",
      job_id: jobId,
      cursor: 0,
      limit: 1,
    });
    assert.equal(pageOne.isError, false, JSON.stringify(pageOne.body));
    assert.equal(pageOne.body.state, "done");
    assert.deepEqual(pageOne.body.result.durations.map((entry) => entry.clipId), ["travel"]);
    assert.deepEqual(pageOne.body.result.durationPage, {
      cursor: 0,
      limit: 1,
      total: 3,
      nextCursor: 1,
    });
    assertCompact(pageOne.body, "paged result one");
    assertNoHostPath(pageOne.body, "paged result one");

    const pageTwo = await invoke(server, "animator_export_html", {
      operation: "result",
      job_id: jobId,
      cursor: 1,
      limit: 1,
    });
    assert.equal(pageTwo.isError, false, JSON.stringify(pageTwo.body));
    assert.deepEqual(pageTwo.body.result.durations.map((entry) => entry.clipId), ["gust"]);
    assert.deepEqual(pageTwo.body.result.durationPage, {
      cursor: 1,
      limit: 1,
      total: 3,
      nextCursor: 2,
    });

    const pageThree = await invoke(server, "animator_export_html", {
      operation: "result",
      job_id: jobId,
      cursor: 2,
      limit: 1,
    });
    assert.equal(pageThree.isError, false, JSON.stringify(pageThree.body));
    assert.deepEqual(pageThree.body.result.durations.map((entry) => entry.clipId), ["breeze"]);
    assert.deepEqual(pageThree.body.result.durationPage, {
      cursor: 2,
      limit: 1,
      total: 3,
      nextCursor: null,
    });

    await writeFile(
      join(REVIEW_DIR, "two-projects.result.json"),
      `${JSON.stringify({ job_id: jobId, state: "done", result: pageOne.body.result }, null, 2)}\n`,
    );
    await assertNoStaging(REVIEW_DIR);
    await assertNoStaging(TEMP_ABS);
  });

  test("cancelling a running export preserves the previous target and leaves no staging file", { timeout: 60000 }, async () => {
    const targetRel = `${TEMP_REL}/cancel-target.html`;
    const targetAbs = join(ROOT, targetRel);
    await writeFile(targetAbs, "KEEP-CANCEL");

    const started = await invoke(server, "animator_export_html", {
      operation: "export",
      source: "projects",
      projects: [{ path: MIX }],
      output: targetRel,
      overwrite: true,
      wait_ms: 0,
    });
    assert.equal(started.isError, false, JSON.stringify(started.body));
    const jobId = started.body.job_id;
    assert.ok(["queued", "running"].includes(started.body.state));

    const cancelled = await invoke(server, "animator_export_html", {
      operation: "cancel",
      job_id: jobId,
    });
    assert.equal(cancelled.isError, false, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.state, "cancelled");
    assert.equal(cancelled.body.cancelled, true);

    const again = await invoke(server, "animator_export_html", {
      operation: "cancel",
      job_id: jobId,
    });
    assert.equal(again.isError, false, JSON.stringify(again.body));
    assert.equal(again.body.state, "cancelled");
    assert.equal(again.body.cancelled, true);

    const status = await invoke(server, "animator_export_html", {
      operation: "status",
      job_id: jobId,
      wait_ms: 10000,
    });
    assert.equal(status.isError, false, JSON.stringify(status.body));
    assert.equal(status.body.state, "cancelled");
    assert.equal(status.body.error.code, "cancelled");
    assertNoHostPath(status.body, "cancelled status");

    assert.equal(await readFile(targetAbs, "utf8"), "KEEP-CANCEL");
    await assertNoStaging(REVIEW_DIR);
    await assertNoStaging(TEMP_ABS);
  });

  test("failures refuse without publishing, preserve the target and keep private state clean", { timeout: 120000 }, async () => {
    const unsupportedRel = `${TEMP_REL}/unsupported.html`;
    const unsupported = await invoke(server, "animator_export_html", {
      operation: "export",
      source: "projects",
      mode: "gif",
      projects: [{ path: FABRIC }],
      output: unsupportedRel,
      overwrite: true,
      wait_ms: 60000,
    });
    assert.equal(unsupported.isError, true, JSON.stringify(unsupported.body));
    assert.equal(unsupported.body.error.code, "unsupported_mode");
    await assert.rejects(stat(join(ROOT, unsupportedRel)));

    const existsRel = `${TEMP_REL}/exists.html`;
    const existsAbs = join(ROOT, existsRel);
    await writeFile(existsAbs, "KEEP-EXISTS");
    const exists = await invoke(server, "animator_export_html", {
      operation: "export",
      source: "projects",
      projects: [{ path: FABRIC }],
      output: existsRel,
      wait_ms: 0,
    });
    assert.equal(exists.isError, true, JSON.stringify(exists.body));
    assert.equal(exists.body.error.code, "target_exists");
    assert.equal(await readFile(existsAbs, "utf8"), "KEEP-EXISTS");

    const brokenRel = `${TEMP_REL}/broken`;
    await mkdir(join(ROOT, brokenRel), { recursive: true });
    await cp(join(ROOT, FABRIC), join(ROOT, brokenRel, "animator.ron"));
    const failureRel = `${TEMP_REL}/failure-target.html`;
    const failureAbs = join(ROOT, failureRel);
    await writeFile(failureAbs, "KEEP-FAILURE");
    const missing = await invoke(server, "animator_export_html", {
      operation: "export",
      source: "projects",
      projects: [{ path: `${brokenRel}/animator.ron` }],
      output: failureRel,
      overwrite: true,
      wait_ms: 60000,
    });
    assert.equal(missing.isError, true, JSON.stringify(missing.body));
    assert.equal(missing.body.error.code, "missing_texture");
    assert.equal(missing.body.error.projectId, "p0");
    assert.equal(missing.body.error.asset, "fabric");
    assert.equal(await readFile(failureAbs, "utf8"), "KEEP-FAILURE");
    assertNoHostPath(missing.body, "missing texture failure");
    await assertNoStaging(REVIEW_DIR);
    await assertNoStaging(TEMP_ABS);
  });

  test("strict scoped editing refuses capabilities write and export without touching files", { timeout: 60000 }, async () => {
    strictServer = await openMcpServer({
      env: { ...ENV, AVENGINE_ANIMATOR_MCP_SCOPED_EDITING: "1" },
    });
    try {
      const caps = await invoke(strictServer, "animator_export_html", {
        operation: "capabilities",
      });
      assert.equal(caps.isError, false, JSON.stringify(caps.body));
      assert.deepEqual(caps.body.write, {
        enabled: false,
        configured: true,
        strictScopedEditing: true,
        code: "unscoped_write",
      });

      const targetRel = `${TEMP_REL}/strict.html`;
      const refused = await invoke(strictServer, "animator_export_html", {
        operation: "export",
        source: "projects",
        projects: [{ path: FABRIC }],
        output: targetRel,
        wait_ms: 0,
      });
      assert.equal(refused.isError, true, JSON.stringify(refused.body));
      assert.equal(refused.body.error.code, "unscoped_write");
      await assert.rejects(stat(join(ROOT, targetRel)));
      assertNoHostPath(refused.body, "strict refusal");
    } finally {
      await strictServer.close();
      strictServer = null;
    }
  });

  test("all real input files and the dirty session remain unchanged", { timeout: 30000 }, async () => {
    assert.equal(await fileSha(FABRIC), inputDigests.fabric);
    assert.equal(await fileSha(RIBBON), inputDigests.ribbon);
    assert.equal(await fileSha(MIX), inputDigests.mix);

    const context = await invoke(server, "animator_project", { operation: "context" });
    assert.equal(context.isError, false, JSON.stringify(context.body));
    assert.equal(context.body.dirty, true);
    assert.equal(context.body.revision, 1);
    assert.equal(context.body.saved_revision, 0);
    assert.equal(context.body.path, FABRIC);

    for (const name of ["current-dirty.html", "two-projects.html"]) {
      const bytes = await readFile(join(REVIEW_DIR, name));
      assert.ok(bytes.byteLength > 1024 * 1024, `${name} should contain the embedded live runtime`);
    }
    await assertNoStaging(REVIEW_DIR);
    await assertNoStaging(TEMP_ABS);
  });
});
