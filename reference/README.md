# Reference projects

Text-metric fixtures for downstream visual regression of the Avengine Animator 2D
runtime. They are original hand-authored rigs: no external artwork, no captured
frames and no binary assets. Every document uses the shared schema, the shared
`DocumentStore` and the shared runtime sampler through the committed WASM
package, so the same bytes load in the editor and in a Node test.

Run the checks from the repository root:

```sh
node --test reference/projects.test.mjs
node --test reference/motion-agent.test.mjs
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

Together the three documents cover a chain without constraints, a rig where
active constraints dominate the pose, and a mechanical rig driven by an IK arm.
A fourth archetype (deforming mesh) is outside this fixture set.
A fourth archetype (deforming mesh) is outside this fixture set.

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

The exact values, plus every node world translation, every attachment pivot,
draw order, visibility and the silhouette bounds, live in
[`metrics.json`](metrics.json). Values are rounded to three decimals.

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

## Limitations

- The snapshots are sampler output, not pixels. They catch pose, hierarchy,
  attachment and draw-order drift; they cannot catch colour, texture, filter or
  anti-aliasing differences.
- Tolerance is `1e-3` rig units, matching the rounding. Transforms come from
  committed WASM bytes; a sampler change that alters the pose must regenerate
  the snapshot deliberately.
- Active two-bone IK overrides authored rotations on its chain. The `salute` and
  `crouch` poses therefore move the hand and foot target nodes, not the upper
  arm or thigh bones. The enabled IK on both legs also means the leg rotations
  in a pose are solved rather than applied literally.
- The disabled `head_follow` transform constraint is stored but not sampled;
  only enabled constraints participate in a reference pose.
- All three documents are text-attachment rigs. Meshes, modifiers, springs,
  ghosts and video references are not covered here.
- `orbit` has no named poses and its `Reach` clip id is generated; reference
  samples use the stable `wave` clip and its name-independent time offsets.
- Samples are evaluated with the default document time base and skin; other
  skins, unit scales or retargeted copies are out of scope.
- `walk_cycle` feedback covers enabled `ik` and `two_bone_ik` constraints only.
  It does not flag `foot_lock` or `transform` entries, a target that a later
  constraint or parameter driver moves, or a `blend` below `1` where the solver
  only dominates the authored channel. Both `animator_generate` surfaces apply
  the same rule from the loaded document, in Node for standalone and in the
  page for the browser bridge, and
  `animator/editor/tests/generate-feedback-bridge.mjs` compares their complete
  envelopes over the real loopback bridge in Chromium.
- `joint_limits` in `animator_analyze` compare the absolute local rotation with
  the given window, not the deviation from the rest pose. A narrow window such
  as `+-0.6` rad therefore reports the marionette's resting bent leg as already
  violated, so this fixture does not use joint limits as a defect signal.
- The motion-agent numbers are text metrics from one rig. They do not cover
  rendered frames, mesh deformation, root motion, retargeted rigs or any
  second animation archetype.
