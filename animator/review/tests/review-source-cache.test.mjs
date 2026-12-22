import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// The editor adapter is TypeScript with extensionless modules; resolve those
// relative imports so Node's built-in type stripping can load it directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && context.parentURL) {
        for (const extension of [".ts", ".tsx", ".mjs", ".js"]) {
          try {
            return nextResolve(`${specifier}${extension}`, context);
          } catch {
            /* try the next extension */
          }
        }
      }
      throw error;
    }
  },
});

const { collectEditorReviewFacts } = await import("../../editor/src/review/source.ts");

const document = {
  schema_version: 6,
  name: "Texture Cache Rig",
  textures: { body: "body.png" },
  clips: [],
};

const session = (() => {
  const revision = 4;
  return {
    disposed: false,
    loaded: true,
    revision,
    snapshot() {
      return { revision, document };
    },
    exportRon() {
      return { revision, document: JSON.stringify(document) };
    },
  };
})();

function png(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function file(reads) {
  const handle = {
    reads: 0,
    arrayBuffer() {
      const result = reads[Math.min(handle.reads, reads.length - 1)];
      handle.reads += 1;
      if (result === "never") return new Promise(() => {});
      if (result instanceof Error) return Promise.reject(result);
      return Promise.resolve(result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength));
    },
  };
  return handle;
}

function images(current) {
  return {
    file(asset) {
      assert.equal(asset, "body");
      return current();
    },
  };
}

test("preflight bytes are reused on export without a second File read", async () => {
  const bytes = png(3, 5);
  const body = file([bytes, "never"]);
  const cache = new WeakMap();
  const source = images(() => body);
  const options = { projectId: "p0", textureCache: cache, readTimeoutMs: 20 };

  const preflight = await collectEditorReviewFacts(session, source, options);
  assert.equal(body.reads, 1);

  // A second arrayBuffer() never resolves; export must finish from the cache.
  const exported = await collectEditorReviewFacts(session, source, options);
  assert.equal(body.reads, 1);
  assert.equal(exported.projects[0].textures[0].bytes, preflight.projects[0].textures[0].bytes);
  assert.deepEqual(
    {
      width: exported.projects[0].textures[0].width,
      height: exported.projects[0].textures[0].height,
    },
    { width: 3, height: 5 },
  );
});

test("a replacement File for the same asset id reads fresh bytes", async () => {
  const original = file([png(2, 4), "never"]);
  const replacement = file([png(7, 9), "never"]);
  let current = original;
  const cache = new WeakMap();
  const source = images(() => current);
  const options = { projectId: "p0", textureCache: cache, readTimeoutMs: 20 };

  const first = await collectEditorReviewFacts(session, source, options);
  assert.equal(first.projects[0].textures[0].width, 2);
  assert.equal(original.reads, 1);

  current = replacement;
  const second = await collectEditorReviewFacts(session, source, options);
  assert.equal(original.reads, 1);
  assert.equal(replacement.reads, 1);
  assert.equal(second.projects[0].textures[0].width, 7);
  assert.equal(second.projects[0].textures[0].height, 9);

  await collectEditorReviewFacts(session, source, options);
  assert.equal(replacement.reads, 1);
});

test("failed and invalid reads are not cached and cancellation stays active", async () => {
  const transient = file([new Error("read failed"), png(4, 6)]);
  const cache = new WeakMap();
  const source = images(() => transient);
  const options = { projectId: "p0", textureCache: cache, readTimeoutMs: 20 };

  await assert.rejects(collectEditorReviewFacts(session, source, options), /read failed/);
  const retried = await collectEditorReviewFacts(session, source, options);
  assert.equal(transient.reads, 2);
  assert.equal(retried.projects[0].textures[0].width, 4);

  const invalid = file([new Uint8Array(24), png(5, 7)]);
  const invalidSource = images(() => invalid);
  const invalidCache = new WeakMap();
  const invalidOptions = { projectId: "p0", textureCache: invalidCache, readTimeoutMs: 20 };

  await assert.rejects(
    collectEditorReviewFacts(session, invalidSource, invalidOptions),
    (error) => error.code === "missing_texture" && /not a PNG or WebP image/.test(error.message),
  );
  assert.equal(invalidCache.has(invalid), false);
  const recovered = await collectEditorReviewFacts(session, invalidSource, invalidOptions);
  assert.equal(invalid.reads, 2);
  assert.equal(recovered.projects[0].textures[0].width, 5);

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    collectEditorReviewFacts(session, invalidSource, {
      ...invalidOptions,
      signal: aborted.signal,
    }),
    (error) => error.name === "AbortError",
  );
  assert.equal(invalid.reads, 2);
});

test("duplicate File assets emit one read per asset without cache and one with cache", async () => {
  const document = {
    schema_version: 6,
    name: "Duplicate File Rig",
    textures: { a: "a.png", b: "b.png" },
    clips: [],
  };
  const session = {
    disposed: false,
    loaded: true,
    revision: 2,
    snapshot() {
      return { revision: 2, document };
    },
    exportRon() {
      return { revision: 2, document: JSON.stringify(document) };
    },
  };
  const sharedSource = { file: () => shared };
  const bytes = png(2, 2);

  const readTwice = file([bytes, bytes]);
  const shared = readTwice;
  const uncached = [];
  await collectEditorReviewFacts(session, sharedSource, {
    projectId: "p0",
    readTimeoutMs: 20,
    progress: (update) => uncached.push(update.step),
  });
  assert.equal(readTwice.reads, 2);
  assert.equal(uncached.filter((step) => step === "document").length, 1);
  assert.equal(uncached.filter((step) => step === "texture-read").length, 2);
  assert.equal(uncached.filter((step) => step === "texture-validated").length, 2);

  const readOnce = file([bytes, "never"]);
  const cachedSource = { file: () => readOnce };
  const cache = new WeakMap();
  const first = [];
  const firstFacts = await collectEditorReviewFacts(session, cachedSource, {
    projectId: "p0",
    readTimeoutMs: 20,
    textureCache: cache,
    progress: (update) => first.push(update.step),
  });
  assert.equal(readOnce.reads, 1);
  assert.equal(first.filter((step) => step === "texture-read").length, 1);
  assert.equal(first.filter((step) => step === "texture-validated").length, 2);
  assert.equal(firstFacts.projects[0].textures.length, 2);
  const second = [];
  await collectEditorReviewFacts(session, cachedSource, {
    projectId: "p0",
    readTimeoutMs: 20,
    textureCache: cache,
    progress: (update) => second.push(update.step),
  });
  assert.equal(readOnce.reads, 1);
  assert.equal(second.filter((step) => step === "texture-read").length, 0);
  assert.equal(second.filter((step) => step === "texture-validated").length, 2);
});
