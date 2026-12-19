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
6. A joint placement is one revision through the typed `add_node` command,
   `animator_patch create node` or the editor's `replace_document` payload, and
   all three agree with the independent matrices.
7. Locks are checked by every typed command and by `replace_document`, so a
   locked bone or attachment cannot be moved by which command a client prefers.
8. Undo is one revision per accepted edit, and a refused edit leaves the
   document, revision and history untouched.

## Audited operations

| Operation | Editor path | Standalone path | Shared command |
| --- | --- | --- | --- |
| Place a joint (`Add child`) | `RigSetup.add` -> `replace_document` | `add_node` or `animator_patch create node` | `add_node` |
| Edit joint local/rest/length | `RigSetup` form, `Copy local to rest` | `set_node_pose` | `set_node_pose` |
| Chain parenting, keep world | `set_node_parent` (Keep world) | `set_node_parent` | exists |
| Parent change, no keep world | `replace_document` | `set_node_parent { keep_world: false }` | exists |
| Mirror limbs (`Mirror rig X/Y`) | `mirrorRig` -> `replace_document` | `mirror_nodes` | `mirror_nodes` |
| Bind a part | `SlotSetup` for slot, skin and default | `create_image_attachment` plus `set_slot_default_attachment` | `set_slot_default_attachment` |
| Pivot edit | `SlotSetup` pivot fields | `set_attachment_pivot` | `set_attachment_pivot` |
| Lock and undo | lock panels | `set_locked_bones`, `set_locked_attachments` | exists |

## Resolved commands

The shared document layer now carries every operation this audit asked for,
and the standalone checks exercise each one over real stdio:

1. `add_node { id, parent, local, rest?, length?, name?, inherit_rotation?,
   inherit_scale? }` - one atomic revision and one undo step. A duplicate id,
   a non-finite transform, a self or cycle parent and a locked parent refuse
   without writing anything, so a lock now protects additions below the bone.
2. `set_node_pose { node, local?, rest?, length?, keep_world? }` - one atomic
   joint edit. `keep_world` re-solves the direct children so their sampled
   worlds do not move; a frame that would need shear or a singular parent
   frame refuses atomically, and a locked bone still refuses.
3. `set_node_parent { node, parent, keep_world? }` - `keep_world: false` is the
   editor's unbound parent change; both policies are one revision and one undo
   step.
4. `mirror_nodes { axis, nodes?, rest? }` - mirrors the base-pose locals the
   editor's rig mirror rewrites, with `keep` (default) leaving `rest` and every
   clip key byte-identical and `local` re-binding the mirrored pose. A locked
   bone refuses the whole edit. A parentless root takes the axis reflection
   directly, exactly like the whole-document rig mirror, and an inherited child
   follows it without being reflected twice.
5. `set_attachment_pivot { slot, attachment, pivot }` - pivot-only edit that
   leaves region, size, asset and every node untouched; locked attachments and
   locked assets refuse.
6. `set_slot_default_attachment { slot, attachment, skin? }` - selects the drawn
   part atomically, keeping slot, skin and attachment ids.

`animator_patch` reaches the same store: `create` and `update` accept an
`attachment` value and an `attachment` field set (`pivot`, `region`, `size`,
`slot`, `name`), so the patch surface and the typed commands agree. A patch
still applies as one `replace_document`, and a patch that creates or moves a
node remains a whole-document write rather than a typed `add_node` or
`set_node_pose`; `delete_node` is still absent from both surfaces.

## Gaps in this acceptance

- The editor audit is source-level: this worktree has no Playwright module path,
  so no browser run is claimed. The checks replay the editor's exact
  `replace_document` and patch payloads against the shared store.
- Constraint and named-pose re-solving on joint moves is not covered; the
  documented `set_node_parent` limitations still apply.
- The fixtures deliberately keep transforms shear-free, because the editor's
  mirror and rest flags are defined for a `T * R * S` local. A sheared parent
  case remains with the existing `set_node_parent` and runtime tests.
