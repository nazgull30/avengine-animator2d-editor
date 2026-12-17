import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/overlays.mjs <capture-dir> [outDir]");
await mkdir(dir, { recursive: true });
const server = await preview({
  build: { outDir: process.argv[3] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const onion = "Onion skin",
    trail = "Motion trail";
  const canvas = page.locator(".stage canvas");
  const shot = async (name) => {
    await page.screenshot({ path: `${dir}/${name}.png` });
    return canvas.screenshot({ path: `${dir}/${name}-canvas.png` });
  };
  // Decode captures in the page and attribute every pixel a ghost changed to the
  // past or future tint, so a translucent neighbour pose can be told apart from
  // the active pose and from the frame that ghost comes from.
  const ghostReport = (off, onionImage, pastRef, futureRef) =>
    page.evaluate(
      async ({ captures, tints }) => {
        const decode = async (encoded) => {
          const blob = await (await fetch(`data:image/png;base64,${encoded}`)).blob();
          const bitmap = await createImageBitmap(blob);
          const surface = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = surface.getContext("2d");
          context.drawImage(bitmap, 0, 0);
          const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
          bitmap.close();
          return image;
        };
        const [off, onionImage, pastRef, futureRef] = await Promise.all(
          captures.map(decode),
        );
        const { data } = off;
        const moved = (image) => {
          const mask = new Uint8Array(data.length / 4);
          for (let at = 0; at < data.length; at += 4)
            if (
              Math.abs(image.data[at] - data[at]) +
                Math.abs(image.data[at + 1] - data[at + 1]) +
                Math.abs(image.data[at + 2] - data[at + 2]) >
              6
            )
              mask[at / 4] = 1;
          return mask;
        };
        const changes = { past: moved(pastRef), future: moved(futureRef) };
        // A pixel all three poses render alike cannot show a ghost: the ghost of
        // a neighbouring frame only covers what that frame changes.
        const stable = new Uint8Array(data.length / 4);
        for (let at = 0; at < data.length; at += 4)
          if (
            data[at] === pastRef.data[at] &&
            data[at] === futureRef.data[at] &&
            data[at + 1] === pastRef.data[at + 1] &&
            data[at + 1] === futureRef.data[at + 1] &&
            data[at + 2] === pastRef.data[at + 2] &&
            data[at + 2] === futureRef.data[at + 2]
          )
            stable[at / 4] = 1;
        const sides = {
          past: {
            count: 0,
            colour: [0, 0, 0],
            delta: [0, 0, 0],
            covered: 0,
            alphaSum: 0,
            alphaCount: 0,
          },
          future: {
            count: 0,
            colour: [0, 0, 0],
            delta: [0, 0, 0],
            covered: 0,
            alphaSum: 0,
            alphaCount: 0,
          },
        };
        let changed = 0,
          neutral = 0,
          onStable = 0;
        for (let at = 0; at < data.length; at += 4) {
          const delta = [
            onionImage.data[at] - data[at],
            onionImage.data[at + 1] - data[at + 1],
            onionImage.data[at + 2] - data[at + 2],
          ];
          if (Math.abs(delta[0]) + Math.abs(delta[1]) + Math.abs(delta[2]) < 12)
            continue;
          changed++;
          if (stable[at / 4]) onStable++;
          const pull = (tint) =>
            (tint[0] - data[at]) * delta[0] +
            (tint[1] - data[at + 1]) * delta[1] +
            (tint[2] - data[at + 2]) * delta[2];
          const past = pull(tints.past),
            future = pull(tints.future);
          if (Math.max(past, future) <= 0) {
            neutral++;
            continue;
          }
          const side = past >= future ? "past" : "future";
          const entry = sides[side];
          entry.count++;
          for (const channel of [0, 1, 2]) {
            entry.colour[channel] += onionImage.data[at + channel];
            entry.delta[channel] += delta[channel];
          }
          if (changes[side][at / 4]) {
            entry.covered++;
            // Rebuild the reference pose through this side's tint and solve
            // the blend factor from the backdrop to the ghost pixel, so the
            // measured value is the ghost's own opacity, not its hue.
            const ref = side === "past" ? pastRef.data : futureRef.data;
            const tint = tints[side];
            const direction = [0, 1, 2].map(
              (channel) =>
                (ref[at + channel] * tint[channel]) / 255 - data[at + channel],
            );
            const square =
              direction[0] ** 2 + direction[1] ** 2 + direction[2] ** 2;
            if (square < 900) continue;
            const alpha =
              (delta[0] * direction[0] +
                delta[1] * direction[1] +
                delta[2] * direction[2]) /
              square;
            if (alpha > 0 && alpha <= 1.5) {
              entry.alphaSum += alpha;
              entry.alphaCount++;
            }
          }
        }
        const summary = {};
        for (const [name, entry] of Object.entries(sides))
          summary[name] = {
            count: entry.count,
            colour: entry.colour.map((value) =>
              Math.round(value / Math.max(1, entry.count)),
            ),
            delta: entry.delta.map((value) =>
              Math.round(value / Math.max(1, entry.count)),
            ),
            covered: entry.covered,
            alpha: entry.alphaSum / Math.max(1, entry.alphaCount),
            alphaCount: entry.alphaCount,
          };
        return { changed, neutral, onStable, sides: summary };
      },
      {
        captures: [off, onionImage, pastRef, futureRef].map((buffer) =>
          buffer.toString("base64"),
        ),
        tints: { past: [0x56, 0xca, 0xff], future: [0xff, 0x79, 0x9e] },
      },
    );
  await page.goto(server.resolvedUrls.local[0]);
  await canvas.waitFor();
  for (const [prefix, joint, startFrame] of [
    ["orbit", "Forearm.R", 8],
    ["ik", "Arm", 6],
  ]) {
    if (prefix === "ik") {
      const picker = page.waitForEvent("filechooser");
      await click("Open");
      await (
        await picker
      ).setFiles("../crates/schema/tests/fixtures/rig_v1.json");
    }
    await page.locator(".tree").getByText(joint, { exact: true }).click();
    // Stand where the pose moves on both sides, so both ghosts have content.
    for (let index = 0; index < startFrame; index++) await click("Next frame");
    for (const label of [onion, trail])
      assert.equal(await button(label).getAttribute("aria-pressed"), "false");
    const status = async () =>
      Promise.all(
        [".identity small", ".toolbar code", "footer"].map((s) =>
          page.locator(s).innerText(),
        ),
      );
    const before = await status();
    const off = await shot(`${prefix}-off`);
    await click(onion);
    const ghosts = await shot(`${prefix}-onion`);
    assert(!off.equals(ghosts), `${prefix}: ghosts missing`);
    // Each ghost must render the pose of the frame it steps from, tinted apart
    // from the other side, translucent and at its own opacity, while the active
    // pose and the stage backdrop stay exactly as they were.
    await click(onion);
    for (let index = 0; index < 4; index++) await click("Previous frame");
    const pastRef = await shot(`${prefix}-past-reference`);
    for (let index = 0; index < 8; index++) await click("Next frame");
    const futureRef = await shot(`${prefix}-future-reference`);
    for (let index = 0; index < 4; index++) await click("Previous frame");
    await click(onion);
    const report = await ghostReport(off, ghosts, pastRef, futureRef);
    const opacities = {};
    for (const side of ["past", "future"]) {
      const ghost = report.sides[side];
      assert(
        ghost.count >= 200,
        `${prefix}: no ${side} ghost (${JSON.stringify(report.sides)})`,
      );
      assert(
        ghost.covered / ghost.count >= 0.9,
        `${prefix}: ${side} ghost is not the neighbouring pose (${JSON.stringify(ghost)})`,
      );
      // Ghosts blend a tint over the stage instead of painting a pose over it,
      // so the measured blend factor must stay below opaque and above nothing.
      const opacity = ghost.alpha;
      opacities[side] = opacity;
      assert(
        ghost.alphaCount >= 150 && opacity > 0.03 && opacity < 0.8,
        `${prefix}: ${side} ghost opacity ${opacity.toFixed(3)} is not translucent (${JSON.stringify(ghost)})`,
      );
    }
    assert(
      report.sides.future.colour[0] - report.sides.past.colour[0] >= 10 &&
        report.sides.past.colour[2] - report.sides.future.colour[2] >= 10,
      `${prefix}: past and future ghosts are not tinted apart (${JSON.stringify(report.sides)})`,
    );
    // Tint alone must not carry the distinction: the two sides also blend at
    // their own opacities, so a shared alpha would make one side a hue swap.
    assert(
      Math.abs(opacities.past - opacities.future) >= 0.06,
      `${prefix}: past and future ghosts share one opacity (${JSON.stringify(opacities)})`,
    );
    // One anti-aliased pixel can stay unstable between captures; anything more
    // means a ghost painted where no neighbouring frame differs.
    assert(
      report.onStable <= 1,
      `${prefix}: ghosts reached ${report.onStable} pixels no neighbour frame changes`,
    );
    console.log(
      prefix,
      `ghosts past ${report.sides.past.count} future ${report.sides.future.count}`,
      `stable ${report.onStable} neutral ${report.neutral}`,
      `opacity past ${opacities.past.toFixed(3)} future ${opacities.future.toFixed(3)}`,
    );
    await click(trail);
    const both = await shot(`${prefix}-both`);
    assert(!ghosts.equals(both), `${prefix}: trail missing`);
    assert.deepEqual(await status(), before);
    await click("Loop");
    assert(
      !both.equals(await shot(`${prefix}-no-loop`)),
      "first frame still wraps",
    );
    await click("Loop");
    await click(onion);
    assert(!off.equals(await shot(`${prefix}-trail`)));
    await click(trail);
    assert(off.equals(await shot(`${prefix}-restored`)));
    await click("Preview");
    const previewOff = await shot(`${prefix}-preview-off`);
    await click("Animate");
    await click(onion);
    await click(trail);
    await click("Preview");
    assert.equal(await button(onion).count(), 0);
    assert(previewOff.equals(await shot(`${prefix}-preview`)));
    await click("Animate");
    await click("Zoom in");
    const zoom = await shot(`${prefix}-zoom`);
    assert(!zoom.equals(both));
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + 80, box.y + 100);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(box.x + 110, box.y + 110, { steps: 3 });
    await page.mouse.up({ button: "middle" });
    const pan = await shot(`${prefix}-pan`);
    assert(!pan.equals(zoom));
    assert.equal((await status())[0], before[0]);
    if (prefix === "orbit") {
      // A stepped key one frame ahead changes the cached future but not the current pose.
      await click("Next frame");
      const x = page.getByRole("spinbutton", { name: "Position X" });
      await x.fill("80");
      await x.press("Enter");
      await click("Previous frame");
      assert(!pan.equals(await shot("orbit-edited-neighbor")));
      await click("Undo");
      assert(pan.equals(await shot("orbit-undo")));
    }
    await click("Play");
    await page.waitForFunction(
      () =>
        Number(
          document.querySelector("[role=slider]").getAttribute("aria-valuenow"),
        ) > 0,
    );
    await click("Pause");
    console.log(prefix, "overlays, loop, preview, pan/zoom, playback passed");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
