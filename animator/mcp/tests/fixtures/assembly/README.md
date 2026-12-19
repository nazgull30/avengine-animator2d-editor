# Layered character assembly acceptance fixtures

Independent, reusable fixtures and checks for one question: a character arrives
as Photoshop layers, as a folder of separate PNGs, or as one packed sheet with
rotated and trimmed regions, and it must become attachments on a skeleton
without losing identity, placement, stacking or the ability to undo.

The pair is deliberately split so neither half trusts the other:

| Half | File | What it does |
| --- | --- | --- |
| Independent bitmap tool | `assembly_png.py` | builds the PNG fixtures and their atlas records, and measures alpha bounds, trim, quarter turns and pixel equality with the Python standard library only |
| Acceptance checks | `../../standalone-assembly.mjs` | drives the real standalone stdio server over a copied project and compares what the shipped tools report against the Python numbers |

Neither half imports a production module it checks, uses a browser, a launcher,
a bridge or an image model, and neither writes to `examples/`. The bitmap half
needs `python3` but no third-party package: PNG decode, PNG encode, alpha bounds
and quarter turns are implemented against the standard library. Text,
coordinates and stable identifiers are the only things that cross into a report.

## Run

```sh
node --test animator/mcp/tests/standalone-assembly.mjs
```

The committed WebAssembly package in `animator/crates/wasm/pkg` is enough; no
Rust build is needed. Fixtures are generated under `runs/assembly-fixtures/`
(gitignored), or under `ASSEMBLY_FIXTURE_ROOT` when that variable is set. Every
case opens its own temporary project root, so cases cannot leak state.

## Fixture set

`assembly_png.py build <dir>` writes:

- `parts/*.png`: six parts of a character, each with transparent margins, so a
  trim rectangle is never the whole source. `arm.R` carries one quarter turn and
  `leg.L` three.
- `atlas/character.json` + `atlas/character.png`: a version 2 record with
  `trim`, `rotated` and `pivot`, whose regions are the untrimmed cells.
- `atlas/character-flat.json` + `atlas/character-flat.png`: the same artwork
  with no trim and no turn, as the legacy-shaped control.
- `psd/*.png` + `psd/layers.json`: five PSD-shaped layers of one 40x32 canvas,
  one of them hidden, packed into one sheet so the PSD placement can be compared
  with the atlas placement.
- `animator.json`: the assembly document the checks open. Ten slots, one layer,
  one skin, declared textures and one clip.

Subcommands print one JSON object on stdout: `layers` (the PSD manifest and its
documented pivot offsets), `placements` (the expected region, size, offset and
rotation per region), `verify` (sheet pixels against source pixels after
undoing the turn and the trim) and `metrics` (size, alpha bounds, opaque count).

## Compact assembly contract

The checks pin these rules; `docs/character-assembly-atlas-audit.md` states the
same ones at length.

1. Identity is the attachment id, never a rectangle, file name or index. Two
   attachments may share one region and one asset.
2. A region is `x, y, width, height` in page pixels and names the **untrimmed**
   cell; `trim` is measured inside `source`, and only the visible cell is
   sampled.
3. `rotated` is whole clockwise quarter turns applied while packing; a turned
   region may swap `width`/`height` against `source`, and the attachment carries
   the opposite `rotation_rad`.
4. A placement offset is `(source.width / 2 - pivot.x, pivot.y - source.height / 2)`,
   with the document y flip, and a placement size is the visible cell extent.
   Trimming and turning therefore change the region, the size and the rotation
   but not the pivot offset, and the visible artwork keeps its place.
5. `draw_order` on a slot decides stacking; a draw-order edit moves no
   attachment byte and no attachment id.
6. A crop recomputes size and pivot offset from the crop centre so the sampled
   pixels keep their place; one command is one revision and one undo step.
7. A refused write leaves the document, the revision and the record bytes
   untouched. A locked sheet or attachment refusal is atomic.
8. A separate-PNG attachment is `region: null` and needs no record; a sheet is
   one asset whose entries may be refreshed without touching attachment ids.

## Missing shared commands (gaps these checks assert today)

The checks exercise the refusals that stand in for these operations, and they
will need updating when the commands land:

1. **`set_attachment_slot`.** No command or patch operation moves an existing
   attachment to another slot. `import_atlas_metadata` refuses it as
   `attachment <id> already exists in slot <slot>`, so a slot reassignment keeps
   every key and track intact only by leaving the id where it is. Proposal: one
   atomic command that moves one attachment between slots of a skin, keeps its
   id, name, region, pivot and size, and refuses when the target slot already
   holds that id.
2. **A targeted attachment page.** `animator_select` accepts `node`, `clip`,
   `slot`, `layer`, `event`, `clip_mask` and `annotation`, and refuses
   `attachment` with `unknown_kind`; a region is readable only in the whole
   snapshot. Proposal: kind `attachment` with `asset` and `slot` filters that
   returns `region`, `pivot`, `size` and the resolved quad per row, bounded like
   the mesh page.
3. **Attachment editing on the patch surface.** `animator_patch` refuses
   `kind: "attachment"` with `unknown_kind`, so a pivot or region edit is only
   reachable through a direct `animator_apply` command. Proposal: `update` with
   fields `region`, `pivot` and `size`, routed through
   `set_image_attachment_region`.
4. **An image-attachment create on the patch surface.** `create_image_attachment`
   exists as a command but not as a patch operation, so a caller that is not
   importing a sheet cannot add artwork. Proposal: `create` with `slot`, `asset`,
   `region`, `pivot` and `size`.
5. **A draw-order command.** Draw order is editable through
   `animator_patch` `slot.draw_order`, which rewrites the whole document through
   `replace_document`; there is no atomic slot-order command and no batch
   reorder. Proposal: `set_slot_draw_order` taking an ordered list of slot ids and
   refusing an unknown id, a duplicate or a partial set.
6. **A placement-only atlas apply.** `animator_atlas apply` requires a non-empty
   `changes` list unless the call also locks or unlocks attachments, so applying
   a record as read needs a no-op `adjust` per region. Proposal: accept
   `changes: []` when `placements` is non-empty.
