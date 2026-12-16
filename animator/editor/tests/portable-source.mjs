// Opening a portable project from a directory handle, a FileList and a ZIP.
//
//   node --test tests/portable-source.mjs
//
// Synthetic byte payloads and directory mocks only. No browser, no network and
// no extraction to disk.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PNG_BYTES,
  V1_DOCUMENT,
  V2_DOCUMENT,
  WEBP_BYTES,
  bytesOf,
  craftZip,
  crc32Of,
  loadPortable,
  mockDirectory,
  notAnImage,
} from "./portable-harness.mjs";

const { io, zip } = await loadPortable();

function rejectWith(promise, code, fragment) {
  return assert.rejects(promise, (error) => {
    assert.equal(error.name, "PortableIoError");
    assert.equal(error.code, code);
    if (fragment) assert.match(error.message, fragment);
    return true;
  });
}

function projectDirectory() {
  const root = mockDirectory("mygame");
  root.addFile("animator.ron", bytesOf(V2_DOCUMENT));
  root.addFile("parts/body.png", PNG_BYTES);
  root.addFile("parts/head.webp", WEBP_BYTES);
  root.addFile("notes/readme.txt", bytesOf("not art"));
  return root;
}

test("opens a directory project with exact document and file bytes", async () => {
  const root = projectDirectory();
  const source = await io.openProjectDirectory(root);
  assert.equal(source.kind, "directory");
  assert.equal(source.documentPath, "animator.ron");
  assert.deepEqual(
    source.files.map((file) => file.path),
    ["animator.ron", "notes/readme.txt", "parts/body.png", "parts/head.webp"],
  );
  assert.deepEqual(source.files.find((f) => f.path === "parts/body.png").size, PNG_BYTES.length);

  const documentBytes = await source.readDocument();
  assert.deepEqual(documentBytes, bytesOf(V2_DOCUMENT));
  assert.equal(await source.readDocumentText(), V2_DOCUMENT);
  assert.deepEqual(await source.readFile("parts/head.webp"), WEBP_BYTES);
  await rejectWith(source.readFile("parts/ghost.png"), "read_failed", /not in this project/);
  await rejectWith(source.readFile("../escape.png"), "path_invalid");
});

test("requires animator.ron at the project root", async () => {
  const root = mockDirectory("empty");
  root.addFile("parts/body.png", PNG_BYTES);
  await rejectWith(io.openProjectDirectory(root), "document_missing", /animator\.ron/);
});

test("rejects an empty document", async () => {
  const root = mockDirectory("empty-doc");
  root.addFile("animator.ron", new Uint8Array(0));
  const source = await io.openProjectDirectory(root);
  await rejectWith(source.readDocument(), "document_empty");
});

test("rejects a document that is not valid UTF-8", async () => {
  const root = mockDirectory("binary-doc");
  root.addFile("animator.ron", new Uint8Array([0xff, 0xfe, 0x00]));
  const source = await io.openProjectDirectory(root);
  await rejectWith(source.readDocumentText(), "document_invalid_utf8");
});

test("old v1 and v2 documents open unchanged, and v1 binds an empty texture map", async () => {
  for (const document of [V1_DOCUMENT, V2_DOCUMENT]) {
    const root = mockDirectory("old");
    root.addFile("animator.ron", bytesOf(document));
    const source = await io.openProjectDirectory(root);
    assert.equal(await source.readDocumentText(), document);
    const textures = source.bindTextures({});
    assert.equal(textures.paths.size, 0);
  }
});

test("texture lookup is lazy, typed and byte-exact", async () => {
  const root = projectDirectory();
  const source = await io.openProjectDirectory(root);
  const readsBefore = root.reads.length;
  const textures = source.bindTextures({ body: "parts/body.png", head: "parts/head.webp" });
  assert.deepEqual([...textures.paths.keys()], ["body", "head"]);
  assert.equal(root.reads.length, readsBefore, "binding must not read any image");
  assert.equal(textures.has("body"), true);
  assert.equal(textures.has("missing"), false);

  const png = await textures.blob("body");
  assert.equal(png.type, "image/png");
  assert.deepEqual(new Uint8Array(await png.arrayBuffer()), PNG_BYTES);
  const webp = await textures.blob("head");
  assert.equal(webp.type, "image/webp");

  const cached = root.reads.length;
  await textures.blob("body");
  assert.equal(root.reads.length, cached, "a second lookup reuses the cached blob");

  const file = await textures.file("body");
  assert.equal(file.name, "body.png");
  assert.equal(file.type, "image/png");
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), PNG_BYTES);

  source.clearCache();
  await textures.blob("body");
  assert.ok(root.reads.length > cached, "clearing the cache re-reads the payload");
  await rejectWith(textures.blob("ghost"), "texture_missing");
});

test("a declared texture that is not in the project fails at bind time", async () => {
  const source = await io.openProjectDirectory(projectDirectory());
  assert.throws(
    () => source.bindTextures({ arm: "parts/arm.png" }),
    (error) => {
      assert.equal(error.code, "texture_missing");
      assert.equal(error.path, "parts/arm.png");
      return true;
    },
  );
});

test("a declared path that is not an image fails when the payload is read", async () => {
  const root = mockDirectory("bad-art");
  root.addFile("animator.ron", bytesOf(V2_DOCUMENT));
  root.addFile("parts/body.png", notAnImage());
  root.addFile("parts/head.webp", notAnImage());
  const source = await io.openProjectDirectory(root);
  const textures = source.bindTextures({ body: "parts/body.png", head: "parts/head.webp" });
  await rejectWith(textures.blob("body"), "texture_invalid", /PNG/);
  await rejectWith(textures.blob("head"), "texture_invalid", /WEBP/);
});

test("extension and content must agree", async () => {
  const root = mockDirectory("swapped");
  root.addFile("animator.ron", bytesOf(V2_DOCUMENT));
  root.addFile("parts/body.png", WEBP_BYTES);
  const source = await io.openProjectDirectory(root);
  const textures = source.bindTextures({ body: "parts/body.png" });
  await rejectWith(textures.blob("body"), "texture_invalid");
});

test("directory walk skips platform metadata and rejects bad names", async () => {
  const root = mockDirectory("junk");
  root.addFile("animator.ron", bytesOf(V1_DOCUMENT));
  root.addFile(".DS_Store", notAnImage(8));
  root.addFile("Thumbs.db", notAnImage(8));
  const source = await io.openProjectDirectory(root);
  assert.deepEqual(source.files.map((file) => file.path), ["animator.ron"]);

  const absolute = mockDirectory("abs");
  absolute.addFile("animator.ron", bytesOf(V1_DOCUMENT));
  const absParts = absolute.nodes.get("abs");
  const absOriginal = absParts.values.bind(absParts);
  absParts.values = async function* () {
    for await (const node of absOriginal()) yield node;
    yield {
      kind: "file",
      name: "../../evil.png",
      getFile: async () => new File([notAnImage()], "evil.png"),
    };
  };
  await rejectWith(io.openProjectDirectory(absolute), "path_invalid");
});

test("directory walk rejects duplicate and case-colliding names", async () => {
  const duplicate = mockDirectory("dup");
  duplicate.addFile("animator.ron", bytesOf(V1_DOCUMENT));
  duplicate.addFile("parts/body.png", PNG_BYTES);
  const partsKey = "dup/parts";
  const parts = duplicate.nodes.get(partsKey);
  const original = parts.values.bind(parts);
  parts.values = async function* () {
    for await (const node of original()) {
      yield node;
      yield { ...node };
    }
  };
  const duplicateError = await io.openProjectDirectory(duplicate).catch((error) => error);
  assert.ok(duplicateError instanceof Error, "a second file with the same path must fail");
  assert.equal(duplicateError.code, "path_duplicate");

  const colliding = mockDirectory("case");
  colliding.addFile("animator.ron", bytesOf(V1_DOCUMENT));
  colliding.addFile("parts/Body.png", PNG_BYTES);
  const caseParts = colliding.nodes.get("case/parts");
  const caseOriginal = caseParts.values.bind(caseParts);
  caseParts.values = async function* () {
    for await (const node of caseOriginal()) yield node;
    yield { ...[...colliding.nodes.values()].find((node) => node.name === "Body.png"), name: "body.png" };
  };
  const collision = await io.openProjectDirectory(colliding).catch((error) => error);
  assert.equal(collision.code, "path_case_collision");
});

test("walk and read bounds are enforced before bytes are read", async () => {
  const many = mockDirectory("many");
  many.addFile("animator.ron", bytesOf(V1_DOCUMENT));
  for (let index = 0; index < 8; index += 1) many.addFile(`parts/${index}.png`, PNG_BYTES);
  await rejectWith(io.openProjectDirectory(many, { limits: { maxEntries: 5 } }), "limit_exceeded");

  const deep = mockDirectory("deep");
  deep.addFile("animator.ron", bytesOf(V1_DOCUMENT));
  deep.addFile("a/b/c/d/e/f/body.png", PNG_BYTES);
  await rejectWith(io.openProjectDirectory(deep, { limits: { maxDepth: 3 } }), "limit_exceeded");

  const bigDoc = mockDirectory("big");
  bigDoc.addFile("animator.ron", new Uint8Array(2048));
  const source = await io.openProjectDirectory(bigDoc, { limits: { maxDocumentBytes: 64 } });
  await rejectWith(source.readDocument(), "limit_exceeded");
});

test("opens a webkitdirectory FileList and strips the single root folder", async () => {
  const files = [
    fileEntry("mygame/animator.ron", bytesOf(V1_DOCUMENT)),
    fileEntry("mygame/parts/body.png", PNG_BYTES),
  ];
  const source = await io.openProjectFileList(files);
  assert.deepEqual(source.files.map((file) => file.path), ["animator.ron", "parts/body.png"]);
  assert.equal(await source.readDocumentText(), V1_DOCUMENT);
  assert.deepEqual(await source.readFile("parts/body.png"), PNG_BYTES);

  const flat = io.openProjectFileList(files, { stripRoot: false });
  await rejectWith(flat, "document_missing", /animator\.ron/);
});

test("a FileList without a common root keeps its paths", async () => {
  const source = await io.openProjectFileList([
    fileEntry("animator.ron", bytesOf(V1_DOCUMENT)),
    fileEntry("parts/body.png", PNG_BYTES),
  ]);
  assert.deepEqual(source.files.map((file) => file.path), ["animator.ron", "parts/body.png"]);
});

test("a FileList with duplicate or escaping names is rejected", async () => {
  await rejectWith(
    io.openProjectFileList([
      fileEntry("animator.ron", bytesOf(V1_DOCUMENT)),
      fileEntry("parts/body.png", PNG_BYTES),
      fileEntry("parts/body.png", PNG_BYTES),
    ]),
    "path_duplicate",
  );
  await rejectWith(
    io.openProjectFileList([
      fileEntry("animator.ron", bytesOf(V1_DOCUMENT)),
      fileEntry("../escape.png", PNG_BYTES),
    ]),
    "path_invalid",
  );
  await rejectWith(
    io.openProjectFileList([
      fileEntry("animator.ron", bytesOf(V1_DOCUMENT)),
      fileEntry("parts\\body.png", PNG_BYTES),
    ]),
    "path_invalid",
  );
});

function fileEntry(path, bytes) {
  const name = path.split("/").pop();
  return {
    name,
    size: bytes.length,
    webkitRelativePath: path,
    arrayBuffer: async () => bytes.slice().buffer,
  };
}

test("opens a ZIP project without decompressing anything up front", async () => {
  const archive = zip.buildZip([
    { path: "animator.ron", bytes: bytesOf(V2_DOCUMENT) },
    { path: "parts/body.png", bytes: PNG_BYTES },
    { path: "parts/head.webp", bytes: WEBP_BYTES },
    { path: "notes/readme.txt", bytes: bytesOf("not art") },
  ]);
  const source = await io.openProjectZip(new Blob([archive]));
  assert.equal(source.kind, "zip");
  assert.deepEqual(source.files.map((file) => file.path), [
    "animator.ron",
    "notes/readme.txt",
    "parts/body.png",
    "parts/head.webp",
  ]);
  assert.deepEqual(await source.readDocument(), bytesOf(V2_DOCUMENT));
  const textures = source.bindTextures({ body: "parts/body.png", head: "parts/head.webp" });
  assert.deepEqual(new Uint8Array(await (await textures.blob("body")).arrayBuffer()), PNG_BYTES);
  assert.deepEqual(new Uint8Array(await (await textures.blob("head")).arrayBuffer()), WEBP_BYTES);
});

test("ZIP payloads are validated lazily: a corrupt entry only fails when read", async () => {
  const payload = bytesOf("corrupt me");
  const archive = craftZip([
    { name: "animator.ron", payload: bytesOf(V1_DOCUMENT), crc: crc32Of(bytesOf(V1_DOCUMENT)) },
    { name: "parts/body.png", payload, crc: crc32Of(payload) ^ 0xffff },
  ]);
  const source = await io.openProjectZip(new Blob([archive]));
  assert.equal(await source.readDocumentText(), V1_DOCUMENT);
  await rejectWith(source.readFile("parts/body.png"), "zip_corrupt", /CRC32/);
});

test("ZIP archives built by this module round-trip payload bytes exactly", async () => {
  for (const compression of ["deflate", "store"]) {
    const archive = zip.buildZip(
      [
        { path: "animator.ron", bytes: bytesOf(V2_DOCUMENT) },
        { path: "parts/body.png", bytes: PNG_BYTES },
        { path: "art/large.bin", bytes: new Uint8Array(4096).fill(7) },
        { path: "empty.txt", bytes: new Uint8Array(0) },
      ],
      { compression },
    );
    const index = zip.readZipIndex(archive, io.DEFAULT_LIMITS);
    for (const entry of index.entries) {
      const expected = {
        "animator.ron": bytesOf(V2_DOCUMENT),
        "parts/body.png": PNG_BYTES,
        "art/large.bin": new Uint8Array(4096).fill(7),
        "empty.txt": new Uint8Array(0),
      }[entry.name];
      assert.deepEqual(zip.readZipEntry(archive, entry, io.DEFAULT_LIMITS), expected);
    }
  }
});

test("no reader touches the network", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("portable IO must not fetch");
  };
  try {
    const source = await io.openProjectDirectory(projectDirectory());
    await source.readDocument();
    await source.bindTextures({ body: "parts/body.png" }).blob("body");

    const archive = zip.buildZip([
      { path: "animator.ron", bytes: bytesOf(V1_DOCUMENT) },
      { path: "parts/body.png", bytes: PNG_BYTES },
    ]);
    const zipped = await io.openProjectZip(new Blob([archive]));
    await zipped.bindTextures({ body: "parts/body.png" }).blob("body");
  } finally {
    globalThis.fetch = original;
  }
});
