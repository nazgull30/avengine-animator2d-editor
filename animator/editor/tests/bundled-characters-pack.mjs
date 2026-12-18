// Optional character packs: synthetic presence and absence, in Node only.
//
//   node --test tests/bundled-characters-pack.mjs
//
// The pack provider is transpiled to a temporary ESM copy and imported directly;
// no browser, no captures, no network and no shipped example tree. Every
// lookup below is driven by a synthetic table, so both the "art is present" and
// "art is absent" cases are asserted without reading anything from disk under
// `examples/`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MODULES = [
  ["portable/errors", "src/portable/errors.ts"],
  ["portable/path", "src/portable/path.ts"],
  ["examples/characterPacks", "src/examples/characterPacks.ts"],
];

function transpile(source, fileName) {
  const { outputText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  return outputText
    .replace(/from "(\.\.?\/[A-Za-z/]+)"/g, 'from "$1.mjs"')
    .replace(/from "\.\/([A-Za-z]+)"/g, 'from "./$1.mjs"');
}

const outDir = await mkdtemp(join(tmpdir(), "character-packs-"));
for (const [name, file] of MODULES) {
  const target = join(outDir, `${name}.mjs`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, transpile(await readFile(join(editorRoot, file), "utf8"), file), "utf8");
}
const packs = await import(pathToFileURL(join(outDir, "examples/characterPacks.mjs")).href);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 4, 5, 6,
]);

const RIG_ROOT = "../../../../examples";

/** A synthetic glob record pair, shaped exactly like Vite's own output. */
function table(rigs, parts = {}, licenses = {}) {
  const documents = {};
  for (const rig of rigs) documents[`${RIG_ROOT}/${rig}/animator.ron`] = async () => `${rig}-doc`;
  const partLoaders = {};
  for (const [rig, paths] of Object.entries(parts))
    for (const [path, marker] of Object.entries(paths))
      partLoaders[`${RIG_ROOT}/${rig}/${path}`] = async () => `url://${marker}`;
  // A licence only ever appears beside a rig document, mirroring the layout.
  const licenseLoaders = {};
  for (const [rig, text] of Object.entries(licenses))
    licenseLoaders[`${RIG_ROOT}/${rig}/license.txt`] = async () => text;
  return packs.rigTableFrom(documents, partLoaders, licenseLoaders);
}

const LICENSE_TEXT =
  "Copyright (c) 2016, Example Holder LLC\r\n\r\n" +
  "The images may not be used for commercial use of any kind.\r\n";

function documentOf(skinIds, textures, assets) {
  return {
    name: "rig",
    textures,
    skins: skinIds.map((id) => ({
      id,
      slots: [
        {
          attachments: [
            ...assets.map((asset) => ({ kind: { kind: "image", asset } })),
            { kind: { kind: "mesh" } },
            { kind: { kind: "image" } },
          ],
        },
      ],
    })),
  };
}

/** Records every `load` so a binding can be asserted without a real registry. */
function sink() {
  const loaded = [];
  return {
    loaded,
    async load(id, file) {
      loaded.push([id, file.name, file.type, (await file.arrayBuffer()).byteLength]);
      return true;
    },
  };
}

const ORBIT = { body: "parts/body.webp", head: "parts/head.webp" };

function orbitPack(read) {
  const rigTable = table(["orbit"], {
    orbit: { "parts/body.webp": "body", "parts/head.webp": "head" },
  });
  return packs.createBundledPack(rigTable, {
    read: async (url) => {
      read?.push(url);
      return new Blob([url.endsWith("head") ? PNG : WEBP]);
    },
  });
}

test("an absent example tree yields an empty table, not a failure", async () => {
  const empty = packs.rigTableFrom({}, {});
  assert.deepEqual(Object.keys(empty), []);
  const pack = packs.createBundledPack(empty);
  assert.deepEqual(pack.characters, []);
  assert.equal(pack.single, undefined);
  assert.equal(await pack.documentText("orbit"), undefined);
  assert.equal(await pack.partFile("orbit", "parts/body.webp"), undefined);
  assert.equal(await pack.partFile("orbit", "../../../etc/passwd"), undefined);
});

test("a document opens without art and reports its ids as unbound", async () => {
  const pack = packs.createBundledPack(packs.rigTableFrom({}, {}));
  const store = sink();
  const result = await packs.bindPackCharacter(store, pack, {
    document: documentOf(["orbit"], ORBIT, ["body", "head"]),
  });
  assert.deepEqual(result.bound, []);
  assert.deepEqual(result.unbound, ["body", "head"]);
  assert.deepEqual(store.loaded, []);
});

test("strict binding of an absent pack fails instead of silently degrading", async () => {
  const pack = packs.createBundledPack(packs.rigTableFrom({}, {}));
  await assert.rejects(
    packs.bindPackCharacter(sink(), pack, {
      document: documentOf(["orbit"], ORBIT, ["body"]),
      strict: true,
    }),
    (error) =>
      error.name === "CharacterPackError" &&
      error.code === "texture_missing" &&
      /parts\/body\.webp/.test(error.message),
  );
});

test("a present pack lists its rigs and binds only declared ids", async () => {
  const urls = [];
  const pack = orbitPack(urls);
  assert.deepEqual(pack.characters, ["orbit"]);
  assert.equal(await pack.documentText("orbit"), "orbit-doc");
  assert.equal(await pack.documentText("second"), undefined);
  assert.equal(await pack.documentText(".."), undefined);

  const store = sink();
  const result = await packs.bindPackCharacter(store, pack, {
    character: "orbit",
    document: documentOf(["orbit"], ORBIT, ["head", "custom_piece", "body", "head"]),
  });
  assert.deepEqual(result.bound, ["head", "body"]);
  assert.deepEqual(result.unbound, ["custom_piece"]);
  assert.deepEqual(store.loaded.map(([id]) => id), ["head", "body"]);
  assert.deepEqual(urls, ["url://head", "url://body"]);
  // Bytes are the approved ones, untouched, with a real file name and type.
  assert.deepEqual(store.loaded[0], ["head", "head.webp", "image/webp", PNG.byteLength]);
});

test("binding reports the real declared image count as it advances", async () => {
  const seen = [];
  const progress = [];
  const result = await packs.bindPackCharacter(sink(), orbitPack(seen), {
    character: "orbit",
    document: documentOf(
      ["orbit"],
      ORBIT,
      ["head", "custom_piece", "body", "head"],
    ),
    onProgress: (completed, total) => progress.push([completed, total]),
  });
  assert.deepEqual(result.bound, ["head", "body"]);
  assert.deepEqual(result.unbound, ["custom_piece"]);
  const total = progress[0][1];
  assert.equal(total, 3, "the count is every declared image, not a guess");
  assert.ok(progress.every(([, size]) => size === total));
  assert.equal(progress[0][0], 0);
  assert.deepEqual(progress.at(-1), [total, total]);
  for (let index = 1; index < progress.length; index++)
    assert.ok(
      progress[index][0] >= progress[index - 1][0],
      "progress never moves backwards",
    );
});

test("the rig's own textures map decides which file an id reads", async () => {
  const pack = orbitPack();
  const moved = { head: "parts/body.webp", body: "parts/head.webp" };
  const store = sink();
  const result = await packs.bindPackCharacter(store, pack, {
    document: documentOf(["orbit"], moved, ["head"]),
  });
  assert.deepEqual(result.bound, ["head"]);
  // `head` now reads body.webp, so the WebP payload arrives under the head id.
  assert.equal(store.loaded[0][3], WEBP.byteLength);
});

test("no cross-skin binding: pack, character and document must agree", async () => {
  const pack = orbitPack();
  const other = packs.createBundledPack(
    table(["second"], { second: { "parts/body.webp": "s" } }),
  );
  await assert.rejects(
    packs.bindPackCharacter(sink(), pack, {
      character: "second",
      document: documentOf(["orbit"], ORBIT, ["body"]),
    }),
    (error) => error.name === "CharacterPackError" && error.code === "pack_mismatch",
  );
  await assert.rejects(
    packs.bindPackCharacter(sink(), other, {
      document: documentOf(["orbit"], ORBIT, ["body"]),
    }),
    (error) => error.name === "CharacterPackError" && error.code === "pack_mismatch",
  );
  await assert.rejects(
    packs.bindPackCharacter(sink(), orbitPack(), {
      document: documentOf(["orbit", "second"], ORBIT, ["body"]),
    }),
    (error) => error.name === "CharacterPackError" && error.code === "character_ambiguous",
  );
  // A pack with no rigs cannot contradict anything: it binds nothing and
  // reports the document's ids as unbound, which is the missing-art case.
  assert.deepEqual(
    await packs.bindPackCharacter(sink(), packs.createBundledPack(packs.rigTableFrom({}, {})), {
      character: "orbit",
      document: documentOf(["orbit"], ORBIT, ["body"]),
    }),
    { bound: [], unbound: ["body"] },
  );
});

test("a part that is absent from an otherwise present pack stays unbound", async () => {
  const rigTable = table(["orbit"], { orbit: { "parts/body.webp": "body" } });
  const pack = packs.createBundledPack(rigTable, {
    read: async () => new Blob([WEBP]),
  });
  const result = await packs.bindPackCharacter(sink(), pack, {
    document: documentOf(["orbit"], ORBIT, ["body", "head"]),
  });
  assert.deepEqual(result.bound, ["body"]);
  assert.deepEqual(result.unbound, ["head"]);
});

test("a superseded or refused registry entry is reported as unbound", async () => {
  const images = { async load() { return false; } };
  const result = await packs.bindPackCharacter(images, orbitPack(), {
    document: documentOf(["orbit"], ORBIT, ["body"]),
  });
  assert.deepEqual(result.bound, []);
  assert.deepEqual(result.unbound, ["body"]);
});

test("a part whose own read fails names the asset id and publishes nothing for it", async () => {
  const images = sink();
  const pack = packs.createBundledPack(
    table(["orbit"], {
      orbit: { "parts/body.webp": "body", "parts/head.webp": "head" },
    }),
    {
      read: async (url) => {
        if (url.includes("head")) throw new TypeError("Failed to fetch");
        return new Blob([WEBP]);
      },
    },
  );
  await assert.rejects(
    packs.bindPackCharacter(images, pack, {
      character: "orbit",
      document: documentOf(["orbit"], ORBIT, ["body", "head"]),
    }),
    (error) =>
      error.name === "CharacterPackError" &&
      error.code === "texture_missing" &&
      error.message.includes('"head"') &&
      error.message.includes("parts/head.webp") &&
      error.cause instanceof TypeError,
  );
  // Atomic for the failing id: ids bound before it stay, it publishes nothing.
  assert.deepEqual(
    images.loaded.map(([id]) => id),
    ["body"],
  );
});

/** A rig with `count` declared parts, all present in its synthetic table. */
function widePack(count, read) {
  const paths = {};
  const textures = {};
  const assets = [];
  for (let index = 0; index < count; index++) {
    const asset = `part${index}`;
    paths[`parts/${asset}.webp`] = asset;
    textures[asset] = `parts/${asset}.webp`;
    assets.push(asset);
  }
  const pack = packs.createBundledPack(
    table(["orbit"], { orbit: paths }),
    { read },
  );
  return { pack, document: documentOf(["orbit"], textures, assets), assets };
}

test("part reads run with bounded concurrency, not one round trip each", async () => {
  let inFlight = 0;
  let peak = 0;
  const { pack, document, assets } = widePack(20, async () => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((done) => setTimeout(done, 5));
    inFlight -= 1;
    return new Blob([WEBP]);
  });
  const images = sink();
  const result = await packs.bindPackCharacter(images, pack, { document });
  assert.deepEqual(result.bound, assets);
  assert.deepEqual(result.unbound, []);
  assert.ok(peak > 1, `reads were serialized (peak ${peak})`);
  assert.ok(peak <= 8, `too many reads at once (peak ${peak})`);
  // Publishing still follows the document's own first-use order.
  assert.deepEqual(images.loaded.map(([id]) => id), assets);
});

test("progress counts every completed part as it lands, out of order", async () => {
  // Earlier parts answer last, so arrival order is the reverse of the document.
  const { pack, document, assets } = widePack(12, async (url) => {
    const index = Number(url.match(/part(\d+)/)[1]);
    await new Promise((done) => setTimeout(done, (12 - index) * 2));
    return new Blob([WEBP]);
  });
  const progress = [];
  await packs.bindPackCharacter(sink(), pack, {
    document,
    onProgress: (completed, total) => progress.push([completed, total]),
  });
  assert.deepEqual(progress[0], [0, assets.length]);
  // One event per arrival after the initial zero: the count tracks what landed,
  // so it follows arrival order rather than the document's own order.
  assert.equal(progress.length, assets.length + 1);
  for (let index = 1; index < progress.length; index++) {
    assert.deepEqual(progress[index], [index, assets.length]);
  }
});

test("a failed read leaves the pack retryable instead of cached as broken", async () => {
  let attempts = 0;
  const pack = packs.createBundledPack(
    table(["orbit"], { orbit: { "parts/body.webp": "body" } }),
    {
      read: async () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError("Failed to fetch");
        return new Blob([WEBP]);
      },
    },
  );
  const request = { document: documentOf(["orbit"], ORBIT, ["body"]) };
  await assert.rejects(packs.bindPackCharacter(sink(), pack, request), /cannot read/);
  const retried = await packs.bindPackCharacter(sink(), pack, request);
  assert.deepEqual(retried.bound, ["body"]);
  assert.equal(attempts, 2);
});

test("absolute, traversal, encoded and malformed part paths are rejected", () => {
  for (const value of [
    "/etc/passwd.png",
    "../parts/body.png",
    "parts/../../body.png",
    "parts\\body.png",
    "parts//body.png",
    "parts/./body.png",
    "./body.png",
    "parts/body.png?x=1",
    "parts/body.png#frag",
    "parts/%2e%2e/body.png",
    "parts/body:1.png",
    "parts/body\u0000.png",
    "parts/body\u001f.png",
    "parts/body.gif",
    "parts/body",
    "",
    "   ",
    "parts/ body.png",
    `parts/${"a".repeat(600)}.png`,
  ]) {
    assert.throws(
      () => packs.texturePath(value),
      (error) => error.name === "PortableIoError",
      `expected ${JSON.stringify(value)} to be rejected`,
    );
  }
  for (const value of ["body.png", "parts/body.png", "art/arms/forearm.L.webp", "Völkchen/körper.png"])
    assert.equal(packs.texturePath(value), value);
});

test("a non-textures part path never reads a file", async () => {
  const urls = [];
  const pack = orbitPack(urls);
  for (const value of ["../parts/body.webp", "/parts/body.webp", "parts/body.js"])
    await assert.rejects(pack.partFile("orbit", value), (error) => error.name === "PortableIoError");
  assert.deepEqual(urls, []);
});

test("rigTableFrom keeps only nameable rigs and canonical part paths", () => {
  const documents = {
    [`${RIG_ROOT}/orbit/animator.ron`]: async () => "h",
    [`${RIG_ROOT}/..bad/animator.ron`]: async () => "b",
    [`${RIG_ROOT}/spare/../animator.ron`]: async () => "s",
  };
  const parts = {
    [`${RIG_ROOT}/orbit/parts/body.webp`]: async () => "u1",
    [`${RIG_ROOT}/orbit/parts/sub/arm.png`]: async () => "u2",
    [`${RIG_ROOT}/orbit/parts/bad:name.png`]: async () => "u3",
    [`${RIG_ROOT}/spare/parts/body.png`]: async () => "u4",
    [`${RIG_ROOT}/unknown/parts/body.png`]: async () => "u5",
  };
  const folded = packs.rigTableFrom(documents, parts);
  assert.deepEqual(Object.keys(folded), ["orbit"]);
  assert.deepEqual(Object.keys(folded.orbit.parts), ["parts/body.webp", "parts/sub/arm.png"]);
});

test("character ids cannot escape their rig directory", () => {
  for (const value of ["../orbit", "orbit/parts", "", " . ", "", "a b", "orbit\u0000"])
    assert.throws(() => packs.assertCharacterId(value), (error) => error.name === "PortableIoError");
  for (const value of ["orbit", "spare", "left_arm", "rig.2", "rig-2"])
    assert.equal(packs.assertCharacterId(value), value);
});

test("a directory or ZIP source keeps the original bytes", async () => {
  const files = [
    { path: "animator.ron", size: 12 },
    { path: "parts/body.webp", size: WEBP.byteLength },
  ];
  const source = {
    files,
    async readFile(path) {
      if (path === "animator.ron") return new TextEncoder().encode('(name: "orbit")');
      if (path === "parts/body.webp") return WEBP;
      const error = new Error(`missing ${path}`);
      error.name = "NotFoundError";
      throw error;
    },
  };
  const pack = packs.createSourcePack(source, { id: "zip-of-orbit" });
  assert.equal(pack.single, undefined);
  assert.equal(await pack.documentText("orbit"), '(name: "orbit")');
  const file = await pack.partFile("orbit", "parts/body.webp");
  assert.ok(file instanceof File);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), WEBP);
  assert.equal(await pack.partFile("orbit", "parts/head.webp"), undefined);
  await assert.rejects(pack.partFile("orbit", "../../etc/x.png"), (error) => error.name === "PortableIoError");

  const bound = packs.createSourcePack(source, { id: "zip-of-orbit", character: "orbit" });
  assert.deepEqual(bound.characters, ["orbit"]);
  assert.equal(await bound.documentText("second"), undefined);
  assert.equal(await bound.partFile("second", "parts/body.webp"), undefined);
});

test("packFiles exposes exactly the declared parts for a save", async () => {
  const pack = orbitPack();
  const document = documentOf(["orbit"], ORBIT, ["head", "body"]);
  const files = await packs.packFiles(pack, "orbit", document);
  assert.deepEqual(files.paths, ["parts/head.webp", "parts/body.webp"]);
  assert.deepEqual(new Uint8Array(await files.readFile("parts/body.webp")), WEBP);
  await assert.rejects(files.readFile("parts/unknown.webp"), (error) => error.name === "PortableIoError");
  await assert.rejects(packs.packFiles(pack, "../orbit", document), (error) => error.name === "PortableIoError");
});

test("document helpers ignore non-image attachments and keep first-use order", () => {
  const document = documentOf(["orbit"], ORBIT, ["head", "body", "head"]);
  assert.deepEqual(packs.documentImageIds(document), ["head", "body"]);
  assert.equal(packs.packCharacterOfDocument(document), "orbit");
  assert.equal(packs.packCharacterOfDocument({ skins: [] }), undefined);
  assert.equal(packs.packCharacterOfDocument(undefined), undefined);
  assert.equal(packs.packCharacterOfDocument({ skins: [{ id: "a" }, { id: 7 }] }), "a");
});

test("the textures map itself is validated as a whole", async () => {
  const pack = orbitPack();
  for (const textures of [
    { body: "../body.webp" },
    { body: "/body.webp" },
    { body: "parts\\body.webp" },
    { body: "body.webp?x" },
    { body: "body.gif" },
    { body: "parts/body.webp", head: "parts/body.webp" },
    { body: "Body.webp", head: "body.webp" },
    { "bad id": "body.webp" },
    [],
  ])
    await assert.rejects(
      packs.bindPackCharacter(sink(), pack, {
        document: documentOf(["orbit"], textures, ["body"]),
      }),
      (error) => error.name === "PortableIoError",
      `expected ${JSON.stringify(textures)} to be rejected`,
    );
  // An absent map is not an error: the document simply declares no art.
  assert.deepEqual(
    await packs.bindPackCharacter(sink(), pack, {
      document: { skins: [{ id: "orbit", slots: [] }], textures: null },
    }),
    { bound: [], unbound: [] },
  );
});

test("an already-aborted signal refuses to bind anything", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  await assert.rejects(
    packs.bindPackCharacter(sink(), orbitPack(), {
      document: documentOf(["orbit"], ORBIT, ["body"]),
      signal: controller.signal,
    }),
    /cancelled/,
  );
});

test("a licence attaches to its own pack and never invents one", async () => {
  const rigTable = table(["orbit"], {}, { orbit: LICENSE_TEXT, ghost: LICENSE_TEXT });
  // The stray licence for a directory with no document adds no character.
  assert.deepEqual(Object.keys(rigTable), ["orbit"]);
  assert.equal(rigTable.orbit.license !== undefined, true);
  const pack = packs.createBundledPack(rigTable);
  assert.deepEqual(pack.licensed, ["orbit"]);
  assert.equal(await pack.licenseText("orbit"), LICENSE_TEXT);
  assert.equal(await pack.licenseText("ghost"), undefined);
  assert.equal(await pack.licenseText("../../../etc/passwd"), undefined);
  // The text is forwarded verbatim, CRLF included; nothing reflows it.
  assert.equal((await pack.licenseText("orbit")).includes("\r\n"), true);
});

test("a pack without a licence reports none instead of an empty file", async () => {
  const pack = packs.createBundledPack(table(["orbit"], {}));
  assert.deepEqual(pack.licensed, []);
  assert.equal(await pack.licenseText("orbit"), undefined);
});

test("a source pack finds the licence beside its own document", async () => {
  const bytes = new TextEncoder().encode(LICENSE_TEXT);
  const source = (files) => ({
    files,
    async readFile(path) {
      if (path === "animator.ron") return new TextEncoder().encode("()");
      if (path === "license.txt" && files.some((file) => file.path === "license.txt"))
        return bytes;
      throw new Error(`no ${path}`);
    },
  });
  const licensed = packs.createSourcePack(
    source([
      { path: "animator.ron", size: 2 },
      { path: "license.txt", size: bytes.length },
    ]),
    { character: "orbit" },
  );
  assert.deepEqual(licensed.licensed, ["orbit"]);
  assert.equal(await licensed.licenseText("orbit"), LICENSE_TEXT);

  const plain = packs.createSourcePack(source([{ path: "animator.ron", size: 2 }]), {
    character: "orbit",
  });
  assert.deepEqual(plain.licensed, []);
  assert.equal(await plain.licenseText("orbit"), undefined);
});
