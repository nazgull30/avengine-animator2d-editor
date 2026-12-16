import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/transfer-host.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const buffer = await readFile("demo/orbit.json");
const file = { name: "orbit.json", mimeType: "application/json", buffer };
const server = await preview({
  build: { outDir: process.env.TRANSFER_DIST ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Observe the serialized boundary, not React state. Exercise the real default
  // preview, but stop advanced requests before calling a possibly older binary.
  await page.addInitScript(() => {
    const stringify = JSON.stringify;
    window.payloads = [];
    JSON.stringify = function (value, ...args) {
      const json = stringify(value, ...args);
      if (value?.node_map && value.source_format && value.target_clip) {
        const payload = JSON.parse(json);
        window.payloads.push(payload);
        if (["included_nodes", "speed", "amplitude", "mirror"].some((k) => k in payload))
          throw Error("Captured advanced request");
      }
      return json;
    };
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const capture = (name) => page.screenshot({ path: `${dir}/1280x720-${name}.png` });
  const payloads = () => page.evaluate(() => window.payloads);
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  const picker = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await picker).setFiles(file);
  await page.locator(".documentName").filter({ hasText: JSON.parse(buffer).name }).waitFor();
  await button("Transfer clip").click();
  await field("Source project").setInputFiles(file);
  await field("Joint head").waitFor();
  await capture("full-body");
  await button("Preview transfer").click();
  await button("Insert clip").waitFor();
  const [full] = await payloads();
  for (const key of ["included_nodes", "speed", "amplitude", "mirror"])
    assert.ok(!(key in full));
  assert.equal(Object.keys(full.node_map).length, 12);
  await field("Mirror").check();
  assert.equal(await button("Insert clip").count(), 0);
  await field("Speed").press("End");
  await field("Amplitude").press("Home");
  await field("Joint shin.R").selectOption("head");
  await field("Select source subtree").selectOption("head");
  assert.equal(await field("Joint shin.R").isDisabled(), true);
  assert.equal(await field("Joint chest").isEnabled(), true);
  await capture("head-only");
  await button("Preview transfer").click();
  const [, part] = await payloads();
  assert.deepEqual(part, {
    ...full, speed: 4, amplitude: 0, mirror: true, included_nodes: ["head"],
    node_map: { root: "root", pelvis: "pelvis", chest: "chest", head: "head" },
    slot_map: {}, attachment_map: {},
  });
  await page.locator(".transferOptions summary").click();
  await page.locator(".toJoints input:checked").uncheck();
  assert.ok(await button("Preview transfer").isDisabled());
  await page.locator(".transfer form").evaluate((form) => form.requestSubmit());
  assert.equal((await payloads()).length, 2);
  await capture("empty");
  await button("Full body").click();
  assert.equal(await field("Joint shin.R").inputValue(), "head");
  await button("Lower body").click();
  await field("Source project").setInputFiles({ ...file, name: "replacement.json" });
  await page.locator('.transferOptions button[aria-pressed=true]').filter({ hasText: "Full body" }).waitFor();
  assert.equal(await field("Mirror").isChecked(), false);
  await button("Preview transfer").click();
  await button("Insert clip").waitFor();
  assert.deepEqual((await payloads())[2], full);
  assert.deepEqual(errors, []);
  console.log(browser.version(), "PASS: default payload, preview invalidation, subset, ancestors, manual mapping, empty guard, replacement");
} finally {
  await browser?.close();
  await server.close();
}
