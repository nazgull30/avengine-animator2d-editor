// Project image retention and texture planning.
//
// Pure Node: the TypeScript modules are transpiled into a temporary directory
// outside the checkout and `createImageBitmap` by a synthetic async decode.
// `createImageBitmap` by a synthetic async decode. Every payload here is
// synthetic magic-byte-plus-marker data; no image is opened and no browser is
// started, so the test makes no visual claim.

import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// A valid PNG header: signature, IHDR length, type, 8x4 dimensions, then a
// four-byte payload marker that keeps the two fixtures byte-distinct.
const PNG_A = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
  0x44, 0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x04, 0x61, 0x61, 0x61, 0x61,
]);
const PNG_B = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
  0x44, 0x52, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x04, 0x62, 0x62, 0x62, 0x62,
]);
// A valid WebP lossless header: RIFF/WEBP, a 5-byte VP8L chunk, the 0x2f
// signature and an 8x4 packed dimension word, padded past the 30-byte minimum.
const WEBP_A = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
  0x38, 0x4c, 0x05, 0x00, 0x00, 0x00, 0x2f, 0x07, 0xc0, 0x00, 0x00, 0x63, 0x63, 0x63,
  0x63, 0x00,
]);
const NOT_IMAGE = new Uint8Array(16).map((_, index) => 0x41 + (index % 3));


function transpile(source, fileName) {
  const output = ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  }).outputText;
  return output.replace(/from "\.\/([a-zA-Z]+)"/g, 'from "./$1.mjs"');
}

const outDir = await mkdtemp(join(tmpdir(), "project-images-"));
await mkdir(outDir, { recursive: true });
for (const name of ["decodedImage", "imageAssets", "projectImages", "imageHeader"]) {
  const source = await readFile(join(editorRoot, "src", `${name}.ts`), "utf8");
  await writeFile(
    join(outDir, `${name}.mjs`),
    transpile(source, `${name}.ts`),
    "utf8",
  );
}
const { ImageAssets } = await import(
  pathToFileURL(join(outDir, "imageAssets.mjs")).href
);
const images = await import(pathToFileURL(join(outDir, "projectImages.mjs")).href);
const headers = await import(pathToFileURL(join(outDir, "imageHeader.mjs")).href);

// Synthetic decode: no pixels exist, the bitmap only records its source bytes.
let decode = async (file) => ({
  width: 8,
  height: 4,
  file,
  closed: false,
  close() {
    this.closed = true;
  },
});
const bitmaps = [];
globalThis.createImageBitmap = async (file, options) => {
  const bitmap = await decode(file, options);
  bitmaps.push(bitmap);
  return bitmap;
};

// Minimal OffscreenCanvas for the straight-alpha raster path: synthetic texels
// only, so this test opens no image and makes no colour claim.
globalThis.OffscreenCanvas = class {
  constructor(width, height) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    const canvas = this;
    return {
      drawImage(bitmap) {
        canvas.source = bitmap;
      },
      getImageData(x, y, width, height) {
        const data = new Uint8ClampedArray(width * height * 4);
        data.fill(9);
        return { data };
      },
    };
  }
};

const failures = [];
async function test(name, run) {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`FAIL ${name}\n     ${error?.stack ?? error}`);
  }
}

const fileOf = (bytes, name = "image.png") =>
  new File([bytes], name, { type: "image/png" });
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
const sameBytes = (actual, expected) =>
  assert.deepEqual([...actual], [...expected]);

// ---------------------------------------------------------------------------
// imageAssets: exact bytes, replacement, clear, disposal, generation

await test("imageAssets keeps the exact File bytes of a successful load", async () => {
  const registry = new ImageAssets();
  const file = fileOf(PNG_A, "body.png");
  assert.equal(await registry.load("body", file), true);
  assert.equal(registry.file("body"), file);
  sameBytes(await bytesOf(registry.file("body")), PNG_A);
  assert.equal(registry.generation, 1);
  assert.equal(registry.revision("body"), 1);
  assert.deepEqual(registry.ids(), ["body"]);
  assert.equal(registry.blob("body"), file);
  registry.dispose();
});

await test("replacement swaps bytes and releases the previous texture", async () => {
  const registry = new ImageAssets();
  const first = fileOf(PNG_A, "body.png");
  const second = fileOf(WEBP_A, "body.webp");
  await registry.load("body", first);
  const before = bitmaps.at(-1);
  await registry.load("body", second);
  assert.equal(before.closed, true);
  assert.equal(registry.file("body"), second);
  sameBytes(await bytesOf(registry.file("body")), WEBP_A);
  assert.equal(registry.generation, 2);
  assert.equal(registry.revision("body"), 2);
  registry.dispose();
});

await test("clear drops the entry, its bytes and invalidates a pending load", async () => {
  const registry = new ImageAssets();
  await registry.load("body", fileOf(PNG_A));
  const bitmap = bitmaps.at(-1);
  assert.equal(registry.clear("body"), true);
  assert.equal(registry.file("body"), undefined);
  assert.equal(registry.revision("body"), 0);
  assert.equal(bitmap.closed, true);
  assert.equal(registry.clear("body"), false);
  assert.equal(registry.generation, 2);
  registry.dispose();
});

await test("a superseded load publishes nothing and reports false", async () => {
  const registry = new ImageAssets();
  let releaseFirst;
  const gate = new Promise((resolveGate) => {
    releaseFirst = resolveGate;
  });
  decode = async (file) => {
    if (file.name === "slow.png") await gate;
    return { width: 1, height: 1, file, closed: false, close() { this.closed = true; } };
  };
  const slow = registry.load("body", fileOf(PNG_A, "slow.png"));
  const fast = registry.load("body", fileOf(WEBP_A, "slow.png"));
  releaseFirst();
  assert.equal(await slow, false);
  assert.equal(await fast, true);
  sameBytes(await bytesOf(registry.file("body")), WEBP_A);
  assert.equal(registry.generation, 1);
  registry.dispose();
  decode = async (file) => ({
    width: 8, height: 4, file, closed: false,
    close() { this.closed = true; },
  });
});

await test("invalid bytes and invalid ids are rejected without publishing", async () => {
  const registry = new ImageAssets();
  await assert.rejects(registry.load("body", fileOf(NOT_IMAGE)), /invalid PNG\/WebP/);
  assert.equal(registry.file("body"), undefined);
  assert.match(String(registry.view("body")), /invalid PNG\/WebP/);
  assert.equal(registry.generation, 1);
  await assert.rejects(registry.load("not a valid id", fileOf(PNG_A)), /invalid AssetId/);
  registry.dispose();
});

await test("dispose releases every entry and bumps the generation", async () => {
  const registry = new ImageAssets();
  await registry.load("one", fileOf(PNG_A));
  await registry.load("two", fileOf(WEBP_A));
  const held = bitmaps.slice(-2);
  registry.dispose();
  assert.equal(held.every((bitmap) => bitmap.closed), true);
  assert.equal(registry.generation, 3);
  assert.deepEqual(registry.ids(), []);
});

await test("one decode serves the GPU bytes and the neutral views", async () => {
  const registry = new ImageAssets();
  await registry.load("body", fileOf(PNG_A));
  const decoded = registry.decoded("body");
  assert.equal(decoded.width, 8);
  assert.equal(decoded.height, 4);
  assert.equal(decoded.alpha, "straight");
  assert.equal(decoded.bitmap, bitmaps.at(-1));
  const before = bitmaps.length;
  const first = await decoded.rgba8();
  const again = await decoded.rgba8();
  assert.equal(first, again);
  assert.equal(first.data.length, 8 * 4 * 4);
  assert.equal(bitmaps.length, before);
  const view = registry.view("body");
  assert.equal(view.bitmap, decoded.bitmap);
  assert.equal(registry.view("body"), view);
  const frame = registry.view("body", [2, 1, 3, 2]);
  assert.deepEqual(frame.region, { x: 2, y: 1, width: 3, height: 2 });
  assert.equal(registry.view("body", [2, 1, 3, 2]), frame);
  registry.dispose();
});

await test("replacement, clear and disposal release the decoded image once", async () => {
  const registry = new ImageAssets();
  await registry.load("body", fileOf(PNG_A));
  const first = registry.decoded("body");
  await registry.load("body", fileOf(WEBP_A));
  assert.equal(first.disposed, true);
  assert.equal(first.bitmap.closed, true);
  assert.equal(registry.decoded("body").bitmap, bitmaps.at(-1));
  const current = registry.decoded("body");
  registry.clear("body");
  assert.equal(current.disposed, true);
  assert.equal(registry.decoded("body"), undefined);
  registry.dispose();
  assert.equal(current.bitmap.closed, true);
});

await test("a superseded decode releases its image without publishing", async () => {
  const registry = new ImageAssets();
  let releaseFirst;
  const gate = new Promise((resolveGate) => {
    releaseFirst = resolveGate;
  });
  decode = async (file) => {
    if (file.name === "slow.png") await gate;
    return { width: 2, height: 1, file, closed: false, close() { this.closed = true; } };
  };
  const slow = registry.load("body", fileOf(PNG_A, "slow.png"));
  const fast = registry.load("body", fileOf(WEBP_A, "fast.png"));
  releaseFirst();
  assert.equal(await slow, false);
  assert.equal(await fast, true);
  const recent = bitmaps.slice(-2);
  const stale = recent.find((bitmap) => bitmap.file.name === "slow.png");
  const current = recent.find((bitmap) => bitmap.file.name === "fast.png");
  assert.equal(stale.closed, true);
  assert.equal(current.closed, false);
  assert.equal(registry.decoded("body").bitmap, current);
  registry.dispose();
  decode = async (file) => ({
    width: 8, height: 4, file, closed: false,
    close() { this.closed = true; },
  });
});

// ---------------------------------------------------------------------------
// Grammar

await test("texture path grammar rejects every unsafe form", () => {
  const bad = [
    "",
    "/etc/passwd.png",
    "~/.cache/body.png",
    "../body.png",
    "parts/../../body.png",
    "parts\\body.png",
    "C:/body.png",
    "parts/body.png?raw=1",
    "parts/body.png#frag",
    "parts/%2e%2e/body.png",
    "parts//body.png",
    "parts/./body.png",
    "parts/body.jpg",
    "parts/body",
    "a".repeat(600) + ".png",
    "parts/ padded.png",
    "parts/body\u0000.png",
    "parts/" + Array(40).fill("x").join("/") + ".png",
  ];
  for (const path of bad)
    assert.notEqual(images.texturePathProblem(path), null, `accepted ${JSON.stringify(path)}`);
  for (const path of ["body.png", "parts/body.webp", "a/b/c/d.png", "текстура.png"])
    assert.equal(images.texturePathProblem(path), null, `rejected ${path}`);
  assert.equal(
    images.texturePathProblem("textures", { texture: false }),
    null,
    "directory prefix without extension is valid",
  );
});

await test("asset ids follow the shared identifier grammar", () => {
  assert.equal(images.assetIdProblem("body"), null);
  assert.equal(images.assetIdProblem("Body_1.x:y"), null);
  assert.match(String(images.assetIdProblem("")), /non-empty/);
  assert.match(String(images.assetIdProblem("1body")), /not a valid identifier/);
  assert.match(String(images.assetIdProblem("a".repeat(200))), /exceeds/);
  assert.match(String(images.assetIdProblem("body/parts")), /not a valid identifier/);
});

await test("magic bytes decide PNG vs WebP without decoding", async () => {
  assert.equal(images.imageKindOf(PNG_A), "png");
  assert.equal(images.imageKindOf(WEBP_A), "webp");
  assert.equal(images.imageKindOf(NOT_IMAGE), null);
  assert.equal(images.imageKindOf(PNG_A.subarray(0, 4)), null);
  assert.equal(await images.fileImageKind(new Blob([WEBP_A])), "webp");
  assert.equal(images.textureSuffix("png"), ".png");
  assert.equal(images.textureSuffix("webp"), ".webp");
});

// ---------------------------------------------------------------------------
// Planning

function registryOf(entries) {
  const map = new Map(Object.entries(entries));
  return {
    ids: () => [...map.keys()],
    file: (asset) => map.get(asset),
  };
}

function sourceOf(files) {
  return {
    files: Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.length })),
    async readFile(path) {
      const bytes = files[path];
      if (!bytes) throw Error(`unexpected read ${path}`);
      return bytes;
    },
  };
}

await test("declared ids keep their path and exact replacement bytes", async () => {
  const replacement = fileOf(PNG_B, "body.png");
  const plan = await images.planProjectImages(
    registryOf({ body: replacement }),
    {
      textures: { body: "parts/body.png" },
      source: sourceOf({ "parts/body.png": PNG_A }),
    },
  );
  plan.assertComplete();
  assert.deepEqual(plan.textures, { body: "parts/body.png" });
  assert.deepEqual(plan.entries, [
    { asset: "body", path: "parts/body.png", kind: "png", origin: "declared", replaced: true },
  ]);
  assert.deepEqual(plan.reused, []);
  const bytes = await plan.readTexture("body", "parts/body.png");
  assert.equal(bytes, replacement);
  sameBytes(await bytesOf(bytes), PNG_B);
});

await test("reuse is detected only for byte-identical source files", async () => {
  const plan = await images.planProjectImages(
    registryOf({ body: fileOf(PNG_A) }),
    { textures: { body: "parts/body.png" }, source: sourceOf({ "parts/body.png": PNG_A }) },
  );
  plan.assertComplete();
  assert.deepEqual(plan.reused, ["parts/body.png"]);
  assert.equal(plan.entries[0].replaced, false);
  const webpPlan = await images.planProjectImages(
    registryOf({ body: fileOf(WEBP_A) }),
    { textures: { body: "parts/body.webp" }, source: sourceOf({ "parts/body.webp": PNG_A }) },
  );
  assert.deepEqual(webpPlan.reused, []);
  assert.equal(webpPlan.entries[0].replaced, true);
});

await test("a declared binding with no local bytes falls back to the source", async () => {
  const withSource = await images.planProjectImages(registryOf({}), {
    textures: { body: "parts/body.png" },
    source: sourceOf({ "parts/body.png": PNG_A }),
  });
  assert.equal(await withSource.readTexture("body", "parts/body.png"), null);
  assert.deepEqual(withSource.textures, { body: "parts/body.png" });
  assert.equal(withSource.issues.length, 1);
  assert.equal(withSource.issues[0].code, "texture_missing");
  assert.equal(withSource.issues[0].blocking, false);
  withSource.assertComplete();

  const withoutSource = await images.planProjectImages(registryOf({}), {
    textures: { body: "parts/body.png" },
  });
  assert.equal(withoutSource.issues[0].blocking, true);
  assert.throws(() => withoutSource.assertComplete(), images.ProjectImagesError);
});

await test("new bindings get deterministic type-correct generated paths", async () => {
  const webp = fileOf(WEBP_A, "eyes.webp");
  const png = fileOf(PNG_A, "Body.png");
  const first = await images.planProjectImages(registryOf({ Zed: webp, alpha: png }));
  const second = await images.planProjectImages(registryOf({ alpha: png, Zed: webp }));
  assert.deepEqual(first.textures, {
    Zed: "textures/zed.webp",
    alpha: "textures/alpha.png",
  });
  assert.deepEqual(second.textures, first.textures);
  assert.equal(first.entries.every((entry) => entry.origin === "generated"), true);
  assert.deepEqual(
    first.entries.map((entry) => entry.kind),
    ["webp", "png"],
  );
  const bytes = await first.readTexture("Zed", "textures/zed.webp");
  sameBytes(await bytesOf(bytes), WEBP_A);
  first.assertComplete();
});

await test("generated paths never collide with declared or sibling paths", async () => {
  const plan = await images.planProjectImages(
    registryOf({ body: fileOf(PNG_A), Body: fileOf(PNG_B), declared: fileOf(PNG_A) }),
    { textures: { declared: "textures/body.png" } },
  );
  const paths = Object.values(plan.textures);
  assert.deepEqual(paths, [
    "textures/body-2.png",
    "textures/body-3.png",
    "textures/body.png",
  ]);
  assert.equal(new Set(paths.map((path) => path.toLowerCase())).size, 3);
  plan.assertComplete();
});

await test("a shared declared path is blocking and never silently collapsed", async () => {
  const plan = await images.planProjectImages(
    registryOf({ left: fileOf(PNG_A), right: fileOf(PNG_B) }),
    { textures: { left: "parts/shared.png", right: "parts/shared.png" } },
  );
  assert.deepEqual(plan.textures, {
    left: "parts/shared.png",
    right: "parts/shared.png",
  });
  assert.deepEqual(plan.aliases.get("parts/shared.png"), ["left", "right"]);
  assert.equal(plan.issues[0].code, "path_duplicate");
  assert.equal(plan.issues[0].blocking, true);
  assert.throws(() => plan.assertComplete(), (error) => {
    assert.equal(error instanceof images.ProjectImagesError, true);
    assert.equal(error.issues.length, 1);
    return true;
  });
});

await test("a case-only path collision is reported separately", async () => {
  const plan = await images.planProjectImages(
    registryOf({ upper: fileOf(PNG_A), lower: fileOf(PNG_B) }),
    { textures: { upper: "parts/Body.png", lower: "parts/body.png" } },
  );
  assert.equal(plan.issues[0].code, "path_case_collision");
  assert.equal(plan.issues[0].blocking, true);
});

await test("an unsafe declared path is rejected, not normalised", async () => {
  const plan = await images.planProjectImages(registryOf({}), {
    textures: { body: "../escape/body.png" },
  });
  assert.equal(plan.issues.length, 1);
  assert.equal(plan.issues[0].code, "path_invalid");
  assert.equal(plan.issues[0].blocking, true);
  assert.deepEqual(plan.textures, {});
  assert.throws(() => plan.assertComplete(), images.ProjectImagesError);
});

await test("suffix and bytes disagreement is blocking and never re-encoded", async () => {
  const plan = await images.planProjectImages(
    registryOf({ body: fileOf(WEBP_A, "body.png") }),
    { textures: { body: "parts/body.png" } },
  );
  assert.equal(plan.issues[0].code, "extension_mismatch");
  assert.equal(plan.issues[0].blocking, true);
  assert.equal(plan.entries[0].path, "parts/body.png");
  assert.equal(plan.entries[0].kind, "webp");
  assert.throws(() => plan.assertComplete(), images.ProjectImagesError);
});

await test("non-image registry bytes are blocking", async () => {
  const plan = await images.planProjectImages(registryOf({ body: fileOf(NOT_IMAGE) }), {
    textures: { body: "parts/body.png" },
  });
  assert.equal(plan.issues[0].code, "texture_invalid");
  assert.equal(plan.issues[0].blocking, true);
});

await test("an inconsistent registry entry without bytes is blocking", async () => {
  const registry = {
    ids: () => ["ghost"],
    file: () => undefined,
  };
  const plan = await images.planProjectImages(registry);
  assert.equal(plan.issues[0].code, "texture_missing");
  assert.equal(plan.issues[0].blocking, true);
  assert.deepEqual(plan.textures, {});
});

await test("an invalid generated directory is a programming error", async () => {
  await assert.rejects(
    images.planProjectImages(registryOf({}), { directory: "../out" }),
    (error) => {
      assert.equal(error instanceof images.ProjectImagesError, true);
      assert.equal(error.issues[0].code, "path_invalid");
      return true;
    },
  );
});

await test("a source read failure during reuse detection stays non-blocking", async () => {
  const plan = await images.planProjectImages(
    registryOf({ body: fileOf(PNG_A) }),
    {
      textures: { body: "parts/body.png" },
      source: {
        files: [{ path: "parts/body.png", size: PNG_A.length }],
        async readFile() {
          throw Error("read failed");
        },
      },
    },
  );
  assert.equal(plan.issues.length, 1);
  assert.equal(plan.issues[0].code, "read_failed");
  assert.equal(plan.issues[0].blocking, false);
  plan.assertComplete();
  sameBytes(await bytesOf(await plan.readTexture("body", "parts/body.png")), PNG_A);
});

await test("a decoder rejection is collected as an invalid image", async () => {
  const result = await images.loadProjectImages(
    {
      async load() {
        throw Error("body: invalid PNG/WebP");
      },
    },
    texturesOf({ body: "parts/body.png" }, { "parts/body.png": PNG_A }),
  );
  assert.deepEqual(result.invalid, ["body"]);
  assert.deepEqual(result.failed, []);
  assert.equal(result.issues[0].code, "texture_invalid");
});

await test("readTexture only answers for the planned asset and path", async () => {
  const plan = await images.planProjectImages(
    registryOf({ body: fileOf(PNG_A) }),
    { textures: { body: "parts/body.png" } },
  );
  assert.equal(await plan.readTexture("body", "parts/other.png"), null);
  assert.equal(await plan.readTexture("other", "parts/body.png"), null);
  assert.notEqual(await plan.readTexture("body", "parts/body.png"), null);
});

// ---------------------------------------------------------------------------
// Loading a candidate registry

function texturesOf(paths, files) {
  return {
    paths: new Map(Object.entries(paths)),
    async file(asset) {
      const path = paths[asset];
      const bytes = files[path];
      if (!bytes) {
        const error = Error(`texture "${path}" is missing`);
        error.code = "texture_missing";
        throw error;
      }
      return new File([bytes], path.split("/").pop());
    },
  };
}

await test("the candidate loader loads every declared id and reports gaps", async () => {
  const registry = new ImageAssets();
  const result = await images.loadProjectImages(
    registry,
    texturesOf(
      {
        body: "parts/body.png",
        eyes: "parts/body.png",
        gone: "parts/gone.webp",
        broken: "parts/broken.png",
      },
      { "parts/body.png": PNG_A, "parts/broken.png": NOT_IMAGE },
    ),
  );
  assert.deepEqual(result.loaded, ["body", "eyes"]);
  assert.deepEqual(result.missing, ["gone"]);
  assert.deepEqual(result.invalid, ["broken"]);
  assert.deepEqual([...result.aliases.get("parts/body.png")], ["body", "eyes"]);
  assert.deepEqual(
    result.issues.map((issue) => `${issue.code}:${issue.asset}`),
    ["texture_invalid:broken", "texture_missing:gone"],
  );
  sameBytes(await bytesOf(registry.file("body")), PNG_A);
  assert.equal(registry.file("gone"), undefined);
  registry.dispose();
});

await test("the listing preflight never reads an unlisted path", async () => {
  const reads = [];
  const textures = {
    paths: new Map([["body", "parts/body.png"]]),
    async file() {
      reads.push("body");
      return new File([PNG_A], "body.png");
    },
  };
  const registry = new ImageAssets();
  const result = await images.loadProjectImages(registry, textures, { files: [] });
  assert.deepEqual(result.missing, ["body"]);
  assert.deepEqual(reads, []);
  registry.dispose();
});

await test("a superseded load is reported as stale, not as loaded", async () => {
  const result = await images.loadProjectImages(
    { load: async () => false },
    texturesOf({ body: "parts/body.png" }, { "parts/body.png": PNG_A }),
  );
  assert.deepEqual(result.loaded, []);
  assert.deepEqual(result.stale, ["body"]);
  assert.equal(result.issues[0].code, "stale");
  assert.equal(result.issues[0].blocking, false);
});

await test("a throwing loader is collected without aborting later assets", async () => {
  const seen = [];
  const result = await images.loadProjectImages(
    {
      async load(asset) {
        seen.push(asset);
        if (asset === "aaa") throw Error("decode failed");
        return true;
      },
    },
    texturesOf(
      { aaa: "parts/a.png", zzz: "parts/z.png" },
      { "parts/a.png": PNG_A, "parts/z.png": PNG_A },
    ),
  );
  assert.deepEqual(seen, ["aaa", "zzz"]);
  assert.deepEqual(result.failed, ["aaa"]);
  assert.deepEqual(result.loaded, ["zzz"]);
  assert.equal(result.issues[0].detail, "decode failed");
});

await test("an undeclared path in the map is rejected before any read", async () => {
  const result = await images.loadProjectImages(
    { load: async () => true },
    texturesOf({ body: "/abs/body.png" }, { "/abs/body.png": PNG_A }),
  );
  assert.deepEqual(result.loaded, []);
  assert.equal(result.issues[0].code, "path_invalid");
});

await test("WebP headers accept tiny lossless files and reject malformed variants", async () => {
  const tiny = Buffer.from("UklGRhQAAABXRUJQVlA4TAgAAAAvAAAAEIiICA==", "base64");
  assert.equal(tiny.length, 28);
  assert.deepEqual(headers.imageHeaderDimensions(tiny), { width: 1, height: 1 });
  const version = new Uint8Array(tiny);
  version[24] |= 0x80;
  assert.throws(() => headers.imageHeaderDimensions(version), /Invalid image format or dimensions/);
  const badSync = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x16, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    10, 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, 8, 0, 6, 0,
  ]);
  assert.throws(() => headers.imageHeaderDimensions(badSync), /Invalid image format or dimensions/);
  const badVp8x = new Uint8Array(30);
  badVp8x.set([0x52, 0x49, 0x46, 0x46, 0x16, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
  new DataView(badVp8x.buffer).setUint32(16, 9, true);
  assert.throws(() => headers.imageHeaderDimensions(badVp8x), /Invalid image format or dimensions/);
  const oversized = new Uint8Array(25);
  oversized.set([0x52, 0x49, 0x46, 0x46, 0x11, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 5, 0, 0, 0, 0x2f]);
  new DataView(oversized.buffer).setUint32(21, 8192, true);
  assert.throws(() => headers.imageHeaderDimensions(oversized), /Invalid image format or dimensions/);
  assert.throws(() => headers.imageHeaderDimensions(tiny, "image/png"), /Invalid image format or dimensions/);
});

if (failures.length) {
  console.error(`\n${failures.length} failing test(s)`);
  process.exitCode = 1;
} else {
  console.log("\nPASS project image retention and texture planning");
}
