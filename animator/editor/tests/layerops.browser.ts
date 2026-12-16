import {
  SessionError,
  createAnimatorSession,
  type AnimDocument,
  type AnimatorSession,
  type Sample,
  type Transform2d,
} from "../src/session/index";
import {
  LayerOpsError,
  assignClipMask,
  assignLayerMask,
  createLayer,
  createMask,
  editMask,
  layerDocumentCommand,
  removeLayer,
  removeMask,
  renameLayer,
  reorderLayer,
  setLayerLocked,
  setLayerVisible,
  type LayerOpsErrorCode,
} from "../src/layers/index";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function clone(document: AnimDocument): AnimDocument {
  return JSON.parse(JSON.stringify(document));
}

function expectLayerError(
  operation: () => unknown,
  code: LayerOpsErrorCode,
): LayerOpsError {
  try {
    operation();
  } catch (error) {
    check(error instanceof LayerOpsError, `expected LayerOpsError for ${code}`);
    check(error.code === code, `expected ${code}, got ${error.code}`);
    check(error.message.length > 0, "layer error has a message");
    return error;
  }
  throw Error(`expected ${code} failure`);
}

function expectSessionError(operation: () => unknown, code: string): SessionError {
  try {
    operation();
  } catch (error) {
    check(error instanceof SessionError, `expected SessionError for ${code}`);
    check(error.code === code, `expected ${code}, got ${error.code}`);
    return error;
  }
  throw Error(`expected ${code} failure`);
}

/** Apply one operation result as exactly one revisioned replace_document. */
function op(session: AnimatorSession, next: AnimDocument): AnimDocument {
  const before = session.revision;
  const revision = session.apply(before, layerDocumentCommand(next));
  check(revision === before + 1, "one replace_document advances one revision");
  return session.snapshot().document;
}

function layerIds(document: AnimDocument): string[] {
  return document.layers.map((layer) => layer.id);
}

function visibleSlots(sample: Sample): string[] {
  return sample.slots.filter((slot) => slot.visible).map((slot) => slot.id);
}

function drawableSlots(sample: Sample): string[] {
  return sample.drawables.map((drawable) => drawable.slot);
}

/** Unrelated document parts must never change because of a layer/mask edit. */
function assertUnrelatedUnchanged(
  before: AnimDocument,
  after: AnimDocument,
  label: string,
): void {
  for (const key of [
    "schema_version",
    "name",
    "units",
    "skeleton",
    "slots",
    "skins",
    "default_skin",
    "constraints",
    "clips",
    "poses",
  ] as const) {
    check(
      JSON.stringify(before[key]) === JSON.stringify(after[key]),
      `${label} leaves ${key} untouched`,
    );
  }
}

function unchanged<T>(operation: () => T, document: AnimDocument, label: string): T {
  const snapshot = JSON.stringify(document);
  const result = operation();
  check(
    JSON.stringify(document) === snapshot,
    `${label} does not mutate the input document`,
  );
  return result;
}

/** Local transforms are compared numerically: the sampler round-trips f64. */
function sameTransform(actual: Transform2d, expected: Transform2d, label: string): void {
  const tolerance = 1e-12;
  const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
  check(
    near(actual.translation.x, expected.translation.x) &&
      near(actual.translation.y, expected.translation.y) &&
      near(actual.rotation_rad, expected.rotation_rad) &&
      near(actual.scale.x, expected.scale.x) &&
      near(actual.scale.y, expected.scale.y),
    `${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`,
  );
}

/** Two layers with real slots, so layer order is observable in the drawables. */
function multiLayerOrbit(orbit: AnimDocument): AnimDocument {
  const document = clone(orbit);
  document.layers.push({
    id: "front",
    name: "Front",
    visible: true,
    locked: false,
    mask: null,
  });
  for (const slot of document.slots) {
    if (slot.id === "slot.head" || slot.id === "slot.chest") slot.layer = "front";
  }
  return document;
}

export async function test(orbitText: string, rigText: string) {
  const orbitSource = JSON.parse(orbitText) as AnimDocument;
  const rigSource = JSON.parse(rigText) as AnimDocument;

  // ---- Sample order: layers[] position is the primary draw sort key ----
  const ordered = await createAnimatorSession();
  const layered = multiLayerOrbit(orbitSource);
  check(ordered.loadJson(JSON.stringify(layered)) === 0, "multi-layer fixture loads");
  let document = ordered.snapshot().document;
  check(layerIds(document).join(",") === "body,front", "layer array order");
  const request = { clip: "wave", pose: null, skin: "orbit", time_s: 18 / 24 };
  const before = ordered.sample(request);
  const beforeOrder = drawableSlots(before);
  check(
    beforeOrder[beforeOrder.length - 1] === "slot.head" &&
      beforeOrder[beforeOrder.length - 2] === "slot.chest",
    "front layer slots draw last",
  );
  const moved = unchanged(
    () => reorderLayer(document, { layer: "front", index: 0 }),
    document,
    "reorderLayer",
  );
  check(layerIds(moved).join(",") === "front,body", "reorder moves to index 0");
  document = op(ordered, moved);
  const after = ordered.sample(request);
  const afterOrder = drawableSlots(after);
  check(
    afterOrder[0] === "slot.chest" && afterOrder[1] === "slot.head",
    "reordering layers changes the real drawable order",
  );
  check(
    afterOrder.length === beforeOrder.length,
    "reordering layers keeps every drawable",
  );
  check(ordered.undo(ordered.revision) === 2, "reorder undo revision");
  document = ordered.snapshot().document;
  check(layerIds(document).join(",") === "body,front", "reorder undo order");
  check(ordered.redo(ordered.revision) === 3, "reorder redo revision");
  document = ordered.snapshot().document;
  check(layerIds(document).join(",") === "front,body", "reorder redo order");
  expectLayerError(
    () => reorderLayer(document, { layer: "front", index: -1 }),
    "invalid_index",
  );
  expectLayerError(
    () => reorderLayer(document, { layer: "front", index: document.layers.length }),
    "invalid_index",
  );
  expectLayerError(
    () => reorderLayer(document, { layer: "front", index: 0.5 }),
    "invalid_index",
  );
  expectLayerError(
    () => reorderLayer(document, { layer: "nope", index: 0 }),
    "unknown_layer",
  );
  check(
    reorderLayer(document, { layer: "front", index: 0 }) === document,
    "reorder to the current position is a no-op document",
  );

  // ---- Visibility through the real sampler ----
  const hidden = unchanged(
    () => setLayerVisible(document, { layer: "body", visible: false }),
    document,
    "setLayerVisible",
  );
  document = op(ordered, hidden);
  assertUnrelatedUnchanged(ordered.snapshot().document, document, "setLayerVisible");
  const hiddenSample = ordered.sample(request);
  check(document.layers.find((layer) => layer.id === "body")?.visible === false, "body hidden");
  check(
    hiddenSample.slots
      .filter((slot) => slot.layer === "body")
      .every((slot) => slot.visible === false),
    "hidden layer hides every slot",
  );
  check(
    drawableSlots(hiddenSample).join(",") === "slot.chest,slot.head",
    "only the visible layer draws",
  );
  check(
    visibleSlots(hiddenSample).join(",") === "slot.chest,slot.head",
    "visible slots follow the layer visibility",
  );
  expectLayerError(() => setLayerVisible(document, { layer: "nope", visible: true }), "unknown_layer");
  expectLayerError(
    () => setLayerVisible(document, { layer: "body", visible: "no" as unknown as boolean }),
    "invalid_argument",
  );

  // ---- Lock: authoring only, never a sampling change ----
  const lockedDocument = unchanged(
    () => setLayerLocked(document, { layer: "body", locked: true }),
    document,
    "setLayerLocked",
  );
  document = op(ordered, lockedDocument);
  check(document.layers.find((layer) => layer.id === "body")?.locked === true, "body locked");
  const lockedSample = ordered.sample(request);
  check(
    JSON.stringify(lockedSample) === JSON.stringify(hiddenSample),
    "locking a layer does not change sampling",
  );
  expectLayerError(
    () => renameLayer(document, { layer: "body", name: "Torso" }),
    "layer_locked",
  );
  expectLayerError(
    () => setLayerVisible(document, { layer: "body", visible: true }),
    "layer_locked",
  );
  expectLayerError(
    () => assignLayerMask(document, { layer: "body", mask: null }),
    "layer_locked",
  );
  expectLayerError(
    () => reorderLayer(document, { layer: "body", index: 0 }),
    "layer_locked",
  );
  const lockedRemoval = expectLayerError(
    () => removeLayer(document, { layer: "body" }),
    "layer_locked",
  );
  check(lockedRemoval.details.layer === "body", "locked removal names the layer");
  document = op(ordered, setLayerLocked(document, { layer: "body", locked: false }));
  check(document.layers.find((layer) => layer.id === "body")?.locked === false, "unlock is allowed");
  check(
    setLayerLocked(document, { layer: "body", locked: false }) === document,
    "repeated unlock is a no-op document",
  );

  // ---- Create and rename ----
  const created = unchanged(
    () => createLayer(document, { name: "  Guides  " }),
    document,
    "createLayer",
  );
  assertUnrelatedUnchanged(document, created, "createLayer");
  check(created.layers[created.layers.length - 1].id === "layer-guides", "derived layer id");
  check(created.layers[created.layers.length - 1].name === "Guides", "trimmed layer name");
  check(
    created.layers[created.layers.length - 1].visible === true &&
      created.layers[created.layers.length - 1].locked === false &&
      created.layers[created.layers.length - 1].mask === null,
    "layer defaults",
  );
  document = op(ordered, created);
  check(layerIds(document).join(",") === "front,body,layer-guides", "created layer appended");
  expectLayerError(() => createLayer(document, { name: "Dup", id: "body" }), "duplicate_layer_id");
  expectLayerError(() => createLayer(document, { name: "Bad", id: "1bad" }), "invalid_id");
  expectLayerError(() => createLayer(document, { name: "Bad", id: "" }), "invalid_id");
  expectLayerError(
    () => createLayer(document, { name: "Bad", id: `l${"x".repeat(128)}` }),
    "invalid_id",
  );
  expectLayerError(() => createLayer(document, { name: "   " }), "invalid_name");
  expectLayerError(() => createLayer(document, { name: "Grid", mask: "nope" }), "unknown_mask");
  const rederived = createLayer(document, { name: "Guides" });
  check(
    rederived.layers[rederived.layers.length - 1].id === "layer-guides-2",
    "duplicate name derives a unique id",
  );

  const renamed = unchanged(
    () => renameLayer(document, { layer: "body", name: "  Torso  " }),
    document,
    "renameLayer",
  );
  assertUnrelatedUnchanged(document, renamed, "renameLayer");
  check(
    renamed.layers.find((layer) => layer.id === "body")?.name === "Torso",
    "rename trims and keeps the id",
  );
  check(layerIds(renamed).join(",") === layerIds(document).join(","), "rename keeps order");
  document = op(ordered, renamed);
  expectLayerError(() => renameLayer(document, { layer: "front", name: "Torso" }), "duplicate_layer_name");
  expectLayerError(() => renameLayer(document, { layer: "front", name: "  " }), "invalid_name");
  expectLayerError(() => renameLayer(document, { layer: "nope", name: "X" }), "unknown_layer");
  check(renameLayer(document, { layer: "front", name: "Front" }) === document, "rename to the same name is a no-op document");

  // ---- Safe removal ----
  const removed = unchanged(
    () => removeLayer(document, { layer: "layer-guides" }),
    document,
    "removeLayer",
  );
  assertUnrelatedUnchanged(document, removed, "removeLayer");
  check(layerIds(removed).join(",") === "front,body", "removal keeps remaining order");
  document = op(ordered, removed);
  const inUse = expectLayerError(() => removeLayer(document, { layer: "front" }), "layer_in_use");
  check(
    (inUse.details.slots ?? []).join(",") === "slot.chest,slot.head",
    "removal reports the referencing slots",
  );
  check(inUse.details.count === 2, "removal counts the referencing slots");
  expectLayerError(() => removeLayer(document, { layer: "nope" }), "unknown_layer");
  const withGuides = op(ordered, createLayer(document, { name: "Guides" }));
  const noGuides = op(ordered, removeLayer(withGuides, { layer: "layer-guides" }));
  check(
    JSON.stringify(noGuides.layers) === JSON.stringify(document.layers),
    "removal round trip preserves the layer array",
  );

  // ---- Named masks: create and edit ----
  const maskCreated = unchanged(
    () => createMask(document, {
      name: "Head Only",
      nodes: ["head", "chest"],
      slots: ["slot.head"],
      invert: false,
    }),
    document,
    "createMask",
  );
  assertUnrelatedUnchanged(document, maskCreated, "createMask");
  const headMask = maskCreated.masks[maskCreated.masks.length - 1];
  check(headMask.id === "mask-head-only", "derived mask id");
  check(headMask.nodes.join(",") === "head,chest", "explicit node membership order");
  check(headMask.slots.join(",") === "slot.head", "explicit slot membership order");
  check(headMask.invert === false, "mask inversion default");
  document = op(ordered, maskCreated);
  const maskedLayer = createLayer(document, { name: "Grid", mask: "mask-head-only" });
  check(
    maskedLayer.layers[maskedLayer.layers.length - 1].mask === "mask-head-only",
    "created layer keeps an existing mask assignment",
  );
  expectLayerError(
    () => createMask(document, { name: "Again", nodes: ["nope"] }),
    "unknown_node",
  );
  expectLayerError(
    () => createMask(document, { name: "Again", slots: ["slot.nope"] }),
    "unknown_slot",
  );
  expectLayerError(
    () => createMask(document, { name: "Again", nodes: ["head", "head"] }),
    "duplicate_member",
  );
  expectLayerError(
    () => createMask(document, { name: "Again", slots: ["slot.head", "slot.head"] }),
    "duplicate_member",
  );
  expectLayerError(
    () => createMask(document, { name: "Again", id: "mask-head-only" }),
    "duplicate_mask_id",
  );
  expectLayerError(() => createMask(document, { name: "Again", id: "1mask" }), "invalid_id");
  expectLayerError(() => createMask(document, { name: "  " }), "invalid_name");

  const renamedMask = unchanged(
    () => editMask(document, { mask: "mask-head-only", name: "  Skull  " }),
    document,
    "editMask rename",
  );
  check(
    renamedMask.masks.find((mask) => mask.id === "mask-head-only")?.name === "Skull",
    "mask rename trims and keeps the id",
  );
  document = op(ordered, renamedMask);
  assertUnrelatedUnchanged(document, renamedMask, "editMask");
  const other = op(ordered, createMask(document, { name: "Other" }));
  expectLayerError(
    () => editMask(other, { mask: "mask-head-only", name: "Other" }),
    "duplicate_mask_name",
  );
  expectLayerError(() => editMask(other, { mask: "nope", name: "X" }), "unknown_mask");
  const membership = op(
    ordered,
    editMask(other, { mask: "mask-head-only", nodes: [], slots: ["slot.chest", "slot.head"] }),
  );
  check(
    membership.masks.find((mask) => mask.id === "mask-head-only")?.slots.join(",") ===
      "slot.chest,slot.head",
    "membership replaced in caller order",
  );
  const inverted = op(ordered, editMask(membership, { mask: "mask-head-only", invert: true }));
  check(
    inverted.masks.find((mask) => mask.id === "mask-head-only")?.invert === true,
    "inversion replaced",
  );
  check(
    editMask(inverted, { mask: "mask-head-only", invert: true }) === inverted,
    "repeated edit is a no-op document",
  );

  // ---- Layer mask assignment and its real sampling effect ----
  const bodyOnly = multiLayerOrbit(orbitSource);
  const masks = createMask(bodyOnly, {
    name: "Head Slot",
    nodes: ["head"],
    slots: ["slot.head"],
  });
  const assigned = assignLayerMask(masks, { layer: "front", mask: "mask-head-slot" });
  check(
    assigned.layers.find((layer) => layer.id === "front")?.mask === "mask-head-slot",
    "layer mask assigned",
  );
  const layerMaskSession = await createAnimatorSession();
  check(layerMaskSession.loadJson(JSON.stringify(assigned)) === 0, "layer mask fixture loads");
  const maskedSample = layerMaskSession.sample(request);
  check(
    maskedSample.slots
      .filter((slot) => slot.layer === "front" && slot.id !== "slot.head")
      .every((slot) => slot.visible === false),
    "layer mask hides non-member slots",
  );
  check(
    maskedSample.slots.find((slot) => slot.id === "slot.head")?.visible === true,
    "layer mask keeps the member slot",
  );
  check(
    drawableSlots(maskedSample).join(",") ===
      drawableSlots(before).filter((slot) => slot !== "slot.chest").join(","),
    "layer mask removes exactly the excluded drawable",
  );
  const flip = editMask(assigned, { mask: "mask-head-slot", invert: true });
  const flipped = await createAnimatorSession();
  check(flipped.loadJson(JSON.stringify(flip)) === 0, "inverted layer mask loads");
  const flippedSample = flipped.sample(request);
  check(
    flippedSample.slots.find((slot) => slot.id === "slot.head")?.visible === false &&
      flippedSample.slots.find((slot) => slot.id === "slot.chest")?.visible === true,
    "inverted layer mask flips slot visibility",
  );
  const cleared = assignLayerMask(assigned, { layer: "front", mask: null });
  check(cleared.layers.find((layer) => layer.id === "front")?.mask === null, "layer mask cleared");
  check(
    assignLayerMask(assigned, { layer: "front", mask: "mask-head-slot" }) === assigned,
    "repeated layer mask assignment is a no-op document",
  );
  expectLayerError(
    () => assignLayerMask(assigned, { layer: "front", mask: "nope" }),
    "unknown_mask",
  );
  expectLayerError(
    () => assignLayerMask(assigned, { layer: "nope", mask: null }),
    "unknown_layer",
  );

  // ---- Clip mask assignment and its real sampling effect ----
  const clipMask = createMask(assigned, { name: "Left Arm", nodes: ["upper_arm.L"], slots: [] });
  const clipAssigned = assignClipMask(clipMask, { clip: "wave", mask: "mask-left-arm" });
  check(
    clipAssigned.clips.find((clip) => clip.id === "wave")?.mask === "mask-left-arm",
    "clip mask assigned",
  );
  const clipSession = await createAnimatorSession();
  check(clipSession.loadJson(JSON.stringify(clipAssigned)) === 0, "clip mask fixture loads");
  const clipSample = clipSession.sample(request);
  const unmasked = after;
  for (const node of clipSample.nodes) {
    const reference = unmasked.nodes.find((item) => item.id === node.id);
    check(reference, `unmasked sample has node ${node.id}`);
    if (node.id === "upper_arm.L") {
      sameTransform(node.local, reference.local, "clip mask keeps the masked-in node animated");
      continue;
    }
    const restNode = clipAssigned.skeleton.nodes.find((item) => item.id === node.id);
    check(restNode, `document has node ${node.id}`);
    sameTransform(
      node.local,
      restNode.local,
      `clip mask leaves node ${node.id} at rest`,
    );
  }
  const clipCleared = assignClipMask(clipAssigned, { clip: "wave", mask: null });
  const reopened = await createAnimatorSession();
  check(reopened.loadJson(JSON.stringify(clipCleared)) === 0, "cleared clip mask loads");
  const reopenedSample = reopened.sample(request);
  for (const node of reopenedSample.nodes) {
    const reference = unmasked.nodes.find((item) => item.id === node.id);
    check(reference, `unmasked sample has node ${node.id}`);
    sameTransform(node.local, reference.local, `cleared clip mask restores ${node.id}`);
  }
  check(
    drawableSlots(reopenedSample).join(",") === drawableSlots(clipSample).join(","),
    "clearing the clip mask leaves layer-masked drawables unchanged",
  );
  check(
    assignClipMask(clipAssigned, { clip: "wave", mask: "mask-left-arm" }) === clipAssigned,
    "repeated clip mask assignment is a no-op document",
  );
  expectLayerError(() => assignClipMask(clipAssigned, { clip: "nope", mask: null }), "unknown_clip");
  expectLayerError(
    () => assignClipMask(clipAssigned, { clip: "wave", mask: "nope" }),
    "unknown_mask",
  );

  // ---- Mask references: no dangling assignment or removal ----
  const usedByLayer = expectLayerError(
    () => removeMask(assigned, { mask: "mask-head-slot" }),
    "mask_in_use",
  );
  check(usedByLayer.details.layer === "front", "layer reference is reported");
  const usedByClip = expectLayerError(
    () => removeMask(clipAssigned, { mask: "mask-left-arm" }),
    "mask_in_use",
  );
  check(usedByClip.details.clip === "wave", "clip reference is reported");
  expectLayerError(() => removeMask(assigned, { mask: "nope" }), "unknown_mask");
  const freeDoc = editMask(clipCleared, { mask: "mask-left-arm", name: "Left Arm" });
  const withoutMask = removeMask(freeDoc, { mask: "mask-left-arm" });
  check(
    !withoutMask.masks.some((mask) => mask.id === "mask-left-arm"),
    "unreferenced mask removed",
  );
  check(
    withoutMask.masks.map((mask) => mask.id).join(",") === "mask-head-slot",
    "removal keeps the remaining mask order",
  );

  // ---- Committed rig fixture: layer mask, clip mask, locked membership ----
  const rig = await createAnimatorSession();
  check(rig.loadJson(rigText) === 0, "rig fixture loads");
  const rigDocument = rig.snapshot().document;
  check(
    JSON.stringify(rigDocument.masks[0]) ===
      JSON.stringify({ id: "upper", name: "Upper Body", nodes: ["body", "arm"], slots: ["arm_slot"], invert: false }),
    "committed rig mask shape",
  );
  const rigRequest = { clip: "idle", pose: null, skin: "default", time_s: 0 };
  const rigBase = rig.sample(rigRequest);
  check(
    visibleSlots(rigBase).join(",") === "body_slot,arm_slot",
    "rig baseline shows both slots",
  );
  const rigMasked = assignLayerMask(rigDocument, { layer: "base", mask: "upper" });
  const rigMaskedSession = await createAnimatorSession();
  check(rigMaskedSession.loadJson(JSON.stringify(rigMasked)) === 0, "rig layer mask loads");
  const rigMaskedSample = rigMaskedSession.sample(rigRequest);
  check(
    visibleSlots(rigMaskedSample).join(",") === "arm_slot",
    "committed mask slot membership filters the layer",
  );
  check(drawableSlots(rigMaskedSample).join(",") === "arm_slot", "rig drawables filtered");
  const rigInvertedSession = await createAnimatorSession();
  check(
    rigInvertedSession.loadJson(
      JSON.stringify(editMask(rigMasked, { mask: "upper", invert: true })),
    ) === 0,
    "inverted rig mask loads",
  );
  check(
    visibleSlots(rigInvertedSession.sample(rigRequest)).join(",") === "body_slot",
    "inverted committed mask leaves the other slot",
  );
  const rigLocked = setLayerLocked(rigDocument, { layer: "base", locked: true });
  expectLayerError(() => editMask(rigLocked, { mask: "upper", slots: [] }), "layer_locked");
  expectLayerError(
    () => editMask(rigLocked, { mask: "upper", slots: ["arm_slot", "body_slot"] }),
    "layer_locked",
  );
  expectLayerError(
    () => createMask(rigLocked, { name: "Locked Slot", slots: ["body_slot"] }),
    "layer_locked",
  );
  const rigUnlocked = setLayerLocked(rigLocked, { layer: "base", locked: false });
  const rigEmpty = editMask(rigUnlocked, { mask: "upper", slots: [] });
  check(
    rigEmpty.masks[0].slots.length === 0,
    "unlocked slot membership edit is allowed",
  );
  const rigRestored = editMask(rigEmpty, { mask: "upper", slots: ["arm_slot"] });
  check(
    rigRestored.masks[0].slots.join(",") === "arm_slot",
    "membership restored in caller order",
  );
  check(
    editMask(rigRestored, { mask: "upper", nodes: ["body", "arm"], slots: ["arm_slot"] }) ===
      rigRestored,
    "unchanged membership is a no-op document",
  );

  // ---- Existing schema validation stays authoritative ----
  const dangling = await createAnimatorSession();
  check(dangling.loadJson(orbitText) === 0, "orbit loads for dangling checks");
  const danglingBase = dangling.snapshot().document;
  const danglingRevision = dangling.revision;
  const badMask = clone(danglingBase);
  badMask.layers[0].mask = "missing-mask";
  const maskFailure = expectSessionError(
    () => dangling.apply(dangling.revision, layerDocumentCommand(badMask)),
    "invalid_document",
  );
  check(maskFailure.variant === "UnknownReference", "dangling layer mask is an unknown reference");
  check(dangling.revision === danglingRevision, "rejected dangling mask keeps the revision");
  const badSlot = clone(danglingBase);
  badSlot.slots[0].layer = "missing-layer";
  const slotFailure = expectSessionError(
    () => dangling.apply(dangling.revision, layerDocumentCommand(badSlot)),
    "invalid_document",
  );
  check(slotFailure.variant === "UnknownReference", "dangling slot layer is an unknown reference");
  const badClipMask = clone(danglingBase);
  badClipMask.clips[0].mask = "missing-mask";
  expectSessionError(
    () => dangling.apply(dangling.revision, layerDocumentCommand(badClipMask)),
    "invalid_document",
  );
  check(
    JSON.stringify(dangling.snapshot().document) === JSON.stringify(danglingBase),
    "rejected edits leave the store document untouched",
  );
  const duplicateMaskDoc = clone(danglingBase);
  duplicateMaskDoc.masks.push(
    { id: "dup", name: "A", nodes: [], slots: [], invert: false },
    { id: "dup", name: "B", nodes: [], slots: [], invert: false },
  );
  const duplicateFailure = expectSessionError(
    () => dangling.apply(dangling.revision, layerDocumentCommand(duplicateMaskDoc)),
    "invalid_document",
  );
  check(duplicateFailure.variant === "DuplicateId", "duplicate mask ids are rejected");

  // ---- History, stale revisions and RON reopen ----
  const history = await createAnimatorSession();
  check(history.loadJson(orbitText) === 0, "orbit loads for history");
  const original = history.snapshot().document;
  let current = original;
  current = op(history, createLayer(current, { name: "Guides" }));
  current = op(history, renameLayer(current, { layer: "layer-guides", name: "Grid" }));
  current = op(history, setLayerVisible(current, { layer: "layer-guides", visible: false }));
  current = op(history, createMask(current, { name: "Nothing", nodes: ["head"], slots: [] }));
  check(history.revision === 4, "four operations give four revisions");
  for (let step = 0; step < 4; step += 1) history.undo(history.revision);
  check(history.revision === 8, "four undos advance the revision");
  check(
    JSON.stringify(history.snapshot().document) === JSON.stringify(original),
    "undoing every operation restores the original document",
  );
  for (let step = 0; step < 4; step += 1) history.redo(history.revision);
  check(history.revision === 12, "four redos advance the revision");
  const finalDocument = history.snapshot().document;
  check(
    JSON.stringify(finalDocument) === JSON.stringify(current),
    "redo restores every operation",
  );
  const stale = expectSessionError(
    () => history.apply(history.revision - 1, layerDocumentCommand(original)),
    "stale_revision",
  );
  check(
    stale.expected === history.revision - 1 && stale.actual === history.revision,
    "stale revision names the requested and current revisions",
  );

  const exported = history.exportRon();
  check(exported.format === "ron", "export is RON");
  const ronSession = await createAnimatorSession();
  check(ronSession.loadRon(exported.document) === 0, "RON reopen loads");
  const reopenedDocument = ronSession.snapshot().document;
  check(
    JSON.stringify(reopenedDocument.layers) === JSON.stringify(finalDocument.layers),
    "RON reopen preserves layer order and flags",
  );
  check(
    JSON.stringify(reopenedDocument.masks) === JSON.stringify(finalDocument.masks),
    "RON reopen preserves mask membership and inversion",
  );
  check(
    JSON.stringify(ronSession.sample({ clip: "wave", pose: null, skin: "orbit", time_s: 0.5 })) ===
      JSON.stringify(history.sample({ clip: "wave", pose: null, skin: "orbit", time_s: 0.5 })),
    "RON reopen samples identically",
  );

  ordered.dispose();
  layerMaskSession.dispose();
  flipped.dispose();
  clipSession.dispose();
  reopened.dispose();
  rig.dispose();
  rigMaskedSession.dispose();
  rigInvertedSession.dispose();
  dangling.dispose();
  history.dispose();
  ronSession.dispose();

  return {
    fixtures: { orbitLayers: orbitSource.layers.length, rigMasks: rigSource.masks.length },
    drawOrder: { before: beforeOrder.length, reordered: afterOrder.slice(0, 2) },
  };
}
