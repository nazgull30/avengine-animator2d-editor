// Whole-texture locks, headlessly: the one lock command, the alias rule and the
// byte refusals an atlas lock decides before anything is written.
//
//   node --test tests/atlas-locks.mjs
//
// `src/projectUi/atlasLocks.ts` imports neither the DOM, React nor WASM, so it
// is transpiled to a temporary ESM copy and asserted directly. No browser, no
// captures and no project files.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadLocks() {
  const source = await readFile(join(editor, "src/projectUi/atlasLocks.ts"), "utf8");
  const out = ts.transpileModule(source, {
    fileName: "atlasLocks.ts",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText;
  const dir = await mkdtemp(join(tmpdir(), "atlas-locks-"));
  process.once("exit", () => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "atlasLocks.mjs");
  await writeFile(file, out);
  return import(pathToFileURL(file).href);
}

const {
  assetsSharingPath,
  isAssetLocked,
  lockTextureCommand,
  lockedAssetFor,
  normalizeTexturePath,
  readLockedAssets,
  textureByteRefusal,
  textureIsLocked,
  toggleTextureLock,
  unlockTextureCommand,
  byteChangeIsRefused,
} = await loadLocks();

/** One document with two ids that declare the same file and one that does not. */
function document(lockedAssets = []) {
  return {
    textures: {
      body: "parts/body.png",
      torso: "./parts/body.png",
      head: "parts/head.png",
    },
    locked_assets: lockedAssets,
  };
}

test("a path spelling difference names the same texture", () => {
  assert.equal(normalizeTexturePath("./parts/body.png"), "parts/body.png");
  assert.equal(normalizeTexturePath("parts//body.png"), "parts/body.png");
  assert.equal(normalizeTexturePath("parts\\body.png"), "parts/body.png");
  assert.equal(normalizeTexturePath("parts/../parts/body.png"), "parts/body.png");
  assert.notEqual(normalizeTexturePath("parts/Body.png"), "parts/body.png");
  assert.deepEqual(assetsSharingPath(document(), "torso"), ["body", "torso"]);
  assert.deepEqual(assetsSharingPath(document(), "head"), ["head"]);
});

test("an asset without a declared file has no aliases", () => {
  const bare = { textures: {}, locked_assets: [] };
  assert.deepEqual(assetsSharingPath(bare, "ghost"), ["ghost"]);
  assert.equal(textureIsLocked(bare, "ghost"), false);
});

test("the lock list is read in document order and repeats collapse", () => {
  assert.deepEqual(readLockedAssets({ locked_assets: ["body", "head", "body"] }), [
    "body",
    "head",
  ]);
  assert.deepEqual(readLockedAssets({ locked_assets: [3, "head"] }), ["head"]);
  assert.deepEqual(readLockedAssets(undefined), []);
  assert.equal(isAssetLocked(document(["head"]), "head"), true);
  assert.equal(isAssetLocked(document(["head"]), "body"), false);
});

test("locking appends one id and keeps every unrelated lock", () => {
  assert.deepEqual(lockTextureCommand(document(["head"]), "body").assets, [
    "head",
    "body",
  ]);
  // Locking a locked texture writes the same list instead of repeating the id.
  assert.deepEqual(lockTextureCommand(document(["body"]), "body").assets, ["body"]);
  assert.deepEqual(lockTextureCommand(document(), "body"), {
    type: "set_locked_assets",
    assets: ["body"],
  });
});

test("unlocking removes only the lock that covers the texture", () => {
  // The page is locked through a sibling that declares the same file.
  assert.equal(lockedAssetFor(document(["torso"]), "body"), "torso");
  assert.deepEqual(unlockTextureCommand(document(["torso", "head"]), "body").assets, [
    "head",
  ]);
  // An unlocked texture writes the list as it stands.
  assert.deepEqual(unlockTextureCommand(document(["head"]), "body").assets, ["head"]);
  // The asset's own lock wins over an alias, so a page names its own lock.
  assert.equal(lockedAssetFor(document(["body", "torso"]), "body"), "body");
  assert.deepEqual(
    unlockTextureCommand(document(["body", "torso"]), "body").assets,
    ["torso"],
  );
});

test("a click moves to the opposite state with one command", () => {
  assert.deepEqual(toggleTextureLock(document(), "body"), {
    locked: true,
    command: { type: "set_locked_assets", assets: ["body"] },
  });
  assert.deepEqual(toggleTextureLock(document(["body"]), "body"), {
    locked: false,
    command: { type: "set_locked_assets", assets: [] },
  });
  assert.deepEqual(toggleTextureLock(document(["torso"]), "body"), {
    locked: false,
    command: { type: "set_locked_assets", assets: [] },
  });
});

test("a locked texture refuses its own bytes and names the alias", () => {
  assert.equal(textureByteRefusal(document(), "body", "replace"), null);
  assert.match(
    textureByteRefusal(document(["body"]), "body", "replace"),
    /texture body is locked/,
  );
  assert.match(
    textureByteRefusal(document(["body"]), "body", "remove"),
    /remove its image/,
  );
  // A lock on the sibling file covers this id, and the sentence names both.
  const aliased = textureByteRefusal(document(["torso"]), "body", "replace");
  assert.match(aliased, /texture torso is locked/);
  assert.match(aliased, /parts\/body\.png|same file as body/);
  assert.equal(textureByteRefusal(document(["head"]), "body", "replace"), null);
});

test("a first binding is not a locked change", () => {
  assert.equal(byteChangeIsRefused(document(["body"]), "body", "replace", false), null);
  assert.match(
    byteChangeIsRefused(document(["body"]), "body", "replace", true),
    /is locked/,
  );
  assert.equal(byteChangeIsRefused(document(["body"]), "body", "remove", true) !== null, true);
});
