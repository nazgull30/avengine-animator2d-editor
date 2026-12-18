import type { AnimDocument, AttachmentKind } from "./session/types";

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
