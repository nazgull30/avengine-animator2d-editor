// Headless Chromium acceptance for the browser-local Motion Library store.
//
// Run from `animator/editor`, with playwright reachable on NODE_PATH and a
// Chromium headless shell at CHROMIUM_PATH. Playwright is not a dependency of
// this package, so both paths point at your own install:
//
//   NODE_PATH=<playwright node_modules> \
//   CHROMIUM_PATH=<headless shell> \
//   node --test tests/motion-store.mjs
//
// The store is transpiled to plain ESM and served from a temporary loopback
// page; the browser owns the IndexedDB. No captures and no images: every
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
const storeSource = await readFile(join(editorRoot, "src/motionLibrary/store.ts"), "utf8");
const storeModule = ts.transpileModule(storeSource, {
  fileName: "store.ts",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    isolatedModules: true,
  },
}).outputText;

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>motion store test</title></head>
<body><p data-test-page="motion-store">motion store test page</p></body></html>`;

let server;
let browser;
let page;
const pageErrors = [];

/** Literal strings reused below; keeps the long snapshot checks honest. */
const RON_SNAPSHOT = "(version: 1, nodes: [], clips: [])";
const BIG_RON = `(version: 1, clips: [\n${'  { id: "walk", duration_s: 0.6, tracks: [] },\n'.repeat(1200)}])`;

async function evaluate(fn, arg) {
  return page.evaluate(fn, arg);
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
  page = await browser.newPage();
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

test("saves the clip with its source snapshot and lists metadata only", async () => {
  const result = await evaluate(async (args) => {
    const store = await import("/store.js");
    const api = store.createMotionLibraryStore({ namespace: "store-save" });
    const saved = await api.save({
      label: "  Idle Neutral  ",
      category: "idle",
      clip_id: "idle",
      ron: args.ron,
      file_name: "orbit.ron",
      summary: {
        clip_name: "idle",
        clip_duration_s: 2,
        node_count: 12,
        clip_count: 6,
      },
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
    const fetched = await api.get(saved.entry.id);
    const snapshotBytes = new TextEncoder().encode(args.ron).byteLength;
    api.close();
    return {
      saved,
      listed,
      fetched,
      snapshotBytes,
      listedJsonBytes: JSON.stringify(listed).length,
      listedKeys: Object.keys(listed.entries[0] ?? {}).sort(),
      transactionStores: transactions.map((stores) => stores.slice().sort()),
      defaults: {
        name: store.motionDatabaseName(),
        categories: [...store.MOTION_CATEGORIES],
        labels: { ...store.MOTION_CATEGORY_LABELS },
        schemaVersion: store.MOTION_STORE_SCHEMA_VERSION,
        recordVersion: store.MOTION_RECORD_VERSION,
      },
    };
  }, { ron: BIG_RON });

  assert.equal(result.saved.created, true);
  assert.equal(result.saved.replaced_id, null);
  assert.equal(result.saved.entry.label, "Idle Neutral");
  assert.equal(result.saved.entry.category, "idle");
  assert.equal(result.saved.entry.clip_id, "idle");
  assert.equal(result.saved.entry.record_version, 1);
  assert.equal(result.saved.entry.source_file_name, "orbit.ron");
  assert.equal(result.saved.entry.source_bytes, result.snapshotBytes);
  assert.ok(result.snapshotBytes > 50_000, "snapshot must be large enough to matter");
  assert.ok(result.saved.entry.id.length > 0);
  assert.equal(typeof result.saved.entry.created_at, "number");
  assert.equal(typeof result.saved.entry.updated_at, "number");
  assert.equal(result.saved.entry.created_at, result.saved.entry.updated_at);
  assert.deepEqual(result.saved.entry.summary, {
    clip_name: "idle",
    clip_duration_s: 2,
    node_count: 12,
    clip_count: 6,
  });

  assert.equal(result.listed.entries.length, 1);
  assert.deepEqual(result.listed.skipped, []);
  assert.deepEqual(result.listedKeys, [
    "category",
    "clip_id",
    "created_at",
    "id",
    "label",
    "record_version",
    "source_bytes",
    "source_file_name",
    "summary",
    "updated_at",
  ]);
  assert.ok(
    result.listedJsonBytes < 2_000,
    `metadata listing must stay small, got ${result.listedJsonBytes} bytes`,
  );
  assert.ok(
    result.transactionStores.every(
      (stores) => stores.length === 1 && stores[0] === "entries",
    ),
    `list must read only the metadata store, saw ${JSON.stringify(result.transactionStores)}`,
  );

  assert.equal(result.fetched.document.ron, BIG_RON);
  assert.equal(result.fetched.document.format, "ron");
  assert.equal(result.fetched.document.file_name, "orbit.ron");
  assert.equal(result.fetched.clip_id, "idle");

  assert.equal(result.defaults.name, "avengine.animator.motion-library.default");
  assert.deepEqual(result.defaults.categories, [
    "idle",
    "walk",
    "run",
    "attack",
    "hit",
    "death",
    "jump",
    "other",
  ]);
  assert.equal(result.defaults.labels.other, "Other");
  assert.equal(result.defaults.schemaVersion, 1);
  assert.equal(result.defaults.recordVersion, 1);
});

test("rejects duplicate labels, keeps one entry and honours explicit overwrite", async () => {
  const result = await evaluate(async () => {
    const store = await import("/store.js");
    const api = store.createMotionLibraryStore({ namespace: "store-duplicate" });
    const first = await api.save({
      label: "Attack Fast",
      category: "attack",
      clip_id: "attack",
      ron: "(version: 1)",
    });
    const out = { first };
    try {
      await api.save({
        label: "  attack fast ",
        category: "attack",
        clip_id: "attack",
        ron: "(version: 2)",
      });
      out.duplicate = null;
    } catch (error) {
      out.duplicate = { kind: error.kind, detail: error.detail ?? null };
    }
    out.afterDuplicate = await api.list();
    out.duplicateSnapshot = (await api.get(first.entry.id)).document.ron;

    try {
      await api.save(
        { label: "Attack Fast", category: "attack", clip_id: "attack", ron: "(version: 3)" },
        { overwrite: true, expected_updated_at: first.entry.updated_at + 5 },
      );
      out.stale = null;
    } catch (error) {
      out.stale = { kind: error.kind };
    }

    const replaced = await api.save(
      { label: "Attack Fast", category: "attack", clip_id: "attack", ron: "(version: 4)" },
      { overwrite: true, expected_updated_at: first.entry.updated_at },
    );
    out.replaced = replaced;
    out.afterOverwrite = await api.list();
    out.finalSnapshot = (await api.get(replaced.entry.id)).document.ron;

    try {
      await api.save({
        id: first.entry.id,
        label: "Something Else",
        category: "other",
        clip_id: "attack",
        ron: "(version: 5)",
      });
      out.idDuplicate = null;
    } catch (error) {
      out.idDuplicate = { kind: error.kind, detail: error.detail ?? null };
    }

    const second = await api.save({
      label: "Second Entry",
      category: "other",
      clip_id: "attack",
      ron: "(version: 6)",
    });
    out.second = second;
    try {
      await api.save(
        { id: first.entry.id, label: "Second Entry", category: "other", clip_id: "x", ron: "()" },
        { overwrite: true },
      );
      out.mergeConflict = null;
    } catch (error) {
      out.mergeConflict = { kind: error.kind, detail: error.detail ?? null };
    }

    out.finalList = await api.list();
    api.close();
    return out;
  });

  assert.equal(result.first.created, true);
  assert.ok(result.duplicate, "a duplicate label must not be silently overwritten");
  assert.equal(result.duplicate.kind, "duplicate_label");
  assert.equal(result.duplicate.detail.existing_id, result.first.entry.id);
  assert.equal(result.afterDuplicate.entries.length, 1);
  assert.equal(result.duplicateSnapshot, "(version: 1)");

  assert.ok(result.stale, "a stale overwrite must be refused");
  assert.equal(result.stale.kind, "conflict");

  assert.equal(result.replaced.created, false);
  assert.equal(result.replaced.replaced_id, result.first.entry.id);
  assert.equal(result.replaced.entry.id, result.first.entry.id);
  assert.equal(result.replaced.entry.created_at, result.first.entry.created_at);
  assert.ok(result.replaced.entry.updated_at > result.first.entry.updated_at);
  assert.equal(result.afterOverwrite.entries.length, 1);
  assert.equal(result.finalSnapshot, "(version: 4)");

  assert.ok(result.idDuplicate, "a duplicate ID must be refused");
  assert.equal(result.idDuplicate.kind, "duplicate_id");
  assert.equal(result.idDuplicate.detail.existing_id, result.first.entry.id);
  assert.equal(result.second.created, true);
  assert.ok(result.mergeConflict, "an overwrite may not merge two entries");
  assert.equal(result.mergeConflict.kind, "conflict");
  assert.equal(result.mergeConflict.detail.existing_id, result.second.entry.id);
  assert.deepEqual(
    result.finalList.entries.map((entry) => entry.label).sort(),
    ["Attack Fast", "Second Entry"],
  );
});

test("removes an entry and reports a missing fetch", async () => {
  const result = await evaluate(async (args) => {
    const store = await import("/store.js");
    const api = store.createMotionLibraryStore({ namespace: "store-remove" });
    const saved = await api.save({
      label: "Hit Short",
      category: "hit",
      clip_id: "hit",
      ron: args.ron,
    });
    const before = await api.get(saved.entry.id);
    const removed = await api.remove(saved.entry.id);
    const removedAgain = await api.remove(saved.entry.id);
    let missing = null;
    try {
      await api.get(saved.entry.id);
    } catch (error) {
      missing = { kind: error.kind };
    }
    const listed = await api.list();
    let invalidId = null;
    try {
      await api.remove("   ");
    } catch (error) {
      invalidId = { kind: error.kind, field: error.detail?.field };
    }
    let invalidFetch = null;
    try {
      await api.get("");
    } catch (error) {
      invalidFetch = { kind: error.kind };
    }
    api.close();
    return { before, removed, removedAgain, missing, listed, invalidId, invalidFetch };
  }, { ron: RON_SNAPSHOT });

  assert.equal(result.before.clip_id, "hit");
  assert.equal(result.before.document.format, "ron");
  assert.equal(result.removed, true);
  assert.equal(result.removedAgain, false);
  assert.equal(result.missing.kind, "not_found");
  assert.deepEqual(result.listed.entries, []);
  assert.equal(result.invalidId.kind, "invalid_input");
  assert.equal(result.invalidId.field, "id");
  assert.equal(result.invalidFetch.kind, "invalid_input");
});

test("reports corrupt records, injected quota failure and invalid input", async () => {
  const result = await evaluate(async (args) => {
    const store = await import("/store.js");
    const namespace = "store-errors";
    const api = store.createMotionLibraryStore({ namespace });
    const good = await api.save({
      label: "Death Long",
      category: "death",
      clip_id: "death",
      ron: args.ron,
    });

    const name = store.motionDatabaseName(namespace);
    const db = await new Promise((done, fail) => {
      const request = indexedDB.open(name, store.MOTION_STORE_SCHEMA_VERSION);
      request.onsuccess = () => done(request.result);
      request.onerror = () => fail(request.error);
    });
    await new Promise((done, fail) => {
      const transaction = db.transaction(["entries", "payloads"], "readwrite");
      transaction.objectStore("entries").put({ id: "broken-meta", record_version: 99 });
      transaction
        .objectStore("payloads")
        .put({ id: "broken-meta", document: { format: "ron", file_name: null, ron: "()" } });
      transaction.oncomplete = done;
      transaction.onerror = () => fail(transaction.error);
    });
    await new Promise((done, fail) => {
      const transaction = db.transaction(["payloads"], "readwrite");
      transaction
        .objectStore("payloads")
        .put({ id: good.entry.id, document: { format: "json", file_name: null, ron: "" } });
      transaction.oncomplete = done;
      transaction.onerror = () => fail(transaction.error);
    });
    db.close();

    const listed = await api.list();
    const out = { listed, good };
    try {
      await api.get("broken-meta");
      out.corruptMeta = null;
    } catch (error) {
      out.corruptMeta = { kind: error.kind };
    }
    try {
      await api.get(good.entry.id);
      out.corruptPayload = null;
    } catch (error) {
      out.corruptPayload = { kind: error.kind };
    }

    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      const request = {
        onsuccess: null,
        onerror: null,
        error: new DOMException("simulated quota", "QuotaExceededError"),
        result: undefined,
      };
      setTimeout(() => {
        if (typeof request.onerror === "function") request.onerror(new Event("error"));
      }, 0);
      return request;
    };
    try {
      await api.save({
        label: "Quota Entry",
        category: "idle",
        clip_id: "idle",
        ron: "(clips: [])",
      });
      out.quota = null;
    } catch (error) {
      out.quota = { kind: error.kind, message: error.message };
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
    out.afterQuota = await api.list();
    out.quotaEntrySurvived = out.afterQuota.entries.some(
      (entry) => entry.label === "Quota Entry",
    );

    const failures = {};
    const attempt = async (key, action) => {
      try {
        await action();
        failures[key] = null;
      } catch (error) {
        failures[key] = { kind: error.kind, field: error.detail?.field };
      }
    };
    await attempt("emptyLabel", () =>
      api.save({ label: "  ", category: "idle", clip_id: "idle", ron: "()" }),
    );
    await attempt("badCategory", () =>
      api.save({ label: "x", category: "sprint", clip_id: "idle", ron: "()" }),
    );
    await attempt("noClip", () =>
      api.save({ label: "x", category: "idle", clip_id: "", ron: "()" }),
    );
    await attempt("emptyRon", () =>
      api.save({ label: "x", category: "idle", clip_id: "idle", ron: "   " }),
    );
    await attempt("oversizedRon", () =>
      api.save({
        label: "x",
        category: "idle",
        clip_id: "idle",
        ron: "z".repeat(store.MOTION_MAX_SNAPSHOT_BYTES + 1),
      }),
    );
    await attempt("badSummary", () =>
      api.save({
        label: "x",
        category: "idle",
        clip_id: "idle",
        ron: "()",
        summary: { clip_duration_s: Number.NaN },
      }),
    );
    out.failures = failures;
    out.afterFailures = await api.list();
    api.close();

    try {
      store.createMotionLibraryStore({ namespace, factory: null });
      out.unavailable = null;
    } catch (error) {
      out.unavailable = { kind: error.kind };
    }
    try {
      store.createMotionLibraryStore({ namespace: "   " });
      out.badNamespace = null;
    } catch (error) {
      out.badNamespace = { kind: error.kind };
    }

    const newerName = store.motionDatabaseName("store-newer");
    await new Promise((done, fail) => {
      const request = indexedDB.open(newerName, store.MOTION_STORE_SCHEMA_VERSION + 1);
      request.onsuccess = () => {
        request.result.close();
        done();
      };
      request.onerror = () => fail(request.error);
    });
    const newer = store.createMotionLibraryStore({ namespace: "store-newer" });
    try {
      await newer.list();
      out.newerVersion = null;
    } catch (error) {
      out.newerVersion = { kind: error.kind };
    }
    newer.close();
    await new Promise((done) => {
      const request = indexedDB.deleteDatabase(newerName);
      request.onsuccess = done;
      request.onerror = done;
      request.onblocked = done;
    });

    const other = store.createMotionLibraryStore({ namespace: "store-isolated" });
    out.names = { first: api.databaseName, second: other.databaseName };
    out.otherList = await other.list();
    await other.save({ label: "Run Wide", category: "run", clip_id: "run", ron: "()" });
    out.otherAfter = await other.list();
    out.firstAfter = await api.list();
    other.close();
    return out;
  }, { ron: RON_SNAPSHOT });

  assert.equal(result.listed.skipped.length, 1);
  assert.equal(result.listed.skipped[0].id, "broken-meta");
  assert.match(result.listed.skipped[0].reason, /record_version/);
  assert.ok(
    result.listed.entries.some((entry) => entry.id === result.good.entry.id),
    "a valid entry stays listed next to a corrupt one",
  );
  assert.equal(result.corruptMeta.kind, "corrupt_record");
  assert.equal(result.corruptPayload.kind, "corrupt_record");
  assert.equal(result.quota.kind, "quota_exceeded");
  assert.equal(result.quotaEntrySurvived, false);
  assert.equal(result.failures.emptyLabel.kind, "invalid_input");
  assert.equal(result.failures.badCategory.kind, "invalid_input");
  assert.equal(result.failures.badCategory.field, "category");
  assert.equal(result.failures.noClip.field, "clip_id");
  assert.equal(result.failures.emptyRon.field, "ron");
  assert.equal(result.failures.oversizedRon.field, "ron");
  assert.ok(result.failures.oversizedRon);
  assert.equal(result.failures.badSummary.field, "summary.clip_duration_s");
  assert.deepEqual(
    result.afterFailures.entries.map((entry) => entry.label).sort(),
    ["Death Long"],
  );
  assert.equal(result.unavailable.kind, "unavailable");
  assert.equal(result.badNamespace.kind, "invalid_input");
  assert.equal(result.newerVersion.kind, "unsupported_version");
  assert.notEqual(result.names.first, result.names.second);
  assert.deepEqual(result.otherList.entries, []);
  assert.deepEqual(
    result.otherAfter.entries.map((entry) => entry.label),
    ["Run Wide"],
  );
  assert.ok(
    !result.firstAfter.entries.some((entry) => entry.label === "Run Wide"),
    "namespaces must not share entries",
  );
});

test("reload keeps the saved clip and its source snapshot", async () => {
  const saved = await evaluate(async (args) => {
    const store = await import("/store.js");
    const api = store.createMotionLibraryStore({ namespace: "store-reload" });
    const result = await api.save({
      label: "Walk Copy",
      category: "walk",
      clip_id: "walk",
      ron: args.ron,
      file_name: "walk-source.ron",
      summary: { clip_name: "walk", clip_duration_s: 0.6, node_count: 11, clip_count: 6 },
    });
    api.close();
    return result;
  }, { ron: RON_SNAPSHOT });

  await page.reload();
  const result = await evaluate(async (id) => {
    const store = await import("/store.js");
    const api = store.createMotionLibraryStore({ namespace: "store-reload" });
    const listed = await api.list();
    let fetched = null;
    let failure = null;
    try {
      fetched = await api.get(id);
    } catch (error) {
      failure = { kind: error.kind };
    }
    api.close();
    return { listed, fetched, failure };
  }, saved.entry.id);

  assert.equal(result.failure, null);
  assert.equal(result.listed.entries.length, 1);
  assert.equal(result.listed.entries[0].id, saved.entry.id);
  assert.equal(result.fetched.label, "Walk Copy");
  assert.equal(result.fetched.clip_id, "walk");
  assert.equal(result.fetched.category, "walk");
  assert.equal(result.fetched.source_file_name, "walk-source.ron");
  assert.equal(result.fetched.document.file_name, "walk-source.ron");
  assert.equal(result.fetched.document.ron, RON_SNAPSHOT);
  assert.equal(result.fetched.created_at, saved.entry.created_at);
});

test("the test page reports no runtime errors", () => {
  assert.deepEqual(pageErrors, []);
});
