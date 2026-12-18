import type { Constraint } from "../session/types";
import type { StackCommand } from "../session/commands";
import type { StackIntent } from "./Stack";
import { modifierLabels } from "./defaults";

type Mutation = Extract<StackIntent, { type: "add" | "patch" | "move" | "delete" | "setKey" | "removeKey" | "setPathKey" | "removePathKey" | "setPathDeformKey" | "removePathDeformKey" | "bake" | "matchPose" }>;

export function addConstraint(entries: readonly Constraint[], kind: Constraint["kind"], name: string, blend: number): StackCommand {
  const ids = new Set(entries.map(c => c.id));
  let i = 1;
  while (ids.has(`${kind.kind}_${i}`)) i++;
  return { type: "add_constraint", id: `${kind.kind}_${i}`, enabled: true, name, blend, kind };
}

export function stackCommand(entries: readonly Constraint[], intent: Mutation): StackCommand {
  switch (intent.type) {
    case "matchPose": return {
      type: intent.to === "fk" ? "switch_two_bone_ik_to_fk" : "switch_two_bone_fk_to_ik",
      clip: intent.clipId, constraint: intent.id, time_s: intent.time_s,
    };
    case "bake": return { type: "bake_modifiers", clip: intent.clipId, fps: intent.fps };
    case "add": return addConstraint(entries, intent.kind, modifierLabels[intent.kind.kind], 1);
    case "patch": return { type: "update_constraint", id: intent.id, ...intent.changes };
    case "move": return { type: "move_constraint", id: intent.id, direction: intent.direction };
    case "delete": return { type: "delete_constraint", id: intent.id };
    case "setKey": return { type: "set_influence_key", clip: intent.clipId, constraint: intent.id, ...intent.key };
    case "removeKey": return { type: "remove_influence_key", clip: intent.clipId, constraint: intent.id, time_s: intent.time_s };
    case "setPathKey": return { type: "set_path_key", clip: intent.clipId, constraint: intent.id, channel: intent.channel, ...intent.key };
    case "removePathKey": return { type: "remove_path_key", clip: intent.clipId, constraint: intent.id, channel: intent.channel, time_s: intent.time_s };
    case "setPathDeformKey": return { type: "set_path_deform_key", clip: intent.clipId, constraint: intent.id, ...intent.key };
    case "removePathDeformKey": return { type: "remove_path_deform_key", clip: intent.clipId, constraint: intent.id, time_s: intent.time_s };
  }
}
