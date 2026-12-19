// Focused checks for the opt-in filesystem project tool.
//
// The wrapper is exercised over the real standalone WebAssembly store, so these
// tests cover the real schema, the real RON/JSON round trip and the real store
// revision. No browser, launcher, port or bridge is started: the only peer is a
// temporary directory the host configuration names.
//
// Coverage:
//
//   1. the opt-in: with no configured root every call is `project_unavailable`
//      and the in-memory `animator_open { content }` surface still works;
//   2. context before and after an open reports the stable project fields;
//   3. a RON file opens by relative path and a JSON save reopens identically
//      from disk, so the saved text is the document rather than a summary;
//   4. one save writes atomically, keeps the revision, keeps undo working and
//      leaves authoring locks enforced;
//   5. traversal, absolute paths, drive prefixes, backslashes and symlink
//      escapes are refused before any file is touched;
//   6. an accidental overwrite, a missing target and a stale `base_revision`
//      are refused without changing the file on disk;
//   7. an external edit is refused, and `context` reports `changed_on_disk`;
//   8. a failed write leaves the previous file intact and no temporary file
//      behind;
//   9. strict scoped editing refuses a save, and bridge mode composes nothing;
//  10. the real stdio server advertises the tool in standalone mode only and
//      answers a `context` call without any browser or bridge peer.
//
// Run with: node --test animator/mcp/tests/standalone-project.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";

import { composeProject, PROJECT_ROOT_ENV, PROJECT_TOOL_NAME } from "../project.mjs";
import { toolsForMode } from "../protocol.mjs";
import { tools as advertised } from "../server.mjs";
import { createStandalone } from "../standalone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const serverPath = join(repoRoot, "animator/mcp/server.mjs");
const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");

const envelopeOf = (result) => {
  assert.equal(result.isError, false, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const failureOf = (result) => {
  assert.equal(result.isError, true, result.content[0].text);
  return JSON.parse(result.content[0].text).error;
};
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Read a project file together with its digest, or null when it is absent. */
async function fileOf(path) {
  try {
    const bytes = await readFile(path);
    return { bytes, sha256: sha256(bytes), text: bytes.toString("utf8") };
  } catch {
    return null;
  }
}

let root;
let outside;
let stores;

before(async () => {
  // The host configuration resolves the root with realpath, and macOS maps
  // /var to /private/var, so the fixture directory is canonicalized here too.
  root = await realpath(await mkdtemp(join(tmpdir(), "animator-project-root-")));
  outside = await realpath(await mkdtemp(join(tmpdir(), "animator-project-outside-")));
  stores = [];
  await mkdir(join(root, "nested"));
  await writeFile(join(root, "project.ron"), orbitRon);
  await writeFile(join(outside, "secret.ron"), orbitRon);
  await symlink(join(outside, "secret.ron"), join(root, "escape.ron"));
  await symlink(outside, join(root, "escape-dir"));
  await writeFile(join(root, "nested/locked.ron"), orbitRon);
});

after(async () => {
  await Promise.all(
    stores.map(async (store) => {
      try {
        await store.close();
      } catch {
        // A test may already have closed it.
      }
    }),
  );
  await chmod(join(root, "nested"), 0o755).catch(() => {});
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

/** One project surface over its own private store. */
async function project(extra = {}) {
  const store = await createStandalone();
  stores.push(store);
  return composeProject(store, { env: { [PROJECT_ROOT_ENV]: root, ...extra } });
}

/** A second surface over its own store stands in for a reopened session. */
async function reopened(extra = {}) {
  return project(extra);
}

describe("animator_project", () => {
  test("without a configured root every call is refused and files stay off", async () => {
    const store = await createStandalone();
    stores.push(store);
    const unconfigured = composeProject(store, { env: {} });
    const failure = failureOf(await unconfigured.call(PROJECT_TOOL_NAME, { operation: "context" }));
    assert.equal(failure.code, "project_unavailable");
    assert.match(failure.message, new RegExp(PROJECT_ROOT_ENV));
    assert.equal(
      failureOf(await unconfigured.call(PROJECT_TOOL_NAME, { operation: "open", path: "project.ron" }))
        .code,
      "project_unavailable",
    );
    assert.equal(
      failureOf(await unconfigured.call(PROJECT_TOOL_NAME, { operation: "save", base_revision: 0 }))
        .code,
      "project_unavailable",
    );
    // The in-memory surface is untouched by the opt-in.
    const opened = envelopeOf(await unconfigured.call("animator_open", { content: orbitRon }));
    assert.equal(opened.revision, 0);
    // The successful in-memory open is the only document access that ran; the
    // configured file was never read or written by this surface.
    assert.equal((await fileOf(join(root, "project.ron"))).text, orbitRon);
  });

  test("context reports the stable project fields before and after an open", async () => {
    const files = await project();
    const empty = envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "context" }));
    assert.deepEqual(Object.keys(empty).sort(), [
      "bytes",
      "changed_on_disk",
      "dirty",
      "format",
      "formats",
      "limits",
      "loaded",
      "ok",
      "operations",
      "path",
      "revision",
      "root",
      "saved_revision",
      "sha256",
    ]);
    assert.equal(empty.root, root);
    assert.deepEqual(empty.operations, ["context", "open", "save"]);
    assert.deepEqual(empty.formats, ["ron", "json"]);
    assert.equal(empty.loaded, false);
    assert.equal(empty.revision, null);
    assert.equal(empty.path, null);
    assert.equal(empty.dirty, false);
    assert.equal(empty.changed_on_disk, null);
    assert.deepEqual(empty.limits, { max_path_chars: 1024, max_file_bytes: 33_554_432 });

    const opened = envelopeOf(
      await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "project.ron" }),
    );
    assert.equal(opened.revision, 0);
    assert.equal(opened.format, "ron");
    assert.equal(opened.path, "project.ron");
    assert.equal(opened.root, root);
    assert.equal(opened.sha256, (await fileOf(join(root, "project.ron"))).sha256);
    assert.ok(opened.summary.node_count > 0, JSON.stringify(opened.summary));

    const loaded = envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "context" }));
    assert.equal(loaded.loaded, true);
    assert.equal(loaded.path, "project.ron");
    assert.equal(loaded.format, "ron");
    assert.equal(loaded.saved_revision, 0);
    assert.equal(loaded.dirty, false);
    assert.equal(loaded.changed_on_disk, false);
    assert.equal(loaded.sha256, opened.sha256);
  });

  test("a saved JSON file reopens from disk as the same document", async () => {
    const files = await project();
    envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "project.ron" }));
    const saved = envelopeOf(
      await files.call(PROJECT_TOOL_NAME, {
        operation: "save",
        path: "nested/edited.json",
        base_revision: 0,
        create: true,
      }),
    );
    assert.equal(saved.created, true);
    assert.equal(saved.format, "json");
    assert.equal(saved.path, "nested/edited.json");
    const onDisk = await fileOf(join(root, "nested/edited.json"));
    assert.equal(saved.sha256, onDisk.sha256);
    assert.equal(saved.bytes, onDisk.bytes.length);
    assert.ok(onDisk.text.startsWith("{"));

    const reopenedSurface = await reopened();
    const opened = envelopeOf(
      await reopenedSurface.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/edited.json" }),
    );
    assert.equal(opened.format, "json");
    assert.equal(opened.sha256, onDisk.sha256);
    // The reopened document exports the exact text that was written, so the
    // file round trip preserves every authored field rather than a summary.
    const exported = envelopeOf(await reopenedSurface.call("animator_export", { format: "json" }));
    assert.equal(exported.document, onDisk.text);
  });

  test("a save keeps the revision, undo and authoring locks untouched", async () => {
    const files = await project();
    envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/locked.ron" }));
    const snapshot = envelopeOf(await files.call("animator_inspect", { mode: "snapshot" }));
    const node = snapshot.document.skeleton.nodes[1].id;
    const locked = envelopeOf(
      await files.call("animator_apply", {
        base_revision: 0,
        command: { type: "set_locked_bones", nodes: [node] },
      }),
    );
    assert.equal(locked.revision, 1);
    const save = envelopeOf(
      await files.call(PROJECT_TOOL_NAME, { operation: "save", base_revision: 1 }),
    );
    assert.equal(save.revision, 1);
    assert.equal(save.path, "nested/locked.ron");
    // The save wrote the file but added no revision, and the lock is still live.
    const refused = failureOf(
      await files.call("animator_apply", {
        base_revision: 1,
        command: {
          type: "set_keyframe",
          clip: snapshot.document.clips[0].id,
          node,
          channel: "rotation",
          time_s: 0,
          value: 0.25,
          interpolation: { mode: "linear" },
        },
      }),
    );
    assert.equal(refused.code, "invalid_argument");
    assert.match(refused.message, /is locked/);
    const undone = envelopeOf(await files.call("animator_undo", { base_revision: 1 }));
    assert.equal(undone.revision, 2);
    const context = envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "context" }));
    assert.equal(context.revision, 2);
    assert.equal(context.saved_revision, 1);
    assert.equal(context.dirty, true);
  });

  test("traversal, absolute paths and symlink escapes are refused", async () => {
    const files = await project();
    const escapes = [
      "../escape.ron",
      "nested/../../outside.ron",
      "/etc/passwd",
      "C:/windows/win.ini",
      "C:relative.ron",
      "nested\\file.ron",
      "escape.ron",
      "escape-dir/secret.ron",
    ];
    for (const path of escapes) {
      const failure = failureOf(await files.call(PROJECT_TOOL_NAME, { operation: "open", path }));
      assert.equal(failure.code, "path_escape", path);
      assert.equal(failure.path, "path", path);
    }
    // A symlink target is refused for a write too, so no save follows the link.
    const write = failureOf(
      await files.call(PROJECT_TOOL_NAME, {
        operation: "save",
        path: "escape.ron",
        base_revision: 0,
        overwrite: true,
      }),
    );
    assert.equal(write.code, "path_escape");
    assert.equal((await fileOf(join(outside, "secret.ron"))).text, orbitRon);
    assert.equal(
      failureOf(
        await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/missing.ron" }),
      ).code,
      "file_not_found",
    );
    assert.equal(
      failureOf(
        await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested" }),
      ).code,
      "not_a_file",
    );
    // Unreadable input is refused with the specific code, and the store's own
    // parse refusal arrives with the file named.
    await writeFile(join(root, "nested/binary.ron"), Buffer.from([0xff, 0xfe, 0x00, 0x01]));
    assert.equal(
      failureOf(
        await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/binary.ron" }),
      ).code,
      "not_text",
    );
    await writeFile(join(root, "nested/empty.ron"), "");
    const empty = failureOf(
      await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/empty.ron" }),
    );
    assert.equal(empty.code, "parse_error");
    assert.equal(empty.path, "nested/empty.ron");
  });

  test("an accidental overwrite, a missing target and a stale revision are refused", async () => {
    const files = await project();
    await writeFile(join(root, "nested/other.ron"), orbitRon);
    envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/other.ron" }));
    const before = await fileOf(join(root, "project.ron"));
    assert.equal(
      failureOf(
        await files.call(PROJECT_TOOL_NAME, { operation: "save", path: "project.ron", base_revision: 0 }),
      ).code,
      "target_exists",
    );
    assert.deepEqual(await fileOf(join(root, "project.ron")), before);
    assert.equal(
      failureOf(
        await files.call(PROJECT_TOOL_NAME, {
          operation: "save",
          path: "project.ron",
          base_revision: 0,
          create: true,
        }),
      ).code,
      "target_exists",
    );
    assert.equal(
      failureOf(
        await files.call(PROJECT_TOOL_NAME, { operation: "save", path: "fresh.ron", base_revision: 0 }),
      ).code,
      "file_not_found",
    );
    assert.equal(
      failureOf(
        await files.call(PROJECT_TOOL_NAME, { operation: "save", path: "fresh", base_revision: 0, create: true }),
      ).code,
      "format_required",
    );
    const stale = failureOf(
      await files.call(PROJECT_TOOL_NAME, { operation: "save", base_revision: 3 }),
    );
    assert.equal(stale.code, "revision_conflict");
    assert.equal(stale.expected, 0);
    assert.equal(stale.actual, 3);
    assert.equal((await fileOf(join(root, "nested/other.ron"))).text, orbitRon);

    const missingPath = await createStandalone();
    stores.push(missingPath);
    const empty = composeProject(missingPath, { env: { [PROJECT_ROOT_ENV]: root } });
    assert.equal(
      failureOf(await empty.call(PROJECT_TOOL_NAME, { operation: "save", base_revision: 0 })).code,
      "path_required",
    );
    assert.equal(
      failureOf(await empty.call(PROJECT_TOOL_NAME, { operation: "save", path: "a.ron" })).code,
      "invalid_argument",
    );
    assert.equal(
      failureOf(await empty.call(PROJECT_TOOL_NAME, { operation: "open", path: "a.ron", extra: 1 })).code,
      "invalid_argument",
    );
    assert.equal(
      failureOf(await empty.call(PROJECT_TOOL_NAME, { operation: "rewrite" })).code,
      "invalid_argument",
    );
  });

  test("an external edit is refused instead of overwritten", async () => {
    const files = await project();
    const path = join(root, "nested/external.ron");
    await writeFile(path, orbitRon);
    const opened = envelopeOf(
      await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/external.ron" }),
    );
    const edited = orbitRon.replace("Orbit", "Changed elsewhere");
    await writeFile(path, edited);
    const context = envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "context" }));
    assert.equal(context.changed_on_disk, true);
    const failure = failureOf(
      await files.call(PROJECT_TOOL_NAME, { operation: "save", base_revision: opened.revision }),
    );
    assert.equal(failure.code, "external_edit");
    assert.equal((await fileOf(path)).text, edited);
    // Reopening picks the outside edit up instead of writing over it.
    const reopenedSurface = await reopened();
    const again = envelopeOf(
      await reopenedSurface.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/external.ron" }),
    );
    assert.equal(again.sha256, sha256(Buffer.from(edited, "utf8")));
  });

  test("a failed write leaves the previous file and no temporary file behind", async () => {
    const files = await project();
    const directory = join(root, "nested");
    const path = join(directory, "readonly.ron");
    await writeFile(path, orbitRon);
    envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "open", path: "nested/readonly.ron" }));
    const before = await fileOf(path);
    const entries = await readdir(directory);
    await chmod(directory, 0o500);
    try {
      const failure = failureOf(
        await files.call(PROJECT_TOOL_NAME, { operation: "save", base_revision: 0 }),
      );
      assert.equal(failure.code, "write_failed");
    } finally {
      await chmod(directory, 0o755);
    }
    assert.deepEqual(await fileOf(path), before);
    assert.deepEqual(await readdir(directory), entries);
    // The same session can still save once the directory is writable again.
    const saved = envelopeOf(
      await files.call(PROJECT_TOOL_NAME, { operation: "save", base_revision: 0 }),
    );
    assert.equal(saved.revision, 0);
  });

  test("strict scoped editing refuses a save while the document stays readable", async () => {
    const files = await project({ AVENGINE_ANIMATOR_MCP_SCOPED_EDITING: "1" });
    const context = envelopeOf(await files.call(PROJECT_TOOL_NAME, { operation: "context" }));
    assert.equal(context.loaded, false);
    assert.equal(
      failureOf(
        await files.call(PROJECT_TOOL_NAME, {
          operation: "save",
          path: "nested/strict.ron",
          base_revision: 0,
          create: true,
        }),
      ).code,
      "unscoped_write",
    );
    assert.equal(await fileOf(join(root, "nested/strict.ron")), null);
  });

  test("bridge mode composes nothing and never advertises the tool", async () => {
    const store = await createStandalone();
    stores.push(store);
    const bridged = composeProject(store, { mode: "bridge", env: { [PROJECT_ROOT_ENV]: root } });
    assert.equal(bridged, store);
    const standaloneNames = toolsForMode(advertised, false).map((tool) => tool.name);
    const bridgeNames = toolsForMode(advertised, true).map((tool) => tool.name);
    assert.ok(standaloneNames.includes(PROJECT_TOOL_NAME));
    assert.equal(bridgeNames.includes(PROJECT_TOOL_NAME), false);
    assert.equal(bridgeNames.includes("animator_preview"), true);
    assert.equal(standaloneNames.includes("animator_preview"), false);
  });

  test("the real stdio server serves a project context without a browser", async () => {
    const requests = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: PROJECT_TOOL_NAME, arguments: { operation: "context" } },
      }),
    ].join("\n");
    const env = { ...process.env, [PROJECT_ROOT_ENV]: root };
    delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
    const result = spawnSync(process.execPath, [serverPath], {
      input: `${requests}\n`,
      encoding: "utf8",
      env,
      timeout: 60_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
    const list = lines.find((line) => line.id === 2).result.tools.map((tool) => tool.name);
    assert.ok(list.includes(PROJECT_TOOL_NAME));
    assert.equal(list.includes("animator_preview"), false);
    assert.equal(list.includes("animator_view"), false);
    const call = lines.find((line) => line.id === 3).result;
    assert.equal(call.isError, false);
    const body = JSON.parse(call.content[0].text);
    assert.equal(body.ok, true);
    assert.equal(body.root, root);
    assert.equal(body.loaded, false);
    // No browser, bridge or launcher diagnostic reached stderr.
    assert.equal(result.stderr.includes("bridge"), false);
  });
});
