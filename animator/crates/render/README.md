# avengine-animator-render

Engine-neutral native draw list for one sampled animator frame, plus an
optional `wgpu` mapping and adapter. It implements the crate half of
[`docs/native-render-contract.md`](../../../docs/native-render-contract.md) and
stops there: no instance, device, queue, surface, window, pipeline or shader
exists in this crate, and none is created by it. It does publish reference
WGSL sprite text and a per-draw uniform. The adapter borrows a
host-owned device, queue, colour target format and pass to upload one frame's
geometry and record its draws, and the optional `GpuAtlas` uploads host-supplied
RGBA8 bytes to a texture the host already owns the device for.

The host owns the device and the backend. The animator publishes what to draw.

## What it produces

- `Presentation` applies `pixel = (p * pixels_per_unit) * scale * axis + offset`
  and the single `pixel.y = frame_height - pixel.y` flip. It is the only Y flip
  in the pipeline. `with_mirroring` negates either axis before that flip, and
  `quad_uv_rect` flips a quad's UV rect on the mirrored axis so artwork mirrors
  with its geometry. `to_document` is its exact inverse and the builder rejects
  a non-finite or zero-scale presentation instead of emitting `NaN`.
- `Camera` and `Viewport` are the CPU camera: world `+X` right and `+Y` up in
  rig units, viewport `+X` right and `+Y` down in physical pixels, a normalized
  pivot, `zoom` in logical pixels per rig unit, a `pixel_ratio` and independent
  per-axis mirroring. `world_to_viewport` applies the same single Y flip as
  `Presentation`; `project`, `unproject`, `framed`, `zoomed`, `zoom_about`,
  `panned` and `project_attachment` are pure `f64` math. `presentation()`
  returns the matching `Presentation` for every mirror combination, so a
  mirrored camera never needs the `world_to_viewport` matrix or a mesh fallback.
- `Frame::from_document_with_camera` and `Frame::from_sample_with_camera` build
  the same frame from a camera directly, which is the camera-to-GPU entry point.
- `Frame::from_document(document, request, presentation)` runs the shared
  sampler, the shared mesh resolver and the conversion in one call, so a host
  builds pixels directly from the Rust sample with no JSON round trip. The
  resulting `Frame` keeps `time_s`, `clip`, `pose`, `skin` and the ordered
  `DrawList`, so an adapter can key skins, textures and caches by identity.
  `Frame::from_sample` builds the same frame from an already sampled value.
- `DrawList::from_sample(sample, mesh_drawables, presentation)` preserves the
  sample's `(layer index, draw_order, slot index)` order and never re-sorts it.
  Hidden slots are absent because the sample only carries visible drawables.
  `Rect`, `Circle` and `Polygon` attachments and every mesh become triangle
  geometry; an axis-aligned, positive `Rect` or `Image` becomes the 64-byte
  `QuadInstance` layout instead. Tints (both ends), blend modes, clips, texture
  assets and regions are copied unchanged from the sample.
- `ClipRegion` carries each resolved `SlotRangeMask` outline in presentation
  pixels, and the `clip` module applies it on the CPU as the contract requires:
  `ClipRegion::convex_pieces` triangulates the outline, `ClipRegion::clip`
  intersects or, for `invert`, subtracts it with interpolated region-relative
  UVs, and `clipped_geometry` resolves one item. Clipping never removes a
  drawable; a fully covered item just draws no geometry.
- `DrawList::batches()` merges only *adjacent* items sharing `(texture, region,
  blend, clip)`; `FramePlan` additionally splits triangle runs when the
  per-draw tint changes, because a mesh tint is a draw uniform.
  blend, clip)`.
- `SPRITE_WGSL` and `SpriteUniforms` are a reference sprite pass: the shader
  maps pixel positions to clip space, applies the straight RGBA tint once and
  clamps the interpolated atlas UV to the region's outer texel centres, so a
  bilinear tap never reads a neighbouring atlas region. `SpriteUniforms` derives
  the region and texel size from a source-pixel region and carries the 32-byte
  layout a host uploads. `SPRITE_INSTANCE_ATTRIBUTES` states the vertex layout.
  The fragment output is premultiplied (`rgb * alpha, alpha`) so every blend
  mode is one fixed-function state.
- `Capabilities` plus `DrawList::validate` reject a frame that needs an
  undeclared blend mode or a texture region above the host limit, rather than
  silently drawing it as `normal`.
- `triangulate_polygon` is deterministic ear clipping for simple outlines; a
  polygon with no valid ear is rejected.
- `Geometry::is_finite`, `Geometry::is_degenerate` and
  `Geometry::bounds_px` let a host reject invalid geometry before upload and
  compute a cull or scissor rectangle without re-triangulating.

### Camera

`Camera` fixes the axes, origin, pivot, viewport scale, mirroring and pixel
ratio in one place:

- World/document space is rig units, `+X` right and `+Y` up, with the world
  origin at the rig origin. An attachment adds
  `bone_world * T(pivot.offset) * R(pivot.rotation_rad)` before projection;
  `AttachmentAxes` exposes that origin and its normalized axes.
- Viewport space is physical framebuffer pixels, `+X` right and `+Y` down, with
  a top-left origin. `zoom` is logical pixels per rig unit, so a non-unit
  `pixel_ratio` scales the whole framebuffer without changing the logical fit.
- `framed(min, max, viewport)` is the contract's padding-free `contain` fit:
  the tighter axis sets the zoom, the bound centre is the origin and the pivot
  is `(0.5, 0.5)`. `framed_with` also chooses mirroring.
- `zoom_about(anchor_px, factor)` keeps the world point under the pointer fixed
  and `panned(delta_px)` moves the content by that many physical pixels.
- `project` and `unproject` round-trip for every finite viewport, ratio and
  mirror combination; non-finite points return `None`, and constructors reject
  non-finite, empty or out-of-range inputs with `CameraError`.

The module uses `f64` and pulls no `wgpu` type, with or without the feature.

### Camera and sprite verification

The camera, sprite and pixel checks ran on 2026-12-18 (Asia/Krasnoyarsk) with
`CARGO_TARGET_DIR=$PWD/runs/target`, `CARGO_BUILD_JOBS=2`,
`CARGO_INCREMENTAL=0` and `CARGO_PROFILE_TEST_DEBUG=0`:

| Command | Result |
| --- | --- |
| `cargo test --locked -p avengine-animator-render` | 65 passed in 16 suites |
| `cargo test --offline -p avengine-animator-render --features wgpu` | 111 passed in 16 suites |
| `cargo test --locked` (workspace) | 1271 passed |
| `cargo build --offline --manifest-path consumers/native-drawlist/Cargo.toml` | builds |
| `cargo test --offline --manifest-path consumers/native-render-host/Cargo.toml` | 1 passed |

`Frame::from_document_with_camera` and `Frame::from_sample_with_camera` build
the draw list from a camera directly. `tests/sprite.rs` walks Orbit and Owl
through all four mirror combinations and checks, per item, that a quad's centre
is the camera projection of its pivot, that its size stays positive, and that a
mesh corner's region-relative UV names the world corner it sits on.
`tests/camera.rs` checks that `presentation().to_pixels` equals `project` and
that `to_document` inverts it for every mirror combination.

The pixel half ran on `Apple M1 (Metal)`: a test host uploads an 8x8 atlas
through `GpuAtlas`, builds a pipeline from `SPRITE_WGSL`, records prepared
frames into its own pass and reads the target back. A 4x4 checker region inside
a blue 8x8 atlas drawn at 2x has no blue tap (`pixel[2] == 0` in every pixel), so
the neighbouring region cannot bleed; at 1:1 the four interior texel centres
read back exactly. Two one-pixel crops drawn side by side stay
`[255, 0, 0, 255]` and `[0, 255, 0, 255]` in every row, and a mirrored two-texel
crop swaps its columns exactly. A half-alpha green over opaque red reads back
`[127, 128, 0, 255]`, the blue square drawn last stays `[0, 0, 255, 255]`, and
Orbit's axis-aligned slots render through the host pass while a discarded
encoder leaves the target byte for byte unchanged.

### Rejected frames

`BuildError` stops the build instead of publishing geometry a host cannot draw
safely:

| Variant | Cause |
| --- | --- |
| `NonFinitePresentation` | `pixels_per_unit`, `scale`, offset or frame height is not finite |
| `NonFiniteGeometry` | a transform, tint, shape size or emitted coordinate is not finite |
| `DegenerateGeometry` | a rect or image has a zero size, or a circle has a zero radius |
| `MissingMesh` | a mesh drawable has no matching `MeshDraw` |
| `InvalidMeshTopology` | positions, UVs and indices disagree, or need no area |
| `InvalidPolygon` | fewer than three points or no valid ear |
| `InvalidClip` | a clip outline has fewer than three points or a non-finite point |
| `MeshBinding`, `Sample` | the shared runtime rejected the sample or the mesh bind |

A drawable whose transform collapses it to no area is not an error: it cannot
add a pixel, so it is omitted from the list and the frame around it still
presents. That is how a rig hides an element - the tank example rests its
muzzle smoke at a zero bone scale until the clip fires - and a zero-size
attachment, a zero radius or an untriangulable polygon stay validation errors
because they are malformed data rather than a hidden element.

### Slot range clipping

`animator/crates/render/src/clip.rs` is the production intersection, engine
neutral and device free. It keeps the runtime's semantics rather than
re-deriving them: a slot is clipped when its slot position falls inside the
mask's inclusive `range.first..=range.last` run, so a slot before the range and
a slot after it draw unclipped, a resolved mask that covers no drawable changes
nothing, and the schema's non-overlap rule means a slot never needs a second
clip.

- `ClipRegion::convex_pieces()` triangulates the outline with the same
  deterministic ear clipping as `triangulate_polygon`, so a concave rectilinear
  range mask stays exact and a mask with no ear is rejected.
- `ClipRegion::clip(&geometry)` is Sutherland–Hodgman against those convex
  pieces. New vertices interpolate the region-relative UV from both source
  ends, so a clipped sprite keeps sampling the texel its unclipped corner
  covered; the atlas region clamp is unaffected because the UVs never leave
  `0..=1`.
- `invert` is the complement *inside the item's own bounds*: each source
  triangle is split by the outline's edges into disjoint convex pieces. No
  target-sized mask texture, no stencil, no second sampler binding.
- A clipped quad becomes a triangle list because a mask can turn a rectangle
  into a non-rectangular outline. An unclipped quad stays a 64-byte instance.
- A fully covered item yields `None` and contributes no draw. `ClipError`
  reports a mask the list does not carry (`Missing`), an outline that is not a
  simple polygon (`InvalidOutline`), inconsistent item topology
  (`InconsistentGeometry`) or more than `MAX_CLIPPED_PIECES` pieces
  (`TooComplex`), and `PreparedFrame::prepare` turns each into
  `PrepareError::Clip` instead of drawing the item unclipped.

The adapter plans clipped items as `DrawKind::Triangles`, validates the source
topology *before* clipping so a broken mesh cannot look like a covered one, and
keeps the draw list order, tint, blend mode and batched `clip` identity
untouched.

Host state stays the host's. Because clipping is geometry, a target needs no
stencil attachment, no intermediate mask target, no `set_scissor_rect` per item
and no extra pass; the caller keeps its load operation, viewport, scissor,
sample count and submission. A host that prefers a stencil or scissor path may
add one, provided it matches this CPU clip within the parity tolerance: it
would need a per-item stencil write pass (or one scissor rectangle per item),
which is exactly the intermediate state this path avoids, and it must keep the
premultiplied blend state, the region clamp and the item order identical. A
depth or stencil format is still rejected by `TargetFormat::new`.

## Optional `wgpu` feature

The `wgpu` feature is off by default. When a host enables it, the crate depends
on `wgpu =30.0.1` with `default-features = false` and only maps types:

- `blend_state(BlendMode)` returns the fixed-function state for all four
  schema modes, assuming the published shaders' premultiplied output:
  `normal` is source-over, `additive` adds premultiplied colour and keeps
  destination alpha, `multiply` uses `dst, 1-src_alpha` colour and `screen`
  uses `one, 1-src` colour. No mode returns `None`.
- `downlevel_limits(&adapter_limits)` is
  `Limits::downlevel_webgl2_defaults().using_resolution(adapter)`, the GLES
  3.0 and WebGL2 guaranteed set.
- `BASELINE_LIMITS`, `BASELINE_DEMANDS` and `check_adapter` state the mobile
  envelope and name every adapter shortfall before a host creates a device;
  `VULKAN_MIN_API_VERSION`, `GLES_MIN_VERSION` and the Vulkan 1.0 extension
  lists record the pinned `wgpu-hal` floors.
- `capabilities_from_limits(&limits)` derives the draw-list capability set
  and declares all four blend modes; only the texture dimension follows the
  device.
- `SPRITE_WGSL`, `SpriteUniforms`, `MESH_WGSL`, `MESH_VERTEX_ATTRIBUTES` and
  `MeshVertex` are always available, with or without the feature: the shaders
  are text and the layouts are plain data.
- `REQUIRED_FEATURES` is `Features::empty()`.

### Host-owned device, target and pass

`PreparedFrame` is the adapter that borrows everything a host owns:

```rust
let target = TargetFormat::new(wgpu::TextureFormat::Rgba8Unorm)?;
let frame = PreparedFrame::prepare(&device, &queue, target, &draw_list)?;
// later, inside the host's own pass:
frame.draw(&mut pass, &host_batches);
```

- `TargetFormat::new` accepts a non-sRGB colour format and rejects an sRGB
  format, because the document and the editor preview blend in encoded
  channel space, and rejects a depth or stencil format.
- `FramePlan::from_draw_list` is pure CPU work: quad instances, mesh vertices
  and indices, and one `PlannedDraw` per adjacent run sharing
  `(texture, region, blend, clip)` and geometry shape. Order is the draw list's.
  The region is part of the identity because the sprite shader maps exactly one
  atlas region per draw, so two crops of one asset never merge.
- `PreparedFrame::prepare` validates the frame against the device's
  capability set and limits, then creates the frame buffers and fills them
  with `Queue::write_buffer`. It submits nothing; the writes are flushed by
  the host's next submit.
- `PreparedFrame::draw` records into a caller-owned `wgpu::RenderPass`. The
  caller keeps its load operation, viewport, scissor and sample count, and the
  adapter never clears, ends or submits. It binds vertex slot 0 plus instance
  slot 1 or mesh slot 0, the index buffer and the `draw_indexed` call, and
  asks the host's `HostBatches` for the pipeline and bind groups of each
  batch.
- Two prepared frames may be built from one host device and recorded into one
  host pass: nothing in the crate owns a device, queue, surface or window, so
  a second animator instance cannot create its own device.

Because Cargo features are additive, the host still selects its own wgpu
backends and features through its own dependency. Nothing here forces a backend
or a device request in a production build.

The browser host that does exactly this is
[`crates/wasm-render`](../wasm-render/README.md). It builds the same published
WGSL into one device it owns, prepares the same `PreparedFrame`s and reads its
offscreen target back as pixels; it ships as a separate lazy package, so the
editor bundle and the JSON adapter carry no GPU code.

`avengine-animator-schema` and `avengine-animator-runtime` do not depend on this
crate, so they keep building without `wgpu`, without a browser dependency and
without the editor.

## Host-supplied textures

The crate never decodes an image or opens a file. A host decodes its PNG or
WebP, hands over straight-alpha RGBA8 bytes and keeps the path on its side:

```rust
let image = TextureImage::from_rgba8("sheet", width, height, TextureColorSpace::Srgb, bytes)?;
atlas.insert(image.clone());
let texel = atlas.sample(&asset, Some([x, y, w, h]), [0.5, 0.5])?;
```

- `TextureImage::from_rgba8` rejects a zero dimension, a dimension above
  `MAX_TEXTURE_DIMENSION` (2048) and a buffer that is not exactly
  `width * height * 4` bytes, so a device never sees a malformed upload.
- `sample_encoded` is clamp-to-edge bilinear sampling over the stored bytes.
  UV `0` and `1` land on the border texels, UVs outside `0..=1` clamp instead
  of repeating, and a non-finite UV samples the top-left texel. The result is
  straight alpha; `premultiply` is the separate renderer step.
- `region_uv_rect` and `atlas_uv` map an attachment's source-pixel
  `[x, y, width, height]` region and its region-relative UV onto the shared
  base image. `TextureRegion` carries the same rectangle.
- `TextureAtlas` stores one image per stable `AssetId`; every region of that
  asset shares it. `require` and `sample` report a missing asset instead of a
  placeholder, and `missing_assets` lists exactly the draw list's unresolved
  assets in draw order without duplicates.
- Color space is explicit: `TextureColorSpace::Srgb` marks encoded bytes that
  are uploaded and sampled unchanged, because the animator blends in encoded
  space. `sample_linear` and `srgb_to_linear` are diagnostics only and never
  run on the upload path.

With the `wgpu` feature, `GpuAtlas` borrows a host-owned `Device` and `Queue`
and uploads each image once per asset id:

- `ensure` creates one `Rgba8Unorm` texture (never `Rgba8UnormSrgb`), writes
  the bytes with `Queue::write_texture` and returns the entry plus whether it
  was new. A second image for the same asset id is not re-uploaded; call
  `replace` to swap edited bytes under the same id. `remove` drops one texture
  and view, `retain` and `clear` drop every id a project no longer names.
- `sampler_descriptor` and `GpuAtlas::sampler` are linear, one mip level,
  `ClampToEdge` on every axis. The host still creates its own bind group,
  pipeline and shader from `GpuTexture::view`.
- `upload_format` is `Rgba8Unorm` for both source color spaces, and it is
  deliberately separate from `TargetFormat`, which still rejects an sRGB
  target. A host must not substitute the sRGB texture format: that would decode
  on sample and change alpha-edge values.

Reproducible verification: `tests/texture_atlas.rs` runs seven CPU tests in the
default build and ten tests with `--features wgpu`; the GPU half prints the
adapter and skips when none exists. On this machine the test adapter was
`Apple M1 (Metal)`. An 8x8 target reads back the four 2x2 corner texels after a
straight-alpha blend: the opaque left edge stays `[0, 255, 0, 255]` /
`[255, 0, 0, 255]`, the half-alpha right edge blends to `[128, 128, 128, 255]`,
and the zero-alpha corner stays `[0, 0, 0, 255]`, which proves `ClampToEdge`
and straight-alpha compositing in encoded space rather than wrapping.

### Resource lifecycle across edits and resets

`RenderResources` is the cache a long-lived host keeps instead of a bare
`GpuAtlas`. It still creates no instance, device, queue, pipeline, pass or
submission; the host passes its own `Device` and `Queue` and keeps the pass.

- `load` takes one project's images, evicts every asset id the project does not
  name and uploads the ones it does. Two images for one id share one upload, so
  two animator instances that reference the same asset sample the same texture.
- `replace` swaps an edited image under the same stable id. The old texture and
  view are dropped before the new bytes are written, so an instance never
  samples the previous pixels and the id is never resident twice.
- `release` and `clear` drop one asset or the whole project. `stats()` reports
  `live`, `uploads`, `replacements` and `evictions`, so a host test can prove a
  repeated project load leaves one project's textures resident instead of
  accumulating them.
- `rebind` takes the host's new device generation after the host recreates its
  device: it releases every texture uploaded for the old device, because a
  `wgpu::Texture` cannot outlive its device, and keeps the cache when the
  generation is unchanged.
- Nothing here caches per target or per frame. A resized colour target reuses
  the same uploads, and `PreparedFrame` owns one frame's buffers, so edited
  geometry is uploaded into new buffers instead of reusing stale ones.

`tests/resources.rs` verifies that contract through the production APIs on the
Metal host: a same-id replacement changes the readback pixels while the cache
keeps one texture, one asset shared by two instances uploads once while their
geometry and tints stay separate, a changed quad leaves no pixels from the
previous frame, 8x8 and 16x16 targets sample the same four corner texels
without a new upload, five project reloads evict the id the next project omits,
and rebinding to a second device drops every handle and re-uploads on the new
device. The suite prints a skip reason and passes when no adapter exists.

### Sprite pass

`shaders/sprite.wgsl` is published as `SPRITE_WGSL`; the host still owns the
pipeline, bind group, sampler, blend state, target and pass. The shader expects
the unit quad in vertex slot 0 and the 64-byte `QuadInstance` in slot 1 at
locations 1 to 5 (`SPRITE_INSTANCE_ATTRIBUTES`), one uniform per draw from
`SpriteUniforms`, and group 1 with the atlas texture plus its clamp-to-edge
sampler.

- Positions arrive in physical pixels, so the camera projection, mirroring and
the single Y flip already happened in the draw list; the vertex stage only maps
pixels to clip space.
- The fragment stage maps the interpolated region-relative UV into the atlas and
clamps it to the region's outer texel centres. Interior UVs are untouched, and a
one-texel region collapses to that texel's centre.
- Both passes weight the draw's dark end at a black source texel and its light
end at a white one, so a slot without a dark end (or with equal ends) is the
single straight RGBA multiplier. `DrawItem::dark_rgba` returns the light end
when the sample carries no dark end, and `FramePlan` splits triangle runs when
either end changes because both are draw uniforms; the per-instance quad path
keeps both ends in its instance and never splits on colour.
- `SpriteUniforms::new(target_px, region, texture_px)` derives the normalized
region and texel size, rejects a non-finite target, an empty atlas, an empty
region and a region outside the atlas, and serializes to the 32-byte layout.
`SpriteUniforms::atlas_uv` is the CPU mirror of the shader clamp for tests.
- The batch key carries the source-pixel region, so a host selects one uniform
per draw and two crops of one asset never merge.

Reproducible verification: `tests/sprite.rs` runs four CPU tests in the default
build and eight tests with `--features wgpu`. The GPU half prints the adapter and
skips when none exists; on this machine it was `Apple M1 (Metal)`. Readback
proved no neighbour bleed at 2x scale, exact interior texel centres at 1:1,
exact one-pixel crops, exact mirrored columns, half-alpha tint over red and
instance order inside one batch.

### Mesh pass

`shaders/mesh.wgsl` is published as `MESH_WGSL`, its 64-byte per-draw uniform as
`MeshUniforms` and `MESH_UNIFORM_BYTES`, and the 16-byte indexed-mesh vertex as
`MESH_VERTEX_ATTRIBUTES`, `MESH_VERTEX_BYTES` and `MeshVertex`. The host still
owns the pipeline, bind groups, primitive and blend state, target and pass;
`PreparedFrame` uploads the vertices and `Uint32` indices and records the
draws.
vertex as `MESH_VERTEX_ATTRIBUTES`, `MESH_VERTEX_BYTES` and `MeshVertex`. The
host still owns the pipeline, bind groups, primitive and blend state, target and
pass; `PreparedFrame` uploads the vertices and `Uint32` indices and records the
draws.

- Vertex slot 0 reads `Float32x2` position at offset 0 and `Float32x2`
  region-relative UV at offset 8, with `Uint32` indices into the same buffer.
- Group 0 is `MeshUniforms`: the same 32-byte `SpriteUniforms` region plus the
  draw's straight RGBA light and dark tint ends, 64 bytes in total and still
  bindable through the sprite uniform layout. The fragment stage weights the
  two ends by the sampled texel's Rec. 709 luminance, applies the resulting
  gain once and premultiplies, then applies the same region clamp, so a
  cropped mesh never samples a neighbouring atlas region. Equal ends reproduce
  the single-tint result exactly, which keeps a slot without a dark end
  byte-identical.
- The vertex stage undoes the presentation Y flip into clip space, so a
  document-space counter-clockwise triangle is front-facing under
  `FrontFace::Ccw`; culling stays a host choice.
- Sprite and mesh items keep draw-list order. `FramePlan` merges only adjacent
  items sharing the batch key and geometry shape, so a sprite batch and a mesh
  batch never reorder each other.
- A mesh item's straight RGBA colour travels with its draw: `PlannedDraw::tint`
  is passed to `HostBatches::begin_batch`, and two adjacent meshes with
  different tints stay separate draws. Sprite tint stays per instance.

`tests/common/mesh_host.rs` builds its pipelines from the published `MESH_WGSL`
and `MESH_VERTEX_ATTRIBUTES`, keeping only the culling controls and the draw log
test-only, so the mesh and capture pixel tests draw through the production
shader. `tests/mesh_pipeline.rs` is an external-consumer check: it imports only
the published constants and types, builds its own pipeline, records one
region-clamped triangle through `PreparedFrame` and reads the target back.

### Blend modes: Normal, Additive, Multiply and Screen

Both published shaders multiply the sampled texel by the draw's straight RGBA
tint once and output premultiplied colour. `blend_state` maps each schema
formula to fixed-function state, with no per-mode shader:

| Mode | Colour factors | Alpha factors | Formula |
| --- | --- | --- | --- |
| `normal` | `one, 1-src_alpha` | `one, 1-src_alpha` | `src*a + dst*(1-a)` |
| `additive` | `one, one` | `zero, one` | `src*a + dst`, destination alpha kept |
| `multiply` | `dst, 1-src_alpha` | `one, 1-src_alpha` | `dst*(src*a + 1-a)` |
| `screen` | `one, 1-src` | `one, 1-src` | `1-(1-dst)*(1-src*a)` |

`a` is the source alpha, `src` the straight sampled-and-tinted colour and
`dst` the destination colour. Only `additive` keeps the destination alpha by
design, so added light never creates coverage; the other three use the normal
alpha `a + dst_a*(1-a)`. Zero alpha leaves colour and alpha untouched in
every mode, because the premultiplied source is exactly zero.

The target must be a non-sRGB colour format such as `Rgba8Unorm`:
`TargetFormat::new` rejects `Rgba8UnormSrgb`, because the formulas and the
editor preview blend in encoded channel space. The host still owns the target,
load op, pass and submission; the adapter only records draws.

Reproducible verification: `tests/blending.rs` runs eight tests with
`--features wgpu` and skips when no adapter exists. The matrix renders every
mode through both the sprite and the triangle pipeline over transparent
(`[0, 0, 0, 0]`), dark (`[20, 24, 28, 255]`), light (`[230, 232, 236, 255]`)
and translucent (`[30, 60, 90, 128]`) destinations, and compares each probe
pixel including its alpha with an independent formula within 2 unorm steps.
Further tests cover two translucent overlaps per mode, zero-alpha draws,
per-draw mesh tints (two adjacent meshes with different tints stay two draws),
and a sprite/mesh pair in both orders where the draw log must follow the list.
A dedicated receipt prints the adapter and reruns the full matrix only on
`Apple M1 (Metal)`; on this machine all eight tests pass, so the receipt
measured a real Metal target. Transparent-destination alpha stays 0, the
translucent destination reaches the formula alpha rather than 255, and
`additive` keeps its destination alpha.


### Window-free capture and PNG readback

`tests/capture.rs` renders into an offscreen `Rgba8Unorm` target without a
window, maps it back and writes a PNG. The capture host owns the instance,
device, target, `LoadOp::Clear`, pass, copy and submission; the adapter still
only records draws into the pass the host opened, so the caller-owned pass rule
is unchanged and no crate API gains a submit call.

The copy path is the part that is easy to get wrong. `wgpu` pads every copied
row to 256 bytes, so a 37-pixel target reads back 256-byte rows with 108
trailing bytes that must be dropped before decoding. `tight_rows` strips that
padding and keeps row zero as the top of the image, the order a PNG stores, so
a decode never needs a flip. Straight-alpha RGBA8 bytes pass through unblended
when the background is cleared, which preserves a transparent clear as
`[0, 0, 0, 0]` and a partially transparent edge as its exact alpha.

Reproducible command (from the repository root):

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0
cargo test --offline --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --features wgpu --test capture -- --nocapture
```

The run prints the adapter and writes ignored evidence to
`runs/native-capture/`. On this machine (`Apple M1 (Metal)`) it wrote
`fixture-37x21.png`, `alpha-edges-37x21.png` and `owl-body-496x392.png`, and
the checks were:

- a 37x21 target with a 2x2 fixture whose corners are red, green, blue and
  white: the decoded PNG keeps red top-left, green top-right, blue
  bottom-left and white bottom-right, every pixel is opaque and the red
  channel falls along the top row, so padding, row order and column order are
  all measured;
- a transparent clear with an opaque quad and a half-alpha white tint: the
  background decodes to `[0, 0, 0, 0]`, the opaque edge to `[255, 0, 0, 255]`
  and the partial edge to `[128, 128, 128, 128]`, so alpha survives both the
  blend and the PNG;
- two identical captures: mapped bytes and encoded PNG bytes match exactly, and
  a following empty frame clears the target instead of keeping the old pixels;
- the shipped `examples/owl/parts/body.png` drawn 1:1 through the shipped
  sprite shader: the decoded PNG is 496x392, the transparent border stays
  alpha 0, and opaque source texels probed in all four quadrants match the
  capture within one channel step, which pins orientation against real art
  instead of a synthetic pattern.

The CPU half of the suite (row padding for widths 1 to 129, PNG round trip and
the Owl decoder) runs without a GPU and without Chromium.

### Indexed triangle meshes

`FramePlan` uploads one shared `MeshVertex` buffer and one `Uint32` index buffer
per frame, with each mesh item's indices already offset into the shared vertex
buffer and one `PlannedDraw` per adjacent run sharing
`(texture, region, blend, clip)`. `PreparedFrame::draw` records
`draw_indexed` for that run with `MeshVertex` in vertex slot 0. `tests/mesh.rs`
measures that upload end to end against sampled CPU geometry:

- a weighted Fabric cloth (`breeze` at 0.5 s, 20 vertices, 24 triangles, four
  bone influences) whose draw list is fitted into a 141x169 target;
- a weighted Vine strip (`grow` at 4.0 s, 319 vertices, 550 triangles, many
  bone influences) fitted into a 182x1108 target;
- the same Fabric mesh through a linked attachment (`LinkedMesh` pointing at
  its concrete source), a composed deform override
  (`mesh_drawables_with_deform`, every vertex moved five rig units) and a
  pose-driven corrective shape on the lower vertex rows.

For each frame the tests decode the captured PNG and compare it to a CPU
reference rasterizer that interpolates the same triangle UVs, applies the same
`SpriteUniforms` region clamp and the same encoded-space straight-alpha blend.
The parity rule is `abs(captured - expected) <= 2` on every channel for every
pixel centre at least one pixel inside a triangle, and alpha zero one pixel
outside. The measured run had 14 800 Fabric interior pixels and 16 648 Vine
interior pixels with zero parity failures, the linked capture was byte
identical to its concrete source, the deform override moved the pixels, and the
corrective shape moved only the lower rows.

Reproducible commands (from the repository root):

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0
cargo test --locked --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --test mesh
cargo test --offline --manifest-path animator/Cargo.toml \
  -p avengine-animator-render --features wgpu --test mesh -- --nocapture
```

The default build runs the CPU checks: every sampled triangle is
counter-clockwise in document space and clockwise in presentation pixels, the
single Y flip is therefore the only winding change, and a seam vertex pair with
distinct UVs survives the upload as two vertices. The GPU half prints the
adapter (`Apple M1 (Metal)` here) and writes ignored evidence to
`runs/native-capture/`:

| Evidence | What it pins |
| --- | --- |
| `mesh-seam-and-winding-8x8.png` | two meshes meeting at a UV seam sample opposite atlas halves with no welded UV, and a `FrontFace::Cw` culling pipeline drops every triangle |
| `fabric-mesh-breeze-0.5.png` | the weighted Fabric cloth pixel-matches its source sprite through the region clamp |
| `fabric-mesh-linked.png` | a linked attachment draws the shared geometry byte for byte |
| `fabric-mesh-deformed.png` | a composed deform override reaches the same index buffer |
| `fabric-mesh-corrected.png` | a corrective shape moves the same vertices the sample reports |
| `vine-mesh-grow-4.0.png` | the weighted Vine strip pixel-matches its source sprite |

The five `reference/mesh` samples are also captured through
`Camera::framed` with a white 16x16 atlas: the decoded alpha bounding box matches
the projected `reference/metrics.json` mesh positions within 1.5 pixels, so the
uploaded triangles cover the same silhouette the committed stage reference
records.

test host keeps only its pipelines, culling controls and draw log. Both tint
ends are draw uniforms on the mesh pass and per-instance fields on the sprite
pass, the shader applies their luminance-weighted gain once, and
`tests/blending.rs` exercises every mode with that tint. `tests/dark_tint.rs`
probes the palette map on Metal for both paths over one-texel crops and a
translucent texel, checks every blend mode against the CPU composite, and
proves an absent dark end renders byte-identically to the single tint. It also
compiles both production WGSL sources with naga after the path-deformation
merge and samples a document that keys both a sparse path knot deformation and
a dark tint track. Winding is measured as a
host contract: because the vertex stage flips the presentation Y back into clip
space, a document-space counter-clockwise triangle is front-facing in clip
space, so `FrontFace::Ccw` with back-face culling keeps it and naming `Cw`
culls it.

## Mobile rendering baseline

The baseline is one conservative envelope that the two production shaders and
the `wgpu` bridge stay inside. `BASELINE_LIMITS`, `BASELINE_DEMANDS` and
`REQUIRED_FEATURES` in `src/wgpu_bridge.rs` state it, and
`check_adapter(&adapter.limits(), adapter.features())` returns an
`UnsupportedAdapter` naming every unmet limit, so a host reports the adapter
before creating a device instead of drawing a frame that silently degrades.

| Item | Baseline | Check |
| --- | --- | --- |
| Shader stages | one vertex and one fragment entry point | `tests/shader_baseline.rs` parses both production WGSL sources with naga and rejects extra entry points or compute |
| Shader capabilities | none: both modules validate with `naga::valid::Capabilities::empty()` | no f16, f64, dual-source blending, subgroups, storage images or arrayed images |
| Bindings | group 0 uniform, group 1 one sampled 2D texture and one sampler | 2 bind groups and 2 bindings per group at most |
| Vertex inputs | location 0 unit quad plus locations 1-5 instances, or locations 0-1 mesh | 2 vertex buffers, 6 attributes, 64-byte or 16-byte stride |
| Blend | all four schema modes through fixed-function state | no per-mode shader and no dual-source blend |
| Target | one non-sRGB colour attachment, one sample | no depth-stencil and no MSAA |
| Limits | `wgpu::Limits::downlevel_webgl2_defaults()`, texture dimension follows the adapter | the GLES 3.0 and WebGL2 guaranteed set; storage and compute limits stay zero |

`tests/backend_baseline.rs` compares `BASELINE_DEMANDS` with the Vulkan 1.0
required-limit table and the GLES 3.0 minimum table, and
`tests/shader_baseline.rs` validates both production shaders without an
adapter. `tests/adapter_baseline.rs` is the device half: it prints the
adapter, backend and driver, fails with every shortfall when the adapter
cannot draw the envelope, and then proves the adapter accepts
`BASELINE_LIMITS` before a host draws anything.

### Pinned backend requirements

`wgpu =30.0.1` resolves `wgpu-hal 30.0.2`. The bridge publishes the floors
read from that pin:

| Backend | Floor | Requirements |
| --- | --- | --- |
| Vulkan | 1.0; prefer 1.1 on Android | instance `VK_KHR_surface`, `VK_KHR_android_surface`, `VK_KHR_get_physical_device_properties2`; device `VK_KHR_swapchain`, `VK_KHR_maintenance1`, `VK_KHR_storage_buffer_storage_class` |
| GLES | 3.0 | `wgpu-hal` rejects an ES context below 3.0 and emits `#version 300 es`; the envelope uses no storage buffer or compute state |

`wgpu-hal` drops an extension the loader or physical device does not report,
so these lists are what the backend requests, not a guarantee it got them.
`VULKAN_1_0_INSTANCE_EXTENSIONS` and
`VULKAN_1_0_DEVICE_EXTENSIONS` state them for a host that pre-checks the
loader before device creation. A Vulkan 1.0 driver that misses
`VK_KHR_maintenance1` or `VK_KHR_storage_buffer_storage_class` can still create
a device, but its path is outside this verification.

### Verified and unverified cases

Verified in this revision:

- static: both production shaders parse and validate with empty naga
  capabilities, and their bindings, resource counts and vertex inputs match
  the published layouts;
- static: every `BASELINE_DEMANDS` value fits the Vulkan 1.0 and GLES 3.0
  minimum tables, and the requested limits are exactly the GLES 3.0 set
  widened by the adapter resolution;
- device: the host adapter (`Apple M1 (Metal)` here) passes `check_adapter`,
  accepts `BASELINE_LIMITS` and is reported with its backend and driver;
- build: `cargo check` for `armv7-linux-androideabi` (Rust 1.99.1 target
  installed, Android NDK 29.0.14206865 present) finishes with default
  features and with `--features wgpu`.

Unverified in this revision:

- no Vulkan 1.0 or Vulkan 1.1 device ran the sprite or mesh passes;
- no GLES 3.0 device or WebGL2 fallback ran them;
- no ARMv7 Android device or emulator ran a binary, so only compilation is
  checked;
- no 32-bit-only device receipt exists, and this task adds none.

## Checks

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --test camera
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --test sprite
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --test capture
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test capture
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test sprite
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test texture_atlas
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test resources
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --test mesh
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test mesh
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test blending
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --test clipping
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test clipping_capture
cargo test  --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --test shader_baseline
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test backend_baseline
cargo test  --offline --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --test adapter_baseline
cargo check --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --target armv7-linux-androideabi
cargo check --offline --locked --manifest-path animator/Cargo.toml -p avengine-animator-render --features wgpu --target armv7-linux-androideabi
cargo build --offline --manifest-path consumers/native-drawlist/Cargo.toml
cargo run   --offline --manifest-path consumers/native-render-host/Cargo.toml
cargo test  --offline --manifest-path consumers/native-render-host/Cargo.toml
```

The last three commands cover the two standalone external consumers. Both live
outside the animator workspace, enable the `wgpu` feature and resolve their
own dependency graph without a pinned lockfile.
[`consumers/native-drawlist`](../../../consumers/native-drawlist)
proves that a host can build the draw list and validate it without creating a
device. [`consumers/native-render-host`](../../../consumers/native-render-host)
goes through pixels: one Metal device, a real `examples/fabric` clip sampled
through `Frame::from_document`, two instances recorded into a caller-owned
pass, readback assertions and a texture rebind receipt. Its README records the
measured evidence and the limits of its palette checks.

The capture commands write ignored PNG evidence to `runs/native-capture/`; leave
that directory untracked with the rest of `runs/`.

`tests/reference_poses.rs` takes the reference path: it loads the six
`reference/` and `examples/orbit` documents natively, samples every pose and
clip time recorded in `reference/metrics.json`, and builds the frame with
`Frame::from_document`. It then compares the draw list with the recorded
anchors: node and slot translations, the visible slot set and back-to-front
order, attachment ids, texture assets and regions, tints, clip masks, mesh
vertices and the silhouette bounds. No JSON is parsed between the sample and
the geometry; `serde_json` is a test-only dependency used to read the snapshot.
`tests/shear.rs` covers the sheared affine frame: a sheared rect becomes a
skewed four-corner triangle mesh at the exact affine corners with an axis-aligned
control that still folds into a quad, a child composes the full sheared parent
matrix, and a weighted mesh and its two sprite siblings present one shared
sheared linear part.
`tests/frame_validation.rs` covers hidden layers, mirrored rects, non-finite
presentation, tints and shapes, degenerate shapes, invalid mesh topology,
invalid clip outlines, surface sampling errors and the inverse presentation.
`tests/camera.rs` covers the declared axes, fixed contain framing on square and
non-square viewports, project/unproject round trips across pixel ratios and
mirror combinations, zoom about an anchor, panning, attachment axes, the
`Presentation` bridge (including per-axis mirroring) and every rejected input.
`tests/sprite.rs` covers the sprite uniform, its rejects, camera quad and mesh
UV orientation on Orbit and Owl through all mirror combinations, adjacent
batches split by region, and the Metal readback checks listed above.
`tests/clipping.rs` covers the inclusive mask range and its untouched
neighbours, a translated and a rotated mask bone, a mirrored presentation, UV
interpolation across a clipped quad edge, the `invert` complement, a disjoint
and a covering mask, a resolved mask with no drawable, a concave outline, and
the reported `ClipError` variants. `tests/clipping_capture.rs` reads the host
target back through the published sprite and mesh pipelines for a clipped quad
and a clipped circle mesh in one frame, for an inverted mask, for a draw-order
swap, and for a fully masked slot that records no draw at all.

The `wgpu` tests stand in for a real host: a test-only `wgpu` dev-dependency
with one backend and WGSL builds a trivial pipeline, requests a device, fills a
target with a sentinel, records two prepared frames from one device into one
caller-owned pass, and reads the target back as numbers. A discarded encoder
must leave the target byte for byte unchanged, which proves that preparation
and recording neither submit nor clear. When no adapter is available the GPU
tests print a skip reason; the CPU planning tests always run.

## Deliberate gaps

- Clipping is CPU geometry only: a mask that exceeds `MAX_CLIPPED_PIECES`
  convex pieces is rejected rather than approximated, a sub-pixel sliver below
  `MIN_CLIPPED_TRIANGLE_AREA_PX` is dropped, and a clipped quad loses its
  instanced form, so a host that draws quads only must convert the clipped
  triangle list. No stencil, scissor or intermediate mask target is emitted, so
  a host that prefers one has to prove it matches this path.
- No pipeline, shader or in-crate blend application: the host owns the device,
  backend, pipeline and pass, and decodes its own image into RGBA8 bytes.
  `SPRITE_WGSL`, `MESH_WGSL`, `SpriteUniforms`, `MeshUniforms` and the vertex
  layouts are published text and data; the only pixel checks are the test
  host's own readbacks.
- A cropped region samples one shared base texture. The reference sprite shader
  clamps to the region's outer texel centres so no neighbour bleeds, but a host
  that writes its own shader must keep that clamp or upload gutters, and
  `tests/texture_atlas.rs` still pins the raw clamped sampler behaviour of a
  region edge.
- Uploads are one mip level, no array layers and no compression, and an asset
  image is replaced by `replace`, which re-uploads under the same id instead of
  adding a generation.
- Resource lifecycle is host-driven: `RenderResources` cannot observe a device
  identity, so a host that recreates its device must call `rebind`. Without it a
  texture from a dropped device would stay cached. Geometry buffers are
  allocated per `PreparedFrame` instead of being reused across frames, and a
  target resize is the host's own viewport change: this crate never reconfigures
  a surface.
- Blend state is fixed-function and selected per batch: the crate maps all four
  modes but records no pipeline. A triple-source or dual-source formula outside
  the four schema modes would need a new mapping and is not covered.
- A target must not be an sRGB format until blending in linear space is
  measured against the editor preview; the rejection is deliberate.
- A quad stays a positive axis-aligned rectangle and mirrors through its UV
  rect, so a mirrored camera keeps instancing; a rotated or negative-size rect
  is emitted as a mesh with mirrored UVs, so a host that only draws quads must
  convert it.
- The sprite shader draws instanced quads only; triangle batches use the
  published `MESH_WGSL` on `MeshVertex` in vertex slot 0, as the mesh captures
  do.
- A triangle run is split when its tint changes, so two adjacent meshes with
  different tints stay separate draws; a host must pass the tint on to
  `MeshUniforms`. Empty-tint runs do not merge with white ones even though the
  pixels would be identical.
- Window-free capture lives in the test host, not in this crate: no crate API
  creates a target, copies it or writes a PNG, and `png` is a test-only
  dependency. A host that wants the same path reuses `SpriteHost`, `MeshHost`
  and the row-padding helper, or implements the copy itself.
- Capture binds one atlas per frame, so a mixed frame samples it for every
  item: the clipping captures use a one-texel white atlas and per-slot tints,
  which keeps a pixel attributable to the slot that drew it but does not
  exercise texture content inside a clipped region. The clipped-region UV
  claims are checked at the geometry level in `tests/clipping.rs`.
- The Owl capture needs the Git LFS assets: without `git lfs pull` the test
  fails on a missing file instead of skipping.
- Orbit ships no texture bytes or image attachments, so its GPU receipt uses a
  synthetic white atlas for the rect slots; texture pixels were measured on the
  synthetic atlas and the Owl frame geometry against the camera.
- The vertex layouts are fixed: unit quad in slot 0 plus instances in slot 1,
  or `MeshVertex` in slot 0. A host shader must match them; mismatches surface
  as `wgpu` validation errors at the draw call.
- `Frame::from_document` samples without a deformation override, so a host that
  composes a crossfade calls `mesh_drawables_with_deform` and `Frame::from_sample`
  itself. The frame never keeps the sampled nodes or slots, only the draw list
  and the sampling context.
- `PreparedFrame::prepare` takes a `DrawList`, so a host passes `&frame.list`;
  the adapter keeps no sampling context.
- The mobile baseline is verified statically and on the host adapter only: no
  Vulkan 1.0, Vulkan 1.1, GLES 3.0 or ARMv7 device ran a pass, and the ARMv7
  check is `cargo check`, not a binary on a device. `BASELINE_LIMITS` is the
  GLES 3.0 and WebGL2 set; a host that requests more leaves that envelope.
