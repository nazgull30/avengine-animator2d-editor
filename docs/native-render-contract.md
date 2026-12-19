# Native rendering contract

Status: **contract defined, draw-list crate and host adapters committed.** The
draw list is fixed here and isolated host consumers render it on real devices.
This document maps one
sampled animator frame to a generic GPU draw list and then to the conventions the
two Rust hosts use, the Avengine project checkout and the VFX player checkout. It
is documentation and read-only investigation: no document field, SDK or external
repository changed. Its draw-list half now exists as the optional
[`avengine-animator-render`](../animator/crates/render/README.md) crate, which
adds no host dependency and creates no device or pipeline. The animator stays
independent of a particular engine; the host owns the device, the backend, the
target and the window. Device, backend and platform receipts are consolidated in
[`docs/native-platform-support.md`](native-platform-support.md).

Current state: this contract was written against `d0d19c4`, when the editor still
drew through PixiJS. Since `3df7f2d` the browser stage is the Rust renderer's own
wasm host, WebGPU first and its WebGL2 generation second (see
[`animator/editor/src/renderer/README.md`](../animator/editor/src/renderer/README.md)),
so a sentence below that names the PixiJS preview records the state at the
verified revision rather than the editor as it ships now.

## Verified versions

All three trees were read on 2026-12-18 (Asia/Krasnoyarsk) from the three
checkouts, without network access.

| Component | Source | Revision | GPU stack |
| --- | --- | --- | --- |
| Animator | this repository | `d0d19c4`, equal to `main` | renderer: none, browser PixiJS 8.13 and `wasm-bindgen` 0.2.130; isolated host consumers add `wgpu =30.0.1` |
| Rust for the animator | [`rust-toolchain.toml`](../rust-toolchain.toml) | channel `1.99.1`, `wasm32-unknown-unknown` | edition 2024 |
| Avengine | the Avengine project checkout | `1f3a555` on `main` | `wgpu =30.0.1`, `default-features = false`, features `std,dx12,vulkan,metal,gles,wgsl`; `winit =0.30.13`; `glam =0.33.12` |
| VFX player | the VFX project checkout | `429468d` | `wgpu =30.0.1`, `rust-version = 1.99`, edition 2024 |

`wgpu 30.0.1` is the same pin in both hosts, so one adapter source can serve
them. The VFX measured numbers quoted below come from the VFX `docs/RENDERING.md`
at commit `4eeae8c`, not from the verified revision, so they describe a revision
rather than a date.

## What one frame owns

| Artefact | Owner | Contract |
| --- | --- | --- |
| Document, revision, undo history | Animator | One immutable revision; a host must not mix revisions in one frame |
| Pose sampling, skinning, clip and layer resolution | Animator runtime | Deterministic for `(document revision, time_s)` |
| Draw list (drawables, meshes, clip outlines) | Animator | Derived, engine-neutral, back-to-front, no GPU types |
| Device, queue, backend, surface, target, present mode | **Host** | Backend selection never lives in the animator |
| Pipelines, WGSL, instancing, texture upload, blend state | Host adapter | A host may reuse its own renderer, as the VFX host does |
| Texture bytes and decoding | **Host** | The document stores relative PNG/WebP references only |

The animator's public crates therefore stay `wgpu`-free. An adapter consumes the
sample envelopes that `animator/crates/wasm` and the runtime already emit.

### Sampled drawing data

`Sample::drawables` is already sorted ascending by `(layer array index,
effective draw_order, slot array index)` and the renderer must not re-sort it.
Each drawable carries:

| Field | Meaning |
| --- | --- |
| `slot`, `layer`, `draw_order` | Identity and ordering, resolved for this frame |
| `attachment_id`, `kind` | `rect`, `circle`, `polygon`, `image` or `mesh` payload |
| `attachment_world` | `bone_world * T(pivot.offset) * R(pivot.rotation_rad)`, document space |
| `tint` | Evaluated straight RGBA multiplier, omitted when white |
| `blend_mode` | `normal` (default), `additive`, `multiply` or `screen` |
| `clip_mask` | Optional `SlotRangeMask` id this drawable must be clipped by |

`Sample::meshes` (via `mesh_drawables`) adds one pre-skinned mesh per visible
mesh slot: `positions` are document-space, Y-up, already skinned, so the adapter
places them under an identity transform and never re-applies
`attachment_world`; `uvs` are region-relative `0..=1` with the region's top-left
at `(0,0)` and Y down; `indices` are counter-clockwise triples; `source_attachment`
addresses shared geometry of a linked mesh. An adapter draws them as indexed
triangle lists from one shared vertex buffer of `position_px` and `uv` pairs plus
one `Uint32` index buffer, never welded by position, so a seam vertex stays two
vertices with two UVs. A linked mesh draws the source geometry and weights with
its own asset, region and pivot; a corrective or keyed deformation is already
folded into `positions`.

`Sample::slot_clips` holds each active mask as `{ id, bone, range, invert,
polygon }` with the polygon already transformed into document space by the mask
bone's sampled world matrix. One slot is clipped by at most one mask.

### Space and units

- Animator document space is rig units, right-handed, `+X` right and `+Y` up.
  `units.pixels_per_unit` is the presentation conversion.
- The VFX host works in pixels, origin top-left, `+X` right, `+Y` down, and its
  `vfx-runtime` camera is a fixed-bounds orthographic *contain* fit
  (`scale_px`, `offset_px`).
- Avengine's world is metres with `+Z` up under the frozen
  `orthographic-iso35-v1` projection contract (`projection.rs`: elevation
  35.264389°, azimuth −45°, half-view height 5.75 m, DirectX 0..1 depth, image
  `+U` right and `+V` down).

The adapter performs the single Y flip at presentation, never in the sample:

```text
pixel = (p_rig * pixels_per_unit) * scale + (offset_x, offset_y)
pixel.y = frame_height - pixel.y        # one flip, once, at the end
```

The optional `avengine-animator-render` crate also carries the CPU
[`Camera`](../animator/crates/render/README.md#camera) that fixes these
conventions: world origin in rig units with `+X` right and `+Y` up, viewport
physical framebuffer pixels with `+X` right and `+Y` down, a normalized pivot,
`zoom` in logical pixels per rig unit, a `pixel_ratio`, and independent
per-axis mirroring. It applies the same single flip, exposes `project`,
`unproject`, `framed`, `zoom_about` and `panned`, resolves attachment axes
before projection, and carries independent per-axis mirroring through
`presentation()`, so a mirrored frame stays a positive quad list.
`Frame::from_document_with_camera` and `Frame::from_sample_with_camera` build
the pixel draw list directly from a camera. No device, adapter or backend is
involved.

## Draw list contract

A host receives, per frame, an ordered list of items and an ordered list of clip
regions:

| Item | Payload |
| --- | --- |
| `quad` | Centre, size in pixels, UV rect, straight RGBA colour, layer key, blend, texture id, optional clip id |
| `mesh` | Skinned positions in pixels, UVs, triangle indices, layer key, blend, texture id, optional clip id |
| `shape` | Rect, circle or polygon triangulated by the animator, same fields as `mesh` |

`quad` is the `QuadInstance` shape exactly: 16 `f32`, 64 bytes, no padding,
`center_px`, `size_px`, `uv_rect`, straight-alpha light `color` and straight-alpha
dark `dark`. A slot without a two-color dark end carries the light end twice, so
a host that ignores the dark field keeps the single-tint result. A shape or mesh that a
host only supports as quads is either rejected by the adapter or converted by it
before upload; the animator never assumes instancing.

Rules an adapter must keep:

1. **Order is input.** Batches may merge only *adjacent* items sharing
   `(texture, blend, clip)`. No sorting, no z-buffer, no depth attachment.
2. **Immutability.** A sampled frame is read-only. Repeated frames of one time
   value and revision produce identical bytes.
3. **Texture identity.** Bind one texture per draw. Region sub-rects are already
   folded into UVs, so a host binds the whole asset once per stable asset id.
4. **Features.** Request `wgpu::Features::empty()` and
   `wgpu::Limits::downlevel_webgl2_defaults().using_resolution(adapter)`; the
   VFX host uses the GLES 3.1 set instead and a regression test enforces the
   empty feature set. `check_adapter` reports an adapter below the animator
   baseline before a device is created.
5. **No optional hardware.** Vertex and fragment stages only; no compute, no
   storage buffers or textures, no binding arrays, no indirect draws, no MSAA,
   no depth/stencil, one mip level, no anisotropic filtering.
6. **Winding.** The presentation's single Y flip reverses the triangle winding
   in presentation pixels, and a pixel-to-clip vertex stage flips it back, so a
   document counter-clockwise triangle is front-facing to `FrontFace::Ccw`.
   Back-face culling with `Ccw` therefore keeps animator meshes; a host that
   names `Cw` culls every one of them. Draws are triangle lists, never strips.
7. **Present mode and backend belong to the host.** Avengine does this already:
   `avengine-render/src/backends.rs` picks `METAL` on Apple,
   `VULKAN | DX12` on Windows and `VULKAN | GL` elsewhere, overridable by
   `AVENGINE_WGPU_BACKEND` or a `--metal`/`--vulkan`/`--dx12`/`--gles` flag, then
   falls back to `PresentMode::Fifo` when `Mailbox` is unavailable.

## Colour

The document's blend formulas are stated on straight (non-premultiplied),
`0..=1` RGBA and clamp per channel after compositing; a renderer premultiplies
before blending. `normal`, `additive`, `multiply` and `screen` are specified in
`animator/crates/schema/src/document.rs`.

The VFX host fixes the convention to reproduce: straight alpha in, fixed-function
blend state (never the shader), normal = `src_alpha, 1-src_alpha` colour with
`one, 1-src_alpha` alpha, additive = `src_alpha, one` colour with `zero, one`
alpha so added light never creates coverage, and the `Rgba8Unorm` target stores
*associated* colour that the host composes onto its own backdrop.

Consequences for an adapter:

- Blend in the encoded (non-linear) channel space the editor and VFX host use.
  The animator's `0..=1` formulas and the Pixi preview are defined there.
- `multiply` and `screen` have **no** reference-host blend state. The VFX
  pipeline implements `normal` and `additive` only. An adapter must declare which
  of the four modes it implements and reject a frame that needs another, rather
  than silently drawing it as `normal`.
- Avengine's own surface path prefers an sRGB format
  (`caps.formats.iter().find(|f| f.is_srgb())`) and its material maps declare
  `Rgba8Srgb` for base colour, so an Avengine-hosted 2D pass that relies on the
  swapchain's sRGB conversion would blend in linear space and change edge values.
  Blending there must happen in encoded space on a non-sRGB target, or the
  difference has to be measured and accepted explicitly. This is unverified on
  Avengine and stays an open item.

## Clipping

Neither host offers per-draw clipping:

| Host | Clipping support |
| --- | --- |
| Animator preview | Pixi mask per drawable (`clip_mask`, `slot_clips`) |
| VFX host | none: `vfx-render::Scene` carries ordered quads and a background; no scissor, stencil or mask |
| Avengine | one full-target `set_scissor_rect` for the UI pass only, no per-object scissor or stencil |

So clipping is mapped to **geometry**, which both hosts already accept:

1. The animator ships each `SlotRangeMask` outline as a document-space polygon
   plus `invert`.
2. The adapter clips each source triangle or quad against that polygon on the
   CPU, emitting a triangle list. Output stays deterministic and independent of
   winding (the VFX pipeline disables culling).
3. `invert` is the complement of the polygon within the item's own bounds, so a
   clamped source rectangle plus the polygon is enough; no target-sized mask
   texture and no second sampler binding is required.
4. A host that later gains a stencil or scissor capability may use it, as long as
   the result matches the CPU clip within the parity tolerance.

### How the renderer applies it

`avengine-animator-render` implements this mapping in its `clip` module, so a
host does not re-derive it:

- A slot is clipped exactly when its slot position falls inside the mask's
  inclusive `range.first..=range.last` run. A resolved mask that covers no
  visible drawable changes nothing, and the schema's non-overlap rule means a
  slot is never subject to two masks, so draw order never decides which clip
  wins. Masks are not animated yet: a mask is active or absent for the frame.
- `ClipRegion::convex_pieces()` triangulates the transformed, presentation-pixel
  outline once; `ClipRegion::clip()` intersects a quad or triangle mesh against
  those pieces with Sutherland–Hodgman, interpolating the region-relative UV
  from both source ends so a clipped sprite keeps sampling the texel it covered.
- `invert` subtracts the outline from each source triangle into disjoint convex
  pieces, which is the complement inside the item's own bounds.
- A clipped quad is emitted as a triangle list, because a mask can make a
  rectangle non-rectangular. An unclipped quad stays the 64-byte instance.
- An item the mask covers completely draws no geometry and keeps its place in
  the list. A mask the frame does not carry, an outline that is not a simple
  polygon, inconsistent topology or more than 4 096 convex pieces is reported as
  an error, never drawn unclipped.

Requirements this path imposes on a host:

- **No stencil or intermediate target.** The outline never becomes a mask
  texture, a stencil attachment or a second sampler binding, so a target stays
  one colour attachment with no depth or stencil format, one pass, one mip and
  no MSAA. `TargetFormat::new` still rejects depth/stencil and sRGB formats.
- **Host state stays host state.** The adapter applies clipping while planning
  CPU geometry; it never sets a scissor, begins a pass, clears, stores or
  submits. A host that adds a stencil or scissor path of its own owns that
  state and must restore it.
- **Parity.** A stencil or scissor host must reproduce this CPU result within
  the parity tolerance and keep item order, premultiplied blend state, the
  region clamp and per-item tints unchanged.
- **Budget.** Clipping is CPU work per clipped item: the outline is triangulated
  once per item unless the host caches `convex_pieces()`, and the piece cap
  bounds the emitted triangles. Mobile hosts should cache the pieces per mask
  per frame.

For irregular regions the runtime already provides the pieces: `alpha_contours`
traces deterministic rectilinear rings from coverage
(`MAX_ALPHA_MASK_DIMENSION` 8192, `MAX_ALPHA_MASK_PIXELS` 16 777 216) and
`alpha_triangulation` turns a contour set into a mesh, rejecting the whole set on
any defect and bounded at 4 096 input vertices, 65 536 mesh vertices and 131 072
triangles. Clipping is therefore a rendering concern only, exactly as the schema
states: clipped drawables stay resolved and drawn, and only the covered area
changes.

## Textures

- `textures` maps `AssetId` to a canonical relative `.png`/`.webp` path resolved
  against the document directory. Absolute paths, backslashes, `..`, query and
  percent escapes are rejected, and the map is declarative: the schema never
  opens or decodes an image.
- Decoding stays with the host. The reference native preview and WASM adapter accept
  static WebP through `avengine-animator-image` (lossy VP8, lossless VP8L and
  extended VP8X with straight alpha) under the shared 8192 px per side,
  16,777,216 pixel and 32 MiB input limits; animated WebP is rejected. The WASM
  adapter and standalone asset pixel paths surface the decoder's stable error
  code, while MCP atlas pixel operations answer `image_unreadable` and the native
  preview sidecar answers `unsafe_asset` with that code in the message; hosts
  never upload an empty or partial bitmap. The renderer separately accepts
  uploaded textures at most `MAX_TEXTURE_DIMENSION` 2048 px per side (see Size
  limits below), even when the decoder accepts a larger source; re-encode or
  resize before retrying.
- Ownership: the document names bytes, the host resolves them. An adapter must
  not read outside the project root and must not fetch over a network.
- Upload contract: `Rgba8Unorm`, one mip level, linear min/mag filtering,
  clamp-to-edge addressing, uploaded once per stable asset id, released when the
  project closes. An edited image replaces that id instead of adding a second
  generation, an id the current project no longer names is evicted, and a host
  that recreates its device re-uploads everything because a texture handle does
  not survive its device. `image` and `mesh` attachments carry `region` as
  `[x, y, width, height]` source pixels; UVs already exclude the region offset.
  The render crate's `texture_atlas` module implements this contract on
  host-supplied RGBA8 bytes: `TextureAtlas` validates and samples with
  clamp-to-edge filtering, `region_uv_rect` maps a region onto the shared base
  image, and `GpuAtlas` (feature `wgpu`) uploads `Rgba8Unorm` once per asset id.
  `RenderResources` (feature `wgpu`) owns that lifecycle: `load` evicts ids the
  project omits, `replace` swaps an edited id, `rebind` releases every texture
  after device recreation, and nothing is cached per target or per frame.
  Upload format stays non-sRGB even for encoded sRGB bytes, which is separate
  from the target format, still rejected as sRGB. Bilinear filtering at an
  interior region edge would blend a neighbouring atlas texel, so the crate
  publishes a reference sprite shader (`SPRITE_WGSL`, always available), a
  reference indexed-mesh shader (`MESH_WGSL` with `MESH_VERTEX_ATTRIBUTES`) and
  a per-draw `SpriteUniforms` region uniform the two passes share: both fragment
  stages map the interpolated region-relative UV into the atlas and clamp it to
  the region's outer texel centres. The interior UVs are untouched and a one-texel region
  collapses to that texel's centre. A host that writes its own shader must keep
  the clamp or upload gutters.
- Size limits: the Avengine resolver caps a resource dimension at
  `MAX_RESOURCE_DIMENSION` (2048) and the renderer refuses a document target
  larger than `device.limits().max_texture_dimension_2d`; the animator caps an
  alpha mask at 8192 px. An adapter checks the smallest of these before upload
  instead of failing inside a pass.

## Backend matrix

| Target | Backend | Status in the two hosts | Evidence |
| --- | --- | --- | --- |
| Android, primary | Vulkan 1.1 | `avengine-render` compiles `vulkan` and defaults to `VULKAN \| GL` on Linux/Android; the animator bridge publishes 1.1 as the preferred floor | no Vulkan API version is requested at device creation or recorded in the host docs; no 2D pass exists |
| Android, allowed | Vulkan 1.0 driver | the animator baseline checks the Vulkan 1.0 required-limit table and the extensions `wgpu-hal 30.0.2` requests for a 1.0 instance and device | static only; no Vulkan 1.0 device ran a pass |
| Android, fallback | GLES 3.0 | `wgpu-hal 30.0.2` accepts an ES 3.0 context and the animator requests `downlevel_webgl2_defaults()` limits | static only; no GLES 3.0 device ran a pass |
| Android, ARMv7 | GLES | the committed `consumers/native-render-android` host builds for `armv7-linux-androideabi`, forces one backend per run and verifies its readback; both external hosts still ship `arm64-v8a` and `x86_64` only | measured on a Galaxy A10, Android 10, API 29 |
| Android, device receipt | GLES; Vulkan unavailable | Galaxy A10 (`SM-A105FN`, Exynos 7884B, Mali-G71) through the committed Android host: GLES 3.2 verified, Vulkan refused by the platform loader with zero physical devices | functional receipt only: it makes no FPS, thermal or battery claim |
| Windows | Vulkan **and** DX12 | `platform_default()` = `VULKAN \| DX12`, both compiled in; `--dx12` is a supported flag | policy requires native evidence per candidate; not measured here |
| macOS | Metal | `platform_default()` = `METAL`; VFX capture measured on Apple M1 with backend `Metal` | desktop only |
| Browser | WebGPU (Dawn) | VFX harness measured: `BrowserWebGpu`, `Bgra8Unorm` canvas surface, `Rgba8Unorm` offscreen, features empty | Chromium only, via `--enable-unsafe-webgpu` |
| Browser, fallback | WebGL 2 (wasm host) | at `d0d19c4` the editor's video stage opened Pixi with `preference: "webgl"`; since `3df7f2d` the browser stage is the Rust WebGL2 generation of the same crate | the shipped browser path today, and what `reference/browser-parity` compares |

Galaxy A10 (Mali-G71 MP2, 32-bit ARMv7, Vulkan 1.1-capable on paper) is the only
attached physical device and produced the GLES receipt above. Its Vulkan path is
unavailable rather than untried: the platform service and a direct vendor
`dlopen` enumerate the Mali-G71, but `libvulkan.so` returns zero physical
devices, so a `wgpu` Vulkan request exits `2` instead of falling back. Windows,
Linux, arm64 Android and WebGPU hosts produced no pixel receipt; a backend that
only compiles is not evidence that it ran.

Conservative fallback: one capability envelope covers every row above — features
empty, `downlevel_webgl2_defaults()` limits widened only by the adapter
resolution, vertex plus fragment stages, one texture and one sampler per draw,
two bind groups, no storage, no compute, no indirect or multiview draws,
triangle lists only, one mip, no MSAA, no depth. `check_adapter` reports an
adapter that misses the envelope; `tests/shader_baseline.rs`,
`tests/backend_baseline.rs` and `tests/adapter_baseline.rs` check the shaders
statically, the two specification floors statically, and the host adapter
before device creation. A frame that fits this envelope is intended to run on
every listed backend; anything richer needs a declared capability and a
fallback.

## Performance budgets

Measured numbers come from the committed benchmark at
[`animator/bench/README.md`](../animator/bench/README.md) (2026-12-17, Apple M1,
8 GiB, shared host at 1-minute load 5.7–7.3) and from one re-run in this
repository on 2026-12-18 (load 3.6). Nothing else here was measured.

### Measured

| Measurement | Value | Source |
| --- | --- | --- |
| In-process frame sample, 1 152 rest vertices | 2.36 ms median, 2.42 ms p95, 3.56 ms max | this repository, `run.mjs --scenario sample` |
| Same sample through the MCP JSON envelope | 7.99 ms median, 13.35 ms p95 | this repository |
| Equivalent single-thread sampling rate | 423.7 frames/s at the median | this repository |
| In-process frame sample, recorded run | 2.49 ms median, 3.24 ms p95 | bench README |
| Mesh sweep, 96 vertices | 0.41 ms sample, renderer main 3.8–4.3 ms, GPU process 0.7 ms | bench README |
| Mesh sweep, 1 152 vertices | 2.4–2.7 ms sample, renderer main 5.4–5.7 ms | bench README |
| Mesh sweep, 9 216 vertices | 17.6–18.0 ms sample, renderer main 12.9–13.5 ms | bench README |
| Mesh sweep, 36 864 vertices | 73.6–75.4 ms sample, paced interval 105–110 ms | bench README |
| Browser playback cadence, hardware | 16.7 ms median, 16.8 ms p95, 0 of 897 long frames | bench README |
| Browser playback cadence, SwiftShader | 16.7 ms median, 3.6 % frames over 25 ms | bench README |
| VFX reference scene, 512×384 | 4 draw calls, 10 instances, byte-identical native and Chromium frames | VFX `RENDERING.md` |
| Reference fixtures as sampled text metrics | 22 samples over `chain`, `gate`, `marionette`, `mesh` and `orbit`: 140 drawables, 5 mesh entries | `node --test reference/projects.test.mjs` |

Two limits belong to those numbers: frame pacing is vsync-limited, so any cost
below about 14 ms is invisible in it; and no hardware GPU execution time exists
anywhere in either host — the benchmark reports GPU-process task time and says so.

### Native Metal frame costs

A separate host-owned benchmark, `native-frame-bench` in
[`consumers/native-frame-parity`](../consumers/native-frame-parity/README.md),
measures the production draw list through Metal without a browser or window. It
runs on 2026-12-18 on macOS 15.1, Apple M1 (8 cores, 8 GiB), Rust 1.99.1,
`wgpu 30.0.1`, release profile, shared host at 1-minute load 2.2, `512x512`
`Rgba8Unorm`, 10 warmup and 40 measured frames per case. Columns are host
wall-clock milliseconds unless marked GPU, warm wall is the whole frame including
sample, and the cold column is the first frame after device, pipelines and
textures exist.

| Workload | Draws | Sample+plan | Prepare | Record | Submit | Readback | GPU pass | Cold wall | Warm wall median/p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| raptor `walk`, 38 textures | 36 | 1.463 | 0.056 | 0.338 | 0.012 | 1.064 | 0.075 | 5.160 | 2.938 / 3.025 |
| raptor `roar`, 38 textures | 35 | 2.674 | 0.053 | 0.317 | 0.012 | 0.993 | 0.083 | 6.719 | 4.084 / 4.332 |
| fabric `breeze` | 2 | 0.012 | 0.080 | 0.035 | 0.010 | 0.787 | 0.032 | 1.566 | 0.927 / 0.974 |
| marionette masked `wave` | 2 | 0.068 | 0.053 | 0.037 | 0.009 | 0.761 | 0.031 | 1.779 | 0.939 / 1.009 |
| spineboy `run` | 18 | 0.382 | 0.043 | 0.165 | 0.011 | 0.855 | 0.039 | 2.477 | 1.468 / 1.737 |
| dense mesh, 4 096 vertices | 1 | 0.013 | 0.129 | 0.036 | 0.009 | 0.872 | 0.048 | 1.774 | 1.049 / 1.160 |
| dense mesh, 16 384 vertices | 1 | 0.052 | 0.274 | 0.036 | 0.010 | 0.926 | 0.099 | 2.009 | 1.298 / 1.370 |

Memory is the same run's countable state: the raptor set is 38 textures and
7 059 100 resident bytes, spineboy 1 texture and 1 048 576 bytes, fabric and the
dense meshes 65 536 bytes each, and a prepared dense 16 384-vertex frame holds
649 240 geometry bytes. The adapter exposes no allocator statistic, so these are
uploaded image bytes and prepared CPU geometry bytes, not device heap totals.

Against the proposals below, on this one machine: draw calls stay at or below 36
of 256; prepared geometry stays below 1.5 MiB; resident texture bytes stay below
32 MiB; and total host wall time at `512x512` stays below 8 ms warm and below
6.72 ms cold, with the GPU pass at or below 0.14 ms. Two differences matter. The
committed raptor set needs 38 distinct textures, above the proposed 16, so that
budget is not met by an existing fixture. And the 0.5 ms draw-list budget is
stated for 1 152 vertices and 33 drawables, while the measured sample includes
38 textured attachments and runtime sampling, so only the CPU plan (0.052 ms at
16 384 vertices) is directly comparable. Android and ARMv7 budgets remain
unmeasured by this benchmark.

### Proposed (not measured)

Budgets a native adapter should be held to before it can replace or shadow the
Pixi preview for one workload class. They are proposals derived from the
measured table, not results.

| Budget | Proposal | Basis |
| --- | --- | --- |
| Draw-list build per frame | ≤ 0.5 ms at 1 152 vertices and 33 drawables | 2.36 ms total sample leaves room |
| Instance bytes per frame | ≤ 1.5 MiB (32 768 × 48 B) | VFX instance layout |
| Draw calls per frame | ≤ 256 | 4 draws for 10 quads today; leaves room for clip splits |
| Distinct textures per frame | ≤ 16 | one bind group per texture per draw |
| Uploaded texture memory, one character set | ≤ 32 MiB resident (two 2048² RGBA8, or eight 1024²) | host upload cache |
| Frame time, 512×512, desktop | ≤ 8 ms | 16.7 ms cadence with headroom |
| Frame time, 720×720, desktop | ≤ 16.6 ms | 60 Hz preset |
| Frame time, Android 512×512 | ≤ 33 ms | Android build caps at 60/30 Hz |
| Frame time, ARMv7/GLES fallback | ≤ 33 ms at 512×512 | fallback class, unverified |
| Parity to the Pixi preview | channel mean ≤ 2/255, no pixel over 4/255 | VFX comparison tolerance is 2 per channel |

## Reference fixtures

| Fixture | Covers | Command |
| --- | --- | --- |
| `reference/metrics.json` over `reference/{chain,marionette,gate,mesh}` and `examples/{orbit,fabric}` | chain, constrained rig, shape-only artwork, skinned mesh with and without bytes, textured mesh | `node --test reference/projects.test.mjs` |
| Default bench project: 32 clips, 60 nodes, 384 mesh tracks, 1 152 rest vertices, 3.09 MiB JSON | sampling and draw-list scale | `node animator/bench/run.mjs --scenario sample --json` |
| Orbit example (`examples/orbit`) | the shipped rig, 12 nodes and 11 drawables at 0.75 s | documented in the top-level README |
| VFX fixture: 10 quads, 4 draws, 512×384, seed 42, tick 12, 3 generated textures with FNV-1a content hashes and zero-alpha borders | the only host-side pixel fixture with published probe values | VFX `capture` binary and browser harness |
| Avengine courtyard product | the Avengine document/resource bridge, not 2D quads | `cargo run` in that workspace |

Text metrics are the primary acceptance signal: `reference/metrics.json` is
compared verbatim, and every VFX report records probes as numbers, so a parity
review can be done without inspecting an image. Pixels are the second signal, and
this contract's own checks are text-only.

## Reproducible verification

Run from the repository root. These are the checks this document's claims rest
on, and the ones actually run are marked.

```sh
node --test reference/projects.test.mjs                       # run: 33 passed
node animator/bench/run.mjs --scenario sample --json           # run: 2.36 ms core median
git diff --check main...HEAD                                   # run before commit
```

```sh
# Sprite pass: CPU region clamp, camera mirroring and a real Metal readback.
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0
cargo test --locked --manifest-path animator/Cargo.toml -p avengine-animator-render
cargo test --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu

# Window-free capture: offscreen target, padded readback and PNG evidence.
cargo test --offline --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --features wgpu --test capture -- --nocapture
# Native frame costs on the host Metal adapter, release profile.
cargo run --release --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin native-frame-bench -- runs/native-bench
```
```sh
# Mobile baseline: production shaders with no adapter, then limits and the host adapter.
cargo test --locked --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --test shader_baseline      # run: 6 passed
cargo test --offline --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --features wgpu --test backend_baseline  # 5 passed
cargo test --offline --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --features wgpu --test adapter_baseline  # 1 passed, Metal

# ARMv7 Android compilation, no linker and no device.
cargo check --locked --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --target armv7-linux-androideabi
cargo check --offline --locked --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --features wgpu --target armv7-linux-androideabi
```

The baseline suites reported 6 shader tests, 5 static limit tests and 1 host
adapter test; the full render crate reported 71 passed without `wgpu` and 129
with it. Both ARMv7 `cargo check` runs finished on Rust 1.99.1 with the
`armv7-linux-androideabi` target installed and Android NDK 29.0.14206865
present; neither linked nor produced a binary and neither was run on a
device.

```sh
# Not run for this revision, listed so the claim is repeatable.
npm --prefix animator/editor ci && npm --prefix animator/editor run build
node animator/bench/browser-metrics.mjs --modes gpu --frames 300 --json
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
cargo test --locked --manifest-path animator/Cargo.toml
```

Host-side verification, read-only, run inside each project's own checkout:

```sh
# VFX player checkout at 429468d
export CARGO_TARGET_DIR="$PWD/runs/vfx-target"
cargo build --locked -j 2 -p vfx-render --bin capture
cargo test --locked -j 2 -p vfx-render     # enforces the empty feature set

# Avengine checkout at 1f3a555
cargo test --locked -p avengine-render backends
```

## Rollback plan

1. **Now.** This change is documentation only. Revert this commit and nothing
   else moves: no crate, no document field, no sample byte and no host repository
   is touched, and the editor keeps drawing through the Rust browser stage.
2. **When an adapter lands.** Keep the Rust browser stage as the default and enable
   the native draw list behind a flag per host. A frame that the adapter cannot
   draw under the declared capability set (an unimplemented blend mode, a texture
   above the device limit) must fall back to the browser stage for that frame and
   report it, not degrade silently.
3. **Data.** No migration is needed in either direction: the contract adds no
   document or sample field, `clip_mask` and `slot_clips` stay optional and
   omitted when unused, so documents authored with an adapter still open in the
   current editor byte for byte.
4. **Hosts.** Adopting the contract in Avengine or the VFX host is a per-host
   change with its own native receipt. Removing it restores the untouched
   pipelines, and neither host gains a dependency on the animator.
5. **Budgets.** A budget that fails on the target device is a reason to keep the
   current renderer for that class, not to relax the measured baselines above.

## Limitations and open items

- Avengine has no 2D sprite pipeline; its document bridge is relief geometry and
  a 3D `orthographic-iso35-v1` camera. The Avengine mapping here targets its
  backend policy, resource caps and sRGB surface conventions, not a ready 2D
  pass, and the 2D pass itself is future host work.
- ARMv7 is now measured, not only compile-checked: `avengine-animator-render`
  `cargo check`s for `armv7-linux-androideabi` with and without `wgpu`, and
  `consumers/native-render-android` builds and runs a 32-bit binary on the Galaxy
  A10. Neither external host ships a 32-bit target itself. The contract keeps
  32-bit-safe shapes: `u32` indices, ≤ 1.5 MiB instance bytes and no requirement
  above a 4 GiB address space.
- Vulkan 1.0 and GLES 3.0 remain unverified as floors: the baseline is compared
  with the published minimum tables, its extensions are the ones `wgpu-hal
  30.0.2` requests, and `check_adapter` reports a shortfall. On a device, GLES
  3.2 ran through the Android host and Vulkan could not open an adapter at all,
  so neither a Vulkan 1.0 nor a GLES 3.0 device has run a pass.
- `multiply` and `screen` have no reference-host blend state, so the contract
  still requires an adapter to declare which modes it draws. The native
  renderer's `wgpu` adapter now implements all four by premultiplying in its
  reference shaders and using per-channel `dst` and `1-src` factors; the
  editor, VFX and Avengine hosts have not adopted that state.
- The sprite and mesh passes are reference shaders and layouts only: the crate
  publishes `SPRITE_WGSL`, `MESH_WGSL`, `SpriteUniforms`, `MeshUniforms`, the
  64-byte instance layout and the 16-byte mesh vertex layout, and the host
  still owns the pipeline, bind groups, sampler, blend state, target and pass.
  Both passes weight the draw's straight RGBA dark and light tint ends by the
  sampled texel's Rec. 709 luminance and apply the resulting gain once; equal
  ends reproduce the single tint. The mesh pass still samples one atlas region
  per draw, so a triangle run splits when either tint end changes.
  Pixels were read back on `Apple M1 (Metal)` through a test host; no Avengine,
  VFX, Vulkan, GLES or DX12 receipt exists.
- Blend-mode pixels were measured only on `Apple M1 (Metal)` through the
  test host: `tests/blending.rs` covers all four modes for sprites and
  meshes over transparent, dark, light and translucent `Rgba8Unorm` targets,
  including destination alpha, zero alpha, per-draw mesh tints and mixed
  sprite/mesh order. A target must be a non-sRGB colour format; an sRGB
  target is rejected because the formulas blend in encoded space. Vulkan,
  GLES, DX12 and an sRGB swapchain path are unmeasured.
- Orbit contains no texture bytes and no image attachments, so its pixel receipt
  covers its 11 rect slots through a synthetic atlas; texture UVs and region
  edges were measured on the Owl example and a synthetic atlas instead.
- Window-free capture is a test-host receipt: `tests/capture.rs` owns the
  offscreen target, pass, copy and submission, writes ignored PNG evidence to
  `runs/native-capture/` and checks 37-pixel row padding, top-down orientation,
  transparent clears and repeat captures on `Apple M1 (Metal)`. No crate API
  submits, and `png` stays a test-only dependency.
- Slot range clipping is implemented as CPU geometry in `avengine-animator-render`
  and was read back on `Apple M1 (Metal)` through the production sprite and mesh
  passes. No Avengine, VFX, Vulkan, GLES, DX12 or mobile receipt exists, no
  stencil or scissor path was measured, and masks are still static: an animated
  mask range or polygon is not authored yet, so a mask is active or absent for a
  whole frame.
- Blending in encoded versus linear space is decided here on the VFX precedent
  and the animator's stated formulas, and it conflicts with Avengine's sRGB
  swapchain preference. Not measured on Avengine.
- No browser check was run for this revision, so the browser half of the
  benchmark was not re-measured and no image was opened; text metrics carry the
  acceptance signal instead.
- The VFX measured table belongs to commit `4eeae8c`, not the verified
  `429468d`; the VFX capture binary was not rebuilt for this revision.
- Proposed budgets are proposals. None is backed by a measurement on Android,
  ARMv7, GLES, DX12 or a WebGPU fallback.
