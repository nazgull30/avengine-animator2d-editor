// Helpers for the additive `animator_reach` tool.
//
// The tool composes the existing legacy document tools: one `animator_inspect`
// snapshot, one atomic `animator_apply` `replace_document` batch that adds an
// IK constraint and its document-space target node, then one `animator_sample`
// over the runtime that evaluates the solved chain. Nothing here implements a
// solver; it validates the closed request, builds the target document and reads
// the evaluated tip and residual from the runtime sample.

/** The additive MCP tool name. */
export const REACH_TOOL_NAME = "animator_reach";

const ALLOWED = [
  "base_revision",
  "chain",
  "target",
  "clip",
  "pose",
  "skin",
  "time_s",
  "pole",
  "iterations",
  "tolerance",
];

/** A closed-request or document refusal that carries a stable error code. */
export class ReachError extends Error {
  constructor(code, message, path) {
    super(message);
    this.name = "ReachError";
    this.code = code;
    if (path !== undefined) this.path = path;
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value, path) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ReachError("invalid_argument", `${path} must be a finite number`, path);
  }
  return value;
}

function vec2(value, path) {
  if (!isPlainObject(value)) {
    throw new ReachError("invalid_argument", `${path} must be an object with x and y`, path);
  }
  for (const key of Object.keys(value)) {
    if (key !== "x" && key !== "y") {
      throw new ReachError("invalid_argument", `${path} has unknown field ${key}`, `${path}.${key}`);
    }
  }
  if (!Object.hasOwn(value, "x") || !Object.hasOwn(value, "y")) {
    throw new ReachError("invalid_argument", `${path} requires x and y`, path);
  }
  return { x: finiteNumber(value.x, `${path}.x`), y: finiteNumber(value.y, `${path}.y`) };
}

function optionalId(value, path) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new ReachError("invalid_argument", `${path} must be a string or null`, path);
  }
  return value;
}

/**
 * Validate the closed argument object of `animator_reach`.
 *
 * @param {unknown} args Raw MCP tool arguments.
 * @returns {object} Parsed request with defaults applied.
 */
export function parseReachArguments(args) {
  if (!isPlainObject(args)) {
    throw new ReachError("invalid_argument", "arguments must be an object");
  }
  for (const key of Object.keys(args)) {
    if (!ALLOWED.includes(key)) {
      throw new ReachError(
        "invalid_argument",
        `unknown argument ${key}; allowed: ${ALLOWED.join(", ")}`,
        `arguments.${key}`,
      );
    }
  }
  if (!Object.hasOwn(args, "base_revision")) {
    throw new ReachError("invalid_argument", "base_revision is required", "arguments.base_revision");
  }
  const baseRevision = args.base_revision;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) {
    throw new ReachError(
      "invalid_argument",
      "base_revision must be a non-negative integer",
      "arguments.base_revision",
    );
  }
  if (!Object.hasOwn(args, "chain")) {
    throw new ReachError("invalid_argument", "chain is required", "arguments.chain");
  }
  if (!Array.isArray(args.chain) || args.chain.length === 0) {
    throw new ReachError("invalid_argument", "chain must be a non-empty array", "arguments.chain");
  }
  if (args.chain.length > 64) {
    throw new ReachError("invalid_argument", "chain must have at most 64 nodes", "arguments.chain");
  }
  const chain = args.chain.map((id, index) => {
    if (typeof id !== "string") {
      throw new ReachError(
        "invalid_argument",
        `chain entry ${index} must be a string`,
        `arguments.chain[${index}]`,
      );
    }
    return id;
  });
  if (!Object.hasOwn(args, "target")) {
    throw new ReachError("invalid_argument", "target is required", "arguments.target");
  }
  const target = vec2(args.target, "arguments.target");
  const pole =
    Object.hasOwn(args, "pole") && args.pole !== undefined && args.pole !== null
      ? vec2(args.pole, "arguments.pole")
      : null;
  let iterations = 32;
  if (Object.hasOwn(args, "iterations") && args.iterations !== undefined && args.iterations !== null) {
    const value = args.iterations;
    if (!Number.isSafeInteger(value) || value < 1 || value > 1024) {
      throw new ReachError(
        "invalid_argument",
        "iterations must be an integer from 1 to 1024",
        "arguments.iterations",
      );
    }
    iterations = value;
  }
  let tolerance = 0.001;
  if (Object.hasOwn(args, "tolerance") && args.tolerance !== undefined && args.tolerance !== null) {
    tolerance = finiteNumber(args.tolerance, "arguments.tolerance");
    if (tolerance <= 0) {
      throw new ReachError("invalid_argument", "tolerance must be positive", "arguments.tolerance");
    }
  }
  const clip = optionalId(args.clip, "arguments.clip");
  const pose = optionalId(args.pose, "arguments.pose");
  if (!Object.hasOwn(args, "skin") || typeof args.skin !== "string") {
    throw new ReachError("invalid_argument", "skin is required and must be a string", "arguments.skin");
  }
  if (!Object.hasOwn(args, "time_s")) {
    throw new ReachError("invalid_argument", "time_s is required", "arguments.time_s");
  }
  const timeS = finiteNumber(args.time_s, "arguments.time_s");
  return {
    base_revision: baseRevision,
    chain,
    target,
    pole,
    iterations,
    tolerance,
    clip,
    pose,
    skin: args.skin,
    time_s: timeS,
  };
}

function freshId(existing, base) {
  if (!existing.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}_${suffix}`;
    if (!existing.has(candidate)) return candidate;
  }
}

/**
 * Find the single skeleton root that parents the new target node.
 *
 * @param {object} document Snapshot document.
 * @returns {{id: string}} Root node identity.
 */
export function findReachRoot(document) {
  if (!isPlainObject(document) || !isPlainObject(document.skeleton) || !Array.isArray(document.skeleton.nodes)) {
    throw new ReachError("invalid_argument", "document has no skeleton nodes", "document");
  }
  const roots = document.skeleton.nodes.filter((node) => isPlainObject(node) && node.parent === null);
  if (roots.length !== 1 || typeof roots[0].id !== "string") {
    throw new ReachError("invalid_argument", "document must have exactly one skeleton root", "document");
  }
  return roots[0];
}

/** Read one root node's world affine from a runtime sample. */
export function sampleNodeWorld(sample, nodeId) {
  if (!isPlainObject(sample) || !Array.isArray(sample.nodes)) {
    throw new ReachError("invalid_argument", "runtime sample has no nodes", "sample");
  }
  const node = sample.nodes.find((entry) => entry?.id === nodeId);
  const world = node?.world;
  if (!isPlainObject(world)) {
    throw new ReachError("invalid_argument", `runtime sample is missing node ${nodeId}`, "sample");
  }
  for (const key of ["tx", "ty", "m11", "m12", "m21", "m22"]) {
    finiteNumber(world[key], `sample.${nodeId}.world.${key}`);
  }
  return world;
}

/** Map a document-space point into one affine frame, refusing singular frames. */
export function pointInLocalFrame(world, point) {
  const determinant = world.m11 * world.m22 - world.m12 * world.m21;
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= 1e-12) {
    throw new ReachError("invalid_argument", "skeleton root frame is not invertible", "document");
  }
  const dx = point.x - world.tx;
  const dy = point.y - world.ty;
  return {
    x: (world.m22 * dx - world.m12 * dy) / determinant,
    y: (-world.m21 * dx + world.m11 * dy) / determinant,
  };
}

/**
 * Validate one parsed reach request against the snapshot document.
 *
 * Returns the root and chain details that the dry root sample and the edit
 * builder need; a refusal throws before any tool call writes the store.
 *
 * @param {object} document Snapshot document.
 * @param {object} request Parsed reach request.
 * @returns {{root: object, tip: object, length: number, target_node: string, constraint: string}}
 */
export function validateReachDocument(document, request) {
  if (!isPlainObject(document) || !isPlainObject(document.skeleton) || !Array.isArray(document.skeleton.nodes)) {
    throw new ReachError("invalid_argument", "document has no skeleton nodes", "document");
  }
  const nodes = document.skeleton.nodes;
  const byId = new Map();
  for (const node of nodes) {
    if (isPlainObject(node) && typeof node.id === "string") byId.set(node.id, node);
  }
  const chainNodes = [];
  for (const [index, id] of request.chain.entries()) {
    const node = byId.get(id);
    if (node === undefined) {
      throw new ReachError("unknown_id", `unknown node ${id}`, `arguments.chain[${index}]`);
    }
    if (chainNodes.includes(node)) {
      throw new ReachError(
        "invalid_argument",
        `IK chain duplicates node ${id}`,
        `arguments.chain[${index}]`,
      );
    }
    if (index > 0 && node.parent !== chainNodes[index - 1].id) {
      throw new ReachError(
        "invalid_argument",
        `IK chain must be contiguous parent-to-child root-to-tip; ${id} is not a child of ${chainNodes[index - 1].id}`,
        `arguments.chain[${index}]`,
      );
    }
    chainNodes.push(node);
  }
  const root = findReachRoot(document);
  const rootIndex = request.chain.indexOf(root.id);
  if (rootIndex !== -1) {
    throw new ReachError(
      "invalid_argument",
      `IK chain may not include the skeleton root ${root.id}`,
      `arguments.chain[${rootIndex}]`,
    );
  }
  if (!Array.isArray(document.skins) || !document.skins.some((skin) => skin?.id === request.skin)) {
    throw new ReachError("unknown_id", `unknown skin ${request.skin}`, "arguments.skin");
  }
  if (request.clip !== null) {
    if (!Array.isArray(document.clips) || !document.clips.some((clip) => clip?.id === request.clip)) {
      throw new ReachError("unknown_id", `unknown clip ${request.clip}`, "arguments.clip");
    }
  }
  if (request.pose !== null) {
    if (!Array.isArray(document.poses) || !document.poses.some((pose) => pose?.id === request.pose)) {
      throw new ReachError("unknown_id", `unknown pose ${request.pose}`, "arguments.pose");
    }
  }
  const constraints = Array.isArray(document.constraints) ? document.constraints : [];
  const nodeIds = new Set(nodes.map((node) => node.id));
  const constraintIds = new Set(constraints.map((constraint) => constraint?.id));
  const tip = chainNodes[chainNodes.length - 1];
  const length =
    typeof tip.length === "number" && Number.isFinite(tip.length) ? tip.length : 0;
  return {
    root,
    tip,
    length,
    target_node: freshId(nodeIds, "ik_target"),
    constraint: freshId(constraintIds, "ik_reach"),
  };
}

/**
 * Build the replaced document that adds one target node and one IK constraint.
 *
 * The original document is never mutated. The validated snapshot and request
 * come from `validateReachDocument`; the new target node is parented to the
 * single skeleton root at `rootLocal`, so its sampled world equals the target.
 *
 * @param {object} document Snapshot document.
 * @param {object} request Parsed reach request.
 * @param {{root: object, tip: object, length: number, target_node: string, constraint: string}} validated Validation result.
 * @param {{x: number, y: number}} rootLocal Target position in the root frame.
 * @returns {{document: object, constraint: string, target_node: string, node: string, length: number}}
 */
export function buildReachEdit(document, request, validated, rootLocal) {
  if (!isPlainObject(rootLocal)) {
    throw new ReachError("invalid_argument", "target position in the root frame is missing", "arguments.target");
  }
  finiteNumber(rootLocal.x, "arguments.target.x");
  finiteNumber(rootLocal.y, "arguments.target.y");
  const transform = {
    translation: { x: rootLocal.x, y: rootLocal.y },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  };
  const working = structuredClone(document);
  working.skeleton.nodes.push({
    id: validated.target_node,
    name: "",
    parent: validated.root.id,
    rest: structuredClone(transform),
    local: structuredClone(transform),
    length: null,
  });
  if (!Array.isArray(working.constraints)) working.constraints = [];
  working.constraints.push({
    id: validated.constraint,
    name: "",
    enabled: true,
    blend: 1,
    kind: {
      kind: "ik",
      chain: [...request.chain],
      target: validated.target_node,
      iterations: request.iterations,
      tolerance: request.tolerance,
      pole: request.pole === null ? null : { x: request.pole.x, y: request.pole.y },
    },
  });
  return {
    document: working,
    constraint: validated.constraint,
    target_node: validated.target_node,
    node: validated.tip.id,
    length: validated.length,
  };
}

/** Extract the evaluated tip position and residual from one runtime sample. */
export function evaluateReachSample(sample, request, edit) {
  const world = sampleNodeWorld(sample, edit.node);
  const length = edit.length;
  const position = {
    x: world.m11 * length + world.tx,
    y: world.m21 * length + world.ty,
  };
  const residual = Math.hypot(position.x - request.target.x, position.y - request.target.y);
  return {
    position,
    target: { x: request.target.x, y: request.target.y },
    residual,
    reached: residual <= request.tolerance,
  };
}

