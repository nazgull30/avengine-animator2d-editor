//! Adapter from one real, editable assembled project to the deterministic
//! layer-to-landmark proposal engine in [`crate::rig_landmarks`].
//!
//! The engine itself is pure data: callers hand it reference-pose landmarks and
//! assembled layers. This module resolves those two inputs from an
//! [`AnimDocument`] so the editor and every headless consumer propose from the
//! same bytes:
//!
//! * A **landmark** is one skeleton node as the authored rest pose places it:
//!   its stable [`NodeId`], its display name, its parent and its reference world
//!   position, resolved through the shared `rest_skeleton` pass that mesh
//!   binding already uses. No animation, clip or sample time is involved.
//! * A **layer** is one document slot, which is what a layered import produces:
//!   the slot's stable id, its name (falling back to the default attachment's
//!   name when the slot itself is unnamed) and the reference-pose anchor of the
//!   slot's default attachment pivot. That anchor is the placement the author
//!   and the import already resolved - `W_rest(slot.bone) * pivot.offset` - and
//!   it is `None` when the slot carries no default attachment, so a packed cell
//!   rectangle, a trim box or an attachment-local size is never mistaken for a
//!   reference-pose position.
//! * A **manual hint** is an explicit layer-to-landmark assignment. It comes
//!   from the request, which wins, or from a persisted slot annotation whose
//!   role is `landmark:<node id>`, which is written by the ordinary undoable
//!   annotation command. A hint is refused with reason `locked` when the layer's
//!   default attachment is protected by `locked_attachments` or when the target
//!   node is protected by `locked_bones`, so an authoring lock always wins.
//!
//! The adapter never writes to the document. It reports every refused hint, every
//! layer that stayed unassigned and every equal-strength landmark tie with stable
//! ids, so a caller can show the evidence instead of a guess.

use avengine_animator_runtime::rest_skeleton;
use avengine_animator_schema::{AnimDocument, AttachmentId, NodeId, ObjectRef, SlotId, Vec2};

use crate::rig_landmarks::{
    propose, Landmark, Layer, MissingReason, ProposalBasis, ProposalOptions, ProposalReport,
};
use crate::rig_roles::{resolve_role, RoleResolution};

/// Role prefix a persisted slot annotation uses to pin a manual landmark.
pub const MANUAL_HINT_PREFIX: &str = "landmark:";

/// One explicit layer-to-landmark assignment, from a request or an annotation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HintRef<'a> {
    /// Layer (slot) id the hint names.
    pub layer: &'a str,
    /// Landmark (skeleton node) id the hint names.
    pub landmark: &'a str,
}

/// Caller choices that keep proposals opt-in and reproducible.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DocumentProposalOptions<'a> {
    /// Explicit assignments from the request, honoured before annotations.
    pub hints: &'a [HintRef<'a>],
    /// Largest placement-to-segment distance geometry may propose, in rig
    /// units. Zero, the default, disables the geometry tier.
    pub max_distance: f64,
    /// Distance under which two geometry candidates are equal, in rig units.
    pub tie_epsilon: f64,
}

impl Default for DocumentProposalOptions<'_> {
    fn default() -> Self {
        Self {
            hints: &[],
            max_distance: 0.0,
            tie_epsilon: 1e-9,
        }
    }
}

/// Where a manual hint came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HintSource {
    /// The request named the assignment explicitly.
    Request,
    /// A persisted slot annotation carried `landmark:<node id>`.
    Annotation,
}

impl HintSource {
    /// Stable wire name for the hint origin.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Request => "request",
            Self::Annotation => "annotation",
        }
    }
}

/// One layer's role evidence, echoed from the shared role vocabulary.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LayerRole {
    /// Role label such as `thigh` or `torso`.
    pub role: &'static str,
    /// `Some("left")` or `Some("right")` when every side token agrees.
    pub side: Option<&'static str>,
    /// Depth rank inside one generic role.
    pub rank: u8,
    /// Whether the id or the name produced the hint.
    pub basis: &'static str,
    /// Fixed confidence for that basis and pass.
    pub confidence: f64,
}

/// One layer and the landmark it may be bound to.
#[derive(Clone, Debug, PartialEq)]
pub struct LayerProposal {
    /// Layer id; the slot id, echoed from the document.
    pub layer: String,
    /// Owning slot id.
    pub slot: SlotId,
    /// Default attachment id when the slot carries one.
    pub attachment: Option<AttachmentId>,
    /// Layer name used as evidence; empty when the project names nothing.
    pub name: String,
    /// Role evidence for this layer, when the vocabulary recognises its name.
    pub role: Option<LayerRole>,
    /// Landmark id when the layer was decided; `None` while ambiguous.
    pub landmark: Option<NodeId>,
    /// Evidence tier, or `None` while ambiguous.
    pub basis: Option<ProposalBasis>,
    /// Fixed confidence of the tier, `0.0` while ambiguous.
    pub confidence: f64,
    /// Equal-strength landmark candidates, in landmark input order.
    pub candidates: Vec<NodeId>,
    /// Where the manual hint came from, when one decided this layer.
    pub hint_source: Option<HintSource>,
    /// Whether the layer's default attachment is protected by a lock.
    pub layer_locked: bool,
    /// Whether the reported landmark is protected by `locked_bones`.
    pub landmark_locked: bool,
}

/// One layer whose decision was an equal-strength tie.
#[derive(Clone, Debug, PartialEq)]
pub struct AmbiguousLandmark {
    /// Layer id.
    pub layer: String,
    /// Owning slot id.
    pub slot: SlotId,
    /// Equal-strength landmark ids, in landmark input order.
    pub candidates: Vec<NodeId>,
}

/// One layer that stayed unassigned.
#[derive(Clone, Debug, PartialEq)]
pub struct MissingLandmark {
    /// Layer id.
    pub layer: String,
    /// Owning slot id.
    pub slot: SlotId,
    /// Why no landmark was proposed.
    pub reason: MissingReason,
    /// Whether the layer's default attachment is protected by a lock.
    pub layer_locked: bool,
}

/// One explicit assignment that could not be honoured.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RejectedAssignment {
    /// Layer id the hint named.
    pub layer: String,
    /// Landmark id the hint named.
    pub landmark: String,
    /// `unknown-layer`, `unknown-landmark`, `duplicate-layer` or `locked`.
    pub reason: &'static str,
}

/// The full, deterministic answer for one document.
#[derive(Clone, Debug, PartialEq)]
pub struct DocumentProposalReport {
    /// One entry per document slot, in document order.
    pub proposals: Vec<LayerProposal>,
    /// Layers whose decision tied, in document order.
    pub ambiguous: Vec<AmbiguousLandmark>,
    /// Layers that stayed unassigned, in document order.
    pub missing: Vec<MissingLandmark>,
    /// Explicit assignments that were refused, in hint order.
    pub rejected_hints: Vec<RejectedAssignment>,
}

/// One slot resolved into the engine's layer input.
struct LayerInput {
    slot: SlotId,
    name: String,
    attachment: Option<AttachmentId>,
    placement: Option<Vec2>,
    locked: bool,
    annotation_hint: Option<NodeId>,
}

/// One skeleton node resolved into the engine's landmark input.
struct LandmarkInput {
    id: NodeId,
    name: String,
    parent: Option<NodeId>,
    reference: Vec2,
    locked: bool,
}

/// Split one persisted slot annotation role into the landmark id it pins.
fn hint_from_role(role: &str) -> Option<&str> {
    let landmark = role.strip_prefix(MANUAL_HINT_PREFIX)?;
    if landmark.is_empty() {
        return None;
    }
    Some(landmark)
}

/// Resolve every slot's default attachment id, its pivot and whether any lock
/// protects it.
fn layer_inputs(document: &AnimDocument, rest: &[(NodeId, Vec2)]) -> Vec<LayerInput> {
    let mut annotation_hints: Vec<(SlotId, NodeId)> = Vec::new();
    for annotation in &document.annotations {
        let ObjectRef::Slot { slot } = &annotation.target else {
            continue;
        };
        let hint = annotation
            .roles
            .iter()
            .find_map(|role| hint_from_role(role))
            .map(NodeId::from);
        if let Some(hint) = hint {
            annotation_hints.push((slot.clone(), hint));
        }
    }

    document
        .slots
        .iter()
        .map(|slot| {
            let attachment = slot.default_attachment.as_ref().and_then(|id| {
                document
                    .skins
                    .iter()
                    .flat_map(|skin| skin.slots.iter())
                    .flat_map(|group| group.attachments.iter())
                    .find(|attachment| &attachment.id == id)
            });
            let name = if slot.name.is_empty() {
                attachment
                    .map(|entry| entry.name.clone())
                    .unwrap_or_default()
            } else {
                slot.name.clone()
            };
            let placement = attachment.and_then(|entry| {
                let bone = rest
                    .iter()
                    .find(|(id, _)| id == &slot.bone)
                    .map(|(_, world)| *world)?;
                let anchor =
                    Vec2::new(bone.x + entry.pivot.offset.x, bone.y + entry.pivot.offset.y);
                anchor.is_finite().then_some(anchor)
            });
            let locked = attachment
                .is_some_and(|entry| document.locked_attachments.iter().any(|id| id == &entry.id));
            LayerInput {
                slot: slot.id.clone(),
                name,
                attachment: attachment.map(|entry| entry.id.clone()),
                placement,
                locked,
                annotation_hint: annotation_hints
                    .iter()
                    .find(|(id, _)| id == &slot.id)
                    .map(|(_, hint)| hint.clone()),
            }
        })
        .collect()
}

/// Reference-pose world position of every skeleton node, in document order.
fn landmark_inputs(document: &AnimDocument) -> Vec<LandmarkInput> {
    let samples = rest_skeleton(document);
    document
        .skeleton
        .nodes
        .iter()
        .map(|node| {
            let reference = samples
                .iter()
                .find(|sample| sample.id == node.id)
                .map(|sample| Vec2::new(sample.world.tx, sample.world.ty))
                .filter(|point| point.is_finite())
                .unwrap_or(Vec2::ZERO);
            LandmarkInput {
                id: node.id.clone(),
                name: node.name.clone(),
                parent: node.parent.clone(),
                reference,
                locked: document.locked_bones.iter().any(|id| id == &node.id),
            }
        })
        .collect()
}

/// Propose a landmark for every slot of one assembled project.
///
/// Read-only: the document is borrowed and never cloned for mutation. The
/// returned report is deterministic in document, annotation and request order,
/// and every list is bounded by the input rather than by a hidden cap.
#[must_use]
pub fn propose_document(
    document: &AnimDocument,
    options: &DocumentProposalOptions<'_>,
) -> DocumentProposalReport {
    let landmarks = landmark_inputs(document);
    let rest: Vec<(NodeId, Vec2)> = landmarks
        .iter()
        .map(|landmark| (landmark.id.clone(), landmark.reference))
        .collect();
    let layers = layer_inputs(document, &rest);

    let engine_landmarks: Vec<Landmark<'_>> = landmarks
        .iter()
        .map(|landmark| Landmark {
            id: landmark.id.as_str(),
            name: &landmark.name,
            parent: landmark.parent.as_ref().map(NodeId::as_str),
            reference: landmark.reference,
        })
        .collect();
    let engine_layers: Vec<Layer<'_>> = layers
        .iter()
        .map(|layer| Layer {
            id: layer.slot.as_str(),
            name: &layer.name,
            placement: layer.placement,
        })
        .collect();

    // Request hints win over persisted annotations, and a locked layer or
    // landmark is refused before the engine sees the pairing.
    let mut rejected: Vec<RejectedAssignment> = Vec::new();
    let mut accepted: Vec<(&str, &str)> = Vec::new();
    let mut sources: Vec<HintSource> = Vec::new();
    let mut hint_layers: Vec<&str> = Vec::new();
    for hint in options.hints {
        if hint_layers.contains(&hint.layer) {
            rejected.push(RejectedAssignment {
                layer: hint.layer.to_owned(),
                landmark: hint.landmark.to_owned(),
                reason: "duplicate-layer",
            });
            continue;
        }
        hint_layers.push(hint.layer);
        let layer = layers
            .iter()
            .find(|layer| layer.slot.as_str() == hint.layer);
        let landmark_locked = landmarks
            .iter()
            .find(|landmark| landmark.id.as_str() == hint.landmark)
            .is_some_and(|landmark| landmark.locked);
        if layer.is_some_and(|layer| layer.locked) || landmark_locked {
            rejected.push(RejectedAssignment {
                layer: hint.layer.to_owned(),
                landmark: hint.landmark.to_owned(),
                reason: "locked",
            });
            continue;
        }
        accepted.push((hint.layer, hint.landmark));
        sources.push(HintSource::Request);
    }
    for layer in &layers {
        let Some(hint) = &layer.annotation_hint else {
            continue;
        };
        let id = layer.slot.as_str();
        if hint_layers.contains(&id) {
            continue;
        }
        hint_layers.push(id);
        let landmark = landmarks.iter().find(|landmark| &landmark.id == hint);
        if layer.locked || landmark.is_some_and(|landmark| landmark.locked) {
            rejected.push(RejectedAssignment {
                layer: id.to_owned(),
                landmark: hint.as_str().to_owned(),
                reason: "locked",
            });
            continue;
        }
        accepted.push((id, hint.as_str()));
        sources.push(HintSource::Annotation);
    }

    let report: ProposalReport = propose(
        &engine_layers,
        &engine_landmarks,
        &ProposalOptions {
            hints: &accepted,
            max_distance: options.max_distance,
            tie_epsilon: options.tie_epsilon,
        },
    );

    let index_of = |layer: &str| layers.iter().position(|entry| entry.slot.as_str() == layer);
    let role_of = |layer: &LayerInput| match resolve_role("", &layer.name) {
        RoleResolution::Hint(hint) => Some(LayerRole {
            role: hint.role,
            side: hint.side,
            rank: hint.rank,
            basis: hint.basis.as_str(),
            confidence: hint.confidence,
        }),
        RoleResolution::Ambiguous { .. } | RoleResolution::Unsupported => None,
    };

    let mut proposals = Vec::with_capacity(report.proposals.len());
    let mut ambiguous = Vec::new();
    for proposal in &report.proposals {
        let Some(index) = index_of(&proposal.layer) else {
            continue;
        };
        let layer = &layers[index];
        let hint_source = sources
            .iter()
            .enumerate()
            .find(|(source_index, _)| accepted[*source_index].0 == proposal.layer)
            .map(|(_, source)| *source);
        let landmark_locked = proposal
            .landmark
            .as_ref()
            .or_else(|| proposal.candidates.first())
            .is_some_and(|id| {
                landmarks
                    .iter()
                    .any(|landmark| landmark.id.as_str() == id.as_str() && landmark.locked)
            });
        if proposal.basis.is_none() && !proposal.candidates.is_empty() {
            ambiguous.push(AmbiguousLandmark {
                layer: proposal.layer.clone(),
                slot: layer.slot.clone(),
                candidates: proposal
                    .candidates
                    .iter()
                    .map(|id| NodeId::from(id.as_str()))
                    .collect(),
            });
        }
        proposals.push(LayerProposal {
            layer: proposal.layer.clone(),
            slot: layer.slot.clone(),
            attachment: layer.attachment.clone(),
            name: layer.name.clone(),
            role: role_of(layer),
            landmark: proposal
                .landmark
                .as_ref()
                .map(|id| NodeId::from(id.as_str())),
            basis: proposal.basis,
            confidence: proposal.confidence,
            candidates: proposal
                .candidates
                .iter()
                .map(|id| NodeId::from(id.as_str()))
                .collect(),
            hint_source,
            layer_locked: layer.locked,
            landmark_locked,
        });
    }

    let missing = report
        .missing
        .iter()
        .map(|entry| MissingLandmark {
            layer: entry.layer.clone(),
            slot: index_of(&entry.layer)
                .map(|index| layers[index].slot.clone())
                .unwrap_or_else(|| SlotId::from(entry.layer.as_str())),
            reason: entry.reason,
            layer_locked: index_of(&entry.layer).is_some_and(|index| layers[index].locked),
        })
        .collect::<Vec<_>>();

    for hint in report.rejected_hints {
        rejected.push(RejectedAssignment {
            layer: hint.layer,
            landmark: hint.landmark,
            reason: hint.reason,
        });
    }

    DocumentProposalReport {
        proposals,
        ambiguous,
        missing,
        rejected_hints: rejected,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use avengine_animator_schema::AnimDocument;

    fn orbit() -> AnimDocument {
        serde_json::from_str(include_str!("../../../editor/demo/orbit.json"))
            .expect("orbit fixture parses")
    }

    #[test]
    fn manual_hint_prefix_only_reads_landmark_roles() {
        assert_eq!(hint_from_role("landmark:hand.L"), Some("hand.L"));
        assert_eq!(hint_from_role("landmark:"), None);
        assert_eq!(hint_from_role("socket"), None);
    }

    #[test]
    fn orbit_proposes_from_slot_names_and_reports_missing() {
        let document = orbit();
        let report = propose_document(&document, &DocumentProposalOptions::default());
        assert_eq!(report.proposals.len(), document.slots.len());
        for proposal in &report.proposals {
            assert_eq!(proposal.layer, proposal.slot.as_str());
            assert!(
                proposal.landmark.is_some()
                    || !proposal.candidates.is_empty()
                    || report
                        .missing
                        .iter()
                        .any(|entry| entry.layer == proposal.layer),
                "every layer is either proposed, ambiguous or missing"
            );
        }
    }
}
