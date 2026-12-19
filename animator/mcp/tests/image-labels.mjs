// The bundled 5x7 label font, checked as pixels rather than as a table.
//
// `animator_compare` reads a row name and a phase percentage out of the sheet it
// returned, so every glyph the font claims has to survive a real paint and read
// back, and two characters must never share one mask. The unreachable-glyph case
// is the bug this file guards: a letter missing from the table painted nothing
// while the receipt still named it.
//
//   node --test animator/mcp/tests/image-labels.mjs

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  PAINTABLE_CHARACTERS,
  labelGeometry,
  paintChips,
  readLabelText,
  unpaintableText,
} from "../image-labels.mjs";

const scale = 2;
const advance = 6 * scale;

/** Paint one line into a fresh chip and read it back from the pixels. */
function roundTrip(text) {
  const width = text.length * advance + 4 * scale + 8;
  const height = labelGeometry({ cell_width: width, cell_height: 256, max_chars: text.length })
    .band_height;
  const image = { width, height, pixels: Buffer.alloc(width * height * 4) };
  const geometry = labelGeometry({
    cell_width: width,
    cell_height: 256,
    max_chars: text.length,
  });
  const chips = [{ rect: { x: 0, y: 0, width, height }, geometry, lines: [text] }];
  const painted = paintChips(image, chips);
  const back = readLabelText(painted.image, { layout: { columns: 1 }, geometry, chips: painted.chips });
  return back[0][0];
}

describe("bundled label font", () => {
  test("every glyph paints and reads back as itself", () => {
    for (const character of PAINTABLE_CHARACTERS) {
      if (character === " ") continue;
      assert.equal(roundTrip(character), character, `glyph ${JSON.stringify(character)}`);
    }
  });

  test("upper and lower case names and phase percentages survive as pixels", () => {
    assert.equal(roundTrip("Breeze Gust"), "Breeze Gust");
    assert.equal(roundTrip("0% 33% 67% 100%"), "0% 33% 67% 100%");
    assert.equal(roundTrip("Wave"), "Wave");
    assert.equal(roundTrip("Reach"), "Reach");
    assert.equal(roundTrip("2.000s"), "2.000s");
    assert.equal(roundTrip("idle-turn"), "idle-turn");
  });

  test("a character the font cannot paint is reported instead of painted blank", () => {
    assert.deepEqual(unpaintableText("Wave"), []);
    assert.deepEqual(unpaintableText("0%"), []);
    assert.deepEqual(unpaintableText("café"), ["é"]);
    assert.deepEqual(unpaintableText("🙂é"), ["🙂", "é"]);
  });
});
