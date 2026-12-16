// Headless Chromium acceptance for the browser-local autosave recovery store.
//
// Run from `animator/editor`, with playwright reachable on NODE_PATH and a
// Chromium headless shell at CHROMIUM_PATH. Playwright is not a dependency of
// this package, so both paths point at your own install:
//
//   NODE_PATH=<playwright node_modules> \
//   CHROMIUM_PATH=<headless shell> \
//   node --test tests/recovery-store.mjs
//
// The TypeScript module is transpiled to plain ESM and served from a temporary
// loopback page; the browser owns the IndexedDB. Nothing is written to `dist`
// or to any shared Vite output, and no captures or images are produced: every
// assertion reads structured values returned from the page.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ts = require("typescript");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const storeSource = await readFile(join(editorRoot, "src/recovery/store.ts"), "utf8");
const storeModule = ts.transpileModule(storeSource, {
  fileName: "store.ts",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    isolatedModules: true,
  },
}).outputText;

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>recovery store test</title></head>
<body><p data-test-page="recovery-store">recovery store test page</p></body></html>`;

const RON = '(version: 1, nodes: [], clips: [{ id: "idle", duration_s: 1.5 }])';
const JSON_DOC = JSON.stringify({ version: 1, clips: [{ id: "walk", duration_s: 0.6 }] });
const BIG_RON = `(version: 1, clips: [\n${'  { id: "walk", duration_s: 0.6, tracks: [] },\n'.repeat(1200)}])`;

let server;
let browser;
let context;
let page;
const pageErrors = [];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function evaluate(fn, arg) {
  return page.evaluate(fn, arg);
}

async function deleteDatabase(name) {
  await page.evaluate(
    (database) =>
      new Promise((done) => {
        const request = indexedDB.deleteDatabase(database);
        request.onsuccess = done;
        request.onerror = done;
        request.onblocked = done;
      }),
    name,
  );
}

before(async () => {
  server = createServer((request, response) => {
    const url = request.url ?? "/";
    if (url === "/" || url.startsWith("/index.html")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (url === "/store.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      response.end(storeModule);
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--no-first-run"],
  });
  context = await browser.newContext();
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  await page.goto(`http://127.0.0.1:${port}/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((done) => server.close(done));
});

test("stores a versioned RON snapshot and lists metadata only", async () => {
  const result = await evaluate(async (args) => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({ namespace: "recovery-save" });
    const saved = await api.save({
      project_label: "  Skeleton Run  ",
      text: args.ron,
      format: "ron",
      character_id: "skeleton",
    });
    const transactions = [];
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode) {
      transactions.push(Array.isArray(stores) ? stores.slice() : [stores]);
      return original.call(this, stores, mode);
    };
    let listed;
    try {
      listed = await api.list();
    } finally {
      IDBDatabase.prototype.transaction = original;
    }
    const fetched = await api.get(saved.id);
    const textBytes = new TextEncoder().encode(args.ron).byteLength;
    const json = JSON.stringify(listed);
    api.close();
    return {
      saved,
      listed,
      fetched,
      textBytes,
      listedKeys: Object.keys(listed.drafts[0] ?? {}).sort(),
      transactionStores: transactions.map((stores) => stores.slice().sort()),
      containsSnapshot: json.includes(args.ron),
      schemaVersion: store.RECOVERY_STORE_SCHEMA_VERSION,
      recordVersion: store.RECOVERY_RECORD_VERSION,
      defaultName: store.recoveryDatabaseName(),
      formats: [...store.RECOVERY_FORMATS],
    };
  }, { ron: BIG_RON });

  assert.equal(result.saved.record_version, 1);
  assert.equal(result.saved.project_label, "Skeleton Run");
  assert.equal(result.saved.format, "ron");
  assert.equal(result.saved.character_id, "skeleton");
  assert.equal(result.saved.text_bytes, result.textBytes);
  assert.ok(result.textBytes > 50_000, "snapshot must be large enough to matter");
  assert.equal(result.saved.created_at, result.saved.updated_at);
  assert.ok(result.saved.id.length > 0, "a draft ID is always generated");
  assert.deepEqual(result.listedKeys, [
    "character_id",
    "created_at",
    "format",
    "id",
    "project_label",
    "record_version",
    "text_bytes",
    "updated_at",
  ]);
  assert.deepEqual(result.listed.skipped, []);
  assert.equal(result.listed.drafts.length, 1);
  assert.equal(
    result.containsSnapshot,
    false,
    "listing must not carry the snapshot body",
  );
  assert.deepEqual(result.transactionStores, [["drafts"]]);
  assert.equal(result.fetched.text, BIG_RON);
  assert.equal(result.fetched.character_id, "skeleton");
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.recordVersion, 1);
  assert.equal(result.defaultName, "avengine.animator.recovery.default");
  assert.deepEqual(result.formats, ["ron", "json"]);
});

test("accepts JSON documents and rejects blobs and excluded fields", async () => {
  const result = await evaluate(async (args) => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({ namespace: "recovery-validate" });
    const failures = {};
    const attempt = async (name, input) => {
      try {
        await api.save(input);
        failures[name] = null;
      } catch (error) {
        failures[name] = { kind: error.kind, field: error.detail?.field ?? null };
      }
    };
    const json = await api.save({
      project_label: "Walk",
      text: args.json,
      format: "json",
    });
    await attempt("badFormat", {
      project_label: "Walk",
      text: args.json,
      format: "ghost",
    });
    await attempt("badJson", {
      project_label: "Walk",
      text: "{ not json }",
      format: "json",
    });
    await attempt("scalarJson", {
      project_label: "Walk",
      text: '"aGVsbG8="',
      format: "json",
    });
    await attempt("emptyText", { project_label: "Walk", text: "   ", format: "ron" });
    await attempt("oversized", {
      project_label: "Walk",
      text: "x".repeat(store.RECOVERY_MAX_SNAPSHOT_BYTES + 1),
      format: "ron",
    });
    await attempt("emptyLabel", { project_label: "  ", text: args.json, format: "json" });
    await attempt("blobCharacter", {
      project_label: "Walk",
      text: args.json,
      format: "json",
      character_id: "data:image/png;base64,AAAA",
    });
    await attempt("ghost", {
      project_label: "Walk",
      text: args.json,
      format: "json",
      ghost: { object_url: "blob:http://localhost/123" },
    });
    await attempt("blob", {
      project_label: "Walk",
      text: args.json,
      format: "json",
      blob: new Blob(["pixels"]),
    });
    await attempt("secret", {
      project_label: "Walk",
      text: args.json,
      format: "json",
      secret: "bridge-secret",
    });
    await attempt("token", {
      project_label: "Walk",
      text: args.json,
      format: "json",
      mcp_settings: { token: "t" },
    });
    const nullCharacter = await api.save({
      project_label: "Walk",
      text: args.json,
      format: "json",
      character_id: "   ",
    });
    const after = await api.list();
    api.close();
    return { json, nullCharacter, failures, after };
  }, { json: JSON_DOC });

  assert.equal(result.json.format, "json");
  assert.equal(result.json.character_id, null);
  assert.equal(result.nullCharacter.character_id, null);
  assert.equal(result.failures.badFormat.kind, "invalid_input");
  assert.equal(result.failures.badFormat.field, "format");
  assert.equal(result.failures.badJson.field, "text");
  assert.equal(result.failures.scalarJson.field, "text");
  assert.equal(result.failures.emptyText.field, "text");
  assert.equal(result.failures.oversized.field, "text");
  assert.equal(result.failures.emptyLabel.field, "project_label");
  assert.equal(result.failures.blobCharacter.field, "character_id");
  assert.equal(result.failures.ghost.kind, "invalid_input");
  assert.equal(result.failures.ghost.field, "ghost");
  assert.equal(result.failures.blob.field, "blob");
  assert.equal(result.failures.secret.field, "secret");
  assert.equal(result.failures.token.field, "mcp_settings");
  assert.deepEqual(
    result.after.drafts.map((draft) => draft.project_label),
    ["Walk"],
    "only the two valid saves remain",
  );
});

test("keeps a separate draft per tab and latest wins inside one tab", async () => {
  const namespace = "recovery-tabs";
  const firstDraftId = await page.evaluate(async (name) => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({ namespace: name });
    const id = api.draftId;
    api.close();
    return id;
  }, namespace);

  const secondPage = await context.newPage();
  secondPage.on("pageerror", (error) => pageErrors.push(error.message));
  await secondPage.goto(page.url());
  try {
    const secondDraftId = await secondPage.evaluate(async (name) => {
      const store = await import("/store.js");
      const api = store.createRecoveryStore({ namespace: name });
      const id = api.draftId;
      api.close();
      return id;
    }, namespace);

    const tabOne = await page.evaluate(
      async ({ name, draftId }) => {
        const store = await import("/store.js");
        const api = store.createRecoveryStore({ namespace: name, draft_id: draftId });
        const scheduled = store.createRecoveryScheduler({
          store: api,
          draft_id: draftId,
          debounce_ms: 20,
          lifecycle: null,
        });
        scheduled.schedule({
          project_label: "Shared Project",
          text: '(version: 1, clips: [{ id: "one" }])',
          format: "ron",
        });
        scheduled.schedule({
          project_label: "Shared Project",
          text: '(version: 1, clips: [{ id: "two" }])',
          format: "ron",
        });
        const pendingBefore = scheduled.pending();
        await new Promise((done) => setTimeout(done, 120));
        const pendingAfter = scheduled.pending();
        await scheduled.dispose();
        api.close();
        return { pendingBefore, pendingAfter };
      },
      { name: namespace, draftId: firstDraftId },
    );

    const tabTwo = await secondPage.evaluate(
      async ({ name, draftId }) => {
        const store = await import("/store.js");
        const api = store.createRecoveryStore({ namespace: name, draft_id: draftId });
        const scheduled = store.createRecoveryScheduler({
          store: api,
          draft_id: draftId,
          debounce_ms: 20,
          lifecycle: null,
        });
        scheduled.schedule({
          project_label: "Shared Project",
          text: '(version: 1, clips: [{ id: "other" }])',
          format: "ron",
        });
        await scheduled.flush();
        await scheduled.dispose();
        api.close();
        return true;
      },
      { name: namespace, draftId: secondDraftId },
    );

    const listed = await page.evaluate(async (name) => {
      const store = await import("/store.js");
      const api = store.createRecoveryStore({ namespace: name });
      const all = await api.list();
      const bodies = {};
      for (const draft of all.drafts) bodies[draft.id] = (await api.get(draft.id)).text;
      api.close();
      return { drafts: all.drafts, bodies };
    }, namespace);

    assert.notEqual(secondDraftId, firstDraftId, "each tab owns a unique draft ID");
    assert.equal(tabTwo, true);
    assert.equal(tabOne.pendingBefore, true);
    assert.equal(tabOne.pendingAfter, false);
    assert.equal(listed.drafts.length, 2, "two tabs keep two drafts");
    const byId = Object.fromEntries(listed.drafts.map((draft) => [draft.id, draft]));
    assert.deepEqual(Object.keys(byId).sort(), [firstDraftId, secondDraftId].sort());
    assert.match(listed.bodies[firstDraftId], /"two"/, "the newest edit in a tab wins");
    assert.match(listed.bodies[secondDraftId], /"other"/);
    assert.equal(byId[firstDraftId].project_label, "Shared Project");
  } finally {
    await secondPage.close();
    await deleteDatabase(`avengine.animator.recovery.${namespace}`);
  }
});

test("reload finds the draft for the same project", async () => {
  const saved = await evaluate(async (args) => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({
      namespace: "recovery-reload",
      draft_id: "reload-tab",
    });
    const scheduler = store.createRecoveryScheduler({
      store: api,
      debounce_ms: 0,
      lifecycle: null,
    });
    scheduler.schedule({
      project_label: "Reload Me",
      text: args.ron,
      format: "ron",
      character_id: "orbit",
    });
    const written = await scheduler.flush();
    await scheduler.dispose();
    api.close();
    return written;
  }, { ron: RON });

  await page.reload();
  const result = await evaluate(async (id) => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({ namespace: "recovery-reload" });
    const listed = await api.list();
    let fetched = null;
    let failure = null;
    try {
      fetched = await api.get(id);
    } catch (error) {
      failure = { kind: error.kind };
    }
    const removed = await api.remove(id);
    const removedAgain = await api.remove(id);
    api.close();
    return { listed, fetched, failure, removed, removedAgain };
  }, saved.id);

  assert.equal(result.failure, null);
  assert.equal(result.listed.drafts.length, 1);
  assert.equal(result.listed.drafts[0].id, saved.id);
  assert.equal(result.fetched.project_label, "Reload Me");
  assert.equal(result.fetched.character_id, "orbit");
  assert.equal(result.fetched.text, RON);
  assert.equal(result.fetched.created_at, saved.created_at);
  assert.equal(result.removed, true);
  assert.equal(result.removedAgain, false);
  assert.equal((await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({ namespace: "recovery-reload" });
    const listed = await api.list();
    api.close();
    return listed.drafts.length;
  })), 0);
});

test("bounds retention and clears explicitly", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({
      namespace: "recovery-retention",
      max_drafts: 2,
    });
    const ids = [];
    for (const name of ["first", "second", "third"]) {
      const saved = await api.save({
        project_label: name,
        text: `(version: 1, name: "${name}")`,
        format: "ron",
        draft_id: `retention-${name}`,
      });
      ids.push(saved.id);
    }
    const bounded = await api.list();
    const explicit = await api.remove(ids[2]);
    const afterRemove = await api.list();
    const cleared = await api.clear();
    const afterClear = await api.list();

    const shortLived = store.createRecoveryStore({
      namespace: "recovery-retention-age",
      retention_ms: 20,
    });
    const old = await shortLived.save({
      project_label: "Old",
      text: "(version: 1)",
      format: "ron",
      draft_id: "age-old",
    });
    await new Promise((done) => setTimeout(done, 40));
    const fresh = await shortLived.save({
      project_label: "Fresh",
      text: "(version: 1)",
      format: "ron",
      draft_id: "age-fresh",
    });
    const aged = await shortLived.list();
    shortLived.close();

    const pruned = store.createRecoveryStore({
      namespace: "recovery-prune",
      max_drafts: 5,
    });
    for (const name of ["a", "b", "c"]) {
      await pruned.save({
        project_label: name.toUpperCase(),
        text: `(${name})`,
        format: "ron",
        draft_id: `prune-${name}`,
      });
    }
    const beforePrune = await pruned.list();
    const pruneResult = await pruned.prune({ max_drafts: 1 });
    const afterPrune = await pruned.list();
    pruned.close();
    api.close();
    return {
      bounded,
      explicit,
      afterRemove,
      cleared,
      afterClear,
      aged,
      old,
      fresh,
      beforePrune,
      pruneResult,
      afterPrune,
    };
  });

  assert.deepEqual(
    result.bounded.drafts.map((draft) => draft.project_label),
    ["third", "second"],
    "only the newest drafts survive the cap",
  );
  assert.equal(result.explicit, true);
  assert.deepEqual(
    result.afterRemove.drafts.map((draft) => draft.project_label),
    ["second"],
  );
  assert.equal(result.cleared, 1);
  assert.deepEqual(result.afterClear.drafts, []);
  assert.deepEqual(
    result.aged.drafts.map((draft) => draft.project_label),
    ["Fresh"],
    "expired drafts are pruned on the next save",
  );
  assert.equal(result.beforePrune.drafts.length, 3);
  assert.equal(result.pruneResult.removed.length, 2);
  assert.deepEqual(
    result.afterPrune.drafts.map((draft) => draft.project_label),
    ["C"],
  );
});

test("debounces writes and flushes on visibility and pagehide", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({ namespace: "recovery-debounce" });
    const listeners = new Map();
    const target = {
      addEventListener(type, listener) {
        const list = listeners.get(type) ?? [];
        list.push(listener);
        listeners.set(type, list);
      },
      removeEventListener(type, listener) {
        const list = listeners.get(type) ?? [];
        listeners.set(type, list.filter((entry) => entry !== listener));
      },
      document: { visibilityState: "visible" },
    };
    const scheduler = store.createRecoveryScheduler({
      store: api,
      debounce_ms: 60,
      lifecycle: target,
    });
    const fire = (type) => {
      for (const listener of listeners.get(type) ?? []) listener();
      return new Promise((done) => setTimeout(done, 80));
    };
    scheduler.schedule({ project_label: "Debounce", text: "(one)", format: "ron" });
    scheduler.schedule({ project_label: "Debounce", text: "(two)", format: "ron" });
    const immediate = (await api.list()).drafts.length;
    await new Promise((done) => setTimeout(done, 150));
    const settled = await api.list();
    const settledText = (await api.get(settled.drafts[0].id)).text;
    const pendingAfterDebounce = scheduler.pending();

    scheduler.schedule({ project_label: "Debounce", text: "(three)", format: "ron" });
    target.document.visibilityState = "hidden";
    await fire("visibilitychange");
    const afterHidden = await api.list();
    const hiddenText = (await api.get(afterHidden.drafts[0].id)).text;
    target.document.visibilityState = "visible";

    scheduler.schedule({ project_label: "Debounce", text: "(four)", format: "ron" });
    await fire("pagehide");
    const afterPageHide = await api.list();
    const pageHideText = (await api.get(afterPageHide.drafts[0].id)).text;

    const listenerCounts = {
      pagehide: (listeners.get("pagehide") ?? []).length,
      visibilitychange: (listeners.get("visibilitychange") ?? []).length,
    };
    await scheduler.dispose();
    const afterDispose = {
      pagehide: (listeners.get("pagehide") ?? []).length,
      visibilitychange: (listeners.get("visibilitychange") ?? []).length,
      listenersCleared: [...listeners.values()].every((list) => list.length === 0),
    };
    api.close();
    return {
      immediate,
      settledCount: settled.drafts.length,
      settledText,
      pendingAfterDebounce,
      hiddenText,
      pageHideText,
      listenerCounts,
      afterDispose,
    };
  });

  assert.equal(result.immediate, 0, "the debounce holds the first write back");
  assert.equal(result.settledCount, 1);
  assert.equal(result.settledText, "(two)", "the last scheduled snapshot wins");
  assert.equal(result.pendingAfterDebounce, false);
  assert.equal(result.hiddenText, "(three)", "hiding the page flushes immediately");
  assert.equal(result.pageHideText, "(four)", "pagehide flushes immediately");
  assert.deepEqual(
    result.listenerCounts,
    { pagehide: 1, visibilitychange: 1 },
    "one listener per lifecycle event while running",
  );
  assert.deepEqual(result.afterDispose, {
    pagehide: 0,
    visibilitychange: 0,
    listenersCleared: true,
  });
});

test("a pending or in-flight save never resurrects a cleared draft", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({
      namespace: "recovery-race",
      draft_id: "race-tab",
    });
    const scheduler = store.createRecoveryScheduler({
      store: api,
      draft_id: "race-tab",
      debounce_ms: 1000,
      lifecycle: null,
    });

    scheduler.schedule({ project_label: "Race", text: "(pending)", format: "ron" });
    const clearedWhilePending = await scheduler.clear();
    await new Promise((done) => setTimeout(done, 30));
    const afterPendingClear = await api.list();
    const pendingAfterClear = scheduler.pending();

    scheduler.schedule({ project_label: "Race", text: "(inflight)", format: "ron" });
    // Delay `save` so the write is genuinely in flight when the clear runs.
    const originalSave = api.save;
    api.save = async (input, options) => {
      await new Promise((done) => setTimeout(done, 40));
      return originalSave(input, options);
    };
    const racing = scheduler.flush();
    await new Promise((done) => setTimeout(done, 5));
    const clearing = scheduler.clear();
    const [write, removed] = await Promise.allSettled([racing, clearing]);
    await new Promise((done) => setTimeout(done, 40));
    const afterRace = await api.list();
    api.save = originalSave;
    await scheduler.dispose();
    api.close();
    return {
      clearedWhilePending,
      pendingAfterClear,
      afterPendingClearCount: afterPendingClear.drafts.length,
      write: write.status,
      writeValue: write.status === "fulfilled" ? write.value : null,
      removed: removed.status === "fulfilled" ? removed.value : null,
      afterRaceCount: afterRace.drafts.length,
      disposeAgain: await scheduler.dispose(),
    };
  });

  assert.equal(result.clearedWhilePending, 0);
  assert.equal(result.pendingAfterClear, false);
  assert.equal(result.afterPendingClearCount, 0);
  assert.equal(result.removed, 1, "the clear removes the in-flight draft");
  assert.equal(result.afterRaceCount, 0, "a racing save leaves nothing behind");
  assert.equal(result.disposeAgain, undefined);
});

test("a pending draft is written on dispose and rejected afterwards", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({
      namespace: "recovery-dispose",
      draft_id: "dispose-tab",
    });
    const scheduler = store.createRecoveryScheduler({
      store: api,
      draft_id: "dispose-tab",
      debounce_ms: 5000,
      lifecycle: null,
    });
    scheduler.schedule({ project_label: "Dispose", text: "(last edit)", format: "ron" });
    await scheduler.dispose();
    const drafts = await api.list();
    let scheduleFailure = null;
    let flushFailure = null;
    try {
      scheduler.schedule({ project_label: "Dispose", text: "(late)", format: "ron" });
    } catch (error) {
      scheduleFailure = { kind: error.kind };
    }
    try {
      await scheduler.flush();
    } catch (error) {
      flushFailure = { kind: error.kind };
    }
    const text = drafts.drafts.length ? (await api.get(drafts.drafts[0].id)).text : null;
    const disposed = scheduler.disposed;
    api.close();
    return {
      count: drafts.drafts.length,
      text,
      scheduleFailure,
      flushFailure,
      disposed,
    };
  });

  assert.equal(result.count, 1, "disposal must not drop the last pending edit");
  assert.equal(result.text, "(last edit)");
  assert.equal(result.scheduleFailure.kind, "disposed");
  assert.equal(result.flushFailure.kind, "disposed");
  assert.equal(result.disposed, true);
});

test("reports quota and blocked failures and keeps the pending draft", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({
      namespace: "recovery-quota",
      draft_id: "quota-tab",
    });
    const errors = [];
    const scheduler = store.createRecoveryScheduler({
      store: api,
      draft_id: "quota-tab",
      lifecycle: null,
      onError: (error) => errors.push(error.kind),
    });
    scheduler.schedule({ project_label: "Quota", text: "(draft)", format: "ron" });

    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      throw new DOMException("quota full", "QuotaExceededError");
    };
    let quota = null;
    try {
      await scheduler.flush();
    } catch (error) {
      quota = { kind: error.kind, cause: error.detail?.cause ?? null };
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
    const afterQuota = {
      pending: scheduler.pending(),
      lastError: scheduler.lastError()?.kind ?? null,
      stored: (await api.list()).drafts.length,
    };

    const retried = await scheduler.flush();
    const afterRetry = {
      pending: scheduler.pending(),
      lastError: scheduler.lastError()?.kind ?? null,
      stored: (await api.list()).drafts.length,
      text: (await api.get(retried.id)).text,
    };
    await scheduler.dispose();

    const blockedFactory = {
      open() {
        const request = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
          addEventListener() {},
          removeEventListener() {},
        };
        queueMicrotask(() => request.onblocked?.());
        return request;
      },
    };
    const blockedStore = store.createRecoveryStore({
      namespace: "recovery-blocked",
      factory: blockedFactory,
    });
    let blocked = null;
    try {
      await blockedStore.list();
    } catch (error) {
      blocked = { kind: error.kind };
    }
    blockedStore.close();
    api.close();
    return { quota, afterQuota, afterRetry, errors, blocked };
  });

  assert.equal(result.quota.kind, "quota_exceeded");
  assert.equal(result.quota.cause, "quota full");
  assert.equal(result.afterQuota.pending, true, "a failed write keeps its draft");
  assert.equal(result.afterQuota.lastError, "quota_exceeded");
  assert.equal(result.afterQuota.stored, 0);
  assert.equal(result.afterRetry.pending, false);
  assert.equal(result.afterRetry.lastError, null);
  assert.equal(result.afterRetry.stored, 1);
  assert.equal(result.afterRetry.text, "(draft)");
  assert.deepEqual(result.errors, ["quota_exceeded"]);
  assert.equal(result.blocked.kind, "blocked");
});

test("reports disabled storage and newer schemas instead of writing", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const problems = {};
    const probe = async (name, factory) => {
      try {
        const api = store.createRecoveryStore({ namespace: name, factory });
        await api.list();
        problems[name] = null;
        api.close();
      } catch (error) {
        problems[name] = { kind: error.kind };
      }
    };
    await probe("nullFactory", null);

    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    let disabled = null;
    try {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        value: undefined,
      });
      try {
        store.createRecoveryStore({ namespace: "recovery-disabled" });
        disabled = null;
      } catch (error) {
        disabled = { kind: error.kind };
      }
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "indexedDB", descriptor);
    }

    const newerName = store.recoveryDatabaseName("recovery-newer");
    await new Promise((done, fail) => {
      const request = indexedDB.open(newerName, store.RECOVERY_STORE_SCHEMA_VERSION + 1);
      request.onsuccess = () => {
        request.result.close();
        done();
      };
      request.onerror = () => fail(request.error);
    });
    let newer = null;
    try {
      const api = store.createRecoveryStore({ namespace: "recovery-newer" });
      await api.list();
      api.close();
    } catch (error) {
      newer = { kind: error.kind };
    }

    // A scheduler over a store whose connection is unusable must surface the
    // typed failure and keep the pending snapshot for a later retry.
    const closed = store.createRecoveryStore({
      namespace: "recovery-closed",
      draft_id: "closed-tab",
    });
    const scheduler = store.createRecoveryScheduler({
      store: closed,
      draft_id: "closed-tab",
      lifecycle: null,
    });
    scheduler.schedule({ project_label: "Closed", text: "(closed)", format: "ron" });
    closed.close();
    let flush = null;
    try {
      await scheduler.flush();
    } catch (error) {
      flush = { kind: error.kind };
    }
    const stillPending = scheduler.pending();
    await scheduler.dispose();
    return { problems, disabled, newer, flush, stillPending };
  });

  assert.equal(result.problems.nullFactory.kind, "unavailable");
  assert.equal(result.disabled.kind, "unavailable");
  assert.equal(result.newer.kind, "unsupported_version");
  assert.equal(result.flush.kind, "closed");
  assert.equal(result.stillPending, true);
});

test("a downloaded file never removes the draft", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({
      namespace: "recovery-download",
      draft_id: "download-tab",
    });
    const scheduler = store.createRecoveryScheduler({
      store: api,
      draft_id: "download-tab",
      debounce_ms: 0,
      lifecycle: null,
    });
    scheduler.schedule({ project_label: "Download", text: "(v1)", format: "ron" });
    const written = await scheduler.flush();
    // What the host does for Save / Download: read the snapshot and hand the
    // text to the browser as a file. No store call is involved.
    const downloaded = (await api.get(written.id)).text;
    const afterDownload = await api.list();
    scheduler.schedule({ project_label: "Download", text: "(v2)", format: "ron" });
    const second = await scheduler.flush();
    const afterSecondDownload = await api.list();
    const edited = (await api.get(second.id)).text;
    const cleared = await scheduler.clear();
    const afterExplicitClear = await api.list();
    await scheduler.dispose();
    api.close();
    return {
      downloaded,
      afterDownloadCount: afterDownload.drafts.length,
      afterSecondDownloadCount: afterSecondDownload.drafts.length,
      edited,
      created: written.created_at,
      updated: second.updated_at,
      cleared,
      afterExplicitClearCount: afterExplicitClear.drafts.length,
    };
  });

  assert.equal(result.downloaded, "(v1)");
  assert.equal(result.afterDownloadCount, 1, "a download is not a save or a discard");
  assert.equal(result.afterSecondDownloadCount, 1);
  assert.equal(result.edited, "(v2)", "the newest snapshot wins after a download");
  assert.ok(result.updated > result.created);
  assert.equal(result.cleared, 1);
  assert.equal(
    result.afterExplicitClearCount,
    0,
    "only an explicit discard removes recovery data",
  );
});

test("reports corrupt records instead of dropping them silently", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createRecoveryStore({ namespace: "recovery-corrupt" });
    const good = await api.save({
      project_label: "Good",
      text: "(good)",
      format: "ron",
    });
    const databaseName = api.databaseName;
    api.close();

    const database = await new Promise((done, fail) => {
      const request = indexedDB.open(databaseName, store.RECOVERY_STORE_SCHEMA_VERSION);
      request.onsuccess = () => done(request.result);
      request.onerror = () => fail(request.error);
    });
    await new Promise((done, fail) => {
      const transaction = database.transaction(["drafts", "payloads"], "readwrite");
      const meta = {
        id: "broken-meta",
        record_version: store.RECOVERY_RECORD_VERSION + 1,
        project_label: "Broken",
        project_key: "broken",
        format: "ron",
        character_id: null,
        text_bytes: 6,
        created_at: Date.now(),
        updated_at: Date.now(),
      };
      transaction.objectStore("drafts").put(meta);
      transaction.objectStore("payloads").put({ id: "broken-meta", text: "(bad)" });
      const noPayload = {
        ...meta,
        id: "missing-payload",
        record_version: store.RECOVERY_RECORD_VERSION,
        project_key: "missing",
      };
      transaction.objectStore("drafts").put(noPayload);
      transaction.oncomplete = () => done();
      transaction.onerror = () => fail(transaction.error);
      transaction.onabort = () => fail(transaction.error);
    });
    database.close();

    const reopened = store.createRecoveryStore({ namespace: "recovery-corrupt" });
    const listed = await reopened.list();
    let corruptMeta = null;
    let missingPayload = null;
    try {
      await reopened.get("broken-meta");
    } catch (error) {
      corruptMeta = { kind: error.kind, reason: error.detail?.cause ?? null };
    }
    try {
      await reopened.get("missing-payload");
    } catch (error) {
      missingPayload = { kind: error.kind, reason: error.detail?.cause ?? null };
    }
    reopened.close();
    return { good, listed, corruptMeta, missingPayload };
  });

  assert.equal(result.listed.drafts.length, 2);
  assert.ok(
    result.listed.drafts.some((draft) => draft.id === result.good.id),
    "a readable draft stays listed next to a corrupt one",
  );
  assert.equal(result.listed.skipped.length, 1);
  assert.ok(
    result.listed.skipped.some((entry) => /record_version/.test(entry.reason)),
    "a newer record version is reported",
  );
  assert.equal(result.corruptMeta.kind, "corrupt_record");
  assert.equal(result.corruptMeta.reason, "unsupported record_version 2");
  assert.equal(result.missingPayload.kind, "corrupt_record");
  assert.equal(result.missingPayload.reason, "snapshot is missing");
});

test("page errors stayed empty", () => {
  assert.deepEqual(pageErrors, []);
});
