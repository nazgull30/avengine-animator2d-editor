# avengine-animator-document

Atomic revisioned document store for validated animator schema documents. It
implements the command/revision contract in [../../README.md](../../README.md):
every accepted mutation stages a clone, validates the whole document with
`avengine-animator-schema`, commits the next revision and then notifies
subscribers. Failed commands leave document, revision, history and listeners
untouched.

## API

```rust
use avengine_animator_document::{Command, DocumentStore};
use avengine_animator_schema::AnimDocument;

let document = AnimDocument::from_json(input)?;
let mut store = DocumentStore::new(document)?; // revision 0
let snapshot = store.snapshot();               // { revision, document }
let subscription = store.subscribe(|event| { /* event.revision */ });

let revision = store.apply(0, command)?;       // staged, validated, committed
store.undo(revision)?;                         // revision + 1
store.redo(revision + 1)?;                     // revision + 1
```

- `DocumentStore::new` validates and starts at revision `0`;
  `with_history_limit` bounds the undo/redo depth (default `64`).
- `revision`, `document`, `snapshot` are read-only.
- `apply(base_revision, command)` rejects mismatches with
  `ErrorCode::StaleRevision`; each accepted command increments the revision by
  exactly `1` and pushes one bounded undo state. A new mutation clears redo.
- `apply_as(base_revision, command, author)` and `apply_with_metrics_as` also
  record typed provenance, either `EditAuthor::Human` or `EditAuthor::Agent`.
  `apply` and `apply_with_metrics` remain human. A batch is one revision and
  therefore one attribution; a failed or stale command leaves the current
  author and both history stacks untouched.
- `current_author()` returns the author of the state at the current revision,
  `None` at revision `0`. Undo and redo move provenance with the document
  state, so a redone agent edit stays agent authored. `HistoryState` stores
  the optional author beside each document, so legacy history entries are
  human without changing the undo/redo contract.
- `undo(base_revision)` and `redo(base_revision)` also increment the revision
  monotonically and fire change notifications. Empty history returns
  `invalid_argument`.
- `subscribe` returns a `Subscription`; dropping or calling `unsubscribe`
  removes the listener. Notifications fire after commit with the new revision.
- `apply_request_json` / `apply_json` implement the wire envelopes
  `{ base_revision, command, author? }` → `{ ok: true, revision }` or
  `{ ok: false, revision, error }`. `author` is the typed optional provenance
  (`human` or `agent`), omitted for human edits; an unknown value fails
  parsing. A legacy request without `author` is a human edit. `revision` on a
  failure is the unchanged authoritative store revision. `CommandError`
  carries `code`, `message`, optional `expected`/`actual` for stale revisions
  and `variant` for schema validation failures.
- `snapshot_json` returns `{ ok: true, revision, document }`.

## Commands

`Command` is internally tagged by `type` and serde-compatible with JSON and
RON:

- `replace_document { document }` — replace the whole document; accepts all
  schema edits until typed commands exist.
- `set_keyframe { clip, node, channel, time_s, value, interpolation? }` —
  insert or replace one key. `channel` is `translation`, `rotation`, `scale` or
  `shear`; `value` is a `{ x, y }` object for translation, scale and shear and
  a number for rotation. Interpolation defaults to `linear` and supports
  `stepped`, `linear` and `cubic_bezier { control1, control2 }`. Missing
  transform tracks are created.
- `move_keyframe { clip, node, channel, from_time_s, to_time_s }` — move one
  key, preserving value and interpolation; moving onto another key is
  `invalid_argument`.
- `remove_keyframe { clip, node, channel, time_s }`.
- `apply_proposed_edits { edits, selections }` — take only the selected
  channels and inclusive intervals from an explicit list of proposed key
  changes. See [Selective acceptance of proposed edits](#selective-acceptance-of-proposed-edits).
- `set_node_inheritance { node, inherit_rotation, inherit_scale }` — set both
  independent transform inheritance flags of one skeleton node in a single
  atomic revision. `false` stops the node composing that part of its parent's
  world transform: `inherit_rotation` drops the parent's rotation from the
  node's own orientation, and `inherit_scale` drops its scale (including a
  reflected determinant). Translation is always inherited, so the node origin
  stays on the parent's world origin. Both flag values are required so no solve
  observes a half-written pair; an unknown node is `unknown_id`. The schema
  defaults both to `true` and omits them while true, so a legacy document that
  never set them keeps its exact world transform and byte-compatible form.
- `set_node_parent { node, parent, keep_world? }` — move one node under another
  node (or under `null` when it is the only remaining root). `keep_world`
  defaults to `true` and keeps its sampled world pose: the command solves the
  new `local` and `rest` for the moved node, its whole subtree, its old ancestor
  chain and the new parent's ancestor chain, plus every transform-key time of
  every clip through the tracks its mask allows. It writes all three channels at
  those reference frames so the
  ancestor chain. It writes all three channels at those reference frames so the
  whole local, not only a keyed channel, is compensated, and a clip that had no
  track for the moved node gains one instead of silently drifting under
  ancestor animation. A frame whose compensation would need a key on a node
  the clip mask excludes is refused atomically instead of writing an inert key
  and drifting. It respects the moved node's independent inheritance flags and
  the new parent's transformed world. A self-parent, a cycle, a missing parent
  or a required shear/singular frame is rejected atomically in one revision.
  Reference poses are compared within the runtime's `AFFINE_TRS_TOLERANCE`
  (1e-9 scaled matrix units); fixtures measure errors below 1e-12.
  Limitations: interpolation between reference frames, constraints that run
  after the compensated locals and named poses are not re-solved, so an
  animated new parent can still drift between reference frames. Undo and redo
  cover the parent, `local`, `rest` and key writes as one step.
  With `keep_world: false` the node keeps its authored `local`, `rest` and clip
  keys and only `parent` changes, which is the editor's unbound parent change.
  Undo and redo cover the parent, `local`, `rest` and key writes as one step.
- `add_node { id, name?, parent, local, rest?, length?, inherit_rotation?,
  inherit_scale? }` — create one joint under an existing parent in one
  revision. `id` is the caller's stable identity and must be new; `rest`
  defaults to `local`, and both inheritance flags default to `true`. A missing
  parent is `unknown_id`; a taken id, a non-finite transform, a non-positive
  `length` and a **locked parent** are `invalid_argument`, so a bone lock
  protects additions below the bone as well as its record.
- `set_node_pose { node, local?, rest?, length?, keep_world? }` — rewrite one
  joint's authored fields and nothing else; an omitted field stays as it is,
  while an explicit `null` on `length` clears the authored length instead of
  leaving it unchanged. With `keep_world` every direct child is re-solved so
  its sampled world, and therefore its chain, does not move: at the base pose,
  at the bind pose and at every reference time of every clip. A clip is a
  reference frame through the tracks its mask allows, including a clip whose
  mask excludes the edited joint but animates a neighbour. A clip that keys
  every channel the edit changes, for the edited joint and its direct children,
  leaves those tracks byte-identical; a clip that leaves a changed channel
  unkeyed gains keys at its reference times so the child's authored fallback
  cannot drift. A frame whose compensation would need shear, a singular parent
  frame or a key on a node its clip mask excludes is refused atomically, and a
  locked bone or track is still refused.
- `mirror_nodes { axis, nodes?, rest? }` — mirror the base-pose `local` of the
  named joints (`[]` selects every joint) exactly like the editor's rig mirror:
  a root takes the axis reflection directly, a node that inherits both rotation
  and scale follows its reflected parent and keeps its local, and a node that
  drops inheritance gets the Y reflection, the scale-handedness flip or the
  full reflection. A parent with no X basis mirrors its children as root
  frames. `axis` is `x` or `y`; `rest` defaults to `keep`, which leaves every
  bind pose byte-identical, while `local` re-binds the mirrored pose. A locked
  bone refuses the whole edit atomically.
- `set_locked_bones { nodes }` — replace the whole top-level `locked_bones` list
  with stable `NodeId` references. Every id must name an existing node and may
  appear at most once; an empty list unlocks every bone. The list is
  version-neutral and omitted while empty, so documents without locks keep
  their exact bytes. Every other command is checked against it: changing a
  protected bone's `Node` record, its transform track in any clip or its entry
  in any named pose is rejected atomically as `invalid_argument` naming the
  bone, with the document, revision and both history stacks unchanged. Because
  the check compares the staged clone with the state before the command, a
  clip-wide correction, `bake_modifiers`, `bake_procedural_motion`, a parent
  move that compensates ancestor keys or a whole `replace_document` cannot
  bypass it; a bake that rewrites no protected key is accepted because the
  compared state does not change. `set_locked_bones` is the explicit unlock
  path and is never refused by an existing lock, and a batch applies its
  commands in order on one clone, so `set_locked_bones []`, an edit and a
  re-lock commit as one undo step while an edit before the unlock is rejected.
- `set_locked_tracks { tracks }` — replace the whole top-level `locked_tracks`
  list with `LockedTrack { clip, node }` pairs of stable ids. Every pair must
  name an existing clip and node and may appear at most once; an empty list
  unlocks every track. A lock protects only the `NodeTransformTrack` for that
  node in that clip, including creating or removing it, so editing another
  node in the same clip or the same node in another clip still works. The
  guard compares the staged clone with the state before each command, so
  direct key edits, `bake_modifiers`, `bake_procedural_motion`, clip-wide
  corrections, batches and a whole `replace_document` cannot bypass it. The
  command is never refused by an existing lock, and a batch can unlock, edit
  and re-lock as one attributed undo step. See `animator/README.md`
  ("Track locks").
- `set_locked_keys { keys }` — replace the whole top-level `locked_keys` list
  with `{ clip, node, channel, time_s }` entries that address one transform
  keyframe each. Every entry must name an existing clip, node and key at that
  channel (including `shear`) and exact time, may appear at most once, and an
  empty list unlocks every key. The list is version-neutral and omitted while
  empty. Every other command is checked against it: changing the key's value
  or interpolation, moving it or removing it is rejected atomically as
  `invalid_argument` naming the key, with the document, revision and both
  history stacks unchanged. Other
  keys of the same channel and other channels stay editable, and because the
  check compares the staged clone with the state before the command, a
  `bake_procedural_motion` or a whole `replace_document` cannot bypass it.
  `set_locked_keys` is the explicit unlock path and is never refused by an
  existing lock, and a batch applies its commands in order on one clone, so an
  unlock, an edit and a re-lock commit as one undo step.
- `set_locked_attachments { attachments }` — replace the whole top-level
  `locked_attachments` list with stable attachment ids. Each id must name an
  existing attachment in any skin and may appear at most once, and an empty list
  unlocks every attachment. The list is version-neutral and omitted while empty.
  It is the narrow authoring lock that covers image-side state: while an id is
  listed, the whole `Attachment` record — `name`, `pivot`, the image `region`,
  the displayed `size`, the sampled `asset` and mesh geometry, weights and
  corrective shapes — is protected, so a crop, a region or pivot edit, a shared
  asset rename, a bulk atlas import, a mesh vertex, weight or corrective write
  and a whole `replace_document` are refused atomically as `invalid_argument`
  naming `set_locked_attachments`. It names one attachment, never a slot, asset
  or clip, so an unlocked attachment of the same slot, asset or sheet stays
  editable. It is the explicit unlock path and is never refused by an existing
  lock, and a batch unlocks, edits and re-locks as one undo step.
- `set_locked_assets { assets }` — replace the whole top-level `locked_assets`
  list with stable asset ids. Each id must be declared in `textures` or sampled
  by at least one attachment and may appear at most once, and an empty list
  unlocks every asset. The list is version-neutral and omitted while empty. It
  is the asset-wide gate: while an id is listed, its declared `textures` path and
  every attachment that samples it (with its owning slot) are protected, so a
  shared asset rename, a bulk atlas import that would add, replace or drop the
  path or place a region on it, a region, pivot or size edit on a sampling
  attachment and a whole `replace_document` are refused atomically as
  `invalid_argument` naming `set_locked_assets`. A declared sheet no attachment
  samples is a valid target, so unused data stays protected. The lock names one
  asset, never a slot or clip, so an unlocked asset of the same slot or sheet
  stays editable. It is the explicit unlock path and is never refused by an
  existing lock, and a batch unlocks, renames and re-locks as one undo step.
- `set_locked_time_ranges { ranges }` — replace the whole top-level
  `locked_time_ranges` list with `{ clip, start_s, end_s }` entries that
  protect an inclusive per-clip interval. Every entry must name an existing
  clip and satisfy `0.0 <= start_s <= end_s <= duration_s`, may appear at most
  once, and an empty list unlocks every range. The list is version-neutral and
  omitted while empty. Every other command is checked against it: inserting a
  key inside the range, removing an in-range key, moving a key into or out of
  the range, or shifting it to another in-range time is rejected atomically as
  `invalid_argument` naming the changed key and the range, with the document,
  revision and both history stacks unchanged. A key at exactly `start_s` or
  `end_s` is protected; keys outside every range and value edits at an already
  keyed in-range time stay editable. The same guard covers the animated slot
  range mask keys described below: a mask key is addressed by its mask and the
  clip whose track stores it, so inserting or removing one inside the range is
  rejected the same way. The check compares the staged clone with the
  state before the command, so a `bake_procedural_motion` or a whole
  `replace_document` cannot bypass it. `set_locked_time_ranges` is the explicit
  unlock path and is never refused by an existing lock, and a batch applies
  its commands in order on one clone, so an unlock, a retime and a re-lock
  commit as one undo step.
- `create_image_attachment { slot, id, name, asset, region, pivot, size }` —
  add one `image` attachment at an explicit source-pixel `region` (`None`
  samples the whole image) with an optional `pivot` and a displayed `size` in
  rig units. `id` is the caller's stable identity and must be new; see
  [Image region authoring and atlas import](#image-region-authoring-and-atlas-import).
- `crop_image_attachment_region { slot, attachment, region }` — crop one image
  attachment to a sub-rectangle of its current region, recomputing the displayed
  size and the pivot offset so the sampled pixels keep their size and place.
- `set_image_attachment_region { slot, attachment, region, pivot, size }` —
  keep, drop or replace one image attachment's region, and optionally replace
  its pivot and displayed size.
- `set_image_attachment_placement { slot, attachment, region, source, pivot,
  turns, scale }` — place one image attachment from the same source-space
  numbers a packed atlas region records: the untrimmed `source` size in pixels,
  the `pivot` in source pixels, the clockwise packing `turns` (a whole quarter
  turn) and the visible `region` cell, with `scale` rig units per pixel
  (default `1`). The displayed size is the visible cell scaled and the pivot
  offset is derived from the untrimmed source and the pivot, so trimming and
  turning change the region, the size and the rotation while the visible
  artwork keeps its place. A whole atlas import and a single placed region
  therefore agree. Refused atomically as `unknown_id` for an unknown slot or
  attachment and as `invalid_argument` for a non-image attachment, a
  non-positive source size or scale, a non-finite pivot, a turn that is not a
  whole quarter, or a visible cell larger than the source extent it is cut
  from.
- `set_attachment_slot { slot, attachment, target_slot }` — move one existing
  attachment between two slots of its owning skin. The record — id, name,
  pivot, image region, displayed size and mesh geometry — is copied unchanged,
  so every clip track, annotation, lock list and asset binding that names the
  attachment id keeps working; only the owning `SlotSkin` entry changes, and an
  emptied source slot entry stays. Refused atomically as `unknown_id` for an
  unknown source or target slot and for an attachment no skin carries, and as
  `invalid_argument` when `target_slot` equals `slot`, when the attachment
  belongs to another slot, when the target slot already holds that id, when the
  attachment is a linked mesh or the source of one, and when the source slot's
  `default_attachment` names it.
- `set_slot_draw_order { order }` — assign dense `draw_order` values from one
  ordered list of every document slot, lowest first. `order` must name every
  slot exactly once: an unknown id is `unknown_id`, a repeated or missing slot
  is `invalid_argument`. Only `draw_order` changes, so attachment records, skin
  entries, clip tracks and slot range masks keep their exact bytes; the masks
  index the document slot list, which this command never reorders.
- `set_slot_bone { slot, bone }` — rebind one existing slot's drawn artwork
  to another existing joint. Only the slot's `bone` changes, so its layer,
  draw order, tint, default attachment, skins and clip tracks keep their exact
  bytes. An unknown slot or bone is `unknown_id`; the shared bone lock guard
  applies like any other write to a protected joint.
- `set_attachment_pivot { slot, attachment, pivot }` — rewrite one
  attachment's `{ offset, rotation_rad }` pivot and nothing else: the region,
  displayed size, asset, name and every skeleton node stay byte-identical, so
  only the drawn artwork moves. An unknown slot or attachment is `unknown_id`
  and a non-finite pivot is `invalid_argument`. A locked attachment or a
  locked asset its kind samples refuses the edit, while a `rect`, `circle`,
  `polygon` or `linked_mesh` attachment is not blocked by an asset lock because
  it samples no asset of its own.
- `set_slot_default_attachment { slot, attachment, skin? }` — select which part
  one slot draws. `skin` defaults to the document's `default_skin`, and the
  attachment must be one that skin places in `slot`; only the slot's
  `default_attachment` changes, so slot, skin and attachment records keep
  their exact bytes. An unknown slot or skin is `unknown_id` and a part the
  skin does not place there is `invalid_argument`.
- `rename_asset { from, to }` — rename one asset id in `textures` and in every
  attachment that samples it, leaving every attachment id untouched.
- `import_atlas_metadata { atlas, sheet, sheet_path, skin, placements }` — apply
  one packed `avengine.texture-atlas` record as one revision, creating or
  updating one image attachment per placement.
- `batch { commands }` — atomic ordered commands committed as one revision and
  one notification; any failure rolls back the whole batch. A committed batch is
  one history step, so a single undo reverts every command it contained and one
  redo restores them all. A rejected batch leaves the undo stack and any pending
  redo entries untouched, so a redo staged before the failure still applies.

### Motion corrections

Three commands apply the shared runtime's deterministic clip corrections through
one revision and one undo state, so a `batch` of them is atomic. Every option is
validated by the runtime before the staged document can commit; an unknown clip
is `unknown_id`, and an invalid strength, tolerance, anchor time or sample count
is `invalid_argument` with the document, revision and both history stacks
unchanged.

| `type` | fields | runtime result |
| --- | --- | --- |
| `filter_clip_motion` | `clip`, `passes?` (`1`), `strength?` (`1`), `tolerance?` (`1e-9`), `anchor_times?` (`[]`) | `filtered_keys` |
| `simplify_clip_motion` | `clip`, `tolerance?` (`1e-4`), `samples_per_span?` (`16`, `1..=256`) | `keys_before`, `keys_after`, `removed_keys`, `max_error` |
| `repair_clip_loop_seam` | `clip` | `repaired_keys` |
| `correct_contact_drift` | `clip`, `skin`, `point?` or `node?`, `start_s`, `end_s`, `pose?`, `target?` | `point?`, `node`, `before_drift_units`, `after_drift_units`, `keys_written` |

The filter rewrites only interior transform-key values and keeps endpoints and
anchors bit-exact; simplification removes interior transform keys that stay
within the sampled pose-error tolerance while keeping kept key times, values and
easing; the seam repair rewrites only the first and last value of each looping
channel so pose and boundary velocity agree. Non-transform clip data and key
timings are copied unchanged. A successful apply response carries a `metrics`
array with one entry per correction in execution order (omitted when the command
contains no correction), so a caller can measure the batch without re-reading
the snapshot.

`correct_contact_drift` binds the runtime contact-drift correction into
persistent clip keys instead of returning a sampling overlay. `point` names a
contact or support point and resolves both its node and authored `local` offset;
`node` is the mutually exclusive alternative that holds the node origin with a
zero offset; supplying both or neither is `invalid_argument`. `skin` selects the
sample used during the solve, the optional `pose` overlays that sample and the
optional `target` node holds the same target-relative point instead of a world
anchor. The selected node's local translation is written at existing transform
key times and a bounded 120 Hz grid inside the closed interval, with a bridge
key just after the interval so linear motion and all authored keys outside stay
unchanged; the edit is one undoable revision and a late failure in a batch rolls
the whole correction back. The metric measures endpoint drift in the request's
frame before and after the bake. A clip mask that excludes the contact node, an
interval above the 12000-sample budget, an unknown point/node/clip/skin/pose/
target and an invalid window are rejected without writing. Constraints that
rewrite the node after the clip, non-linear interpolation across the bridge
boundary and motion between the 120 Hz bake keys are not re-solved, so the
reported `after_drift_units` is the honest measured endpoint result rather than
a guarantee for every intermediate curve.

### Object annotations

Annotations attach custom semantic roles and free-form tags to arbitrary project
objects. They are declared by the schema (`ObjectRef`, `ObjectAnnotation`) and
mutated only here, so the store, CLI, WASM adapter and MCP server share one
edit path. Neither command creates, renames or deletes an object.

- `set_object_annotation { target, roles?, tags? }` — replace the annotation of
  one object. `target` is a typed reference (`{ kind: "node", node: "chest" }`,
  or `slot`, `skin`, `attachment`, `layer`, `mask`, `constraint`, `clip`,
  `pose`, `event { clip, event }` and `texture { asset }`). An unknown target is
  `unknown_id`; a role or tag that breaks the shared 1–64 byte label grammar, or
  repeats inside its own list, is `invalid_argument`. Supplying neither list
  removes the entry, so an annotation without labels never persists. The new
  entry is inserted at its `ObjectRef` order position, which keeps one canonical
  list whatever order the edits arrived in, and the edit is one revision that
  undo and redo step over.
- `remove_object_annotation { target }` — drop that object's annotation. It is
  an accepted no-op when none exists, because the postcondition holds either
  way, and it still requires the target to resolve.

Reference lifecycle: an annotation is metadata, never an owner. Deleting a
constraint (`delete_constraint`) removes its annotation in the same revision,
and `replace_document` carrying a dangling target fails whole-document
validation with `invalid_document` and variant `UnknownReference`. Roles and
tags are never interpreted by the store: `find_object_annotation`,
`object_roles`, `object_tags`, `targets_with_role` and `targets_with_tag` are
plain queries for consumers that own a vocabulary. There is no inheritance, no
hierarchy and no label rename; a changed role is written again through
`set_object_annotation`.

### Symmetric pairs

Symmetric pairs declare that two existing objects mirror each other. The schema
owns `SymmetricPair`, its typed `ObjectRef` ends, validation and the resolution
order; the mutations live here so the store, CLI, WASM adapter and MCP server
share one edit path. A pair is unordered metadata: it carries no axis, sign,
weight or transform, and it never creates, renames or deletes an object.

- `set_symmetric_pair { left, right }` — declare that `left` and `right` mirror
each other. Both ends are typed references of the annotation vocabulary and
must resolve in the document; an unknown end is `unknown_id`. A self pair and
an end already paired with a different object are `invalid_argument`, so an
existing declaration is never silently replaced or dropped. Re-declaring the
same pair in either order is accepted and leaves one canonical entry: ends
stored in `ObjectRef` order, pairs kept sorted, one revision stepped over by
undo and redo.
- `remove_symmetric_pair { left, right }` — remove the pair joining those two
objects, in either order. It is an accepted no-op when the pair is absent,
because the postcondition holds either way, and it still requires both targets
to resolve.

Reference lifecycle: a pair is metadata, never an owner. Deleting a constraint
removes a pair naming it in the same revision, and `replace_document` carrying a
dangling end fails whole-document validation with `invalid_document` and variant
`UnknownReference`. The store never infers a pair from a name, role or tag:
`find_symmetric_pair` and `symmetric_counterpart` return only declared pairs,
and callers that want inference combine the schema's `SymmetryIndex` with their
own candidates (explicit pairs always win, and a tie is reported as ambiguous
rather than chosen). Annotations and pairs are independent: neither command
touches the other list.

### Contact and support points

User-defined contact and support points are declared by the schema
(`ContactPoint`, `ContactPointKind`, `ObjectRef::Point`) and mutated only here,
so the store, CLI, WASM and MCP surfaces share one edit path. The plain
`AnimDocument` mutations are reusable helpers:

- `set_contact_point(point) -> Result<bool, PointEditError>` — insert or replace
  one point. `point.node` must be an existing skeleton node
  (`PointEditError::UnknownNode`), `point.id` must satisfy the identifier
  grammar (`InvalidId`) and `point.local` must be finite (`NonFiniteLocal`), so
  a rejected edit never reaches the document. Returns `true` for a new point and
  `false` for a replacement. The point is inserted at its `ContactPointId` order
  position, which keeps one canonical list whatever order the edits arrived in.
- `remove_contact_point(id) -> bool` — drop that point, reporting whether one
  was present. The node is untouched: a point is metadata, never an owner.
- `find_contact_point(id)`, `contact_points_of_node(node)`, and
  `drop_contact_points_of_node(node) -> usize` — queries and the cleanup hook a
  node-removal command must call in the same revision, so a document never
  carries a point for a node that no longer exists.

The local offset is authored in rig units in the point's node frame; the
`document` crate never converts it to document space and never samples. World
positions come from `runtime::contact_points_at` (authored pose) or
`runtime::contact_points_in` (any node samples a caller already has). Mid-edit
validation catches a dangling point reference with `invalid_document` and
variant `UnknownReference`.

Two revisioned commands route those helpers through the ordinary store
contract (one staged clone, whole-document validation, one revision, one undo
step and atomic batches):

- `set_contact_point { id, name?, node, kind, local }` — insert or replace one
  point by id. `name` defaults to `""`; an unknown node is `unknown_id`, a
  malformed id or non-finite local offset is `invalid_argument`, and the list
  stays in canonical id order. The command is version-neutral and never changes
  `schema_version`.
- `remove_contact_point { id }` — remove exactly that point; an unknown id is
  `unknown_id`.

The WASM adapter exposes both commands through `apply_command_json` plus a
read-only `contact_points_json` world query, and the standalone MCP server
exposes the same through `animator_apply` and `animator_inspect { mode:
"contact_points" }`. Editor point-editing UI remains separate.

A future node-removal command must call `drop_contact_points_of_node` in the
same revision, because the store has no node-removal command yet.

### Slot range clipping masks

Two commands author the schema v4 `slot_range_masks` collection. They follow
the same store contract as every other command: one staged clone, whole-document
validation, one revision and one notification, with one bounded undo state, and
a failed command leaves the document, revision and history untouched. A `batch`
of them commits as one revision.

- `set_slot_range_mask { id, name?, bone, polygon, first, last, invert? }` —
  insert or replace the mask with that `ClipMaskId`. `name` defaults to `""`
  and `invert` to `false`. Re-using an existing id replaces that entry in place,
  so the collection order and every other mask stay as they were. The polygon is
  at least three finite points in rig units relative to `bone`; the runtime
  transforms it by the bone's sampled world matrix, so it follows the skeleton
  and honours `inherit_rotation` / `inherit_scale` on that bone.
- `remove_slot_range_mask { id }` — delete exactly that mask; an unknown id is
  `unknown_id` rather than a silent no-op.

The range is inclusive in document slot order: every drawable whose slot lies in
`first..=last` carries the mask id, slots outside every range stay unclipped, and
clipping never hides a slot or changes draw order. A reversed range, a slot or
bone that does not exist, a polygon with fewer than three points and two ranges
covering the same slot are all `invalid_document`, because the schema rejects
them before commit, so undo never steps over a half-applied mask. One slot is
clipped by at most one mask.

A mask is inspected from the ordinary `snapshot` document (`schema_version` and
the `slot_range_masks` array) and resolved by sampling
(`slot_clips` plus each drawable's `clip_mask`), so no separate read command
exists.

Two schema v9 commands animate one mask inside one clip. Each stores a track in
`SlotRangeMask::clip_tracks`, at most one per clip, so animating a mask in one
clip never changes another clip:

- `set_mask_key { mask, clip, time_s, active?, offsets? }` — upsert the key at
  that exact time, sorted by time. `active` defaults to `true` and is stepped:
  the last key at or before a sample time holds until the next key. `offsets` is
  empty (the static polygon is reused) or exactly as long as the mask polygon;
  every component must be finite and is added to the static vertices, then
  interpolated linearly between keys. The mask and clip must exist (`unknown_id`),
  a mismatched offset count or a non-finite value is `invalid_argument`, and a
  key outside `0..=duration_s` is `invalid_document` from staged validation.
  Authoring a key upgrades a v4 document to `schema_version: 9` in the same
  revision.
- `remove_mask_key { mask, clip, time_s }` — remove exactly that key; an unknown
  time or clip track is `unknown_id`. Removing the last key of that clip prunes
  its track, because the schema rejects an empty track, and leaves the mask and
  every other clip track untouched. Removal never downgrades the version.

A `set_slot_range_mask` that changes the polygon length while keys carry offsets
is refused as `invalid_document`, so a keyed outline always matches its mask.
Both key commands are ordinary staged commands, so a batch of them is one
revision and one undo step.

### Modifier-stack constraints

Constraint commands address entries by their stable `ConstraintId`, so a rename
or a reorder never rewrites clip data. Every command is one revision and one
notification.

- `add_constraint { id, name?, enabled, blend?, kind }` — append a constraint at
  the end of the evaluation order (`constraints` array order). The host owns the
  id; `name` defaults to `""` and `blend` to `1.0`.
- `update_constraint { id, name?, enabled?, blend?, kind? }` — patch only the
  supplied fields. Omitted fields keep their value; no field is created by an
  update, and an unknown id is `unknown_id`.
- `move_constraint { id, direction }` — `direction` is `-1` (earlier) or `1`
  (later) and moves exactly one position. A move off either end, or any other
  direction, is `invalid_argument`, so a successful move always changes the
  document. The array order is the saved evaluation order: RON and JSON both
  encode it, so reopening samples the same stack, and a move is one ordinary
  revision that undo and redo step over. Reordering constraints that do not
  commute therefore changes the sampled pose, not only the list display.
- `delete_constraint { id }` — remove the constraint and every
  `clip.influence_tracks` entry that references it, across all clips, in the
  same revision. No dangling reference can be committed.

### Per-clip influence keys

- `set_influence_key { clip, constraint, time_s, value, interpolation? }` —
  upsert one scalar weight at the exact `time_s` in the clip's influence track
  for that constraint, creating the track when absent and keeping keys
  time-sorted. `value` is a fraction in `0..=1`; `interpolation` defaults to
  `linear` and supports the same forms as `set_keyframe`. Unknown clip or
  constraint is `unknown_id`; a non-finite time is `invalid_argument`; a time or
  value outside the schema range fails whole-document validation
  (`invalid_document`) and commits nothing.
- `remove_influence_key { clip, constraint, time_s }` — remove that key. When
  it was the last key the whole track is pruned, because the schema rejects
  empty influence tracks. A missing track or key is `unknown_id`.

### Slot tint and its two key layers

The slot tint commands author `Slot::tint`, the optional `Slot::dark_tint` and
`clip.color_tracks`. All of them upgrade a legacy document to schema v7 in the
same revision, stage one clone, commit one revision and change nothing on
failure.

- `set_slot_tint { slot, tint }` — set the static light multiplier.
  `SlotColor::WHITE` with alpha 1 is the identity and is stored by omission.
- `set_slot_dark_tint { slot, dark_tint }` — set the optional dark end of the
  two-color tint, or clear it again with `null`. Every channel must be finite
  and within `0..=1`; a missing slot is `unknown_id`.
- `set_slot_color_key { clip, slot, layer?, time_s, color, interpolation? }` —
  upsert one key in the track for that slot and layer, creating the track when
  absent and keeping keys time-sorted. `layer` is `light` (the default, so an
  omitted field keeps the previous meaning) or `dark`. The light and dark
  tracks of one slot are separate address spaces, so writing one never
  disturbs the other.
- `remove_slot_color_key { clip, slot, layer?, time_s }` — remove that key and
  prune the track once its last key is gone, because the schema rejects empty
  tracks.
- `reset_slot_tint { slot }` — clear the slot's static light and dark ends in
  one revision and drop every color track of that slot in every clip. It only
  removes state, so it upgrades nothing, and one undo restores all of it.

`set_locked_color_keys { keys }` replaces the whole top-level
`locked_color_keys` list with `{ clip, slot, layer, time_s }` entries that
address one tint key each. Every entry must name an existing clip, slot and key
at that layer and exact time, may appear at most once, and an empty list
unlocks every tint key. The list requires schema v7 because the track it names
is a v7 construct. Every other command is checked against it: changing the
key's color or interpolation, removing it, or dropping its track through
`reset_slot_tint` is rejected atomically as `invalid_argument` naming the key,
with the document, revision and both history stacks unchanged. The light and
dark layers lock independently. `set_locked_color_keys` is the explicit unlock
path and is never refused by an existing lock, and a batch applies its commands
in order on one clone, so an unlock, an edit and a re-lock commit as one undo
step.

### Keyed path position and spacing

Two typed commands author `clip.path_tracks`, the schema v8 curves for one
`bone_path` or `weighted_path` constraint's `start` and `spacing`. They
address the constraint by its stable id, share the store contract (one staged
clone, one revision, one notification, and no change at all on failure) and
upgrade a legacy document to schema v8 in the same revision.

- `set_path_key { clip, constraint, channel, time_s, value, interpolation? }` —
  upsert one key at the exact `time_s` in the selected channel, creating the
  track when absent and keeping keys time-sorted. `channel` is `start` for the
  arc length of the first chain joint or `spacing` for the distance between
  consecutive joints. `interpolation` defaults to `linear` and supports the
  same forms as `set_keyframe`. Unknown clip or constraint is `unknown_id`; a
  non-finite time or value, a `spacing` value at or below zero and a
  constraint of another kind are `invalid_argument`; a time outside the clip
  or a key that would break the schema key order fails whole-document
  validation (`invalid_document`) and commits nothing.
- `remove_path_key { clip, constraint, channel, time_s }` — remove that key.
  When it was the channel's last key the channel stays empty and, once both
  channels are empty, the whole track is pruned, because the schema rejects
  empty tracks. A missing track or key is `unknown_id`.

### Keyed path knot and handle deformation

Two further commands author the same `clip.path_tracks` entry's sparse
`deform` block: one keyed displacement per authored point of the curve,
addressed by the point order `PathSpec::points` and `WeightedPathSpec::points`
report (a start knot, then one point per line segment and three per cubic
segment: `control1`, `control2` and the end point). They share the store
contract and the v8 upgrade with the placement commands.

- `set_path_deform_key { clip, constraint, time_s, offsets, interpolation? }` —
  upsert one key whose `offsets: [{ point, offset }]` list is sparse, so an
  absent point keeps a zero displacement there. Entries are sorted by `point`
  because their order carries no meaning, and a repeated `point` is refused
  rather than silently collapsed. An empty list is a keyed rest state. The
  first key captures the path's authored points and wrap flag as its topology
  binding; a later edit or a constraint update that changes the curve is
  refused (`invalid_argument` for this command, whole-document validation for
  the update) until the deformation keys are removed. A non-finite offset, an
  out-of-range or repeated point, a non-path constraint and a non-finite time
  are `invalid_argument`; a key outside the clip is `invalid_document`.
- `remove_path_deform_key { clip, constraint, time_s }` — remove that key. When
  it was the last one the `deform` block is dropped and, once `start` and
  `spacing` are empty too, the whole track is pruned. Placement keys are never
  touched, so keyed position, spacing and deformation stay independent. A
  missing track, deformation block or key is `unknown_id`.

The sampled values are intermediates the runtime interpolates before it
solves the path, so an open path clamps and a closed path wraps the sampled
distance exactly as it does for the authored constants.

### Sparse mesh deformation keys

Three typed commands author `clip.mesh_deform_tracks`, the sparse vertex
`offset` curves sampled by the runtime. They address one mesh attachment by its
document-unique `AttachmentId` (no slot is needed, because the owning slot is
resolved at sample time) and share the store contract: one staged clone, one
revision, one notification, and any failure leaves the document, revision and
history untouched.

- `set_mesh_deform_key { clip, attachment, time_s, offsets?, interpolation? }`
  — insert or update the sparse key at the exact `time_s`.
- `move_mesh_deform_key { clip, attachment, from_time_s, to_time_s }` — move
  one key, preserving its offsets and easing exactly.
- `remove_mesh_deform_key { clip, attachment, time_s }` — delete one key.

Semantics:

- **Sparse upsert.** `offsets` is `[{ vertex, offset: { x, y } }]` and lists
  only the vertices this write touches. A vertex already present in that key
  gets the new offset; a new one is inserted in strictly increasing `vertex`
  order. Every other vertex of that key keeps its stored offset bit-for-bit,
  and every other key keeps its exact time and easing. Payload order does not
  matter; a repeated vertex in one payload is `invalid_argument`.
- **Zero offsets.** An explicit `{ x: 0, y: 0 }` offset removes that vertex's
  sparse entry, because an absent vertex and a zero offset are the same authored
  state. Zero offsets are therefore never stored.
- **Empty key and empty track.** An empty or all-zero `offsets` payload still
  creates the key at `time_s`, which is a valid all-zero state and not an empty
  track. Removing the last key of a track prunes the whole track, because the
  schema rejects empty tracks; the next write recreates it.
- **Conflicting key times.** A key already exists at the target time of a move:
  `invalid_argument`, and nothing changes. Moving to the same time is a no-op
  success. A missing key or track is `unknown_id`.
- **Easing.** Omitting `interpolation` keeps an existing key's easing and uses
  the schema default (`linear`) for a new key, so re-touching a vertex never
  rewrites authored easing by accident. Supplying it replaces that key's easing
  only.
- **Geometry binding.** The first write for an attachment creates the track and
  captures `MeshGeometryBinding { vertices, triangles }` from the current mesh
  attachment. Later document validation compares that binding with the mesh
  exactly, so a retriangulated or reordered mesh rejects the track instead of
  silently reinterpreting offsets. The command rejects an unknown attachment,
  a non-mesh attachment, a vertex index outside the mesh and non-finite
  offsets as `invalid_argument` before anything is staged.
- **Batching.** `batch { commands }` composes several frames and vertex
  selections into a single atomic revision; partial writes are never
  committed.
- **Vertex edits.** The supported vertex commands keep these tracks valid in
  the same atomic revision instead of leaving them stale: `move_mesh_vertex`
  rewrites the recorded rest vertex, `insert_mesh_vertex` appends the new rest
  vertex and interpolates each key's corner offsets, and `remove_mesh_vertex`
  remaps the surviving offsets while rejecting any vertex a key names. See
  [Mesh vertex editing](#mesh-vertex-editing).
- **Linked meshes.** A track is keyed by the canonical concrete `mesh`, so one
  authored track deforms its source and every `linked_mesh` that resolves it, in
  direct, mixed and crossfaded samples alike. Addressing a link directly is
  `invalid_argument` and names the source to key instead, because the link owns
  no geometry of its own. `detach_linked_mesh_attachment` copies the source's
  current geometry into a concrete mesh, so a detached attachment can own an
  independent track from then on.

### Pose corrective shapes

Two typed commands author `AttachmentKind::Mesh::corrective_shapes`, the
pose-driven additive offsets sampled by the runtime. They address one mesh
attachment by its document-unique `AttachmentId` and one shape by its
`CorrectiveShapeId`, which is unique within that mesh, so no slot is needed.
Both share the store contract: one staged clone, one revision, one
notification, and any failure leaves the document, revision and history
untouched.

- `set_mesh_corrective_shape { attachment, shape }` — create or replace one
  named shape. `shape` is the complete
  `{ id, name, driver, from_deg, to_deg, offsets }` payload. A present `id`
  replaces exactly that shape in place, so its blend position in the list is
  kept; a new `id` is appended. Every other shape keeps its id, name, driver,
  arc and offsets.
- `remove_mesh_corrective_shape { attachment, shape }` — remove that one named
  shape. The remaining shapes keep their order and every field, and the mesh
  geometry is untouched. A missing attachment or shape is `unknown_id`.

Validation runs before the first write, so a rejected command stages nothing:

- the `id` must follow the identifier grammar, and a missing driver node is
  `unknown_id`;
- `from_deg` and `to_deg` must be finite, inside `-180..=180` and different,
  so the directed arc always has a non-zero span;
- `offsets` follows the keyed-deformation rules: strictly increasing, unique,
  in-range vertex indices and finite offsets. A duplicate, unordered or
  out-of-range entry and a non-finite offset are `invalid_argument`;
- a non-mesh attachment is `invalid_argument` and an unknown attachment is
  `unknown_id`.

Corrective coverage of a mesh is additive, so an empty list is the neutral
document and a mesh that never authored a shape serializes exactly as before.
Neither command changes `schema_version`, because a mesh attachment already
requires v2.

A corrective set lives on the canonical concrete mesh, like a deformation
track: a `linked_mesh` resolves the source set once per draw and stores none of
its own, so addressing a link here is `invalid_argument`.
`detach_linked_mesh_attachment` copies the set into the new concrete mesh in
the same revision, which keeps the detached copy corrected while later source
edits stop reaching it. See [Linked mesh creation and detaching](#linked-mesh-creation-and-detaching).

Wire examples:

```json
{ "base_revision": 3, "command": { "type": "set_mesh_corrective_shape",
  "attachment": "body_mesh", "shape": { "id": "bend", "name": "Bend",
  "driver": "arm", "from_deg": 0.0, "to_deg": 90.0,
  "offsets": [{ "vertex": 3, "offset": { "x": 0.0, "y": 0.2 } }] } } }

{ "base_revision": 4, "command": { "type": "remove_mesh_corrective_shape",
  "attachment": "body_mesh", "shape": "bend" } }
```

A vertex edit keeps correctives valid in the same atomic revision:
`insert_mesh_vertex` gives the appended vertex the barycentric interpolation
of the corner offsets of every shape, and `remove_mesh_vertex` rejects a
vertex any shape corrects and remaps the surviving offsets. See
[Mesh vertex editing](#mesh-vertex-editing).

### Baking the modifier stack into one clip

- `bake_modifiers { clip, fps }` — replace that clip's transform tracks with
  ordinary local transform keys solved by the runtime sampler, as one atomic
  revision. `fps` is a required integer in `1..=120`; `clip` is the clip id.
  The command is additive and never edits another clip.

What it does:

1. Sample times are `0, 1/fps, 2/fps, ...` plus the exact `duration_s`
   endpoint, so a non-looping clip ends on its real last pose and a looping
   clip repeats its frame-0 pose on the seam at `duration_s`. Sample times are
   strictly increasing: a frame that would land on or after `duration_s` is
   dropped in favour of the exact endpoint.
2. `avengine-animator-runtime::sample` is the only solver. Each sample is taken
   from the current clip at that time, so the clip's own transform keys, its
   mask, enabled constraints, constant `blend` and keyed influence curves all
   contribute exactly as during playback.
3. Every skeleton node gets one ordinary `NodeTransformTrack` keyed at every
   sample time in `translation`, `rotation` and `scale`, all with `linear`
   interpolation. Baked poses match the unbaked sample exactly at the sample
   times; between them the clip is a plain linear interpolation of the keys.
4. `clip.mask` is cleared, because the baked tracks cover every node and must
   not be filtered again. The document's `masks` are untouched.
5. Every modifier-stack entry gets a single `0` influence key on this clip, so
   the solved pose is never re-modified. No other clip's influence tracks and
   no `Constraint::blend` change.
6. `attachment_tracks`, `draw_order_tracks`, `events`, `id`, `name`,
   `duration_s` and `looping` are preserved.

Budgets are checked before any allocation or sampling: at most
`MAX_BAKE_FRAMES` (12 000) frame intervals and at most `MAX_BAKE_NODE_SAMPLES`
(120 000) `frame x node` locals (three keys each). A bake is rejected with
`invalid_argument` for an `fps` outside `1..=120`, an empty modifier stack, a
non-finite or non-positive `duration_s`, an exceeded budget or an unsolvable
constraint; an unknown clip is `unknown_id`. Nothing is committed on failure.

Because the bake writes per-clip influence tracks, it upgrades a v1 document to
`schema_version: 2` in the same revision; undo restores the previous v1
document byte for byte.

### Baking procedural motion

- `bake_procedural_motion { clip, start_s, end_s, tolerance?, samples_per_span? }`
  — replace one selected clip interval's cubic motion with ordinary editable
  `linear` keys measured within `tolerance`, as one atomic revision. It needs no
  modifier stack, so it bakes clips authored by the procedural generators in
  place. `tolerance` defaults to `DEFAULT_PROCEDURAL_BAKE_TOLERANCE` and
  `samples_per_span` to `DEFAULT_PROCEDURAL_BAKE_SAMPLES_PER_SPAN`.

Cubic-Bezier segments overlapping `start_s..=end_s` are subdivided until every
probe inside each resulting segment is within `tolerance`. Stepped holds and
linear segments keep their interpolation exactly, keys outside the interval
keep their authored time, value and interpolation, and boundary keys are
sampled from the original clip. Rotation error uses the shortest wrapped angle;
translation and scale use Euclidean distance. The successful apply reports
`keys_before`, `keys_after` and the measured `max_error`.

An unknown clip is `unknown_id`. A non-finite, non-positive or inverted
interval, an interval beyond the clip duration, an invalid tolerance or probe
count, an exceeded key budget or a segment that cannot reach tolerance is
`invalid_argument`, and nothing is committed. The command is version-neutral:
it leaves `schema_version` and every clipped-modifier field untouched, and it
never edits another clip.

### Baking a motion variant interval

- `bake_motion_variant { request, variant, start_s, end_s, fps }`
  — regenerate one deterministic motion variant from the same closed
  `MotionVariantsRequest` a preview uses and re-author `start_s..=end_s` as
  ordinary editable `linear` local transform keys on integer `1 / fps`
  frames, as one atomic revision. `request.clip` selects the base clip;
  `variant` is a zero-based index in the generated list and `fps` must be in
  `1..=120`.

The bake writes translation, rotation and scale for every offset node and,
when the rigid support correction is non-zero, for every root node, because a
root translation carries that world shift. Keys strictly outside the
interval keep their authored time, value and interpolation; keys at the
boundaries and inside it are replaced. The apply reports `variant`, `frames`
and `keys_before`/`keys_after`.

An unknown clip is `unknown_id`. An inverted or out-of-clip interval, an
invalid `fps`, an unknown variant index, an exceeded key budget or a clip
whose enabled constraint still changes it is `invalid_argument`, and nothing
is committed. The command is version-neutral and never edits another clip.

The bake is checked against the document's bone locks like every other
command: when any node it would rewrite is protected, the whole revision is
rejected as `invalid_argument` naming that bone, with the document, revision
and both history stacks unchanged. Unlocking the bone first - alone or in the
same batch ahead of the bake, then re-locking after it - lets the bake commit,
so one batch and one undo cover the unlock, the bake and the re-lock.

### Switching a two-bone chain between IK and FK

`switch_two_bone_ik_to_fk { clip, constraint, time_s }` and
`switch_two_bone_fk_to_ik { clip, constraint, time_s }` change one `two_bone_ik`
entry's mode at one exact clip-local frame without moving the chain's world
joints. Both are one atomic, undoable revision. Both require the entry to name
a contiguous `root -> mid -> tip` chain, and both write per-clip influence keys,
which are a schema v2 construct: a v1 document upgrades to `schema_version: 2`
in the same revision, and undo restores the previous version byte for byte.

What they do:

1. The clip and frame are validated. `time_s` is finite and in
   `0.0..duration_s` (endpoint excluded) for a looping clip and
   `0.0..=duration_s` for a non-looping clip, because those are the times
   sampling resolves to themselves. An unknown clip or constraint is
   `unknown_id`; an entry whose kind is not `two_bone_ik` is
   `invalid_argument`.
2. The current frame is sampled through `avengine_animator_runtime::sample`
   with the document's own mask, stack and keyed influence curves, so the
   switch observes exactly the pose playback shows.
3. **IK -> FK** requires the entry to be enabled with non-zero influence at the
   frame. The solved `root` and `mid` local translations, rotations and scales
   are written as ordinary `linear` keys at exactly `time_s`; `tip` is not
   keyed because the two-bone solver never rotates it. The influence then steps
   to `0` at that frame, so the chain is FK-driven from then on.
4. **FK -> IK** requires the entry to be enabled, inert (`0` influence) at the
   frame and to have a positive constant `blend`. The FK pose's tip bone end
   (`world(tip) * (length.unwrap_or(0), 0)`) becomes the target: the `target`
   node gets a `linear` translation key at `time_s` that puts its world origin
   exactly there. The influence then steps to the entry's `blend` at that
   frame. An existing target translation key exactly at `time_s` is accepted
   when it already maps to that world point and otherwise rejected as
   `invalid_argument`, so a switch never silently overwrites authored target
   animation.
5. In both directions the influence is a hard step at `time_s`: the key at the
   frame is `stepped`, and the segment that ends there must already be stepped
   or flat. A curve still easing into `time_s` is rejected, because rewriting
   its endpoint would change samples before the switch. Every key before the
   switch keeps its exact time, value and interpolation.
6. The chain's world `root`, `mid` and `tip` origins plus the tip bone end are
   measured before and after the edit. The command fails with
   `invalid_argument`, naming the joint and the measured distance, when any of
   them moves more than `TWO_BONE_SWITCH_TOLERANCE` (`1e-9` rig units), and
   commits nothing. An unreachable target is therefore captured in its exact
   best-effort extended or folded pose, a pose baked at exactly full extension
   re-solves onto itself and round trips, and a degenerate or singular chain
   that the solver leaves unchanged is captured unchanged.
7. The clip mask must let every key the switch writes apply (`root` and `mid`
   for IK -> FK, `target` for FK -> IK). A mask that excludes one of those
   nodes is `invalid_argument` instead of a key the transform overlay silently
   ignores. `clip.mask` itself is never modified, and no other clip, node or
   constraint entry is touched.

Because the frame is sampled through the whole stack, independent rotation and
scale inheritance and `parameter_driver` entries feed both the measured pose
and the bake. A driver whose source is one of the nodes the switch bakes, or
whose target channel is the pin the FK -> IK direction writes, cannot keep both
the driven pose and the switch; the measured-move check refuses it atomically
instead of committing a chain that moved. A driver sourced outside the baked
nodes keeps its exact output across both directions.

A bounded `two_bone_ik` entry keeps working through the switch: the sampled
`root` and `mid` scales are baked exactly as the bounded solver produced them,
so a stretched or squashed chain does not snap back to the rest scale at the
switch frame or on the FK -> IK round trip. Both commands write only the
requested frame; every other frame keeps its authored keys and its sampled
value, and only frames after the switch follow the new mode.

Neither command re-solves a neighbouring frame, which bounds what each mode
change means between keys. A sample strictly before `time_s` keeps its exact
previous value, and the chain stays continuous across the switch: in the
`aim_cycle` fixture, whose `arm` rotation is keyed only at `0.0` and `1.0`, the
frames at `0.1`, `0.2`, `0.3` and `0.35` s move `0` rig units, and a sample
`1e-6` s past the switch frame moves `8.2e-6` rig units. After IK -> FK the
chain follows its baked keys and interpolates toward the next authored key
instead of tracking the target, so the later samples leave the IK solve by
1.59 rig units at `0.6` s and 3.47 rig units at `0.9` s. After FK -> IK the
target holds the one pinned point, so every later frame keeps the tip bone end
on it (measured within `1.3e-15` rig units) while the clip's authored rotation
keeps advancing, leaving the FK pose the clip would have taken by 0.21 rig
units at `0.6` s and 0.52 rig units at `0.9` s. Author a key on the following
frame, or bake the range, when that gap matters.

A chain at exact full extension round trips through both switches. The
analytic two-link solve has a singular triangle there, but the runtime treats a
target within a few ulps of the rest reach as extension, so re-solving the
baked straight pose reproduces it exactly (`0` rig units in the regressions)
instead of sweeping the elbow by `2.6e-8`. The `1e-9` joint tolerance is
unchanged and every other refusal still applies: a bent FK pose whose pole asks
for the other elbow branch is still refused with the measured `mid origin`
move. A target one nanometre inside the reach is still a real bend, and a folded
chain whose pole sits exactly on the root-to-target line still round trips.

A target a nanometre inside the reach is also where the round trip is least
well conditioned. The return switch pins the target onto the baked tip end, and
that world/parent round trip can move the pinned point about one ulp; the
near-singular solve amplifies it to `4.1e-12` rig units at the switch frame,
far below the `1e-9` tolerance, while `1e-6` inside the reach measures `3.2e-13`.
The same holds for earlier frames of a clip that is still IK-active before the
switch: FK -> IK keys the target at `time_s`, and a key with no earlier key of
its own is held backwards, so those samples respond to the keyed value instead
of the node local by the same sub-nanometre amount. The plain
FK-before-the-switch case is unaffected because the entry is inert there.

Measured preservation (see `tests/two_bone_switch.rs`): an IK -> FK bake
reproduces the switched frame bit for bit (`0` rig units) for straight, bent,
unreachable and degenerate poses, including rotated and scaled parents, and for
a bounded stretch pose. An FK -> IK switch reproduces the FK pose within
`~1.2e-14` rig units for straight and bent poses under a transformed parent, the
bounded squash round trip preserves the sampled scale within `2e-9`, and the
IK -> FK -> IK round trip is exact at the switched frame. Each of those tests
also checks that the switch added keys to the switched frame alone, so a
neighbouring frame is never authored by the edit.

### Image attachment to mesh conversion

- `convert_image_attachment_to_mesh { slot, attachment, alpha }` — replace one
  image attachment with a `mesh` attachment as one atomic revision. The caller
  supplies bounded alpha coverage for the image's source region; tracing and
  triangulation are the runtime alpha helpers, so this crate owns no second
  contour or triangulation implementation.

`alpha` is `{ width, height, coverage, threshold?, grid_step? }`. `coverage`
holds `width * height` row-major values in `0..=1` at the runtime mask bounds
(at most 8192 pixels per side and 16 777 216 pixels total), `threshold`
defaults to `0.5` and must lie in `0..=1`, and `grid_step` is the optional
triangulation density in pixels (`None` keeps the boundary-only mesh, `1` is
the finest lattice mesh, `0` is rejected). The mask must cover exactly the
attachment's source region: `region` width and height when set, the whole image
otherwise.

What it does:

1. Resolve the slot, then the attachment inside that slot, and require an
   `image` kind. Unknown ids are `unknown_id`; a non-image attachment is
   `invalid_argument`.
2. Validate coverage, threshold and dimensions through
   `avengine_animator_runtime::AlphaMask`, trace with `trace_alpha_contours`
   and triangulate with
   `triangulate_alpha_contours_with_options`. An empty mask, a rejected
   topology, a mismatched region or a density that exceeds the mesh limits is
   `invalid_argument` and commits nothing.
3. Map pixel-corner vertices into attachment-local rig units with the pixel
   `y` flip and the image's displayed size:
   `x = (px - width / 2) * size.x / width` and
   `y = (height / 2 - py) * size.y / height`. The mesh therefore covers the
   image's original rectangle exactly, so placement, pivot and the size mapping
   do not move.
4. Write normalized UVs `u = px / width`, `v = py / height`, so `v = 0` is the
   top image row and the orientation holds for asymmetric regions.
5. Re-emit every alpha triangle counter-clockwise, because the `y` flip
   reverses the winding the raster tracer produces.
6. Preserve the attachment's `id`, `name`, `pivot`, `asset` and `region`, keep
   the slot's `bone`, layer and draw order untouched, and store no bone
   influences, so a converted mesh stays rigid until weights are assigned.

A mesh attachment requires schema v2, so the command upgrades a v1 document in
the same revision; undo restores the previous v1 document with the image
attachment byte for byte.

### Linked mesh creation and detaching

- `create_linked_mesh_attachment { source, skin, id, name, asset, region, pivot
  }` — insert a `linked_mesh` attachment into `skin` for the slot that owns the
  concrete mesh `source`. `id` must be a new document-wide attachment id and
  `name` defaults to empty. The link takes `asset` as its own texture, an
  optional source-pixel `region`, and an optional `pivot` that defaults to the
  source attachment's pivot when omitted. No geometry, UVs, triangles or bone
  influences are copied: they stay on `source` and are resolved one hop at
  sample time, so later source edits, including mesh weight edits, mesh vertex
  edits, diagonal flips and persistent weight locks, are visible to every link. `skin` may be the
  skin that owns `source` or any other skin; if it has no entry for the slot yet,
  an empty `SlotSkin` is created so the link can be attached.
- `detach_linked_mesh_attachment { slot, attachment }` — replace one
  `linked_mesh` with an independent concrete `mesh`. The new mesh copies the
  source's current vertices, UVs, triangle indices, bone influences and
  persistent bone weight locks, so it
  draws identically at the moment of detaching and then stops following later
  source edits. The attachment keeps its own `id`, `name`, `pivot`, `asset` and
  `region`, and its slot binding is untouched, so target identity, texture,
  region and placement do not move. Other links to the same source are
  unaffected, and the detached mesh may serve as a source for new links.

Creation errors are atomic: an unknown source is `unknown_id` with
`kind: "mesh attachment"`, a source that is not a concrete `mesh` (a link, an
image or a shape) is `invalid_argument`, an unknown `skin` is `unknown_id`, and
an already used attachment id is `invalid_argument`. Detaching an attachment
that is not a linked mesh is `invalid_argument`; an unknown slot or attachment is
`unknown_id`. A link needs schema v3, so `create_linked_mesh_attachment`
upgrades a v1 or v2 document directly to `schema_version: 3` in the same
revision; a `batch` uses the highest version its commands need, so converting an
image and creating a link in one batch reaches v3 while conversion alone stays
at v2. Detaching keeps v3, because the document already carries a link. Every
schema v2 command keeps working unchanged on a v3 document: version gates are
minimums, so weights, constraints, influence keys and image-to-mesh conversion
never downgrade a v3 document or get rejected because it already carries a link.

No command deletes or replaces an attachment in place, so the only way to drop
or retarget a link source is `replace_document`. That path is protected by
validation: a replacement whose source is missing, no longer a concrete mesh or
owned by another slot is rejected as `invalid_document` and commits nothing, so
a dangling link cannot be persisted.

### Image region authoring and atlas import

Document regions are source pixels, not sheet metadata: `image`, `mesh` and
`linked_mesh` attachments all carry `region: Option<[u16; 4]>` and the schema
only checks that a region has a positive area. Five commands author that field
through the shared atlas record in `avengine-animator-schema::atlas`:

- `create_image_attachment` adds an `image` attachment with the caller's stable
  id, name, asset, region, pivot and displayed size. The attachment joins the
  skin that already places `slot`, or the default skin when no skin references
  it yet. A taken id, an unknown slot or a non-positive size is refused
  atomically.
- `crop_image_attachment_region` shrinks the sampled rectangle without moving
  the artwork. The displayed size scales with the crop, and the pivot offset
  follows the crop centre, so source pixel `(x, y)` renders at the same
  attachment-local point before and after the crop. The rectangle must lie
  inside the attachment's current region, and an attachment that samples its
  whole image must record a region first, because a whole-image attachment does
  not store the decoded source size.
- `set_image_attachment_region` replaces the region (`keep`, `whole` or an
  explicit rectangle), the whole pivot and the displayed size, and leaves any
  member it does not name alone. Clearing a region needs an explicit `size`,
  since the drawn extent of the whole image is not recorded. A `mesh` or
  `linked_mesh` attachment is refused as `invalid_argument`: its region follows
  its UVs and vertices, which this command does not touch.
- `rename_asset` rewrites the `textures` key and the asset of every attachment
  that samples it in one revision. Attachment ids, names, pivots, regions, sizes,
  slot bindings and every track that names an attachment stay byte for byte
  unchanged, so a rename never renumbers artwork identity. An unknown source
  asset is `unknown_id`; a target that already exists is `invalid_argument`.
- `import_atlas_metadata` applies one `AtlasMetadata` record. `sheet` becomes
  the asset every placement samples and `sheet_path`, when present, adds or
  replaces that asset's `textures` entry. Each `AtlasPlacement { attachment,
  name, slot, asset, pivot?, size? }` names one attachment id and one region key
  of the record. The record is validated first; a region resolves to its
  visible page cell (the trimmed sub-rectangle when the record trims it),
  its size in source pixels and an attachment rotation that undoes the packing
  quarter turn, so a trimmed or rotated region draws exactly where the
  untrimmed source would. A placement whose id already exists in that slot on
  the same sheet is updated in place, so re-importing a corrected sheet keeps
  every id; a mismatched attachment, a duplicate placement, an undeclared
  region, an unknown slot and an unreadable record are all refused atomically.
  Regions the record declares but no placement names are left unused: they are
  never pruned and never turned into placeholder attachments, because the record
  file is the single source of truth for them and the document layer only writes
  attachments a placement names.

Two placements may share one region and a region no placement names stays
unused and untouched, because a region is never identified by its rectangle,
slot or file name: on the document side identity is the attachment id, and on
the sheet side it is the region asset. Every one of these commands is a single
revision and a single undo step, and a refusal leaves the document, revision and
both history stacks untouched.

Image-side state has two narrow locks that stack independently.
`set_locked_attachments` lists stable attachment ids whose whole record is
protected, so a crop, a region, pivot or size edit, a shared asset rename, a bulk
import, a mesh vertex, weight or corrective write and a whole `replace_document`
are refused atomically while that id is listed. `set_locked_assets` lists stable
asset ids and protects the sheet instead: its declared `textures` path and every
attachment that samples it, so a rename in either direction, an import that
would grant, replace or drop its path or place a region on it, a region edit on
a sampling attachment and a whole `replace_document` are refused. Both name one
attachment or one asset, never a slot or a clip, so an unlocked sibling of the
same slot or sheet stays editable and shared rectangles stay separately
authorable; a declared sheet no attachment samples is a valid asset target, which
keeps unused data protected.

Their relationship to the other five guards is measured rather than assumed.
`locked_bones`, `locked_tracks`, `locked_keys`, `locked_color_keys`,
`locked_time_ranges`, `locked_attachments` and `locked_assets` are snapshotted
before every command except the lock setters and a `batch`, and compared
afterwards, so each lock refuses a change to the state it protects and nothing
else. The attachment guard runs before the asset guard, so a refusal names the
narrower lock first. Each traversal of a `batch` re-guards every inner command on
the same staged clone, so an import that runs before a refused locked edit is
discarded with the rest of the batch, while unlocking, editing and re-locking in
one batch commits as a single revision. A per-vertex mesh weight lock lives
inside the locked mesh record, so it is protected together with the geometry it
belongs to.

### Mesh vertex and diagonal editing

Four commands edit the geometry of an existing `mesh` attachment. `slot` and
`attachment` resolve the mesh exactly like the image conversion: an unknown
slot or attachment is `unknown_id`, a non-mesh attachment or any rejected edit
is `invalid_argument`. A direct edit on a `linked_mesh` is rejected with
`invalid_argument` naming the concrete `source` to edit instead, so a link never
silently forks its geometry from the source every skin resolves. A mesh already
requires schema v2, so these commands
never change `schema_version`. Each command is one atomic revision with one
notification, rolls back with its enclosing `batch`, and is undone or redone as
a whole document state. Source edits stay visible to every link, because links
copy no geometry and resolve one hop at sample time.

- `move_mesh_vertex { slot, attachment, vertex, position }` — move one vertex
to `position` in attachment-local rig units. `vertex` indexes `vertices` and
`position` must be finite. Only that point changes: every UV, bone weight,
triangle and other vertex stays byte-for-byte unchanged. The edit is rejected
when an incident triangle would become clockwise, collinear or non-finite, so
the stored positive counter-clockwise winding is never broken.
- `insert_mesh_vertex { slot, attachment, triangle, position }` — insert one
vertex strictly inside the triangle at index `triangle`. `position` must be
finite and strictly inside the open triangle; an edge or corner would create a
degenerate triangle and is rejected. The vertex is appended to `vertices`, so
every existing vertex index is preserved. Its UV and every bone weight are the
barycentric interpolation of the three corners at `position`, clamped to `0..=1`
and renormalized across the bones so the committed weights sum to `1`. Rigid
meshes have no weights to normalize and stay rigid. The new vertex joins no
`bone_weight_locks` row. The addressed triangle becomes three
counter-clockwise triangles; every other triangle is untouched. A mesh already
at `MAX_MESH_VERTICES` is rejected.
- `remove_mesh_vertex { slot, attachment, vertex }` — remove one vertex and
retriangulate only the one-ring hole its incident triangles leave behind. Every
retained triangle keeps its data, and its indices are explicitly remapped:
indices above the removed vertex shift down by one, indices below keep their
value. The removed vertex's UV, its weight in every influence and its entry in
every `bone_weight_locks` vertex list are dropped at the same index, so the
remaining weights are unchanged and still sum to `1` and every surviving lock
keeps the exact cells it pinned. A vertex pinned by any lock is rejected with
`invalid_argument` rather than removed and unlocked.

Supported removal topology is one manifold fan around the vertex: an interior
vertex whose incident triangles form one closed cycle, or a boundary vertex
whose incident triangles form one open chain. The ring polygon must be simple
and ear-clippable in counter-clockwise order. Removal is rejected with
`invalid_argument` for an unreferenced vertex, two or more fans or duplicate
ring edges, a ring edge shared by more than one retained triangle, a
self-intersecting or non-ear-clippable ring, a one-ring above
`MAX_VERTEX_RING` (1024), or a removal that would leave fewer than three
vertices or no triangle.
- `flip_mesh_diagonal { slot, attachment, edge }` — flip one interior
  diagonal to the quad's other diagonal. `edge` holds the two endpoints of an
  existing edge shared by exactly two triangles that traverse it in opposite
  directions. Those two triangles are replaced in place by the two triangles
  across the opposite diagonal, so triangle order, `vertices`, `uvs`, every
  bone weight and every `bone_weight_locks` row stay byte-for-byte unchanged and
  stable vertex identity does not move. The flip is rejected with
  `invalid_argument` when the edge borders the mesh, is used by three or more
  triangles or by two that agree on its direction, when the quad is
  self-intersecting, degenerate or non-convex, when the new diagonal crosses
  another mesh edge, or when that diagonal already exists elsewhere.

All four commands keep every `mesh_deform_tracks` entry bound to the edited
attachment valid and lossless, because a track records an exact copy of the
rest geometry and any drift makes the whole document fail validation.

- A move rewrites the track's recorded rest vertex to the new position, so the
  binding stays exact. Its keys and offsets are untouched; the authored offset
  now displaces the moved rest point, and no keyed cell is dropped.
- An insert appends the new rest vertex and its three split triangles to the
  binding, and every key receives the barycentric interpolation of the corner
  offsets, treating an absent corner as zero. A cell that interpolates to zero
  is omitted because an absent vertex already means a zero offset, so
  unaffected keys keep their sparse canonical order. Only a non-finite
  interpolation is rejected, atomically and with `invalid_argument`.
- A removal rejects any vertex named by a key of a bound track with
  `invalid_argument` instead of silently discarding authored animation. Every
  surviving offset follows the same index remap as the vertices and triangles,
  so the track keeps animating the same vertices.
- A flip rewrites the recorded triangles of the binding and touches no key or
  offset: a flip introduces no vertex, so the sparse offset encoding keeps
  addressing exactly the same stable indices.
- Corrective shapes follow the same rules without a geometry binding: an insert
  appends the new vertex and interpolates each shape's corner offsets exactly
  like a key, and a removal rejects a vertex any corrective names and remaps
  every surviving corrective offset. See
  [Pose corrective shapes](#pose-corrective-shapes).

Locks and tracks compose: a single removal remaps both, a lock still rejects
its own vertex, and one undo or redo restores or reapplies the geometry, the
tracks and the locks together as one document state. Edits never touch a track
bound to another attachment.

Wire examples:

```json
{ "base_revision": 3, "command": { "type": "move_mesh_vertex",
  "slot": "body", "attachment": "body_mesh", "vertex": 4,
  "position": { "x": 1.25, "y": 1.0 } } }

{ "base_revision": 4, "command": { "type": "insert_mesh_vertex",
  "slot": "body", "attachment": "body_mesh", "triangle": 0,
  "position": { "x": 0.66, "y": 0.33 } } }

{ "base_revision": 5, "command": { "type": "remove_mesh_vertex",
  "slot": "body", "attachment": "body_mesh", "vertex": 4 } }

{ "base_revision": 6, "command": { "type": "flip_mesh_diagonal",
  "slot": "body", "attachment": "body_mesh", "edge": [1, 4] } }
```

Each command is document-only here: the editor, WebAssembly and MCP surfaces
reach it through the same atomic command and revision contract, and runtime
sampling of the offsets is described in the runtime guide.

### Selective acceptance of proposed edits

`apply_proposed_edits` turns a comparison into a reviewable edit: the caller
sends an explicit `edits` list of proposed key changes and a `selections` list
of the channel intervals it accepts. Nothing else is read, copied or inferred.

Each edit is internally tagged by `kind`:

- `{"kind": "set", "clip", "node", "channel", "time_s", "value", "interpolation?"}`
  inserts or replaces one key at its own time.
- `{"kind": "move", "clip", "node", "channel", "from_time_s", "to_time_s"}`
  retimes one existing key.
- `{"kind": "remove", "clip", "node", "channel", "time_s"}` removes one key.

Each selection is `{ clip, node, channels, start_s, end_s }`, where
`channels` names the accepted transform channels and `start_s..=end_s` is the
inclusive time selection. The interval must be finite, start at or after `0`,
end at or before the clip duration and satisfy `start_s <= end_s`; an unknown
clip or node is `unknown_id` and an invalid interval is `invalid_argument`.
Each selection is validated even when it selects nothing.

An edit is applied only when one selection names its clip, node and channel and
its source time (the key time, or a move's `from_time_s`) lies inside the
inclusive interval. Unselected edits are ignored, and omission never deletes a
key: a key survives unless a selected `remove` names it. A selected `move` must
land inside the same selection it came from; a destination outside it is
`invalid_argument`, and a destination outside the clip duration is refused for
the same reason. A selected `set` upserts exactly its key, so other channels,
keys outside every selected interval, clip metadata and document metadata stay
untouched. Repeated selected edits for one key address are `invalid_argument`
rather than order-dependent.

The store applies all selected edits to one staged clone, so a rejected edit
rolls back every earlier one and one bad selection cannot leave a partial
review. The whole command is compared with the lock state captured before it
runs, so a locked bone, track, key or time range that a selected edit would
change refuses the command as `invalid_argument` with the document, revision and
both history stacks unchanged. A value edit at an already keyed time inside a
locked time range is accepted because the protected key-time set does not
change. On success the selected edits commit as one revision and one undo step,
and `redo` restores them as one step.

### Version policy

Documents stay at the version they were loaded with until a command needs more,
and are never downgraded:

- `add_constraint` or `update_constraint` with a v2 `kind` (`look_at`,
  `rotation_limit`, `spring_bone`, `foot_lock`, `two_bone_ik`,
  `copy_transform`, `bone_path`), `set_influence_key`, `bake_modifiers`,
  `convert_image_attachment_to_mesh` and every `*_mesh_deform_key` command
  upgrade a v1 document to `schema_version: 2` inside the same revision.
- `add_constraint` or `update_constraint` with the v3 `kind`
  `parameter_driver` upgrades a v1 or v2 document directly to
  `schema_version: 3`. A driver graph validation refuses (a self-dependency, a
  second writer for one parameter, or an indirect cycle) leaves the document,
  its version, its history and its subscribers untouched.
- `add_constraint` or `update_constraint` with the v6 `kind` `weighted_path`
  upgrades a document directly to `schema_version: 6`. Validation refuses
  unknown or duplicate drivers, influences whose weights do not sum to one, and
  a driver that is a chain member or a descendant of one, leaving the
  document, its version, its history and its subscribers untouched. The
  optional `mode` field of `bone_path` and `weighted_path` authors tangent
  (the default, omitted from output) or `chain_scale` placement, so selecting
  it changes no schema version, commits and undoes as one ordinary revision and
  keeps a v2 or v6 document's old JSON and RON round-tripping byte-identically.
- `create_linked_mesh_attachment` upgrades a v1 or v2 document directly to
  `schema_version: 3`, because a linked mesh is a v3 construct. The
  upgrade never passes through an intermediate version: the committed document
  carries exactly the highest version its content needs, and a `batch` uses the
  maximum over its commands.
- Deleting the last v2 constraint or influence track leaves the document at v2,
  and detaching the last linked mesh leaves it at v3.
- `set_slot_range_mask` upgrades a v1, v2 or v3 document to
  `schema_version: 4`, because a slot range clipping mask is the only v4
  construct. Removing the last mask leaves the document at v4, and undo restores
  the previous version exactly.
- `set_path_key` upgrades a v1 to v7 document directly to `schema_version: 8`,
  because a keyed path position or spacing is the only v8 construct.
  `remove_path_key` leaves the document at v8, and undo restores the previous
  version exactly.
- `create_image_attachment`, `crop_image_attachment_region`,
  `set_image_attachment_region`, `rename_asset`, `import_atlas_metadata`,
  `set_locked_attachments` and `set_locked_assets` write only v1 fields (`region`, `pivot`, `size`,
  `textures` keys, asset ids) and the version-neutral lock lists, so they never
  change `schema_version`. An atlas import into a v1 project therefore keeps
  `schema_version: 1`, and undo restores the previous version and bytes exactly
  like every other command.
- `replace_document` never auto-upgrades: a replacement document declares its
  own version, so a v1 replacement carrying v2 or v3 content fails with
  `invalid_document` / `VersionRestricted`.
- Undo restores the whole previous document, including a v1 `schema_version`.
- The upgrade is repeatable: running the same command sequence again commits the
  same document and the same version, a command whose version is already
  satisfied leaves it unchanged, and a repeated `set_slot_range_mask` upserts
  the one mask by id.
- A document declaring a version this crate does not support is refused as
  `unsupported_schema_version` before anything is staged, so the live document,
  its revision and both history stacks stay untouched and the caller's copy is
  preserved rather than half-migrated.

Clip duplicate, rename and duration changes remain `replace_document` edits. The
commands above stay coherent under them: ids are stable across renames,
duplicated clips carry their own copy of each influence track, and a shortening
that would leave a transform, attachment, draw-order, influence, color or path
key beyond the new `duration_s` is rejected atomically, so the host prunes the keys
first (optionally inside one `batch`).

Stable error codes: `stale_revision`, `invalid_argument`, `unknown_id`,
`invalid_document`, `parse_error`, `unsupported_schema_version`, `not_loaded`.

### Mesh weight normalization

`normalize_mesh_weights(&mut [MeshBoneInfluence], &[Vec<bool>])` is a reusable,
deterministic helper for the existing `MeshBoneInfluence` format; it adds no
document fields and is not a command. The lock matrix is explicit and parallel
to the influences and vertices (`locks[bone][vertex] == true` pins that weight).
Pass all-false rows for the unlocked case. An empty influence list with an empty
lock list is a no-op.

- Every input is validated before writing: bone ids must be valid and distinct,
influences must be non-empty with one weight per vertex, lock rows and columns
must match those dimensions, and every weight must be finite and within
`0..=1`.
- A vertex whose total is already within `MESH_BONE_INFLUENCE_SUM_TOLERANCE` is
left unchanged. This includes all-locked vertices, which are accepted within
tolerance and rejected with `ImpossibleLocks` otherwise.
- For a vertex outside tolerance, locked weights stay bit-for-bit unchanged and
unlocked weights are scaled to make the total `1`. A locked sum below `1` is
allowed whenever unlocked influences exist, because they fill the remaining
mass; only locks summing above `1 + tolerance` or all-locked vertices outside
tolerance are `ImpossibleLocks`.
- Zero-sum policy: when the positive mass remaining after locks meets unlocked
weights that are all zero, that mass is split equally across the unlocked bones
in influence array order. If locked weights already sum to `1`, unlocked weights
become `0`.
- Errors are atomic: the slice is untouched unless every vertex succeeds.
`Ok(())` guarantees schema range and sum tolerance; bone existence in a
skeleton still comes from whole-document validation.

### Automatic mesh weights

`assign_automatic_mesh_weights(&document, &slot_id, &attachment_id, &chain,
&locks) -> Result<Vec<MeshBoneInfluence>, AutomaticWeightError>` computes
normalized influences for one mesh attachment from selected bones without
mutating the document. It is deterministic, pure and separate from the command
store; it adds no schema fields and is not a command.

- `chain` is the selected bone order and becomes the returned influence order.
Each entry must be a distinct existing skeleton node; an empty chain is
rejected.
- Mesh vertices are attachment-local rest points mapped into rest document space
by `W_rest(slot.bone) * Pivot(offset, rotation)`, using `Node::rest` (never
`Node::local`). Transformed rigs and pivots therefore share the runtime bind
math. The slot and attachment must exist and the attachment must be a mesh.
- Each selected bone is a rest-space segment from its world origin to its local
`+X` point at `Node::length` (an absent or scaled-to-zero length is a point
segment). Unlocked weights are inverse-square distance ratios to those
segments, computed against the closest unlocked bone. A bone passing exactly
through the vertex receives all mass; exact zero-distance ties split equally,
and equal positive distances produce equal weights. Reordering the chain only
reorders output rows.
- `locks` is explicit and parallel to the chain and vertices
(`locks[bone][vertex]`). `Some(weight)` pins that exact weight and locks it;
`None` lets geometry assign it. Pass all-`None` rows for the unlocked case.
Raw geometry weights are then run through `normalize_mesh_weights`, so locked
values stay bit-for-bit unchanged, a locked sum below `1` is filled by unlocked
influences, the zero-sum policy is shared, and impossible locks or invalid
values surface as `AutomaticWeightError::Normalization`. The lock matrix must
have one row per selected bone and one column per mesh vertex.
- Empty meshes, non-finite vertices or pivots, invalid bone lengths, malformed
rest hierarchies and non-finite rest points are rejected before any output is
returned. `Ok` output satisfies the schema's weight range and sum tolerance
when stored on the mesh.
- Automatic weighting accumulates `Node::rest` with the shared runtime
  composition (`compose_world`, which applies the per-node `inherit_rotation`
  and `inherit_scale` flags and reduces to the legacy `parent_world * local`
  product when both are true). Weight assignment therefore agrees with the
  runtime rest pose and the mesh bind chain on rigs that disable parent rotation
  or scale; `document/tests/auto_weights.rs` covers the flagged rest hierarchy,
  its full-inheritance control and the unchanged default behaviour.

### Deterministic mesh weight smoothing

`smooth_mesh_weights(&mut [MeshBoneInfluence], &[[u16; 3]], &[Vec<bool>],
iterations, strength, prune_threshold)` smooths the existing mesh weights over
triangle adjacency and normalizes them through `normalize_mesh_weights`. It is
not a command and adds no document fields or exports beyond the function and
`MeshWeightSmoothingError`.

- `strength` and `prune_threshold` must be finite and within `0..=1`;
`iterations` counts smoothing passes. Zero iterations validates and normalizes
without smoothing or pruning.
- Triangles must reference three distinct in-range vertices. Neighbors are the
unique adjacent vertices in ascending order, so shared edges are not counted
twice and output bits are deterministic.
- Each pass blends every unlocked weight with the average of its neighbors'
previous weights: `(1 - strength) * own + strength * average`. Locked weights
are never written and stay bit-for-bit unchanged through pruning and
normalization. Isolated vertices have no neighbors and only undergo pruning and
normalization.
- After smoothing, unlocked weights strictly below `prune_threshold` become
`0`. If that leaves no positive unlocked mass while locked mass is below
`1 - MESH_BONE_INFLUENCE_SUM_TOLERANCE`, the largest pre-prune unlocked value is
kept (earliest influence wins ties) so normalization does not see an avoidable
zero total. Normalization then rescales, applies the zero-sum equal split or
reports impossible locks.
- All validation happens on a working clone; malformed influences, locks,
triangles or options leave the input untouched. All-locked vertices within
schema tolerance are unchanged and all-locked sums outside tolerance fail with
`Normalization(ImpossibleLocks)`.

### Mesh weight editing

Six typed commands edit the existing `MeshBoneInfluence` data or the persistent
lock set of one mesh attachment. They share the store contract: one staged
clone, whole-document validation, one revision and one notification per command,
one bounded undo state, and a failed command leaves document, revision and
history untouched. A `batch` of them commits as one revision. Every command
addresses the mesh by `slot` and `attachment`, and an unknown slot or attachment
is `unknown_id`.

- `set_mesh_vertex_weights { slot, attachment, vertices, bone_influences }` —
  replace the complete distribution of the selected vertices. `bone_influences`
  rows are parallel to `vertices` (not to the whole mesh); every weight must be
  finite and within `0..=1`, and each selected vertex must sum to `1` within
  `MESH_BONE_INFLUENCE_SUM_TOLERANCE`. Supplied bones may already influence the
  mesh or be new to it. Existing bones missing from the rows lose their weight
  on the selected vertices only.
- `assign_automatic_mesh_weights { slot, attachment, chain, vertices, locks }` —
  run `assign_automatic_mesh_weights` for the whole mesh and copy the result for
  the selected vertices only. `locks` is parallel to `chain` and `vertices`;
  `Some(weight)` pins that exact weight, `None` lets geometry assign it. Other
  influences become `0` on the selected vertices, and a chain bone the mesh did
  not use yet is appended as a new influence row with `0` elsewhere.
- `normalize_mesh_weights { slot, attachment, vertices, locks }` — normalize the
  selected vertices around `locks`, parallel to the current influence rows and
  `vertices`. A mesh without influences is `invalid_argument`.
- `smooth_mesh_weights { slot, attachment, vertices, locks, iterations,
  strength, prune_threshold }` — run `smooth_mesh_weights` over the mesh
  triangles and copy the selected vertices only. `iterations` counts passes;
  `strength` and `prune_threshold` must be finite and within `0..=1`.
- `prune_mesh_weights { slot, attachment, vertices, locks, threshold }` — zero
  unlocked weights strictly below `threshold` on the selected vertices and
  normalize, without smoothing. It reuses the smoothing helper with one pass and
  `strength = 0`, so unlocked values are unchanged before pruning.
- `set_mesh_weight_locks { slot, attachment, locks }` — replace the complete
  persistent lock set of the mesh. `locks` is a list of
  `MeshBoneWeightLock { bone, vertices }`; each bone must be a skeleton node with
  a current `bone_influences` row, and each vertex list is non-empty, unique,
  strictly increasing and in range. An empty list removes every lock, so
  locking and unlocking are the same revisioned command. Duplicate bones, empty
  or unsorted vertex lists and unknown nodes are `invalid_argument` or
  `unknown_id` and leave the document untouched.

Selection and locks:

- `vertices` is a non-empty list of mesh vertex indices; repeated or out-of-range
  indices and an empty lock row or column set are `invalid_argument`.
- Locks persist in the mesh attachment as `bone_weight_locks`, keyed by bone
  `NodeId` and vertex index. They store no value of their own: a lock pins the
  weight the document already holds. A mesh without locks omits the field, so
  unmodified documents round-trip byte-compatibly; see
  [schema](../schema/src/document.rs) and `animator/README.md`.
- Every command combines persistent locks with the per-call `locks` input by
  bone identity, so an influence row order change never moves a lock to another
  bone. A per-call `true`/`Some` value is monotone with a persistent lock, but an
  explicit `Some(weight)` that disagrees with the stored locked value is an
  `invalid_argument` conflict and the whole command is rejected atomically.
- `set_mesh_vertex_weights` treats locked cells as fixed: a locked bone omitted
  from the supplied rows keeps its stored values and that preserved mass counts
  toward the per-vertex sum of 1, while supplying different bits for a locked
  cell is rejected. `assign_automatic_mesh_weights` pins locked cells even when
  the locked bone is outside the chain and rescales only the free mass to keep
  the selected vertex summing to 1. Normalization, smoothing and pruning pin
  locked cells bit-for-bit through the shared lock matrix.
- Every region outside the selection keeps its exact stored values, bit for bit;
  only the selected vertices are written back. Normalization and smoothing are
  computed on the whole mesh, then copied at the selection, so neighbor
  information stays correct without disturbing unselected vertices.
- Helper rejections (bad weights, impossible locks, malformed triangles,
  invalid strength or threshold) surface as `invalid_argument` with the helper's
  message; schema failures after the edit surface as `invalid_document`.

## Auto-rig from landmarks

`rig_from_landmarks::plan(document, request)` is the opt-in, read-only
auto-rig preview. `request.anchors` are confirmed landmarks
(`{ id, x, y, rotation_rad?, scale? }`) and `request.links` confirm the
parent of each anchor; an anchor without a link is a skeleton root. The plan
is deterministic and parent-first: each node carries its document-space
`pivot`, `rest`/`local` transform, Euclidean `length`, a `create`, `update` or
`preserve` action and whether it is selected. Slot bindings, optional schema
constraints and every omission are reported without writing to the document.

`RigPlan::commands()` turns the plan into ordinary `add_node`,
`set_node_pose`, `set_slot_bone` and `add_constraint`/`update_constraint`
commands. Apply them as one `batch`, so the edit is one revision, one undo
step and one lock-guarded commit. A document that already carries an anchor
id is a rerun: an unlocked node is updated in place and a locked node (the
document's `locked_bones` or the request's `locked` list) is preserved and
reported with reason `locked`, so manual corrections survive and no id is
created twice. `selection` narrows the apply to those chain roots and their
required ancestors; an omitted selection applies every chain, while an
explicitly empty list is `invalid_argument` so it can never widen an apply.
Constraints naming a missing landmark or an unselected joint are dropped and
reported with reason `missing_landmark` or `unselected` instead of failing the
run. `local` always equals `rest`, so a new rig starts at its rest pose.

## Checks

Run from the project root:

```sh
cargo test --manifest-path animator/Cargo.toml
```

To serialise and bound the run instead, keep the Cargo target outside the
checkout and use the optional guard:

```sh
scripts/with-build-slot.sh --slots "$PWD/runs/build-slots" \
  --target-dir "$PWD/runs/animator/target" -- \
  cargo test --manifest-path animator/Cargo.toml
```
