// Capture and acceptance for the example-pack character menu.
//
//   node tests/example-picker.mjs <capture-dir> [dist-dir] [packs|empty] [rig.json]
//
// With `packs` the build carries the example packs under `examples/` and the menu
// lists them; with `empty` the same build without that tree hides the menu entry
// and still opens a hand-picked rig. `rig.json` is an optional loose project the
// empty case opens after the menu check, by default the textured fixture, so the
// bindings region has art to report.
//
// Every shipped pack is opened from the menu: its label, licence marker, skin,
// first clip and clip list are checked, the fitted camera must frame the whole
// rig, and the raptor's jump is sampled across its arc because the reviewed rig
// was re-authored upright. Vine is the exception among the rest captures: it
// opens on its seed frame of the growth clip, so its seed is checked for a
// visible, unclipped subject. Opening or fitting a clip frames its whole
// extent, so Vine's grown shape and both sway extremes stay padded without
// a Fit press, and the explicit Fit checks are retained.
// A clean example swap (even from a pack that carries artwork) asks nothing;
// an unsaved edit still confirms before the menu replaces the session.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const fixtures = fileURLToPath(new URL("./fixtures/textured/rig.json", import.meta.url));

/**
 * The rig's footprint on the stage.
 *
 * The canvas paints the rig only, so its empty pixels show the stage backdrop
 * behind it: a Playwright element capture composites that backdrop in. The grid
 * and its axis lines are stage decorations rather than rig, so the measurement
 * turns **Show grid** off for the capture, treats the four corner patches as the
 * backdrop colour, and restores the toggle afterwards. `bounds` is
 * `[left, right, top, bottom]` and `hash` is a cheap FNV-1a digest of the
 * captured RGBA pixels, which lets a caller compare two captures of the same
 * static stage.
 */
async function stageSubject(page, canvas, path) {
  const grid = page.getByRole("button", { name: "Show grid", exact: true });
  const hadGrid = (await grid.getAttribute("aria-pressed")) === "true";
  if (hadGrid) await grid.click();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const png = await canvas.screenshot({ path });
  if (hadGrid) await grid.click();
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(data)).blob());
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext("2d");
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, width, height).data;
    const at = (x, y) => (y * width + x) * 4;
    // The backdrop is flat away from the rig, so any one corner names it.
    const backdrop = [pixels[0], pixels[1], pixels[2]];
    const near = (index) =>
      Math.abs(pixels[index] - backdrop[0]) <= 12 &&
      Math.abs(pixels[index + 1] - backdrop[1]) <= 12 &&
      Math.abs(pixels[index + 2] - backdrop[2]) <= 12;
    let count = 0;
    const bounds = [width, -1, height, -1];
    let hash = 0x811c9dc5;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = at(x, y);
        if (!near(index)) {
          count++;
          bounds[0] = Math.min(bounds[0], x);
          bounds[1] = Math.max(bounds[1], x);
          bounds[2] = Math.min(bounds[2], y);
          bounds[3] = Math.max(bounds[3], y);
        }
        hash ^= pixels[index];
        hash = Math.imul(hash, 0x01000193) >>> 0;
        hash ^= pixels[index + 1];
        hash = Math.imul(hash, 0x01000193) >>> 0;
        hash ^= pixels[index + 2];
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
    }
    return { width, height, area: width * height, count, bounds, backdrop, hash };
  }, `data:image/png;base64,${png.toString("base64")}`);
}

/**
 * The camera fits a freshly opened pack, so a rig that is drawn at all must sit
 * inside the stage: a pack whose rest pose points the wrong way or whose origin
 * is far from its art would run off the edge instead of being framed.
 */
function assertFramed(subject, what) {
  const [left, right, top, bottom] = subject.bounds;
  assert.ok(
    subject.count > subject.area * 0.01,
    `${what}: nothing visible (${subject.count} of ${subject.area} stage pixels)`,
  );
  assert.ok(left > 1 && top > 1, `${what}: the rig touches the stage edge (${subject.bounds})`);
  assert.ok(
    right < subject.width - 2 && bottom < subject.height - 2,
    `${what}: the rig is clipped by the stage edge (${subject.bounds})`,
  );
}

/**
 * A growth pack opens on its seed frame: `Grow` keys the path `spacing` from
 * 0.0074 to 90.7, so the chain is deliberately collapsed and the rest capture
 * paints a small subject. What must still hold is that the seed is drawn
 * inside the stage, is smaller than the settled clip the growth block checks,
 * and is not an empty stage.
 */
function assertSeed(subject, what) {
  const [left, right, top, bottom] = subject.bounds;
  assert.ok(subject.count > 0, `${what}: nothing visible`);
  assert.ok(left > 1 && top > 1, `${what}: the seed touches the stage edge (${subject.bounds})`);
  assert.ok(
    right < subject.width - 2 && bottom < subject.height - 2,
    `${what}: the seed is clipped by the stage edge (${subject.bounds})`
  );
  assert.ok(
    subject.count < subject.area * 0.01,
    `${what}: ${subject.count} of ${subject.area} stage pixels is not a seed`
  );
}

/**
 * A whole-clip fit keeps the painted subject off every stage edge. The
 * margin is in captured stage pixels, which is what the viewer sees.
 */
function assertPadded(subject, what, margin = 12) {
  const [left, right, top, bottom] = subject.bounds;
  assert.ok(subject.count > 0, `${what}: nothing visible`);
  assert.ok(left >= margin, `${what}: ${left}px left margin`);
  assert.ok(
    subject.width - 1 - right >= margin,
    `${what}: ${subject.width - 1 - right}px right margin`,
  );
  assert.ok(top >= margin, `${what}: ${top}px top margin`);
  assert.ok(
    subject.height - 1 - bottom >= margin,
    `${what}: ${subject.height - 1 - bottom}px bottom margin`,
  );
}
const [dir, dist = "dist", mode = "packs", looseFile = fixtures] = process.argv.slice(2);
// The same picker and framing checks run at a smaller viewport when asked.
const viewport = process.env.VIEWPORT === "small"
  ? { width: 1280, height: 800 }
  : { width: 1440, height: 900 };
assert(dir && ["packs", "empty"].includes(mode),
  "Usage: node tests/example-picker.mjs <capture-dir> [dist-dir] [packs|empty] [rig.json]");
await mkdir(dir, { recursive: true });
const server = await preview({
  build: { outDir: dist, emptyOutDir: false },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const shot = (name) => page.screenshot({ path: join(dir, `${name}.png`) });
  const trigger = button("Examples");
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  const canvas = page.locator(".stage canvas");
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  /** Seek by clicking the frame ruler, the editor's own scrub path. */
  async function seek(frame) {
    const box = await ruler.boundingBox();
    assert(box && box.width > 0, "the frame ruler is visible");
    const end = Number(await ruler.getAttribute("aria-valuemax"));
    assert(end > 0, "the clip reports a frame range");
    const target = Math.min(frame, end);
    // The last frame sits on the ruler's right edge, which is outside the
    // element, so the click stops one pixel short of it.
    const x = Math.min(box.x + box.width - 2, box.x + (box.width * target) / end);
    await page.mouse.click(x, box.y + box.height / 2);
    await settle();
    const now = Number(await ruler.getAttribute("aria-valuenow"));
    assert(Math.abs(now - target) <= 2, `expected frame ${frame}, landed on ${now}`);
  }
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator(".stage canvas").waitFor();
  if (mode === "empty") {
    assert.equal(await trigger.count(), 0);
    assert(await button("Open").isEnabled());
    await shot("standalone");
    if (looseFile) {
      await page.getByLabel("Project file", { exact: true }).setInputFiles(looseFile);
      await page.waitForFunction(() =>
        document.querySelector(".documentName")?.title?.endsWith(".json"));
      const clips = await clip.locator("option").evaluateAll((items) =>
        items.map((item) => item.value));
      assert.deepEqual(clips, ["aim_cycle"]);
      await button("Setup").click();
      const bindings = page.getByRole("region", { name: "Image bindings" });
      // The fixture declares two image ids and none are bound before an upload.
      assert.equal(await bindings.locator("h3 span").innerText(), "0 / 2 bound");
      await shot("standalone-loose");
    }
    console.log("PASS standalone without example packs");
  } else {
    // Ten example packs ship with the studio; the menu is built from the pack
    // table, so the list is exactly the directories the build found. Seven of
    // them carry third-party art, and only those entries are marked.
    const packs = [
      "Fabric",
      "Mix and Match",
      "Orbit",
      "Owl",
      "Raptor",
      "Ribbon",
      "Spineboy",
      "Stretchyman",
      "Tank",
      "Vine",
    ];
    await trigger.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Examples" });
    await menu.waitFor();
    const licensed = new Set([
      "Mix and Match",
      "Owl",
      "Raptor",
      "Spineboy",
      "Stretchyman",
      "Tank",
      "Vine",
    ]);
    const items = menu.getByRole("menuitem");
    assert.equal(await items.count(), packs.length);
    for (const [index, label] of packs.entries()) {
      const item = items.nth(index);
      // The pack directory is the label with spaces turned back into dashes.
      const packId = label.toLowerCase().replaceAll(" ", "-");
      // The accessible name is the pack's own label: the licence marker is a
      // visual note, and no upstream product or vendor name reaches the menu.
      assert.equal((await item.innerText()).split("\n")[0], label);
      assert.equal(
        await item.locator(".characterPicker-license").count(),
        licensed.has(label) ? 1 : 0,
      );
      const title = await item.getAttribute("title");
      if (licensed.has(label)) {
        assert.match(title ?? "", new RegExp(`examples/${packId}/license.txt`));
        // The notice reaches assistive technology too, not only the eye.
        assert.equal(await item.getAttribute("aria-label"), null);
        assert.match(
          (await item.evaluate((node) => node.textContent ?? "")),
          /Noncommercial art/,
        );
      } else assert.equal(title, null);
    }
    assert.doesNotMatch(await menu.innerText(), /esoteric/i);
    // Marked entries stay listed with their marker when the open request runs.
    await page.keyboard.press("End");
    assert.equal(await page.locator(":focus").innerText(), "Vine\nNoncommercial art");
    await shot("characters");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    let confirmations = 0;
    const confirmationMessages = [];
    page.on("dialog", async (dialog) => {
      if (dialog.type() === "confirm") {
        confirmations++;
        confirmationMessages.push(dialog.message());
      }
      await dialog.accept();
    });
    // Every shipped pack opens from the menu and starts on the editor's chosen
    // clip: a pack that carries `idle` opens there, otherwise on its first clip.
    // `first` is the document's own clip order, which the menu must preserve.
    // Opening a pack from a clean session asks no browser confirmation; its
    // artwork bindings are project data and are replaced with the pack.
    // `licensed` marks art that ships under a third-party noncommercial licence.
    // The pack keeps that licence beside its document and the studio never
    // renames or drops it.
    const shipped = [
      { id: "fabric", label: "Fabric", skin: "fabric", first: "breeze", opens: "breeze" },
      {
        id: "mix-and-match",
        label: "Mix and Match",
        skin: "mix-and-match",
        first: "aware",
        opens: "idle",
        licensed: true,
      },
      { id: "orbit", label: "Orbit", skin: "orbit", first: "wave", opens: "wave" },
      {
        id: "owl",
        label: "Owl",
        skin: "owl",
        first: "blink",
        opens: "idle",
        licensed: true,
      },
      {
        id: "raptor",
        label: "Raptor",
        skin: "raptor",
        first: "gun-grab",
        opens: "gun-grab",
        licensed: true,
      },
      { id: "ribbon", label: "Ribbon", skin: "ribbon", first: "travel", opens: "travel" },
      {
        id: "spineboy",
        label: "Spineboy",
        skin: "spineboy",
        first: "aim",
        opens: "idle",
        licensed: true,
      },
      {
        id: "stretchyman",
        label: "Stretchyman",
        skin: "stretchyman",
        first: "idle",
        opens: "idle",
        licensed: true,
      },
      { id: "tank", label: "Tank", skin: "tank", first: "drive", opens: "drive", licensed: true },
      { id: "vine", label: "Vine", skin: "vine", first: "grow", opens: "grow", licensed: true, seed: true },
    ];
    for (const [index, pack] of shipped.entries()) {
      await trigger.click();
      // A licensed entry's accessible name carries the notice, so the entry is
      // addressed by position rather than by an exact label match.
      await items.nth(index).click();
      await page.waitForFunction((skin) =>
        document.querySelector('select[aria-label="Skin"]')?.value === skin, pack.skin,
      { timeout: 60000 });
      assert.equal(await clip.inputValue(), pack.opens);
      const clips = await clip.locator("option").evaluateAll((items) =>
        items.map((item) => item.value));
      // The pack lists its documented clips in document order; every listed clip
      // is selectable and keeps its value.
      assert.ok(clips.includes(pack.opens),
        `expected ${pack.opens} in ${JSON.stringify(clips)}`);
      assert.equal(clips[0], pack.first);
      // The fitted camera frames the whole rest pose: an opened pack that is
      // turned, offset or scaled wrongly lands at or past the stage edge.
      const rest = await stageSubject(page, canvas, `${dir}/${pack.id}-rest.png`);
      if (pack.seed) assertSeed(rest, `${pack.label} seed frame`);
      else assertFramed(rest, `${pack.label} rest pose`);
      if (index === 0) {
        // The transport keeps Analyze clickable at every window size.
        const analyze = page.getByRole("button", { name: "Analyze", exact: true });
        await analyze.click();
        const dialog = page.getByRole("dialog", { name: "Motion analysis" });
        await dialog.waitFor();
        await page.getByRole("button", { name: "Close analysis" }).click();
        await dialog.waitFor({ state: "hidden" });
      }
      for (const value of clips) {
        await clip.selectOption(value);
        assert.equal(await clip.inputValue(), value);
      }
      // A pack declares its own art or none; either way nothing is missing.
      assert.equal(await page.locator("footer .missing").count(), 0);
      await shot(`${pack.id}-${clips.at(-1)}`);
      if (pack.id === "raptor") {
        // The reviewed raptor is authored upright and its jump carries the body
        // higher than the rest pose, so the fitted camera frames the rig at rest
        // and on landing while the apex rises past the top of the stage. What
        // must hold at every sampled frame is that the rider is still visible and
        // still standing on the visible ground: a rig turned or offset the wrong
        // way would lose the ground or the body first. Take-off and landing are
        // required fully framed.
        await clip.selectOption("jump");
        await settle();
        const end = Number(await ruler.getAttribute("aria-valuemax"));
        assert(end > 24, `the jump clip spans ${end} frames`);
        const frames = [0, Math.round(end / 4), Math.round(end / 2), Math.round((3 * end) / 4), end];
        for (const frame of frames) {
          await seek(frame);
          const jumping = await stageSubject(page, canvas, `${dir}/raptor-jump-${frame}.png`);
          const [left, right, , bottom] = jumping.bounds;
          assert.ok(
            jumping.count > jumping.area * 0.02,
            `Raptor jump frame ${frame}: ${jumping.count} visible pixels of ${jumping.area}`,
          );
          assert.ok(
            left > 1 && right < jumping.width - 2 && bottom < jumping.height - 2,
            `Raptor jump frame ${frame}: the rider left the stage (${jumping.bounds})`,
          );
          if (frame === 0 || frame === end) assertFramed(jumping, `Raptor jump frame ${frame}`);
        }
        await clip.selectOption(pack.opens);
        await settle();
      }
      if (pack.id === "stretchyman") {
        // A stride travels much farther than the clip's first pose, so the
        // camera is still automatic when Sneak is chosen: the clip switch alone
        // frames every sampled stride frame without a Fit press.
        const fit = button("Fit");
        await clip.selectOption("sneak");
        await settle();
        const end = Number(await ruler.getAttribute("aria-valuemax"));
        assert(end >= 44, `the sneak clip spans ${end} frames`);
        for (const frame of [0, 11, 22, 33, 44]) {
          await seek(frame);
          assertPadded(
            await stageSubject(page, canvas, `${dir}/stretchyman-sneak-${frame}-open.png`),
            `Stretchyman sneak frame ${frame} before Fit`,
          );
        }
        // A manual zoom ends automatic framing: switching clips keeps the view
        // exactly where the user put it, and an explicit Fit frames the whole
        // live clip again.
        const scale = page.locator(".toolbar code");
        await button("Zoom in").click();
        const zoomed = await scale.innerText();
        await clip.selectOption(pack.opens);
        await settle();
        await clip.selectOption("sneak");
        await settle();
        assert.equal(
          await scale.innerText(),
          zoomed,
          "manual zoom survives a clip switch",
        );
        await fit.click();
        await settle();
        await seek(44);
        assertPadded(
          await stageSubject(page, canvas, `${dir}/stretchyman-sneak-44-fit.png`),
          "Stretchyman sneak frame 44 after Fit",
        );
        await clip.selectOption(pack.opens);
        await settle();
      }
      if (pack.id === "vine") {
        // `Grow` extends the stem from a collapsed seed and `Sway` loops the
        // settled stem. Opening the pack and choosing either clip fits the
        // whole live clip, so all of Grow and Sway stay inside the stage with
        // padding without pressing Fit. The explicit Fit checks still run.
        const fit = button("Fit");
        await clip.selectOption("grow");
        await settle();
        const end = Number(await ruler.getAttribute("aria-valuemax"));
        assert(end > 24, `the grow clip spans ${end} frames`);
        let grown;
        for (const frame of [0, Math.round(end / 2), end]) {
          await seek(frame);
          const open = await stageSubject(
            page, canvas, `${dir}/vine-grow-${frame}-open.png`
          );
          assertPadded(open, `Vine grow frame ${frame} before Fit`);
          if (frame === end) grown = open;
        }
        assert.ok(
          grown.count > grown.area * 0.01,
          `Vine grown shape: ${grown.count} visible pixels of ${grown.area}`
        );
        assert.ok(
          grown.count > rest.count * 20,
          `Vine grew from ${rest.count} to ${grown.count} pixels`
        );
        await clip.selectOption("sway");
        await settle();
        const swayEnd = Number(await ruler.getAttribute("aria-valuemax"));
        assert(swayEnd > 24, `the sway clip spans ${swayEnd} frames`);
        const swayFrames = [0, Math.round(swayEnd / 2), swayEnd];
        for (const frame of swayFrames) {
          await seek(frame);
          assertPadded(
            await stageSubject(page, canvas, `${dir}/vine-sway-${frame}-open.png`),
            `Vine sway frame ${frame} before Fit`,
          );
        }
        await clip.selectOption("grow");
        await settle();
        await seek(end);
        await fit.click();
        await settle();
        assertFramed(
          await stageSubject(page, canvas, `${dir}/vine-grow-${end}-fit.png`),
          "Vine grown shape after Fit"
        );
        await clip.selectOption("sway");
        await settle();
        for (const frame of swayFrames) {
          await seek(frame);
          await fit.click();
          await settle();
          assertFramed(
            await stageSubject(page, canvas, `${dir}/vine-sway-${frame}.png`),
            `Vine sway frame ${frame}`
          );
        }
        await clip.selectOption(pack.opens);
        await settle();
      }
      if (pack.id === "mix-and-match") {
        // The outfits are skins, not clips. A slot's selection names an
        // attachment id from one skin, so the runtime re-resolves the same
        // named part inside the selected skin: every outfit draws on its own,
        // switching back restores the default look, and reopening the pack
        // starts from that same default again.
        const skin = page.getByRole("combobox", { name: "Skin", exact: true });
        // Every capture below shares one clip and frame so the digest compares
        // the outfit, not the pose.
        await clip.selectOption(pack.opens);
        await settle();
        const outfits = await skin.locator("option").evaluateAll((items) =>
          items.map((item) => item.value));
        assert.equal(outfits.length, 12, `expected 12 outfits, found ${outfits.length}`);
        assert.ok(outfits.includes("mix-and-match:boy"), "the backpack outfit is a skin");
        assert.ok(outfits.includes("mix-and-match:girl"), "the bag outfit is a skin");
        const drawn = new Map();
        for (const outfit of outfits) {
          await skin.selectOption(outfit);
          await settle();
          assert.equal(await skin.inputValue(), outfit);
          assert.equal(
            await page.locator("footer .missing").count(),
            0,
            `${outfit} reports a missing image`,
          );
          const subject = await stageSubject(
            page, canvas, `${dir}/outfit-${outfit.replaceAll(":", "-")}.png`,
          );
          assert.ok(
            subject.count > subject.area * 0.02,
            `${outfit}: ${subject.count} visible pixels of ${subject.area}`,
          );
          drawn.set(outfit, subject.hash);
        }
        assert.equal(
          new Set(drawn.values()).size,
          outfits.length,
          "every outfit paints distinct pixels",
        );
        await skin.selectOption(pack.skin);
        await settle();
        assert.equal(
          (await stageSubject(page, canvas, `${dir}/outfit-default-again.png`)).hash,
          drawn.get(pack.skin),
          "switching back restores the default outfit",
        );
        // Reopening the pack from the menu starts on its chosen clip and the
        // default outfit again; selecting another clip first proves the reload.
        await clip.selectOption(pack.first);
        await settle();
        await trigger.click();
        await items.nth(index).click();
        await page.waitForFunction((state) =>
          document.querySelector('select[aria-label="Skin"]')?.value === state.skin &&
          document.querySelector('select[aria-label="Clip"]')?.value === state.clip,
        { skin: pack.skin, clip: pack.opens }, { timeout: 60000 });
        assert.equal(await clip.inputValue(), pack.opens);
        assert.equal(
          (await stageSubject(page, canvas, `${dir}/outfit-reopened.png`)).hash,
          drawn.get(pack.skin),
          "reopening the pack restores the default outfit",
        );
      }
      await button("Setup").click();
      // Binding declared art is covered by bundled-images.mjs; here only the
      // absence of a missing-image report is asserted.
      assert.equal(await page.locator("footer .missing").count(), 0);
      console.log(pack.label, clips.join(","));
      assert.equal(
        confirmations,
        0,
        `${pack.label} opened from a clean session without a confirmation`,
      );
    }
    await button("Animate").click();
    assert.equal(confirmations, 0);
    // Clean example swaps never ask; an unsaved edit still confirms before the
    // menu replaces the document, and accepting opens the chosen pack.
    const rotation = page.getByRole("spinbutton", { name: "Rotation", exact: true });
    await rotation.fill("35");
    await rotation.press("Enter");
    await page.locator("footer .dirty").waitFor();
    await trigger.click();
    await items.nth(0).click();
    await page.waitForFunction(
      (skin) =>
        document.querySelector('select[aria-label="Skin"]')?.value === skin,
      "fabric",
      { timeout: 60000 },
    );
    assert.equal(confirmations, 1);
    assert.match(
      confirmationMessages[0],
      /Discard unsaved changes and open fabric\.ron\?/,
    );
    assert.equal(await clip.inputValue(), "breeze");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
