import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { Animator, initSync } from "../../crates/wasm/pkg/avengine_animator_wasm.js";
import { computeReviewCameras } from "../builder/camera.node.mjs";
import {
  computeCameraFromBounds,
  computeReviewCameras as computeWithEngine,
  sampleTimesForClip,
} from "../builder/camera.mjs";
import { isReviewError } from "../core/errors.mjs";

const WIDTH = 1280;
const HEIGHT = 960;
const PADDING = 16;
const STEP_MS = 20;

const FIXTURES = {
  textured: new URL("../../editor/tests/fixtures/textured/rig.json", import.meta.url),
  orbit: new URL("../../../examples/orbit/animator.ron", import.meta.url),
  mesh: new URL("../../crates/wasm/tests/fixtures/frame_parity_mesh.ron", import.meta.url),
  wasm: new URL("../../crates/wasm/pkg/avengine_animator_wasm_bg.wasm", import.meta.url),
};

const IDENTITY = { m11: 1, m12: 0, m21: 0, m22: 1, tx: 0, ty: 0 };
let wasmInitialized = false;

function ensureWasm() {
  if (wasmInitialized) return;
  initSync({ module: fs.readFileSync(FIXTURES.wasm) });
  wasmInitialized = true;
}

function withAnimator(format, text, callback) {
  ensureWasm();
  const animator = new Animator();
  try {
    const raw = format === "json" ? animator.load_json(text) : animator.load_ron(text);
    const loaded = JSON.parse(raw);
    if (!loaded.ok) {
      throw new Error(`fixture failed to load: ${JSON.stringify(loaded.error)}`);
    }
    const snapshot = JSON.parse(animator.snapshot_json());
    const document = typeof snapshot.document === "string"
      ? JSON.parse(snapshot.document)
      : snapshot.document;
    return callback(animator, document);
  } finally {
    animator.free();
  }
}

function planFor({ scope = "clip", fit = "artwork", paddingPx = PADDING } = {}) {
  return {
    capture: {
      width: WIDTH,
      height: HEIGHT,
      fps: 50,
      stepMs: STEP_MS,
      camera: { scope, fit, paddingPx, explicit: null },
    },
  };
}

function projectFromText(id, format, text) {
  return withAnimator(format, text, (_animator, document) => ({
    id,
    name: document.name ?? id,
    document: { format, text },
    clips: (document.clips ?? []).map((clip) => ({
      id: clip.id,
      label: clip.name ?? clip.id,
      durationMs: clip.duration_s * 1000,
      holdMs: 0,
      looping: clip.looping === true,
      still: false,
    })),
  }));
}

function ikTargetsOf(document) {
  return (document.constraints ?? [])
    .filter(
      (constraint) =>
        constraint &&
        constraint.enabled !== false &&
        constraint.kind &&
        (constraint.kind.kind === "ik" || constraint.kind.kind === "two_bone_ik") &&
        typeof constraint.kind.target === "string",
    )
    .map((constraint) => constraint.kind.target);
}

function collectPose(animator, skin, clipId, timeMs) {
  const request = JSON.stringify({
    clip: clipId,
    pose: null,
    skin,
    time_s: timeMs / 1000,
  });
  const sampled = JSON.parse(animator.sample_json(request));
  if (!sampled.ok) throw new Error(`sample failed: ${JSON.stringify(sampled.error)}`);
  let meshes = [];
  if (
    sampled.sample.drawables.some(
      (drawable) => drawable.kind?.kind === "mesh" || drawable.kind?.kind === "linked_mesh",
    )
  ) {
    const meshResult = JSON.parse(animator.mesh_json(request));
    if (!meshResult.ok) throw new Error(`mesh sample failed: ${JSON.stringify(meshResult.error)}`);
    meshes = meshResult.meshes;
  }
  return { sample: sampled.sample, meshes };
}

function transform(matrix, x, y) {
  return {
    x: matrix.m11 * x + matrix.m12 * y + matrix.tx,
    y: matrix.m21 * x + matrix.m22 * y + matrix.ty,
  };
}

function poseWorldPoints({ sample, meshes }, { allNodes = false, ikTargets = [] } = {}) {
  const points = [];
  const slots = new Map((sample.slots ?? []).map((slot) => [slot.id, slot]));
  const targets = new Set(ikTargets);
  for (const drawable of sample.drawables ?? []) {
    const slot = slots.get(drawable.slot);
    if (slot && slot.visible === false) continue;
    const kind = drawable.kind;
    if (kind.kind === "rect" || kind.kind === "image") {
      const hx = Math.abs(kind.size.x) / 2;
      const hy = Math.abs(kind.size.y) / 2;
      for (const [x, y] of [
        [-hx, -hy],
        [hx, -hy],
        [hx, hy],
        [-hx, hy],
      ]) {
        points.push(transform(drawable.attachment_world, x, y));
      }
    } else if (kind.kind === "circle") {
      for (let index = 0; index < 64; index += 1) {
        const angle = (Math.PI * 2 * index) / 64;
        points.push(
          transform(
            drawable.attachment_world,
            Math.cos(angle) * kind.radius,
            Math.sin(angle) * kind.radius,
          ),
        );
      }
    } else if (kind.kind === "polygon") {
      for (const point of kind.points) {
        points.push(transform(drawable.attachment_world, point.x, point.y));
      }
    } else if (kind.kind === "mesh" || kind.kind === "linked_mesh") {
      const mesh = (meshes ?? []).find(
        (candidate) =>
          candidate.slot === drawable.slot &&
          candidate.attachment === drawable.attachment_id,
      );
      assert.ok(mesh, "test geometry needs a matching mesh drawable");
      for (const point of mesh.positions) points.push({ x: point.x, y: point.y });
    }
  }
  for (const node of sample.nodes ?? []) {
    if (allNodes || targets.has(node.id)) {
      points.push({ x: node.world.tx, y: node.world.ty });
    }
  }
  return points;
}

function boundsOfPoints(points) {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  return { minX, minY, maxX, maxY };
}

function screenExtent(camera, points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    const x = camera.originPx[0] + point.x * camera.scale;
    const y = camera.originPx[1] - point.y * camera.scale;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function assertFramedInsidePadding(extent, label, padding = PADDING) {
  const tolerance = 1e-4;
  assert.ok(
    extent.minX >= padding - tolerance && extent.maxX <= WIDTH - padding + tolerance,
    `${label}: x extent ${extent.minX}..${extent.maxX} leaves padded frame`,
  );
  assert.ok(
    extent.minY >= padding - tolerance && extent.maxY <= HEIGHT - padding + tolerance,
    `${label}: y extent ${extent.minY}..${extent.maxY} leaves padded frame`,
  );
  const spansX = extent.maxX - extent.minX;
  const spansY = extent.maxY - extent.minY;
  const usableX = WIDTH - padding * 2;
  const usableY = HEIGHT - padding * 2;
  assert.ok(
    Math.abs(spansX - usableX) <= 1e-3 || Math.abs(spansY - usableY) <= 1e-3,
    `${label}: neither axis is tight (span ${spansX}x${spansY}, usable ${usableX}x${usableY})`,
  );
}

function clipPoints({ format, text, clipId, times, options = {} }) {
  return withAnimator(format, text, (animator, document) => {
    const skin =
      typeof document.default_skin === "string" && document.default_skin
        ? document.default_skin
        : document.skins?.[0]?.id;
    const points = [];
    for (const timeMs of times) {
      points.push(...poseWorldPoints(collectPose(animator, skin, clipId, timeMs), options));
    }
    return points;
  });
}

function fakeEngine() {
  const state = { opened: 0, disposed: 0, sampled: 0 };
  const engine = {
    state,
    async openDocument() {
      state.opened += 1;
      return {
        document: { default_skin: "s", constraints: [] },
        skin: "s",
        sample() {
          state.sampled += 1;
          return {
            nodes: [{ id: "root", world: { ...IDENTITY } }],
            slots: [],
            drawables: [
              {
                slot: "slot",
                attachment_id: "a",
                kind: { kind: "rect", size: { x: 2, y: 2 } },
                attachment_world: { ...IDENTITY },
              },
            ],
          };
        },
        meshes() {
          return [];
        },
        dispose() {
          state.disposed += 1;
        },
      };
    },
  };
  return engine;
}

function fakeProjects(count = 1, clipsPerProject = 1) {
  const projects = [];
  for (let p = 0; p < count; p += 1) {
    const clips = [];
    for (let c = 0; c < clipsPerProject; c += 1) {
      clips.push({
        id: `c${c}`,
        label: `C${c}`,
        durationMs: 40,
        holdMs: 0,
        looping: false,
        still: false,
      });
    }
    projects.push({
      id: `p${p}`,
      name: `P${p}`,
      document: { format: "json", text: "{}" },
      clips,
    });
  }
  return projects;
}

test("frames the actual editor textured fixture and is deterministic without mutating projects", async () => {
  const text = fs.readFileSync(FIXTURES.textured, "utf8");
  const project = projectFromText("p0", "json", text);
  const before = JSON.stringify(project);
  const plan = planFor();
  const progress = [];
  const cameras = await computeReviewCameras(
    { plan, projects: [project], progress: (update) => progress.push(update) },
    { progressScale: null },
  );
  assert.equal(JSON.stringify(project), before, "camera evaluation must not mutate projects");
  assert.equal(progress[0].fraction, 0);
  assert.equal(progress[progress.length - 1].fraction, 1);
  assert.equal(progress[progress.length - 1].phase, "camera");
  assert.ok(progress.every((entry) => entry.phase === "camera"));
  assert.ok(progress.every((entry, index) => index === 0 || entry.fraction >= progress[index - 1].fraction));

  const camera = cameras.p0.aim_cycle;
  const clip = project.clips[0];
  const times = sampleTimesForClip(clip, STEP_MS);
  const points = clipPoints({
    format: "json",
    text,
    clipId: clip.id,
    times,
    options: { ikTargets: ikTargetsOf(JSON.parse(text)) },
  });
  assertFramedInsidePadding(screenExtent(camera, points), "textured artwork");

  // Same inputs, same numbers; explicit fit and a second call stay independent.
  const again = await computeReviewCameras({ plan, projects: [project] });
  assert.deepEqual(again, cameras);

  const withDefaultProgress = [];
  await computeReviewCameras({
    plan,
    projects: [project],
    progress: (update) => withDefaultProgress.push(update),
  });
  assert.equal(withDefaultProgress[0].fraction, 0.15);
  assert.equal(withDefaultProgress[withDefaultProgress.length - 1].fraction, 0.25);
  assert.ok(
    withDefaultProgress.every((entry) => entry.fraction >= 0.15 && entry.fraction <= 0.25),
  );
});

test("actual editor fixture: full timeline captures an extreme in-between pose better than endpoints", async () => {
  const base = JSON.parse(fs.readFileSync(FIXTURES.textured, "utf8"));
  const derived = structuredClone(base);
  derived.clips[0].looping = false;
  derived.clips[0].transform_tracks.push({
    node: "body",
    translation: [
      {
        time_s: 0,
        value: { x: 0, y: 0 },
        interpolation: {
          mode: "cubic_bezier",
          control1: { x: 0.2, y: 1.8 },
          control2: { x: 0.8, y: 1.8 },
        },
      },
      { time_s: 1, value: { x: 2, y: 0 }, interpolation: { mode: "linear" } },
    ],
    rotation: [],
    scale: [],
  });
  const text = JSON.stringify(derived);
  const project = projectFromText("p0", "json", text);
  const clip = project.clips[0];
  const plan = planFor();
  const camera = (await computeReviewCameras({ plan, projects: [project] })).p0[clip.id];

  const times = sampleTimesForClip(clip, STEP_MS);
  assert.equal(times[0], 0);
  assert.equal(times[times.length - 1], 1000);
  assert.ok(times.includes(500));
  const ikTargets = ikTargetsOf(derived);
  const allPoints = clipPoints({
    format: "json",
    text,
    clipId: clip.id,
    times,
    options: { ikTargets },
  });
  const extent = screenExtent(camera, allPoints);
  assertFramedInsidePadding(extent, "extreme in-between pose");

  // The bezier overshoot reaches beyond both endpoint poses, so an endpoint-only
  // fit would push that intermediate pose outside the frame.
  const endpointPoints = clipPoints({
    format: "json",
    text,
    clipId: clip.id,
    times: [0, 1000],
    options: { ikTargets },
  });
  const endpointBounds = boundsOfPoints(endpointPoints);
  const endpointCamera = computeCameraFromBounds(endpointBounds, {
    width: WIDTH,
    height: HEIGHT,
    paddingPx: PADDING,
  });
  const midPoints = clipPoints({
    format: "json",
    text,
    clipId: clip.id,
    times: [500],
    options: { ikTargets },
  });
  const midUnderEndpointFit = screenExtent(endpointCamera, midPoints);
  assert.ok(
    midUnderEndpointFit.maxX > WIDTH - PADDING,
    `endpoint-only camera should clip the t=500ms overshoot, got maxX=${midUnderEndpointFit.maxX}`,
  );
  assert.ok(
    camera.scale < endpointCamera.scale,
    `full-timeline scale ${camera.scale} should be tighter than endpoint-only ${endpointCamera.scale}`,
  );
});

test("project scope shares one union camera across clips while clip scope fits clips separately", async () => {
  const base = JSON.parse(fs.readFileSync(FIXTURES.textured, "utf8"));
  const derived = structuredClone(base);
  const travel = structuredClone(derived.clips[0]);
  travel.id = "travel";
  travel.name = "Travel";
  travel.looping = false;
  travel.mask = null;
  travel.transform_tracks = [
    {
      node: "body",
      translation: [
        { time_s: 0, value: { x: 0, y: 0 }, interpolation: { mode: "linear" } },
        { time_s: 1, value: { x: -4, y: 0 }, interpolation: { mode: "linear" } },
      ],
      rotation: [],
      scale: [],
    },
  ];
  derived.clips.push(travel);
  const text = JSON.stringify(derived);
  const project = projectFromText("p0", "json", text);
  assert.equal(project.clips.length, 2);

  const clipCameras = (await computeReviewCameras({ plan: planFor({ scope: "clip" }), projects: [project] })).p0;
  assert.notDeepEqual(clipCameras.aim_cycle, clipCameras.travel);

  const projectCameras = (await computeReviewCameras({ plan: planFor({ scope: "project" }), projects: [project] })).p0;
  assert.deepEqual(projectCameras.aim_cycle, projectCameras.travel);
  assert.notEqual(projectCameras.aim_cycle, projectCameras.travel);
  assert.notEqual(projectCameras.aim_cycle.originPx, projectCameras.travel.originPx);

  const ikTargets = ikTargetsOf(derived);
  const unionPoints = [];
  for (const clip of project.clips) {
    const times = sampleTimesForClip(clip, STEP_MS);
    const points = clipPoints({ format: "json", text, clipId: clip.id, times, options: { ikTargets } });
    assertFramedInsideViewportOnly(screenExtent(projectCameras[clip.id], points), `project camera clip ${clip.id}`);
    unionPoints.push(...points);
  }
  assertFramedInsidePadding(screenExtent(projectCameras.aim_cycle, unionPoints), "project union");
  assert.ok(projectCameras.aim_cycle.scale < clipCameras.aim_cycle.scale);
  assert.ok(projectCameras.aim_cycle.scale < clipCameras.travel.scale);
});

function assertFramedInsideViewportOnly(extent, label) {
  const tolerance = 1e-4;
  assert.ok(
    extent.minX >= PADDING - tolerance && extent.maxX <= WIDTH - PADDING + tolerance,
    `${label}: x extent ${extent.minX}..${extent.maxX} leaves padded viewport`,
  );
  assert.ok(
    extent.minY >= PADDING - tolerance && extent.maxY <= HEIGHT - PADDING + tolerance,
    `${label}: y extent ${extent.minY}..${extent.maxY} leaves padded viewport`,
  );
}

test("multi-project RON and JSON exports stay independent and project scope fits each project", async () => {
  const orbitText = fs.readFileSync(FIXTURES.orbit, "utf8");
  const texturedText = fs.readFileSync(FIXTURES.textured, "utf8");
  const orbit = projectFromText("p0", "ron", orbitText);
  const textured = projectFromText("p1", "json", texturedText);
  assert.ok(orbit.clips.length >= 2, "orbit fixture should have multiple clips");
  assert.equal(orbit.clips[0].id, "wave");

  const plan = planFor({ scope: "clip" });
  const combined = await computeReviewCameras({ plan, projects: [orbit, textured] });
  const onlyOrbit = await computeReviewCameras({ plan, projects: [orbit] });
  const onlyTextured = await computeReviewCameras({ plan, projects: [textured] });
  assert.deepEqual(combined.p0, onlyOrbit.p0);
  assert.deepEqual(combined.p1, onlyTextured.p1);

  const orbitDoc = JSON.parse(JSON.stringify(withAnimator("ron", orbitText, (_a, doc) => doc)));
  const ikTargets = ikTargetsOf(orbitDoc);
  const unionPoints = [];
  for (const clip of orbit.clips) {
    const times = sampleTimesForClip(clip, STEP_MS);
    const points = clipPoints({ format: "ron", text: orbitText, clipId: clip.id, times, options: { ikTargets } });
    assertFramedInsidePadding(screenExtent(combined.p0[clip.id], points), `orbit clip scope ${clip.id}`);
    unionPoints.push(...points);
  }

  const projectScope = await computeReviewCameras({
    plan: planFor({ scope: "project" }),
    projects: [orbit, textured],
  });
  assert.deepEqual(projectScope.p0.wave, projectScope.p0[orbit.clips[1].id]);
  assert.ok(projectScope.p0.wave.scale < combined.p0.wave.scale);
  assert.deepEqual(projectScope.p1, combined.p1);
  assertFramedInsidePadding(screenExtent(projectScope.p0.wave, unionPoints), "orbit project scope union");
});

test("uses mesh_json geometry for visible meshes from the real mesh fixture", async () => {
  const text = fs.readFileSync(FIXTURES.mesh, "utf8");
  const project = projectFromText("p0", "ron", text);
  const clip = project.clips[0];
  assert.equal(clip.id, "bend");
  const camera = (await computeReviewCameras({ plan: planFor(), projects: [project] })).p0.bend;
  const times = sampleTimesForClip(clip, STEP_MS);
  const points = clipPoints({ format: "ron", text, clipId: "bend", times });
  const meshesIncluded = withAnimator("ron", text, (animator, document) => {
    const skin = document.default_skin;
    return times.some((timeMs) => collectPose(animator, skin, "bend", timeMs).meshes.length > 0);
  });
  assert.ok(meshesIncluded, "mesh fixture should evaluate visible mesh geometry");
  assertFramedInsidePadding(screenExtent(camera, points), "mesh fixture");
});

test("artwork fit includes visible IK targets but ignores invisible IK nodes and poles", async () => {
  const base = JSON.parse(fs.readFileSync(FIXTURES.textured, "utf8"));
  const far = structuredClone(base);
  const targetNode = far.skeleton.nodes.find((node) => node.id === "ik_target");
  targetNode.rest.translation = { x: 12, y: 8 };
  targetNode.local.translation = { x: 12, y: 8 };
  const farText = JSON.stringify(far);
  const farProject = projectFromText("p0", "json", farText);
  const invisibleTargetCamera = (await computeReviewCameras({ plan: planFor(), projects: [farProject] })).p0.aim_cycle;

  // The fixture's IK target has no drawn slot on its bone, so the artwork
  // camera fits only the actual drawables even when the IK driver moves the
  // limb toward the far target.
  const farClip = farProject.clips[0];
  const farTimes = sampleTimesForClip(farClip, STEP_MS);
  const artworkPoints = clipPoints({
    format: "json",
    text: farText,
    clipId: farClip.id,
    times: farTimes,
  });
  assertFramedInsidePadding(screenExtent(invisibleTargetCamera, artworkPoints), "invisible IK target artwork");
  const targetWorld = { x: 12, y: 8 };
  const invisibleTargetScreen = screenExtent(invisibleTargetCamera, [targetWorld]);
  assert.ok(
    invisibleTargetScreen.maxX > WIDTH - PADDING || invisibleTargetScreen.minX < PADDING ||
      invisibleTargetScreen.maxY > HEIGHT - PADDING || invisibleTargetScreen.minY < PADDING,
    "invisible IK target should not be framed",
  );

  // Once the target bone actually draws a visible slot, the same target is
  // framed by the artwork camera.
  const visible = structuredClone(far);
  visible.slots.find((slot) => slot.id === "arm_slot").bone = "ik_target";
  const visibleText = JSON.stringify(visible);
  const visibleProject = projectFromText("p0", "json", visibleText);
  const visibleCamera = (await computeReviewCameras({ plan: planFor(), projects: [visibleProject] })).p0.aim_cycle;
  // Visible artwork now sits at the far target, so framing must differ from
  // the invisible-target camera and keep the target node inside the viewport.
  assert.notDeepEqual(visibleCamera, invisibleTargetCamera);
  assert.ok(visibleCamera.scale < invisibleTargetCamera.scale);
  const targetScreen = screenExtent(visibleCamera, [targetWorld]);
  assertFramedInsideViewportOnly(targetScreen, "visible IK target");

  // Changing only a debug pole leaves the pose and the camera unchanged.
  const poleDoc = structuredClone(base);
  poleDoc.constraints.find((constraint) => constraint.id === "upper_ik").kind.pole = { x: -100, y: 100 };
  const poleText = JSON.stringify(poleDoc);
  const poleCamera = (await computeReviewCameras({
    plan: planFor(),
    projects: [projectFromText("p0", "json", poleText)],
  })).p0.aim_cycle;
  const baselineCamera = (await computeReviewCameras({
    plan: planFor(),
    projects: [projectFromText("p0", "json", JSON.stringify(base))],
  })).p0.aim_cycle;
  assert.deepEqual(poleCamera, baselineCamera);

  // Document fit frames the structural skeleton extent too.
  const baselineText = JSON.stringify(base);
  const artworkCamera = baselineCamera;
  const documentCamera = (await computeReviewCameras({
    plan: planFor({ fit: "document" }),
    projects: [projectFromText("p0", "json", baselineText)],
  })).p0.aim_cycle;
  const clip = projectFromText("p0", "json", baselineText).clips[0];
  const times = sampleTimesForClip(clip, STEP_MS);
  const documentPoints = clipPoints({
    format: "json",
    text: baselineText,
    clipId: "aim_cycle",
    times,
    options: { allNodes: true, ikTargets: ikTargetsOf(base) },
  });
  assertFramedInsidePadding(screenExtent(documentCamera, documentPoints), "document fit");
  assert.ok(documentCamera.scale < artworkCamera.scale);
});

test("budgets fail before opening WASM, abort cancels and disposes, and missing mesh geometry fails", async () => {
  const plan = planFor();
  const projects = fakeProjects(1, 1);

  const budgetEngine = fakeEngine();
  await assert.rejects(
    computeReviewCameras(
      { plan, projects },
      { engine: budgetEngine, budgets: { maxSamples: 2 } },
    ),
    (error) =>
      isReviewError(error) &&
      error.code === "budget_exceeded" &&
      error.details.phase === "camera" &&
      error.details.maxSamples === 2 &&
      error.details.projectId === "p0" &&
      error.details.clipId === "c0",
  );
  assert.equal(budgetEngine.state.opened, 0);

  const timeEngine = fakeEngine();
  let clock = 0;
  await assert.rejects(
    computeReviewCameras(
      { plan, projects },
      { engine: timeEngine, budgets: { maxMillis: 15 }, now: () => (clock += 10) },
    ),
    (error) =>
      isReviewError(error) &&
      error.code === "budget_exceeded" &&
      error.details.phase === "camera" &&
      error.details.maxMillis === 15,
  );

  const abortedController = new AbortController();
  abortedController.abort();
  const abortEngine = fakeEngine();
  await assert.rejects(
    computeReviewCameras({ plan, projects, signal: abortedController.signal }, { engine: abortEngine }),
    (error) => isReviewError(error) && error.code === "cancelled",
  );
  assert.equal(abortEngine.state.opened, 0);

  const duringController = new AbortController();
  const duringEngine = fakeEngine();
  await assert.rejects(
    computeReviewCameras(
      {
        plan,
        projects,
        signal: duringController.signal,
        progress: () => duringController.abort(),
      },
      { engine: duringEngine },
    ),
    (error) => isReviewError(error) && error.code === "cancelled",
  );
  assert.equal(duringEngine.state.opened, 1);
  assert.equal(duringEngine.state.disposed, 1);

  const missingMeshEngine = fakeEngine();
  const originalOpen = missingMeshEngine.openDocument;
  missingMeshEngine.openDocument = async () => {
    const handle = await originalOpen.call(missingMeshEngine);
    handle.sample = () => ({
      nodes: [],
      slots: [{ id: "slot", visible: true }],
      drawables: [
        {
          slot: "slot",
          attachment_id: "mesh",
          kind: { kind: "mesh", asset: "a", region: null, vertices: [], uvs: [], triangles: [] },
          attachment_world: { ...IDENTITY },
        },
      ],
    });
    handle.meshes = () => [];
    return handle;
  };
  await assert.rejects(
    computeReviewCameras({ plan, projects }, { engine: missingMeshEngine }),
    (error) => isReviewError(error) && error.code === "render_failed",
  );
  assert.equal(missingMeshEngine.state.disposed, 1);

  await assert.rejects(
    computeWithEngine({ plan, projects }),
    (error) => isReviewError(error) && error.code === "render_unavailable",
  );
});

test("adapter document and clip failures map to ReviewError without leaking host paths", async () => {
  const plan = planFor();
  const badDoc = {
    id: "p0",
    document: { format: "json", text: "{ not json" },
    clips: [{ id: "c0", durationMs: 40, holdMs: 0, looping: false, still: false }],
  };
  await assert.rejects(
    computeReviewCameras({ plan, projects: [badDoc] }),
    (error) =>
      isReviewError(error) &&
      error.code === "render_failed" &&
      error.details.projectId === "p0" &&
      !String(error.message).includes("/"),
  );

  const text = fs.readFileSync(FIXTURES.textured, "utf8");
  const unknownClip = {
    id: "p0",
    document: { format: "json", text },
    clips: [{ id: "missing_clip", durationMs: 100, holdMs: 0, looping: false, still: false }],
  };
  await assert.rejects(
    computeReviewCameras({ plan, projects: [unknownClip] }),
    (error) =>
      isReviewError(error) &&
      error.code === "render_failed" &&
      error.details.projectId === "p0" &&
      error.details.clipId === "missing_clip" &&
      error.details.adapterCode === "sample_error",
  );
});
