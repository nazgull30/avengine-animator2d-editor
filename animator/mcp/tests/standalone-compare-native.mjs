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

import { decodePng } from "../image-labels.mjs";
import { composeNativePreview } from "../native-preview.mjs";
import { createStandalone } from "../standalone.mjs";
import { COMPARISON_TOOL, composeComparison } from "../comparison.mjs";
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
const bodyOf = (result) => JSON.parse(result.content[0].text);
const imageOf = (result) => result.content.find((item) => item?.type === "image");
const digest = (pixels) => createHash("sha256").update(pixels).digest("hex").slice(0, 16);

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
          { label: "wave", clip: "wave" },
          { label: "reach", clip: "clip-e0b08d383cd261bab5f937e19870dcb5" },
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
      assert.deepEqual(body.sides.map((side) => side.label), ["wave", "reach"]);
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

  test("keeps normalized phase columns explicit on real artwork", async () => {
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
    const tool = composeComparison(owner, { mode: "standalone" });
    try {
      const result = await tool.call(COMPARISON_TOOL, {
        project: "orbit",
        sides: [{ label: "A", clip: "wave" }, { label: "B", clip: "wave" }],
        basis: "phase",
        sample_count: 3,
      });
      const body = bodyOf(result);
      assert.equal(body.ok, true, result.content[0].text);
      assert.equal(body.basis, "phase");
      assert.deepEqual(body.columns.map((column) => column.phase), [0, 0.3333, 0.6667]);
      assert.deepEqual(body.columns.map((column) => column.header), [
        ["0%", "phase"],
        ["33%", "phase"],
        ["67%", "phase"],
      ]);
      assert.deepEqual(body.columns.map((column) => column.times_s), [
        [0, 0],
        [0.667, 0.667],
        [1.333, 1.333],
      ]);
      const image = decodePng(Buffer.from(imageOf(result).data, "base64"));
      assert.equal(image.width, body.layout.width);
      await mkdir(captureDir, { recursive: true });
      await writeFile(
        join(captureDir, "orbit-wave-phase.png"),
        Buffer.from(imageOf(result).data, "base64"),
      );
    } finally {
      await tool.close();
    }
  });
});
