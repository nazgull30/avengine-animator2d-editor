//! Read-only introspection of a node's authored `rotation_limit` constraints.
//!
//! The sampler owns the authoritative semantics and this module only reports
//! them back to editors, automation and diagnostics:
//!
//! - A clamp runs for one entry when [`Constraint::enabled`] is set, when the
//!   resolved influence (`enabled ? influence_track(t) ?? blend : 0`, see
//!   [`crate::constraint_influence_at`]) is above zero, and when the authored
//!   span `max_rad - min_rad` is a finite interval **narrower** than one full
//!   turn. Schema validation accepts a span of exactly `TAU`; the solver skips
//!   such an entry, so it is listed here as not applied.
//! - The clamp compares raw authored local radians with `min_rad..=max_rad`
//!   under full-turn equivalence: any `2*pi`-equivalent inside the interval is
//!   accepted bit-identically, and only otherwise is the rotation moved to the
//!   reachable endpoint of the smaller angular change. [`rotation_limit_accepts`]
//!   exposes exactly that predicate.
//! - Values are authored-space radians with +Y up, so a positive rotation turns
//!   counter-clockwise toward authored up. Nothing is wrapped or mirrored here.
//! - A partial influence blends the clamped result back toward the incoming
//!   rotation, so only an influence of exactly `1.0` guarantees the sampled
//!   rotation ends inside the interval. A blended entry is reported as applied
//!   but not enforced.
//! - The fields are intentionally orthogonal instead of one status enum, so the
//!   four cases stay distinguishable without guessing: `enabled` separates a
//!   disabled entry from a key that resolves to zero, `span_inside_one_turn`
//!   marks a full-turn entry the solver skips, `influence` separates a partial
//!   blend from a fully applied entry, and `keyed` marks an influence that comes
//!   from a clip curve rather than the constant `blend`.
//! - Entries are listed in `document.constraints` order because that is the
//!   order the sampler runs them, and a later entry reads the pose an earlier
//!   one produced.

use std::collections::HashSet;

use avengine_animator_schema::{AnimDocument, ClipId, ConstraintId, ConstraintKind, NodeId};
use serde::Serialize;

use crate::constraint_influence_at;
use crate::constraint_influence_is_keyed;
use crate::modifier::rotation_limit_contains;

/// One authored `rotation_limit` entry that targets a node.
///
/// This is a reading, not a new schema: the fields are the document's own
/// `min_rad`, `max_rad` and the influence the sampler resolves for the entry.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct EffectiveRotationLimit {
    /// Constraint id of the entry.
    pub constraint: ConstraintId,
    /// Position in `document.constraints`, i.e. the sampler's run order.
    pub document_index: usize,
    /// Authored inclusive lower bound on local `rotation_rad`, radians.
    pub min_rad: f64,
    /// Authored inclusive upper bound on local `rotation_rad`, radians.
    pub max_rad: f64,
    /// The authored `enabled` switch. A disabled entry never clamps, even when
    /// `blend` is `1.0`; it is still listed so the authored interval is visible.
    pub enabled: bool,
    /// Resolved influence in `0..=1`; `0` for a disabled entry or a zero key.
    pub influence: f64,
    /// `true` when the selected clip owns a non-empty influence curve for this
    /// entry, so `influence` is a sampled key rather than the constant `blend`.
    pub keyed: bool,
    /// `true` when the sampler's span guard lets the clamp run.
    pub span_inside_one_turn: bool,
    /// `true` only when the entry fully clamps: applied and influence `1.0`.
    pub enforced: bool,
}

/// Every `rotation_limit` entry that targets `node`, in sampler order.
///
/// The influence is the static one (`enabled ? clamp(blend, 0, 1) : 0`), i.e.
/// the value a sample without a clip resolves. Disabled entries are listed with
/// influence `0` so a caller can still see the authored interval; use
/// [`effective_rotation_limits_at`] for a concrete clip-local time.
#[must_use]
pub fn effective_rotation_limits(
    document: &AnimDocument,
    node: &NodeId,
) -> Vec<EffectiveRotationLimit> {
    collect(document, node, None, 0.0)
}

/// Like [`effective_rotation_limits`], at one clip-local sample time.
///
/// `clip` selects the clip whose influence tracks apply and may be `None`, which
/// resolves no keyed curve. `time_s` must already be normalized the way
/// [`crate::SampleRequest`] normalizes it; this function does not normalize.
#[must_use]
pub fn effective_rotation_limits_at(
    document: &AnimDocument,
    node: &NodeId,
    clip: Option<&ClipId>,
    time_s: f64,
) -> Vec<EffectiveRotationLimit> {
    collect(document, node, clip, time_s)
}

/// Whether the sampler accepts `rotation_rad` unchanged under `min_rad..=max_rad`.
///
/// This is the same predicate the clamp uses: a raw angle with any
/// `2*pi`-equivalent inside the inclusive interval is accepted. A span that is
/// not finite or is at least one full turn accepts every angle, because the
/// solver skips such an entry.
#[must_use]
pub fn rotation_limit_accepts(min_rad: f64, max_rad: f64, rotation_rad: f64) -> bool {
    rotation_limit_contains(min_rad, max_rad, rotation_rad)
}

/// Deduplicate constraint ids before reporting them, so a document that was
/// built without validation cannot make a reader ambiguous about which entry is
/// which. Invalid documents are a schema concern; this reader stays total.
fn collect(
    document: &AnimDocument,
    node: &NodeId,
    clip: Option<&ClipId>,
    time_s: f64,
) -> Vec<EffectiveRotationLimit> {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut limits = Vec::new();
    for (document_index, constraint) in document.constraints.iter().enumerate() {
        let ConstraintKind::RotationLimit {
            node: target,
            min_rad,
            max_rad,
        } = &constraint.kind
        else {
            continue;
        };
        if target != node || !seen.insert(constraint.id.as_str()) {
            continue;
        }
        let span = max_rad - min_rad;
        let span_inside_one_turn = span.is_finite() && span < std::f64::consts::TAU;
        let influence =
            constraint_influence_at(document, clip, time_s, &constraint.id).unwrap_or(0.0);
        limits.push(EffectiveRotationLimit {
            constraint: constraint.id.clone(),
            document_index,
            min_rad: *min_rad,
            max_rad: *max_rad,
            enabled: constraint.enabled,
            influence,
            keyed: constraint_influence_is_keyed(document, clip, &constraint.id),
            span_inside_one_turn,
            enforced: influence == 1.0 && span_inside_one_turn,
        });
    }
    limits
}
