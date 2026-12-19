//! Deterministic, read-only auto-rig planning from landmark anchors.
//!
//! A caller supplies the confirmed landmarks it wants a rig for: `id`, `x`,
//! `y` and an optional local orientation (`rotation_rad`, `scale`). An omitted
//! orientation means zero rotation and unit scale for a node the plan creates,
//! and the authored rest orientation for a node it updates, so a rerun over an
//! already rigged skeleton never re-aims a bone the request did not name.
//! Explicit
//! `parent`/`child` links make the hierarchy confirmed; a landmark without a
//! link is a root. [`plan`] never writes to the document: it reports the exact
//! parent-first nodes, pivots, rest transforms, link lengths, slot bindings,
//! constraints and any omissions a later apply would commit.
//!
//! [`RigPlan::commands`] turns that plan into ordinary [`Command`] values —
//! `AddNode`, `SetNodePose`, `SetSlotBone` and `AddConstraint`/`UpdateConstraint`
//! — so an apply is one revision-checked [`Command::Batch`]: atomic, undoable
//! and protected by the shared lock guards. A document that already carries an
//! anchor id is a rerun: an unlocked node is updated in place, a locked node is
//! preserved byte for byte and reported as omitted, and no id is ever created
//! twice. A missing landmark is normal input, so a constraint that names one is
//! dropped and reported instead of failing the whole run.
//!
//! The root of every generated chain must join the document's single skeleton
//! root, and every rest transform is computed from the parent's rest world with
//! `local == rest`, which keeps a new rig at its rest pose. An anchor that omits
//! its orientation leaves a new node at zero rotation and unit scale and keeps
//! an existing node's authored rest rotation and scale, so an update never
//! re-aims artwork the request did not name.

use std::collections::{BTreeMap, BTreeSet};

use avengine_animator_runtime::{Affine2, rest_skeleton};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, Node, NodeId, SlotId, Transform2d, Vec2,
};
use serde::{Deserialize, Serialize};

use crate::{Command, CommandError};

/// Maximum landmarks one preview or apply accepts.
pub const MAX_RIG_LANDMARKS: usize = 512;

/// Below this determinant a parent rest frame cannot be inverted.
const SINGULAR_EPSILON: f64 = 1e-12;

fn default_true() -> bool {
    true
}

fn default_blend() -> f64 {
    1.0
}

/// One confirmed landmark anchor in document space.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RigAnchor {
    /// Stable new joint id, supplied by the caller.
    pub id: NodeId,
    /// Document-space X of the joint origin.
    pub x: f64,
    /// Document-space Y of the joint origin.
    pub y: f64,
    /// Local orientation of the generated bone. An omitted value means `0`
    /// for a created node and the authored rest rotation for an updated one.
    #[serde(default)]
    pub rotation_rad: Option<f64>,
    /// Local scale of the generated bone. An omitted value means unit scale
    /// for a created node and the authored rest scale for an updated one.
    #[serde(default)]
    pub scale: Option<Vec2>,
}

/// One parent link for a landmark anchor.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RigLink {
    /// Existing node id or generated anchor id.
    pub parent: NodeId,
    /// Generated anchor id.
    pub child: NodeId,
}

/// One artwork slot binding in the request.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RigSlotBinding {
    /// Existing slot id.
    pub slot: SlotId,
    /// Generated anchor id or existing node id.
    pub bone: NodeId,
}

/// One optional constraint in the request, in the schema's own shape.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RigConstraint {
    /// Stable constraint id, supplied by the caller.
    pub id: ConstraintId,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_blend")]
    pub blend: f64,
    pub kind: ConstraintKind,
}

/// One opt-in auto-rig request over confirmed landmarks.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RigRequest {
    /// Confirmed landmarks in the caller's stable order.
    pub anchors: Vec<RigAnchor>,
    /// Explicit parent links; an anchor without one is a skeleton root.
    #[serde(default)]
    pub links: Vec<RigLink>,
    /// Artwork slot bindings to write in the same revision.
    #[serde(default)]
    pub slots: Vec<RigSlotBinding>,
    /// Optional inverse kinematics and other constraints.
    #[serde(default)]
    pub constraints: Vec<RigConstraint>,
    /// Extra preserved node ids, besides the document's own locked bones.
    #[serde(default)]
    pub locked: Vec<NodeId>,
    /// Chain roots to apply. An omitted field selects every planned node; an
    /// explicitly empty list is refused, so a caller can never widen a
    /// narrowed apply by sending `[]` by accident.
    #[serde(default)]
    pub selection: Option<Vec<NodeId>>,
}

/// What an apply does with one planned node.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RigNodeAction {
    /// The id does not exist yet.
    Create,
    /// The id exists and is unlocked, so its pose is rewritten in place.
    Update,
    /// The id exists and is locked, so its authored state is kept.
    Preserve,
}

/// Whether an apply creates or updates one constraint.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RigConstraintAction {
    /// The constraint id does not exist yet.
    Create,
    /// The constraint id exists and its fields are rewritten.
    Update,
}

/// One node a preview or apply would produce or keep.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RigPlannedNode {
    pub id: NodeId,
    pub name: String,
    pub parent: Option<NodeId>,
    /// Document-space joint origin.
    pub pivot: Vec2,
    /// Rest transform to author; always equal to `local`.
    pub rest: Transform2d,
    /// Local pose to author; always equal to `rest`.
    pub local: Transform2d,
    /// Euclidean link distance, `None` for a root or a zero-distance link.
    pub length: Option<f64>,
    pub action: RigNodeAction,
    /// Whether the node lies inside the request's selected chains.
    pub selected: bool,
    /// Whether an adapter inferred this node's parent link.
    pub inferred_parent: bool,
}

/// One artwork slot binding a preview or apply would write.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RigPlannedSlot {
    pub slot: SlotId,
    pub bone: NodeId,
}

/// One constraint a preview or apply would write.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RigPlannedConstraint {
    pub id: ConstraintId,
    pub name: String,
    pub enabled: bool,
    pub blend: f64,
    pub kind: ConstraintKind,
    pub action: RigConstraintAction,
}

/// What an omitted request entry referred to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RigOmissionKind {
    /// A landmark anchor that is kept unrecomputed.
    Node,
    /// A slot binding that is not written.
    Slot,
    /// A constraint that is dropped.
    Constraint,
}

impl RigOmissionKind {
    /// Stable wire name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Node => "node",
            Self::Slot => "slot",
            Self::Constraint => "constraint",
        }
    }
}

/// Why one request entry was omitted instead of applied.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RigOmissionReason {
    /// The node is locked, so its authored state is preserved.
    Locked,
    /// The chain lies outside the request's selection.
    Unselected,
    /// The entry names a landmark that this run does not create.
    MissingLandmark,
    /// The entry names a node that is neither planned nor in the document.
    UnknownNode,
    /// The entry names an unknown slot.
    UnknownSlot,
}

impl RigOmissionReason {
    /// Stable wire name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Locked => "locked",
            Self::Unselected => "unselected",
            Self::MissingLandmark => "missing_landmark",
            Self::UnknownNode => "unknown_node",
            Self::UnknownSlot => "unknown_slot",
        }
    }
}

/// One request entry a preview or apply omitted, with a stable reason.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RigOmission {
    pub kind: RigOmissionKind,
    /// The omitted anchor, slot or constraint id.
    pub id: String,
    pub reason: RigOmissionReason,
}

/// The complete read-only result of one auto-rig request.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RigPlan {
    /// Parent-first nodes in stable request order.
    pub nodes: Vec<RigPlannedNode>,
    pub slot_bindings: Vec<RigPlannedSlot>,
    pub constraints: Vec<RigPlannedConstraint>,
    pub omissions: Vec<RigOmission>,
}

impl RigPlan {
    /// Ordinary commands that commit exactly this plan in one atomic batch.
    ///
    /// Only selected nodes, slot bindings and constraints are written.
    #[must_use]
    pub fn commands(&self) -> Vec<Command> {
        let mut commands = Vec::new();
        for node in self.nodes.iter().filter(|node| node.selected) {
            match node.action {
                RigNodeAction::Create => commands.push(Command::AddNode {
                    id: node.id.clone(),
                    name: node.name.clone(),
                    parent: node.parent.clone(),
                    local: node.local,
                    rest: Some(node.rest),
                    length: node.length,
                    inherit_rotation: true,
                    inherit_scale: true,
                }),
                RigNodeAction::Update => commands.push(Command::SetNodePose {
                    node: node.id.clone(),
                    local: Some(node.local),
                    rest: Some(node.rest),
                    length: Some(node.length),
                    keep_world: false,
                }),
                RigNodeAction::Preserve => {}
            }
        }
        for binding in &self.slot_bindings {
            commands.push(Command::SetSlotBone {
                slot: binding.slot.clone(),
                bone: binding.bone.clone(),
            });
        }
        for constraint in &self.constraints {
            match constraint.action {
                RigConstraintAction::Create => commands.push(Command::AddConstraint {
                    id: constraint.id.clone(),
                    name: constraint.name.clone(),
                    enabled: constraint.enabled,
                    blend: constraint.blend,
                    kind: constraint.kind.clone(),
                }),
                RigConstraintAction::Update => commands.push(Command::UpdateConstraint {
                    id: constraint.id.clone(),
                    name: Some(constraint.name.clone()),
                    enabled: Some(constraint.enabled),
                    blend: Some(constraint.blend),
                    kind: Some(constraint.kind.clone()),
                }),
            }
        }
        commands
    }
}

/// A rest frame: linear part plus document-space origin.
#[derive(Clone, Copy, Debug)]
struct Frame {
    linear: Affine2,
    origin: Vec2,
}

impl Frame {
    fn from_affine(world: Affine2) -> Self {
        Self {
            linear: world,
            origin: Vec2::new(world.tx, world.ty),
        }
    }

    fn root_linear(rotation_rad: f64, scale: Vec2) -> Affine2 {
        let cos = rotation_rad.cos();
        let sin = rotation_rad.sin();
        Affine2 {
            m11: cos * scale.x,
            m12: sin * scale.x,
            m21: -sin * scale.y,
            m22: cos * scale.y,
            tx: 0.0,
            ty: 0.0,
        }
    }

    fn local_translation(&self, point: Vec2) -> Result<Vec2, CommandError> {
        let dx = point.x - self.origin.x;
        let dy = point.y - self.origin.y;
        let det = self.linear.m11 * self.linear.m22 - self.linear.m12 * self.linear.m21;
        if !det.is_finite() || det.abs() < SINGULAR_EPSILON {
            return Err(CommandError::invalid_argument(
                "a landmark parent has a singular rest transform",
            ));
        }
        Ok(Vec2::new(
            (self.linear.m22 * dx - self.linear.m21 * dy) / det,
            (-self.linear.m12 * dx + self.linear.m11 * dy) / det,
        ))
    }
}

fn compose_linear(parent: Affine2, rotation_rad: f64, scale: Vec2) -> Affine2 {
    let local = Frame::root_linear(rotation_rad, scale);
    Affine2 {
        m11: parent.m11 * local.m11 + parent.m12 * local.m21,
        m12: parent.m11 * local.m12 + parent.m12 * local.m22,
        m21: parent.m21 * local.m11 + parent.m22 * local.m21,
        m22: parent.m21 * local.m12 + parent.m22 * local.m22,
        tx: 0.0,
        ty: 0.0,
    }
}

fn node_refs(kind: &ConstraintKind) -> Vec<NodeId> {
    match kind {
        ConstraintKind::Ik { chain, target, .. } => {
            let mut ids = chain.clone();
            ids.push(target.clone());
            ids
        }
        ConstraintKind::Transform { node, target, .. } => vec![node.clone(), target.clone()],
        ConstraintKind::LookAt { node, .. }
        | ConstraintKind::RotationLimit { node, .. }
        | ConstraintKind::SpringBone { node, .. }
        | ConstraintKind::FootLock { node, .. } => vec![node.clone()],
        ConstraintKind::TwoBoneIk {
            root,
            mid,
            tip,
            target,
            ..
        } => vec![root.clone(), mid.clone(), tip.clone(), target.clone()],
        ConstraintKind::CopyTransform { source, target, .. } => {
            vec![source.clone(), target.clone()]
        }
        ConstraintKind::BonePath { chain, .. } => chain.clone(),
        ConstraintKind::ParameterDriver { driver, target, .. } => {
            vec![driver.clone(), target.clone()]
        }
        ConstraintKind::WeightedPath { chain, path, .. } => {
            let mut ids = chain.clone();
            for point in path.points() {
                for influence in &point.influences {
                    ids.push(influence.node.clone());
                }
            }
            ids
        }
    }
}

fn chain_of(kind: &ConstraintKind) -> Option<Vec<NodeId>> {
    match kind {
        ConstraintKind::TwoBoneIk { root, mid, tip, .. } => {
            Some(vec![root.clone(), mid.clone(), tip.clone()])
        }
        ConstraintKind::Ik { chain, .. }
        | ConstraintKind::BonePath { chain, .. }
        | ConstraintKind::WeightedPath { chain, .. } => Some(chain.clone()),
        _ => None,
    }
}

/// Plan an auto-rig from confirmed landmarks without touching the document.
///
/// The plan is deterministic: the same document and request always produce the
/// same parent-first node order, transforms, bindings, constraints and
/// omissions. Errors are refusal-shaped (`invalid_argument` or `unknown_id`)
/// and leave the caller's document unchanged.
pub fn plan(document: &AnimDocument, request: &RigRequest) -> Result<RigPlan, CommandError> {
    if request.anchors.is_empty() || request.anchors.len() > MAX_RIG_LANDMARKS {
        return Err(CommandError::invalid_argument(format!(
            "anchors must contain 1..={MAX_RIG_LANDMARKS} landmarks"
        )));
    }

    let mut anchors: BTreeMap<NodeId, &RigAnchor> = BTreeMap::new();
    for anchor in &request.anchors {
        if !anchor.id.is_valid() {
            return Err(CommandError::invalid_argument(format!(
                "{} is not a valid node id",
                anchor.id.as_str()
            )));
        }
        if anchors.insert(anchor.id.clone(), anchor).is_some() {
            return Err(CommandError::invalid_argument(format!(
                "anchors repeat landmark {}",
                anchor.id.as_str()
            )));
        }
        if !anchor.x.is_finite() || !anchor.y.is_finite() {
            return Err(CommandError::invalid_argument(format!(
                "landmark {} must have finite coordinates",
                anchor.id.as_str()
            )));
        }
        if anchor
            .rotation_rad
            .is_some_and(|rotation_rad| !rotation_rad.is_finite())
            || anchor.scale.is_some_and(|scale| !scale.is_finite())
        {
            return Err(CommandError::invalid_argument(format!(
                "landmark {} must have a finite orientation",
                anchor.id.as_str()
            )));
        }
    }

    let existing: BTreeMap<NodeId, &Node> = document
        .skeleton
        .nodes
        .iter()
        .map(|node| (node.id.clone(), node))
        .collect();
    let locked: BTreeSet<NodeId> = document
        .locked_bones
        .iter()
        .cloned()
        .chain(request.locked.iter().cloned())
        .collect();

    let mut parents: BTreeMap<NodeId, NodeId> = BTreeMap::new();
    let mut children: BTreeSet<NodeId> = BTreeSet::new();
    for link in &request.links {
        if !anchors.contains_key(&link.child) {
            return Err(CommandError::invalid_argument(format!(
                "link child {} must name a landmark anchor",
                link.child.as_str()
            )));
        }
        if link.parent == link.child {
            return Err(CommandError::invalid_argument(format!(
                "landmark {} cannot parent itself",
                link.child.as_str()
            )));
        }
        if !anchors.contains_key(&link.parent) && !existing.contains_key(&link.parent) {
            return Err(CommandError::unknown_id("node", link.parent.as_str()));
        }
        if !children.insert(link.child.clone()) {
            return Err(CommandError::invalid_argument(format!(
                "landmark {} has more than one parent link",
                link.child.as_str()
            )));
        }
        parents.insert(link.child.clone(), link.parent.clone());
    }
    for anchor in &request.anchors {
        let id = &anchor.id;
        let mut seen = BTreeSet::from([id.clone()]);
        let mut cursor = parents.get(id);
        while let Some(parent) = cursor {
            if !anchors.contains_key(parent) {
                break;
            }
            if !seen.insert(parent.clone()) {
                return Err(CommandError::invalid_argument(format!(
                    "landmark links form a cycle at {}",
                    id.as_str()
                )));
            }
            cursor = parents.get(parent);
        }
    }

    let base_worlds: BTreeMap<NodeId, Frame> = rest_skeleton(document)
        .into_iter()
        .map(|sample| (sample.id, Frame::from_affine(sample.world)))
        .collect();

    let selection = select_nodes(&parents, request, &existing)?;
    let mut planned: BTreeMap<NodeId, RigPlannedNode> = BTreeMap::new();
    let mut frames: BTreeMap<NodeId, Frame> = BTreeMap::new();
    let mut order: Vec<NodeId> = Vec::new();
    let mut omissions: Vec<RigOmission> = Vec::new();

    for anchor in &request.anchors {
        let id = &anchor.id;
        emit_landmark(
            id,
            &anchors,
            &parents,
            &existing,
            &locked,
            &base_worlds,
            &selection,
            &mut planned,
            &mut frames,
            &mut order,
            &mut omissions,
        )?;
    }

    // The document keeps exactly one skeleton root, so a new root landmark is
    // refused here instead of at validation time.
    let mut roots = document
        .skeleton
        .nodes
        .iter()
        .filter(|node| node.parent.is_none() && !anchors.contains_key(&node.id))
        .count();
    for node in &planned {
        if node.1.parent.is_none() && node.1.action == RigNodeAction::Create {
            roots += 1;
        }
    }
    if roots != 1 {
        return Err(CommandError::invalid_argument(format!(
            "landmark rig would leave {roots} skeleton roots; link every anchor into the existing skeleton"
        )));
    }

    let nodes: Vec<RigPlannedNode> = order
        .iter()
        .filter_map(|id| planned.get(id).cloned())
        .collect();

    let mut slot_bindings = Vec::new();
    for binding in &request.slots {
        if !document.slots.iter().any(|slot| slot.id == binding.slot) {
            omissions.push(RigOmission {
                kind: RigOmissionKind::Slot,
                id: binding.slot.as_str().to_owned(),
                reason: RigOmissionReason::UnknownSlot,
            });
            continue;
        }
        let planned_bone = planned.get(&binding.bone);
        if planned_bone.is_none() && !existing.contains_key(&binding.bone) {
            omissions.push(RigOmission {
                kind: RigOmissionKind::Slot,
                id: binding.slot.as_str().to_owned(),
                reason: RigOmissionReason::UnknownNode,
            });
            continue;
        }
        if planned_bone.is_some_and(|bone| !bone.selected) {
            omissions.push(RigOmission {
                kind: RigOmissionKind::Slot,
                id: binding.slot.as_str().to_owned(),
                reason: RigOmissionReason::Unselected,
            });
            continue;
        }
        slot_bindings.push(RigPlannedSlot {
            slot: binding.slot.clone(),
            bone: binding.bone.clone(),
        });
    }

    let existing_constraints: BTreeMap<ConstraintId, &Constraint> = document
        .constraints
        .iter()
        .map(|constraint| (constraint.id.clone(), constraint))
        .collect();
    let mut constraint_ids = BTreeSet::new();
    let mut constraints = Vec::new();
    for request_constraint in &request.constraints {
        if !constraint_ids.insert(request_constraint.id.clone()) {
            return Err(CommandError::invalid_argument(format!(
                "constraints repeat {}",
                request_constraint.id.as_str()
            )));
        }
        if !request_constraint.blend.is_finite() {
            return Err(CommandError::invalid_argument(format!(
                "constraint {} must have a finite blend",
                request_constraint.id.as_str()
            )));
        }
        let refs = node_refs(&request_constraint.kind);
        let mut omitted = None;
        for id in &refs {
            if let Some(node) = planned.get(id) {
                if !node.selected {
                    omitted = Some(RigOmissionReason::Unselected);
                    break;
                }
                continue;
            }
            if existing.contains_key(id) {
                continue;
            }
            omitted = Some(
                if chain_of(&request_constraint.kind).is_some_and(|chain| chain.contains(id)) {
                    RigOmissionReason::MissingLandmark
                } else {
                    RigOmissionReason::UnknownNode
                },
            );
            break;
        }
        if let Some(reason) = omitted {
            omissions.push(RigOmission {
                kind: RigOmissionKind::Constraint,
                id: request_constraint.id.as_str().to_owned(),
                reason,
            });
            continue;
        }
        let action = if existing_constraints.contains_key(&request_constraint.id) {
            RigConstraintAction::Update
        } else {
            RigConstraintAction::Create
        };
        constraints.push(RigPlannedConstraint {
            id: request_constraint.id.clone(),
            name: request_constraint.name.clone(),
            enabled: request_constraint.enabled,
            blend: request_constraint.blend,
            kind: request_constraint.kind.clone(),
            action,
        });
    }

    Ok(RigPlan {
        nodes,
        slot_bindings,
        constraints,
        omissions,
    })
}

/// Whether `id` lies at or below one of the request's selection roots.
fn select_nodes(
    parents: &BTreeMap<NodeId, NodeId>,
    request: &RigRequest,
    existing: &BTreeMap<NodeId, &Node>,
) -> Result<BTreeSet<NodeId>, CommandError> {
    let Some(roots) = request.selection.as_ref() else {
        return Ok(BTreeSet::new());
    };
    if roots.is_empty() {
        return Err(CommandError::invalid_argument(
            "selection must name at least one chain when the field is present",
        ));
    }
    for root in roots {
        if !parents.contains_key(root) && !existing.contains_key(root) {
            return Err(CommandError::unknown_id("node", root.as_str()));
        }
    }
    // Descendants of the selected roots only, then the ancestor path each
    // root needs so the same apply can create every parent it names.
    let mut selected: BTreeSet<NodeId> = roots.iter().cloned().collect();
    loop {
        let mut added = false;
        for (child, parent) in parents {
            if selected.contains(parent) && selected.insert(child.clone()) {
                added = true;
            }
        }
        if !added {
            break;
        }
    }
    for root in roots {
        let mut cursor = parents.get(root);
        while let Some(parent) = cursor {
            if !selected.insert(parent.clone()) {
                break;
            }
            cursor = parents.get(parent);
        }
    }
    Ok(selected)
}

#[allow(clippy::too_many_arguments)]
fn emit_landmark(
    id: &NodeId,
    anchors: &BTreeMap<NodeId, &RigAnchor>,
    parents: &BTreeMap<NodeId, NodeId>,
    existing: &BTreeMap<NodeId, &Node>,
    locked: &BTreeSet<NodeId>,
    base_worlds: &BTreeMap<NodeId, Frame>,
    selection: &BTreeSet<NodeId>,
    planned: &mut BTreeMap<NodeId, RigPlannedNode>,
    frames: &mut BTreeMap<NodeId, Frame>,
    order: &mut Vec<NodeId>,
    omissions: &mut Vec<RigOmission>,
) -> Result<(), CommandError> {
    if planned.contains_key(id) {
        return Ok(());
    }
    let anchor = anchors[id];
    let parent = parents.get(id).cloned();
    if let Some(parent) = &parent {
        if anchors.contains_key(parent) {
            emit_landmark(
                parent,
                anchors,
                parents,
                existing,
                locked,
                base_worlds,
                selection,
                planned,
                frames,
                order,
                omissions,
            )?;
        }
    }
    let selected = selection.is_empty() || selection.contains(id);
    // An anchor that names no orientation keeps what the document already
    // authored on an existing node; only a created node falls back to the
    // identity orientation the request documents.
    let authored = existing.get(id).map(|node| node.rest);
    let rotation_rad = anchor
        .rotation_rad
        .or_else(|| authored.map(|rest| rest.rotation_rad))
        .unwrap_or(0.0);
    let scale = anchor
        .scale
        .or_else(|| authored.map(|rest| rest.scale))
        .unwrap_or(Vec2::ONE);

    if let Some(node) = existing.get(id) {
        let world = base_worlds.get(id).copied().unwrap_or(Frame {
            linear: Affine2 {
                m11: 1.0,
                m12: 0.0,
                m21: 0.0,
                m22: 1.0,
                tx: 0.0,
                ty: 0.0,
            },
            origin: Vec2::new(anchor.x, anchor.y),
        });
        if locked.contains(id) {
            planned.insert(
                id.clone(),
                RigPlannedNode {
                    id: id.clone(),
                    name: node.name.clone(),
                    parent: node.parent.clone(),
                    pivot: world.origin,
                    rest: node.rest,
                    local: node.local,
                    length: node.length,
                    action: RigNodeAction::Preserve,
                    selected,
                    inferred_parent: false,
                },
            );
            frames.insert(id.clone(), world);
            order.push(id.clone());
            omissions.push(RigOmission {
                kind: RigOmissionKind::Node,
                id: id.as_str().to_owned(),
                reason: RigOmissionReason::Locked,
            });
            return Ok(());
        }
        if node.parent != parent {
            return Err(CommandError::invalid_argument(format!(
                "node {} already exists under a different parent; a rerun may not reparent it",
                id.as_str()
            )));
        }
    }

    let parent_frame = match &parent {
        Some(parent) => frames.get(parent).copied().or_else(|| {
            base_worlds.get(parent).copied().or_else(|| {
                anchors.get(parent).map(|anchor| Frame {
                    linear: Affine2 {
                        m11: 1.0,
                        m12: 0.0,
                        m21: 0.0,
                        m22: 1.0,
                        tx: 0.0,
                        ty: 0.0,
                    },
                    origin: Vec2::new(anchor.x, anchor.y),
                })
            })
        }),
        None => None,
    };

    let point = Vec2::new(anchor.x, anchor.y);
    let (translation, length, frame) = match parent_frame {
        Some(frame) => {
            let distance = (point.x - frame.origin.x).hypot(point.y - frame.origin.y);
            let translation = frame.local_translation(point)?;
            let linear = compose_linear(frame.linear, rotation_rad, scale);
            (
                translation,
                (distance > 0.0).then_some(distance),
                Frame {
                    linear,
                    origin: point,
                },
            )
        }
        None => (
            point,
            None,
            Frame {
                linear: Frame::root_linear(rotation_rad, scale),
                origin: point,
            },
        ),
    };
    if !frame.origin.is_finite() {
        return Err(CommandError::invalid_argument(format!(
            "landmark {} is not finite",
            id.as_str()
        )));
    }
    let rest = Transform2d {
        translation,
        rotation_rad,
        scale,
        shear: Vec2::ZERO,
    };
    if !rest.is_finite() {
        return Err(CommandError::invalid_argument(format!(
            "landmark {} produces a non-finite rest transform",
            id.as_str()
        )));
    }
    let action = if existing.contains_key(id) {
        RigNodeAction::Update
    } else {
        RigNodeAction::Create
    };
    planned.insert(
        id.clone(),
        RigPlannedNode {
            id: id.clone(),
            name: id.as_str().to_owned(),
            parent,
            pivot: point,
            rest,
            local: rest,
            length,
            action,
            selected,
            inferred_parent: false,
        },
    );
    frames.insert(id.clone(), frame);
    order.push(id.clone());
    Ok(())
}
