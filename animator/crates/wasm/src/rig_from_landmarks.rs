//! WASM wire adapter for the read-only auto-rig preview and its atomic apply.
//!
//! The document crate owns planning and command building. This module only
//! translates one JSON request, infers missing parent links from the shared
//! role vocabulary (so a caller may confirm only the landmarks and their
//! coordinates), and reports the shared [`RigPlan`].
//!
//! Inference is deliberately conservative and deterministic: an anchor keeps
//! its confirmed link, a token role names the parent chain (`hand` ->
//! `forearm` -> `upperarm` -> `torso`, `foot` -> `shin` -> `thigh` -> `torso`),
//! the side must match exactly, and an anchor with no resolvable role or chain
//! falls back to the document's single root. Nothing is written to the
//! document, and an ambiguous id is never guessed for a different side.

use avengine_animator_document::CommandError;
use avengine_animator_document::rig_from_landmarks::{
    RigAnchor, RigConstraint, RigLink, RigPlan, RigRequest, RigSlotBinding, plan,
};
use avengine_animator_schema::AnimDocument;
use avengine_animator_schema::NodeId;
use serde::Deserialize;

use crate::rig_roles::{RoleResolution, resolve_role};

/// One `rig_from_landmarks_preview_json` / `rig_from_landmarks_apply_json`
/// request. Every field except `anchors` is optional; inference fills links
/// only when the caller supplies none.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RigFromLandmarksWire {
    /// Required for an apply; ignored by the read-only preview.
    #[serde(default)]
    pub base_revision: Option<u64>,
    pub anchors: Vec<RigAnchor>,
    #[serde(default)]
    pub links: Vec<RigLink>,
    #[serde(default)]
    pub slots: Vec<RigSlotBinding>,
    #[serde(default)]
    pub constraints: Vec<RigConstraint>,
    #[serde(default)]
    pub locked: Vec<NodeId>,
    /// Omitted selects every chain; an explicitly empty list is refused.
    #[serde(default)]
    pub selection: Option<Vec<NodeId>>,
}

impl RigFromLandmarksWire {
    /// Convert the wire request into the document request, inferring parent
    /// links from landmark roles when none are confirmed.
    #[must_use]
    pub fn into_request(self, document: &AnimDocument) -> RigRequest {
        let mut request = RigRequest {
            anchors: self.anchors,
            links: self.links,
            slots: self.slots,
            constraints: self.constraints,
            locked: self.locked,
            selection: self.selection,
        };
        if request.links.is_empty() {
            request.links = infer_links(document, &request.anchors);
        }
        request
    }
}

/// The plan for one wire request, with inferred links marked on each node.
pub fn plan_request(
    document: &AnimDocument,
    wire: RigFromLandmarksWire,
) -> Result<RigPlan, CommandError> {
    let inferred = wire.links.is_empty();
    let confirmed: Vec<NodeId> = wire.links.iter().map(|link| link.child.clone()).collect();
    let request = wire.into_request(document);
    let mut plan = plan(document, &request)?;
    if inferred {
        for node in &mut plan.nodes {
            node.inferred_parent = !confirmed.contains(&node.id);
        }
    }
    Ok(plan)
}

/// Roles that may parent one role, strongest first.
fn parent_roles(role: &str) -> &'static [&'static str] {
    match role {
        "hand" => &["forearm", "upperarm"],
        "forearm" => &["upperarm", "torso"],
        "upperarm" => &["torso"],
        "foot" => &["shin", "thigh"],
        "shin" => &["thigh", "torso"],
        "thigh" => &["torso"],
        "head" => &["torso"],
        "shoulderpad" => &["upperarm", "torso"],
        "torso" => &[],
        _ => &["torso"],
    }
}

/// Rank inside the generic torso role: pelvis, spine, chest.
fn torso_rank(role: &str, rank: u8) -> Option<u8> {
    (role == "torso").then_some(rank)
}

struct RoleEntry<'a> {
    id: &'a NodeId,
    role: &'static str,
    side: Option<&'static str>,
    rank: u8,
}

fn role_of(id: &NodeId) -> Option<RoleEntry<'_>> {
    match resolve_role(id.as_str(), "") {
        RoleResolution::Hint(hint) => Some(RoleEntry {
            id,
            role: hint.role,
            side: hint.side,
            rank: hint.rank,
        }),
        RoleResolution::Ambiguous { .. } | RoleResolution::Unsupported => None,
    }
}

fn side_matches(left: Option<&str>, right: Option<&str>) -> bool {
    match (left, right) {
        (Some(left), Some(right)) => left == right,
        // A generic landmark or a midline parent may join either side.
        _ => true,
    }
}

/// Infer one parent link per anchor from the shared role vocabulary.
#[must_use]
pub fn infer_links(document: &AnimDocument, anchors: &[RigAnchor]) -> Vec<RigLink> {
    let entries: Vec<RoleEntry<'_>> = anchors
        .iter()
        .filter_map(|anchor| role_of(&anchor.id))
        .collect();
    let mut links = Vec::new();
    for anchor in anchors {
        let Some(current) = entries.iter().find(|entry| entry.id == &anchor.id) else {
            continue;
        };
        let mut parent: Option<&NodeId> = None;
        if current.role == "torso" {
            let mut best: Option<(&NodeId, u8)> = None;
            for candidate in entries
                .iter()
                .filter(|entry| entry.role == "torso" && entry.id != &anchor.id)
            {
                let Some(rank) = torso_rank(candidate.role, candidate.rank) else {
                    continue;
                };
                if rank >= current.rank {
                    continue;
                }
                if !side_matches(candidate.side, current.side) {
                    continue;
                }
                if best.is_none_or(|(_, known)| rank > known) {
                    best = Some((candidate.id, rank));
                }
            }
            parent = best.map(|(id, _)| id);
        } else {
            for role in parent_roles(current.role) {
                let mut best: Option<(&NodeId, u8)> = None;
                for candidate in entries
                    .iter()
                    .filter(|entry| entry.role == *role && entry.id != &anchor.id)
                {
                    if !side_matches(candidate.side, current.side) {
                        continue;
                    }
                    // Arms and heads join the strongest chest, legs the
                    // lowest pelvis, so each chain attaches where it belongs.
                    let prefer_high = !matches!(current.role, "thigh" | "shin" | "foot");
                    let better = match best {
                        None => true,
                        Some((_, known)) if prefer_high => candidate.rank > known,
                        Some((_, known)) => candidate.rank < known,
                    };
                    if better {
                        best = Some((candidate.id, candidate.rank));
                    }
                }
                if let Some((id, _)) = best {
                    parent = Some(id);
                    break;
                }
            }
        }
        let parent = match parent {
            Some(parent) => parent.clone(),
            None => match document
                .skeleton
                .nodes
                .iter()
                .find(|node| node.parent.is_none() && node.id != anchor.id)
            {
                Some(root) => root.id.clone(),
                None => continue,
            },
        };
        links.push(RigLink {
            parent,
            child: anchor.id.clone(),
        });
    }
    links
}
