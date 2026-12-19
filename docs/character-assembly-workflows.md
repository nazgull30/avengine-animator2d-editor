# Layered PSD, separate PNGs and atlas sheets: illustrated workflows

Three shapes of artwork arrive from a character artist, and each loses a
different amount of information on the way to a rig. This page walks the three
paths through the editor, names the controls and the metadata involved, gives
the equivalent standalone MCP calls, and ends with the file-based handoff that
moves a project between the editor and an agent. The in-app Help chapter
**Assemble PSD layers, PNGs and atlas sheets** (`F1`) carries the same material
in English and Russian.

Every figure below is a fresh capture of the production build on the real
stage, taken by `animator/editor/tests/help-screenshots.mjs`; no screenshot is
hand-edited.

## What the three shapes keep

| Shape | Carries | Becomes |
| --- | --- | --- |
| Layered PSD | layer names, stacking order, bounds, opacity, supported blend modes, hidden and unsupported features as named gaps | one slot and one whole-image attachment per visible raster layer, textures written as `textures/psd-layer-<n>.png` |
| Separate PNGs | one file per part, nothing about placement | one asset id bound per file, placed by a slot with `region: null` |
| Packed atlas | one sheet plus an `avengine.texture-atlas` JSON record | one asset for the sheet, one attachment per cell with an explicit `region` |

PSD import therefore produces the separate-PNG shape, not an atlas: a whole
image attachment stores no rectangle, which is why the atlas authoring controls
refuse **Adjust region** and **Crop region** for it.

## Workflow 1: layers from Photoshop

![A layered PSD imported into the editor: two visible layers on the stage and the footer count](../animator/editor/public/help/psd-layers.png)

1. **Project → Import PSD layers…** reads the file in the browser and builds a
   new project, so it replaces the workspace like **New** or **Open**.
2. The footer reports the count and every feature the document cannot carry, for
   example `Imported 3 raster layers from layers.psd. Not carried over: 1 hidden
   layer (Hidden).` Hidden layers, groups, clipping layers, layer masks,
   adjustment layers, effects, unsupported blend modes, unsupported compression
   and empty layers are named and counted rather than dropped silently.
3. Each visible layer becomes one slot and one attachment at its own bounds. The
   pivot offset converts Photoshop's top-left space into the rig's Y-up space, so
   the assembled layers land where the canvas had them.
4. **Save Project** or **Export Package ZIP** writes `animator.ron` and the layer
   PNGs; a loose **Save RON** keeps only the document.

Standalone equivalent: `animator_psd { operation: "preview", path }` decodes the
same file with a bounded Node reader and reports the layers, the document it
would commit and the gaps. `apply` writes the PNGs atomically and commits one
`replace_document` at `base_revision`, and refuses without `replace: true` when
the loaded document already carries authored content. Undo restores the
document; the layer PNGs it wrote stay on disk.

## Workflow 2: a folder of separate PNGs

![The Layered assembly placement controls in source pixels, with the complete draw order in the same panel](../animator/editor/public/help/layered-assembly.png)

1. Open **Setup**, select the joint that should draw the part and open the slot
   editor. Choose **Image**, set the size and type a stable asset id such as
   `arm.stripe`.
2. **Choose image** binds one PNG or static WebP per asset id; several files
   bind in selection order. Transparent textures keep straight alpha, and PNG and
   static WebP headers are limited to 8192 px per side and 16,777,216 pixels; the
   renderer uploads textures only up to 2048 px per side. One asset id is one
   file and one binding, shared by every attachment that names it.
3. Press **Layered assembly** in the toolbar. The panel takes the **Slot**, the
   **PNG asset**, **Source width px** and **Source height px**, **Pivot X px**
   and **Pivot Y px**, a **Quarter turn** and **Rig units per pixel**, then
   **Place artwork**. **Visible cell** stays off for a whole file.
4. **Update pivot** moves only this attachment's registration, so region, size
   and every clip key stay untouched. **Move to another slot** keeps the id,
   name, pivot, region, size and tracks. **Draw order** moves a slot with one
   revision per move.
5. Turn the part into geometry with **Mesh weights** in the inspector:
   **Make rigid contour mesh** for a contour that follows one bone, or **Make
   deformable mesh** plus **Auto weights** to spread the ancestor chain over
   every vertex. Type a share or press **Free**/**Locked** per vertex, and
   **Normalize** renormalizes around the locks.

Standalone equivalent: `animator_assets` `list`/`bind`/`replace`/`unbind` manage
the bytes, `animator_patch` `create`/`update` kind `attachment` writes placement,
`set_slot_order` writes draw order, `set_image_attachment_placement` writes one
region with trims, turns and a pivot, and `animator_select` kind `attachment`
pages the same fields the inspector shows. `animator_assets` `convert` performs
the mesh conversion from the PNG's alpha, and the weight pages come from
`animator_select` with one mesh id plus `vertices`.

The assembled character is checked live before animating: **Animate → Pose
checks** samples the active clip through the [shared pose defect
diagnostics](../animator/crates/runtime/README.md#pose-defect-diagnostics),
lists seam gaps, detached parts, posed clipping, inverted triangles and torn
weights, and hands a finding back to the [mesh weight
tools](../animator/editor/README.md#mesh-weights-panel). The editor guide's
[Pose checks](../animator/editor/README.md#pose-checks) section and
`node tests/pose-checks.mjs <capture-dir>` cover the finding, frame-strip and
contact-sheet navigation.

## Workflow 3: one packed sheet and its record

![The texture atlas viewer over a packed sheet, with the region list and details](../animator/editor/public/help/atlas-viewer.png)

1. **Project → Pack texture atlas…** previews the plan and **Download atlas**
   writes `<name>.atlas.png` plus `<name>.atlas.json`. Packing changes neither
   the document, its images nor its history.
2. **Project → Inspect texture atlas…** opens the **Texture atlas viewer** over
   the document's own pages. The **Regions** list shows every attachment that
   samples a page, the header counts regions beside distinct rectangles, and a
   selected row fills **Region details**, **Links** and the unused-in-this-skin
   marks.
3. **Edit regions** authors rectangles. **Draw region**, **Adjust region**,
   **Crop region** and **Rename asset** each leave as one document command, and
   **Lock attachment** or **Lock texture** refuses image-side writes until
   unlocked.
4. **Import metadata** opens a packed `.atlas.json` and previews every row as
   **create**, **update**, **invalid** or **unplaced**; **Import N regions**
   commits the whole preview as one revision. **Suggest regions** segments the
   page's alpha, and its **Editable bounds**, **Split**, **Merge** and **Reject**
   corrections are explicit; **Save as declarations** stages accepted rows in
   the project record as unplaced declarations instead of attaching them, and the
   next project save writes `<document>.atlas.json` beside the document.

The record is `{ format, version, image, size, padding, regions[] }` with an
optional page `assets[]` index and optional region members:

| Member | Meaning |
| --- | --- |
| `asset`, `path` | region identity inside one sheet, and the sheet file |
| `x`, `y`, `width`, `height` | untrimmed cell in page pixels, top-left origin |
| `source` | decoded size of the untrimmed source image |
| `trim` | opaque sub-rectangle measured inside `source` |
| `rotated` | quarter turns applied when packing |
| `pivot` | source pixels from the source top-left; absent means the centre |
| page `padding` | transparent gutter on each side of a cell |

Coordinates are page pixels; placement, pivot offsets and sizes are rig units.
A region is named `<record path>#<asset>`, never by file name, index or
coordinates, so two attachments may share one rectangle and stay two records.

Standalone equivalent: `animator_atlas` `pages`, `regions`, `links` and
`preview` read a record without opening a document, `suggest` proposes and
corrects regions from pixels, and `apply` writes one record plus, when
`placements` name attachments, the document batch at `base_revision`. A
record-only `apply` writes no revision but still checks a supplied
`base_revision` against the open document, refusing a stale value with
`stale_revision` and one that cannot be checked with `document_unavailable`;
an edit that omits the revision is a file-only write guarded by the record
digest it read. `changes` takes `create`, `crop`, `rename`, `adjust` and
`import`; `lock` and `unlock` guard ids in the same batch, and `preview: true`
proves the batch without writing either side.

## Handing a project between the editor and an agent

`Save Project`, `Save Project As…` and `Export Package ZIP` write `animator.ron`
at the root, every texture beside it, `license.txt` when the project has one,
and every `*.atlas.json` record byte for byte. Only that suffix is claimed as a
record; other files travel untouched.

With `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` pointing at that folder, open the
document with `animator_project { operation: "open", path: "animator.ron" }`,
work through the tools above, and write the result with
`animator_project { operation: "save", base_revision }`. The save is one atomic
replacement and adds no revision and no undo step. Reopening the folder in the
editor shows the records under **Saved atlas records** as read-only summaries.

A save never overwrites a file another writer changed: `external_edit` names a
document changed on disk and `atlas_changed` a record, and the newer bytes stay
on disk. A stale `base_revision` writes nothing. Strict scoped editing
(`AVENGINE_ANIMATOR_MCP_SCOPED_EDITING=1`) refuses whole-project and image-side
writes because they cannot be proven inside one authorized layer clip.

## Verification receipts

Regenerate or verify the figures from a built editor:

```sh
npm --prefix animator/editor run build
cd animator/editor
NODE_PATH=/tmp/pw166/node_modules node tests/help-screenshots.mjs ../../runs/help-shots
NODE_PATH=/tmp/pw166/node_modules node tests/pose-checks.mjs ../../runs/pose-checks
```

The three new captures are `psd-layers`, `atlas-viewer` and `layered-assembly`.
The harness asserts the PSD count and gaps, the viewer's `78 of 78 regions · 40
rectangles` on the Spineboy sheet, the assembly panel's own field labels, that
the dialog shows its complete draw order without scrolling, and non-blank
pixels in every capture; `--write` copies verified captures over
`animator/editor/public/help/*.png`. Captures for a visual review stay in
`runs/help-shots/` and are never committed.

Related guides: [`animator/editor/src/help/README.md`](../animator/editor/src/help/README.md)
for the Help data format, [`animator/mcp/README.md`](../animator/mcp/README.md)
for the standalone tools,
[`.agents/skills/animator-mcp/rigging-workflow.md`](../.agents/skills/animator-mcp/rigging-workflow.md)
for the long path from artwork to a weighted rig, and
[`docs/character-assembly-atlas-audit.md`](character-assembly-atlas-audit.md) for
the measured baseline that the bounded atlas pages grew out of.
