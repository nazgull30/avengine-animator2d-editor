// NODE_PATH points at Playwright. Set TRANSFER_CAPTURES to save compact frames.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = fileURLToPath(new URL("../", import.meta.url));

/** Skeleton nodes of a RON document, read from its `nodes:` block. */
async function ronJoints(relative) {
  const ron = await readFile(join(editor, relative), "utf8");
  const block = ron.split("nodes: [")[1].split("slots:")[0];
  const pattern = /\bid:\s*"([^"]+)",\s*name:\s*"([^"]*)",\s*parent:\s*(None|Some\("([^"]+)"\))/g;
  return [...block.matchAll(pattern)].map(([, id, name, , parent]) => ({ id, name, parent: parent ?? null }));
}

// The shipped example project and two synthetic rigs: one in the
// `left_upper_leg` convention and one with a single joint per limb.
const RON_RIGS = { orbit: "../../examples/orbit/animator.ron" };
const SYNTHETIC = {
  classic: [
    { id: "root", name: "Root", parent: null },
    { id: "body", name: "Body", parent: "root" },
    { id: "head", name: "Head", parent: "body" },
    { id: "left_arm", name: "LeftArm", parent: "body" },
    { id: "left_forearm", name: "LeftForearm", parent: "left_arm" },
    { id: "right_arm", name: "RightArm", parent: "body" },
    { id: "right_forearm", name: "RightForearm", parent: "right_arm" },
    { id: "left_upper_leg", name: "LeftUpperLeg", parent: "body" },
    { id: "left_lower_leg", name: "LeftLowerLeg", parent: "left_upper_leg" },
    { id: "right_upper_leg", name: "RightUpperLeg", parent: "body" },
    { id: "right_lower_leg", name: "RightLowerLeg", parent: "right_upper_leg" },
  ],
  single: [
    { id: "root", name: "Root", parent: null },
    { id: "body", name: "Body", parent: "root" },
    { id: "head", name: "Head", parent: "body" },
    { id: "left_arm", name: "LeftArm", parent: "body" },
    { id: "left_forearm", name: "LeftForearm", parent: "left_arm" },
    { id: "right_arm", name: "RightArm", parent: "body" },
    { id: "right_forearm", name: "RightForearm", parent: "right_arm" },
    { id: "left_leg", name: "LeftLeg", parent: "body" },
    { id: "right_leg", name: "RightLeg", parent: "body" },
  ],
};

const joints = (rig) => (RON_RIGS[rig] ? ronJoints(RON_RIGS[rig]) : SYNTHETIC[rig]);

test("transfer settings use source IDs and preserve explicit masks", async (t) => {
  const bundle = await build({
    absWorkingDir: editor, bundle: true, write: false, outdir: "out", jsx: "automatic",
    stdin: { loader: "tsx", resolveDir: editor, contents: `
      import './src/style.css';
      import { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { TransferOptions, DEFAULT_TRANSFER_SETTINGS } from './src/motionLibrary/TransferOptions';
      function Harness({nodes}) {
        const [value, set] = useState(DEFAULT_TRANSFER_SETTINGS);
        return <><TransferOptions nodes={nodes} value={value} onChange={set}/>
          <pre hidden>{JSON.stringify(value)}</pre></>;

      }
      const root = createRoot(document.querySelector('#root'));
      window.mount = nodes => root.render(<Harness key={nodes.length} nodes={nodes}/>);
    ` },
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 660, height: 450 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent('<div id="root" class="transfer"></div>');
  const output = (suffix) => bundle.outputFiles.find((file) => file.path.endsWith(suffix)).text;
  await page.addStyleTag({ content: output(".css") });
  await page.addScriptTag({ content: output(".js") });
  const mount = async (rig) => page.evaluate((nodes) => window.mount(nodes), await joints(rig));
  await mount("orbit");
  const settings = async () => JSON.parse(await page.locator("pre").textContent());
  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.getByRole("region", { name: "Transfer options" });
  const capture = async (name) => {
    assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    if (process.env.TRANSFER_CAPTURES) {
      await panel.screenshot({ path: join(process.env.TRANSFER_CAPTURES, `${name}.png`) });
    }
  };
  const defaults = { speed: 1, amplitude: 1, mirror: false };
  assert.deepEqual(await settings(), defaults);
  await capture("default");
  const speed = page.getByLabel("Speed");
  const amplitude = page.getByLabel("Amplitude");
  await speed.press("Home");
  await amplitude.press("End");
  await page.getByLabel("Mirror").press("Space");
  assert.deepEqual(await settings(), { speed: 0.1, amplitude: 2, mirror: true });
  await speed.press("End");
  await amplitude.press("Home");
  await button("Upper body").press("Enter");
  // The example uses the `upper_arm.L` convention: the torso above the pelvis,
  // the head and both arms are upper body, the legs and pelvis are not.
  assert.deepEqual(await settings(), { speed: 4, amplitude: 0, mirror: true,
    included_nodes: ["chest", "head", "upper_arm.L", "forearm.L", "upper_arm.R", "forearm.R"] });
  await button("Lower body").click();
  assert.deepEqual((await settings()).included_nodes, ["pelvis", "thigh.L", "shin.L", "thigh.R", "shin.R"]);
  const subtree = page.getByLabel("Select source subtree");
  await subtree.selectOption("head");
  await subtree.selectOption("upper_arm.R");
  assert.equal(await subtree.inputValue(), "upper_arm.R");
  await capture("subtree");
  // A subtree takes every descendant regardless of role, including the IK target
  // that hangs off the forearm in the example rig.
  assert.deepEqual((await settings()).included_nodes, ["upper_arm.R", "forearm.R", "joint_2"]);
  await page.locator("summary").press("Enter");
  await page.getByLabel("forearm.R", { exact: true }).press("Space");
  assert.deepEqual((await settings()).included_nodes, ["upper_arm.R", "joint_2"]);
  await page.setViewportSize({ width: 384, height: 500 });
  await capture("custom-narrow");
  await subtree.selectOption("head");
  await page.getByLabel("head", { exact: true }).uncheck();
  assert.deepEqual((await settings()).included_nodes, []);
  assert.equal(await page.getByRole("alert").isVisible(), true);
  await button("Full body").click();
  assert.deepEqual(await settings(), { speed: 4, amplitude: 0, mirror: true });
  await button("Reset").click();
  assert.deepEqual(await settings(), defaults);
  await mount("classic");
  await page.getByRole("option", { name: "left_lower_leg" }).waitFor({ state: "attached" });
  await button("Lower body").click();
  assert.deepEqual((await settings()).included_nodes, ["left_upper_leg", "left_lower_leg", "right_upper_leg", "right_lower_leg"]);
  await subtree.selectOption("left_upper_leg");
  assert.deepEqual((await settings()).included_nodes, ["left_upper_leg", "left_lower_leg"]);
  // Both conventions, plus the single-joint rig, must agree on the presets.
  const expected = {
    classic: {
      upper: ["body", "head", "left_arm", "left_forearm", "right_arm", "right_forearm"],
      lower: ["left_upper_leg", "left_lower_leg", "right_upper_leg", "right_lower_leg"],
    },
    single: {
      upper: ["body", "head", "left_arm", "left_forearm", "right_arm", "right_forearm"],
      lower: ["left_leg", "right_leg"],
    },
  };
  for (const rig of Object.keys(expected)) {
    const nodes = await joints(rig);
    await mount(rig);
    await page.waitForFunction((ids) => Array.from(document.querySelectorAll('option'), (o) => o.value).slice(1).join() === ids.join(), nodes.map((n) => n.id));
    await button("Upper body").click();
    assert.deepEqual((await settings()).included_nodes, expected[rig].upper, `${rig} upper body`);
    await button("Lower body").click();
    assert.deepEqual((await settings()).included_nodes, expected[rig].lower, `${rig} lower body`);
  }
  assert.deepEqual(errors, []);
});
