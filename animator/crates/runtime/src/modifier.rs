//! Ordered modifier solvers for the schema v2 constraint kinds.
//!
//! The sampler applies constraints in document order exactly once, after the
//! pose, the clip transform tracks, the additive angle offsets and (for layered
//! mixing) all layer weights are combined. This module holds the deterministic
//! per-entry solvers for `look_at`, `rotation_limit`, `copy_transform`,
//! `two_bone_ik`, `foot_lock` and `spring_bone`. Every kind that schema v2
//! defines now has a solver, so no entry is skipped silently.
//!
//! Every solver returns the candidate local transform of the node(s) it owns
//! and never touches other locals or the document. The caller blends every
//! candidate from the matching pre-constraint local by the sampled influence,
//! so zero influence is an exact no-op and partial influence is a componentwise
//! local interpolation on the same fields as the v1 `ik`/`transform` blends.
//!
//! Conventions shared with the v1 solvers:
//!
//! - parent space is the frame the node actually inherits (see
//!   [`inherited_parent_frame`]), so rotated, translated and non-uniformly
//!   scaled parent hierarchies are handled exactly under independent rotation
//!   and scale inheritance too;
//! - rotations stay raw counter-clockwise radians and are placed on the nearest
//!   `2*pi`-equivalent branch to the incoming local before blending, so direct
//!   and partial influence never flip by a full turn;
//! - degenerate geometry (singular parent matrix, non-finite decomposition or a
//!   zero-length aim direction) leaves the node unchanged instead of producing
//!   NaN. Document validation already rejects unknown node references.
//!
//! `spring_bone` is the one solver that reads a signal other than the current
//! pose: it replays a bounded, fixed-step window of the *unconstrained* animated
//! pose through the node (see [`SpringDrive`]). That replay is a pure function
//! of the document and the sampled time, so random access, repeated evaluation
//! and reverse seeking stay bit-identical, and the constraint stack is never
//! re-entered from inside a solver.

use std::collections::HashMap;

use avengine_animator_schema::{
    AnimDocument, Clip, ConstraintId, CopyCoefficients, FootLockWindow, Mask, NodeId, PathMode,
    PathSegment, PathSpec, SpringHistory, Transform2d, Vec2, WeightedPathPoint, WeightedPathSegment,
    WeightedPathSpec,
};

use super::path_deform::offset_point;
use super::{
    affine_inverse, apply_transform_tracks, copy_ratio, decompose_world, forward_worlds,
    inherited_parent_frame, normalize_time, world_origin, wrap_angle, Affine2, PathGeometry,
    SampleError,
};

/// Resolved document context shared by the modifier solvers of one constraint
/// pass: the document (for parents) and its node id index.
pub(crate) struct SolveContext<'a> {
    document: &'a AnimDocument,
    node_index: &'a HashMap<&'a str, usize>,
}

impl<'a> SolveContext<'a> {
    pub(crate) fn new(document: &'a AnimDocument, node_index: &'a HashMap<&'a str, usize>) -> Self {
        Self {
            document,
            node_index,
        }
    }

    pub(crate) fn index(
        &self,
        constraint: &ConstraintId,
        field: &str,
        node: &NodeId,
    ) -> Result<usize, SampleError> {
        self.node_index
            .get(node.as_str())
            .copied()
            .ok_or_else(|| SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("unknown {field} node {node:?}"),
            })
    }

    /// Parent frame in which this node's local transform is expressed.
    ///
    /// This applies the node's independent rotation and scale inheritance flags
    /// to the raw parent world, so solvers never assume full inheritance.
    pub(crate) fn parent_world(&self, worlds: &[Affine2], index: usize) -> Affine2 {
        let node = &self.document.skeleton.nodes[index];
        match &node.parent {
            Some(parent) => inherited_parent_frame(
                worlds[*self
                    .node_index
                    .get(parent.as_str())
                    .expect("validated document parent must exist")],
                node,
            ),
            None => Affine2::IDENTITY,
        }
    }
}

/// Aim one node's local `+X` axis at a document-space point.
///
/// The aim direction is resolved in the node's parent space, so the parent
/// rotation, translation and scale are all removed before solving. The solved
/// local rotation is `atan2(direction) + offset_rad` on the nearest
/// `2*pi`-equivalent branch to the incoming local; when `max_angle_rad` is
/// present the magnitude of that local rotation is clamped into
/// `-max_angle_rad..=max_angle_rad`. A zero-length or non-finite aim direction
/// (the node origin already sits on the target) leaves the node unchanged.
pub(crate) fn solve_look_at(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    node: &NodeId,
    target: Vec2,
    offset_rad: f64,
    max_angle_rad: Option<f64>,
) -> Result<(usize, Transform2d), SampleError> {
    let index = context.index(constraint, "look_at", node)?;
    let pre = locals[index];
    let unchanged = (index, pre);

    if !target.x.is_finite() || !target.y.is_finite() {
        return Ok(unchanged);
    }
    let parent_world = context.parent_world(worlds, index);
    let Some(inverse_parent) = affine_inverse(parent_world) else {
        return Ok(unchanged);
    };
    let local_target = inverse_parent.transform_point(target);
    let direction = Vec2::new(
        local_target.x - pre.translation.x,
        local_target.y - pre.translation.y,
    );
    if !direction.x.is_finite()
        || !direction.y.is_finite()
        || (direction.x == 0.0 && direction.y == 0.0)
    {
        return Ok(unchanged);
    }
    let solved = direction.y.atan2(direction.x) + offset_rad;
    if !solved.is_finite() {
        return Ok(unchanged);
    }
    let mut rotation_rad = nearest_equivalent(solved, pre.rotation_rad);
    if let Some(max_angle_rad) = max_angle_rad {
        rotation_rad = clamp_rotation_magnitude(rotation_rad, max_angle_rad);
    }
    if !rotation_rad.is_finite() {
        return Ok(unchanged);
    }
    Ok((
        index,
        Transform2d {
            rotation_rad,
            ..pre
        },
    ))
}

/// Clamp one node's local rotation into `min_rad..=max_rad`.
///
/// Validation bounds the range to at most one full turn. A local rotation that
/// already has a `2*pi`-equivalent inside the range is kept bit-identical, so
/// wrapping through `+-pi` and raw multi-turn values are both handled without a
/// branch flip. A rotation outside every allowed equivalent is clamped to the
/// range endpoint reachable with the smaller angular change and then placed on
/// the nearest `2*pi`-equivalent branch to the incoming local.
pub(crate) fn solve_rotation_limit(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    node: &NodeId,
    min_rad: f64,
    max_rad: f64,
) -> Result<(usize, Transform2d), SampleError> {
    let index = context.index(constraint, "rotation_limit", node)?;
    let pre = locals[index];
    let span = max_rad - min_rad;
    if !span.is_finite() || span >= std::f64::consts::TAU {
        return Ok((index, pre));
    }
    let rotation_rad = clamp_local_rotation(pre.rotation_rad, min_rad, max_rad);
    if !rotation_rad.is_finite() {
        return Ok((index, pre));
    }
    Ok((
        index,
        Transform2d {
            rotation_rad,
            ..pre
        },
    ))
}

/// Copy `source` transform channels onto `target`, each scaled by its
/// coefficient in `0..=1`.
///
/// Channels use the same world conventions as the v1 `transform` constraint:
/// `translation` copies the source world origin into the target's parent space,
/// `rotation` copies the source world rotation minus the target parent's world
/// rotation, and `scale` copies the source world scale divided by the target
/// parent's world scale. Each channel coefficient is an independent weight
/// between the incoming local value (`0`, untouched) and the fully copied value
/// (`1`, exact copy). A singular parent world leaves the dependent channels
/// untouched; non-finite results keep the incoming local value for that
/// channel.
pub(crate) fn solve_copy_transform(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    source: &NodeId,
    target: &NodeId,
    coefficients: &CopyCoefficients,
) -> Result<(usize, Transform2d), SampleError> {
    let source_index = context.index(constraint, "copy_transform source", source)?;
    let target_index = context.index(constraint, "copy_transform target", target)?;
    if source_index == target_index {
        return Err(SampleError::InvalidConstraint {
            constraint: constraint.clone(),
            reason: "copy_transform source and target must differ".to_owned(),
        });
    }
    let pre = locals[target_index];
    let mut candidate = pre;
    let source_world = worlds[source_index];
    let parent_world = context.parent_world(worlds, target_index);

    if coefficients.translation_x != 0.0 || coefficients.translation_y != 0.0 {
        if let Some(inverse_parent) = affine_inverse(parent_world) {
            let copied = inverse_parent.transform_point(world_origin(source_world));
            let x = mix(pre.translation.x, copied.x, coefficients.translation_x);
            let y = mix(pre.translation.y, copied.y, coefficients.translation_y);
            if x.is_finite() && y.is_finite() {
                candidate.translation = Vec2::new(x, y);
            }
        }
    }

    if coefficients.rotation != 0.0 {
        let source_rotation = decompose_world(source_world).rotation_rad;
        let parent_rotation = decompose_world(parent_world).rotation_rad;
        let copied = nearest_equivalent(source_rotation - parent_rotation, pre.rotation_rad);
        let rotation_rad = mix(pre.rotation_rad, copied, coefficients.rotation);
        if rotation_rad.is_finite() {
            candidate.rotation_rad = rotation_rad;
        }
    }

    if coefficients.scale_x != 0.0 || coefficients.scale_y != 0.0 {
        let source_scale = decompose_world(source_world).scale;
        let parent_scale = decompose_world(parent_world).scale;
        let copied = Vec2::new(
            copy_ratio(source_scale.x, parent_scale.x),
            copy_ratio(source_scale.y, parent_scale.y),
        );
        let x = mix(pre.scale.x, copied.x, coefficients.scale_x);
        let y = mix(pre.scale.y, copied.y, coefficients.scale_y);
        if x.is_finite() && y.is_finite() {
            candidate.scale = Vec2::new(x, y);
        }
    }

    Ok((target_index, candidate))
}

/// Solve a two-bone chain `root -> mid -> tip` toward the `target` node.
///
/// Only `root` and `mid` rotate; `tip` keeps its local transform, so every
/// local translation and scale in the chain is preserved exactly and no link is
/// ever stretched. The end effector is the tip bone end
/// `world(tip) * (length.unwrap_or(0), 0)`, the same convention as the v1 `ik`
/// chain end.
///
/// In root-parent space the first link runs from the root origin to the mid
/// origin (`root_scale * |mid.translation|`, direction `root rotation +
/// atan2(mid.translation)`) and the second link runs from the mid origin to the
/// tip bone end (`root_scale * mid_scale * |tip end offset|`, direction `root
/// rotation + mid rotation + atan2(tip end offset)`). Inside the reachable
/// annulus the solve is exact; outside it the chain extends or folds as tightly
/// as the two links allow. The elbow branch follows the document-space `pole`
/// side of the root-target line when one is present, otherwise the incoming
/// bend direction (its second link's turn relative to its first) with a
/// deterministic positive-side tie. Solved
/// rotations are placed on the nearest `2*pi`-equivalent branch to the incoming
/// locals. A singular parent world, a non-uniform local scale on the root or
/// mid joint, or a degenerate link length leaves the chain unchanged instead of
/// producing NaN. An invertible non-uniform parent world is supported: the
/// solve runs in the root parent space, so the parent-space reach stays exact
/// while the resulting world-space link lengths can depend on direction.
///
/// `stretch_limit` and `squash_limit` optionally bound a uniform scale of the
/// whole chain (applied to the root local scale) so an out-of-reach target
/// stretches the links and a too-close target squashes them. Each is a fraction
/// of the chain's rest reach, within `0.0..=1.0` for stretch and `0.0..1.0` for
/// squash. Without them the solve is rigid, and the configured bounds always cap
/// the returned scale.
pub(crate) fn solve_two_bone_ik(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    root: &NodeId,
    mid: &NodeId,
    tip: &NodeId,
    target: &NodeId,
    pole: Option<Vec2>,
    stretch_limit: Option<f64>,
    squash_limit: Option<f64>,
) -> Result<Vec<(usize, Transform2d)>, SampleError> {
    let root_index = context.index(constraint, "two_bone_ik root", root)?;
    let mid_index = context.index(constraint, "two_bone_ik mid", mid)?;
    let tip_index = context.index(constraint, "two_bone_ik tip", tip)?;
    let target_index = context.index(constraint, "two_bone_ik target", target)?;
    if target_index == root_index || target_index == mid_index || target_index == tip_index {
        return Err(SampleError::InvalidConstraint {
            constraint: constraint.clone(),
            reason: "two_bone_ik target must not be part of the solved chain".to_owned(),
        });
    }
    for (child_index, parent) in [(mid_index, root), (tip_index, mid)] {
        let actual = context.document.skeleton.nodes[child_index].parent.as_ref();
        if actual != Some(parent) {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!(
                    "two_bone_ik chain must be contiguous parent-to-child root-to-tip; {:?} is not a child of {parent:?}",
                    context.document.skeleton.nodes[child_index].id
                ),
            });
        }
    }

    let root_local = locals[root_index];
    let mid_local = locals[mid_index];
    let tip_local = locals[tip_index];
    let Some(inverse_parent) = affine_inverse(context.parent_world(worlds, root_index)) else {
        return Ok(Vec::new());
    };
    let (root_scale, mid_scale) = match (
        uniform_positive_scale(root_local.scale),
        uniform_positive_scale(mid_local.scale),
    ) {
        (Some(root_scale), Some(mid_scale)) => (root_scale, mid_scale),
        _ => return Ok(Vec::new()),
    };

    let tip_length = context.document.skeleton.nodes[tip_index]
        .length
        .unwrap_or(0.0);
    // Tip bone end relative to the mid origin, in mid space.
    let tip_end_offset =
        Affine2::from_transform(tip_local).transform_point(Vec2::new(tip_length, 0.0));
    let first_length = root_scale * mid_local.translation.x.hypot(mid_local.translation.y);
    let second_length = root_scale * mid_scale * tip_end_offset.x.hypot(tip_end_offset.y);

    let target_point = inverse_parent.transform_point(world_origin(worlds[target_index]));
    let origin = root_local.translation;
    let scale = bounded_reach_scale(
        origin,
        target_point,
        first_length,
        second_length,
        stretch_limit,
        squash_limit,
    );
    if !scale.is_finite() {
        return Ok(Vec::new());
    }
    let first_length = first_length * scale;
    let second_length = second_length * scale;
    let root_local = Transform2d {
        scale: Vec2::new(root_local.scale.x * scale, root_local.scale.y * scale),
        ..root_local
    };
    let pole_local = pole.map(|pole| inverse_parent.transform_point(pole));
    let Some((root_rotation, mid_rotation)) = solve_two_link_rotations(
        origin,
        target_point,
        first_length,
        second_length,
        mid_local.translation.y.atan2(mid_local.translation.x),
        tip_end_offset.y.atan2(tip_end_offset.x),
        pole_local,
        root_local.rotation_rad,
        mid_local.rotation_rad,
    ) else {
        return Ok(Vec::new());
    };

    Ok(vec![
        (
            root_index,
            Transform2d {
                rotation_rad: root_rotation,
                ..root_local
            },
        ),
        (
            mid_index,
            Transform2d {
                rotation_rad: mid_rotation,
                ..mid_local
            },
        ),
    ])
}

/// Place a contiguous root-to-tip `chain` along an authored open or closed path.
///
/// Joint `i` is pinned to the path at arc length `start + i * spacing` in rig
/// units: its world origin becomes the sampled position and its world rotation
/// becomes the sampled unit tangent's angle, so the chain follows both the
/// shape and the direction of travel. An open path clamps every distance into
/// `[0, length]`, so joints past the end stack on the last point; a closed path
/// wraps with `rem_euclid`, so the chain keeps walking around the loop.
///
/// Each joint is solved against the world its parent has after the earlier
/// joints of the same chain were placed, so a transformed parent above the
/// chain root is fully accounted for and a long chain stays consistent inside
/// one pass. Only translation and rotation are written; every local scale and
/// the bone `length` are preserved, so nothing is stretched. Solved rotations
/// are placed on the nearest `2*pi`-equivalent branch to the incoming local,
/// and the caller blends both channels by the entry's influence.
///
/// A path that cannot be resolved, a non-positive or non-finite `spacing`, a
/// non-finite `start`, a singular parent world or a non-contiguous chain is
/// rejected as an invalid constraint, matching the other multi-node solvers.
/// Sampling is a pure function of the resolved path and the incoming pose, so
/// repeated evaluation of one document at one time is bit-identical.
#[allow(clippy::too_many_arguments)]
pub(crate) fn solve_bone_path(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    chain: &[NodeId],
    spec: &PathSpec,
    spacing: f64,
    start: f64,
    mode: PathMode,
) -> Result<Vec<(usize, Transform2d)>, SampleError> {
    let indices = chain_indices(context, constraint, chain, spacing, start, "bone_path")?;
    let path = PathGeometry::resolve(spec).map_err(|error| SampleError::InvalidConstraint {
        constraint: constraint.clone(),
        reason: format!("bone_path path is invalid: {error}"),
    })?;
    place_chain(
        context,
        constraint,
        locals,
        worlds,
        &indices,
        &path,
        spacing,
        start,
        mode,
        "bone_path",
    )
}

/// Validate and resolve the contiguous chain and spacing shared by the path
/// solvers.
fn chain_indices(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    chain: &[NodeId],
    spacing: f64,
    start: f64,
    kind: &str,
) -> Result<Vec<usize>, SampleError> {
    if chain.is_empty() {
        return Err(SampleError::InvalidConstraint {
            constraint: constraint.clone(),
            reason: format!("{kind} chain must not be empty"),
        });
    }
    let mut indices = Vec::with_capacity(chain.len());
    for node in chain {
        indices.push(context.index(constraint, kind, node)?);
    }
    for (position, pair) in indices.windows(2).enumerate() {
        let actual = context.document.skeleton.nodes[pair[1]].parent.as_ref();
        if actual != Some(&chain[position]) {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!(
                    "{kind} chain must be contiguous parent-to-child root-to-tip; {:?} is not a child of {:?}",
                    chain[position + 1], chain[position]
                ),
            });
        }
    }
    if !spacing.is_finite() || spacing <= 0.0 || !start.is_finite() {
        return Err(SampleError::InvalidConstraint {
            constraint: constraint.clone(),
            reason: format!("{kind} spacing must be positive and start must be finite"),
        });
    }
    Ok(indices)
}

/// Place the contiguous chain `indices` along an already resolved path.
#[allow(clippy::too_many_arguments)]
fn place_chain(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    indices: &[usize],
    path: &PathGeometry,
    spacing: f64,
    start: f64,
    mode: PathMode,
    kind: &str,
) -> Result<Vec<(usize, Transform2d)>, SampleError> {
    match mode {
        PathMode::Tangent => place_chain_on_path(
            context, constraint, locals, worlds, indices, path, spacing, start, kind,
        ),
        PathMode::ChainScale => place_chain_spanning_path(
            context, constraint, locals, worlds, indices, path, spacing, start, kind,
        ),
    }
}

/// Place the contiguous chain `indices` along an already resolved path.
#[allow(clippy::too_many_arguments)]
fn place_chain_on_path(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    indices: &[usize],
    path: &PathGeometry,
    spacing: f64,
    start: f64,
    kind: &str,
) -> Result<Vec<(usize, Transform2d)>, SampleError> {
    let nodes = &context.document.skeleton.nodes;
    let mut solved = Vec::with_capacity(indices.len());
    // World of the previous chain entry, or the first entry's inherited parent
    // frame before the loop starts; each entry filters it by its own flags.
    let mut parent_world = context.parent_world(worlds, indices[0]);
    for (position, &index) in indices.iter().enumerate() {
        let frame = if position == 0 {
            parent_world
        } else {
            inherited_parent_frame(parent_world, &nodes[index])
        };
        let pre = locals[index];
        let distance = start + position as f64 * spacing;
        let Ok(sample) = path.sample_at_length(distance) else {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("{kind} distance {distance} cannot be sampled"),
            });
        };
        let Some(inverse_parent) = affine_inverse(frame) else {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("{kind} parent world is singular"),
            });
        };
        let translation = inverse_parent.transform_point(sample.position);
        let parent_rotation = decompose_world(frame).rotation_rad;
        let rotation_rad = tangent_rotation(
            sample.tangent.y.atan2(sample.tangent.x),
            parent_rotation,
            pre.shear.y,
            pre.rotation_rad,
        );
        if !translation.x.is_finite() || !translation.y.is_finite() || !rotation_rad.is_finite() {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("{kind} produced a non-finite transform"),
            });
        }
        let candidate = Transform2d {
            translation,
            rotation_rad,
            scale: pre.scale,
            shear: pre.shear,
        };
        parent_world = frame.mul(Affine2::from_transform(candidate));
        solved.push((index, candidate));
    }
    Ok(solved)
}

/// Place the contiguous chain `indices` so each authored segment spans the
/// curve between consecutive arc-length samples.
///
/// The root joint is pinned to the first sample. Every later joint keeps its
/// sampled local translation, so it starts at the tip of the bone before it.
/// Each non-terminal bone then rotates and scales along its local x axis until
/// that tip lands on the next sample, which resolves the rotation and the local
/// x scale together in the inherited parent frame: the parent's own scale is
/// already part of that frame, so a stretched ancestor never compounds into the
/// descendant's length. A coincident next sample, a missing or zero local x
/// offset, a next point the local x axis cannot reach, a non-finite result and
/// a singular parent frame all fall back to the sampled transform, and the
/// terminal bone has no next sample so it keeps its sampled scale and takes the
/// path tangent at its own distance. Mirrored local scale keeps its sign.
#[allow(clippy::too_many_arguments)]
fn place_chain_spanning_path(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    indices: &[usize],
    path: &PathGeometry,
    spacing: f64,
    start: f64,
    kind: &str,
) -> Result<Vec<(usize, Transform2d)>, SampleError> {
    let nodes = &context.document.skeleton.nodes;
    let mut solved = Vec::with_capacity(indices.len());
    let mut parent_world = context.parent_world(worlds, indices[0]);
    for (position, &index) in indices.iter().enumerate() {
        let frame = if position == 0 {
            parent_world
        } else {
            inherited_parent_frame(parent_world, &nodes[index])
        };
        let pre = locals[index];
        let distance = start + position as f64 * spacing;
        let Ok(sample) = path.sample_at_length(distance) else {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("{kind} distance {distance} cannot be sampled"),
            });
        };
        let Some(inverse_parent) = affine_inverse(frame) else {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("{kind} parent world is singular"),
            });
        };
        let parent_rotation = decompose_world(frame).rotation_rad;
        let translation = if position == 0 {
            inverse_parent.transform_point(sample.position)
        } else {
            pre.translation
        };
        let terminal = position + 1 == indices.len();
        let (rotation_rad, scale) = if terminal {
            (
                tangent_rotation(
                    sample.tangent.y.atan2(sample.tangent.x),
                    parent_rotation,
                    pre.shear.y,
                    pre.rotation_rad,
                ),
                pre.scale,
            )
        } else {
            let next_distance = start + (position + 1) as f64 * spacing;
            let Ok(next) = path.sample_at_length(next_distance) else {
                return Err(SampleError::InvalidConstraint {
                    constraint: constraint.clone(),
                    reason: format!("{kind} distance {next_distance} cannot be sampled"),
                });
            };
            let child_offset = locals[indices[position + 1]].translation;
            spanning_local(
                frame,
                inverse_parent,
                translation,
                &pre,
                child_offset,
                next.position,
                pre.rotation_rad,
                pre.scale,
            )
        };
        if !translation.x.is_finite()
            || !translation.y.is_finite()
            || !rotation_rad.is_finite()
            || !scale.is_finite()
        {
            return Err(SampleError::InvalidConstraint {
                constraint: constraint.clone(),
                reason: format!("{kind} produced a non-finite transform"),
            });
        }
        let candidate = Transform2d {
            translation,
            rotation_rad,
            scale,
            shear: pre.shear,
        };
        parent_world = frame.mul(Affine2::from_transform(candidate));
        solved.push((index, candidate));
    }
    Ok(solved)
}

/// Resolve the local rotation and length scale that put a child at local offset
/// `child_offset` on `next_world` from inside the parent frame `frame`.
///
/// The child offset stays untouched, so the bone's world length becomes the
/// distance to the next sample by construction. With the local transform
/// `T * R * Sh * S` the authored offset already resolves to
/// `a = (sx * child_offset.x + shx * sy * child_offset.y,
/// shy * sx * child_offset.x + sy * child_offset.y)` in the parent frame; one
/// extra length factor `k = |u| / |a|` applied to both scale axes and a rotation
/// that turns `a` onto `u = inverse(frame) * (next_world - frame *
/// pre.translation)` spans the sample exactly. Solving in the parent frame is
/// what keeps an inherited ancestor scale from compounding, and because `k` is
/// positive a mirrored local scale keeps its sign. When the geometry cannot be
/// spanned (a coincident sample or a zero authored offset) the sampled rotation
/// and scale are returned and the bone keeps its authored length.
fn spanning_local(
    frame: Affine2,
    inverse_parent: Affine2,
    translation: Vec2,
    pre: &Transform2d,
    child_offset: Vec2,
    next_world: Vec2,
    fallback_rotation: f64,
    fallback_scale: Vec2,
) -> (f64, Vec2) {
    let origin = frame.transform_point(translation);
    let local_origin = inverse_parent.transform_point(origin);
    let local_next = inverse_parent.transform_point(next_world);
    let u = Vec2::new(local_next.x - local_origin.x, local_next.y - local_origin.y);
    let target_length = u.x.hypot(u.y);
    let a = Vec2::new(
        pre.scale.x * child_offset.x + pre.shear.x * pre.scale.y * child_offset.y,
        pre.shear.y * pre.scale.x * child_offset.x + pre.scale.y * child_offset.y,
    );
    let authored_length = a.x.hypot(a.y);
    if !target_length.is_finite()
        || !authored_length.is_finite()
        || !u.is_finite()
        || !a.is_finite()
        || target_length <= SPANNING_MIN_LENGTH
        || authored_length <= SPANNING_MIN_LENGTH
    {
        return (fallback_rotation, fallback_scale);
    }
    let factor = target_length / authored_length;
    // `u` and `a` are both in the parent frame, so this difference is already
    // the local rotation; subtracting the parent rotation again would double it.
    let local_angle = u.y.atan2(u.x) - a.y.atan2(a.x);
    if !factor.is_finite() || factor <= 0.0 || !local_angle.is_finite() {
        return (fallback_rotation, fallback_scale);
    }
    (
        nearest_equivalent(local_angle, fallback_rotation),
        Vec2::new(pre.scale.x * factor, pre.scale.y * factor),
    )
}

/// Place the contiguous `chain` along a weighted path evaluated at the current
/// pose.
///
/// Each weighted point is mapped through every driver bone's bind-local frame
/// and averaged by its normalized influence, so the bind pose reproduces the
/// authored shape exactly. A singular or non-finite influence is skipped and
/// the remaining weights renormalize; a point with no usable influence keeps
/// its authored rest position. A keyed deformation of the curve is applied to
/// the live points after the influence average, so an offset moves a knot or
/// handle in document space regardless of which bones drive it. The live curve
/// is resolved before the chain is placed, and validation rejects a driver that
/// is a chain member or a descendant of one so the live curve never depends on
/// the written pose.
#[allow(clippy::too_many_arguments)]
pub(crate) fn solve_weighted_path(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    chain: &[NodeId],
    spec: &WeightedPathSpec,
    deformation: &[Vec2],
    spacing: f64,
    start: f64,
    mode: PathMode,
) -> Result<Vec<(usize, Transform2d)>, SampleError> {
    let indices = chain_indices(context, constraint, chain, spacing, start, "weighted_path")?;
    let rest = crate::mesh::rest_worlds(context.document);
    let mut cursor = 1usize;
    let mut segments = Vec::with_capacity(spec.segments.len());
    for segment in &spec.segments {
        segments.push(match segment {
            WeightedPathSegment::Line { to } => {
                let live = offset_point(
                    live_weighted_point(to, context, worlds, &rest),
                    deformation,
                    cursor,
                );
                cursor += 1;
                PathSegment::Line { to: live }
            }
            WeightedPathSegment::Cubic {
                control1,
                control2,
                to,
            } => {
                let live1 = offset_point(
                    live_weighted_point(control1, context, worlds, &rest),
                    deformation,
                    cursor,
                );
                let live2 = offset_point(
                    live_weighted_point(control2, context, worlds, &rest),
                    deformation,
                    cursor + 1,
                );
                let live_to = offset_point(
                    live_weighted_point(to, context, worlds, &rest),
                    deformation,
                    cursor + 2,
                );
                cursor += 3;
                PathSegment::Cubic {
                    control1: live1,
                    control2: live2,
                    to: live_to,
                }
            }
        });
    }
    let live_start = offset_point(
        live_weighted_point(&spec.start, context, worlds, &rest),
        deformation,
        0,
    );
    let path = PathGeometry::new(live_start, &segments, spec.closed).map_err(|error| {
        SampleError::InvalidConstraint {
            constraint: constraint.clone(),
            reason: format!("weighted_path live path is invalid: {error}"),
        }
    })?;
    place_chain(
        context,
        constraint,
        locals,
        worlds,
        &indices,
        &path,
        spacing,
        start,
        mode,
        "weighted_path",
    )
}

/// Evaluate one weighted path point at the current pose.
fn live_weighted_point(
    point: &WeightedPathPoint,
    context: &SolveContext<'_>,
    worlds: &[Affine2],
    rest: &HashMap<&str, Affine2>,
) -> Vec2 {
    if point.influences.is_empty() {
        return point.point;
    }
    let mut x = 0.0_f64;
    let mut y = 0.0_f64;
    let mut total = 0.0_f64;
    for influence in &point.influences {
        let Some(&index) = context.node_index.get(influence.node.as_str()) else {
            continue;
        };
        let Some(bind) = rest.get(influence.node.as_str()) else {
            continue;
        };
        let Some(inverse_bind) = affine_inverse(*bind) else {
            continue;
        };
        let local = inverse_bind.transform_point(point.point);
        let live = worlds[index].transform_point(local);
        if !live.x.is_finite() || !live.y.is_finite() {
            continue;
        }
        x += influence.weight * live.x;
        y += influence.weight * live.y;
        total += influence.weight;
    }
    if total > 0.0 && total.is_finite() {
        let scaled = Vec2::new(x / total, y / total);
        if scaled.is_finite() {
            return scaled;
        }
    }
    point.point
}

/// Pin the `node` world origin to a document-space `anchor` during the
/// clip-local `windows` that contain `time_s`.
///
/// Windows are half-open `start_s..end_s`, so an anchor is held from its start
/// up to but not including its end. Where the foot already has two ancestors
/// the pin is solved analytically as a two-link chain: the grandparent and the
/// parent rotate while the foot keeps its local transform, so the fixed
/// grandparent-to-parent and parent-to-foot lengths are preserved exactly and
/// the foot origin lands on the anchor without stretching. A foot whose parent
/// has no parent rotates that single parent so the foot origin points at the
/// anchor at its fixed radius (the closest reachable point on that ray).
/// Unreachable anchors extend or fold the links as far as the lengths allow,
/// and a root foot or degenerate geometry leaves the pose unchanged. Callers
/// resolve the window time from the sampled clip; without a clip this solver is
/// never dispatched.
pub(crate) fn solve_foot_lock(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    node: &NodeId,
    anchor: Vec2,
    windows: &[FootLockWindow],
    time_s: f64,
) -> Result<Vec<(usize, Transform2d)>, SampleError> {
    let foot_index = context.index(constraint, "foot_lock", node)?;
    if !anchor.x.is_finite() || !anchor.y.is_finite() || !time_s.is_finite() {
        return Ok(Vec::new());
    }
    let inside_window = windows
        .iter()
        .any(|window| time_s >= window.start_s && time_s < window.end_s);
    if !inside_window {
        return Ok(Vec::new());
    }

    let Some(parent_id) = context.document.skeleton.nodes[foot_index].parent.clone() else {
        return Ok(Vec::new());
    };
    let Some(parent_index) = context.node_index.get(parent_id.as_str()).copied() else {
        return Ok(Vec::new());
    };
    let grandparent_index = context.document.skeleton.nodes[parent_index]
        .parent
        .as_ref()
        .and_then(|grandparent| context.node_index.get(grandparent.as_str()).copied());

    let foot_local = locals[foot_index];
    let parent_local = locals[parent_index];
    let Some(inverse_grandparent_parent) =
        affine_inverse(context.parent_world(worlds, grandparent_index.unwrap_or(parent_index)))
    else {
        return Ok(Vec::new());
    };
    let anchor_local = inverse_grandparent_parent.transform_point(anchor);
    let offset_angle = foot_local.translation.y.atan2(foot_local.translation.x);

    let Some(grandparent_index) = grandparent_index else {
        // One articulated link: point the parent at the anchor, fixed radius.
        let Some(parent_scale) = uniform_positive_scale(parent_local.scale) else {
            return Ok(Vec::new());
        };
        let length = parent_scale * foot_local.translation.x.hypot(foot_local.translation.y);
        if !length.is_finite() || length <= 0.0 {
            return Ok(Vec::new());
        }
        let origin = parent_local.translation;
        let direction = Vec2::new(anchor_local.x - origin.x, anchor_local.y - origin.y);
        if !direction.x.is_finite() || !direction.y.is_finite() {
            return Ok(Vec::new());
        }
        let target_angle = direction.y.atan2(direction.x);
        let rotation_rad =
            nearest_equivalent(target_angle - offset_angle, parent_local.rotation_rad);
        if !rotation_rad.is_finite() {
            return Ok(Vec::new());
        }
        return Ok(vec![(
            parent_index,
            Transform2d {
                rotation_rad,
                ..parent_local
            },
        )]);
    };

    let grandparent_local = locals[grandparent_index];
    // The analytic two-link solve below treats `parent_local` as fully
    // inheriting the grandparent world. A parent that opts out of the parent
    // rotation or scale composes through a filtered frame instead, so solve
    // that pose directly in the frames the nodes actually inherit.
    if !context.document.skeleton.nodes[parent_index].inherit_rotation
        || !context.document.skeleton.nodes[parent_index].inherit_scale
    {
        return Ok(solve_foot_lock_flagged(
            context,
            worlds,
            locals,
            grandparent_index,
            parent_index,
            foot_index,
            anchor,
        )
        .unwrap_or_default());
    }
    let (Some(grandparent_scale), Some(parent_scale)) = (
        uniform_positive_scale(grandparent_local.scale),
        uniform_positive_scale(parent_local.scale),
    ) else {
        return Ok(Vec::new());
    };
    let first_length =
        grandparent_scale * parent_local.translation.x.hypot(parent_local.translation.y);
    let second_length =
        grandparent_scale * parent_scale * foot_local.translation.x.hypot(foot_local.translation.y);
    let origin = grandparent_local.translation;
    let Some((grandparent_rotation, parent_rotation)) = solve_two_link_rotations(
        origin,
        anchor_local,
        first_length,
        second_length,
        parent_local.translation.y.atan2(parent_local.translation.x),
        offset_angle,
        None,
        grandparent_local.rotation_rad,
        parent_local.rotation_rad,
    ) else {
        return Ok(Vec::new());
    };

    Ok(vec![
        (
            grandparent_index,
            Transform2d {
                rotation_rad: grandparent_rotation,
                ..grandparent_local
            },
        ),
        (
            parent_index,
            Transform2d {
                rotation_rad: parent_rotation,
                ..parent_local
            },
        ),
    ])
}

/// Solve the two-link foot pin in the frames the chain actually inherits.
///
/// The analytic solver assumes `parent` fully inherits the grandparent world.
/// With either inheritance flag disabled the parent's local transform lives in
/// a filtered frame, so the document-space foot origin is not the legacy
/// two-link product. This bounded cyclic-coordinate descent rotates the
/// grandparent and the parent around their own world origins toward the anchor
/// using the exact composition, so it converges for reachable anchors and
/// folds as far as the filtered chain allows otherwise. It returns `None` when
/// a needed frame is singular or a candidate rotation is non-finite.
fn solve_foot_lock_flagged(
    context: &SolveContext<'_>,
    worlds: &[Affine2],
    locals: &[Transform2d],
    grandparent_index: usize,
    parent_index: usize,
    foot_index: usize,
    anchor: Vec2,
) -> Option<Vec<(usize, Transform2d)>> {
    const MAX_PASSES: usize = 48;
    const TOLERANCE_SQUARED: f64 = 1e-18;

    let nodes = &context.document.skeleton.nodes;
    let parent = &nodes[parent_index];
    let foot = &nodes[foot_index];
    let grandparent_frame = context.parent_world(worlds, grandparent_index);
    let foot_local = locals[foot_index];
    let mut grandparent_local = locals[grandparent_index];
    let mut parent_local = locals[parent_index];

    // World origin of the foot for the current candidate rotations.
    let foot_origin = |grandparent_local: &Transform2d, parent_local: &Transform2d| {
        let grandparent_world = grandparent_frame.mul(Affine2::from_transform(*grandparent_local));
        let parent_frame = inherited_parent_frame(grandparent_world, parent);
        let parent_world = parent_frame.mul(Affine2::from_transform(*parent_local));
        let foot_frame = inherited_parent_frame(parent_world, foot);
        let foot_world = foot_frame.mul(Affine2::from_transform(foot_local));
        Vec2::new(foot_world.tx, foot_world.ty)
    };

    for _ in 0..MAX_PASSES {
        let mut moved = false;
        // Rotate the grandparent, then the parent, each measured in the frame
        // that node's own local transform is expressed in.
        for joint in [grandparent_index, parent_index] {
            let current = foot_origin(&grandparent_local, &parent_local);
            if !current.x.is_finite() || !current.y.is_finite() {
                return None;
            }
            let dx = anchor.x - current.x;
            let dy = anchor.y - current.y;
            if dx * dx + dy * dy <= TOLERANCE_SQUARED {
                continue;
            }
            let node = &nodes[joint];
            let frame = if joint == grandparent_index {
                grandparent_frame
            } else {
                let grandparent_world =
                    grandparent_frame.mul(Affine2::from_transform(grandparent_local));
                inherited_parent_frame(grandparent_world, node)
            };
            let Some(inverse_frame) = affine_inverse(frame) else {
                return None;
            };
            let origin = if joint == grandparent_index {
                grandparent_local.translation
            } else {
                parent_local.translation
            };
            let current = inverse_frame.transform_point(current);
            let target = inverse_frame.transform_point(anchor);
            let current_vector = Vec2::new(current.x - origin.x, current.y - origin.y);
            let target_vector = Vec2::new(target.x - origin.x, target.y - origin.y);
            if current_vector.x.hypot(current_vector.y) == 0.0
                || target_vector.x.hypot(target_vector.y) == 0.0
            {
                continue;
            }
            let delta = wrap_angle(
                target_vector.y.atan2(target_vector.x) - current_vector.y.atan2(current_vector.x),
            );
            if !delta.is_finite() || delta == 0.0 {
                continue;
            }
            if joint == grandparent_index {
                grandparent_local.rotation_rad += delta;
            } else {
                parent_local.rotation_rad += delta;
            }
            if !grandparent_local.rotation_rad.is_finite() || !parent_local.rotation_rad.is_finite()
            {
                return None;
            }
            moved = true;
        }
        let current = foot_origin(&grandparent_local, &parent_local);
        if !current.x.is_finite() || !current.y.is_finite() {
            return None;
        }
        let dx = anchor.x - current.x;
        let dy = anchor.y - current.y;
        if !moved || dx * dx + dy * dy <= TOLERANCE_SQUARED {
            break;
        }
    }

    Some(vec![
        (grandparent_index, grandparent_local),
        (parent_index, parent_local),
    ])
}

/// Fixed integration step of the spring replay, in seconds.
const SPRING_STEP_S: f64 = 1.0 / 60.0;

/// Below this length a chain-scale span is treated as coincident or degenerate.
///
/// The solver then keeps the sampled transform instead of dividing by a length
/// that carries no direction, so a stacked sample or a zero local offset can
/// never produce `NaN` or an unbounded scale.
const SPANNING_MIN_LENGTH: f64 = 1e-9;

/// Upper bound on the integrator angular frequency `sqrt(stiffness)`.
///
/// Semi-implicit Euler is stable while `omega * dt < 2`. With the fixed 1/60 s
/// step this bound keeps `omega * dt <= 0.5`, so an arbitrarily large authored
/// `stiffness` cannot make the replay oscillate or diverge.
const SPRING_MAX_OMEGA: f64 = 30.0;

/// Frequency floor used only by the velocity bound, so a free (`stiffness =
/// 0`) spring under gravity still has a finite speed limit.
const SPRING_MIN_OMEGA: f64 = 1.0;

/// Velocity bound factor: `|velocity| <= 4 * omega * max_offset`.
const SPRING_RATE_FACTOR: f64 = 4.0;

/// Longest ancestor walk used to resolve a chain link, in nodes.
///
/// The walk is a hard bound, not an authored limit: a document whose nearest
/// ancestor `spring_bone` node is deeper than this treats the entry as
/// standalone, and a malformed cyclic parent chain cannot loop here.
pub(crate) const SPRING_CHAIN_MAX_WALK: usize = 64;

/// Maximum number of solved chain tracks one constraint pass retains.
///
/// Only nodes that are the nearest `spring_bone` ancestor of a later entry are
/// retained, so a document with a few chains keeps a few tracks; the cap keeps
/// a pathological document with hundreds of springs on one pass bounded.
pub(crate) const SPRING_CHAIN_MAX_TRACKS: usize = 64;

/// Maximum number of replay points retained across all chain tracks of one
/// pass. A retained track costs `history.capacity + 1` points (`<= 257`).
pub(crate) const SPRING_CHAIN_MAX_POINTS: usize = 8192;

/// One replay instant of a solved spring, in world space.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct SpringPoint {
    pub(crate) time_s: f64,
    /// `solved - animated target` world displacement at `time_s`.
    pub(crate) delta: Vec2,
}

/// Bounded world-displacement history of one solved `spring_bone` entry.
///
/// A downstream chain entry replays against this signal instead of the bare
/// animated pose, so an earlier spring's movement reaches its children while
/// each entry still performs exactly one bounded replay. The record holds the
/// entry's own replay instants (origin plus `capacity` steps) and nothing else,
/// so it is bounded by the schema `1..=256` capacity limit. No track re-enters
/// `apply_constraints` and no track observes a later entry, so a chain cannot
/// recurse or grow exponentially.
#[derive(Clone, Debug, Default)]
pub(crate) struct SpringTrack {
    points: Vec<SpringPoint>,
}

impl SpringTrack {
    /// World displacement at `time_s`, linearly interpolated between the
    /// recorded instants and clamped to the recorded range.
    pub(crate) fn delta_at(&self, time_s: f64) -> Vec2 {
        let first = match self.points.first() {
            Some(first) => *first,
            None => return Vec2::new(0.0, 0.0),
        };
        if !time_s.is_finite() || time_s <= first.time_s {
            return first.delta;
        }
        let last = self.points[self.points.len() - 1];
        if time_s >= last.time_s {
            return last.delta;
        }
        let upper = self.points.partition_point(|point| point.time_s <= time_s);
        if upper == 0 || upper >= self.points.len() {
            return last.delta;
        }
        let (before, after) = (self.points[upper - 1], self.points[upper]);
        let span = after.time_s - before.time_s;
        if !span.is_finite() || span <= 0.0 {
            return after.delta;
        }
        let mix = (time_s - before.time_s) / span;
        Vec2::new(
            before.delta.x + (after.delta.x - before.delta.x) * mix,
            before.delta.y + (after.delta.y - before.delta.y) * mix,
        )
    }

    /// Number of retained replay instants.
    pub(crate) fn point_count(&self) -> usize {
        self.points.len()
    }

    /// Scale the recorded motion by the applied influence and replace the last
    /// instant with the displacement the stack actually applied, so a partially
    /// blended entry feeds exactly its own share to the chain.
    pub(crate) fn applied(mut self, weight: f64, applied_world: Vec2) -> Self {
        if weight.is_finite() && weight < 1.0 {
            for point in &mut self.points {
                point.delta = Vec2::new(point.delta.x * weight, point.delta.y * weight);
            }
        }
        if let Some(last) = self.points.last_mut() {
            last.delta = applied_world;
        }
        self
    }
}

/// Downstream side of a chain link: the earlier entry's recorded displacement
/// plus the node indices that inherit it.
///
/// A spring only adds translation to its node's local transform, so the node's
/// linear part is unchanged and every descendant's world origin moves by the
/// same world vector. Applying the recorded delta to those world origins is
/// therefore exact and needs no second forward pass.
pub(crate) struct SpringFeed<'a> {
    track: &'a SpringTrack,
    affected: &'a [usize],
}

impl<'a> SpringFeed<'a> {
    pub(crate) fn new(track: &'a SpringTrack, affected: &'a [usize]) -> Self {
        Self { track, affected }
    }
}

/// Result of one `spring_bone` solve.
///
/// `transform` is the candidate local transform and `track` is the bounded world
/// displacement record a downstream chain entry can replay against. Both are
/// derived from the same single replay; `track` is empty when the entry kept the
/// incoming local (invalid parameters or a non-finite intermediate).
pub(crate) struct SpringSolution {
    pub(crate) index: usize,
    pub(crate) transform: Transform2d,
    pub(crate) track: SpringTrack,
}

impl SpringSolution {
    fn unchanged(index: usize, pre: Transform2d) -> Self {
        Self {
            index,
            transform: pre,
            track: SpringTrack::default(),
        }
    }
}

/// The unconstrained animated pose a `spring_bone` entry is driven by.
///
/// `base` is the sampled pose *before* the constraint pass — node defaults, the
/// named pose and the caller's additive angle offsets — and `clip`/`clip_mask`
/// re-apply the clip transform overlay at an arbitrary time, so the drive keeps
/// the parent motion the node actually inherits. It never re-enters the
/// constraint stack: a spring cannot recurse into itself and cannot observe a
/// later entry.
///
/// Without a clip the drive is the constant animated pose, which is also what a
/// layered `mix` supplies (it has no single clip time). The replay then settles
/// on the spring's static equilibrium, so no-clip sampling is still real
/// secondary motion and still free of hidden state.
///
/// A *downstream* chain entry adds an earlier spring's recorded world
/// displacement ([`SpringFeed`]) on top of that pose. The feed is a finished
/// recording from an earlier entry of the same pass, never a re-entry into
/// `apply_constraints`, so the chain is coupled without recursion and every
/// entry still costs exactly one bounded replay.
pub(crate) struct SpringDrive<'a> {
    document: &'a AnimDocument,
    clip: Option<&'a Clip>,
    clip_mask: Option<&'a Mask>,
    base: &'a [Transform2d],
    /// Earlier spring of the same chain, when this entry is a downstream link.
    feed: Option<SpringFeed<'a>>,
}

impl<'a> SpringDrive<'a> {
    pub(crate) fn new(
        document: &'a AnimDocument,
        clip: Option<&'a Clip>,
        clip_mask: Option<&'a Mask>,
        base: &'a [Transform2d],
    ) -> Self {
        Self {
            document,
            clip,
            clip_mask,
            base,
            feed: None,
        }
    }

    /// Drive this entry from an earlier spring of the same chain.
    pub(crate) fn with_feed(mut self, feed: Option<SpringFeed<'a>>) -> Self {
        self.feed = feed;
        self
    }

    /// Forward kinematics of the unconstrained animated pose at `time_s`.
    fn worlds_at(&self, time_s: f64, buffer: &mut Vec<Transform2d>) -> Vec<Affine2> {
        buffer.clear();
        buffer.extend_from_slice(self.base);
        if let Some(clip) = self.clip {
            let phase = normalize_time(Some(clip), time_s);
            apply_transform_tracks(clip, self.clip_mask, self.document, phase, buffer);
        }
        let mut worlds = forward_worlds(self.document, buffer);
        if let Some(feed) = &self.feed {
            let delta = feed.track.delta_at(time_s);
            if delta.x.is_finite() && delta.y.is_finite() && (delta.x != 0.0 || delta.y != 0.0) {
                for &index in feed.affected {
                    if let Some(world) = worlds.get_mut(index) {
                        world.tx += delta.x;
                        world.ty += delta.y;
                    }
                }
            }
        }
        worlds
    }
}

/// Secondary spring motion of one node.
///
/// The solver integrates a damped point mass whose rest position is the node's
/// *unconstrained* animated world origin, so both the node's own animation and
/// every inherited parent transform drive it. `stiffness` is `omega^2` and
/// `damping` is the damping ratio `0..=1`, which maps to a coefficient
/// `2 * damping * omega`; `gravity` is a document-space acceleration. `mass` is
/// the point mass in kilograms and divides the spring and damping terms, so the
/// default `1.0` reproduces the original unit-mass integration exactly while a
/// heavier entry accelerates less for the same force and settles farther under
/// the same `gravity`.
///
/// The replay is bounded and fixed-step: exactly `history.capacity` steps of
/// [`SPRING_STEP_S`] ending at `time_s`, seeded by the authored
/// [`SpringHistory`] sample in effect at the window origin (zero offset and
/// velocity when `history.samples` is empty or older than the window). The
/// result is therefore a pure function of the document and `time_s`: the same
/// time yields the same offset however often, in whatever order and at whatever
/// seek direction it is sampled.
///
/// `max_offset` bounds the displacement in the node's parent space. The mass is
/// held on that sphere and its outward radial velocity is removed, so the node
/// cannot be pulled away from its parent beyond the authored limit (no
/// stretch), and the velocity is rate-limited so extreme stiffness, gravity or
/// time values stay finite instead of diverging.
///
/// The solved offset is added to the node's *current* local translation, so an
/// earlier entry in the stack is honoured and only translation changes: the
/// node keeps its animated rotation and scale.
///
/// The returned [`SpringSolution`] also carries the mass's world displacement at
/// every replay instant, which is what a downstream chain entry consumes.
#[allow(clippy::too_many_arguments)]
pub(crate) fn solve_spring_bone(
    context: &SolveContext<'_>,
    constraint: &ConstraintId,
    locals: &[Transform2d],
    worlds: &[Affine2],
    node: &NodeId,
    stiffness: f64,
    damping: f64,
    mass: f64,
    gravity: Vec2,
    max_offset: f64,
    history: &SpringHistory,
    time_s: f64,
    drive: &SpringDrive<'_>,
) -> Result<SpringSolution, SampleError> {
    let index = context.index(constraint, "spring_bone", node)?;
    let pre = locals[index];
    let unchanged = SpringSolution::unchanged(index, pre);

    // Document validation already enforces this shape; a hand-built document
    // that skips it keeps the incoming local instead of producing NaN.
    if !stiffness.is_finite()
        || !damping.is_finite()
        || !mass.is_finite()
        || !gravity.x.is_finite()
        || !gravity.y.is_finite()
        || !max_offset.is_finite()
        || !time_s.is_finite()
        || stiffness < 0.0
        || !(0.0..=1.0).contains(&damping)
        || !(mass > 0.0)
        || !(max_offset > 0.0)
    {
        return Ok(unchanged);
    }

    let parent_world = context.parent_world(worlds, index);
    let Some(inverse_parent) = affine_inverse(parent_world) else {
        return Ok(unchanged);
    };
    // `sqrt(|det|)` is the uniform scale factor of the parent's linear part, so
    // the world-space bound corresponds to `max_offset` in parent space.
    let parent_scale = (parent_world.m11 * parent_world.m22 - parent_world.m12 * parent_world.m21)
        .abs()
        .sqrt();
    if !parent_scale.is_finite() || parent_scale <= 0.0 {
        return Ok(unchanged);
    }
    let limit = max_offset * parent_scale;

    let steps = history.capacity.max(1) as usize;
    let dt = SPRING_STEP_S;
    let origin_t = time_s - steps as f64 * dt;
    let (seed_offset, seed_velocity) = spring_seed(history, origin_t);

    let mut buffer: Vec<Transform2d> = Vec::with_capacity(locals.len());
    let origin_worlds = drive.worlds_at(origin_t, &mut buffer);
    let origin_parent = context.parent_world(&origin_worlds, index);
    let origin_target = world_origin(origin_worlds[index]);
    let seed_world = transform_direction(origin_parent, seed_offset);
    let mut position = Vec2::new(
        origin_target.x + seed_world.x,
        origin_target.y + seed_world.y,
    );
    let mut velocity = transform_direction(origin_parent, seed_velocity);
    if !position.x.is_finite()
        || !position.y.is_finite()
        || !velocity.x.is_finite()
        || !velocity.y.is_finite()
    {
        return Ok(unchanged);
    }
    clamp_to_limit(&mut position, &mut velocity, origin_target, limit);
    let mut points: Vec<SpringPoint> = Vec::with_capacity(steps + 1);
    points.push(SpringPoint {
        time_s: origin_t,
        delta: Vec2::new(position.x - origin_target.x, position.y - origin_target.y),
    });

    let omega = stiffness.sqrt().min(SPRING_MAX_OMEGA);
    let spring_constant = omega * omega;
    let damping_coefficient = 2.0 * damping * omega;
    // Forces are the spring pull plus the weight `mass * gravity` minus the
    // damping force, divided by the mass. A unit mass reproduces the original
    // arithmetic order exactly (`x + 1.0 * g - c`, then `/ 1.0`), so prior
    // projects sample bit-identically; `gravity` stays an acceleration.
    // A heavier mass accelerates less for the same spring force and settles
    // farther under the same `gravity`.
    let max_speed = SPRING_RATE_FACTOR * omega.max(SPRING_MIN_OMEGA) * limit;

    let mut target = origin_target;
    for step in 1..=steps {
        let step_t = origin_t + step as f64 * dt;
        let step_worlds = drive.worlds_at(step_t, &mut buffer);
        target = world_origin(step_worlds[index]);
        if !target.x.is_finite() || !target.y.is_finite() {
            return Ok(unchanged);
        }

        // Semi-implicit Euler: velocity first, then position with the new
        // velocity. Stable for the bounded `omega * dt` above and monotone for
        // any `damping` in `0..=1`.
        let acceleration = Vec2::new(
            (spring_constant * (target.x - position.x) + gravity.x * mass
                - damping_coefficient * velocity.x)
                / mass,
            (spring_constant * (target.y - position.y) + gravity.y * mass
                - damping_coefficient * velocity.y)
                / mass,
        );
        velocity = Vec2::new(
            velocity.x + acceleration.x * dt,
            velocity.y + acceleration.y * dt,
        );
        let speed = velocity.x.hypot(velocity.y);
        if !speed.is_finite() {
            return Ok(unchanged);
        }
        if speed > max_speed {
            let scale = max_speed / speed;
            velocity = Vec2::new(velocity.x * scale, velocity.y * scale);
        }
        position = Vec2::new(position.x + velocity.x * dt, position.y + velocity.y * dt);
        clamp_to_limit(&mut position, &mut velocity, target, limit);
        if !position.x.is_finite() || !position.y.is_finite() {
            return Ok(unchanged);
        }
        points.push(SpringPoint {
            time_s: step_t,
            delta: Vec2::new(position.x - target.x, position.y - target.y),
        });
    }

    // Final lag relative to the animated target at the sampled time, expressed
    // in the node's parent space and bounded by the authored `max_offset`.
    let offset_world = Vec2::new(position.x - target.x, position.y - target.y);
    let mut offset_local = transform_direction(inverse_parent, offset_world);
    if !offset_local.x.is_finite() || !offset_local.y.is_finite() {
        return Ok(unchanged);
    }
    let distance = offset_local.x.hypot(offset_local.y);
    if distance > max_offset {
        let scale = max_offset / distance;
        offset_local = Vec2::new(offset_local.x * scale, offset_local.y * scale);
    }
    Ok(SpringSolution {
        index,
        transform: Transform2d {
            translation: Vec2::new(
                pre.translation.x + offset_local.x,
                pre.translation.y + offset_local.y,
            ),
            ..pre
        },
        track: SpringTrack { points },
    })
}

/// Authored spring state in effect at `origin_t`.
///
/// `history.samples` is a strictly increasing, validated trace, so the latest
/// entry at or before the replay origin is the state the retained buffer still
/// describes. An empty or fully older history seeds a rest spring, which is what
/// makes the replay independent of any live playback state.
fn spring_seed(history: &SpringHistory, origin_t: f64) -> (Vec2, Vec2) {
    let mut offset = Vec2::new(0.0, 0.0);
    let mut velocity = Vec2::new(0.0, 0.0);
    for sample in &history.samples {
        if sample.time_s > origin_t {
            break;
        }
        offset = sample.offset;
        velocity = sample.velocity;
    }
    (offset, velocity)
}

/// Hold the mass within `limit` of `target`, removing outward radial velocity so
/// the constraint neither stretches the parent link nor jitters on the boundary.
fn clamp_to_limit(position: &mut Vec2, velocity: &mut Vec2, target: Vec2, limit: f64) {
    let offset = Vec2::new(position.x - target.x, position.y - target.y);
    let distance = offset.x.hypot(offset.y);
    if !distance.is_finite() || distance <= limit || distance == 0.0 {
        return;
    }
    let normal = Vec2::new(offset.x / distance, offset.y / distance);
    *position = Vec2::new(target.x + normal.x * limit, target.y + normal.y * limit);
    let radial = velocity.x * normal.x + velocity.y * normal.y;
    if radial > 0.0 {
        *velocity = Vec2::new(
            velocity.x - normal.x * radial,
            velocity.y - normal.y * radial,
        );
    }
}

/// Apply an affine matrix's linear part to a direction, ignoring translation.
pub(crate) fn transform_direction(matrix: Affine2, direction: Vec2) -> Vec2 {
    Vec2::new(
        matrix.m11 * direction.x + matrix.m12 * direction.y,
        matrix.m21 * direction.x + matrix.m22 * direction.y,
    )
}

/// Uniform chain scale that keeps a two-bone solve inside the configured
/// stretch and squash bounds.
///
/// The rest reach covers `min_reach..=max_reach`. A target outside it asks for
/// a scale that would reach it exactly; that request is clamped into
/// `1 - squash_limit ..= 1 + stretch_limit`. Missing limits leave the scale at
/// `1.0`, and non-finite input also falls back to `1.0` so the caller keeps a
/// finite pose.
fn bounded_reach_scale(
    origin: Vec2,
    target: Vec2,
    first_length: f64,
    second_length: f64,
    stretch_limit: Option<f64>,
    squash_limit: Option<f64>,
) -> f64 {
    let max_scale = 1.0 + stretch_limit.unwrap_or(0.0).max(0.0);
    let min_scale = (1.0 - squash_limit.unwrap_or(0.0).max(0.0)).max(f64::MIN_POSITIVE);
    if !max_scale.is_finite() || !min_scale.is_finite() {
        return 1.0;
    }
    let distance = (target.x - origin.x).hypot(target.y - origin.y);
    if !distance.is_finite() {
        return 1.0;
    }
    let max_reach = first_length + second_length;
    let min_reach = (first_length - second_length).abs();
    let desired = if max_reach > 0.0 && distance > max_reach {
        distance / max_reach
    } else if min_reach > 0.0 && distance < min_reach {
        distance / min_reach
    } else {
        1.0
    };
    if !desired.is_finite() {
        return 1.0;
    }
    desired.clamp(min_scale, max_scale)
}

/// Rounding allowance on the full-extension reach comparison, as a fraction of
/// the rest reach. A chain assembled through a world/parent round trip can
/// compare a few ulps short of its own reach, and the analytic triangle is
/// nearly singular there: its `acos` would turn that noise into a visible
/// elbow sweep. Anything further inside the reach is still a real bend.
const TWO_LINK_REACH_NOISE: f64 = 32.0 * f64::EPSILON;

/// Analytic two-link solve shared by `two_bone_ik` and `foot_lock`.
///
/// `origin` and `target` are in the base joint's parent space;
/// `first_length`/`second_length` are the two fixed link lengths, and the link
/// directions are `base rotation + first_offset_angle` and `base rotation + mid
/// rotation + second_offset_angle`. Returns the solved `(base, mid)` local
/// rotations, or `None` for non-finite or degenerate input so the caller keeps
/// the incoming pose. A target within rounding noise of the rest reach is
/// solved as fully extended, so an exactly extended chain keeps its straight
/// elbow instead of picking a branch from the singular triangle. Outside the
/// reachable annulus the chain extends fully toward the target or folds as
/// tightly as the two links allow.
#[allow(clippy::too_many_arguments)]
fn solve_two_link_rotations(
    origin: Vec2,
    target: Vec2,
    first_length: f64,
    second_length: f64,
    first_offset_angle: f64,
    second_offset_angle: f64,
    pole: Option<Vec2>,
    incoming_base_rotation: f64,
    incoming_mid_rotation: f64,
) -> Option<(f64, f64)> {
    let finite = [
        origin.x,
        origin.y,
        target.x,
        target.y,
        first_length,
        second_length,
        first_offset_angle,
        second_offset_angle,
        incoming_base_rotation,
        incoming_mid_rotation,
    ]
    .iter()
    .all(|value| value.is_finite());
    if !finite || first_length <= 0.0 || second_length <= 0.0 {
        return None;
    }

    let delta = Vec2::new(target.x - origin.x, target.y - origin.y);
    let distance = delta.x.hypot(delta.y);
    if !distance.is_finite() {
        return None;
    }
    let target_angle = delta.y.atan2(delta.x);
    let min_reach = (first_length - second_length).abs();
    let max_reach = first_length + second_length;
    // `distance` and `max_reach` are each assembled from a handful of rounded
    // operations, the caller's world/parent round trip included, so a chain
    // that is exactly extended can compare a few ulps short of its own reach.
    // Treat that rounding noise as extension: the alternative is the
    // near-singular triangle branch, whose `acos` of a cosine left one ulp
    // below 1 sweeps the elbow off the root-to-target line by a full
    // `sqrt(ulp)`-scale angle.
    let reach_noise = TWO_LINK_REACH_NOISE * max_reach.max(1.0);
    let (first_angle, second_angle) = if distance >= max_reach - reach_noise {
        (target_angle, target_angle)
    } else if distance <= min_reach {
        if first_length >= second_length {
            (target_angle, target_angle + std::f64::consts::PI)
        } else {
            (target_angle + std::f64::consts::PI, target_angle)
        }
    } else {
        let cosine = ((first_length * first_length + distance * distance
            - second_length * second_length)
            / (2.0 * first_length * distance))
            .clamp(-1.0, 1.0);
        let gamma = cosine.acos();
        if !gamma.is_finite() {
            return None;
        }
        let side = two_link_bend_side(
            delta,
            origin,
            pole,
            first_offset_angle,
            second_offset_angle,
            incoming_mid_rotation,
        );
        let first_angle = target_angle + side * gamma;
        let elbow = Vec2::new(
            origin.x + first_length * first_angle.cos(),
            origin.y + first_length * first_angle.sin(),
        );
        let second_vector = Vec2::new(target.x - elbow.x, target.y - elbow.y);
        (first_angle, second_vector.y.atan2(second_vector.x))
    };
    if !first_angle.is_finite() || !second_angle.is_finite() {
        return None;
    }

    let base_rotation =
        nearest_equivalent(first_angle - first_offset_angle, incoming_base_rotation);
    let mid_rotation = nearest_equivalent(
        second_angle - base_rotation - second_offset_angle,
        incoming_mid_rotation,
    );
    if !base_rotation.is_finite() || !mid_rotation.is_finite() {
        return None;
    }
    Some((base_rotation, mid_rotation))
}

/// Pick the elbow branch: the document-space pole side of the base-target line
/// when a pole off that line exists, otherwise the incoming bend direction
/// (its second link's turn relative to its first), and finally the
/// deterministic positive side. A pole within rounding noise of that line is
/// not off it: [`off_line_side`] treats it as on-line so a near-collinear pole
/// cannot pick a branch from its own floating-point error. The incoming bend
/// tie is likewise insensitive to rounding noise in a straight chain, and
/// unlike the target-line elbow side it does not reverse when a target sweep
/// rotates the base-target line past the incoming elbow.
fn two_link_bend_side(
    delta: Vec2,
    origin: Vec2,
    pole: Option<Vec2>,
    first_offset_angle: f64,
    second_offset_angle: f64,
    incoming_mid_rotation: f64,
) -> f64 {
    if let Some(pole) = pole {
        let pole_relative = Vec2::new(pole.x - origin.x, pole.y - origin.y);
        if let Some(side) = crate::off_line_side(delta, pole_relative) {
            return side;
        }
    }
    let first_link = Vec2::new(first_offset_angle.cos(), first_offset_angle.sin());
    let second_direction = incoming_mid_rotation + second_offset_angle;
    let second_link = Vec2::new(second_direction.cos(), second_direction.sin());
    crate::off_line_side(second_link, first_link).unwrap_or(1.0)
}

/// Positive uniform scale, or `None` when the two axes differ or are not
/// strictly positive and finite. The analytic solve needs it because rotating a
/// non-uniformly scaled joint does not preserve a single link length.
fn uniform_positive_scale(scale: Vec2) -> Option<f64> {
    if !scale.x.is_finite()
        || !scale.y.is_finite()
        || scale.x <= 0.0
        || scale.y <= 0.0
        || (scale.x - scale.y).abs() > 1e-12 * scale.x.abs().max(scale.y.abs()).max(1.0)
    {
        return None;
    }
    Some(scale.x)
}

/// Place `angle` on the `2*pi`-equivalent branch closest to `reference`.
fn nearest_equivalent(angle: f64, reference: f64) -> f64 {
    reference + wrap_angle(angle - reference)
}

/// Rotation that aligns the local `+X` axis with `target_angle` inside a
/// parent frame rotated by `parent_rotation`.
///
/// The local composition applies shear before rotation, so the x axis follows
/// `R(rotation) * (1, shear_y)` rather than `R(rotation) * (1, 0)`; subtracting
/// `atan2(shear_y, 1)` keeps a sheared joint on the same tangent a shear-free
/// joint would take. Zero shear makes the correction vanish, so existing
/// results stay bit-identical.
fn tangent_rotation(
    target_angle: f64,
    parent_rotation: f64,
    shear_y: f64,
    reference: f64,
) -> f64 {
    nearest_equivalent(
        target_angle - parent_rotation - shear_y.atan2(1.0),
        reference,
    )
}

/// Clamp the magnitude of one raw local rotation into `+-max_angle_rad`.
fn clamp_rotation_magnitude(rotation_rad: f64, max_angle_rad: f64) -> f64 {
    let max_angle_rad = max_angle_rad.abs();
    let wrapped = wrap_angle(rotation_rad);
    if wrapped.abs() <= max_angle_rad {
        return rotation_rad;
    }
    rotation_rad + (wrapped.signum() * max_angle_rad - wrapped)
}

/// Whether a raw local rotation has a `2*pi`-equivalent inside
/// `min_rad..=max_rad`.
///
/// A span that is not finite or is at least one full turn accepts every angle:
/// the solver skips such an entry rather than clamping it.
pub(crate) fn rotation_limit_contains(min_rad: f64, max_rad: f64, rotation_rad: f64) -> bool {
    let full_turn = std::f64::consts::TAU;
    let span = max_rad - min_rad;
    if !span.is_finite() || span >= full_turn {
        return true;
    }
    (rotation_rad - min_rad).rem_euclid(full_turn) <= span
}

/// Clamp a raw local rotation into `min_rad..=max_rad` with wrap handling.
fn clamp_local_rotation(rotation_rad: f64, min_rad: f64, max_rad: f64) -> f64 {
    let full_turn = std::f64::consts::TAU;
    if rotation_limit_contains(min_rad, max_rad, rotation_rad) {
        // Already inside an allowed equivalent; keep the exact raw value.
        return rotation_rad;
    }
    let span = max_rad - min_rad;
    let relative = (rotation_rad - min_rad).rem_euclid(full_turn);
    // Outside: clamp to whichever endpoint is a smaller angular change away.
    // `relative` is the angle above `min_rad` in unwrapped terms, so the
    // distance down to `max_rad` is `relative - span` and the distance forward
    // through the turn to `min_rad` is `full_turn - relative`.
    let upward = relative - span;
    let downward = full_turn - relative;
    let bound = if upward <= downward { max_rad } else { min_rad };
    nearest_equivalent(bound, rotation_rad)
}

/// Linear blend of one channel value between `from` (`weight == 0`) and `to`
/// (`weight == 1`).
fn mix(from: f64, to: f64, weight: f64) -> f64 {
    from + (to - from) * weight
}
