// NODE_PATH supplies Playwright; CHROMIUM_PATH selects the granted executable.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const rig = require("../../crates/schema/tests/fixtures/rig_v2.json");
const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
const bundle = await build({
  stdin: { loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)), contents: `
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {Stack} from './modifiers/Stack';
    const root = createRoot(document.querySelector('main'));
    window.intents = [];
    let props = {constraints: [], nodes: [], clips: [], activeClipId: null,
      playhead: 0.5, selectedNodeId: 'body', onIntent: intent => window.intents.push(intent)};
    window.show = patch => {
      props = {...props, ...patch};
      flushSync(() => root.render(<Stack {...props}/>));
    };
    window.show({});
  ` }, jsx: "automatic", bundle: true, write: false, outdir: "out",
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 228, height: 720 } });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.setContent('<style>body{margin:0;background:#151c25}</style><main></main>');
  for (const file of bundle.outputFiles) {
    const content = file.text;
    if (file.path.endsWith(".css")) await page.addStyleTag({ content });
    else await page.addScriptTag({ content });
  }
  const show = patch => page.evaluate(p => window.show(p), patch);
  const next = async () => {
    const intents = await page.evaluate(() => window.intents.splice(0));
    assert.equal(intents.length, 1, JSON.stringify(intents));
    return intents[0];
  };
  const button = name => page.getByRole("button", { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const hit = async (label, expected) => {
    await button(label).press("Enter");
    assert.deepEqual(await next(), expected);
  };
  const fit = async name => {
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('section, article, input, button, select')]
      .filter(el => el.getBoundingClientRect().right > 228 || el.getBoundingClientRect().left < 0 || el.scrollWidth > el.clientWidth + 1 && el.matches('section, article'))
      .map(el => el.outerHTML.slice(0, 100))), []);
    if (output && name) await page.screenshot({ path: `${output}/${name}.png`, fullPage: true });
  };
  assert.ok(await button("Add modifier").isDisabled());
  await fit("empty");
  const clip = rig.clips[0], clipId = clip.id;
  await show({ nodes: rig.skeleton.nodes, constraints: rig.constraints, clips: [clip], activeClipId: clipId });
  await hit("Add IK", { type: "addIK" });
  for (const { kind } of rig.constraints.slice(2)) {
    await field("Modifier type").selectOption(kind.kind);
    await button("Add modifier").press("Space");
    const action = await next();
    assert.equal(action.type, "add");
    assert.equal(action.kind.kind, kind.kind);
    if (kind.kind === "look_at") assert.equal(action.kind.node, "body");
  }
  assert.equal(await page.locator("article").count(), 8);
  assert.ok(await button("Move Legacy Arm IK up").isDisabled());
  assert.ok(await button("Move Body Copy down").isDisabled());
  await button("Legacy Arm IK").press("Enter");
  await hit("Edit IK", { type: "editIK", id: "upper_ik" });
  await button("Legacy Target Offset").click();
  assert.ok(await page.getByText("Transform", { exact: true }).isVisible());
  for (const c of rig.constraints.slice(2)) {
    await button(c.name).click();
    await fit(c.id === "arm_limit" ? "rotation" : null);
  }
  const id = "arm_limit";
  await button("Arm Limit").press("Space");
  await field("Minimum (°)").fill("0");
  await field("Minimum (°)").press("Enter");
  const limit = rig.constraints.find(c => c.id === id);
  assert.deepEqual(await next(), { type: "patch", id, changes: { kind: { ...limit.kind, min_rad: 0 } } });
  await hit("Move Arm Limit up", { type: "move", id, direction: -1 });
  await hit("Move Arm Limit down", { type: "move", id, direction: 1 });
  const enabled = field("Enable Arm Limit");
  await enabled.press("Space");
  assert.deepEqual(await next(), { type: "patch", id, changes: { enabled: false } });
  assert.ok(await enabled.isChecked()); // no local document mutation
  for (const [label, value, changes] of [["Name", "Limit", { name: "Limit" }], ["Base influence %", "37.5", { blend: 0.375 }]]) {
    await field(label).fill(value);
    await field(label).press("Enter");
    assert.deepEqual(await next(), { type: "patch", id, changes });
  }
  await field("Name").fill("discard");
  await field("Name").press("Escape");
  await field("Base influence %").fill("101");
  await field("Base influence %").press("Tab");
  assert.equal(await field("Name").inputValue(), "Arm Limit");
  assert.equal(await field("Base influence %").inputValue(), "100");
  await hit("0 s · 0%", { type: "seek", clipId, time_s: 0 });
  await hit("Remove key at 1 s", { type: "removeKey", clipId, id, time_s: 1 });
  for (const mode of ["stepped", "linear", "cubic_bezier"]) {
    await field("Key %").fill("25");
    await field("Interpolation").selectOption(mode);
    await button("Update key · 0.5 s").press("Enter");
    const interpolation = mode === "cubic_bezier" ? { mode, control1: { x: .42, y: 0 }, control2: { x: .58, y: 1 } } : { mode };
    assert.deepEqual(await next(), { type: "setKey", clipId, id, key: { time_s: .5, value: .25, interpolation } });
  }
  const other = { ...clip, id: "other", influence_tracks: [] };
  await show({ clips: [clip, other], activeClipId: other.id });
  assert.equal(await field("Key %").inputValue(), "100");
  await hit("Add key · 0.5 s", { type: "setKey", clipId: other.id, id, key: { time_s: .5, value: 1, interpolation: { mode: "linear" } } });
  const custom = { mode: "cubic_bezier", control1: { x: .1, y: .2 }, control2: { x: .7, y: .9 } };
  other.influence_tracks.push({ constraint: id, keys: [{ time_s: .5, value: .42, interpolation: custom }] });
  await show({ clips: [clip, other] });
  await field("Key %").fill("50");
  await hit("Update key · 0.5 s", { type: "setKey", clipId: other.id, id, key: { time_s: .5, value: .5, interpolation: custom } });
  await field("FPS").fill("0");
  await button("Bake clip").click();
  await field("FPS").fill("60");
  await hit("Bake clip", { type: "bake", clipId: other.id, fps: 60 });
  await hit("Delete Arm Limit", { type: "delete", id });
  await show({ activeClipId: null });
  assert.equal(await field("Key %").count(), 0);
  assert.equal(await button("Bake clip").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS: 228px, keyboard, controlled callbacks, six kinds, legacy, clip keys, bake");
} finally {
  await browser.close();
}
