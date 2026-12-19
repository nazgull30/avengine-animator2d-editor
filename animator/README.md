# Avengine Animator

Standalone Cargo workspace and desktop editor for the **v1 animatable rig
document**, with an opt-in **v2 extension** for the modifier stack and mesh
attachments. It defines one canonical data model with RON and JSON encodings.
The Rust crates own parsing, validation, revisioning and sampling. WASM, MCP,
the CLI and the editor consume that one implementation and must not add a second
validation, command or sampling path. The editor is a separate npm project and
not a workspace member.

This page is the landing page for the workspace and the schema v1/v2 contract.
Per-crate usage lives in the crate READMEs linked below.

## Prerequisites

Using the editor and its local MCP server needs only Node 22.12+ with npm and a
desktop browser with WebGL. The document store, sampler and procedural
generator reach the editor as the prebuilt WebAssembly package in
[`crates/wasm/pkg`](crates/wasm/README.md), so a user checkout needs no Rust
toolchain.

The commands that change the Rust crates assume this additional setup.

- Rust `1.99.1`, pinned by the [`rust-toolchain.toml`](../rust-toolchain.toml) at
  the project root, with the `wasm32-unknown-unknown` target it declares. That
  target is what the WASM build needs.
- `wasm-bindgen` CLI matching the pinned `0.2.130` crate.

Rebuilds may write outside the checkout instead of a checkout-local `target/` by
setting `CARGO_TARGET_DIR`; the WASM build script defaults to
`runs/animator/target` and its slot directory to `runs/build-slots`, both
gitignored.

## Quick start

From the project root, one command builds what is missing and serves the
editor:

```sh
npm run animator                   # build if stale, serve, open the browser
```

To change the Rust crates or run the editor dev server by hand instead:

```sh
# Only after changing the Rust sources: rewrites animator/crates/wasm/pkg.
CARGO_TARGET_DIR="$PWD/runs/animator/target" \
AVENGINE_BUILD_SLOTS="$PWD/runs/build-slots" \
  animator/crates/wasm/build.sh animator/crates/wasm/pkg

cd animator/editor
npm ci
npm run dev
```

The editor imports `animator/crates/wasm/pkg` directly and has no external
package fallback, so a rebuilt WASM package comes first. `npm run build`
type-checks and bundles the editor, and `npm run preview` serves that build.
Editor workflow, controls and browser-test prerequisites are in the
[editor README](editor/README.md).

## One-command launcher

From the project root, one command builds what is missing and starts the
editor on a loopback origin:

```sh
npm run animator                     # build if stale, serve, open the browser
npm run animator -- --no-open        # print the URL only
npm run animator -- --port 4310      # fixed loopback port
```

The launcher prints the URL (`http://127.0.0.1:<port>/`, ephemeral port by
default) and stops on Ctrl+C or a fatal error, closing the HTTP server. It only
serves the built `animator/editor/dist` tree and injects
`<meta name="avengine-animator-launcher" content="1">` into `index.html` in
memory, so a statically hosted or hand-served build keeps working unchanged and
simply looks like a manual session.

Options: `--port <n>` (`0`, the default, picks an ephemeral loopback port),
`--dist <dir>`, `--no-open`, `--no-build`, `-h`/`--help`. Environment:
`AVENGINE_ANIMATOR_DIST_DIR`, `AVENGINE_ANIMATOR_BROWSER` and
`AVENGINE_ANIMATOR_NO_OPEN=1`.

Build behaviour. The launcher plans Node steps only and skips any artifact
newer than its sources, so a second start rebuilds nothing: `npm ci` in
`animator/mcp` when that package declares dependencies whose stamp is stale,
`npm ci` in `animator/editor` when its dependencies are missing or older than
the lockfile, and then `npm run build` in `animator/editor`. There is no Cargo
step, no build slot and no target directory on the launch path. The WebAssembly
package is supplied prebuilt at `animator/crates/wasm/pkg`; when it is missing
the plan fails with that path, the statement that the launch path is Node-only,
and the two ways to restore it — unpack a release ZIP over the repository root,
or rebuild it once with `bash animator/crates/wasm/build.sh
animator/crates/wasm/pkg` in a checkout that has the Rust sources.

Agent access. The agent server is the standalone stdio process, not a child
of the launcher:

```sh
node animator/mcp/server.mjs        # or npm run mcp
```

It speaks JSON-RPC 2.0 over stdin/stdout, owns its own document and needs no
browser. With `AVENGINE_ANIMATOR_MCP_PROJECT_ROOT` set to an absolute folder it
also opens and saves project files, binds their textures and keeps a file-backed
motion library; `AVENGINE_ANIMATOR_NATIVE_PREVIEW` and
`AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT` enable native preview PNGs. See the
[MCP guide](mcp/README.md) and the
[standalone handoff](../docs/bridge-retirement-audit.md).

Video export. Encoded video stays an in-tab editor action: no MCP tool encodes
or writes video. The browser exports MP4 (H.264 through WebCodecs), WebM (VP9,
with VP8 alpha for transparency), GIF and animated WebP from the Video panel and
writes the file through the normal browser download. MP4 export is H.264 only, and the file is written so common players accept it:
the writer rebuilds the `avcC` sample description from the stream's own SPS/PPS
and length-prefixes every sample, so an encoder that returns Annex-B start codes
or no decoder description at all still produces an `avc1` track that AVFoundation,
QuickTime and Android decode; a stream with no SPS/PPS fails the export instead of
writing an unplayable file. MP4 therefore needs a browser with a WebCodecs H.264
encoder — Chrome, Edge, Safari and Firefox ship one, while a stripped build such
as `chrome-headless-shell` has none and answers `codec_unavailable` (`CHROMIUM_FULL`
in `tests/video-mp4.mjs` selects a full Chromium for the native check). Use
`webm` (VP9, plus a VP8 alpha layer when `transparent`) in that case and whenever
transparency is needed; AV1-in-MP4 is deliberately not offered because most
desktop players cannot decode it.

The editor has no MCP connection panel and no browser transport: the document
it edits is local to the tab, and an agent works on a project folder through the
stdio server instead.

Limits: loopback only (`127.0.0.1`), no remote or container access, no HTTPS,
no multi-user session, and the launcher serves the production build rather than
a dev server with hot reload. Use `npm run dev` in `animator/editor` for HMR.
`npm run test:launcher` runs the launcher's mocked build-plan and static-server
suites; neither builds anything, opens a browser or starts a real session. The
MCP server suites live in `animator/mcp/tests`; the runnable commands are in
the root [AGENTS.md](../AGENTS.md) and the module notes in the
[MCP guide](mcp/README.md).

## First run

1. Click **Open** and choose
   [`editor/demo/orbit-motions.json`](editor/demo/orbit-motions.json). The
   document keeps the original Wave clip and adds Idle, Jump and Celebrate. The
   default project is [`editor/demo/orbit.json`](editor/demo/orbit.json) and
   [`editor/demo/motions.md`](editor/demo/motions.md) describes the clips.
2. Select `Jump` in the clip selector and scrub the ruler, or press Space to
   play. Wind-up is at 0.45 s, lift-off 0.57 s, float 0.87 s, touchdown 1.17 s
   and the landing settles at 1.31 s.
3. Use **Save RON** (or **Save JSON**) to download the current document, then
   **Open** that file. The WASM session parses, validates and samples it before
   replacing the workspace, starting at revision 0 with fresh history.
4. JSON and RON store image asset IDs and never image bytes. A document may
   also declare the optional `textures` map (see
   [Texture references](#texture-references)) that names a document-relative
   PNG/WebP path per asset; the schema validates those paths but never loads
   them. After reopening, bind the local PNG/WebP files again under **Images**
   in Setup. Header validation and the shared WebP decoder allow up to 8,192
   pixels wide or tall, with at most 16,777,216 pixels in total; the renderer
   separately uploads textures at most 2,048 pixels per side.
   Bindings are local and outside undo history, and downloads never
   overwrite the original file.

## Layout

- [`crates/schema/`](crates/schema/src/lib.rs) — `avengine-animator-schema`
  library. It holds the document types in
  [`document.rs`](crates/schema/src/document.rs), geometry, the identifier
  grammar, whole-document validation, RON/JSON parse and serialize, and the
  [`rig_v1`](crates/schema/tests/fixtures/rig_v1.ron) and
  [`rig_v2`](crates/schema/tests/fixtures/rig_v2.ron) fixtures. This crate has
  no README, so its contract is this page.
- [`crates/runtime/`](crates/runtime/README.md) — `avengine-animator-runtime`.
  It owns deterministic clip sampling, pose overlay, forward kinematics,
  constraints, slot resolution, playback events, motion diagnostics, procedural
  clips and clip retargeting.
- [`crates/render/`](crates/render/README.md) — `avengine-animator-render`.
  Optional native draw list in presentation pixels plus a `wgpu =30.0.1` type
  mapping behind an off-by-default `wgpu` feature; no device or pipeline.
- [`crates/document/`](crates/document/README.md) — `avengine-animator-document`.
  It owns the atomic command/revision store, bounded undo/redo, change
  subscriptions and the JSON wire envelopes.
- [`crates/wasm/`](crates/wasm/README.md) — `avengine-animator-wasm`. Browser ES
  module over the store and sampler, with one Rust store per JS `Animator`.
- [`crates/wasm-render/`](crates/wasm-render/README.md) —
  `avengine-animator-wasm-render`. Opt-in browser WebGPU host over the draw list
  and its `wgpu` adapter, built as a separate package so a browser without
  WebGPU loads no GPU code.
- [`mcp/`](mcp/README.md) — Node stdio MCP server (`server.mjs`) over a
  standalone WebAssembly store, plus its test suites and the twenty-five
  `tools/list` definitions inventoried in the [MCP guide](mcp/README.md#tools).
- [`crates/cli/`](crates/cli/README.md) — `avengine-animator-cli`. Standalone
  batch binary for validation, inspection, sampling, RON/JSON conversion and
  atomic command batches.
- [`editor/`](editor/README.md) — desktop shell. It loads, validates and samples
  local projects through the WASM package, authors transforms, slots, skins and
  clips through revisioned commands, downloads RON/JSON, binds local images and
  and stays independent of the standalone MCP server.

## Encoding and compatibility rules

- One canonical data model has two encodings: RON and pretty-printed JSON. Both
  use `snake_case` field names, strings for identifiers, `null`/`None` for
  absent options and internally tagged enums (`kind` for attachment/constraint
  kinds, `mode` for interpolation).
- `schema_version` is an integer. `1` is the default and legacy version; `2`
  is the opt-in extension version, `3` adds linked mesh attachments, `4` adds
  slot range clipping masks, `5` adds clip time maps, `6` adds the weighted path
  constraint and `7` adds the per-slot RGBA tint; any other value is rejected
  (`ValidationError::UnsupportedVersion`). Unknown fields on document structs
  are rejected (`deny_unknown_fields`).
- v1 is preserved unchanged: every v1 document parses, validates and serializes
  as before, and v2-only fields are omitted from v1 output rather than emitted
  empty. Leaving `schema_version` at `1` is therefore never a lossy round trip.
- v2 is strictly additive. Only a document declaring `schema_version: 2` may use
  the extended constraint kinds, `clip.influence_tracks`, `clip.mesh_deform_tracks`
  or a `mesh` attachment;
  a v1 document that carries any of them fails validation with
  `ValidationError::VersionRestricted { path, feature, minimum_version,
  found_version }` (`path` names the offending member, `feature` the construct).
  The restriction is a schema-ownership rule, not a sampling rule.
- v3 is strictly additive over v1 and v2 and adds the `linked_mesh`
  attachment kind and the `parameter_driver` constraint kind. Every v1 and v2
  document keeps parsing, validating and serializing unchanged, and a document
  declaring `schema_version: 1` or `2` that carries either construct is
  rejected with the same `VersionRestricted { minimum_version: 3, .. }`.
- v4 is strictly additive over v1, v2 and v3 and adds the optional
  `slot_range_masks` list described under [Layers and masks](#layers-and-masks).
  It is skipped when empty, so every earlier document serializes byte-
  compatibly, and an older document that carries a mask is rejected with
  `VersionRestricted { minimum_version: 4, .. }`.
- v5 is strictly additive over v1 to v4 and adds the optional `clip.time_map`
  field, skipped when absent, so every earlier document serializes
  byte-compatibly.
- v6 is strictly additive over v1 to v5 and adds the `weighted_path`
  constraint kind described under
  [Constraints, IK and the modifier stack](#constraints-ik-and-the-modifier-stack). Every earlier
  document keeps parsing, validating and serializing unchanged, and a
  document declaring `schema_version: 1` to `5` that carries a
  `weighted_path` is rejected with `VersionRestricted { minimum_version: 6,
  .. }`.
- v7 is strictly additive over v1 to v6 and adds `Slot::tint` and
  `Clip::color_tracks`, described under
  [Slot tint and color tracks](#slot-tint-and-color-tracks-v7). Both are skipped
  at their default, and an older document that carries either is rejected with
  `VersionRestricted { minimum_version: 7, .. }`.
- v8 is strictly additive over v1 to v7 and adds `Clip::path_tracks`,
  described under
  [Keyed path position and spacing](#keyed-path-position-and-spacing-v8). It is
  skipped when empty, and an older document that carries a track is rejected
  with `VersionRestricted { minimum_version: 8, .. }`. A track may also carry
  the optional sparse `deform` block from
  [Keyed path knot and handle deformation](#keyed-path-knot-and-handle-deformation),
  which is skipped when absent.
- v9 is strictly additive over v1 to v8 and adds `SlotRangeMask::clip_tracks`,
  described under
  [Layers and masks](#layers-and-masks). It is skipped when
  empty, and an older document that keys a mask is rejected with
  `VersionRestricted { minimum_version: 9, .. }`.
- Any further additive field change is a schema version bump; consumers reject
  versions they do not know. There are thirteen deliberate exceptions: `textures`
  (see [Texture references](#texture-references)), `Slot::blend_mode` (see
  [Slots, skins, attachments and pivots](#slots-skins-attachments-and-pivots)),
  `annotations` (see [Object annotations](#object-annotations)),
  `symmetric_pairs` (see [Symmetric pairs](#symmetric-pairs)),
  `contact_points` (see [Contact and support points](#contact-and-support-points)),
  `locked_bones` (see [Bone locks](#bone-locks)), `locked_tracks` (see
  [Track locks](#track-locks)), `locked_keys` (see [Key locks](#key-locks)),
  `locked_time_ranges` (see [Time range locks](#time-range-locks)),
  `locked_color_keys` (see [Key locks](#key-locks)),
  `locked_attachments` (see [Attachment locks](#attachment-locks)),
  `locked_assets` (see [Asset locks](#asset-locks)) and
  `clip_notes` (see [Clip notes](#clip-notes)).
  All thirteen are optional fields accepted at every supported version and skipped
  at their default, so older documents keep their exact bytes and a version bump
  would not prevent older consumers from rejecting them anyway.
- Parse helpers (`AnimDocument::from_ron`, `from_json`) parse **and validate**.
  Serialization helpers (`to_ron`, `to_json`) do not mutate the document.
  Validation is also available separately via `AnimDocument::validate`.
- Defaults exist only where marked in the types (`name = ""`, optional vectors
  and maps empty, `Interpolation::Linear`, `Constraint::blend = 1.0`,
  `Slot::blend_mode = normal`, `Slot::tint = white`, `CopyCoefficients` channels
  = `1.0`). Omitted
  optional/default fields deserialize to those values; emitted output includes
  every field except `clip.influence_tracks`, `clip.mesh_deform_tracks`,
  `clip.color_tracks`, `clip.path_tracks`, `textures`, `annotations`, `contact_points`,

## Identifiers, units and coordinate space

- Stable IDs are opaque strings, never array indices. Grammar:
  `[A-Za-z_][A-Za-z0-9_.:-]{0,127}`. `NodeId`, `SlotId`, `SkinId`,
  `AttachmentId`, `LayerId`, `MaskId`, `ConstraintId`, `ClipId`, `PoseId`,
  `EventId` and `AssetId` are distinct newtypes. Attachment IDs are unique
  document-wide; every other ID is unique in its own collection.
- Geometry and translation are in **rig units**. `units.pixels_per_unit` is the
  presentation conversion (one rig unit = `pixels_per_unit` pixels) and must be
  finite and greater than zero.
- Time is always seconds (`f64`, `*_s` fields). Angles and rotations are always
  radians (`*_rad` fields), counter-clockwise positive around +Z.
- Document space is right-handed: +X right, +Y up. Render adapters targeting a
  Y-down framebuffer flip Y at presentation only; schema values are never
  pre-flipped.
- `Transform2d` is a transform with fixed composition order `T * R * Sh * S`:
  translation, rotation, non-uniform scale and a dimensionless shear pair
  applied to the scaled axes before the rotation. Default / identity is zero
  translation, zero rotation, scale `(1, 1)` and zero shear.

## Schema summary

### Document, skeleton and pose

`AnimDocument` contains `schema_version`, `name`, `units`, `skeleton`, `slots`,
`skins`, `default_skin`, `constraints`, `layers`, `masks`, `clips`, `poses`, the
optional v4 `slot_range_masks` list, the optional `textures` map described
next, the optional `annotations` list, the optional `symmetric_pairs` list,
the optional `contact_points` list, the optional `locked_bones` list and the
optional `locked_tracks` list.

`Skeleton { nodes: Vec<Node> }` stores each node with `id`, `name`,
`parent: Option<NodeId>`, `rest: Transform2d` (bind/rest local transform relative
to the parent), `local: Transform2d` (default local pose when no pose or clip
overrides it), optional `inherit_rotation` and `inherit_scale` flags (both
default `true`) and `length: Option<f64>` (optional positive visual/IK bone
length in rig units). The hierarchy is defined only by `parent` references; node
array order is not hierarchy order. v1 requires exactly one root, known parents
and no cycles. A named pose (`Pose { id, name, nodes: Vec<PoseEntry> }`) holds
explicit local `Transform2d` replacements for a subset of nodes.

Parent inheritance is independent per node. `inherit_rotation` selects whether
the parent's world rotation contributes to the node's world orientation, and
`inherit_scale` selects whether the parent's world scale contributes. Both
`true` is the exact legacy `world = parent_world * local` product; the fields
are omitted from RON/JSON while `true`, so existing documents parse, serialize
and sample unchanged. When either flag is `false`, the parent's linear part is
decomposed into rotation and signed scale (the `+X` column norm and the signed
determinant ratio), the disabled component is replaced by identity, and the
rebuild is composed with the local: `T(parent.t) * R(rotation?) * S(scale?) *
local`. Translation is always inherited: a node origin stays attached to its
parent's world origin. Reflection belongs to the scale, so `inherit_scale:
false` also removes parent mirroring while `inherit_rotation: false` keeps it on
document axes. A zero or singular parent scale decomposes to a finite matrix
rather than NaN. Both flags are authored with the typed
[`set_node_inheritance`](crates/document/README.md#commands) command, which
sets the pair in one revision, and the MCP layer reads the resolved pair on
`animator_select` node targets and edits it through `animator_patch` node
fields.

### Slots, skins, attachments and pivots

- `Slot` binds `bone: NodeId`, `layer: LayerId`, `draw_order: i32`, optional
  `default_attachment` and an optional `blend_mode`.
- `blend_mode` is `normal` (legacy source-over, default and omitted from RON and
  JSON), `additive`, `multiply` or `screen`. An unknown mode fails parsing.
  Sampling carries the mode on each `SlotSample` and `Drawable`; it never
  composites pixels. The renderer pass applies this alpha contract to straight
  (non-premultiplied) RGBA source color `src` with alpha `a` over destination
  `dst` with alpha `da`, channel-wise and clamped to `0..=1`:
  - `normal`: `out = src*a + dst*(1-a)`, `out_a = a + da*(1-a)`;
  - `additive`: `out = src*a + dst`, `out_a = a + da`;
  - `multiply`: `out = dst*(src*a + (1-a))`, `out_a` as `normal`;
  - `screen`: `out = 1 - (1-dst)*(1-src*a)`, `out_a` as `normal`.

  The mode applies to the slot's whole attachment, not to a sub-region, and it
  does not change draw order or layer masks.
- `Skin { id, name, slots: Vec<SlotSkin> }` groups `Attachment`s by slot.
  Each skin owns distinct attachment IDs for the same artwork, so a slot's
  selection is matched by ID first and then by attachment `name` inside the
  active skin. `default_skin` must resolve; `slot.default_attachment`, when
  present, must be an attachment of that slot in the default skin.
- `Attachment` has a document-unique `id`, `pivot: Pivot { offset, rotation_rad }`
  and `kind`:
  - `rect { size: Vec2 }` — centered at the pivot;
  - `circle { radius }` — centered at the pivot;
  - `polygon { points: Vec<Vec2> }` — closed polygon, at least three points;
  - `image { asset: AssetId, region: Option<[u16; 4]>, size: Vec2 }` — external
    asset reference; `region` is `[x, y, width, height]` in source pixels;
  - `mesh { asset: AssetId, region: Option<[u16; 4]>, vertices: Vec<Vec2>,
    uvs: Vec<Vec2>, triangles: Vec<[u16; 3]>, bone_influences:
    Vec<MeshBoneInfluence> }` — external asset reference plus deformable
    geometry and optional rest-pose bone weights; v2 only, see
    [Mesh attachments](#mesh-attachments);
  - `linked_mesh { source: AttachmentId, asset: AssetId,
    region: Option<[u16; 4]> }` — a link to a concrete mesh attachment in the
    same slot, with its own texture reference; v3 only, see
    [Linked mesh attachments](#linked-mesh-attachments).
- Positive dimensions are required for rect/image; positive radius for circle;
  all geometry must be finite.
- `region` is authored by the document commands
  [`create_image_attachment`](crates/document/README.md#image-region-authoring-and-atlas-import),
  `crop_image_attachment_region`, `set_image_attachment_region`,
  `set_image_attachment_placement`, `rename_asset` and `import_atlas_metadata`,
  which write only v1 fields and so never change `schema_version`. Slot
  bindings are edited by `set_attachment_slot` and stacked by
  `set_slot_draw_order`, which change no attachment field and no schema
  version.

#### Packed atlas regions

A packed sheet is described by `avengine.texture-atlas`, owned by
`crates/schema/src/atlas.rs` and shared by the planner, the standalone reader
and the document commands. Version 1 carries `format`, `version`, `image`,
`size`, `padding` and `regions[]` of `{ asset, path, x, y, width, height,
source }`, where `source` always equals `width`/`height`. Version 2 adds only
optional members, so every v1 record keeps parsing and serializing unchanged:

| Member | Meaning |
| --- | --- |
| region `x`, `y`, `width`, `height` | untrimmed cell in page pixels |
| region `trim` | opaque sub-rectangle measured inside `source` |
| region `rotated` | clockwise quarter turns applied while packing |
| region `pivot` | pivot in source pixels from the source top-left |
| page `assets[]` | one `asset`, `path`, `source` row per declared asset |

A region is identified by its `asset`, never by file name, index or rectangle,
so the same construction as an attachment: two attachments that sample one
rectangle stay two records on the document side while the sheet declares the
rectangle once. Validation refuses a cell outside the sheet, a trim outside the
source, a rotated region whose cell is not the rotated source shape, a turn that
is not a quarter turn, a duplicate asset and a newer record version, with the
stable codes `invalid_atlas`, `unsupported_version`, `region_out_of_bounds`,
`trim_out_of_bounds`, `rotated_dimensions`, `duplicate_asset` and
`too_many_regions`. A consumer that does not understand a member falls back to
the whole untrimmed cell and `rotated: 0`, which is what v1 already describes.

A record is also durable metadata for declarations no attachment uses. A region
with no attachment stays in `regions`, is legal in validation, and is reported as
unused rather than pruned, so a project never has to create a placeholder
attachment to keep a sheet's unused art. Members this crate does not model are
kept in the page-level, per-region and per-asset `extra` maps and written back
unchanged when a record is re-serialized, so an older tool editing one region
loses nothing a newer one wrote; only member order and indentation are
normalized, and `trim`, `pivot` and `source` stay closed shapes with the exact
members above. The record file remains the single source of truth: no document
member stores a declaration, the document layer creates or updates only the
attachments a placement names, and undo, redo and reopening move the record's own
bytes with the host's history state.

`AtlasMetadata::placement(asset)` resolves one region into the placement a
document attachment needs: the visible page cell as the source-pixel `region`,
the visible extent as the displayed `size`, a `pivot.rotation_rad` that undoes
the packing turn and a `pivot.offset` that re-expresses the record pivot against
the source centre with the document y flip applied. The offset depends only on
the untrimmed source and the pivot, so cropping a region moves the sampled cell
and never moves the drawn artwork.

#### Slot tint and color tracks (v7)

`Slot::tint: SlotColor { r, g, b, a }` is a straight (non-premultiplied)
RGBA multiplier applied to one slot's source pixels:

```text
src_rgb'   = src_rgb   * tint.rgb
src_alpha' = src_alpha * tint.a
```

Every channel is finite and within `0..=1`. White with alpha 1 is the
identity and is skipped when serializing, so a document without a tint keeps
its exact RON and JSON bytes. A renderer applies the multiplier to straight
color *before* premultiplying, so a premultiplied pipeline stays consistent:
`(src_rgb * tint.rgb) * (src_alpha * tint.a)`. The per-slot `blend_mode`
formulas above then compose with the tinted straight source unchanged.
Tinting never changes visibility, draw order, layer masks or clipping.

A slot may also carry the optional dark end of a two-color palette map,
`Slot::dark_tint: Option<SlotColor>`, skipped when absent. Both ends then
weight one gain per source pixel by the pixel's straight Rec. 709 luminance:

```text
luma       = 0.2126 * src_r + 0.7152 * src_g + 0.0722 * src_b   // clamped
gain       = dark + (light - dark) * luma                       // per channel
src_rgb'   = src_rgb   * gain.rgb
src_alpha' = src_alpha * gain.a
```

Both ends use the stored non-premultiplied sRGB-encoded channels and
interpolate channel-wise, which is a stylized palette map rather than a
linear-light composite. Equal ends reproduce the single tint exactly, so a
slot without a dark end draws unchanged. Native sampling carries both ends as
`SlotSample::tint`/`dark_tint` and `Drawable::tint`/`dark_tint`.

`Clip.color_tracks: Vec<SlotColorTrack { slot, layer, keys }>` is continuous,
at most one track per slot and tint layer per clip, and skipped when empty.
`layer` defaults to `light`, the legacy RGBA multiplier, so a track written
without it keeps its exact bytes; `dark` keys the dark end. A
`SlotColorKey { time_s, color, interpolation }` uses the same strictly
increasing `0..=duration_s` times and segment interpolation modes as scalar
and vector channels. Before the first key the first color holds, after the
last key the last color holds, and between keys all four channels interpolate
linearly (or through the eased segment parameter) in straight RGBA. A keyed
color replaces the slot's static `tint` for that clip, so fading to alpha 0
hides the source and a later key restores it exactly. Clip and layer masks
gate the track exactly like the other slot tracks. Layered `mix` and
`crossfade` compose tints like scalar channels: `override` layers fade toward
their sampled color, `additive` layers add `weight * (value - tint)` relative
to the slot's static tint, and the result is clamped to `0..=1`.

Native sampling carries the evaluated multiplier as `SlotSample::tint` and
`Drawable::tint`; both are omitted at the identity white. The runtime
evaluates and interpolates the value, so a native consumer needs no renderer.
`set_slot_tint`, `set_slot_dark_tint`, `set_slot_color_key` and
`remove_slot_color_key` author the same values as undoable document commands and
upgrade a legacy document to schema v7 in the same revision;
`set_slot_dark_tint` with `null` removes the dark end again and
`remove_slot_color_key` prunes a track once its last key is gone. Both key
commands take an optional `layer` (`light` by default, or `dark`), so the two
ends of one slot are keyed independently. `reset_slot_tint { slot }` clears the
slot's static light and dark ends and drops every color track of that slot in
every clip as one undoable revision; it only removes state, so it does not
upgrade a document.

#### Keyed path position and spacing (v8)

A `bone_path` or `weighted_path` constraint places a chain at the constant arc
length `start + i * spacing`. `Clip.path_tracks: Vec<PathTrack { constraint,
start, spacing }>` keys both of those values on the clip clock, at most one
track per constraint per clip, and is skipped when empty so a document
without path keys keeps its exact RON and JSON bytes. `start` addresses the
path position of the first chain joint and `spacing` the distance between
consecutive joints; both are ordinary scalar channels with strictly
increasing `time_s` in `0..=duration_s`, the same segment interpolation
modes, and the usual hold before the first key and after the last one.

Each channel is resolved independently, so a clip may key only the position
or only the spacing. A channel without keys keeps the constraint's authored
constant, and a constraint without a track behaves exactly as before. Both
values are interpolated **before** the path is evaluated: the sampled
`spacing` and `start` are the distances the runtime then samples the curve
at, so an open path still clamps a keyed distance past either end and a
closed path still wraps it with `rem_euclid`. Because the curve itself is
resolved first for a `weighted_path`, a keyed placement moves along the live
curve rather than a cached one.

A keyed `spacing` must be finite and greater than zero, because the chain
joints have to stay strictly ordered along the path. Validation rejects any
`spacing` key at or below zero, a `start` key that is not finite, a track
naming a constraint that is not a path constraint, an empty track and a
second track for the same constraint. Between two keys the runtime never
overshoots the interval they span, so a cubic ease cannot drive a positive
spacing to zero or below and sampling always succeeds on a validated
document.

`set_path_key` and `remove_path_key` author the values as undoable document
commands and upgrade a legacy document to schema v8 in the same revision.
`set_path_key` replaces an existing key at the same time and refuses a
non-path constraint or an invalid spacing; `remove_path_key` prunes an empty
channel and then the track once both channels are gone. Layered `mix` and
`crossfade` resolve a path track from the highest-order active layer's clip
and local time, the same temporal driver the `foot_lock` windows and the
`spring_bone` replay use, and the constraint pass then runs once.

#### Keyed path knot and handle deformation

The same path track may carry `deform: PathDeform { topology, keys }`. A key
displaces individual authored points of the curve itself — the start, every
Bezier control point and every end point, in that authored order — instead of
moving the chain along it. `PathDeformKey::offsets: Vec<PathPointOffset {
point, offset }>` is sparse: a point absent from a key has a zero offset there,
so a key costs one entry per moving knot or handle, and the list must be ordered
by strictly increasing `point` with no repeats. An `offset` is a document-space
displacement in rig units (+X right, +Y up).

Offsets are added to the **live** points. For `bone_path` that is the authored
point; for `weighted_path` it is the point after its normalized driver-bone
average, so a deformation moves a knot or handle in document space regardless of
which bones drive it. The deformed curve is resolved **before** arc length,
`start`, `spacing` and `chain_scale`, so a moved knot changes both the sampled
position and the curve's total length. Keys follow the ordinary continuous
channel rules: strictly increasing `time_s` in `0..=duration_s`, the usual
`interpolation` per segment, and a hold before the first and after the last key.
A track without `deform` keeps the authored rest curve and its exact bytes, so
documents that only key placement are unchanged.

`topology: PathTopologyBinding { points, closed }` records the exact authored
points and wrap flag the sparse indices were authored against. Validation
compares it with the addressed constraint's path, so a track whose path was
reordered, moved, retopologized or closed differently is rejected instead of
silently deforming a different point. A path track naming a non-path constraint
is rejected as before.

`set_path_deform_key { clip, constraint, time_s, offsets, interpolation? }`
and `remove_path_deform_key { clip, constraint, time_s }` author those keys as
undoable document commands. The first key of a track captures the live curve
as its topology binding, and the command sorts the sparse offsets by `point`
while refusing a repeated index. While a deformation track exists, an edit or
a constraint update that would change the curve is refused, so the sparse
indices always keep their meaning; removing every deformation key drops the
block and lets the next edit bind the new curve. The `deform` block is pruned
at the same time, and the whole track is pruned once its placement channels are
empty too, so keyed `start`, `spacing` and deformation stay independent across
edits, undo, redo and a save/reopen in RON or JSON.

### Mesh attachments

A `mesh` attachment is a v2-only, additive attachment kind. It is geometry plus
an image reference, not a rendering instruction: the schema never triangulates,
deforms, samples or draws anything.

- `asset` and `region` mean exactly what they mean for an `image` attachment: a
  source image `AssetId` and an optional `[x, y, width, height]` source-pixel
  sub-region. The mesh has no `size`; its vertices carry the geometry.
- `vertices` are attachment-local points in rig units, in array order. That order
  is the **stable vertex identity** every triangle index refers to. A consumer
  must not reorder vertices, and an edit that inserts or removes a vertex must
  remap all triangle indices in the same atomic change. A mesh needs at least
  three vertices and at most `MAX_MESH_VERTICES` (`65_536`), so every vertex fits
  the `u16` index space.
- `uvs` holds exactly one normalized texture coordinate per vertex, at the same
  index, with both components finite and within `0..=1`.
- `triangles` lists counter-clockwise vertex-index triples into `vertices`. At
  least one triangle is required; every index must resolve and the three indices
  of a triangle must be distinct. Each triangle must have a positive finite
  signed area (computed in `f64` relative to its first vertex), so clockwise
  winding, collinear vertices and coincident vertices are rejected rather than
  dropped.
- All vertex coordinates must be finite. Malformed meshes fail validation with
  `ValidationError::InvalidValue { path, .. }` naming the offending member, or
  `InvalidNumber` for non-finite coordinates.

#### Mesh bone influences and rest binding

`bone_influences` is an optional list of `MeshBoneInfluence { bone: NodeId,
weights: Vec<f64> }` entries. An absent or empty list means the mesh is
unweighted: it keeps the existing rigid slot-attachment behavior and serializes
without the field, so existing mesh documents round-trip byte-compatibly.

- `bone` is a stable reference to a skeleton node; unknown or duplicate bones
  are rejected. `weights` is parallel to `vertices`, so inserting or removing a
  vertex must update every influence's weights in the same atomic change as the
  UVs and triangle remap.
- Accepted deserialization aliases are `influences` for `bone_influences` and
  `vertex_weights` for `weights`; serialization always writes the canonical
  names above.
- Each weight is finite and within `0..=1`. When the influence list is
  non-empty, the weights for each vertex across all listed bones must sum to 1
  within `MESH_BONE_INFLUENCE_SUM_TOLERANCE` (`1e-6`), and a vertex with no
  total weight is rejected.
- `bone_weight_locks` is an optional list of `MeshBoneWeightLock { bone:
  NodeId, vertices: Vec<u32> }` rows that pins selected weights across later
  mesh weight commands. A lock is keyed by bone identity and vertex index, never
  by influence array position, and stores no weight of its own: the locked value
  is the weight the document already holds at that cell. Lock bones must be
  skeleton nodes with a matching `bone_influences` row; each vertex list is
  non-empty, unique, strictly increasing and in range. The field is omitted when
  empty, so a document without locks round-trips byte-compatibly. Accepted
  deserialization aliases are `weight_locks` for `bone_weight_locks` and
  `vertex_locks` for a lock's `vertices`; serialization writes the canonical
  names. Locks are replaced atomically through the revisioned
  `set_mesh_weight_locks` command, and an empty list unlocks the whole mesh.

The schema validates and stores this data. The document crate also exports a
reusable deterministic `normalize_mesh_weights` helper that accepts an explicit
per-bone, per-vertex lock matrix, preserves locked values exactly, splits a
zero-sum unlocked vertex equally across its unlocked bones, rejects impossible
locks and invalid input atomically, and leaves weights already within schema
tolerance unchanged; see
[document](crates/document/README.md#mesh-weight-normalization).
`assign_automatic_mesh_weights` builds on that normalization for deterministic
automatic weighting: it maps mesh vertices through the pivot and slot bone rest
transform, measures rest-space distances to the selected bone chain's segments
(including zero-length point segments), resolves exact and positive-distance
ties deterministically, honors explicit `Some(weight)` locks and returns
normalized influences in chain order; see
[document](crates/document/README.md#automatic-mesh-weights). The document crate
also exposes revisioned mesh weight editing commands for manual assignment,
automatic weights, normalization, smoothing and pruning over a selected vertex
subset, honoring explicit per-call locks and persistent document locks while
preserving unselected vertices and locked values exactly; a revisioned
`set_mesh_weight_locks` command replaces the persistent lock set. See
[document](crates/document/README.md#mesh-weight-editing).
The runtime
`skin_mesh_slot(document, sample, slot_id)` helper evaluates per-vertex binding
against a real `runtime::sample` result without painting weights or adding full
animated rendering. Bind math:

1. `vertices` are attachment-local rest points. Let `W_rest(b)` be the
   accumulated world matrix of bone `b` from skeleton `Node::rest` transforms
   (parent first), and let
   `A_rest = W_rest(slot.bone) * T(pivot.offset) * R(pivot.rotation_rad)` be the
   attachment's rest world matrix. `Node::rest` is always the bind pose;
   `Node::local` is only the default sampled pose.
2. A vertex's rest document point is `p = A_rest * v`.
3. For a pose with bone world matrix `W_pose(b)` from the sampler, the per-bone
   skin matrix is `M_b = W_pose(b) * inverse(W_rest(b))` (skipped for a
   non-finite or singular `W_rest(b)`, and each `M_b` stays in document space).
4. The skinned document point is
   `p_skinned = sum_b weight(b, v) * (M_b * p)`. Non-finite weights are skipped;
   if no influence contributes a finite point, the vertex falls back to `p`.
5. At rest `W_pose(b) == W_rest(b)` for every bone, so each `M_b` is the
   identity; a vertex weighted to any number of transformed rest bones stays
   stationary. Unweighted meshes continue to follow the animated attachment
   transform `A_pose * v`.

### Linked mesh attachments

A `linked_mesh` attachment is the v3-only, additive attachment kind. It draws a
concrete mesh's geometry with a different texture without copying that geometry
into the document, so one mesh can be reused by several skins.

```ron
kind: (
    kind: "linked_mesh",
    source: "body_mesh",
    asset: "hero_body_alt",
    region: Some([4, 8, 16, 16]),
),
```

- `source` is the stable `AttachmentId` of a **concrete** `mesh` attachment. The
  link has no `vertices`, `uvs`, `triangles` or `bone_influences` fields of its
  own; those come from `source` at sample time, so an edit to the shared geometry
  is automatically visible to every link.
- Resolution is exactly one hop. Links to links (recursive), links to a missing
  attachment, links to a non-mesh attachment and links to an attachment owned by
  another slot are rejected. A valid link therefore never needs cycle detection.
- The source may live in any skin, including the default skin, as long as it
  belongs to the same slot. Reusing one concrete mesh from several skins of its
  slot is the intended shape, which is how a slot switches texture per skin.
- `asset` and `region` are the link's own source image and optional source-pixel
  sub-region, with the same rules as a `mesh` attachment. A link usually names a
  different `asset` (and often a different `region`) than its source.
- The link's own `id`, `name` and `pivot` are the target identity: the pivot of
  the link is used, not the source's, and the drawn mesh is reported under the
  link's attachment id.
- Validation failures use `ValidationError::UnknownReference { kind: "mesh
  attachment", .. }` for a missing source and `ValidationError::InvalidValue {
  path, .. }` with the offending `kind.source` path for a non-concrete or
  cross-slot source.

The document store exposes two revisioned commands. `create_linked_mesh_attachment
{ source, skin, id, name, asset, region, pivot }` inserts a link into `skin` for
the slot that owns the concrete `source` mesh, copying no geometry and defaulting
`pivot` to the source pivot; it upgrades a v1 or v2 document to
`schema_version: 3` in that revision, and creates a missing `SlotSkin` so a skin
can start sharing the slot. `detach_linked_mesh_attachment { slot, attachment }`
replaces one link with an independent concrete `mesh` that copies the current
shared vertices, UVs, triangles and weights while keeping the link's own id,
name, pivot, asset and region, so target identity, texture, region and placement
are preserved and later source edits stop following. Both commands are atomic and
undoable. Because no command deletes an attachment in place, a
`replace_document` that would drop or retarget a link source is rejected by
validation instead of persisting a dangling link.

At runtime `skin_mesh_slot` and `mesh_drawables` resolve a link to its source
geometry, UVs, triangle indices and weights while keeping the link's asset,
region and pivot. `MeshDraw::attachment` is the link (target identity) and
`MeshDraw::source_attachment` is the canonical concrete mesh attachment, equal
to `attachment` for a concrete mesh. The same field gives future deformation
code a stable address for the shared geometry. A link whose source stopped being
a concrete mesh of the same slot after an invalid edit fails with
`MeshBindingError::BrokenLink { slot, attachment }` rather than falling back to
missing geometry.

### Texture references

`textures` is an optional top-level map from an image `AssetId` to a canonical
relative PNG/WebP path, for example `textures: { "hero_body": "parts/body.png"
}`. It declares where a consumer may find the bytes; the schema itself stores
references only.

- Keys follow the identifier grammar applied to `AssetId`.
- Values are forward-slash relative paths to `.png` or `.webp` files, resolved
  against the directory of the document that declares the map. The accepted
  form is canonical: absolute paths (`/…`, `C:…`, `~…`), backslashes, empty and
  dot (`.`/`..`) segments, `:`, control characters, query/fragment markers and
  percent-encoded escapes are rejected with
  `ValidationError::InvalidValue { path: "textures.<asset>", .. }`, and the
  extension must be a lowercase `.png` or `.webp`.
- The map is declarative. The schema never opens, decodes, probes or caches an
  image, so an `image` attachment may reference an asset that has no entry (old
  documents and art that is not bound yet). Entries no attachment uses are also
  allowed: the map is a lookup table, not a completeness proof.
- The field is optional at every supported version and carries no version
  gating, so both v1 and v2 documents may use it. It is omitted when empty, so
  documents without texture references serialize exactly as before. Store
  commands, undo/redo history, the WASM session, the MCP server and RON/JSON
  round trips all carry it unchanged.
- Consumers resolve paths against the document root and must never read an
  absolute path or fetch the reference over a network.
- Consumers that decode WebP use the shared `avengine-animator-image` decoder:
  static lossy VP8, lossless VP8L and extended VP8X are accepted with or without
  alpha and return straight-alpha RGBA8; animated WebP is refused. The same
  8192 px per side, 16,777,216 pixel and 32 MiB input limits apply before
  allocation, with stable errors `empty`, `input_too_large`,
  `dimensions_too_large`, `animated`, `truncated`, `malformed` and `unsupported`.
  Renderer uploads are a separate contract: `MAX_TEXTURE_DIMENSION` accepts
  2,048 pixels per side, so a texture the decoder accepts above that bound still
  fails upload.

### Object annotations

`annotations` is an optional top-level list that attaches caller-owned semantic
roles and free-form tags to arbitrary project objects. It is deliberately
semantic-neutral: a role is an opaque caller string such as `socket` or
`root_motion`, a tag is an opaque caller label such as `phase_one`, and the
schema stores them without knowing what either means. Vocabularies therefore
live in the projects and tools that own them instead of in the document format,
and nothing in the schema assumes a game, character or rig convention.

```json
{
  "annotations": [
    { "target": { "kind": "node", "node": "chest" },
      "roles": ["socket"], "tags": ["upper_body"] },
    { "target": { "kind": "event", "clip": "walk", "event": "footstep" },
      "roles": ["contact"], "tags": ["left_side"] }
  ]
}
```

- A target is a stable typed reference, never an array index: `node`, `slot`,
  `skin`, `attachment`, `layer`, `mask`, `constraint`, `clip`, `pose`, `event`
  (addressed by owning `clip` plus `event` id) and `texture` (an `AssetId`
  declared in `textures`). Each variant carries that kind's id newtype, so a
  reference to one kind can never be read as another; two object kinds may
  share a spelling without colliding.
- Annotations are version-neutral and additive: every supported
  `schema_version` may carry them, the field is omitted while empty, and a
  legacy document without annotations serializes exactly as before.
- Each role and tag must be 1–64 bytes, with no leading or trailing whitespace
  and no control characters; spaces inside a label are allowed and labels are
  case-sensitive. An empty or over-long label fails validation with
  `ValidationError::InvalidValue`, and a repeated label inside one list fails
  with `DuplicateReference { kind: "annotation label", .. }`.
- At most one annotation may address a given target; a second entry fails with
  `DuplicateReference { kind: "annotation", .. }`. A target that does not exist
  in the document fails with `ValidationError::UnknownReference`, so an
  annotation cannot describe an object that was removed.
- The list is declarative: sampling, validation and the editor core never
  interpret a role or tag. Consumers query it themselves (the Rust document
  crate offers `find_object_annotation`, `object_roles`, `object_tags`,
  `targets_with_role` and `targets_with_tag`) and must tolerate roles they do
  not recognize.
- Limitations: there is no hierarchical or null-safe role path, no inherited
  role, no uniqueness constraint on a role across objects, no per-role value
  payload, and no rename of a label — a role that must change is written again
  through `set_object_annotation`. Annotations are metadata, never an owner:
  removing an object removes its annotation, and no object is kept alive by one.
## Symmetric pairs
`symmetric_pairs` is an optional top-level list that declares two existing
objects as explicit mirrors of each other. It is deliberately small and
semantic-neutral: a pair is only two typed object references, with no axis, no
sign, no transform and no naming convention attached. The schema never infers a
pair from a name, role or tag, and nothing assumes a game, character or rig
layout.
```json
{
  "symmetric_pairs": [
    { "left":  { "kind": "node", "node": "upper_arm.L" },
      "right": { "kind": "node", "node": "upper_arm.R" } },
    { "left":  { "kind": "slot", "slot": "slot.hand.L" },
      "right": { "kind": "slot", "slot": "slot.hand.R" } }
  ]
}
```
- Both ends are typed references of the same vocabulary as annotation targets
  (`node`, `slot`, `skin`, `attachment`, `layer`, `mask`, `constraint`, `clip`,
  `pose`, `event` and `texture`), so a pair can join any two objects and no
  kind is assumed to be the left or right side. The pair is unordered; the
  field names `left` and `right` are only for readability. Document commands
  store both ends in `ObjectRef` order and keep the list sorted, so repeated
  edits serialize identically.
- Pairs are version-neutral and additive: every supported `schema_version` may
  carry them, the field is omitted while empty, and a legacy document without
  pairs serializes exactly as before. A pair never upgrades a document.
- An end that does not exist fails validation with
  `ValidationError::UnknownReference`, so a pair cannot outlive an object it
  names; a command that removes an object drops its pair in the same revision.
- A self pair fails with `ValidationError::InvalidValue`, and any object that
  appears in more than one pair fails with
  `DuplicateReference { kind: "symmetric pair", .. }`. That covers a repeated
  pair, the same pair declared in both directions and contradictory pairs that
  give one object two mirrors. The `SetSymmetricPair` command rejects the same
  cases as `invalid_argument` (or `unknown_id`) without touching the document,
  so it never silently replaces or breaks an existing declaration.
- Resolution is ordered and never guesses. The Rust schema exposes
  `SymmetryIndex`, which resolves an explicit pair first, then zero or more
  caller-supplied inferred candidates. Exactly one candidate is `Inferred`,
  two or more are `Ambiguous` with every tied candidate in deterministic
  `ObjectRef` order, and none is `Unpaired`; the resolved counterpart is `None`
  for an ambiguous result. `infer_name_suffix_candidates` is optional
  convenience inference from a caller-provided suffix vocabulary (for example
  `("_L", "_R")`); the schema has no built-in vocabulary, prefix-only and
  multi-segment names are not guessed, and events resolve only inside their
  owning clip.
- Commands: `set_symmetric_pair { left, right }` declares a pair and
  `remove_symmetric_pair { left, right }` removes it in either order. Removing
  an absent pair succeeds. The Rust document crate also offers
  `find_symmetric_pair`, `symmetric_counterpart`, `set_symmetric_pair` and
  `remove_symmetric_pair` for callers that edit a document directly.
- Agent and WASM surfaces: `animator_apply` runs the existing pairing commands
  through the validated store and `animator_inspect { mode: "symmetry" }` reads
  explicit pairs with an optional bounded limit plus one optional target's
  explicit/inferred/ambiguous/unpaired resolution; WASM exposes the same
  inspection as `symmetry_json` and the commands through `apply_command_json`.
  `animator_inspect { mode: "rig" }` and `rig_summary_json` compose existing
  annotation roles, explicit pairs, kinematic chains, authored contact points
  and the editor's joint vocabulary into one bounded deterministic rig summary
  with unannotated skeleton nodes listed as unknown, derived role hints that
  never override an annotation, and ambiguous hints reported instead of chosen.
  Inferred candidates come from a caller-supplied suffix vocabulary and/or
  explicit references, are filtered to existing objects, and are reported in
  deterministic `ObjectRef` order, with ties marked ambiguous instead of
  chosen. `animator_inspect { mode: "contact_windows", clip }` is the separate
  temporal read for one clip: authored `foot_lock` intervals stay explicit and
  stationary authored contact or support points become bounded inferred
  windows in seconds, while entries without evidence are reported as
  unsupported instead of a guessed interval. No new MCP tool, UI surface or
  document field is added.
- Limitations: pairs carry no mirror axis, sign, weight or per-role override;
  there is no transitive or group symmetry, no inference from annotations and
  no constraint that mirrored objects share a parent or kind. Mirroring a
  transform is the caller's job: this layer only records and resolves which
  objects mirror each other, preserving each object's roles, tags and legacy
  bytes. The MCP guide documents that composition as one symmetry read plus one
  atomic `animator_patch` that swaps the paired nodes' authored locals and
  leaves unpaired nodes untouched.

### Contact and support points

`contact_points` is an optional top-level list of user-defined local points on
skeleton nodes. A point states one authored location and what it is for; it does
not state where that location is in the world, because the world position is a
sampled result.

```json
{
  "contact_points": [
    { "id": "toe.R", "node": "shin.R", "kind": "contact",
      "local": { "x": 0.0, "y": -0.9 } },
    { "id": "heel.R", "name": "Heel", "node": "shin.R", "kind": "support",
      "local": { "x": 0.0, "y": -0.2 } }
  ]
}
```

- `node` is a stable `NodeId` reference, never a skeleton array index, so a
  point keeps describing the same node when nodes are reordered. A point whose
  node does not exist fails validation with `UnknownReference`, and duplicate
  `id` values fail with `DuplicateId { kind: "contact point", .. }`.
- `local` is measured in **rig units** in that node's local frame, the same
  units as `Node::rest`/`Node::local` translation and `Pivot::offset`.
  `(0, 0)` is the node origin, `+X` is node-local right and `+Y` node-local up,
  and the offset is read before the node's own transform. `Units::pixels_per_unit`
  maps a resolved position to presentation pixels; the document never applies
  that mapping itself. A non-finite component fails validation with
  `InvalidNumber`.
- `kind` is authoring intent only: `contact` marks a spot expected to touch the
  environment (a fingertip, a knee), `support` marks a spot that carries the
  rig's weight (a planted foot, a hand on a rail). The schema and the sampler
  apply no behavior to either kind, and a consumer that only needs positions may
  ignore it.
- `name` is optional free-form text for tools, omitted while empty. It must not
  contain control characters and has no effect on sampling.
- Evaluation is the node's sampled world matrix applied to `local`:
  `world = node.world * local`. Points therefore follow translation, rotation,
  uniform and non-uniform scale, a mirrored (negative) scale, the independent
  `inherit_rotation` / `inherit_scale` flags and every clip track that animates
  the node. Sampling is the runtime's job (`runtime::contact_points_at`,
  `runtime::contact_points_in`, `runtime::contact_point_world`); the schema never
  stores a world position and the document never recomputes one.
- Points are version-neutral and additive: every supported `schema_version` may
  carry them, the field is omitted while empty, and a document without points
  serializes exactly as before.
- Points are annotatable objects too: `ObjectRef::Point { point }` is a valid
  `annotations` target, so a tool can attach roles such as `planted` to a point
  without inventing a second metadata list.
- Limitations: a point is a local offset only — there is no world-space pin, no
  ground line, no tolerance, no locked interval and no solver behavior attached
  to it. Those remain the caller's or a constraint's concern (`foot_lock` pins a
  node with its own windows and anchor). Editing is exposed through the
  revisioned `set_contact_point` and `remove_contact_point` commands on the
  shared store, WASM and standalone MCP surfaces; the WASM
  `contact_points_json` method and MCP `animator_inspect { mode:
  "contact_points" }` mode resolve world positions read-only. Editor
  point-editing UI remains separate.

### Bone locks

`locked_bones` is an optional top-level list of skeleton node ids whose authored
state is protected from document commands. It is a list of stable `NodeId`
references, never skeleton array indices, and its order is the authored order:
`set_locked_bones` replaces the whole list and an empty list unlocks every bone.

```json
{ "locked_bones": ["chest", "head"] }
```

- A protected bone's authored state is its `Node` record (name, `parent`,
  `rest`, `local`, inheritance flags and `length`), its transform track in every
  clip (including creating or removing one) and its transform entry in every
  named pose. Any command that changes one of those is rejected atomically as
  `invalid_argument` naming the bone, and the document, revision and both
  history stacks stay untouched.
- The check compares state before and after each command on the staged clone,
  so no command bypasses it by a side effect: `set_node_parent` compensating
  ancestor keys, `bake_modifiers` sampling every node, a clip-wide motion
  correction, or a whole `replace_document`. A replacement is compared with the
  document it replaces, so it cannot move a protected bone even while removing
  the lock in the same step.
- Unlocking is always possible because `set_locked_bones` is the one command the
  guard never refuses. A batch guards each command against the staged clone, so
  `set_locked_bones []`, an edit and `set_locked_bones [bone]` commit as one
  revision, while an edit followed by an unlock in the same batch is rejected.
- Validation rejects a lock naming a missing node
  (`UnknownReference { kind: "node", .. }`) and a repeated node
  (`DuplicateReference { kind: "locked bone", .. }`).
- The list is version-neutral: every supported `schema_version` may carry it,
  it is omitted while empty, and a document without locks round-trips exactly,
  so legacy rigs keep validating and keep their bytes.
- Limitations: a lock is an authoring gate only. It does not change sampling,
  does not stop a constraint from posing the bone, and does not protect slot,
  attachment or annotation metadata that merely references the bone. Individual
  key protection is a separate authoring lock; [Track locks](#track-locks)
  protect one clip track without protecting the whole bone.

### Track locks

`locked_tracks` is an optional top-level list of clip track references that are
protected from document commands. Each entry is a `LockedTrack { clip, node }`
pair of stable ids, never array indices, and the pair is the track identity:
reordering clips or nodes never moves a lock. `set_locked_tracks` replaces the
whole list and an empty list unlocks every track.

```json
{ "locked_tracks": [{ "clip": "wave", "node": "chest" }] }
```

- A protected track is the `NodeTransformTrack` for that node in that clip:
  its translation, rotation, scale and shear keys, including creating or
  removing the track. A pair that currently has no track may be locked;
  creating it later is then still refused. Any command that changes the
  protected track is rejected atomically as `invalid_argument` naming the node
  and clip, and the document, revision and both history stacks stay
  untouched.
- The guard compares state before and after each command on the staged clone, so
  `set_keyframe`, `remove_keyframe`, `move_keyframe`, a clip-wide bake or
  correction, a batch and a whole `replace_document` cannot bypass it. Editing
  another node's track in the same clip, or the same node's track in another
  clip, is unaffected, and a bone lock keeps protecting every track of its bone
  independently.
- Unlocking is always possible because `set_locked_tracks` is never refused by
  an existing lock. A batch guards each command against the staged clone, so
  `set_locked_tracks []`, an edit and a re-lock commit as one revision, while an
  edit followed by an unlock in the same batch is rejected. An accepted lock,
  unlock or protected-track edit records its typed `EditAuthor` like any other
  revision; a refused edit records nothing and leaves attribution unchanged.
- Validation rejects a lock naming a missing clip or node
  (`UnknownReference { kind: "clip" | "node", .. }`) and a repeated pair
  (`DuplicateReference { kind: "locked track", .. }`).
- The list is version-neutral: every supported `schema_version` may carry it, it
  is omitted while empty, and a document without track locks round-trips
  exactly. A track lock is an authoring gate only and does not change sampling.

### Key locks

`locked_keys` is an optional top-level list of individual transform keyframes
protected from document commands. Each entry addresses one key by `clip`,
`node`, `channel` (`translation`, `rotation`, `scale` or `shear`) and exact
`time_s`, the same address a keyframe command uses; it stores no value, so the
current key is the locked key. The order is the authored order: `set_locked_keys`
replaces the whole list and an empty list unlocks every key.

```json
{ "locked_keys": [{ "clip": "wave", "node": "chest", "channel": "rotation", "time_s": 0.5 }] }
```

- Any command that overwrites the key's value or interpolation, moves it or
  removes it is rejected atomically as `invalid_argument` naming the clip, node,
  channel and time, and the document, revision and both history stacks stay
  untouched. Other keys of the same channel and other channels of the same
  track stay editable.
- The check compares key state before and after each command on the staged
  clone, so a `bake_procedural_motion` that rewrites the key and a whole
  `replace_document` cannot bypass it. A replacement that also clears the list
  is the same bypass and is rejected.
- Unlocking is always possible because `set_locked_keys` is the one command the
  key guard never refuses. A batch guards each command against the staged clone,
  so `set_locked_keys []`, an edit and `set_locked_keys [key]` commit as one
  revision, while an edit followed by an unlock in the same batch is rejected.
- Validation rejects a lock naming a missing clip, node or key
  (`UnknownReference`), a non-finite or out-of-range time (`InvalidNumber` /
  `InvalidValue`) and a repeated key (`DuplicateReference { kind: "locked key",
  .. }`).
- The list is version-neutral, omitted while empty, and a document without key
  locks round-trips exactly, so legacy rigs keep validating and keep their
  bytes. A locked bone already protects its whole track; the two locks are
  independent.

`locked_color_keys` is the slot tint analogue for the keys that
`set_slot_color_key` writes. Each entry addresses one key by `clip`, `slot`,
`layer` (`light` by default, or `dark`) and exact `time_s`, and stores no value,
so the document's current key is the locked key. `set_locked_color_keys`
replaces the whole list and an empty list unlocks every tint key.

```json
{ "locked_color_keys": [{ "clip": "wave", "slot": "slot.chest", "layer": "dark", "time_s": 0.5 }] }
```

- The two layers of one slot lock independently: locking a light key never
  protects the dark key at the same time, so a two-color palette can pin one end
  while the other is animated.
- Any command that changes the key's color or interpolation, removes it, or
  drops its track (including `reset_slot_tint`) is rejected atomically as
  `invalid_argument` naming the clip, slot, layer and time. `set_locked_color_keys`
  itself is never refused, and an empty list unlocks everything.
- The list requires schema v7 because only a v7 document can carry the color
  track it names; it is omitted while empty, so a document without tint locks
  keeps its exact bytes. Validation rejects a lock naming a missing clip, slot,
  layer or key and a repeated entry.

### Time range locks

`locked_time_ranges` is an optional top-level list of per-clip time intervals
protected from keyframe retiming. Each entry addresses one clip and an
inclusive `start_s..=end_s` interval; it stores no key addresses or values,
and the order is the authored order: `set_locked_time_ranges` replaces the
whole list and an empty list unlocks every range.

```json
{ "locked_time_ranges": [{ "clip": "wave", "start_s": 0.25, "end_s": 0.75 }] }
```

- The guard captures the set of authored transform key times inside every
  protected range before a command runs and compares it with the staged clone
  afterwards. A command that inserts a key inside the range, removes an
  in-range key, moves a key from outside into the range, from inside out of
  it, or to another in-range time is rejected atomically as
  `invalid_argument` naming the changed key and the range; the document,
  revision and both history stacks stay untouched.
- Both boundaries are inclusive, so a key at exactly `start_s` or `end_s` is
  protected and a new key at either boundary is an in-range insertion.
  Keys outside every range stay editable, and a value or interpolation edit
  at an already keyed in-range time keeps the captured set unchanged and is
  accepted.
- The check compares the staged clone with the state before each command, so
  `bake_procedural_motion`, another clip-wide correction and a whole
  `replace_document` cannot bypass it. A replacement that also clears the
  list is the same bypass and is rejected.
- Unlocking is always possible because `set_locked_time_ranges` is the one
  command the time range guard never refuses. A batch guards each command
  against the staged clone, so `set_locked_time_ranges []`, an insertion and
  a re-lock commit as one revision, while an in-range edit followed by an
  unlock in the same batch is rejected.
- Validation rejects a range naming a missing clip (`UnknownReference`), a
  non-finite bound (`InvalidNumber`), reversed or out-of-duration bounds
  (`InvalidValue`) and a repeated range (`DuplicateReference { kind:
  "locked time range", .. }`). A zero-length range and overlapping ranges
  are valid and protect their union.
- The list is version-neutral, omitted while empty, and a document without
  time range locks round-trips exactly, so legacy rigs keep validating and
  keep their bytes. Bone locks, key locks and time range locks stay
  independent authoring gates.

### Attachment locks

`locked_attachments` is an optional top-level list of attachment ids whose whole
record is protected from document commands. It is a list of stable, document-wide
`AttachmentId` references, never skin or array indices, and its order is the
authored order: `set_locked_attachments` replaces the whole list and an empty
list unlocks every attachment.

```json
{ "locked_attachments": ["orbit.chest", "atlas.torso.left"] }
```

- A protected attachment's authored state is its `Attachment` record as a whole:
  `name`, `pivot` and every member of `kind`, so the image `region`, the
  displayed `size`, the sampled `asset`, mesh vertices, UVs, triangles, bone
  influences, weight locks and corrective shapes. The owning slot is part of the
  captured state, so moving an attachment between slots differs from it.
- Every command is compared against that captured state except the lock setters
  and a `batch`, which re-guards each inner command on the same staged clone.
  `create_image_attachment`, `crop_image_attachment_region`,
  `set_image_attachment_region`, `set_image_attachment_placement`,
  `set_attachment_slot`, `rename_asset`, `import_atlas_metadata`, the mesh
  vertex, weight and corrective commands and a whole `replace_document` are
  therefore all refused atomically as `invalid_argument` naming the attachment
  and pointing at `set_locked_attachments`; the document, revision and both
  history stacks stay untouched.
- The lock is narrow by construction. It names one attachment id, so an unlocked
  attachment of the same slot, the same asset or the same packed sheet stays
  editable, another asset stays renameable, and a shared rectangle sampled by
  two attachments can be changed through the unlocked one. It is not a slot,
  asset, clip or sheet lock.
- Unlocking is always possible because `set_locked_attachments` is the one
  command the attachment guard never refuses, and a batch that unlocks, edits
  and re-locks commits as one revision while a batch that edits a still-locked
  attachment is rejected whole.
- Validation rejects an unknown id (`UnknownReference`) and a repeated id
  (`DuplicateReference { kind: "locked attachment", .. }`). The list is
  version-neutral, omitted while empty, and a document without attachment locks
  round-trips exactly, so legacy rigs keep validating and keep their bytes.
  Bone locks, track locks, key locks, time range locks and attachment locks stay
  independent authoring gates.

### Asset locks

`locked_assets` is an optional top-level list of asset ids whose whole
texture-side state is protected from document commands. It is a list of stable
`AssetId` references, never array indices or file names, and its order is the
authored order: `set_locked_assets` replaces the whole list and an empty list
unlocks every asset.

```json
{ "locked_assets": ["orbit.sheet", "unused.sheet"] }
```

- An asset is both the key of a `textures` entry and the `asset` an image, mesh
  or linked-mesh attachment samples. A protected asset's captured state is its
  declared `textures` path plus every attachment that samples it, with each
  attachment's owning slot, so the regions, pivots, sizes and mesh geometry of
  those attachments are protected together with the sheet they draw from.
- This is the asset-wide gate, separate from [Attachment locks](#attachment-locks),
  which protects one attachment record and leaves its siblings editable. A
  shared asset rename, a bulk atlas import that would add, replace or drop the
  path entry or place a region on the asset, a region edit on an attachment that
  samples it and a whole `replace_document` are refused atomically as
  `invalid_argument` naming `set_locked_assets`, while an unlocked asset of the
  same slot or sheet stays editable.
- A declared sheet no attachment samples is a valid lock target, so unused data
  stays protected: its path cannot be renamed away and an import cannot grant it
  a new path. Unused regions of a packed sheet are external metadata, and a lock
  on the sheet's asset protects the import that would remap them.
- Unlocking is always possible because `set_locked_assets` is the one command the
  asset guard never refuses, and a batch that unlocks, renames and re-locks
  commits as one revision while a batch that edits a still-locked asset is
  rejected whole.
- Validation rejects an unknown id (`UnknownReference { kind: "asset", .. }`) and
  a repeated id (`DuplicateReference { kind: "locked asset", .. }`). The list is
  version-neutral, omitted while empty, and a document without asset locks
  round-trips exactly, so legacy rigs keep validating and keep their bytes. Bone,
  track, key, time range, attachment and asset locks stay independent authoring
  gates.

### Constraints, IK and the modifier stack

`constraints` is the modifier stack. It is evaluated in array order — array
order is the stack order and is part of the contract, not a rendering detail —
with shared `enabled: bool` and `blend` in `0..=1` (`blend` defaults to `1.0`
when omitted). `Constraint.id` is unique in the document and is the key an
influence track overrides.

v1 kinds, unchanged:

- `ik { chain: Vec<NodeId>, target: NodeId, iterations, tolerance, pole }` —
  `chain` is non-empty, unique and ordered root-to-tip; `target` is a node;
  `iterations` is `1..=1024`; `tolerance > 0`; `pole` is an optional
  document-space `Vec2`.
- `transform { node, target, translation, rotation, scale, offset }` — copies
  selected components from `target` to `node`, then applies `offset`; `node` and
  `target` must differ.

v2 kinds, each requiring `schema_version: 2`:

- `look_at { node, target: Vec2, offset_rad = 0.0, max_angle_rad? }` — aims
  `node` at the document-space point `target`; `offset_rad` is added to the
  solved local rotation and `max_angle_rad`, when present, is a positive bound on
  that rotation.
- `rotation_limit { node, min_rad, max_rad }` — clamps the node's local
  rotation; `min_rad <= max_rad` and the span may not exceed one full turn.
  Bounds are inclusive and any `2*pi`-equivalent inside the interval is accepted
  unchanged. A span of exactly one full turn is valid but the sampler skips the
  entry, so it limits nothing; `runtime::effective_rotation_limits` reports
  which entries actually apply and their resolved influence. The same read-only
  reading is reachable from automation as the WASM `rotation_limits_json` call,
  the MCP `animator_inspect { mode: "limits" }` mode and the editor
  `AnimatorSession.effectiveRotationLimits` method; each reports `enabled`,
  `influence`, `keyed`, `span_inside_one_turn` and `enforced` so a disabled,
  full-turn, partially blended or keyed entry is never mistaken for an enforced
  one.
- `spring_bone { node, stiffness >= 0, damping in 0..=1, mass > 0,
  gravity: Vec2, max_offset > 0, history }` — secondary motion over a bounded
  history buffer. `mass` is the integrated point mass in kilograms: finite and
  strictly positive, `1.0` by default and omitted from serialized documents at
  that default, so older projects keep their exact replay. A heavier mass
  responds more slowly for the same `stiffness` (`omega^2`) and `damping`
  (ratio) and settles farther under the same `gravity` acceleration.
  `history { capacity, samples }` retains `1..=256` slots; `samples` holds at
  most `capacity` entries with strictly increasing non-negative `time_s`,
  each `{ time_s, offset: Vec2, velocity: Vec2 = 0 }`. History is a bounded
  random-access buffer (`SpringHistory::sample(index)`), not a playback queue.
- `foot_lock { node, anchor: Vec2, windows: Vec<{ start_s, end_s }> }` — pins
  `node` to a document-space `anchor` over clip-local time windows. `windows` is
  non-empty, ordered, non-overlapping, `0 <= start_s < end_s`, and no window may
  end after the longest `clip.duration_s` in the document. Window times are
  evaluated against the sampled clip's own time, so one constraint is shared by
  every clip that uses it.
- `two_bone_ik { root, mid, tip, target, pole?, stretch_limit?, squash_limit? }`
  — two-bone IK over a contiguous chain: `mid.parent == root` and
  `tip.parent == mid`; `root`, `mid` and `tip` are distinct, `target` is a node
  outside the solved chain, and `pole` is an optional document-space `Vec2`.
  Both limits default to absent, which keeps the chain rigid. `stretch_limit`
  is a non-negative fraction of the chain's rest reach that lets an
  out-of-reach target scale the chain uniformly up to `1 + stretch_limit`;
  `squash_limit` is a fraction within `0..1` that lets a too-close target scale
  it down to `1 - squash_limit`. The scale is applied to both axes of `root`'s
  local scale, so links stretch or squash uniformly: the chain gains or loses
  volume instead of preserving area. A singular parent world or non-uniform
  local scale on `root` or `mid` leaves the chain unchanged. An invertible
  non-uniform parent is supported: the solver measures reach in parent space,
  so the resulting world-space lengths can depend on direction. Reachable
  targets and documents that omit the fields sample exactly as before.
- `copy_transform { source, target, coefficients }` — copies transform channels
  from `source` onto `target`, each scaled by a coefficient in `0..=1`.
  `coefficients { translation_x = 1.0, translation_y = 1.0, rotation = 1.0,
  scale_x = 1.0, scale_y = 1.0 }`; `1` copies fully, `0` leaves the channel
  untouched. `source` and `target` must differ.
- `bone_path { chain, path, spacing, start, mode = "tangent" }` — pins a
  contiguous root-to-tip chain to an authored open or closed path. `chain` holds
  `1..=256` distinct, known node ids with `chain[i].parent == chain[i - 1]`;
  `spacing` is a positive finite length and `start` a finite arc length, so
  joint `i` sits at `start + i * spacing`. The path is `{ start: Vec2,
  segments, closed = false }` with `1..=4096` `{ kind: "line", to }` or
  `{ kind: "cubic", control1, control2, to }` segments; every point is finite
  and the whole path must not collapse to one point. A closed path whose last
  point differs from `start` gets an implicit closing line, an open path clamps
  distances into `0..=length` and a closed one wraps with `rem_euclid`, so the
  same authored shape works for both.

  `mode` is optional and defaults to `tangent`: each joint takes the sampled
  point as its world origin and the path tangent as its world rotation, and no
  local scale changes. `mode: "chain_scale"` instead pins the root joint to the
  first sample and keeps the authored segment lengths: every non-terminal bone
  rotates and scales until its tip reaches the next sampled point, solved in its
  inherited parent frame so a stretched ancestor never compounds, and the
  terminal bone keeps its sampled scale while following the tangent. A
  coincident next sample, a zero offset, a mirrored scale or a singular parent
  frame falls back to the sampled transform. The field is omitted when tangent,
  so a document authored before it existed keeps parsing, validating and
  serializing byte-identically, and the mode adds no schema version.

v3 kind, requiring `schema_version: 3`:

- `parameter_driver { driver, driver_channel, driver_from, driver_to, target,
  target_channel, target_from, target_to }` — maps one sampled **local**
  channel of `driver` onto one local channel of `target`. A channel is
  `translation_x`, `translation_y`, `rotation`, `scale_x` or `scale_y`, so
  nothing world-space or derived is addressable yet. With `span = driver_to -
  driver_from` (finite and non-zero), `progress = clamp((value - driver_from) /
  span, 0, 1)` — the mapping holds at both ends instead of extrapolating — and
  the target channel is set to `target_from + progress * (target_to -
  target_from)`, blended by the entry's effective influence. The other
  components of the target transform are untouched. `driver` and `target` must
  name existing nodes, every bound must be finite, `driver_from` and
  `driver_to` must differ, and a node may drive a different channel of itself
  but may not drive the same parameter it writes.

  Two graph rules keep a driver chain total and order-independent: each target
  parameter has exactly one writer (a second `parameter_driver` writing the
  same `node.channel` is rejected), and the writer-of-driver edges must stay
  acyclic (a self-dependency or an indirect loop such as `a.rotation ->
  b.translation_x -> a.rotation` is rejected with the parameter chain in the
  message). Together they guarantee the entries have a topological order, so no
  sampling call ever iterates.

v6 kind, requiring `schema_version: 6`:

- `weighted_path { chain, path, spacing, start, mode = "tangent" }` — same
  placement and the same opt-in `chain_scale` mode as `bone_path`, but every
  path point may be driven by weighted skeleton bones.
  `path` is `{ start: weighted_point, segments, closed = false }`; a
  `weighted_point` is `{ point: Vec2, influences = [] }` and each influence is
  `{ node, weight }` with a known `node` and a finite `weight` in `(0, 1]`.
  `segments` holds `1..=4096` `{ kind: "line", to }` or `{ kind: "cubic",
  control1, control2, to }` weighted segments. A point carries `0..=16`
  distinct influences whose weights sum to `1` within `1e-6`, so the point is a
  convex combination and the bind pose reproduces the authored curve exactly.

  The live point maps each `point` through its driver's bind-local frame,
  `world_pose(node) * inverse(world_rest(node))`, and sums the results weighted
  by their normalized influences; singular or non-finite contributions are
  skipped and the remaining weights renormalize, and a point with no usable
  influence keeps its authored position. The live curve is resolved **before**
  the chain is seated, using the same arc-length placement, spacing, mode,
  clamping and `rem_euclid` wrapping as `bone_path`.

  A driver location that the constraint itself writes would make the curve
  depend on the pose it produces. Validation walks each driver's ancestors and
  rejects, atomically, any driver that is a chain member or a descendant of
  one, alongside unknown or duplicate drivers, non-positive or unnormalized
  weights, and a path that collapses to a point.

Per-clip influence (v2):

- `Clip.influence_tracks: Vec<InfluenceTrack>` is `#[serde(default)]` and
  omitted from output when empty. An `InfluenceTrack { constraint:
  ConstraintId, keys: Vec<ScalarKey> }` overrides that constraint's constant
  `blend` for the clip.
- At most one track per constraint per clip; `constraint` must resolve; `keys`
  is non-empty with the same strictly increasing `time_s` in `0..=duration_s`
  rule as other scalar channels, and every key `value` must be finite and within
  `0..=1`.
- A clip without a track for a constraint leaves that constraint's `blend` in
  force. The effective influence of a constraint is therefore `enabled ?
  track(t) ?? blend : 0`.

### Layers and masks

- `layers` is ordered back-to-front. A `Layer` has `id`, `name`, `visible`,
  `locked` and optional `mask`; a slot's `layer` must resolve.
- A `Mask` selects unique `nodes` and unique `slots`; `invert` negates
  membership.
- `Clip.mask` selects nodes/slots the clip may animate. A layer's `mask`
  restricts which slots render on that layer.
- A v4 `SlotRangeMask { id: ClipMaskId, name, bone: NodeId, polygon: Vec<Vec2>,
  range: SlotRange { first: SlotId, last: SlotId }, invert, clip_tracks }`
  clips drawing of
  one contiguous slot run. `polygon` holds at least three finite points in rig
  units relative to `bone`; `first` and `last` name existing slots and must not
  be reversed in `slots` array order. Ranges of different masks may not overlap,
  so one slot is clipped by at most one mask. Clipping is a rendering concern,
  not visibility: clipped slots stay resolved and drawn, and only the covered
  area changes. Masks and ranges are unrelated to the node/slot selection
  `Mask` used by clips and layers. They are authored with the typed
  [`set_slot_range_mask` and `remove_slot_range_mask`](crates/document/README.md#commands)
  commands, which upgrade the document to schema v4 in one revision; the mask
  bone's own `inherit_rotation` and `inherit_scale` flags shape the resolved
  outline, as for any other node.
- A v9 `clip_tracks: Vec<MaskClipTrack>` on a mask animates it inside one or
  more clips. Each `MaskClipTrack { clip, keys: Vec<MaskClipKey> }` names an
  existing clip once, and every key has `time_s` in that clip's
  `0..=duration_s` range with strictly increasing times. `MaskClipKey::active`
  defaults to `true` and is stepped: the last key at or before the sample time
  holds. `offsets` are added to the static polygon vertices and interpolated
  linearly between keys; an empty list means the static outline, and the list
  must be empty or exactly as long as `polygon`. An inactive mask contributes
  no clip association for that sample, and an animated outline that becomes
  empty or area-less falls back to the static polygon, so seeking never emits
  an unusable clip.
  A layered `mix` or `crossfade` selects the whole sample from one layer's
  clip under its `discrete_policy` instead of blending between clips, and a
  clip without a track for the mask keeps the static outline.
  The keys are authored with the typed
  [`set_mask_key` and `remove_mask_key`](crates/document/README.md#slot-range-clipping-masks)
  commands, which upgrade the document to schema v9 in one revision and prune a
  clip's track when its last key is removed. A mask key time inside a locked
  time range is refused like a transform key.

### Clips, keys, events and discrete tracks

A `Clip` has `id`, `name`, `duration_s > 0`, `looping`, optional `mask`,
`transform_tracks`, `attachment_tracks`, `draw_order_tracks`,
`color_tracks` (v7, see [Slot tint and color tracks](#slot-tint-and-color-tracks-v7)),
`path_tracks` (v8, see
[Keyed path position and spacing](#keyed-path-position-and-spacing-v8) and
[Keyed path knot and handle deformation](#keyed-path-knot-and-handle-deformation))
and `events`.

- `NodeTransformTrack` targets one node (at most one track per node per clip)
  with independent `translation: Vec<Vec2Key>`, `rotation: Vec<ScalarKey>` and
  `scale: Vec<Vec2Key>`. An empty channel leaves that component at its base
  value.
- Each key has `time_s` in `0..=duration_s`, a finite value and an
  `interpolation` for the segment to the next key:
  - `stepped` — hold current value until the next key;
  - `linear` — linear in value;
  - `cubic_bezier { control1, control2 }` — normalized easing control points;
    each control x must be in `0..=1`, y may be any finite easing value.
  Times within one channel must be strictly increasing; the last key's
  interpolation is ignored.
- `AttachmentTrack` (at most one per slot per clip) holds
  `{ time_s, attachment: Option<AttachmentId> }`; `None` hides the slot.
  Discrete/stepped by time.
- `DrawOrderTrack` (at most one per slot per clip) holds `{ time_s, draw_order }`.
  Discrete/stepped by time.
- `EventKey` holds `{ time_s, id: EventId, payload: BTreeMap<String, String> }`.
  Events are not required to be sorted. For looping clips event times must be
  strictly less than `duration_s`.
- All referenced nodes, slots, masks and attachments must exist. Attachment IDs
  in tracks may belong to any skin; resolution uses the active skin, falling
  back to the attachment `name` when the active skin carries a different ID for
  the same part.

#### Sparse mesh deformation tracks (v2)

`Clip.mesh_deform_tracks: Vec<MeshDeformTrack>` is additive v2 content, absent
from output when empty, so clips without deformation serialize exactly as
before. `MeshDeformTrack { attachment: AttachmentId, geometry:
MeshGeometryBinding, keys: Vec<MeshDeformKey> }` pairs
`MeshGeometryBinding { vertices: Vec<Vec2>, triangles: Vec<[u16; 3]> }` with
`MeshDeformKey { time_s, offsets: Vec<MeshVertexOffset>, interpolation }` and
`MeshVertexOffset { vertex: u16, offset: Vec2 }`.

- A track addresses the mesh attachment by its **document-unique
  `AttachmentId`**, never by slot, skin or array index. The owning slot is
  resolved through the active skin at sample time, exactly like attachment
  tracks, so the reference stays stable when slots, skins or array order change.
  The target must be a canonical concrete mesh attachment of the same document;
  linked or inherited mesh targets are not supported yet. At most one track per
  attachment per clip; the attachment must exist and its kind must be `mesh` (an
  `image` or shape attachment has no vertices to deform).
- `geometry` is the **authoring binding**. An author records the attachment's
  ordered `vertices` and ordered `triangles` when the track is created; the
  editor does not recompute or repair it later. It is required, so a track can
  never claim offsets without naming the exact geometry they were written for.
  The binding is plain data rather than a content hash, so it stays stable
  across the RON and JSON serializers and a mismatch can report the offending
  field.
- **Mismatch.** Validation compares the binding with the addressed mesh
  attachment field by field: ordered vertex positions first
  (`InvalidValue { path: "…geometry.vertices", .. }`, message "vertices were
  replaced or reordered"), then ordered triangle index triples
  (`…geometry.triangles`, "triangles were reordered or retriangulated").
  Replaced vertices, swapped vertices and reordered or retriangulated triangles
  are all rejected even when the vertex and triangle counts are unchanged, so
  offsets cannot silently deform a different point or triangle.
- **Edits.** The schema never rewrites offsets, sorts vertices or rebinds
  triangles on its own, so a raw geometry replacement that invalidates a bound
  track fails validation until the track is re-authored against the new
  geometry. The document vertex commands are the supported editor path and keep
  every bound track valid in the same atomic revision: a move rewrites the
  recorded rest vertex and leaves the keys untouched, an insert appends the new
  rest vertex and split triangles and interpolates each key's corner offsets,
  and a removal remaps the surviving offsets while rejecting any vertex a key
  names instead of discarding authored animation. Renaming, repivoting or
  reweighting the attachment does not change the binding.
- **Authoring commands.** `set_mesh_deform_key`, `move_mesh_deform_key` and
  `remove_mesh_deform_key` in the document crate write these tracks. They
  address the track by `clip` and `attachment`, so no slot is needed. An upsert
  merges only the supplied sparse vertices into the key at `time_s`, keeps every
  other authored offset, key time and easing, removes a vertex entry when its
  new offset is exactly zero, and keeps the schema default (`linear`) for a new
  key unless an easing is supplied. The first write creates the track and
  captures the geometry binding from the current mesh attachment. Removing the
  last key prunes the track, and a move onto an occupied time is
  `invalid_argument`. See the
  [document command contract](crates/document/README.md#sparse-mesh-deformation-keys).
- Offsets are sparse per key: a vertex absent from `offsets` has a zero offset at
  that key, so a track costs one entry per moving vertex per key rather than one
  entry per vertex. A key with no offsets is a valid all-zero state.
- **Coordinate convention.** An offset is a displacement in attachment-local rig
  units in the same frame as `AttachmentKind::Mesh::vertices`: +X right, +Y up,
  not pixel-scaled and not pre-flipped for a Y-down renderer. The deformed rest
  vertex is `p = A_rest * (vertices[v] + offset)` with `A_rest` the attachment
  rest world matrix defined in
  [Mesh attachments](#mesh-attachments). A later interpolation or skinning pass
  must therefore interpolate offsets in that frame (zero where a vertex is
  absent from a key), add them to the rest vertices, and only then apply the
  pivot, bone and skin transforms exactly as for an undeformed mesh. Offsets are
  not deltas of document-space points and must not be pre-multiplied by the
  pivot or bone matrix.
- `offsets` is ordered by strictly increasing `vertex` with no repeats. That
  order is the canonical encoding, so a reordered list is rejected rather than
  sorted, and a repeated vertex index is rejected. Every `vertex` must index an
  existing `vertices` entry of the referenced mesh. Because vertex order is the
  stable identity, a removed, inserted or reordered vertex also fails the
  `geometry` comparison before offsets are sampled.
  `InvalidKeys` reports the ordering and duplicate failures;
  `InvalidValue { path: "…offsets[n].vertex", .. }` reports an index past the
  mesh.
- `time_s` follows the same rule as other channels: finite, within
  `0..=duration_s` and strictly increasing across a track's keys.
  `interpolation` (`stepped`, `linear`, `cubic_bezier`) describes the segment to
  the next key with the same bounds as every other channel.
- Every offset component must be finite (`InvalidNumber` otherwise). No
  interpolation, skinning or rendering is specified here: the schema stores the
  data only.

#### Pose corrective shapes (v2)

`AttachmentKind::Mesh::corrective_shapes: Vec<MeshCorrectiveShape>` is additive
v2 content on an attachment that is already v2-only, so v1 documents stay
untouched and a mesh without correctives serializes exactly as before. The
entry is `MeshCorrectiveShape { id: CorrectiveShapeId, name, driver: NodeId,
from_deg, to_deg, offsets: Vec<MeshVertexOffset> }` and reuses the sparse
`MeshVertexOffset` of keyed deformation.

- Correctives live on the mesh, not on a clip, because they are driven by the
  **pose**, not by clip time. `driver` names an existing skeleton node and the
  blend reads that node's sampled `local.rotation_rad`, so correctives compose
  with clip overlay, named poses and retargeted poses without a time channel.
- **Angle arc.** `from_deg`/`to_deg` are authored degrees (+Y up, positive turns
  counter-clockwise) and define a directed arc with
  `span = rem_euclid(to_deg - from_deg, 360)` and
  `progress = rem_euclid(driver_deg - from_deg, 360) / span`. The weight is
  exactly `0` outside the arc and Hermite `smoothstep(progress) = p*p*(3-2p)`
  inside it: zero at `from_deg`, one at `to_deg`, zero slope at both ends, and
  exactly neutral at the arc start. A `to_deg` smaller than `from_deg` wraps
  through ±180°, so `from_deg: 170, to_deg: -170` is a 20° arc and `180` sits at
  its midpoint. Influence does not hold past the end of the arc: outside it,
  including the short way back around, the shape is off.
- **Offsets.** Sparse additive attachment-local rig units in the same frame as
  `vertices` and keyed deformation. A weighted shape is added to the rest
  vertex **once**, on top of any keyed `mesh_deform_tracks` offset, before the
  pivot, bone and skin transforms, so keyed and pose deformation compose
  instead of replacing each other and no path applies them twice. Overlapping
  correctives and overlapping vertex entries add, which makes the result
  independent of list order.
- **Linked meshes.** The set belongs to the canonical concrete mesh, like a
  deformation track: a `linked_mesh` applies its source set once per drawn
  drawable and stores none of its own, so a link can never double a correction,
  and detaching copies the set into the new independent mesh.
The document crate exposes `set_mesh_corrective_shape` and
`remove_mesh_corrective_shape` typed commands for these entries; see the
[document guide](crates/document/README.md#pose-corrective-shapes).

- `id` must follow the identifier grammar and be unique within the mesh;
  `driver` must exist; both degree bounds must be finite, inside
  `-180..=180` and different, so the arc always has a non-zero span;
  `offsets` follows the keyed-deformation rules exactly (strictly increasing,
  unique, in-range vertex indices and finite offsets). Validation reports
  `UnknownReference` for a missing driver, `InvalidValue` for a bad arc or an
  out-of-range vertex and `InvalidKeys` for unordered or repeated indices.

### Clip notes

`AnimDocument::clip_notes: Vec<ClipNote>` is an optional, version-neutral list
of free-form authoring commentary. Each `ClipNote { clip: ClipId, time_s, text
}` names one clip by its stable id, carries a time inside that clip and stores
1..=2000 bytes of text with no leading, trailing or control whitespace. Notes
are commentary only: sampling, playback and the editor's pose evaluation never
read them, and they change no key, event or rig field. Because the anchor is
the clip id, renaming a clip keeps its notes and notes for different clips
stay isolated.

The list is omitted while empty and preserved in authored order, so a document
without notes serializes exactly as before and legacy projects parse
unchanged. Validation rejects a clip id that does not resolve, a time outside
that clip's `0..=duration_s`, empty or overlong text and control characters.
The editor reads and writes notes through `replace_document` and keeps every
other clip's entries untouched; no typed document command is required. The
MCP surface reads them only through one bounded
`animator_inspect { mode: "clip_notes" }` page per clip, as described in
[the MCP guide](mcp/README.md#bounded-clip-pages-and-the-authorized-layer-scope).

## Validation guarantees

`validate_document` is total and checks:

- version, finite/positive unit scale and all finite numeric values;
- identifier grammar and uniqueness in each namespace;
- skeleton non-empty, known parents, no self-parent, no cycle, exactly one root;
- every node, layer, mask, slot, skin, attachment, constraint, clip, pose,
  track and event reference, including `clip.influence_tracks.constraint`,
  `clip.color_tracks.slot`, `clip.path_tracks.constraint` and
  `clip.mesh_deform_tracks.attachment`;
- attachment geometry invariants (including mesh vertex/UV/triangle
  consistency), default-skin `slot.default_attachment`, constraint ranges, key
  time ordering/range and Bezier control-x bounds;
- the v2 extension rules above: version gating (`VersionRestricted`), the
  two-bone parent chain, distinct node/target sets, rotation-limit spans, spring
  history capacity and sample ordering, foot-lock window ordering and clip
  range, copy coefficients in `0..=1`, influence key ranges and one track per
  constraint per clip;
- the sparse mesh deformation rules above: a v2 mesh attachment, one track per
  attachment, a geometry binding exactly matching the attachment's ordered
  vertices and triangles, non-empty strictly increasing keys inside the clip
  range, strictly increasing unique in-range vertex indices and finite offsets;
- the sparse path deformation rules above: a non-empty strictly increasing key
  list inside the clip range, a topology binding exactly matching the addressed
  path's ordered points and `closed` flag, and strictly increasing unique
  in-range point indices with finite document-space offsets;
- the pose corrective rules above: existing driver nodes, finite in-turn degree
  bounds that differ, unique valid shape ids and the same sparse offset rules;
- the v3 parameter-driver rules above: version gating, existing driver and
  target nodes, finite bounds with a non-empty driver range, no parameter driving
  itself, exactly one writer per driven parameter, and an acyclic dependency
  graph reported with the parameter chain that closes it.

Errors are `ValidationError` enum variants, not string parsing.

## Sampling contract

Sampling is a pure function of validated `(document, clip_id, active_skin,
pose_id?, time_s)` and must not mutate the document.

1. **Time normalization.** Reject non-finite `time_s`. A non-looping clip clamps
   to `[0, duration_s]`; a looping clip wraps with `time_s.rem_euclid(duration_s)`
   into `[0, duration_s)`.
2. **Base local pose.** Start from each node's `local`. An applied named pose
   replaces the local transform of every listed node and keeps `local` for
   unlisted nodes. A clip starts from that base and overlays clip tracks.
3. **Track overlay.** For a channel with keys:
   - before the first key use the first value; after the last key use the last
     value (for non-looping clips at `time_s == duration_s` also the last value);
   - between keys `i` and `i+1`, let `dt = t[i+1] - t[i]` and
     `u = (t - t[i]) / dt` in `[0, 1)`;
   - `stepped` holds `value[i]`; `linear` interpolates by `u`; `cubic_bezier`
     solves `x(s) = u` for `s` in `[0, 1]` by monotone bisection (deterministic
     tolerance `1e-12` on `s`) using control points `(0,0), control1, control2,
     (1,1)`, then interpolates by `y(s)`;
   - scalar/vector values interpolate componentwise with the same eased
     parameter. Rotation interpolates raw radians with no shortest-arc wrap;
     authors unwrap rotations explicitly;
   - a clip `mask` (`None` = all) restricts which nodes' transform tracks and
     which slots' attachment/draw-order tracks apply; `invert` flips membership.
4. **Forward kinematics.** `world(root) = local(root)`; for a child,
   `world(child) = world(parent) * local(child)` with the local `T * R * Sh * S`
   convention when the node inherits both parent rotation and scale (the
   default). With `inherit_rotation: false` or `inherit_scale: false` the
   parent's linear part is decomposed into rotation and signed scale, the
   disabled component is replaced by identity, and `world(child) =
   T(parent.translation) *
   R(inherited rotation) * S(inherited scale) * local(child)`. Matrix
   multiplication order and row/column layout must be fixed and documented by
   the runtime and identical across Rust and WASM/JS. That filtered parent frame
   is shared: constraint solvers, rest/bind resolution and automatic mesh
   weighting all convert into it instead of assuming full inheritance.
5. **Parameter drivers.** Before the ordered stack, apply every
   `parameter_driver` entry in dependency order — not array order — so each
   entry reads the final value of its driver parameter and a multi-hop chain
   resolves in one pass. The driver value is the current sampled local channel
   after step 3 and after earlier drivers; the mapped value is blended by the
   entry's effective influence, so a keyed influence track and the composite
   `mix` weighting apply exactly as for every other entry. Validation
   guarantees the single writer per parameter and the acyclic graph, so the
   result is the same fixed point whatever order the entries are stored in.
6. **Constraints.** After clip/pose locals, evaluate constraints in document
   array order using current world transforms. Skip disabled constraints and
   `blend == 0`. `ik` solves the root-to-tip chain toward the world position of
   `target` within `tolerance` using at most `iterations` iterations, optionally
   biased by `pole`, then blends solved locals with pre-constraint locals by
   `blend`. `transform` copies selected world-space components from `target` to
   `node`, applies `offset` locally, and blends by `blend`. Solver iteration
   details must be deterministic and platform-independent.
   When the sampled clip carries an influence track for a constraint, its
   interpolated value replaces `blend` for that constraint at that time.
   A v2 modifier kind (`look_at`, `rotation_limit`, `spring_bone`, `foot_lock`,
   `two_bone_ik`, `copy_transform`, `bone_path`) that is enabled with non-zero
   influence but
   has no solver in the running implementation is a hard sampling error
   (`SampleError::UnsupportedConstraint`), never a silently skipped or
   half-applied modifier.
7. **Attachment resolution and slots.** Effective attachment is the last
   attachment key with `time_s <= t` (wrapped time; no key uses
   `slot.default_attachment`); `None` hides the slot. Resolve the attachment ID
   in the active skin for that slot. Each skin owns its own attachment IDs, so
   when the selected ID belongs to another skin, resolve the attachment with
   the same non-empty `name` in the active skin; if neither an ID nor a name
   matches, hide the slot (not an error).
   Attachment matrix is `bone_world * T(pivot.offset) * R(pivot.rotation_rad)`;
   primitive geometry is drawn in that space. `image` pivot and size are in rig
   units per `units`.
8. **Draw order.** Effective layer is the slot's layer; `visible == false`
   skips its slots; a layer mask restricts drawn slots by slot membership with
   `invert`. Effective `draw_order` is the last draw-order key with
   `time_s <= t`, else `slot.draw_order`. Sort visible drawables ascending by
   `(layer array index, effective draw_order, slot array index)`.
9. **Events.** Sampling a pose at a time returns no events. Playback advance
   from `t0` to `t1` (`0 <= t0 < t1`, forward, within one clip period or with
   wrap reporting) emits each event in `(t0, t1]` sorted by
   `(time_s, event array index)`. A looping wrap splits into `(t0, duration_s]`
   then `[0, t1]` and emits wrapped 0-time events once. Playback start explicitly
   emits keys exactly at `0` once. Events are not masked by clip/layer masks.
   Attachment and draw-order changes are stepped at key times using the same
   `<= t` selection.
10. **Output.** A sampled result exposes per-node local and world transforms,
   per-slot resolved `{ attachment_id: Option<AttachmentId>, layer, draw_order,
   pivot, kind, clip_mask: Option<ClipMaskId> }`, the same optional `clip_mask`
   on every drawable, resolved `slot_clips` (mask outline already transformed
   into document space by the mask bone's sampled world matrix), and normalized
   sample time, serializable for WASM/MCP. `slot_clips` is omitted when empty,
   so samples of older documents serialize exactly as before. Preview and video
   export must apply each drawable's `clip_mask` outline as a clip path; the
   exporter observes the same sampled drawables as the preview, so both need the
   same renderer-side clip application and no separate sampling path. The
   [native rendering contract](../docs/native-render-contract.md) fixes the
   engine-neutral draw list, colour, clipping and camera conventions a native
   host adapter consumes, and the budgets it must meet.

## Atomic command/revision contract

All mutating consumers share one state machine; WASM, MCP and the editor must
not implement a second mutation path.

### State invariants

- A store holds `{ document: AnimDocument, revision: u64 }`. Revision starts at
  `0` when a validated document is loaded; every accepted mutation increments it
  by exactly `1`.
- A command carries `base_revision` and is accepted only when
  `base_revision == revision`.
- Acceptance is atomic: clone/apply to a staged document, run
  `validate_document`, and only on success swap the document and publish the
  next revision. On any error (stale revision, unknown ID, invalid argument,
  schema/validation failure), document and revision are unchanged.
- Commands execute one at a time in FIFO order per store; readers see revision
  `n` or `n+1`, never a partial edit. Notifications/subscriptions fire after
  commit and carry the new revision.
- Reads (`snapshot`, `sample`) never mutate state. A snapshot includes its
  revision and validated document; callers must not mix a snapshot with a
  different revision's command result.

### Wire envelopes (JSON; RON is equivalent for Rust)

Request:

```json
{
  "base_revision": 7,
  "command": {
    "type": "set_keyframe",
    "clip": "idle",
    "node": "arm",
    "channel": "rotation",
    "time_s": 0.4,
    "value": 0.25,
    "interpolation": { "mode": "linear" }
  }
}
```

Success response:

```json
{ "ok": true, "revision": 8 }
```

Failure response:

```json
{
  "ok": false,
  "revision": 8,
  "error": {
    "code": "stale_revision",
    "message": "base_revision 7 does not match current revision 8",
    "expected": 7,
    "actual": 8
  }
}
```

On failure `revision` is the unchanged authoritative store revision; for
`stale_revision`, `expected` echoes the request's `base_revision` and `actual`
reports the store's current revision, matching the tested wire format.

Stable error codes: `stale_revision`, `invalid_argument`, `unknown_id`,
`invalid_document` (include validation error variant/message), `parse_error`,
`unsupported_schema_version`, `not_loaded`. A v2-only member inside a v1
document is reported as `invalid_document` with variant `VersionRestricted`;
the `invalid_document` path is used because the document version itself is
known, only the member is not.

### Rust document store interface

```text
DocumentStore::new(document: AnimDocument) -> Result<Self, ValidationError>
store.revision() -> u64
store.document() -> &AnimDocument
store.snapshot() -> { revision: u64, document: AnimDocument }
store.apply(base_revision: u64, command: Command) -> Result<u64, CommandError>
store.subscribe(listener) -> Subscription
```

`Command` is a serde-tagged enum (`type` field) with `replace_document`,
`set_keyframe`, `move_keyframe`, `remove_keyframe`, `set_object_annotation`,
`remove_object_annotation`, `set_symmetric_pair`, `remove_symmetric_pair` and
`batch`. Whole-document
edits go through `replace_document` until typed commands exist. Every command
is validated by the same schema `validate_document`; no caller may bypass it.
Command definitions belong below this schema crate or in a later schema version
if they become part of the wire contract.

### WASM, MCP and editor boundaries

- **WASM:** JSON boundary over the same store and envelopes. Load RON/JSON via
  schema parse+validate; `snapshot_json()` returns
  `{ "ok": true, "revision": n, "document": ... }`; apply commands through
  `apply_command_json(request) -> response_json` with the exact envelopes above;
  expose sampling results as JSON. Never mutate the document directly from JS,
  reject stale revisions, and do not add a second validation path.
- **MCP:** thin tools over the same operations (for example `animator_open`,
  `animator_snapshot`, `animator_apply`, `animator_sample`) using the canonical
  envelopes. Return `{ ok: false, error }` on failures rather than panicking or
  partially writing; keep no hidden global state between documents.
- **Editor:** consume the JSON fixture and schema v1 types; tag local UI state
  with the store `revision`; send every edit as `{ base_revision, command }`.
  On `stale_revision`, discard optimistic local edits (or prompt before retrying
  with a fresh snapshot); never force-overwrite. Show validation errors by
  code/variant, preserve stable IDs, and treat RON and JSON as interchangeable
  imports. The editor owns presentation only; validity, revisioning and sampling
  stay in Rust/WASM.

## Checks

Run these from the project root. The standalone workspace has its own tracked
lockfile.

```sh
cargo test --manifest-path animator/Cargo.toml --locked
```

`cargo test --manifest-path animator/Cargo.toml` verifies:

- RON fixture parse/validate/roundtrip and JSON roundtrip;
- JSON fixture parse and equality with the RON fixture;
- interpolation/discrete-track coverage of the fixture;
- invalid hierarchy rejection: unknown parent, self-parent, cycle, multiple
  roots, duplicate node ID, parser-level invalid hierarchy and unsupported
  schema version;
- key/event range and Bezier control validation;
- document store revisioning, exact JSON envelopes, stale-revision rejection,
  atomic batch rollback, bounded monotonic undo/redo, redo clearing, change
  notifications, Orbit keyframe editing and RON roundtrip;
- CLI subprocess coverage for Orbit, the IK fixture, conversion roundtrips,
  output overwrite safety, failed atomic batches with unchanged input and
  invalid document diagnostics.

Editor browser checks are separate. They need the built WASM package plus a
Playwright/Chromium install, and external `NODE_PATH` and `CHROMIUM_PATH` are
supported. The exact `node tests/*.mjs <capture-dir>` commands and their
coverage are listed in the [editor README](editor/README.md).

Optional: builds can be serialised and bounded with the guard, which caps each
run and serialises concurrent Cargo builds through one slot directory.

```sh
scripts/with-build-slot.sh --slots "$PWD/runs/build-slots" \
  --target-dir "$PWD/runs/animator/target" -- \
  cargo test --manifest-path animator/Cargo.toml --locked
```
