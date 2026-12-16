# Layer and mask document operations

Pure typed operations over the schema v1 `AnimDocument.layers` and
`AnimDocument.masks` arrays, plus the layer and clip mask assignments that point
into them. There is no UI, session, bridge, storage or renderer state here. Each
successful operation returns a **new document**; the caller applies it as exactly
one revisioned edit:

```ts
import { layerDocumentCommand, setLayerVisible } from "./layers";

const snapshot = session.snapshot(); // { revision, document }
const next = setLayerVisible(snapshot.document, { layer: "front", visible: false });
session.apply(snapshot.revision, layerDocumentCommand(next)); // one undo step
```

A failed operation throws `LayerOpsError` before returning anything, so the
session, history and the input document are untouched and the UI can report the
failure without a rollback. `error.code` is one of `LayerOpsErrorCode`;
`error.details` carries `layer`, `mask`, `clip`, `name`, `node`, `slot`, `nodes`,
`slots`, `index` and/or `count`.

Operations never mutate the document they receive (the tests compare the whole
input before and after each call) and never touch `skeleton`, `slots`, `skins`,
`constraints`, `poses` or the unrelated parts of `clips`.

## Layer order is the draw order

`document.layers` order is the sampler's **primary draw sort key**: drawables are
sorted by layer position, then `slot.draw_order`, then slot position. Moving a
layer in the array is therefore a visible change and never a cosmetic list
reorder. `reorderLayer` takes the final zero-based index and rejects anything
that is not an integer inside `0..layers.length - 1`.

## Layers

```ts
createLayer(document, { name: "Guides" });
  // -> appended layer, id "layer-guides", visible true, locked false, mask null
createLayer(document, { name: "Grid", id: "grid", visible: false, mask: "upper" });
renameLayer(document, { layer: "body", name: "Torso" });
reorderLayer(document, { layer: "front", index: 0 });
setLayerVisible(document, { layer: "body", visible: false });
setLayerLocked(document, { layer: "body", locked: true });
assignLayerMask(document, { layer: "front", mask: "head_slot" }); // or null
removeLayer(document, { layer: "layer-guides" });
```

- Names are trimmed and must be non-empty; a name already used by another layer
  is `duplicate_layer_name`. Ids follow the animator id grammar
  (`^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$`); a derived id is a slug of the name
  (`layer-<slug>`) and is made unique with a numeric suffix.
- `visible` gates every slot of the layer in the sampler. `locked` is an
  authoring flag with **no sampling effect**, so setting it never changes a
  frame.
- `assignLayerMask(null)` clears the assignment. A mask id that does not exist
  is `unknown_mask`; the layer is never left pointing at a missing mask.
- Removal is only for an **empty, unreferenced** layer: the operation refuses
  `layer_in_use` while any slot still names the layer as `slot.layer`, and
  reports those slot ids and their count. The caller moves or removes the slots
  first, so a removal can never leave a dangling slot layer.

## Masks

```ts
createMask(document, {
  name: "Head Slot",
  nodes: ["head"],          // explicit, caller order
  slots: ["slot.head"],     // explicit, caller order
  invert: false,
});
editMask(document, { mask: "mask-head-slot", nodes: ["head", "chest"] });
editMask(document, { mask: "mask-head-slot", invert: true });
editMask(document, { mask: "mask-head-slot", name: "Skull" });
assignClipMask(document, { clip: "wave", mask: "mask-left-arm" }); // or null
removeMask(document, { mask: "mask-left-arm" });
```

- Membership is explicit and keeps the caller's order. A node or slot id that
  the document does not have is `unknown_node`/`unknown_slot`; repeating one in
  the same list is `duplicate_member`. An omitted `nodes`/`slots` on `createMask`
  means empty; an omitted field on `editMask` keeps the current value.
- `invert` flips the membership test for both layer and clip use: a mask allows
  a node or slot when membership differs from `invert`.
- A layer mask decides which slots of that layer render. A clip mask decides
  which node transform tracks the clip applies; nodes it excludes stay at their
  document local transform.
- `removeMask` refuses a mask that is still assigned: `mask_in_use` names the
  layer or the clip. Clearing the assignment first is the explicit two-step
  path, so a removal cannot leave a dangling reference behind.

## Layer locks

A locked layer is read-only from the outside:

- `renameLayer`, `setLayerVisible`, `assignLayerMask`, `reorderLayer` and
  `removeLayer` all fail with `layer_locked` for a locked layer.
- `setLayerLocked` always allows unlocking, otherwise a locked layer could never
  be edited again; locking an unlocked layer is the other allowed direction.
- `createMask`/`editMask` refuse slot membership that adds or removes a slot
  belonging to a locked layer (`layer_locked`), because that would edit the
  layer's rendering from outside the layer. Node membership and inversion are
  mask properties, not layer properties, and stay editable.

## Validation stays in the schema

These operations only refuse the edits they can prove wrong before returning:
id grammar, duplicate ids and names, unresolved nodes/slots/masks/clips, layer
reference holders and lock guards. Full document validation (`check_id`,
`check_unique`, `UnknownReference`, `DuplicateReference`, slot ownership) remains
in the schema validator behind the session: a `replace_document` that dangles a
`layer.mask`, `slot.layer`, `clip.mask` or mask slot reference is rejected
atomically as `invalid_document`, the store revision does not move and the
document is unchanged. Nothing here duplicates that validation.

## Transaction shape

Every operation returns an `AnimDocument`;
`layerDocumentCommand(next)` builds the canonical
`{ type: "replace_document", document: next }` command for the current
`base_revision`. No operation batches several commands or performs its own undo,
so one accepted operation is one history entry.

## Checks

`node tests/layerops.mjs` uses the real generated WASM session and the committed
`animator/crates/wasm/pkg` build. It covers layer draw order through real
sampling, drag-free reorder with undo/redo, create/rename/visibility/lock,
locked-layer guards, safe removal with slot-reference reporting, mask create and
edit with explicit membership and inversion, layer and clip mask effects in the
sampler, dangling-reference rejection by the schema validator, stale revisions,
history and RON reopen of layer and mask state. It needs the same external
Playwright/Chromium setup as `tests/session.mjs`.
