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
- `undo(base_revision)` and `redo(base_revision)` also increment the revision
  monotonically and fire change notifications. Empty history returns
  `invalid_argument`.
- `subscribe` returns a `Subscription`; dropping or calling `unsubscribe`
  removes the listener. Notifications fire after commit with the new revision.
- `apply_request_json` / `apply_json` implement the wire envelopes
  `{ base_revision, command }` → `{ ok: true, revision }` or
  `{ ok: false, revision, error }`. `revision` on a failure is the unchanged
  authoritative store revision. `CommandError` carries `code`, `message`,
  optional `expected`/`actual` for stale revisions and `variant` for schema
  validation failures.
- `snapshot_json` returns `{ ok: true, revision, document }`.

## Commands

`Command` is internally tagged by `type` and serde-compatible with JSON and
RON:

- `replace_document { document }` — replace the whole document; accepts all
  schema edits until typed commands exist.
- `set_keyframe { clip, node, channel, time_s, value, interpolation? }` —
  insert or replace one key. `channel` is `translation`, `rotation` or `scale`;
  `value` is a `{ x, y }` object for translation/scale and a number for
  rotation. Interpolation defaults to `linear` and supports `stepped`, `linear`
  and `cubic_bezier { control1, control2 }`. Missing transform tracks are
  created.
- `move_keyframe { clip, node, channel, from_time_s, to_time_s }` — move one
  key, preserving value and interpolation; moving onto another key is
  `invalid_argument`.
- `remove_keyframe { clip, node, channel, time_s }`.
- `batch { commands }` — atomic ordered commands committed as one revision and
  one notification; any failure rolls back the whole batch.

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
  document.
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
  sample time, so later source edits are visible to every link. `skin` may be the
  skin that owns `source` or any other skin; if it has no entry for the slot yet,
  an empty `SlotSkin` is created so the link can be attached.
- `detach_linked_mesh_attachment { slot, attachment }` — replace one
  `linked_mesh` with an independent concrete `mesh`. The new mesh copies the
  source's current vertices, UVs, triangle indices and bone influences, so it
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
at v2. Detaching keeps v3, because the document already carries a link.

No command deletes or replaces an attachment in place, so the only way to drop
or retarget a link source is `replace_document`. That path is protected by
validation: a replacement whose source is missing, no longer a concrete mesh or
owned by another slot is rejected as `invalid_document` and commits nothing, so
a dangling link cannot be persisted.

### Version policy

Documents stay at the version they were loaded with until a command needs more,
and are never downgraded:

- `add_constraint` or `update_constraint` with a v2 `kind` (`look_at`,
  `rotation_limit`, `spring_bone`, `foot_lock`, `two_bone_ik`,
  `copy_transform`), `set_influence_key`, `bake_modifiers` and
  `convert_image_attachment_to_mesh` upgrade a v1 document to
  `schema_version: 2` inside the same revision.
- `create_linked_mesh_attachment` upgrades a v1 or v2 document directly to
  `schema_version: 3`, because a linked mesh is the only v3 construct. The
  upgrade never passes through an intermediate version: the committed document
  carries exactly the highest version its content needs, and a `batch` uses the
  maximum over its commands.
- Deleting the last v2 constraint or influence track leaves the document at v2,
  and detaching the last linked mesh leaves it at v3.
- `replace_document` never auto-upgrades: a replacement document declares its
  own version, so a v1 replacement carrying v2 or v3 content fails with
  `invalid_document` / `VersionRestricted`.
- Undo restores the whole previous document, including a v1 `schema_version`.

Clip duplicate, rename and duration changes remain `replace_document` edits. The
commands above stay coherent under them: ids are stable across renames,
duplicated clips carry their own copy of each influence track, and a shortening
that would leave a transform, attachment, draw-order, influence or event key
beyond the new `duration_s` is rejected atomically, so the host prunes the keys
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
