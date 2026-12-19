// Saving a portable project: write plans, overwrite confirmation, partial
// failures, ZIP export and hostile archives.
//
//   node --test tests/portable-write.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");


function rejectWith(promise, code, fragment) {
  return assert.rejects(promise, (error) => {
    assert.equal(error.name, "PortableIoError");
    assert.equal(error.code, code);
    if (fragment) assert.match(error.message, fragment);
    return true;
  });
}

function openedProject() {
  const root = mockDirectory("mygame");
  root.addFile("animator.ron", bytesOf(V2_DOCUMENT));
  root.addFile("parts/body.png", PNG_BYTES);
  root.addFile("parts/head.webp", WEBP_BYTES);
  return root;
}

const textOf = (bytes) => new TextDecoder().decode(bytes);

// The upstream terms a licensed example keeps beside its document, with the
// CRLF line endings the file arrived with.
const LICENSE_TEXT =
  "Copyright (c) 2016, Example Holder LLC\r\n\r\n" +
  "The images may not be used for commercial use of any kind.\r\n";
const LICENSE_BYTES = bytesOf(LICENSE_TEXT);

test("plan writes textures first and animator.ron last", async () => {
  const root = openedProject();
  const source = await io.openProjectDirectory(root);
  const plan = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { head: "parts/head.webp", body: "parts/body.png" },
  });
  assert.deepEqual(
    plan.writes.map((write) => write.path),
    ["parts/body.png", "parts/head.webp", "animator.ron"],
  );
  assert.deepEqual(plan.reused, ["parts/body.png", "parts/head.webp"]);
  assert.deepEqual(plan.writes[0].bytes, PNG_BYTES);
  assert.equal(textOf(plan.writes[2].bytes), V2_DOCUMENT);
  assert.equal(plan.totalBytes, PNG_BYTES.length + WEBP_BYTES.length + bytesOf(V2_DOCUMENT).length);
});

test("plan carries a project licence beside the document, byte for byte", async () => {
  const root = openedProject();
  root.addFile("license.txt", LICENSE_BYTES);
  const source = await io.openProjectDirectory(root);
  const plan = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { head: "parts/head.webp", body: "parts/body.png" },
  });
  // The document stays last; the licence sits with the payload it covers.
  assert.deepEqual(
    plan.writes.map((write) => write.path),
    ["parts/body.png", "parts/head.webp", "license.txt", "animator.ron"],
  );
  const written = plan.writes.find((write) => write.path === "license.txt");
  assert.deepEqual(written.bytes, LICENSE_BYTES);
  assert.ok(plan.reused.includes("license.txt"));
  assert.equal(plan.totalBytes,
    PNG_BYTES.length + WEBP_BYTES.length + LICENSE_BYTES.length +
    bytesOf(V2_DOCUMENT).length);
});

test("extra files, such as an atlas record, travel unchanged before the document", async () => {
  const source = await io.openProjectDirectory(openedProject());
  const record = bytesOf(
    JSON.stringify({
      format: "avengine.texture-atlas",
      version: 2,
      image: "hero.atlas.png",
      size: { width: 64, height: 48 },
      padding: 1,
      regions: [],
      generator: { name: "atlas-audit", version: 3 },
    }),
  );
  const plan = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { head: "parts/head.webp", body: "parts/body.png" },
    extraFiles: [{ path: "hero.atlas.json", bytes: record }],
  });
  // The record sits with the payload it describes and the document stays last.
  assert.deepEqual(plan.writes.map((write) => write.path), [
    "parts/body.png",
    "parts/head.webp",
    "hero.atlas.json",
    "animator.ron",
  ]);
  // Unknown members are copied byte for byte; nothing is re-encoded.
  assert.deepEqual(
    plan.writes.find((write) => write.path === "hero.atlas.json").bytes,
    record,
  );
});

test("an extra file cannot escape the project or replace the document", async () => {
  const source = await io.openProjectDirectory(openedProject());
  const text = V2_DOCUMENT;
  await rejectWith(
    io.planProjectWrite(source, {
      documentText: text,
      extraFiles: [{ path: "../escape.atlas.json", bytes: bytesOf("{}") }],
    }),
    "path_invalid",
    /relative|segment|\.\./i,
  );
  // A path claimed twice is one write, never a silent overwrite of the rig.
  const plan = await io.planProjectWrite(source, {
    documentText: text,
    extraFiles: [{ path: "animator.ron", bytes: bytesOf("{}") }],
  });
  assert.equal(plan.writes.filter((write) => write.path === "animator.ron").length, 1);
  assert.equal(textOf(plan.writes[plan.writes.length - 1].bytes), text);
});

test("a project without a licence writes none", async () => {
  const source = await io.openProjectDirectory(openedProject());
  const plan = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { head: "parts/head.webp", body: "parts/body.png" },
  });
  assert.equal(plan.writes.some((write) => write.path === "license.txt"), false);
});

test("a ZIP export keeps the licence bytes unchanged", async () => {
  const root = openedProject();
  root.addFile("license.txt", LICENSE_BYTES);
  const zipBytes = zip.buildZip([
    { path: "animator.ron", bytes: bytesOf(V2_DOCUMENT) },
    { path: "parts/body.png", bytes: PNG_BYTES },
    { path: "parts/head.webp", bytes: WEBP_BYTES },
    { path: "license.txt", bytes: LICENSE_BYTES },
  ]);
  const reopened = await io.openProjectZip(new Blob([zipBytes]));
  const plan = await io.planProjectWrite(reopened, {
    documentText: V2_DOCUMENT,
    textures: { head: "parts/head.webp", body: "parts/body.png" },
  });
  const written = plan.writes.find((write) => write.path === "license.txt");
  assert.deepEqual(written.bytes, LICENSE_BYTES);
  assert.match(textOf(written.bytes), /commercial use/);
});

test("terms supplied without a source are written beside the document", async () => {
  // A rig opened from an example pack has no project source on disk, so the
  // picker hands its terms to the plan instead.
  const plan = await io.planProjectWrite(null, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png" },
    readTexture: async () => PNG_BYTES,
    license: LICENSE_BYTES,
  });
  assert.deepEqual(
    plan.writes.map((write) => write.path),
    ["parts/body.png", "license.txt", "animator.ron"],
  );
  assert.deepEqual(
    plan.writes.find((write) => write.path === "license.txt").bytes,
    LICENSE_BYTES,
  );
  assert.deepEqual(plan.reused, [], "supplied terms are not reused source bytes");
  assert.equal(
    plan.totalBytes,
    PNG_BYTES.length + LICENSE_BYTES.length + bytesOf(V2_DOCUMENT).length,
  );
});

test("supplied terms win over a source file that no longer matches", async () => {
  const root = openedProject();
  root.addFile("license.txt", bytesOf("stale terms\n"));
  const source = await io.openProjectDirectory(root);
  const plan = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png" },
    license: LICENSE_BYTES,
  });
  assert.deepEqual(
    plan.writes.find((write) => write.path === "license.txt").bytes,
    LICENSE_BYTES,
  );
  assert.equal(plan.reused.includes("license.txt"), false);
  // Nullish keeps the source file itself.
  const fromSource = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png" },
    license: null,
  });
  assert.deepEqual(
    fromSource.writes.find((write) => write.path === "license.txt").bytes,
    bytesOf("stale terms\n"),
  );
});

test("supplied terms must be bytes and are bounded like the document", async () => {
  const plan = { documentText: V2_DOCUMENT };
  await rejectWith(
    io.planProjectWrite(null, { ...plan, license: "terms" }),
    "read_failed",
    /must be bytes/,
  );
  await rejectWith(
    io.planProjectWrite(null, { ...plan, license: new Uint8Array(64).fill(0x41) }, {
      limits: { maxDocumentBytes: 16 },
    }),
    "limit_exceeded",
  );
  // Empty terms are still the project's own file, never silently dropped.
  const empty = await io.planProjectWrite(null, { ...plan, license: new Uint8Array() });
  assert.equal(empty.writes.at(-2).path, "license.txt");
  assert.equal(empty.writes.at(-2).bytes.length, 0);
});

test("every licensed example keeps its committed bytes through a plan", async () => {
  // The repository tree is the authority: each pack that ships terms must
  // come back byte for byte, CRLF and all, when the app saves or exports it.
  const examples = join(repoRoot, "examples");
  const packs = await readdir(examples, { withFileTypes: true });
  const licensed = [];
  for (const pack of packs) {
    if (!pack.isDirectory()) continue;
    const file = join(examples, pack.name, "license.txt");
    const bytes = await readFile(file).catch(() => undefined);
    if (bytes === undefined) continue;
    licensed.push(pack.name);
    const plan = await io.planProjectWrite(null, {
      documentText: V2_DOCUMENT,
      license: new Uint8Array(bytes),
    });
    assert.deepEqual(
      plan.writes.find((write) => write.path === "license.txt").bytes,
      new Uint8Array(bytes),
      `${pack.name}: licence bytes changed`,
    );
  }
  assert.deepEqual(licensed.sort(), [
    "mix-and-match",
    "owl",
    "raptor",
    "spineboy",
    "stretchyman",
    "tank",
    "vine",
  ]);
});


test("a supplied readTexture wins over the source bytes", async () => {
  const root = openedProject();
  const source = await io.openProjectDirectory(root);
  const replacement = new Uint8Array([...PNG_BYTES, 0xa1, 0xa2, 0xa3]);
  const plan = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png" },
    readTexture: async (asset) => (asset === "body" ? replacement : undefined),
  });
  assert.deepEqual(plan.writes[0].bytes, replacement, "replaced pixels must be saved");
  assert.deepEqual(plan.reused, [], "a replaced payload is not marked as reused");
});

test("nullish readTexture falls back to the source bytes", async () => {
  const root = openedProject();
  const source = await io.openProjectDirectory(root);
  const plan = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png" },
    readTexture: async () => undefined,
  });
  assert.deepEqual(plan.writes[0].bytes, PNG_BYTES);
  assert.deepEqual(plan.reused, ["parts/body.png"]);
});

test("a plan with no source supports Save As and new rigs", async () => {
  const plan = await io.planProjectWrite(null, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png", head: "parts/head.webp" },
    readTexture: async (_asset, path) =>
      path.endsWith(".png") ? PNG_BYTES : WEBP_BYTES,
  });
  assert.deepEqual(
    plan.writes.map((write) => write.path),
    ["parts/body.png", "parts/head.webp", "animator.ron"],
  );
  assert.deepEqual(plan.reused, []);
  await rejectWith(
    io.planProjectWrite(null, {
      documentText: V2_DOCUMENT,
      textures: { body: "parts/body.png" },
    }),
    "texture_missing",
  );
});

test("a missing or invalid texture fails before anything is written", async () => {
  const root = openedProject();
  const source = await io.openProjectDirectory(root);
  await rejectWith(
    io.planProjectWrite(source, {
      documentText: V2_DOCUMENT,
      textures: { arm: "parts/arm.png" },
    }),
    "texture_missing",
  );
  await rejectWith(
    io.planProjectWrite(source, {
      documentText: V2_DOCUMENT,
      textures: { arm: "parts/arm.png" },
      readTexture: async () => notAnImage(64),
    }),
    "texture_invalid",
  );
  await rejectWith(
    io.planProjectWrite(
      source,
      {
        documentText: V2_DOCUMENT,
        textures: { arm: "parts/arm.png" },
        readTexture: async () => new Uint8Array(64).fill(0x41),
      },
      { limits: { maxTextureBytes: 8 } },
    ),
    "limit_exceeded",
  );
  assert.equal(root.writes.length, 0, "no write may happen when the plan fails");
});

test("an invalid document is rejected by the planner", async () => {
  const root = openedProject();
  const source = await io.openProjectDirectory(root);
  await rejectWith(io.planProjectWrite(source, { documentText: "" }), "document_empty");
  await rejectWith(
    io.planProjectWrite(source, { documentText: new Uint8Array([0xff, 0xfe]) }),
    "document_invalid_utf8",
  );
  await rejectWith(
    io.planProjectWrite(source, { documentText: V1_DOCUMENT }, { limits: { maxDocumentBytes: 16 } }),
    "limit_exceeded",
  );
  await rejectWith(
    io.planProjectWrite(source, {
      documentText: V1_DOCUMENT,
      textures: { body: "../escape.png" },
    }),
    "path_invalid",
  );
});

test("writes a new folder, creating subdirectories, without a confirmation", async () => {
  const target = mockDirectory("target");
  target.setPermission("granted");
  const plan = await io.planProjectWrite(null, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png", head: "art/heads/head.webp" },
    readTexture: async (_asset, path) => (path.endsWith(".png") ? PNG_BYTES : WEBP_BYTES),
  });
  const inspected = await io.inspectProjectTarget(target, plan);
  assert.deepEqual(inspected.conflicts, []);
  let confirmations = 0;
  const result = await io.writeProjectDirectory(target, plan, {
    confirm: async () => {
      confirmations += 1;
      return true;
    },
  });
  assert.deepEqual(result.written, ["art/heads/head.webp", "parts/body.png", "animator.ron"]);
  assert.deepEqual(result.conflicts, []);
  assert.equal(confirmations, 0, "a fresh folder needs no confirmation");
  assert.deepEqual(
    target.writes.map((write) => write.path),
    ["target/art/heads/head.webp", "target/parts/body.png", "target/animator.ron"],
  );
  assert.deepEqual(target.writes[1].bytes, PNG_BYTES);
  assert.equal(textOf(target.writes[2].bytes), V2_DOCUMENT);
});

test("an existing file requires confirmation, and declining writes nothing", async () => {
  const target = mockDirectory("existing");
  target.addFile("parts/body.png", new Uint8Array(4));
  const plan = await io.planProjectWrite(null, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png" },
    readTexture: async () => PNG_BYTES,
  });
  const inspected = await io.inspectProjectTarget(target, plan);
  assert.deepEqual(inspected.conflicts, ["parts/body.png"]);

  await rejectWith(
    io.writeProjectDirectory(target, plan),
    "confirm_required",
    /already holds 1 file/,
  );
  let seen = null;
  await rejectWith(
    io.writeProjectDirectory(target, plan, {
      confirm: async (conflicts) => {
        seen = [...conflicts];
        return false;
      },
    }),
    "confirm_declined",
  );
  assert.deepEqual(seen, ["parts/body.png"]);
  assert.equal(target.writes.length, 0, "a declined save must not write");

  const result = await io.writeProjectDirectory(target, plan, { confirm: async () => true });
  assert.deepEqual(result.conflicts, ["parts/body.png"]);
  assert.deepEqual(target.writes.map((write) => write.path), [
    "existing/parts/body.png",
    "existing/animator.ron",
  ]);
});

test("a write permission refusal stops before any write", async () => {
  const target = mockDirectory("readonly");
  target.setPermission("prompt");
  const plan = await io.planProjectWrite(null, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png" },
    readTexture: async () => PNG_BYTES,
  });
  await rejectWith(io.writeProjectDirectory(target, plan), "handle_not_permitted");
  assert.equal(target.writes.length, 0);
});

test("a partial failure reports what was written and never writes the document", async () => {
  const target = mockDirectory("partial");
  target.failWritesFor(["head.webp"]);
  const plan = await io.planProjectWrite(null, {
    documentText: V2_DOCUMENT,
    textures: { head: "parts/head.webp", body: "parts/body.png" },
    readTexture: async (_asset, path) => (path.endsWith(".png") ? PNG_BYTES : WEBP_BYTES),
  });
  const error = await io
    .writeProjectDirectory(target, plan, { confirm: async () => true })
    .catch((failure) => failure);
  assert.equal(error.code, "write_failed");
  assert.deepEqual(error.partial, ["parts/body.png"]);
  assert.deepEqual(target.writes.map((write) => write.path), ["partial/parts/body.png"]);
  assert.equal(
    target.writes.some((write) => write.path.endsWith("animator.ron")),
    false,
    "the document must not be written after a texture failure",
  );
});

test("progress is reported in plan order", async () => {
  const target = mockDirectory("progress");
  const plan = await io.planProjectWrite(null, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png" },
    readTexture: async () => PNG_BYTES,
  });
  const seen = [];
  await io.writeProjectDirectory(target, plan, {
    onProgress: (path, index, total) => seen.push([path, index, total]),
  });
  assert.deepEqual(seen, [
    ["parts/body.png", 0, 2],
    ["animator.ron", 1, 2],
  ]);
});

test("ZIP export round-trips payload bytes exactly", async () => {
  const root = openedProject();
  const source = await io.openProjectDirectory(root);
  const plan = await io.planProjectWrite(source, {
    documentText: V2_DOCUMENT,
    textures: { body: "parts/body.png", head: "parts/head.webp" },
    readTexture: async (asset) =>
      asset === "head" ? new Uint8Array([...WEBP_BYTES, 0x01]) : null,
  });
  for (const compression of ["deflate", "store"]) {
    const blob = io.buildProjectZip(plan, { compression });
    assert.equal(blob.type, "application/zip");
    const reopened = await io.openProjectZip(blob);
    assert.deepEqual(await reopened.readDocument(), bytesOf(V2_DOCUMENT));
    const textures = reopened.bindTextures({ body: "parts/body.png", head: "parts/head.webp" });
    assert.deepEqual(
      new Uint8Array(await (await textures.blob("body")).arrayBuffer()),
      PNG_BYTES,
    );
    assert.deepEqual(
      new Uint8Array(await (await textures.blob("head")).arrayBuffer()),
      new Uint8Array([...WEBP_BYTES, 0x01]),
      "replaced art must survive the archive",
    );
  }
});

test("exports are byte-identical and free of timestamps by default", async () => {
  const plan = await io.planProjectWrite(null, {
    documentText: V1_DOCUMENT,
    textures: { body: "parts/body.png" },
    readTexture: async () => PNG_BYTES,
  });
  const first = new Uint8Array(await io.buildProjectZip(plan).arrayBuffer());
  const second = new Uint8Array(await io.buildProjectZip(plan).arrayBuffer());
  assert.deepEqual(first, second);
});

test("rejects archives that declare an unsupported method or encryption", async () => {
  const bzip2 = craftZip([
    { name: "animator.ron", payload: bytesOf(V1_DOCUMENT), method: 12 },
  ]);
  await rejectWith(io.openProjectZip(new Blob([bzip2])), "zip_unsupported", /method 12/);

  const encrypted = craftZip([
    { name: "animator.ron", payload: bytesOf(V1_DOCUMENT), flags: 0x0001 },
  ]);
  await rejectWith(io.openProjectZip(new Blob([encrypted])), "zip_unsupported", /encrypted/);
});

test("rejects ZIP64 and multi-volume markers", async () => {
  const zip64 = craftZip([{ name: "animator.ron", payload: bytesOf(V1_DOCUMENT) }], {
    eocdEntryCount: 0xffff,
  });
  await rejectWith(io.openProjectZip(new Blob([zip64])), "zip_unsupported", /ZIP64/);

  const zipped64 = craftZip([
    { name: "animator.ron", payload: bytesOf(V1_DOCUMENT), version: 45 },
  ]);
  await rejectWith(io.openProjectZip(new Blob([zipped64])), "zip_unsupported", /ZIP64/);
});

test("rejects archive entry names that escape or are not portable", async () => {
  for (const name of ["../evil.png", "/etc/passwd.png", "parts\\body.png", "a/./b.png", "a//b.png"]) {
    const archive = craftZip([
      { name: "animator.ron", payload: bytesOf(V1_DOCUMENT) },
      { name, payload: PNG_BYTES },
    ]);
    await rejectWith(io.openProjectZip(new Blob([archive])), "path_invalid");
  }
});

test("rejects duplicate and case-colliding archive entries", async () => {
  const duplicate = craftZip([
    { name: "animator.ron", payload: bytesOf(V1_DOCUMENT) },
    { name: "parts/body.png", payload: PNG_BYTES },
    { name: "parts/body.png", payload: PNG_BYTES },
  ]);
  await rejectWith(io.openProjectZip(new Blob([duplicate])), "path_duplicate");

  const collision = craftZip([
    { name: "animator.ron", payload: bytesOf(V1_DOCUMENT) },
    { name: "parts/Body.png", payload: PNG_BYTES },
    { name: "parts/body.png", payload: PNG_BYTES },
  ]);
  await rejectWith(io.openProjectZip(new Blob([collision])), "path_case_collision");
});

test("rejects truncated, corrupt and oversized archives before inflating", async () => {
  const good = zip.buildZip([
    { path: "animator.ron", bytes: bytesOf(V1_DOCUMENT) },
    { path: "parts/body.png", bytes: PNG_BYTES },
  ]);
  await rejectWith(io.openProjectZip(new Blob([good.subarray(0, 40)])), "zip_corrupt");
  await rejectWith(io.openProjectZip(new Blob([new Uint8Array([1, 2, 3, 4])])), "zip_corrupt");

  const noEocd = good.slice();
  noEocd[noEocd.length - 22] = 0;
  await rejectWith(io.openProjectZip(new Blob([noEocd])), "zip_corrupt", /end-of-central-directory/);

  // A declared size far above any legitimate payload is refused from the index,
  // before a single byte is inflated.
  const lying = craftZip([
    { name: "animator.ron", payload: bytesOf(V1_DOCUMENT), usize: 0x7fffff00, csize: 4 },
  ]);
  await rejectWith(
    io.openProjectZip(new Blob([lying]), {
      limits: { maxDocumentBytes: 1024, maxTextureBytes: 1024 },
    }),
    "limit_exceeded",
  );
});

test("rejects a declared central directory outside the archive", async () => {
  const archive = craftZip([{ name: "animator.ron", payload: bytesOf(V1_DOCUMENT) }], {
    eocdCentralOffset: 10_000,
  });
  await rejectWith(io.openProjectZip(new Blob([archive])), "zip_corrupt");
});

test("bounds the number of archive entries", async () => {
  const entries = [{ name: "animator.ron", payload: bytesOf(V1_DOCUMENT) }];
  for (let index = 0; index < 10; index += 1)
    entries.push({ name: `parts/${index}.png`, payload: PNG_BYTES });
  const archive = zip.buildZip(
    entries.map((entry) => ({ path: entry.name, bytes: entry.payload })),
  );
  await rejectWith(
    io.openProjectZip(new Blob([archive]), { limits: { maxEntries: 4 } }),
    "limit_exceeded",
  );
});

test("an inflated payload larger than declared is rejected, not silently truncated", async () => {
  // A real ZIP whose stored sizes lie about the decompressed length.
  const declared = bytesOf("short");
  const deflated = zip.buildZip([{ path: "x.bin", bytes: new Uint8Array(4096).fill(3) }]);
  const entry = zip.readZipIndex(deflated, io.DEFAULT_LIMITS).entries[0];
  const payload = deflated.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
  const archive = craftZip([
    {
      name: "animator.ron",
      payload,
      method: 8,
      csize: payload.length,
      usize: declared.length,
      crc: crc32Of(declared),
    },
  ]);
  const source = await io.openProjectZip(new Blob([archive]));
  await rejectWith(source.readDocument(), "zip_corrupt", /declared size/);
});

test("stored entries must have matching compressed and uncompressed sizes", async () => {
  const archive = craftZip([
    { name: "animator.ron", payload: bytesOf(V1_DOCUMENT), usize: 5 },
  ]);
  const source = await io.openProjectZip(new Blob([archive]));
  await rejectWith(source.readDocument(), "zip_corrupt");
});

test("a ZIP that inflates beyond the total bound is refused", async () => {
  const archive = zip.buildZip([
    { path: "animator.ron", bytes: bytesOf(V1_DOCUMENT) },
    { path: "art/big.bin", bytes: new Uint8Array(4096) },
  ]);
  await rejectWith(
    io.openProjectZip(new Blob([archive]), { limits: { maxTotalBytes: 1024 } }),
    "limit_exceeded",
  );
});

test("an interrupted document write reports every texture and keeps the previous project", async () => {
  const root = openedProject();
  const source = await io.openProjectDirectory(root);
  const previous = await source.readDocumentText();
  const plan = await io.planProjectWrite(source, {
    documentText: V1_DOCUMENT,
    textures: { body: "parts/body.png", head: "parts/head.webp" },
  });
  root.failWritesFor(["animator.ron"]);
  const error = await io
    .writeProjectDirectory(root, plan, { confirm: async () => true })
    .catch((failure) => failure);
  assert.equal(error.code, "write_failed");
  assert.equal(error.path, "animator.ron");
  assert.deepEqual(error.partial, ["parts/body.png", "parts/head.webp"]);
  assert.equal(
    root.writes.some((write) => write.path.endsWith("animator.ron")),
    false,
    "a document that failed to close must not be recorded as written",
  );
  const reopened = await io.openProjectDirectory(root);
  assert.equal(await reopened.readDocumentText(), previous);
});

test("a document write cut off partway is refused when the project is reopened", async () => {
  const root = openedProject();
  const plan = await io.planProjectWrite(null, { documentText: V2_DOCUMENT });
  const confirm = async () => true;

  // A stream truncates the file when it opens, so a process killed before the
  // first chunk lands leaves an empty document rather than the older one.
  root.interruptWritesFor(["animator.ron"], 0);
  await rejectWith(
    io.writeProjectDirectory(root, plan, { confirm }),
    "write_failed",
    /animator\.ron/,
  );
  const emptied = await io.openProjectDirectory(root);
  await rejectWith(emptied.readDocument(), "document_empty");

  // Killed inside a multi-byte character: the prefix is on disk, but it must
  // never decode as a whole project.
  const text = V2_DOCUMENT.replace('name: "v2 project"', 'name: "v2 caf\u00e9"');
  const cut = bytesOf(text).indexOf(0xc3) + 1;
  assert.ok(cut > 0, "the fixture must contain the two-byte character");
  const utfPlan = await io.planProjectWrite(null, { documentText: text });
  root.interruptWritesFor(["animator.ron"], cut);
  await rejectWith(
    io.writeProjectDirectory(root, utfPlan, { confirm }),
    "write_failed",
  );
  const partial = await io.openProjectDirectory(root);
  await rejectWith(partial.readDocumentText(), "document_invalid_utf8");
});
test("isPortableIoError recognises this module's failures only", () => {
  assert.equal(io.isPortableIoError(new io.PortableIoError("read_failed", "x")), true);
  assert.equal(io.isPortableIoError(new Error("x")), false);
});
