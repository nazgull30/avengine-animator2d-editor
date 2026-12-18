// Chromium authoring check for the weighted path modifier form.
//
// Run with NODE_PATH pointing to Playwright and CHROMIUM_PATH to its browser:
//   node animator/editor/tests/weighted-path-ui.mjs [capture-dir]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const captures = process.argv[2];
if (captures) await mkdir(captures, { recursive: true });

const initial = {
  kind: "weighted_path",
  chain: ["body", "arm", "forearm"],
  spacing: 0.5,
  start: 0,
  path: {
    start: { point: { x: 0, y: 0 }, influences: [{ node: "body", weight: 1 }] },
    closed: false,
    segments: [{ kind: "line", to: { point: { x: 3, y: 0 } } }],
  },
};

const nodes = [
  { id: "root", name: "Root", parent: null },
  { id: "body", name: "Body", parent: "root" },
  { id: "arm", name: "Arm", parent: "body" },
  { id: "forearm", name: "Forearm", parent: "arm" },
];

const bundle = await build({
  stdin: {
    loader: "tsx",
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    contents: `
      import { createRoot } from 'react-dom/client';
      import { useState } from 'react';
      import { Parameters } from './modifiers/Parameters';
      function Panel({ initial }) {
        const [value, set] = useState(initial);
        window.value = value;
        window.setValue = set;
        return <Parameters nodes={window.nodes} duration={1} value={value} onChange={set}/>;
      }
      window.mount = initial => createRoot(document.querySelector('main')).render(<Panel initial={initial}/>);
    `,
  },
  jsx: "automatic",
  bundle: true,
  write: false,
  outdir: "out",
});

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 460, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.setContent(
    `<style>body{background:#10151d;margin:0;padding:12px;width:420px}main{display:grid}` +
      `fieldset{min-width:0}</style><main></main>`,
  );
  await page.evaluate(({ initial, nodes }) => {
    Object.assign(window, { initial, nodes });
  }, { initial, nodes });
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  }
  await page.evaluate(() => window.mount(window.initial));
  await page.getByLabel("Chain", { exact: true }).waitFor();

  const value = () => page.evaluate(() => window.value);
  assert.equal((await value()).kind, "weighted_path");
  assert.equal(await page.getByLabel("Chain", { exact: true }).inputValue(), "body, arm, forearm");

  // The start point is bound to Body; adding a second driver keeps the weights
  // normalized, so the authored state never becomes invalid.
  await page.getByRole("button", { name: "+ driver" }).first().click();
  let current = await value();
  const influences = current.path.start.influences;
  assert.equal(influences.length, 2);
  const total = influences.reduce((sum, entry) => sum + entry.weight, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, `weights sum to ${total}`);

  // Re-binding the first driver to Arm is a plain select change.
  await page.getByLabel("Driver", { exact: true }).first().selectOption("arm");
  current = await value();
  assert.equal(current.path.start.influences[0].node, "arm");

  // Author a cubic segment (two Bezier handles plus an end point).
  await page.getByRole("button", { name: "+ cubic segment" }).click();
  current = await value();
  assert.equal(current.path.segments.length, 2);
  assert.equal(current.path.segments[1].kind, "cubic");
  assert.equal(Object.keys(current.path.segments[1]).sort().join(","), "control1,control2,kind,to");

  // The placement mode is opt-in: tangent is the default and chain scale
  // stretches each bone to span the next sampled point.
  assert.equal(await page.getByLabel("Placement", { exact: true }).inputValue(), "tangent");
  await page.getByLabel("Placement", { exact: true }).selectOption("chain_scale");
  current = await value();
  assert.equal(current.mode, "chain_scale");

  // Close the loop and adjust spacing from the numeric fields.
  await page.getByLabel("Closed path", { exact: true }).check();
  const spacing = page.getByLabel("Spacing", { exact: true });
  await spacing.fill("1.25");
  await spacing.press("Enter");
  current = await value();
  assert.equal(current.path.closed, true);
  assert.equal(current.spacing, 1.25);

  // A JSON round-trip of the authored value re-renders the same controls and
  // preserves every point, influence and handle: the reopen guarantee.
  const saved = JSON.stringify(current);
  await page.evaluate(saved => {
    window.mount(JSON.parse(saved));
  }, saved);
  await page.getByLabel("Chain", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Chain", { exact: true }).inputValue(), "body, arm, forearm");
  assert.deepEqual(await value(), JSON.parse(saved));
  assert.equal(await page.getByLabel("Placement", { exact: true }).inputValue(), "chain_scale");
  assert.equal(await page.locator(".mp-weighted-point").count(), 5);

  assert.equal(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  assert.deepEqual(errors, []);
  if (captures) await page.screenshot({ path: `${captures}/weighted-path-ui.png`, fullPage: true });
  console.log("PASS: weighted path authoring, placement mode, normalized influences, handles and reopen");
} finally {
  await browser.close();
}
