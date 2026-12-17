// Browser-side checkpoint store: one isolated namespace per loaded document.
//
// Private production bundle plus an ephemeral page, no running editor or server.
// Run from `animator/editor` with Playwright and Chromium:
//   node --test tests/checkpoint-bridge.mjs
import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const orbit = await readFile(new URL("../../../examples/orbit/animator.ron", import.meta.url), "utf8");
const outDir = await mkdtemp(join(tmpdir(), "checkpoint-bridge-"));
let browser;
try {
  await build({
    root, configFile: false, publicDir: false, logLevel: "error",
    build: { outDir, target: "esnext", rollupOptions: {
      input: {
        checkpoint: join(root, "src/bridge/checkpoint.ts"),
        session: join(root, "src/session/index.ts"),
      },
      preserveEntrySignatures: "strict", output: { entryFileNames: "[name].js" },
    } },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost" || url.pathname.includes("..")) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    return route.fulfill({ path: join(outDir, url.pathname) });
  });
  await page.goto("http://localhost/");

  const start = await page.evaluate(async ron => {
    const { createAnimatorSession } = await import("/session.js");
    const {
      CheckpointStore,
      CHECKPOINT_BUDGET_BYTES,
      executeCheckpoint,
    } = await import("/checkpoint.js");
    const session = await createAnimatorSession();
    session.loadRon(ron);
    const store = new CheckpointStore();
    window.call = (args, target = store) => executeCheckpoint(session, args, target);
    window.session = session;
    window.store = store;
    window.fresh = () => new CheckpointStore();
    window.budget = CHECKPOINT_BUDGET_BYTES;
    window.original = session.snapshot().document;
    return { revision: session.revision };
  }, orbit);
  const call = (args, fresh = false) =>
    page.evaluate(
      ([value, useFresh]) => window.call(value, useFresh ? window.fresh() : window.store),
      [args, fresh],
    );
  const revision = () => page.evaluate(() => window.session.revision);
  const document = () => page.evaluate(() => window.session.snapshot().document);

  assert.ok((await document()).clips.some(clip => clip.id === "wave"));
  const saved = await call({ operation: "save", name: "initial" });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.checkpoint.revision, start.revision);
  assert.ok(saved.checkpoint.bytes > 0);

  const refused = await call({ operation: "save", name: "initial" });
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /already exists/);

  const edited = await page.evaluate(r => {
    const next = window.session.apply(r, {
      type: "set_keyframe",
      clip: "wave",
      node: "upper_arm.L",
      channel: "rotation",
      time_s: 0.5,
      value: 0.4,
      interpolation: { mode: "linear" },
    });
    return next;
  }, start.revision);
  assert.ok(edited > start.revision);

  const changed = await document();
  assert.notDeepEqual(changed, await page.evaluate(() => window.original));
  const compared = await call({ operation: "compare", name: "initial" });
  assert.equal(compared.ok, true, JSON.stringify(compared));
  assert.equal(compared.revision, edited);
  assert.deepEqual(compared.target, { kind: "document", revision: edited });
  assert.deepEqual(compared.changed_node_ids, ["upper_arm.L"]);
  assert.equal(compared.clips[0].clip, "wave");
  assert.equal(compared.clips[0].first_time_s, 0.5);
  assert.equal(compared.clips[0].last_time_s, 0.5);
  assert.ok(compared.changes.some(change => change.path.endsWith("/0.5/value")));
  assert.equal(Object.hasOwn(compared, "document"), false);
  assert.equal(await revision(), edited);
  assert.deepEqual(await document(), changed);
  const samePair = await call({ operation: "compare", name: "initial", against: "initial" });
  assert.equal(samePair.change_count, 0);
  const unknownCompare = await call({ operation: "compare", name: "missing" });
  assert.equal(unknownCompare.error.code, "invalid_argument");
  assert.match(unknownCompare.error.message, /unknown checkpoint missing/);
  // The session throws here; the bridge client converts it to a wire error.
  await assert.rejects(call({ operation: "restore", name: "initial", base_revision: start.revision }),
    /base_revision 0 does not match current revision 1/);
  assert.equal(await revision(), edited);
  assert.deepEqual(await document(), changed);

  const restored = await call({ operation: "restore", name: "initial", base_revision: edited });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(restored.revision, edited + 1);
  assert.deepEqual(await document(), await page.evaluate(() => window.original));

  // A restore is one ordinary undo step.
  const undone = await page.evaluate(r => window.session.undo(r), restored.revision);
  assert.equal(undone, edited + 2);
  assert.deepEqual(await document(), changed);
  const redone = await page.evaluate(r => window.session.redo(r), undone);
  assert.equal(redone, edited + 3);
  assert.deepEqual(await document(), await page.evaluate(() => window.original));

  // The 4 MiB budget refuses an oversized snapshot and a refused replacement
  // preserves the saved bytes, so nothing is silently overwritten.
  const baseline = await call({ operation: "save", name: "baseline", replace: true });
  assert.equal(baseline.ok, true);
  const bulkRevision = await page.evaluate(() => {
    const huge = JSON.parse(JSON.stringify(window.original));
    const clip = huge.clips.find(item => item.id === "wave");
    const track = clip.transform_tracks.find(item => item.node === "upper_arm.L");
    track.rotation = Array.from({ length: 80000 }, (_, index) => ({
      time_s: index * 0.001,
      value: 0,
      interpolation: { mode: "linear" },
    }));
    clip.duration_s = 80;
    return window.session.apply(window.session.revision, { type: "replace_document", document: huge });
  });
  assert.ok(bulkRevision > redone);
  const over = await call({ operation: "save", name: "bulk" });
  assert.equal(over.ok, false);
  assert.match(over.error.message, /checkpoint storage is limited to 4194304 bytes/);
  assert.equal(over.revision, bulkRevision);
  const replaced = await call({ operation: "save", name: "baseline", replace: true });
  assert.equal(replaced.ok, false);
  assert.match(replaced.error.message, /checkpoint storage is limited to 4194304 bytes/);
  const listed = await call({ operation: "list" });
  assert.deepEqual(listed.checkpoints.map(entry => entry.name), ["baseline", "initial"]);
  assert.equal(listed.total_bytes, baseline.total_bytes);
  const bulk = await page.evaluate(b => window.budget === b, 4 * 1024 * 1024);
  assert.equal(bulk, true);

  // A new store (the next mount) starts empty: snapshots never cross documents.
  const fresh = await call({ operation: "list" }, true);
  assert.deepEqual(fresh.checkpoints, []);
  const crossed = await call({ operation: "restore", name: "baseline", base_revision: bulkRevision }, true);
  assert.equal(crossed.ok, false);
  assert.match(crossed.error.message, /unknown checkpoint baseline/);
  assert.equal(await revision(), bulkRevision);

  const recovered = await call({ operation: "restore", name: "baseline", base_revision: bulkRevision });
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.deepEqual(await document(), await page.evaluate(() => window.original));

  const dropped = await call({ operation: "drop", name: "initial" });
  assert.equal(dropped.ok, true);
  assert.deepEqual(dropped.checkpoints.map(entry => entry.name), ["baseline"]);
  assert.equal(dropped.revision, bulkRevision + 1);
} finally {
  await browser?.close();
  await rm(outDir, { recursive: true, force: true });
}
