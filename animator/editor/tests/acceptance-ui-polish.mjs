// Human UI polish check on one saved project, with no MCP or editor connection.
//
//   cd animator/editor
//   NODE_PATH="<playwright-modules>" CHROMIUM_PATH="<chromium>" \
//     node tests/acceptance-ui-polish.mjs [project-dir] [evidence-dir] [dist-dir]
//
// The project folder defaults to `runs/acceptance/work/brief`, which
// `animator/mcp/tests/acceptance-brief.mjs` writes: the humanoid reference rig
// with the briefed `wave_brief` gesture and the generated `walk_brief` loop.
// The evidence directory defaults to `runs/acceptance/ui` and the bundle to the
// package's own `dist`.
//
// This is the human half of the acceptance hand-off and it is deliberately
// separate from the MCP run: the page is served from the built bundle by a
// static `vite preview` server, no launcher, bridge, native sidecar or MCP
// process is started, and every request that leaves the page's own origin is
// refused and recorded. What is checked is what a person sees:
//
//   1. the saved file opens from the folder picker, names its document, offers
//      both authored clips and reports no alert, missing asset or dirty state;
//   2. the shell keeps its chrome — clip and time controls, the layer panels,
//      the footer and the stage area — visible after a clip switch and a seek;
//   3. with a Rust GPU package in the bundle, one transport seek per clip
//      changes the rendered pixels, so the saved keys play back rather than
//      only existing; without that package the check records the documented
//      gap instead of pretending the stage rendered;
//   4. the human path edits a key: one rotation key is moved a frame later from
//      the key lane, undone and redone with the documented shortcut, exported
//      through the editor's own Export Package ZIP path, reopened through Open
//      Package and read back so the moved time has to survive the save;
//   5. a second browser context shadows WebGPU so the bundle's WebGL2 package
//      presents; the status must name `webgl2`, a stage must mount, two walk
//      frames must pose differently and the page must log no error — and the
//      same edit, undo, redo, export and reopen run again on that page, so the
//      human path is proved on both browser hosts instead of only the renderer
//      being compared between them;
//   6. nothing warns: no page error, no console error, no external request and
//      no bridge or MCP socket, on either page.
//
// Captures and `polish.md` land in the evidence directory for the independent
// visual review. The check fails on a page error, a console error, an external
// request, a control that disappeared or a renderer failure other than the
// documented missing package; it does not fail over a taste decision a reviewer
// should make.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const [projectArg, evidenceArg, distArg] = process.argv.slice(2);
const project = resolve(projectArg ?? resolve(repoRoot, "runs/acceptance/work/brief"));
const evidence = resolve(evidenceArg ?? resolve(repoRoot, "runs/acceptance/ui"));
const dist = resolve(distArg ?? resolve(here, "..", "dist"));

const digest = (buffer) => createHash("sha256").update(buffer).digest("hex").slice(0, 16);

/** Advance two animation frames so a captured page is settled. */
const settle = (page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );

/** Whether the bundle carries a Rust GPU package the renderer can load. */
function packagesPresent() {
  const present = [];
  for (const name of ["webgpu", "webgl2"]) {
    try {
      present.push(...readdirSync(resolve(dist, name)).map(file => `${name}/${file}`));
    } catch {
      // An absent directory is the documented state of a bundle built without
      // the opt-in package.
    }
  }
  return present.sort();
}

/**
 * The human path over one page: edit a real key, undo and redo it with the
 * documented shortcuts, export the project through the editor's own package
 * path and reopen that package.
 *
 * It runs twice in one check, once on the WebGPU page and once on the WebGL2
 * fallback page, so the same authoring path is proved on both browser hosts
 * rather than only the renderer being compared between them. Everything here
 * is a control a person uses: the bone tree, the key lane, the transport, the
 * Project menu and the OS file picker.
 */
async function humanEditFlow({ page, button, clip, packageFile }) {
  const readFooter = async () =>
    (await page.locator("footer").innerText()).replace(/\s+/g, " ").trim();
  const readKey = async () =>
    page.evaluate(
      () =>
        document
          .querySelector('.keyLane button[aria-pressed="true"]')
          ?.getAttribute("aria-label") ?? null,
    );
  const keyLabels = async () =>
    page.locator('.keyLane button[aria-label^="Rotation key at "]').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label")),
    );
  await clip.selectOption({ label: "Walk Brief" });
  await page.locator(".tree").getByText("upper_arm_l", { exact: true }).click();
  const rotationKeys = page.locator('.keyLane button[aria-label^="Rotation key at "]');
  await rotationKeys.first().waitFor();
  const keysBefore = (await keyLabels()).sort();
  await rotationKeys.first().click();
  const keyAtZero = await readKey();
  await rotationKeys.first().press("Shift+ArrowRight");
  const keyMoved = await readKey();
  assert.notEqual(keyMoved, keyAtZero, "the rotation key moved to another frame");
  const keysMoved = (await keyLabels()).sort();
  assert.equal(keysMoved.length, keysBefore.length, "the edit moved a key, it did not add one");
  assert.ok(!keysMoved.includes(keyAtZero), "the old key time is gone after the move");
  assert.ok(keysMoved.includes(keyMoved), "the new key time is present after the move");
  const dirtyAfterEdit = await readFooter();
  assert.match(dirtyAfterEdit, /Unsaved changes/);
  assert.match(dirtyAfterEdit, /r1\b/);

  await page.keyboard.press("Control+z");
  await page.waitForFunction(
    (label) => !document.querySelector(`.keyLane button[aria-label="${label}"]`),
    keyMoved,
  );
  const keysUndone = (await keyLabels()).sort();
  assert.deepEqual(keysUndone, keysBefore, "undo restores the authored key times");
  const footerAfterUndo = await readFooter();
  assert.match(footerAfterUndo, /In memory/, "undo leaves the document matching the last save");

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
  const footerAfterRedo = await readFooter();
  assert.match(footerAfterRedo, /Unsaved changes/);

  const packageDownload = page.waitForEvent("download");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Export Package ZIP", exact: true }).click();
  await (await packageDownload).saveAs(packageFile);
  assert.ok((await stat(packageFile)).size > 0, "the exported package carries bytes");
  assert.match(await readFooter(), /In memory/, "the save marks the document as saved");

  const reopenedPicker = page.waitForEvent("filechooser");
  await button("Project").click();
  await page.getByRole("menuitem", { name: "Open Package", exact: true }).click();
  await (await reopenedPicker).setFiles(packageFile);
  await page.waitForFunction(
    () => document.querySelector(".documentName")?.textContent?.includes("Humanoid Reference Rig"),
  );
  await page.locator(".portableProject > button:enabled").waitFor();
  const reopened = await page.evaluate(() => ({
    document: document.querySelector(".documentName")?.textContent ?? null,
    alerts: document.querySelectorAll("footer [role=alert]").length,
    missing: document.querySelectorAll("footer .missing").length,
    dirty: document.querySelectorAll("footer .dirty").length,
  }));
  assert.equal(reopened.document, "Humanoid Reference Rig");
  assert.equal(reopened.alerts, 0, "the reopened package shows no alert");
  assert.equal(reopened.missing, 0, "the reopened package resolves every asset");
  assert.equal(reopened.dirty, 0, "a freshly opened package is not dirty");
  // A package import opens in Setup; the key timeline comes back with the
  // Animate mode selected, exactly as a person would find it.
  if ((await page.locator('select[aria-label="Clip"]').count()) === 0) {
    await page.getByRole("button", { name: "Animate", exact: true }).click();
  }
  await page.locator(".tree").getByText("upper_arm_l", { exact: true }).click();
  await clip.selectOption({ label: "Walk Brief" });
  await page.locator('.keyLane button[aria-label^="Rotation key at "]').first().waitFor();
  const keysReopened = (await keyLabels()).sort();
  assert.deepEqual(keysReopened, keysMoved, "the saved package carries the edited key times");
  assert.ok(keysReopened.includes(keyMoved), "the reopened project holds the moved key");

  return {
    keyAtZero,
    keyMoved,
    keysBefore,
    keysMoved,
    keysReopened,
    dirtyAfterEdit,
    footerAfterUndo,
    footerAfterRedo,
    reopened,
    packageBytes: (await stat(packageFile)).size,
    packageFile,
  };
}

async function main() {
  const { preview } = await import("vite");
  const { chromium } = createRequire(import.meta.url)("playwright");

  const document = await readFile(resolve(project, "animator.ron"), "utf8");
  assert.match(document, /Humanoid Reference Rig/, "the saved project is the acceptance one");
  await mkdir(evidence, { recursive: true });
  const packages = packagesPresent();

  const server = await preview({
    build: { outDir: dist },
    preview: { host: "127.0.0.1", port: 0 },
  });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({
      // A headless Chromium reports a lost GPU device before the first frame on
      // this machine, so the stage would be indistinguishable from a defect.
      headless: false,
      executablePath: process.env.CHROMIUM_PATH,
      args: ["--enable-unsafe-webgpu"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    const pageErrors = [];
    const consoleErrors = [];
    const foreign = [];
    const sockets = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("websocket", (socket) => sockets.push(socket.url()));
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (new URL(url).origin === origin) return route.continue();
      foreign.push(url);
      return route.abort();
    });

    await page.goto(origin);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("Project").waitFor();
    // The OS folder picker is the only source here; the browser's own directory
    // API would need a permission prompt this check must not answer.
    await page.evaluate(() => {
      window.showDirectoryPicker = undefined;
    });
    const picker = page.waitForEvent("filechooser");
    await button("Project").click();
    await page.getByRole("menuitem", { name: "Open Project folder", exact: true }).click();
    await (await picker).setFiles(project);
    await page.waitForFunction(
      () => document.querySelector(".portableProject > button:enabled"),
    );

    const canvas = page.locator("canvas").first();
    // The status line publishes its backend once a host presents, not while it
    // is still loading, so wait for a canvas or for the documented fallback.
    await canvas.waitFor({ timeout: 20000 }).catch(() => {});
    const ready = await page.evaluate(() => {
      const status = document.querySelector(".rendererStatus");
      return {
        document: document.querySelector(".documentName")?.textContent ?? null,
        alerts: document.querySelectorAll("footer [role=alert]").length,
        missing: document.querySelectorAll("footer .missing").length,
        dirty: document.querySelectorAll("footer .dirty").length,
        canvases: document.querySelectorAll("canvas").length,
        renderer: status?.textContent ?? null,
        detail: status?.dataset?.rendererDetail ?? null,
        backend: status?.dataset?.rendererBackend ?? null,
      };
    });
    assert.equal(ready.document, "Humanoid Reference Rig", "the opened file names its document");
    assert.equal(ready.alerts, 0, "the shell shows no alert");
    assert.equal(ready.missing, 0, "every referenced asset resolved");
    assert.equal(ready.dirty, 0, "an untouched open file is not dirty");
    if (ready.canvases > 0) {
      assert.ok(
        ["webgpu", "webgl2"].includes(ready.backend),
        `the renderer names the backend it presents with: ${ready.backend}`,
      );
    }

    // A missing GPU package is the one documented reason the stage may not
    // present. Any other renderer failure is a defect this check must report.
    let gap = null;
    if (ready.canvases === 0) {
      assert.equal(
        packages.length,
        0,
        `a bundle with ${packages.join(", ")} still presented no stage: ${ready.detail}`,
      );
      gap =
        `no Rust GPU package in ${dist}: the bundle carries none, so the stage ` +
        `reports "${ready.renderer}" with detail "${ready.detail}". Build the ` +
        `package with animator/crates/wasm-render/build.sh and rebuild the bundle.`;
    }

    const clip = page.getByLabel("Clip", { exact: true });
    // The list is the authored display name; ids stay out of the choice, so the
    // check asserts the names a person reads and selects by.
    const clips = await clip.locator("option").allTextContents();
    for (const authored of ["Wave Hello", "Walk Brief"]) {
      assert.ok(
        clips.includes(authored),
        `the clip list offers ${authored}: ${clips.join(", ")}`
      );
    }

    // The transport is the frame ruler; the events editor's numeric time field
    // is a different control and would not move the playhead. A ruler click lands
    // on the nearest frame, so the seek finishes with arrow keys and reads the
    // published aria-valuenow back instead of assuming the click landed exactly.
    const frame = page.getByRole("slider", { name: "Frame" });
    const seek = async (target) => {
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
      const now = Number(await frame.getAttribute("aria-valuenow"));
      assert.equal(now, target, `the ruler landed on frame ${now}, wanted ${target}`);
      const transport = (await page.locator(".transport code").textContent()).trim();
      assert.match(
        transport,
        new RegExp(`F\\s*${String(target).padStart(2, "0")}$`),
        "the transport publishes the frame the ruler holds",
      );
      return transport;
    };
    const stage = async (name) => {
      const options = { path: resolve(evidence, `${name}.png`) };
      if (gap === null) options.clip = await canvas.boundingBox();
      const buffer = await page.screenshot(options);
      return { name, bytes: buffer.length, sha256: digest(buffer) };
    };
    const window = async (name) => {
      await settle(page);
      const buffer = await page.screenshot({ path: resolve(evidence, `${name}.png`) });
      return { name, bytes: buffer.length, sha256: digest(buffer) };
    };
    const poses = [];
    const windows = [];
    const seeks = [];
    for (const [tag, name, first, second] of [
      ["walk", "Walk Brief", 2, 13],
      ["wave", "Wave Hello", 5, 22],
    ]) {
      await clip.selectOption({ label: name });
      seeks.push({ tag, frame: first, transport: await seek(first) });
      poses.push(await stage(`${tag}-a`));
      seeks.push({ tag, frame: second, transport: await seek(second) });
      poses.push(await stage(`${tag}-b`));
      windows.push(await window(tag));
    }
    if (gap === null) {
      const [walkA, walkB, waveA, waveB] = poses;
      assert.notEqual(walkA.sha256, walkB.sha256, "walk_brief renders two different poses");
      assert.notEqual(waveA.sha256, waveB.sha256, "wave_brief renders two different poses");
    }

    // The shell keeps its controls visible after a clip switch and a seek,
    // which is the polish question this check answers.
    const chrome = {
      clip: await clip.isVisible(),
      ruler: await frame.isVisible(),
      footer: await page.locator("footer").isVisible(),
      viewport: await page.locator(".viewport").isVisible(),
    };
    for (const [name, visible] of Object.entries(chrome)) {
      assert.equal(visible, true, `${name} stays visible after editing the transport`);
    }

    // The human path edits a key, not only a playhead: the walk clip's
    // upper_arm_l rotation key is moved a frame later from the key lane, undone
    // and redone with the documented shortcuts, exported through the editor's
    // own Export Package ZIP path and reopened through Open Package. The same
    // flow runs again on the WebGL2 page further down.
    const edit = await humanEditFlow({
      page,
      button,
      clip,
      packageFile: resolve(evidence, "edited-project.zip"),
    });
    const {
      keyAtZero,
      keyMoved,
      keysBefore,
      keysMoved,
      keysReopened,
      dirtyAfterEdit,
      footerAfterUndo,
      footerAfterRedo,
      reopened,
    } = edit;

    // The fallback host is exercised in its own context with WebGPU shadowed,
    // so the same Rust renderer presents through WebGL2 and says so.
    const webgl2 = {
      backend: null,
      canvases: 0,
      poses: [],
      errors: [],
      errorsConsole: [],
      foreign: [],
      sockets: [],
      edit: null,
      gap: null,
    };
    if (packages.some((file) => file.startsWith("webgl2/"))) {
      const fallback = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        const page2 = await fallback.newPage();
        page2.setDefaultTimeout(15000);
        page2.on("pageerror", (error) => webgl2.errors.push(String(error)));
        // The fallback page is held to the same isolation as the primary one: a
        // static bundle, no request beyond its own origin, no bridge socket.
        page2.on("console", (message) => {
          if (message.type() === "error") webgl2.errorsConsole.push(message.text());
        });
        page2.on("websocket", (socket) => webgl2.sockets.push(socket.url()));
        await page2.route("**/*", (route) => {
          const url = route.request().url();
          if (new URL(url).origin === origin) return route.continue();
          webgl2.foreign.push(url);
          return route.abort();
        });
        await page2.addInitScript(() => {
          if (!navigator.gpu) return;
          const gpu = navigator.gpu;
          Object.defineProperty(navigator, "gpu", {
            configurable: true,
            value: {
              requestAdapter: async () => {
                throw new Error("acceptance: WebGPU shadowed so the WebGL2 fallback presents");
              },
              getPreferredCanvasFormat: (...args) => gpu.getPreferredCanvasFormat(...args),
              wgslLanguageFeatures: gpu.wgslLanguageFeatures,
            },
          });
        });
        await page2.goto(origin);
        // The primary page already routes the folder picker through the file
        // input; the fallback page needs the same opt-out, or it would open the
        // real OS directory picker this check must not answer.
        await page2.getByRole("button", { name: "Project", exact: true }).waitFor();
        await page2.evaluate(() => {
          window.showDirectoryPicker = undefined;
        });
        const picker2 = page2.waitForEvent("filechooser");
        await page2.getByRole("button", { name: "Project", exact: true }).click();
        await page2.getByRole("menuitem", { name: "Open Project folder", exact: true }).click();
        await (await picker2).setFiles(project);
        await page2.locator(".portableProject > button:enabled").waitFor();
        const status = page2.locator("[data-renderer-status]");
        await status.waitFor();
        await page2.locator("canvas").first().waitFor({ timeout: 20000 });
        // The status line publishes its backend once the host has presented, not
        // while the package is still loading, so the attribute is waited for
        // rather than sampled after the first canvas.
        await page2.waitForFunction(() =>
          Boolean(
            document.querySelector("[data-renderer-status]")?.dataset?.rendererBackend,
          ),
        );
        webgl2.backend = await status.getAttribute("data-renderer-backend");
        webgl2.canvases = await page2.locator("canvas").count();
        assert.equal(
          webgl2.backend,
          "webgl2",
          `the fallback status names the backend: ${await status.innerText()}`,
        );
        assert.ok(webgl2.canvases > 0, "the WebGL2 host presents a stage");
        const clip2 = page2.getByLabel("Clip", { exact: true });
        await clip2.selectOption({ label: "Walk Brief" });
        const frame2 = page2.getByRole("slider", { name: "Frame" });
        const go = async (target) => {
          const max = Number(await frame2.getAttribute("aria-valuemax"));
          const box = await frame2.boundingBox();
          await frame2.click({
            position: {
              x: Math.round((box.width * target) / Math.max(1, max)),
              y: Math.round(box.height / 2),
            },
          });
          for (let step = 0; step < 8; step += 1) {
            const landed = Number(await frame2.getAttribute("aria-valuenow"));
            if (landed === target) break;
            await frame2.press(landed < target ? "ArrowRight" : "ArrowLeft");
          }
          assert.equal(Number(await frame2.getAttribute("aria-valuenow")), target);
        };
        const canvas2 = page2.locator("canvas").first();
        const shot2 = async (name) => {
          await settle(page2);
          const buffer = await page2.screenshot({
            path: resolve(evidence, `${name}.png`),
            clip: await canvas2.boundingBox(),
          });
          return digest(buffer);
        };
        await go(2);
        webgl2.poses.push(await shot2("webgl2-a"));
        await go(13);
        webgl2.poses.push(await shot2("webgl2-b"));
        assert.notEqual(
          webgl2.poses[0],
          webgl2.poses[1],
          "the WebGL2 stage poses the walk at two frames",
        );

        // The same authoring path on the fallback host: edit a key, undo and redo
        // it, export the package and reopen it. Nothing about the key lane is
        // renderer specific, which is exactly what this repeat shows — the human
        // path does not depend on which GPU host presented.
        const button2 = (name) => page2.getByRole("button", { name, exact: true });
        webgl2.edit = await humanEditFlow({
          page: page2,
          button: button2,
          clip: page2.getByLabel("Clip", { exact: true }),
          packageFile: resolve(evidence, "edited-project-webgl2.zip"),
        });
        assert.equal(
          webgl2.edit.reopened.document,
          "Humanoid Reference Rig",
          "the WebGL2 page reopened the saved package",
        );
        assert.deepEqual(webgl2.errors, [], "the WebGL2 page logged no error");
        assert.deepEqual(
          webgl2.errorsConsole,
          [],
          "the WebGL2 console logged no error",
        );
        assert.deepEqual(
          webgl2.foreign,
          [],
          "the WebGL2 page requested nothing beyond its own origin",
        );
        assert.deepEqual(webgl2.sockets, [], "the WebGL2 page opened no socket");
        assert.deepEqual(
          webgl2.edit.keysReopened,
          webgl2.edit.keysMoved,
          "the WebGL2 reopened package holds the edited key times",
        );
      } finally {
        await fallback.close();
      }
    } else {
      webgl2.gap =
        `no webgl2 package in ${dist}: build it with ` +
        `animator/crates/wasm-render/build-webgl.sh and rebuild the bundle, so ` +
        `the fallback host is a documented gap rather than an untested claim.`;
    }

    assert.deepEqual(pageErrors, [], "the page logged no error");
    assert.deepEqual(consoleErrors, [], "the console logged no error");
    assert.deepEqual(foreign, [], "the page requested nothing beyond its own origin");
    assert.deepEqual(sockets, [], "no bridge or MCP socket was opened");

    const poseTable = poses
      .map((pose) => `| \`${pose.name}.png\` | ${pose.bytes} | \`${pose.sha256}\` |`)
      .join("\n");
    const windowTable = windows
      .map(
        (shot) => `| \`${shot.name}.png\` | ${shot.bytes} | \`${shot.sha256}\` |`,
      )
      .join("\n");
    const reopenedKeyList = keysReopened.join(", ");
    const webgl2Edit = webgl2.edit;
    const webgl2Text =
      webgl2.gap ??
      [
        "| Reading | Value |",
        "| --- | --- |",
        `| Active backend | ${webgl2.backend} |`,
        `| Canvases mounted | ${webgl2.canvases} |`,
        `| Stage pose hashes | ${webgl2.poses[0]}, ${webgl2.poses[1]} |`,
        `| Page errors | ${webgl2.errors.length} |`,
        `| Console errors | ${webgl2.errorsConsole.length} |`,
        `| Requests beyond origin | ${webgl2.foreign.length} |`,
        `| Bridge or MCP sockets | ${webgl2.sockets.length} |`,
        "",
        "WebGPU was shadowed so Chromium could not offer an adapter; the bundle's own",
        "WebGL2 package presented, the status named that backend, and the stage drew two",
        "different walk poses.",
        "",
        "The same authoring path then ran on that page: the `upper_arm_l` rotation key",
        "was moved one frame later from the key lane, undone with `Ctrl+Z`, redone with",
        "`Ctrl+Shift+Z`, exported through Export Package ZIP and reopened through Open",
        "Package.",
        "",
        "| Step | Reading |",
        "| --- | --- |",
        `| Rotation key before the edit | \`${webgl2Edit.keyAtZero}\` |`,
        `| Rotation key after one frame nudge | \`${webgl2Edit.keyMoved}\` |`,
        `| Footer after the edit | ${webgl2Edit.dirtyAfterEdit} |`,
        `| Footer after undo | ${webgl2Edit.footerAfterUndo} |`,
        `| Footer after redo | ${webgl2Edit.footerAfterRedo} |`,
        `| Reopened document | ${webgl2Edit.reopened.document} |`,
        `| Reopened key times | ${webgl2Edit.keysReopened.join(", ")} |`,
      ].join("\n");
    const gapText = [gap, webgl2.gap].filter(Boolean).join(" ") || "None.";
    const receipt = `# Human UI polish check

Generated by \`node tests/acceptance-ui-polish.mjs\` in \`animator/editor\`. The page
was served from the built bundle by a static preview server; no launcher, bridge,
MCP server or native sidecar ran, and the browser opened
\`${project}\` from the folder picker alone.

## Measured

| Reading | Value |
| --- | --- |
| Document | ${ready.document} |
| Clips offered | ${clips.join(", ")} |
| Alerts / missing assets / dirty | ${ready.alerts} / ${ready.missing} / ${ready.dirty} |
| Canvases mounted | ${ready.canvases} |
| GPU package files | ${packages.length === 0 ? "none" : packages.join(", ")} |
| Presenting backend | ${ready.backend ?? "none presented"} |
| Page errors | ${pageErrors.length} |
| Console errors | ${consoleErrors.length} |
| Requests beyond origin | ${foreign.length} |
| Bridge or MCP sockets | ${sockets.length} |

## Pose changes

| Capture | Bytes | SHA-256 |
| --- | --- | --- |
${poseTable}

${
  gap === null
    ? "Both saved clips posed differently at the two transport frames, so the committed keys reach the stage rather than a static rest pose."
    : "The stage did not present, so no pose comparison was made. This is the documented missing-package state, not a pixel result."
}

## Full-window captures

| Capture | Bytes | SHA-256 |
| --- | --- | --- |
${windowTable}

## What a reviewer should look at

- \`walk.png\` and \`wave.png\`: the window after the seek, so the transport, the
  clip list, the layer panels and the footer are all in one frame;
- \`walk-a.png\`, \`walk-b.png\`, \`wave-a.png\`, \`wave-b.png\`: the stage region only,
  for the silhouette and the pose read at frame 2 and frame 13 of the walk and
  at frame 5 and frame 22 of the wave;
- \`webgl2-a.png\`, \`webgl2-b.png\`: the same stage through the fallback host, at
  the same two walk frames, after WebGPU was shadowed;
- \`edited-project.zip\` and \`edited-project-webgl2.zip\`: the two packages the
  human path exported, one per browser host, each reopened by its own page.

## Seeks

| Clip | Frame | Transport |
| --- | --- | --- |
${seeks.map((entry) => `| ${entry.tag} | ${entry.frame} | \`${entry.transport}\` |`).join("\n")}

## Edit, history and save round trip

| Step | Reading |
| --- | --- |
| Rotation key before the edit | \`${keyAtZero}\` |
| Rotation key after one frame nudge | \`${keyMoved}\` |
| Rotation key count before / after | ${keysBefore.length} / ${keysMoved.length} |
| Footer after the edit | ${dirtyAfterEdit} |
| Footer after undo | ${footerAfterUndo} |
| Footer after redo | ${footerAfterRedo} |
| Reopened document | ${reopened.document} |
| Reopened alerts / missing / dirty | ${reopened.alerts} / ${reopened.missing} / ${reopened.dirty} |

\`edited-project.zip\` was written by the editor's own Export Package ZIP path and
opened again through Open Package. The reopened key times are
${reopenedKeyList}, so the moved key survived the save. Undo and redo were driven
by the documented keyboard shortcuts, not by a test-only API. The WebGL2 page
ran the same flow and wrote \`edited-project-webgl2.zip\`; its readings are in
the fallback section below.

## WebGL2 fallback

${webgl2Text}

## Gap

${gapText}
`;
    await writeFile(resolve(evidence, "polish.md"), receipt);
    if (gap !== null) {
      console.log(`gap: ${gap}`);
      console.log("the shell, the saved clips and the controls were still checked");
    }
    if (webgl2.gap !== null) console.log(`gap: ${webgl2.gap}`);
  } finally {
    if (browser) await browser.close();
    await new Promise((done) => server.httpServer.close(done));
  }
}

await main();
