# Mesh defect fixture

Deterministic inputs for the checks in
[`../../standalone-mesh-defects.mjs`](../../standalone-mesh-defects.mjs). One RON
document carries nine clips, eight mesh attachments and eight bones, and every
defect case is isolated: only the bone that owns a case moves in that case's
clip, so the healthy controls sit still in the same pose instead of in a
separate baseline.

Measurements are not pixel goldens. They are exact closed-form properties of the
document plus the product's own evaluated skeleton:

- `animator_sample` returns the sampled world affine of every node and every
  attachment, so the bind and posed skeleton come from the committed
  WebAssembly package rather than a second forward-kinematics implementation.
- `animator_inspect` returns the document meshes (vertices, UVs, triangles and
  `bone_influences`).
- [`../mesh-defect-measure.mjs`](../mesh-defect-measure.mjs) composites those
  two using the bind math the schema documents for `AttachmentKind::Mesh`
  (`p = A_rest * v`, `skin(v) = sum_b w_b * W_pose(b) * inverse(W_rest(b)) * p`).
- `animator_analyze` contributes the existing diagnostics instead of new
  evidence: `target: "mesh"` for collapsed and inverted triangles, and
  `mode: "report"` with `report: { mesh: true, collisions: true }` for the
  aggregated `mesh_distortion` and `collisions` findings.

No Cargo build, npm install or browser is involved, and no Python measurement is
needed: the sampler already returns the exact affines, so a Python pass would
re-derive the same numbers through a second code path.

## Bind-pose contract

Every node's `local` transform equals its `rest` transform and every bone sits
at the origin with unit scale. A clip-less `animator_sample` is therefore exactly
the bind pose, and the checks assert that invariant once
(`assertSameTransform`) before any other number is trusted. Editing this fixture
to animate a rest transform would silently invalidate every measurement here.

## Stable ids

| kind | ids |
| --- | --- |
| nodes | `root`, `bend`, `twist`, `split`, `gap_bone`, `detach_bone`, `hand`, `anchor` |
| slots | `body`, `hard`, `tip`, `sleeve`, `gap`, `seal`, `detach`, `fold` |
| attachments | `body_mesh`, `hard_mesh`, `tip_mesh`, `sleeve_mesh`, `gap_mesh`, `seal_mesh`, `detach_mesh`, `fold_quad` |
| clips | `rest_control`, `bend_moderate`, `twist_roll`, `extreme_pose`, `gap_open`, `detach_open`, `clip_overlap`, `unstable_weights`, `fold_inverted` |

`MESH_DEFECT_IDS` in the measurement module pins the same lists, and the first
check fails on any rename.

## Case table and measured baselines

Areas are document square rig units; stretches are `|posed edge| / |rest edge|`.

| case | clip | probe | rest | defect | healthy control |
| --- | --- | --- | --- | --- | --- |
| bend | `bend_moderate` | `body_mesh` triangle areas, `bend` rotates 0 → 0.6 rad | min area 0.7500 | min area 0.4008 at 0.5 s, 0.0493 at 1 s; max edge ratio 1.0000; diagnostics 0 inverted, 0 collapsed, `min_area_ratio` 0.0698; 0 collisions | the same mesh at `t = 0` |
| twist | `twist_roll` | `sleeve_mesh` areas and vertex positions, `twist` rotates 0 → 0.35 rad | areas 0.3600 | every area identical to within 1e-12, every vertex equals the closed-form rotation, `min_area_ratio` 1; 0 collisions | `rest_control` |
| extreme pose | `extreme_pose` | `bend` 0 → 2.8 rad and `hand` scale y 1 → 0 | min area 0.7500, tip 0.1800 | `body_mesh` min signed area −0.3552; `tip_mesh` area 0; diagnostics 2 collapsed, 7 inverted, 1 orientation-undefined sample | `rest_control` |
| gap | `gap_open` | `gap_mesh` seam pairs `[1, 4]` and `[2, 7]`, `gap_bone` rotates 0 → 0.5 rad | seam 0 | seam 0.7885 at 0.5 s, 1.5647 at 1 s | `seal_mesh`, the same seam on static bones, stays exactly 0 |
| detached part | `detach_open` | `detach_mesh` island centroid separation, `detach_bone` rotates 0 → 0.6 rad | 2.0000 | 3.2858 at 0.5 s, 5.0259 at 1 s | `seal_mesh` island separation stays exactly 1.0000 |
| clipping | `clip_overlap` | `sleeve_mesh` on `twist` swings over `body_mesh`, 0 → 1.6 rad | 0 collisions | 10 `collisions` findings on `body` triangles 8, 9, 10, 11, 14, 15; largest overlap area 0.2362 | `rest_control`, `bend_moderate`, `twist_roll`, `gap_open`, `detach_open` all report 0 |
| inverted triangles | `fold_inverted` | one `mesh_deform_tracks` key moves vertex 2 of `fold_quad` | 0 issues | 1 inverted triangle, `fold_quad` triangle 0 at `time_s` 1, negative signed area | `rest_control` |
| unstable weights | `unstable_weights` | `hard_mesh` weight gradient and edge `[1, 2]` under a 0.6 rad `split` | gradient 2.0000 | edge 1–2 stretches to 3.9588; 3 inverted triangles on `hard_mesh` at indices 3 and 11 | `body_mesh` gradient 1.0000 and max edge ratio 1.0000 under the same angle |

Workflow output of the same document, from a fresh store:

| step | request | measured |
| --- | --- | --- |
| normalize | `operation: "normalize"` on `hard`/`hard_mesh` | sums 1 everywhere, weight gradient unchanged at 2.0000 |
| smooth | `operation: "correct"`, `mode: "smooth"`, `iterations: 2`, `strength: 0.5` | weight gradient 1.0138888888888888, sums still 1, bone rows still `["root", "split"]` |

## Reuse audit of the existing diagnostics

Already present and reused here, so this fixture adds no production surface:

1. `animator_analyze` `target: "mesh"` (summary and full report) —
   `diagnose_mesh_triangles` over evaluated mesh draws: collapsed and inverted
   counts, per-slot orientation roll-up, `mirrored`, `orientation_undefined_samples`,
   `min_area_ratio`, and a bounded issue list with `slot`, `attachment`,
   `triangle`, `time_s`, both areas and the ratio. Covered for healthy, folded,
   flattened and mirrored unweighted quads by
   [`../../standalone.mjs`](../../standalone.mjs) and in-process by
   `animator/crates/runtime/tests/mesh_triangle_diagnostics.rs`.
2. `animator_analyze` `mode: "report"` with `report: { mesh: true }` reuses the
   same triangles, and `report: { collisions: true }` reuses
   `mesh_self_intersections` for positive-area posed overlaps with a
   document-space evidence polygon. Covered by
   [`../../standalone-motion-report.mjs`](../../standalone-motion-report.mjs) and
   `animator/crates/runtime/tests/mesh_self_intersections.rs`.
3. `animator_sample` — node worlds and attachment worlds; the basis for every
   geometric measurement here.
4. `animator_mesh` — the six workflows (`rigid`, `contour`, `paint`, `correct`,
   `normalize`, `locks`) used by the two workflow checks; covered for revision,
   lock and refusal behaviour by
   [`../../standalone-mesh-workflow.mjs`](../../standalone-mesh-workflow.mjs).
5. `animator_inspect` snapshot — document meshes, weights and ids.
6. Existing fixtures: `animator/crates/schema/tests/fixtures/rig_v2.json`,
   `tests/fixtures/rig-from-landmarks/symmetric-humanoid.json`, and
   `reference/mesh/animator.ron`. None of them carries a defect case; the
   reference project is a healthy authoring sample, so this fixture is a sibling
   rather than a replacement.

## Gaps this fixture works around

These are missing capabilities, recorded here so the next task can close them
instead of re-deriving the workarounds. The shared
[`pose_diagnostics`](../../../crates/runtime/src/pose_diagnostics.rs) layer
closes the gap, detached-part and weight-stability evidence at the runtime, and
[`tests/pose_diagnostics.rs`](../../../crates/runtime/tests/pose_diagnostics.rs)
uses this fixture as its regression. The entries below record what the JS
checks in `standalone-mesh-defects.mjs` still measure themselves:

- **No weighted diagnostics fixture before this one.** Every existing mesh
  diagnostics case is an unweighted quad, so the skinning path
  (`bone_influences`, `W_pose * inverse(W_rest)`) had no diagnostic coverage.
- **No gap or seam evidence.** Neither the triangle report nor the aggregated
  report measures vertex-to-vertex separation, so a seam that splits apart is
  invisible: `gap_open` reports 0 inverted, 0 collapsed and 0 collisions. The
  seam distance in the table exists only because the check skins vertices
  itself.
- **No detached-part evidence.** An island weighted to a bone that no clip moves
  stays rigid and always looks healthy to every existing check; `detach_open`
  reports `issue_count: 0`. Separation is measured, not diagnosed.
- **No weight-stability evidence.** `smooth_mesh_weights` can lower a weight
  gradient (2.0000 → 1.0139 here) yet nothing reports the gradient, and nothing
  compares a gradient before and after a workflow step. The check measures the
  delta directly.
- **No mesh contact sheet.** `animator_storyboard` plans contact sheets for
  storyboard frames only, and `reference/` has motion sheets
  (`standalone-walk-sheets.mjs`, `standalone-storyboard*.mjs`) but no sheet that
  renders a mesh with inversion, seam or overlap overlays. Reviewing these cases
  visually still needs a browser session.
- **No cross-attachment pairing policy in the fixture.** `MeshSelfIntersectionOptions`
  supports permitted slot and attachment pairs, but the MCP surface does not
  expose them, so `clip_overlap` is measured with every overlap reported. A
  layered-clothing case would need that option.

## Running

```sh
node --test animator/mcp/tests/standalone-mesh-defects.mjs
```

The checks need only the committed WebAssembly package in
`animator/crates/wasm/pkg`; they never build Rust, install packages or open a
browser.
