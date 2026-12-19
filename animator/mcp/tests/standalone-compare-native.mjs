// End-to-end comparison receipts over the real native preview sidecar.
//
// Nothing here is stubbed: the private store opens the committed Orbit
// project, both `animator_native_preview` calls render through the prebuilt
// Rust sidecar and wgpu, and the composed sheet is decoded back to pixels. One
// representative comparison and its text receipt are written under
// `runs/compare-native`, so the rendered evidence survives the test process.
//
//   node --test animator/mcp/tests/standalone-compare-native.mjs
//
// The sidecar is not built here; without it the run reports that gap and exits
// zero, matching the other opt-in browser and native receipts.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";

import { decodePng, readLabelText } from "../image-labels.mjs";
import { composeNativePreview } from "../native-preview.mjs";
import { createStandalone } from "../standalone.mjs";
import { COMPARISON_TOOL, comparisonLabelChips, composeComparison } from "../comparison.mjs";
import { composeTargets } from "../server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const examplesRoot = join(root, "examples");
const sidecar =
  process.env.AVENGINE_ANIMATOR_NATIVE_PREVIEW ??
  join(root, "runs/target/debug/avengine-animator-native-preview");
const captureDir = join(root, "runs/compare-native");

try {
  await access(sidecar);
} catch {
  console.log(`skip: the native preview sidecar is not built at ${sidecar}`);
  console.log(
    'build it with: CARGO_TARGET_DIR="$PWD/runs/target" cargo build --offline ' +
      "--manifest-path consumers/native-preview/Cargo.toml",
  );
  process.exit(0);
}

const document = await readFile(join(examplesRoot, "orbit/animator.ron"), "utf8");
const fabric = await readFile(join(examplesRoot, "fabric/animator.ron"), "utf8");
const bodyOf = (result) => JSON.parse(result.content[0].text);
const imageOf = (result) => result.content.find((item) => item?.type === "image");
const digest = (pixels) => createHash("sha256").update(pixels).digest("hex").slice(0, 16);
/** One artwork row of the composed sheet, as straight RGBA pixels. */
function rowPixels(image, layout, row) {
  const rows = [];
  for (let line = 0; line < layout.cell_height; line += 1) {
    const y = layout.header_height + row * (layout.cell_height + layout.footer_height) + line;
    const from = y * image.width * 4;
    rows.push(image.pixels.subarray(from, from + image.width * 4));
  }
  return Buffer.concat(rows);
}

/** Read the painted header and footer text back out of a comparison sheet. */
function readPaintedLabels(image, body) {
  const chips = comparisonLabelChips(body.layout);
  return {
    header: readLabelText(image, {
      layout: body.layout,
      geometry: body.labels.header_geometry,
      chips: chips.header,
    }),
    footer: readLabelText(image, {
      layout: body.layout,
      geometry: body.labels.footer_geometry,
      chips: chips.footer,
    }),
  };
}


/** One artwork cell of the composed sheet, as a pixel digest. */
function cellDigest(image, layout, column, row) {
  const cells = Buffer.alloc(layout.cell_width * 4);
  const hashes = [];
  for (let line = 0; line < layout.cell_height; line += 1) {
    const y = layout.header_height + row * (layout.cell_height + layout.footer_height) + line;
    const from = (y * image.width + column * layout.cell_width) * 4;
    image.pixels.copy(cells, 0, from, from + layout.cell_width * 4);
    hashes.push(digest(cells));
  }
  return digest(Buffer.from(hashes.join(""), "utf8"));
}

/** A band's digest, which changes once a chip is painted into it. */
function bandDigest(image, { x, y, width, height }) {
  const lines = [];
  for (let line = 0; line < height; line += 1) {
    const from = ((y + line) * image.width + x) * 4;
    lines.push(digest(image.pixels.subarray(from, from + width * 4)));
  }
  return digest(Buffer.from(lines.join(""), "utf8"));
}

describe("comparison over the native preview sidecar", () => {
  test("renders two real rows under labelled columns and rows", async () => {
    const store = composeTargets(await createStandalone());
    const opened = await store.call("animator_open", { content: document });
    assert.equal(opened.isError, false, opened.content[0].text);
    const owner = composeNativePreview(store, {
      mode: "standalone",
      env: {
        AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: examplesRoot,
      },
    });
    const calls = [];
    const tool = composeComparison(
      {
        async call(name, args) {
          calls.push(name);
          return owner.call(name, args);
        },
        close: (...closeArgs) => owner.close(...closeArgs),
      },
      { mode: "standalone" },
    );
    try {
      const result = await tool.call(COMPARISON_TOOL, {
        project: "orbit",
        sides: [
          { label: "Wave", clip: "wave" },
          { label: "Reach", clip: "clip-e0b08d383cd261bab5f937e19870dcb5" },
        ],
        sample_count: 3,
      });
      const body = bodyOf(result);
      assert.equal(result.isError, false, result.content[0].text);
      assert.equal(body.ok, true);
      assert.equal(body.basis, "seconds");
      assert.equal(body.sample_count, 3);
      assert.deepEqual(body.columns.map((column) => column.times_s), [
        [0, 0],
        [1, 1],
        [2, 2],
      ]);
      assert.deepEqual(body.sides.map((side) => side.label), ["Wave", "Reach"]);
      assert.equal(body.sides[0].duration_s, 2);
      assert.deepEqual(body.discovery, [
        "animator_inspect",
        "animator_analyze",
        "animator_analyze",
        "animator_native_preview",
        "animator_native_preview",
      ]);
      assert.deepEqual(calls.filter((name) => name !== "animator_open"), [
        "animator_inspect",
        "animator_analyze",
        "animator_analyze",
        "animator_native_preview",
        "animator_native_preview",
      ]);
      const item = imageOf(result);
      const png = Buffer.from(item.data, "base64");
      const image = decodePng(png);
      assert.equal(image.width, body.layout.width);
      assert.equal(image.height, body.layout.height);
      assert.equal(png.length, body.image.bytes);
      assert.ok(body.image.bytes <= body.image.max_bytes);
      assert.ok(body.layout.pixels <= 2_000_000);
      assert.equal(image.width, body.layout.columns * body.layout.cell_width);
      assert.equal(
        image.height,
        body.layout.header_height +
          body.layout.rows * (body.layout.cell_height + body.layout.footer_height),
      );
      // Columns are labelled and rows are labelled in pixels, not only text.
      for (let column = 0; column < body.layout.columns; column += 1) {
        assert.notEqual(
          bandDigest(image, { x: column * body.layout.cell_width, y: 0, width: body.layout.cell_width, height: body.layout.header_height }),
          digest(Buffer.alloc(body.layout.cell_width * body.layout.header_height * 4)),
        );
      }
      const rowCells = [];
      for (let row = 0; row < body.layout.rows; row += 1) {
        const cells = [];
        for (let column = 0; column < body.layout.columns; column += 1) {
          cells.push(cellDigest(image, body.layout, column, row));
          assert.notEqual(
            bandDigest(image, {
              x: 0,
              y:
                body.layout.header_height +
                row * (body.layout.cell_height + body.layout.footer_height) +
                body.layout.cell_height,
              width: body.layout.width,
              height: body.layout.footer_height,
            }),
            digest(Buffer.alloc(body.layout.width * body.layout.footer_height * 4)),
          );
        }
        rowCells.push(cells);
      }
      // Two different clips render different artwork in every column.
      for (let column = 0; column < body.layout.columns; column += 1) {
        assert.notEqual(rowCells[0][column], rowCells[1][column], `column ${column} repeats one clip`);
      }
      // One framing request for both rows: the receipt names it and the artwork
      // equals a direct document-framed render, so no row was rescaled.
      assert.equal(body.framing, "document");
      const direct = async (clip, times) => {
        const rendered = await owner.call("animator_native_preview", {
          project: "orbit",
          clip,
          times_s: times,
          cell_width: body.layout.cell_width,
          cell_height: body.layout.cell_height,
          columns: body.layout.columns,
          framing: "document",
        });
        return decodePng(Buffer.from(imageOf(rendered).data, "base64"));
      };
      for (let row = 0; row < body.layout.rows; row += 1) {
        const times = body.columns.map((column) => column.times_s[row]);
        const shared = await direct(body.sides[row].clip, times);
        assert.deepEqual(
          rowPixels(image, body.layout, row),
          rowPixels(shared, { ...body.layout, header_height: 0, footer_height: 0 }, 0),
          `row ${row} keeps the shared camera and scale`
        );
        // The same clip fitted on its own samples lands differently, so the
        // shared framing is doing real work rather than repeating the default.
        const ownClip = await owner.call("animator_native_preview", {
          project: "orbit",
          clip: body.sides[row].clip,
          times_s: times,
          cell_width: body.layout.cell_width,
          cell_height: body.layout.cell_height,
          columns: body.layout.columns,
        });
        assert.equal(bodyOf(ownClip).framing, "clip");
        assert.notDeepEqual(
          rowPixels(image, body.layout, row),
          rowPixels(
            decodePng(Buffer.from(imageOf(ownClip).data, "base64")),
            { ...body.layout, header_height: 0, footer_height: 0 },
            0,
          ),
          `row ${row} would have drifted under per-clip framing`
        );
      }
      // The painted glyphs, not only the receipt, carry both row names.
      const paintedLabels = readPaintedLabels(image, body);
      assert.deepEqual(paintedLabels.header, body.labels.header_texts);
      assert.deepEqual(paintedLabels.footer, body.labels.rows_text);
      assert.deepEqual(paintedLabels.footer.map((lines) => lines[0]), ["Wave", "Reach"]);
      assert.deepEqual(paintedLabels.footer, [
        ["Wave", "2.000s"],
        ["Reach", "2.000s"],
      ]);
      assert.deepEqual(paintedLabels.header, [
        ["#0", "0.000s"],
        ["#24", "1.000s"],
        ["#48", "2.000s"],
      ]);
      await mkdir(captureDir, { recursive: true });
      const name = "orbit-wave-vs-reach";
      await writeFile(join(captureDir, `${name}.png`), png);
      await writeFile(
        join(captureDir, `${name}.json`),
        `${JSON.stringify({ ...body, capture: `${name}.png` }, null, 2)}\n`,
      );
      const receipt = await readFile(join(captureDir, `${name}.json`), "utf8");
      assert.match(receipt, /"basis": "seconds"/);
    } finally {
      await tool.close();
    }
  });

  test("keeps unequal clip lengths explicit in normalized phase", async () => {
    const store = composeTargets(await createStandalone());
    const opened = await store.call("animator_open", { content: fabric });
    assert.equal(opened.isError, false, opened.content[0].text);
    const owner = composeNativePreview(store, {
      mode: "standalone",
      env: {
        AVENGINE_ANIMATOR_NATIVE_PREVIEW: sidecar,
        AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT: examplesRoot,
      },
    });
    const tool = composeComparison(owner, { mode: "standalone" });
    try {
      const result = await tool.call(COMPARISON_TOOL, {
        project: "fabric",
        sides: [
          { label: "Breeze", clip: "breeze" },
          { label: "Gust", clip: "gust" },
        ],
        basis: "phase",
        sample_count: 3,
      });
      const body = bodyOf(result);
      assert.equal(body.ok, true, result.content[0].text);
      assert.equal(body.basis, "phase", "auto and explicit phase agree here");
      // The two clips really are different lengths, and each row says so.
      assert.deepEqual(body.sides.map((side) => side.duration_s), [2, 1]);
      assert.notEqual(body.sides[0].duration_s, body.sides[1].duration_s);
      assert.deepEqual(body.columns.map((column) => column.phase), [0, 0.3333, 0.6667]);
      assert.deepEqual(body.columns.map((column) => column.header), [
        ["0%", "phase"],
        ["33%", "phase"],
        ["67%", "phase"],
      ]);
      // Normalized phase keeps one column per fraction and seconds per side.
      assert.deepEqual(body.columns.map((column) => column.times_s), [
        [0, 0],
        [0.667, 0.333],
        [1.333, 0.667],
      ]);
      assert.equal(body.framing, "document");
      const image = decodePng(Buffer.from(imageOf(result).data, "base64"));
      assert.equal(image.width, body.layout.width);
      const paintedLabels = readPaintedLabels(image, body);
      assert.deepEqual(paintedLabels.header, body.labels.header_texts);
      assert.deepEqual(paintedLabels.footer, body.labels.rows_text);
      assert.deepEqual(paintedLabels.header.map((lines) => lines[0]), ["0%", "33%", "67%"]);
      assert.deepEqual(paintedLabels.footer, [
        ["Breeze", "2.000s"],
        ["Gust", "1.000s"],
      ]);
      await mkdir(captureDir, { recursive: true });
      const name = "fabric-breeze-vs-gust-phase";
      await writeFile(join(captureDir, `${name}.png`), Buffer.from(imageOf(result).data, "base64"));
      await writeFile(
        join(captureDir, `${name}.json`),
        `${JSON.stringify({ ...body, capture: `${name}.png` }, null, 2)}\n`,
      );
      const receipt = JSON.parse(await readFile(join(captureDir, `${name}.json`), "utf8"));
      assert.deepEqual(receipt.sides.map((side) => side.duration_s), [2, 1]);
      assert.equal(receipt.framing, "document");
    } finally {
      await tool.close();
    }
  });
});
