# Reference projects

Text-metric and pixel fixtures for downstream visual regression of the
Avengine Animator 2D runtime. They are original hand-authored rigs: no external
artwork, no captured frames and no binary assets. Every document uses the
shared schema, the shared `DocumentStore` and the shared runtime sampler through
the committed WASM package, so the same bytes load in the editor and in a Node
test.

Run the checks from the repository root:

```sh
node --test reference/projects.test.mjs
```

The test needs no browser, Cargo build or network access. It loads each project
with `Animator.load_ron`, samples every documented pose and clip time, and
compares the resulting text metrics with `reference/metrics.json`. After an
intended pose change, regenerate that snapshot and commit it:

```sh
UPDATE_REFERENCE_METRICS=1 node --test reference/projects.test.mjs
```

## Audited coverage

| Archetype | Project | Rig summary | Coverage | Gaps |
| --- | --- | --- | --- | --- |
| Mechanical object | [`examples/orbit`](../examples/orbit/animator.ron) | 14 nodes, 6 chains, 1 skin | Existing example; IK arm with pole, `Reach` and `Wave` clips, layered text artwork | No named poses, so samples use clip times; no mesh deformation |
| Simple chain | [`reference/chain`](chain/animator.ron) | 5 nodes, 1 chain, 1 skin | Three-link serial chain, cubic/stepped/linear keys, three named poses, one drawing event | No constraints or masks; root stays at the origin |
| Complex rig | [`reference/marionette`](marionette/animator.ron) | 24 nodes, 9 chains, 1 skin | Two-bone IK on both arms and legs with poles, an edited mask, layers, two clips, three named poses, disabled transform constraint | Mesh deformation and modifier stacks are not exercised |
| Shape-only fixture | [`reference/gate`](gate/animator.ron) | 5 nodes, 3 chains, 1 skin | Rect and circle attachments with no texture, a linear clip and a stepped clip driving the same joint | Straight-line artwork only; no mesh, mask or constraint |
| Deforming mesh | [`reference/mesh`](mesh/animator.ron) | 3 nodes, 1 chain, 1 skin | Six-vertex, four-triangle mesh with three weight sets, linear clip and two named poses | The mesh has no texture bytes, so the stage draws the tinted fallback and the video exporter refuses it |

Together the five documents cover a chain without constraints, a rig where
active constraints dominate the pose, a mechanical rig driven by an IK arm,
shape-only artwork without images, and skinned mesh deformation. Modifier
stacks, springs, ghosts and video references remain outside this fixture set.

## Reference poses

Sampling always names a skin and a `time_s`; the sampler requires the time even
when a named pose replaces the clip. Poses use `time_s: 0`.

| Sample | Project | Skin | Request | Notable anchors |
| --- | --- | --- | --- | --- |
| `wave@0.0` | orbit | `orbit` | `clip: wave`, `0 s` | Pelvis `(0, 117)`, head `(0, 199)` |
| `wave@0.5` | orbit | `orbit` | `clip: wave`, `0.5 s` | Pelvis `(0, 117)`, right chain folded |
| `wave@1.0` | orbit | `orbit` | `clip: wave`, `1 s` | Wrist returns from the fold |
| `hang` | chain | `chain` | `pose: hang`, `0 s` | Tip `(150, 0)`, links horizontally aligned |
| `coil` | chain | `chain` | `pose: coil`, `0 s` | Tip `(76.022, 16.638)` |
| `reach` | chain | `chain` | `pose: reach`, `0 s` | Tip `(141.067, 53.047)`, third link scaled |
| `swing@0.5` | chain | `chain` | `clip: swing`, `0.5 s` | Stepped middle link, cubic third link |
| `swing@1.0` | chain | `chain` | `clip: swing`, `1 s` | Temporarily negative first rotation |
| `rest` | marionette | `marionette` | `pose: rest`, `0 s` | Hands `(-80, 150)`/`(80, 150)`, feet on targets |
| `salute` | marionette | `marionette` | `pose: salute`, `0 s` | Right hand target `(55, 195)`, chest tilted |
| `crouch` | marionette | `marionette` | `pose: crouch`, `0 s` | Hips `(0, 60)`, feet `(-30, 15)`/`(30, 15)` |
| `wave@0.75` | marionette | `marionette` | `clip: wave`, `0.75 s` | Masked upper body, chest beat event |
| `stride@0.5` | marionette | `marionette` | `clip: stride`, `0.5 s` | Root moved to `(20, 0)`, opposite thighs |
| `flat` | mesh | `mesh` | `pose: flat`, `0 s` | Banner quad starts at `(0, -12)` |
| `arch` | mesh | `mesh` | `pose: arch`, `0 s` | Far edge bends to `(71.62, 10.19)` |
| `wave@0.5` | mesh | `mesh` | `clip: wave`, `0.5 s` | Skinned vertices follow both arm bones |
| `swing@0.5` | gate | `gate` | `clip: swing`, `0.5 s` | Latch `(93.241, 237.499)`, bar rotated |
| `drop@1.0` | gate | `gate` | `clip: drop`, `1 s` | Bar falls to `(0, 60)`, stepped rotation holds |

The exact values, plus every node world translation, every attachment pivot,
draw order, visibility, the silhouette bounds and the skinned mesh vertices,
live in [`metrics.json`](metrics.json). Values are rounded to three decimals.

## Metric format

```text
format: 1
samples: {
  "<project>/<sample>": {
    project, role, skin, clip, pose, time_s,
    nodes: { "<node>": [worldX, worldY] },
    slots: [ { id, attachment, draw_order, visible, pivot: [x, y] } ],
    bounds: [minX, minY, maxX, maxY],
    drawables: <count>
  }
}
```

A downstream visual test can render the same request and compare the silhouette
against `bounds`, the attachment pivots and draw order, instead of diffing raw
pixels across hosts, fonts and GPU drivers.

## Pixel regression

The stage, the PNG sequence and the WebM reel are compared to committed pixel
metrics with the real editor in loopback Chromium. From `animator/editor`:

```sh
NODE_PATH="$PWD/../../runs/node_modules" node tests/reference-pixels.mjs ../../runs/reference-pixels
```

The run opens each project through **Project file**, turns the grid and
skeleton overlays off, seeks the Frame slider to documented frames and saves
the stage canvas. For `gate` and `chain` it also renders the clip through
**Export Video** twice, once as an opaque PNG sequence and once as WebM, then
decodes the same reel frames from each product. Every capture is reduced
inside the browser to coverage, painted bounding box, mean painted colour and
a 16x16 painted-cell grid; no image is stored in the report and no image is
read by a person. `reference/pixels.json` holds those numbers.

Tolerances are per product and deliberately small:

| Product | Coverage | Grid L1 | Bounding box | Mean colour | Why |
| --- | --- | --- | --- | --- | --- |
| stage | 0.4% | 1% of coverage | exact | 2 levels | Same SwiftShader rasteriser, same fitted zoom |
| PNG sequence | 0.4% | 1% of coverage | exact | 2 levels | Lossless RGBA at a fixed preset |
| WebM | 4% | 8% of coverage | 2 px | 12 levels | VP8 quantises 8x8 blocks |

Every comparison must also reject a neighbouring frame: the first sample of
each product is compared against the middle frame's metrics and has to fall
outside the same bounds. The lossless and lossy products of one index must
agree on coverage and mean colour, so an encoder that silently renders a
different pose than the PNG is caught too. The stage capture is repeated after
seeking away and back and must reproduce identically.

Regenerate the snapshot after an intended pose or renderer change:

```sh
UPDATE_REFERENCE_PIXELS=1 NODE_PATH="$PWD/../../runs/node_modules" node tests/reference-pixels.mjs ../../runs/reference-pixels
```

Limitations of this pass:

- Only `gate` and `chain` export. `mesh` has no texture bytes, so the video
  exporter refuses it; its mesh pixels are covered on the stage only.
- Video frames are read after seeking slightly early and decoding forward, and
  the presented media time is recorded in the capture report. A headless
  Chromium that presents nothing for a probe falls back to the paused surface,
  so the video metrics carry less frame-exactness than the stage or PNG ones.
- The snapshot is tied to one viewport, the `compact` 360x360 preset, the
  default alpha and background settings, and 24 fps. Changing any of them is a
  deliberate regeneration.
- Timing, audio and codec metadata are out of scope; this pass judges pixels.

## Limitations

- `metrics.json` is sampler output, not pixels. It catches pose, hierarchy,
  attachment and draw-order drift; the pixel pass above covers colour and
  anti-aliasing, and neither covers textures, filters or modifier stacks.
- Tolerance is `1e-3` rig units, matching the rounding. Transforms come from
  committed WASM bytes; a sampler change that alters the pose must regenerate
  the snapshot deliberately.
- Active two-bone IK overrides authored rotations on its chain. The `salute` and
  `crouch` poses therefore move the hand and foot target nodes, not the upper
  arm or thigh bones. The enabled IK on both legs also means the leg rotations
  in a pose are solved rather than applied literally.
- The disabled `head_follow` transform constraint is stored but not sampled;
  only enabled constraints participate in a reference pose.
- `gate` and `mesh` carry no texture bytes, so image sampling, texture
  transforms, tint and linked meshes stay uncovered. `mesh` exercises skinned
  deformation only through its own vertices and weight sets.
- Modifiers, springs, ghosts, video references, layer masks and
  sub-pixel units are not covered here.
- `orbit` has no named poses and its `Reach` clip id is generated; reference
  samples use the stable `wave` clip and its name-independent time offsets.
- Samples are evaluated with the default document time base and skin; other
  skins, unit scales or retargeted copies are out of scope.
