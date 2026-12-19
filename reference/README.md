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
node --test reference/motion-agent.test.mjs
node --test reference/motion-quality.test.mjs
node --test reference/review.test.mjs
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
| Deforming mesh | [`reference/mesh`](mesh/animator.ron) | 3 nodes, 1 chain, 1 skin | Six-vertex, four-triangle mesh with three weight sets, linear clip and two named poses | The mesh has no texture bytes, so the stage draws the placeholder silhouette and the video exporter refuses it |
| Sheared affine | [`reference/shear`](shear/animator.ron) | 3 nodes, 1 chain, 1 skin | Keyed X/Y shear on a torso, a child arm and a weighted mesh, with a skewed sprite rect | No texture bytes, so the parity frame compares placeholder geometry only |
| Textured mesh (example) | [`examples/fabric`](../examples/fabric/animator.ron) | 5 nodes, 1 chain, 1 skin | Weighted cloth bound to its generated pattern PNG, two clips, exported as PNG and WebM | Original generated texture only; no masks, constraints or modifiers |
| Humanoid | [`reference/humanoid`](humanoid/animator.ron) | 16 nodes, 1 skin, 16 slots | Annotated motion roles on pelvis, chest, head, arms and legs, six contact points, schema v7 tinted artwork with a directional head cue and no clip | No clips, named poses or constraints: [`parametric-previews.mjs`](parametric-previews.mjs) supplies all motion |

Together the seven reference documents plus the `fabric` example cover a chain
without constraints, a rig where active constraints dominate the pose, a
mechanical rig driven by an IK arm, shape-only artwork without images, skinned
mesh deformation with and without texture bytes, and a keyed shear whose slanted
linear part reaches a sprite, a child and a weighted mesh. Modifier stacks,
springs, ghosts and video references remain outside this fixture set.

## External example audit

The public Spine example projects were reviewed only as a feature map, never as
importable data: see [spine-examples.md](spine-examples.md) for the verdicts, the
supported and unsupported feature tags and the gaps that would justify a fourth
hand-authored fixture. Nothing from those projects is copied into this tree.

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
| `fold@0.5` | shear | `shear` | `clip: fold`, `0.5 s` | Torso shear `(0.25, -0.15)`, arm origin `(140, -21)` |
| `fold@1.0` | shear | `shear` | `clip: fold`, `1 s` | Torso shear `(0.5, -0.3)`, arm origin `(140, -42)` |
| `swing@0.5` | gate | `gate` | `clip: swing`, `0.5 s` | Latch `(93.241, 237.499)`, bar rotated |
| `drop@1.0` | gate | `gate` | `clip: drop`, `1 s` | Bar falls to `(0, 60)`, stepped rotation holds |

The exact values, plus every node world translation, every attachment pivot,
draw order, visibility, the silhouette bounds and the skinned mesh vertices,
live in [`metrics.json`](metrics.json). Values are rounded to three decimals.

## Parametric pose metrics

`reference/humanoid` carries no clip, so these anchors are the measured result
of the expressive pose presets rather than stored samples: apply
`{ operation: "apply", preset }` through `animator_motion` at the current
revision, then `animator_sample { skin: "humanoid", time_s: 0 }`, then undo.
Angles are the node's world rotation in degrees, `head face` is the world
origin of the `head_face` attachment that carries the directional cue, and
every pose keeps the support foot at `y = 2`.

| Preset | Head | Chest | Head face | Pelvis y | Right hand |
| --- | --- | --- | --- | --- | --- |
| `neutral` | `-90.000` | `-90.000` | `(0, 105)` | `52` | `(8, 50)` |
| `anticipation` | `-85.416` | `-78.541` | `(6.524, 97.054)` | `44.626` | `(-10.606, 50.832)` |
| `nod_down` | `-67.655` | `-87.135` | `(7.763, 103.691)` | `52` | `(7.390, 49.615)` |
| `strike_deep` | `-53.331` | `-68.228` | `(19.796, 95.435)` | `47.654` | `(42.724, 54.732)` |

The rig declares schema v7 only to carry per-slot `tint`, so neighbouring parts
stay apart in a still sheet, and the `head_face` rect sits on the head's `+X`
axis because a circle reads the same after any rotation. That is what separates
the poses above: a nod turns the head 22.3 degrees from rest and 17.8 degrees
from the anticipation crouch while the chest stays within 3 degrees of rest and
the hips stay at `y = 52`, and the deep strike is 36.7 degrees from rest, 32.1
degrees from the anticipation and 10.3 degrees apart on the chest, with the cue
19.8 units forward. `animator/mcp/tests/standalone-motion.mjs` asserts every
value in this table.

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
the stage canvas. For `gate`, `chain`, `fabric` and `shear` it keeps one **Export Video**
dialog open and renders the clip three times in it: a PNG sequence, which keeps
alpha, then a transparent WebM that inherits that setting, then a second WebM
from the same fields. Both WebM reels are decoded at the same reel frames and
must agree with each other; each reel must also decode different artwork for
every probe, so a frozen picture cannot pass behind distinct timestamps.
Every capture is reduced inside the browser to coverage, painted bounding box,
mean painted colour, a 16x16 painted-cell grid and a 16x16 mean-RGB grid; no
image is stored in the report and no image is read by a person.
`reference/pixels.json` holds those numbers.

`shear` is the sheared-affine fixture from `reference/shear`: its stage frames are
`0`, `12` and `24` at 24 fps, the `0 s`, `0.5 s` and `1 s` turn poses that the
browser/native parity case of the same name renders at the same timestamps. Its
weighted mesh names an asset with no texture bytes, so the stage and both
exporters draw the shared placeholder silhouette over the skewed rect and the
child arm, and the three frames differ only through the keyed X/Y torso shear and
rotation. The document authors no mesh or attachment keys, so the exported
pixels prove the skinned result of the bone tracks rather than keyed vertices;
the parity capture and the committed native baseline agree with these frames at
the same three times.

A focused run names one or more projects, so a changed fixture does not pay for
the whole snapshot:

```sh
REFERENCE_PIXELS_SAMPLES=shear NODE_PATH="$PWD/../../runs/node_modules" node tests/reference-pixels.mjs ../../runs/reference-pixels
```

A filtered verify only has to find its own samples in the committed snapshot,
and a filtered update keeps every other project's numbers.

The RGB grid is what makes a textured mesh testable: a weighted cloth can fold
inside an unchanged silhouette, so occupancy alone would not notice. `fabric`
from `examples/` supplies that coverage: it is an original generated PNG bound
through its own `textures` map, it exports as PNG and WebM, and both products
show the fold moving between frames.

Tolerances are per product and deliberately small:

| Product | Coverage | Grid L1 | Bounding box | Mean colour | Cell colour (mean / peak) | Why |
| --- | --- | --- | --- | --- | --- | --- |
| stage | 0.4% | 1% of coverage | exact | 2 levels | 2 / 12 levels | Same SwiftShader rasteriser and fitted zoom; follows the recording Chromium build, see below |
| PNG sequence | 0.4% | 1% of coverage | exact | 2 levels | 2 / 12 levels | Lossless RGBA at a fixed preset |
| WebM | 4% | 8% of coverage | 2 px | 12 levels | 10 / 40 levels | VP8 quantises 8x8 blocks and re-scales colour |

Every comparison must also reject a neighbouring frame: the first sample of
each product is compared against a second frame's metrics and has to fall
outside the same bounds. A loose cross-product link additionally requires the
PNG and WebM of one reel frame to show the same artwork within 18% of coverage
and 40 colour levels; those bounds are looser than any per-product tolerance
because a decoded WebM probe may present a neighbouring reel frame, the video
path fits its own camera and passes through the browser's YUV conversion. The
stage capture is repeated after seeking away and back and must reproduce
identically.

Measured on the committed snapshot: a full run brings every frame inside the
documented tolerances, its widest cross-product coverage pair is `fabric#25` at
8.5%, and its widest mean-colour pair is `fabric#25` at 17 levels, both inside
the documented bounds. A filtered run of `shear` reproduces its WebM probes 13
and 23 with zero mean drift and probe 13 presents the media time `0.500 s` the
parity capture uses.

The stage numbers are tied to the Chromium build that recorded them, like the
WebM colour model below. Both browsers present the same fitted 760x395 stage
through the WebGL2 SwiftShader backend, expose no WebGPU adapter and publish
the same view, yet Chromium 160 no longer paints a pixel whose centre sits
inside a triangle by less than about 0.03 px. Three stage frames land on that
boundary: `stage:chain@24` moves from row 173 to 174 (edge at device y
173.472), `stage:marionette@18` from row 48 to 49 (48.476) and `stage:shear@0`
loses its bottom row 244 (244.521), 424 pixels across the panel. Sampling the
same documents and clips from the committed WebAssembly package at the
published view reproduces the same world bounds to within 1e-4 units, so the
poses and the fitted zoom did not move: the stage, and the few PNG coverage
levels beside it, follow the rasteriser rather than the artwork. They were
re-recorded on the newer build with the tolerances unchanged.

Regenerate the snapshot after an intended pose or renderer change:

```sh
UPDATE_REFERENCE_PIXELS=1 NODE_PATH="$PWD/../../runs/node_modules" node tests/reference-pixels.mjs ../../runs/reference-pixels
```

Adding `REFERENCE_PIXELS_SAMPLES=shear` to either command limits the run to the
named projects.

Limitations of this pass:

- `mesh` still has no texture bytes, so the video exporter refuses it and its
  mesh pixels are covered on the stage only. Textured mesh export is covered by
  `fabric` instead.
- The WebM snapshot is tied to the browser encoder's colour model, which is a
  browser property rather than a constant of this editor. Chromium 131 encoded
  BT.601 limited-range YUV; Chromium 160 encodes BT.709 full-range YUV and
  reports it, the writer declares that reported model, and `<video>` playback
  reproduces the drawn colours within two levels (`tests/video-alpha.mjs`). A
  refreshed `video:*` snapshot therefore follows an encoder change, not a pose
  or renderer change: confirm the declared model with `video-alpha.mjs` and
  refresh only the `REFERENCE_PIXELS_SAMPLES` that export WebM.
- A transparent WebM used to seek badly: its alpha frames were `BlockGroup`
  elements without `ReferenceBlock`, so Chromium read every frame as a random
  access point and a seek presented one frozen picture. The writer now marks
  each non-key alpha frame with a -1 `ReferenceBlock`, and this pass keeps one
  dialog open to cover that path. Opaque WebM keeps using `SimpleBlock`.
- Video frames are read after seeking slightly early and decoding forward, and
  the presented media time is recorded in the capture report. A headless
  Chromium that presents nothing for a probe falls back to the paused surface,
  so the video metrics carry less frame-exactness than the stage or PNG ones.
- The snapshot is tied to one viewport, the `compact` 360x360 preset, the
  default alpha and background settings, and 24 fps. Changing any of them is a
  deliberate regeneration.
- Timing, audio and codec metadata are out of scope; this pass judges pixels.
- The stage capture waits for the pane layout to settle, then records the fit of
  that settled canvas. A stage pane size change re-frames artwork and is a
  deliberate regeneration even when the document and the clip are unchanged.

## Browser renderer baselines

[`browser-parity/`](browser-parity/README.md) is the visual regression for the
browser renderers after the PixiJS removal: a committed case manifest and a
committed native metric baseline. The manifest names the examples, blend, mask,
deform and Orbit cases with one fitted camera each; the fixture records the
native metrics of every matched frame plus one panned-camera control. The browser
harness renders exactly those cases through the shared Rust frame in Chromium, on
WebGPU and on the WebGL2 fallback, and the native host reduces both products
with the same metric implementation on the browser host's own opaque backdrop.

```sh
export CARGO_TARGET_DIR="$PWD/runs/target" CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0
export CARGO_PROFILE_TEST_DEBUG=0

# Native baseline (Metal): rewrites reference/browser-parity/native-metrics.json.
cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- baseline runs/browser-frame-parity

# Browser captures, then the comparison, once per backend.
NODE_PATH="<playwright-modules>" node \
  animator/crates/wasm-render/tests/browser_frame_parity.mjs \
  runs/browser-frame-parity --renderer webgpu --package "$PWD/runs/wasm-render"
cargo run --offline --manifest-path consumers/native-frame-parity/Cargo.toml \
  --bin browser-frame-parity -- compare webgpu runs/browser-frame-parity
```

The cameras are fitted once by `browser-frame-parity fit` and committed; a run
re-derives the browser presentation numbers from the committed camera and fails
if they disagree. Both backends have matched every committed frame at the
per-case tolerances, and the same tolerance rejected every declared neighbouring
frame and every panned camera. The measured differences and the remaining gaps
are in [`browser-parity/README.md`](browser-parity/README.md).

## Motion-agent regression

`reference/motion-agent.test.mjs` replays a full edit loop over the marionette
and keeps the before/after numbers as assertions. It copies the rig into a
temporary directory (the MCP surface has no file access, so the isolated copy
is made in Node and the committed file is only read), then:

1. inspects the rig through `animator_inspect`: 24 nodes, five constraints,
   clips `wave` and `stride`, skin `marionette`;
2. creates clip `walk_agent` with `animator_generate` (`walk_cycle`), whose
   default binding keys the leg bones `thigh_l` and `thigh_r` with three
   rotation keys each. The same reply carries `feedback` warnings that name the
   erased `left_leg`, `right_leg`, `left_arm` and `right_arm` bindings, their
   nodes, the enabled IK constraints `leg_ik_l`, `leg_ik_r`, `arm_ik_l` and
   `arm_ik_r`, and the `foot_target_l`, `foot_target_r`, `hand_target_l` and
   `hand_target_r` targets to key instead;
3. evaluates it with `animator_sample` and `animator_analyze` and records the
   defect: no foot moves on the whole sampling grid (world excursion `0.0`
   units on both axes), velocity peak `0.95` units/s, and zero contact slide
   because both feet sit still;
4. confirms the cause: removing all six thigh keys leaves every foot and knee
   world transform unchanged to `3.2e-14` units, so those channels were never
   sampled - the enabled `leg_ik_l`/`leg_ik_r` constraints re-solve both legs
   onto the static `foot_target_l`/`foot_target_r` nodes;
5. corrects the clip in one atomic `batch` that keys the IK targets instead of
   the solved bones (stance constant, swing lifted and advanced), and
   re-evaluates: each foot now lifts `12` units and strides `10` units, the
   stance windows still slide `0` units inside a `0.02` unit tolerance, the
   velocity peak rises to `66.15` units/s, and the seam still closes with a
   `0` loop gap;
6. checks that one undo restores the inert clip and one redo replays the fix.

A companion check opens the constraint-free `chain` rig and the marionette in
isolated surfaces and confirms `feedback` stays empty for an ordinary walk,
for bindings that avoid every IK chain while the arm and leg IK entries stay
enabled, and for the default bindings once those entries are disabled.

The same tool calls were exercised over the server's JSON-RPC stdio transport
before this test was written; the regression reuses `createStandalone` so it
stays one process and needs no launcher or browser.

The lesson for automation: a procedural generator binds skeleton nodes, so on
a rig whose active constraints own a chain it produces keys that the sampler
overwrites. The generator reports the conflict in `feedback`, but automation
should still measure the sampled world motion before trusting a generated
clip, and author the constraint targets when the chain is IK driven.

## Motion quality fixtures

[`motion-quality/`](motion-quality/README.md) holds two further synthetic
documents that make motion quality checkable instead of arguable. `stylized`
carries reference clips with a pause, an overlapping secondary channel, an
asymmetric loop and a deliberate pose pop; `flawed` carries one clip per broken
rule: an open loop seam, a planted contact that slides, and a limb that detaches,
overspeeds and crosses the floor. `reference/motion-quality.test.mjs` diagnoses
each clip through the committed WASM package with `diagnose_motion_json` and
compares the findings with [`motion-quality/expected.json`](motion-quality/expected.json).

The fixture separates a measured defect from an artistic judgment. A defect
audit states the thresholds that define a broken rule and records the problem
interval each finding has to fall into; the flawed clips report 8 findings in
total and the stylized clips none. `stylized_snap` additionally declares a
stricter polish profile whose nine findings are recorded as intentional
stylization with a rationale, so a strict threshold firing on a snap never
becomes a defect. The same file pins the motion itself: a pause stays quiet
inside its interval while the node still moves outside it, the trailing arm
settles 0.231 s after the torso, the asymmetric loop peaks inside its 0.25 s
rise and still closes the seam, and the snap's travel stays inside 0.08 s.

Nothing here is an example and nothing is shared with the editor: the two rigs
are four nodes with no artwork or textures, and the check needs no browser,
Cargo build, network or running server.

## Independent acceptance

[`acceptance/`](acceptance/README.md) hands one authoring brief to a fresh
standalone MCP client and then to a person working the built editor in a
browser. The two checks share nothing but the files the first one saves, they
import no production module they are checking, and they record what each scene
costs in cold start, warm calls, tool calls and bytes beside the sheets the
review reads. Neither starts a launcher, a bridge or a network call, so the
pair also shows the editor needs none of them after the bridge retirement. A
second pair repeats the authoring, lock, undo, save and export operations on a
biped, a nonhuman quadruped and a mechanical arm, and compares each rig's
packed sheet region with the same art as an individual image in Chromium and
WebKit, so nothing humanoid-specific is assumed.

## Independent visual review

[`review/`](review/README.md) turns a motion report into a small review sheet and
an accepted-change record instead of a wall of frames. The triage splits measured
defects from ambiguity, the sheet is planned over the ambiguous intervals only
inside one cell budget, two proposals are compared at the sheet's own times, and
an accepted change needs a rationale and an evidence reference. The check drives
the standalone MCP tools over the [motion-quality](motion-quality/README.md)
fixtures, needs no renderer, and writes one deterministic text page under
`runs/visual-review/`. Automated repair and final visual signoff stay outside it.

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
- `walk_cycle` feedback covers enabled `ik` and `two_bone_ik` constraints only.
  It does not flag `foot_lock` or `transform` entries, a target that a later
  constraint or parameter driver moves, or a `blend` below `1` where the solver
  only dominates the authored channel. `animator_generate` applies
  the same rule from the loaded document, and the standalone stdio server and
  the parity oracle compare their complete envelopes.
- `joint_limits` in `animator_analyze` compare the absolute local rotation with
  the given window, not the deviation from the rest pose. A narrow window such
  as `+-0.6` rad therefore reports the marionette's resting bent leg as already
  violated, so this fixture does not use joint limits as a defect signal.
- The motion-agent numbers are text metrics from one rig. They do not cover
  rendered frames, mesh deformation, root motion, retargeted rigs or any
  second animation archetype.
- The review evidence is motion-report driven. Its triage mirrors the fixture's
  `measured_only_kinds`, so a new runtime kind needs a deliberate classification,
  and the page never certifies pixels, artwork or a final artistic signoff.
