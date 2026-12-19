// End-to-end project handoff between a standalone agent and the real editor.
//
//   npm --prefix animator/editor run build
//   NODE_PATH=/tmp/pw166/node_modules node tests/agent-handoff.mjs <capture-dir>
//
// The folder is the only connection: the agent never opens a browser, and the
// editor never opens a socket to the agent. One stdio session rigs the starting
// project from confirmed landmarks and saves `animator.ron`; Chromium opens
// that folder through the production Project menu, corrects one joint and
// locks it through the Setup panel, and saves the folder back; a second stdio
// session reopens the same file, reanalyses the corrected rest pose, moves one
// landmark on another joint and saves; the editor reopens the folder and reads
// the correction, the lock and the agent's later edit back from the panel.
//
// It also pins the shared revision-refusal convention on both tools: `expected`
// is the revision the caller requested and `actual` is the current revision,
// matching the store's `stale_revision`. A refused save, rig apply or mesh
// paint writes nothing.
//
// The same folder carries mesh weights and vertex locks. The agent converts an
// image part to a contour mesh, paints selected vertices and locks cells before
// its first save; the Setup panel edits one weight and locks that vertex; a
// fresh session reopens, reanalyses, refuses a stale mesh paint, paints one
// vertex as one atomic undo step and saves; and the editor reopens to read both
// the weights and the locks back.
//
// Chromium's own origin-private file system is the folder the picker returns,
// so the test exercises real directory handles, file streams and the shipped
// save path. Node copies the resulting bytes between that folder and the shared
// host directory before each session switch.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

import { openMcpServer } from "../../mcp/tests/stdio-client.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(editorRoot, "../..");
const dir = resolve(process.argv[2] ?? join(repoRoot, "runs/agent-handoff"));
const projectDir = join(dir, "project");
const PROJECT_FILE = "animator.ron";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const read = (relative) => readJson(join(repoRoot, relative));
const SYMMETRIC = read("animator/mcp/tests/fixtures/rig-from-landmarks/symmetric-humanoid.json");
const BASE_DOCUMENT = readFileSync(
  join(repoRoot, "animator/crates/schema/tests/fixtures/rig_v2.ron"),
  "utf8",
);

/** A four-by-four coverage mask with cut corners, the probe mesh's contour. */
const ALPHA = Object.freeze({
  width: 4,
  height: 4,
  threshold: 0.5,
  grid_step: 1,
  coverage: [0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 0],
});
const MESH_SLOT = "body_slot";
const MESH_PART = "probe.body";
const MESH_ASSET = "probe";

const nodeOf = (document, id) => document.skeleton.nodes.find((node) => node.id === id);

/** The probe mesh attachment's kind, or undefined when it is missing. */
function meshKindOf(document) {
  for (const skin of document.skins)
    for (const slot of skin.slots)
      for (const attachment of slot.attachments)
        if (attachment.id === MESH_PART) return attachment.kind;
  return undefined;
}

const weightsOf = (kind, bone) =>
  kind.bone_influences.find((influence) => influence.bone === bone).weights;

const IDENTITY = Object.freeze({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });

/** Rest world transforms, composed from the authored rest chain. */
function restWorlds(document) {
  const nodes = new Map(document.skeleton.nodes.map((node) => [node.id, node]));
  const worlds = new Map();
  const world = (id, seen = new Set()) => {
    if (worlds.has(id)) return worlds.get(id);
    const node = nodes.get(id);
    assert.ok(node, `${id} exists in the document`);
    assert.ok(!seen.has(id), `${id} is not its own parent`);
    seen.add(id);
    const local = node.rest;
    const parent = node.parent === null ? IDENTITY : world(node.parent, seen);
    const cos = Math.cos(local.rotation_rad);
    const sin = Math.sin(local.rotation_rad);
    const a = cos * local.scale.x;
    const b = sin * local.scale.x;
    const c = -sin * local.scale.y;
    const d = cos * local.scale.y;
    const { x, y } = local.translation;
    const composed = {
      a: parent.a * a + parent.b * c,
      b: parent.a * b + parent.b * d,
      c: parent.c * a + parent.d * c,
      d: parent.c * b + parent.d * d,
      e: parent.a * x + parent.b * y + parent.e,
      f: parent.c * x + parent.d * y + parent.f,
    };
    worlds.set(id, composed);
    return composed;
  };
  for (const id of nodes.keys()) world(id);
  return worlds;
}

const worldPivot = (document, id) => {
  const world = restWorlds(document).get(id);
  return { x: world.e, y: world.f };
};

/** Node ids whose authored record differs between two documents. */
function changedNodes(before, after) {
  const left = new Map(before.skeleton.nodes.map((node) => [node.id, JSON.stringify(node)]));
  const right = new Map(after.skeleton.nodes.map((node) => [node.id, JSON.stringify(node)]));
  const changed = [];
  for (const [id, text] of left) if (right.get(id) !== text) changed.push(id);
  for (const id of right.keys()) if (!left.has(id)) changed.push(id);
  return changed.sort();
}

/** Vertex indices whose influence values differ between two mesh kinds. */
function changedVertices(before, after) {
  const bones = [
    ...new Set(
      [...before.bone_influences, ...after.bone_influences].map((row) => row.bone),
    ),
  ].sort();
  const share = (kind, vertex, bone) => {
    const row = kind.bone_influences.find((entry) => entry.bone === bone);
    return row ? (row.weights[vertex] ?? 0) : 0;
  };
  const count = Math.max(before.vertices.length, after.vertices.length);
  const changed = [];
  for (let vertex = 0; vertex < count; vertex += 1)
    if (bones.some((bone) => Math.abs(share(before, vertex, bone) - share(after, vertex, bone)) > 1e-9))
      changed.push(vertex);
  return changed;
}

/** Call a tool that must refuse; returns the parsed error envelope. */
async function refusal(server, name, args) {
  const reply = await server.callRaw(name, args);
  assert.equal(reply.isError, true, `${name} refused ${JSON.stringify(args)}`);
  const text = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
  return JSON.parse(text);
}

function anchorsFrom(document) {
  return SYMMETRIC.anchors.map((anchor) => {
    const pivot = worldPivot(document, anchor.id);
    return { id: anchor.id, x: pivot.x, y: pivot.y };
  });
}

const rigBody = (anchors) => ({
  anchors,
  links: SYMMETRIC.links,
  slots: SYMMETRIC.expected.slots,
  constraints: SYMMETRIC.expected.constraints,
});

/** Every file under a host directory as `relative/path -> bytes`. */
async function hostFiles(root, prefix = "") {
  const files = {};
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(files, await hostFiles(join(root, entry.name), relative));
    else files[relative] = await readFile(join(root, entry.name));
  }
  return files;
}

await rm(dir, { recursive: true, force: true });
await mkdir(projectDir, { recursive: true });
await writeFile(join(projectDir, PROJECT_FILE), BASE_DOCUMENT);

const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
let page;
const errors = [];

/** The editor side of the handoff: real Chromium and the shipped Project menu. */
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.locator(".skeletonEdit");
  const weights = page.locator('section[aria-label="Mesh weights"]');
  const stage = page.locator(".stage canvas");
  const menu = async (label) => {
    await button("Project").click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  const ready = async () => {
    await page.waitForFunction(() => document.querySelector(".portableProject > button:enabled"));
  };
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  const chooseJoint = async (name) => {
    await page.locator(".tree button", { hasText: name }).first().click();
    await settle();
  };

  /** Replace Chromium's OS picker with a real origin-private directory handle. */
  const bindFolder = async () => {
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("agent-handoff", { create: true });
      window.showDirectoryPicker = async () => dir;
    });
  };

  /** Seed the browser folder from the shared host files. */
  const publishToBrowser = async (files) => {
    await page.evaluate(async (entries) => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry("agent-handoff", { recursive: true }).catch(() => {});
      const dir = await root.getDirectoryHandle("agent-handoff", { create: true });
      for (const [path, bytes] of entries) {
        const parts = path.split("/");
        let target = dir;
        for (const part of parts.slice(0, -1)) {
          target = await target.getDirectoryHandle(part, { create: true });
        }
        const file = await target.getFileHandle(parts.at(-1), { create: true });
        const stream = await file.createWritable();
        await stream.write(new Uint8Array(bytes));
        await stream.close();
      }
      window.showDirectoryPicker = async () => dir;
    }, Object.entries(files).map(([path, bytes]) => [path, Array.from(bytes)]));
  };

  /** Copy the folder the editor just saved back to the shared host directory. */
  const publishToHost = async () => {
    const files = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("agent-handoff", { create: true });
      const out = [];
      const walk = async (handle, prefix) => {
        for await (const [name, child] of handle.entries()) {
          const path = prefix ? `${prefix}/${name}` : name;
          if (child.kind === "directory") await walk(child, path);
          else {
            const file = await child.getFile();
            out.push([path, Array.from(new Uint8Array(await file.arrayBuffer()))]);
          }
        }
      };
      await walk(dir, "");
      return out;
    });
    for (const [path, bytes] of files) {
      const target = join(projectDir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(bytes));
    }
    return Object.fromEntries(files.map(([path, bytes]) => [path, Buffer.from(bytes)]));
  };

  const fileText = async () => readFile(join(projectDir, PROJECT_FILE), "utf8");

  const wasm = page.waitForResponse((response) => response.url().endsWith(".wasm"));
  await page.goto(server.resolvedUrls.local[0]);
  assert((await wasm).ok());
  await stage.waitFor();

  // 1. The agent rigs the folder from its confirmed landmarks and saves.
  await bindFolder();
  await publishToBrowser(await hostFiles(projectDir));
  const agent = await openMcpServer({ env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir } });
  let agentMesh;
  try {
    const opened = await agent.call("animator_project", { operation: "open", path: PROJECT_FILE });
    assert.equal(opened.ok, true, JSON.stringify(opened.error));
    assert.equal(opened.revision, 0);
    const applied = await agent.call("animator_rig", {
      operation: "apply",
      base_revision: 0,
      ...rigBody(SYMMETRIC.anchors),
    });
    assert.equal(applied.ok, true, JSON.stringify(applied.error));
    const meshBase = await agent.call("animator_apply", {
      base_revision: applied.revision,
      command: {
        type: "create_image_attachment",
        slot: MESH_SLOT,
        id: MESH_PART,
        name: "Probe body",
        asset: MESH_ASSET,
        region: [0, 0, 4, 4],
        size: { x: 4, y: 4 },
      },
    });
    assert.equal(meshBase.ok, true, JSON.stringify(meshBase.error));
    const contour = await agent.call("animator_mesh", {
      operation: "contour",
      base_revision: meshBase.revision,
      slot: MESH_SLOT,
      attachment: MESH_PART,
      alpha: ALPHA,
      chain: ["torso", "chest"],
    });
    assert.equal(contour.ok, true, JSON.stringify(contour.error));
    // The agent authors selective weights and locks two cells, so the editor
    // opens a mesh whose locked vertices it must not rewrite.
    const paintedMesh = await agent.call("animator_mesh", {
      operation: "paint",
      base_revision: contour.revision,
      slot: MESH_SLOT,
      attachment: MESH_PART,
      vertices: [0, 1, 2],
      bone_influences: [
        { bone: "torso", weights: [0, 0.6, 0.3] },
        { bone: "chest", weights: [1, 0.4, 0.7] },
      ],
    });
    assert.equal(paintedMesh.ok, true, JSON.stringify(paintedMesh.error));
    const lockedMesh = await agent.call("animator_mesh", {
      operation: "locks",
      base_revision: paintedMesh.revision,
      slot: MESH_SLOT,
      attachment: MESH_PART,
      locks: [{ bone: "chest", vertices: [0, 1] }],
    });
    assert.equal(lockedMesh.ok, true, JSON.stringify(lockedMesh.error));
    assert.equal(lockedMesh.locked_cells, 2);
    agentMesh = meshKindOf(
      JSON.parse((await agent.call("animator_export", { format: "json" })).document),
    );
    assert.deepEqual(agentMesh.bone_weight_locks, [
      { bone: "chest", vertices: [0, 1] },
    ]);
    const saved = await agent.call("animator_project", {
      operation: "save",
      base_revision: lockedMesh.revision,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved.error));
  } finally {
    await agent.close();
  }

  // 2. The editor opens the agent's folder and edits it only through the panel.
  await publishToBrowser(await hostFiles(projectDir));
  await menu("Open Project folder");
  await ready();
  await button("Setup").click();
  await chooseJoint("forearm_l");
  await panel.waitFor();
  await panel.getByRole("heading", { name: "Joint", exact: true }).waitFor();
  // Uncheck the child-preservation default so the correction is one joint only.
  await panel.getByRole("checkbox", { name: "Keep children in place", exact: true }).uncheck();
  await panel.getByRole("spinbutton", { name: "X", exact: true }).fill("26");
  await panel.getByRole("spinbutton", { name: "Length", exact: true }).fill("25");
  await button("Apply joint").click();
  await button("Lock joint").click();
  assert.equal(await button("Unlock joint").isVisible(), true);
  // The folder already holds the agent's `animator.ron`, so the shipped save
  // asks before replacing it; accept exactly that one question.
  const asked = [];
  page.once("dialog", async (dialog) => {
    asked.push(dialog.message());
    await dialog.accept();
  });
  await menu("Save Project");
  await ready();
  assert.equal(asked.length, 1, "the folder save asks before replacing files");
  assert.match(asked[0], /Replace/);
  await page.screenshot({ path: join(dir, "editor-corrected.png") });

  await publishToHost();

  // 3. A fresh stdio session reopens, reanalyses and edits another joint.
  const second = await openMcpServer({ env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir } });
  let agentAfter;
  let corrected;
  try {
    const reopened = await second.call("animator_project", { operation: "open", path: PROJECT_FILE });
    assert.equal(reopened.ok, true, JSON.stringify(reopened.error));
    assert.equal(reopened.revision, 0);
    corrected = JSON.parse(
      (await second.call("animator_export", { format: "json" })).document,
    );
    assert.equal(nodeOf(corrected, "forearm_l").local.translation.x, 26);
    assert.equal(nodeOf(corrected, "forearm_l").length, 25);
    assert.deepEqual(corrected.locked_bones, ["forearm_l"]);

    const refuse = async (name, args) => {
      const reply = await second.callRaw(name, args);
      assert.equal(reply.isError, true, `${name} refused ${JSON.stringify(args)}`);
      const text = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
      return JSON.parse(text);
    };

    const beforeText = await fileText();
    const staleSave = await refuse("animator_project", { operation: "save", base_revision: 1 });
    assert.equal(staleSave.ok, false);
    assert.equal(staleSave.error.code, "revision_conflict");
    assert.equal(staleSave.error.expected, 1, "expected is the requested revision");
    assert.equal(staleSave.error.actual, 0, "actual is the current revision");
    assert.equal(await fileText(), beforeText, "a refused save writes nothing");

    const before = corrected;
    const moved = anchorsFrom(before).map((anchor) =>
      anchor.id === "hand_l" ? { ...anchor, x: anchor.x + 2 } : anchor,
    );
    const staleRig = await refuse("animator_rig", {
      operation: "apply",
      base_revision: 1,
      ...rigBody(moved),
    });
    assert.equal(staleRig.error.code, "stale_revision");
    assert.equal(staleRig.error.expected, 1);
    assert.equal(staleRig.error.actual, 0);
    assert.equal(await fileText(), beforeText, "a refused rig apply writes nothing");

    const plan = await second.call("animator_rig", { operation: "preview", ...rigBody(moved) });
    assert.equal(plan.ok, true, JSON.stringify(plan.error));
    const forearm = new Map(plan.plan.nodes.map((node) => [node.id, node]));
    assert.equal(forearm.get("forearm_l").action, "preserve");
    assert.equal(forearm.get("hand_l").pivot.x, 54);

    const applied = await second.call("animator_rig", {
      operation: "apply",
      base_revision: 0,
      ...rigBody(moved),
    });
    assert.equal(applied.ok, true, JSON.stringify(applied.error));
    const saved = await second.call("animator_project", {
      operation: "save",
      base_revision: applied.revision,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved.error));
    agentAfter = JSON.parse(
      (await second.call("animator_export", { format: "json" })).document,
    );
  } finally {
    await second.close();
  }

  // The locked correction is untouched and exactly the other joint moved.
  assert.deepEqual(
    nodeOf(agentAfter, "forearm_l"),
    nodeOf(corrected, "forearm_l"),
    "reanalysis preserves the locked correction",
  );
  assert.deepEqual(agentAfter.locked_bones, ["forearm_l"]);
  assert.deepEqual(changedNodes(corrected, agentAfter), ["hand_l"]);
  assert.equal(nodeOf(agentAfter, "hand_l").local.translation.x, 14);
  // Reanalysis authored the same mesh, so the agent's weights and locks stay.
  assert.deepEqual(changedVertices(meshKindOf(agentAfter), agentMesh), []);
  assert.deepEqual(meshKindOf(agentAfter).bone_weight_locks, agentMesh.bone_weight_locks);

  // 4. The editor reopens the agent's file and reads both values back.
  await publishToBrowser(await hostFiles(projectDir));
  await menu("Open Project folder");
  await ready();
  await button("Setup").click();
  await chooseJoint("forearm_l");
  await panel.waitFor();
  await panel.getByRole("heading", { name: "Locked joints", exact: true }).waitFor();
  assert.equal(await button("Unlock joint").isVisible(), true);
  assert.equal(
    await panel
      .getByText("This joint is locked. Unlock it to place, mirror, reparent or edit it.", {
        exact: true,
      })
      .first()
      .isVisible(),
    true,
  );
  assert.equal(await panel.getByRole("spinbutton", { name: "X", exact: true }).inputValue(), "26");
  assert.equal(await panel.getByRole("spinbutton", { name: "Length", exact: true }).inputValue(), "25");
  assert.equal(await panel.getByRole("spinbutton", { name: "X", exact: true }).isDisabled(), true);
  await chooseJoint("hand_l");
  assert.equal(await panel.getByRole("spinbutton", { name: "X", exact: true }).inputValue(), "14");
  assert.equal(await panel.getByRole("spinbutton", { name: "Length", exact: true }).inputValue(), "14");
  await panel.screenshot({ path: join(dir, "editor-reopened.png") });

  // The agent's mesh weights and vertex locks survived the reanalysis.
  await button("Mesh weights").click();
  await weights.getByRole("heading", { name: "Mesh weights", exact: true }).waitFor();
  await weights
    .getByLabel("Mesh weight part", { exact: true })
    .selectOption(`${MESH_SLOT}/${MESH_PART}`);
  await weights.getByLabel("Mesh weight vertex", { exact: true }).fill("0");
  await settle();
  assert.equal(await weights.getByLabel("Weight of chest", { exact: true }).inputValue(), "1");
  assert.equal(
    await weights.getByLabel("Lock chest at vertex 0", { exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  await weights.getByLabel("Mesh weight vertex", { exact: true }).fill("1");
  await settle();
  assert.equal(await weights.getByLabel("Weight of torso", { exact: true }).inputValue(), "0.6");
  assert.equal(
    await weights.getByLabel("Lock chest at vertex 1", { exact: true }).getAttribute("aria-pressed"),
    "true",
  );

  // 5. The editor makes one selective weight edit and locks one cell.
  await weights.getByLabel("Mesh weight vertex", { exact: true }).fill("3");
  await settle();
  const torsoWeight = weights.getByLabel("Weight of torso", { exact: true });
  await torsoWeight.fill("0.5");
  await torsoWeight.press("Enter");
  await page.waitForFunction(
    () =>
      Math.abs(
        Number(document.querySelector('input[aria-label="Weight of torso"]').value) - 0.5,
      ) < 1e-3,
    undefined,
    { timeout: 10000 },
  );
  assert.equal(await weights.getByLabel("Weight of chest", { exact: true }).inputValue(), "0.5");
  await weights.getByLabel("Lock chest at vertex 3", { exact: true }).click();
  await page.waitForFunction(
    () =>
      /chest locked at vertex 3/.test(
        document.querySelector('section[aria-label="Mesh weights"]')?.textContent ?? "",
      ),
    undefined,
    { timeout: 10000 },
  );
  const meshAsked = [];
  page.once("dialog", async (dialog) => {
    meshAsked.push(dialog.message());
    await dialog.accept();
  });
  await menu("Save Project");
  await ready();
  assert.equal(meshAsked.length, 1, "the mesh save asks before replacing the folder");
  await panel.screenshot({ path: join(dir, "editor-mesh-edited.png") });
  await publishToHost();

  // 6. A fresh session reopens the editor's mesh edit, reanalyses, paints one
  // vertex, refuses a stale write and saves one atomic history step.
  const third = await openMcpServer({
    env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: projectDir },
  });
  try {
    const reopened = await third.call("animator_project", {
      operation: "open",
      path: PROJECT_FILE,
    });
    assert.equal(reopened.ok, true, JSON.stringify(reopened.error));
    const exported = JSON.parse(
      (await third.call("animator_export", { format: "json" })).document,
    );
    const reopenedMesh = meshKindOf(exported);
    // The editor's one numeric edit moved exactly vertex 3 and locked it.
    assert.deepEqual(changedVertices(agentMesh, reopenedMesh), [3]);
    assert.ok(Math.abs(weightsOf(reopenedMesh, "torso")[3] - 0.5) <= 1e-9);
    assert.ok(Math.abs(weightsOf(reopenedMesh, "chest")[3] - 0.5) <= 1e-9);
    assert.deepEqual(
      reopenedMesh.bone_weight_locks,
      [{ bone: "chest", vertices: [0, 1, 3] }],
      "the editor's vertex lock is in the reopened file",
    );

    const fileBefore = await fileText();
    const staleMesh = await refusal(third, "animator_mesh", {
      operation: "paint",
      base_revision: reopened.revision + 1,
      slot: MESH_SLOT,
      attachment: MESH_PART,
      vertices: [4],
      bone_influences: [
        { bone: "torso", weights: [0.25] },
        { bone: "chest", weights: [0.75] },
      ],
    });
    assert.equal(staleMesh.error.code, "stale_revision");
    assert.equal(staleMesh.error.expected, reopened.revision + 1);
    assert.equal(staleMesh.error.actual, reopened.revision);
    assert.equal(await fileText(), fileBefore, "a refused mesh write leaves the folder");

    // Reanalysis authors the same mesh, so the editor's weights and locks stay.
    const reanalysed = await third.call("animator_rig", {
      operation: "apply",
      base_revision: reopened.revision,
      ...rigBody(anchorsFrom(exported)),
    });
    assert.equal(reanalysed.ok, true, JSON.stringify(reanalysed.error));
    const afterReanalysis = JSON.parse(
      (await third.call("animator_export", { format: "json" })).document,
    );
    assert.deepEqual(changedVertices(meshKindOf(afterReanalysis), reopenedMesh), [], "reanalysis keeps the mesh");
    assert.deepEqual(meshKindOf(afterReanalysis).bone_weight_locks, reopenedMesh.bone_weight_locks);
    assert.deepEqual(afterReanalysis.locked_bones, ["forearm_l"]);

    // The selective paint touches exactly the selected vertex.
    const painted = await third.call("animator_mesh", {
      operation: "paint",
      base_revision: reanalysed.revision,
      slot: MESH_SLOT,
      attachment: MESH_PART,
      vertices: [4],
      bone_influences: [
        { bone: "torso", weights: [0.25] },
        { bone: "chest", weights: [0.75] },
      ],
    });
    assert.equal(painted.ok, true, JSON.stringify(painted.error));
    const paintedMesh = meshKindOf(
      JSON.parse((await third.call("animator_export", { format: "json" })).document),
    );
    assert.deepEqual(changedVertices(reopenedMesh, paintedMesh), [4]);
    assert.ok(Math.abs(weightsOf(paintedMesh, "torso")[4] - 0.25) <= 1e-9);
    assert.deepEqual(paintedMesh.bone_weight_locks, reopenedMesh.bone_weight_locks);

    // One undo restores the reopened mesh exactly; redo returns the paint.
    const undone = await third.call("animator_undo", { base_revision: painted.revision });
    assert.equal(undone.ok, true, JSON.stringify(undone.error));
    const restored = meshKindOf(
      JSON.parse((await third.call("animator_export", { format: "json" })).document),
    );
    assert.deepEqual(restored, reopenedMesh, "one undo restores the reopened mesh");
    const redone = await third.call("animator_redo", { base_revision: undone.revision });
    assert.equal(redone.ok, true, JSON.stringify(redone.error));
    assert.deepEqual(
      meshKindOf(JSON.parse((await third.call("animator_export", { format: "json" })).document)),
      paintedMesh,
    );

    const savedMesh = await third.call("animator_project", {
      operation: "save",
      base_revision: redone.revision,
    });
    assert.equal(savedMesh.ok, true, JSON.stringify(savedMesh.error));
  } finally {
    await third.close();
  }

  // 7. The editor reopens the agent's last save and reads the mesh back.
  await publishToBrowser(await hostFiles(projectDir));
  await menu("Open Project folder");
  await ready();
  await button("Setup").click();
  await button("Mesh weights").click();
  await panel.waitFor();
  await weights
    .getByLabel("Mesh weight part", { exact: true })
    .selectOption(`${MESH_SLOT}/${MESH_PART}`);
  await weights.getByLabel("Mesh weight vertex", { exact: true }).fill("3");
  await settle();
  assert.equal(await weights.getByLabel("Weight of torso", { exact: true }).inputValue(), "0.5");
  assert.equal(await weights.getByLabel("Weight of chest", { exact: true }).inputValue(), "0.5");
  assert.equal(
    await weights.getByLabel("Lock chest at vertex 3", { exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  await weights.getByLabel("Mesh weight vertex", { exact: true }).fill("4");
  await settle();
  assert.equal(await weights.getByLabel("Weight of torso", { exact: true }).inputValue(), "0.25");
  assert.equal(await weights.getByLabel("Weight of chest", { exact: true }).inputValue(), "0.75");
  await panel.screenshot({ path: join(dir, "editor-mesh-reopened.png") });

  assert.deepEqual(errors, [], "the browser reports no page or console error");
} finally {
  await page?.close();
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
