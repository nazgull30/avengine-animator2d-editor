import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const [outDir, evidence] = process.argv.slice(2);
assert(outDir && evidence, "node tests/path-stage.mjs dist <evidence-dir>");
await mkdir(evidence, { recursive: true });
const transform = { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } };
const chain = ["base", "elbow", "end"];
const fixture = closed => ({
  schema_version: 2, name: "Ribbon", units: { pixels_per_unit: 48 }, default_skin: "default",
  skeleton: { nodes: chain.map((id, i) => ({ id, name: id, parent: chain[i-1] ?? null,
    local: transform, rest: transform, length: 0.6 })) },
  slots: [], skins: [{ id: "default", name: "Default", slots: [] }], clips: [], layers: [],
  constraints: [{ id: "route", name: "Ribbon route", blend: 1, enabled: true,
    kind: { kind: "bone_path", chain, spacing: 2, start: 0, path: {
      closed, start: { x: -3, y: 0 }, segments: [
        { kind: "cubic", control1: { x: -2, y: 2 }, control2: { x: 0, y: 2 }, to: { x: 1, y: 0 } },
        { kind: "line", to: { x: 3, y: -1 } },
      ],
    } } }],
});
const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  const control = page.locator(".poseHandle.control").first();
  const curve = page.locator(".bonePath");
  const position = el => el.evaluate(g => {
    const { e: x, f: y } = g.getScreenCTM();
    return { x, y };
  });
  const elbow = page.locator(".setupBones svg > g > g").nth(1);
  const open = async (doc, mode = "Setup") => {
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator(".stage canvas").waitFor();
    const picker = page.waitForEvent("filechooser");
    await button("Open").click();
    await (await picker).setFiles({ name: "ribbon.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
    await page.locator(".tree").getByText(doc.skeleton.nodes[1].name, { exact: true }).waitFor();
    await button(mode).click();
    await page.locator(".constraintToggle").click();
    await button("Ribbon route").click();
    await curve.waitFor({ state: "attached" });
    await button("Fit").click();
    await button("Zoom out").click();
    await curve.waitFor({ state: "attached" });
  };
  const save = async name => {
    const download = page.waitForEvent("download");
    await button("Save JSON").click();
    const file = `${evidence}/${name}.json`;
    await (await download).saveAs(file);
    return JSON.parse(await readFile(file, "utf8"));
  };
  for (const closed of [false, true]) {
    await open(fixture(closed));
    const before = await save(`before-${closed}`);
    assert.equal((await curve.getAttribute("d")).endsWith("Z"), closed);
    const original = await position(elbow);
    const p = await position(control);
    const scale = p.x - (await position(page.locator(".poseHandle.anchor").first())).x;
    const drag = async () => {
      await page.mouse.move(Math.round(p.x), Math.round(p.y));
      await page.mouse.down();
      await page.mouse.move(Math.round(p.x) + 32, Math.round(p.y) + 48, { steps: 4 });
      const live = await position(elbow);
      assert(Math.hypot(live.x - original.x, live.y - original.y) > 5, "live pose displacement");
      return live;
    };
    await drag();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.deepEqual(await position(elbow), original);
    assert.deepEqual(await save(`cancel-${closed}`), before);
    const moved = await drag();
    await page.mouse.up();
    const after = await save(`after-${closed}`);
    const point = after.constraints[0].kind.path.segments[0].control1;
    assert(Math.abs(point.x + 2 - 32 / scale) < 0.0001 && Math.abs(point.y - 2 + 48 / scale) < 0.0001);
    await button("Undo").click();
    assert.deepEqual(await position(elbow), original);
    assert.deepEqual(await save(`undo-${closed}`), before);
    await button("Redo").click();
    assert.deepEqual(await position(elbow), moved);
    assert.deepEqual(await save(`redo-${closed}`), after);
    await open(after);
    assert.deepEqual(await position(elbow), moved);
    assert.deepEqual(await save(`reload-${closed}`), after);
    await page.screenshot({ path: `${evidence}/path-${closed}.png` });
  }
  // Both cubic tangent handles are independent and the committed pose
  // matches the curve evaluated during the drag.
  await open(fixture(false));
  const tangentBefore = await save("tangent-before");
  const anchorPoint = await position(page.locator(".poseHandle.anchor").first());
  const firstControl = await position(page.locator(".poseHandle.control").first());
  const unit = firstControl.x - anchorPoint.x;
  const tangent = page.locator(".poseHandle.control").nth(1);
  const grip = await position(tangent);
  await page.mouse.move(Math.round(grip.x), Math.round(grip.y));
  await page.mouse.down();
  await page.mouse.move(Math.round(grip.x) + 24, Math.round(grip.y) - 30, { steps: 4 });
  const live = await position(elbow);
  await page.mouse.up();
  const settled = await position(elbow);
  assert(Math.hypot(settled.x - live.x, settled.y - live.y) < 0.01, "commit matches preview");
  const tangentAfter = await save("tangent-after");
  const segment = tangentAfter.constraints[0].kind.path.segments[0];
  assert.deepEqual(segment.control1, tangentBefore.constraints[0].kind.path.segments[0].control1);
  assert(Math.abs(segment.control2.x - 24 / unit) < 0.0001 && Math.abs(segment.control2.y - 2 - 30 / unit) < 0.0001);
  await button("Undo").click();
  assert.deepEqual(await save("tangent-undo"), tangentBefore);
  await button("Redo").click();
  assert.deepEqual(await save("tangent-redo"), tangentAfter);
  await open(tangentAfter);
  assert.deepEqual(await save("tangent-reload"), tangentAfter);
  const restored = await position(elbow);
  const offset = (p, a, s) => ({ x: (p.x - a.x) / s, y: (a.y - p.y) / s });
  const expected = offset(settled, anchorPoint, unit);
  const reloadedAnchor = await position(page.locator(".poseHandle.anchor").first());
  const reloadedUnit = (await position(page.locator(".poseHandle.control").first())).x - reloadedAnchor.x;
  const actual = offset(restored, reloadedAnchor, reloadedUnit);
  assert(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 0.01, "reload keeps the posed curve");
  // Edit a disposable Orbit copy in Animate without keying the active clip.
  const orbit = JSON.parse(await readFile("demo/orbit.json", "utf8"));
  orbit.schema_version = 2;
  const route = fixture(false).constraints[0];
  route.kind.chain = ["pelvis", "chest", "head"];
  route.kind.spacing = 60;
  route.kind.path = { start: { x: -80, y: 120 }, segments: [{ kind: "line", to: { x: 90, y: 210 } }] };
  orbit.constraints.push(route);
  await open(orbit, "Animate");
  const end = page.locator(".poseHandle.anchor").last();
  const start = await position(end);
  await page.keyboard.down("Alt");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 20, start.y + 20);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const p = await position(end);
  assert(Math.abs(p.x - start.x + 20) < 1);
  const baseline = await save("orbit-before");
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 32, p.y - 20);
  await page.mouse.up();
  const changed = await save("orbit-after");
  assert(changed.constraints[0].kind.path.segments[0].to.x > 90);
  assert.deepEqual(changed.clips, baseline.clips);
  await button("Ribbon route").click();
  assert.equal(await curve.count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS open and closed paths, live pose, Escape, viewport, undo, redo, reload");
} finally {
  await browser?.close();
  await server.close();
}
