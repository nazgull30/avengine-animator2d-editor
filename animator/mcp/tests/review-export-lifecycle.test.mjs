// Focused lifecycle and cancellation tests for review jobs and publication.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ReviewJobRegistry } from "../review-jobs.mjs";
import { composeReviewExport } from "../review-export.mjs";

function baseLimits(overrides = {}) {
  return {
    maxConcurrentJobs: 1,
    jobTtlMs: 10000,
    maxJobRuntimeMs: 10000,
    cancelGraceMs: 500,
    ...overrides,
  };
}

function parse(result) {
  assert.ok(result && Array.isArray(result.content), "result must carry content");
  return { isError: result.isError === true, body: JSON.parse(result.content[0].text) };
}

function currentOwner() {
  const document = {
    schema_version: 2,
    name: "Lifecycle Rig",
    clips: [{ id: "idle", duration_s: 1, transform_tracks: [{ node: "root" }] }],
    textures: {},
  };
  const text = JSON.stringify(document);
  return {
    async call(name) {
      if (name === "animator_inspect") {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, revision: 3, document }) }],
          isError: false,
        };
      }
      if (name === "animator_export") {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, revision: 3, format: "json", document: text }) }],
          isError: false,
        };
      }
      if (name === "animator_project") {
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, path: null }) }], isError: false };
      }
      throw new Error(`unexpected owner call ${name}`);
    },
  };
}

function fakeAssembler() {
  return async (input) => ({
    bytes: new TextEncoder().encode("<!doctype html><html><body>review</body></html>"),
    summary: {
      format: "avengine.animator.review",
      version: 1,
      mode: "interactive",
      projects: input.facts.projects.map((project) => ({
        id: project.id,
        name: project.name,
        source: project.source,
        clipCount: project.clips.length,
        textureCount: project.textures.length,
      })),
      durations: [
        {
          projectId: input.facts.projects[0].id,
          clipId: "idle",
          label: "Idle",
          durationMs: 1000,
          holdMs: 0,
          looping: false,
          still: false,
          camera: { scale: 0.5, originPx: [320, 240] },
        },
      ],
      warnings: [],
      counts: { projects: 1, clips: 1, frames: 0, textures: 0 },
      capture: input.plan.capture,
      runtime: { profile: "webgpu-then-webgl2", jsonAdapter: "committed-pkg", packages: [] },
    },
  });
}

test("cancel waits for task cleanup and holds the concurrency slot until it settles", async () => {
  const registry = new ReviewJobRegistry({ limits: baseLimits() });
  let cleaned = false;
  const job = registry.start({
    run: async ({ signal }) => {
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      await new Promise((resolve) => setTimeout(resolve, 25));
      cleaned = true;
      throw Object.assign(new Error("cancelled"), { name: "AbortError" });
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const pendingCancel = registry.cancel(job);
  assert.throws(
    () => registry.start({ run: async () => ({}) }),
    (error) => error.code === "concurrent_limit",
  );
  const cancelled = await pendingCancel;
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cleaned, true);
  const next = registry.start({ run: async () => ({ ok: true }) });
  await next.done;
  assert.equal(next.state, "done");
  await registry.close();
});

test("cancel racing an in-flight commit lets the commit finish as done", async () => {
  const registry = new ReviewJobRegistry({ limits: baseLimits() });
  let enteredResolve;
  const entered = new Promise((resolve) => {
    enteredResolve = resolve;
  });
  const job = registry.start({
    run: async ({ commit }) => {
      await commit(async () => {
        enteredResolve();
        await new Promise((resolve) => setTimeout(resolve, 25));
        return "bytes";
      });
      return { written: true };
    },
  });
  await entered;
  const cancelled = await registry.cancel(job);
  assert.equal(cancelled.state, "done");
  assert.deepEqual(cancelled.result, { written: true });
  await registry.close();
});

test("max runtime expiry aborts cleanup, holds the slot and keeps the error code", async () => {
  const registry = new ReviewJobRegistry({
    limits: baseLimits({ maxJobRuntimeMs: 20, cancelGraceMs: 300 }),
  });
  let cleaned = false;
  const job = registry.start({
    run: async ({ signal }) => {
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
      cleaned = true;
      throw Object.assign(new Error("timed out"), { name: "AbortError" });
    },
  });
  await registry.wait(job, 500);
  assert.equal(job.state, "failed");
  assert.equal(job.error.code, "budget_exceeded");
  assert.equal(registry.activeCount(), 1, "cleanup still holds the concurrency slot");
  await job.task;
  assert.equal(cleaned, true);
  assert.equal(registry.activeCount(), 0);
  const next = registry.start({ run: async () => ({ ok: true }) });
  await next.done;
  assert.equal(next.state, "done");
  await registry.close();
});

test("cancel grace bounds cleanup wait and releases a stuck task slot", async () => {
  const registry = new ReviewJobRegistry({ limits: baseLimits({ cancelGraceMs: 30 }) });
  const job = registry.start({ run: async () => new Promise(() => {}) });
  const started = Date.now();
  const cancelled = await registry.cancel(job);
  assert.equal(cancelled.state, "cancelled");
  assert.ok(Date.now() - started >= 20, "cancel waits for the bounded grace before returning");
  assert.equal(registry.activeCount(), 0);
  const next = registry.start({ run: async () => ({ ok: true }) });
  await next.done;
  assert.equal(next.state, "done");
  await registry.close();
});

test("close aborts active jobs and waits bounded for staging cleanup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "review-jobs-close-"));
  const temp = join(dir, "staging.tmp");
  try {
    const registry = new ReviewJobRegistry({ limits: baseLimits() });
    let createdResolve;
    const created = new Promise((resolve) => {
      createdResolve = resolve;
    });
    const job = registry.start({
      run: async ({ signal }) => {
        await writeFile(temp, "partial");
        createdResolve();
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        await new Promise((resolve) => setTimeout(resolve, 25));
        await unlink(temp);
        throw Object.assign(new Error("closed"), { name: "AbortError" });
      },
    });
    await created;
    await registry.close();
    assert.equal(job.state, "cancelled");
    await assert.rejects(stat(temp));
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancelling during review export publication reports done and keeps the new file", async () => {
  const root = await mkdtemp(join(tmpdir(), "review-publish-race-"));
  try {
    let cancelPromise = null;
    let resolveJobId;
    const jobIdReady = new Promise((resolve) => {
      resolveJobId = resolve;
    });
    const composed = composeReviewExport(currentOwner(), {
      env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root },
      assemble: fakeAssembler(),
      beforePublishCommit: async () => {
        const currentJobId = await jobIdReady;
        cancelPromise = composed.call("animator_export_html", {
          operation: "cancel",
          job_id: currentJobId,
        });
        await new Promise((resolve) => setTimeout(resolve, 25));
      },
    });
    const exported = parse(
      await composed.call("animator_export_html", {
        operation: "export",
        source: "current",
        base_revision: 3,
        output: "review.html",
        wait_ms: 0,
      }),
    );
    assert.equal(exported.isError, false, JSON.stringify(exported.body));
    const jobId = exported.body.job_id;
    resolveJobId(jobId);
    const finished = parse(
      await composed.call("animator_export_html", { operation: "status", job_id: jobId, wait_ms: 5000 }),
    );
    assert.equal(finished.body.state, "done");
    assert.ok(cancelPromise !== null, "publish commit hook ran");
    const cancelResult = parse(await cancelPromise);
    assert.equal(cancelResult.isError, false);
    assert.equal(cancelResult.body.state, "done");
    assert.equal(cancelResult.body.cancelled, false);
    const html = await readFile(join(root, "review.html"), "utf8");
    assert.ok(html.includes("review"));
    await composed.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
