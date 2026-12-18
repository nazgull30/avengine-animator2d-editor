import type { Graphics } from "pixi.js";
import type { AnimDocument, AttachmentKind } from "./session/types";
import type { StageSample } from "./sampleStage";

import { influenceColor, weightColors } from "./renderer/overlays/weightColors.ts";

export { influenceColor, weightColors };

// The concrete source can be in an inactive skin, absent from the sample.
export function influenceTargets(doc: AnimDocument, skin: string) {
  const sources = new Map<string, Extract<AttachmentKind, { kind: "mesh" }>>();
  for (const { slots } of doc.skins) for (const { attachments } of slots) {
    for (const { id, kind } of attachments) if (kind.kind === "mesh") sources.set(id, kind);
  }
  return doc.skins.find(s => s.id === skin)?.slots.flatMap(s => s.attachments.flatMap(a => {
    const source = a.kind.kind === "linked_mesh" ? a.kind.source : a.id;
    const kind = sources.get(source);
    return kind?.bone_influences?.length ? [{ id: a.id, name: a.name, source, kind }] : [];
  })) ?? [];
}

export type InfluenceTarget = ReturnType<typeof influenceTargets>[number];

export function drawInfluence(view: Graphics, sample: StageSample, target: InfluenceTarget, bone: string, scale: number, painting = false) {
  const mesh = sample.meshes?.find(m => m.attachment === target.id && m.source_attachment === target.source);
  if (!mesh || !sample.slots.some(s => s.id === mesh.slot && s.visible)) return;
  const { kind } = target;
  const weights = kind.bone_influences.find(row => row.bone === bone)?.weights;
  if (!weights && !painting) return;
  const locked = new Set(kind.bone_weight_locks?.find(row => row.bone === bone)?.vertices);
  mesh.positions.forEach(({ x, y }, i) => {
    const r = 5 / scale;
    view.circle(x, -y, r).fill(influenceColor(weights?.[i] ?? 0)).stroke({ color: 0x10141b, width: 1 / scale });
    if (locked.has(i)) {
      view.rect(x - 1.5 * r, -y - 1.5 * r, 3 * r, 3 * r)
        .stroke({ color: 0x10141b, width: 4 / scale });
      view.rect(x - 1.5 * r, -y - 1.5 * r, 3 * r, 3 * r)
        .stroke({ color: 0xffffff, width: 2 / scale });
    }
  });
}
