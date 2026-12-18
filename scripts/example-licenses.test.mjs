// Licensed example packs.
//
//   node --test scripts/example-licenses.test.mjs
//
// An example pack that ships third-party art keeps the upstream terms as
// `license.txt` beside its `animator.ron`: in the repository, in the folder a
// reader opens, and in a `examples/<pack>.zip` built from that folder. This
// suite reads the packs off disk instead of listing them, so a new licensed pack
// is covered the moment its folder lands, and it fails loudly when a known one
// loses its terms.
//
// The checks are deliberately about bytes and names, not about prose: the file
// must be byte-identical to the committed blob, that blob must match the digest
// recorded here (taken from the upstream archive, so CRLF and LF both survive
// exactly as sent), the packaging path in `scripts/portable-zip.mjs` must
// round-trip it unchanged, and no upstream product name may reach the menu, the
// pack table or the picker.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { readZip, writeZip } from "./portable-zip.mjs";

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsRoot, "..");
const examplesRoot = join(repoRoot, "examples");
const LICENSE = "license.txt";
const DOCUMENT = "animator.ron";

/** Source files that build the menu and the pack table, i.e. the UI and importer. */
const UI_SOURCES = [
  "animator/editor/src/CharacterPicker.tsx",
  "animator/editor/src/examples/bundledCharacters.ts",
  "animator/editor/src/examples/bundledRigGlobs.ts",
  "animator/editor/src/examples/characterPacks.ts",
];

/**
 * Upstream archive bytes of every licensed pack's terms, per pack.
 *
 * `sha256` is the digest of `license.txt` inside the upstream
 * `Spine-examples-4.3/<pack>.zip`, so a line-ending rewrite or a stray edit in
 * this repository fails here rather than silently changing the notice. `eol`
 * records the archive's own line endings: five files are CRLF, and Mix and
 * Match ships LF, which this repository must not "fix".
 */
const LICENSED = {
  "mix-and-match": {
    sha256: "b2a1458d83fb450ec3562235ef2c7c0bf11fafc91513856e79d08da508b4f692",
    eol: "lf",
  },
  owl: {
    sha256: "08e594cf3bb4adf4e34d1b7bb0f4b27c9f4622d42dc665483376b70c7926472e",
    eol: "crlf",
  },
  raptor: {
    sha256: "08074c5f8c5f072626a0830250304fe3063d9d49f8f9b039e063bb238f2b993b",
    eol: "crlf",
  },
  spineboy: {
    sha256: "08074c5f8c5f072626a0830250304fe3063d9d49f8f9b039e063bb238f2b993b",
    eol: "crlf",
  },
  stretchyman: {
    sha256: "7c23a3b695c6c3ebbc07449bdf29f9c397e6b653ebf4d29ade4a7df998566712",
    eol: "crlf",
  },
  tank: {
    sha256: "318d17a9bdd5cc64345c8be31e49f9cae2557145dd518ed3890bbe1a3c9a537c",
    eol: "crlf",
  },
  vine: {
    sha256: "318d17a9bdd5cc64345c8be31e49f9cae2557145dd518ed3890bbe1a3c9a537c",
    eol: "crlf",
  },
};

/**
 * Pack directories under `examples/`, sorted. A directory counts as a pack when
 * it holds a rig document; a `parts/` directory alone is not one.
 */
async function packDirectories() {
  const entries = await readdir(examplesRoot, { withFileTypes: true });
  const packs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const root = join(examplesRoot, entry.name);
    if (existsSync(join(root, DOCUMENT))) packs.push({ id: entry.name, root });
  }
  return packs.sort((left, right) => (left.id < right.id ? -1 : 1));
}

async function licensedPacks() {
  return (await packDirectories()).filter(({ root }) => existsSync(join(root, LICENSE)));
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("licensed example packs", () => {
  test("every pack keeps its document and licence at the pack root", async () => {
    const packs = await packDirectories();
    // The studio ships ten packs today; a licensed one is never a subdirectory.
    assert.ok(packs.length >= 10, `expected at least 10 packs, found ${packs.length}`);
    for (const { id, root } of packs) {
      assert.ok(existsSync(join(root, DOCUMENT)), `${id} has no ${DOCUMENT}`);
      const licence = join(root, LICENSE);
      if (!existsSync(licence)) continue;
      const files = await readdir(root);
      assert.ok(files.includes(LICENSE), `${id}: ${LICENSE} is not beside ${DOCUMENT}`);
    }
  });

  test("licensed packs carry non-empty UTF-8 terms with their original line endings", async () => {
    const packs = await licensedPacks();
    assert.deepEqual(
      packs.map(({ id }) => id),
      Object.keys(LICENSED),
      "the licensed packs changed; update the notices and this expectation",
    );
    for (const { id, root } of packs) {
      const bytes = await readFile(join(root, LICENSE));
      assert.ok(bytes.length > 0, `${id}: ${LICENSE} is empty`);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      assert.match(text, /copyright/i, `${id}: ${LICENSE} names no copyright holder`);
      assert.match(
        text,
        /may not be used for commercial/i,
        `${id}: ${LICENSE} states no noncommercial limit`,
      );
      // The upstream file is copied byte for byte: five arrive with CRLF and
      // Mix and Match with LF, and neither is rewritten on the way in.
      assert.equal(digest(bytes), LICENSED[id].sha256, `${id}: ${LICENSE} bytes changed`);
      const crlf = bytes.includes(0x0d) && bytes.includes(0x0a);
      assert.equal(
        crlf,
        LICENSED[id].eol === "crlf",
        `${id}: ${LICENSE} line endings were rewritten`,
      );
      if (LICENSED[id].eol === "lf")
        assert.equal(bytes.includes(0x0d), false, `${id}: ${LICENSE} gained a CR`);
    }
  });

  test("the committed licence blob matches the working tree byte for byte", async () => {
    // A `-text` rule is what keeps Git from normalising the file on checkout and
    // on commit. Comparing the index blob with the bytes on disk catches a rule
    // that was lost or a file that was rewritten between checkout and commit.
    const { execFileSync } = await import("node:child_process");
    for (const { id, root } of await licensedPacks()) {
      const committed = execFileSync(
        "git",
        ["show", `HEAD:examples/${id}/${LICENSE}`],
        { cwd: repoRoot, maxBuffer: 1 << 20 },
      );
      assert.equal(
        digest(await readFile(join(root, LICENSE))),
        digest(committed),
        `${id}: the working copy of ${LICENSE} differs from the committed blob`,
      );
    }
  });

  test("the packaging writer round-trips the licence unchanged", async () => {
    for (const { id, root } of await licensedPacks()) {
      const names = ["animator.ron", LICENSE];
      const entries = [];
      for (const name of names) {
        entries.push({ name, data: await readFile(join(root, name)) });
      }
      const entriesWithParts = entries.concat(
        await Promise.all(
          (await readdir(join(root, "parts")).catch(() => [])).map(async (part) => ({
            name: `parts/${part}`,
            data: await readFile(join(root, "parts", part)),
          })),
        ),
      );
      const archive = writeZip(entriesWithParts);
      const readBack = readZip(archive);
      const licenceEntry = readBack.find((entry) => entry.name === LICENSE);
      assert.ok(licenceEntry, `${id}: the archive dropped ${LICENSE}`);
      assert.ok(
        licenceEntry.data.equals(await readFile(join(root, LICENSE))),
        `${id}: the archive rewrote ${LICENSE}`,
      );
      assert.deepEqual(
        readBack.map((entry) => entry.name).filter((name) => !name.startsWith("parts/")),
        [LICENSE, DOCUMENT].sort(),
        `${id}: ${LICENSE} is not beside ${DOCUMENT} in the archive`,
      );
    }
  });

  test("a shipped pack archive carries the same licence bytes", async () => {
    for (const { id, root } of await licensedPacks()) {
      const archivePath = join(examplesRoot, `${id}.zip`);
      if (!existsSync(archivePath)) continue;
      const entries = readZip(await readFile(archivePath));
      const licenceEntry = entries.find(
        (entry) => entry.name === LICENSE || entry.name.endsWith(`/${LICENSE}`),
      );
      assert.ok(licenceEntry, `${id}.zip carries no ${LICENSE}`);
      assert.ok(
        licenceEntry.data.equals(await readFile(join(root, LICENSE))),
        `${id}.zip rewrote ${LICENSE}`,
      );
    }
  });

  test("the notices attribute every licensed pack and limit its art to noncommercial use", async () => {
    const notices = await readFile(join(repoRoot, "THIRD_PARTY_NOTICES.md"), "utf8");
    for (const { id } of await licensedPacks()) {
      assert.match(
        notices,
        new RegExp(`examples/${id}/license\\.txt`),
        `THIRD_PARTY_NOTICES.md does not name examples/${id}/license.txt`,
      );
    }
    assert.match(notices, /noncommercial/i, "the notices state no noncommercial limit");
    assert.match(notices, /Esoteric Software LLC/, "the notices omit the art copyright holder");
    const examples = await readFile(join(examplesRoot, "README.md"), "utf8");
    for (const { id } of await licensedPacks()) {
      assert.match(examples, new RegExp(`examples/${id}/license\\.txt`),
        `examples/README.md does not point at examples/${id}/license.txt`);
    }
  });

  test("the repository keeps the licence bytes out of line-ending conversion", async () => {
    const attributes = await readFile(join(repoRoot, ".gitattributes"), "utf8");
    assert.match(
      attributes,
      /^examples\/\*\/license\.txt -text$/m,
      "examples/*/license.txt is not marked as an untouched file",
    );
  });

  test("no upstream product name reaches the picker, the pack table or the importer", async () => {
    // Art is presented as this studio's example pack, with the licence terms
    // reachable from the entry; the vendor that authored the art is credited in
    // the notices and its own file, never as branding in the product.
    for (const path of UI_SOURCES) {
      const source = await readFile(join(repoRoot, path), "utf8");
      assert.doesNotMatch(source, /esoteric|spine/i, `${path} names an upstream vendor`);
    }
  });
});
