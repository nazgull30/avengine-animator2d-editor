// Focused tests for the standalone MCP `animator_export_html` composition.
//
// These exercise path guards, snapshot collection, job lifecycle, atomic
// publishing and compact results with an injected assembly boundary (so the
// shared builder can change independently), plus one default-assembler check
// that wires the shared core/builder with injected assets and camera provider.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { composeReviewExport, publishBytesAtomically } from "../review-export.mjs";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const FABRIC = join(REPO, "examples/fabric");

function parse(result) {
  assert.ok(result && Array.isArray(result.content), "result must carry content");
  return { isError: result.isError === true, body: JSON.parse(result.content[0].text) };
}

function fakeDocument() {
  return {
    schema_version: 2,
    name: "Review Rig",
    clips: [
      {
        id: "idle",
        name: "Idle",
        duration_s: 1.5,
        looping: true,
        transform_tracks: [{ node: "root", rotation: [] }],
        attachment_tracks: [],
        draw_order_tracks: [],
      },
      {
        id: "wave",
        name: "Wave",
        duration_s: 0.75,
        looping: false,
        transform_tracks: [],
        attachment_tracks: [],
        draw_order_tracks: [],
      },
      {
        id: "jump",
        name: "Jump",
        duration_s: 2,
        looping: false,
        transform_tracks: [{ node: "root", translation: [] }],
        attachment_tracks: [],
        draw_order_tracks: [],
      },
    ],
    textures: {},
  };
}

function currentOwner({ revision = 3, document = fakeDocument(), exportedDocument } = {}) {
  const calls = [];
  const text = exportedDocument ?? JSON.stringify(document);
  const owner = {
    calls,
    async call(name, args) {
      calls.push({ name, args });
      if (name === "animator_inspect") {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, revision, document }) }],
          isError: false,
        };
      }
      if (name === "animator_export") {
        return {
          content: [
            { type: "text", text: JSON.stringify({ ok: true, revision, format: "json", document: text }) },
          ],
          isError: false,
        };
      }
      if (name === "animator_project") {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, path: null }) }],
          isError: false,
        };
      }
      throw Object.assign(new Error(`unexpected owner call ${name}`), { code: "internal_error" });
    },
  };
  return owner;
}

function boundCurrentOwner({ revision = 3, document = fakeDocument(), boundPath = null } = {}) {
  const base = currentOwner({ revision, document });
  if (boundPath === null) return base;
  return {
    ...base,
    async call(name, args) {
      if (name === "animator_project") {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, path: boundPath }) }],
          isError: false,
        };
      }
      return base.call(name, args);
    },
  };
}

function summaryFromInput(input, durations = null) {
  const projects = input.facts.projects.map((project) => ({
    id: project.id,
    name: project.name,
    source: project.source,
    clipCount: project.clips.length,
    textureCount: project.textures.length,
  }));
  const resolvedDurations = durations ?? [];
  if (durations === null) {
    for (const project of input.facts.projects) {
      const inputForProject = input.plan.inputs.find((entry) => entry.id === project.id);
      const clips = inputForProject?.clips ?? null;
      if (clips === null) {
        for (const clip of project.clips) {
          resolvedDurations.push({
            projectId: project.id,
            clipId: clip.id,
            label: clip.label,
            durationMs: clip.durationMs,
            holdMs: clip.holdMs,
            looping: clip.looping,
            still: clip.still,
            camera: { scale: 0.5, originPx: [320, 240] },
          });
        }
      } else {
        for (const selection of clips) {
          const clip = project.clips.find((entry) => entry.id === selection.id);
          if (!clip) continue;
          resolvedDurations.push({
            projectId: project.id,
            clipId: clip.id,
            label: selection.label ?? clip.label,
            durationMs: clip.durationMs,
            holdMs: selection.holdMs ?? clip.holdMs,
            looping: selection.looping ?? clip.looping,
            still: clip.still,
            camera: { scale: 0.5, originPx: [320, 240] },
          });
        }
      }
    }
  }
  return {
    format: "avengine.animator.review",
    version: 1,
    mode: "interactive",
    projects,
    durations: resolvedDurations,
    warnings: [],
    counts: {
      projects: projects.length,
      clips: resolvedDurations.length,
      frames: 0,
      textures: projects.reduce((total, project) => total + project.textureCount, 0),
    },
    capture: input.plan.capture,
    runtime: {
      profile: "webgpu-then-webgl2",
      jsonAdapter: "committed-pkg",
      packages: [{ id: "adapter" }],
      glue: null,
    },
  };
}

function fakeAssembler({ bytes = "<!doctype html><html><body>review</body></html>", summary, onAssemble } = {}) {
  const calls = [];
  async function assemble(input, context) {
    calls.push({ input, context });
    if (typeof onAssemble === "function") return onAssemble(input, context);
    return {
      bytes: new TextEncoder().encode(bytes),
      summary: summary ?? summaryFromInput(input),
    };
  }
  return { assemble, calls };
}

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "review-export-test-"));
  try {
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function copyFabric(root, name = "fabric") {
  await cp(FABRIC, join(root, name), { recursive: true });
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function minimalWasm(size = 8) {
  const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  if (!Number.isSafeInteger(size) || size < header.length) {
    throw new RangeError(`invalid wasm fixture size ${size}`);
  }
  if (size === header.length) return Uint8Array.from(header);
  const leb = (value) => {
    const out = [];
    let remaining = value;
    do {
      let byte = remaining & 0x7f;
      remaining >>>= 7;
      if (remaining > 0) byte |= 0x80;
      out.push(byte);
    } while (remaining > 0);
    return out;
  };
  for (let pad = Math.max(0, size - 16); pad <= size; pad += 1) {
    const contentLength = 1 + pad;
    const lengthBytes = leb(contentLength);
    const total = header.length + 1 + lengthBytes.length + contentLength;
    if (total !== size) continue;
    const bytes = new Uint8Array(size);
    bytes.set(header, 0);
    let offset = header.length;
    bytes[offset] = 0;
    offset += 1;
    bytes.set(lengthBytes, offset);
    offset += lengthBytes.length;
    bytes[offset] = 0;
    assert.equal(WebAssembly.validate(bytes), true, "minimal wasm fixture must validate");
    return bytes;
  }
  throw new RangeError(`cannot build a minimal wasm fixture of ${size} bytes`);
}

test("capabilities reports interactive only, exact limits, write state and no host paths", async () => {
  await withRoot(async (root) => {
    const owner = currentOwner();
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler().assemble,
    });
    const { isError, body } = parse(await composed.call("animator_export_html", { operation: "capabilities" }));
    assert.equal(isError, false);
    assert.equal(body.ok, true);
    assert.equal(body.tool, "animator_export_html");
    assert.deepEqual(body.modes, { interactive: true, gif: false, wasmAlias: "interactive" });
    assert.equal(body.write.enabled, true);
    assert.equal(body.write.configured, true);
    assert.equal(body.write.strictScopedEditing, false);
    assert.equal(body.limits.maxProjects, 32);
    assert.equal(body.limits.maxConcurrentJobs, 2);
    assert.ok(body.warnings.some((warning) => warning.code === "interactive_extractable"));
    assert.ok(!JSON.stringify(body).includes(root), "capabilities must not leak the absolute root");
    assert.equal(owner.calls.length, 0, "capabilities must have no side effects");
    await composed.close();
  });

  const strictOwner = currentOwner();
  const strict = composeReviewExport(strictOwner, {
    env: {
      AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: "/tmp",
      AVENGINE_ANIMATOR_MCP_SCOPED_EDITING: "1",
    },
    assemble: fakeAssembler().assemble,
  });
  const caps = parse(await strict.call("animator_export_html", { operation: "capabilities" }));
  assert.equal(caps.body.write.enabled, false);
  assert.equal(caps.body.write.code, "unscoped_write");
  const refused = parse(
    await strict.call("animator_export_html", {
      operation: "export",
      source: "current",
      base_revision: 3,
      output: "review.html",
    }),
  );
  assert.equal(refused.isError, true);
  assert.equal(refused.body.error.code, "unscoped_write");
  await strict.close();
});

test("current snapshot export reuses the store revision, publishes atomically and leaves the owner untouched", async () => {
  await withRoot(async (root) => {
    const owner = currentOwner({ revision: 7 });
    const assembler = fakeAssembler();
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: assembler.assemble,
    });
    const result = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        mode: "wasm",
        base_revision: 7,
        clips: [{ id: "wave", label: "Wave!", holdMs: 250, looping: true }, "jump"],
        title: "Snapshot",
        language: "ru",
        output: "review.html",
        capture: { width: 640, height: 480, fps: 25, camera: { scope: "clip", fit: "explicit", explicit: { scale: 0.5, originPx: [320, 240] } } },
        wait_ms: 5000,
      }),
    );
    assert.equal(result.isError, false, JSON.stringify(result.body));
    assert.equal(result.body.state, "done");
    assert.equal(result.body.mode, "interactive", "wasm alias normalizes to interactive");
    assert.deepEqual(result.body.output.path, "review.html");
    const bytes = await readFile(join(root, "review.html"));
    assert.equal(result.body.output.bytes, bytes.length);
    assert.equal(result.body.output.sha256, sha256(bytes));
    assert.equal(result.body.output.sha256, sha256(bytes));

    const facts = assembler.calls[0].input.facts.projects[0];
    assert.equal(facts.source.kind, "editor-current");
    assert.equal(facts.source.path, null);
    assert.equal(facts.source.revision, 7);
    assert.equal(facts.document.format, "json");
    assert.equal(facts.clips.length, 3);
    assert.deepEqual(
      facts.clips.map((clip) => [clip.id, clip.durationMs, clip.looping, clip.still]),
      [
        ["idle", 1500, true, false],
        ["wave", 750, false, true],
        ["jump", 2000, false, false],
      ],
    );
    const planInput = assembler.calls[0].input.plan.inputs[0];
    assert.equal(planInput.baseRevision, 7);
    assert.deepEqual(planInput.clips.map((clip) => clip.id), ["wave", "jump"]);
    assert.equal(planInput.clips[0].holdMs, 250);
    assert.equal(planInput.clips[0].label, "Wave!");
    assert.equal(assembler.calls[0].input.plan.title, "Snapshot");
    assert.equal(assembler.calls[0].input.plan.language, "ru");
    assert.ok(
      owner.calls.every((call) => ["animator_inspect", "animator_export", "animator_project"].includes(call.name)),
      "export must only read the owner snapshot",
    );
    const serialized = JSON.stringify(result.body);
    assert.ok(!serialized.includes(root), "result must not leak the host root");
    assert.ok(!serialized.includes("<!doctype html>"), "result must not embed the HTML");
    await composed.close();
  });
});

test("export rejects unsupported modes and stale current revisions without publishing", async () => {
  await withRoot(async (root) => {
    const owner = currentOwner({ revision: 5 });
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler().assemble,
    });
    const gif = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        mode: "gif",
        base_revision: 5,
        output: "review.html",
      }),
    );
    assert.equal(gif.isError, true);
    assert.equal(gif.body.error.code, "unsupported_mode");

    const stale = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 4,
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(stale.isError, true);
    assert.equal(stale.body.error.code, "stale_revision");
    assert.equal(stale.body.error.expected, 4);
    assert.equal(stale.body.error.actual, 5);
    await assert.rejects(stat(join(root, "review.html")));
    await composed.close();
  });
});

test("projects mode collects ordered relative documents, textures and clip overrides without leaking host paths", async () => {
  await withRoot(async (root) => {
    await copyFabric(root, "a");
    await copyFabric(root, "b");
    const owner = { async call() { throw new Error("projects mode reads owner only for the current snapshot"); } };
    const assembler = fakeAssembler();
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: assembler.assemble,
    });
    const result = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "projects",
        projects: [
          { path: "a/animator.ron", id: "first", name: "Same Name" },
          {
            path: "b/animator.ron",
            id: "second",
            name: "Same Name",
            clips: [{ id: "gust", label: "Gust 2", holdMs: 120, looping: false }],
          },
        ],
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(result.isError, false, JSON.stringify(result.body));
    assert.equal(result.body.state, "done");
    const facts = assembler.calls[0].input.facts.projects;
    assert.deepEqual(
      facts.map((entry) => [entry.id, entry.name, entry.source.path, entry.source.format]),
      [
        ["first", "Same Name", "a/animator.ron", "ron"],
        ["second", "Same Name", "b/animator.ron", "ron"],
      ],
    );
    assert.deepEqual(facts[0].textures.map((texture) => [texture.asset, texture.mime, texture.width, texture.height]), [
      ["fabric", "image/png", 128, 128],
    ]);
    assert.ok(facts[0].textures[0].bytes.length > 0);
    assert.deepEqual(facts[0].clips.map((clip) => clip.id), ["breeze", "gust"]);
    const secondInput = assembler.calls[0].input.plan.inputs[1];
    assert.deepEqual(secondInput.clips, [{ id: "gust", label: "Gust 2", holdMs: 120, looping: false }]);
    assert.deepEqual(result.body.projects.map((project) => [project.id, project.name, project.revision]), [
      ["first", "Same Name", 0],
      ["second", "Same Name", 0],
    ]);
    assert.equal(result.body.projects[0].textures, 1);
    assert.ok(!JSON.stringify(result.body).includes(root));
    await composed.close();
  });
});

test("project collection errors name missing textures and never leak the host root", async () => {
  await withRoot(async (root) => {
    await copyFabric(root, "broken");
    await rm(join(root, "broken/parts/fabric.png"));
    const owner = { async call() { throw new Error("unexpected"); } };
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler().assemble,
    });
    const result = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "projects",
        projects: [{ path: "broken/animator.ron" }],
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(result.isError, true);
    assert.equal(result.body.error.code, "missing_texture");
    assert.equal(result.body.error.projectId, "p0");
    assert.equal(result.body.error.asset, "fabric");
    assert.ok(!JSON.stringify(result.body).includes(root));
    await assert.rejects(stat(join(root, "review.html")));
    await composed.close();
  });
});

test("path guards refuse traversal, absolute paths, symlink targets, implicit overwrite and input conflicts", async () => {
  await withRoot(async (root) => {
    await copyFabric(root, "fabric");
    const owner = currentOwner();
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler().assemble,
    });

    for (const bad of ["../escape.html", "/tmp/escape.html", "a\\b.html"]) {
      const refused = parse(
        await composed.call("animator_export_html", {
          operation: "export",
          source: "current",
          base_revision: 3,
          output: bad,
        }),
      );
      assert.equal(refused.isError, true, bad);
      assert.ok(["path_escape", "invalid_argument"].includes(refused.body.error.code), bad);
    }

    const target = join(root, "existing.html");
    await writeFile(target, "OLD");
    await symlink("fabric/animator.ron", join(root, "linked.html"));
    const viaLink = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "linked.html",
        overwrite: true,
      }),
    );
    assert.equal(viaLink.isError, true);
    assert.equal(viaLink.body.error.code, "path_escape");

    const exists = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "existing.html",
      }),
    );
    assert.equal(exists.isError, true);
    assert.equal(exists.body.error.code, "target_exists");
    assert.equal(await readFile(target, "utf8"), "OLD");

    const replaced = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "existing.html",
        overwrite: true,
        wait_ms: 5000,
      }),
    );
    assert.equal(replaced.isError, false, JSON.stringify(replaced.body));
    assert.notEqual(await readFile(target, "utf8"), "OLD");

    const docConflict = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "projects",
        projects: [{ path: "fabric/animator.ron" }],
        output: "fabric/animator.ron",
        overwrite: true,
        wait_ms: 5000,
      }),
    );
    assert.equal(docConflict.isError, true);
    assert.equal(docConflict.body.error.code, "output_conflict");
    const textureConflict = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "projects",
        projects: [{ path: "fabric/animator.ron" }],
        output: "fabric/parts/fabric.png",
        overwrite: true,
        wait_ms: 5000,
      }),
    );
    assert.equal(textureConflict.isError, true);
    assert.equal(textureConflict.body.error.code, "output_conflict");
    const entries = await readdir(root);
    assert.ok(!entries.some((name) => name.endsWith(".tmp")), "no temporary staging file may remain");
    await composed.close();
  });
});

test("job lifecycle enforces concurrency, cancels cooperatively without a partial file and expires terminal ids", async () => {
  await withRoot(async (root) => {
    const limits = { maxConcurrentJobs: 1, jobTtlMs: 60, maxJobRuntimeMs: 60000 };
    const started = [];
    const assembler = fakeAssembler({
      onAssemble: (input, context) => {
        started.push(context.signal);
        return new Promise((resolve, reject) => {
          context.signal.addEventListener("abort", () => {
            const error = new Error("cancelled by test");
            error.name = "AbortError";
            reject(error);
          });
        });
      },
    });
    const composed = composeReviewExport(currentOwner(), {
      env: {
        AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root,
        AVENGINE_ANIMATOR_REVIEW_LIMITS: JSON.stringify(limits),
      },
      assemble: assembler.assemble,
    });
    const first = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "cancel.html",
        wait_ms: 0,
      }),
    );
    assert.equal(first.isError, false);
    const jobId = first.body.job_id;
    assert.ok(["queued", "running"].includes(first.body.state));

    const second = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "second.html",
        wait_ms: 0,
      }),
    );
    assert.equal(second.isError, true);
    assert.equal(second.body.error.code, "concurrent_limit");

    const cancelled = parse(
      await composed.call("animator_export_html", { operation: "cancel", job_id: jobId }),
    );
    assert.equal(cancelled.isError, false);
    assert.equal(cancelled.body.state, "cancelled");
    assert.equal(cancelled.body.cancelled, true);
    const again = parse(await composed.call("animator_export_html", { operation: "cancel", job_id: jobId }));
    assert.equal(again.body.state, "cancelled");
    await assert.rejects(stat(join(root, "cancel.html")));
    assert.ok(!(await readdir(root)).some((name) => name.endsWith(".tmp")));

    await new Promise((resolve) => setTimeout(resolve, 120));
    const expired = parse(
      await composed.call("animator_export_html", { operation: "status", job_id: jobId }),
    );
    assert.equal(expired.isError, true);
    assert.equal(expired.body.error.code, "job_expired");
    const unknown = parse(
      await composed.call("animator_export_html", { operation: "status", job_id: "rv-unknown" }),
    );
    assert.equal(unknown.body.error.code, "job_not_found");
    await composed.close();
  });
});

test("failed or cancelled assembly leaves an existing published file untouched", async () => {
  await withRoot(async (root) => {
    const target = join(root, "review.html");
    await writeFile(target, "OLD");
    const failing = fakeAssembler({
      onAssemble() {
        throw Object.assign(new Error("render failed"), { code: "render_failed" });
      },
    });
    const composed = composeReviewExport(currentOwner(), {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: failing.assemble,
    });
    const failed = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        overwrite: true,
        wait_ms: 5000,
      }),
    );
    assert.equal(failed.isError, true);
    assert.equal(failed.body.error.code, "render_failed");
    assert.equal(await readFile(target, "utf8"), "OLD");
    assert.ok(!(await readdir(root)).some((name) => name.endsWith(".tmp")));
    await composed.close();
  });
});

test("compact result paging never returns HTML or base64 and reports durations by cursor", async () => {
  await withRoot(async (root) => {
    const sentinel = "U0VOVElORUxfSFRNTA==";
    const owner = currentOwner();
    const assembler = fakeAssembler({ bytes: `<!doctype html><html>${sentinel}</html>` });
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: assembler.assemble,
    });
    const exported = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(exported.isError, false, JSON.stringify(exported.body));
    const jobId = exported.body.job_id;
    assert.equal(exported.body.durations.length, 3);
    assert.ok(!JSON.stringify(exported.body).includes(sentinel));
    assert.ok(!JSON.stringify(exported.body).includes(root));

    const page = parse(
      await composed.call("animator_export_html", {
        operation: "result",
        job_id: jobId,
        cursor: 1,
        limit: 1,
      }),
    );
    assert.equal(page.isError, false);
    assert.deepEqual(page.body.result.durations.map((entry) => entry.clipId), ["wave"]);
    assert.deepEqual(page.body.result.durationPage, {
      cursor: 1,
      limit: 1,
      total: 3,
      nextCursor: 2,
    });
    const status = parse(await composed.call("animator_export_html", { operation: "status", job_id: jobId }));
    assert.equal(status.body.state, "done");
    assert.equal(status.body.result.output.path, "review.html");
    await composed.close();
  });
});

test("default assembler composes the shared builder with injected assets and camera provider", async () => {
  await withRoot(async (root) => {
    await copyFabric(root, "fabric");
    const assets = async () => ({
      shell: "<!doctype html><html><head><!--REVIEW_STYLE--></head><body><!--REVIEW_DATA--><!--REVIEW_SCRIPT--></body></html>",
      style: "body{background:#f1eee6}",
      scripts: {
        state: "(function(){})();",
        wasmMode: "(function(){})();",
        ui: "(function(){})();",
        bootstrap: "(function(){})();",
      },
      runtimeGlue: "(function(){})();",
      runtime: {
        profile: "webgpu-then-webgl2",
        jsonAdapter: "committed-pkg",
        packages: [
          { id: "adapter", bytes: minimalWasm(), mime: "application/wasm" },
          { id: "render-webgl2", bytes: minimalWasm(), mime: "application/wasm" },
        ],
        glue: { bytes: new TextEncoder().encode("glue"), mime: "text/javascript" },
      },
    });
    const camera = async ({ projects }) => {
      const map = {};
      for (const project of projects) {
        map[project.id] = {};
        for (const clip of project.clips) {
          map[project.id][clip.id] = { scale: 0.5, originPx: [320, 240] };
        }
      }
      return map;
    };
    const owner = { async call() { throw new Error("unexpected owner call"); } };
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assets,
      camera,
    });
    const result = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "projects",
        projects: [{ path: "fabric/animator.ron", clips: [{ id: "breeze", holdMs: 350 }] }],
        output: "review.html",
        capture: { width: 640, height: 480, fps: 50 },
        wait_ms: 5000,
      }),
    );
    assert.equal(result.isError, false, JSON.stringify(result.body));
    assert.equal(result.body.state, "done");
    assert.equal(result.body.counts.clips, 1);
    assert.equal(result.body.durations[0].clipId, "breeze");
    assert.equal(result.body.durations[0].holdMs, 350);
    assert.deepEqual(result.body.durations[0].camera, { scale: 0.5, originPx: [320, 240] });
    assert.ok(result.body.warnings.some((warning) => warning.code === "interactive_extractable"));
    const html = await readFile(join(root, "review.html"), "utf8");
    assert.ok(html.includes('id="review-deck"'));
    assert.ok(html.includes('data-payload="p0-doc"'));
    assert.ok(html.includes('data-payload="p0-tex0"'));
    assert.ok(html.includes('data-payload="rt-adapter-wasm"'));
    assert.ok(html.includes('data-payload="rt-render-webgl2-wasm"'));
    assert.ok(!html.includes("<!--REVIEW_"));
    assert.ok(!html.includes(root));
    await composed.close();
  });
});

test("current export protects the bound project document and surfaces context failures", async () => {
  await withRoot(async (root) => {
    await mkdir(join(root, "project"), { recursive: true });
    const boundFile = join(root, "project/animator.ron");
    await writeFile(boundFile, "ORIGINAL-PROJECT");
    const base = currentOwner({ revision: 3 });
    const owner = {
      ...base,
      async call(name, args) {
        if (name === "animator_project") {
          return {
            content: [{ type: "text", text: JSON.stringify({ ok: true, path: "project/animator.ron", root }) }],
            isError: false,
          };
        }
        return base.call(name, args);
      },
    };
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler().assemble,
    });
    const conflicted = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "project/animator.ron",
        overwrite: true,
        wait_ms: 5000,
      }),
    );
    assert.equal(conflicted.isError, true);
    assert.equal(conflicted.body.error.code, "output_conflict");
    assert.equal(await readFile(boundFile, "utf8"), "ORIGINAL-PROJECT");
    await composed.close();

    const failingBase = currentOwner({ revision: 3 });
    const failingOwner = {
      ...failingBase,
      async call(name, args) {
        if (name === "animator_project") {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ok: false,
                  error: { code: "project_unavailable", message: "project context unavailable" },
                }),
              },
            ],
            isError: true,
          };
        }
        return failingBase.call(name, args);
      },
    };
    const failing = composeReviewExport(failingOwner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler().assemble,
    });
    const contextFailed = parse(
      await failing.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(contextFailed.isError, true);
    assert.equal(contextFailed.body.error.code, "project_unavailable");
    await assert.rejects(stat(join(root, "review.html")));
    await failing.close();
  });
});

test("output conflict detects hard links and case-variant aliases of inputs", async () => {
  await withRoot(async (root) => {
    await copyFabric(root, "fabric");
    const source = join(root, "fabric/animator.ron");
    const original = await readFile(source, "utf8");
    await link(source, join(root, "hardlink.html"));
    const owner = { async call() { throw new Error("unexpected owner call"); } };
    const composed = composeReviewExport(owner, {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler().assemble,
    });
    const linked = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "projects",
        projects: [{ path: "fabric/animator.ron" }],
        output: "hardlink.html",
        overwrite: true,
        wait_ms: 5000,
      }),
    );
    assert.equal(linked.isError, true);
    assert.equal(linked.body.error.code, "output_conflict");
    assert.equal(await readFile(source, "utf8"), original);

    const probe = join(root, "CaseProbe.tmp");
    await writeFile(probe, "probe");
    let caseInsensitive = false;
    try {
      const upper = await stat(probe);
      const lower = await stat(join(root, "caseprobe.tmp"));
      caseInsensitive = upper.ino === lower.ino && upper.dev === lower.dev;
    } catch {
      caseInsensitive = false;
    }
    if (caseInsensitive) {
      const cased = parse(
        await composed.call("animator_export_html", {
          operation: "export",
          source: "projects",
          projects: [{ path: "fabric/animator.ron" }],
          output: "fabric/ANIMATOR.RON",
          overwrite: true,
          wait_ms: 5000,
        }),
      );
      assert.equal(cased.isError, true);
      assert.equal(cased.body.error.code, "output_conflict");
      assert.equal(await readFile(source, "utf8"), original);
    }
    assert.ok(!(await readdir(root)).some((name) => name.endsWith(".tmp") && name !== "CaseProbe.tmp"));
    await composed.close();
  });
});

test("export errors never include the configured host root path", async () => {
  await withRoot(async (root) => {
    const secret = join(tmpdir(), `arp14-secret-root-should-not-leak-${process.pid}`);
    await rm(secret, { recursive: true, force: true });
    const notDirectory = join(root, "root-file");
    await writeFile(notDirectory, "not a directory");
    for (const configured of [secret, notDirectory]) {
      const composed = composeReviewExport(currentOwner(), {
        env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: configured },
        assemble: fakeAssembler().assemble,
      });
      const result = parse(
        await composed.call("animator_export_html", {
          operation: "export",
          source: "current",
          base_revision: 3,
          output: "review.html",
          wait_ms: 5000,
        }),
      );
      assert.equal(result.isError, true);
      assert.equal(result.body.error.code, "project_unavailable");
      assert.ok(!JSON.stringify(result.body).includes(configured));
      assert.ok(!JSON.stringify(result.body).includes(root));
      const caps = parse(await composed.call("animator_export_html", { operation: "capabilities" }));
      assert.equal(caps.body.write.enabled, false);
      assert.ok(!JSON.stringify(caps.body).includes(configured));
      assert.ok(!JSON.stringify(caps.body).includes(root));
      await composed.close();
    }
  });
});

test("overwrite false publication refuses a concurrently created target without clobbering it", async () => {
  await withRoot(async (root) => {
    const targetPath = join(root, "review.html");
    const target = { path: targetPath, relative: "review.html", info: null };
    let rivalCreated = false;
    await assert.rejects(
      publishBytesAtomically({
        target,
        bytes: new TextEncoder().encode("<!doctype html><html>NEW</html>"),
        signal: new AbortController().signal,
        overwrite: false,
        beforeCommit: async () => {
          await writeFile(targetPath, "RIVAL");
          rivalCreated = true;
        },
      }),
      (error) => error.code === "target_exists",
    );
    assert.equal(rivalCreated, true);
    assert.equal(await readFile(targetPath, "utf8"), "RIVAL");
    assert.ok(!(await readdir(root)).some((name) => name.endsWith(".tmp")));
  });
});

test("unsupported hard links fail actionably without leaking paths and clean staging files", async () => {
  await withRoot(async (root) => {
    const targetPath = join(root, "review.html");
    const target = { path: targetPath, relative: "review.html", info: null };
    for (const code of ["ENOTSUP", "EPERM"]) {
      await assert.rejects(
        publishBytesAtomically({
          target,
          bytes: new TextEncoder().encode("<!doctype html><html>NEW</html>"),
          signal: new AbortController().signal,
          overwrite: false,
          linkFile: async () => {
            throw Object.assign(new Error("hard links are not supported"), { code });
          },
        }),
        (error) => {
          assert.equal(error.code, "write_failed");
          assert.equal(error.details?.reason, "hard_link_unsupported");
          assert.match(error.message, /overwrite: true/);
          assert.equal(error.message.includes(root), false);
          assert.equal(error.message.includes("review.html"), false);
          return true;
        },
      );
      await assert.rejects(stat(targetPath));
      assert.ok(!(await readdir(root)).some((name) => name.endsWith(".tmp")));
    }
    await writeFile(targetPath, "PREVIOUS");
    await assert.rejects(
      publishBytesAtomically({
        target: { ...target, info: await stat(targetPath) },
        bytes: new TextEncoder().encode("<!doctype html><html>NEW</html>"),
        signal: new AbortController().signal,
        overwrite: false,
        linkFile: async () => {
          throw Object.assign(new Error("hard links are not supported"), { code: "EOPNOTSUPP" });
        },
      }),
      (error) => error.code === "write_failed" && error.details?.reason === "hard_link_unsupported",
    );
    assert.equal(await readFile(targetPath, "utf8"), "PREVIOUS");
    assert.ok(!(await readdir(root)).some((name) => name.endsWith(".tmp")));
  });
});

test("clip still metadata reacts to every animation-bearing track kind", async () => {
  await withRoot(async (root) => {
    const document = {
      schema_version: 8,
      name: "Track Rig",
      clips: [
        { id: "empty", duration_s: 1, looping: false },
        { id: "mesh", duration_s: 1, mesh_deform_tracks: [{ attachment: "a", keys: [] }] },
        { id: "color", duration_s: 1, color_tracks: [{ slot: "s", layer: 0, keys: [] }] },
        { id: "influence", duration_s: 1, influence_tracks: [{ constraint: "c", keys: [] }] },
        { id: "path", duration_s: 1, path_tracks: [{ constraint: "c", keys: [] }] },
        { id: "events", duration_s: 1, events: [{ time_s: 0.5, name: "hit" }] },
        { id: "timemap", duration_s: 1, time_map: { points: [] } },
      ],
      textures: {},
    };
    const assembler = fakeAssembler();
    const composed = composeReviewExport(currentOwner({ revision: 3, document }), {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: assembler.assemble,
    });
    const result = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(result.isError, false, JSON.stringify(result.body));
    const stills = Object.fromEntries(
      assembler.calls[0].input.facts.projects[0].clips.map((clip) => [clip.id, clip.still]),
    );
    assert.deepEqual(stills, {
      empty: true,
      mesh: false,
      color: false,
      influence: false,
      path: false,
      events: false,
      timemap: false,
    });
    await composed.close();
  });
});

test("resource budgets reject over-budget textures and clips during collection", async () => {
  await withRoot(async (root) => {
    const proj = join(root, "proj");
    await mkdir(join(proj, "parts"), { recursive: true });
    await writeFile(join(proj, "animator.ron"), "BOUND");
    const validPng = join(REPO, "examples/fabric/parts/fabric.png");
    await cp(validPng, join(proj, "parts/a.png"));
    const size = (await stat(validPng)).size;
    await writeFile(join(proj, "parts/b.png"), Buffer.alloc(size, 0));
    const document = {
      schema_version: 2,
      name: "Budget Rig",
      clips: [{ id: "idle", duration_s: 1, transform_tracks: [] }],
      textures: { a: "parts/a.png", b: "parts/b.png" },
    };
    const assembled = fakeAssembler();
    const composed = composeReviewExport(boundCurrentOwner({ document, boundPath: "proj/animator.ron" }), {
      env: {
        AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root,
        AVENGINE_ANIMATOR_REVIEW_MAX_TOTAL_TEXTURE_BYTES: String(size * 2 - 1),
      },
      assemble: assembled.assemble,
    });
    const overTextures = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(overTextures.isError, true);
    assert.equal(overTextures.body.error.code, "budget_exceeded");
    assert.equal(overTextures.body.error.asset, "b");
    assert.equal(assembled.calls.length, 0);
    await composed.close();
  });

  await withRoot(async (root) => {
    const proj = join(root, "proj");
    await mkdir(proj, { recursive: true });
    await writeFile(join(proj, "animator.ron"), "BOUND");
    const document = {
      schema_version: 2,
      name: "Clip Budget Rig",
      clips: [
        { id: "one", duration_s: 1 },
        { id: "two", duration_s: 1 },
        { id: "three", duration_s: 1 },
      ],
      textures: { missing: "missing.png" },
    };
    let cameraCalls = 0;
    let assetCalls = 0;
    const composed = composeReviewExport(boundCurrentOwner({ document, boundPath: "proj/animator.ron" }), {
      env: {
        AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root,
        AVENGINE_ANIMATOR_REVIEW_MAX_TOTAL_CLIPS: "2",
      },
      camera: async () => {
        cameraCalls += 1;
        return {};
      },
      assets: async () => {
        assetCalls += 1;
        return {};
      },
    });
    const overClips = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(overClips.isError, true);
    assert.equal(overClips.body.error.code, "budget_exceeded");
    assert.equal(overClips.body.error.totalClips, 3);
    assert.equal(cameraCalls, 0);
    assert.equal(assetCalls, 0);
    await composed.close();
  });
});

test("HTML budget is rejected before camera work", async () => {
  await withRoot(async (root) => {
    let cameraCalls = 0;
    const assets = async () => ({
      shell: "<!doctype html><html><head><!--REVIEW_STYLE--></head><body><!--REVIEW_DATA--><!--REVIEW_SCRIPT--></body></html>",
      style: "body{}",
      scripts: { state: "", wasmMode: "", ui: "", bootstrap: "" },
      runtimeGlue: "(function(){})();",
      runtime: {
        profile: "webgpu-then-webgl2",
        jsonAdapter: "committed-pkg",
        packages: [
          { id: "adapter", bytes: minimalWasm(50000), mime: "application/wasm" },
          { id: "render-webgl2", bytes: minimalWasm(50000), mime: "application/wasm" },
        ],
        glue: { bytes: new TextEncoder().encode("glue"), mime: "text/javascript" },
      },
    });
    const composed = composeReviewExport(currentOwner({ revision: 3 }), {
      env: {
        AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root,
        AVENGINE_ANIMATOR_REVIEW_MAX_HTML_BYTES: "140000",
      },
      assets,
      camera: async () => {
        cameraCalls += 1;
        return {};
      },
    });
    const result = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(result.isError, true);
    assert.equal(result.body.error.code, "budget_exceeded");
    assert.equal(cameraCalls, 0);
    await assert.rejects(stat(join(root, "review.html")));
    await composed.close();
  });
});

test("status and waited export apply the default duration page bound", async () => {
  await withRoot(async (root) => {
    const document = {
      schema_version: 2,
      name: "Many Clips",
      clips: Array.from({ length: 60 }, (_, index) => ({
        id: `clip-${String(index).padStart(2, "0")}`,
        duration_s: 1,
        transform_tracks: [{ node: "root" }],
      })),
      textures: {},
    };
    const composed = composeReviewExport(currentOwner({ revision: 3, document }), {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler().assemble,
    });
    const exported = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        wait_ms: 5000,
      }),
    );
    assert.equal(exported.isError, false, JSON.stringify(exported.body));
    assert.equal(exported.body.durations.length, 50);
    assert.deepEqual(exported.body.durationPage, {
      cursor: 0,
      limit: 50,
      total: 60,
      nextCursor: 50,
    });
    const jobId = exported.body.job_id;
    const status = parse(await composed.call("animator_export_html", { operation: "status", job_id: jobId }));
    assert.equal(status.body.result.durations.length, 50);
    assert.deepEqual(status.body.result.durationPage, {
      cursor: 0,
      limit: 50,
      total: 60,
      nextCursor: 50,
    });
    const next = parse(
      await composed.call("animator_export_html", {
        operation: "result",
        job_id: jobId,
        cursor: 50,
        limit: 50,
      }),
    );
    assert.equal(next.body.result.durations.length, 10);
    assert.deepEqual(next.body.result.durationPage, {
      cursor: 50,
      limit: 50,
      total: 60,
      nextCursor: null,
    });
    await composed.close();
  });
});

test("runtime readiness rejects empty, incomplete or corrupt WASM package bytes without publishing", async () => {
  await withRoot(async (root) => {
    const baseAssets = (packages) => async () => ({
      shell: "<!doctype html><html><head><!--REVIEW_STYLE--></head><body><!--REVIEW_DATA--><!--REVIEW_SCRIPT--></body></html>",
      style: "body{}",
      scripts: { state: "", wasmMode: "", ui: "", bootstrap: "" },
      runtimeGlue: "(function(){})();",
      runtime: {
        profile: "webgpu-then-webgl2",
        jsonAdapter: "committed-pkg",
        packages,
        glue: { bytes: new TextEncoder().encode("glue"), mime: "text/javascript" },
      },
    });
    const cases = [
      [
        { id: "adapter", bytes: new Uint8Array(0) },
        { id: "render-webgl2", bytes: minimalWasm() },
      ],
      [
        { id: "adapter", bytes: minimalWasm() },
      ],
      [
        { id: "adapter", bytes: new Uint8Array([1, 2, 3]) },
        { id: "render-webgl2", bytes: new Uint8Array([4, 5, 6]) },
      ],
      [
        { id: "adapter", bytes: minimalWasm() },
        { id: "render-webgl2", bytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 99]) },
      ],
    ];
    for (const packages of cases) {
      let cameraCalls = 0;
      const composed = composeReviewExport(currentOwner({ revision: 3 }), {
        env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
        assets: baseAssets(packages),
        camera: async () => {
          cameraCalls += 1;
          return {};
        },
      });
      const caps = parse(await composed.call("animator_export_html", { operation: "capabilities" }));
      assert.equal(caps.isError, false);
      assert.equal(caps.body.runtime.available, false);
      assert.equal(caps.body.runtime.code, "wasm_package_unavailable");
      assert.equal(caps.body.runtime.message.includes(root), false);
      assert.deepEqual(caps.body.runtime.packages, []);
      const exported = parse(
        await composed.call("animator_export_html", {
          operation: "export",
          source: "current",
          base_revision: 3,
          output: "review.html",
          wait_ms: 5000,
        }),
      );
      assert.equal(exported.isError, true);
      assert.equal(exported.body.error.code, "wasm_package_unavailable");
      assert.equal(cameraCalls, 0);
      await assert.rejects(stat(join(root, "review.html")));
      await composed.close();
    }
  });
});

test("runtime WASM validation runs once per package byte array across capabilities and export", async () => {
  await withRoot(async (root) => {
    const loaded = {
      shell: "<!doctype html><html><head><!--REVIEW_STYLE--></head><body><!--REVIEW_DATA--><!--REVIEW_SCRIPT--></body></html>",
      style: "body{}",
      scripts: {
        state: "(function(){})();",
        wasmMode: "(function(){})();",
        ui: "(function(){})();",
        bootstrap: "(function(){})();",
      },
      runtimeGlue: "(function(){})();",
      runtime: {
        profile: "webgpu-then-webgl2",
        jsonAdapter: "committed-pkg",
        packages: [
          { id: "adapter", bytes: minimalWasm(64), mime: "application/wasm" },
          { id: "render-webgl2", bytes: minimalWasm(96), mime: "application/wasm" },
        ],
        glue: { bytes: new TextEncoder().encode("glue"), mime: "text/javascript" },
      },
    };
    const originalValidate = WebAssembly.validate;
    let validationCalls = 0;
    WebAssembly.validate = function (bytes) {
      validationCalls += 1;
      return originalValidate.call(this, bytes);
    };
    const composed = composeReviewExport(currentOwner({ revision: 3 }), {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assets: async () => loaded,
    });
    try {
      const caps = parse(await composed.call("animator_export_html", { operation: "capabilities" }));
      assert.equal(caps.body.runtime.available, true);
      assert.equal(validationCalls, 2);
      const exported = parse(
        await composed.call("animator_export_html", {
          operation: "export",
          source: "current",
          base_revision: 3,
          output: "review.html",
          capture: {
            width: 640,
            height: 480,
            fps: 25,
            camera: { scope: "clip", fit: "explicit", explicit: { scale: 0.5, originPx: [320, 240] } },
          },
          wait_ms: 5000,
        }),
      );
      assert.equal(exported.isError, false, JSON.stringify(exported.body));
      assert.equal(validationCalls, 2, "validated bytes stay cached across capabilities and publication");
    } finally {
      WebAssembly.validate = originalValidate;
      await composed.close();
    }
  });
});
