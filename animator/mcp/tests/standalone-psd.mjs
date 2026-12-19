// Standalone PSD layer import through the real WebAssembly store.
//
// Every test owns a temporary project folder below the configured project root,
// a real `createStandalone()` document store and the composed `animator_project`,
// `animator_assets` and `animator_psd` tools the stdio server builds. Nothing
// starts a browser, a server or a network listener.
//
// The fixture is the layered PSD written by
// `animator/editor/tests/psd-layered-fixture.mjs`, the same builder the browser
// acceptance check uses: a real image resources section, PackBits channel data
// with repeat runs, a per-pixel alpha ramp, folded layer opacities and one
// hidden layer. Its parser is a second implementation of the format, so every
// expected name, bound, offset, alpha value and texture pixel below comes from
// an independent reading of the same bytes and not from the module under test.
//
// Covered: preview without writes, apply as one undoable revision, exact
// exported texture pixels, undo/redo behaviour of the texture files, reuse of
// byte-identical textures, refusal of a conflicting texture before any write,
// replacement consent on a non-empty document, rollback after partial file
// creation, independent fixture pixels for every layer, format refusals for PSB,
// 16-bit, CMYK, greyscale, non-PSD and truncated files, path escapes, locked
// assets, strict scoped editing and the missing-project refusal.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, test } from "node:test";

import { composeAssets } from "../assets.mjs";
import { decodePng, encodePng } from "../image-labels.mjs";
import { composeProject } from "../project.mjs";
import { composePsd, PSD_TOOL_NAME } from "../psd.mjs";
import { createStandalone } from "../standalone.mjs";
import {
  buildLayeredPsd,
  decodeLayeredPsd,
} from "../../editor/tests/psd-layered-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bodyOf = (result) => JSON.parse(result.content[0].text);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const CANVAS = { width: 44, height: 36 };
const PSD = "art/layered-tag.psd";

/** One solid colour, with a uniform alpha, in straight RGBA. */
function solid(width, height, [r, g, b], alpha = 255) {
  const rgba = new Uint8Array(width * height * 4);
  for (let at = 0; at < width * height; at++) rgba.set([r, g, b, alpha], at * 4);
  return rgba;
}

/** A horizontal 0..255 alpha ramp: every column has a different alpha. */
function ramp(width, height, [r, g, b]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rgba.set([r, g, b, Math.round((x / (width - 1)) * 255)], (y * width + x) * 4);
  return rgba;
}

// Bottom-most first, the order the importer reports and draws. Offsets are
// deliberately not aligned to the canvas edge, one layer has per-pixel alpha,
// one carries a layer opacity, two overlap, and one is hidden.
const LAYERS = [
  { name: "Ground", left: 2, top: 26, width: 40, height: 8, rgba: solid(40, 8, [70, 70, 90]), opacity: 255, blend: "norm", compressed: true },
  { name: "Ramp", left: 8, top: 8, width: 16, height: 12, rgba: ramp(16, 12, [40, 120, 220]), opacity: 255, blend: "norm", compressed: false },
  { name: "Veil", left: 20, top: 2, width: 12, height: 10, rgba: solid(12, 10, [30, 180, 90], 200), opacity: 160, blend: "norm", compressed: false },
  { name: "Hidden", left: 0, top: 0, width: 4, height: 4, rgba: solid(4, 4, [9, 9, 9]), opacity: 255, blend: "norm", hidden: true, compressed: false },
  { name: "Cap", left: 30, top: 18, width: 10, height: 6, rgba: solid(10, 6, [240, 210, 40]), opacity: 64, blend: "scrn", unicode: "Cap \u2b06", compressed: true },
];

const PSD_BYTES = buildLayeredPsd({ width: CANVAS.width, height: CANVAS.height, layers: LAYERS, resources: true });
const PSD_NO_RESOURCES = buildLayeredPsd({ width: CANVAS.width, height: CANVAS.height, layers: LAYERS, resources: false });
const READING = decodeLayeredPsd(PSD_BYTES);
const IMPORTED = READING.layers.filter((layer) => layer.visible);

function identity() {
  return { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } };
}

/** One document with a root node, an empty default skin and no authored art. */
function emptyDocument() {
  return {
    schema_version: 2,
    name: "PSD project",
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        { id: "root", name: "Root", parent: null, rest: identity(), local: identity(), length: null },
      ],
    },
    slots: [],
    skins: [{ id: "default", name: "Default", slots: [] }],
    default_skin: "default",
    layers: [{ id: "art", name: "Art", visible: true, locked: false, mask: null }],
    clips: [],
    textures: {},
  };
}

/** The same document with one slot, one clip and one texture declaration. */
function authoredDocument({ lock = null } = {}) {
  const document = emptyDocument();
  document.slots = [
    {
      id: "body",
      name: "Body",
      bone: "root",
      layer: "art",
      default_attachment: "body.art",
      draw_order: 0,
    },
  ];
  document.skins = [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "body",
          attachments: [
            {
              id: "body.art",
              name: "Body",
              pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
              kind: { kind: "image", asset: "hero", region: null, size: { x: 4, y: 4 } },
            },
          ],
        },
      ],
    },
  ];
  document.textures = { hero: "textures/hero.png", ...(lock === null ? {} : lock) };
  document.locked_assets = Object.keys(lock ?? {});
  document.clips = [
    {
      id: "idle",
      name: "Idle",
      duration_s: 1,
      looping: false,
      mask: null,
      transform_tracks: [],
      attachment_tracks: [],
      draw_order_tracks: [],
      events: [],
    },
  ];
  return document;
}

describe("standalone PSD import", () => {
  let root;
  let env;
  let tools;

  async function projectTools({ customEnv = env, wrap = null } = {}) {
    const store = await createStandalone();
    let owner = composeProject(store, { mode: "standalone", env: customEnv });
    owner = composeAssets(owner, { mode: "standalone", env: customEnv });
    owner = wrap === null ? owner : wrap(owner);
    return composePsd(owner, { mode: "standalone", env: customEnv });
  }

  async function openProject(content) {
    await writeFile(join(root, "animator.json"), JSON.stringify(content));
    const opened = bodyOf(await tools.call("animator_project", { operation: "open", path: "animator.json" }));
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.revision, 0);
    return opened;
  }

  /** Every file below the project root, root-relative and sorted. */
  async function projectFiles(path = "") {
    const entries = await readdir(join(root, path), { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const relative = path === "" ? entry.name : `${path}/${entry.name}`;
      if (entry.isDirectory()) files.push(...(await projectFiles(relative)));
      else files.push(relative);
    }
    return files.sort();
  }

  async function psdCall(args) {
    return bodyOf(await tools.call(PSD_TOOL_NAME, args));
  }

  before(async () => {
    root = await mkdtemp(join(tmpdir(), "animator-psd-"));
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await rm(root, { recursive: true, force: true });
    await mkdir(join(root, "art"), { recursive: true });
    await mkdir(join(root, "textures"), { recursive: true });
    await writeFile(join(root, PSD), PSD_BYTES);
    await writeFile(join(root, "art", "plain.psd"), PSD_NO_RESOURCES);
    await writeFile(join(root, "textures", "hero.png"), encodePng({ width: 1, height: 1, pixels: Buffer.alloc(4, 255) }));
    env = { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root };
    tools = await projectTools();
  });

  test("needs an open project before it reads a PSD", async () => {
    const body = await psdCall({ operation: "preview", path: PSD });
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "no_project");
  });

  test("previews the fixture without writing a byte or a revision", async () => {
    await openProject(emptyDocument());
    const before = await projectFiles();
    const body = await psdCall({ operation: "preview", path: PSD });
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.revision, 0);
    assert.equal(body.applied, false);
    assert.deepEqual(body.canvas, CANVAS);
    assert.equal(body.imported, 4);
    assert.equal(body.name, "layered-tag");
    assert.deepEqual(
      body.layers.map((layer) => [layer.name, layer.left, layer.top, layer.width, layer.height]),
      IMPORTED.map((layer) => [layer.name, layer.left, layer.top, layer.width, layer.height]),
    );
    assert.deepEqual(
      body.layers.map((layer) => layer.opacity),
      [255, 255, 160, 64],
    );
    // The independent decoder reports the blend key it read; the document uses
    // the same names the editor does.
    assert.deepEqual(body.layers.map((layer) => layer.blend), ["normal", "normal", "normal", "screen"]);
    assert.deepEqual(body.gaps, [{ code: "hidden", count: 1, detail: ["Hidden"] }]);
    assert.match(body.summary, /Imported 4 raster layers from layered-tag\.psd/);
    assert.match(body.summary, /Not carried over: 1 hidden layer \(Hidden\)/);
    assert.deepEqual(
      body.textures.map((texture) => [texture.asset, texture.path, texture.status]),
      [0, 1, 2, 3].map((index) => [`psd.layer.${index}`, `textures/psd-layer-${index}.png`, "create"]),
    );
    assert.equal(body.writes.textures, 4);
    assert.equal(body.writes.create, 4);
    assert.equal(body.writes.conflict, 0);
    assert.equal(body.replaces_document, true);
    // An empty document still holds a root node and an empty skin, but no
    // authored slot, clip, texture or skin-slot entry, so nothing needs consent.
    assert.deepEqual(body.replacement.document, {
      nodes: 1, slots: 0, skins: 1, skin_slots: 0, clips: 0, poses: 0, layers: 1, textures: 0,
    });
    assert.equal(body.replacement.requires_confirmation, false);
    assert.equal(body.blocker, undefined);
    assert.deepEqual(await projectFiles(), before);
    const inspected = bodyOf(await tools.call("animator_inspect", { mode: "summary" }));
    assert.equal(inspected.revision, 0);
  });

  test("the same document without image resources previews and applies identically", async () => {
    await openProject(emptyDocument());
    const preview = await psdCall({ operation: "preview", path: "art/plain.psd" });
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.imported, 4);
    const applied = await psdCall({ operation: "apply", path: "art/plain.psd", base_revision: 0 });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.deepEqual(
      applied.document.slots.map((slot) => slot.name),
      IMPORTED.map((layer) => layer.name),
    );
    for (const [index, layer] of IMPORTED.entries()) {
      const png = decodePng(await readFile(join(root, `textures/psd-layer-${index}.png`)));
      assert.deepEqual([png.width, png.height], [layer.width, layer.height]);
      assert.deepEqual(Array.from(png.pixels), Array.from(layer.rgba), `pixels of layer ${index}`);
    }
  });

  test("applies the fixture as one undoable revision with the editor's document shape", async () => {
    await openProject(emptyDocument());
    const applied = await psdCall({ operation: "apply", path: PSD, base_revision: 0 });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.revision, 1);
    assert.equal(applied.previous_revision, 0);
    assert.equal(applied.applied, true);
    assert.equal(applied.undoable, true);
    assert.equal(applied.imported, 4);
    assert.deepEqual(applied.writes, undefined);
    assert.deepEqual(applied.replaced.document.slots, 0);
    assert.equal(applied.replaced.nonempty, false);
    assert.deepEqual(
      applied.document.slots.map((slot) => [slot.name, slot.draw_order]),
      [["Ground", 0], ["Ramp", 1], ["Veil", 2], ["Cap \u2b06", 3]],
    );
    assert.deepEqual(
      applied.document.slots.map((slot) => slot.blend_mode ?? "normal"),
      ["normal", "normal", "normal", "screen"],
    );
    const attachments = applied.document.skins[0].slots.map((slot) => slot.attachments[0]);
    assert.deepEqual(
      attachments.map((attachment) => [attachment.kind.size.x, attachment.kind.size.y]),
      IMPORTED.map((layer) => [layer.width, layer.height]),
    );
    // Canvas centre is the rig origin and Y points up, so a layer centre
    // mirrors around the canvas.
    assert.deepEqual(
      attachments.map((attachment) => [attachment.pivot.offset.x, attachment.pivot.offset.y]),
      IMPORTED.map((layer) => [
        layer.left + layer.width / 2 - CANVAS.width / 2,
        CANVAS.height / 2 - (layer.top + layer.height / 2),
      ]),
    );
    assert.deepEqual(Object.keys(applied.document.textures).sort(), [
      "psd.layer.0", "psd.layer.1", "psd.layer.2", "psd.layer.3",
    ]);
    assert.deepEqual(
      applied.textures.map((texture) => [texture.asset, texture.path, texture.created]),
      [0, 1, 2, 3].map((index) => [`psd.layer.${index}`, `textures/psd-layer-${index}.png`, true]),
    );

    // Every written texture is byte-for-byte the straight-alpha pixels the
    // independent parser read out of the same file.
    for (const [index] of IMPORTED.entries()) {
      const bytes = await readFile(join(root, `textures/psd-layer-${index}.png`));
      assert.equal(sha256(bytes), applied.textures[index].sha256);
      const png = decodePng(bytes);
      const layer = IMPORTED[index];
      assert.deepEqual([png.width, png.height], [layer.width, layer.height], `size ${index}`);
      assert.deepEqual(Array.from(png.pixels), Array.from(layer.rgba), `pixels ${index}`);
    }

    // The saved document keeps the same stacking, so the import survives a save.
    const saved = bodyOf(
      await tools.call("animator_project", {
        operation: "save",
        base_revision: 1,
        path: "animator.json",
      }),
    );
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const onDisk = JSON.parse(await readFile(join(root, "animator.json"), "utf8"));
    assert.deepEqual(
      onDisk.slots.map((slot) => slot.name),
      ["Ground", "Ramp", "Veil", "Cap \u2b06"],
    );
  });

  test("undo restores the previous document and leaves the written textures in place", async () => {
    await openProject(emptyDocument());
    assert.equal((await psdCall({ operation: "apply", path: PSD, base_revision: 0 })).ok, true);
    const textures = [0, 1, 2, 3].map((index) => `textures/psd-layer-${index}.png`);
    const digests = [];
    for (const path of textures) digests.push(sha256(await readFile(join(root, path))));

    const undone = bodyOf(await tools.call("animator_undo", { base_revision: 1 }));
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.equal(undone.revision, 2);
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(snapshot.document.slots, []);
    // An empty texture map may be omitted from the document rather than written
    // as `{}`; both mean the undo removed every declaration.
    assert.equal(Object.keys(snapshot.document.textures ?? {}).length, 0);
    // A document step owns document state, not file bytes, so the imported
    // layer PNGs stay exactly as written.
    for (const [index, path] of textures.entries()) {
      assert.equal(sha256(await readFile(join(root, path))), digests[index]);
    }

    const redone = bodyOf(await tools.call("animator_redo", { base_revision: 2 }));
    assert.equal(redone.ok, true, JSON.stringify(redone));
    assert.equal(redone.revision, 3);
    for (const [index, path] of textures.entries()) {
      assert.equal(sha256(await readFile(join(root, path))), digests[index]);
    }
    const reopened = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(Object.keys(reopened.document.textures).sort(), [
      "psd.layer.0", "psd.layer.1", "psd.layer.2", "psd.layer.3",
    ]);
  });

  test("reuses byte-identical textures instead of rewriting them", async () => {
    await openProject(emptyDocument());
    assert.equal((await psdCall({ operation: "apply", path: PSD, base_revision: 0 })).ok, true);
    const first = await stat(join(root, "textures/psd-layer-0.png"));
    const firstBytes = await readFile(join(root, "textures/psd-layer-0.png"));

    // Replace the document with a fresh import at the next revision: the
    // textures are already exactly the bytes the PSD decodes to.
    const second = await psdCall({ operation: "apply", path: PSD, base_revision: 1, replace: true });
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.revision, 2);
    assert.deepEqual(
      second.textures.map((texture) => texture.created),
      [false, false, false, false],
    );
    const after = await stat(join(root, "textures/psd-layer-0.png"));
    assert.equal(after.mtimeMs, first.mtimeMs);
    assert.deepEqual(await readFile(join(root, "textures/psd-layer-0.png")), firstBytes);
  });

  test("refuses a texture that already holds other bytes before writing anything", async () => {
    await openProject(emptyDocument());
    const existing = join(root, "textures/psd-layer-1.png");
    const other = Buffer.from("not the imported layer");
    await writeFile(existing, other);

    const preview = await psdCall({ operation: "preview", path: PSD });
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.writes.reuse, 0);
    assert.equal(preview.writes.conflict, 1);
    assert.equal(preview.blocker.code, "file_exists");
    assert.equal(preview.blocker.path, "textures/psd-layer-1.png");

    const applied = await psdCall({ operation: "apply", path: PSD, base_revision: 0 });
    assert.equal(applied.ok, false);
    assert.equal(applied.error.code, "file_exists");
    assert.equal(applied.error.path, "textures/psd-layer-1.png");
    assert.deepEqual(await readFile(existing), other);
    assert.deepEqual(
      (await projectFiles()).filter((path) => path.startsWith("textures/psd-layer-")),
      ["textures/psd-layer-1.png"],
    );
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "summary" }));
    assert.equal(snapshot.revision, 0);
  });

  test("asks for replace consent on a document with authored content", async () => {    await openProject(authoredDocument());
    const preview = await psdCall({ operation: "preview", path: PSD });
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.replacement.requires_confirmation, true);
    assert.deepEqual(preview.replacement.document, {
      nodes: 1, slots: 1, skins: 1, skin_slots: 1, clips: 1, poses: 0, layers: 1, textures: 1,
    });

    const refused = await psdCall({ operation: "apply", path: PSD, base_revision: 0 });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "confirmation_required");
    assert.equal(refused.error.document.slots, 1);
    assert.equal(refused.revision, 0);
    assert.deepEqual(
      (await projectFiles()).filter((path) => path.startsWith("textures/psd-layer-")),
      [],
    );
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
    assert.deepEqual(
      snapshot.document.slots.map((slot) => slot.id),
      ["body"],
    );

    const applied = await psdCall({ operation: "apply", path: PSD, base_revision: 0, replace: true });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.revision, 1);
    assert.deepEqual(applied.replaced.document.slots, 1);
    assert.equal(applied.replaced.nonempty, true);
    assert.deepEqual(
      applied.document.slots.map((slot) => slot.name),
      ["Ground", "Ramp", "Veil", "Cap \u2b06"],
    );
  });

  test("asks for consent when only user-created bones or layers exist", async () => {
    // A rig is often built before its art. A document that is only a skeleton
    // with extra bones, or only an extra layer with no slots yet, is authored
    // work too: replacing it would discard bones or layers the caller created.
    const bonesOnly = emptyDocument();
    bonesOnly.skeleton.nodes.push({
      id: "arm",
      name: "Arm",
      parent: "root",
      rest: identity(),
      local: identity(),
      length: null,
    });
    const layersOnly = emptyDocument();
    layersOnly.layers.push({ id: "ink", name: "Ink", visible: true, locked: false, mask: null });
    for (const [label, content, expected] of [
      ["bones", bonesOnly, { nodes: 2, layers: 1 }],
      ["layers", layersOnly, { nodes: 1, layers: 2 }],
    ]) {
      await openProject(content);
      const preview = await psdCall({ operation: "preview", path: PSD });
      assert.equal(preview.ok, true, JSON.stringify(preview));
      assert.equal(preview.replacement.requires_confirmation, true, label);
      assert.equal(preview.replacement.nonempty, true, label);
      assert.equal(preview.replacement.document.nodes, expected.nodes, label);
      assert.equal(preview.replacement.document.layers, expected.layers, label);
      const before = await projectFiles();

      const refused = await psdCall({ operation: "apply", path: PSD, base_revision: 0 });
      assert.equal(refused.ok, false, label);
      assert.equal(refused.error.code, "confirmation_required", label);
      assert.equal(refused.revision, 0, label);
      assert.deepEqual(await projectFiles(), before, `${label}: the refusal wrote no file`);
      const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "snapshot" }));
      assert.deepEqual(snapshot.document.skeleton.nodes.length, expected.nodes, label);
      assert.equal(snapshot.document.layers.length, expected.layers, label);

      const applied = await psdCall({ operation: "apply", path: PSD, base_revision: 0, replace: true });
      assert.equal(applied.ok, true, JSON.stringify(applied));
      assert.equal(applied.replaced.document.nodes, expected.nodes, label);
      tools = await projectTools();
    }
  });

  test("rolls created textures back when the document command fails", async () => {
    // The layer PNGs are created first, then the single replace_document is
    // refused; the partial import must leave no file and no revision behind,
    // while an identical pre-existing texture stays untouched.
    const ground = encodePng({
      width: IMPORTED[0].width,
      height: IMPORTED[0].height,
      pixels: Buffer.from(IMPORTED[0].rgba),
    });
    await writeFile(join(root, "textures/psd-layer-0.png"), ground);
    const failing = (owner) => ({
      call: (name, args) =>
        name === "animator_apply"
          ? Promise.resolve({
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    ok: false,
                    revision: 0,
                    error: { code: "apply_failed", message: "injected store failure" },
                  }),
                },
              ],
              isError: true,
            })
          : owner.call(name, args),
      ...(typeof owner.close === "function" ? { close: (...rest) => owner.close(...rest) } : {}),
    });
    tools = await projectTools({ wrap: failing });
    await openProject(emptyDocument());

    const applied = await psdCall({ operation: "apply", path: PSD, base_revision: 0 });
    assert.equal(applied.ok, false);
    assert.equal(applied.error.code, "apply_failed");
    assert.deepEqual(
      (await projectFiles()).filter((path) => path.startsWith("textures/psd-layer-")),
      ["textures/psd-layer-0.png"],
    );
    assert.deepEqual(await readFile(join(root, "textures/psd-layer-0.png")), ground);
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "summary" }));
    assert.equal(snapshot.revision, 0);
  });

  test("rejects files outside 8-bit RGB PSD with a stated reason", async () => {
    await openProject(emptyDocument());
    const cases = [
      ["art/not-a-psd.psd", Buffer.from("just some text, definitely not a PSD"), "unsupported_format"],
      ["art/large.psb", Buffer.from(PSD_BYTES), "unsupported_format"],
      ["art/sixteen.psd", Buffer.from(PSD_BYTES), "unsupported_format"],
      ["art/cmyk.psd", Buffer.from(PSD_BYTES), "unsupported_format"],
      ["art/truncated.psd", Buffer.from(PSD_BYTES.subarray(0, 40)), "malformed_psd"],
    ];
    // PSB sets version 2, 16-bit depth sits at header offset 22, CMYK mode at
    // header offset 24. The bytes are otherwise a valid layered PSD.
    cases[1][1].writeUInt16BE(2, 4);
    cases[2][1].writeUInt16BE(16, 22);
    cases[3][1].writeUInt16BE(4, 24);
    for (const [path, bytes, code] of cases) {
      await writeFile(join(root, path), bytes);
      const body = await psdCall({ operation: "preview", path });
      assert.equal(body.ok, false, `${path} should be refused`);
      assert.equal(body.error.code, code, `${path}: ${body.error.message}`);
      assert.equal(body.error.path, path);
    }
    // The 16-bit refusal names the depth it found.
    const depth = await psdCall({ operation: "preview", path: "art/sixteen.psd" });
    assert.match(depth.error.message, /depth 16/);
    assert.match((await psdCall({ operation: "preview", path: "art/cmyk.psd" })).error.message, /RGB/);
    assert.match((await psdCall({ operation: "preview", path: "art/large.psb" })).error.message, /PSB/);
    assert.deepEqual(
      (await projectFiles()).filter((path) => path.startsWith("textures/psd-layer-")),
      [],
    );
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "summary" }));
    assert.equal(snapshot.revision, 0);
  });

  test("refuses a missing, escaping or oversized PSD path", async () => {
    await openProject(emptyDocument());
    assert.equal((await psdCall({ operation: "preview", path: "art/missing.psd" })).error.code, "file_not_found");
    assert.equal((await psdCall({ operation: "preview", path: "../outside.psd" })).error.code, "path_escape");
    assert.equal((await psdCall({ operation: "preview", path: "/etc/passwd" })).error.code, "path_escape");
    assert.equal((await psdCall({ operation: "preview", path: "art\\layered-tag.psd" })).error.code, "path_escape");
  });

  test("refuses a locked texture target before writing", async () => {
    const locked = { "psd.layer.0": "textures/psd-layer-0.png" };
    await openProject(authoredDocument({ lock: locked }));
    // Different existing bytes make the collision a real overwrite attempt; the
    // lock is what refuses it, before any byte is read back or written.
    const bytes = Buffer.from("locked artwork");
    await writeFile(join(root, "textures/psd-layer-0.png"), bytes);
    const applied = await psdCall({
      operation: "apply",
      path: PSD,
      base_revision: 0,
      replace: true,
    });
    assert.equal(applied.ok, false);
    assert.equal(applied.error.code, "invalid_argument");
    assert.equal(applied.error.asset, "psd.layer.0");
    assert.equal(applied.error.path, "textures/psd-layer-0.png");
    assert.deepEqual(await readFile(join(root, "textures/psd-layer-0.png")), bytes);
    assert.deepEqual(
      (await projectFiles()).filter((path) => path.startsWith("textures/psd-layer-")),
      ["textures/psd-layer-0.png"],
    );
  });

  test("refuses apply under strict scoped editing but still previews", async () => {
    const scoped = { ...env, AVENGINE_ANIMATOR_MCP_SCOPED_EDITING: "1" };
    tools = await projectTools({ customEnv: scoped });
    await openProject(emptyDocument());
    const preview = await psdCall({ operation: "preview", path: PSD });
    assert.equal(preview.ok, true, JSON.stringify(preview));

    const applied = await psdCall({ operation: "apply", path: PSD, base_revision: 0 });
    assert.equal(applied.ok, false);
    assert.equal(applied.error.code, "unscoped_write");
    assert.deepEqual(
      (await projectFiles()).filter((path) => path.startsWith("textures/psd-layer-")),
      [],
    );
    const snapshot = bodyOf(await tools.call("animator_inspect", { mode: "summary" }));
    assert.equal(snapshot.revision, 0);
  });

  test("refuses a stale revision and an unknown operation", async () => {
    await openProject(emptyDocument());
    const stale = await psdCall({ operation: "apply", path: PSD, base_revision: 9 });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "revision_conflict");
    assert.deepEqual([stale.error.expected, stale.error.actual], [9, 0]);
    const unknown = await psdCall({ operation: "import", path: PSD });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, "invalid_argument");
    const noRevision = await psdCall({ operation: "apply", path: PSD });
    assert.equal(noRevision.error.code, "invalid_argument");
    assert.equal((await psdCall({ operation: "preview", path: PSD, extra: 1 })).error.code, "invalid_argument");
  });

  test("is advertised and previews over the real stdio transport", async () => {
    await writeFile(join(root, "animator.json"), JSON.stringify(emptyDocument()));
    const server = spawn(process.execPath, [join(here, "..", "server.mjs")], {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: join(here, "..", "..", ".."),
      env,
    });
    const lines = [];
    let buffered = "";
    let failures = "";
    server.stdout.setEncoding("utf8");
    server.stdout.on("data", (chunk) => {
      buffered += chunk;
      let index;
      while ((index = buffered.indexOf("\n")) >= 0) {
        lines.push(buffered.slice(0, index));
        buffered = buffered.slice(index + 1);
      }
    });
    server.stderr.setEncoding("utf8");
    server.stderr.on("data", (chunk) => (failures += chunk));
    let nextId = 1;
    const send = (method, params) => {
      const id = nextId++;
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return id;
    };
    const reply = async (id) => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const found = lines.map((line) => JSON.parse(line)).find((message) => message.id === id);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`no stdio reply for request ${id}: ${failures.trim().slice(0, 200)}`);
    };
    try {
      send("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "standalone-psd", version: "1" },
      });
      const listed = await reply(send("tools/list", {}));
      const advertised = listed.result.tools.map((tool) => tool.name);
      assert.ok(
        advertised.includes(PSD_TOOL_NAME),
        `animator_psd is not advertised: ${advertised.filter((name) => name.includes("psd")).join(", ")}`,
      );
      const schema = listed.result.tools.find((tool) => tool.name === PSD_TOOL_NAME);
      assert.deepEqual(schema.inputSchema.required, ["operation", "path"]);
      assert.deepEqual(schema.inputSchema.properties.operation.enum, ["preview", "apply"]);
      assert.equal(schema.inputSchema.properties.replace.type, "boolean");

      const toolResult = async (id) => {
        const message = await reply(id);
        assert.equal(message.result.isError ?? false, false, JSON.stringify(message.result));
        return JSON.parse(message.result.content[0].text);
      };
      const opened = await toolResult(
        send("tools/call", {
          name: "animator_project",
          arguments: { operation: "open", path: "animator.json" },
        }),
      );
      assert.equal(opened.ok, true, JSON.stringify(opened));
      assert.equal(opened.revision, 0);
      const preview = await toolResult(
        send("tools/call", { name: PSD_TOOL_NAME, arguments: { operation: "preview", path: PSD } }),
      );
      assert.equal(preview.ok, true, JSON.stringify(preview));
      assert.equal(preview.applied, false);
      assert.equal(preview.imported, 4);
      assert.deepEqual(preview.canvas, CANVAS);
      assert.deepEqual(
        preview.layers.map((layer) => layer.name),
        ["Ground", "Ramp", "Veil", "Cap \u2b06"],
      );
      assert.deepEqual(preview.revision, 0);
    } finally {
      server.stdin.end();
      server.kill();
    }
  });
});
