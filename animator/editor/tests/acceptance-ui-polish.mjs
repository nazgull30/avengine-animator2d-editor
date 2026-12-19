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
//   4. nothing warns: no page error, no console error, no external request and
//      no bridge or MCP socket.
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
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
      };
    });
    assert.equal(ready.document, "Humanoid Reference Rig", "the opened file names its document");
    assert.equal(ready.alerts, 0, "the shell shows no alert");
    assert.equal(ready.missing, 0, "every referenced asset resolved");
    assert.equal(ready.dirty, 0, "an untouched open file is not dirty");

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
  at frame 5 and frame 22 of the wave.

## Seeks

| Clip | Frame | Transport |
| --- | --- | --- |
${seeks.map((entry) => `| ${entry.tag} | ${entry.frame} | \`${entry.transport}\` |`).join("\n")}

## Gap

${gap === null ? "None." : gap}
`;
    await writeFile(resolve(evidence, "polish.md"), receipt);
    if (gap !== null) {
      console.log(`gap: ${gap}`);
      console.log("the shell, the saved clips and the controls were still checked");
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((done) => server.httpServer.close(done));
  }
}

await main();
