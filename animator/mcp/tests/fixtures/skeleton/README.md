# Skeleton-editing fixtures and audit

Independent fixtures and focused checks for one question: do joint placement,
chain parenting, mirrored limbs, bound parts and pivot edits keep the rest pose,
the artwork and the undo history a rig author depends on?

The pair is split so neither half trusts the other:

| Half | File | What it does |
| --- | --- | --- |
| Independent rig tool | `rigs.py` | authors three rig families as plain numbers, composes every world matrix with its own affine math, and mirrors or edits joints with the documented editor rule |
| Acceptance checks | `../../standalone-skeleton-editing.mjs` | drives the real standalone stdio server over a copied project and compares what the shipped store and sampler report against the Python numbers |

Neither half imports a production module, uses a browser, a launcher or a model,
and neither writes to `examples/`. Text, coordinates and stable identifiers are
the only things that cross into a report. The checks replay the exact
`replace_document` and patch payloads the editor builds for its rig panel, so a
browser is not needed; the editor itself is audited from source and its payloads
are exercised against the shared store.

## Run

```sh
node --test animator/mcp/tests/standalone-skeleton-editing.mjs
```

The committed WebAssembly package in `animator/crates/wasm/pkg` is enough; no
Rust build is needed. Fixtures are generated under `runs/skeleton-fixtures/`
(gitignored), or under `SKELETON_FIXTURE_ROOT` when that variable is set. Every
case opens its own temporary project root, so cases cannot leak state.

## Fixture set

`rigs.py build <dir>` writes:

- `rigid.json` - a four-joint, axis-aligned mechanical limb with two bound parts
  and one locked bone and attachment;
- `organic.json` - a curved spine with non-uniform scale on `chest` and
  `inherit_rotation: false` on `neck`, so composition is not a plain product;
- `asymmetric.json` - a biped whose left and right thighs and shins differ in
  length, angle and artwork, with a rotated non-uniformly scaled head;
- `parts/part.png` - one small source image every attachment samples.

Every document has one clip with no tracks, so sampling at time zero is the rest
pose. Each rig's `rest` command returns independently composed `local` and
`rest` world matrices plus every bound attachment world.

## Contract the checks pin

1. A node world is `parent_world * local`, with `inherit_rotation` and
   `inherit_scale` filtering the parent frame through the documented
   decomposition; the fixture math reproduces both paths.
2. A bound attachment world is `bone_world * pivot`, where the pivot is
   `T(offset) * R(rotation)`. A pivot edit changes only that matrix.
3. In the fixtures `rest` equals `local`; the editor's unbound joint edit
   changes only `local`, and its `Copy local to rest` flag writes `rest` too.
   Sampling a trackless clip uses `local`, so a bound-part or pivot edit that
   moved a node would show up in every check.
4. `set_node_parent` keeps the moved subtree's world at every reference frame;
   a cycle, a missing parent and a locked bone are refused atomically, and undo
   restores the parent, `local`, `rest` and every solved key in one step.
5. Mirroring the base pose rewrites only `local`: `rest` records, clip tracks
   and attachment ids stay byte-identical, exactly as `RigSetup.mirrorRig`
   documents. Mirroring therefore moves the drawn pose without re-binding it.
6. A joint placement is one revision whether it arrives through
   `animator_patch create node` or the editor's `replace_document` payload, and
   both agree with the independent matrices.
7. Locks are checked by every write route, including `replace_document`, so a
   locked bone or attachment cannot be moved by which command a client prefers.
8. Undo is one revision per accepted edit, and a refused edit leaves the
   document, revision and history untouched.

## Audited operations

| Operation | Editor path | Standalone path | Shared command |
| --- | --- | --- | --- |
| Place a joint (`Add child`) | `RigSetup.add` -> `replace_document` | `animator_patch create node` -> `replace_document` | missing `add_node` |
| Edit joint local/rest/length | `RigSetup` form -> `replace_document`, `Copy local to rest` | `animator_patch update node` -> `replace_document` | missing `set_node_pose` |
| Chain parenting, keep world | `set_node_parent` (Keep world, no other field changed) | `set_node_parent` | exists |
| Parent change, no keep world | `replace_document` | `animator_patch update node` | missing typed command |
| Mirror limbs (`Mirror rig X/Y`) | `mirrorRig` -> `replace_document` | `replace_document` only | missing `mirror_nodes` |
| Bind a part | `SlotSetup` -> `replace_document` for slot, skin and default | `create_image_attachment` plus a default-selection write | partial |
| Pivot edit | `SlotSetup` pivot fields -> `replace_document` | `set_image_attachment_region` / `set_image_attachment_placement` | exists, region-coupled |
| Lock and undo | lock panels | `set_locked_bones`, `set_locked_attachments` | exists |

## Localised gaps

These are today's behaviours, asserted by the checks, that the shared commands
should close:

1. **No atomic joint placement.** `add_node` is not a command
   (`parse_error`), so placement is one whole-document write and a locked parent
   does not refuse a new child under it. The lock protects the bone record, not
   additions below it.
2. **No atomic joint pose edit.** `local`, `rest` and `length` are writable only
   by `replace_document` (directly or through a patch that builds one), so a
   joint edit rewrites every unrelated document byte.
3. **No mirror command.** Mirroring exists only as an editor-side transform of
   `local`; the standalone surface has no equivalent, and the editor's choice to
   keep `rest` is not expressible in a payload contract.
4. **No targeted pivot command.** A pivot edit must go through
   `set_image_attachment_region`, which also accepts region and size, or through
   `set_image_attachment_placement`, which restates source, turns and scale.
5. **No slot default command.** Choosing which bound part a slot draws is a
   `replace_document` edit, so one selection rewrites the whole document.
6. **No attachment patch operation.** `animator_patch` refuses
   `kind: "attachment"` with `unknown_kind`, so pivot and region edits are not
   reachable from that surface.

## Proposed shared commands

1. `add_node { id, parent, rest, local, length, inherit_rotation?, inherit_scale? }`
   - one atomic revision, one undo step, refuses an unknown parent, a self or
   cycle parent, and (when the document asks for it) a locked parent. Route
   `animator_patch create node` through it.
2. `set_node_pose { node, local?, rest?, length?, keep_world? }` - one atomic
   joint edit. `keep_world` re-solves the node's subtree locals and the same
   reference frames `set_node_parent` already compensates, so moving a joint
   does not detach its chain; refuses a locked bone.
3. `set_node_parent { node, parent, keep_world? }` - extend the existing command
   with the editor's unbound parent change, so `replace_document` is not a second
   parent path.
4. `mirror_nodes { axis, nodes?, rest: "keep"|"local" }` - mirror base-pose
   locals in one revision with an explicit rest policy; `keep` matches today's
   editor, `local` re-binds the mirrored pose. Refuses locked bones.
5. `set_attachment_pivot { slot, attachment, pivot }` - pivot-only edit that
   leaves region, size, asset and every node untouched; refuses locked
   attachments and locked assets. Route the `SlotSetup` pivot fields through it.
6. `set_slot_default_attachment { slot, attachment, skin? }` - select the drawn
   part atomically, keeping slot, skin and attachment ids.
7. Add `attachment` to the patch surface (`update` with `pivot`, `region`,
   `size`; `create` with `slot`, `asset`, `pivot`, `size`) routed through
   commands 5 and `create_image_attachment`, and route node create/update through
   commands 1 and 2 instead of one whole-document write.
8. `delete_node { id }` - the editor blocks deletion with `deletionBlock` and
   rewrites the whole document; a typed command would keep the refusal rules and
   one undo step in the shared layer.

## Gaps in this acceptance

- The editor audit is source-level: this worktree has no Playwright module path,
  so no browser run is claimed. The checks replay the editor's exact
  `replace_document` and patch payloads against the shared store.
- Constraint and named-pose re-solving on joint moves is not covered; the
  documented `set_node_parent` limitations still apply.
- The fixtures deliberately keep transforms shear-free, because the editor's
  mirror and rest flags are defined for a `T * R * S` local. A sheared parent
  case remains with the existing `set_node_parent` and runtime tests.
