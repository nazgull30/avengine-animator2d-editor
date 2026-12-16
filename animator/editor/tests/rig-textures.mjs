// Data-only acceptance for a rig document's external texture paths. No browser,
// no images, no WASM and no document mutation: the test reads the fixture rig
// under `tests/fixtures/textured` and checks that the optional top-level
// `textures` map names every image id the document binds, points only at that
// rig's own `parts/` files and matches the approved id-to-file table below.
//
//   node --test tests/rig-textures.mjs
//
// The table is the contract: an id must not silently point at another part's
// file or at a path that no longer exists. It is fixture data, so a rewrite of
// the fixture has to update the table in the same change.

import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const testsRoot = dirname(fileURLToPath(import.meta.url));
const fixturesRoot = join(testsRoot, "fixtures/textured");

/** Approved image id -> fixture file. */
const APPROVED = {
  body: "parts/body.png",
  head: "parts/head.png",
};

/** Image ids the document actually binds, from its `kind: "image"` attachments. */
function documentImageIds(document) {
  const ids = new Set();
  for (const skin of document.skins ?? [])
    for (const slot of skin.slots ?? [])
      for (const attachment of slot.attachments ?? [])
        if (attachment.kind?.kind === "image") ids.add(attachment.kind.asset);
  return [...ids].sort();
}

const document = JSON.parse(await readFile(join(fixturesRoot, "rig.json"), "utf8"));

test("textures cover exactly the bound image ids", () => {
  assert.ok(document.textures, "the fixture rig has no textures map");
  const bound = documentImageIds(document);
  assert.deepEqual([...Object.keys(document.textures)].sort(), bound);
  assert.deepEqual(Object.keys(APPROVED).sort(), bound);
});

test("every texture is that rig's own committed part", async () => {
  for (const [id, path] of Object.entries(document.textures)) {
    assert.equal(path, APPROVED[id], `${id} must map to ${APPROVED[id]}`);
    assert.ok(
      !path.startsWith("/") && !path.includes("..") && !path.includes("\\"),
      `${id} must be a relative path inside the rig`,
    );
    assert.match(
      path,
      new RegExp(`^parts/${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(png|webp)$`),
      `${id} must name its own parts file`,
    );
    const file = await stat(join(fixturesRoot, path)).catch(() => undefined);
    assert.ok(file?.isFile(), `missing approved file ${path}`);
    assert.ok(file.size > 0, `empty approved file ${path}`);
  }
});

test("image ids stay isolated from each other", () => {
  const seen = new Map();
  for (const [id, path] of Object.entries(document.textures)) {
    const resolved = resolve(fixturesRoot, path);
    assert.ok(
      resolved.startsWith(resolve(fixturesRoot, "parts") + "/"),
      `${id}: ${path} escapes the parts directory`,
    );
    const owner = seen.get(resolved);
    assert.equal(owner, undefined, `${id} and ${owner} share the texture file ${path}`);
    seen.set(resolved, id);
  }
  assert.equal(seen.size, Object.keys(APPROVED).length);
});

test("every declared part is a decodable image header", async () => {
  for (const path of Object.values(APPROVED)) {
    const bytes = await readFile(join(fixturesRoot, path));
    // The fixture stores real 1x1 PNGs, so a truncated or placeholder file
    // fails here instead of surfacing as an editor decode error.
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(bytes.subarray(12, 16).toString("latin1"), "IHDR");
  }
});
