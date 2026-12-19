// Parametric 2D motion and expressive pose presets.
//
// This module is the reusable layer between a rig and the animation commands a
// client already has:
//
//   const rig = resolveRigRoles(document);          // semantic roles, measured lengths
//   const clip = buildMotion(document, {            // editable keyframes as commands
//     template: "jump_in_place",
//     controls: { timing: { tempo: 1.2 }, amplitude: 1.15, style: "snappy" },
//   });
//   await applyMotion(server, revision, { template: "jump_in_place", controls });
//
//   const pose = buildPose(document, { preset: "anticipation", amplitude: 1.4 });
//   await server.call("animator_patch", { base_revision, operations: pose.ops });
//
// Nothing here invents a new tool, a new document field or a new command: the
// output is one `animator_patch` operation list (clip creation and expressive
// poses) and one `animator_apply` command list (`set_keyframe`), which means the
// result is an ordinary revision, one undo step, and every bone, track, key and
// time-range lock the store enforces applies unchanged. It holds no clip
// catalogue: a template is a phase table of normalized pose presets, so a rig
// with different proportions, a different bone naming scheme or an extra spine
// joint still receives keys at the same phrasing.
//
// Conventions the module relies on, all resolved from the document rather than
// assumed:
//   - a bone points along its own local +X axis, so a child's `rest.translation`
//     is the parent's segment length;
//   - a keyed `rotation` replaces the node's local rotation, so every authored
//     angle is `rest.rotation_rad + delta`;
//   - a keyed `translation` replaces the node's local translation in the parent
//     frame, so a world-space pelvis offset is rotated by the parent's rest
//     world rotation before it is keyed.

/** Contract version of the presets and templates below. */
export const PARAMETRIC_MOTION_FORMAT = 1;

/** Closed list of clip kinds a template may declare. */
export const MOTION_KINDS = Object.freeze(["jump", "action", "gesture"]);

/** Closed list of style presets. */
export const MOTION_STYLES = Object.freeze(["soft", "snappy", "heavy"]);

/** Anatomical roles the resolver looks for, in chain order. */
export const MOTION_ROLES = Object.freeze([
  "root",
  "pelvis",
  "chest",
  "head",
  "upper_arm",
  "forearm",
  "hand",
  "thigh",
  "shin",
  "foot",
]);

const HALF_PI = Math.PI / 2;

/** Side suffixes a rig may use, longest first so `.R` wins over `R`. */
const SIDES = Object.freeze([
  ["left", "l"],
  [".l", "l"],
  ["_l", "l"],
  ["-l", "l"],
  ["_left", "l"],
  ["right", "r"],
  [".r", "r"],
  ["_r", "r"],
  ["-r", "r"],
  ["_right", "r"],
]);

/** Name fragments per role, matched against the lower-case id with separators removed. */
const ROLE_WORDS = Object.freeze({
  pelvis: ["pelvis", "hips", "hip", "rootbone", "body"],
  chest: ["chest", "spine", "torso", "trunk", "upperbody"],
  head: ["head", "skull"],
  upper_arm: ["upperarm", "shoulder", "armupper", "arm"],
  forearm: ["forearm", "lowerarm", "armlower", "elbow"],
  hand: ["hand", "wrist", "palm"],
  thigh: ["thigh", "upperleg", "legupper", "leg"],
  shin: ["shin", "calf", "lowerleg", "leglower", "knee"],
  foot: ["foot", "ankle", "toe"],
});

const normalizeId = (id) => String(id).toLowerCase().replace(/[^a-z0-9]/g, "");

/** Split one node id into a role word and a side, e.g. `hand_r` -> [`hand`, `r`]. */
function splitRole(id) {
  const lower = String(id).toLowerCase();
  let side = null;
  let stem = lower;
  for (const [suffix, mapped] of SIDES) {
    if (lower.endsWith(suffix) && lower.length > suffix.length) {
      side = mapped;
      stem = lower.slice(0, lower.length - suffix.length);
      break;
    }
  }
  return { stem: normalizeId(stem), key: normalizeId(lower), side };
}

/** Split one annotated role token into a role and an optional side. */
const ROLE_TOKEN = /^(hand|foot|upper_arm|forearm|thigh|shin|pelvis|chest|head|root)(?:[_-](left|right|\.[lr]|[lr]))?$/;
function parseRoleToken(token) {
  const match = ROLE_TOKEN.exec(String(token).toLowerCase());
  if (!match) return undefined;
  const tail = match[2];
  if (!tail) return { role: match[1], side: undefined };
  const side = tail.startsWith("l") ? "l" : "r";
  return { role: match[1], side };
}

const readNodes = (document) => document?.skeleton?.nodes ?? [];

const restOf = (node) => node?.rest ?? { translation: { x: 0, y: 0 }, rotation_rad: 0, scale: { x: 1, y: 1 } };

/** Accumulated rotation of a node's rest pose in document space. */
function restWorldRotation(nodes, id) {
  let rotation = 0;
  let current = nodes.find((entry) => entry.id === id);
  const guard = new Set();
  while (current && !guard.has(current.id)) {
    guard.add(current.id);
    rotation += restOf(current).rotation_rad ?? 0;
    current = current.parent ? nodes.find((entry) => entry.id === current.parent) : undefined;
  }
  return rotation;
}

/** Segment length of a bone: its own `length`, else its first child's rest offset. */
function segmentLength(nodes, id) {
  const node = nodes.find((entry) => entry.id === id);
  if (!node) return 0;
  if (typeof node.length === "number" && Number.isFinite(node.length) && node.length > 0) return node.length;
  const child = nodes.find((entry) => entry.parent === id);
  if (!child) return 0;
  const offset = restOf(child).translation;
  return Math.hypot(offset.x ?? 0, offset.y ?? 0);
}

/** Rest-pose translations of every ancestor, summed into place. */
function restWorldTranslation(nodes, id) {
  const parts = [];
  let current = nodes.find((entry) => entry.id === id);
  const guard = new Set();
  while (current && !guard.has(current.id)) {
    guard.add(current.id);
    parts.unshift(restOf(current).translation ?? { x: 0, y: 0 });
    current = current.parent ? nodes.find((entry) => entry.id === current.parent) : undefined;
  }
  // Approximate placement only: enough to report a body height for the caller.
  return parts.reduce((total, offset) => ({ x: total.x + (offset.x ?? 0), y: total.y + (offset.y ?? 0) }), {
    x: 0,
    y: 0,
  });
}

/**
 * Annotations stored on one node, as `{roles, tags}`.
 *
 * The document stores a node reference inside `target` as `"node"`: the
 * committed reference rig writes `{ target: { kind: "node", node: "chest" } }`
 * and `animator_patch` `set_annotation` produces the same shape. A caller that
 * hands in a composed in-memory document may still use `target.id`, so both
 * spellings resolve and neither is guessed at.
 */
function annotationOf(document, id) {
  for (const entry of document?.annotations ?? []) {
    const target = entry.target ?? entry;
    if ((target.kind ?? entry.kind) !== "node") continue;
    if ((target.node ?? target.id ?? entry.node ?? entry.id) !== id) continue;
    return entry;
  }
  return undefined;
}

/**
 * Resolve the semantic roles, segment lengths and proportions of one rig.
 *
 * Order of authority: an explicit `annotations` role on the node (a rig that
 * states its own roles), then the node id grammar (`hand_l`, `foot.R`,
 * `upper_arm_l`), then the chain a role implies (a `forearm` whose parent is the
 * upper arm). A role the rig does not carry is reported in `missing` instead of
 * being guessed, and every consumer below degrades to the roles that exist.
 */
export function resolveRigRoles(document) {
  const nodes = readNodes(document);
  if (!nodes.length) {
    return { ok: false, error: { code: "invalid_document", message: "the document has no skeleton nodes" } };
  }

  const roles = {};
  const warnings = [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const root = nodes.find((node) => !node.parent) ?? nodes[0];
  roles.root = root.id;

  // 1. Annotated roles win. A role token may carry its own side (`hand_l`),
  // which is stronger evidence than the node id's suffix.
  for (const node of nodes) {
    const annotation = annotationOf(document, node.id);
    for (const token of annotation?.roles ?? []) {
      const parsed = parseRoleToken(token);
      if (!parsed) continue;
      const { role } = parsed;
      const side = parsed.side ?? splitRole(node.id).side;
      if (["hand", "foot", "thigh", "shin", "upper_arm", "forearm"].includes(role) && side) {
        if (!roles[`${role}_${side}`]) roles[`${role}_${side}`] = node.id;
      } else if (!roles[role]) {
        roles[role] = node.id;
      }
    }
  }

  // 2. Name grammar fills whatever the annotations left open.
  for (const node of nodes) {
    const { stem, key, side } = splitRole(node.id);
    for (const [role, words] of Object.entries(ROLE_WORDS)) {
      const matches = words.some((word) => stem === word || key === word) || (stem.length > 3 && words.some((word) => word.length > 3 && stem.includes(word)));
      if (!matches) continue;
      if (["upper_arm", "forearm", "hand", "thigh", "shin", "foot"].includes(role) && side) {
        if (!roles[`${role}_${side}`]) roles[`${role}_${side}`] = node.id;
      } else if (!roles[role]) {
        roles[role] = node.id;
      }
    }
  }

  // 3. A chain fills a missing lower segment from the role above it.
  const legSide = (side) => {
    for (const role of ["thigh", "shin", "foot"]) {
      if (roles[`${role}_${side}`]) continue;
      const parentRole = role === "thigh" ? "pelvis" : role === "shin" ? `thigh_${side}` : `shin_${side}`;
      const parentId = roles[parentRole];
      const parent = parentId ? byId.get(parentId) : undefined;
      if (!parent) continue;
      const child = nodes.find((node) => node.parent === parent.id && splitRole(node.id).side === side);
      if (child) roles[`${role}_${side}`] = child.id;
    }
  };
  for (const side of ["l", "r"]) {
    const armSide = (sideName) => {
      for (const role of ["upper_arm", "forearm", "hand"]) {
        if (roles[`${role}_${sideName}`]) continue;
        const parentRole = role === "upper_arm" ? "chest" : role === "forearm" ? `upper_arm_${sideName}` : `forearm_${sideName}`;
        const parentId = roles[parentRole];
        const parent = parentId ? byId.get(parentId) : undefined;
        if (!parent) continue;
        const child = nodes.find((node) => node.parent === parent.id && splitRole(node.id).side === sideName);
        if (child) roles[`${role}_${sideName}`] = child.id;
      }
    };
    legSide(side);
    armSide(side);
  }

  // An unsided role belongs to the side whose chain runs through it.
  for (const role of ["upper_arm", "forearm", "hand", "thigh", "shin", "foot"]) {
    if (!roles[role]) continue;
    const side = splitRole(roles[role]).side;
    if (side) roles[`${role}_${side}`] ??= roles[role];
    delete roles[role];
  }

  const missing = [];
  for (const required of ["pelvis", "chest", "head"]) {
    if (!roles[required]) missing.push(required);
  }
  for (const side of ["l", "r"]) {
    if (!roles[`hand_${side}`]) missing.push(`hand_${side}`);
    if (!roles[`foot_${side}`]) missing.push(`foot_${side}`);
  }

  const lengths = {
    thigh: Math.max(segmentLength(nodes, roles.thigh_l ?? "") || 0, segmentLength(nodes, roles.thigh_r ?? "") || 0),
    shin: Math.max(segmentLength(nodes, roles.shin_l ?? "") || 0, segmentLength(nodes, roles.shin_r ?? "") || 0),
    foot: Math.max(segmentLength(nodes, roles.foot_l ?? "") || 0, segmentLength(nodes, roles.foot_r ?? "") || 0),
    upper_arm: Math.max(segmentLength(nodes, roles.upper_arm_l ?? "") || 0, segmentLength(nodes, roles.upper_arm_r ?? "") || 0),
    forearm: Math.max(segmentLength(nodes, roles.forearm_l ?? "") || 0, segmentLength(nodes, roles.forearm_r ?? "") || 0),
    hand: Math.max(segmentLength(nodes, roles.hand_l ?? "") || 0, segmentLength(nodes, roles.hand_r ?? "") || 0),
  };
  lengths.leg = lengths.thigh + lengths.shin;
  if (!lengths.leg) warnings.push("no leg segments resolved, so grounded poses cannot derive a pelvis height");
  if (!lengths.upper_arm && !lengths.forearm) warnings.push("no arm segments resolved, so arm phrasing is skipped");

  const pelvis = roles.pelvis ? byId.get(roles.pelvis) : undefined;
  const chest = roles.chest ? byId.get(roles.chest) : undefined;
  const head = roles.head ? byId.get(roles.head) : undefined;
  const proportions = {
    leg: lengths.leg,
    arm: lengths.upper_arm + lengths.forearm + lengths.hand,
    body_height: (pelvis ? restWorldTranslation(nodes, pelvis.id).y : 0) + segmentLength(nodes, chest?.id ?? "") + segmentLength(nodes, head?.id ?? ""),
    pelvis_rest_y: pelvis ? restWorldTranslation(nodes, pelvis.id).y : 0,
  };

  const canGround = Boolean(roles.pelvis && lengths.leg > 0);
  const canArm = (side) => Boolean(roles[`upper_arm_${side}`] && roles[`forearm_${side}`]);
  const capabilities = {
    grounded: canGround,
    airborne: canGround,
    arm_l: canArm("l"),
    arm_r: canArm("r"),
    head: Boolean(roles.head),
    chest: Boolean(roles.chest),
  };

  return {
    ok: true,
    format: PARAMETRIC_MOTION_FORMAT,
    roles: Object.fromEntries(Object.entries(roles).sort(([left], [right]) => left.localeCompare(right))),
    lengths,
    proportions,
    capabilities,
    missing,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Pose presets
// ---------------------------------------------------------------------------

/**
 * Expressive pose presets, expressed as deltas from the rest stance.
 *
 * `bend` is `[thigh, shin]` in radians, `air` is a fraction of the leg length
 * added above the height that keeps the foot on the ground, `tilt` is the ankle
 * angle that leaves the sole flat, and `armL`/`armR` are `[upper arm, forearm]`
 * deltas. Every number is a style decision, not a rig measurement: the module
 * converts them with the resolved proportions below.
 */
export const POSE_PRESETS = Object.freeze({
  neutral: { summary: "The rest stance, with no delta." },
  anticipation: {
    summary: "Knees bend and the arms swing back before a take-off.",
    bend: [0.55, -1.1],
    chest: -0.2,
    head: 0.12,
    arm_l: [-0.8, 0.5],
    arm_r: [-0.8, 0.5],
  },
  launch: {
    summary: "Legs extend and the arms swing forward through the push-off.",
    bend: [0.1, -0.2],
    chest: -0.02,
    head: 0.04,
    arm_l: [0.6, 0.2],
    arm_r: [0.6, 0.2],
    ease: "linear",
  },
  apex: {
    summary: "Airborne with the legs tucked and the arms overhead.",
    bend: [0.45, -0.9],
    air: 0.5,
    tilt: -0.5,
    chest: 0.05,
    head: -0.14,
    arm_l: [2.6, 0.3],
    arm_r: [2.6, 0.3],
  },
  descend: {
    summary: "Airborne, legs reaching down and the toes pointed.",
    bend: [0.15, -0.3],
    air: 0.2,
    tilt: -0.3,
    head: -0.2,
    arm_l: [1.2, 0.2],
    arm_r: [1.2, 0.2],
  },
  touchdown: {
    summary: "First contact, knees soft and arms open for balance.",
    bend: [0.2, -0.4],
    head: -0.24,
    arm_l: [-0.38, 0.18],
    arm_r: [0.65, 0.4],
  },
  absorb: {
    summary: "The landing is absorbed: deepest knee bend, torso folded forward.",
    bend: [0.5, -1.0],
    chest: -0.18,
    head: -0.16,
    arm_l: [-0.52, 0.32],
    arm_r: [0.48, 0.72],
  },
  windup: {
    summary: "Both arms raised overhead with a small backward lean.",
    bend: [0.16, -0.32],
    chest: 0.12,
    head: 0.1,
    arm_l: [2.7, 0.5],
    arm_r: [2.7, 0.5],
  },
  windup_hold: {
    summary: "The top of the wind-up, held for a beat before the strike.",
    bend: [0.1, -0.2],
    chest: 0.16,
    head: 0.12,
    arm_l: [2.9, 0.7],
    arm_r: [2.9, 0.7],
    ease: "linear",
  },
  strike: {
    summary: "The arms drive down while the torso folds forward.",
    bend: [0.3, -0.6],
    chest: -0.32,
    head: -0.22,
    arm_l: [1.32, 0.08],
    arm_r: [1.61, 0.1],
    ease: "linear",
  },
  strike_deep: {
    summary: "The deepest follow-through of a strike, knees loaded.",
    bend: [0.42, -0.84],
    chest: -0.38,
    head: -0.26,
    arm_l: [0.98, 0.12],
    arm_r: [1.25, 0.12],
  },
  recover: {
    summary: "The rebound after a strike, torso lifting and arms folding.",
    bend: [0.2, -0.4],
    chest: -0.16,
    head: -0.08,
    arm_l: [0.54, 0.44],
    arm_r: [0.92, 0.48],
  },
  push_load: {
    summary: "Both palms drawn back with a small lean into the load.",
    bend: [0.22, -0.44],
    chest: 0.1,
    head: 0.04,
    arm_l: [0.8, 1.7],
    arm_r: [0.8, 1.7],
  },
  push_load_hold: {
    summary: "The loaded push, held for a beat.",
    bend: [0.26, -0.52],
    chest: 0.12,
    arm_l: [0.9, 1.8],
    arm_r: [0.9, 1.8],
    ease: "linear",
  },
  push_extend: {
    summary: "Both palms drive forward as the knees straighten.",
    bend: [0.16, -0.32],
    chest: -0.16,
    head: 0.12,
    arm_l: [1.35, 0.08],
    arm_r: [1.72, 0.04],
    ease: "linear",
  },
  push_hold: {
    summary: "Full extension, held while the palms stay parked.",
    bend: [0.14, -0.28],
    chest: -0.18,
    head: 0.14,
    arm_l: [1.4, 0],
    arm_r: [1.76, 0],
  },
  push_release: {
    summary: "The push relaxes back toward the rest stance.",
    bend: [0.1, -0.2],
    chest: -0.08,
    arm_l: [1.04, 0.3],
    arm_r: [1.36, 0.3],
  },
  arm_raise_r: {
    summary: "The right arm raises, the hand starts to trail and the head tips.",
    arm_r: [2.5, 0.6],
    hand_r: -0.3,
    head: -0.06,
    chest: -0.04,
  },
  wave_out: {
    summary: "The right forearm swings out while the hand lags behind.",
    arm_r: [2.55, 1.0],
    hand_r: -0.35,
    head: -0.06,
  },
  wave_in: {
    summary: "The right forearm swings in, the hand catching up.",
    arm_r: [2.55, 0.2],
    hand_r: 0.35,
    head: -0.08,
  },
  shrug_lift: {
    summary: "Shoulders lift, elbows fold out and the palms turn up.",
    bend: [0.1, -0.2],
    chest: 0.08,
    head: 0.12,
    arm_l: [0.55, 1.35],
    arm_r: [0.55, 1.35],
    hand_l: 0.55,
    hand_r: -0.55,
  },
  nod_down: {
    summary: "The chin drops with a small chest follow.",
    head: -0.34,
    chest: -0.05,
  },
  nod_up: {
    summary: "The chin lifts between two nods.",
    head: 0.08,
    chest: 0.02,
  },
  point_aim: {
    summary: "The right arm points forward and the head turns toward it.",
    bend: [0.06, -0.12],
    chest: -0.05,
    head: -0.1,
    arm_r: [1.45, 0.15],
    hand_r: 0.1,
  },
  point_hold: {
    summary: "The pointing line is held while the head stays on it.",
    chest: -0.06,
    head: -0.14,
    arm_r: [1.5, 0.1],
    hand_r: 0.1,
  },
  point_release: {
    summary: "The pointing arm lowers and the head returns.",
    arm_r: [0.6, 0.4],
    head: -0.04,
  },
});

// ---------------------------------------------------------------------------
// Motion templates
// ---------------------------------------------------------------------------

/** Build one template phase: a preset name plus an easing override. */
const phase = (at, preset, extra = {}) => ({ at, preset, ...extra });

/**
 * Parametric clip templates.
 *
 * `phases[].at` is a fraction of the clip duration, so `timing` stretches the
 * whole phrasing without touching a single authored pose. `controls` lists what
 * a caller may tune; every control has a documented default and a closed set of
 * accepted values, and a caller overrides the phase table itself with
 * `phases: [{at, preset}]` when the phrasing needs more than timing.
 */
export const MOTION_TEMPLATES = Object.freeze({
  jump_in_place: {
    kind: "jump",
    name: "Jump in Place",
    base_duration_s: 1.35,
    looping: false,
    summary: "Plant, anticipate, launch, tuck at the apex, and absorb the landing before a slow recover.",
    requires: ["pelvis", "chest", "head", "arm_r", "foot_l", "foot_r"],
    controls: ["timing", "amplitude", "style", "bend"],
    phases: [
      phase(0, "neutral"),
      phase(0.148, "anticipation"),
      phase(0.222, "launch"),
      phase(0.311, "descend", { air: 0.2 }),
      phase(0.459, "apex"),
      phase(0.637, "descend"),
      phase(0.726, "touchdown"),
      phase(0.785, "absorb"),
      phase(1, "neutral"),
    ],
  },
  jump_forward: {
    kind: "jump",
    name: "Jump Forward",
    base_duration_s: 1.5,
    looping: false,
    summary: "A travel jump: anticipate in place, leap forward through a long apex, land and settle ahead.",
    requires: ["pelvis", "chest", "head", "arm_r", "foot_l", "foot_r"],
    controls: ["timing", "amplitude", "style", "bend", "travel"],
    phases: [
      phase(0, "neutral"),
      phase(0.147, "anticipation"),
      phase(0.227, "launch", { travel: 0.06 }),
      phase(0.32, "descend", { air: 0.24, travel: 0.29 }),
      phase(0.48, "apex", { travel: 0.65 }),
      phase(0.653, "descend", { travel: 0.88 }),
      phase(0.747, "touchdown", { travel: 1 }),
      phase(0.813, "absorb", { travel: 1 }),
      phase(1, "neutral", { travel: 1 }),
    ],
  },
  action_chop: {
    kind: "action",
    name: "Overhead Chop",
    base_duration_s: 0.95,
    looping: false,
    summary: "Both arms wind up overhead while the hips settle, then a fast chop folds the torso forward.",
    requires: ["pelvis", "chest", "head", "arm_r", "foot_l", "foot_r"],
    controls: ["timing", "amplitude", "style", "bend"],
    phases: [
      phase(0, "neutral"),
      phase(0.253, "windup"),
      phase(0.358, "windup_hold"),
      phase(0.484, "strike"),
      phase(0.589, "strike_deep"),
      phase(0.758, "recover"),
      phase(1, "neutral"),
    ],
  },
  action_push: {
    kind: "action",
    name: "Two-Hand Push",
    base_duration_s: 1.1,
    looping: false,
    summary: "Load the arms back with a small lean, then drive both palms forward and hold the extension.",
    requires: ["pelvis", "chest", "head", "arm_r", "foot_l", "foot_r"],
    controls: ["timing", "amplitude", "style", "bend"],
    phases: [
      phase(0, "neutral"),
      phase(0.273, "push_load"),
      phase(0.382, "push_load_hold"),
      phase(0.509, "push_extend"),
      phase(0.655, "push_hold"),
      phase(0.818, "push_release"),
      phase(1, "neutral"),
    ],
  },
  gesture_wave: {
    kind: "gesture",
    name: "Wave Hello",
    base_duration_s: 1.5,
    looping: false,
    summary: "Raise the right arm, wave twice from the elbow with the hand trailing, then lower it.",
    requires: ["chest", "head", "arm_r"],
    controls: ["timing", "amplitude", "style"],
    phases: [
      phase(0, "neutral"),
      phase(0.2, "arm_raise_r"),
      phase(0.333, "wave_in"),
      phase(0.467, "wave_out"),
      phase(0.6, "wave_in"),
      phase(0.733, "arm_raise_r"),
      phase(1, "neutral"),
    ],
  },
  gesture_nod: {
    kind: "gesture",
    name: "Agreeing Nod",
    base_duration_s: 1.2,
    looping: false,
    summary: "Two head nods with a small chest follow-through and a lifted chin between them.",
    requires: ["chest", "head"],
    controls: ["timing", "amplitude", "style"],
    phases: [
      phase(0, "neutral"),
      phase(0.167, "nod_down"),
      phase(0.3, "nod_up"),
      phase(0.45, "nod_down"),
      phase(0.617, "nod_up"),
      phase(1, "neutral"),
    ],
  },
  gesture_shrug: {
    kind: "gesture",
    name: "Shrug",
    base_duration_s: 1.1,
    looping: false,
    summary: "Both shoulders lift with bent elbows and turned palms, hold for a beat, then drop.",
    requires: ["chest", "head", "arm_l", "arm_r"],
    controls: ["timing", "amplitude", "style"],
    phases: [
      phase(0, "neutral"),
      phase(0.273, "shrug_lift"),
      phase(0.455, "shrug_lift"),
      phase(0.655, "shrug_lift"),
      phase(1, "neutral"),
    ],
  },
  gesture_point: {
    kind: "gesture",
    name: "Point and Hold",
    base_duration_s: 1.3,
    looping: false,
    summary: "Point forward with the right arm, hold the line while the head follows, then release.",
    requires: ["chest", "head", "arm_r"],
    controls: ["timing", "amplitude", "style"],
    phases: [
      phase(0, "neutral"),
      phase(0.215, "point_aim"),
      phase(0.354, "point_hold"),
      phase(0.662, "point_hold"),
      phase(0.8, "point_release"),
      phase(1, "neutral"),
    ],
  },
});

/** Easing per style; `accent` scales the speed of the linear phases. */
const STYLE_TABLE = Object.freeze({
  soft: { easing: { mode: "cubic_bezier", control1: { x: 0.35, y: 0.0 }, control2: { x: 0.4, y: 1.0 } }, linear: "soft", air_scale: 1 },
  snappy: { easing: { mode: "cubic_bezier", control1: { x: 0.25, y: 0.1 }, control2: { x: 0.25, y: 1.0 } }, linear: "linear", air_scale: 1.1 },
  heavy: { easing: { mode: "cubic_bezier", control1: { x: 0.2, y: 0.25 }, control2: { x: 0.35, y: 1.0 } }, linear: "linear", air_scale: 0.85 },
});

const EASINGS = Object.freeze({
  smooth: { mode: "cubic_bezier", control1: { x: 0.25, y: 0.1 }, control2: { x: 0.25, y: 1.0 } },
  linear: { mode: "linear" },
  stepped: { mode: "stepped" },
});

/**
 * Pelvis offset that keeps a foot on its rest ground line for one leg bend.
 *
 * `thigh * cos(a) + shin * cos(a + b)` is the vertical reach of the two
 * segments, so the difference from the straight-leg reach is exactly the height
 * the pelvis gives up while the knee bends.
 */
function plantedOffset(lengths, bend) {
  const [a, b] = bend;
  const straight = lengths.thigh + lengths.shin;
  const bent = lengths.thigh * Math.cos(a) + lengths.shin * Math.cos(a + b);
  return bent - straight;
}

/** Rotate a document-space offset into the parent frame a translation key uses. */
function parentLocalOffset(nodes, id, offset) {
  const node = nodes.find((entry) => entry.id === id);
  const parentRotation = node?.parent ? restWorldRotation(nodes, node.parent) : 0;
  const cos = Math.cos(-parentRotation);
  const sin = Math.sin(-parentRotation);
  return { x: offset.x * cos - offset.y * sin, y: offset.x * sin + offset.y * cos };
}

/** Validate and normalize one controls object against a template. */
function normalizeControls(template, controls = {}) {
  const unknown = Object.keys(controls ?? {}).filter(
    (key) => !["timing", "amplitude", "style", "bend", "travel", "clip", "name", "looping", "presets", "phases"].includes(key),
  );
  if (unknown.length) {
    return { ok: false, error: { code: "invalid_argument", message: `unknown control ${unknown.join(", ")}` } };
  }
  const timing = controls.timing ?? {};
  const unknownTiming = Object.keys(timing).filter((key) => !["duration_s", "tempo", "offset_s"].includes(key));
  if (unknownTiming.length) {
    return { ok: false, error: { code: "invalid_argument", message: `unknown timing control ${unknownTiming.join(", ")}` } };
  }
  const tempo = timing.tempo ?? 1;
  if (!Number.isFinite(tempo) || tempo <= 0) {
    return { ok: false, error: { code: "invalid_argument", message: "timing.tempo must be finite and positive" } };
  }
  const duration = timing.duration_s ?? template.base_duration_s * tempo;
  if (!Number.isFinite(duration) || duration <= 0) {
    return { ok: false, error: { code: "invalid_argument", message: "timing must resolve to a positive duration" } };
  }
  const amplitude = controls.amplitude ?? 1;
  if (!Number.isFinite(amplitude) || amplitude <= 0.25 || amplitude > 2) {
    return { ok: false, error: { code: "invalid_argument", message: "amplitude must be in 0.25..2" } };
  }
  const style = controls.style ?? "snappy";
  if (!MOTION_STYLES.includes(style)) {
    return { ok: false, error: { code: "invalid_argument", message: `style must be one of ${MOTION_STYLES.join(", ")}` } };
  }
  const bend = controls.bend ?? 1;
  if (!Number.isFinite(bend) || bend < 0 || bend > 2) {
    return { ok: false, error: { code: "invalid_argument", message: "bend must be in 0..2" } };
  }
  if (controls.travel !== undefined && (!Number.isFinite(controls.travel) || Math.abs(controls.travel) > 10000)) {
    return { ok: false, error: { code: "invalid_argument", message: "travel must be a finite distance" } };
  }
  return {
    ok: true,
    timing: { duration_s: duration, tempo, offset_s: timing.offset_s ?? 0 },
    amplitude,
    style,
    bend,
    travel: controls.travel,
    phases: controls.phases,
  };
}

/** Merge a preset with per-phase overrides, scaled by amplitude and bend. */
function resolvePhasePose(presetName, overrides, controls) {
  const preset = POSE_PRESETS[presetName];
  if (!preset) throw new Error(`unknown pose preset ${presetName}`);
  const scale = controls.amplitude;
  const bendScale = controls.amplitude * controls.bend;
  const base = preset.bend ?? [0, 0];
  const bend = [base[0] * bendScale, base[1] * bendScale];
  const air = (overrides.air ?? preset.air ?? 0) * scale;
  return {
    bend,
    air,
    tilt: (overrides.tilt ?? preset.tilt ?? 0) * scale,
    travel: overrides.travel ?? 0,
    chest: (overrides.chest ?? preset.chest ?? 0) * scale,
    head: (overrides.head ?? preset.head ?? 0) * scale,
    arm_l: [(overrides.arm_l ?? preset.arm_l ?? [0, 0])[0] * scale, (overrides.arm_l ?? preset.arm_l ?? [0, 0])[1] * scale],
    arm_r: [(overrides.arm_r ?? preset.arm_r ?? [0, 0])[0] * scale, (overrides.arm_r ?? preset.arm_r ?? [0, 0])[1] * scale],
    hand_l: (overrides.hand_l ?? preset.hand_l ?? 0) * scale,
    hand_r: (overrides.hand_r ?? preset.hand_r ?? 0) * scale,
    ease: overrides.ease ?? preset.ease ?? "smooth",
  };
}

/**
 * Build one parametric clip: its identity, its resolved phase table, and the
 * `set_keyframe` commands that write it.
 *
 * The clip itself is not created here. The caller creates it with one
 * `animator_patch` `create` operation (the id is in `clip`) and then applies
 * `commands` in one batch, or calls `applyMotion` to do both.
 */
export function buildMotion(document, request = {}) {
  const templateName = request.template;
  const template = MOTION_TEMPLATES[templateName];
  if (!template) {
    return {
      ok: false,
      error: {
        code: "unknown_template",
        message: `unknown template ${templateName}; known templates are ${Object.keys(MOTION_TEMPLATES).join(", ")}`,
      },
    };
  }
  const rig = resolveRigRoles(document);
  if (!rig.ok) return rig;

  const normalized = normalizeControls(template, request.controls);
  if (!normalized.ok) return normalized;

  const missing = template.requires.filter((role) => {
    if (role === "pelvis" || role === "chest" || role === "head") return !rig.roles[role];
    if (role === "arm_r" || role === "arm_l") return !rig.capabilities[role];
    if (role === "foot_l" || role === "foot_r") return !rig.roles[role];
    return !rig.roles[role];
  });
  if (missing.length) {
    return {
      ok: false,
      error: {
        code: "missing_roles",
        message: `template ${templateName} needs ${missing.join(", ")}`,
        details: { missing, roles: rig.roles, warnings: rig.warnings },
      },
    };
  }

  const phases = normalized.phases ?? template.phases;
  const unknownPreset = phases.find((entry) => !POSE_PRESETS[entry.preset]);
  if (unknownPreset) {
    return {
      ok: false,
      error: {
        code: "invalid_argument",
        message: `unknown pose preset ${unknownPreset.preset}; known presets are ${Object.keys(POSE_PRESETS).join(", ")}`,
      },
    };
  }
  const duration = normalized.timing.duration_s;
  const style = STYLE_TABLE[normalized.style];
  const nodes = readNodes(document);
  const lengths = rig.lengths;
  const travel = normalized.travel ?? (template.controls.includes("travel") ? rig.proportions.body_height * 0.33 : 0);

  // Build one row per phase with absolute time, world pelvis offset and deltas.
  const rows = phases.map((entry) => {
    const pose = resolvePhasePose(entry.preset, entry, normalized);
    const grounded = lengths.leg > 0;
    const planted = grounded ? plantedOffset(lengths, pose.bend) : 0;
    const air = grounded ? pose.air * lengths.leg * style.air_scale : 0;
    return {
      preset: entry.preset,
      t: entry.at * duration,
      pose,
      grounded,
      worldOffset: { x: pose.travel * travel, y: planted + air },
      ease: entry.ease ?? pose.ease,
    };
  });

  const channels = [];
  const push = (role, channel, rest, valueOf) => {
    const id = rig.roles[role];
    if (!id) return;
    const rowsForRole = rows;
    const values = rowsForRole.map((row) => ({ row, value: valueOf(row) }));
    if (!values.some((entry) => entry.value !== rest)) return;
    channels.push({ role, node: id, channel, rest, values });
  };

  if (rig.roles.pelvis) {
    const pelvisRest = restOf(nodes.find((node) => node.id === rig.roles.pelvis)).translation ?? { x: 0, y: 0 };
    channels.push({
      role: "pelvis",
      node: rig.roles.pelvis,
      channel: "translation",
      rest: null,
      values: rows.map((row) => {
        const local = parentLocalOffset(nodes, rig.roles.pelvis, row.worldOffset);
        return { row, value: { x: pelvisRest.x + local.x, y: pelvisRest.y + local.y } };
      }),
    });
  }

  const rotateKeys = (role, deltaOf) => {
    const id = rig.roles[role];
    if (!id) return;
    const node = nodes.find((entry) => entry.id === id);
    const rest = restOf(node).rotation_rad ?? 0;
    push(role, "rotation", rest, (row) => rest + deltaOf(row));
  };

  if (lengths.leg > 0) {
    for (const side of ["l", "r"]) {
      rotateKeys(`thigh_${side}`, (row) => row.pose.bend[0]);
      rotateKeys(`shin_${side}`, (row) => row.pose.bend[1]);
      // A keyed ankle that keeps the sole flat: undo the bend, then author the tilt.
      rotateKeys(`foot_${side}`, (row) => -(row.pose.bend[0] + row.pose.bend[1]) + row.pose.tilt);
    }
  }

  rotateKeys("chest", (row) => row.pose.chest);
  rotateKeys("head", (row) => row.pose.head);
  for (const side of ["l", "r"]) {
    const upper = rig.roles[`upper_arm_${side}`];
    if (!upper) continue;
    const rest = restOf(nodes.find((node) => node.id === upper)).rotation_rad ?? 0;
    push(`upper_arm_${side}`, "rotation", rest, (row) => rest + row.pose[`arm_${side}`][0]);
    const fore = rig.roles[`forearm_${side}`];
    if (!fore) continue;
    const foreRest = restOf(nodes.find((node) => node.id === fore)).rotation_rad ?? 0;
    push(`forearm_${side}`, "rotation", foreRest, (row) => foreRest + row.pose[`arm_${side}`][1]);
    const hand = rig.roles[`hand_${side}`];
    if (!hand) continue;
    const handRest = restOf(nodes.find((node) => node.id === hand)).rotation_rad ?? 0;
    push(`hand_${side}`, "rotation", handRest, (row) => handRest + row.pose[`hand_${side}`]);
  }

  const commands = [];
  for (const entry of channels) {
    for (const { row, value } of entry.values) {
      const interpolation =
        row.ease === "linear" ? { mode: "linear" } : row.ease === "stepped" ? { mode: "stepped" } : style.easing;
      commands.push({
        type: "set_keyframe",
        clip: request.controls?.clip ?? request.clip ?? templateIdOf(request, templateName),
        node: entry.node,
        channel: entry.channel,
        time_s: Number((row.t + normalized.timing.offset_s).toFixed(6)),
        value,
        interpolation,
      });
    }
  }

  const id = request.controls?.clip ?? request.clip ?? templateName;
  for (const command of commands) command.clip = id;
  const looping = request.controls?.looping ?? template.looping;

  return {
    ok: true,
    format: PARAMETRIC_MOTION_FORMAT,
    template: templateName,
    kind: template.kind,
    clip: {
      id,
      name: request.controls?.name ?? request.name ?? template.name,
      duration_s: duration,
      looping,
    },
    controls: {
      timing: normalized.timing,
      amplitude: normalized.amplitude,
      style: normalized.style,
      bend: normalized.bend,
      travel: template.controls.includes("travel") ? travel : 0,
    },
    roles: rig.roles,
    proportions: rig.proportions,
    capabilities: rig.capabilities,
    phases: rows.map((row) => ({ at: row.t, fraction: row.t / duration, preset: row.preset, grounded: row.grounded })),
    commands,
    patch: {
      operations: [
        {
          op: "create",
          kind: "clip",
          value: { id, name: request.controls?.name ?? request.name ?? template.name, duration_s: duration, looping },
        },
        {
          op: "set_annotation",
          target: { kind: "clip", id },
          roles: [template.kind],
          tags: ["parametric", `template:${templateName}`, `style:${normalized.style}`],
        },
      ],
    },
    warnings: rig.warnings,
  };
}

// `buildMotion` addresses every command by the clip id it created.
function templateIdOf(request, templateName) {
  return request.controls?.clip ?? request.clip ?? templateName;
}

/**
 * Build an expressive static pose for the whole rig.
 *
 * The result is one `animator_patch` operation list of complete `local`
 * transforms, so the caller applies it through the existing pose workflow: it
 * commits as one revision, is undone in one step and is refused by a bone lock
 * like any other pose change. `delta: true` returns the deltas instead, for a
 * caller that wants to compose them itself.
 */
export function buildPose(document, request = {}) {
  const preset = POSE_PRESETS[request.preset];
  if (!preset) {
    return {
      ok: false,
      error: {
        code: "unknown_preset",
        message: `unknown preset ${request.preset}; known presets are ${Object.keys(POSE_PRESETS).join(", ")}`,
      },
    };
  }
  const rig = resolveRigRoles(document);
  if (!rig.ok) return rig;
  const amplitude = request.amplitude ?? 1;
  if (!Number.isFinite(amplitude) || amplitude <= 0.25 || amplitude > 2) {
    return { ok: false, error: { code: "invalid_argument", message: "amplitude must be in 0.25..2" } };
  }
  const nodes = readNodes(document);
  const pose = resolvePhasePose(request.preset, {}, { amplitude, bend: request.bend ?? 1 });
  const ops = [];
  const skipped = [];

  const rotate = (role, delta) => {
    const id = rig.roles[role];
    if (!id) {
      skipped.push(role);
      return;
    }
    if (!delta) return;
    const node = nodes.find((entry) => entry.id === id);
    const rest = restOf(node);
    ops.push({
      op: "update",
      kind: "node",
      id,
      fields: {
        local: {
          translation: rest.translation,
          rotation_rad: (rest.rotation_rad ?? 0) + delta,
          scale: rest.scale ?? { x: 1, y: 1 },
        },
      },
    });
  };

  if (rig.roles.pelvis && (pose.air || pose.bend[0] || pose.bend[1])) {
    const pelvis = nodes.find((node) => node.id === rig.roles.pelvis);
    const rest = restOf(pelvis);
    const planted = rig.lengths.leg > 0 ? plantedOffset(rig.lengths, pose.bend) : 0;
    const local = parentLocalOffset(nodes, rig.roles.pelvis, { x: 0, y: planted + pose.air * rig.lengths.leg });
    ops.push({
      op: "update",
      kind: "node",
      id: rig.roles.pelvis,
      fields: {
        local: {
          translation: { x: rest.translation.x + local.x, y: rest.translation.y + local.y },
          rotation_rad: rest.rotation_rad ?? 0,
          scale: rest.scale ?? { x: 1, y: 1 },
        },
      },
    });
  }
  if (rig.lengths.leg <= 0) skipped.push("thigh_l", "thigh_r", "shin_l", "shin_r", "foot_l", "foot_r");
  for (const side of ["l", "r"]) {
    if (rig.lengths.leg > 0) {
      rotate(`thigh_${side}`, pose.bend[0]);
      rotate(`shin_${side}`, pose.bend[1]);
      const footId = rig.roles[`foot_${side}`];
      if (footId) {
        const foot = nodes.find((node) => node.id === footId);
        const footRest = restOf(foot);
        ops.push({
          op: "update",
          kind: "node",
          id: footId,
          fields: {
            local: {
              translation: footRest.translation,
              rotation_rad: (footRest.rotation_rad ?? 0) - (pose.bend[0] + pose.bend[1]) + pose.tilt,
              scale: footRest.scale ?? { x: 1, y: 1 },
            },
          },
        });
      }
    }
    rotate("chest", 0);
    rotate(`upper_arm_${side}`, pose[`arm_${side}`][0]);
    rotate(`forearm_${side}`, pose[`arm_${side}`][1]);
    rotate(`hand_${side}`, pose[`hand_${side}`]);
  }
  rotate("chest", pose.chest);
  rotate("head", pose.head);

  return {
    ok: true,
    format: PARAMETRIC_MOTION_FORMAT,
    preset: request.preset,
    summary: preset.summary,
    amplitude,
    roles: rig.roles,
    proportions: rig.proportions,
    ops,
    pose,
    skipped: [...new Set(skipped)],
  };
}

/**
 * Apply one parametric clip through the existing tools: one `animator_patch`
 * that creates the clip and tags it, then one `animator_apply` batch of
 * `set_keyframe` commands.
 *
 * Two revisions, two undo steps, both ordinary; every authoring lock the store
 * holds applies to the keyframe batch unchanged, and a refused batch leaves the
 * created clip in place with no keys, which the caller reports rather than
 * hiding.
 */
export async function applyMotion(server, baseRevision, request) {
  const built = buildMotion(request.document, request);
  if (!built.ok) return built;
  const patched = await server.call("animator_patch", {
    base_revision: baseRevision,
    operations: built.patch.operations,
  });
  if (!patched.ok) return { ok: false, error: patched.error, stage: "create", built };
  const applied = await server.call("animator_apply", {
    base_revision: patched.revision,
    commands: built.commands,
  });
  if (!applied.ok) return { ok: false, error: applied.error, stage: "keys", revision: patched.revision, built };
  return { ok: true, clip: built.clip, revision: applied.revision, create_revision: patched.revision, built };
}

/**
 * Turn one built template into the schema clip object a single
 * `replace_document` inserts.
 *
 * The keys are exactly the `set_keyframe` commands `buildMotion` returned, so
 * the one-revision insert and the patch-then-apply path cannot disagree about
 * the phrasing, the key times or the easing. `mask` is null because a
 * parametric clip animates the whole rig, and the channels a template does not
 * touch stay absent from its tracks.
 */
export function clipOf(built) {
  if (!built?.ok) return built;
  const tracks = new Map();
  const trackOf = (node) => {
    if (!tracks.has(node)) {
      tracks.set(node, { node, translation: [], rotation: [], scale: [] });
    }
    return tracks.get(node);
  };
  for (const command of built.commands) {
    trackOf(command.node)[command.channel].push({
      time_s: command.time_s,
      value: command.value,
      interpolation: command.interpolation,
    });
  }
  return {
    id: built.clip.id,
    name: built.clip.name,
    duration_s: built.clip.duration_s,
    looping: built.clip.looping,
    mask: null,
    transform_tracks: [...tracks.values()],
  };
}
