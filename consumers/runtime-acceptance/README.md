# Runtime acceptance consumer

An external Cargo consumer of `avengine-animator-runtime` and
`avengine-animator-schema` only. It links no editor, renderer, WASM binding,
image decoder or atlas reader, so the checks describe the minimum a game or
other host needs for playback.

The crate is its own workspace and depends on the animator crates by path:

```text
runtime-acceptance
├── avengine-animator-runtime
│   └── avengine-animator-schema
└── avengine-animator-schema
```

No texture file is opened. The image checks use only the document's
`AttachmentKind::Image` source rectangle; the runtime never reads pixels.

## Host mapping

Bone identity is `NodeId`. A host should bind one object per bone id once and
then write sampled worlds by id:

```text
bind:  for each document.skeleton.nodes:
           host.register(node.id, next entity, host-owned offset)

frame: for each NodeSample from sample_skeleton(...):
           host[node.id].world = node.world * host[node.id].offset
```

The tests prove three properties of that contract:

- a host object keeps its entity when the skeleton array is reordered, because
  parent links and clip tracks are resolved by id, not by index;
- a host-owned offset composes after the sampled bone world, so a host can hang
  sprite or prop transforms off the same bone without changing the document;
- an unknown sampled id is reported as unbound instead of silently creating a
  host object, which catches a broken export or a stale binding table.

`sample_skeleton` is the bone-only path: it applies pose and clip locals,
normalizes clip time and runs forward kinematics, then stops before constraints
and slot resolution. It never needs a skin, so bone playback cannot pull an
image or atlas into the consumer graph.

## Skeletal playback versus baked frames

Live playback calls the runtime at the display or simulation time. This is the
authoritative path: constraints, interpolation and looping rules all run at the
requested time, and there is no accumulated state between calls.

Baking samples the same runtime into fixed-rate world matrices keyed by bone id.
The checks cover the trade-offs a host must choose between:

- a baked frame at its own `time_s` reproduces the live sample exactly;
- a looping clip's baked frame ring selects the same phase as the runtime's
  normalized time, so `1.0 + 7/30` seconds and frame 7 agree;
- a host that interpolates baked matrices componentwise between frames is
  approximate; a denser bake lowers translation error, and the accepted bound
  depends on the clip's angular velocity and the host's tolerance.

Baked frames are therefore suitable when a host needs a fixed budget or an
offline pipeline, but a host that can call the runtime should sample live. A
baker that interpolates rotations as matrices changes the arc compared with the
runtime's raw-radian channel interpolation; the document's pivots and draw
order are unaffected by either playback choice.

## Individual images and packed regions

The image tests use two documents with the same skeleton, slots, pivots,
displayed sizes and draw order. One addresses two individual assets with
`region: None`; the other addresses two rectangles in one packed sheet with
`region: Some([x, y, width, height])`.

At every sampled time both documents produce the same:

- node worlds and slot assignment;
- resolved attachment id, layer, `draw_order` and pivot;
- `attachment_world`, which is the bone world composed with the pivot only;
- displayed image size and source aspect ratio.

Only the image source differs: asset id and optional region. The runtime does
not add a region offset to the pivot or world matrix; that offset belongs to the
renderer's source lookup (or to the renderer's baked UVs). Packed regions are
therefore a source-atlas concern, not a skeletal or slot-order concern.

## Commands

Run from the repository root.

```sh
export CARGO_BUILD_JOBS=2 CARGO_PROFILE_TEST_DEBUG=0
export CARGO_TARGET_DIR="$PWD/runs/runtime-acceptance-target"
cargo test --offline --manifest-path consumers/runtime-acceptance/Cargo.toml
```

The target directory stays under ignored `runs/`; no build output is committed.

## Verified receipt

A clean local run of the command above reported nine passing tests and zero
failures:

- `host_mapping`: stable ids, host offsets, skeleton reordering and unbound-id
  reporting;
- `baked_frames`: exact frame boundaries, looping frame selection and
  decreasing between-frame error from 10 to 30 to 60 fps;
- `image_regions`: equal pivots, draw order and world matrices for individual
  images and packed regions, with matching source aspect ratios.

The normal dependency tree contains only the runtime, schema, `serde`, `ron`
and `serde_json`; there is no render, editor, atlas or image-decoder crate.
See [EVIDENCE.md](EVIDENCE.md) for the recorded test list.

## Scope

- These checks cover runtime sampling and host-side playback, not editor UI,
  rendering, texture upload, MCP or project storage.
- They do not compare pixels or exported frames; the matching source rectangles
  and world matrices are the acceptance surface here.
- Later integrated acceptance can layer renderer, atlas and editor checks on
  top of this consumer without changing its public fixtures.
