// Shared integration checks for AVENGINE_ANIMATOR_MCP_PROJECT_ROOT.
//
// The filesystem project tool and the file-backed motion library read the same
// host-named root. These checks open one real project, store a clip below that
// root, save the project, and then reopen both the project and the stored clip
// from a second standalone server process. Every request is the same stdio
// JSON-RPC envelope an MCP client sends, so the covered surface is the shipped
// one rather than an internal shortcut.
//
// Coverage:
//
//   1. one process opens a real Orbit project by relative path, saves one clip
//      to the library at that revision and saves the project as JSON;
//   2. a second process lists and reads the stored clip, reopens the saved JSON
//      project, retargets the stored clip into it and saves it again;
//   3. a third process reopens the saved project and finds the transferred clip;
//   4. both tools refuse a root that is unset, relative or missing, and the
//      project tool refuses traversal, absolute paths, symlink escapes and a
//      missing parent directory before any file outside the root is touched.
//
// Run with: node --test animator/mcp/tests/standalone-project-library.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { openMcpServer, repoRoot } from "./stdio-client.mjs";

const orbitRon = await readFile(join(repoRoot, "examples/orbit/animator.ron"), "utf8");
const PROJECT_ROOT = "AVENGINE_ANIMATOR_MCP_PROJECT_ROOT";

let root;
let outside;

before(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "animator-shared-root-")));
  outside = await realpath(await mkdtemp(join(tmpdir(), "animator-shared-outside-")));
  await mkdir(join(root, "export"));
  await writeFile(join(root, "orbit.ron"), orbitRon);
  await writeFile(join(outside, "secret.ron"), orbitRon);
  await symlink(join(outside, "secret.ron"), join(root, "escape.ron"));
  await symlink(outside, join(root, "escape-dir"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

/** Decode one tool reply, failing with its text when the tool refused. */
function bodyOf(reply, expected = true) {
  const text = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
  const body = JSON.parse(text);
  const succeeded = reply.isError !== true && body.ok === true;
  assert.equal(succeeded, expected, text);
  return body;
}

/** Run one scripted session against a real standalone server process. */
async function session(env, script) {
  const server = await openMcpServer({ env });
  try {
    return await script(server);
  } finally {
    await server.close();
  }
}

describe("a shared project root across standalone processes", () => {
  test("a saved project and a stored clip reopen in later processes", async () => {
    const entry = await session({ [PROJECT_ROOT]: root }, async (first) => {
      const opened = bodyOf(
        await first.callRaw("animator_project", { operation: "open", path: "orbit.ron" }),
      );
      assert.equal(opened.revision, 0);
      assert.equal(opened.format, "ron");
      assert.equal(opened.path, "orbit.ron");
      assert.equal(opened.root, root);

      const saved = bodyOf(
        await first.callRaw("animator_motion_library", {
          action: "save",
          base_revision: 0,
          label: "Orbit Wave",
          clip: "wave",
          file_name: "orbit-wave.ron",
        }),
      );
      assert.equal(saved.entry.label, "Orbit Wave");
      assert.equal(saved.entry.clip_id, "wave");
      assert.equal(saved.entry.source_file_name, "orbit-wave.ron");

      const project = bodyOf(
        await first.callRaw("animator_project", {
          operation: "save",
          path: "export/orbit.json",
          base_revision: 0,
          create: true,
        }),
      );
      assert.equal(project.format, "json");
      assert.equal(project.created, true);
      assert.equal(project.revision, 0);
      const onDisk = await readFile(join(root, "export/orbit.json"));
      assert.equal(project.sha256, createHash("sha256").update(onDisk).digest("hex"));
      return saved.entry;
    });

    await session({ [PROJECT_ROOT]: root }, async (second) => {
      const listed = bodyOf(await second.callRaw("animator_motion_library", { action: "list" }));
      assert.equal(listed.total, 1);
      assert.deepEqual(listed.entries[0], entry);

      const read = bodyOf(
        await second.callRaw("animator_motion_library", {
          action: "read",
          id: entry.id,
          include_document: true,
        }),
      );
      assert.equal(read.document.file_name, "orbit-wave.ron");
      assert.ok(read.document.ron.includes("wave"), "the stored text is the project document");

      const reopened = bodyOf(
        await second.callRaw("animator_project", { operation: "open", path: "export/orbit.json" }),
      );
      assert.equal(reopened.format, "json");
      assert.equal(reopened.revision, 0);

      // The Orbit rig carries an active IK constraint, so the transfer names
      // the documented target-stack switch instead of failing the retarget.
      const applied = bodyOf(
        await second.callRaw("animator_motion_library", {
          action: "apply",
          base_revision: 0,
          id: entry.id,
          updated_at: entry.updated_at,
          target_clip: "transferred_wave",
          target_stack: "suppress",
        }),
      );
      assert.equal(applied.clip_id, "transferred_wave");
      assert.equal(applied.revision, 1);

      const resaved = bodyOf(
        await second.callRaw("animator_project", {
          operation: "save",
          base_revision: 1,
          overwrite: true,
        }),
      );
      assert.equal(resaved.path, "export/orbit.json");
      assert.equal(resaved.revision, 1);
      assert.equal(resaved.sha256 !== reopened.sha256, true, "the transfer changed the saved file");
    });

    await session({ [PROJECT_ROOT]: root }, async (third) => {
      bodyOf(await third.callRaw("animator_project", { operation: "open", path: "export/orbit.json" }));
      const inspected = bodyOf(await third.callRaw("animator_inspect", { mode: "snapshot" }));
      assert.ok(
        inspected.document.clips.some((clip) => clip.id === "transferred_wave"),
        JSON.stringify(inspected.document.clips.map((clip) => clip.id)),
      );
      const context = bodyOf(await third.callRaw("animator_project", { operation: "context" }));
      assert.equal(context.loaded, true);
      assert.equal(context.dirty, false);
      assert.equal(context.revision, 0);
    });
  });

  test("both tools refuse an unusable root", async () => {
    for (const value of [undefined, "", "relative/root", join(tmpdir(), "animator-missing-root")]) {
      const env = value === undefined ? {} : { [PROJECT_ROOT]: value };
      await session(env, async (server) => {
        const project = bodyOf(
          await server.callRaw("animator_project", { operation: "context" }),
          false,
        );
        assert.equal(project.error.code, "project_unavailable", String(value));
        const library = bodyOf(
          await server.callRaw("animator_motion_library", { action: "context" }),
          false,
        );
        assert.equal(library.error.code, "library_unavailable", String(value));
      });
    }
  });

  test("the project tool refuses every path outside the configured root", async () => {
    await session({ [PROJECT_ROOT]: root }, async (server) => {
      for (const path of [
        "../outside.ron",
        "export/../../outside.ron",
        join(outside, "secret.ron"),
        "/etc/passwd",
        "C:/windows/win.ini",
        "escape.ron",
        "escape-dir/secret.ron",
      ]) {
        const refused = bodyOf(
          await server.callRaw("animator_project", { operation: "open", path }),
          false,
        );
        assert.equal(refused.error.code, "path_escape", path);
      }
      const missing = bodyOf(
        await server.callRaw("animator_project", { operation: "open", path: "no-such-dir/x.ron" }),
        false,
      );
      assert.equal(missing.error.code, "file_not_found");
      assert.equal(await readFile(join(outside, "secret.ron"), "utf8"), orbitRon);
    });
  });
});
