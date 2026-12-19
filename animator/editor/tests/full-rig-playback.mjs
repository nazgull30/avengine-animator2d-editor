// Playback of the shipped full rigs on both browser hosts.
//
//   cd animator/editor
//   NODE_PATH="<playwright-modules>" PLAYWRIGHT_BROWSERS_PATH="<browsers>" \
//     node tests/full-rig-playback.mjs [evidence-dir] [dist-dir]
//
// The three-archetype authoring pair beside this file proves the editing path on
// hand-authored fixtures with two markers each. This check answers the other
// half of that question: does a *shipped* full rig, with its real art, draw on
// the stage, keep its parts and play a real clip without a hidden jump, on
// Chromium and WebKit?
//
// One rig per archetype comes from the built editor's own **Examples** picker:
// the biped Spineboy, the nonhuman Owl and the mechanical Tank. Nothing is
// re-authored or copied here; the pack the browser opens is the document and the
// art the build carries. For each rig and host the check does what a person does:
//
//   1. opens the pack from the picker and waits for the document, its art and
//      its licence, then reads the clip list and the backend the stage chose;
//   2. presses Play, confirms the transport advanced and the stage repainted,
//      and returns to frame 0;
//   3. seeks six matched frames across the primary clip, exactly the same frame
//      numbers on both hosts, and captures the stage at each;
//   4. reads what the shipped document says the stage must show at each of those
//      frames through the committed WebAssembly package: the visible attachment
//      set, the hidden and mesh-only slots, and the total drawn area in rig
//      units. The captured frames are then held against that reading: the drawn
//      area has to keep its proportion to the sampled art (a missing part shows
//      up as a drop), and the drawn centroid has to move the way the sampled
//      pose moves (a jump shows up as a step far off the others);
//   5. opens one second clip per rig, seeks the two frames whose visible
//      attachment sets differ most, and confirms the stage repaints between
//      them, so a visible-set change really reaches the render;
//   6. closes the loop: for a looping clip whose sampled pose returns to the
//      start, the last frame has to draw the first again;
//   7. resolves every part the rig declares against the built editor: a part the
//      bundler emits as a file is matched to the request that fetched it, and a
//      part the bundler inlines is matched to its `data:` URI in the bundle, so
//      art that never crossed the network is named as embedded instead of being
//      counted as deferred. Each attachment's own claim is then held against the
//      decoded image or atlas it names.
//
// Every number in the receipt is read from the page or computed from a decoded
// capture, and each rig and host leaves two compact labelled contact sheets.
//
// The browser has no public camera read-out, so this check does not project an
// individual attachment onto a pixel. Presence is judged from the documented
// visible set and the drawn area against the sampled area, and motion from the
// drawn centroid against the sampled centroid; the limits of that reading are
// listed in the receipt's gaps.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { preview } from "vite";

import { decodePng } from "./png-metrics.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const [evidenceArg, distArg] = process.argv.slice(2);
const evidence = resolve(evidenceArg ?? join(repo, "runs/full-rig-playback"));
const dist = resolve(distArg ?? join(here, "..", "dist"));
const pkgDir = join(repo, "animator/crates/wasm/pkg");

/** The editor's frame grid; the transport clock counts these frames. */
const FPS = 24;
/** Six matched frames per clip, the last one being the clip's own last frame. */
const FRACTIONS = [0, 0.2, 0.4, 0.6, 0.8, 1];

const RIGS = [
  { archetype: "biped", pack: /^Spineboy/, id: "spineboy", clip: "walk", secondary: "shoot" },
  { archetype: "nonhuman", pack: /^Owl/, id: "owl", clip: "idle", secondary: "blink" },
  { archetype: "mechanical", pack: /^Tank/, id: "tank", clip: "drive", secondary: "shoot" },
];

/** Optional narrowing while iterating: FULL_RIG_ONLY=spineboy,owl. */
const ONLY = (process.env.FULL_RIG_ONLY ?? "").split(",").filter(Boolean);
const activeRigs = () => (ONLY.length ? RIGS.filter((rig) => ONLY.includes(rig.id)) : RIGS);

const round = (value, digits = 3) => Number(value.toFixed(digits));
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[(sorted.length - 1) >> 1] : 0;
};

// ---------------------------------------------------------------- the sampler

/** Load each shipped document through the very package the browser runs. */
async function shippedDocuments() {
  const module = await import(pathToFileURL(join(pkgDir, "avengine_animator_wasm.js")).href);
  module.initSync({ module: await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm")) });
  const documents = new Map();
  for (const rig of activeRigs()) {
    const animator = new module.Animator();
    const text = await readFile(join(repo, "examples", rig.id, "animator.ron"), "utf8");
    const loaded = JSON.parse(animator.load_ron(text));
    assert.equal(loaded.ok, true, `${rig.id}: ${JSON.stringify(loaded.error)}`);
    const document = JSON.parse(animator.snapshot_json()).document;
    documents.set(rig.id, { animator, document, skin: document.default_skin });
  }
  return documents;
}

// --------------------------------------------------------------------- the art

/** A content hash; art is matched across the build by the bytes themselves. */
const digestOf = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 24);

/** The pixel size a PNG really declares, read from its own header. */
function pngSize(bytes) {
  assert.equal(bytes.readUInt32BE(0), 0x89504e47, "not a PNG");
  assert.equal(bytes.toString("ascii", 12, 16), "IHDR", "a PNG starts with IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * How the built editor carries each image, keyed by the hash of its bytes.
 *
 * A part above the bundler's inline limit is emitted as its own file under
 * `dist/assets`; a smaller part is inlined in the bundle as a `data:` URI and so
 * never crosses the network. Both live in the shipped build, so a declared part
 * is matched to what the build really carries and not to a name.
 */
async function builtArt() {
  const dir = join(dist, "assets");
  const art = new Map();
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if (name.endsWith(".png")) {
      const bytes = await readFile(path);
      art.set(digestOf(bytes), { transport: "emitted", bytes: bytes.length, file: name });
      continue;
    }
    if (!name.endsWith(".js")) continue;
    const text = await readFile(path, "utf8");
    for (const [, encoded] of text.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)) {
      const bytes = Buffer.from(encoded, "base64");
      art.set(digestOf(bytes), { transport: "embedded", bytes: bytes.length, file: name });
    }
  }
  return art;
}

/**
 * Every declared part resolved against the build, and every attachment's claim
 * about the art it names held against the decoded resource.
 *
 * A rig's `textures` map is the only authority for the art it binds, so a part
 * the build does not carry is reported rather than skipped. An attachment
 * without a region has to declare the image's real pixel size; an atlas
 * attachment has to keep its rect inside the atlas image it names.
 */
async function packArt(rig, document, art) {
  const parts = [];
  for (const [asset, path] of Object.entries(document.textures ?? {})) {
    const bytes = await readFile(join(repo, "examples", rig.id, path));
    const carried = art.get(digestOf(bytes));
    parts.push({
      asset,
      path,
      hash: digestOf(bytes),
      bytes: bytes.length,
      ...pngSize(bytes),
      transport: carried?.transport ?? "unresolved",
      built: carried?.file ?? null,
    });
  }
  const declared = new Map(parts.map((part) => [part.asset, part]));
  const attachments = [];
  for (const skin of document.skins) {
    for (const group of skin.slots) {
      for (const attachment of group.attachments) {
        const kind = attachment.kind;
        if (!kind?.asset) continue;
        const part = declared.get(kind.asset);
        let issue = null;
        if (!part) issue = `names the undeclared part ${kind.asset}`;
        else if (kind.region) {
          const [x, y, width, height] = kind.region;
          const inside =
            x >= 0 && y >= 0 && width > 0 && height > 0 &&
            x + width <= part.width && y + height <= part.height;
          if (!inside)
            issue = `region ${kind.region.join(",")} leaves the ${part.width}×${part.height} atlas`;
        } else if (kind.size) {
          if (Math.abs(part.width - kind.size.x) > 0.01 || Math.abs(part.height - kind.size.y) > 0.01)
            issue = `declares ${kind.size.x}×${kind.size.y} but ${part.asset} is ${part.width}×${part.height}`;
        }
        attachments.push({
          slot: group.slot,
          attachment: attachment.id,
          asset: kind.asset,
          region: kind.region ?? null,
          issue,
        });
      }
    }
  }
  return { parts, attachments };
}

/** The declared parts one sampled frame draws, mesh attachments included. */
function drawnAssets(sample) {
  return [...sample.visible, ...sample.mesh_parts].map((part) => part.asset).filter(Boolean);
}

/**
 * The shipped clips this check does not open that draw a part none of the
 * captured frames draw.
 *
 * A part is called inactive only when the document agrees, so a part the checked
 * clips never reach is named with the clip that would fetch it rather than
 * silently counted as deferred.
 */
function drawElsewhere(animator, rig, skin, active, checked) {
  const elsewhere = new Map();
  for (const clip of rig.document.clips) {
    if (checked.includes(clip.id)) continue;
    const frames = Math.round(clip.duration_s * FPS);
    for (const fraction of FRACTIONS) {
      const frame = Math.min(frames, Math.round(frames * fraction));
      const sample = visibleAttachments(animator, rig, skin, clip.id, frame / FPS);
      for (const asset of drawnAssets(sample)) {
        if (active.has(asset)) continue;
        const clips = elsewhere.get(asset) ?? [];
        if (!clips.includes(clip.id)) clips.push(clip.id);
        elsewhere.set(asset, clips);
      }
    }
  }
  return [...elsewhere].map(([asset, clips]) => ({ asset, clips })).sort((a, b) => a.asset.localeCompare(b.asset));
}

/** Every attachment the stage has to draw at one frame, with its area. */
function visibleAttachments(animator, rig, skin, clip, time_s) {
  const envelope = JSON.parse(animator.sample_json(JSON.stringify({ skin, clip, time_s })));
  assert.equal(envelope.ok, true, `${rig.id}/${clip}@${time_s}: ${JSON.stringify(envelope.error)}`);
  const visible = [];
  const hidden = [];
  // A mesh has no rectangle and no sprite centre, so it is reported apart from
  // the sized attachments instead of being counted as a missing sprite.
  const meshes = [];
  const meshParts = [];
  let area = 0;
  let weightX = 0;
  let weightY = 0;
  for (const slot of envelope.sample.slots) {
    if (!slot.visible || !slot.attachment_id) {
      hidden.push(slot.id);
      continue;
    }
    const kind = slot.kind;
    if (kind.kind === "mesh") {
      meshes.push(slot.attachment_id);
      // A mesh samples its texture through its own UVs, so its art is bound
      // like a sprite's even though it has no rectangle to measure.
      meshParts.push({ slot: slot.id, attachment: slot.attachment_id, asset: kind.asset ?? null });
      continue;
    }
    const size = kind.kind === "circle" ? { x: kind.radius * 2, y: kind.radius * 2 } : kind.size;
    if (!size) {
      meshes.push(slot.attachment_id);
      meshParts.push({ slot: slot.id, attachment: slot.attachment_id, asset: kind.asset ?? null });
      continue;
    }
    // `attachment_world` is `bone_world * T(offset) * R(rotation)`, and a sprite
    // is drawn centred on its attachment origin.
    const world = slot.attachment_world;
    const centre = { x: world.tx, y: world.ty };
    const determinant = Math.abs(world.m11 * world.m22 - world.m12 * world.m21);
    const partArea = Math.abs(size.x * size.y) * determinant;
    area += partArea;
    weightX += centre.x * partArea;
    weightY += centre.y * partArea;
    visible.push({ slot: slot.id, attachment: slot.attachment_id, asset: kind.asset ?? null, centre, size, partArea });
  }
  return {
    time_s,
    visible,
    hidden,
    meshes,
    mesh_parts: meshParts,
    area: round(area, 2),
    centroid: area > 0 ? { x: weightX / area, y: weightY / area } : { x: 0, y: 0 },
  };
}

/** The six matched samples of one clip, plus its frame count and loop closure. */
function sweepOf(animator, rig, skin, clipId) {
  const clip = rig.document.clips.find((entry) => entry.id === clipId);
  assert.ok(clip, `${rig.id} ships the clip ${clipId}`);
  const frames = Math.round(clip.duration_s * FPS);
  const sweep = FRACTIONS.map((fraction) => {
    const frame = Math.min(frames, Math.round(frames * fraction));
    return { frame, fraction, ...visibleAttachments(animator, rig, skin, clipId, frame / FPS) };
  });
  const first = sweep[0];
  const last = sweep.at(-1);
  const ids = (entry) => entry.visible.map((part) => part.attachment).sort().join(",");
  return {
    clip: clipId,
    duration_s: clip.duration_s,
    frames,
    looping: clip.looping,
    sweep,
    // A looping clip that samples the same pose at both ends must draw the same
    // pixels; the render assertion only runs when the document agrees.
    loop_closes:
      ids(first) === ids(last) &&
      Math.hypot(first.centroid.x - last.centroid.x, first.centroid.y - last.centroid.y) < 0.5,
  };
}

/** The two frames of a second clip whose visible attachment sets differ most. */
function visibilityPair(animator, rig, skin, clipId) {
  const clip = rig.document.clips.find((entry) => entry.id === clipId);
  assert.ok(clip, `${rig.id} ships the clip ${clipId}`);
  const frames = Math.round(clip.duration_s * FPS);
  const samples = [];
  for (let frame = 0; frame <= frames; frame += 1) {
    samples.push({ frame, ...visibleAttachments(animator, rig, skin, clipId, frame / FPS) });
  }
  // A blink toggles a mesh eye, so the identity of a drawn attachment covers
  // sized sprites and mesh-only slots alike.
  const ids = (entry) => new Set([...entry.visible.map((part) => part.attachment), ...entry.meshes]);
  let best = null;
  let poseBest = null;
  for (let left = 0; left < samples.length; left += 1) {
    for (let right = left + 1; right < samples.length; right += 1) {
      const before = ids(samples[left]);
      const after = ids(samples[right]);
      let difference = 0;
      for (const id of before) if (!after.has(id)) difference += 1;
      for (const id of after) if (!before.has(id)) difference += 1;
      if (!best || difference > best.difference) {
        best = { difference, left: samples[left], right: samples[right] };
      }
      const moved = Math.hypot(
        samples[right].centroid.x - samples[left].centroid.x,
        samples[right].centroid.y - samples[left].centroid.y,
      );
      if (!poseBest || moved > poseBest.moved) {
        poseBest = { moved, left: samples[left], right: samples[right] };
      }
    }
  }
  assert.ok(best && poseBest, `${rig.id}/${clipId} samples`);
  // A clip that only changes art (a flash, a tint) has no visible-set move to
  // find, so the widest sampled pose step is the pair to compare instead.
  const basis = best.difference > 0 ? "visible-set" : "pose";
  const pair = best.difference > 0 ? best : { ...poseBest, difference: 0 };
  const before = ids(pair.left);
  const after = ids(pair.right);
  return {
    clip: clipId,
    frames,
    basis,
    difference: pair.difference,
    moved: round(pair.moved ?? 0, 2),
    a: pair.left,
    b: pair.right,
    appeared: [...after].filter((id) => !before.has(id)).sort(),
    disappeared: [...before].filter((id) => !after.has(id)).sort(),
  };
}

// ------------------------------------------------------------- stage captures

/** The coordinate below which the given share of a histogram sits. */
function quantile(histogram, share) {
  const total = histogram.reduce((sum, value) => sum + value, 0);
  if (!total) return 0;
  const target = total * share;
  let seen = 0;
  for (let index = 0; index < histogram.length; index += 1) {
    seen += histogram[index];
    if (seen >= target) return index;
  }
  return histogram.length - 1;
}

/**
 * Painted pixels of one capture: coverage, robust extent, centroid and a grid.
 *
 * The backdrop is the single most common colour of the pane, the same rule the
 * shared pixel checks use, so a stage grid or a hint is a minority. The extent
 * is the 5–95 % band of painted coordinates rather than the raw bounding box,
 * because a bright stage axis can leave a handful of pixels at the pane edge.
 */
function painted(image) {
  const { width, height, pixels } = image;
  const counts = new Map();
  for (let at = 0; at < pixels.length; at += 4) {
    const key =
      (pixels[at] << 24) ^ (pixels[at + 1] << 16) ^ (pixels[at + 2] << 8) ^ pixels[at + 3];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let common = 0;
  for (const count of counts.values()) if (count > common) common = count;
  let backdrop = [0, 0, 0, 0];
  for (const [key, count] of counts) {
    if (count !== common) continue;
    backdrop = [(key >>> 24) & 255, (key >>> 16) & 255, (key >>> 8) & 255, key & 255];
    break;
  }
  const mask = new Uint8Array(width * height);
  const columnCounts = new Uint32Array(width);
  const rowCounts = new Uint32Array(height);
  const cells = new Array(16 * 16).fill(0);
  let coverage = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const distance =
        Math.abs(pixels[at] - backdrop[0]) +
        Math.abs(pixels[at + 1] - backdrop[1]) +
        Math.abs(pixels[at + 2] - backdrop[2]) +
        Math.abs(pixels[at + 3] - backdrop[3]);
      if (distance <= 24) continue;
      mask[y * width + x] = 1;
      cells[
        Math.min(15, Math.floor((y * 16) / height)) * 16 + Math.min(15, Math.floor((x * 16) / width))
      ] += 1;
      coverage += 1;
      columnCounts[x] += 1;
      rowCounts[y] += 1;
      sumX += x;
      sumY += y;
    }
  }
  return {
    width,
    height,
    mask,
    coverage,
    fraction: coverage / (width * height),
    extent: coverage
      ? [quantile(columnCounts, 0.05), quantile(rowCounts, 0.05), quantile(columnCounts, 0.95), quantile(rowCounts, 0.95)]
      : null,
    centroid: coverage ? { x: sumX / coverage, y: sumY / coverage } : null,
    colours: counts.size,
  };
}

/** Pixels that differ between two captures, with their extent. */
function changed(left, right) {
  assert.equal(left.width, right.width, "the two captures share a width");
  assert.equal(left.height, right.height, "the two captures share a height");
  let differing = 0;
  let minX = left.width;
  let minY = left.height;
  let maxX = -1;
  let maxY = -1;
  for (let at = 0; at < left.pixels.length; at += 4) {
    const delta =
      Math.abs(left.pixels[at] - right.pixels[at]) +
      Math.abs(left.pixels[at + 1] - right.pixels[at + 1]) +
      Math.abs(left.pixels[at + 2] - right.pixels[at + 2]) +
      Math.abs(left.pixels[at + 3] - right.pixels[at + 3]);
    if (delta <= 12) continue;
    differing += 1;
    const pixel = at / 4;
    const x = pixel % left.width;
    const y = Math.floor(pixel / left.width);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return {
    differing,
    fraction: differing / (left.width * left.height),
    bbox: differing ? [minX, minY, maxX, maxY] : null,
  };
}

// --------------------------------------------------------------- the browser

const button = (page, name) => page.getByRole("button", { name, exact: true });
const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/** Wait until one pack, its art and its licence are really bound. */
async function openPack(page, rig) {
  await button(page, "Examples").click();
  const item = page.getByRole("menuitem", { name: rig.pack });
  await item.waitFor();
  await item.click();
  await page.waitForFunction(
    (name) => document.querySelector("footer .documentName")?.title === `${name}.ron`,
    rig.id,
  );
  await page.waitForFunction(() => !document.querySelector(".loadingPopover"));
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  await clip.locator("option").first().waitFor({ state: "attached" });
  await settle(page);
  return clip;
}

/** Seek one exact frame through the ruler, then read back what landed. */
async function seekFrame(page, target) {
  const ruler = page.getByRole("slider", { name: "Frame", exact: true });
  const max = Number(await ruler.getAttribute("aria-valuemax"));
  const box = await ruler.boundingBox();
  assert.ok(box && box.width > 0, "the frame ruler is visible");
  await page.mouse.click(
    Math.min(box.x + box.width - 2, box.x + (box.width * target) / Math.max(1, max)),
    box.y + box.height / 2,
  );
  await settle(page);
  for (let step = 0; step < 400; step += 1) {
    const landed = Number(await ruler.getAttribute("aria-valuenow"));
    if (landed === target) break;
    await ruler.press(landed < target ? "ArrowRight" : "ArrowLeft");
    if (Math.abs(landed - target) > 8) await settle(page);
  }
  await settle(page);
  return {
    frame: Number(await ruler.getAttribute("aria-valuenow")),
    max,
    clock: (await page.locator('output[title="Seconds : frames"]').textContent()).trim(),
  };
}

/** One labelled contact sheet of the captured frames, drawn in the page. */
async function contactSheet(page, title, shots) {
  return page.evaluate(
    async ([heading, frames]) => {
      const load = (source) =>
        new Promise((done, fail) => {
          const image = new Image();
          image.onload = () => done(image);
          image.onerror = fail;
          image.src = `data:image/png;base64,${source}`;
        });
      const images = await Promise.all(frames.map((frame) => load(frame.png)));
      // Three thumbnails per row, 300 CSS pixels wide, with room for a label.
      const columns = Math.min(3, images.length);
      const cell = { width: 300, height: Math.round((images[0].height / images[0].width) * 300) };
      const header = 34;
      const rows = Math.ceil(images.length / columns);
      const sheet = document.createElement("canvas");
      sheet.width = columns * (cell.width + 8) + 8;
      sheet.height = header + rows * (cell.height + 22) + 8;
      const paint = sheet.getContext("2d");
      paint.fillStyle = "#101418";
      paint.fillRect(0, 0, sheet.width, sheet.height);
      paint.fillStyle = "#f2f6fa";
      paint.font = "bold 15px ui-sans-serif, system-ui, sans-serif";
      paint.fillText(heading, 10, 22);
      paint.font = "12px ui-monospace, monospace";
      frames.forEach((frame, index) => {
        const x = 8 + (index % columns) * (cell.width + 8);
        const y = header + Math.floor(index / columns) * (cell.height + 22);
        paint.drawImage(images[index], x, y, cell.width, cell.height);
        paint.fillStyle = "#8fa4b8";
        paint.fillText(frame.label, x + 2, y + cell.height + 14);
      });
      return sheet.toDataURL("image/png").split(",")[1];
    },
    [title, shots],
  );
}

/** Every stage capture of one rig on one host. */
async function captureRig({ page, rig, plan }) {
  const clip = page.getByRole("combobox", { name: "Clip", exact: true });
  const canvas = page.locator(".stage canvas");
  const viewer = {
    document: await page.evaluate(() => ({
      name: document.querySelector("footer .documentName")?.textContent?.trim() ?? null,
      title: document.querySelector("footer .documentName")?.title ?? null,
      alerts: document.querySelectorAll("footer [role=alert]").length,
      missing: document.querySelectorAll("footer .missing").length,
      dirty: document.querySelectorAll("footer .dirty").length,
      backend: document.querySelector(".rendererStatus")?.dataset?.rendererBackend ?? null,
      detail: document.querySelector(".rendererStatus")?.dataset?.rendererDetail ?? null,
      canvases: document.querySelectorAll("canvas").length,
    })),
    clips: await clip.locator("option").evaluateAll((entries) =>
      entries.map((entry) => ({ value: entry.value, label: entry.textContent?.trim() ?? "" })),
    ),
  };

  await clip.selectOption(rig.clip);
  await settle(page);
  const max = Number(
    await page.getByRole("slider", { name: "Frame", exact: true }).getAttribute("aria-valuemax"),
  );
  assert.equal(max, plan.primary.frames, `${rig.id}/${rig.clip} reports the clip's frame count`);

  // Playback: the same button a person presses moves the transport and the art.
  await seekFrame(page, 0);
  const beforePlay = decodePng(await canvas.screenshot());
  await button(page, "Play").click();
  await page.waitForTimeout(420);
  await button(page, "Pause").click();
  await settle(page);
  const playedFrame = Number(
    await page.getByRole("slider", { name: "Frame", exact: true }).getAttribute("aria-valuenow"),
  );
  const playedChange = changed(beforePlay, decodePng(await canvas.screenshot()));

  const shots = [];
  const images = [];
  const captures = [];
  const clocks = [];
  for (const sample of plan.primary.sweep) {
    const landed = await seekFrame(page, sample.frame);
    assert.equal(landed.frame, sample.frame, `${rig.id}/${rig.clip} lands on frame ${sample.frame}`);
    const buffer = await canvas.screenshot();
    const image = decodePng(buffer);
    shots.push({
      png: buffer.toString("base64"),
      label: `${rig.archetype} · ${rig.clip} · f${sample.frame} · ${(sample.frame / FPS).toFixed(3)} s`,
    });
    images.push(image);
    captures.push(painted(image));
    clocks.push(landed.clock);
  }

  const loopGap = changed(images[0], images.at(-1));

  // A second clip whose visible attachment set changes the most.
  await clip.selectOption(rig.secondary);
  await settle(page);
  const secondaryShots = [];
  for (const sample of [plan.secondary.a, plan.secondary.b]) {
    const landed = await seekFrame(page, sample.frame);
    assert.equal(landed.frame, sample.frame, `${rig.id}/${rig.secondary} lands on frame ${sample.frame}`);
    const buffer = await canvas.screenshot();
    secondaryShots.push({
      png: buffer.toString("base64"),
      image: decodePng(buffer),
      label: `${rig.archetype} · ${rig.secondary} · f${sample.frame} · ${(sample.frame / FPS).toFixed(3)} s`,
    });
  }
  const visibilityChange = changed(secondaryShots[0].image, secondaryShots[1].image);

  return { viewer, max, playedFrame, playedChange, shots, images, captures, clocks, loopGap, secondaryShots, visibilityChange };
}

// --------------------------------------------------------------- served art

/** Hashes of the image bytes a URL really served, so each host is checked. */
const servedBytes = new Map();

/** The content hashes behind a host's own image requests. */
async function servedHashes(urls) {
  const hashes = new Set();
  for (const url of new Set(urls)) {
    if (!servedBytes.has(url)) {
      const response = await fetch(url);
      assert.equal(response.status, 200, `${url} served`);
      servedBytes.set(url, digestOf(Buffer.from(await response.arrayBuffer())));
    }
    hashes.add(servedBytes.get(url));
  }
  return hashes;
}

// ------------------------------------------------------------- the comparison

/**
 * Drawn motion against sampled motion, without needing the stage camera.
 *
 * The stage camera is not readable from the page, so the scale is not projected:
 * each frame-to-frame step is compared as the ratio of the drawn centroid step
 * to the sampled centroid step, and those ratios are then required to agree with
 * each other. A jump is a step whose ratio stands far off the others; a freeze
 * is a step with a small ratio where the pose clearly moved.
 */
function motionSteps(sweep, captures) {
  const steps = [];
  for (let at = 1; at < sweep.length; at += 1) {
    const expected = Math.hypot(
      sweep[at].centroid.x - sweep[at - 1].centroid.x,
      sweep[at].centroid.y - sweep[at - 1].centroid.y,
    );
    const drawn = Math.hypot(
      captures[at].centroid.x - captures[at - 1].centroid.x,
      captures[at].centroid.y - captures[at - 1].centroid.y,
    );
    steps.push({
      frames: [sweep[at - 1].frame, sweep[at].frame],
      expected_units: round(expected, 2),
      drawn_px: round(drawn, 2),
      ratio: expected > 0.5 ? round(drawn / expected, 3) : null,
    });
  }
  return steps;
}

// ------------------------------------------------------------------ the run

async function main() {
  const built = await builtArt();
  const planned = new Map();
  for (const [id, { animator, document, skin }] of await shippedDocuments()) {
    const rig = RIGS.find((entry) => entry.id === id);
    // Every attachment that names art, mesh ones included: a mesh samples its
    // texture through its own UVs, so its part is bound like a sprite's.
    const assets = new Set();
    for (const entry of document.skins) {
      for (const group of entry.slots) {
        for (const attachment of group.attachments) {
          const asset = attachment.kind?.asset;
          if (!asset) continue;
          assets.add(asset);
        }
      }
    }
    const scoped = { ...rig, document };
    const primary = sweepOf(animator, scoped, skin, rig.clip);
    const secondary = visibilityPair(animator, scoped, skin, rig.secondary);
    const art = await packArt(scoped, document, built);
    // A part is active when one of its attachments is drawn at one of the
    // frames this check captures, mesh attachments included.
    const active = new Set();
    for (const sample of [...primary.sweep, secondary.a, secondary.b]) {
      for (const asset of drawnAssets(sample)) active.add(asset);
    }
    planned.set(id, {
      rig: scoped,
      assets: [...assets],
      art,
      active,
      inactive: drawElsewhere(animator, scoped, skin, active, [rig.clip, rig.secondary]),
      textures: Object.values(document.textures ?? {}).length,
      slots: document.slots.length,
      nodes: document.skeleton.nodes.length,
      primary,
      secondary,
    });
  }

  await mkdir(evidence, { recursive: true });
  const server = await preview({
    build: { outDir: dist },
    preview: { outDir: dist, host: "127.0.0.1", port: 0, open: false },
  });
  const origin = server.resolvedUrls.local[0];
  const home = origin.replace(/\/$/, "");
  const { chromium, webkit } = createRequire(join(here, "..", "package.json"))("playwright");
  const hosts = [
    {
      name: "chromium",
      engine: chromium,
      launch: {
        headless: false,
        executablePath: process.env.CHROMIUM_PATH,
        args: ["--enable-unsafe-webgpu"],
      },
    },
    { name: "webkit", engine: webkit, launch: { headless: false } },
  ];
  const results = { hosts: {}, generated_by: "animator/editor/tests/full-rig-playback.mjs" };
  try {
    for (const host of hosts) {
      const browser = await host.engine.launch(host.launch);
      const readings = { archetypes: {}, requests: 0, bytes: 0 };
      try {
        for (const rig of activeRigs()) {
          const plan = planned.get(rig.id);
          const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
          page.setDefaultTimeout(30000);
          const pageErrors = [];
          const consoleErrors = [];
          const foreign = [];
          const parts = [];
          const failed = [];
          let requests = 0;
          let bytes = 0;
          page.on("pageerror", (error) => pageErrors.push(String(error)));
          page.on("console", (message) => {
            if (message.type() === "error") consoleErrors.push(message.text());
          });
          page.on("requestfailed", (request) => failed.push(request.url()));
          page.on("response", (response) => {
            requests += 1;
            bytes += Number(response.headers()["content-length"] ?? 0);
            const url = response.url();
            if (/\.(png|webp|jpe?g)(\?|$)/i.test(url)) parts.push({ status: response.status(), url });
          });
          await page.route("**/*", (route) => {
            const url = route.request().url();
            if (new URL(url).origin === home) return route.continue();
            foreign.push(url);
            return route.abort();
          });
          try {
            await page.goto(origin);
            await page.locator(".stage canvas").waitFor();
            // The studio opens a default document first; this check reads only
            // the parts the pack under test asks for.
            parts.length = 0;
            await openPack(page, rig);
            const run = await captureRig({ page, rig, plan });

            assert.equal(run.viewer.document.title, `${rig.id}.ron`, `${rig.id} opened its ship document`);
            assert.equal(run.viewer.document.alerts, 0, `${rig.id} shows no alert`);
            assert.equal(run.viewer.document.missing, 0, `${rig.id} resolves every attachment asset`);
            assert.equal(run.viewer.document.dirty, 0, `${rig.id} opens clean`);
            assert.deepEqual(pageErrors, [], `${rig.id} logged no page error`);
            assert.deepEqual(consoleErrors, [], `${rig.id} logged no console error`);
            assert.deepEqual(foreign, [], `${rig.id} requested nothing beyond its origin`);
            assert.deepEqual(failed, [], `${rig.id} failed no request`);

            const clipIds = run.viewer.clips.map((entry) => entry.value);
            assert.ok(clipIds.includes(rig.clip), `${rig.id} ships the clip ${rig.clip}`);
            assert.ok(clipIds.includes(rig.secondary), `${rig.id} ships the clip ${rig.secondary}`);

            // A pack binds its art lazily: a part an open clip never draws is
            // not requested until it is. So the demand is counted, not assumed,
            // and only the requests that did happen must be intact.
            assert.ok(parts.length > 0, `${rig.id} requested its own art (${parts.length} parts)`);
            assert.ok(
              parts.length <= plan.textures,
              `${rig.id} requested no part outside its ${plan.textures} declared textures (${parts.length})`,
            );
            assert.deepEqual(
              parts.filter((entry) => entry.status !== 200).map((entry) => entry.url),
              [],
              `${rig.id} served every part with 200`,
            );
            // Every declared part resolves in the built editor, every
            // attachment's claim matches the decoded art it names, art the build
            // inlines never crosses the network, and art it emits is fetched
            // when one of the captured frames draws it.
            assert.deepEqual(
              plan.art.parts.filter((part) => part.transport === "unresolved").map((part) => part.asset),
              [],
              `${rig.id} resolves every declared part in the built editor`,
            );
            assert.deepEqual(
              plan.art.attachments
                .filter((entry) => entry.issue)
                .map((entry) => `${entry.attachment}: ${entry.issue}`),
              [],
              `${rig.id} declares the real size of the art every attachment binds`,
            );
            assert.deepEqual(
              [...plan.active].filter((asset) => !plan.art.parts.some((part) => part.asset === asset)).sort(),
              [],
              `${rig.id} draws only declared parts`,
            );
            const served = await servedHashes(parts.map((entry) => entry.url));
            const embedded = plan.art.parts.filter((part) => part.transport === "embedded");
            const emitted = plan.art.parts.filter((part) => part.transport === "emitted");
            const fetched = plan.art.parts.filter((part) => served.has(part.hash));
            assert.deepEqual(
              embedded.filter((part) => served.has(part.hash)).map((part) => part.asset),
              [],
              `${rig.id} sends no request for the art the build inlines`,
            );
            assert.deepEqual(
              [...plan.active]
                .sort()
                .filter(
                  (asset) =>
                    emitted.some((part) => part.asset === asset) &&
                    !fetched.some((part) => part.asset === asset),
                ),
              [],
              `${rig.id} fetched every emitted part the captured frames draw`,
            );

            assert.ok(run.playedFrame > 0, `${rig.id} playback advanced the transport (${run.playedFrame})`);
            assert.ok(run.playedChange.differing > 200, `${rig.id} playback repainted the stage`);

            for (const [index, capture] of run.captures.entries()) {
              assert.ok(
                capture.fraction > 0.005,
                `${rig.id} frame ${plan.primary.sweep[index].frame} draws the rig (${round(capture.fraction, 4)})`,
              );
              assert.ok(capture.extent, `${rig.id} frame ${index} has a drawn extent`);
            }

            // Drawn area against the sampled art, frame by frame.
            const areas = plan.primary.sweep.map((sample, index) => ({
              frame: sample.frame,
              expected_units: sample.area,
              drawn_pixels: run.captures[index].coverage,
              ratio: round(run.captures[index].coverage / Math.max(1e-6, sample.area), 4),
            }));
            const clean = areas.filter((entry) => entry.expected_units > 0);
            const spread = Math.max(...clean.map((entry) => entry.ratio)) / Math.max(1e-9, Math.min(...clean.map((entry) => entry.ratio)));
            assert.ok(
              spread <= 2,
              `${host.name} ${rig.id}: the drawn area keeps its proportion to the sampled art ` +
                `(spread ${round(spread, 2)}: ${clean.map((entry) => entry.ratio).join(", ")})`,
            );

            // Drawn motion against sampled motion, step by step. A step the
            // sampled pose barely takes carries no usable ratio, so only steps
            // that move a real part of the rig are held to the band.
            const steps = motionSteps(plan.primary.sweep, run.captures);
            const largest = Math.max(...steps.map((step) => step.expected_units));
            const floor = Math.max(2, largest * 0.3);
            for (const step of steps) step.compared = step.expected_units >= floor;
            const ratios = steps
              .filter((step) => step.compared && step.ratio !== null)
              .map((step) => step.ratio);
            assert.ok(ratios.length > 0, `${rig.id}/${rig.clip} moves across the sweep`);
            const typical = median(ratios);
            assert.ok(typical > 0, `${rig.id} moves the drawn rig`);
            for (const step of steps) {
              if (!step.compared || step.ratio === null) continue;
              assert.ok(
                step.ratio >= typical * 0.4 && step.ratio <= typical * 2.5,
                `${host.name} ${rig.id}: frames ${step.frames.join("→")} follow the sampled pose ` +
                  `(drawn ${step.drawn_px} px for ${step.expected_units} units, ratio ${step.ratio} against ${round(typical, 3)})`,
              );
            }

            if (plan.primary.loop_closes) {
              assert.ok(
                run.loopGap.fraction <= 0.002,
                `${host.name} ${rig.id}: the last ${rig.clip} frame redraws the first ` +
                  `(${(run.loopGap.fraction * 100).toFixed(3)} % of the pane differs)`,
              );
            }

            // The second clip's two chosen frames have to reach the stage: a
            // visible-set change or, when the clip only changes art, the widest
            // sampled pose step.
            assert.ok(
              plan.secondary.difference > 0 || plan.secondary.moved > 0.5,
              `${rig.id}/${rig.secondary} changes across the clip ` +
                `(${plan.secondary.difference} attachments, ${plan.secondary.moved} units)`,
            );
            assert.ok(
              run.visibilityChange.fraction > 0.0002,
              `${host.name} ${rig.id}: ${rig.secondary} repaints between frames ` +
                `${plan.secondary.a.frame} and ${plan.secondary.b.frame} ` +
                `(${(run.visibilityChange.fraction * 100).toFixed(4)} % of the pane)`,
            );

            const sheet = await contactSheet(
              page,
              `${host.name} · ${rig.archetype} · ${rig.id}/${rig.clip} · ${plan.primary.frames + 1} frames · ` +
                `${plan.primary.sweep.length} matched times`,
              run.shots,
            );
            await writeFile(join(evidence, `sheet-${host.name}-${rig.id}.png`), Buffer.from(sheet, "base64"));
            const visibilitySheet = await contactSheet(
              page,
              `${host.name} · ${rig.archetype} · ${rig.id}/${rig.secondary} · visible set ` +
                `${plan.secondary.a.visible.length} → ${plan.secondary.b.visible.length}`,
              [
                { png: run.secondaryShots[0].png, label: run.secondaryShots[0].label },
                { png: run.secondaryShots[1].png, label: run.secondaryShots[1].label },
              ],
            );
            await writeFile(
              join(evidence, `sheet-${host.name}-${rig.id}-${rig.secondary}.png`),
              Buffer.from(visibilitySheet, "base64"),
            );

            readings.archetypes[rig.archetype] = {
              id: rig.id,
              document: run.viewer.document,
              clips: run.viewer.clips.map((entry) => entry.value),
              nodes: plan.nodes,
              slots: plan.slots,
              textures: plan.textures,
              assets: plan.assets.length,
              sprite_parts_requested: parts.length,
              parts_requested: parts.length,
              art: {
                declared: plan.art.parts.length,
                emitted: emitted.length,
                embedded: embedded.map((part) => ({
                  asset: part.asset,
                  bytes: part.bytes,
                  width: part.width,
                  height: part.height,
                })),
                unresolved: plan.art.parts
                  .filter((part) => part.transport === "unresolved")
                  .map((part) => part.asset),
                requested: fetched.map((part) => part.asset).sort(),
                embedded_requested: embedded
                  .filter((part) => served.has(part.hash))
                  .map((part) => part.asset),
                active: [...plan.active].sort(),
                inactive_elsewhere: plan.inactive,
                served_images: new Set(parts.map((entry) => entry.url)).size,
                attachments: plan.art.attachments.length,
                atlases: plan.art.attachments.filter((entry) => entry.region).length,
                issues: plan.art.attachments
                  .filter((entry) => entry.issue)
                  .map((entry) => `${entry.attachment}: ${entry.issue}`),
              },
              playback: {
                advanced_to_frame: run.playedFrame,
                changed_pixels: run.playedChange.differing,
                changed_fraction: round(run.playedChange.fraction, 5),
              },
              matched: plan.primary.sweep.map((sample, index) => ({
                frame: sample.frame,
                time_s: round(sample.frame / FPS, 3),
                clock: run.clocks[index],
                expected_visible: sample.visible.length,
                expected_hidden: sample.hidden.length,
                expected_meshes: sample.meshes.length,
                expected_area: sample.area,
                drawn_pixels: run.captures[index].coverage,
                drawn_fraction: round(run.captures[index].fraction, 4),
                painted_colours: run.captures[index].colours,
                extent: run.captures[index].extent,
                centroid: {
                  x: round(run.captures[index].centroid.x, 1),
                  y: round(run.captures[index].centroid.y, 1),
                },
              })),
              visible_attachments: plan.primary.sweep.map((sample) => ({
                frame: sample.frame,
                visible: sample.visible.map((part) => part.attachment),
                hidden: sample.hidden,
                meshes: sample.meshes,
              })),
              areas,
              area_spread: round(spread, 3),
              steps,
              motion_ratio: round(typical, 3),
              loop: {
                closes_in_document: plan.primary.loop_closes,
                different_pixels: run.loopGap.differing,
                different_fraction: round(run.loopGap.fraction, 5),
              },
              visibility: {
                clip: rig.secondary,
                basis: plan.secondary.basis,
                difference: plan.secondary.difference,
                moved: plan.secondary.moved,
                a: { frame: plan.secondary.a.frame, visible: plan.secondary.a.visible.length },
                b: { frame: plan.secondary.b.frame, visible: plan.secondary.b.visible.length },
                appeared: plan.secondary.appeared,
                disappeared: plan.secondary.disappeared,
                changed_fraction: round(run.visibilityChange.fraction, 5),
              },
              requests,
              bytes,
              errors: {
                page: pageErrors.length,
                console: consoleErrors.length,
                foreign: foreign.length,
                failed: failed.length,
              },
            };
            readings.requests += requests;
            readings.bytes += bytes;
          } finally {
            await page.close();
          }
        }
      } finally {
        await browser.close();
      }
      results.hosts[host.name] = readings;
    }
  } finally {
    await new Promise((done) => server.httpServer.close(done));
  }

  // Matched means matched: both hosts landed on the same frames.
  for (const rig of activeRigs()) {
    const frames = hosts.map((host) =>
      results.hosts[host.name].archetypes[rig.archetype].matched.map((entry) => entry.frame).join(","),
    );
    assert.equal(frames[0], frames[1], `${rig.id}: both hosts seek the same six frames`);
  }

  await writeFile(join(evidence, "receipt.json"), `${JSON.stringify(results, null, 2)}\n`);

  const coverageRows = [];
  for (const host of hosts) {
    for (const rig of activeRigs()) {
      const entry = results.hosts[host.name].archetypes[rig.archetype];
      coverageRows.push(
        `| ${host.name} | ${rig.archetype} \`${rig.id}\` | ${entry.matched.map((row) => row.frame).join(", ")} | ` +
          `${entry.matched.reduce((total, row) => total + row.expected_visible, 0)} | ` +
          `${entry.matched.reduce((total, row) => total + row.expected_meshes, 0)} | ` +
          `${entry.matched.reduce((total, row) => total + row.expected_hidden, 0)} | ` +
          `${entry.area_spread} | ${entry.motion_ratio} | ${entry.document.backend ?? ""} |`,
      );
    }
  }
  const rigRows = activeRigs().map((rig) => {
    const entry = results.hosts[hosts[0].name].archetypes[rig.archetype];
    return (
      `| \`${rig.id}\` | ${rig.archetype} | ${entry.nodes} / ${entry.slots} | ` +
      `${entry.clips.join(", ")} | ${entry.assets} assets | ` +
      `${entry.textures} | ${entry.playback.advanced_to_frame} |`
    );
  });
  const drawingRows = hosts
    .map((host) =>
      activeRigs()
        .map((rig) => {
          const entry = results.hosts[host.name].archetypes[rig.archetype];
          return (
            `- **${host.name} · ${rig.archetype}**: coverage ` +
            entry.matched
              .map((row) => `${row.frame}:${(row.drawn_fraction * 100).toFixed(1)} %`)
              .join(", ") +
            `; playback moved the playhead to frame ${entry.playback.advanced_to_frame} ` +
            `(${(entry.playback.changed_fraction * 100).toFixed(2)} % of the pane repainted); ` +
            (entry.loop.closes_in_document
              ? `the closed loop differs by ${(entry.loop.different_fraction * 100).toFixed(3)} % of the pane; `
              : "the sampled clip is not a closed loop, so no loop assertion ran; ") +
            `\`${entry.visibility.clip}\` was paired on ${entry.visibility.basis} between frames ` +
            `${entry.visibility.a.frame} and ${entry.visibility.b.frame}: ` +
            `${entry.visibility.difference} attachment(s) appear (${entry.visibility.appeared.join("/") || "none"}) ` +
            `and ${entry.visibility.disappeared.join("/") || "none"} disappear; ` +
            `${entry.errors.page} page, ${entry.errors.console} console, ${entry.errors.foreign} foreign ` +
            `and ${entry.errors.failed} failed requests.`
          );
        })
        .join("\n"),
    )
    .join("\n");

  const artRows = activeRigs().map((rig) => {
    const entry = results.hosts[hosts[0].name].archetypes[rig.archetype];
    return (
      `| \`${rig.id}\` | ${entry.art.declared} | ${entry.art.emitted} | ${entry.art.embedded.length} | ` +
      `${entry.art.unresolved.length} | ${entry.art.attachments} | ${entry.art.atlases} | ${entry.art.active.length} |`
    );
  });
  const artNotes = activeRigs().map((rig) => {
    const entry = results.hosts[hosts[0].name].archetypes[rig.archetype];
    const embedded = entry.art.embedded.length
      ? `embedded ${entry.art.embedded.map((part) => `\`${part.asset}\` (${part.bytes} B)`).join(", ")}`
      : "nothing embedded";
    const inactive = entry.art.inactive_elsewhere.length
      ? `; beyond the checked clips ${entry.art.inactive_elsewhere
          .map((part) => `\`${part.asset}\` is drawn by ${part.clips.join(", ")}`)
          .join("; ")}`
      : "; every declared part is drawn by the checked clips";
    const issues = entry.art.issues.length
      ? `; ${entry.art.issues.join("; ")}`
      : "";
    return `- \`${rig.id}\`: ${embedded}${inactive}${issues}.`;
  });
  const fetchRows = hosts
    .map((host) =>
      `- **${host.name}**: ` +
      activeRigs()
        .map((rig) => {
          const entry = results.hosts[host.name].archetypes[rig.archetype];
          return (
            `\`${rig.id}\` asked for ${entry.art.requested.length} of ${entry.art.emitted} emitted parts ` +
            `(and ${entry.art.embedded_requested.length} of ${entry.art.embedded.length} embedded parts)`
          );
        })
        .join(", ") +
      `.`,
    )
    .join("\n");
  const artIssues = hosts
    .map((host) =>
      activeRigs()
        .map((rig) => results.hosts[host.name].archetypes[rig.archetype].art.issues.length)
        .reduce((total, count) => total + count, 0),
    )
    .reduce((total, count) => total + count, 0);

  const receipt = `# Shipped full rigs played on both browser hosts

Generated by \`node tests/full-rig-playback.mjs\` in \`animator/editor\` against the
committed \`dist\`, on Chromium and WebKit, from the built editor's own
**Examples** picker. Nothing was re-authored for this check: the documents and
the art are the shipped packs under \`examples/\`.

## Rigs

| Rig | Archetype | Nodes / slots | Clips | Assets | Textures | Playback reached frame |
| --- | --- | --- | --- | --- | --- | --- |
${rigRows.join("\n")}

The biped is **Spineboy** on \`walk\`, the nonhuman is **Owl** on \`idle\` with
\`blink\` for the visibility check, and the mechanical rig is **Tank** on \`drive\`.
Six matched frames per rig span each clip: ${FRACTIONS.map((fraction) => `${Math.round(fraction * 100)} %`).join(", ")}
of its length, the last one being the clip's own final frame, and the same frame
numbers on both hosts.

## Matched frames against the shipped document

The expected visible set, the mesh-only slots and the total drawn area come from
the shipped document sampled through the committed WebAssembly package at each
matched frame. The drawn area ratio is drawn pixels per rig unit squared, and its
spread is the largest ratio divided by the smallest: a part missing at one frame
shows up as a drop there. The motion ratio is the drawn centroid step in pixels
per rig unit; no step may stand more than 2.5× or less than 0.4× off it, so a
jump or a frozen frame fails.

| Host | Rig | Matched frames | Visible parts | Mesh slots | Hidden slots | Area spread | Motion ratio | Backend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${coverageRows.join("\n")}

## Drawing, playback, loops and errors

${drawingRows}

## Art resolution

A rig's own \`textures\` map is the only authority for the art it binds, so every
declared part was read from the pack under \`examples/\` and matched to the
artefact the built editor ships by the hash of its own bytes. A part above the
bundler's inline limit is emitted as its own file under \`dist/assets\`; a smaller
part is inlined in the bundle as a \`data:image/png;base64,\` URI and therefore
never crosses the network. That is why a part can be absent from a request log
and still be present on the stage: it is embedded, not deferred.

| Rig | Declared parts | Emitted files | Embedded | Unresolved | Attachments | Atlas rects | Drawn by the checked clips |
| --- | --- | --- | --- | --- | --- | --- | --- |
${artRows.join("\n")}

${artNotes.join("\n")}

Every attachment is held against the decoded resource it names: one without a
region has to declare the image's real pixel size, and an atlas attachment's
rect has to stay inside the atlas. Across both hosts, ${artIssues} attachment(s)
disagreed with their art. A part the build does not carry fails twice over: the
table above would list it as unresolved, and the pack itself refuses to open
with a \`CharacterPackError\` naming the path it could not load.

**Fetched and served, per host**

${fetchRows}

Every image either host requested was answered 200, and the footer reported no
missing attachment asset, no alert and a clean document on both hosts. The two
counts are separate on purpose: an emitted part is fetched when a captured frame
draws it, and an embedded part is bound from the bundle with no request at all.


## Contact sheets

One compact labelled sheet per rig and host, plus one per visibility pair:

${hosts
  .map((host) => activeRigs().map((rig) => `- \`sheet-${host.name}-${rig.id}.png\`, \`sheet-${host.name}-${rig.id}-${rig.secondary}.png\``).join("\n"))
  .join("\n")}

Every number in this receipt is text read from the page, computed from a decoded
capture, or matched by content hash against the bytes the shipped build carries.
Billed tokens are \`null\`: a browser run starts no model or paid provider, so no
provider is observable.

## Gaps this check keeps

- **No per-attachment pixel probe.** The page exposes no stage camera, so this
  check cannot project one attachment onto a pixel without guessing the camera.
  Presence is judged from the documented visible set and the drawn area, which
  finds a missing part by its area but not by name.
- **Painted-pixel proxy.** The backdrop is the pane's most common colour, so a
  part drawn in exactly that colour would be invisible to this metric.
- **Six frames.** Motion is compared between the captured frames; a jump that
  starts and ends between two of the six is not measured.
- **A camera per host.** The stage fit frames each host's own pane, so the drawn
  share of the pane and the pixels-per-unit motion ratio differ between Chromium
  and WebKit. Each host is therefore held to the shipped document, not to the
  other host's pixels.
- **Embedded art.** A part the bundler inlines never appears in a request log, so
  its transport is read from the shipped bundle's own \`data:\` URIs and matched
  by content hash. That proves the build carries those bytes and names the part
  the document binds; the drawn area and the visible set are the only stage
  evidence that the part was drawn.
- **No tokens, no cost.** A browser run bills nothing and reports \`null\`.
`;
  await writeFile(join(evidence, "receipt.md"), receipt);
  console.log(`receipt: ${join(evidence, "receipt.md")}`);
  for (const host of hosts) {
    for (const rig of activeRigs()) {
      const entry = results.hosts[host.name].archetypes[rig.archetype];
      console.log(
        host.name,
        rig.id,
        "frames",
        entry.matched.map((row) => row.frame).join(","),
        "area spread",
        entry.area_spread,
        "motion",
        entry.motion_ratio,
        "backend",
        entry.document.backend,
      );
    }
  }
}

await main();
