// Structured feedback for `animator_generate` walk cycles.
//
// This module is the single rule shared by the two MCP surfaces: the Node
// standalone tool layer (`standalone.mjs`) and the browser bridge
// (`editor/src/bridge/client.ts`). It reads only plain JSON values, so a
// document snapshot, a generated clip and the tool request are all it needs.
// Nothing here mutates an input, resolves a pose or re-implements the sampler.
//
// A generated walk cycle keys skeleton nodes. When an enabled IK constraint
// solves a bound chain onto a target that keeps its document pose, the sampler
// overwrites the authored channel and the sampled limb never moves, while the
// generator still reports success. The entries below name that conflict and the
// target a correction should key instead; the clip is still generated, so this
// is feedback rather than a rejection.

/** Binding roles in the order `generate_walk_cycle_clip` authors them. */
export const WALK_BINDING_ROLES = [
  "left_leg",
  "right_leg",
  "left_arm",
  "right_arm",
  "torso",
];

/** Warning code carried by every entry this module produces. */
export const IK_FEEDBACK_CODE = "ik_overrides_generated_binding";

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const chainOf = (solved) => {
  if (solved.kind === "ik" && Array.isArray(solved.chain)) return solved.chain;
  if (solved.kind === "two_bone_ik") {
    return [solved.root, solved.mid, solved.tip];
  }
  return [];
};

/**
 * Advisory feedback for one generated walk clip whose authored channels an
 * enabled IK constraint re-solves.
 *
 * One entry per binding whose generated track lies on an IK chain while the
 * constraint target keeps its document pose. Each entry names the binding, the
 * authored node and channels, the constraint and the target to key instead.
 * Disabled constraints, zero-blend constraints, chains the clip does not key
 * and targets the clip moves (itself or through an ancestor) are ignored, so an
 * ordinary walk or unrelated IK stays silent.
 *
 * @param {string} kind generator kind reported by the tool (`walk_cycle` only)
 * @param {unknown} request the closed generator request
 * @param {unknown} clip the generated clip as plain JSON
 * @param {unknown} document the loaded document as plain JSON
 * @returns {Array<{
 *   severity: "warning",
 *   code: string,
 *   binding: string,
 *   node: string,
 *   channels: string[],
 *   constraint: string,
 *   target: string,
 *   message: string,
 * }>}
 */
export function walkCycleFeedback(kind, request, clip, document) {
  if (kind !== "walk_cycle") return [];
  if (!isRecord(request) || !isRecord(request.bindings)) return [];
  if (!isRecord(clip) || !isRecord(document)) return [];

  const nodes = isRecord(document.skeleton) && Array.isArray(document.skeleton.nodes)
    ? document.skeleton.nodes
    : [];
  const parentOf = new Map(
    nodes.filter(isRecord).map((node) => [node.id, node.parent ?? null]),
  );

  const authored = new Map();
  for (const track of Array.isArray(clip.transform_tracks) ? clip.transform_tracks : []) {
    if (!isRecord(track) || typeof track.node !== "string") continue;
    const channels = ["translation", "rotation", "scale"].filter(
      (channel) => Array.isArray(track[channel]) && track[channel].length > 0,
    );
    if (channels.length > 0) authored.set(track.node, channels);
  }

  // The target keeps its document pose unless the clip moves it or one of its
  // ancestors, so a keyed target (or a target under a keyed bone) is a real
  // correction and must not be reported.
  const movedByClip = (node) => {
    for (let id = node; typeof id === "string"; id = parentOf.get(id) ?? null) {
      if (authored.has(id)) return true;
    }
    return false;
  };

  const constraints = Array.isArray(document.constraints) ? document.constraints : [];
  const feedback = [];
  for (const role of WALK_BINDING_ROLES) {
    const node = request.bindings[role];
    if (typeof node !== "string" || !authored.has(node)) continue;
    for (const constraint of constraints) {
      if (!isRecord(constraint) || constraint.enabled !== true) continue;
      if (!(typeof constraint.blend === "number" && constraint.blend > 0)) continue;
      const solved = constraint.kind;
      if (!isRecord(solved)) continue;
      const target = solved.target;
      if (typeof target !== "string" || !chainOf(solved).includes(node)) continue;
      if (movedByClip(target)) continue;
      const channels = authored.get(node);
      const constraintId = constraint.id ?? "";
      feedback.push({
        severity: "warning",
        code: IK_FEEDBACK_CODE,
        binding: role,
        node,
        channels,
        constraint: constraintId,
        target,
        message:
          `${kind} binding ${role} keys ${node} ${channels.join("/")}, but enabled IK constraint ` +
          `${constraintId} re-solves that chain onto ${target}; key ${target} instead.`,
      });
    }
  }
  return feedback;
}
