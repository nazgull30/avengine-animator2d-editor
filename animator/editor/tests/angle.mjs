import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/angle.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const doc = JSON.parse(await readFile(new URL("../demo/orbit.json", import.meta.url)));
doc.clips.push({ ...doc.clips[0], id: "other", name: "Other" });
const server = await preview({ preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const role = (type, name) => page.getByRole(type, { name, exact: true });
  const button = name => role("button", name);
  const spin = name => role("spinbutton", name);
  const combo = name => role("combobox", name);
  const load = async (name, value) => {
    const picker = page.waitForEvent("filechooser");
    await button(name).click();
    await (await picker).setFiles({ name: "fixture.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(value)) });
  };
  const save = async name => {
    const download = page.waitForEvent("download");
    await button(name).click();
    return JSON.parse(await readFile(await (await download).path(), "utf8"));
  };
  const capture = async name => {
    await page.mouse.move(1, 1);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: `${dir}/${name}.png` });
    return page.locator(".stage canvas").screenshot({ path: `${dir}/${name}-pose.png` });
  };
  await page.goto(server.resolvedUrls.local[0]);
  await load("Open", doc);
  await combo("Clip").locator('option[value="other"]').waitFor({ state: "attached" });
  const before = await save("Save JSON");
  await button("Preview").click();
  const base = await capture("base");
  await button("Angle").focus();
  await page.keyboard.press("Space");
  await combo("Angle joint").selectOption("chest");
  await button("Add angle joint").click();
  await spin("chest Weight").fill("0.5");
  // A fractional minimum in degrees: neither limit is quantized by the preset
  // format.
  const validLimits = async () => {
    for (const [label, expected] of [["Min °", -0.5], ["Max °", 19.125]]) {
      const field = spin(`chest ${label}`);
      assert.equal(await field.evaluate(input => input.valueAsNumber), expected);
      assert(await field.evaluate(input => input.checkValidity()), `${label} must allow fractions`);
    }
  };
  await spin("chest Min °").fill("-0.5");
  await spin("chest Max °").fill("19.125");
  await validLimits();
  assert(base.equals(await capture("neutral")));
  await spin("Angle degrees").fill("40");
  const up = await capture("up");
  assert(!up.equals(base));
  const slider = role("slider", "Preview angle");
  await slider.fill("90");
  assert(up.equals(await capture("limited")));
  await slider.fill("-40");
  assert(!up.equals(await capture("down")));
  await slider.fill("40");
  await button("Joints").click();
  const joints = await capture("joints");
  assert(!up.equals(joints));
  await button("Mirror").click();
  assert(!joints.equals(await capture("opponent")));
  assert.equal(await spin("Angle degrees").inputValue(), "40");
  await button("Mirror").click();
  await button("Joints").click();
  assert(up.equals(await capture("returned")));
  const preset = await save("Export angle preset");
  assert.deepEqual(preset, { version: 1, clip: "wave", joints: [
    { node: "chest", weight: 0.5, min_deg: -0.5, max_deg: 19.125 },
  ] });
  await button("Remove angle joint · chest").click();
  assert(base.equals(await capture("empty")));
  await load("Import angle preset", preset);
  await spin("chest Weight").waitFor();
  await validLimits();
  assert.deepEqual(await save("Export angle preset"), preset);
  assert(up.equals(await capture("imported")));
  const fade = spin("Fade %");
  assert.equal(await fade.inputValue(), "0");
  const importFade = async (file, percent) => {
    await load("Import angle preset", file);
    await page.waitForFunction(value => document.querySelector('.anglePanel [aria-label="Fade %"]').valueAsNumber === value, percent);
    assert(await fade.evaluate(input => input.checkValidity()));
    assert.deepEqual(await save("Export angle preset"), file);
  };
  await importFade({ ...preset, fade_fraction: 0.125 }, 12.5);
  assert(base.equals(await capture("fade-start")));
  await fade.fill("20.5");
  await spin("chest Weight").fill("0.75");
  assert.deepEqual(await save("Export angle preset"), { ...preset, fade_fraction: 0.205,
    joints: [{ ...preset.joints[0], weight: 0.75 }] });
  await importFade({ ...preset, fade_fraction: 0 }, 0);
  assert(up.equals(await capture("fade-disabled")));
  await importFade({ ...preset, fade_fraction: 0.5 }, 50);
  await importFade(preset, 0);
  for (const bad of [{ ...preset, clip: "other" }, { ...preset, joints: [...preset.joints, ...preset.joints] },
    { ...preset, fade: 0.2 }, ...[-0.001, 0.501, null, "0.2"].map(fade_fraction => ({ ...preset, fade_fraction })),
    ...[{ node: "absent" }, { weight: 3 }, { min_deg: 2 }, { max_deg: 181 }].map(patch =>
      ({ ...preset, joints: [{ ...preset.joints[0], ...patch }] }))]) {
    await load("Import angle preset", bad);
    await page.locator(".anglePanel [role=alert]").waitFor();
    assert.deepEqual(await save("Export angle preset"), preset);
  }
  await combo("Clip").selectOption("other");
  assert.equal(await spin("Angle degrees").inputValue(), "0");
  await slider.fill("40");
  assert(base.equals(await capture("other")));
  await combo("Clip").selectOption("wave");
  await slider.fill("40");
  assert(up.equals(await capture("restored")));
  const frame = role("slider", "Frame");
  await frame.click();
  assert.notEqual(await frame.getAttribute("aria-valuenow"), "0");
  const scrubbed = await capture("scrub");
  await button("Reset angle").click();
  assert(!scrubbed.equals(await capture("scrub-neutral")));
  await slider.fill("40");
  const start = await frame.getAttribute("aria-valuenow");
  await button("Play").click();
  await page.waitForFunction(value => document.querySelector('.ruler').getAttribute('aria-valuenow') !== value, start);
  await button("Pause").click();
  await button("First frame").click();
  assert(up.equals(await capture("replayed")));
  await button("Mixer").click();
  assert(base.equals(await capture("solo")));
  await button("Animate").click();
  assert.deepEqual(await save("Save JSON"), before);
  await load("Open", doc);
  await button("Preview").click();
  await button("Angle").click();
  assert.deepEqual((await save("Export angle preset")).joints, []);
  assert.deepEqual(errors, []);
  console.log("PASS angle preview, clamp, mirror, fade, import/export, playback and project isolation");
} finally {
  await browser?.close();
  await server.close();
}
