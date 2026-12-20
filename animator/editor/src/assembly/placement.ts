// Manual layered-assembly placement, reassignment and stacking plans.
//
// Every control of the assembly panel leaves this module as one typed document
// command or one problem sentence. Nothing here imports React, the DOM, the
// renderer or a session, so the arithmetic the store applies and the refusals
// it enforces can be asserted headlessly.
//
// The placement numbers are the ones a packed atlas record stores: the
// untrimmed source in pixels, the pivot in source pixels, whole clockwise
// quarter turns and the rig units one source pixel spans. The store derives the
// displayed size and the pivot offset, so trimming and turning change the
// region, the size and the rotation while the visible artwork keeps its place.
// A separate PNG is the same arithmetic with the whole image as its cell and no
// turn. A pivot edit writes only that attachment: no clip track, key, lock or
// other slot changes, so the current pose stays exactly as sampled.

import type {
  CreateImageAttachmentCommand,
  SetAttachmentSlotCommand,
  SetImageAttachmentPlacementCommand,
  SetImageAttachmentRegionCommand,
  SetSlotDrawOrderCommand,
} from "../session/commands";
import type { AnimDocument, Attachment, Slot } from "../session/types";

/** One page-cell rectangle in source pixels: x, y, width, height. */
export type PlacementRegion = readonly [number, number, number, number];

export type PlacementSource = {
  readonly width: number;
  readonly height: number;
};

export type PlacementPivot = {
  readonly x: number;
  readonly y: number;
};

/** Source-space numbers one placement is described by. */
export type SourcePlacement = {
  readonly source: PlacementSource;
  readonly pivot: PlacementPivot;
  /** Clockwise packing quarter turns; may be any multiple of 90. */
  readonly turns: number;
  /** Rig units one source pixel spans. */
  readonly scale: number;
  /** Visible page cell, or null for the whole untrimmed source. */
  readonly region: PlacementRegion | null;
};

/** Displayed size, pivot offset and rotation the store derives. */
export type PlacementGeometry = {
  readonly size: { readonly x: number; readonly y: number };
  readonly offset: { readonly x: number; readonly y: number };
  readonly rotation_rad: number;
};

export type PlacementTarget = SourcePlacement & {
  readonly slot: string;
  readonly attachment: string;
};

export type PlacedAttachment = SourcePlacement & {
  readonly slot: string;
  readonly id: string;
  readonly name: string;
  readonly asset: string;
};

export type Planned<T> = { readonly command: T } | { readonly problem: string };

/** Interface languages the panel can print one problem in. */
export type ProblemLanguage = "en" | "ru";

/** One sentence in the interface language; English stays the default. */
function say(language: ProblemLanguage, en: string, ru: string): string {
  return language === "ru" ? ru : en;
}

const U16_MAX = 65535;

/** Normalize a turn count into `0..360`, keeping non-quarters visible. */
export function wrapTurns(turns: number): number {
  if (!Number.isFinite(turns)) return Number.NaN;
  return ((turns % 360) + 360) % 360;
}

/** The nearest whole clockwise quarter turn of one rotation. */
export function turnsOf(rotation_rad: number): number {
  if (!Number.isFinite(rotation_rad)) return 0;
  const degrees = (rotation_rad * 180) / Math.PI;
  const quarter = ((Math.round(degrees / 90) % 4) + 4) % 4;
  return quarter * 90;
}

/** Default rig units per source pixel for one document's pixel density. */
export function defaultScale(pixels_per_unit: number): number {
  return pixels_per_unit > 0 && Number.isFinite(pixels_per_unit)
    ? 1 / pixels_per_unit
    : 1;
}

/** The pivot in source pixels an existing offset and size describe. */
export function pivotOf(
  offset: { readonly x: number; readonly y: number },
  source: PlacementSource,
  scale: number,
): PlacementPivot {
  return {
    x: source.width / 2 - offset.x / scale,
    y: offset.y / scale + source.height / 2,
  };
}

/** Source extent a turned cell is cut from: a quarter swaps width and height. */
export function sourceExtent(
  source: PlacementSource,
  turns: number,
): PlacementSource {
  const quarter = wrapTurns(turns);
  return quarter === 90 || quarter === 270
    ? { width: source.height, height: source.width }
    : { width: source.width, height: source.height };
}

/**
 * The first reason the store would refuse these numbers, or null.
 *
 * The checks mirror the document crate: positive whole-pixel source, a finite
 * positive scale, a finite pivot, a whole quarter turn, a page cell with area
 * inside the source-pixel range, a visible cell that fits the turned source
 * extent and a resulting displayed size that stays finite and positive.
 */
export function placementProblem(
  placement: SourcePlacement,
  language: ProblemLanguage = "en",
): string | null {
  const { source, pivot, scale, region } = placement;
  if (
    !Number.isInteger(source.width) ||
    !Number.isInteger(source.height) ||
    source.width <= 0 ||
    source.height <= 0 ||
    source.width > U16_MAX ||
    source.height > U16_MAX
  )
    return say(
      language,
      "Source width and height must be positive whole pixels up to 65535.",
      "Ширина и высота источника должны быть целыми положительными пикселями до 65535.",
    );
  if (!Number.isFinite(scale) || scale <= 0)
    return say(
      language,
      "Scale must be a finite number of rig units per pixel greater than zero.",
      "Масштаб должен быть конечным числом единиц проекта на пиксель больше нуля.",
    );
  if (!Number.isFinite(pivot.x) || !Number.isFinite(pivot.y))
    return say(
      language,
      "Pivot must be a finite point in source pixels.",
      "Пивот должен быть конечной точкой в пикселях источника.",
    );
  const turns = wrapTurns(placement.turns);
  if (!Number.isFinite(turns) || turns % 90 !== 0)
    return say(
      language,
      "Turn must be a whole clockwise quarter: 0, 90, 180 or 270 degrees.",
      "Поворот должен быть целой четвертью по часовой стрелке: 0, 90, 180 или 270 градусов.",
    );
  if (region) {
    const [x, y, width, height] = region;
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      !Number.isInteger(width) ||
      !Number.isInteger(height)
    )
      return say(
        language,
        "Region must be whole source pixels.",
        "Область должна быть задана целыми пикселями источника.",
      );
    if (width <= 0 || height <= 0)
      return say(
        language,
        "Region width and height must be greater than zero.",
        "Ширина и высота области должны быть больше нуля.",
      );
    if (x < 0 || y < 0 || x + width > U16_MAX || y + height > U16_MAX)
      return say(
        language,
        "Region leaves the source-pixel coordinate range.",
        "Область выходит за диапазон координат источника.",
      );
    const extent = sourceExtent(source, turns);
    if (width > extent.width || height > extent.height)
      return say(
        language,
        `A ${width}x${height} cell does not fit the ${extent.width}x${extent.height} ${turns ? "turned " : ""}source extent.`,
        `Ячейка ${width}x${height} не помещается в ${turns ? "повёрнутый " : ""}источник ${extent.width}x${extent.height}.`,
      );
  }
  const geometry = placementGeometry(placement);
  if (
    !Number.isFinite(geometry.size.x) ||
    !Number.isFinite(geometry.size.y) ||
    geometry.size.x <= 0 ||
    geometry.size.y <= 0
  )
    return say(
      language,
      "Placement would give a non-positive displayed size.",
      "Размещение дало бы неположительный отображаемый размер.",
    );
  if (!Number.isFinite(geometry.offset.x) || !Number.isFinite(geometry.offset.y))
    return say(
      language,
      "Placement would give a non-finite pivot offset.",
      "Размещение дало бы бесконечное смещение пивота.",
    );
  return null;
}

/**
 * The displayed size, pivot offset and rotation these source numbers describe.
 *
 * The offset is measured from the untrimmed source centre with the document y
 * flip, exactly like a packed atlas record, so trimming and turning never move
 * the visible artwork.
 */
export function placementGeometry(placement: SourcePlacement): PlacementGeometry {
  const { source, pivot, scale } = placement;
  const turns = wrapTurns(placement.turns);
  const visible = placement.region
    ? { width: placement.region[2], height: placement.region[3] }
    : source;
  return {
    size: { x: visible.width * scale, y: visible.height * scale },
    offset: {
      x: (source.width / 2 - pivot.x) * scale,
      y: (pivot.y - source.height / 2) * scale,
    },
    rotation_rad: (turns * Math.PI) / 180,
  };
}

/** Replace one existing attachment's placement with these numbers. */
export function placementCommand(
  target: PlacementTarget,
  language: ProblemLanguage = "en",
): Planned<SetImageAttachmentPlacementCommand> {
  const problem = placementProblem(target, language);
  if (problem) return { problem };
  return {
    command: {
      type: "set_image_attachment_placement",
      slot: target.slot,
      attachment: target.attachment,
      region: target.region ? [...target.region] : null,
      source: [target.source.width, target.source.height],
      pivot: [target.pivot.x, target.pivot.y],
      turns: wrapTurns(target.turns),
      scale: target.scale,
    },
  };
}

/** Create one image attachment already placed by these source numbers. */
export function createPlacedCommand(
  attachment: PlacedAttachment,
  language: ProblemLanguage = "en",
): Planned<CreateImageAttachmentCommand> {
  const problem = placementProblem(attachment, language);
  if (problem) return { problem };
  const geometry = placementGeometry(attachment);
  return {
    command: {
      type: "create_image_attachment",
      slot: attachment.slot,
      id: attachment.id,
      name: attachment.name,
      asset: attachment.asset,
      region: attachment.region ? [...attachment.region] : null,
      pivot: {
        offset: { x: geometry.offset.x, y: geometry.offset.y },
        rotation_rad: geometry.rotation_rad,
      },
      size: { x: geometry.size.x, y: geometry.size.y },
    },
  };
}

/** A free attachment id for one asset in one slot, never shadowing an existing one. */
export function nextAttachmentId(
  doc: AnimDocument,
  slot: string,
  asset: string,
): string {
  const taken = new Set(
    doc.skins.flatMap((skin) =>
      skin.slots.flatMap((group) => group.attachments.map((entry) => entry.id)),
    ),
  );
  const base = `${slot}.${asset}`.replace(/[^A-Za-z0-9_.:\-]/g, "_");
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}.${i}`)) i++;
  return `${base}.${i}`;
}

/** Slots in draw order: lowest first, and the document order breaks ties. */
export function slotOrder(doc: AnimDocument): string[] {
  return doc.slots
    .map((slot, index) => ({ slot, index }))
    .sort(
      (left, right) =>
        left.slot.draw_order - right.slot.draw_order || left.index - right.index,
    )
    .map(({ slot }) => slot.id);
}

/**
 * A new order after moving one slot by `delta` places, or null when nothing
 * moves. Both directions clamp at the ends, so a repeated click is never an
 * accidental duplicate or a partial list.
 */
export function reorderSlots(
  doc: AnimDocument,
  slot: string,
  delta: number,
): string[] | null {
  const order = slotOrder(doc);
  const index = order.indexOf(slot);
  if (index < 0 || delta === 0) return null;
  const target = Math.min(order.length - 1, Math.max(0, index + delta));
  if (target === index) return null;
  const next = [...order];
  next.splice(index, 1);
  next.splice(target, 0, slot);
  return next;
}

/** The first reason the store would refuse this order, or null. */
export function drawOrderProblem(
  doc: AnimDocument,
  order: readonly string[],
  language: ProblemLanguage = "en",
): string | null {
  const known = new Set(doc.slots.map((slot) => slot.id));
  const seen = new Set<string>();
  for (const id of order) {
    if (!known.has(id)) return say(language, `Unknown slot ${id}.`, `Неизвестный слот ${id}.`);
    if (seen.has(id))
      return say(
        language,
        `Slot ${id} is named twice; name every slot exactly once.`,
        `Слот ${id} указан дважды; назовите каждый слот ровно один раз.`,
      );
    seen.add(id);
  }
  const missing = doc.slots.find((slot) => !seen.has(slot.id));
  if (missing)
    return say(
      language,
      `Slot ${missing.id} is missing; name every slot in the document.`,
      `Слот ${missing.id} отсутствует; назовите каждый слот документа.`,
    );
  return null;
}

/** Assign dense draw order from one ordered list of every slot. */
export function drawOrderCommand(
  doc: AnimDocument,
  order: readonly string[],
  language: ProblemLanguage = "en",
): Planned<SetSlotDrawOrderCommand> {
  const problem = drawOrderProblem(doc, order, language);
  if (problem) return { problem };
  return { command: { type: "set_slot_draw_order", order: [...order] } };
}

function findOwnedAttachment(
  doc: AnimDocument,
  attachment: string,
): { owner: string; entry: Attachment } | null {
  for (const skin of doc.skins)
    for (const group of skin.slots) {
      const entry = group.attachments.find((candidate) => candidate.id === attachment);
      if (entry) return { owner: group.slot, entry };
    }
  return null;
}

/** The first reason the store would refuse moving this attachment, or null. */
export function reassignProblem(
  doc: AnimDocument,
  slot: string,
  attachment: string,
  targetSlot: string,
  language: ProblemLanguage = "en",
): string | null {
  if (!doc.slots.some((entry) => entry.id === slot))
    return say(language, `Unknown slot ${slot}.`, `Неизвестный слот ${slot}.`);
  if (!doc.slots.some((entry) => entry.id === targetSlot))
    return say(language, `Unknown slot ${targetSlot}.`, `Неизвестный слот ${targetSlot}.`);
  if (slot === targetSlot)
    return say(
      language,
      `Attachment ${attachment} already lives in slot ${targetSlot}.`,
      `Вложение ${attachment} уже находится в слоте ${targetSlot}.`,
    );
  const owned = findOwnedAttachment(doc, attachment);
  if (!owned)
    return say(
      language,
      `Unknown attachment ${attachment}.`,
      `Неизвестное вложение ${attachment}.`,
    );
  if (owned.owner !== slot)
    return say(
      language,
      `Attachment ${attachment} belongs to slot ${owned.owner}, not ${slot}.`,
      `Вложение ${attachment} принадлежит слоту ${owned.owner}, а не ${slot}.`,
    );
  if (owned.entry.kind.kind === "linked_mesh")
    return say(
      language,
      `Attachment ${attachment} is a linked mesh; its source mesh has to stay in the same slot.`,
      `Вложение ${attachment} — связанный меш; его исходный меш должен оставаться в том же слоте.`,
    );
  const link = doc.skins
    .flatMap((skin) => skin.slots)
    .flatMap((group) => group.attachments)
    .find(
      (entry) =>
        entry.kind.kind === "linked_mesh" && entry.kind.source === attachment,
    );
  if (link)
    return say(
      language,
      `Attachment ${attachment} is the source of linked mesh ${link.id}; detach the link before moving it.`,
      `Вложение ${attachment} — источник связанного меша ${link.id}; отсоедините связь перед переносом.`,
    );
  const source = doc.slots.find((entry) => entry.id === slot);
  if (source?.default_attachment === attachment)
    return say(
      language,
      `Slot ${slot} defaults to attachment ${attachment}; pick another default before moving it.`,
      `Слот ${slot} по умолчанию содержит вложение ${attachment}; выберите другое вложение по умолчанию перед переносом.`,
    );
  const skin = doc.skins.find((entry) =>
    entry.slots.some((group) => group.slot === slot),
  );
  const target = skin?.slots.find((group) => group.slot === targetSlot);
  if (target?.attachments.some((entry) => entry.id === attachment))
    return say(
      language,
      `Attachment ${attachment} already exists in slot ${targetSlot}.`,
      `Вложение ${attachment} уже существует в слоте ${targetSlot}.`,
    );
  return null;
}

/** Move one attachment between two slots of its owning skin. */
export function reassignCommand(
  doc: AnimDocument,
  slot: string,
  attachment: string,
  targetSlot: string,
  language: ProblemLanguage = "en",
): Planned<SetAttachmentSlotCommand> {
  const problem = reassignProblem(doc, slot, attachment, targetSlot, language);
  if (problem) return { problem };
  return {
    command: {
      type: "set_attachment_slot",
      slot,
      attachment,
      target_slot: targetSlot,
    },
  };
}

export type PivotEdit = {
  readonly slot: string;
  readonly attachment: string;
  readonly offset: { readonly x: number; readonly y: number };
  readonly rotation_rad: number;
};

/** The first reason the store would refuse a pivot-only edit, or null. */
export function pivotProblem(edit: PivotEdit, language: ProblemLanguage = "en"): string | null {
  if (!Number.isFinite(edit.offset.x) || !Number.isFinite(edit.offset.y))
    return say(
      language,
      "Pivot offset must be a finite point in rig units.",
      "Смещение пивота должно быть конечной точкой в единицах проекта.",
    );
  if (!Number.isFinite(edit.rotation_rad))
    return say(
      language,
      "Pivot rotation must be a finite number of radians.",
      "Поворот пивота должен быть конечным числом радиан.",
    );
  return null;
}

/**
 * Move one image attachment's pivot offset and rotation while keeping its
 * region and displayed size exactly as they are.
 *
 * This is the pose-preserving edit: no clip track, key, slot or other
 * attachment changes, so the sampled pose stays the one on the stage and only
 * the artwork's registration around its joint moves.
 */
export function pivotCommand(
  edit: PivotEdit,
  language: ProblemLanguage = "en",
): Planned<SetImageAttachmentRegionCommand> {
  const problem = pivotProblem(edit, language);
  if (problem) return { problem };
  return {
    command: {
      type: "set_image_attachment_region",
      slot: edit.slot,
      attachment: edit.attachment,
      region: { type: "keep" },
      pivot: {
        offset: { x: edit.offset.x, y: edit.offset.y },
        rotation_rad: edit.rotation_rad,
      },
    },
  };
}

/** The image kind of an attachment, or null for any other artwork. */
export function imageKind(
  attachment: Attachment | undefined,
): { asset: string; region: PlacementRegion | null; size: { x: number; y: number } } | null {
  if (!attachment || attachment.kind.kind !== "image") return null;
  return {
    asset: attachment.kind.asset,
    region: attachment.kind.region ?? null,
    size: { ...attachment.kind.size },
  };
}

/** Slots of the active skin that carry this attachment id. */
export function slotHolding(doc: AnimDocument, skinId: string, attachment: string): Slot | null {
  const skin = doc.skins.find((entry) => entry.id === skinId);
  const group = skin?.slots.find((entry) =>
    entry.attachments.some((candidate) => candidate.id === attachment),
  );
  return doc.slots.find((entry) => entry.id === group?.slot) ?? null;
}

/**
 * The slot and existing attachment the panel opens on: the first slot in draw
 * order that already carries artwork, preferring its declared default attachment.
 */
export function currentSelection(
  doc: AnimDocument,
  skinId: string,
  order: readonly string[],
): { slot: string; attachment: string } {
  const skin = doc.skins.find((entry) => entry.id === skinId);
  for (const slotId of order) {
    const slot = doc.slots.find((entry) => entry.id === slotId);
    const attachments =
      skin?.slots.find((group) => group.slot === slotId)?.attachments ?? [];
    if (!attachments.length) continue;
    const preferred =
      slot?.default_attachment &&
      attachments.some((entry) => entry.id === slot.default_attachment)
        ? slot.default_attachment
        : attachments.find((entry) => entry.kind.kind === "image")?.id ??
          attachments[0].id;
    return { slot: slotId, attachment: preferred };
  }
  return { slot: order[0] ?? "", attachment: "" };
}

/**
 * Pivot position inside one cropped part, in the displayed orientation after
 * the placement's clockwise quarter turns. Width and height are the displayed
 * crop extent; `inside` says whether the pivot lands on the visible cell.
 */
export function previewPivot(
  pivot: { readonly x: number; readonly y: number },
  crop: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  turns: number,
): { x: number; y: number; width: number; height: number; inside: boolean } {
  const { width: w, height: h } = crop;
  const localX = pivot.x - crop.x;
  const localY = pivot.y - crop.y;
  const angle = wrapTurns(turns);
  let x = localX;
  let y = localY;
  let width = w;
  let height = h;
  if (angle === 90) {
    width = h;
    height = w;
    x = h - localY;
    y = localX;
  } else if (angle === 180) {
    x = w - localX;
    y = h - localY;
  } else if (angle === 270) {
    width = h;
    height = w;
    x = localY;
    y = w - localX;
  }
  return {
    x,
    y,
    width,
    height,
    inside: x >= 0 && x <= width && y >= 0 && y <= height,
  };
}
