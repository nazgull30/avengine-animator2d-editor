// Instantiate the generated browser WASM module in JS and check the adapter
// against the Orbit demo fixture, then against the unmodified geometric rig
// fixtures (JSON and RON) for the idle IK target. Usage:
//   node browser_acceptance.mjs <pkg-dir> <orbit.json> [rig_v1.json rig_v1.ron]
// The rig fixture paths default to this checkout's schema test fixtures.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [, , pkgDir, orbitPath, rigJsonPathArg, rigRonPathArg] = process.argv;
if (!pkgDir || !orbitPath) {
  throw Error(
    "usage: node browser_acceptance.mjs <pkg-dir> <orbit.json> [rig_v1.json rig_v1.ron]",
  );
}
const scriptDir = dirname(fileURLToPath(import.meta.url));
const rigJsonPath =
  rigJsonPathArg ??
  join(scriptDir, "../../../crates/schema/tests/fixtures/rig_v1.json");
const rigRonPath =
  rigRonPathArg ??
  join(scriptDir, "../../../crates/schema/tests/fixtures/rig_v1.ron");

const moduleUrl = pathToFileURL(join(pkgDir, "avengine_animator_wasm.js")).href;
const wasmBytes = await readFile(join(pkgDir, "avengine_animator_wasm_bg.wasm"));
const { default: init, Animator } = await import(moduleUrl);
await init({ module_or_path: wasmBytes });

const orbitJson = await readFile(orbitPath, "utf8");
const parse = (text) => JSON.parse(text);
const assert = (condition, message) => {
  if (!condition) throw Error(message);
};
const sampleRequest = JSON.stringify({
  clip: "wave",
  pose: null,
  skin: "orbit",
  time_s: 18 / 24,
});
const forearm = (sample) =>
  sample.nodes.find((node) => node.id === "forearm.R");

const api = new Animator();
assert(api.is_loaded() === false, "fresh handle must be unloaded");
assert(api.revision() === 0, "fresh handle revision must be 0");

const loaded = parse(api.load_json(orbitJson));
assert(loaded.ok === true && loaded.revision === 0, "load_json failed");
console.log("PASS load_json revision 0");

const frame18 = parse(api.sample_json(sampleRequest));
assert(frame18.ok === true && frame18.revision === 0, "frame 18 sample failed");
assert(frame18.sample.time_s === 0.75, "frame 18 time must be 0.75");
assert(frame18.sample.drawables.length === 11, "frame 18 must have 11 drawables");
const pose = forearm(frame18.sample).world;
assert(Math.abs(pose.tx - 100.991776) < 1e-5, `forearm tx ${pose.tx}`);
assert(Math.abs(pose.ty - 177.94243) < 1e-5, `forearm ty ${pose.ty}`);
console.log(
  `PASS orbit frame 18 pose forearm.R world tx=${pose.tx} ty=${pose.ty} drawables=${frame18.sample.drawables.length}`,
);

const edit = JSON.stringify({
  base_revision: 0,
  command: {
    type: "set_keyframe",
    clip: "wave",
    node: "forearm.R",
    channel: "rotation",
    time_s: 0.75,
    value: 0.5,
    interpolation: { mode: "linear" },
  },
});
const applied = parse(api.apply_command_json(edit));
assert(applied.ok === true && applied.revision === 1, "key edit failed");
const edited = parse(api.sample_json(sampleRequest));
assert(
  forearm(edited.sample).local.rotation_rad === 0.5,
  "edited key must sample as 0.5 rad",
);
console.log("PASS key edit revision 1 rotation 0.5");

const stale = parse(api.apply_command_json(edit));
assert(stale.ok === false && stale.revision === 1, "stale revision not rejected");
assert(stale.error.code === "stale_revision", "stale error code");
assert(stale.error.expected === 0 && stale.error.actual === 1, "stale expected/actual");
assert(api.revision() === 1, "stale command must not change revision");
console.log("PASS stale rejection revision unchanged at 1");

const undone = parse(api.undo(1));
assert(undone.ok === true && undone.revision === 2, "undo failed");
const afterUndo = parse(api.sample_json(sampleRequest));
assert(
  forearm(afterUndo.sample).local.rotation_rad !== 0.5,
  "undo must restore the original key",
);
const redone = parse(api.redo(2));
assert(redone.ok === true && redone.revision === 3, "redo failed");
const afterRedo = parse(api.sample_json(sampleRequest));
assert(
  forearm(afterRedo.sample).local.rotation_rad === 0.5,
  "redo must restore the edited key",
);
console.log("PASS undo revision 2 and redo revision 3");

const exported = parse(api.export_ron());
assert(exported.ok === true && exported.format === "ron", "export_ron failed");
assert(exported.revision === 3, "export_ron revision");
assert(exported.document.includes("time_s: 0.75"), "RON must contain edited key");

const reimported = new Animator();
const ronLoaded = parse(reimported.load_ron(exported.document));
assert(ronLoaded.ok === true && ronLoaded.revision === 0, "RON reimport failed");
const afterReimport = parse(reimported.sample_json(sampleRequest));
assert(
  forearm(afterReimport.sample).local.rotation_rad === 0.5,
  "reimported RON must preserve the edited key",
);
console.log("PASS RON export and reimport preserves edited key");

const jsonExport = parse(api.export_json());
assert(jsonExport.ok === true && jsonExport.format === "json", "export_json failed");
const fromJson = new Animator();
assert(parse(fromJson.load_json(jsonExport.document)).ok === true, "JSON reimport failed");
const snapshotA = parse(api.snapshot_json());
const snapshotB = parse(fromJson.snapshot_json());
assert(
  JSON.stringify(snapshotA.document) === JSON.stringify(snapshotB.document),
  "JSON export must roundtrip the document",
);
console.log("PASS JSON export and reimport");

const request = (clip) =>
  JSON.stringify({ clip, pose: null, skin: "default", time_s: 0 });
const rigRequest = request("idle");

function assertRigIdleIk(label, animator) {
  const sampled = parse(animator.sample_json(rigRequest));
  assert(
    sampled.ok === true && sampled.revision === 0,
    `${label} idle t0 sample failed`,
  );
  const nodes = sampled.sample.nodes;
  const arm = nodes.find((node) => node.id === "arm");
  const target = nodes.find((node) => node.id === "ik_target");
  assert(arm && target, `${label} arm and ik_target nodes must exist`);
  // rig_v1 arm has length 1.2 along its local +X axis.
  const world = arm.world;
  const tip = {
    x: world.m11 * 1.2 + world.tx,
    y: world.m21 * 1.2 + world.ty,
  };
  const distance = Math.hypot(
    tip.x - target.world.tx,
    tip.y - target.world.ty,
  );
  assert(
    distance <= 0.001,
    `${label} idle t0 arm tip distance ${distance} exceeds 0.001 from ik_target`,
  );
  console.log(
    `PASS ${label} idle t0 arm tip distance ${distance} from ik_target`,
  );
}

const rigJson = await readFile(rigJsonPath, "utf8");
const rigJsonAnimator = new Animator();
const rigJsonLoaded = parse(rigJsonAnimator.load_json(rigJson));
assert(
  rigJsonLoaded.ok === true && rigJsonLoaded.revision === 0,
  "rig_v1.json load failed",
);
assertRigIdleIk("rig_v1.json", rigJsonAnimator);

const rigRon = await readFile(rigRonPath, "utf8");
const rigRonAnimator = new Animator();
const rigRonLoaded = parse(rigRonAnimator.load_ron(rigRon));
assert(
  rigRonLoaded.ok === true && rigRonLoaded.revision === 0,
  "rig_v1.ron load failed",
);
assertRigIdleIk("rig_v1.ron", rigRonAnimator);

// A reversed IK chain still validates in the schema but must fail sampling
// through the runtime's structured invalid_constraint error mapping.
const reversedChainRon = rigRon.replace(
  'chain: ["body", "arm"]',
  'chain: ["arm", "body"]',
);
assert(
  reversedChainRon !== rigRon,
  "rig_v1.ron must contain the fixture IK chain",
);
const invalidRig = new Animator();
const invalidLoaded = parse(invalidRig.load_ron(reversedChainRon));
assert(
  invalidLoaded.ok === true && invalidLoaded.revision === 0,
  "reversed IK chain must still parse and validate",
);
const invalidSample = parse(invalidRig.sample_json(rigRequest));
assert(
  invalidSample.ok === false && invalidSample.revision === 0,
  "reversed IK chain sample must fail without changing revision",
);
assert(
  invalidSample.error.code === "sample_error",
  `expected sample_error code, got ${invalidSample.error.code}`,
);
assert(
  invalidSample.error.kind === "invalid_constraint",
  `expected invalid_constraint kind, got ${invalidSample.error.kind}`,
);
assert(
  invalidSample.error.constraint === "upper_ik",
  `expected upper_ik constraint, got ${invalidSample.error.constraint}`,
);
assert(
  typeof invalidSample.error.reason === "string" &&
    invalidSample.error.reason.length > 0,
  "invalid_constraint must carry a reason",
);
console.log("PASS invalid_constraint maps to sample_error envelope");


// Playback events through the real generated JS/WASM module.
const eventDocument = JSON.parse(orbitJson);
eventDocument.clips[0].events = [
  { time_s: 0.5, id: "half_b", payload: {} },
  { time_s: 0.5, id: "half_c", payload: {} },
  { time_s: 0.25, id: "quarter", payload: {} },
  { time_s: 0.0, id: "zero_second", payload: { surface: "grass" } },
  { time_s: 0.0, id: "zero_first", payload: { surface: "stone" } },
];
const eventsApi = new Animator();
assert(
  parse(eventsApi.load_json(JSON.stringify(eventDocument))).ok === true,
  "event document load_json failed",
);
const eventsBefore = parse(eventsApi.snapshot_json());
const startedEvents = parse(
  eventsApi.start_events_json(JSON.stringify({ clip: "wave", base_revision: 0 })),
);
assert(
  startedEvents.ok === true &&
    startedEvents.revision === 0 &&
    startedEvents.batch.looping === true &&
    startedEvents.batch.from_s === 0 &&
    startedEvents.batch.to_s === 0,
  "start_events_json envelope",
);
assert(
  JSON.stringify(startedEvents.batch.events.map((event) => event.id)) ===
    JSON.stringify(["zero_second", "zero_first"]),
  "start ties follow source event index",
);
assert(
  JSON.stringify(startedEvents.batch.events.map((event) => event.event_index)) ===
    JSON.stringify([3, 4]),
  "start event indices",
);
assert(
  startedEvents.batch.events[0].payload.surface === "grass",
  "start event payload",
);
console.log("PASS JS/WASM start_events_json zero-time ties and payload");

const tiedEvents = parse(
  eventsApi.advance_events_json(
    JSON.stringify({ clip: "wave", from_s: 0, to_s: 0.6, base_revision: 0 }),
  ),
);
assert(tiedEvents.ok === true && tiedEvents.revision === 0, "tied advance envelope");
assert(
  JSON.stringify(tiedEvents.batch.events.map((event) => event.id)) ===
    JSON.stringify(["quarter", "half_b", "half_c"]),
  "advance ties follow time then source event index",
);
assert(
  JSON.stringify(tiedEvents.batch.events.map((event) => event.event_index)) ===
    JSON.stringify([2, 0, 1]),
  "advance event indices",
);
console.log("PASS JS/WASM advance_events_json sorted ties");

const wrappedEvents = parse(
  eventsApi.advance_events_json(
    JSON.stringify({ clip: "wave", from_s: 0, to_s: 4.25, base_revision: 0 }),
  ),
);
assert(
  wrappedEvents.ok === true && wrappedEvents.revision === 0,
  "multi-wrap advance envelope",
);
assert(
  JSON.stringify(wrappedEvents.batch.events.map((event) => event.id)) ===
    JSON.stringify([
      "quarter",
      "half_b",
      "half_c",
      "zero_second",
      "zero_first",
      "quarter",
      "half_b",
      "half_c",
      "zero_second",
      "zero_first",
      "quarter",
    ]),
  "multi-wrap event order",
);
assert(
  JSON.stringify(wrappedEvents.batch.events.map((event) => event.occurrence_s)) ===
    JSON.stringify([0.25, 0.5, 0.5, 2, 2, 2.25, 2.5, 2.5, 4, 4, 4.25]),
  "multi-wrap occurrence clock",
);
console.log("PASS JS/WASM advance_events_json multiple wraps");

const staleEvents = parse(
  eventsApi.advance_events_json(
    JSON.stringify({ clip: "wave", from_s: 0, to_s: 0.6, base_revision: 7 }),
  ),
);
assert(
  staleEvents.ok === false &&
    staleEvents.revision === 0 &&
    staleEvents.error.code === "stale_revision" &&
    staleEvents.error.expected === 7 &&
    staleEvents.error.actual === 0,
  "stale playback base_revision",
);
const badRevisionEvents = parse(
  eventsApi.start_events_json(JSON.stringify({ clip: "wave", base_revision: -1 })),
);
assert(
  badRevisionEvents.ok === false &&
    badRevisionEvents.error.code === "invalid_argument",
  "invalid playback base_revision",
);
const malformedEvents = parse(eventsApi.start_events_json("not json"));
assert(
  malformedEvents.ok === false &&
    malformedEvents.revision === 0 &&
    malformedEvents.error.code === "parse_error",
  "malformed playback request",
);
const badRangeEvents = parse(
  eventsApi.advance_events_json(
    JSON.stringify({ clip: "wave", from_s: 1, to_s: 0.5 }),
  ),
);
assert(
  badRangeEvents.ok === false &&
    badRangeEvents.revision === 0 &&
    badRangeEvents.error.code === "playback_error" &&
    badRangeEvents.error.kind === "invalid_time_range" &&
    badRangeEvents.error.from_s === 1 &&
    badRangeEvents.error.to_s === 0.5,
  "invalid playback time range envelope",
);
const unknownClipEvents = parse(
  eventsApi.advance_events_json(
    JSON.stringify({ clip: "missing", from_s: 0, to_s: 1 }),
  ),
);
assert(
  unknownClipEvents.ok === false &&
    unknownClipEvents.error.code === "playback_error" &&
    unknownClipEvents.error.kind === "unknown_clip",
  "unknown playback clip envelope",
);
assert(eventsApi.revision() === 0, "playback calls keep revision 0");
assert(
  JSON.stringify(parse(eventsApi.snapshot_json())) === JSON.stringify(eventsBefore),
  "playback calls leave snapshot unchanged",
);
const eventEdit = parse(
  eventsApi.apply_command_json(
    JSON.stringify({
      base_revision: 0,
      command: {
        type: "set_keyframe",
        clip: "wave",
        node: "forearm.R",
        channel: "rotation",
        time_s: 0.75,
        value: 0.5,
        interpolation: { mode: "linear" },
      },
    }),
  ),
);
assert(eventEdit.ok === true && eventEdit.revision === 1, "event edit failed");
const afterEventEdit = parse(eventsApi.snapshot_json());
const readOnlyEditEvents = parse(
  eventsApi.advance_events_json(
    JSON.stringify({ clip: "wave", from_s: 0, to_s: 0.6, base_revision: 1 }),
  ),
);
assert(
  readOnlyEditEvents.ok === true && readOnlyEditEvents.revision === 1,
  "playback after edit keeps revision 1",
);
assert(
  JSON.stringify(parse(eventsApi.snapshot_json())) ===
    JSON.stringify(afterEventEdit),
  "playback after edit leaves snapshot unchanged",
);
const eventUndo = parse(eventsApi.undo(1));
assert(
  eventUndo.ok === true && eventUndo.revision === 2,
  "playback did not add history; undo reverts the edit",
);
console.log(
  "PASS JS/WASM stale/invalid playback input and no revision/history changes",
);


// Motion diagnostics through the real generated JS/WASM module.
const motionApi = new Animator();
assert(
  parse(motionApi.load_json(orbitJson)).ok === true,
  "motion document load_json failed",
);
const motionBefore = parse(motionApi.snapshot_json());
const motionRequest = {
  clip: "wave",
  pose: null,
  skin: "orbit",
  sample_count: 9,
  contact_windows: [
    { node: "forearm.R", start_s: 0, end_s: 1, max_slide_units: 0 },
  ],
  joint_limits: [{ node: "forearm.R", min_rad: -0.01, max_rad: 0.01 }],
  base_revision: 0,
};
const motion = parse(
  motionApi.diagnose_motion_json(JSON.stringify(motionRequest)),
);
assert(
  motion.ok === true && motion.revision === 0 && motion.report.clip === "wave",
  "motion diagnostics envelope",
);
assert(
  motion.report.looping === true &&
    motion.report.duration_s === 2 &&
    motion.report.sample_count === 9 &&
    motion.report.sample_dt_s === 0.25 &&
    motion.report.samples_evaluated === 11,
  "motion diagnostics header fields",
);
assert(motion.report.nodes.length === 12, "motion diagnostics node count");
const headMotion = motion.report.nodes.find((node) => node.node === "head");
assert(
  headMotion &&
    headMotion.velocity_peak_units_per_s > 0 &&
    headMotion.velocity_peak_time_s >= 0 &&
    headMotion.velocity_bounds_units_per_s.min_x <=
      headMotion.velocity_bounds_units_per_s.max_x &&
    headMotion.velocity_bounds_units_per_s.min_y <=
      headMotion.velocity_bounds_units_per_s.max_y &&
    headMotion.acceleration_peak_units_per_s2 >= 0 &&
    headMotion.acceleration_bounds_units_per_s2.min_x <=
      headMotion.acceleration_bounds_units_per_s2.max_x &&
    headMotion.loop_gap !== null &&
    headMotion.loop_gap.world_rotation_rad >= 0,
  "motion node peaks, bounds and loop gap",
);
assert(
  motion.report.contacts.length === 1 &&
    motion.report.contacts[0].node === "forearm.R" &&
    motion.report.contacts[0].tolerance_units === 0 &&
    motion.report.contacts[0].exceeds_tolerance === true &&
    motion.report.contacts[0].max_slide_units > 0 &&
    typeof motion.report.contacts[0].anchor_units.x === "number",
  "motion contact slip diagnostic",
);
assert(
  motion.report.joint_limits.length === 1 &&
    motion.report.joint_limits[0].node === "forearm.R" &&
    motion.report.joint_limits[0].violated === true &&
    motion.report.joint_limits[0].max_deviation_rad > 0 &&
    motion.report.joint_limits[0].worst_angle_rad > 0.01,
  "motion joint limit violation diagnostic",
);
console.log(
  "PASS JS/WASM motion peaks/bounds/loop gaps, contact slip and joint violation",
);

const motionBudget = parse(
  motionApi.diagnose_motion_json(
    JSON.stringify({
      clip: "wave",
      pose: null,
      skin: "orbit",
      sample_count: 4095,
      contact_windows: [
        { node: "forearm.R", start_s: 0, end_s: 0.5, max_slide_units: null },
      ],
    }),
  ),
);
assert(
  motionBudget.ok === false &&
    motionBudget.revision === 0 &&
    motionBudget.error.code === "motion_error" &&
    motionBudget.error.kind === "sample_budget_exceeded" &&
    motionBudget.error.required_samples === 4097 &&
    motionBudget.error.max_samples === 4096,
  "motion invalid budget envelope",
);
const motionUnknown = parse(
  motionApi.diagnose_motion_json(
    JSON.stringify({
      clip: "missing",
      pose: null,
      skin: "orbit",
      sample_count: 3,
    }),
  ),
);
assert(
  motionUnknown.ok === false &&
    motionUnknown.error.code === "motion_error" &&
    motionUnknown.error.kind === "unknown_clip" &&
    motionUnknown.error.clip === "missing",
  "motion unknown clip envelope",
);
const motionStale = parse(
  motionApi.diagnose_motion_json(
    JSON.stringify({
      clip: "wave",
      pose: null,
      skin: "orbit",
      sample_count: 3,
      base_revision: 7,
    }),
  ),
);
assert(
  motionStale.ok === false &&
    motionStale.revision === 0 &&
    motionStale.error.code === "stale_revision" &&
    motionStale.error.expected === 7 &&
    motionStale.error.actual === 0,
  "motion stale revision envelope",
);
const motionBadRevision = parse(
  motionApi.diagnose_motion_json(
    JSON.stringify({
      clip: "wave",
      pose: null,
      skin: "orbit",
      sample_count: 3,
      base_revision: -1,
    }),
  ),
);
assert(
  motionBadRevision.ok === false &&
    motionBadRevision.error.code === "invalid_argument",
  "motion invalid base revision envelope",
);
const motionMalformed = parse(motionApi.diagnose_motion_json("not json"));
assert(
  motionMalformed.ok === false &&
    motionMalformed.error.code === "parse_error",
  "motion malformed request envelope",
);
assert(motionApi.revision() === 0, "motion calls keep revision 0");
assert(
  JSON.stringify(parse(motionApi.snapshot_json())) ===
    JSON.stringify(motionBefore),
  "motion calls leave snapshot unchanged",
);
const motionEdit = parse(
  motionApi.apply_command_json(
    JSON.stringify({
      base_revision: 0,
      command: {
        type: "set_keyframe",
        clip: "wave",
        node: "forearm.R",
        channel: "rotation",
        time_s: 0.75,
        value: 0.5,
        interpolation: { mode: "linear" },
      },
    }),
  ),
);
assert(motionEdit.ok === true && motionEdit.revision === 1, "motion edit failed");
const afterMotionEdit = parse(motionApi.snapshot_json());
const motionAfterEdit = parse(
  motionApi.diagnose_motion_json(
    JSON.stringify({
      clip: "wave",
      pose: null,
      skin: "orbit",
      sample_count: 3,
      base_revision: 1,
    }),
  ),
);
assert(
  motionAfterEdit.ok === true && motionAfterEdit.revision === 1,
  "motion after edit keeps revision 1",
);
assert(
  JSON.stringify(parse(motionApi.snapshot_json())) ===
    JSON.stringify(afterMotionEdit),
  "motion after edit leaves snapshot unchanged",
);
assert(
  parse(motionApi.undo(1)).revision === 2,
  "motion did not add history; undo reverts the edit",
);
console.log(
  "PASS JS/WASM motion invalid budget, structured errors, revision check and unchanged history",
);

const mixDocument = JSON.parse(rigJson);
mixDocument.constraints[0].enabled = false;
mixDocument.masks.push({
  id: "body_only",
  name: "Body Only",
  nodes: ["body"],
  slots: [],
  invert: false,
});
const idleClip = mixDocument.clips[0];
const otherClip = JSON.parse(JSON.stringify(idleClip));
otherClip.id = "other";
otherClip.name = "Other";
otherClip.mask = null;
otherClip.transform_tracks = [
  {
    node: "arm",
    translation: [],
    rotation: [
      { time_s: 0.0, value: 0.75, interpolation: { mode: "linear" } },
      { time_s: 1.0, value: 0.75, interpolation: { mode: "linear" } },
    ],
    scale: [],
  },
  {
    node: "body",
    translation: [
      { time_s: 0.0, value: { x: 0.1, y: 1.5 }, interpolation: { mode: "linear" } },
      { time_s: 1.0, value: { x: 0.1, y: 1.5 }, interpolation: { mode: "linear" } },
    ],
    rotation: [],
    scale: [],
  },
];
otherClip.attachment_tracks = [];
otherClip.draw_order_tracks = [];
otherClip.events = [];
const altClip = JSON.parse(JSON.stringify(otherClip));
altClip.id = "alt_clip";
altClip.name = "Alt Clip";
altClip.transform_tracks = [];
altClip.attachment_tracks = [
  {
    slot: "arm_slot",
    keys: [
      { time_s: 0.0, attachment: "arm_rect" },
      { time_s: 0.5, attachment: null },
    ],
  },
];
altClip.draw_order_tracks = [
  {
    slot: "arm_slot",
    keys: [
      { time_s: 0.0, draw_order: -1 },
      { time_s: 0.5, draw_order: 5 },
    ],
  },
];
mixDocument.clips.push(otherClip, altClip);
const mixApi = new Animator();
assert(
  parse(mixApi.load_json(JSON.stringify(mixDocument))).ok === true,
  "mix fixture load failed",
);
const mixNode = (sample, id) =>
  sample.nodes.find((node) => node.id === id).local;
const mixSlot = (sample, id) =>
  sample.slots.find((slot) => slot.id === id);
const mixBefore = parse(mixApi.snapshot_json());
const mixHalf = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [
        { clip: "idle", time_s: 0.4, weight: 0.5, mode: "override" },
      ],
      base_revision: 0,
    }),
  ),
);
assert(mixHalf.ok === true && mixHalf.revision === 0, "mix half envelope");
assert(mixHalf.sample.clip === null && mixHalf.sample.time_s === 0, "mix metadata");
assert(
  Math.abs(mixNode(mixHalf.sample, "arm").rotation_rad - 0.125) < 1e-12 &&
    Math.abs(mixNode(mixHalf.sample, "arm").scale.x - 1.02) < 1e-12 &&
    Math.abs(mixNode(mixHalf.sample, "body").translation.x - 0.01) < 1e-12 &&
    mixNode(mixHalf.sample, "body").translation.y === 1.5,
  "mix override midpoint and preserved channels",
);
const mixMasked = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: "aim",
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [
        {
          clip: "other",
          time_s: 0.0,
          weight: 0.5,
          mode: "additive",
          mask: "body_only",
        },
      ],
    }),
  ),
);
assert(
  mixMasked.ok === true &&
    Math.abs(mixNode(mixMasked.sample, "arm").rotation_rad - 0.5) < 1e-12 &&
    Math.abs(mixNode(mixMasked.sample, "body").translation.x - 0.05) < 1e-12,
  "mix additive delta and layer mask",
);
const mixTop = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [
        { clip: "idle", time_s: 0.6, weight: 1.0, mode: "override" },
        { clip: "alt_clip", time_s: 0.1, weight: 1.0, mode: "override" },
      ],
    }),
  ),
);
assert(
  mixSlot(mixTop.sample, "arm_slot").attachment_id === "arm_rect" &&
    mixSlot(mixTop.sample, "arm_slot").draw_order === -1,
  "mix topmost discrete policy",
);
const mixBottom = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "bottommost_active_layer",
      layers: [
        { clip: "idle", time_s: 0.6, weight: 1.0, mode: "override" },
        { clip: "alt_clip", time_s: 0.1, weight: 1.0, mode: "override" },
      ],
    }),
  ),
);
assert(
  mixSlot(mixBottom.sample, "arm_slot").attachment_id === "hand_circle" &&
    mixSlot(mixBottom.sample, "arm_slot").draw_order === 3,
  "mix bottommost discrete policy",
);
const mixInvalidWeight = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [
        { clip: "idle", time_s: 0.4, weight: 1.5, mode: "override" },
      ],
    }),
  ),
);
assert(
  mixInvalidWeight.ok === false &&
    mixInvalidWeight.revision === 0 &&
    mixInvalidWeight.error.code === "mix_error" &&
    mixInvalidWeight.error.kind === "invalid_weight" &&
    mixInvalidWeight.error.layer === 0,
  "mix invalid weight envelope",
);
const mixUnknownMask = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [
        {
          clip: "idle",
          time_s: 0.4,
          weight: 0.5,
          mode: "override",
          mask: "missing_mask",
        },
      ],
    }),
  ),
);
assert(
  mixUnknownMask.error.code === "mix_error" &&
    mixUnknownMask.error.kind === "unknown_mask" &&
    mixUnknownMask.error.mask === "missing_mask" &&
    mixUnknownMask.error.layer === 0,
  "mix unknown mask envelope",
);
const mixStale = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [],
      base_revision: 7,
    }),
  ),
);
assert(
  mixStale.ok === false &&
    mixStale.revision === 0 &&
    mixStale.error.code === "stale_revision" &&
    mixStale.error.expected === 7 &&
    mixStale.error.actual === 0,
  "mix stale revision envelope",
);
const mixBadRevision = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [],
      base_revision: -1,
    }),
  ),
);
assert(
  mixBadRevision.error.code === "invalid_argument",
  "mix invalid revision envelope",
);
assert(
  parse(mixApi.mix_json("not json")).error.code === "parse_error",
  "mix malformed request envelope",
);
assert(mixApi.revision() === 0, "mix calls keep revision 0");
assert(
  JSON.stringify(parse(mixApi.snapshot_json())) === JSON.stringify(mixBefore),
  "mix calls leave snapshot unchanged",
);
const mixEdit = parse(
  mixApi.apply_command_json(
    JSON.stringify({
      base_revision: 0,
      command: {
        type: "set_keyframe",
        clip: "idle",
        node: "arm",
        channel: "rotation",
        time_s: 0.4,
        value: 0.5,
        interpolation: { mode: "linear" },
      },
    }),
  ),
);
assert(mixEdit.ok === true && mixEdit.revision === 1, "mix fixture edit");
const mixAfterEdit = parse(mixApi.snapshot_json());
const mixAtRevisionOne = parse(
  mixApi.mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [
        { clip: "idle", time_s: 0.4, weight: 1.0, mode: "override" },
      ],
      base_revision: 1,
    }),
  ),
);
assert(
  mixAtRevisionOne.ok === true && mixAtRevisionOne.revision === 1,
  "mix after edit keeps revision 1",
);
assert(
  JSON.stringify(parse(mixApi.snapshot_json())) === JSON.stringify(mixAfterEdit),
  "mix after edit leaves snapshot unchanged",
);
assert(
  parse(mixApi.undo(1)).revision === 2,
  "mix did not add history; undo reverts the edit",
);
console.log(
  "PASS JS/WASM mix override/additive mask/discrete policies, invalid weight, revision and unchanged history",
);

const fadeBefore = parse(mixApi.snapshot_json());
const fade = (blend) =>
  parse(
    mixApi.crossfade_json(
      JSON.stringify({
        from_clip: "idle",
        from_time_s: 0.4,
        to_clip: "other",
        to_time_s: 0.4,
        blend,
        mask: null,
        pose: null,
        skin: "default",
        discrete_policy: "topmost_active_layer",
        base_revision: 2,
      }),
    ),
  );
const fadeStart = fade(0.0);
assert(
  fadeStart.ok === true &&
    fadeStart.revision === 2 &&
    Math.abs(mixNode(fadeStart.sample, "arm").rotation_rad - 0.25) < 1e-12 &&
    Math.abs(mixNode(fadeStart.sample, "body").translation.x - 0.02) < 1e-12,
  "crossfade from endpoint",
);
const fadeEnd = fade(1.0);
assert(
  Math.abs(mixNode(fadeEnd.sample, "arm").rotation_rad - 0.75) < 1e-12 &&
    Math.abs(mixNode(fadeEnd.sample, "body").translation.x - 0.1) < 1e-12,
  "crossfade to endpoint",
);
const fadeMid = fade(0.5);
assert(
  Math.abs(mixNode(fadeMid.sample, "arm").rotation_rad - 0.5) < 1e-12 &&
    Math.abs(mixNode(fadeMid.sample, "arm").scale.x - 1.02) < 1e-12 &&
    Math.abs(mixNode(fadeMid.sample, "body").translation.x - 0.06) < 1e-12,
  "crossfade midpoint",
);
const fadeInvalid = fade(1.5);
assert(
  fadeInvalid.ok === false &&
    fadeInvalid.revision === 2 &&
    fadeInvalid.error.code === "mix_error" &&
    fadeInvalid.error.kind === "invalid_blend",
  "crossfade invalid blend envelope",
);
const fadeStale = parse(
  mixApi.crossfade_json(
    JSON.stringify({
      from_clip: "idle",
      from_time_s: 0.4,
      to_clip: "other",
      to_time_s: 0.4,
      blend: 0.5,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      base_revision: 7,
    }),
  ),
);
assert(
  fadeStale.error.code === "stale_revision" &&
    fadeStale.error.expected === 7 &&
    fadeStale.error.actual === 2,
  "crossfade stale revision envelope",
);
assert(mixApi.revision() === 2, "crossfade calls keep revision 2");
assert(
  JSON.stringify(parse(mixApi.snapshot_json())) === JSON.stringify(fadeBefore),
  "crossfade calls leave snapshot unchanged",
);
assert(
  parse(mixApi.redo(2)).ok === true &&
    parse(mixApi.snapshot_json()).revision === 3,
  "crossfade did not alter history; redo still restores the edit",
);
console.log(
  "PASS JS/WASM crossfade endpoints/midpoint, invalid blend, revision and unchanged history",
);

// Retargeting preview: external JSON/RON source, current session as target.
const retargetTarget = JSON.parse(rigJson);
for (const constraint of retargetTarget.constraints) constraint.enabled = false;
{
  const body = retargetTarget.skeleton.nodes.find((node) => node.id === "body");
  body.rest.translation = { x: 0.25, y: 3.0 };
  body.rest.scale = { x: 2.0, y: 2.0 };
  body.local = JSON.parse(JSON.stringify(body.rest));
  const arm = retargetTarget.skeleton.nodes.find((node) => node.id === "arm");
  arm.rest.translation = { x: 1.5, y: 0.5 };
  arm.rest.rotation_rad = 0.5;
  arm.rest.scale = { x: 2.0, y: 4.0 };
  arm.local = JSON.parse(JSON.stringify(arm.rest));
}
const retargetSource = JSON.parse(rigJson);
for (const constraint of retargetSource.constraints) constraint.enabled = false;
{
  const clip = retargetSource.clips[0];
  const arm = clip.transform_tracks.find((track) => track.node === "arm");
  arm.rotation[0].time_s = 0.137;
  arm.rotation[1].time_s = 0.413;
  arm.rotation[2].time_s = 0.871;
  clip.events[0].time_s = 0.137;
  clip.events[1].time_s = 0.913;
}
const retargetApi = new Animator();
assert(
  parse(retargetApi.load_json(JSON.stringify(retargetTarget))).ok === true,
  "retarget target load failed",
);
const retargetBefore = parse(retargetApi.snapshot_json());
const retargetRequest = (source, format, targetClip, overrides = {}) =>
  JSON.stringify({
    source,
    source_format: format,
    source_clip: "idle",
    target_clip: targetClip,
    node_map: {
      root: "root",
      body: "body",
      arm: "arm",
      ik_target: "ik_target",
    },
    translation_scale: { x: 2.0, y: 0.5 },
    slot_map: { arm_slot: "arm_slot" },
    attachment_map: { arm_rect: "arm_rect", hand_circle: "hand_circle" },
    mask_map: {},
    ...overrides,
  });
const retargetPreview = parse(
  retargetApi.retarget_json(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
      base_revision: 0,
    }),
  ),
);
assert(
  retargetPreview.ok === true && retargetPreview.revision === 0,
  `retarget preview failed: ${JSON.stringify(retargetPreview)}`,
);
const retargetClip = retargetPreview.clip;
assert(
  retargetClip.id === "idle_tall" &&
    retargetClip.name === "Idle" &&
    retargetClip.duration_s === 1.0 &&
    retargetClip.looping === true &&
    retargetClip.mask === "upper" &&
    retargetClip.events[0].time_s === 0.137 &&
    retargetClip.events[1].time_s === 0.913,
  "retarget clip metadata and events",
);
const retargetBody = retargetClip.transform_tracks.find(
  (track) => track.node === "body",
);
assert(
  Math.abs(retargetBody.translation[0].value.x - 0.25) < 1e-12 &&
    Math.abs(retargetBody.translation[1].value.x - 0.35) < 1e-12 &&
    Math.abs(retargetBody.translation[0].value.y - 3.0) < 1e-12,
  "retarget body rest-relative deltas",
);
const retargetArm = retargetClip.transform_tracks.find(
  (track) => track.node === "arm",
);
assert(
  retargetArm.rotation.length === 4 &&
    retargetArm.rotation[0].time_s === 0.137 &&
    retargetArm.rotation[1].time_s === 0.413 &&
    retargetArm.rotation[2].time_s === 0.871 &&
    retargetArm.rotation[1].interpolation.mode === "linear" &&
    retargetArm.rotation[2].interpolation.mode === "cubic_bezier" &&
    Math.abs(retargetArm.rotation[0].value - 0.5) < 1e-12 &&
    Math.abs(retargetArm.rotation[1].value - 0.75) < 1e-12 &&
    Math.abs(retargetArm.rotation[2].value - 0.35) < 1e-12,
  "retarget fractional keys and rotation deltas",
);
assert(
  retargetClip.attachment_tracks[0].slot === "arm_slot" &&
    retargetClip.attachment_tracks[0].keys[0].attachment === "arm_rect" &&
    retargetClip.draw_order_tracks[0].slot === "arm_slot",
  "retarget discrete tracks",
);
assert(
  retargetApi.revision() === 0 &&
    JSON.stringify(parse(retargetApi.snapshot_json())) ===
      JSON.stringify(retargetBefore),
  "retarget preview leaves revision, snapshot and history unchanged",
);

const retargetStale = parse(
  retargetApi.retarget_json(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
      base_revision: 7,
    }),
  ),
);
assert(
  retargetStale.ok === false &&
    retargetStale.revision === 0 &&
    retargetStale.error.code === "stale_revision" &&
    retargetStale.error.expected === 7 &&
    retargetStale.error.actual === 0,
  "retarget stale revision envelope",
);
const retargetBadRevision = parse(
  retargetApi.retarget_json(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
      base_revision: -1,
    }),
  ),
);
assert(
  retargetBadRevision.error.code === "invalid_argument",
  "retarget invalid base revision",
);
const retargetBadMap = parse(
  retargetApi.retarget_json(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
      node_map: {
        root: "root",
        body: "body",
        arm: "ghost",
        ik_target: "ik_target",
      },
    }),
  ),
);
assert(
  retargetBadMap.error.code === "retarget_error" &&
    retargetBadMap.error.kind === "unknown_target_node" &&
    retargetBadMap.error.node === "ghost",
  "retarget bad node map envelope",
);
const retargetDuplicateMap = parse(
  retargetApi.retarget_json(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
      node_map: {
        root: "root",
        body: "body",
        arm: "arm",
        ik_target: "arm",
      },
    }),
  ),
);
assert(
  retargetDuplicateMap.error.kind === "duplicate_target_node" &&
    retargetDuplicateMap.error.source === "ik_target" &&
    retargetDuplicateMap.error.target === "arm",
  "retarget duplicate target map envelope",
);
const retargetUnmappedMap = parse(
  retargetApi.retarget_json(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
      node_map: { root: "root", body: "body", ik_target: "ik_target" },
    }),
  ),
);
assert(
  retargetUnmappedMap.error.kind === "unmapped_track_node" &&
    retargetUnmappedMap.error.node === "arm",
  "retarget unmapped track node envelope",
);
const retargetBadSlot = parse(
  retargetApi.retarget_json(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall", {
      slot_map: { ghost_slot: "arm_slot" },
    }),
  ),
);
assert(
  retargetBadSlot.error.kind === "unknown_source_slot" &&
    retargetBadSlot.error.slot === "ghost_slot",
  "retarget bad slot map envelope",
);
const retargetBadSource = parse(
  retargetApi.retarget_json(
    retargetRequest("not a document", "json", "idle_tall"),
  ),
);
assert(
  retargetBadSource.error.code === "retarget_error" &&
    retargetBadSource.error.kind === "invalid_source_document",
  "retarget invalid source envelope",
);
const retargetSourceConstraint = parse(
  retargetApi.retarget_json(retargetRequest(rigJson, "json", "idle_tall")),
);
assert(
  retargetSourceConstraint.error.code === "retarget_error" &&
    retargetSourceConstraint.error.kind === "unsupported_constraint" &&
    retargetSourceConstraint.error.document === "source" &&
    retargetSourceConstraint.error.constraint === "upper_ik",
  "retarget enabled source constraint envelope",
);
assert(
  retargetApi.revision() === 0 &&
    JSON.stringify(parse(retargetApi.snapshot_json())) ===
      JSON.stringify(retargetBefore),
  "retarget failures leave revision and snapshot unchanged",
);
const targetEnabledApi = new Animator();
assert(parse(targetEnabledApi.load_json(rigJson)).ok === true, "target enabled load");
const targetEnabledBefore = parse(targetEnabledApi.snapshot_json());
const retargetTargetConstraint = parse(
  targetEnabledApi.retarget_json(
    retargetRequest(JSON.stringify(retargetSource), "json", "idle_tall"),
  ),
);
assert(
  retargetTargetConstraint.error.kind === "unsupported_constraint" &&
    retargetTargetConstraint.error.document === "target" &&
    retargetTargetConstraint.error.constraint === "upper_ik",
  "retarget enabled target constraint envelope",
);
assert(
  JSON.stringify(parse(targetEnabledApi.snapshot_json())) ===
    JSON.stringify(targetEnabledBefore),
  "retarget target constraint failure leaves snapshot unchanged",
);

const sourceRon = rigRon
  .replace("enabled: true", "enabled: false")
  .replace("time_s: 0.4,", "time_s: 0.413,");
const retargetRon = parse(
  retargetApi.retarget_json(
    retargetRequest(sourceRon, "ron", "idle_ron", {
      translation_scale: { x: 1.0, y: 1.0 },
    }),
  ),
);
assert(
  retargetRon.ok === true &&
    retargetRon.clip.id === "idle_ron" &&
    retargetRon.clip.transform_tracks.find((track) => track.node === "arm")
      .rotation[1].time_s === 0.413,
  "retarget RON external source",
);
assert(
  retargetApi.revision() === 0 &&
    JSON.stringify(parse(retargetApi.snapshot_json())) ===
      JSON.stringify(retargetBefore),
  "retarget RON preview leaves snapshot unchanged",
);

const retargetDocument = JSON.parse(JSON.stringify(retargetBefore.document));
retargetDocument.clips.push(retargetClip);
const retargetInsert = parse(
  retargetApi.apply_command_json(
    JSON.stringify({
      base_revision: 0,
      command: { type: "replace_document", document: retargetDocument },
    }),
  ),
);
assert(
  retargetInsert.ok === true && retargetInsert.revision === 1,
  `retarget replace_document failed: ${JSON.stringify(retargetInsert)}`,
);
assert(
  parse(retargetApi.snapshot_json()).document.clips.length === 2,
  "retarget clip inserted",
);
const retargetSample = parse(
  retargetApi.sample_json(
    JSON.stringify({
      clip: "idle_tall",
      pose: null,
      skin: "default",
      time_s: 0.413,
    }),
  ),
);
assert(
  retargetSample.ok === true &&
    Math.abs(
      retargetSample.sample.nodes.find((node) => node.id === "arm").local
        .rotation_rad - 0.75,
    ) < 1e-12,
  "retargeted clip samples at fractional time",
);
const retargetExport = parse(retargetApi.export_ron());
assert(
  retargetExport.ok === true &&
    retargetExport.revision === 1 &&
    retargetExport.document.includes("idle_tall"),
  "retarget export contains inserted clip",
);
assert(
  parse(retargetApi.undo(1)).revision === 2 &&
    JSON.stringify(parse(retargetApi.snapshot_json()).document) ===
      JSON.stringify(retargetBefore.document),
  "retarget insert is one undoable edit",
);
console.log(
  "PASS JS/WASM retarget JSON/RON preview, distinct proportions, fractional keys, stale/bad maps/constraints, replace_document undo and export",
);

// Procedural clip previews: breathing and walk cycle over the Orbit document.
const procApi = new Animator();
assert(parse(procApi.load_json(orbitJson)).ok === true, "procedural load failed");
const procBefore = parse(procApi.snapshot_json());
const smooth = {
  control1: { x: 0.37, y: 0.0 },
  control2: { x: 0.63, y: 1.0 },
};
const breathingBase = {
  clip: "breathe_wasm",
  name: "Breathing",
  torso: "chest",
  duration_s: 2.0,
  torso_translation_units: { x: 0.0, y: 0.1 },
  torso_rotation_rad: 0.2,
  easing: smooth,
  base_revision: 0,
};
const walkBase = {
  clip: "walk_wasm",
  name: "Walk",
  bindings: {
    left_leg: "thigh.L",
    right_leg: "thigh.R",
    left_arm: "upper_arm.L",
    right_arm: "upper_arm.R",
    torso: "pelvis",
  },
  duration_s: 1.2,
  leg_swing_rad: 0.5,
  arm_swing_rad: 0.4,
  torso_bob_units: { x: 0.0, y: 0.08 },
  phases: {
    leg_phase_offset_cycles: 0.5,
    arm_phase_offset_cycles: 0.5,
    torso_phase_offset_cycles: 0.25,
  },
  easing: smooth,
  base_revision: 0,
};
const breathing = parse(
  procApi.generate_breathing_json(JSON.stringify(breathingBase)),
);
assert(
  breathing.ok === true && breathing.revision === 0 && breathing.clip.id === "breathe_wasm",
  `breathing preview failed: ${JSON.stringify(breathing)}`,
);
const chestTrack = breathing.clip.transform_tracks.find(
  (track) => track.node === "chest",
);
assert(
  chestTrack.translation.length === 3 &&
    chestTrack.translation[1].time_s === 1.0 &&
    Math.abs(chestTrack.rotation[1].value - 0.2) < 1e-12,
  "breathing clip keys",
);
const walk = parse(procApi.generate_walk_cycle_json(JSON.stringify(walkBase)));
assert(
  walk.ok === true &&
    walk.revision === 0 &&
    walk.clip.id === "walk_wasm" &&
    walk.clip.name === "Walk" &&
    walk.clip.looping === true,
  `walk preview failed: ${JSON.stringify(walk)}`,
);
for (const node of ["thigh.L", "thigh.R", "upper_arm.L", "upper_arm.R"]) {
  const track = walk.clip.transform_tracks.find((candidate) => candidate.node === node);
  assert(track.rotation.length > 0, `walk clip missing rotation for ${node}`);
}
assert(
  walk.clip.transform_tracks.find((track) => track.node === "pelvis")
    .translation.length > 0,
  "walk clip missing torso bob",
);
assert(
  procApi.revision() === 0 &&
    JSON.stringify(parse(procApi.snapshot_json())) === JSON.stringify(procBefore),
  "procedural previews mutate the document",
);
console.log(
  "PASS JS/WASM procedural breathing and walk previews, typed clips, read-only history",
);

const procCollision = parse(
  procApi.generate_breathing_json(
    JSON.stringify({ ...breathingBase, clip: "wave" }),
  ),
);
assert(
  procCollision.error.code === "procedural_error" &&
    procCollision.error.kind === "duplicate_clip" &&
    procCollision.error.clip === "wave",
  "procedural collision envelope",
);
const procWalkCollision = parse(
  procApi.generate_walk_cycle_json(
    JSON.stringify({ ...walkBase, clip: "wave" }),
  ),
);
assert(
  procWalkCollision.error.code === "procedural_error" &&
    procWalkCollision.error.kind === "duplicate_clip",
  "walk collision envelope",
);
const procUnknown = parse(
  procApi.generate_walk_cycle_json(
    JSON.stringify({
      ...walkBase,
      clip: "walk_unknown",
      bindings: { ...walkBase.bindings, left_arm: "ghost" },
    }),
  ),
);
assert(
  procUnknown.error.code === "procedural_error" &&
    procUnknown.error.kind === "unknown_binding_node" &&
    procUnknown.error.role === "left_arm" &&
    procUnknown.error.node === "ghost",
  "procedural unknown binding envelope",
);
const procDuplicate = parse(
  procApi.generate_walk_cycle_json(
    JSON.stringify({
      ...walkBase,
      clip: "walk_duplicate",
      bindings: { ...walkBase.bindings, right_leg: "thigh.L" },
    }),
  ),
);
assert(
  procDuplicate.error.code === "procedural_error" &&
    procDuplicate.error.kind === "duplicate_binding" &&
    procDuplicate.error.first === "left_leg" &&
    procDuplicate.error.second === "right_leg" &&
    procDuplicate.error.node === "thigh.L",
  "procedural duplicate binding envelope",
);
const procStale = parse(
  procApi.generate_breathing_json(
    JSON.stringify({ ...breathingBase, clip: "breathe_stale", base_revision: 7 }),
  ),
);
assert(
  procStale.error.code === "stale_revision" &&
    procStale.error.expected === 7 &&
    procStale.error.actual === 0 &&
    procStale.revision === 0,
  "procedural stale revision envelope",
);
const procBadRevision = parse(
  procApi.generate_walk_cycle_json(
    JSON.stringify({ ...walkBase, clip: "walk_bad_rev", base_revision: -1 }),
  ),
);
assert(procBadRevision.error.code === "invalid_argument", "procedural bad revision");
assert(
  parse(procApi.generate_breathing_json("not json")).error.code === "parse_error",
  "procedural malformed request",
);
assert(
  procApi.revision() === 0 &&
    JSON.stringify(parse(procApi.snapshot_json())) === JSON.stringify(procBefore),
  "procedural failures mutate the document",
);

const procDoc = JSON.parse(JSON.stringify(procBefore.document));
procDoc.clips.push(walk.clip);
const procInsert = parse(
  procApi.apply_command_json(
    JSON.stringify({
      base_revision: 0,
      command: { type: "replace_document", document: procDoc },
    }),
  ),
);
assert(
  procInsert.ok === true && procInsert.revision === 1,
  `procedural insert failed: ${JSON.stringify(procInsert)}`,
);
const procSample = parse(
  procApi.sample_json(
    JSON.stringify({
      clip: "walk_wasm",
      pose: null,
      skin: "orbit",
      time_s: 0.3,
    }),
  ),
);
assert(procSample.ok === true, "procedural inserted clip sample failed");
const procExport = parse(procApi.export_ron());
assert(
  procExport.ok === true && procExport.document.includes("walk_wasm"),
  "procedural export missing inserted clip",
);
assert(
  parse(procApi.undo(1)).revision === 2 &&
    JSON.stringify(parse(procApi.snapshot_json()).document) ===
      JSON.stringify(procBefore.document),
  "procedural insert is one undoable edit",
);
console.log(
  "PASS JS/WASM procedural collision, invalid bindings, stale guard, insert/sample/export/undo",
);

// Mesh sample contract: `mesh_json` returns document-space rig-unit positions
// (Y-up) already resolved by the runtime skin helper, region-relative 0..=1 UVs
// and flattened indices, while the ordinary sample wire keeps the mesh
// attachment untouched.
const meshDocument = {
  schema_version: 2,
  name: "mesh_contract",
  units: { pixels_per_unit: 1.0 },
  skeleton: {
    nodes: [
      {
        id: "root",
        name: "Root",
        parent: null,
        rest: {
          translation: { x: 5.0, y: 7.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        local: {
          translation: { x: 5.0, y: 7.0 },
          rotation_rad: 0.0,
          scale: { x: 1.0, y: 1.0 },
        },
        length: null,
      },
    ],
  },
  slots: [
    {
      id: "body",
      name: "Body",
      bone: "root",
      layer: "base",
      default_attachment: "hero_mesh",
      draw_order: 0,
    },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "body",
          attachments: [
            {
              id: "hero_mesh",
              name: "Hero Mesh",
              pivot: { offset: { x: 0.0, y: 0.0 }, rotation_rad: 0.0 },
              kind: {
                kind: "mesh",
                asset: "hero",
                region: [10, 20, 30, 40],
                vertices: [
                  { x: 0.0, y: 0.0 },
                  { x: 2.0, y: 0.0 },
                  { x: 0.0, y: 2.0 },
                ],
                uvs: [
                  { x: 0.0, y: 0.0 },
                  { x: 1.0, y: 0.0 },
                  { x: 0.0, y: 1.0 },
                ],
                triangles: [[0, 1, 2]],
                bone_influences: [],
              },
            },
          ],
        },
      ],
    },
  ],
  default_skin: "default",
  layers: [
    { id: "base", name: "Base", visible: true, locked: false, mask: null },
  ],
};
const meshRequest = JSON.stringify({
  clip: null,
  pose: null,
  skin: "default",
  time_s: 0,
});
const meshApi = new Animator();
assert(
  parse(meshApi.load_json(JSON.stringify(meshDocument))).ok === true,
  "mesh document load failed",
);
const meshEnvelope = parse(meshApi.mesh_json(meshRequest));
assert(
  meshEnvelope.ok === true && meshEnvelope.revision === 0,
  "mesh_json failed",
);
assert(meshEnvelope.meshes.length === 1, "mesh_json must return one mesh");
const mesh = meshEnvelope.meshes[0];
assert(mesh.slot === "body", "mesh slot");
assert(mesh.attachment === "hero_mesh", "mesh attachment");
assert(mesh.layer === "base" && mesh.draw_order === 0, "mesh layer and draw order");
assert(mesh.asset === "hero", "mesh asset");
assert(mesh.region.join(",") === "10,20,30,40", "mesh region");
assert(mesh.position_space === "document", "mesh position space");
assert(mesh.uv_space === "region", "mesh uv space");
assert(mesh.indices.join(",") === "0,1,2", "mesh indices");
// Known Rust values for this fixture.
const knownMeshPositions = [
  [5, 7],
  [7, 7],
  [5, 9],
];
mesh.positions.forEach((point, index) => {
  assert(
    Math.abs(point.x - knownMeshPositions[index][0]) < 1e-9 &&
      Math.abs(point.y - knownMeshPositions[index][1]) < 1e-9,
    `mesh position ${index} is ${point.x},${point.y}`,
  );
});
assert(
  mesh.uvs.length === 3 &&
    mesh.uvs[0].x === 0 &&
    mesh.uvs[0].y === 0 &&
    mesh.uvs[1].x === 1 &&
    mesh.uvs[1].y === 0 &&
    mesh.uvs[2].x === 0 &&
    mesh.uvs[2].y === 1,
  "mesh uvs are not region-relative 0..=1",
);

// The same positions follow independently from the sample's rigid world.
const meshSample = parse(meshApi.sample_json(meshRequest));
assert(meshSample.ok === true, "mesh sample failed");
const meshDrawable = meshSample.sample.drawables.find(
  (drawable) => drawable.slot === "body",
);
assert(meshDrawable.kind.kind === "mesh", "sample wire must keep the mesh kind");
const meshWorld = meshDrawable.attachment_world;
meshDrawable.kind.vertices.forEach((vertex, index) => {
  const x = meshWorld.m11 * vertex.x + meshWorld.m12 * vertex.y + meshWorld.tx;
  const y = meshWorld.m21 * vertex.x + meshWorld.m22 * vertex.y + meshWorld.ty;
  assert(
    Math.abs(x - mesh.positions[index].x) < 1e-9 &&
      Math.abs(y - mesh.positions[index].y) < 1e-9,
    `mesh position ${index} disagrees with attachment_world`,
  );
});

// Weighted meshes reuse the runtime skin helper: one bone at weight 1 whose
// local translation moves from 5 to 8 displaces every point by (3, 0).
const weightedMeshDocument = JSON.parse(JSON.stringify(meshDocument));
weightedMeshDocument.skeleton.nodes[0].local.translation.x = 8;
weightedMeshDocument.skins[0].slots[0].attachments[0].kind.bone_influences = [
  { bone: "root", weights: [1, 1, 1] },
];
const weightedMeshApi = new Animator();
assert(
  parse(weightedMeshApi.load_json(JSON.stringify(weightedMeshDocument))).ok ===
    true,
  "weighted mesh document load failed",
);
const weightedMesh = parse(weightedMeshApi.mesh_json(meshRequest));
assert(weightedMesh.ok === true, "weighted mesh_json failed");
const knownWeightedPositions = [
  [8, 7],
  [10, 7],
  [8, 9],
];
weightedMesh.meshes[0].positions.forEach((point, index) => {
  assert(
    Math.abs(point.x - knownWeightedPositions[index][0]) < 1e-9 &&
      Math.abs(point.y - knownWeightedPositions[index][1]) < 1e-9,
    `weighted mesh position ${index} is ${point.x},${point.y}`,
  );
});
assert(meshApi.revision() === 0, "mesh_json must not change the revision");
console.log(
  "PASS WASM mesh contract positions, indices, region-relative UVs and weighted skinning",
);

// Angle modifiers and mixed poses must publish the geometry of the pose they
// report. Both endpoints evaluate their own sample and hand it to the
// production mesh helper, so a quarter turn about the root at (5, 7) maps
// (7, 7) to (5, 9) and (5, 9) to (3, 7) instead of leaving the start pose.
const turnedMeshDocument = JSON.parse(JSON.stringify(meshDocument));
turnedMeshDocument.clips = [
  {
    id: "turn",
    name: "Turn",
    duration_s: 1.0,
    looping: false,
    mask: null,
    transform_tracks: [
      {
        node: "root",
        translation: [],
        scale: [],
        rotation: [
          { time_s: 0.0, value: 0.0, interpolation: { mode: "linear" } },
          {
            time_s: 1.0,
            value: Math.PI / 2,
            interpolation: { mode: "linear" },
          },
        ],
      },
    ],
    attachment_tracks: [],
    draw_order_tracks: [],
    events: [],
  },
];
const turnApi = new Animator();
assert(
  parse(turnApi.load_json(JSON.stringify(turnedMeshDocument))).ok === true,
  "turning mesh document load failed",
);
const basePoints = [
  [5, 7],
  [7, 7],
  [5, 9],
];
const turnedPoints = [
  [5, 7],
  [5, 9],
  [3, 7],
];
function meshPoints(envelope, label) {
  assert(envelope.ok === true, `${label} failed: ${JSON.stringify(envelope)}`);
  assert(envelope.meshes.length === 1, `${label} must return one mesh`);
  return envelope.meshes[0].positions.map((point) => [point.x, point.y]);
}
function assertPoints(actual, expected, label) {
  assert(actual.length === expected.length, `${label} vertex count`);
  actual.forEach((point, index) => {
    assert(
      Math.abs(point[0] - expected[index][0]) < 1e-9 &&
        Math.abs(point[1] - expected[index][1]) < 1e-9,
      `${label} position ${index} is ${point[0]},${point[1]}`,
    );
  });
}
const turnSample = { clip: "turn", pose: null, skin: "default", time_s: 0.0 };
const turnRequest = (time_s) =>
  JSON.stringify({ ...turnSample, time_s });
assertPoints(
  meshPoints(parse(turnApi.mesh_json(turnRequest(0))), "mesh_json t0"),
  basePoints,
  "mesh_json t0",
);

// Angle modifier: the mesh request and the sample request share one object.
const anglePreset = {
  version: 1,
  clip: "turn",
  joints: [{ node: "root", weight: 1.0, min_deg: 0.0, max_deg: 90.0 }],
};
const angleRequest = JSON.stringify({
  sample: turnSample,
  preset: anglePreset,
  angle_deg: 90.0,
});
const angleMesh = parse(turnApi.mesh_angle_json(angleRequest));
assertPoints(meshPoints(angleMesh, "mesh_angle_json"), turnedPoints, "mesh_angle_json");
const angleSample = parse(turnApi.sample_angle_json(angleRequest));
const angleWorld = angleSample.sample.drawables.find(
  (drawable) => drawable.slot === "body",
).attachment_world;
angleMesh.meshes[0].positions.forEach((point, index) => {
  const vertex = turnedMeshDocument.skins[0].slots[0].attachments[0].kind
    .vertices[index];
  const x =
    angleWorld.m11 * vertex.x + angleWorld.m12 * vertex.y + angleWorld.tx;
  const y =
    angleWorld.m21 * vertex.x + angleWorld.m22 * vertex.y + angleWorld.ty;
  assert(
    Math.abs(x - point.x) < 1e-9 && Math.abs(y - point.y) < 1e-9,
    `mesh_angle_json position ${index} disagrees with the angle sample`,
  );
});

// Mix: one full-weight override layer at t=1 is the clip end pose.
const mixMesh = parse(
  turnApi.mesh_mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [{ clip: "turn", time_s: 1.0, weight: 1.0, mode: "override" }],
    }),
  ),
);
assertPoints(meshPoints(mixMesh, "mesh_mix_json"), turnedPoints, "mesh_mix_json");

// Crossfade: blend 0.5 of the clip ends is the ordinary t=0.5 pose.
const crossfadeMesh = parse(
  turnApi.mesh_crossfade_json(
    JSON.stringify({
      from_clip: "turn",
      from_time_s: 0.0,
      to_clip: "turn",
      to_time_s: 1.0,
      blend: 0.5,
      mask: null,
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
    }),
  ),
);
assertPoints(
  meshPoints(crossfadeMesh, "mesh_crossfade_json"),
  meshPoints(parse(turnApi.mesh_json(turnRequest(0.5))), "mesh_json t0.5"),
  "mesh_crossfade_json",
);
assert(turnApi.revision() === 0, "mesh pose envelopes must not change the revision");
console.log(
  "PASS WASM angle modifier and mixed pose mesh envelopes follow the evaluated pose",
);

// Sparse mesh deformation must survive mix and crossfade: the composed sample
// has `clip: null`, so the blended attachment-local offsets have to come from
// the contributing layers and reach skinning exactly once.
const deformVertices = meshDocument.skins[0].slots[0].attachments[0].kind.vertices;
const deformGeometry = {
  vertices: deformVertices,
  triangles: [[0, 1, 2]],
};
const deformClip = (id, offsets) => ({
  id,
  name: id,
  duration_s: 1.0,
  looping: false,
  mask: null,
  transform_tracks: [],
  attachment_tracks: [],
  draw_order_tracks: [],
  events: [],
  mesh_deform_tracks:
    offsets === null
      ? []
      : [
          {
            attachment: "hero_mesh",
            geometry: deformGeometry,
            keys: [
              {
                time_s: 0.0,
                offsets: offsets.map((offset, vertex) => ({
                  vertex,
                  offset,
                })),
                interpolation: { mode: "linear" },
              },
            ],
          },
        ],
});
const deformDocument = JSON.parse(JSON.stringify(meshDocument));
deformDocument.clips = [
  deformClip("a", [{ x: 2.0, y: 0.0 }]),
  deformClip("b", [{ x: 6.0, y: 1.0 }]),
  deformClip("c", null),
];
deformDocument.masks = [
  {
    id: "excluding_body",
    name: "Excluding body",
    nodes: [],
    slots: ["body"],
    invert: true,
  },
];
const deformApi = new Animator();
assert(
  parse(deformApi.load_json(JSON.stringify(deformDocument))).ok === true,
  "deformation document load failed",
);
const deformBase = [
  [5, 7],
  [7, 7],
  [5, 9],
];
// Single-clip reference: only v0 moves by the authored sparse offset.
const clippedA = parse(
  deformApi.mesh_json(
    JSON.stringify({ clip: "a", pose: null, skin: "default", time_s: 0 }),
  ),
);
assertPoints(meshPoints(clippedA, "mesh_json deform a"), [
  [7, 7],
  [7, 7],
  [5, 9],
], "mesh_json deform a");
// One full-weight override layer must reproduce that same single clip.
const mixedA = parse(
  deformApi.mesh_mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [{ clip: "a", time_s: 0.0, weight: 1.0, mode: "override" }],
    }),
  ),
);
assertPoints(meshPoints(mixedA, "mesh_mix_json deform a"), [
  [7, 7],
  [7, 7],
  [5, 9],
], "mesh_mix_json deform a");
const crossfadeDeform = (from_clip, to_clip, blend, mask = null) =>
  parse(
    deformApi.mesh_crossfade_json(
      JSON.stringify({
        from_clip,
        from_time_s: 0.0,
        to_clip,
        to_time_s: 0.0,
        blend,
        mask,
        pose: null,
        skin: "default",
        discrete_policy: "topmost_active_layer",
      }),
    ),
  );
assertPoints(meshPoints(crossfadeDeform("a", "b", 0.0), "crossfade a endpoint"), [
  [7, 7],
  [7, 7],
  [5, 9],
], "crossfade a endpoint");
assertPoints(meshPoints(crossfadeDeform("a", "b", 1.0), "crossfade b endpoint"), [
  [11, 8],
  [7, 7],
  [5, 9],
], "crossfade b endpoint");
assertPoints(meshPoints(crossfadeDeform("a", "b", 0.5), "crossfade midpoint"), [
  [9, 7.5],
  [7, 7],
  [5, 9],
], "crossfade midpoint");
// A missing track in one clip only fades the other's offsets.
assertPoints(meshPoints(crossfadeDeform("a", "c", 0.5), "crossfade missing track"), [
  [6, 7],
  [7, 7],
  [5, 9],
], "crossfade missing track");
assertPoints(meshPoints(crossfadeDeform("a", "c", 1.0), "crossfade untracked endpoint"), deformBase, "crossfade untracked endpoint");
// A mask that excludes the slot removes both layers' deformation.
assertPoints(
  meshPoints(crossfadeDeform("a", "b", 0.5, "excluding_body"), "crossfade masked"),
  deformBase,
  "crossfade masked",
);
const maskedMix = parse(
  deformApi.mesh_mix_json(
    JSON.stringify({
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
      layers: [
        { clip: "a", time_s: 0.0, weight: 1.0, mode: "override" },
        {
          clip: "b",
          time_s: 0.0,
          weight: 1.0,
          mode: "override",
          mask: "excluding_body",
        },
      ],
    }),
  ),
);
assertPoints(meshPoints(maskedMix, "mesh_mix_json masked layer"), [
  [7, 7],
  [7, 7],
  [5, 9],
], "mesh_mix_json masked layer");
// Weighted geometry: bind T(5,7) -> local T(8,7) skins by (3, 0), so the
// midpoint offset (4, 0.5) lands at (8 + 4, 7 + 0.5) for v0.
const weightedDeformDocument = JSON.parse(JSON.stringify(deformDocument));
weightedDeformDocument.skeleton.nodes[0].local.translation.x = 8;
weightedDeformDocument.skins[0].slots[0].attachments[0].kind.bone_influences = [
  { bone: "root", weights: [1, 1, 1] },
];
const weightedDeformApi = new Animator();
assert(
  parse(weightedDeformApi.load_json(JSON.stringify(weightedDeformDocument))).ok ===
    true,
  "weighted deformation document load failed",
);
const weightedCrossfade = parse(
  weightedDeformApi.mesh_crossfade_json(
    JSON.stringify({
      from_clip: "a",
      from_time_s: 0.0,
      to_clip: "b",
      to_time_s: 0.0,
      blend: 0.5,
      mask: null,
      pose: null,
      skin: "default",
      discrete_policy: "topmost_active_layer",
    }),
  ),
);
assertPoints(
  meshPoints(weightedCrossfade, "weighted crossfade midpoint"),
  [
    [12, 7.5],
    [10, 7],
    [8, 9],
  ],
  "weighted crossfade midpoint",
);
assert(
  deformApi.revision() === 0 && weightedDeformApi.revision() === 0,
  "mesh deformation envelopes must not change the revision",
);
console.log(
  "PASS WASM mix and crossfade mesh deformation matches single-clip skinning",
);

console.log("PASS all browser WASM acceptance checks");
