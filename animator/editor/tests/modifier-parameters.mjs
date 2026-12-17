// Run with NODE_PATH pointing to Playwright and CHROMIUM_PATH to its browser.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const rig = require("../../crates/schema/tests/fixtures/rig_v2.json");
const kinds = rig.constraints.slice(2).map(c => c.kind);
const captures = process.argv[2];
if (captures) await mkdir(captures, { recursive: true });
const bundle = await build({
  stdin: { loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)), contents: `
    import { createRoot } from 'react-dom/client';
    import { useState } from 'react';
    import { Parameters } from './modifiers/Parameters';
    import { defaultModifier, modifierLabels } from './modifiers/defaults';
    const nodes = window.nodes;
    function Panel({initial}) {
      const [value, set] = useState(initial);
      window.values[value.kind] = value;
      return <section><h2>{modifierLabels[value.kind]}</h2>
        <Parameters nodes={nodes} duration={1} value={value} onChange={set}/></section>;
    }
    window.defaults = Object.keys(modifierLabels).map(type => defaultModifier(type, nodes, 1, 'body'));
    window.missing = [defaultModifier('foot_lock', nodes, 0), defaultModifier('copy_transform', nodes.slice(0,1), 1),
      defaultModifier('two_bone_ik', nodes.slice(0,3), 1)];
    createRoot(document.querySelector('main')).render(window.initial.map(v => <Panel key={v.kind} initial={v}/>));
  ` },
  jsx: "automatic", bundle: true, write: false, outdir: "out",
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.setContent(`<style>body{background:#10151d;margin:0}main{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:8px}section{min-width:0;background:#202934;padding:12px;border-radius:6px}h2{font:600 14px system-ui;color:#efeff5;margin:0 0 10px}@media(max-width:500px){main{grid-template-columns:1fr}}</style><main></main>`);
  await page.evaluate(({ initial, nodes }) => {
    Object.assign(window, { initial, nodes, values: {} });
  }, { initial: kinds, nodes: rig.skeleton.nodes });
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  }
  await page.locator("fieldset").last().waitFor();
  const values = () => page.evaluate(() => Object.values(window.values));
  assert.deepEqual(await values(), kinds);
  const defaults = await page.evaluate(() => window.defaults);
  assert.deepEqual(defaults.map(v => v.kind), [...kinds.map(v => v.kind), "parameter_driver", "weighted_path"]);
  assert.deepEqual(defaults[2].history, { capacity: 32, samples: [] });
  assert.deepEqual(defaults[4], { ...kinds[4], pole: null });
  assert.deepEqual(await page.evaluate(() => window.missing), [null, null, null]);
  const capture = async name => {
    assert.equal(await page.locator("section").evaluateAll(items => items.every(s => s.scrollWidth <= s.clientWidth)), true);
    if (captures) await page.screenshot({ path: `${captures}/${name}.png`, fullPage: true });
  };
  const field = label => page.getByLabel(label, { exact: true });
  async function edit(label, text, invalid = false) {
    const input = field(label).first();
    await input.fill(text);
    assert.equal(await input.getAttribute("aria-invalid"), String(invalid), label);
    await input.press(invalid ? "Tab" : "Enter");
  }
  await capture("before");
  await page.setViewportSize({ width: 228, height: 540 });
  await capture("narrow-before");
  await edit("Damping", "1.1", true);
  await edit("Capacity", "1", true);
  await edit("Minimum (°)", "-300", true);
  await edit("Minimum (°)", "90", true);
  await edit("End (s)", "0.7", true);
  await edit("Move X", "-1", true);
  await edit("Maximum (°)", "0", true);
  await field("Offset (°)").fill("78");
  await field("Offset (°)").press("Escape");
  assert.deepEqual(await values(), kinds);
  await edit("Offset (°)", "45");
  await field("Limit angle").uncheck();
  await field("Node").first().selectOption("body");
  await edit("Minimum (°)", "-90");
  await edit("Capacity", "16");
  await edit("Gravity Y", "-6");
  await edit("End (s)", "0.4");
  await page.getByText("+ Add window").click();
  assert.equal((await values())[3].windows.length, 3);
  await field("Remove window 2").click();
  await field("Root").selectOption("root");
  await field("Pole point").uncheck();
  assert.equal((await values())[4].pole, null);
  await field("Pole point").check();
  await edit("Pole X", "2.5");
  await field("Source").selectOption("ik_target");
  await edit("Move X", "0.35");
  const [look, limit, spring, foot, ik, copy] = await values();
  assert.deepEqual(look, { ...kinds[0], offset_rad: Math.PI / 4, max_angle_rad: null, node: "body" });
  assert.equal(limit.min_rad, -Math.PI / 2);
  assert.deepEqual(spring.history, { ...kinds[2].history, capacity: 16 });
  assert.equal(spring.gravity.y, -6);
  assert.deepEqual(foot.windows, [{ start_s: 0, end_s: 0.4 }, { start_s: 0.9, end_s: 1 }]);
  assert.deepEqual(ik, { ...kinds[4], root: "root", mid: "body", tip: "arm", pole: { x: 2.5, y: 1 } });
  assert.deepEqual(copy, { ...kinds[5], source: "ik_target", target: "body", coefficients: { ...kinds[5].coefficients, translation_x: 0.35 } });
  await capture("narrow-after");
  await page.setViewportSize({ width: 960, height: 540 });
  await capture("after");
  assert.deepEqual(errors, []);
  console.log("PASS: six v2 parameter forms, defaults, edits, bounds, history and narrow layout");
} finally {
  await browser.close();
}
