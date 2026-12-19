# avengine-animator-runtime

Deterministic clip sampling, pose overlay, forward kinematics, ordered
constraints and modifiers (IK, world transform copy, look-at, rotation limit
and channel copy) and slot resolution for validated animator schema v1/v2/v3
documents. Sampling is read-only:
it never mutates the [`AnimDocument`](../../README.md) and depends only on
`(document, clip?, pose?, active_skin, time_s)`.

## Scope

Implemented in this slice:

- time normalization (clamp for non-looping clips, `rem_euclid` wrap into
  `[0, duration_s)` for looping clips), finite-time rejection;
- base local pose from `Node.local`, named pose overlays, and clip transform
  track overlays (`translation`, `rotation`, `scale`) with clip-mask filtering;
- key evaluation before first / after last / at exact keys, stepped segments,
  linear interpolation, and deterministic normalized cubic Bezier easing
  (monotone bisection to `1e-12` on `s`);
- rotation interpolation in raw radians with no shortest-arc wrapping;
- forward kinematics in arbitrary node array order using `T * R * S` locals and
  `world(child) = world(parent) * local(child)` by default, with independent
  parent rotation and scale inheritance per node (see
  [parent transform inheritance](#parent-transform-inheritance));
- constraints evaluated in document order after clip/pose locals, each
  weighted by its **effective influence** — `enabled ? influence(t) ?? blend :
  0` for the sampled clip, the layer-resolved composite influence under layered
  mixing; a zero
  influence skips the entry; each constraint recomputes world
  transforms before the next one so descendants and attachment matrices use the
  post-constraint pose;
- `ik` solving (conventions below): deterministic analytic two-link solve for
  eligible chains, general CCD fallback with optional pole bias, bounded
  iterations, tolerance stop and componentwise local blend;
- `transform` world-component copy for selected `translation`/`rotation`/`scale`
  flags, local `offset` application and componentwise local blend;
- `look_at`, `rotation_limit`, `copy_transform`, `two_bone_ik`, `foot_lock`,
  `bone_path` and `spring_bone` modifier solvers (schema v2) with the same
  ordered stack, influence weighting and local blend (conventions below);
- slot attachment and draw-order tracks (discrete `<= t` selection), active-skin
  attachment resolution, pivot `bone_world * T(pivot.offset) * R(pivot.rotation)`
  attachment matrices, layer visibility/mask filtering, per-slot `blend_mode`
  propagation, schema v4 slot range clipping (`SlotClip` outlines and
  per-drawable `clip_mask`), and deterministic
  drawable sorting by `(layer array index, effective draw_order, slot array
  index)`;
- serializable request, error, sample and matrix types;
- layered clip mixing (`MixRequest`/`mix`), explicit discrete track policy and
  the deterministic two-clip `crossfade` helper (see below);
- pure playback event emission for clip start and forward absolute-clock
  advance, including multi-wrap looping ordering, non-looping clamping and
  serializable event batches and errors;
- read-only clip retargeting (`retarget_clip`) between compatible skeletons
  with an explicit one-to-one node map and explicit translation scaling (see
  below);
- projected weight-shift authoring (`generate_weight_shift_clip`) moving the
  center of mass between two support points with one body translation track
  (see below);
- pure procedural clip authoring (`generate_breathing_clip` and
  `generate_walk_cycle_clip`) producing editable looping schema v1 clips from
  explicit joint bindings and finite parameters (see below);
- rest-pose mesh binding (`skin_mesh_slot`) resolving weighted mesh vertices
  from a real `Sample` while keeping full animated rendering for later (see
  below).
- sparse clip deformation (`sample_mesh_deform_offsets`) interpolated in
  attachment-local space before the mesh binding pass (see below);
- pose corrective shapes blended by a driver bone's sampled local angle and
  added once on top of keyed deformation (see below);
- read-only triangle defect diagnostics (`diagnose_mesh_triangles`) reporting
  collapsed and inverted triangles in the evaluated mesh draws of one clip with
  bounded findings (see below);
- shared pose defect diagnostics (`evaluate_pose_defects_at`,
  `diagnose_pose_defects`) reporting seam gaps, detached islands, posed
  clipping, inverted triangles and torn hard weight splits from the same
  evaluated weighted geometry, with stable ids and explicit thresholds (see
  below);
- arc-length path sampling (`PathGeometry`) over open and closed line/Bezier
  paths, the `bone_path` and `weighted_path` constraints that place a bone
  chain along one, their keyed `start`/`spacing` placement and their sparse
  keyed knot/handle deformation (see below);
- dependency-ordered `parameter_driver` mapping of one sampled local channel
  onto another, with one writer per parameter and an acyclic writer graph (see
  the constraint conventions below).

Slot attachment resolution reads the effective attachment ID (the selected
track key or `slot.default_attachment`, `None` hiding the slot) and looks it up
in the active skin. Skins own distinct IDs for the same artwork, so an ID that
the active skin does not contain falls back to the attachment with the same
non-empty `name` in that slot; without a match the slot stays hidden. An exact
ID always wins, which keeps a track keyed to the active skin unchanged.

Not implemented in this slice (separate follow-ups):

- document store/revision, WASM/MCP and UI adapters.

## Rest-pose mesh binding

`skin_mesh_slot(document, sample, slot_id) -> Result<Vec<Vec2>, MeshBindingError>`
resolves a mesh attachment's vertices in document space for one sampled pose.
The bind pose comes from `Node::rest`; `Node::local`, named poses and clips
feed the sampled `Sample` world matrices. Weighted vertices use
`W_pose(b) * W_rest(b)^-1` against `A_rest = W_rest(slot.bone) * pivot` and are
invariant when the sampled locals equal the rest transforms. `W_rest` inversion
uses `Affine2::try_inverse` and skips non-finite or singular binds; non-finite
weights are skipped too, and a vertex with no contributing influence falls back
to its rest document point. Unweighted meshes keep the rigid
`attachment_world * v` behavior. Out-of-slot errors distinguish unknown slots,
missing attachments, non-mesh attachments and a missing slot bone. This helper
only computes document-space positions; animated rendering and paint tooling
remain follow-ups.

`mesh_drawables(document, sample) -> Result<Vec<MeshDraw>, MeshBindingError>`
wraps that helper into the render contract consumed by the WASM `mesh_json`
adapter: one entry per visible mesh drawable in the sample's back-to-front
order with `slot`, `attachment`, `source_attachment`, `layer`, `draw_order`,
`asset`, `region`, `positions`, `uvs` and `indices`. `positions` are the helper's
document-space rig-unit points (Y-up, already skinned) and `uvs` are the
attachment's region-relative `0..=1` coordinates, so a renderer must not
re-apply the slot's `attachment_world` or add the region offset. Non-mesh
drawables are skipped and their wire format is unchanged.

The helper also resolves linked meshes: a `linked_mesh` drawable keeps its own
`attachment` identity, `asset`, `region` and pivot while borrowing the source
mesh's vertices, UVs, triangle indices and bone weights. `source_attachment`
names the canonical concrete mesh attachment (equal to `attachment` for a
concrete mesh), so a renderer can group drawables that share geometry and
future deformation code has a stable address. A link whose source is no longer
a concrete mesh of the same slot fails with `MeshBindingError::BrokenLink`.

### Sparse clip deformation

`sample_mesh_deform_offsets(clip, time_s) -> Vec<MeshDeformSample>` resolves
every `Clip.mesh_deform_tracks` entry of one clip. Each `MeshDeformSample`
carries the track's `attachment` id and a dense `offsets` vector parallel to the
mesh `vertices`, with `Vec2::ZERO` for any vertex absent from both keys bracketing
the sample time. Offsets stay in attachment-local rig units, the documented
frame of `vertices` (+X right, +Y up, not pixel-scaled, not Y-flipped), and are
interpolated with the same rules as every other channel: a non-looping clip
clamps to `[0, duration_s]`, a looping clip wraps with `rem_euclid(duration_s)`,
the first/last key holds outside the key range, and inside `[t[i], t[i+1])` the
componentwise parameter is `u = (t - t[i]) / dt` eased by `t[i].interpolation`
(`stepped` holds the left key, `linear` uses `u`, `cubic_bezier` reuses the same
monotone-bisection solver as scalar and vector channels).

`skin_mesh_slot` and `mesh_drawables` add the interpolated offsets to the rest
vertices and only then apply `A_rest`, the pivot and the bone skin matrices, so
an offset is never a document-space delta and never pre-multiplied by the pivot.

Tracks are looked up by the canonical source attachment, not by the drawn
attachment id, because the shared geometry is what the keys were authored
against. A linked mesh therefore deforms exactly like its source in every skin,
keeping the source vertex order, and mixing or crossfading folds the same
per-slot offsets for both. A detached attachment has its own identity and stops
following the source's tracks.
Vertices that no key moves keep their previous result; clips without tracks,
non-mesh drawables and untracked meshes are unchanged, and `Sample` itself
carries no deformation field. A clip mask that excludes a slot also removes
that clip's deformation for the slot, so single-clip sampling and a full-weight
layer resolve identical vertices.

**Snapshot cost per track.** Sampling allocates one dense `Vec<Vec2>` of
`vertices.len()` entries for each resolved track plus a scan of the sparse
entries in the two bracketing keys, `O(V + |left| + |right|)` time and memory
per track and per sampled time. Document storage remains one sparse entry per
moving vertex per key, so a still vertex costs nothing. Tracks resolve in
document array order and are pure functions of `(clip, time_s)`, so repeated and
out-of-order seeks are bit-identical.

**Layered mixing and crossfade.** `mix_with_mesh_deform` and
`crossfade_with_mesh_deform` return the same [`Sample`] as `mix`/`crossfade`
plus dense `MeshDeformOverride` offsets keyed by resolved slot. Each active
layer that admits the slot through its clip mask and layer mask and that either
inherits or selects the slot's resolved attachment contributes its
`clip_mesh_deform_offsets` at its own normalized time: `Override` interpolates
from the running offsets (`current + weight * (layer - current)`), `Additive`
adds `weight * layer` from the zero rest offsets, and a layer without a track
for that attachment contributes nothing. `crossfade` therefore expands to the
same `1 - blend` / `blend` additive weights as its pose channels: endpoints
exactly select one clip's deformation, a missing track only fades the other
clip's offsets, and masks remove a layer's deformation exactly like its
transform channels. The offsets stay attachment-local and are added to the rest
vertices before skinning.
`skin_mesh_slot_with_deform` / `mesh_drawables_with_deform` consume the
already-blended list and never sample `Sample::clip` again, so a composed
sample cannot apply deformation twice and a slot absent from the list stays at
rest. The WASM `mesh_mix_json` and `mesh_crossfade_json` adapters use these
variants, while `mesh_json` and `mesh_angle_json` keep the single-clip path.

**Limits.** The plain `mix` and `crossfade` functions still return only
[`Sample`], which has no deformation field, so callers that need geometry must
use the `_with_mesh_deform` variants. Offsets are keyed by slot because masks
are slot-scoped; a mesh attachment shared by several slots resolves its offsets
per slot.

### Pose corrective shapes

`skin_mesh_slot` also applies the mesh attachment's optional
`corrective_shapes`, so every caller of the shared binding path (`mesh_drawables`,
the `_with_deform` variants and the WASM adapters) gets them for free.
`corrective_shape_weight_deg(driver_deg, from_deg, to_deg)` exposes the scalar
blend for editor previews and tests. Each shape reads its driver node's sampled
`local.rotation_rad` converted to degrees, so the shape follows the composed
pose and never needs a clip channel:

```text
span     = rem_euclid(to_deg - from_deg, 360)
progress = rem_euclid(driver_deg - from_deg, 360) / span
weight   = 0                    when progress > 1
         = smoothstep(progress)  otherwise
```

The arc is directed and wraps through ±180°, so `from_deg: 170, to_deg: -170`
is a 20° arc whose midpoint is `180`. Influence is exactly zero outside the arc
on both sides, so a shape at its start angle is bit-identical to no shape at
all. A driver node missing from the sample, a non-finite angle and a zero-span
arc all resolve to weight `0` instead of an error, because a validated document
cannot contain the last two.

Blended correctives are summed into one dense attachment-local offset vector
and added to the rest vertices after any keyed `mesh_deform_tracks` offsets, in
the same frame and once, so keyed and pose deformation compose without double
application. A mesh with no active corrective keeps the previous
allocation-free path. Composed samples still resolve correctives from their own
pose rather than from `Sample::clip`, so a crossfade or mix applies them exactly
once too.

Correctives are read from the canonical concrete mesh, so a `linked_mesh`
drawable blends its source set once in every skin and a detached copy uses the
set it received at detach time. A link therefore never needs, and never stores,
its own shapes.

### Bend volume measurements

`tests/mesh_volume_preservation.rs` pins the volume behavior of peak
skinning on a synthetic reference bend. The fixture is a straight bar, one unit
long and 0.25 thick, cut into eleven cross-sections at `x = 0.0 ... 1.0` with a
top and a bottom vertex each and two counter-clockwise triangles per bay. A
`root` bone stays at the origin and an `upper` bone bends about the joint
`(0.5, 0)`; the upper weight follows
`w(x) = smoothstep((x - 0.2) / 0.6)`, so `w = 0` at or left of `x = 0.2`,
`w = 0.5` at the joint and `w = 1` at or right of `x = 0.8`. Both translations are
`(0.5, 0)` at rest and in the pose, so the sampled skin map of each vertex is
`p = j + M(w) * (v - j)` with `M(w) = (1 - w) I + w R(theta)`.

The uncorrected case samples the weighted mesh with no deformation track. The
corrected case adds one authored sparse deformation key whose attachment-local
offset is the exact pre-skin solution of a *reference silhouette* that rotates
each cross-section about the joint by its own weighted angle,
`r = j + R(w * theta) * (v - j)`, i.e. what a rotation-blended skin map would
produce. Both cases run through the public `sample`,
`skin_mesh_slot` and `evaluate_mesh_triangles` paths; the expected positions and
areas are hand-derived from `M(w)` and checked against the sampled values to
`1e-12`, while the measured ratios below are asserted to `1e-9`.

Measured at the joint column and over all twenty triangles, with
"area" as the per-triangle ratio against bind and "total" as the summed
absolute triangle area against the bind bar:

| bend | uncorrected joint thickness | uncorrected area min | uncorrected total | uncorrected contour deviation | corrected joint thickness | corrected area min | corrected total |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 30 deg | 0.96593 | 0.78255 | 0.98836 | 0.004259 | 1.00000 | 0.83492 | 0.99866 |
| 60 deg | 0.86603 | 0.48939 | 0.95655 | 0.016747 | 1.00000 | 0.65659 | 0.99466 |
| 90 deg | 0.70711 | 0.19907 | 0.91310 | 0.036612 | 1.00000 | 0.46784 | 0.98806 |
| 120 deg | 0.50000 | -0.01061 | 0.87071 | 0.062500 | 1.00000 | 0.27167 | 0.97893 |

"Contour deviation" is the largest distance from the bind contour landmarks
(all 22 vertices, shared by the sampled mesh and the reference) and is `0` for
the corrected case within `1e-9`. The joint cross-section thins exactly by
`sqrt(det M(0.5))`, and the rigid halves keep thickness 1. The uncorrected mesh
loses its winding on one seam triangle first at a bend of `117.9166` degrees,
found by bisection over real samples between 117 and 118.5 degrees and pinned to
`1e-3`.

**Limitations.** The reference restores bind cross-section thickness, not local
area: bending a thick bar must redistribute area, and the rotation field
compresses the centerline chord, which is why the corrected per-triangle range
still spans `0.835..1.157` at 30 degrees and `0.272..1.604` at 120. At 180
degrees `det M(0.5) = (1 - 2w)^2` is zero, so the joint cross-section collapses
and the exact inverse offset does not exist; the fixture pins that singularity
instead of pretending a correction. `diagnose_mesh_triangles` normalises the
sampled skin determinant into `predicted_area_units2`, so at 90 degrees it
reports a minimum ratio of `0.369588` with no collapsed or inverted findings
even though the bind comparison is `0.19907`; a volume regression must compare
against bind, not against the diagnostic ratio, because the prediction averages
the skin determinant over exactly the triangle's three corner vertices and so
describes a different quantity from a bind comparison. These tests
exercise one symmetric fixture at four angles and do not cover self-intersection,
shear, UV-space distortion, skin-weight authoring changes or any pose-driven
correction, which is implemented separately; do not derive that algorithm from
these numbers.

## Triangle defect diagnostics

`diagnose_mesh_triangles(&AnimDocument, &MeshTriangleDiagnosticsRequest) ->
Result<MeshTriangleDiagnosticsReport, MeshTriangleDiagnosticsError>` samples one
clip on a uniform time grid and reports collapsed and inverted triangles in the
evaluated mesh draws. Each grid sample calls the shared `sample` function once
and then `mesh_drawables`, so clip sparse deformation, weighted rest-pose
skinning, rigid attachment transforms and pose corrective shapes are exactly
the ones a renderer sees, so a corrective that folds a triangle is reported as
an inverted or collapsed defect exactly as a renderer would draw it. The
document is never mutated and no mesh data is cached between calls.

**Grid.** `sample_count` is `1..=512`. A non-looping clip evaluates
`sample_count` evenly spaced times including both ends, so
`sample_dt_s = duration_s / (sample_count - 1)`. A looping clip evaluates
`sample_count` phases over `[0, duration_s)` with
`sample_dt_s = duration_s / sample_count`; the wrapped end is excluded so no
pose is evaluated twice. A single sample evaluates time `0` only and reports
`sample_dt_s = 0.0`.

**Triangle measures.** Per evaluated triangle, in document-space rig units:

- `signed_area_units2` is half the 2D cross product of the three evaluated
  points. `rest_signed_area_units2` is the same measure under the bind pose
  `A_rest = W_rest(slot.bone) * T(pivot.offset) * R(pivot.rotation_rad)`, so an
authored counter-clockwise triangle is positive there.
- `predicted_area_units2` is `|rest_signed_area_units2|` scaled by the mean
  magnitude determinant of the sampled skin map at exactly the triangle's three
  corner vertices, so reordering the triple or editing a vertex it does not use
  leaves the prediction unchanged. For
a weighted mesh that map is `sum_b w_b * (W_pose(b) * W_rest(b)^-1) * A_rest`
  evaluated with exactly the influence rules the skinning pass uses (skipped
non-finite weights, singular binds and missing bones are skipped here too); for
  an unweighted mesh it is `attachment_world`. The prediction carries any
  uniform or anisotropic scale of the rig, so ordinary scaling is never a
  defect.
- `area_ratio` is `|signed_area_units2| / predicted_area_units2`, `None` when
  the prediction degenerates.

**Findings.** A triangle is

- **collapsed** when `area_ratio < min_area_ratio` (default `1e-3`) or when its
  absolute area is at most an explicitly configured `min_area_units2`. If the
  prediction degenerates (a singular skin map, e.g. a scale of zero), only an
  exactly zero area or the explicit absolute floor counts, because the rig
  itself claims no area there;
- **inverted** when it is not collapsed and the sign of `signed_area_units2`
  contradicts the slot's expected winding.

The expected winding comes from the transforms, never from the evaluated
areas: it is `sign(sum_v det L_v)` over the slot's vertices at that sample, so
the authored counter-clockwise list stays expected when the skin map keeps
orientation (`+1`), a slot mirrored as a whole reports `-1`, and a singular or
non-finite sum yields `0` (undefined) where only collapse is reported and
`orientation_undefined_samples` counts it. Consequently

- an intentional global mirror — a negative scale on the slot bone or any of its
  ancestors — reports `mirrored = true` on the slot and produces **no** inverted
  findings, even though every evaluated triangle winds clockwise;
- a single triangle folded over by sparse deformation in an otherwise intact
  mesh is reported as inverted;
- a bone whose own skin matrix has a local negative determinant flips only its
  own vertices, so those triangles are reported as inverted while the rest of
  the slot stays clean;
- a triangle folded exactly onto a line counts as collapsed, not inverted,
  because collapse takes precedence.

**Linked meshes.** The triangle walk resolves each drawable through the same
geometry helper the render contract uses, so a `linked_mesh` is diagnosed
instead of being rejected as a non-mesh. Because a link borrows the source
attachment's triangle indices, both `MeshTriangleGeometry.attachment` and every
issue and slot summary name the canonical source attachment, which equals the
drawn attachment for a concrete mesh. A link that no longer resolves still fails
with `binding` / `BrokenLink`, and it counts as zero triangles in the evaluation
budget until the walk reports it.

**Bounding and determinism.** Findings are appended in
`(sample time, draw order, triangle index)` order and stop at
[`MAX_MESH_DIAGNOSTIC_ISSUES`]; `truncated` marks a shortened list while the
report's `collapsed_evaluations`, `inverted_evaluations`, `triangle_evaluations`
and `skipped_triangles` counts stay complete. One request may evaluate at most
[`MAX_MESH_DIAGNOSTIC_TRIANGLE_EVALUATIONS`] triangles and fails with
`triangle_budget_exceeded` beyond that, which keeps a large mesh over many
samples from running unbounded. A triangle whose indices are out of range or
whose points or areas are not finite is skipped and counted, never reported.

**Reusable evaluation.** `evaluate_mesh_triangles(&AnimDocument, &Sample,
Option<&[MeshDeformOverride]>) -> Result<Vec<MeshTriangleGeometry>,
MeshBindingError>` is the unbounded building block: one
[`MeshTriangleGeometry`] per triangle with `slot`, `attachment`, triangle index,
vertex indices, evaluated `positions`, both signed areas, the prediction and the
slot's `orientation_sign`. It applies no thresholds, so later stretch, shear or
area checks and the MCP analysis adapter can reuse the same numbers. The
`deform` argument follows `skin_mesh_slot_with_deform`: `None` resolves the
sample's own clip, `Some(list)` uses already blended composed offsets.

**Limitations.** This slice reports per-triangle area loss and winding only. It
does not detect self-intersections, per-edge stretch, UV-space area distortion
or tunnels inside an otherwise positive triangle, and
`diagnose_mesh_triangles` always resolves deformation from the request clip
(a composed mix or crossfade caller must evaluate `evaluate_mesh_triangles`
with its own override list instead).

**Errors.** `MeshTriangleDiagnosticsError` is serde-tagged by `kind`:
`unknown_clip`, `unknown_skin`, `unknown_pose`, `invalid_duration`,
`invalid_sample_count`, `invalid_threshold`, `triangle_budget_exceeded`,
`binding` and `sampling`.

## Pose defect diagnostics

This is the shared layer the editor and the standalone MCP server call for pose
quality, so neither grows a second geometry path.
`evaluate_pose_defects_at(&AnimDocument, &Sample, Option<&[MeshDeformOverride]>,
&PoseDiagnosticOptions) -> Result<PoseSampleDiagnostics, PoseDiagnosticError>`
evaluates one pose that was already sampled, and
`diagnose_pose_defects(&AnimDocument, &PoseDiagnosticRequest) ->
Result<PoseDiagnosticReport, PoseDiagnosticError>` samples one clip on the same
uniform grid as the motion and mesh diagnostics and evaluates each pose once.
Nothing in the document is mutated.

Geometry comes from `mesh_drawables_with_deform`, `evaluate_mesh_triangles` and
`mesh_self_intersections`, so weights, sparse clip deformation, corrective
shapes and composed `deform` overrides are the renderer's. Five checks run:

| kind | test | default threshold |
| --- | --- | --- |
| `gap` | bind-coincident vertices of one attachment (within `POSE_SEAM_EPSILON`) whose posed distance grows | `max_gap_units` 0.5 |
| `detached_part` | two triangle islands of one attachment whose centroid separation grows over bind | `max_detachment_growth_units` 0.5 |
| `clipping` | positive-area posed triangle overlap, reusing the permitted-pair options | `min_overlap_area_units2` 0.01 |
| `inverted_triangle` | posed winding against the skin map's expected winding, so a mirrored slot is never inverted | none |
| `unstable_weights` | an edge with a hard weight gradient that also tears | `max_weight_gradient` 1.5 **and** `max_stretch_ratio` 2.0 |

Every finding carries a stable string id built from the kind, the canonical
slot and attachment ids and the affected vertex, island, edge or triangle
indices, plus the sample `time_s`, the measured value and the threshold it
crossed. Ids name a defect location, so the same id repeats on each sample
where that defect holds; pair it with `time_s` for a unique finding.
`PoseDefectCounts` counts every detection even when the finding list was
shortened by `MAX_POSE_DIAGNOSTIC_FINDINGS` (64), and `truncated` marks that.
`healthy` and `PoseDiagnosticReport::healthy` are true only when every
configured check ran and found nothing, which is how a healthy control pose is
expressed.

`PoseDiagnosticThresholds` defaults are documented per field and validated as
finite and non-negative. `PoseDiagnosticError` is serde-tagged by `kind`:
`unknown_clip`, `unknown_skin`, `unknown_pose`, `invalid_duration`,
`invalid_sample_count`, `invalid_threshold`, `binding` and `sampling`.

**Regression.** `tests/pose_diagnostics.rs` runs against
`../mcp/tests/fixtures/mesh-defects/defect_mesh.ron` and pins its measured
baselines and stable ids, including the healthy controls in the same poses.

## Playback events

Sampling stays pure and event-free: [`Sample`] has no event list and
`Sample`ing a pose never emits events. Playback events are exposed separately
as pure functions over the same validated document:

```rust
use avengine_animator_runtime::{advance_events, start_events};
use avengine_animator_schema::ClipId;

let clip: ClipId = "idle".into();
let started = start_events(&document, &clip)?;
let advanced = advance_events(&document, &clip, 0.0, 2.5)?;
```

- `start_events(&AnimDocument, &ClipId) -> Result<EventBatch, PlaybackError>`
  starts playback at absolute time `0.0` and emits every event key whose time
  is exactly `0.0` once. It does not emit duration-end events.
- `advance_events(&AnimDocument, &ClipId, from_s, to_s) -> Result<EventBatch,
  PlaybackError>` advances forward over the absolute half-open interval
  `(from_s, to_s]`. Bounds must be finite with `0 <= from_s < to_s`; equality,
  reversal and negative bounds are rejected with `PlaybackError`.
- `EventBatch { clip, looping, from_s, to_s, events }` and
  `PlaybackEvent { id, payload, occurrence_s, clip_time_s, event_index }` are
  serializable. `occurrence_s` is the absolute playback clock time,
  `clip_time_s` is the source key time, and `event_index` is the key's index in
  `Clip.events`.
- Events are always sorted by `(occurrence_s, event_index)`. Unsorted source
  keys and tied key times therefore produce deterministic stable order.
- Events are never filtered by clip masks or layer visibility.

### Absolute clock, wraps and endpoints

- **Looping clips.** Each event at clip time `e` occurs at absolute times
  `e + k * duration_s` for integer `k >= 0`. An advance emits every occurrence
  in `(from_s, to_s]` across any number of loop wraps in one chronologically
  sorted batch. Start emits the `k == 0` zero-time events once at `0.0`;
  later wraps emit zero-time events once at each `duration_s` multiple. An
  occurrence exactly at `from_s` is excluded (already emitted by the previous
  half-open advance) and one exactly at `to_s` is included, so repeated
  advances and one multi-wrap advance produce identical events without
  duplicates.
- **Non-looping clips.** The effective clock clamps to `[0, duration_s]`.
  `EventBatch.from_s`/`to_s` report the effective clamped bounds. Events in
  `(effective_from_s, effective_to_s]` are emitted once; events exactly at
  `duration_s` are included at the end, and advances after the clamped end
  emit nothing.
- Sampling a looping clip still wraps with `rem_euclid`; playback event
  clock bounds are absolute and never wrap the reported `occurrence_s` or
  `EventBatch.to_s`.

### Limits and errors

`MAX_PLAYBACK_EVENTS` (1,000,000) bounds the events one call may emit. A
looping advance plans all occurrence counts before allocating output; a range
that would emit more than the limit, a non-finite intermediate, or a loop
index beyond the exact `f64` integer range returns
`PlaybackError::AdvanceTooLarge { from_s, to_s, max_events }` with no events
and no silent truncation. An empty clip advances safely without allocation
regardless of range. `PlaybackError::EventLimitExceeded` covers an oversized
start.

`PlaybackError` is serde-tagged by `kind` with variants `non_finite_time`,
`invalid_time_range`, `unknown_clip`, `invalid_clip_duration`,
`invalid_event_time`, `event_limit_exceeded` and `advance_too_large`. Invalid
event key times in a malformed document are rejected explicitly rather than
normalized; validated documents already satisfy the schema ranges.

## Motion diagnostics

Read-only motion diagnostics sample a clip through the shared `sample`
function and return a compact, serializable report:

```rust
use avengine_animator_runtime::{
    MotionDiagnosticsRequest, MotionIssueThresholds, diagnose_motion,
};

let request = MotionDiagnosticsRequest {
    clip: "idle".into(),
    pose: None,
    skin: "default".into(),
    sample_count: 11,
    contact_windows: vec![],
    joint_limits: vec![],
    stretch_tolerances: vec![],
    thresholds: MotionIssueThresholds::default(),
};
let report = diagnose_motion(&document, &request)?;
```

- `diagnose_motion(&AnimDocument, &MotionDiagnosticsRequest) -> Result<MotionDiagnosticsReport, MotionDiagnosticsError>`
  never mutates the input document. The report contains `clip`, `looping`,
  `duration_s`, `sample_count`, `sample_dt_s`, `samples_evaluated`, per-node
  diagnostics, contact sliding diagnostics, joint limit diagnostics, segment
  stretch diagnostics, the bounded `issues` list and its `truncated` flag.
- **Uniform sampling and budget.** `sample_count` is the number of uniform
  grid samples across `[0, duration_s]` inclusive and must be in
  `MIN_MOTION_SAMPLES (3)..=MAX_MOTION_SAMPLES (4096)`. Each grid sample costs
  one shared-sampler evaluation; each contact window adds two evaluations for
  its exact start and end boundaries. A request whose total required
  evaluations exceed `MAX_MOTION_SAMPLES` fails with
  `SampleBudgetExceeded { required_samples, max_samples }` before sampling.
- **World velocity, acceleration and jerk.** For every skeleton node, world
  origins are differentiated per unit time. Velocity uses one-sided
  differences at the first and last grid samples and central differences in
  the interior; acceleration uses central second differences at interior
  samples; jerk is the central difference of that same acceleration series,
  computed for interior samples with an acceleration sample on both sides. The
  document is sampled once, so jerk never adds sampler evaluations. Each node
  reports peak speed (`units_per_s`) and time, component velocity bounds
  (`Vec2Bounds`), peak acceleration magnitude (`units_per_s2`) and time,
  component acceleration bounds, and peak jerk magnitude (`units_per_s3`) and
  time. Ties keep the earliest sample time. The report carries rig units and
  seconds; world translation is in rig units. A three- or four-sample grid has
  no jerk stencil and reports a zero jerk peak at `0.0`; jerk sample times are
  always within `[2 * sample_dt_s, duration_s - 2 * sample_dt_s]`, because the
  ends have no central acceleration sample. A velocity kink appears as a
  two-lobe jerk signature one grid step on either side of the kink, so the
  reported peak time is grid-relative and carries one sample interval of
  timing uncertainty; read it as the spike's neighbourhood rather than an
  exact event time.
- **Path turns.** From the same sampled world origins each node reports
  `path_turn`: the largest single-vertex direction change (`max_turn_rad`,
  radians) and its earliest vertex time, the sum of all single-vertex changes
  (`total_turn_rad`, radians, not wrapped), and
  `corner_ratio = max_turn_rad / total_turn_rad` (dimensionless, `0` when the
  path never turns). Directions come from consecutive nonzero displacements, so
  stationary samples and repeated positions are skipped instead of adding a
  turn or producing `NaN`. A polyline corner aligned with a sample reports its
  full authored angle at any sample rate, while a smooth arc spreads the same
  total turn across its steps; for a uniformly sampled arc the ratio is about
  `1 / (sample_count - 2)`, which makes it the sampling-robust discriminator and
  `max_turn_rad` alone rate-dependent. Angles are invariant under translation
  and uniform scale, but non-uniform scale or a corner falling between samples
  changes the measured maximum. The loop seam is not folded in, so a looping
  path gets no artificial turn at the seam. Only world-origin paths are
  measured, not node rotation or scale, and the minimum three-sample grid has a
  single turn, so max and ratio cannot separate a corner from an arc there. A
  report serialized before this field existed still parses with a zero
  `path_turn`.
- **Loop gaps.** For looping clips the same uniform samples are taken over the
  authored timeline `[0, duration_s]` without wrapping: a private clone of the
  document with only the diagnosed clip's `looping` flag disabled lets the
  shared sampler evaluate the actual authored end at `duration_s`. Each node
  then reports `LoopPoseGap` comparing that end with time `0`: `local_` and
  `world_` translation distances in rig units, rotation magnitudes in radians
  using the shortest angular difference, and scale differences. Non-looping
  clips report `loop_gap: None`. Velocity and acceleration are not polluted by
  the artificial wrap discontinuity; the loop gap quantifies a broken loop.
- **Contact sliding.** Contacts are never inferred from node or slot names.
  Each `ContactWindow { node, start_s, end_s, max_slide_units, target }` is
  explicit; `target` is an optional moving target node and defaults to none.
  The window must reference existing node and target nodes and satisfy finite
  `0 <= start_s < end_s <= duration_s`; `max_slide_units`, when present, must
  be finite and non-negative. Sliding is measured across the interior grid
  samples and the exact start/end samples as the maximum distance from the
  node's origin at `start_s`. Without a target this is the existing world-origin
  measure. With a target, each sample's node origin is first expressed in the
  target node's world frame, so a node moving with the target reports zero
  slide even when both move and rotate in world space. Reports carry node id,
  window index, times, world anchor, target, `max_slide_units`,
  `max_slide_time_s`, `displacement_units`, `max_separation_units`,
  `max_separation_time_s`, `max_tangential_slide_units`,
  `max_tangential_slide_time_s`, tolerance and `exceeds_tolerance`.
  `displacement_units` is the distance between the exact start and end samples
  in the measured frame, so a path that returns to its anchor by the end of the
  interval reports zero displacement while `max_slide_units` still reports the
  excursion. For a target window, relative displacement is decomposed along the
  initial target-to-node normal: `max_separation_units` is the maximum outward
  radial component and `max_tangential_slide_units` is the maximum component
  perpendicular to that normal. Both stay zero for world-anchored windows. Ties
  keep the earliest time.
- **Local joint limits.** Each optional `JointAngleLimit { node, min_rad,
  max_rad }` is explicit and unique per node. Bounds are inclusive radians
  compared against sampled local `rotation_rad` (raw authored local angles,
  not wrapped). Reports carry node id, optional source `constraint`, limits,
  `max_deviation_rad` outside the interval, earliest worst time and angle,
  `violated`, and `violations`: every violating sample in ascending sample-time
  order with `time_s`, `angle_rad` and `deviation_rad`. The existing worst
  summary is unchanged and ties keep the earliest time. `constraint` and
  `violations` default for legacy reports, and stacked authored limits on one
  node stay distinct by constraint id in deterministic document order. After
  these explicit rows, motion diagnostics also appends one row per authored
  `rotation_limit`
  entry from `document.constraints` (deduplicated by constraint id, in
  document order). Authored entries are resolved with
  `effective_rotation_limits_at` per grid sample and compared against the raw
  local rotation entering the constraint stack, so an enforced clamp cannot
  hide an authored violation; disabled, zero-influence and full-turn entries
  never report a violation. Contacts and other metrics are unchanged.
- **Effective rotation limits.** `effective_rotation_limits(document, node)`
  and `effective_rotation_limits_at(document, node, clip, time_s)` read the
  authored `rotation_limit` entries that target one node, in
  `document.constraints` order. Each `EffectiveRotationLimit` carries
  `constraint`, `document_index`, the authored `min_rad..=max_rad`, `enabled`,
  the influence the sampler resolves (`enabled ? influence_track(t) ?? blend :
  0`), `keyed`, `span_inside_one_turn` and `enforced`. Values are authored-space
  radians with +Y up, so a positive rotation turns counter-clockwise; nothing is
  wrapped or mirrored. The fields are orthogonal so every case stays
  distinguishable: `enabled` separates a disabled entry from a key that
  resolves to zero, `span_inside_one_turn` marks a full-turn entry the solver
  skips, `influence` separates a partial blend from a fully applied entry, and
  `keyed` marks an influence read from a non-empty clip curve rather than the
  constant `blend` (so a static read is never keyed). `enforced` is `true` only
  at influence exactly `1.0` inside one full turn, because a partially blended
  entry blends back toward the incoming angle and can still end outside its
  interval. `rotation_limit_accepts(min_rad, max_rad, rotation_rad)` exposes the
  sampler's own acceptance predicate: any `2*pi`-equivalent inside the inclusive
  interval is accepted unchanged. The same reading and predicate are reachable
  from the shipped WebAssembly and automation surfaces through
  `rotation_limits_json` and `animator_inspect { mode: "limits" }`; the editor
  session exposes it as `effectiveRotationLimits`.
  Measured boundaries: an authored endpoint angle is bit-identical and never
  flagged by the diagnostics; a clamp from just outside lands on the endpoint
  within a few ulps and on the branch nearest the incoming raw angle (for
  example `-0.5 - 1e-9` with `-0.5..=0.5` becomes `TAU - 0.5`); a span of
  exactly one full turn passes schema validation while the solver skips it, so
  it reports `span_inside_one_turn = false`; motion diagnostics deliberately
  compare raw authored angles, so a rig that satisfies its limit only through a
  `2*pi` equivalent is reported as a violation there. The reader is a static or
  clip-local description, not a sampled verification: it does not report whether
  a specific pose is inside the interval; motion diagnostics now also appends
  authored entries as described above, while the manual analysis panel still
  supplies its own typed limits.
- **Segment stretch tolerances.** Each optional `SegmentStretchTolerance {
  node, tolerance }` targets one child node and its parent segment at most once
  in request order. The segment is the sampled world-origin distance between
  the child and its parent; the reference is the same distance in the
  bind/rest pose, so animated translations, rotations and inherited scales all
  contribute. `tolerance` is a finite non-negative fractional extension
  (`0.25` allows up to `1.25` times the rest length), and the boundary is
  inclusive. Each row carries `node`, `rest_length_units`, `max_length_units`,
  `max_length_time_s`, `max_stretch` (`length / rest_length - 1`, earliest
  peak), `max_stretch_time_s`, `tolerance` and `exceeds_tolerance`. A root node
  has no parent segment and is rejected; duplicate nodes are rejected too. A
  zero rest reference length is degenerate, so `max_stretch` is `None` and the
  segment never reports `exceeds_tolerance`, avoiding division by zero or
  `NaN` while still reporting the sampled `max_length_units`. Every stretch
  strictly above its own tolerance also emits a `segment_stretch` issue with
  the fractional extension as `value` and tolerance as `threshold`; distinct
  segments keep their distinct thresholds and ties keep the earliest time.
  Legacy requests and reports default the new request and report lists to
  empty.
- **Issues.** `thresholds` is optional and every limit inside it is opt-in;
  an absent limit reports nothing, so `MotionIssueThresholds::default()` keeps
  the metric-only behaviour and old requests keep parsing. Each configured
  limit produces at most one `DiagnosticIssue { kind, severity, node, time_s,
  value, threshold }` per node, carrying the earliest grid time attaining the
  worst value:
  - `foot_slide` reuses an explicit `ContactWindow::max_slide_units` tolerance
    (`value` = observed slide, rig units); contacts without a tolerance and
    inferred contacts never report.
  - `joint_break` compares the sampled parent-child world origin distance with
    the same distance in the bind/rest pose (`joint_break_units`, rig units);
    the root node has no parent segment.
  - `segment_stretch` measures fractional parent-child extension against each
    explicit `stretch_tolerances` entry (dimensionless; `value` is
    `length / rest_length - 1` above that entry's `threshold`).
  - `loop_gap` and `loop_velocity` apply to looping clips only and compare the
    authored end at `duration_s` with time `0` (`loop_gap_units` in rig units,
    `loop_velocity_units_per_s` in rig units per second). The seam is reported
    at `time_s = 0.0`; the wrapped endpoint is never sampled into the seam.
  - `speed_spike` and `rotation_spike` reuse the sampled world series
    (`speed_units_per_s` in rig units per second, `rotation_rad_per_s` in
    radians per second). Angular velocity is the shortest-arc world rotation
    difference per unit time; the loop seam is not folded into the interior
    angles.
  - `jerk_spike` reuses the same sampled acceleration series
    (`jerk_units_per_s3` in rig units per second cubed) and reports the node,
    the earliest grid time attaining the peak and its magnitude. Short grids
    whose peak is zero report nothing, and the threshold must be finite and
    non-negative like the other magnitudes.
  - `ground_penetration` runs only for explicitly listed `ground_nodes` while
    `ground_y_units` is set, and reports the lowest world Y reached (`value`
    below `threshold` = floor); the floor is any finite signed world Y, since Y
    is up and a floor below the origin is negative. The runtime compares the raw
    document Y, since presenting adapters flip Y themselves.
  - `severity` is `error` for a broken explicit authored constraint
    (`foot_slide`, `ground_penetration`) and `warning` for a configured metric
    limit (all other kinds).
  - Findings are bounded by `MAX_MOTION_ISSUES` (64) and ordered by kind, then
    `time_s`, then node id, then the larger `value`; `truncated` is `true` when
    findings were dropped after the cap. Diagnostics remain deterministic: the
    same document and request produce byte-equal issue lists.
- **Errors.** `MotionDiagnosticsError` is serde-tagged by `kind` with explicit
  variants `unknown_clip`, `unknown_skin`, `unknown_pose`,
  `invalid_sample_count`, `invalid_duration`, `sample_budget_exceeded`,
  `unknown_contact_node`, `unknown_contact_target`, `invalid_contact_window`,
  `unknown_joint_limit_node`, `invalid_joint_limit`, `duplicate_joint_limit`,
  `unknown_stretch_node`, `invalid_stretch_tolerance`,
  `duplicate_stretch_tolerance`, `invalid_issue_threshold`, `unknown_ground_node` and `sampling` (wrapping a
  `SampleError`, for example an invalid active constraint). Invalid requests are
  rejected before producing a partial report. Every threshold value must be
  finite and, except `ground_y_units`, non-negative. `ground_y_units` is a
  signed world Y floor: Y is up, so a floor below the origin is negative, and a
  finite negative value keeps the same `value` below `threshold` comparison.
  `ground_y_units` is required whenever `ground_nodes` requests a floor test.

## Aggregated motion report

`aggregate_motion_report` folds already-measured diagnostics into one
deterministic motion-quality report. It is a pure adapter: it never samples a
document and never reruns a check, so callers keep the existing APIs and their
budgets.

```rust
use avengine_animator_runtime::{
    MotionReportRequest, MotionIssueThresholds, aggregate_motion_report,
};

let report = aggregate_motion_report(&MotionReportRequest {
    motion,                                    // diagnose_motion output
    thresholds,                                // thresholds used for `motion`
    frame_rate: Some(24.0),
    mesh: Some(mesh_report),                   // diagnose_mesh_triangles output
    collisions: Some(collision_samples),       // mesh_self_intersections per pose
    balance: Some(balance_samples),            // evaluate_balance_at per pose
    arc_corner_ratio: Some(0.5),
    exceptions: vec![/* declared intentional deviations */],
})?;
```

- **Checks.** Every report carries one `MotionCheckReport` per category in
  this order: `support`, `loop`, `joint_limits`, `smoothness`, `collisions`,
  `mesh_distortion`, `balance`, `arcs`, `ground_penetration`. Motion findings
  map as follows: `foot_slide` is support; `loop_gap` and `loop_velocity` are
  loop; `joint_break`, `segment_stretch` and every
  `joint_limits[].violations` sample are joint limits; `speed_spike`,
  `rotation_spike` and `jerk_spike` are smoothness; `ground_penetration` is
  ground penetration. Mesh triangle issues are mesh distortion,
  `mesh_self_intersections` entries are collisions, an outside
  `BalanceRelation` is balance, and a `path_turn.corner_ratio` above
  `arc_corner_ratio` is an `arc_corner` arc finding. `finding_count` is complete
  per category even when the report-wide list is capped.
- **Availability is not cleanliness.** Each category reports `measured`,
  `not_configured`, `not_applicable` or `unavailable` with a reason. A request
  without a mesh report says `not_configured` for mesh distortion; a
  non-looping clip says `not_applicable` for loop; an empty supplied collision
  or balance series says `unavailable`, because it evaluated no pose; a
  supplied report with sampled poses and no findings says `measured` and zero
  findings. A caller can therefore tell a clean check from a check that never
  ran.
- **Value, unit and severity.** `value` and `threshold` share the finding's
  `units`: rig units, rig units per second or second cubed, radians, radians
  per second, square rig units or a dimensionless ratio. Motion findings keep
  the severity computed by `diagnose_motion` (`error` for an explicit planted
  contact or floor, `warning` for a configured metric limit). Joint-limit
  violations and an outside balance relation are `error`; mesh distortion,
  collisions, arc corners and surplus smoothness are `warning`. A
  `ground_penetration` finding is only produced when an explicit floor and
  ground nodes are configured, and its threshold is that floor.
- **Time, frame and uncertainty.** `time_s` is the earliest time attaining the
  value in the source report. `frame` is `round(time_s * frame_rate)` at the
  requested rate, absent when no rate is supplied, and `affected_frames` is the
  ascending set of frames with a surviving finding. `uncertainty_s` is the
  source grid spacing for sampled checks, `mesh.sample_dt_s` or the supplied
  collision/balance spacing for those checks, and zero for exact loop-seam and
  authored-limit findings. It is the timing resolution of the evidence, not a
  statistical confidence interval.
- **Intentional exceptions.** `MotionReportException` declares a check, an
  optional kind and node, an inclusive time interval, a required reason and a
  `stylization` flag. Matching uses request order and never removes a finding:
  the finding keeps its value and severity and gains an `intentional` match.
  `intentional_finding_count` counts accepted findings in the returned list, so
  a stylized accent stays visible next to unaccepted defects. An exception
  reason cannot be empty and its interval cannot be inverted.
- **Determinism and caps.** Findings sort by time, check order, kind and node.
  At most `MAX_MOTION_REPORT_FINDINGS (256)` are returned and `truncated` marks
  the cap. `source_truncated` is `true` when the motion or mesh report was
  already truncated, so a capped source is never mistaken for complete
  evidence.
- **Validation.** A frame rate must be finite and positive, an arc ceiling must
  be finite in `[0, 1]`, and collision or balance sample times must be finite,
  non-negative and strictly ascending with finite non-negative spacing.
  Otherwise the function returns `MotionReportError` and builds no report.

`reference/motion-quality.test.mjs` remains the browser-free benchmark for the
underlying motion checks. The runtime test `tests/motion_report.rs` reuses the
same `reference/motion-quality` documents, feeds `diagnose_motion` output into
this aggregation, and pins unit, severity, frame, uncertainty, availability,
intentional-exception and cap behavior without editing a fixture.

The WASM adapter wraps this aggregation in `motion_report_json`, which the MCP
`animator_analyze { mode: "report" }` operation and the editor bridge expose
unchanged. The wrapper measures the optional `mesh`, `collisions` and `balance`
inputs from the loaded document on the motion sample grid and passes empty
series when the document has no mesh attachment or support point, so the
availability row names the gap instead of implying a clean check. Unit strings
are the `snake_case` serde spellings (`rig_units`, `rig_units_per_second`,
`rig_units_per_second_cubed`, `radians`, `radians_per_second`,
`square_rig_units`, `dimensionless`) and match
`MotionReportUnits::as_str`.

## Contact and support points

`AnimDocument::contact_points` stores user-defined local points: an `id`, an
optional `name`, a stable `NodeId` reference, a `ContactPointKind` (`contact` or
`support`) and a `local` offset in rig units in the node's local frame. The
runtime resolves them and nothing else; the schema never stores a world
position.

- `contact_point_world(node_world, local)` is the single evaluation rule:
  `node_world.transform_point(local)`. It reuses the shared `Affine2`, so a
  translated, rotated, uniformly or non-uniformly scaled, mirrored (negative
  scale) node maps the offset through its full linear part rather than a
  translation-only shortcut.
- `contact_points_in(document, nodes)` resolves every point against a slice of
  already sampled `NodeSample`s, keeping `document.contact_points` order. Passing
  `sample.nodes` uses the constrained pose; passing `sample_skeleton` output uses
  the authored pose. A point whose node is not in `nodes` fails with
  `ContactPointError::UnknownNode { point, node }` instead of being dropped.
- `contact_points_at(document, clip, time_s)` is the convenience entry point. It
  reuses `sample_skeleton`, so it applies the base pose, clip transform tracks
  and forward kinematics (including the independent `inherit_rotation` /
  `inherit_scale` flags) but stops before the modifier stack, slot and skin
  resolution. It never needs an active skin. Use `sample` plus
  `contact_points_in` when the worlds after constraints matter; `foot_lock` in
  particular can move a node between the two.
- `ContactPointWorld { id, node, kind, local, world }` is the resolved result:
  it keeps the authored `local` offset and the authoring `kind` next to the
  evaluated document-space `world` in rig units, so a consumer can report one
  without re-reading the document. `is_support()` answers the common filter.
- Time normalization is the shared `SampleRequest` rule: clamped for a
  non-looping clip, wrapped into `[0, duration_s)` for a looping one, unchanged
  without a clip. Sampler failures surface as `ContactPointError::Sample`, whose
  `Display` prefixes `contact point sampling failed`.
- Limits: the runtime resolves positions only. Deciding that a world position is
  planted, sliding or supported, matching points across frames and applying
  tolerances remain caller concerns; the existing `foot_lock` constraint and
  `diagnose_motion` contact windows are separate, node-level features. There is
  no hierarchical point inheritance beyond the node transform, no world-space
  pin, and no caching between samples.
- The WASM adapter exposes this entry point as `contact_points_json { clip?,
  time_s? }` (the pair is supplied together or omitted for the authored base
  pose) and the standalone MCP server reaches it through `animator_inspect {
  mode: "contact_points" }`; both return `{ id, node, kind, local, world }`
  entries without changing the revision.

## Parent transform inheritance

Each `Node` carries two independent booleans. Both default to `true`, are
omitted from RON/JSON while true, and reproduce the legacy behavior exactly:

- `inherit_rotation`: include the parent's world rotation in this node's world
  orientation.
- `inherit_scale`: include the parent's world scale, including reflection, in
  this node's world transform.

With both flags true, `world = parent_world * local` is used verbatim, so
sheared or otherwise unusual parent matrices keep their exact legacy result.
When either flag is false the parent's linear part is decomposed the same way
as `copy_transform` world rotation/scale (`decompose_world`: `+X` column norm,
`atan2(m21, m11)` and the signed determinant ratio), the disabled component is
replaced by identity, and the node is composed as
`T(parent.translation) * R(inherited rotation) * S(inherited scale) * local`.
The node origin therefore always rides on the parent's world translation;
the flags only filter the orientation/scale contribution. A parent with a zero,
singular or reflected scale decomposes to finite values, and a composed result
that is still non-finite falls back to the full `parent_world * local` product
rather than emitting NaN. Detection of `inherit_rotation: false` and
`inherit_scale: false` combinations is covered by
`runtime/tests/inheritance.rs` for nested nodes, non-uniform and reflected
scale, and zero-scale parents.

`inherited_parent_frame(parent_world, node)` is the single shared definition of
that filtered frame and `compose_world(parent_world, node, local)` is the single
shared composition on top of it. Every consumer uses them: forward kinematics,
the analytic two-link IK, the general CCD `rotate_joint_toward` step, the `ik`,
`transform`, `look_at`, `copy_transform`, `two_link_ik`, `foot_lock`,
`bone_path` and spring solvers (through `SolveContext::parent_world`), the mesh
rest/bind chain (`node_rest_world`), the motion rest origins and automatic mesh
weighting in the `document` crate. A constraint therefore solves in the frame
the node actually inherits; opting out of the parent rotation or scale no longer
moves a solved node, its bind pose or its auto-assigned weights.
`runtime/tests/inheritance_constraints.rs` pins the shared semantics, the world
positions solved under independent flags, bind consistency at the bind pose and
the unchanged default (`parent_world * local`) behaviour.
`runtime/tests/inheritance_flags_focused.rs` adds the flag-specific cases for
`spring_bone` document-space equilibrium, a `bone_path` chain, the filtered
`foot_lock` pin and corrective mesh rest binding.

Layered mixing and retargeting reuse the same forward kinematics and are
unaffected. World-space directions handed to the solvers (`pole`, spring
gravity, `look_at` targets) stay in document space; only the parent frame they
are converted into is filtered.

`reparent_local(world, new_parent_world, node)` builds the local transform that
keeps a node's world when it moves under a new parent. It filters the new parent
through `inherited_parent_frame`, inverts it, and decomposes the result with
`affine_to_transform`, which returns `None` for a singular frame or a matrix
that would need shear. The accepted round-trip error is
`AFFINE_TRS_TOLERANCE = 1e-9` scaled matrix units, so the `document` crate rejects
an unrepresentable reparent instead of writing an approximation. The document
command uses `sample_skeleton` (base pose and clip tracks before constraints) and
`rest_skeleton` (the bind hierarchy) to read the world poses it must preserve;
both stop before slot/skin resolution and never require an active skin.

### Reparenting reference frames

The `document` crate's `set_node_parent` command preserves the moved node's
world at its base pose, its bind pose and every transform-key time in each
unmasked clip of the moved node, its whole subtree, its old ancestor chain and
the new parent's ancestor chain. At those times it writes translation, rotation
and scale keys (creating a track when the clip only animated an ancestor), so
sampling at a reference time is exact. Interpolation between reference frames
is not re-solved, constraints run afterwards and are not inverted, and named
poses are not reference frames, so those cases can move the node away from its
old world while the new parent animates. A clip whose mask excludes the moved
node cannot animate it and is skipped. The regression coverage lives in
`document/tests/reparent.rs`, which measures matrix-entry errors below 1e-12 for
transformed, uniformly scaled parents and independent inheritance flags,
covers ancestor-only and descendant-only clips and JSON/RON persistence, and
checks atomic cycle, singular/shear rejection and one-step undo/redo. A slot
range mask's polygon is bone-local, so resolution multiplies it by the sampled
world of its own bone; reparenting that bone leaves the world-space outline
unchanged, which the same fixture checks against the v4 mask document.

## Constraint conventions

All constraint math is deterministic and platform independent.

- **IK chain and axis/end convention.** `chain` is non-empty and ordered
  root-to-tip. Every consecutive pair must be a direct parent-to-child edge
  (`chain[i].parent == chain[i - 1]`); the first chain node may be any skeleton
  node (its parent world is the fixed chain base). The chain end effector is the
  tip node's origin plus `length.unwrap_or(0)` along the tip node's local `+X`
  axis: `world(tip) * (length, 0)`. The IK target point is the `target` node's
  world origin. Rotations stay counter-clockwise in radians; node local
  transforms keep `T * R * S`.
- **Analytic two-link solve.** A chain of exactly two nodes is solved
  analytically when its scales and geometry are non-singular (positive uniform
  base scale, positive arm `+X` scale, non-zero offset and tip length, and an
  invertible base parent world). In the base parent space the first link runs
  from the base joint origin to the next joint with direction `base rotation +
  atan2(offset.y, offset.x)` and length `base_scale * |offset|`; the second
  link extends along the tip node's local `+X` axis with direction `base
  rotation + tip rotation` and length `base_scale * tip_scale.x *
  length.unwrap_or(0)`. The solve returns the exact target position within the
  reachable annulus, and deterministic best-effort extension or folding outside
  it. Solved rotations are placed on the nearest `2*pi`-equivalent branch to
  the incoming locals before blend. When `pole` is present, the elbow branch is
  selected on the document-space pole side of the base-target line (inverse-
  transformed into base parent space); otherwise the incoming elbow side is
  preserved, with a deterministic positive-side tie and the same `1e-9` on-line
  tolerance as the `two_bone_ik` solve: a pole within rounding noise of the line
  is treated as on it, so it cannot pick a branch from its own float error.
  Ineligible or singular chains fall back to CCD.
- **CCD fallback and iterations.** One CCD iteration is one pass rotating chain
  joints from tip to root. For each joint, the current end and target points are
  converted into the joint's parent space with the inverse parent world matrix,
  then the local rotation is advanced by the wrapped `(-pi, pi]` angle difference
  around the joint origin. This is exact under arbitrary parent rotation/
  translation and non-uniform scale. For the CCD path the solver stops before
  the first pass or after any full pass when end-to-target distance is `<=
  tolerance`, and never runs more than `iterations` passes; `iterations == 0`
  performs no solve. Coincident points contribute zero rotation; singular parent
  matrices are skipped without producing NaN. The analytic path likewise leaves
  an already-within-tolerance pose unchanged and runs only when `iterations > 0`.
- **Pole bias for CCD.** When `pole` is present on the CCD fallback and the
  chain has at least two nodes, before CCD iterations each parent joint is seeded
  once so its next chain child-origin direction points toward the document-space
  pole from that joint. CCD then converges from the pole-biased pose; the pole
  is a deterministic starting bias there, while the analytic two-link branch is
  selected directly on the pole side.
- **IK blend.** Solved chain locals are blended with the pre-constraint locals
  componentwise (`translation`, raw `rotation_rad`, `scale`) by the entry's
  effective influence.
- **Transform copy.** `translation` copies the target world origin into the
  node's parent space. `rotation` copies the target world rotation
  (`atan2(m21, m11)`) minus the node parent's world rotation. `scale` copies
  target world scale (column-`+X` norm and signed determinant ratio) divided by
  the parent's world scale. Unselected local components stay unchanged. `offset`
  is then applied in the node's local space componentwise (translation added,
  rotation added, scale multiplied), and the result is blended from the
  pre-constraint local by the entry's effective influence. World rotation/scale
  decomposition is exact
  for TRS/similarity hierarchies and deterministic for sheared parents.
- **Invalid chains.** Non-contiguous, reversed, duplicate or unknown IK chain
  nodes return `SampleError::InvalidConstraint { constraint, reason }` instead
  of panicking or producing non-finite values.
- **Effective influence and the ordered stack.** Constraints run once, in
  document array order, after the pose, the clip transform overlay and the
  additive angle offsets (and, for `mix`/`crossfade`, after every layer weight
  is combined). The effective influence of one entry while sampling a clip is
  `enabled ? influence_track(t) ?? blend : 0`, where `t` is the clip's
  normalized sample time; a keyed `Clip.influence_tracks` entry therefore
  **replaces** the constant `blend` rather than multiplying it, so a legacy
  `blend == 0` constraint still applies where its keys are non-zero. Key values
  use the same stepped/linear/cubic Bezier evaluation as transform channels and
  the sampled value is clamped to `0..=1`, because Bezier easing may overshoot
  the key values it interpolates. Layered mixing resolves the analogous
  composite value from each layer's curve at its own normalized time (see
  [layered mixing](#layered-mixing)). `enabled == false` is always `0`; an entry
  whose influence samples to exactly `0` is skipped entirely, before its kind is
  dispatched, so a zero-influence `spring_bone` costs no replay work. Each entry
  recomputes forward kinematics before it runs, so a later entry sees every
  earlier entry's result in document order, and each candidate local is blended
  from the pre-entry local by that entry's influence. A looping clip wraps a
  sample at exactly `duration_s` to `0` before the curve is evaluated, so a key
  authored at the clip end is reached only by a non-looping clip (or sampled
  just below the end).
- **Look-at.** The `target` point is transformed into the node's parent space
  (`inverse(parent_world)`), the aim direction is that point minus the node's
  local translation, and the candidate local rotation is `atan2(direction) +
  offset_rad` placed on the nearest `2*pi`-equivalent branch to the incoming
  local. When `max_angle_rad` is present the magnitude of that local rotation is
  clamped into `-max_angle_rad..=max_angle_rad`. A zero-length or non-finite aim
  direction, or a singular parent world, leaves the node unchanged instead of
  producing NaN.
- **Rotation limit.** The local rotation is clamped into `min_rad..=max_rad`
  (validation bounds the span to at most one full turn). A rotation that already
  has a `2*pi`-equivalent inside the range is kept bit-identical, so values
  near `+-pi` and raw multi-turn values need no special case; a rotation outside
  every allowed equivalent is clamped to the range endpoint reachable with the
  smaller angular change and then placed on the nearest `2*pi`-equivalent branch
  to the incoming local.
- **Channel copy.** `copy_transform` uses the v1 `transform` world conventions:
  `translation` copies the source world origin into the target's parent space,
  `rotation` copies the source world rotation minus the target parent's world
  rotation, and `scale` copies the source world scale divided by the target
  parent's world scale. Each `CopyCoefficients` field is an independent channel
  weight in `0..=1` between the incoming local value (`0`, untouched) and the
  fully copied value (`1`, exact copy). A singular parent world leaves the
  dependent channels untouched and a non-finite channel result keeps the
  incoming local value for that channel.
- **Two-bone IK.** `two_bone_ik` solves `root -> mid -> tip` toward the
  `target` node's world origin and writes only the `root` and `mid` local
  transforms, so `mid` must be the direct child of `root`, `tip` the direct
  child of `mid`, and `target` outside the chain (several of which document
  validation already rejects). The end effector is the tip bone end
  `world(tip) * (length.unwrap_or(0), 0)`. In the root parent space the first
  link runs from the root origin to the mid origin and the second from the mid
  origin to the tip bone end, with lengths
  `root_scale * |mid.translation|` and
  `root_scale * mid_scale * |tip_translation + R(tip) * S(tip) * (length, 0)|`
  and directions `root rotation + atan2(...)` and `root rotation + mid rotation
  + atan2(...)`. Inside the reachable annulus the solve is exact. The elbow
  branch follows the document-space `pole` side of the root-target line when a
  pole off that line exists, otherwise the incoming elbow side with a
  deterministic positive-side tie. "Off that line" is a sine-based test: a
  pole whose perpendicular distance from the root-target line stays within
  `1e-9` of `|root-target|` times its own distance from the root counts as on
  the line, so rounding noise in a near-collinear pole cannot pick a branch.
  The same tolerance applies to the incoming elbow, and because both rules use
  it, a pole on the line behaves exactly like no pole at all. At full extension
  and at the tightest fold the elbow collapses onto that line, so the tip still
  reaches the target but the chosen side has no visible effect until the target
  leaves the line again. The extension comparison carries a `32 * f64::EPSILON`
  fraction of the rest reach, because `distance` and
  `first_length + second_length` are assembled from different rounded
  operations and an exactly extended chain can compare a few ulps short of its
  own reach; without that allowance the near-singular triangle would turn the
  rounding into an elbow sweep of `sqrt(ulp)` scale (`2.6e-8` rig units in the
  document switch fixture). A target a nanometre inside the reach is still a
  real bend and is solved as one, and a pole on the other side of a bent chain
  still selects its own branch. Solved rotations are placed on the nearest
  `2*pi`-equivalent branch to the incoming locals and both candidates are
  blended from the pre-entry locals by the entry's influence. A singular parent
  world, a non-uniform local scale on the root or mid joint, and degenerate
  link lengths leave the chain unchanged. An invertible non-uniform parent
  world is supported: the solve runs in the root parent space, so the
  parent-space reach stays exact and the world-space link lengths can depend on
  direction.

  `stretch_limit` and `squash_limit` optionally make the chain squash and
  stretch instead of stopping at the rest links. Each is a fraction of the rest
  reach: when the target is farther than `first_length + second_length` the
  solve asks for a uniform chain scale `distance / rest_reach`, and when the
  target is closer than `|first_length - second_length|` it asks for
  `distance / rest_min_reach`; that request is clamped into
  `1 - squash_limit ..= 1 + stretch_limit`. The scale multiplies both axes of
  the root local scale, so the chain stretches or squashes uniformly (no volume
  preservation), link directions stay analytic and every returned link length
  is the rest length times that scale. Inside the rest annulus the scale stays
  exactly `1`, so reachable targets never change the incoming scale. Without
  limits, or with limits and a target beyond the bounded reach, the chain
  extends or folds at the bounded lengths and no link exceeds the configured
  scale. `stretch_limit` must be finite and non-negative; `squash_limit` must
  be finite and within `0..1`.
- **Two-bone IK/FK switching.** The document commands
  `switch_two_bone_ik_to_fk` and `switch_two_bone_fk_to_ik` reuse this solver
  and the influence resolution described above. IK to FK bakes the sampled
  `root` and `mid` locals and steps the entry's per-clip influence off; FK to IK
  places the target node on the FK tip bone end and steps the influence back
  on. Both re-sample the requested frame with the shared sampler and reject the
  edit when the chain's world root, mid and tip origins or the tip bone end
  move more than the document crate's `TWO_BONE_SWITCH_TOLERANCE`, so the
  documented tolerance is enforced, not merely asserted. A bounded stretch or
  squash target still bakes the sampled scale, and a switch writes only the
  requested frame, so neighbouring frames keep their samples. See the
  [document crate guide](../document/README.md) for the full command contract.
- **Foot lock.** `foot_lock` holds a node's world origin at the document-space
  `anchor` while the sampled clip-local time falls inside a half-open
  `start_s..end_s` window (inside from the start until, not including, the end).
  The windows are resolved from the same normalized clip time the influence
  curve uses, so a looping clip re-pins the same windows every wrap; an entry
  sampled without a clip is inactive rather than an error, and the same holds
  under layered mixing. Where the foot has a grandparent and parent the pin is
  the same analytic two-link solve with the grandparent and parent rotating and
  the foot's own local transform untouched, so `|parent.translation|` and
  `|foot.translation|` are preserved exactly and the origin lands on the anchor
  without stretching. With only a parent, that parent rotates so the foot origin
  points at the anchor on its fixed radius. Unreachable anchors extend or fold
  the fixed links as far as they allow, and a root foot, singular parent world,
  non-uniform joint scale or zero-length link leaves the pose unchanged. When
  the foot's parent opts out of the parent rotation or scale, its local
  transform lives in a filtered frame and the legacy two-link product no longer
  describes the document-space foot origin; that pose is then solved directly
  in the frames the chain actually inherits, so a reachable anchor is still
  pinned exactly and a filtered chain folds only as far as its real degrees of
  freedom allow.
- **Bone path.** `bone_path` pins a contiguous root-to-tip chain to an authored
  open or closed path, with joint `i` at arc length `start + i * spacing` rig
  units. Both channels are written: the joint's world origin becomes the
  sampled position and its world rotation becomes the sampled unit tangent's
  angle (`atan2(tangent.y, tangent.x)`), so the chain follows the shape and the
  direction of travel. `spacing` must be positive and `start` finite (any sign
  is legal), both checked by document validation as well as at sampling time.
  - **Clamp and wrap.** An open path clamps every distance into `[0, length]`,
    so joints past the end stack on the last point with the end tangent; a
    closed path wraps with `rem_euclid`, so a chain can keep walking around the
    loop and a joint at exactly `length` samples the start again.
  - **Chain order.** Each joint is solved against the world its parent has
    after the earlier joints of the same chain were placed inside this pass, so
    a transformed parent above the chain root (rotation, translation, scale) is
    fully removed before the local translation is written, and the chain stays
    consistent within one entry. Document validation requires each node after
    the first to be the direct child of its predecessor and rejects duplicate
    nodes; the runtime repeats that check and reports
    `SampleError::InvalidConstraint`.
  - **Tangent mode does not stretch.** `mode` defaults to `tangent`, where only
    local translation and rotation change; every local scale, every sampled
    shear and every bone `length` is preserved. Solved rotations land on the
    nearest `2*pi`-equivalent branch to the incoming local, reduced by
    `atan2(shear.y, 1)` so a sheared joint still points along the tangent.
  - **Chain-scale mode (`"chain_scale"`).** The opt-in mode keeps the chain's
    authored segment lengths instead: the root joint is pinned to the first
    sample and every non-terminal bone rotates and scales until its tip reaches
    the next sampled point. Its child offset already resolves the authored
    local offset, shear included, in the parent frame, so one extra length
    factor applied to both local scale axes and a rotation that turns that
    offset onto the sampled chord spans the point exactly, while solving inside
    the parent frame keeps an inherited ancestor scale from compounding. The terminal bone has no next
    sample, so it keeps its sampled scale and follows the path tangent at its
    own distance. A coincident next sample, a zero authored offset, a mirrored
    scale (whose sign is kept) and a singular parent frame fall back to the
    sampled transform instead of producing a non-finite result. Because the
    field is serde-defaulted and omitted from output when tangent, documents
    authored before the mode existed sample and round-trip byte-identically.
  - **Failure.** An unresolvable path (non-finite points, empty or fully
    zero-length path, too many segments or knots), a non-positive or non-finite
    `spacing`, a non-finite `start`, a singular parent world or a non-contiguous
    chain is an invalid constraint. Sampling is a pure function of the resolved
    path and the incoming pose, so repeated evaluation of one document at one
    time is bit-identical.
- **Weighted path (schema v6).** `weighted_path` seats the same contiguous
  chain on a path whose start, Bezier control and end points may be driven by
  weighted skeleton bones. Each point maps its authored document position
  through every influence's bind-local frame, `world_pose(node) *
  inverse(world_rest(node))`, and sums the results weighted by the normalized
  `weight`; the bind pose therefore reproduces the authored curve exactly.
  Singular or non-finite contributions are skipped and the remaining weights
  renormalize, and a point with no usable influence keeps its authored
  position. The **live curve is resolved before the chain is placed**, then
  the same arc-length placement, clamping, wrapping, chain-order and
  no-stretch rules as `bone_path` apply. Document validation rejects any
  driver that is a chain member or a descendant of one, because the live
  curve would otherwise depend on the pose this constraint writes. The same
  opt-in `mode` field selects tangent (the default) or `chain_scale`
  placement, with the identical span, terminal and fallback rules.
- **Keyed path placement (schema v8).** `Clip.path_tracks` keys one path
  constraint's `start` and `spacing` on the clip clock. Each channel is an
  ordinary continuous scalar channel, so it holds before its first key and
  after its last one; a channel without keys keeps the constraint's authored
  constant, and a constraint without a track samples exactly as before. Both
  values are resolved **before** the path is sampled: `spacing` first, then
  `start`, and the solved distances are the ones the constraint pass uses, so
  an open path still clamps a keyed distance and a closed path still wraps it
  with `rem_euclid`. The temporal driver is the sampled clip and its
  clip-local time, which is the source time after any clip time map, so
  direct seeking, looping and retiming all read the same keys. A keyed
  `spacing` is sampled with the segment interpolation clamped into the closed
  interval its two neighbouring keys span, so a cubic ease cannot overshoot a
  positive spacing to zero or below and a validated document always samples.
  `start` interpolates like any other scalar and may be any finite value.
  Layered `mix` and `crossfade` resolve the track from the highest-order
  active layer's clip and local time — the same temporal driver the
  `foot_lock` windows and the `spring_bone` replay use — and the constraint
  pass still runs once over the composite influence table.
- **Keyed path deformation.** A path track may also carry a sparse `deform`
  block whose keys displace individual authored points of the curve itself: the
  start, every Bezier control point and every end point, in that authored order.
  `PathDeformKey::offsets` lists only the moving points, so a key costs one entry
  per moving knot or handle and an absent point has a zero offset there. The
  offset is a document-space displacement in rig units and is added to the
  **live** point: for `bone_path` that is the authored point, and for
  `weighted_path` it is the point after its normalized influence average, so a
  deformation is independent of which bones drive the curve. Keys are ordinary
  continuous channels that hold before the first and after the last key and ease
  per segment, and they are resolved on the same clip-local source time as the
  keyed placement. Because the offset is applied to the live curve before arc
  length resolution, a moved knot or handle changes both the sampled position
  and the curve's total length, and `start`, `spacing` and `chain_scale` then
  apply to the deformed curve. `clip_path_deform_offsets` and
  `sample_path_deform_offsets` expose the interpolated offsets to consumers that
  need them without sampling a chain; a track without a `deform` block behaves
  exactly like the v8 placement track and keeps the authored rest curve.
- **Spring bone.** `spring_bone` integrates a damped point mass whose rest
  position is the node's **unconstrained** animated world origin — the pose from
  node defaults, the named pose, the clip transform overlay and the caller's
  angle offsets, with no constraint pass. The node's own animation and every
  inherited parent transform therefore drive it, including parent rotation,
  translation and scale, and that holds even when `history.samples` is empty.
  `stiffness` is `omega^2` (`omega = min(sqrt(stiffness), 30)`), `damping` is a
  damping ratio in `0..=1` (`2 * damping * omega`), `gravity` is a document-space
  acceleration and `max_offset` bounds the displacement in the node's parent
  space. `mass` is the integrated point mass in kilograms: finite and strictly
  positive, `1.0` by default and omitted on the wire at that default. The
  acceleration is `(stiffness * lag + mass * gravity - damping_force) / mass`,
  so `mass = 1` reproduces the original unit-mass replay exactly and a heavier
  mass responds more slowly for the same force while settling farther under the
  same `gravity` acceleration. Only local
  translation changes; the node keeps its authored rotation and
  scale. The solving rules:
  - **Bounded fixed-step replay.** Exactly `history.capacity` steps of `1/60 s`
    end at the sampled time, integrated with semi-implicit Euler under the
    `omega * dt <= 0.5` bound, so no stiffness can make the replay oscillate or
    diverge. Nothing is cached between calls: the offset is a pure function of
    the document and the time (and of the clip phase for a looping clip), so
    random access, repeated evaluation and reverse seeking are identical.
  - **Loop seam with different endpoint poses.** The replay stays a pure
    function of the requested time when the looping clip's start and end poses
    differ, so a direct seek and sequential playback agree bit for bit at the
    same `f64` and `duration_s` wraps exactly to time zero. Only representational
    rounding separates the two sides: `rem_euclid` of a time recomputed through
    a whole-period shift can move a replay instant by one ulp across the
    authored seam, and the lag is then legitimately measured against the target
    on the other side of that seam. Continuity is never forced. With a matching
    start and end pose the same whole-period shifts are invariant instead: all
    `121` frame times stay within `2.3e-15` under `+1`, `+2`, `+3` and `+5`
    periods, so the replay carries no live state between loops. The
    discontinuous fixture differs on `24` of those `121` frames under `+3.0`
    (up to `4.4e-2`) and none of those differences survives a repeat at the same
    `f64`; they are the authored jump, not drift at an equivalent frame.
  - **Authored history.** The seed is the latest `history.samples` entry at or
    before the window origin, taken as that sample's `offset` and `velocity`
    transformed into world space through the parent's linear part. An empty
    history, or one entirely older than the window, seeds a rest spring; the
    buffer is a seed for the replay, never a live cache.
  - **No recursive evaluation.** The drive signal never re-enters
    `apply_constraints`, so a spring cannot recurse into itself and cannot
    observe a later entry. Earlier entries are honoured because the solved offset
    is added to the node's current local translation.
  - **Overlapping parent→child chain.** A `spring_bone` entry whose target node
    has a *nearest strict ancestor* that also owns a `spring_bone` entry is a
    downstream link of that earlier entry. The link is structural and decided
    by document order, so sampling stays a pure function of the document and the
    sampled time: only the nearest ancestor `spring_bone` node is a candidate,
    and only an entry that already solved *earlier in this pass* can feed it. A
    spring therefore reads exactly one upstream record and never a later entry.
  - **What the link adds.** A solved entry records its mass's world displacement
    at each of its own replay instants (`capacity + 1` points) and a downstream
    entry adds that interpolated displacement, clamped to the recorded range, to
    the world origin of the upstream node and all its descendants before every
    replay step. A spring only changes its node's local translation and never its
    linear part, so inheriting the displacement through those world origins is
    exact and needs no extra forward pass. Each link therefore costs exactly one
    bounded replay: the pass is `springs * (capacity + 1)` forward passes with or
    without chains, never `capacity ^ depth`.
  - **Individual lag.** Each link keeps its own `stiffness`, `damping`, `mass`,
    `gravity` and `max_offset`, and those parameters alone decide how far that
    link trails the feed it receives. Identical parameters down a chain are a
    resonant case — the parent's decaying lag drives the child at the child's own
    natural frequency, so the child can peak later than its parent and reach its
    own `max_offset`. Chains should stagger the lag root→tip (softer/faster at the
    root, softer and shorter-travel toward the tip); the per-entry clamp keeps
    every result bounded and finite in any case.
  - **What preserves the standalone result.** A spring with no ancestor
    `spring_bone` node is unchanged byte for byte, because its feed is absent.
    Two springs on unrelated branches neither feed nor disturb each other. A
    link whose upstream entry is disabled, samples to zero influence at this time
    or kept an invalid parameter set has no record, so its child stays standalone
    rather than reaching past it. An upstream entry ordered *after* the child
    cannot be observed. Records are kept only for nodes a later entry links to,
    capped at 64 tracks and 8192 points per pass and bounded by the schema
    `1..=256` capacity, so no chain grows its history or its cost without limit;
    a chain past the cap falls back to standalone links, never to a longer
    replay.
  - **No-clip and mix semantics.** Without a clip the drive is the constant
    animated pose, so the node settles on the analytic equilibrium
    `mass * gravity / stiffness` instead of sampling a moving lag; under layered
    mixing the same rule applies, because a composite pose has no single clip time.
    The result stays time-independent there, so `mix` remains deterministic.
  - **Stretch and stability.** The mass is held inside `max_offset` in parent
    space, outward radial velocity is removed on that boundary, velocity is
    rate-limited to `4 * omega * max_offset` and non-finite intermediate values
    keep the incoming local. Link length and scale are never modified and no
    intermediate value reaches the sample.
- **No unsupported v2 kind.** Every schema v2 constraint kind now has a solver,
  so ordinary sampling cannot return `SampleError::UnsupportedConstraint`;
  disabled entries and entries whose influence samples to zero stay inert.
  `retarget_clip` accepts an enabled source stack only when every enabled entry
  is provably inert on that clip (a baked clip's zero keys) and still rejects
  an enabled target stack with its own `RetargetError::UnsupportedConstraint`.
- **Parameter drivers (schema v3).** `parameter_driver` maps one local channel
  of `driver` onto one local channel of `target`, where a channel is
  `translation_x`, `translation_y`, `rotation`, `scale_x` or `scale_y`. The
  driver value is the *current sampled local* — `Node.local`, a named pose, the
  clip overlay and any earlier driver already applied — so keyed sources drive
  through the same interpolation every other consumer sees; it is never a rest
  pose or a world-space quantity. With `span = driver_to - driver_from` (finite
  and non-zero), `progress = ((value - driver_from) / span).clamp(0, 1)` holds
  at both ends rather than extrapolating, and the target channel is set to
  `target_from + progress * (target_to - target_from)` before the usual
  componentwise blend by the entry's effective influence. Every other component
  of the target transform is unchanged, and a driver whose channel value or
  mapping is non-finite fails with `SampleError::InvalidConstraint`.
  - **Order.** Drivers run before the document-ordered constraint stack, and
    among themselves in dependency order (each writer before its consumers,
    independent entries in document order), never in array order. A multi-hop
    chain such as `a.rotation -> b.translation_x -> c.rotation` therefore
    resolves in one pass, and reordering the array cannot change the sample.
  - **Total by construction.** Validation guarantees one writer per driven
    parameter and an acyclic writer graph, so evaluation never iterates. A
    document that skipped validation is still re-checked when the plan is built
    and fails with the same actionable message (`... form a cycle: a.rotation ->
    b.translation_x -> a.rotation`) instead of looping.
  - **Legacy.** A document without a `parameter_driver` entry builds an empty
    plan, so the pre-driver sampling path is byte-for-byte the one earlier
    releases produced.

## Slot range clipping

Schema v4 documents may declare `slot_range_masks`: one `bone`-relative polygon
clipped over the inclusive slot run `range.first ..= range.last` in
`AnimDocument::slots` order, with optional `invert`. The schema rejects reversed
ranges, unknown bones or slots, fewer than three points, non-finite points and
overlapping ranges, so one slot is clipped by at most one mask.

Sampling resolves these masks after forward kinematics. `Sample::slot_clips`
holds one `SlotClip { id, bone, range, invert, polygon }` per mask in document
order, with `polygon` already transformed by the mask bone's sampled world
matrix. That matrix is the ordinary sampled world transform, so a mask bone whose
`inherit_rotation` or `inherit_scale` is `false` keeps its outline out of the
parent's rotation or scale exactly like any other node, while its position still
follows the parent origin. Every `SlotSample` and `Drawable` whose slot order falls inside a range
carries that mask id in `clip_mask`; slots outside every range carry `None`.
Clipping never hides a slot: `visible`, attachment resolution and draw order are
unchanged, so a renderer applies the outline as a clip path and keeps the
original drawables. `slot_clips` and `clip_mask` are skipped when empty or
absent, so samples of v1 to v3 documents serialize exactly as before.

Previews and video export consume this one sampled result, so both must apply
`clip_mask` with the same path (including `invert`) when drawing a drawable; no
separate sampling or export-only clipping path is needed. Slot range masks are
independent of the node/slot selection `Mask` used by clips and layers.

Schema v9 documents may additionally key a mask per clip in `clip_tracks`:
the last key at or before the sample time supplies a stepped `active` flag and
per-vertex `offsets` that interpolate linearly on top of the static polygon.
An inactive key contributes no clip for this sample, a track without a key at
or before the time holds its first key, and an outline that becomes empty,
non-finite or area-less falls back to the static polygon. Mask activation is
sampled fresh on every evaluation, so seeking or switching clips never reuses a
previous activation.

A mask that only `clip_tracks` activate is part of those clips, so a sample
without a clip leaves it out of the rest pose, which is what the editor shows
in Setup. A mask without `clip_tracks` is authored static and still applies to
the rest pose and to any clip that does not key it. The same rule holds for a
layered mix: with no active layer nothing drives the mask, so only static masks
remain.

## Layered mixing

`mix` composes ordered clip layers over a base pose (node defaults plus an
optional named pose) and returns the same `Sample` type as ordinary sampling:

```rust
use avengine_animator_runtime::{
    DiscreteTrackPolicy, MixLayer, MixLayerMode, MixRequest, mix,
};

let request = MixRequest {
    pose: None,
    skin: "default".into(),
    layers: vec![
        MixLayer {
            clip: "idle".into(),
            time_s: 0.4,
            weight: 1.0,
            mode: MixLayerMode::Override,
            enabled: true,
            mask: None,
        },
        MixLayer {
            clip: "breathe".into(),
            time_s: 0.2,
            weight: 0.5,
            mode: MixLayerMode::Additive,
            enabled: true,
            mask: Some("upper".into()),
        },
    ],
    discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
};
let result = mix(&document, &request)?;
```

- Each layer samples its own clip at its own finite `time_s`, normalized by
  the clip's `looping` flag through the same shared sampling path as `sample`.
  Layer `weight` is finite and in `0..=1`. Unknown clips, masks, poses, skins,
  non-finite times and invalid weights fail with serializable `MixError`
  variants before any result is returned.
- Each layer has an `enabled` flag that defaults to `true`, so a request saved
  before the flag existed keeps mixing every layer. A disabled layer is
  skipped by pose channels, constraint influence, discrete attachment and
  draw-order selection, mesh deformation and the temporal driver alike, and
  its authored `weight` is kept, so enabling it again restores the exact
  previous result. Disabling every layer evaluates exactly like an empty
  layer list: the base pose with constraints applied once.
- A layer's transform overlay starts from the base pose, is restricted by both
  the clip mask and the optional layer `mask`, and leaves unkeyed or masked-out
  channels unchanged. Only channels actually keyed and allowed by the layer are
  contributed; all other channels are preserved.
- `Override` blends the assembled lower layers toward the layer's sampled
  value on those touched channels: `current + weight * (layer - current)`.
  Weight `0` leaves the pose unchanged and `1` applies the layer value.
- `Additive` adds the layer's delta relative to the base pose on touched
  channels: `current + weight * (layer - base)`. Rotation is componentwise raw
  radians with no wrapping; scale is componentwise additive.
- After all layers are combined, constraints run exactly once in document
  order, followed by forward kinematics, slot resolution and drawable sorting.
  The composite `Sample` has `clip: None`, `time_s: 0.0`, and the request's
  `pose` and `skin`.
- **Deterministic influence rule for mixes.** A composite mix has no single
  clip time, so it cannot resolve one clip's curve. Instead `mix` resolves every
  entry's composite influence before the single constraint pass: the constant
  `blend` is the base value, and every active layer (`weight > 0`) that keys
  `Clip.influence_tracks` for that entry folds its clamped sampled value in at
  that layer's own normalized time — `Override` interpolates from the running
  value, `Additive` adds the delta from the base value. The result is clamped to
  `0..=1`. An unkeyed layer and a weight-zero layer contribute nothing, so a
  document without influence curves keeps `blend` exactly, a disabled entry
  stays inert and a keyed zero suppresses the entry. A single full-weight layer
  therefore resolves exactly the influence `sample` resolves for that clip and
  time, which is what makes a baked clip reproducible: `bake_modifiers` commits
  its solved pose as transform tracks plus one zero key per entry, and mixing
  that clip again does not apply the stack a second time.
- **Temporal driver of a composite mix.** `foot_lock` windows and the
  `spring_bone` replay need a clip-local time. The driver is the highest-order
  active layer (the last layer with `weight > 0`): its clip and normalized layer
  time resolve the windows, and the pre-constraint combined pose is the spring
  replay's drive. A mix with no active layer has no clip time, so `foot_lock` is
  inert and the replay sits at time zero. With one full-weight layer this is the
  ordinary sample of that clip, including timed `foot_lock` and `spring_bone`.
- Discrete attachment and draw-order tracks are selected independently per
  slot by the explicit `discrete_policy`: only enabled layers with `weight > 0`
  that have a key at or before their normalized layer time (allowed by both
  participate, and either the topmost (`TopmostActiveLayer`) or bottommost
  (`BottommostActiveLayer`) participating layer wins. A selected attachment
  `None` hides the slot. Slots with no participating track keep their default.
- Slot range mask tracks follow the same policy: only an enabled layer with
  `weight > 0` whose clip keys that mask participates, and the topmost or
  bottommost participant supplies both activation and outline at its own
  normalized time. A mix or crossfade therefore never blends two clips' mask
  outlines or activation. A layer whose clip keys no track for the mask
  contributes nothing, so a static mask stays static and no earlier evaluation
  leaves state behind. A full-weight single layer reproduces the ordinary
  sample exactly, and the crossfade endpoints select one clip's mask.
- `crossfade(&document, &CrossfadeRequest)` is the deterministic two-clip
  helper: it expands to two additive layers with weights `1 - blend` and
  `blend`, so keyed mask-allowed channels are linearly interpolated between
  `from_clip` and `to_clip` relative to the base pose (exact endpoints and
  midpoint, unkeyed channels preserved, raw unwrapped rotation radians). It
  rejects non-finite or out-of-range `blend` with `MixError::InvalidBlend`.
- `mix` and `crossfade` are read-only and never mutate the document. All
  request, policy, layer and error types derive `Serialize`/`Deserialize`.

## Clip retargeting

`retarget_clip(&source, &target, &request)` copies one source clip onto a
compatible target skeleton and returns a new editable `Clip` without mutating
either input document. Both documents are validated first; an invalid input is
a structured error. The caller inserts the returned clip into the target.

```rust
use std::collections::BTreeMap;
use avengine_animator_runtime::{RetargetRequest, retarget_clip};
use avengine_animator_schema::{ClipId, NodeId, Vec2};

let request = RetargetRequest {
    source_clip: "idle".into(),
    target_clip: "idle_tall".into(),
    node_map: BTreeMap::from([
        (NodeId::from("root"), NodeId::from("root")),
        (NodeId::from("body"), NodeId::from("body")),
    ]),
    translation_scale: Vec2::new(1.2, 0.9),
    slot_map: BTreeMap::new(),
    attachment_map: BTreeMap::new(),
    mask_map: BTreeMap::new(),
    // Optional motion options; these values are the identity defaults and are
    // omitted from the serialized request while they hold them.
    speed: 1.0,
    amplitude: 1.0,
    mirror: false,
    included_nodes: None,
    // Optional target-stack policy; `None` keeps the historical strict
    // rejection of an enabled target constraint stack.
    target_stack: None,
};
let retargeted = retarget_clip(&source, &target, &request)?;
```

Contract:

- **Explicit mapping.** `node_map` maps source node ids to target node ids.
  Both ids must exist in their documents, target ids must be unique (one-to-
  one), and every mapped node must preserve its parent/root relationship
  through the map (`IncompatibleHierarchy` otherwise). Only mapped nodes are
  retargeted; a source transform track for an unmapped node returns
  `UnmappedTrackNode` instead of being dropped. Target nodes without a mapped
  source track are untouched.
- **Rest-relative deltas.** For each keyed channel the delta relative to the
  source node's `rest` transform is applied to the target node's `rest`,
  shortened by `amplitude` (`0.0..=2.0`, default `1.0`) and optionally
  mirrored by `mirror` (default `false`, negating the horizontal delta only):
  - translation: `target.rest.translation + (key - source.rest.translation) * translation_scale * amplitude`
    componentwise, with the x delta sign flipped when `mirror` is set. Here
    `translation_scale` is a mandatory finite `Vec2` so differing proportions
    are always explicit;
  - rotation: `target.rest.rotation_rad + (key - source.rest.rotation_rad) * amplitude`
    in raw radians with no shortest-arc wrapping, negated when `mirror` is set;
  - scale: `target.rest.scale * (1 + (key / source.rest.scale - 1) * amplitude)`
    componentwise, unaffected by `mirror`. A
    zero source rest scale component on a keyed scale channel is rejected with
    `DegenerateSourceScale`; any non-finite intermediate/result is rejected
    with `NonFiniteResult` before a clip is returned;
  - shear: `target.rest.shear + (key - source.rest.shear) * amplitude`
    componentwise, with both components negated when `mirror` is set because a
    horizontal reflection flips each local slant sign. Keyed shear keeps its
    timing and interpolation, and a source channel without shear keys stays
    absent, so the target rest shear applies.
  `amplitude = 0.0` transfers timing only: every keyed channel sits exactly on
  the target rest pose while its keys and interpolation are kept. `mirror`
  flips the motion-space delta of every mapped node and never remaps
  left/right nodes, slots or attachments, so a mirrored transfer still needs an
  explicit `node_map`.
- **Speed.** `speed` (`0.1..=4.0`, default `1.0`) divides the clip `duration_s`,
  every transform key time, every attachment/draw-order key time and every
  event time, so `2.0` plays the motion twice as fast in half the time. Values
  outside the range are `SpeedOutOfRange`; `speed` and `amplitude` must be
  finite (`NonFiniteSpeed` / `NonFiniteAmplitude`).
- **Time map.** A source clip's optional playback-to-source `time_map` is
  preserved instead of dropped, because dropping it would sample a different
  authored key at each playback time. With an unchanged duration its points are
  copied verbatim. A `speed` change scales **both** axes by the same factor as
  every key time and the duration, so the old tie `playback -> source` becomes
  `playback / speed -> source / speed` and authored keys still sample at the
  retargeted playback times. A conversion that no longer forms a finite,
  strictly increasing full-range map is rejected with `UnsupportedTimeMap`
  rather than written or silently discarded. A time map is schema v5 content:
  the staged result is validated against `max(target.schema_version, 5)` and
  `required_schema_version(&target, &clip)` reports v5, while a clip without a
  map keeps the legacy target version.
- **Timing, easing and events.** Key times (after `speed`), interpolation
  (stepped, linear, cubic Bezier including control points), looping, clip name
  and all event keys (ids, times, payloads) are copied; event order is
  preserved.
- **Partial body.** `included_nodes` (`None`, the default, transfers the whole
  clip) selects an explicit subset of source joint ids for a partial-body
  transfer. The list must be non-empty, free of duplicates and contain only
  source skeleton nodes (`EmptyIncludedNodes` / `DuplicateIncludedNode` /
  `UnknownIncludedNode`). A subset transfers only the transform tracks of the
  selected joints: attachment tracks, draw-order tracks and events are not
  transferred, and a masked source clip is rejected with
  `SubsetMaskUnsupported` instead of being silently unmasked. Ancestor
  validation still applies to every mapped node, so a selected joint keeps its
  required ancestor `node_map` entry, while source tracks for joints outside
  the selection may stay unmapped.
- **Baked sources and influence tracks.** A baked clip keeps the whole modifier
  stack enabled and neutralises it per clip with one influence track per
  constraint carrying a single zero key (`bake_modifiers` in the document
  crate). Such a source is accepted: every enabled source constraint is proven
  to have zero influence on the source clip, the tracks are not copied, and no
  source-local constraint id crosses into the target. A constraint counts as
  inert when it is disabled, when the clip has an influence track for it with
  every key exactly `0.0` (keyed influence overrides the constant `blend`), or
  when it has no track and its constant `blend` is exactly `0.0`. Any nonzero
  keyed influence is active and rejected with
  `UnsupportedInfluenceTrack { constraint }`, and an enabled source constraint
  that keeps a nonzero constant `blend` is rejected with
  `UnsupportedConstraint { document: "source", constraint }`, so active
  influence is never silently dropped. Retargeting never re-solves or
  re-applies constraints, so a baked clip is never solved twice.
- **Masks.** A clip `mask` is preserved only when the target document has an
  equivalent mask: same `invert`, and identical mapped node and slot
  membership. `mask_map` maps a source mask id to a different target mask id;
  otherwise the same id is used. Missing masks, unmapped mask members and
  membership mismatches are structured errors, never silent mask removal.
  Source transform tracks excluded by the source mask remain in the result so
  the equivalent target mask excludes the same mapped nodes.
- **Discrete tracks.** Attachment and draw-order tracks require explicit
  `slot_map` entries. Attachment keys with `Some(attachment)` also require
  explicit `attachment_map` entries; `None` stays hidden. Missing mappings
  return `UnmappedTrackSlot` / `UnmappedAttachment`. Draw orders are copied as
  authored; attachment ids are mapped. Mapping entries are validated even when
  unused (unknown source/target ids, duplicate target ids).
- **Constraints.** Without `target_stack`, any enabled **target** constraint
  is unsupported and rejected with
  `UnsupportedConstraint { document: "target", constraint }`, so a transferred
  clip is never solved twice against the target stack. Disabled constraints in
  either document do not affect sampling and are allowed.
- **Target stack policy.** `target_stack` decides what an enabled **target**
  stack means for the transferred clip. It is a per-request option, so the
  document, its constraint flags and every other clip stay untouched.
  - omitted (the default): the historical strict rejection above, byte
    identical to the previous request;
  - `Some(TargetStack::Live)`: the enabled stack is accepted and the returned
    clip carries no `influence_tracks`, so the target's own modifiers evaluate
    on it at sampling time exactly like on an authored clip;
  - `Some(TargetStack::Suppress)`: the enabled stack is accepted and the
    returned clip carries one influence track per **target** constraint id
    (disabled entries included), each with a single
    `time_s = 0.0, value = 0.0, linear` key. That is the same shape
    `bake_modifiers` writes over the document it bakes, and it makes the stack
    inert for this clip only (see the influence model: an empty or absent track
    means the stack applies, a zero-keyed track means it does not). An empty
    target stack produces no tracks and no error.
  Neither mode copies a source-local constraint id, and neither re-solves or
  re-applies a stack, so a clip is never baked twice. Influence tracks are
  schema v2 content: with a schema v1 target the staged result is validated
  against `max(target.schema_version, 2)` and
  `required_schema_version(&target, &clip)` reports the version the target must
  declare after inserting the clip. A caller that stages the clip in a scratch
  document for preview must declare at least that version.
- **Result validation.** The candidate clip is inserted into a clone of the
  target document and validated with `validate_document`; failure returns
  `InvalidResult`. An invalid target clip id or an existing target clip id is
  rejected with `InvalidClipId` / `DuplicateTargetClip`. The function never
  mutates the source or target documents, and all errors are serializable
  `RetargetError` values.

Limitations: retargeting covers transform key channels plus mapped discrete
attachment/draw-order tracks, clip metadata, clip masks, events and the clip
time map. It does not retarget named poses, constraints,
slots/skins/layers/attachments, or
rest-pose geometry; it assumes compatible skeletons with the same mapped
hierarchy and does not rescale rotations or interpret shear. Attachment and
draw-order discrete changes are copied as discrete keys, not resampled. A
partial-body transfer carries no slots, draw orders, events or clip mask.

## Procedural clip authoring

`generate_breathing_clip`, `generate_walk_cycle_clip`,
`generate_periodic_motion_clip` and `generate_noise_motion_clip` generate new
editable looping schema v1 clips
for arbitrary user rigs. All are pure functions: they validate the input
document and request, return a `Clip`, and never mutate the document. Bindings are explicit node ids; node names, slot names, scene names,
game assets and reference data are never inspected or used.

```rust
use avengine_animator_runtime::{
    BreathingRequest, CubicEasing, WalkCycleBindings, WalkCyclePhases,
    WalkCycleRequest, generate_breathing_clip, generate_walk_cycle_clip,
};
use avengine_animator_schema::Vec2;

let breathing = generate_breathing_clip(
    &document,
    &BreathingRequest {
        clip: "breath_loop".into(),
        name: "Breathing".into(),
        torso: "spine".into(),
        duration_s: 2.4,
        torso_translation_units: Vec2::new(0.0, 0.5),
        torso_rotation_rad: 0.04,
        easing: CubicEasing::SMOOTH,
    },
)?;

let walk = generate_walk_cycle_clip(
    &document,
    &WalkCycleRequest {
        clip: "walk_loop".into(),
        name: "Walk".into(),
        bindings: WalkCycleBindings {
            left_leg: "leg_l".into(),
            right_leg: "leg_r".into(),
            left_arm: "arm_l".into(),
            right_arm: "arm_r".into(),
            torso: Some("spine".into()),
        },
        duration_s: 1.0,
        leg_swing_rad: 0.5,
        arm_swing_rad: 0.3,
        torso_bob_units: Vec2::new(0.0, 0.15),
        phases: WalkCyclePhases {
            leg_phase_offset_cycles: 0.5,
            arm_phase_offset_cycles: 0.5,
            torso_phase_offset_cycles: 0.0,
        },
        easing: CubicEasing::SMOOTH,
        // Optional composed planted gait. Omit every field to keep the
        // independent limb oscillation above.
        stride_units: Some(0.8),
        speed_units_per_s: None,
        support_fraction: Some(0.6),
        lift_units: Some(0.35),
        weight_shift_units: Some(0.1),
        arm_counter_swing: None,
    },
)?;
// Caller decides when to insert the returned clip; document is unchanged.
```

### Runtime clip format

Both functions return an ordinary schema v1 `Clip` that validates in the input
document:

- `id` and `name` are copied from the request, `duration_s` is the validated
  request duration and `looping` is always `true`;
- `mask` is `None`, `attachment_tracks`, `draw_order_tracks` and `events` are
  empty;
- every authored key uses the request's `CubicBezier` interpolation for its
  outgoing segment, with explicit finite times in `0..=duration_s`;
- baseline values come from each bound node's document `local` transform;
  `rest` transforms are never changed;
- only translation and/or rotation channels with non-zero amplitude are keyed;
  scale and all unbound nodes are left unkeyed, so normal schema sampling keeps
  their document/pose values. A zero-amplitude bound role therefore contributes
  no track;
- track order is deterministic: breathing binds only `torso`; walk emits
  `left_leg`, `right_leg`, `left_arm`, `right_arm` (when the corresponding
  swing is non-zero) followed by `torso` (when bound and the bob is non-zero).

Before returning, the candidate clip is inserted into a clone of the document
and checked with `validate_document`; any failure returns
`ProceduralError::InvalidResult { message }`.

### Breathing contract

`generate_breathing_clip(&AnimDocument, &BreathingRequest) -> Result<Clip,
ProceduralError>` authors a three-key loop on the explicitly bound `torso`:
time `0` at the node's local baseline, time `duration_s / 2` at baseline plus
`torso_translation_units` (rig units, componentwise vector) and
`torso_rotation_rad` (radians, added raw without wrap), and time `duration_s`
back at the exact baseline value. Both segments use the request easing.

### Walk-cycle contract

`generate_walk_cycle_clip(&AnimDocument, &WalkCycleRequest) -> Result<Clip,
ProceduralError>` authors a two-key-per-cycle local rotation oscillation on
each limb: `+amplitude` at the role phase and `-amplitude` half a cycle later,
with cubic easing on each half-cycle. The left leg defines cycle phase `0`;
the right leg uses `leg_phase_offset_cycles`; the left arm uses
`arm_phase_offset_cycles` relative to the left leg; the right arm uses
`leg_phase_offset_cycles + arm_phase_offset_cycles` relative to the right leg;
the optional torso bob uses `torso_phase_offset_cycles`. Values are finite and
wrapped modulo one cycle, so negative offsets are accepted. `phases` and each of
its fields are optional; an omitted value keeps the production default
`WalkCyclePhases::default()` of `leg = 0.5`, `arm = 0.5`, `torso = 0.25`, so a
plain paired walk alternates and counter-swings without a phase argument.
Explicit values, including `0.0`, are used verbatim: with
`leg_phase_offset_cycles = 0.0` both legs move in phase, and with
`leg_phase_offset_cycles = 0.5` and `arm_phase_offset_cycles = 0.5`, positive
`leg_swing_rad` puts the left leg at `+amplitude` and right leg at `-amplitude`
at time `0`, while arms counter-swing opposite their same-side leg (opposing
limbs). Other offsets produce arbitrary phase/overlap.

For non-zero amplitudes each limb track has an explicit key at time `0` and
at `duration_s` with exactly equal values, plus its phase-shifted peak/trough
keys when they fall inside the open interval. The torso bob adds
`torso_bob_units` (rig units) to the torso local translation at its peak and
subtracts it at its trough. `Bindings` must be distinct existing skeleton
nodes; `bindings.torso: None` requires `torso_bob_units == Vec2::ZERO`
(`TorsoBobWithoutBinding` otherwise).

### Composed planted gait

When `stride_units`, `speed_units_per_s`, `support_fraction`, `lift_units`,
`weight_shift_units` or `arm_counter_swing` is present, the same request composes
a planted gait instead of independent oscillation. Leg chain discovery is
geometric, never name based: from the bound leg node the generator follows the
longest child (the shin) and that node's longest child (the ankle). The shared
parent of both bound legs must be one hip node. A leg that does not resolve to
two links is refused with `UnsupportedLimbChain`, and a locked authored node is
refused with `LockedNode` before any key is produced.

The stance ankle target is derived per cycle phase from `stride_units` and
`support_fraction`: during stance it moves backwards at exactly
`stride_units / duration_s`, so `world_x + speed * time` stays constant in the
locomotion frame, and during swing it arcs forward with zero-velocity take-off
and landing by `lift_units`. `stride_units` defaults to one bound leg length
(half the combined two-leg span) and `lift_units` to one eighth of that span
(a quarter of one bound leg). Each target is solved with an analytic two-link IK
around that leg's own thigh joint, which may sit away from the shared hip node's
origin, with the knee kept forward, and written as ordinary local rotation keys
on the thigh, shin and ankle-level foot, which counter-rotates so the foot keeps
its rest world orientation. A target beyond the two-link reach is clamped, which
on a fully extended rest pose carries the ankle above the nominal lift and
shortens the visible contact; a smaller stride or a knee-bent rest pose keeps
the exact apex. Keys fall on a uniform grid plus every heel strike and
toe-off, and all composed keys use linear interpolation, so no segment straddles
a contact boundary. The last key copies the first key's value, making the seam
bit-exact. `weight_shift_units` adds a lateral cosine sway on the shared hip
towards the planted foot, `arm_counter_swing` selects opposing or same-side arm
swing, and the torso bob is authored as before. The clip has no document
constraint, no IK target node and no extra scene content; `document` is never
mutated and the caller inserts one ordinary editable clip.

### Periodic-motion contract

`generate_periodic_motion_clip(&AnimDocument, &PeriodicMotionRequest) ->
Result<Clip, PeriodicMotionError>` authors one independently phased oscillation
per explicitly bound node. Each `PeriodicChannel` carries its own local
`translation_units`, `rotation_rad` and `phase_cycles`; the peak occurs at
`phase_cycles` within every period and the opposite extreme half a period
later. Phases are finite and wrapped modulo one cycle, so negative and
multi-period offsets are accepted.

`period_s` is independent of the clip duration: `duration_s` must be an exact
whole number of periods in `MIN_PERIOD_S..=MAX_DURATION_S`, with
`1..=MAX_PERIODIC_CYCLES` periods per clip, so the waveform repeats once per
period and closes exactly at the seam. Requests accept at most
`MAX_PERIODIC_CHANNELS` channels, each node at most once. A channel becomes a
deterministic transform track in request order; zero translation or rotation
omits that local channel. Invalid periods, non-integral cycle counts,
non-finite phases or amplitudes, out-of-range amplitudes, unknown or duplicate
nodes and invalid easing are rejected before any clip is built.

### Noise-motion contract

`generate_noise_motion_clip(&AnimDocument, &NoiseMotionRequest) ->
Result<Clip, ProceduralError>` authors one independently seeded bounded noise
channel per explicitly bound node. Each `NoiseChannel` carries its own local
`translation_units` and `rotation_rad` amplitudes; the generated offset for
every key is the node's document `local` baseline plus a seeded value in
`[-amplitude, amplitude]` per component, so keyed and interpolated values stay
inside the requested bounds. Translation and rotation amplitudes are raw
magnitudes; signed values simply flip the noise polarity. Zero amplitude omits
that local channel.

`seed` drives a dependency-free deterministic SplitMix64 stream. Each channel,
component and rotation uses a separate stream derived from the request seed and
the channel index, so channel order and zero or absent channels never perturb
another stream. Identical documents, requests and seeds produce identical
clips, and a different seed produces different offsets; no random state leaks
between calls. Keys are authored at time `0`, every whole `key_interval_s`
inside the open interval and at `duration_s`, with the last value repeating the
first so the loop seam is exact. `key_interval_s` must be finite and in
`MIN_NOISE_INTERVAL_S..=duration_s`; a request may author at most
`MAX_NOISE_KEYS_PER_CHANNEL` keys per channel and at most `MAX_NOISE_CHANNELS`
channels. Every segment uses `CubicEasing::SMOOTH`, whose control y coordinates
are `0..=1`, so interpolation cannot exceed the endpoint bounds. Unknown or
duplicate nodes, non-finite values, out-of-range amplitudes, invalid intervals
and excessive key counts are rejected before any clip is built.

### Easing, loop seams and limits

`CubicEasing { control1, control2 }` is serializable and maps directly to
schema `Interpolation::CubicBezier`. Both control x coordinates must be finite
and in `0..=1`; y coordinates must be finite. `CubicEasing::SMOOTH` is the
symmetric ease-in-out `(0.37, 0)` / `(0.63, 1)` with zero endpoint slopes.

Every authored channel has an explicit key at `0` and `duration_s` with
identical values, so value continuity across the loop seam is exact. With
smooth zero-endpoint-slope easing the generated seam also has matching zero
velocity; arbitrary valid schema easing still preserves exact seam value
continuity but may have a non-zero endpoint slope.

Numeric ranges are explicit constants: `MIN_DURATION_S = 0.05`,
`MAX_DURATION_S = 3600.0`, `MAX_ROTATION_AMPLITUDE_RAD = PI`,
`MAX_TRANSLATION_AMPLITUDE_UNITS = 1_000_000.0`, `MIN_NOISE_INTERVAL_S =
0.05`, `MAX_NOISE_CHANNELS = 64` and `MAX_NOISE_KEYS_PER_CHANNEL = 10_000`.
Rotation amplitudes are raw radians; translation/bob amplitudes are rig units
per component. Duration must be finite and in range; phases must be finite;
every numeric field is checked before any clip is built.

### Baking procedural clips

`bake_procedural_motion(&Clip, &ProceduralBakeOptions) ->
Result<BakedProceduralMotion, ProceduralBakeError>` re-authors one selected
clip interval as ordinary editable keys. `ProceduralBakeOptions` carries
`start_s`, `end_s`, `tolerance` and `samples_per_span`
(`1..=MAX_PROCEDURAL_BAKE_SAMPLES_PER_SPAN`). `whole_clip` builds the whole
interval at the default tolerance `DEFAULT_PROCEDURAL_BAKE_TOLERANCE`.

Cubic-Bezier segments overlapping the interval are subdivided adaptively until
every probe inside each resulting segment is within `tolerance`; inserted keys
use `linear` interpolation. Stepped holds and linear segments keep their
authored interpolation exactly, keys strictly outside the interval keep their
time, value and interpolation, and boundary keys are sampled from the original
clip. Rotation error is the shortest wrapped angle in radians; translation and
scale use Euclidean distance, as in `simplify_clip_motion`.

`BakedProceduralMotion` reports the baked `clip`, `keys_before`, `keys_after`
and the worst sampled `max_error` inside the interval. Validation rejects a
non-finite or inverted interval outside `0..=duration_s`, a non-positive or
non-finite tolerance, an invalid probe count, an exceeded
`MAX_PROCEDURAL_BAKE_KEYS` budget and a segment that cannot reach tolerance
within the depth budget. The function never mutates its input.

### Errors

`ProceduralError` is serde-tagged by `kind` with variants `invalid_document`,
`invalid_clip_id`, `duplicate_clip`, `unknown_binding_node`,
`duplicate_binding` (same node bound to two roles, including torso),
`non_finite_parameter`, `invalid_duration`, `parameter_out_of_range`,
`invalid_easing`, `empty_channels`, `too_many_channels`,
`duplicate_channel_node`, `invalid_key_interval`, `too_many_keys`,
`torso_bob_without_binding` and `invalid_result`. Invalid
requests produce no partial clip and leave the document unchanged.

### Limitations

- No automatic name/role inference, no game or reference assets and no hidden
  rig conventions: callers supply exact node ids, amplitudes and units.
- No IK, constraints, foot planting or foot locking are generated or implied;
  feet may slide and remain ordinary FK locals. Callers may add their own
  constraints or clips afterwards.
- Only looping local translation/rotation keys are authored; there is no root
  translation, scale animation, pose creation, mask, event or discrete track
  generation, and named poses are not applied to the baseline.
- Walk keyed rotation values use the node `local` baseline; if a named pose is
  later sampled with the clip, its overrides for keyed channels are replaced by
  the clip track exactly as in ordinary schema sampling.
- The walk cycle has one harmonic per cycle for every limb and one bob
  oscillation per cycle; adjust duration, amplitudes, phases and easing to tune
  proportions and overlap.

## Motion variants

`generate_motion_variants(&AnimDocument, &MotionVariantsRequest) ->
Result<Vec<MotionVariant>, MotionVariantError>` builds `count` distinct
deterministic overlays of one existing base clip. A variant is not a new clip:
it samples the base clip, adds seeded local translation or rotation offsets to
its explicitly bound `NoiseChannel`s, and then removes the resulting
world-space error at one `SupportPoint` by translating the whole sampled pose
rigidly. The base clip, its duration, its authored keys and the input document
are never mutated, and no variant authors keys or changes the base duration.

The support point is the support node's sampled world matrix applied to its
`local` offset, or that point expressed in the moving `target` frame when one
is named. Because the correction is one rigid world translation, the support
point keeps the base clip's evaluated world position (or target-relative
position) at every sampled time, including when the support node's parents are
animated by the base clip. Offsets are authored on the noise-motion key grid
at `0`, every whole `key_interval_s` inside the open interval and at the clip
duration, then replayed at any time with a bounded smoothstep so interpolated
offsets stay between their keys.

Each variant derives its own SplitMix64 seed from the request `seed` and its
index through the shared noise-motion stream helper, so identical documents and
requests always reproduce identical variants while distinct indices draw
distinct streams. Generation compares the amplitude-scaled offsets of every
variant and rejects a request whose derived seed would reproduce an earlier
pose (`degenerate_variant`); a request whose every amplitude is zero is rejected
earlier as `no_effective_channels`. `sample_count` sets the
`support_drift` verification grid in `MIN_VARIANT_SAMPLES..=MAX_VARIANT_SAMPLES`,
and a request may build at most `MAX_MOTION_VARIANTS` variants. Distinct
variants are expected to report zero support drift up to floating-point noise.

`MotionVariantError` is serde-tagged by `kind` and reuses `ProceduralError`
for channel, amplitude and key-interval validation, so both generators reject
the same channel requests. It wraps that reused error as `procedural` next to
`invalid_document`, and additionally reports `unknown_clip`, `unknown_skin`,
`unknown_pose`, `invalid_duration`, `invalid_variant_count`,
`invalid_sample_count`, `unknown_support_node`, `unknown_support_target`,
`no_effective_channels`, `degenerate_variant`, `invalid_time`,
`non_finite_correction` and `sampling`. Invalid requests build nothing and
leave the document unchanged.

`bake_motion_variant_interval(&AnimDocument, &MotionVariantsRequest,
variant, start_s, end_s, fps) -> Result<BakedMotionVariant,
MotionVariantError>` regenerates one variant from the same closed request and
re-authors the selected `start_s..=end_s` interval as ordinary `linear` local
transform keys on integer `1 / fps` frames, at `fps` in `1..=MAX_VARIANT_BAKE_FPS`.
It writes translation, rotation and scale for every node the overlay offsets
and, when the rigid support correction is non-zero, for every root node,
because a root translation carries that world-space shift. Keys strictly
outside the interval keep their authored time, value and interpolation; keys
at the boundaries and inside it are replaced. The function is pure: it clones
the base clip, validates the interval, `fps`, variant index, active
constraints and the `MAX_VARIANT_BAKE_KEYS` budget before returning the baked
clip. A preview and a bake of the same request therefore describe one
deterministic overlay; `MotionVariant::baked_locals_at` returns exactly the
locals the bake writes.

Limitations: variants are evaluated overlays, not serialized clips. A bake
removes that limitation for a selected interval, but it refuses a clip whose
enabled constraint still changes it, because sampled locals already contain
constraint effects and re-applying them would change the pose. The bake writes
keys only for offset nodes and the roots; keys for the overlap between a
previous authored key and the interval start are necessarily re-interpolated
from the new boundary key. Offsets are applied to the bound
nodes and their descendants, whose world matrices are recomposed from their
locals; the overlay does not re-solve constraints inside an offset subtree.
Only translation and rotation are offset, and no scale, event, discrete or
mask animation is generated.

## Weight-shift clips

`generate_weight_shift_clip(&AnimDocument, &WeightShiftRequest) -> Result<Clip,
WeightShiftError>` authors a one-shot schema v1 clip that moves the horizontal
center of mass from one support point's world X to another's. It reuses the
shared evaluation: `evaluate_balance` supplies the baseline center of mass and
support worlds, and `contact_points_in` distinguishes unknown, contact and
support points. The request names the new clip, an explicit `body` node and the
`from_support`/`to_support` contact point ids.

Only segment masses inside the body subtree move with the body, so the required
world translation is `(support_x - center_x) / subtree_mass_fraction`. The
translation is mapped into the body's local frame through the sampled parent
world matrix, preserving the target for rotated or scaled parents. Three linear
translation keys are authored at `0`, `duration_s / 2` and `duration_s`; sampling
the generated clip therefore reproduces both endpoint targets and their midpoint
in actual world poses. The track keys only the body's translation: rotation,
scale, every unbound node and every other document channel keep their authored
values, and the input document is never mutated.

A support point inside the body subtree is rejected with
`SupportMovesWithBody` because it would not stay fixed. Other errors are
`invalid_document`, `invalid_clip_id`, `duplicate_clip`, `unknown_body`,
`unknown_support`, `not_support_point`, `same_support`, `no_affected_mass`,
`non_finite_parameter`, `invalid_duration`, `invalid_parent_transform`,
`invalid_result`, and wrapped `balance`/`contact_point` failures. The duration
uses the same `MIN_DURATION_S..=MAX_DURATION_S` range as the procedural
generators. The returned clip is validated in a clone of the document before it
is returned.

## Additive angle modifier presets

A preset is a standalone serializable JSON object outside the document
contract; sampling never mutates the document or the preset:

```json
{
  "version": 1,
  "clip": "idle",
  "fade_fraction": 0.2,
  "joints": [
    { "node": "right_forearm", "weight": 1.0, "min_deg": -35.0, "max_deg": 35.0 }
  ]
}
```

`sample_angle_modifier(&document, &request, &preset, angle_deg)` samples exactly
like [`sample`] and then applies one local additive offset per listed joint:

```text
offset_deg = clamp(angle_deg * weight, min_deg, max_deg) * fade
local.rotation_rad += offset_deg.to_radians()
```

The offset is added to the fresh animated locals after the named pose and clip
overlay and **before** the constraint pass, so constraints solve against the
modified pose and nothing is written back to the document, the store or a
later call. `resolve_angle_offsets` exposes the same resolution as a
`Vec<f64>` indexed by `skeleton.nodes` order (or `None` when neutral);
`resolve_angle_offsets_at_time` additionally applies the fade envelope of one
sample time.

### Fade envelope

`fade_fraction` is optional. Absent (or `0`) is the previous contract exactly:
the full clamped offset applies to the whole clip, and no field is serialized,
so older preset files are unchanged and still parse. An explicit JSON `null` is
**rejected**, not read as absent: a caller that means "no fade" must omit the
key, while an editor or validator can rely on `null` failing to parse. When
present it must be
finite and within `[0, 0.5]`, and the offsets are scaled by a Hermite smoothstep
envelope of the clip-local phase `p = time_s / duration_s` (clamped into
`[0, 1]`):

```text
fade = min(smoothstep(clamp(p / fade_fraction, 0, 1)),
           smoothstep(clamp((1 - p) / fade_fraction, 0, 1)))
```

The envelope runs from `0` up over the first fraction and back down over the
last fraction, is exactly `1` on the whole interior `[fade_fraction, 1 -
fade_fraction]`, and is exactly `0` at both clip endpoints. A clip whose authored
pose starts and ends neutral therefore enters and leaves the modifier without an
angle step, while the middle of the clip keeps its full offset. The sample time
is normalized exactly as the sampler normalizes it (clamped for a non-looping
clip, wrapped for a looping one) before the envelope is taken, so a fade follows
the frame actually sampled. A zero envelope factor resolves to the neutral path,
so both endpoints are bit-identical to [`sample`].

- Angles are authored-space radians with +Y up, so a positive offset turns
  counter-clockwise, i.e. toward authored up; the runtime never flips the sign.
- Facing/mirroring stays one whole-frame reflection owned by the caller and
  applied after sampling, exactly once.
- Neutral is exact: `angle_deg == 0`, an empty `joints` list, a sampled clip
  other than `preset.clip`, or an envelope factor of `0` at a clip endpoint all
  produce a sample bit-identical to [`sample`].
- Validation runs before the neutral check, so a malformed preset always fails:
  `version` must be `1`; `preset.clip` must exist; `fade_fraction` is optional
  but must be finite and within `[0, 0.5]` and an explicit `null` is a parse
  error rather than an absent field; every node id must be a
  known, unique skeleton node; every `weight` must be finite and within
  `[-2, 2]`; every `min_deg`/`max_deg` must be finite, within `[-180, 180]`,
  ordered `min_deg <= max_deg` and enclose zero.
- `angle_deg` must be finite; it is clamped per joint, so any finite value is
  accepted.
- Errors are serde-tagged by `kind` (`unsupported_version`, `unknown_clip`,
  `non_finite_angle`, `non_finite_fade_fraction`, `fade_fraction_out_of_range`,
  `unknown_node`, `duplicate_node`, `non_finite_weight`,
  `weight_out_of_range`, `non_finite_limit`, `limit_out_of_range`,
  `inverted_limits`, `limits_not_enclosing_zero`); `SampleAngleError` also
  carries unchanged runtime `SampleError` failures.

## Alpha contour extraction

`alpha_contours` converts a raw `width * height` coverage grid into deterministic
closed polygons, independent of attachments, textures, pivots and the document
format. `AlphaMask::new` validates the shape, a finite `0.0..=1.0` coverage
range, `MAX_ALPHA_MASK_DIMENSION` (8192) and `MAX_ALPHA_MASK_PIXELS`
(16 777 216). `trace_alpha_contours(&mask, ContourOptions { threshold })` marks
a pixel solid when `coverage >= threshold`, then traces every boundary on the
pixel-corner lattice with the solid region on the right. Outer contours have
positive signed area (`Winding::Clockwise`, positive on screen with `+y` down)
and holes have negative signed area (`Winding::CounterClockwise`); collinear
unit-edge vertices are collapsed, the first vertex stays implicit, and equal
inputs always produce equal vertices in the same order.

Solid regions are 4-connected, so corner contact yields separate islands; empty
regions are 8-connected, so a pinched hole is one self-touching contour that
visits its pinch vertex twice. All coverage below the threshold returns an empty
set, and the mask alone decides the bounded memory: one derived `bool` per pixel
and two bytes per pixel corner. See
[ALPHA_CONTOURS.md](ALPHA_CONTOURS.md) for the full contract, error variants,
exact geometry and limitations.

## Alpha contour triangulation

`alpha_triangulation` converts a traced `AlphaContourSet` into a deterministic,
positively wound triangle mesh with `triangulate_alpha_contours(&contours)`. It
validates rectilinear topology and winding first, rejects self-touching rings
(such as a pinched hole), self-intersections, overlapping contours, T-junctions,
unparented holes and same-winding nesting with `AlphaTriangulationError`, and
never returns a partial mesh or silently fills a rejected ring. Valid sets are
filled by even-odd vertical slab decomposition with conforming band strips, so
adjacent slabs share split edges without T-junctions and concavity, separate
islands, holes and islands nested inside holes all conserve
`AlphaContourSet::total_signed_area()` as `AlphaTriangulation::area()`. Every
triangle is positive (`Winding::Clockwise` with `+y` down); `vertices()` are
unique in deterministic order, capped at 65 536 with checked indices, and
`triangles()` index into them. Inputs above 4 096 contour vertices are rejected
with `TooComplex` to bound quadratic validation.
`triangulate_alpha_contours_with_options(&contours, AlphaTriangulationOptions::with_grid_step(step))`
opts into deterministic grid density: it subdivides each filled band into grid
cells split into two positively wound triangles, adds interior vertices for
deformation, keeps the exact silhouette, holes, winding, conformity and shared
edges, and still fails cleanly at the vertex and triangle caps. The default
options keep the boundary-only mesh. See
[ALPHA_TRIANGULATION.md](ALPHA_TRIANGULATION.md) for the full contract, error
variants and limitations.

## Path geometry

`PathGeometry` resolves an open or closed path of line and cubic Bezier
segments into arc-length sampling of position and unit tangent. The authored
shape `PathSpec`/`PathSegment` is owned by the schema crate, because a
`bone_path` constraint stores it in the document; the runtime resolves it and
samples it, and re-exports both types for convenience. Sampling itself is pure
geometry: it never touches a document. The whole model reuses `Vec2`, rig
units, radians and the `+X` right / `+Y` up document space.

```rust
use avengine_animator_runtime::{PathGeometry, PathSegment, PathSpec};
use avengine_animator_schema::Vec2;

let spec = PathSpec::new(
    Vec2::ZERO,
    vec![
        PathSegment::Line { to: Vec2::new(3.0, 4.0) },
        PathSegment::Cubic {
            control1: Vec2::new(5.0, 6.0),
            control2: Vec2::new(7.0, 6.0),
            to: Vec2::new(9.0, 4.0),
        },
    ],
    false,
);
let path = PathGeometry::resolve(&spec)?;
let sample = path.sample_at_length(2.5)?;
// sample.position, sample.tangent (unit), sample.segment_index,
// sample.segment_parameter
```

- A segment starts at the previous segment end (or `PathSpec::start` for the
  first one) and ends at its `to` point.
- A closed path whose last point differs from the start gets one implicit
  closing `PathSegment::Line`, so the wrap is continuous; a closed path that
  already returns to its start adds nothing. `PathGeometry::segments` reports
  the authored list including that implicit line.
- Segments shorter than `PATH_ZERO_LENGTH_EPSILON` are dropped from sampling
  because they have no direction. They remain visible through
  `PathGeometry::segments`, and `PathSample::segment_index` always names an
  authored index.
- An open path clamps a distance into `[0, length]`; a closed path wraps it with
  `rem_euclid` into `[0, length)`, so `distance == length` samples the start. A
  negative distance therefore reads backwards from the end.
- At an interior join the outgoing segment supplies position and tangent, so a
  corner reports the new direction. At the open end `length` reports the last
  segment end.
- Tangents are unit vectors. A cubic cusp whose derivative vanishes falls back
  to the segment chord, then to the nearest non-degenerate derivative along the
  curve, and finally to `(1, 0)`; the result is always finite and unit length.
- Lengths integrate each cubic with 4-point Gauss-Legendre quadrature over
  adaptively subdivided intervals. Refinement stops once `|whole - halves|` is
  within `PATH_LENGTH_TOLERANCE` (1e-9 rig units) scaled by the interval's
  parameter span, so total length error stays within that tolerance and every
  result is bit-for-bit deterministic across runs.
- Inverting a distance inside a cubic interval bisects the arc-length integral
  for `PATH_PARAMETER_BISECTION_STEPS` (48) steps instead of interpolating the
  raw parameter, so uneven speed along a segment cannot bias the sampled point.
- `sample_at_normalized` treats its argument as a fraction of total arc length,
  not of segment count.
- Work is bounded by `PATH_MAX_SEGMENTS` (4096), `PATH_MAX_KNOTS_PER_SEGMENT`
  (4096) and `PATH_MAX_SUBDIVISION_DEPTH` (14).
- `PathSpec`, `PathSegment`, `PathSample` and `PathError` are serde types, and
  `PathGeometry::spec` returns a description that resolves back to the same
  path through `PathGeometry::resolve`.

`PathError` rejects a non-finite start or segment point, a non-finite sample
distance or normalized parameter, an empty or fully zero-length path, too many
segments or knots, and a non-finite resolved length. Every variant renders a
message through `Display`.

## Atlas region preview

`preview_atlas_regions(document, atlas, sheet, query)` answers the three
questions an authoring surface has before it edits a packed sheet, without
loading a snapshot: which declared regions no attachment samples, which regions
several attachments share, and which attachments sample the sheet outside every
declared region. It reads a validated `AtlasMetadata` record and one document and
returns `AtlasRegionPreview`:

- `image`, `version`, `size` and `padding` echo the record header;
- `region_count` counts every declared region, before filtering;
- `rows` holds at most `MAX_ATLAS_REGION_ROWS` (64) `AtlasRegionRow` values, each
  carrying the region asset, untrimmed page cell, untrimmed source size, optional
  trim, quarter turn, pivot, the matching `AtlasRegionAttachmentRow`s (bounded by
  `MAX_ATLAS_REGION_ATTACHMENTS`) and its `unused` and `shared` flags;
- `truncated` says whether the query cut rows that exist;
- `unused_regions`, `shared_regions` and `undeclared_attachments` describe the
  whole sheet, never just the returned page.

`AtlasRegionQuery { asset, slot, limit }` filters by region asset or by an owning
slot; `limit` is clamped to the maximum and zero means the maximum. An attachment
matches a region when its recorded rectangle equals either the untrimmed cell or
the trimmed visible cell, so a region that gained a trim keeps the attachments
that sampled it before the trim. Two attachments that record the same rectangle
stay two rows, because a region is identified by the attachment id, and an unused
region is reported, never pruned.

`validate_atlas_regions(document, atlas, sheet)` is the blocking half. It refuses
the first record violation with the record's own code (`invalid_atlas`,
`unsupported_version`, `too_many_regions`, `duplicate_asset` and the region
codes), and then refuses an attachment whose explicit region leaves the declared
sheet (`region_out_of_bounds`) or samples a rectangle the record does not declare
(`undeclared_region`). An attachment that samples the whole image records no
region and is skipped, and shared aliases or unused regions are never a
violation: they are authoring choices, not inconsistencies.

Neither function mutates the document, reads a file or samples a pose, so a host
can preview and validate before it asks the document layer for one atomic
import.

## API

```rust
use avengine_animator_runtime::{Sample, SampleRequest, sample};
use avengine_animator_schema::AnimDocument;

let document = AnimDocument::from_ron(input)?;
let request = SampleRequest {
    clip: Some("idle".into()),
    pose: None,
    skin: "default".into(),
    time_s: 0.5,
};
let result: Sample = sample(&document, &request)?;
```

- `sample(&AnimDocument, &SampleRequest) -> Result<Sample, SampleError>` is the
  entry point; `Sample::evaluate` via the `Sampler` trait is equivalent.
- `SampleRequest { clip: Option<ClipId>, pose: Option<PoseId>, skin: SkinId, time_s: f64 }`.
  `clip: None` applies only the base pose/named pose and leaves finite time
  unchanged.
- `Sample { time_s, clip, pose, skin, nodes, slots, drawables }`:
  - `nodes` follows document `skeleton.nodes` array order and carries each
    node's `id`, `parent`, sampled `local` `Transform2d` and `world` `Affine2`;
    `attachment_id`, `layer`, `draw_order`, `blend_mode`, `tint`, `dark_tint`,
    `pivot`, attachment `kind`, `attachment_world` and `visible`;
  - `drawables` contains only visible slots sorted for drawing and repeats the
    slot's `blend_mode`, evaluated `tint` and evaluated `dark_tint`. A sample
    omits `blend_mode` when it is `normal`, `tint` when it is the identity
    white and `dark_tint` when the slot has no dark end, so the legacy wire
    shape is unchanged; consumers treat an absent mode as source-over, an
    absent tint as white with alpha 1 and an absent dark end as the light end.
    Sampling never composites pixels or inspects the framebuffer; the renderer
    applies the alpha contract and the straight tint multiplier in the
    [workspace schema guide](../../README.md#slot-tint-and-color-tracks-v7).
  - `tint` is the effective straight light end: the slot's static `Slot::tint`
    unless a mask-allowed `Clip::color_tracks` track with `layer = light` keys
    that slot, in which case the sampled color replaces it. `dark_tint` is the
    effective dark end from `Slot::dark_tint` and a `layer = dark` track, and
    is absent when neither carries one. `stepped` holds the left key, `linear`
    and `cubic_bezier` interpolate all four channels by the same segment
    parameter, times before the first key use the first color and times after
    the last key use the last. Layered `mix` and `crossfade` compose each end
    like a scalar channel, relative to its own static color, so a dark end
    fades toward the light end only when the two are equal.
- `SampleError` is serde-tagged by `kind`: `non_finite_time`, `unknown_clip`,
  `unknown_skin`, `unknown_pose`, `invalid_constraint` (with `constraint` and
  `reason`) and `unsupported_constraint`. Every schema v2 kind has a solver, so
  ordinary `sample` no longer emits `unsupported_constraint`; the variant stays
  in the public error shape for callers that match it.
- `constraint_influence_at(&AnimDocument, Option<&ClipId>, f64, &ConstraintId)
  -> Option<f64>` resolves one stack entry's effective influence exactly as
  sampling does (`enabled ? influence_track(t) ?? blend : 0`, clamped to
  `0..=1`) and returns `None` for an unknown constraint. Authoring code uses it
  to decide whether a mode switch is meaningful at a frame.
- `evaluation_order(&AnimDocument) -> Result<ConstraintEvaluationOrder,
  SampleError>` reports the two phases `sample` runs without sampling: the
  `driver_prepass` reuses the sampler's own dependency plan (each
  `EvaluationStep` carries its `document_index` and `driver_depth`, where `0`
  marks a source driver), and `constraint_stack` lists every non-driver entry in
  document order. The order is a pure function of the document, so it never
  mutates anything, and a document the sampler rejects for a duplicate writer
  or a driver cycle fails with the same error.
- `clip_mask_allows_node(&AnimDocument, &Clip, &NodeId) -> bool` reports whether
  a clip's mask lets that node's transform keys apply, so a writer can check a
  key it is about to add instead of discovering the mask at sample time.
- All request/result/error types derive `Serialize` and `Deserialize` for
  WASM/MCP callers.

## Matrix layout

`Affine2` stores the homogeneous matrix

```text
[ m11 m12 tx ]
[ m21 m22 ty ]
[  0   0   1 ]
```

and maps a point to `(m11*x + m12*y + tx, m21*x + m22*y + ty)`. `a.mul(b)` is
`a * b` (apply `b` first, then `a`), matching column-vector matrix
multiplication. `Affine2::from_transform` builds `T * R * S` with
counter-clockwise rotation in radians; scale is applied first, then rotation,
then translation. Render adapters targeting a Y-down framebuffer flip Y only at
presentation.

## Tests

`cargo test --manifest-path animator/Cargo.toml` covers fixture sampling,
boundary and looping samples,
masks and inversion, stepped attachment/draw-order changes, cubic Bezier easing,
raw rotation interpolation, poses, arbitrary node order, nonuniform transforms,
skin/layer hiding, fixture `upper_ik` target tolerance and both bend sides,
reachable/unreachable/disabled/degenerate/singular IK, analytic offset
geometry, three-link CCD fallback, partial blend, parent transforms, world
transform copy with offset, ordered constraints, invalid-chain rejection,
ordered influence curves (full/partial/zero at keys and between them, stepped
and linear interpolation, keyed override of a zero legacy `blend`, Bezier
overshoot clamping and looping-time normalization, and the resulting visible
node, slot and drawable pose), the three
modifier solvers (look-at with transformed parents, offset and magnitude clamp,
rotation-limit wrap/in-range/multi-turn cases, channel-weighted
`copy_transform` through a transformed parent), sequential document order with
fresh forward kinematics, zero-influence skipping of the
`spring_bone` kind, the mix composite-influence rule (keyed curves resolved from
normalized layer times, override/additive folding and clamping, baked
zero-influence replay with no second constraint pass, crossfade endpoints,
temporal driver through a timed `foot_lock`/`spring_bone` and across a
weight-zero later layer), angle offsets applied before the constraint pass,
and the solved `spring_bone` kind (inertial lag and recovery, parent-rotation
drive with an empty history, exact rest under a static drive, authored
`offset`/`velocity` seeding, loop-periodic and forward/reverse/shuffled seek
identity, extreme stiffness/gravity/offset/time inputs staying finite,
zero-influence no-op with no document mutation, the no-clip gravity
`gravity / stiffness` equilibrium, the `max_offset` displacement bound and
stack order, overlapping parent→child chains: an earlier spring's recorded
movement changing the next link while the head link stays bit-identical to the
same entry sampled alone, per-entry lag tuning along one feed, damping tuning of
a fed tip's settle with repeated and independently rebuilt sampling staying
bit-identical, a disabled /
zero-influence / later-ordered link leaving its child standalone, unrelated
branches neither feeding nor disturbing each other, chained purity under
forward/reverse/shuffled seeks and a looping period, a chained stack staying
finite and inside each `max_offset` at extreme parameters, chained sampling
cost staying proportional to the spring count rather than recursive, and a
discontinuous looping seam whose same-frame seeks stay bit-identical while
adjacent representable times keep their authored jump and a continuous loop
stays whole-period invariant without live replay state), two-bone
IK reach from a
rest and from rotated uniform and non-uniform parents, the world-space
reach staying exact while link lengths follow the parent distortion, a
non-uniform local chain scale skipping the solve, pole-side and
preserved-incoming-bend selection in both directions while approaching,
reaching and retracting from full extension, a chain pinned onto its own tip
end at exactly full extension staying put (elbow, tip and a bounded stretch
scale all within `1e-12`) while a target a nanometre inside the reach still
bends,
a bounded stretch across reach,
rotated uniform and sheared parents keeping the document-space pole side, a
pole on or within rounding noise of the base-target line falling back to the
incoming elbow side, out-of-reach extension and too-close
folding without length change,
partial blend, disabled/zero-influence no-ops and degenerate/singular
two-bone chains, foot-lock window pinning, half-open start/end boundaries,
outside-window and no-clip inertness, looping wraps, unreachable-anchor
extension, single-link short chains and ordered foot-lock/limit stacks,
serialization/determinism, layered mixing: override weights 0/1/midpoint,
unkeyed and masked channel preservation, additive base-relative deltas and raw
radians, ordered composition, explicit discrete track policies and draw order,
crossfade endpoints/midpoint, post-mix single IK solve, invalid weights/IDs/
times and no document mutation, the orbit editor demo fixture pose/wrap reference,
sequential playback/direct seek/repeated-evaluation agreement for a clip whose
IK influence is keyed and whose discrete attachment changes with time, mapped
playback matching direct seeks at identical times,
playback events: unsorted/tied ordering, start zero keys, exact zero and
duration endpoints, repeated advance versus one multi-wrap advance, no
duplicates, mask independence, non-loop clamping, invalid times/clips/event
keys, event limits and batch/error JSON roundtrips, and motion diagnostics:
continuous and broken looping clips comparing the authored end before wrapping,
known velocity/acceleration peaks and bounds, planted versus sliding explicit
contact windows, joint angle limit violations, non-loop clips, invalid ranges
and errors, sample-budget boundaries, report/error JSON roundtrips and
unchanged input, issue thresholds: no findings by default, planted versus
sliding contacts, rest-relative segment stretch, loop seam gap and velocity
mismatch against the authored end, speed and rotation peaks with exact times,
jerk diagnostics: a smooth constant-velocity control, an isolated velocity
kink located by node and grid time, independent per-node spikes with
deterministic ordering, frame-rate scaling of the finite-difference peak
(`2 / dt^2`) and short-grid/edge behaviour, path turns over an L-shaped corner
and a quarter-circle arc at five sample rates, straight/stationary/repeated
positions, uniform-scale invariance and legacy reports without the field, floor
tests requiring explicit nodes and a floor, deterministic ordering and
`MAX_MOTION_ISSUES` truncation, invalid threshold rejection and legacy
request/report JSON parsing; retargeting: identity preservation of tracks/timing/easing/
events/masks with sampling equivalence, distinct proportion rigs with explicit
translation scaling and raw radians, off-grid keys, source masks and mask
maps/mismatches, unmatched channels, invalid maps, degenerate/non-finite
scale rejection, enabled-constraint rejection, motion options (speed, amplitude,
mirror, included_nodes subset), baked zero-key sources with an enabled stack,
nonzero keyed influence rejection, result validation,
serialization and unchanged inputs; procedural authoring: breathing sample
poses and rest/local baselines, opposing walk limbs and torso bob, phase and
overlap tuning, exact loop seams and near-seam convergence, tunable rig
proportions/amplitudes/durations and optional torso bob, invalid bindings,
collisions, ids, finite ranges, easing and documents, JSON request/result
roundtrips, editability and unchanged inputs; additive angle modifier presets:
zero angle and non-target clip identity with the ordinary sample, weight and
signed degree clamp per joint in radians, independent joints, constraint
ordering, looping-clip continuity, repeated-call determinism and no document
mutation, malformed preset validation on the neutral path, the absent/zero
`fade_fraction` identity and serialized legacy shape, exact neutral fade
endpoints and clamped/wrapped fade times, smoothstep ramp monotonicity and
symmetry, unchanged interior offsets and untouched non-preset nodes, malformed
fade rejection, standalone preset JSON parsing, and alpha contour extraction: empty and fully solid masks, threshold inclusivity and equality, single pixels and stripes, merged neighbours, clockwise outer and counter-clockwise hole winding with exact areas, diagonal solid contact as separate islands, a diagonal empty pinch visiting one hole vertex twice, bounded implicit closure, determinism, and rejected dimensions, lengths, coverage values and thresholds; alpha contour triangulation: empty sets, rectangles, concave contours, diagonal islands, holes, islands nested in holes, concave holes, positive winding on every triangle, exact area conservation, determinism, displayable errors, and rejection of self-touching pinched holes, self-intersections, overlapping contours, non-axis edges, degenerate rings, unparented holes and invalid same-winding nesting; triangle defect diagnostics: healthy clips, a flattening scale collapsing both triangles at the flat sample with an undefined orientation, a sparse deform foldover inverting exactly one triangle, global mirroring reported as `mirrored` with no inversion and clockwise evaluated winding, weighted two-bone skinning staying clean, sparse deformation leaving unkeyed vertices at rest, bounded truncation with complete counts, and invalid clip/skin/pose/sample-count/threshold rejection; and bend volume measurements: a weighted reference bar whose bind pose is the authored mesh, a hand-derived blend match at 30/60/90/120 degrees, joint thinning against the exact blend determinant, minimum and whole-bar area loss, the first folded seam triangle near 117.9 degrees, an authored one-key sparse correction that restores bind thickness and the reference contour within `1e-9` while keeping every triangle's winding, the singular 180-degree cross-section, and a diagnostic report that normalises the 90-degree area loss away.

Arc-length path checks cover an exact 3-4-5 straight length and midpoint, the
outgoing side of a join and its one-sided neighbours, open-path clamping at
both ends, implicit closure and wrapping of a closed square, a four-quarter
cubic circle against the known unit-circle perimeter and quarter points, a
nonuniform cubic whose arc-length midpoint differs from its raw parameter, the
geometric midpoint of a symmetric cubic, normalized sampling as a fraction of
total length, dropped zero-length segments, non-finite points/parameters and
size limits, cusp and loop tangent fallbacks, finite unit tangents over a
closed mixed path with repeated-call identity, and `PathSpec`/`PathSample`/
`PathError` JSON roundtrips.

`bone_path` checks cover even spacing along an open path with matching world
tangents, the exact join where the outgoing leg takes over position and
tangent, open clamping past the end and from a negative start, closed wrapping
including a joint at full perimeter sampling the start, exact path positions
under a rotated, translated and scaled parent, preserved local scale and bone
length, bit-identical repeated sampling, influence blending from the incoming
pose, a disabled entry leaving the pose untouched, and rejected non-contiguous
chains, degenerate paths and non-positive spacing. Chain-scale checks cover
tangent identity after a RON reopen with the mode omitted, exact spanning of the
next sample across a corner, terminal scale and tangent preservation, a doubled
parent scale divided out of the local factor, a kept mirrored scale sign, a
coincident-sample fallback without `NaN`, and a changing weighted curve at the
bind and driven poses. Schema contract tests cover the v1 version gate, empty,
over-long, unknown, duplicate and non-contiguous chains, non-positive or
non-finite spacing and start, empty or non-finite paths, a path that collapses
to one point, a bulging closed cubic that stays valid, default-mode omission
with chain-scale roundtrips on v2 and v6, and `PathSpec` JSON roundtrips.

`motion_variants` checks cover identical regeneration for the same request,
preserved base-clip duration and verification grid, zero world-space support
drift under a base clip that both translates and rotates the support node's
parents, distinct evaluated channel poses per variant, a moving-target support
frame, rejection of non-finite sample times, and unknown clips, skins, support
nodes and targets, empty or duplicate channels, zero amplitudes, invalid key
intervals, out-of-range variant and sample counts, non-finite support offsets
and out-of-range amplitudes, with the document unchanged after generation and
sampling.
