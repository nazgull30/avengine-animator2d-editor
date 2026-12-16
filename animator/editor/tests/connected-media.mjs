// From animator/editor: node tests/connected-media.mjs <evidence-directory>
// Real managed editor, Node MCP bridge and launcher CLI. No user install or dist.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { startAnimator } from "../../launcher/server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const cli = fileURLToPath(new URL("../../launcher/call.mjs", import.meta.url));
const mcpServer = fileURLToPath(new URL("../../mcp/server.mjs", import.meta.url));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

// Asset chunks can exceed the platform's argument length limit. Send JSON via stdin.
function client(socket) {
  return async (name, args = {}, out, reject = false) => {
    const argv = [cli, `animator_${name}`, "-", "--socket", socket, "--timeout", "20000"];
    if (out) argv.push("--out", out);
    const child = spawn(process.execPath, argv, { timeout: 25000 });
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8").on("data", data => { stdout += data; });
    child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
    const closed = new Promise((resolve, fail) => {
      child.once("error", fail);
      child.stdin.once("error", fail);
      child.once("close", resolve);
    });
    child.stdin.end(JSON.stringify(args));
    assert.equal(await closed, reject ? 1 : 0, `${name}: ${stderr || stdout.slice(0, 250)}`);
    if (reject) {
      assert.equal(stdout, "");
      assert.match(stderr, /permission_denied/);
      return;
    }
    if (out) assert.ok(stdout.length < 2048, "Expected a compact PNG receipt");
    const body = JSON.parse(stdout);
    // Assets return action-specific records rather than an { ok } envelope.
    if (name === "assets") assert.equal(body.error, undefined);
    else assert.equal(body.ok, true);
    return body;
  };
}

async function png(call, dir, name, args, revision) {
  const path = join(dir, `${name}.png`);
  const receipt = await call(name, args, path);
  const bytes = await readFile(path);
  assert.equal(receipt.tool, `animator_${name}`);
  assert.equal(receipt.path, path);
  assert.equal(receipt.mime, "image/png");
  assert.equal(receipt.revision, revision);
  assert.equal(receipt.bytes, bytes.length);
  assert.equal(receipt.sha256, digest(bytes));
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.ok(bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0);
  console.log(JSON.stringify(receipt));
}

async function roundtrip(call, snapshot, dir) {
  const assets = (action, args) => call("assets", { action, ...args });
  const stamp = async expected => {
    const { revision, state, textures } = await assets("list");
    assert.equal(revision, expected);
    assert.ok(typeof state === "string" && state.length > 0);
    assert.ok(Array.isArray(textures));
    return { revision, state };
  };
  const original = await snapshot();
  const patch = await call("patch", { base_revision: original.revision, operations: [
    { op: "update", kind: "node", id: "chest", fields: { name: "Archived Chest" } },
  ] });
  const edited = await snapshot();
  assert.equal(edited.revision, patch.revision);
  assert.equal(edited.document.skeleton.nodes.find(n => n.id === "chest").name, "Archived Chest");
  const download = await assets("export", await stamp(edited.revision));
  assert.equal(download.chunk, 768 * 1024);
  const parts = [];
  for (let offset = 0; offset < download.size;) {
    const part = await assets("read", { transfer: download.transfer, offset });
    const bytes = Buffer.from(part.data, "base64");
    assert.ok(bytes.length > 0 && bytes.length <= download.chunk);
    parts.push(bytes);
    offset += bytes.length;
    assert.equal(part.offset, offset);
    assert.equal(part.done, offset === download.size);
  }
  const zip = Buffer.concat(parts);
  assert.equal(zip.length, download.size);
  assert.equal(zip.readUInt32LE(), 0x04034b50);
  await writeFile(join(dir, "edited-orbit.zip"), zip, { flag: "wx" });
  const undone = await call("undo", { base_revision: edited.revision });
  assert.deepEqual((await snapshot()).document, original.document);
  // Re-read the current state after undo, never reuse the export generation.
  const { transfer, chunk } = await assets("import", { ...await stamp(undone.revision), size: zip.length, mime: "application/zip" });
  assert.equal(chunk, 768 * 1024);
  for (let offset = 0; offset < zip.length;) {
    const bytes = zip.subarray(offset, offset + chunk);
    const written = await assets("write", { transfer, offset, data: bytes.toString("base64") });
    offset += bytes.length;
    assert.equal(written.offset, offset);
  }
  assert.deepEqual(await assets("finish", { transfer }), { applied: true });
  const reopened = await snapshot();
  assert.equal(reopened.revision, 0);
  assert.deepEqual(reopened.document, edited.document);
  console.log(JSON.stringify({ zip: zip.length, sha256: digest(zip), restored: reopened.revision }));
}

test("managed Orbit media through the authenticated Node launcher", async t => {
  assert.ok(process.argv[2], "Supply an evidence directory");
  const root = resolve(process.argv[2]);
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "media-"));
  console.log(`Evidence: ${dir}`);
  const session = await mkdtemp(join(tmpdir(), "am-"));
  const ipcSocket = process.platform === "win32" ? `\\\\.\\pipe\\am-${randomUUID()}` : join(session, "ipc");
  const distDir = join(session, "dist");
  let launcher, browser;
  try {
    await build({ logLevel: "error", build: { outDir: distDir } });
    launcher = await startAnimator({ distDir, mcpServer, checkoutRoot: session, ipcSocket, port: 0 });
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(launcher.url);
    await page.locator(".stage canvas").waitFor();
    await page.locator('.connection[data-state="connected"]').waitFor();
    assert.equal(await launcher.bridgeState(), "ready");
    const call = client(ipcSocket);
    const snapshot = () => call("inspect", { mode: "snapshot" });
    const initial = await call("inspect");
    assert.equal(initial.summary.name, "Orbit");
    await t.test("preview --out", () => png(call, dir, "preview", {
      clip: "wave", times_s: [0, 0.5], columns: 2, cell_width: 192, cell_height: 192, bones: false,
    }, initial.revision));
    await t.test("screenshot consent and --out", async () => {
      let prompts = 0;
      const consent = dialog => {
        if (dialog.type() !== "confirm" || !dialog.message().startsWith("Share the current stage")) {
          errors.push("Unexpected stage prompt");
          return dialog.dismiss();
        }
        return ++prompts === 2 ? dialog.accept() : dialog.dismiss();
      };
      page.on("dialog", consent);
      try {
        const denied = join(dir, "denied.png");
        await call("screenshot", {}, denied, true);
        assert.equal(prompts, 1);
        await assert.rejects(stat(denied), { code: "ENOENT" });
        await png(call, dir, "screenshot", {}, initial.revision);
        assert.equal(prompts, 2);
      } finally {
        page.off("dialog", consent);
      }
    });
    await t.test("library save, list, transfer and undo", async () => {
      const before = await snapshot();
      const base_revision = before.revision;
      const label = "Connected Orbit";
      const { entry } = await call("library", { action: "save", label, base_revision });
      assert.equal(entry.clip_id, "wave");
      const list = await call("library", { action: "list", source: "saved", query: label });
      assert.deepEqual(list.entries, [entry]);
      assert.deepEqual(await snapshot(), before);
      const result = await call("library", { action: "transfer", base_revision, source: "saved",
        id: entry.id, updated_at: entry.updated_at, target_clip: "from_library", bake_fps: 30, target_stack: "suppress" });
      assert.equal(result.revision, base_revision + 1);
      const option = page.getByLabel("Clip", { exact: true }).locator('option[value="from_library"]');
      await option.waitFor({ state: "attached" });
      await call("undo", { base_revision: result.revision });
      await option.waitFor({ state: "detached" });
      assert.deepEqual((await snapshot()).document, before.document);
    });
    await t.test("assets export and import the edited project", async () => {
      const confirm = dialog => {
        if (dialog.type() === "confirm" && /Discard unsaved|Local image bindings will be cleared/.test(dialog.message())) {
          return dialog.accept();
        }
        errors.push("Unexpected import prompt");
        return dialog.dismiss();
      };
      page.on("dialog", confirm);
      try {
        await roundtrip(call, snapshot, dir);
      } finally {
        page.off("dialog", confirm);
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally {
      try { await launcher?.close(); } finally {
        await rm(session, { recursive: true, force: true });
      }
    }
  }
});
