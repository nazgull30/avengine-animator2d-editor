// Regression checks for the versioned static web packer.
//
//   node --test scripts/pack-web.test.mjs
//
// The suite needs no build and no network: it assembles a fixture checkout with
// a stand-in Pages bundle, the real notices file and the licensed example terms,
// so it runs before `animator/editor/dist` exists and never touches the shared
// build output. Everything it writes stays under $TMPDIR and is removed again.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { readZip } from "./portable-zip.mjs";
import {
  WEB_FOLDER,
  WEB_MANIFEST,
  assertNestedEntry,
  buildStaticWebArchive,
  collectStaticWeb,
} from "./web-layout.mjs";
import { main as packMain } from "./pack-web.mjs";

const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const VERSION = "1.2.3";

async function tempDir(prefix) {
  return mkdtemp(path.join(TMP_ROOT, prefix));
}

async function writeAt(root, relativePath, data) {
  const absPath = path.join(root, relativePath);
  await mkdir(path.dirname(absPath), { recursive: true });
  await writeFile(absPath, data);
}

/** Glue, module and package marker every lazy GPU package carries. */
const GPU_JS = "export default async () => {};\n";
const GPU_WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const GPU_MARKER = '{ "type": "module" }\n';

/** The manifest a Pages build emits beside one served package. */
function gpuManifest(jsData = GPU_JS, wasmData = GPU_WASM) {
  const files = [
    { name: "avengine_animator_wasm_render.js", bytes: Buffer.byteLength(jsData), sha256: sha256Bytes(jsData) },
    { name: "avengine_animator_wasm_render_bg.wasm", bytes: wasmData.length, sha256: sha256Bytes(wasmData) },
    { name: "package.json", bytes: Buffer.byteLength(GPU_MARKER), sha256: sha256Bytes(GPU_MARKER) },
  ];
  return `${JSON.stringify(
    { format: 1, entry: "avengine_animator_wasm_render.js", wasm: "avengine_animator_wasm_render_bg.wasm", files },
    null,
    2,
  )}\n`;
}

/**
 * One prebuilt crate package and the bundle copy a Pages build emits from it.
 *
 * Both sides carry the same bytes because the fixture stands for a release that
 * built the renderer from this checkout before packing: the packer compares the
 * two and refuses a bundle that ships anything else.
 */
async function writeGpuPackage(root, served, sourceRel) {
  const write = (relativePath, data) => writeAt(root, relativePath, data);
  for (const [name, data] of [
    ["avengine_animator_wasm_render.js", GPU_JS],
    ["avengine_animator_wasm_render_bg.wasm", GPU_WASM],
    ["package.json", GPU_MARKER],
  ]) {
    await write(`${sourceRel}/${name}`, data);
    await write(`animator/editor/dist/${served}/${name}`, data);
  }
  await write(`animator/editor/dist/${served}/manifest.json`, gpuManifest());
}

function sha256Bytes(data) {
  return createHash("sha256").update(data).digest("hex");
}

async function makeFixture(prefix = "web-fixture-") {
  const root = await tempDir(prefix);
  const write = (relativePath, data) => writeAt(root, relativePath, data);
  await write("package.json", `${JSON.stringify({ name: "fixture", version: VERSION }, null, 2)}\n`);
  await write(
    "animator/editor/package.json",
    `${JSON.stringify({ name: "fixture-editor", version: VERSION }, null, 2)}\n`,
  );
  await write(
    "animator/editor/dist/index.html",
    '<!doctype html><html><head><script type="module" crossorigin src="./assets/index-abc.js"></script>' +
      '<link rel="stylesheet" href="./assets/index-abc.css"></head><body><div id="root"></div></body></html>\n',
  );
  await write("animator/editor/dist/assets/index-abc.js", "console.log('bundle');\n");
  await write("animator/editor/dist/assets/index-abc.css", "body { margin: 0 }\n");
  await write("animator/editor/dist/assets/avengine_animator_wasm_bg-fixture.wasm", Buffer.from([0x00, 0x61, 0x73, 0x6d]));
  await write("animator/editor/dist/help/orbit.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await write("animator/editor/dist/.nojekyll", "");
  // The declared page icon is the one root file beside the bundle entry.
  await write("animator/editor/dist/favicon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>\n");
  await write("THIRD_PARTY_NOTICES.md", "# Third-party notices\n\nFixture notices.\n");
  await write("examples/orbit/animator.ron", "(fixture)\n");
  // Exact bytes: the upstream terms use CRLF and must never be rewritten.
  await write("examples/vine/animator.ron", "(fixture)\n");
  await write("examples/vine/license.txt", "Copyright (c) 2016, Example LLC\r\n\r\nMay not be used for commercial use.\r\n");
  await write("examples/tank/animator.ron", "(fixture)\n");
  await write("examples/tank/license.txt", "Copyright (c) 2016, Example LLC\r\n\r\nMay not be used for commercial use.\r\n");
  // The release ships its own renderer: both lazy GPU packages are built from
  // this checkout and emitted beside the Pages bundle.
  await writeGpuPackage(root, "webgpu", "animator/crates/wasm-render/pkg");
  await writeGpuPackage(root, "webgl2", "animator/crates/wasm-render/pkg-webgl");
  return root;
}

function paths(files) {
  return files.map((file) => file.path);
}

test("collects the built bundle, the notices and every licensed pack", async () => {
  const root = await makeFixture();
  try {
    const { files, version } = await collectStaticWeb({ root });
    assert.equal(version, VERSION);
    const shipped = paths(files);
    for (const expected of [
      "index.html",
      "favicon.svg",
      ".nojekyll",
      "assets/index-abc.js",
      "assets/index-abc.css",
      "assets/avengine_animator_wasm_bg-fixture.wasm",
      "help/orbit.png",
      "THIRD_PARTY_NOTICES.md",
      "README.md",
      "examples/tank/license.txt",
      "examples/vine/license.txt",
    ]) {
      assert.ok(shipped.includes(expected), `missing ${expected}`);
    }
    assert.ok(!shipped.some((name) => name.startsWith("examples/orbit/")), "an unlicensed pack leaked");
    assert.deepEqual(
      shipped.filter((name) => name.endsWith("license.txt")),
      ["examples/tank/license.txt", "examples/vine/license.txt"],
    );
    const licence = files.find((file) => file.path === "examples/vine/license.txt");
    assert.ok(
      licence.data.equals(await readFile(path.join(root, "examples/vine/license.txt"))),
      "the pack licence bytes were rewritten",
    );
    assert.ok(licence.data.includes(0x0d), "the pack licence lost its CRLF line endings");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ships the lazy GPU packages and refuses anything else beside them", async () => {
  const root = await makeFixture();
  try {
    const gpu = [
      "avengine_animator_wasm_render.js",
      "avengine_animator_wasm_render_bg.wasm",
      "package.json",
      "manifest.json",
    ];
    // The WebGPU host and the WebGL2 fallback ship from one allowlisted shape,
    // each in its own directory beside the bundle.
    const { files } = await collectStaticWeb({ root });
    const shipped = paths(files);
    for (const served of ["webgpu", "webgl2"]) {
      for (const name of gpu) {
        assert.ok(shipped.includes(`${served}/${name}`), `missing ${served}/${name}`);
      }
      assert.ok(
        shipped.some((name) => name.endsWith(`${served}/manifest.json`)),
        `the ${served} package manifest ships beside its module`
      );
    }
    assert.ok(
      !shipped.some((name) => name.endsWith(".d.ts")),
      "package typings never ship",
    );

    // A file the studio would not fetch is refused instead of shipped.
    await writeAt(root, "animator/editor/dist/webgl2/notes.md", "extra\n");
    await assert.rejects(
      () => collectStaticWeb({ root }),
      /webgl2\/ ships only its manifest, glue, wasm module and package marker/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses a bundle whose renderer packages were not refreshed", async () => {
  const cases = [
    {
      what: "the bundle has no fallback package",
      breakIt: (root) =>
        rm(path.join(root, "animator/editor/dist/webgl2"), { recursive: true, force: true }),
      message: /static web bundle has no webgl2\//,
    },
    {
      what: "the checkout never built the fallback",
      breakIt: (root) =>
        rm(path.join(root, "animator/crates/wasm-render/pkg-webgl"), { recursive: true, force: true }),
      message: /build-webgl\.sh/,
    },
    {
      what: "the module changed after its manifest was written",
      breakIt: (root) =>
        writeAt(
          root,
          "animator/editor/dist/webgpu/avengine_animator_wasm_render_bg.wasm",
          Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x02]),
        ),
      message: /changed after its manifest was written/,
    },
    {
      what: "the bundle carries a renderer this checkout did not build",
      breakIt: async (root) => {
        const stale = "export default 1;\n";
        await writeAt(root, "animator/editor/dist/webgpu/avengine_animator_wasm_render.js", stale);
        await writeAt(root, "animator/editor/dist/webgpu/manifest.json", gpuManifest(stale));
      },
      message: /not the package animator\/crates\/wasm-render\/pkg built/,
    },
  ];
  for (const { what, breakIt, message } of cases) {
    const root = await makeFixture();
    try {
      await breakIt(root);
      await assert.rejects(() => collectStaticWeb({ root }), message, what);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("refuses a bundle that is not the Pages build", async () => {
  const root = await makeFixture();
  try {
    await rm(path.join(root, "animator/editor/dist/.nojekyll"));
    await assert.rejects(() => collectStaticWeb({ root }), /build:pages/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses a root-absolute entry point", async () => {
  const root = await makeFixture();
  try {
    await writeAt(
      root,
      "animator/editor/dist/index.html",
      '<!doctype html><script type="module" src="/assets/index-abc.js"></script>\n',
    );
    await assert.rejects(() => collectStaticWeb({ root }), /root-absolute/);
    assert.throws(() => assertNestedEntry('<script src="/assets/x.js"></script>'), /root-absolute/);
    assertNestedEntry('<script src="./assets/x.js"></script>');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("excludes source files and source maps from the built tree", async () => {
  for (const [name, message] of [
    ["animator/editor/dist/src/main.tsx", /source and development files/],
    ["animator/editor/dist/assets/index-abc.js.map", /source and development files/],
    ["animator/editor/dist/.env", /denied file name/],
  ]) {
    const root = await makeFixture();
    try {
      await writeAt(root, name, "contents\n");
      await assert.rejects(() => collectStaticWeb({ root }), message);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("a new licensed pack enters the catalog without a code change", async () => {
  const root = await makeFixture();
  try {
    await writeAt(root, "examples/sprout/animator.ron", "(fixture)\n");
    await writeAt(root, "examples/sprout/license.txt", "Copyright (c) 2024, Example LLC\r\n");
    const { files } = await collectStaticWeb({ root });
    assert.ok(paths(files).includes("examples/sprout/license.txt"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("repacking unchanged input is byte-identical", async () => {
  const root = await makeFixture();
  try {
    const first = await buildStaticWebArchive({ root, level: 9 });
    const second = await buildStaticWebArchive({ root, level: 9 });
    assert.ok(first.buffer.equals(second.buffer), "the archive bytes changed between runs");
    const entries = readZip(first.buffer);
    assert.ok(entries.every((entry) => entry.name.startsWith(`${WEB_FOLDER}/`)));
    const manifest = JSON.parse(
      entries.find((entry) => entry.name === `${WEB_FOLDER}/${WEB_MANIFEST}`).data.toString("utf8"),
    );
    assert.equal(manifest.version, VERSION);
    assert.equal(manifest.tag, `v${VERSION}`);
    assert.equal(manifest.serving.base, "relative");
    assert.deepEqual(manifest.files.map((file) => file.path), paths(first.files).filter((name) => name !== WEB_MANIFEST));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the CLI writes the default versioned name and refuses a mismatched one", async () => {
  const root = await makeFixture();
  const output = [];
  const deps = { stdout: { write: (chunk) => output.push(chunk) }, stderr: { write: (chunk) => output.push(chunk) } };
  try {
    assert.equal(await packMain(["--root", root], deps), 0);
    const zipPath = path.join(root, "runs/release", `avengine-animator-web-v${VERSION}.zip`);
    const archive = readZip(await readFile(zipPath));
    assert.ok(archive.some((entry) => entry.name === `${WEB_FOLDER}/index.html`));
    assert.match(output.join(""), new RegExp(`v${VERSION.replaceAll(".", "\\.")}`));

    const wrong = path.join(root, "runs/release/avengine-animator-web-v9.9.9.zip");
    const before = output.length;
    assert.equal(await packMain(["--root", root, wrong], deps), 1);
    assert.match(output.slice(before).join(""), /must be avengine-animator-web-v1\.2\.3\.zip/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
