// node --experimental-strip-types --test tests/renderer-reference-render.mjs
//
// One plan, one ordered draw list: reference media first, past and future
// ghosts, then the pinned pose, all beneath the artwork. Sink rendering must
// skip hidden or transparent references and hand a clean export nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  emptyReferencePlan,
  guideLayerOrder,
  planReferenceLayers,
  referenceGuideCount,
  referenceGuides,
  renderReferenceExport,
  renderReferenceLayers,
  sortByGuideLayer,
  withoutGuides,
} from "../src/renderer/reference/index.ts";
import {
  frameLog,
  pinned,
  settings,
  stageView,
  videoSource,
  view,
  widescreen,
} from "./fixtures/webgpu-reference.mjs";

const input = {
  source: videoSource,
  settings,
  time_s: 0.5,
  duration_s: 4,
  view: stageView,
  natural: widescreen,
  frame: 10,
  frame_count: 96,
  loop: true,
  onion: true,
  pinned: pinned(2.5),
  preview: false,
  camera: view,
  selected: "orbit.root",
};

test("the plan holds every guide with its layer", () => {
  const plan = planReferenceLayers(input, frameLog().frames);
  assert.equal(plan.media.layer, "reference");
  assert.deepEqual(
    plan.ghosts.map((ghost) => ghost.layer),
    ["past", "future"],
  );
  assert.equal(plan.pinned.layer, "pinned");
  assert.equal(referenceGuideCount(plan), 4);
});

test("guides draw bottom to top regardless of production order", () => {
  const plan = planReferenceLayers(input, frameLog().frames);
  assert.deepEqual(
    referenceGuides(plan).map((guide) => guide.layer),
    ["reference", "past", "future", "pinned"],
  );
  assert.deepEqual(guideLayerOrder, ["reference", "past", "future", "pinned"]);
  const shuffled = sortByGuideLayer([
    plan.pinned,
    plan.ghosts[1],
    plan.media,
    plan.ghosts[0],
  ]);
  assert.deepEqual(
    shuffled.map((guide) => guide.layer),
    ["reference", "past", "future", "pinned"],
  );
});

test("the sink receives the guides in layer order", () => {
  const plan = planReferenceLayers(input, frameLog().frames);
  const seen = [];
  const drawn = renderReferenceLayers(plan, {
    reference: (entry) => seen.push(["reference", entry.seek_s, entry.opacity]),
    ghost: (entry) => seen.push([entry.layer, entry.distance, entry.time_s]),
    pinned: (entry) => seen.push(["pinned", entry.time_s]),
  });
  assert.equal(drawn, 4);
  assert.deepEqual(seen, [
    ["reference", 0.5, 0.4],
    ["past", 4, 6 / 24],
    ["future", 4, 14 / 24],
    ["pinned", 0.5],
  ]);
});

test("hidden or transparent reference media is not drawn", () => {
  const count = () => ({
    reference: () => {},
    ghost: () => {},
    pinned: () => {},
  });
  const hidden = planReferenceLayers(
    { ...input, settings: { ...settings, visible: false } },
    frameLog().frames,
  );
  assert.equal(renderReferenceLayers(hidden, count()), 3);
  const clear = planReferenceLayers(
    { ...input, settings: { ...settings, opacity: 0 } },
    frameLog().frames,
  );
  assert.equal(renderReferenceLayers(clear, count()), 3);
  // Without an onion flag the plan only carries the media and the pin.
  const still = planReferenceLayers(
    { ...input, onion: false },
    frameLog().frames,
  );
  assert.equal(referenceGuideCount(still), 2);
  assert.equal(renderReferenceLayers(still, count()), 2);
});

test("preview drops the pinned pose but keeps the ghosts", () => {
  const plan = planReferenceLayers(
    { ...input, preview: true },
    frameLog().frames,
  );
  assert.equal(plan.pinned, undefined);
  assert.deepEqual(
    referenceGuides(plan).map((guide) => guide.layer),
    ["reference", "past", "future"],
  );
});

test("a clean export receives no guides at all", () => {
  const plan = planReferenceLayers(input, frameLog().frames);
  const snapshot = JSON.stringify(plan);
  assert.deepEqual(withoutGuides(), emptyReferencePlan());
  const seen = [];
  assert.equal(
    renderReferenceLayers(withoutGuides(), {
      reference: () => seen.push("reference"),
      ghost: () => seen.push("ghost"),
      pinned: () => seen.push("pinned"),
    }),
    0,
  );
  assert.equal(
    renderReferenceExport({
      reference: () => seen.push("reference"),
      ghost: () => seen.push("ghost"),
      pinned: () => seen.push("pinned"),
    }),
    0,
  );
  assert.deepEqual(seen, []);
  // Planning never mutates the input, and the export path never sees the plan.
  assert.equal(JSON.stringify(plan), snapshot);
  assert.equal(referenceGuides(plan).length, 4);
});
