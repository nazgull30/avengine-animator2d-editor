# Targeted editing helpers (`animator/mcp/targets.mjs`)

Additive first step of the Node MCP improvement work: a pure helper pair over
the existing document shape, with no transport, no Rust and no WASM change.

```js
import { compileSkeletonAnnotations, selectTargets, patchTargets } from "./targets.mjs";
```

Two entry points plus one compiler, one error type:

| export | shape | purpose |
| --- | --- | --- |
| `selectTargets(document, query?)` | `{ok, kinds, counts, returned, truncated, targets}` | compact addressed read |
| `patchTargets(document, operations)` | `{document, applied, counts}` | new whole document for one atomic `replace_document` |
| `compileSkeletonAnnotations(document, {anchors, links})` | `[{op:"create", kind:"node", value}]` | compile explicit anchors and links to existing node creates |
| `TargetsError` | `error.code`, `error.details` | every refusal; nothing is mutated before it throws |
| `SELECT_TARGETS_INPUT_SCHEMA`, `PATCH_TARGETS_INPUT_SCHEMA` | draft 2020-12 | `tools/list` input schemas |
| `TARGETS_SCHEMA_FRAGMENTS` | shared `$defs`, kinds, error codes | hoist into another tool's `$defs` |
| `TARGET_KINDS`, `SELECT_KINDS`, `OBJECT_KINDS`, `ANNOTATION_KIND`, `TARGET_KIND_ALIASES`, `DEFAULT_TARGET_LIMIT`, `MAX_TARGET_LIMIT` | constants | server-side defaults and closed kind lists |

`document` is the object under `animator_inspect`'s `snapshot` result
(`animator.snapshot_json().document`), i.e. the schema-v1/v2 JSON form of
`AnimDocument`. Schema authority stays in `avengine-animator-schema`: this helper
validates a patch before submission, and the store still validates the whole
document on `replace_document`.

## Kinds and addressed ids

`node` (alias `joint`, `bone`), `clip`, `slot`, `layer`, `event`, `clip_mask`
(alias `clip_masks`).

`annotation` is a read-only kind: `selectTargets` returns one annotation entry
per annotated object, while `patchTargets` writes annotations through the two
annotation operations below. An annotation target names one of the eleven
closed object kinds — `node`, `slot`, `skin`, `attachment`, `layer`, `mask`,
`constraint`, `clip`, `pose`, `event` and `texture` — by `kind` plus stable
`id`, and an event target also carries its owning `clip`.

`event` is clip-scoped: it needs `clip` plus the event's own `id`. Ids must match
the schema rule `^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$` (ASCII, max 128 bytes).

Ids are stable. There is no rename path: `update` refuses an `id` field with
`id_rename`, `create` borrows a fresh id, and `duplicate` is the only way to add
a second clip from an existing one.

## `selectTargets`

```js
selectTargets(document, { kinds: ["node", "clip"], ids: ["pelvis", "wave"] });
// { ok: true,
//   kinds: ["node", "clip"],
//   counts: { node: 14, clip: 2 },
//   returned: 2,
//   truncated: false,
//   targets: [
//     { kind: "node", id: "pelvis", name: "Pelvis", parent: "root", length: 0,
//       rest: {...}, local: {...} },
//     { kind: "clip", id: "wave", name: "Wave", duration_s: 2, looping: true,
//       mask: null, transform_track_count: 12, attachment_track_count: 0,
//       draw_order_track_count: 0, influence_track_count: 0,
//       path_track_count: 1,
//       path_tracks: [{ constraint: "chain_on_path",
//         start_key_times: [0], spacing_key_times: [],
//         deform: { point_count: 4, closed: false,
//           keys: [{ time_s: 0.5, offsets: [{ point: 0, offset: { x: 0, y: 2 } }] }] } }],
//       event_count: 0 } ] }
```

Query fields (all optional, unknown fields are refused):

- `kinds`: any of `node`, `clip`, `slot`, `layer`, `event`, `clip_mask` and the
  read-only `annotation`; default is `["node","clip","slot","layer"]`.
  Requesting `event` requires `clip`.
- `role` / `tag`: narrow an annotation page to one stored role or tag; only
  valid together with `kinds: ["annotation"]`, and the two combine as AND.
- `ids`: addressed lookup. Each id must resolve to exactly one target; an id
  that exists in two kinds is `ambiguous_id`, an unknown one is `not_found`.
- `clip`: clip id for `event` targets; refused without `kind: event`.
- `limit`: integer `1..512`, default `64`; `truncated` reports a cut.
- `cursor`: opaque string returned as `next_cursor` by a cut page. It resumes
  after the last returned target at the revision it names; mesh fields cannot be
  combined with it.

`counts` are document totals for the requested kinds; `returned` and `targets`
are the (possibly filtered and truncated) page. A slot target carries the
attachment ids that any skin offers for that slot; a layer target carries its
`slot_count`. A cut page returns `next_cursor`; a page whose last target
reaches the end returns `next_cursor: null`. A malformed or wrong-kind cursor is
`invalid_cursor`; a cursor for a removed target or another revision is
`stale_cursor`. `MAX_TARGET_PAGE_BYTES` (64 KiB) bounds the serialized `targets`
as well as `limit`, and a single target larger than that is still returned once.

A query naming `slot`, `attachment`, `vertices` or an integer `cursor` is a mesh
weight page instead of a target list: `attachment` is required, `slot` narrows it
to the owning group, `vertices` filters to ascending indices, an integer `cursor`
continues a page and `limit` bounds the vertices. The reply is
`{ok:true,kinds:[],counts:{},returned,truncated,targets:[],mesh}` where `mesh`
carries `slot`, `attachment`, `linked`, `source`, `vertex_count`, `bone_count`,
`locked_cell_count`, the vertex rows with one `{bone,weight,locked}` cell per
influence and `next_cursor`. A `linked_mesh` page is the page of its canonical
concrete `source`, which it names in `source`; the link's own id in
`attachment` is never replaced. A link that does not resolve one hop is
`dangling_reference`, and an attachment that is neither a mesh nor a link is
`invalid_value`.

Events are returned as `{kind:"event", id, clip, index, time_s, payload}`.

Clip rows report `path_track_count` and the `path_tracks` rows themselves,
because a keyed path deformation names authored points a caller cannot derive
from a count: `{constraint, start_key_times, spacing_key_times, deform}`,
where `deform` is `{point_count, closed, keys:[{time_s, offsets}]}` with each
offset `{point, offset}` and `null` for a track without deformation. The
reference scan behind a patch also checks a deformation key's time range and
strictly increasing key times, its point indices against the live curve, a
repeated or descending point index and a finite offset, and it compares the
track's topology binding with the curve's current points and wrap flag so a
binding that no longer matches the path is a violation rather than a silent
deformation of a different point.

Annotations are returned in canonical `ObjectRef` order as
`{kind:"annotation", id, target:{kind, id, clip}, roles, tags}`, where `target`
is the flat form an annotation operation accepts and `clip` is `null` outside an
event. A page is always bounded by `limit`; the list is never materialized
beyond that bound.

## `patchTargets`

```js
const { document: next, counts } = patchTargets(document, [
  { op: "create", kind: "node", value: { id: "tail", parent: "pelvis", length: 12 } },
  { op: "create", kind: "slot", value: { id: "slot.tail", bone: "tail", layer: "body" } },
  { op: "create", kind: "layer", value: { id: "fx", name: "FX" } },
  { op: "create", kind: "clip", value: { id: "idle", name: "Idle", duration_s: 1.5 } },
  { op: "create", kind: "event", clip: "idle", value: { id: "breath", time_s: 1.4 } },
  { op: "duplicate", kind: "clip", id: "idle" },                 // -> "idle-copy"
  { op: "update", kind: "node", id: "tail", fields: { length: 20 } },
  { op: "update", kind: "clip", id: "idle", fields: { looping: false } },
  { op: "update", kind: "clip", id: "idle", fields: { mask: null } },
  { op: "update", kind: "layer", id: "fx", fields: { visible: false } },
  { op: "update", kind: "event", clip: "idle", id: "breath", fields: { time_s: 1.0 } },
  { op: "delete", kind: "event", clip: "idle", id: "breath" },
  { op: "build_skeleton",
    anchors: [{ id: "tail", x: 4, y: 0 }, { id: "tail_tip", x: 10, y: 0 }],
    links: [{ parent: "root", child: "tail" }, { parent: "tail", child: "tail_tip" }] },
  { op: "set_annotation", target: { kind: "node", id: "pelvis" },
    roles: ["socket"], tags: ["upper_body"] },
  { op: "set_annotation", target: { kind: "event", clip: "idle", id: "breath" },
    roles: ["contact"] },
  { op: "remove_annotation", target: { kind: "texture", id: "atlas" } },
]);

const applied = await animator_apply({
  base_revision: revision,
  command: { type: "replace_document", document: next },
});
```

Operation keys (unknown keys are refused everywhere):

| `op` | keys | notes |
| --- | --- | --- |
| `create` | `kind`, `value`, `clip` (event only) | `value` = the flat entity fields |
| `update` | `kind`, `id`, `fields`, `clip` (event only) | `fields` = flat, allow-listed, at least one key |
| `delete` | `kind`, `id`, `clip` (event only) | refuses when something still references it |
| `duplicate` | `kind: "clip"`, `id`, `newId?`, `name?` | deep copy; `newId` defaults to `<id>-copy` |
| `build_skeleton` | `anchors`, `links` | explicit rest-space anchors and parent/child links; compiles to node `create` operations |
| `set_annotation` | `target`, `roles?`, `tags?` | replaces one object's labels; an empty pair removes the entry |
| `remove_annotation` | `target` | drops the entry, never the object |

Flat field sets (no deep paths):

- `node`: `name`, `parent` (id or `null`), `rest`, `local` (complete `Transform2d`),
  `length` (number or `null`).
- `clip`: `name`, `duration_s`, `looping`, `mask` (id or `null`).
- `slot`: `name`, `bone`, `layer`, `default_attachment` (id or `null`), `draw_order` (i32),
  `blend_mode` (`normal`, `additive`, `multiply` or `screen`).
- `layer`: `name`, `visible`, `locked`, `mask` (id or `null`).
- `clip_mask`: `name`, `bone`, `polygon` (at least three points), `first`, `last`
  (existing slots in document order), `invert`.
- `event`: `time_s`, `payload` (string→string map).

`create` defaults follow the schema and the editor: identity `rest`/`local`,
`name ""` (layers require a non-empty name), `duration_s 1`, `looping true`,
`visible true`, `locked false`, `draw_order 0`, `blend_mode normal` (stored by
omission), empty track and event lists.
Missing optional collections are created on first write; a missing collection
reads as empty.

`applied` echoes each operation with `{index, op, kind, id}`; `duplicate` adds
`newId`, `delete slot` adds `skin` and `skin_groups_removed`, `build_skeleton`
reports the first created node as `id` plus `created` in parent-first order, and
an annotation operation reports the target's object `kind`/`id` plus `stored`
(`set_annotation`) or `removed` (`remove_annotation`).

Annotation `target` is `{kind, id, clip?}`: `kind` is one of the eleven object
kinds, `id` is that kind's stable id, and `clip` is required for `event` and
refused for every other kind. A target that does not resolve is
`dangling_reference`. Roles and tags share the schema grammar: 1..64 UTF-8
bytes, no leading, trailing or control whitespace, case sensitive, at most one
occurrence of each label per list. Entries are kept in canonical `ObjectRef`
order, an empty pair or `remove_annotation` deletes the entry, and a patch that
deletes an annotated object drops its annotation in the same document, so the
result is never dangling.

Pose multiple nodes with one `update` operation per node target, each carrying
its complete replacement `local` transform (and optionally `rest`). The whole
operation list becomes one `replace_document` at the caller's `base_revision`, so
all targets commit together and one `animator_undo` restores every node:

```json
{
  "base_revision": 3,
  "operations": [
    { "op": "update", "kind": "node", "id": "chest",
      "fields": { "local": {
        "translation": { "x": 4, "y": 3 },
        "rotation_rad": 0.25,
        "scale": { "x": 1, "y": 1 } } } },
    { "op": "update", "kind": "node", "id": "head",
      "fields": { "local": {
        "translation": { "x": 12, "y": 0 },
        "rotation_rad": -0.5,
        "scale": { "x": 1.5, "y": 0.75 } } } }
  ]
}
```

`animator_select` node targets return the stored `rest` and `local` transforms,
so a read-then-patch cycle needs no snapshot. A stale `base_revision` is refused
with `revision_conflict` before any write, and an unknown or invalid later target
returns its error (for example `not_found`) while discarding every earlier update
in the same request. Neither case advances the revision or changes history.

### Mirroring a pose

Swap the authored pose of explicit symmetric node pairs with the same
read-then-patch cycle, without a mirror command or an extra field:

1. `animator_inspect { "mode": "symmetry" }` lists the explicit pairs; only
   pairs whose two ends are `node` references take part.
2. One `animator_select` page for those ids, plus any unpaired node kept for
   comparison, returns `local` and `rest` per target.
3. One `animator_patch` at the selected revision carries two `update` node
   operations per pair, each node receiving its counterpart's `local`.

```json
{
  "base_revision": 7,
  "operations": [
    { "op": "update", "kind": "node", "id": "thigh.L",
      "fields": { "local": {
        "translation": { "x": 22, "y": 0 },
        "rotation_rad": 0.24434609527920617,
        "scale": { "x": 1, "y": 1 } } } },
    { "op": "update", "kind": "node", "id": "thigh.R",
      "fields": { "local": {
        "translation": { "x": -22, "y": 0 },
        "rotation_rad": -0.24434609527920617,
        "scale": { "x": 1, "y": 1 } } } }
  ]
}
```

Paired nodes exchange only `local`; `rest` stays bind data and every unpaired
node is preserved untouched. The swap is its own inverse, so applying it twice
returns the same locals. Because the list is one patch, a refused operation
discards both swaps without a revision or history entry, and one
`animator_undo` restores both ends together. `animator_select` never writes, so
a write between the read and the patch is the only race and it makes the patch
stale with `revision_conflict` instead of splitting the pair.

### Skeleton construction from anchors and links
`build_skeleton` constructs skeleton nodes from explicit rest-space coordinates,
without reading an image, attachment geometry or any recognition result. It is
advertised inside `animator_patch` as a closed operation, so it adds no tool
entry and both standalone and bridge modes share the same code path.
```json
{
  "op": "build_skeleton",
  "anchors": [
    { "id": "torso", "x": 2, "y": 0 },
    { "id": "arm_a", "x": 6, "y": 0 },
    { "id": "leg_a", "x": 2, "y": 4 }
  ],
  "links": [
    { "parent": "root", "child": "torso" },
    { "parent": "torso", "child": "arm_a" },
    { "parent": "torso", "child": "leg_a" }
  ]
}
```
`anchors` is a non-empty list of at most 256 `{id, x, y}` records. Each anchor
creates one new node with that stable id and name at the given document-space
rest coordinate. `links` is a list of at most 256 `{parent, child}` records;
`parent` names another anchor or an existing skeleton node, while `child` names
a new anchor. A parent may branch to many children, but each anchor has at most
one parent link. Anchors are compiled to ordinary `create` node operations,
emitted parent before child with siblings in anchor order, and then run through
the same atomic `replace_document` path as every other patch operation.
Every new node keeps its parent's rest linear part (local rotation `0`, scale
`1`), keeps its rest transform as its default `local`, and converts the anchor
delta through the parent rest world inverse so the node origin lands exactly on
its explicit coordinate even under a rotated or scaled ancestor. Its `length` is
the Euclidean link distance when positive, otherwise `null`; a root anchor has
`length: null` and `rest.translation` equal to its coordinates.
Unknown parent or child ids are `dangling_reference`, a link whose child is an
existing node is `invalid_argument`, a duplicate anchor id or a collision with an
existing node is `duplicate_id`, a self link, second parent link, cycle, empty
anchor list or a result with other than one skeleton root is `invalid_value`,
and unknown keys or non-finite coordinates are refused before any write. The
whole annotation is validated before it emits any create operation, so a
refused build leaves the document and revision untouched; a build in a mixed
batch commits or rolls back with every other operation as one revision and one
undo step.

### Guarantees

- The input document is never mutated (deep plain clone, `defineProperty` writes
  so a `__proto__` key can never become a prototype assignment).
- A refusal throws `TargetsError` and returns no document, so the caller keeps
  the original — an invalid patch therefore rolls back without store-side
  compensation.
- References are checked: unknown parents, bones, layers, masks, attachments,
  constraint/pose/mask targets and clip tracks are `dangling_reference`; a
  reparent cycle, a non-positive `duration_s`, a key or event beyond the clip
  duration and a looping event at or past `duration_s` are `invalid_value`.
- The check is a whole-document scan diffed against the same scan of the input:
  a document that already had a violation still loads, and a patch can only fail
  for a violation it introduced.
- Deletions follow the editor's own refusal rules: a root node, a node with
  children/slots/tracks/poses/masks/constraints (`node_in_use`), a slot used by
  another skin group, a mask or a clip track (`slot_in_use`), a layer that still
  owns slots (`layer_in_use`), and any edit under a locked layer
  (`layer_locked`). Removing a slot cascades its single owning skin group, the
  same way the editor's slot removal does.
- Event ids are unique per clip within this helper (the schema allows repeats);
  addressing a repeated event id is `ambiguous_id` instead of a guess.

### Error codes

`invalid_argument`, `invalid_id`, `invalid_value`, `unknown_field`,
`unknown_kind`, `unsupported_operation`, `forbidden_key`, `not_found`,
`duplicate_id`, `duplicate_layer_id`, `ambiguous_id`, `id_rename`,
`dangling_reference`, `layer_locked`, `layer_in_use`, `node_in_use`,
`slot_in_use`.

## Tool integration

The two helpers are live as the additive MCP tools `animator_select` and
`animator_patch`, in both standalone and bridge mode, with no protocol revision
change. `server.mjs` composes them above the transport:

```
call(animator_select, {base_revision?, kinds?, ids?, clip?, limit?, cursor?})
  -> owner.call("animator_inspect", {mode:"snapshot"})   # one read
  -> selectTargets(document, query, {revision})           # pure
  -> {ok:true, revision, kinds, counts, returned, truncated, next_cursor, targets}

call(animator_patch, {base_revision, operations})
  -> owner.call("animator_inspect", {mode:"snapshot"})   # one read
  -> patchTargets(document, operations)                   # pure, may throw
  -> owner.call("animator_apply", {base_revision, command:{type:"replace_document", document}})
  -> {ok:true, revision, base_revision, applied, counts}
```

Rules the wrapper enforces:

- `base_revision` is required for `animator_patch` and is the revision the
  snapshot reported; a mismatch is `revision_conflict` with `expected`/`actual`
  and no store call. For `animator_select` it is optional and only guards the
  read.
- Unknown arguments are refused (`invalid_argument`) before the store is read, so
  a refused argument list carries no `revision` field.
- A `TargetsError` becomes `{ok:false, revision, error:{code, message, details?}}`
  and no `animator_apply` is issued; a store refusal is forwarded unchanged.
- Every call, legacy or composed, is serialized through one queue, so a read and
  its write cannot be split by another tool call and the bridge never has two
  requests pending. Legacy names, arguments and results are unchanged.
- The response never echoes the document: `animator_select` returns compact
  targets, `animator_patch` returns the applied-operation echo and counts.

The two `tools/list` definitions ship in `tools.json` as
`TARGET_TOOL_DEFINITIONS` (name, description, pruned `$defs`-local input schema)
after the legacy document tools and before the bridge-only ones, so the legacy
list stays byte-comparable with the previous server.

## Checks

```sh
TMPDIR=<t7 temp> node --test animator/mcp/tests/targets.test.mjs
TMPDIR=<t7 temp> node --test animator/mcp/tests/targets-tools.test.mjs
TMPDIR=<t7 temp> node --test animator/mcp/tests/standalone-annotations.mjs
TMPDIR=<t7 temp> node --test animator/mcp/tests/standalone-rig-from-annotations.mjs
```

The first suite covers the pure helper against Orbit, the schema v2 fixture and a
small hand-written document, then exercises the real store through
`createStandalone()`: one `replace_document` applies a broad patch atomically, a
refused patch leaves the revision and document unchanged, `animator_undo`
restores the replaced document, and the compact read stays well under the
document size.

The second suite covers the composition: the exact call sequence against a
recording owner, argument and revision refusals before any write, the advertised
`tools/list` agreement, a real `node server.mjs` stdio process (list, open,
select, valid patch, refused patch, stale patch, undo), and the loopback bridge
with a simulated browser peer that confirms only `animator_inspect` and
`animator_apply` cross the wire, in order, at the revision the read reported.

The annotation suite drives the real WebAssembly store through
`createStandalone()` and covers all eleven object kinds, legacy omission,
persistence across a reopen, role/tag/id/limit narrowing, invalid targets and
labels, deletion cleanup, atomicity with structural operations, and undo/redo.
The rig-from-annotations suite drives `compileSkeletonAnnotations` and the real
WebAssembly store through `animator_patch`: parent-first branching compilation,
rotated parent placement, invalid links and duplicate ids, two- and three-node
cycles, extra roots, stale revisions, mixed-batch atomicity and single-step undo.
