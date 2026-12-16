// Lightweight launcher tests: no Cargo build, no browser and no socket.
//
//   npm run animator:test
//   node --test animator/launcher/start.test.mjs
//
// Every build and server dependency is injected, so a failure here is always a
// launcher logic failure and never a slow or RAM-heavy machine build.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  EDITOR_INPUTS_STAMP,
  EXTERNAL_EDITOR_INPUTS,
  INPUTS,
  assertExternalTargetDir,
  defaultFsio,
  ensureBuilds,
  planBuilds,
  resolvePaths,
} from "./build.mjs";
import {
  USAGE,
  assertNodeVersion,
  browserCommand,
  main,
  parseArgs,
} from "./start.mjs";

/**
 * Files whose newest mtime answers a lookup. Keys are matched against the end
 * of the queried path, so tests stay independent of the real repository root.
 */
function fakeFsio(files = {}, { manifest = [], stamp = null } = {}) {
  const lookup = (target) => {
    for (const [suffix, value] of Object.entries(files)) {
      if (
        target === suffix ||
        target.endsWith(`/${suffix}`) ||
        suffix === target ||
        suffix.endsWith(`/${target}`)
      ) {
        return value;
      }
    }
    return null;
  };
  const recorded = { stamps: [] };
  return {
    recorded,
    manifest: async () => manifest,
    readStamp: async () => stamp,
    writeStamp: async (_target, inputs) => {
      recorded.stamps.push(inputs);
    },
    mtime: async (target) => lookup(target),
    newestMtime: async (_root, relPaths) => {
      let newest = null;
      for (const rel of relPaths) {
        const value = lookup(rel);
        if (value !== null && (newest === null || value > newest)) newest = value;
      }
      return newest;
    },
  };
}

const PATHS = resolvePaths({ root: "/repo", env: {} });

/** mtimes that describe a fully up-to-date tree. */
const FRESH_FILES = {
  "debug/avengine-animator-mcp": 900,
  "crates/wasm/pkg/avengine_animator_wasm_bg.wasm": 900,
  "editor/node_modules/.package-lock.json": 900,
  "editor/dist/index.html": 900,
};
for (const rel of [...INPUTS.mcp, ...INPUTS.wasm, ...INPUTS.editor]) FRESH_FILES[rel] = 100;

function captureStream() {
  const chunks = [];
  return {
    write: (chunk) => {
      chunks.push(String(chunk));
      return true;
    },
    text: () => chunks.join(""),
  };
}

test("default paths stay outside the worktree-local target", () => {
  assert.equal(PATHS.targetDir, "/repo/runs/animator/target");
  assert.equal(PATHS.slotsDir, "/repo/runs/build-slots");
  assert.equal(PATHS.mcpBin, "/repo/runs/animator/target/debug/avengine-animator-mcp");
  assert.equal(PATHS.editorDist, "/repo/animator/editor/dist");
  assert.doesNotThrow(() => assertExternalTargetDir(PATHS));
});

test("environment overrides win over the documented defaults", () => {
  const paths = resolvePaths({
    root: "/repo",
    env: {
      CARGO_TARGET_DIR: "/external/targets/x",
      AVENGINE_BUILD_SLOTS: "/external/slots",
      AVENGINE_ANIMATOR_MCP_BIN: "/bin/mcp",
      AVENGINE_ANIMATOR_DIST_DIR: "/dist",
    },
  });
  assert.equal(paths.targetDir, "/external/targets/x");
  assert.equal(paths.slotsDir, "/external/slots");
  assert.equal(paths.mcpBin, "/bin/mcp");
  assert.equal(paths.editorDist, "/dist");
});

test("a worktree-local cargo target is refused", () => {
  const paths = { ...PATHS, targetDir: path.join(PATHS.root, "target") };
  assert.throws(() => assertExternalTargetDir(paths), /assigned external target/);
  const animatorLocal = { ...PATHS, targetDir: path.join(PATHS.animatorDir, "target") };
  assert.throws(() => assertExternalTargetDir(animatorLocal), /assigned external target/);
});

test("missing artifacts plan all four steps in build order", async () => {
  const steps = await planBuilds({ paths: PATHS, fsio: fakeFsio({}) });
  assert.deepEqual(steps.map((step) => step.id), ["mcp", "wasm", "npm-ci", "editor"]);
  for (const step of steps) {
    assert.equal(step.reason, "missing");
    assert.equal(typeof step.timeoutMs, "number");
    assert.ok(step.timeoutMs > 0);
  }
});

test("fresh artifacts plan nothing", async () => {
  const steps = await planBuilds({ paths: PATHS, fsio: fakeFsio(FRESH_FILES) });
  assert.deepEqual(steps, []);
});

test("one stale input rebuilds only its own artifact", async () => {
  const files = { ...FRESH_FILES, "crates/mcp/src": 5000 };
  const steps = await planBuilds({ paths: PATHS, fsio: fakeFsio(files) });
  assert.deepEqual(steps.map((step) => step.id), ["mcp"]);
  assert.equal(steps[0].reason, "stale");
});

test("the editor input set resolves against the animator directory", async () => {
  // INPUTS.editor is animator-relative, exactly like the Cargo input sets, so a
  // lookup rooted at editorDir silently misses every entry and leaves a changed
  // editor source unbuilt. The injected fake answers by path suffix and cannot
  // show that, so this exercises the real scanner against real files.
  const root = await mkdtemp(path.join(os.tmpdir(), "animator-launch-editor-inputs-"));
  try {
    const paths = resolvePaths({
      root,
      env: { CARGO_TARGET_DIR: path.join(root, "assigned", "target") },
    });
    const source = path.join(paths.editorDir, "src", "Connection.tsx");
    const artifacts = [
      paths.mcpBin,
      path.join(paths.wasmPkgDir, "avengine_animator_wasm_bg.wasm"),
      path.join(paths.editorDir, "node_modules", ".package-lock.json"),
      path.join(paths.editorDist, "index.html"),
    ];
    for (const file of artifacts) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "artifact\n");
      await utimes(file, 1000, 1000);
    }
    for (const file of artifacts.slice(2)) await utimes(file, 1500, 1500);
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(path.join(paths.editorDir, "package.json"), "{}\n");
    await writeFile(path.join(paths.editorDir, "index.html"), "<html></html>\n");
    await writeFile(source, "export {};\n");
    for (const file of [
      path.join(paths.editorDir, "package.json"),
      path.join(paths.editorDir, "index.html"),
      source,
    ]) {
      await utimes(file, 1000, 1000);
    }
    const fsio = {
      mtime: defaultFsio.mtime,
      newestMtime: defaultFsio.newestMtime,
      manifest: async () => [],
      readStamp: async () => [],
    };
    assert.deepEqual(await planBuilds({ paths, fsio }), []);

    await utimes(source, 2000, 2000);
    assert.equal(
      await defaultFsio.newestMtime(paths.animatorDir, INPUTS.editor),
      2000 * 1000,
    );
    const steps = await planBuilds({ paths, fsio });
    assert.deepEqual(steps.map((step) => step.id), ["editor"]);
    assert.equal(steps[0].reason, "stale");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stale editor package rebuilds npm ci and the bundle", async () => {
  const files = { ...FRESH_FILES, "editor/package-lock.json": 5000 };
  const steps = await planBuilds({ paths: PATHS, fsio: fakeFsio(files) });
  assert.deepEqual(steps.map((step) => step.id), ["npm-ci", "editor"]);
});

test("the MCP build goes through the guarded slot script and external target", async () => {
  const steps = await planBuilds({ paths: PATHS, fsio: fakeFsio({}) });
  const mcp = steps.find((step) => step.id === "mcp");
  assert.equal(mcp.command, "bash");
  assert.equal(mcp.args[0], PATHS.slotScript);
  const slots = mcp.args.indexOf("--slots");
  assert.equal(mcp.args[slots + 1], PATHS.slotsDir);
  const target = mcp.args.indexOf("--target-dir");
  assert.equal(mcp.args[target + 1], PATHS.targetDir);
  // Cargo runs directly: no output-filter wrapper and no forced registry or
  // toolchain environment, so the project-root rust-toolchain.toml and the
  // operator's own registry settings govern the build.
  assert.deepEqual(mcp.args.slice(mcp.args.indexOf("--") + 1), [
    "cargo",
    "build",
    "--manifest-path",
    path.join(PATHS.animatorDir, "Cargo.toml"),
    "-p",
    "avengine-animator-mcp",
  ]);
  assert.equal(mcp.cwd, "/repo");
  assert.ok(!mcp.args.includes("env"), "no environment prefix is injected");
  assert.ok(!mcp.args.includes("rtk"), "no output-filter wrapper is required to build");
});

test("the WASM step uses the existing guarded build.sh with the external target", async () => {
  const steps = await planBuilds({ paths: PATHS, fsio: fakeFsio({}) });
  const wasm = steps.find((step) => step.id === "wasm");
  assert.deepEqual(wasm.args, [PATHS.wasmBuildScript, PATHS.wasmPkgDir]);
  assert.equal(wasm.env.CARGO_TARGET_DIR, PATHS.targetDir);
  assert.equal(wasm.env.AVENGINE_BUILD_SLOTS, PATHS.slotsDir);
  assert.equal(wasm.env.CARGO_INCREMENTAL, "0");
  assert.equal(wasm.env.CARGO_NET_OFFLINE, undefined, "offline mode is never forced");
  assert.equal(wasm.env.RUSTUP_TOOLCHAIN, undefined, "the toolchain pin lives in rust-toolchain.toml");
});

test("the editor step builds in the editor package", async () => {
  const steps = await planBuilds({ paths: PATHS, fsio: fakeFsio({}) });
  const editor = steps.find((step) => step.id === "editor");
  assert.equal(editor.command, "npm");
  assert.deepEqual(editor.args, ["run", "build"]);
  assert.equal(editor.cwd, PATHS.editorDir);
});

test("ensureBuilds runs the plan in order and reports completed steps", async () => {
  const executed = [];
  const run = async (step) => {
    executed.push(step.id);
    return 0;
  };
  const result = await ensureBuilds({
    paths: PATHS,
    fsio: fakeFsio({}),
    run,
    log: () => {},
  });
  assert.deepEqual(executed, ["mcp", "wasm", "npm-ci", "editor"]);
  assert.deepEqual(result.completed, ["mcp", "wasm", "npm-ci", "editor"]);
});

test("ensureBuilds fails fast and names the failed step", async () => {
  const executed = [];
  const run = async (step) => {
    executed.push(step.id);
    return step.id === "wasm" ? 3 : 0;
  };
  await assert.rejects(
    ensureBuilds({ paths: PATHS, fsio: fakeFsio({}), run, log: () => {} }),
    /wasm build failed with exit code 3/,
  );
  assert.deepEqual(executed, ["mcp", "wasm"]);
});

test("an up-to-date tree runs no command", async () => {
  let calls = 0;
  const result = await ensureBuilds({
    paths: PATHS,
    fsio: fakeFsio(FRESH_FILES),
    run: async () => {
      calls += 1;
      return 0;
    },
    log: () => {},
  });
  assert.equal(calls, 0);
  assert.deepEqual(result.steps, []);
});

test("the launcher watches only the bundled examples", () => {
  assert.deepEqual(EXTERNAL_EDITOR_INPUTS, ["examples"]);
});

test("the editor step reports the external sources it plans against", async () => {
  const manifest = [["examples/orbit/animator.ron", 12, 400]];
  const steps = await planBuilds({ paths: PATHS, fsio: fakeFsio(FRESH_FILES, { manifest }) });
  assert.deepEqual(steps.map((step) => step.id), ["editor"]);
  assert.equal(steps[0].reason, "stale");
  assert.deepEqual(steps[0].externalInputs, manifest);
});

/**
 * A temporary project root holding a real example project, a second example
 * and an unrelated project note, with the Cargo/WASM/npm artifacts answered
 * from mtimes. Nothing is compiled and no browser starts; only the
 * external-source freshness path touches the disk.
 */
async function exampleFixture({ withExamples = true } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "animator-launch-examples-"));
  const paths = resolvePaths({
    root,
    env: { CARGO_TARGET_DIR: path.join(root, "assigned", "target") },
  });
  // The canonical example documented in examples/README.md.
  const project = path.join(root, "examples", "orbit");
  const ron = path.join(project, "animator.ron");
  const part = path.join(project, "parts", "body.webp");
  const second = path.join(root, "examples", "wave", "animator.ron");
  const unrelated = path.join(root, "docs", "notes.md");
  if (withExamples) {
    await mkdir(path.dirname(part), { recursive: true });
    await mkdir(path.dirname(second), { recursive: true });
    await mkdir(path.dirname(unrelated), { recursive: true });
    await writeFile(ron, "ron-aaaa\n");
    await writeFile(part, "body-aaaa");
    await writeFile(second, "wave-aaaa\n");
    await writeFile(unrelated, "notes-aaaa\n");
  } else {
    await mkdir(path.dirname(unrelated), { recursive: true });
    await writeFile(unrelated, "notes-aaaa\n");
  }
  const base = fakeFsio(FRESH_FILES);
  const fsio = {
    mtime: base.mtime,
    newestMtime: base.newestMtime,
    manifest: defaultFsio.manifest,
    readStamp: defaultFsio.readStamp,
    writeStamp: defaultFsio.writeStamp,
  };
  const logs = [];
  const launch = async () => {
    const result = await ensureBuilds({ paths, fsio, run: async () => 0, log: (line) => logs.push(line) });
    return result.steps.map((step) => step.id);
  };
  return {
    root,
    paths,
    project,
    ron,
    part,
    second,
    unrelated,
    fsio,
    logs,
    launch,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

async function stampFile(root, inputs) {
  const dist = path.join(root, "animator", "editor", "dist");
  await mkdir(dist, { recursive: true });
  await writeFile(
    path.join(dist, EDITOR_INPUTS_STAMP),
    `${JSON.stringify({ version: 1, inputs })}\n`,
  );
}

test("imported example sources rebuild the bundle once and then stay warm", async () => {
  const fixture = await exampleFixture();
  try {
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
    assert.deepEqual(await fixture.launch(), []);
    assert.ok(
      fixture.logs.every((line) => !line.includes("no bundled examples")),
      "present example projects are never reported as absent",
    );
  } finally {
    await fixture.cleanup();
  }
});

test("a second example project edit rebuilds only the editor once", async () => {
  const fixture = await exampleFixture();
  try {
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
    await writeFile(fixture.second, "wave-bbbb\n");
    await utimes(fixture.second, 2000, 2000);
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("a same-size example RON change rebuilds the bundle", async () => {
  const fixture = await exampleFixture();
  try {
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
    assert.equal((await stat(fixture.ron)).size, "ron-aaaa\n".length);
    await writeFile(fixture.ron, "ron-bbbb\n");
    await utimes(fixture.ron, 2000, 2000);
    assert.equal((await stat(fixture.ron)).size, "ron-aaaa\n".length);
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("a same-size example part change rebuilds the bundle", async () => {
  const fixture = await exampleFixture();
  try {
    assert.deepEqual(await fixture.launch(), ["editor"]);
    await writeFile(fixture.part, "body-bbbb");
    await utimes(fixture.part, 3000, 3000);
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("a new example part rebuilds the bundle", async () => {
  const fixture = await exampleFixture();
  try {
    assert.deepEqual(await fixture.launch(), ["editor"]);
    const added = path.join(fixture.project, "parts", "wheel.webp");
    await writeFile(added, "wheel");
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("a removed example source rebuilds instead of serving the stale bundle", async () => {
  const fixture = await exampleFixture();
  try {
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
    await rm(fixture.ron);
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
    await rm(fixture.project, { recursive: true });
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("a tree without bundled examples never rebuilds in a loop", async () => {
  const fixture = await exampleFixture({ withExamples: false });
  try {
    assert.deepEqual(await fixture.launch(), []);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("an unrelated project file stays out of the manifest and keeps the bundle warm", async () => {
  const fixture = await exampleFixture();
  try {
    const manifest = await defaultFsio.manifest(fixture.root, EXTERNAL_EDITOR_INPUTS);
    assert.ok(manifest.every(([rel]) => rel.startsWith("examples/")));
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
    await writeFile(fixture.unrelated, "notes-bbbb\n");
    await utimes(fixture.unrelated, 4000, 4000);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("a directory symlink cycle is recorded as a leaf and cannot hang the scan", { timeout: 30_000 }, async () => {
  const fixture = await exampleFixture();
  try {
    // A link back to the examples root: following it would recurse without end.
    await symlink(
      path.join(fixture.root, "examples"),
      path.join(fixture.project, "parts", "loop"),
    );
    const manifest = await defaultFsio.manifest(fixture.root, EXTERNAL_EDITOR_INPUTS);
    const loopEntries = manifest.filter(([rel]) => rel.includes("/parts/loop"));
    assert.deepEqual(loopEntries.map(([rel]) => rel), ["examples/orbit/parts/loop"]);
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("exceeding the manifest file bound fails clearly instead of truncating", async () => {
  const fixture = await exampleFixture();
  try {
    for (const name of ["a.webp", "b.webp", "c.webp"]) {
      await writeFile(path.join(fixture.project, "parts", name), "x");
    }
    await assert.rejects(
      defaultFsio.manifest(fixture.root, EXTERNAL_EDITOR_INPUTS, 3),
      /hold more than 3 files; .*bounded and refuses to serve a bundle it cannot account for/,
    );
    await assert.rejects(
      ensureBuilds({
        paths: fixture.paths,
        fsio: {
          ...fixture.fsio,
          manifest: (root, relPaths) => defaultFsio.manifest(root, relPaths, 3),
        },
        run: async () => 0,
        log: () => {},
      }),
      /hold more than 3 files/,
    );
  } finally {
    await fixture.cleanup();
  }
});

/**
 * A fresh project tree: no `examples/` at all, real files on disk, the Cargo
 * and npm artifacts already built and only the editor bundle missing. The
 * editor step's runner creates `dist/index.html`, exactly like a real
 * `npm run build`, so the recorded inventory and the next plan are the real
 * ones rather than a fake.
 */
async function standaloneFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "animator-launch-standalone-"));
  const paths = resolvePaths({
    root,
    env: { CARGO_TARGET_DIR: path.join(root, "assigned", "target") },
  });
  const built = [
    paths.mcpBin,
    path.join(paths.wasmPkgDir, "avengine_animator_wasm_bg.wasm"),
    path.join(paths.editorDir, "node_modules", ".package-lock.json"),
    path.join(paths.editorDir, "package.json"),
    path.join(paths.editorDir, "package-lock.json"),
    path.join(paths.editorDir, "index.html"),
    path.join(paths.editorDir, "src", "main.tsx"),
  ];
  for (const file of built) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "built\n");
    await utimes(file, 1000, 1000);
  }
  const project = path.join(root, "examples", "orbit");
  const second = path.join(root, "examples", "wave");
  const logs = [];
  const fsio = {
    ...defaultFsio,
    // Only the editor bundle is missing; every other artifact is up to date.
    mtime: async (target) => (target === paths.mcpBin ? 1000 : defaultFsio.mtime(target)),
  };
  const launch = async () => {
    const result = await ensureBuilds({
      paths,
      fsio,
      run: async (step) => {
        if (step.id === "editor") {
          await mkdir(paths.editorDist, { recursive: true });
          await writeFile(path.join(paths.editorDist, "index.html"), "<html></html>\n");
        }
        return 0;
      },
      log: (line) => logs.push(line),
    });
    return result.steps.map((step) => step.id);
  };
  const stamp = async () =>
    JSON.parse(await readFile(path.join(paths.editorDist, EDITOR_INPUTS_STAMP), "utf8")).inputs;
  return {
    root,
    paths,
    project,
    second,
    logs,
    launch,
    stamp,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test("a tree without bundled examples builds one bundle and stays warm", async () => {
  const fixture = await standaloneFixture();
  try {
    assert.deepEqual(
      await defaultFsio.absent(fixture.root, EXTERNAL_EDITOR_INPUTS),
      EXTERNAL_EDITOR_INPUTS,
    );
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.stamp(), []);
    assert.ok(
      fixture.logs.some((line) => line.includes("no bundled examples")),
      "the absent optional sources are reported, not silently skipped",
    );
    assert.deepEqual(await fixture.launch(), []);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("an example project added to an empty tree rebuilds only the editor once", async () => {
  const fixture = await standaloneFixture();
  try {
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
    assert.deepEqual(
      await defaultFsio.absent(fixture.root, EXTERNAL_EDITOR_INPUTS),
      EXTERNAL_EDITOR_INPUTS,
    );

    await mkdir(path.join(fixture.project, "parts"), { recursive: true });
    await writeFile(path.join(fixture.project, "animator.ron"), "ron-a\n");
    await writeFile(path.join(fixture.project, "parts", "body.webp"), "body-a");
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.equal((await fixture.stamp()).length, 2);
    assert.deepEqual(await fixture.launch(), []);

    // A second example is a bundled source too: the whole root is watched.
    await rm(path.join(fixture.root, "examples"), { recursive: true });
    await mkdir(fixture.second, { recursive: true });
    await writeFile(path.join(fixture.second, "animator.ron"), "wave-a\n");
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);

    // Removing the projects must not leave the previously embedded sources served.
    await rm(path.join(fixture.root, "examples"), { recursive: true });
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.stamp(), []);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("a bundle is rebuilt when its recorded external sources are gone", async () => {
  const fixture = await exampleFixture({ withExamples: false });
  try {
    await stampFile(fixture.root, [["examples/orbit/animator.ron", 9, 400]]);
    assert.deepEqual(await fixture.launch(), ["editor"]);
    assert.deepEqual(await fixture.launch(), []);
  } finally {
    await fixture.cleanup();
  }
});

test("parseArgs defaults to an ephemeral port and a browser", () => {
  const options = parseArgs([], {});
  assert.deepEqual(options, {
    port: 0,
    distDir: null,
    mcpBin: null,
    noOpen: false,
    noBuild: false,
    help: false,
  });
});

test("parseArgs reads the documented flags", () => {
  const options = parseArgs(
    ["--port", "4310", "--no-open", "--no-build", "--dist", "/tmp/dist", "--mcp-bin", "/tmp/mcp"],
    {},
  );
  assert.equal(options.port, 4310);
  assert.equal(options.noOpen, true);
  assert.equal(options.noBuild, true);
  assert.equal(options.distDir, "/tmp/dist");
  assert.equal(options.mcpBin, "/tmp/mcp");
});

test("parseArgs honours the no-open environment switch and --help", () => {
  assert.equal(parseArgs([], { AVENGINE_ANIMATOR_NO_OPEN: "1" }).noOpen, true);
  assert.equal(parseArgs([], { AVENGINE_ANIMATOR_NO_OPEN: "0" }).noOpen, false);
  assert.equal(parseArgs(["--help"], {}).help, true);
  assert.match(USAGE, /--no-open/);
});

test("parseArgs rejects an unknown flag and an invalid port", () => {
  assert.throws(() => parseArgs(["--nope"], {}), /unknown option --nope/);
  assert.throws(() => parseArgs(["--port", "70000"], {}), /0\.\.65535/);
  assert.throws(() => parseArgs(["--port", "abc"], {}), /0\.\.65535/);
  assert.throws(() => parseArgs(["--port"], {}), /needs a value/);
  assert.throws(() => parseArgs(["stray"], {}), /unexpected argument stray/);
});

test("the node version guard rejects an old runtime", () => {
  assert.doesNotThrow(() => assertNodeVersion("22.12.0"));
  assert.doesNotThrow(() => assertNodeVersion("24.22.1"));
  assert.throws(() => assertNodeVersion("22.11.0"), /Node >= 22\.12/);
  assert.throws(() => assertNodeVersion("20.9.0"), /Node >= 22\.12/);
});

test("browser commands follow the platform without a shell", () => {
  assert.deepEqual(browserCommand({ url: "http://127.0.0.1:1/", platform: "darwin", env: {} }), {
    command: "open",
    args: ["http://127.0.0.1:1/"],
  });
  assert.deepEqual(browserCommand({ url: "http://127.0.0.1:1/", platform: "linux", env: {} }), {
    command: "xdg-open",
    args: ["http://127.0.0.1:1/"],
  });
  assert.deepEqual(
    browserCommand({ url: "http://127.0.0.1:1/", platform: "linux", env: { AVENGINE_ANIMATOR_BROWSER: "firefox" } }),
    { command: "firefox", args: ["http://127.0.0.1:1/"] },
  );
});

function mainDeps(overrides = {}) {
  const stdout = captureStream();
  const stderr = captureStream();
  const calls = { builds: 0, starts: [], opened: [], closed: 0 };
  const deps = {
    env: {},
    root: "/repo",
    stdout,
    stderr,
    paths: PATHS,
    fsio: fakeFsio({
      "editor/dist/index.html": 900,
      "debug/avengine-animator-mcp": 900,
    }),
    ensureBuildsFn: async () => {
      calls.builds += 1;
      return { steps: [], completed: [] };
    },
    startAnimatorFn: async (options) => {
      calls.starts.push(options);
      return {
        url: `http://127.0.0.1:${options.port}/`,
        close: async () => {
          calls.closed += 1;
        },
      };
    },
    openBrowserFn: (options) => {
      calls.opened.push(options.url);
      return true;
    },
    waitForShutdown: async () => "SIGINT",
    assertNodeVersionFn: () => {},
    ...overrides,
  };
  return { deps, stdout, stderr, calls };
}

test("main builds, serves, prints the URL and opens the browser", async () => {
  const { deps, stdout, calls } = mainDeps();
  const code = await main([], deps);
  assert.equal(code, 0);
  assert.equal(calls.builds, 1);
  assert.deepEqual(calls.starts, [
    { distDir: PATHS.editorDist, mcpBin: PATHS.mcpBin, port: 0, },
  ]);
  assert.match(stdout.text(), /http:\/\/127\.0\.0\.1:0\//);
  assert.deepEqual(calls.opened, ["http://127.0.0.1:0/"]);
  assert.equal(calls.closed, 1);
});

test("--no-open never launches a browser", async () => {
  const { deps, calls } = mainDeps();
  const code = await main(["--no-open", "--port", "4310"], deps);
  assert.equal(code, 0);
  assert.deepEqual(calls.opened, []);
  assert.equal(calls.starts[0].port, 4310);
});

test("--no-build skips the guarded build and --dist overrides the served directory", async () => {
  const { deps, calls } = mainDeps({
    paths: { ...PATHS, editorDist: "/elsewhere/dist" },
    fsio: fakeFsio({ "/elsewhere/dist/index.html": 900, "debug/avengine-animator-mcp": 900 }),
  });
  const code = await main(["--no-build", "--dist", "/elsewhere/dist", "--no-open"], deps);
  assert.equal(code, 0);
  assert.equal(calls.builds, 0);
  assert.equal(calls.starts[0].distDir, "/elsewhere/dist");
});

test("a missing editor build is a clear error, not a partial launch", async () => {
  const { deps, stderr, calls } = mainDeps({ fsio: fakeFsio({ "debug/avengine-animator-mcp": 900 }) });
  const code = await main(["--no-build"], deps);
  assert.equal(code, 1);
  assert.match(stderr.text(), /no editor build at .*index\.html/);
  assert.deepEqual(calls.starts, []);
});

test("a missing MCP binary is a clear error naming CARGO_TARGET_DIR", async () => {
  const { deps, stderr, calls } = mainDeps({ fsio: fakeFsio({ "editor/dist/index.html": 900 }) });
  const code = await main(["--no-build"], deps);
  assert.equal(code, 1);
  assert.match(stderr.text(), /no MCP binary at .*; set CARGO_TARGET_DIR/);
  assert.deepEqual(calls.starts, []);
});

test("a failed build stops before the server starts", async () => {
  const { deps, stderr, calls } = mainDeps({
    ensureBuildsFn: async () => {
      throw new Error("wasm build failed with exit code 3");
    },
  });
  const code = await main([], deps);
  assert.equal(code, 1);
  assert.match(stderr.text(), /wasm build failed with exit code 3/);
  assert.deepEqual(calls.starts, []);
});

test("a failing server start closes nothing and reports the error", async () => {
  const { deps, stderr, calls } = mainDeps({
    startAnimatorFn: async () => {
      throw new Error("session endpoint refused");
    },
  });
  const code = await main([], deps);
  assert.equal(code, 1);
  assert.match(stderr.text(), /session endpoint refused/);
  assert.equal(calls.closed, 0);
});

test("a non-loopback url from the server is rejected and cleaned up", async () => {
  const { deps, stderr, calls } = mainDeps({
    startAnimatorFn: async () => ({
      url: "http://0.0.0.0:8080/",
      close: async () => {
        calls.closed += 1;
      },
    }),
  });
  const code = await main([], deps);
  assert.equal(code, 1);
  assert.match(stderr.text(), /no loopback url/);
  assert.equal(calls.closed, 1);
});

test("main reports an argument error without touching the build", async () => {
  const { deps, stderr, calls } = mainDeps();
  const code = await main(["--port", "-1"], deps);
  assert.equal(code, 1);
  assert.match(stderr.text(), /0\.\.65535/);
  assert.equal(calls.builds, 0);
});

test("--help prints the usage and exits cleanly", async () => {
  const { deps, stdout, calls } = mainDeps();
  const code = await main(["--help"], deps);
  assert.equal(code, 0);
  assert.match(stdout.text(), /Usage: npm run animator/);
  assert.equal(calls.builds, 0);
});
