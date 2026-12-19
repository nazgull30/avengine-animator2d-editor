//! Deterministic, read-only proposals that bind assembled layers to rig
//! landmarks.
//!
//! A character that arrives as Photoshop layers, as separate PNGs or as one
//! packed sheet carries two kinds of evidence that a rig can use: the layer
//! name an artist wrote, and the place the layer sits relative to the reference
//! pose. This module turns that evidence into *proposals* only. It never edits a
//! document, never guesses a role that the shared role vocabulary cannot name,
//! and never replaces an assignment the author already made.
//!
//! # What a landmark is
//!
//! A landmark is one skeleton node in the reference pose, given by its stable
//! id, its display name, its parent in the same set and its reference world
//! position. A landmark owns the segment from its own reference position to each
//! child's reference position, so a layer that sits along a long bone is near
//! that bone and not only near its origin. A landmark with no child owns a
//! single point.
//!
//! # Evidence tiers
//!
//! Proposals are decided in a fixed order, and a decided layer is not revisited:
//!
//! 1. **manual** — an explicit layer-to-landmark assignment from the author.
//!    It is never replaced and never second-guessed.
//! 2. **name** — the layer name equals a landmark name or id after
//!    [`crate::rig_roles::joint_tokens`] normalisation, so `left_arm`,
//!    `Left Arm` and `LeftArm` agree.
//! 3. **role** — the layer name and the landmark describe the same limb role
//!    from the shared vocabulary (`upperleg` and `thigh` are both a thigh), with
//!    the exact rank preferred before a generic one (`spine` before `torso`).
//! 4. **geometry** — only when the caller opted in with a positive
//!    [`ProposalOptions::max_distance`] and the layer carries an explicit
//!    placement point in reference-pose space. The layer goes to the nearest
//!    landmark segment inside that radius.
//!
//! Every published confidence is a fixed property of the tier that decided the
//! layer, not a fit to any data:
//!
//! | Tier | Confidence |
//! | --- | --- |
//! | manual | `1.0` |
//! | name | `0.9` |
//! | role | `0.8` |
//! | geometry | `0.6` |
//!
//! # Hard invariants
//!
//! * A layer whose name names a side is only ever proposed onto a landmark of
//!   the same side, at every tier, so a one-sided or asymmetric rig cannot
//!   silently cross `right_wing` onto the only `left_wing` it has. A layer whose
//!   name says nothing about a side may use any landmark.
//! * Two or more landmarks of equal strength are reported as candidates, never
//!   settled by table or input order. A layer with candidates has no proposal.
//! * A layer with no name evidence and no explicit placement is reported as
//!   missing rather than fitted to the nearest bone. This is also why the
//!   engine cannot read geometry out of a packed atlas cell: a region rectangle,
//!   a trim box or an attachment cell is not a reference-pose placement, and
//!   nothing in this module accepts one. The adapter that feeds this engine must
//!   supply the pivot or placement an import already resolved, so an assembled
//!   pose is never inferred from where a sheet happened to pack a cell.
//! * Landmarks are not consumed. Several layers may share one landmark (a sleeve
//!   and an arm), because binding layers to bones is not a one-to-one mapping.
//! * Input order decides report order, and equal geometry ties follow
//!   [`ProposalOptions::tie_epsilon`], so the same input always yields the same
//!   report on every run and every consumer.

use crate::rig_roles::{RoleResolution, joint_tokens, resolve_role};
use avengine_animator_schema::Vec2;

/// One skeleton node as the reference pose places it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Landmark<'a> {
    /// Stable node id; the strongest name evidence there is.
    pub id: &'a str,
    /// Display name; used when the id says nothing.
    pub name: &'a str,
    /// Parent node id inside the same landmark set, for segment geometry.
    pub parent: Option<&'a str>,
    /// World position in the reference pose, in rig units.
    pub reference: Vec2,
}

/// One assembled layer and the placement the author already resolved for it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layer<'a> {
    /// Stable layer or attachment id.
    pub id: &'a str,
    /// Layer name as the artist wrote it, or an opaque label.
    pub name: &'a str,
    /// Explicit placement anchor in reference-pose space. `None` when the layer
    /// has no resolved placement; packed cell coordinates are never a substitute.
    pub placement: Option<Vec2>,
}

/// Which evidence decided a proposal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProposalBasis {
    /// The author assigned this layer to this landmark by hand.
    Manual,
    /// The normalised layer name equals the landmark name or id.
    Name,
    /// The layer name and the landmark share a limb role and side.
    Role,
    /// The layer placement is nearest this landmark segment inside the radius.
    Geometry,
}

impl ProposalBasis {
    /// Stable wire name, so a caller can report the evidence as it is.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Name => "name",
            Self::Role => "role",
            Self::Geometry => "geometry",
        }
    }

    /// Fixed confidence for this tier, never zero.
    #[must_use]
    pub const fn confidence(self) -> f64 {
        match self {
            Self::Manual => 1.0,
            Self::Name => 0.9,
            Self::Role => 0.8,
            Self::Geometry => 0.6,
        }
    }
}

/// Why a layer received no proposal at all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MissingReason {
    /// The name matched nothing and the layer carries no explicit placement.
    NoPlacement,
    /// The name matched nothing, the layer is placed, but geometry is opt-in and
    /// the caller left [`ProposalOptions::max_distance`] at zero.
    GeometryDisabled,
    /// Geometry ran and found no landmark inside the radius.
    NoLandmark,
}

impl MissingReason {
    /// Stable wire name for the refusal.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NoPlacement => "no-placement",
            Self::GeometryDisabled => "geometry-disabled",
            Self::NoLandmark => "no-landmark",
        }
    }
}

/// One layer and the landmark it may be bound to.
#[derive(Clone, Debug, PartialEq)]
pub struct Proposal {
    /// Layer id, echoed from the input.
    pub layer: String,
    /// Landmark id when the layer was decided; `None` while ambiguous.
    pub landmark: Option<String>,
    /// Evidence tier, or `None` while ambiguous.
    pub basis: Option<ProposalBasis>,
    /// Fixed confidence of the tier, `0.0` while ambiguous.
    pub confidence: f64,
    /// Equal-strength landmark candidates, in landmark input order.
    pub candidates: Vec<String>,
}

/// One layer that stayed unassigned, with the reason the caller can show.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MissingProposal {
    /// Layer id, echoed from the input.
    pub layer: String,
    /// Why no landmark was proposed.
    pub reason: MissingReason,
}

/// One explicit assignment that could not be honoured.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RejectedHint {
    /// Layer id the hint named.
    pub layer: String,
    /// Landmark id the hint named.
    pub landmark: String,
    /// `unknown-layer`, `unknown-landmark` or `duplicate-layer`.
    pub reason: &'static str,
}

/// The full, deterministic answer for one layer set.
#[derive(Clone, Debug, PartialEq)]
pub struct ProposalReport {
    /// One entry per input layer, in input order.
    pub proposals: Vec<Proposal>,
    /// Layers that stayed unassigned, in input order.
    pub missing: Vec<MissingProposal>,
    /// Explicit assignments that were refused, in hint input order.
    pub rejected_hints: Vec<RejectedHint>,
}

/// Caller choices that keep proposals opt-in and reproducible.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ProposalOptions<'a> {
    /// Explicit layer-to-landmark assignments, honoured before any suggestion.
    pub hints: &'a [(&'a str, &'a str)],
    /// Largest placement-to-segment distance geometry may propose, in rig
    /// units. Zero, the default, disables the geometry tier entirely.
    pub max_distance: f64,
    /// Distance under which two geometry candidates are equal, in rig units.
    pub tie_epsilon: f64,
}

impl Default for ProposalOptions<'_> {
    fn default() -> Self {
        Self {
            hints: &[],
            max_distance: 0.0,
            tie_epsilon: 1e-9,
        }
    }
}

fn normalize(value: &str) -> String {
    joint_tokens(value).join("")
}

/// Role hint for a landmark, which reads its id first and its name second.
fn landmark_alias(landmark: &Landmark<'_>) -> Option<(String, Option<&'static str>, u8)> {
    match resolve_role(landmark.id, landmark.name) {
        RoleResolution::Hint(hint) => Some((hint.role.to_owned(), hint.side, hint.rank)),
        // An ambiguous or unsupported landmark role is no role evidence at all.
        RoleResolution::Ambiguous { .. } | RoleResolution::Unsupported => None,
    }
}

/// Role hint for a layer, which may only read the layer name: a layer id is an
/// assembly identity, not a limb vocabulary word.
fn layer_alias(layer: &Layer<'_>) -> Option<(String, Option<&'static str>, u8)> {
    match resolve_role("", layer.name) {
        RoleResolution::Hint(hint) => Some((hint.role.to_owned(), hint.side, hint.rank)),
        RoleResolution::Ambiguous { .. } | RoleResolution::Unsupported => None,
    }
}

/// Whether this pairing may cross. A layer whose name names a side only ever
/// matches a landmark that names the same side, at every tier, so a one-sided or
/// asymmetric rig cannot bind `right_wing` to the only wing it has. A layer
/// whose name says nothing about a side is free to match any landmark.
fn side_matches(layer: Option<&str>, landmark: Option<&str>) -> bool {
    match layer {
        None => true,
        Some(layer_side) => landmark == Some(layer_side),
    }
}

fn distance_to_segment(point: Vec2, start: Vec2, end: Vec2) -> f64 {
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    let length_squared = dx * dx + dy * dy;
    let (x, y) = if length_squared <= f64::EPSILON {
        (start.x, start.y)
    } else {
        let t = (((point.x - start.x) * dx + (point.y - start.y) * dy) / length_squared)
            .clamp(0.0, 1.0);
        (start.x + t * dx, start.y + t * dy)
    };
    (point.x - x).hypot(point.y - y)
}

/// Reference-pose segment for every landmark: its origin to each child origin.
fn segments(landmarks: &[Landmark<'_>]) -> Vec<Vec<(Vec2, Vec2)>> {
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); landmarks.len()];
    for (child, landmark) in landmarks.iter().enumerate() {
        let Some(parent) = landmark.parent else {
            continue;
        };
        if let Some(parent_index) = landmarks.iter().position(|entry| entry.id == parent) {
            children[parent_index].push(child);
        }
    }
    landmarks
        .iter()
        .enumerate()
        .map(|(index, landmark)| {
            children[index]
                .iter()
                .map(|child| (landmark.reference, landmarks[*child].reference))
                .collect()
        })
        .collect()
}

fn landmark_distance(point: Vec2, landmark: Vec2, spans: &[(Vec2, Vec2)]) -> f64 {
    spans
        .iter()
        .map(|(start, end)| distance_to_segment(point, *start, *end))
        .fold((point.x - landmark.x).hypot(point.y - landmark.y), f64::min)
}

/// Propose a landmark for every layer, using names first and geometry last.
#[must_use]
pub fn propose(
    layers: &[Layer<'_>],
    landmarks: &[Landmark<'_>],
    options: &ProposalOptions<'_>,
) -> ProposalReport {
    let aliases: Vec<Option<(String, Option<&'static str>, u8)>> =
        landmarks.iter().map(landmark_alias).collect();
    let spans = segments(landmarks);

    let mut hints: Vec<Option<&str>> = vec![None; layers.len()];
    let mut rejected_hints = Vec::new();
    for (layer_id, landmark_id) in options.hints {
        let Some(index) = layers.iter().position(|layer| layer.id == *layer_id) else {
            rejected_hints.push(RejectedHint {
                layer: (*layer_id).to_owned(),
                landmark: (*landmark_id).to_owned(),
                reason: "unknown-layer",
            });
            continue;
        };
        if !landmarks.iter().any(|landmark| landmark.id == *landmark_id) {
            rejected_hints.push(RejectedHint {
                layer: (*layer_id).to_owned(),
                landmark: (*landmark_id).to_owned(),
                reason: "unknown-landmark",
            });
            continue;
        }
        if hints[index].is_some() {
            rejected_hints.push(RejectedHint {
                layer: (*layer_id).to_owned(),
                landmark: (*landmark_id).to_owned(),
                reason: "duplicate-layer",
            });
            continue;
        }
        hints[index] = Some(landmark_id);
    }

    let mut proposals = Vec::with_capacity(layers.len());
    let mut missing = Vec::new();
    for (index, layer) in layers.iter().enumerate() {
        let mut proposal = Proposal {
            layer: layer.id.to_owned(),
            landmark: None,
            basis: None,
            confidence: 0.0,
            candidates: Vec::new(),
        };

        if let Some(landmark_id) = hints[index] {
            proposal.landmark = Some(landmark_id.to_owned());
            proposal.basis = Some(ProposalBasis::Manual);
            proposal.confidence = ProposalBasis::Manual.confidence();
            proposals.push(proposal);
            continue;
        }

        let layer_key = normalize(layer.name);
        let layer_role = layer_alias(layer);
        let layer_side = layer_role.as_ref().and_then(|alias| alias.1);

        // Tier 2: the written name, which is the artist's own vocabulary.
        let by_name: Vec<usize> = landmarks
            .iter()
            .enumerate()
            .filter(|(landmark_index, landmark)| {
                let side = aliases[*landmark_index].as_ref().and_then(|alias| alias.1);
                side_matches(layer_side, side)
                    && !layer_key.is_empty()
                    && (normalize(landmark.name) == layer_key
                        || normalize(landmark.id) == layer_key)
            })
            .map(|(landmark_index, _)| landmark_index)
            .collect();
        if !by_name.is_empty() {
            finish(&mut proposal, &by_name, landmarks, ProposalBasis::Name);
            proposals.push(proposal);
            continue;
        }

        // Tier 3: the shared limb role, exact rank before a generic rank.
        let mut role_tier = None;
        if let Some((role, side, rank)) = &layer_role {
            for exact_rank in [true, false] {
                let by_role: Vec<usize> = landmarks
                    .iter()
                    .enumerate()
                    .filter(|(landmark_index, _)| {
                        let Some((candidate_role, candidate_side, candidate_rank)) =
                            aliases[*landmark_index].as_ref()
                        else {
                            return false;
                        };
                        candidate_role == role
                            && side_matches(*side, *candidate_side)
                            && (!exact_rank || candidate_rank == rank)
                    })
                    .map(|(landmark_index, _)| landmark_index)
                    .collect();
                if !by_role.is_empty() {
                    role_tier = Some(by_role);
                    break;
                }
            }
        }
        if let Some(by_role) = role_tier {
            finish(&mut proposal, &by_role, landmarks, ProposalBasis::Role);
            proposals.push(proposal);
            continue;
        }

        // Tier 4: explicit placement against reference-pose segments, opt-in.
        let Some(placement) = layer.placement else {
            missing.push(MissingProposal {
                layer: layer.id.to_owned(),
                reason: MissingReason::NoPlacement,
            });
            proposals.push(proposal);
            continue;
        };
        if options.max_distance <= 0.0 {
            missing.push(MissingProposal {
                layer: layer.id.to_owned(),
                reason: MissingReason::GeometryDisabled,
            });
            proposals.push(proposal);
            continue;
        }
        let mut best = f64::INFINITY;
        let mut nearest: Vec<usize> = Vec::new();
        for (landmark_index, landmark) in landmarks.iter().enumerate() {
            let side = aliases[landmark_index].as_ref().and_then(|alias| alias.1);
            if !side_matches(layer_side, side) {
                continue;
            }
            let distance = landmark_distance(placement, landmark.reference, &spans[landmark_index]);
            if distance + options.tie_epsilon < best {
                best = distance;
                nearest.clear();
                nearest.push(landmark_index);
            } else if (distance - best).abs() <= options.tie_epsilon {
                nearest.push(landmark_index);
            }
        }
        if best > options.max_distance {
            nearest.clear();
        }
        if nearest.is_empty() {
            missing.push(MissingProposal {
                layer: layer.id.to_owned(),
                reason: MissingReason::NoLandmark,
            });
            proposals.push(proposal);
            continue;
        }
        finish(&mut proposal, &nearest, landmarks, ProposalBasis::Geometry);
        proposals.push(proposal);
    }

    ProposalReport {
        proposals,
        missing,
        rejected_hints,
    }
}

/// Record one decided landmark, or every equal candidate when the tier tied.
fn finish(
    proposal: &mut Proposal,
    candidates: &[usize],
    landmarks: &[Landmark<'_>],
    basis: ProposalBasis,
) {
    if candidates.len() == 1 {
        proposal.landmark = Some(landmarks[candidates[0]].id.to_owned());
        proposal.basis = Some(basis);
        proposal.confidence = basis.confidence();
        return;
    }
    proposal.candidates = candidates
        .iter()
        .map(|index| landmarks[*index].id.to_owned())
        .collect();
}
