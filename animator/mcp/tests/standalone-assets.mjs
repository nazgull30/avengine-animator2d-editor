// Standalone project assets through the real WebAssembly store.
//
// Every test owns a temporary project folder below the configured project root,
// a real `createStandalone()` document store and the composed `animator_project`
// plus `animator_assets` tools the stdio server builds. Nothing starts a browser,
// server or network listener: bindings are declarations in `document.textures`,
// byte changes are files under the guarded root, and conversion runs the same
// `convert_image_attachment_to_mesh` command the bridge uses.
//
// Covered: listing declared assets and their file state, binding and rebinding
// with one undoable revision, replacing bytes while keeping the asset id,
// region refusals that leave the previous bytes and revision untouched,
// alpha-extracted mesh conversion and its undo, unbind with and without the
// file, stale revisions, path escapes, explicit WebP limits and unsupported
// bridge actions, persistence across save and reopen, and one actual native
// preview render that must follow the current bytes.

import assert from "node:assert/strict";
import { deflateSync, crc32 } from "node:zlib";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";

import { composeAssets } from "../assets.mjs";
import { decodePng } from "../image-labels.mjs";
import { composeNativePreview } from "../native-preview.mjs";
import { composeScope } from "../scope.mjs";
import { composeProject } from "../project.mjs";
import { createStandalone } from "../standalone.mjs";

const envelope = (result) => JSON.parse(result.content[0].text);
const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "../../crates/image/tests/fixtures");

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const body = Buffer.concat([head.subarray(4), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** Build one 8-bit RGBA PNG with one solid colour. */
function solidPng(width, height, [r, g, b, a]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = [];
  for (let y = 0; y < height; y += 1) {
    raw.push(Buffer.from([0]));
    for (let x = 0; x < width; x += 1) raw.push(Buffer.from([r, g, b, a]));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(raw))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Read one shared WebP fixture without decoding it in the test. */
async function webpFixture(name) {
  return readFile(join(fixtureDir, name));
}

/** One small document with one slot, one image attachment and a texture map. */
function document({ texture = "textures/hero.png", region = null } = {}) {
  return {
    schema_version: 1,
    name: "Asset project",
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        {
          id: "root",
          name: "Root",
          parent: null,
          rest: {
            translation: { x: 0, y: 0 },
            rotation_rad: 0,
            scale: { x: 1, y: 1 },
          },
          local: {
            translation: { x: 0, y: 0 },
            rotation_rad: 0,
            scale: { x: 1, y: 1 },
          },
          length: null,
        },
      ],
    },
    slots: [
      {
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: "body_image",
        draw_order: 0,
      },
    ],
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          {
            slot: "body",
            attachments: [
              {
                id: "body_image",
                name: "Body",
                pivot: {
                  offset: { x: 0, y: 0 },
                  rotation_rad: 0,
                },
                kind: {
                  kind: "image",
                  asset: "hero",
                  region,
                  size: { x: 4, y: 4 },
                },
              },
            ],
          },
        ],
      },
    ],
    default_skin: "default",
    constraints: [],
    layers: [{ id: "base", name: "Base", visible: true, locked: false, mask: null }],
    masks: [],
    clips: [
      {
        id: "hold",
        name: "Hold",
        duration_s: 1,
        looping: false,
        mask: null,
        transform_tracks: [],
        attachment_tracks: [],
        draw_order_tracks: [],
        events: [],
      },
    ],
    poses: [],
    segment_masses: [],
    contact_points: [],
    textures: { hero: texture },
  };
}

describe("standalone project assets", () => {
  let root;
  let tools;
  let env;

  async function projectTools() {
    const store = await createStandalone();
    const withProject = composeProject(store, { mode: "standalone", env });
    return composeAssets(withProject, { mode: "standalone", env });
  }

  async function openProject(content = document()) {
    await writeProjectFile("animator.json", JSON.stringify(content));
    const opened = envelope(
      await tools.call("animator_project", { operation: "open", path: "animator.json" }),
    );
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.revision, 0);
    assert.equal(opened.format, "json");
    return opened;
  }

  async function writeProjectFile(path, content) {
    await writeFile(join(root, path), content);
  }

  async function readProjectFile(path) {
    return readFile(join(root, path));
  }

  before(async () => {
    root = await mkdtemp(join(tmpdir(), "animator-assets-"));
    env = { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    // A fresh project folder per test keeps file and revision state independent.
    await rm(root, { recursive: true, force: true });
    await mkdir(join(root, "textures"), { recursive: true });
    await mkdir(join(root, "source"), { recursive: true });
    await writeFile(join(root, "textures", "hero.png"), solidPng(4, 4, [220, 30, 40, 255]));
    await writeFile(join(root, "source", "big.png"), solidPng(6, 5, [30, 40, 220, 255]));
    await writeFile(join(root, "source", "small.png"), solidPng(2, 2, [20, 200, 60, 255]));
    await writeFile(join(root, "textures", "alt.png"), solidPng(3, 3, [240, 200, 20, 255]));
    await writeProjectFile("animator.json", JSON.stringify(document()));
    tools = await projectTools();
  });

  afterEach(async () => {
    await tools.close();
  });

  test("refuses every asset action before a project file is open", async () => {
    for (const args of [
      { action: "list" },
      { action: "bind", base_revision: 0, asset: "alt", path: "source/alt.png" },
    ]) {
      const body = envelope(await tools.call("animator_assets", args));
      assert.equal(body.ok, false);
      assert.equal(body.error.code, "no_project");
    }
  });

  test("lists declared assets with their file state and header", async () => {
    await openProject();
    const listed = envelope(await tools.call("animator_assets", { action: "list", include_sha256: true }));
    assert.equal(listed.ok, true);
    assert.equal(listed.project, "animator.json");
    assert.equal(listed.total, 1);
    const [hero] = listed.assets;
    assert.equal(hero.asset, "hero");
    assert.equal(hero.path, "textures/hero.png");
    assert.equal(hero.root_path, "textures/hero.png");
    assert.equal(hero.bound, true);
    assert.equal(hero.bytes, (await readProjectFile("textures/hero.png")).length);
    assert.equal(hero.mime, "image/png");
    assert.equal(hero.width, 4);
    assert.equal(hero.height, 4);
    assert.equal(hero.native_preview, true);
    assert.equal(hero.references, 1);
    assert.match(hero.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(listed.unsupported.includes("reference"), true);
  });

  test("binds a new asset as one undoable revision and keeps it on redo", async () => {
    await openProject();
    const bound = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 0,
        asset: "alt",
        path: "textures/alt.png",
      }),
    );
    assert.equal(bound.ok, true, JSON.stringify(bound));
    assert.equal(bound.revision, 1);
    assert.equal(bound.changed, true);
    assert.equal(bound.path, "textures/alt.png");
    assert.equal(bound.width, 3);

    let listed = envelope(await tools.call("animator_assets", { action: "list" }));
    assert.deepEqual(
      listed.assets.map((asset) => asset.asset),
      ["alt", "hero"],
    );
    assert.equal(listed.assets[0].path, "textures/alt.png");

    const undone = envelope(await tools.call("animator_undo", { base_revision: 1 }));
    assert.equal(undone.revision, 2);
    listed = envelope(await tools.call("animator_assets", { action: "list" }));
    assert.deepEqual(
      listed.assets.map((asset) => asset.asset),
      ["hero"],
    );

    const redone = envelope(await tools.call("animator_redo", { base_revision: 2 }));
    assert.equal(redone.revision, 3);
    listed = envelope(await tools.call("animator_assets", { action: "list" }));
    assert.deepEqual(
      listed.assets.map((asset) => asset.asset),
      ["alt", "hero"],
    );
  });

  test("refuses a rebind without rebind and a stale base_revision", async () => {
    await openProject();
    const stale = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 7,
        asset: "alt",
        path: "textures/alt.png",
      }),
    );
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "revision_conflict");
    assert.deepEqual([stale.error.expected, stale.error.actual], [7, 0]);

    const first = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 0,
        asset: "alt",
        path: "textures/alt.png",
      }),
    );
    assert.equal(first.revision, 1);
    const second = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 1,
        asset: "alt",
        path: "source/big.png",
      }),
    );
    assert.equal(second.ok, false);
    assert.equal(second.error.code, "already_bound");
    assert.equal(second.error.path, "textures/alt.png");

    const rebound = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 1,
        asset: "alt",
        path: "source/big.png",
        rebind: true,
      }),
    );
    assert.equal(rebound.ok, true);
    assert.equal(rebound.revision, 2);
    const listed = envelope(await tools.call("animator_assets", { action: "list" }));
    const alt = listed.assets.find((asset) => asset.asset === "alt");
    assert.equal(alt.width, 6);
  });

  test("replaces bytes while keeping the asset id and every reference", async () => {
    await openProject();
    const before = await readProjectFile("textures/hero.png");
    const replaced = envelope(
      await tools.call("animator_assets", {
        action: "replace",
        base_revision: 0,
        asset: "hero",
        source: "source/big.png",
      }),
    );
    assert.equal(replaced.ok, true, JSON.stringify(replaced));
    // A byte replacement is not a document edit, so the revision is unchanged.
    assert.equal(replaced.revision, 0);
    assert.equal(replaced.changed, true);
    assert.equal(replaced.width, 6);
    assert.equal(replaced.height, 5);
    assert.equal(replaced.native_preview, true);
    assert.equal(replaced.sha256, createHash("sha256").update(await readProjectFile("textures/hero.png")).digest("hex"));
    assert.notDeepEqual(await readProjectFile("textures/hero.png"), before);

    const listed = envelope(await tools.call("animator_assets", { action: "list" }));
    const [hero] = listed.assets;
    assert.equal(hero.asset, "hero");
    assert.equal(hero.width, 6);
    assert.equal(hero.references, 1);

    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.document.textures.hero, "textures/hero.png");
  });

  test("refuses a replacement that cannot hold a converted mesh region and changes nothing", async () => {
    await openProject(document({ region: [0, 0, 4, 4] }));
    await writeProjectFile("textures/hero.png", solidPng(4, 4, [220, 30, 40, 255]));
    // Convert the whole image attachment into a mesh at region [0,0,4,4].
    const converted = envelope(
      await tools.call("animator_assets", {
        action: "convert",
        base_revision: 0,
        slot: "body",
        attachment: "body_image",
      }),
    );
    assert.equal(converted.ok, true, JSON.stringify(converted));
    assert.equal(converted.revision, 1);
    assert.equal(converted.mask.width, 4);
    assert.equal(converted.mask.height, 4);
    assert.ok(converted.vertices > 0, JSON.stringify(converted));
    assert.ok(converted.triangles > 0);
    const mesh = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(mesh.document.schema_version, 2);
    const kind = mesh.document.skins[0].slots[0].attachments[0].kind;
    assert.equal(kind.kind, "mesh");
    assert.equal(kind.asset, "hero");
    assert.deepEqual(kind.region, [0, 0, 4, 4]);

    const bytesBefore = await readProjectFile("textures/hero.png");
    const refused = envelope(
      await tools.call("animator_assets", {
        action: "replace",
        base_revision: 1,
        asset: "hero",
        source: "source/small.png",
      }),
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "region_out_of_bounds");
    assert.equal(refused.error.attachment, "body_image");
    assert.deepEqual(refused.error.region, [0, 0, 4, 4]);
    assert.deepEqual(refused.error.image, { width: 2, height: 2 });
    // The failure preserved the bound bytes and the revision exactly.
    assert.deepEqual(await readProjectFile("textures/hero.png"), bytesBefore);
    const after = envelope(await tools.call("animator_assets", { action: "list" }));
    assert.equal(after.revision, 1);
    assert.equal(after.assets[0].width, 4);

    // Undo restores the image attachment byte for byte.
    const undone = envelope(await tools.call("animator_undo", { base_revision: 1 }));
    assert.equal(undone.revision, 2);
    const restored = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(restored.document.skins[0].slots[0].attachments[0].kind.kind, "image");
    assert.equal(restored.document.schema_version, 1);
  });

  test("refuses a locked texture and every aliased declaration before touching bytes", async () => {
    await openProject({
      ...document(),
      locked_assets: ["hero"],
      // A second asset id declares the same file, so replacing either id would
      // rewrite the bytes the lock protects.
      textures: { alt: "textures/hero.png", hero: "textures/hero.png" },
    });
    const bytesBefore = await readProjectFile("textures/hero.png");
    const lockedNames = ["hero", "alt"];
    for (const asset of lockedNames) {
      const refused = envelope(
        await tools.call("animator_assets", {
          action: "replace",
          base_revision: 0,
          asset,
          source: "source/big.png",
        }),
      );
      assert.equal(refused.ok, false, JSON.stringify(refused));
      assert.equal(refused.error.code, "invalid_argument");
      assert.equal(refused.error.asset, "hero");
      assert.match(refused.error.message, /is locked/);
      assert.deepEqual(await readProjectFile("textures/hero.png"), bytesBefore);
    }
    // Deleting the alias file would delete the locked artwork, so the unlink is
    // refused before the declaration or the bytes move.
    const unbound = envelope(
      await tools.call("animator_assets", {
        action: "unbind",
        base_revision: 0,
        asset: "alt",
        remove_file: true,
      }),
    );
    assert.equal(unbound.ok, false, JSON.stringify(unbound));
    assert.equal(unbound.error.code, "invalid_argument");
    assert.equal(unbound.error.asset, "hero");
    assert.deepEqual(await readProjectFile("textures/hero.png"), bytesBefore);
    const listed = envelope(await tools.call("animator_assets", { action: "list" }));
    assert.equal(listed.revision, 0);
    assert.deepEqual(
      listed.assets.map((asset) => asset.asset),
      ["alt", "hero"],
    );

    // No refused call entered the history: the first accepted edit is the step
    // undo returns from, and both declarations and the lock list survive it.
    const bound = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 0,
        asset: "new",
        path: "source/small.png",
      }),
    );
    assert.equal(bound.ok, true, JSON.stringify(bound));
    const undone = envelope(await tools.call("animator_undo", { base_revision: bound.revision }));
    assert.equal(undone.ok, true, JSON.stringify(undone));
    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.revision, undone.revision);
    assert.deepEqual(snapshot.document.textures, {
      alt: "textures/hero.png",
      hero: "textures/hero.png",
    });
    assert.deepEqual(snapshot.document.locked_assets, ["hero"]);
    assert.deepEqual(await readProjectFile("textures/hero.png"), bytesBefore);
  });

  test("converts an explicit image region from alpha coverage", async () => {
    await openProject(document({ region: [1, 1, 2, 2] }));
    const converted = envelope(
      await tools.call("animator_assets", {
        action: "convert",
        base_revision: 0,
        slot: "body",
        attachment: "body_image",
        threshold: 0.4,
        grid_step: 1,
      }),
    );
    assert.equal(converted.ok, true, JSON.stringify(converted));
    assert.deepEqual(converted.mask, { width: 2, height: 2 });
    assert.deepEqual(converted.region, [1, 1, 2, 2]);
    assert.ok(converted.vertices > 0);
    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    const kind = snapshot.document.skins[0].slots[0].attachments[0].kind;
    assert.equal(kind.kind, "mesh");
    assert.deepEqual(kind.region, [1, 1, 2, 2]);
  });

  test("lists, binds, replaces and converts a static WebP asset to a contour mesh", async () => {
    await openProject();
    await writeProjectFile("textures/hero.webp", await webpFixture("lossless_alpha.webp"));
    const replaced = envelope(
      await tools.call("animator_assets", {
        action: "replace",
        base_revision: 0,
        asset: "hero",
        source: "textures/hero.webp",
      }),
    );
    assert.equal(replaced.ok, true, JSON.stringify(replaced));
    assert.equal(replaced.mime, "image/webp");
    assert.deepEqual({ width: replaced.width, height: replaced.height }, { width: 4, height: 3 });
    assert.equal(replaced.native_preview, true);
    assert.equal(replaced.note, undefined);
    const listed = envelope(await tools.call("animator_assets", { action: "list" }));
    assert.equal(listed.assets[0].native_preview, true);
    assert.equal(listed.assets[0].mime, "image/webp");
    assert.deepEqual([listed.assets[0].width, listed.assets[0].height], [4, 3]);
    assert.equal(listed.assets[0].note, undefined);

    const bound = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 0,
        asset: "alt",
        path: "textures/hero.webp",
      }),
    );
    assert.equal(bound.ok, true, JSON.stringify(bound));
    assert.equal(bound.mime, "image/webp");
    assert.equal(bound.native_preview, true);

    const converted = envelope(
      await tools.call("animator_assets", {
        action: "convert",
        base_revision: 1,
        slot: "body",
        attachment: "body_image",
        threshold: 0.4,
        grid_step: 1,
      }),
    );
    assert.equal(converted.ok, true, JSON.stringify(converted));
    assert.deepEqual(converted.mask, { width: 4, height: 3 });
    assert.ok(converted.vertices > 0);
    const snapshot = envelope(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.equal(snapshot.document.skins[0].slots[0].attachments[0].kind.kind, "mesh");

    const unbound = envelope(
      await tools.call("animator_assets", {
        action: "convert",
        base_revision: 2,
        slot: "body",
        attachment: "missing",
      }),
    );
    assert.equal(unbound.error.code, "unknown_id");
  });

  test("refuses invalid static WebP replacements without touching the bound bytes", async () => {
    await openProject();
    const before = await readProjectFile("textures/hero.png");
    for (const [name, code] of [
      ["animated.webp", "animated"],
      ["truncated_lossy.webp", "truncated"],
      ["oversized_header.webp", "dimensions_too_large"],
      ["oversized_pixels.webp", "dimensions_too_large"],
    ]) {
      await writeProjectFile(`source/${name}`, await webpFixture(name));
      const refused = envelope(
        await tools.call("animator_assets", {
          action: "replace",
          base_revision: 0,
          asset: "hero",
          source: `source/${name}`,
        }),
      );
      assert.equal(refused.ok, false, name);
      assert.equal(refused.error.code, code, name);
      assert.equal(refused.revision, 0, name);
    }
    assert.deepEqual(await readProjectFile("textures/hero.png"), before);
  });

  test("answers bridge-only actions with an explicit unsupported operation", async () => {
    await openProject();
    for (const action of ["export", "import", "reference", "clear_reference", "read", "write", "finish", "cancel"]) {
      const body = envelope(await tools.call("animator_assets", { action }));
      assert.equal(body.ok, false, action);
      assert.equal(body.error.code, "unsupported_operation", action);
      assert.equal(body.error.mode, "standalone");
      assert.deepEqual(body.error.supported, ["list", "bind", "replace", "unbind", "convert"]);
    }
  });

  test("keeps paths inside the configured project root", async () => {
    await openProject();
    for (const path of ["/etc/passwd", "../outside.png", "textures/../../outside.png", "C:/hero.png"]) {
      const body = envelope(
        await tools.call("animator_assets", {
          action: "bind",
          base_revision: 0,
          asset: "alt",
          path,
        }),
      );
      assert.equal(body.ok, false, path);
      assert.ok(["path_escape", "invalid_argument"].includes(body.error.code), JSON.stringify(body));
    }
    const missing = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 0,
        asset: "alt",
        path: "source/missing.png",
      }),
    );
    assert.equal(missing.error.code, "file_not_found");
    const unsupported = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 0,
        asset: "alt",
        path: "source/hero.gif",
      }),
    );
    assert.equal(unsupported.error.code, "unsupported_format");
  });

  test("unbinds without and with the file, refusing a shared path", async () => {
    await openProject();
    await tools.call("animator_assets", {
      action: "bind",
      base_revision: 0,
      asset: "alt",
      path: "textures/alt.png",
    });
    const removed = envelope(
      await tools.call("animator_assets", { action: "unbind", base_revision: 1, asset: "alt" }),
    );
    assert.equal(removed.ok, true, JSON.stringify(removed));
    assert.equal(removed.revision, 2);
    assert.equal(removed.file_removed, false);
    assert.equal((await readProjectFile("textures/alt.png")).length > 0, true);

    const reAdded = envelope(
      await tools.call("animator_assets", {
        action: "bind",
        base_revision: 2,
        asset: "alt",
        path: "textures/alt.png",
        rebind: true,
      }),
    );
    assert.equal(reAdded.ok, true);
    const deleted = envelope(
      await tools.call("animator_assets", {
        action: "unbind",
        base_revision: 3,
        asset: "alt",
        remove_file: true,
      }),
    );
    assert.equal(deleted.ok, true, JSON.stringify(deleted));
    assert.equal(deleted.file_removed, true);
    await assert.rejects(readProjectFile("textures/alt.png"), { code: "ENOENT" });

    // A shared path is refused before the declaration changes.
    await tools.call("animator_assets", {
      action: "bind",
      base_revision: 4,
      asset: "alt",
      path: "textures/hero.png",
    });
    const shared = envelope(
      await tools.call("animator_assets", {
        action: "unbind",
        base_revision: 5,
        asset: "alt",
        remove_file: true,
      }),
    );
    assert.equal(shared.ok, false);
    assert.equal(shared.error.code, "shared_path");
    assert.deepEqual(shared.error.assets, ["hero"]);
    const listed = envelope(await tools.call("animator_assets", { action: "list" }));
    assert.deepEqual(
      listed.assets.map((asset) => asset.asset),
      ["alt", "hero"],
    );
  });

  test("preserves declarations and bytes across save and reopen", async () => {
    await openProject();
    await tools.call("animator_assets", {
      action: "bind",
      base_revision: 0,
      asset: "alt",
      path: "textures/alt.png",
    });
    const saved = envelope(
      await tools.call("animator_project", { operation: "save", base_revision: 1, path: "animator.json" }),
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const written = JSON.parse(await readFile(join(root, "animator.json"), "utf8"));
    assert.deepEqual(written.textures, { hero: "textures/hero.png", alt: "textures/alt.png" });

    const reopened = envelope(await tools.call("animator_project", { operation: "open", path: "animator.json" }));
    assert.equal(reopened.ok, true);
    assert.equal(reopened.revision, 0);
    const listed = envelope(await tools.call("animator_assets", { action: "list" }));
    assert.deepEqual(
      listed.assets.map((asset) => asset.asset),
      ["alt", "hero"],
    );
    assert.equal(listed.assets[0].bound, true);
    assert.equal(listed.assets[1].bound, true);
  });
  test("a fresh stdio process reopens the saved project and lists the same assets", async () => {
    // One process binds and saves; a second, independent server process reads the
    // same files. Nothing crosses them in memory, so this is the reopen a user
    // gets after a restart.
    const server = join(dirname(fileURLToPath(import.meta.url)), "..", "server.mjs");
    const run = (calls) => {
      const lines = [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "assets-reopen", version: "1" } },
        }),
        ...calls.map(([id, name, args]) =>
          JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
        ),
      ].join("\n");
      const env = { ...process.env, AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
      delete env.AVENGINE_ANIMATOR_MCP_BRIDGE;
      const result = spawnSync(process.execPath, [server], {
        input: `${lines}\n`,
        encoding: "utf8",
        env,
        timeout: 60_000,
      });
      assert.equal(result.status, 0, result.stderr);
      const bodies = new Map();
      for (const line of result.stdout.trim().split("\n")) {
        const message = JSON.parse(line);
        if (message.id === 0) continue;
        bodies.set(message.id, JSON.parse(message.result.content[0].text));
      }
      return bodies;
    };

    await writeProjectFile("textures/alt.webp", await webpFixture("lossy_alpha.webp"));
    const first = run([
      [1, "animator_project", { operation: "open", path: "animator.json" }],
      [2, "animator_assets", { action: "bind", base_revision: 0, asset: "alt", path: "textures/alt.webp" }],
      [3, "animator_project", { operation: "save", base_revision: 1, path: "animator.json" }],
    ]);
    assert.equal(first.get(1).ok, true, JSON.stringify(first.get(1)));
    assert.equal(first.get(2).ok, true, JSON.stringify(first.get(2)));
    assert.equal(first.get(2).mime, "image/webp");
    assert.equal(first.get(2).native_preview, true);
    assert.equal(first.get(3).ok, true, JSON.stringify(first.get(3)));

    const saved = JSON.parse(await readFile(join(root, "animator.json"), "utf8"));
    assert.deepEqual(saved.textures, { hero: "textures/hero.png", alt: "textures/alt.webp" });
    const altBytes = await readFile(join(root, "textures/alt.webp"));

    const second = run([
      [1, "animator_project", { operation: "open", path: "animator.json" }],
      [2, "animator_assets", { action: "list", include_sha256: true }],
    ]);
    assert.equal(second.get(1).revision, 0);
    const listed = second.get(2);
    assert.equal(listed.ok, true, JSON.stringify(listed));
    assert.deepEqual(listed.assets.map((asset) => asset.asset), ["alt", "hero"]);
    assert.equal(listed.assets[0].bound, true);
    assert.equal(listed.assets[0].bytes, altBytes.length);
    assert.equal(listed.assets[0].mime, "image/webp");
    assert.deepEqual([listed.assets[0].width, listed.assets[0].height], [8, 8]);
    assert.equal(listed.assets[0].native_preview, true);
    assert.equal(listed.assets[0].note, undefined);
    assert.equal(listed.assets[0].sha256, createHash("sha256").update(altBytes).digest("hex"));
    assert.equal(listed.assets[1].native_preview, true);
  });

  test("strict scoped editing refuses asset writes and lists without touching bytes", async () => {
    const strictEnv = { ...env, AVENGINE_ANIMATOR_MCP_SCOPED_EDITING: "1" };
    const store = await createStandalone();
    const strictTools = composeAssets(
      composeProject(composeScope(store, { mode: "standalone", env: strictEnv }), {
        mode: "standalone",
        env: strictEnv,
      }),
      { mode: "standalone", env: strictEnv },
    );
    try {
      const opened = envelope(
        await strictTools.call("animator_project", { operation: "open", path: "animator.json" }),
      );
      assert.equal(opened.ok, true, JSON.stringify(opened));
      const heroBytes = await readFile(join(root, "textures/hero.png"));
      const listed = envelope(await strictTools.call("animator_assets", { action: "list" }));
      assert.equal(listed.ok, true, JSON.stringify(listed));

      for (const args of [
        { action: "bind", base_revision: 0, asset: "alt", path: "textures/alt.png" },
        { action: "replace", base_revision: 0, asset: "hero", source: "textures/alt.png" },
        { action: "unbind", base_revision: 0, asset: "hero", remove_file: true },
        { action: "convert", base_revision: 0, slot: "body", attachment: "body_image" },
      ]) {
        const refused = envelope(await strictTools.call("animator_assets", args));
        assert.equal(refused.ok, false, `${args.action} must be refused`);
        assert.equal(refused.error.code, "unscoped_write");
        assert.equal(refused.error.action, args.action);
        assert.equal(refused.revision, undefined, "a strict refusal precedes any snapshot");
      }
      // The refusal changed neither the file nor the declaration nor the revision.
      assert.deepEqual(await readFile(join(root, "textures/hero.png")), heroBytes);
      assert.equal((await readFile(join(root, "textures/alt.png"))).length > 0, true);
      const snapshot = envelope(await strictTools.call("animator_inspect", { mode: "snapshot" }));
      assert.deepEqual(snapshot.document.textures, { hero: "textures/hero.png" });
      assert.equal(snapshot.revision, 0);
    } finally {
      await strictTools.close();
    }
  });
});

describe("standalone native preview follows the bound bytes", () => {
  let root;
  let tools;
  let env;

  before(async () => {
    const binary = process.env.AVENGINE_ANIMATOR_NATIVE_PREVIEW;
    if (typeof binary !== "string" || binary.length === 0) return;
    root = await mkdtemp(join(tmpdir(), "animator-assets-native-"));
    await mkdir(join(root, "textures"), { recursive: true });
    await mkdir(join(root, "source"), { recursive: true });
    await writeFile(join(root, "textures", "hero.png"), solidPng(4, 4, [220, 30, 40, 255]));
    await writeFile(join(root, "animator.json"), JSON.stringify(document()));
    env = {
      AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root,
      AVENGINE_ANIMATOR_NATIVE_PREVIEW: binary,
      AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: root,
    };
    const store = await createStandalone();
    const withProject = composeProject(store, { mode: "standalone", env });
    const withPreview = composeNativePreview(withProject, { mode: "standalone", env });
    tools = composeAssets(withPreview, { mode: "standalone", env });
  });

  after(async () => {
    if (tools !== undefined) await tools.close();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  test("renders the current bytes after a replacement", async (context) => {
    if (tools === undefined) {
      context.skip("set AVENGINE_ANIMATOR_NATIVE_PREVIEW to a built sidecar binary");
      return;
    }
    const opened = envelope(await tools.call("animator_project", { operation: "open", path: "animator.json" }));
    assert.equal(opened.ok, true, JSON.stringify(opened));

    async function render() {
      const result = await tools.call("animator_native_preview", {
        project: ".",
        clip: "hold",
        times_s: [0],
        cell_width: 128,
        cell_height: 128,
        columns: 1,
      });
      assert.equal(result.isError, false, JSON.stringify(envelope(result)));
      const image = result.content.find((item) => item.type === "image");
      assert.ok(image !== undefined, "native preview returned no image");
      return decodePng(Buffer.from(image.data, "base64"));
    }

    const before = await render();
    const center = (before.height / 2) * before.width + before.width / 2;
    const at = center * 4;
    assert.ok(before.pixels[at] > before.pixels[at + 2], "the first render is the red hero");

    await writeFile(join(root, "source", "blue.png"), solidPng(6, 5, [30, 40, 220, 255]));
    const replaced = envelope(
      await tools.call("animator_assets", {
        action: "replace",
        base_revision: 0,
        asset: "hero",
        source: "source/blue.png",
      }),
    );
    assert.equal(replaced.ok, true, JSON.stringify(replaced));
    assert.equal(replaced.width, 6);

    const after = await render();
    const afterAt = (after.height / 2) * after.width + after.width / 2;
    const pixel = afterAt * 4;
    assert.ok(after.pixels[pixel + 2] > after.pixels[pixel], "the render follows the replaced blue bytes");
  });
});
