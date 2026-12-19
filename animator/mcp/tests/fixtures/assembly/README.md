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
- `psd/*.png` + `psd/layers.json`: five PSD-shaped layers of one 44x36 canvas —
  Ground, Ramp, Veil, Hidden and Cap, bottom-most first — with the same
  canvas, bounds, stacking and opacity as the editor's layered PSD fixture. One
  layer is hidden; the visible four are packed into one sheet so the PSD
  placement can be compared with the atlas placement. Layer pixels are painted
  opaque here so the standalone numbers need no PSD decoder.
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

## Shared commands these checks now use

Every operation this pair originally asserted as a refusal is implemented, and
the checks drive it directly:

1. **`set_attachment_slot` / patch `update` kind `attachment` with `slot`.**
   One atomic edit moves an attachment to another slot of its owning skin,
   keeping its id, name, region, pivot, size and every track, annotation and
   lock that names it. A duplicate id in the target slot, a linked mesh or a
   slot default is refused without a write.
2. **`animator_select` kind `attachment`.** `asset` and `slot` filters return
   `region`, `pivot`, `size`, `quad`, the owning slot and skin, bounded by
   `limit` where `next_cursor` continues the same filtered order.
3. **Patch `update` kind `attachment`.** `region`, `pivot`, `size` and `name`
   are editable; clearing a cropped region needs an explicit size, and a
   locked attachment refuses the whole batch.
4. **Patch `create` kind `attachment`.** `slot`, `id`, `asset`, `size` and
   optional `region`, `pivot` and `name` add a whole image or one packed
   region without an atlas import.
5. **Patch `set_slot_order`.** One ordered list of every slot assigns dense
   draw order and moves no attachment byte; the `set_slot_draw_order` command
   does the same through `animator_apply`.
6. **Placement-only `animator_atlas apply`.** `changes: []` beside `placements`
   applies a record exactly as read, writes the same record bytes and needs no
   no-op adjustment per region; `preview` proves it without a write.

The checks also cover save and reopen, undo after each edit, a locked
attachment or sheet refusal, and a preview that leaves the revision, document
and record untouched.
