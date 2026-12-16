// Private production bundle and ephemeral IndexedDB, no running editor or server.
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
const outDir = await mkdtemp(join(tmpdir(), "library-bridge-"));
let browser;
try {
  await build({
    root, configFile: false, publicDir: false, logLevel: "error",
    build: { outDir, target: "esnext", rollupOptions: {
      input: { library: join(root, "src/bridge/library.ts"), session: join(root, "src/session/index.ts") },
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
    const { executeLibrary } = await import("/library.js");
    const session = window.session = await createAnimatorSession();
    session.loadRon(ron);
    const doc = session.snapshot().document;
    const clip = doc.clips[0].id;
    window.call = args => executeLibrary(session, args, clip);
    window.original = session.exportRon().document;
    return { clip, revision: session.revision, joint: doc.skeleton.nodes[0].id };
  }, orbit);
  const call = args => page.evaluate(a => window.call(a), args);
  const save = { action: "save", label: "Orbit sample", base_revision: start.revision };
  const reject = async (args, code) => {
    const r = await call(args);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.error.code, code, JSON.stringify(r));
  };
  await reject({ ...save, base_revision: start.revision + 1 }, "stale_revision");
  await reject({ ...save, clip: "absent" }, "invalid_argument");
  const result = await call(save);
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.entry.clip_id, start.clip);
  await reject({ ...save, label: "ORBIT SAMPLE" }, "duplicate_label");
  await reject({ ...save, overwrite: true }, "invalid_argument");
  const page1 = await call({ action: "list", query: "bit SAM", limit: 1 });
  assert.deepEqual(page1.entries, [result.entry]);
  assert.equal(page1.total, 1);
  assert.deepEqual((await call({ action: "list", source: "saved", offset: 1 })).entries, []);
  const { id, updated_at } = result.entry;
  const transfer = { action: "transfer", source: "saved", id, updated_at, target_clip: "orbit_copy",
    bake_fps: 30, target_stack: "suppress", base_revision: start.revision, node_map: { [start.joint]: start.joint } };
  await reject({ ...transfer, updated_at: updated_at + 1 }, "conflict");
  await reject({ ...transfer, target_clip: start.clip }, "duplicate_clip");
  await reject({ ...transfer, id: "missing" }, "not_found");
  await reject({ ...transfer, node_map: { unknown: start.joint } }, "invalid_argument");
  await reject({ ...transfer, node_map: { [start.joint]: "absent" } }, "invalid_argument");
  const { target_stack, ...strict } = transfer;
  await reject(strict, "retarget_error");
  const pristine = () => page.evaluate(() => window.original === window.session.exportRon().document);
  assert.ok(await pristine());
  const undo = () => page.evaluate(() => window.session.undo(window.session.revision));
  const inserted = await call(transfer);
  assert.ok(inserted.ok, JSON.stringify(inserted));
  assert.equal(inserted.revision, start.revision + 1);
  assert.ok(inserted.mapped > 0);
  assert.equal(await page.evaluate(() => window.session.snapshot().document.clips.at(-1).id), transfer.target_clip);
  await reject(transfer, "stale_revision");
  const base_revision = await undo();
  assert.ok(await pristine());
  const bundled = await call({ action: "list", source: "bundled", query: "orbit" });
  const motion = bundled.entries.find(e => e.clip_id === start.clip);
  assert.ok(motion, JSON.stringify(bundled));
  const request = { action: "transfer", source: "bundled", id: motion.id, base_revision, bake_fps: 30, target_stack, target_clip: "from_bundle" };
  const race = await page.evaluate(async args => Promise.all([window.call(args), window.call(args)]), request);
  assert.equal(race.filter(r => r.ok).length, 1, JSON.stringify(race));
  assert.equal(race.find(r => !r.ok).error.code, "stale_revision");
  await undo();
  assert.ok(await pristine());
  // A project reload can reset revision to zero while the store read is pending.
  const reopened = await page.evaluate(async args => {
    const s = window.session;
    const revision = s.loadRon(window.original);
    const pending = window.call({ ...args, base_revision: revision });
    const other = s.snapshot().document;
    other.clips[0].name = "Different project";
    const next = s.loadJson(JSON.stringify(other));
    const result = await pending;
    return [revision, next, result.error?.code, s.snapshot().document.clips[0].name];
  }, transfer);
  assert.deepEqual(reopened, [0, 0, "stale_revision", "Different project"]);
  await page.evaluate(() => window.session.dispose());
  console.log("Orbit: saved, searched, transferred saved and bundled, undid both, rejected stale/concurrent/invalid/duplicate requests");
} finally {
  await browser?.close();
  await rm(outDir, { recursive: true, force: true });
}
