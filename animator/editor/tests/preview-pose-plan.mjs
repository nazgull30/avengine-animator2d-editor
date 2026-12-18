// Preview-pose capture plans for the Export Video dialog.
//
// The `Use Preview` toggle exports the posed preview instead of the committed
// document, so the plan this module builds must carry exactly the preview-only
// state: the mix layer stack, the crossfade, the angle modifier and the
// mirrored surface. These checks pin the plan JSON shape the shared Rust
// capture parses, the skin re-targeting and the mirror geometry, so a rename or
// an extra field on either side fails here instead of silently exporting the
// wrong pose.
//
//   node --test tests/preview-pose-plan.mjs

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compileModules } from "./transpile-modules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const editor = resolve(HERE, "..");
const cache = await mkdtemp(join(tmpdir(), "preview-pose-plan-"));
try {
  const built = await compileModules(editor, cache, [
    "src/video/capture/preview.ts",
  ]);
  const { anglePlan, mirroredCamera, previewPosePlan, withPlanSkin } = await import(
    built.get("src/video/capture/preview.ts")
  );

  const preset = {
    version: 1,
    clip: "wave",
    joints: [{ node: "chest", weight: 1, min_deg: -180, max_deg: 180 }],
  };

  // The angle pose stays inside the plan: no layer stack, one explicit preset.
  const turned = JSON.parse(anglePlan("wave", "orbit", { preset, angle_deg: 35 }));
  assert.deepEqual(turned, {
    skin: "orbit",
    pose: null,
    clip: "wave",
    layers: [],
    crossfade: null,
    angle: { preset, angle_deg: 35 },
  });

  // The fade envelope travels with the preset instead of being resolved here:
  // the capture resolves it at the playhead of every sampled frame.
  const faded = JSON.parse(
    anglePlan("wave", "orbit", {
      preset: { ...preset, fade_fraction: 0.25 },
      angle_deg: -20,
    }),
  );
  assert.equal(faded.angle.preset.fade_fraction, 0.25);
  assert.equal(faded.angle.angle_deg, -20);

  // A stage plan with a mix layer stack keeps its mix and only re-targets the
  // exported skin.
  const stage = JSON.stringify({
    skin: "orbit",
    pose: null,
    clip: "wave",
    layers: [
      { clip: "spin", offset_s: 0.5, weight: 0.75, mode: "override", mask: null, enabled: true },
    ],
    crossfade: null,
  });
  const posed = JSON.parse(previewPosePlan({ clip: "wave", skin: "orbit:alt", stagePlan: stage }));
  assert.equal(posed.skin, "orbit:alt");
  assert.equal(posed.clip, "wave");
  assert.deepEqual(posed.layers, JSON.parse(stage).layers);
  assert.equal(posed.angle, undefined, "a mix plan must not gain an angle");

  // A crossfade survives the re-target unchanged.
  const crossfade = JSON.stringify({
    skin: "orbit",
    pose: null,
    clip: "wave",
    layers: [],
    crossfade: { clip: "spin", offset_s: 0.25, weight: 0.5, mask: "sleeve" },
  });
  const fadedPlan = JSON.parse(previewPosePlan({ clip: "wave", skin: "orbit", stagePlan: crossfade }));
  assert.deepEqual(fadedPlan.crossfade, { clip: "spin", offset_s: 0.25, weight: 0.5, mask: "sleeve" });

  // An active angle modifier with no joints samples the clip unchanged, so the
  // stage plan is the pose and no angle field is written.
  const neutral = JSON.parse(
    previewPosePlan({
      clip: "wave",
      skin: "orbit",
      stagePlan: JSON.stringify({ skin: "orbit", pose: null, clip: "wave", layers: [], crossfade: null }),
      angle: { preset: { ...preset, joints: [] }, angle_deg: 90 },
    }),
  );
  assert.equal(neutral.angle, undefined);
  assert.equal(neutral.clip, "wave");

  // A non-object stage plan is rejected instead of exporting a silent default.
  assert.throws(() => withPlanSkin("[]", "orbit"), /preview plan/);
  const rewritten = JSON.parse(withPlanSkin(stage, "orbit:winter"));
  assert.equal(rewritten.skin, "orbit:winter");
  assert.deepEqual(rewritten.layers, JSON.parse(stage).layers);

  // Mirroring reflects the finished frame once about its own vertical centre:
  // the scale is kept, the origin mirrors about `width / 2` and the frame is
  // reflected on X, so the export equals a flip of the unmirrored frames.
  const camera = { scale: 0.5, origin_px: [100, 60] };
  const mirrored = mirroredCamera(camera, 360);
  assert.deepEqual(mirrored, { scale: 0.5, origin_px: [260, 60], mirror_x: true });
  assert.deepEqual(mirroredCamera(mirrored, 360), { ...camera, mirror_x: true });
  const centred = mirroredCamera({ scale: 0.5, origin_px: [180, 60] }, 360);
  assert.deepEqual(centred.origin_px, [180, 60], "a centred camera mirrors in place");

  console.log("preview-pose plans: ok");
} finally {
  await rm(cache, { recursive: true, force: true });
}
