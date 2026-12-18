// Pure, typed document operations for the named pose library (`document.poses`).
// No UI, session or bridge state is touched here: every successful operation
// returns a new AnimDocument that the caller applies as exactly one
// `{ type: "replace_document", document }` command against the current revision.

import type { ReplaceDocumentCommand } from "../session/commands";
import type {
  AnimDocument,
  Clip,
  ClipId,
  ConstraintId,
  Interpolation,
  NodeId,
  NodeTransformTrack,
  Pose,
  PoseEntry,
  PoseId,
  Sample,
  ScalarKey,
  Transform2d,
  Vec2,
  Vec2Key,
} from "../session/types";

export type PoseOpsErrorCode =
  | "invalid_argument"
  | "invalid_id"
  | "invalid_name"
  | "invalid_time"
  | "invalid_transform"
  | "invalid_interpolation"
  | "unknown_pose"
  | "unknown_clip"
  | "unknown_node"
  | "unknown_mask"
  | "duplicate_pose_id"
  | "duplicate_pose_name"
  | "duplicate_node"
  | "missing_sample_node"
  | "active_constraints"
  | "masked_node"
  | "key_collision";

export type StampChannel = "translation" | "rotation" | "scale" | "shear";

export type PoseOpsErrorDetails = {
  pose?: PoseId;
  clip?: ClipId;
  name?: string;
  node?: NodeId;
  nodes?: NodeId[];
  channel?: StampChannel;
  time_s?: number;
  constraints?: ConstraintId[];
};

export class PoseOpsError extends Error {
  readonly code: PoseOpsErrorCode;
  readonly details: PoseOpsErrorDetails;

  constructor(
    code: PoseOpsErrorCode,
    message: string,
    details: PoseOpsErrorDetails = {},
  ) {
    super(message);
    this.name = "PoseOpsError";
    this.code = code;
    this.details = details;
  }
}

export type CapturePoseInput = {
  /** Display name; trimmed and required to be non-empty. */
  name: string;
  /** Explicit id. Derived from `name` when omitted. Must be unused. */
  id?: PoseId;
  /** Explicit nodes in caller order. Omit or pass null for the whole rig. */
  nodes?: readonly NodeId[] | null;
  /** Runtime sample that supplies the current locals. */
  sample?: Sample;
  /**
   * Authored, pre-constraint locals keyed by node. When supplied for every
   * captured node it replaces the sampled locals and allows capture with
   * enabled constraints. It must not be a solved/post-constraint sample.
   */
  preSolveLocals?: Readonly<Record<NodeId, Transform2d>>;
};

export type RenamePoseInput = {
  pose: PoseId;
  name: string;
};

export type DeletePoseInput = {
  pose: PoseId;
};

export type StampPoseInput = {
  pose: PoseId;
  clip: ClipId;
  /** Exact playhead time in seconds; 0 <= time_s <= clip.duration_s. */
  time_s: number;
  /** Subset of the pose nodes. Omit or pass null for all pose entries. */
  nodes?: readonly NodeId[] | null;
  /** Interpolation for inserted keys. Defaults to stepped. */
  interpolation?: Interpolation;
  /**
   * Existing key at exactly `time_s`. `reject` (default) leaves the document
   * untouched and reports a collision; `replace` keeps that key's interpolation.
   */
  collision?: "reject" | "replace";
  /**
   * Nodes excluded by the clip mask. `reject` (default) reports them;
   * `skip` stamps only the unmasked nodes.
   */
  maskedNodes?: "reject" | "skip";
  /**
   * Transform channels to key. Omit or pass null for all three. Channels left
   * out keep their existing keys and values untouched.
   */
  channels?: readonly StampChannel[] | null;
  /**
   * Apply the pose as rest-relative offsets on top of `sample` instead of as
   * absolute locals. Translation and rotation are added to the evaluated
   * local, while scale is multiplied by the saved/rest ratio.
   */
  relative?: boolean;
  /** Evaluated current pose that relative offsets start from. */
  sample?: Sample;
};

const MAX_ID_LEN = 128;
const ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;

function fail(
  code: PoseOpsErrorCode,
  message: string,
  details: PoseOpsErrorDetails = {},
): never {
  throw new PoseOpsError(code, message, details);
}

function isFiniteNumber(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

function assertTransform(transform: Transform2d, node: NodeId): void {
  if (
    !isFiniteNumber(transform.translation.x) ||
    !isFiniteNumber(transform.translation.y) ||
    !isFiniteNumber(transform.rotation_rad) ||
    !isFiniteNumber(transform.scale.x) ||
    !isFiniteNumber(transform.scale.y) ||
    !isFiniteNumber(transform.shear?.x ?? 0) ||
    !isFiniteNumber(transform.shear?.y ?? 0)
  ) {
    fail(
      "invalid_transform",
      `Pose transform for node "${node}" must contain finite numbers.`,
      { node },
    );
  }
}

function cloneTransform(transform: Transform2d): Transform2d {
  return {
    translation: { ...transform.translation },
    rotation_rad: transform.rotation_rad,
    scale: { ...transform.scale },
    ...(transform.shear ? { shear: { ...transform.shear } } : {}),
  };
}

function assertId(id: string, code: PoseOpsErrorCode, what: string): void {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    fail(
      code,
      `${what} "${id}" is not a valid animator id (${ID_PATTERN}).`,
    );
  }
}

function normalizedName(name: string, details: PoseOpsErrorDetails): string {
  if (typeof name !== "string") {
    fail("invalid_name", "Pose name must be a string.", details);
  }
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    fail("invalid_name", "Pose name must not be blank.", details);
  }
  return trimmed;
}

function derivePoseId(name: string, document: AnimDocument): PoseId {
  const used = new Set(document.poses.map((pose) => pose.id));
  const normalized = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.:]+|[-.:]+$/g, "");
  let base = normalized;
  if (base.length === 0 || !/^[A-Za-z_]/.test(base)) {
    base = `pose-${base}`;
  }
  base = base.slice(0, MAX_ID_LEN);
  if (!ID_PATTERN.test(base)) {
    base = "pose";
  }
  if (!used.has(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const tail = `-${suffix}`;
    const candidate = base.slice(0, MAX_ID_LEN - tail.length) + tail;
    if (!used.has(candidate)) return candidate;
  }
  fail(
    "duplicate_pose_id",
    `Could not derive a unique pose id from name "${name}".`,
    { name },
  );
}

function findPose(document: AnimDocument, poseId: PoseId): Pose {
  const pose = document.poses.find((item) => item.id === poseId);
  if (!pose) {
    fail("unknown_pose", `Pose "${poseId}" does not exist.`, { pose: poseId });
  }
  return pose;
}

function findClip(document: AnimDocument, clipId: ClipId): Clip {
  const clip = document.clips.find((item) => item.id === clipId);
  if (!clip) {
    fail("unknown_clip", `Clip "${clipId}" does not exist.`, { clip: clipId });
  }
  return clip;
}

function uniqueNodes(nodes: readonly NodeId[]): NodeId[] {
  const result: NodeId[] = [];
  const seen = new Set<NodeId>();
  for (const node of nodes) {
    if (seen.has(node)) {
      fail("duplicate_node", `Node "${node}" is selected more than once.`, {
        node,
      });
    }
    seen.add(node);
    result.push(node);
  }
  return result;
}

function assertNodeExists(document: AnimDocument, node: NodeId): void {
  if (!document.skeleton.nodes.some((item) => item.id === node)) {
    fail("unknown_node", `Node "${node}" does not exist in the rig.`, {
      node,
    });
  }
}

function assertInterpolation(value: Interpolation): void {
  if (value.mode === "stepped" || value.mode === "linear") return;
  if (value.mode === "cubic_bezier") {
    const { control1, control2 } = value;
    if (
      isFiniteNumber(control1.x) &&
      isFiniteNumber(control1.y) &&
      isFiniteNumber(control2.x) &&
      isFiniteNumber(control2.y)
    ) {
      return;
    }
  }
  fail("invalid_interpolation", "Unsupported or non-finite interpolation.");
}

function cloneInterpolation(value: Interpolation): Interpolation {
  if (value.mode === "cubic_bezier") {
    return { ...value, control1: { ...value.control1 }, control2: { ...value.control2 } };
  }
  return { ...value };
}

function cloneTrack(track: NodeTransformTrack): NodeTransformTrack {
  return {
    node: track.node,
    translation: track.translation.map((key) => ({
      ...key,
      value: { ...key.value },
      interpolation: cloneInterpolation(key.interpolation),
    })),
    rotation: track.rotation.map((key) => ({
      ...key,
      interpolation: cloneInterpolation(key.interpolation),
    })),
    scale: track.scale.map((key) => ({
      ...key,
      value: { ...key.value },
      interpolation: cloneInterpolation(key.interpolation),
    })),
    ...(track.shear
      ? {
          shear: track.shear.map((key) => ({
            ...key,
            value: { ...key.value },
            interpolation: cloneInterpolation(key.interpolation),
          })),
        }
      : {}),
  };
}

function cloneClip(clip: Clip): Clip {
  return {
    ...clip,
    transform_tracks: clip.transform_tracks.map(cloneTrack),
    attachment_tracks: clip.attachment_tracks.map((track) => ({
      ...track,
      keys: track.keys.map((key) => ({ ...key })),
    })),
    draw_order_tracks: clip.draw_order_tracks.map((track) => ({
      ...track,
      keys: track.keys.map((key) => ({ ...key })),
    })),
    mesh_deform_tracks: clip.mesh_deform_tracks?.map((track) => ({
      ...track,
      geometry: {
        vertices: track.geometry.vertices.map((point) => ({ ...point })),
        triangles: track.geometry.triangles.map(
          (triangle) => [...triangle] as [number, number, number],
        ),
      },
      keys: track.keys.map((key) => ({
        ...key,
        offsets: key.offsets.map((entry) => ({
          ...entry,
          offset: { ...entry.offset },
        })),
      })),
    })),
    events: clip.events.map((event) => ({
      ...event,
      payload: { ...event.payload },
    })),
  };
}

function maskAllowsNode(
  document: AnimDocument,
  clip: Clip,
  node: NodeId,
): boolean {
  if (clip.mask === null) return true;
  const mask = document.masks.find((item) => item.id === clip.mask);
  if (!mask) {
    fail("unknown_mask", `Clip "${clip.id}" references missing mask "${clip.mask}".`, {
      clip: clip.id,
    });
  }
  return mask.nodes.includes(node) !== mask.invert;
}

function requireSampleNode(sample: Sample, node: NodeId): Transform2d {
  const sampled = sample.nodes.find((item) => item.id === node);
  if (!sampled) {
    fail(
      "missing_sample_node",
      `Sample does not contain node "${node}".`,
      { node },
    );
  }
  return sampled.local;
}

/**
 * Capture a named pose from current sampled locals (or explicit pre-solve
 * locals). Enabled constraints make a sampled local untrustworthy because
 * stamping it back would solve them again, so they are rejected unless
 * `preSolveLocals` supplies every captured node.
 */
export function capturePose(
  document: AnimDocument,
  input: CapturePoseInput,
): AnimDocument {
  const name = normalizedName(input.name, { name: input.name });
  const nodes = input.nodes
    ? uniqueNodes(input.nodes)
    : document.skeleton.nodes.map((node) => node.id);
  if (nodes.length === 0) {
    fail("invalid_argument", "Capture needs at least one node.", { nodes });
  }
  for (const node of nodes) assertNodeExists(document, node);

  const active = document.constraints.filter((constraint) => constraint.enabled);
  let source: (node: NodeId) => Transform2d;
  if (input.preSolveLocals) {
    const locals = input.preSolveLocals;
    for (const node of nodes) {
      if (!locals[node]) {
        fail(
          "missing_sample_node",
          `preSolveLocals does not contain node "${node}".`,
          { node, nodes },
        );
      }
    }
    source = (node) => locals[node];
  } else {
    if (active.length > 0) {
      fail(
        "active_constraints",
        "Capture from sampled locals is unsafe while constraints are enabled; " +
          "disable them or pass preSolveLocals.",
        { constraints: active.map((constraint) => constraint.id) },
      );
    }
    const sample = input.sample;
    if (!sample) {
      fail(
        "invalid_argument",
        "Capture needs a sample when preSolveLocals is not supplied.",
      );
    }
    source = (node) => requireSampleNode(sample, node);
  }

  const entries: PoseEntry[] = nodes.map((node) => {
    const transform = cloneTransform(source(node));
    assertTransform(transform, node);
    return { node, transform };
  });

  let id: PoseId;
  if (input.id !== undefined) {
    assertId(input.id, "invalid_id", "Pose id");
    if (document.poses.some((pose) => pose.id === input.id)) {
      fail("duplicate_pose_id", `Pose id "${input.id}" is already used.`, {
        pose: input.id,
      });
    }
    id = input.id;
  } else {
    id = derivePoseId(name, document);
  }

  const pose: Pose = { id, name, nodes: entries };
  return { ...document, poses: [...document.poses, pose] };
}

/** Rename an existing pose without changing its id or node entries. */
export function renamePose(
  document: AnimDocument,
  input: RenamePoseInput,
): AnimDocument {
  const pose = findPose(document, input.pose);
  const name = normalizedName(input.name, { pose: input.pose });
  const collision = document.poses.find(
    (item) => item.id !== pose.id && item.name === name,
  );
  if (collision) {
    fail(
      "duplicate_pose_name",
      `Pose name "${name}" is already used by pose "${collision.id}".`,
      { pose: input.pose, name },
    );
  }
  if (pose.name === name) return document;
  return {
    ...document,
    poses: document.poses.map((item) =>
      item.id === pose.id ? { ...item, name } : item,
    ),
  };
}

/** Delete an existing pose, preserving the order of the remaining poses. */
export function deletePose(
  document: AnimDocument,
  input: DeletePoseInput,
): AnimDocument {
  findPose(document, input.pose);
  return {
    ...document,
    poses: document.poses.filter((item) => item.id !== input.pose),
  };
}

type StampChannels = readonly StampChannel[];

const ALL_STAMP_CHANNELS: StampChannels = [
  "translation",
  "rotation",
  "scale",
  "shear",
];

function stampChannels(input: StampPoseInput): StampChannels {
  if (!input.channels) return ALL_STAMP_CHANNELS;
  const chosen: StampChannel[] = [];
  for (const channel of input.channels) {
    if (!ALL_STAMP_CHANNELS.includes(channel)) {
      fail(
        "invalid_argument",
        `Unknown stamp channel "${String(channel)}".`,
        { pose: input.pose, clip: input.clip },
      );
    }
    if (!chosen.includes(channel)) chosen.push(channel);
  }
  if (chosen.length === 0) {
    fail("invalid_argument", "Stamp needs at least one channel.", {
      pose: input.pose,
      clip: input.clip,
    });
  }
  return chosen;
}

function collisionDetails(
  input: StampPoseInput,
  node: NodeId,
  channel: StampChannel,
): PoseOpsErrorDetails {
  return {
    pose: input.pose,
    clip: input.clip,
    node,
    channel,
    time_s: input.time_s,
  };
}

function insertScalarKey(
  keys: ScalarKey[],
  time_s: number,
  value: number,
  interpolation: Interpolation,
): void {
  if (keys.some((key) => key.time_s === time_s)) {
    throw new PoseOpsError("key_collision", "Key collision.", {
      time_s,
    });
  }
  let index = 0;
  while (index < keys.length && keys[index].time_s < time_s) index += 1;
  keys.splice(index, 0, {
    time_s,
    value,
    interpolation: cloneInterpolation(interpolation),
  });
}

function insertVec2Key(
  keys: Vec2Key[],
  time_s: number,
  value: Vec2,
  interpolation: Interpolation,
): void {
  if (keys.some((key) => key.time_s === time_s)) {
    throw new PoseOpsError("key_collision", "Key collision.", {
      time_s,
    });
  }
  let index = 0;
  while (index < keys.length && keys[index].time_s < time_s) index += 1;
  keys.splice(index, 0, {
    time_s,
    value: { ...value },
    interpolation: cloneInterpolation(interpolation),
  });
}

function stampScalar(
  keys: ScalarKey[],
  input: StampPoseInput,
  node: NodeId,
  channel: StampChannel,
  value: number,
  interpolation: Interpolation,
): void {
  const existing = keys.find((key) => key.time_s === input.time_s);
  if (existing) {
    if (input.collision === "replace") {
      existing.value = value;
      return;
    }
    fail(
      "key_collision",
      `Node "${node}" ${channel} already has a key at ${input.time_s}s.`,
      collisionDetails(input, node, channel),
    );
  }
  insertScalarKey(keys, input.time_s, value, interpolation);
}

function stampVec2(
  keys: Vec2Key[],
  input: StampPoseInput,
  node: NodeId,
  channel: StampChannel,
  value: Vec2,
  interpolation: Interpolation,
): void {
  const existing = keys.find((key) => key.time_s === input.time_s);
  if (existing) {
    if (input.collision === "replace") {
      existing.value = { ...value };
      return;
    }
    fail(
      "key_collision",
      `Node "${node}" ${channel} already has a key at ${input.time_s}s.`,
      collisionDetails(input, node, channel),
    );
  }
  insertVec2Key(keys, input.time_s, value, interpolation);
}

function relativePoseTransform(
  document: AnimDocument,
  current: Transform2d,
  saved: Transform2d,
  node: NodeId,
): Transform2d {
  const rest = document.skeleton.nodes.find((item) => item.id === node);
  if (!rest) {
    fail("unknown_node", `Node "${node}" does not exist in the rig.`, { node });
  }
  const base = rest.rest;
  if (base.scale.x === 0 || base.scale.y === 0) {
    fail(
      "invalid_transform",
      `Node "${node}" has a zero rest scale, so a relative pose has no scale ratio.`,
      { node },
    );
  }
  const relative: Transform2d = {
    translation: {
      x: current.translation.x + saved.translation.x - base.translation.x,
      y: current.translation.y + saved.translation.y - base.translation.y,
    },
    rotation_rad:
      current.rotation_rad + saved.rotation_rad - base.rotation_rad,
    scale: {
      x: current.scale.x * (saved.scale.x / base.scale.x),
      y: current.scale.y * (saved.scale.y / base.scale.y),
    },
    ...(current.shear || saved.shear || base.shear
      ? {
          shear: {
            x: (current.shear?.x ?? 0) + (saved.shear?.x ?? 0) - (base.shear?.x ?? 0),
            y: (current.shear?.y ?? 0) + (saved.shear?.y ?? 0) - (base.shear?.y ?? 0),
          },
        }
      : {}),
  };
  assertTransform(relative, node);
  return relative;
}

/**
 * Stamp a named pose into a clip as editable local transform keys at the exact
 * playhead. Keys at other times and their interpolation are preserved.
 * Node transforms masked out by the clip are rejected or skipped explicitly.
 * Only the requested channels are keyed, so a partly selected stamp leaves the
 * other channels of the same track as they were.
 */
export function stampPose(
  document: AnimDocument,
  input: StampPoseInput,
): AnimDocument {
  const pose = findPose(document, input.pose);
  const clip = findClip(document, input.clip);
  if (!isFiniteNumber(input.time_s)) {
    fail("invalid_time", "Stamp time_s must be a finite number.", {
      clip: input.clip,
      time_s: input.time_s,
    });
  }
  if (input.time_s < 0 || input.time_s > clip.duration_s) {
    fail(
      "invalid_time",
      `Stamp time_s ${input.time_s} is outside 0..=${clip.duration_s}.`,
      { clip: input.clip, time_s: input.time_s },
    );
  }
  const interpolation = input.interpolation ?? { mode: "stepped" };
  assertInterpolation(interpolation);
  const channels = stampChannels(input);
  const writes = {
    translation: channels.includes("translation"),
    rotation: channels.includes("rotation"),
    scale: channels.includes("scale"),
    shear: channels.includes("shear"),
  };

  const poseNodes = pose.nodes.map((entry) => entry.node);
  let nodes: NodeId[];
  if (input.nodes) {
    nodes = uniqueNodes(input.nodes);
    for (const node of nodes) {
      if (!poseNodes.includes(node)) {
        fail("unknown_node", `Node "${node}" is not part of pose "${pose.id}".`, {
          pose: pose.id,
          node,
        });
      }
    }
  } else {
    nodes = uniqueNodes(poseNodes);
  }
  if (nodes.length === 0) {
    fail("invalid_argument", "Stamp needs at least one pose node.", {
      pose: pose.id,
      clip: clip.id,
    });
  }

  const masked = nodes.filter((node) => !maskAllowsNode(document, clip, node));
  if (masked.length > 0 && input.maskedNodes !== "skip") {
    fail(
      "masked_node",
      `Clip "${clip.id}" mask excludes ${masked.length} pose node(s): ${masked.join(", ")}.`,
      { pose: pose.id, clip: clip.id, nodes: masked },
    );
  }
  const allowed = nodes.filter((node) => !masked.includes(node));
  if (allowed.length === 0) {
    return { ...document, clips: document.clips.map((item) => cloneClip(item)) };
  }

  const transforms = new Map(
    pose.nodes.map((entry) => [entry.node, entry.transform] as const),
  );
  const relative = input.relative === true;
  let currentLocals: Map<NodeId, Transform2d> | null = null;
  if (relative) {
    if (!input.sample) {
      fail(
        "invalid_argument",
        "A relative stamp needs the evaluated current sample.",
        { pose: pose.id, clip: clip.id },
      );
    }
    currentLocals = new Map(
      input.sample.nodes.map((entry) => [entry.id, entry.local] as const),
    );
  }
  const tracks = clip.transform_tracks.map(cloneTrack);
  const trackByNode = new Map(tracks.map((track) => [track.node, track] as const));

  for (const node of allowed) {
    const transform = transforms.get(node);
    if (!transform) {
      fail("unknown_node", `Node "${node}" is not part of pose "${pose.id}".`, {
        pose: pose.id,
        node,
      });
    }
    assertTransform(transform, node);
    let stamped = transform;
    if (currentLocals) {
      const current = currentLocals.get(node);
      if (!current) {
        fail("missing_sample_node", `Sample does not contain node "${node}".`, {
          node,
        });
      }
      stamped = relativePoseTransform(document, current, transform, node);
    }
    let track = trackByNode.get(node);
    if (!track) {
      track = { node, translation: [], rotation: [], scale: [], shear: [] };
      tracks.push(track);
      trackByNode.set(node, track);
    }
    if (writes.translation)
      stampVec2(
        track.translation,
        input,
        node,
        "translation",
        stamped.translation,
        interpolation,
      );
    if (writes.rotation)
      stampScalar(
        track.rotation,
        input,
        node,
        "rotation",
        stamped.rotation_rad,
        interpolation,
      );
    if (writes.scale)
      stampVec2(
        track.scale,
        input,
        node,
        "scale",
        stamped.scale,
        interpolation,
      );
    if (writes.shear) {
      track.shear ??= [];
      stampVec2(
        track.shear,
        input,
        node,
        "shear",
        stamped.shear ?? { x: 0, y: 0 },
        interpolation,
      );
    }
  }

  const nextClip: Clip = { ...clip, transform_tracks: tracks };
  return {
    ...document,
    clips: document.clips.map((item) =>
      item.id === clip.id ? nextClip : cloneClip(item),
    ),
  };
}

/** Canonical single-edit envelope for any pose operation result. */
export function poseDocumentCommand(
  document: AnimDocument,
): ReplaceDocumentCommand {
  return { type: "replace_document", document };
}
