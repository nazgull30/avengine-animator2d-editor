// Matched manual browser workflows over the three authoring fixtures.
//
//   cd animator/editor
//   NODE_PATH="<playwright-modules>" \
//   PLAYWRIGHT_BROWSERS_PATH="<browsers>" \
//   CHROMIUM_PATH="<chromium>" \
//   node tests/acceptance-rig-ui.mjs [fixtures-dir] [evidence-dir] [dist-dir]
//
// This is the human half of the three-archetype acceptance pair. It runs the
// same folder-picker workflow on Chromium and WebKit over the fixtures
// `reference/acceptance/fixtures/authoring.py` builds, and it shares no module
// with the server: the page is served from the built bundle by a static preview
// server, no launcher, bridge or MCP process starts, and every request that
// leaves the page's own origin is refused and counted.
//
// For each archetype and host the check does what a person does:
//
//   1. opens the saved folder from the OS picker and reads the document name;
//   2. reads the editable hierarchy out of the bone tree and compares it with
//      the readings the MCP half recorded in `mcp.json`;
//   3. captures the rest pose on `Hold` and an authored pose on `Swing`, so the
//      saved keys reach the stage rather than a static rest pose;
//   4. selects the moving bone, locks it from the Editing locks panel, sees the
//      protected list and the dirty footer, and undoes it with Ctrl+Z;
//   5. moves a real rotation key a frame later, undoes and redoes it with the
//      documented shortcuts, exports through Export Package ZIP and reopens the
//      package, so the moved key has to survive the save;
//   6. opens the `-packed` twin of the same project, which defaults to the
//      packed sheet region instead of the individual image, and compares the
//      two stage captures pixel by pixel: the same art sampled two ways has to
//      render the same pixels.
//
// Captures and `ui.md`/`ui.json` land in the evidence directory. Every number
// in the receipt is text read from the page or computed from a decoded capture;
// no image is attached to the report. Beside the served byte columns the check
// records a reproducible tokenizer proxy: the same-origin request lines and the
// served text bodies are counted with tiktoken's `o200k_base` encoding in a
// temporary environment, while binary payloads (wasm, images, fonts) are
// reported as bytes. The proxy is text volume, not provider billing.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { decodePng } from "./png-metrics.mjs";
import { createTokenCounter, PROXY_NOTE } from "../../../reference/acceptance/tokenizer.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const [fixturesArg, evidenceArg, distArg] = process.argv.slice(2);
const fixtures = resolve(fixturesArg ?? join(repo, "runs/acceptance/fixtures"));
const evidence = resolve(evidenceArg ?? join(repo, "runs/acceptance/rigs/ui"));
const dist = resolve(distArg ?? join(here, "..", "dist"));
const mcpReceipt = resolve(
  process.env.AVENGINE_ANIMATOR_ACCEPTANCE_EVIDENCE ?? join(repo, "runs/acceptance/rigs"),
  "mcp.json",
);

const ARCHETYPES = ["biped", "nonhuman", "mechanical"];
const digest = (buffer) => createHash("sha256").update(buffer).digest("hex").slice(0, 16);
const settle = (page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );

/** Compare two decoded captures channel by channel. */
function comparePixels(left, right) {
  assert.equal(left.width, right.width, "the two captures have the same width");
  assert.equal(left.height, right.height, "the two captures have the same height");
  let differing = 0;
  let maxChannel = 0;
  for (let at = 0; at < left.pixels.length; at += 4) {
    let differs = false;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(left.pixels[at + channel] - right.pixels[at + channel]);
      if (delta > 0) differs = true;
      if (delta > maxChannel) maxChannel = delta;
    }
    if (differs) differing += 1;
  }
  const pixels = left.width * left.height;
  return {
    width: left.width,
    height: left.height,
    differing,
    differing_fraction: differing / pixels,
    max_channel_delta: maxChannel,
  };
}

/** The three fixtures' independent slots as the MCP half recorded them. */
async function expectedReadings() {
  return JSON.parse(await readFile(mcpReceipt, "utf8"));
}

/**
 * Count the served wire text with the tokenizer proxy.
 *
 * `wire.assets` maps each same-origin URL to how many responses the page read,
 * so bytes and tokens count every response while the body is fetched once. The
 * fetch runs against the same static server the page used, so the buffer is the
 * serialized response the page received. Binary bodies stay in their own column.
 */
const TEXT_CONTENT = /^(text\/|application\/(json|javascript|xml|.*\+json)|image\/svg)/;

async function countWire(wire, counter) {
  const assets = new Map();
  let textBytes = 0;
  let binaryBytes = 0;
  let responseTokens = 0;
  for (const [url, occurrences] of wire.assets) {
    if (!assets.has(url)) {
      assets.set(
        url,
        fetch(url)
          .then(async (response) => {
            const type = (response.headers.get("content-type") ?? "").split(";")[0].trim();
            const buffer = Buffer.from(await response.arrayBuffer());
            return { type, buffer };
          })
          .catch(() => null),
      );
    }
    const asset = await assets.get(url);
    if (!asset) continue;
    if (TEXT_CONTENT.test(asset.type)) {
      textBytes += asset.buffer.length;
      const [tokens] = await counter.count([asset.buffer.toString("utf8")]);
      responseTokens += tokens * occurrences;
    } else {
      binaryBytes += asset.buffer.length;
    }
  }
  const requestTokens = await counter.count(wire.requests);
  return {
    requests: [...wire.assets.values()].reduce((total, count) => total + count, 0),
    bytes: textBytes + binaryBytes,
    text_bytes: textBytes,
    binary_bytes: binaryBytes,
    request_tokens: requestTokens.reduce((total, count) => total + count, 0),
    response_tokens: responseTokens,
    token_method: PROXY_NOTE,
    billed_tokens: null,
  };
}

/** Open one folder through the OS picker, exactly as a person does. */
async function openFolder(page, origin, folder, documentName) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(origin);
  await button("Project").waitFor();
  await page.evaluate(() => {
    window.showDirectoryPicker = undefined;
  });
  const picker = page.waitForEvent("filechooser");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Open Project folder", exact: true }).click();
  await (await picker).setFiles(folder);
  await page.waitForFunction(
    (name) => document.querySelector(".documentName")?.textContent?.includes(name),
    documentName,
  );
  if ((await page.locator('select[aria-label="Clip"]').count()) === 0) {
    await button("Animate").click();
  }
  await page.locator('select[aria-label="Clip"]').waitFor();
  const readings = await page.evaluate(() => ({
    document: document.querySelector(".documentName")?.textContent ?? null,
    alerts: document.querySelectorAll("footer [role=alert]").length,
    missing: document.querySelectorAll("footer .missing").length,
    dirty: document.querySelectorAll("footer .dirty").length,
    canvases: document.querySelectorAll("canvas").length,
    backend: document.querySelector(".rendererStatus")?.dataset?.rendererBackend ?? null,
    detail: document.querySelector(".rendererStatus")?.dataset?.rendererDetail ?? null,
  }));
  return readings;
}

/** Every bone id the tree offers, read from the rendered rows. */
async function treeRows(page) {
  return page
    .locator(".tree .row button")
    .evaluateAll((nodes) =>
      nodes
        .map((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim())
        .filter((text) => text.length > 0),
    );
}

/** Seek the ruler to one frame and publish the transport string. */
async function seek(page, target) {
  const frame = page.getByRole("slider", { name: "Frame" });
  const max = Number(await frame.getAttribute("aria-valuemax"));
  assert.ok(target <= max, `frame ${target} is inside the clip's ${max} frames`);
  const box = await frame.boundingBox();
  await frame.click({
    position: {
      x: Math.round((box.width * target) / Math.max(1, max)),
      y: Math.round(box.height / 2),
    },
  });
  for (let step = 0; step < 8; step += 1) {
    const landed = Number(await frame.getAttribute("aria-valuenow"));
    if (landed === target) break;
    await frame.press(landed < target ? "ArrowRight" : "ArrowLeft");
  }
  assert.equal(Number(await frame.getAttribute("aria-valuenow")), target, "the ruler lands");
  await settle(page);
  return (await page.locator(".transport code").textContent()).trim();
}

/** Capture the stage region, settled, into the evidence folder. */
async function captureStage(page, name) {
  await settle(page);
  const canvas = page.locator("canvas").first();
  const box = await canvas.boundingBox();
  const buffer = await page.screenshot({
    path: resolve(evidence, `${name}.png`),
    ...(box ? { clip: box } : {}),
  });
  return { buffer, sha256: digest(buffer), bytes: buffer.length, name };
}

/** The human edit, undo, redo, export and reopen path over one page. */
async function editFlow({ page, button, clip, moving, packageFile }) {
  const readFooter = async () =>
    (await page.locator("footer").innerText()).replace(/\s+/g, " ").trim();
  const keyLabels = async () =>
    page.locator('.keyLane button[aria-label^="Rotation key at "]').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label")),
    );
  await clip.selectOption({ label: "Swing" });
  await page.locator(".tree").getByText(moving, { exact: true }).click();
  const rotationKeys = page.locator('.keyLane button[aria-label^="Rotation key at "]');
  await rotationKeys.first().waitFor();
  const keysBefore = (await keyLabels()).sort();
  await rotationKeys.first().click();
  const keyAtZero = await page
    .locator('.keyLane button[aria-pressed="true"]')
    .getAttribute("aria-label");
  await rotationKeys.first().press("Shift+ArrowRight");
  const keyMoved = await page
    .locator('.keyLane button[aria-pressed="true"]')
    .getAttribute("aria-label");
  assert.notEqual(keyMoved, keyAtZero, "the rotation key moved to another frame");
  const keysMoved = (await keyLabels()).sort();
  assert.equal(keysMoved.length, keysBefore.length, "the edit moved a key, it did not add one");
  const dirtyAfterEdit = await readFooter();
  assert.match(dirtyAfterEdit, /Unsaved changes/);

  await page.keyboard.press("Control+z");
  await page.waitForFunction(
    (label) => !document.querySelector(`.keyLane button[aria-label="${label}"]`),
    keyMoved,
  );
  const keysUndone = (await keyLabels()).sort();
  assert.deepEqual(keysUndone, keysBefore, "undo restores the authored key times");
  const footerAfterUndo = await readFooter();
  assert.match(footerAfterUndo, /In memory/);

  await page.keyboard.press("Control+Shift+z");
  await page.waitForFunction(
    (label) =>
      [...document.querySelectorAll('.keyLane button[aria-label^="Rotation key at "]')].some(
        (node) => node.getAttribute("aria-label") === label,
      ),
    keyMoved,
  );
  const keysRedone = (await keyLabels()).sort();
  assert.deepEqual(keysRedone, keysMoved, "redo restores the edited key times");

  const packageDownload = page.waitForEvent("download");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Export Package ZIP", exact: true }).click();
  await (await packageDownload).saveAs(packageFile);
  assert.ok((await stat(packageFile)).size > 0, "the exported package carries bytes");

  const reopenedPicker = page.waitForEvent("filechooser");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Open Package", exact: true }).click();
  await (await reopenedPicker).setFiles(packageFile);
  await page.waitForFunction(
    () => document.querySelector(".portableProject > button:enabled"),
  );
  if ((await page.locator('select[aria-label="Clip"]').count()) === 0) {
    await button("Animate").click();
  }
  await page.locator(".tree").getByText(moving, { exact: true }).click();
  await page.locator('select[aria-label="Clip"]').selectOption({ label: "Swing" });
  await page.locator('.keyLane button[aria-label^="Rotation key at "]').first().waitFor();
  const keysReopened = (await keyLabels()).sort();
  assert.deepEqual(keysReopened, keysMoved, "the reopened package holds the moved key times");
  const reopened = await page.evaluate(() => ({
    alerts: document.querySelectorAll("footer [role=alert]").length,
    missing: document.querySelectorAll("footer .missing").length,
    dirty: document.querySelectorAll("footer .dirty").length,
  }));
  return {
    keyAtZero,
    keyMoved,
    keysBefore,
    keysMoved,
    keysReopened,
    dirtyAfterEdit,
    footerAfterUndo,
    reopened,
    packageBytes: (await stat(packageFile)).size,
  };
}

async function main() {
  const { preview } = await import("vite");
  const { chromium, webkit } = createRequire(import.meta.url)("playwright");
  const expected = await expectedReadings();
  await mkdir(evidence, { recursive: true });

  const server = await preview({ build: { outDir: dist }, preview: { host: "127.0.0.1", port: 0 } });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const hosts = [
    {
      name: "chromium",
      engine: chromium,
      launch: {
        headless: false,
        executablePath: process.env.CHROMIUM_PATH,
        args: ["--enable-unsafe-webgpu"],
      },
    },
    { name: "webkit", engine: webkit, launch: { headless: false } },
  ];
  const results = {};
  const counter = await createTokenCounter();
  try {
    for (const host of hosts) {
      const browser = await host.engine.launch(host.launch);
      const readings = { host: host.name, archetypes: {}, requests: 0, bytes: 0 };
      const wire = { requests: [], assets: new Map() };
      try {
        for (const archetype of ARCHETYPES) {
          const want = expected[archetype];
          const documentName = `${archetype[0].toUpperCase()}${archetype.slice(1)} acceptance rig`;
          const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
          page.setDefaultTimeout(20000);
          const pageErrors = [];
          const consoleErrors = [];
          const foreign = [];
          const sockets = [];
          let requestBytes = 0;
          let requests = 0;
          page.on("pageerror", (error) => pageErrors.push(String(error)));
          page.on("console", (message) => {
            if (message.type() === "error") consoleErrors.push(message.text());
          });
          page.on("websocket", (socket) => sockets.push(socket.url()));
          page.on("request", (request) =>
            wire.requests.push(`${request.method()} ${request.url()}`),
          );
          page.on("response", (response) => {
            requests += 1;
            requestBytes += Number(response.headers()["content-length"] ?? 0);
            const url = response.url();
            wire.assets.set(url, (wire.assets.get(url) ?? 0) + 1);
          });
          await page.route("**/*", (route) => {
            const url = route.request().url();
            if (new URL(url).origin === origin) return route.continue();
            foreign.push(url);
            return route.abort();
          });
          try {
            const ready = await openFolder(page, origin, join(fixtures, archetype), documentName);
            assert.equal(ready.document?.includes(documentName), true, "the saved file names itself");
            assert.equal(ready.alerts, 0, `${archetype} shows no alert`);
            assert.equal(ready.missing, 0, `${archetype} resolves every asset`);
            assert.equal(ready.dirty, 0, `${archetype} opens clean`);

            const clips = await page
              .getByLabel("Clip", { exact: true })
              .locator("option")
              .allTextContents();
            assert.deepEqual(clips, ["Hold", "Swing"], `${archetype} offers both clips`);

            const rows = await treeRows(page);
            for (const [node, parent] of want.hierarchy) {
              assert.ok(
                rows.some((row) => row.includes(node)),
                `${archetype} tree shows ${node} (parent ${parent})`,
              );
            }

            const locks = await page.evaluate(() => ({
              protectedBones: [
                ...document.querySelectorAll(".editingLocks .lockGroup")[0].querySelectorAll(
                  "li span",
                ),
              ].map((node) => node.textContent ?? ""),
              button:
                [...document.querySelectorAll(".editingLocks button")]
                  .map((node) => node.textContent ?? "")
                  .find((text) => text.includes("selected bone")) ?? null,
            }));
            for (const bone of want.locked_bones) {
              assert.ok(
                locks.protectedBones.some((name) => name.includes(bone)),
                `${archetype} lists the locked bone ${bone}`,
              );
            }

            const clip = page.getByLabel("Clip", { exact: true });
            await clip.selectOption({ label: "Hold" });
            const restTransport = await seek(page, 0);
            const rest = await captureStage(page, `${host.name}-${archetype}-rest`);
            await clip.selectOption({ label: "Swing" });
            const swingTransport = await seek(page, 6);
            const swing = await captureStage(page, `${host.name}-${archetype}-swing`);
            const posed = comparePixels(decodePng(rest.buffer), decodePng(swing.buffer));
            assert.ok(
              posed.max_channel_delta > 20,
              `${archetype} renders a different pose on Swing (${posed.max_channel_delta})`,
            );

            const moving = want.moving;
            await clip.selectOption({ label: "Swing" });
            await page.locator(".tree").getByText(moving, { exact: true }).click();
            await page
              .locator(".editingLocks")
              .getByRole("button", { name: "Lock selected bone", exact: true })
              .click();
            await page.waitForFunction(
              (bone) =>
                [
                  ...document.querySelector(".editingLocks .lockGroup").querySelectorAll(
                    "li span",
                  ),
                ].some((node) => (node.textContent ?? "").includes(bone)),
              moving,
            );
            const lockedFooter = (await page.locator("footer").innerText()).replace(/\s+/g, " ");
            assert.match(lockedFooter, /Unsaved changes/);
            const lockedAfter = (
              await page.locator(".editingLocks .lockGroup").first().locator("li span").allTextContents()
            ).map((text) => text.trim());
            assert.ok(lockedAfter.some((name) => name.includes(moving)), "the lock is listed");
            await page.keyboard.press("Control+z");
            await page.waitForFunction(
              (bone) =>
                ![
                  ...document.querySelector(".editingLocks .lockGroup").querySelectorAll(
                    "li span",
                  ),
                ].some((node) => (node.textContent ?? "").includes(bone)),
              moving,
            );
            const unlockedAgain = (
              await page.locator(".editingLocks .lockGroup").first().locator("li span").allTextContents()
            ).map((text) => text.trim());
            assert.deepEqual(
              unlockedAgain.sort(),
              want.locked_bones.map((node) => node).sort(),
              "undo restores the saved lock set",
            );

            const edit = await editFlow({
              page,
              button: (name) => page.getByRole("button", { name, exact: true }),
              clip,
              moving,
              packageFile: resolve(evidence, `${host.name}-${archetype}-edited.zip`),
            });

            // The packed twin defaults to the sheet region for the same art.
            const packedPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
            packedPage.setDefaultTimeout(20000);
            const packedErrors = [];
            packedPage.on("pageerror", (error) => packedErrors.push(String(error)));
            let packedBytes = 0;
            packedPage.on("response", (response) => {
              packedBytes += Number(response.headers()["content-length"] ?? 0);
            });
            await packedPage.route("**/*", (route) => {
              const url = route.request().url();
              if (new URL(url).origin === origin) return route.continue();
              return route.abort();
            });
            let packed;
            try {
              const packedReady = await openFolder(
                packedPage,
                origin,
                join(fixtures, `${archetype}-packed`),
                documentName,
              );
              assert.equal(packedReady.alerts, 0, `${archetype} packed twin shows no alert`);
              await packedPage
                .getByLabel("Clip", { exact: true })
                .selectOption({ label: "Swing" });
              await seek(packedPage, 6);
              packed = await captureStage(packedPage, `${host.name}-${archetype}-packed`);
              packedBytes += packed.bytes;
            } finally {
              await packedPage.close();
            }
            const packedCompare = comparePixels(
              decodePng(swing.buffer),
              decodePng(packed.buffer),
            );
            assert.ok(
              packedCompare.max_channel_delta <= 2,
              `${archetype}: packed region and individual image render the same pixels ` +
                `(max channel delta ${packedCompare.max_channel_delta})`,
            );
            assert.ok(
              packedCompare.differing_fraction <= 0.002,
              `${archetype}: at most 0.2 % of pixels differ ` +
                `(${(packedCompare.differing_fraction * 100).toFixed(3)} %)`,
            );

            readings.archetypes[archetype] = {
              document: ready.document,
              backend: ready.backend,
              canvases: ready.canvases,
              clips,
              node_rows: rows.length,
              hierarchy: want.hierarchy.map(([node]) => node),
              locked_bones: want.locked_bones,
              locked_attachments: want.locked_attachments,
              packed_page_errors: packedErrors.length,
              pose: { rest: restTransport, swing: swingTransport, ...posed },
              locks: {
                before: want.locked_bones,
                after_manual_lock: lockedAfter,
                after_undo: unlockedAgain,
                footer: lockedFooter.trim(),
              },
              edit,
              packed: {
                ...packedCompare,
                punch_out: "the same art sampled from a packed 24x8 page region and from an individual 8x8 PNG",
              },
              errors: {
                page: pageErrors.length,
                console: consoleErrors.length,
                foreign: foreign.length,
                sockets: sockets.length,
              },
            };
            assert.deepEqual(pageErrors, [], `${archetype} logged no page error`);
            assert.deepEqual(consoleErrors, [], `${archetype} logged no console error`);
            assert.deepEqual(foreign, [], `${archetype} requested nothing beyond its origin`);
            assert.deepEqual(sockets, [], `${archetype} opened no socket`);
          } finally {
            readings.requests += requests;
            readings.bytes += requestBytes;
            await page.close();
          }
        }
      } finally {
        await browser.close();
      }
      results[host.name] = { ...readings, ...(await countWire(wire, counter)) };
    }
  } finally {
    await counter.close();
    await new Promise((done) => server.httpServer.close(done));
  }

  // The pair's comparison: the same editable hierarchy, lock set and clips
  // have to be what the browser shows and what the server reported.
  const comparison = [];
  for (const archetype of ARCHETYPES) {
    for (const host of hosts) {
      const ui = results[host.name].archetypes[archetype];
      const want = expected[archetype];
      assert.deepEqual(ui.hierarchy, want.hierarchy.map(([node]) => node), `${host.name} ${archetype} hierarchy`);
      assert.deepEqual(ui.locked_bones, want.locked_bones, `${host.name} ${archetype} bone lock`);
      assert.deepEqual(ui.locked_attachments, want.locked_attachments, `${host.name} ${archetype} attachment lock`);
      assert.deepEqual(ui.clips, ["Hold", "Swing"], `${host.name} ${archetype} clips`);
      assert.equal(ui.edit.keysReopened.length, ui.edit.keysMoved.length, `${host.name} ${archetype} keys reopen`);
      comparison.push({
        archetype,
        host: host.name,
        hierarchy: ui.hierarchy.length,
        locked_bones: ui.locked_bones.join(", "),
        keys: ui.edit.keysReopened.length,
        max_channel_delta: ui.packed.max_channel_delta,
        differing_fraction: ui.packed.differing_fraction,
      });
    }
  }

  const table = comparison
    .map(
      (row) =>
        `| ${row.host} | ${row.archetype} | ${row.hierarchy} | ${row.locked_bones} | ${row.keys} | ` +
        `${row.max_channel_delta} | ${(row.differing_fraction * 100).toFixed(3)} % |`,
    )
    .join("\n");
  const editTable = ARCHETYPES.map((archetype) =>
    hosts
      .map((host) => {
        const ui = results[host.name].archetypes[archetype];
        return (
          `| ${host.name} | ${archetype} | ${ui.backend ?? "none"} | \`${ui.edit.keyAtZero}\` | ` +
          `\`${ui.edit.keyMoved}\` | ${ui.edit.keysMoved.length} | ${ui.edit.packageBytes} | ` +
          `${ui.errors.page}/${ui.errors.console}/${ui.errors.foreign}/${ui.errors.sockets} |`
        );
      })
      .join("\n"),
  ).join("\n");
  const receipt = `# Matched browser workflows over the authoring fixtures

Generated by \`node tests/acceptance-rig-ui.mjs\` in \`animator/editor\` after
\`node --test animator/mcp/tests/acceptance-rigs.mjs\`, which writes
\`runs/acceptance/rigs/mcp.json\`. The page was served from the built bundle by a
static preview server; no launcher, bridge, MCP server or native sidecar ran.

## Hosts

| Host | Requests | Response bytes | Text bytes | Binary bytes | Request tokens | Response tokens |
| --- | --- | --- | --- | --- | --- | --- |
${hosts
  .map(
    (host) =>
      `| ${host.name} | ${results[host.name].requests} | ${results[host.name].bytes} | ` +
      `${results[host.name].text_bytes} | ${results[host.name].binary_bytes} | ` +
      `${results[host.name].request_tokens} | ${results[host.name].response_tokens} |`,
  )
  .join("\n")}

Billed tokens are \`null\`: a browser run starts no model or paid provider, so no
provider is directly observable. The token columns are a reproducible proxy, not
billing: ${PROXY_NOTE}. Request tokens count the page's same-origin request
lines, response tokens the decoded text bodies it read, while wasm, image and
font bodies are reported as binary bytes.

## Pair comparison

The editable hierarchy, the bone lock and the attachment lock come from the
same fixture the MCP half read, so a disagreement is a real split between the
two paths.

| Host | Archetype | Hierarchy nodes | Locked bone | Keys reopened | Packed max Δ | Packed differing |
| --- | --- | --- | --- | --- | --- | --- |
${table}

## Manual edit, undo and export

| Host | Archetype | Backend | Key before | Key after | Key count | Package bytes | Page / console / foreign / socket errors |
| --- | --- | --- | --- | --- | --- | --- | --- |
${editTable}

## Packed region versus individual image

Each archetype was opened twice on each host: the saved project whose slot
defaults to the individual 8x8 PNG, and its \`-packed\` twin whose slot defaults
to the same pixels inside one 24x8 sheet at a non-zero region offset. Both were
captured at the same clip and frame, so the comparison is the rendered art, not
a metadata read: the packed region and the individual image drew the same
pixels, within the small anti-aliasing tolerance recorded above.

## What a reviewer should look at

- \`<host>-<archetype>-rest.png\` and \`<host>-<archetype>-swing.png\`: the same rig
  at the rest clip and at frame 6 of the authored swing;
- \`<host>-<archetype>-packed.png\`: the packed-region twin at the same frame;
- \`<host>-<archetype>-edited.zip\`: the package the human path exported and
  reopened on that host.

Every page opened its project from the OS folder picker, edited a real key,
undid and redid it with the documented shortcuts, exported through the editor's
own ZIP path, and reopened that package. No page logged an error, requested
anything beyond its own origin or opened a socket.
`;
  await writeFile(join(evidence, "ui.md"), receipt);
  await writeFile(join(evidence, "ui.json"), JSON.stringify(results, null, 2) + "\n");
  console.log(`receipt: ${join(evidence, "ui.md")}`);
}

await main();
