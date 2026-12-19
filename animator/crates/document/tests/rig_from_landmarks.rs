//! Acceptance tests for the opt-in auto-rig planner and its atomic apply.
//!
//! The cases load the hand-written landmark fixtures from
//! `animator/mcp/tests/fixtures/rig-from-landmarks`, re-derive every pivot and
//! link length from the coordinates, and check the resulting document through
//! the public command store. Symmetric, asymmetric and locked-rerun cases are
//! covered, plus selection, determinism and read-only preview.

use std::collections::BTreeMap;
use std::fs;

use avengine_animator_document::rig_from_landmarks::{
    RigAnchor, RigConstraint, RigNodeAction, RigOmissionKind, RigOmissionReason, RigRequest,
    RigSlotBinding, plan,
};
use avengine_animator_document::{Command, CommandError, DocumentStore};
use avengine_animator_runtime::rest_skeleton;
use avengine_animator_schema::{AnimDocument, ConstraintKind, NodeId, Transform2d, Vec2};
use serde_json::Value;

const FIXTURES: &str = "../../mcp/tests/fixtures/rig-from-landmarks";
const BASE: &str = "../../crates/schema/tests/fixtures/rig_v2.json";

fn read(path: &str) -> Value {
    let root = env!("CARGO_MANIFEST_DIR");
    let text = fs::read_to_string(format!("{root}/{path}")).expect("fixture reads");
    serde_json::from_str(&text).expect("fixture parses")
}

fn base_document() -> AnimDocument {
    serde_json::from_value(read(BASE)).expect("base document parses")
}

fn fixture(name: &str) -> Value {
    read(&format!("{FIXTURES}/{name}"))
}

fn anchors(data: &Value) -> Vec<avengine_animator_document::rig_from_landmarks::RigAnchor> {
    serde_json::from_value(data["anchors"].clone()).expect("anchors parse")
}

fn links(data: &Value) -> Vec<avengine_animator_document::rig_from_landmarks::RigLink> {
    serde_json::from_value(data["links"].clone()).expect("links parse")
}

fn slots(data: &Value) -> Vec<RigSlotBinding> {
    serde_json::from_value(data["expected"]["slots"].clone()).expect("slots parse")
}

fn constraints(data: &Value) -> Vec<RigConstraint> {
    let mut all = Vec::new();
    for key in ["constraints", "dropped_constraints"] {
        if let Some(list) = data["expected"][key].as_array() {
            for entry in list {
                all.push(
                    serde_json::from_value::<RigConstraint>(entry.clone())
                        .expect("constraint parses"),
                );
            }
        }
    }
    all
}

fn request_for(data: &Value) -> RigRequest {
    RigRequest {
        anchors: anchors(data),
        links: links(data),
        slots: slots(data),
        constraints: constraints(data),
        locked: Vec::new(),
        selection: None,
    }
}

fn point(value: &Value) -> Vec2 {
    Vec2::new(
        value["x"].as_f64().expect("x"),
        value["y"].as_f64().expect("y"),
    )
}

fn base_origins(document: &AnimDocument) -> BTreeMap<NodeId, Vec2> {
    rest_skeleton(document)
        .into_iter()
        .map(|sample| (sample.id, Vec2::new(sample.world.tx, sample.world.ty)))
        .collect()
}

fn node<'a>(document: &'a AnimDocument, id: &str) -> &'a avengine_animator_schema::Node {
    document
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .unwrap_or_else(|| panic!("node {id} exists"))
}

fn apply(
    store: &mut DocumentStore,
    plan: &avengine_animator_document::rig_from_landmarks::RigPlan,
) {
    let revision = store.revision();
    store
        .apply(
            revision,
            Command::Batch {
                commands: plan.commands(),
            },
        )
        .expect("rig batch applies");
}

#[test]
fn symmetric_preview_is_read_only_and_reports_the_expected_rig() {
    let data = fixture("symmetric-humanoid.json");
    let document = base_document();
    let before = document.clone();
    let request = request_for(&data);

    let first = plan(&document, &request).expect("plan");
    let second = plan(&document, &request).expect("plan is deterministic");
    assert_eq!(
        first, second,
        "same document and request give the same plan"
    );
    assert_eq!(document, before, "preview never mutates the document");

    let expected = &data["expected"];
    let order: Vec<&str> = first.nodes.iter().map(|node| node.id.as_str()).collect();
    let create_order: Vec<&str> = expected["create_order"]
        .as_array()
        .expect("create_order")
        .iter()
        .map(|entry| entry.as_str().expect("id"))
        .collect();
    assert_eq!(order, create_order, "parent-first stable create order");

    let origins = base_origins(&before);
    let pivots = &expected["pivots"];
    let parents = &expected["parents"];
    let lengths = &expected["lengths"];
    for planned in &first.nodes {
        let id = planned.id.as_str();
        assert_eq!(planned.action, RigNodeAction::Create, "{id} is new");
        assert!(planned.selected);
        assert_eq!(
            planned.parent.as_ref().map(NodeId::as_str),
            parents[id].as_str(),
            "{id} parent"
        );
        let anchor = data["anchors"]
            .as_array()
            .expect("anchors")
            .iter()
            .find(|anchor| anchor["id"] == id)
            .expect("anchor");
        let pivot = point(anchor);
        assert_eq!(planned.pivot, point(&pivots[id]), "{id} pivot");
        let parent_origin = planned
            .parent
            .as_ref()
            .and_then(|parent| origins.get(parent).copied())
            .unwrap_or_else(|| point(&pivots[parents[id].as_str().expect("parent")]));
        assert_eq!(
            planned.rest.translation,
            Vec2::new(pivot.x - parent_origin.x, pivot.y - parent_origin.y),
            "{id} local offset"
        );
        assert_eq!(planned.local, planned.rest, "{id} starts at rest");
        let distance = (pivot.x - parent_origin.x).hypot(pivot.y - parent_origin.y);
        assert_eq!(planned.length, Some(distance), "{id} link length");
        assert_eq!(planned.length, Some(lengths[id].as_f64().expect("length")));
    }

    assert_eq!(first.slot_bindings.len(), 2, "both artwork slots bind");
    assert_eq!(first.constraints.len(), 1, "one accepted IK chain");
    assert!(first.omissions.is_empty());
}

#[test]
fn symmetric_apply_commits_one_revision_and_undoes_as_one_step() {
    let data = fixture("symmetric-humanoid.json");
    let mut store = DocumentStore::new(base_document()).expect("store");
    let request = request_for(&data);
    let plan = plan(store.document(), &request).expect("plan");
    apply(&mut store, &plan);
    assert_eq!(store.revision(), 1, "one atomic revision");

    let expected = &data["expected"];
    let document = store.document();
    for (id, parent) in expected["parents"].as_object().expect("parents") {
        assert_eq!(
            node(document, id).parent.as_ref().map(NodeId::as_str),
            parent.as_str()
        );
    }
    for (id, length) in expected["lengths"].as_object().expect("lengths") {
        assert_eq!(
            node(document, id).length,
            Some(length.as_f64().expect("length"))
        );
        assert_eq!(node(document, id).rest.rotation_rad, 0.0);
        assert_eq!(node(document, id).rest.scale, Vec2::ONE);
        assert_eq!(
            node(document, id).local,
            node(document, id).rest,
            "{id} rest pose"
        );
    }
    for binding in expected["slots"].as_array().expect("slots") {
        let slot_id = binding["slot"].as_str().expect("slot");
        let slot = document
            .slots
            .iter()
            .find(|slot| slot.id.as_str() == slot_id)
            .expect("slot");
        assert_eq!(slot.bone.as_str(), binding["bone"].as_str().expect("bone"));
    }
    let constraint = document
        .constraints
        .iter()
        .find(|constraint| constraint.id.as_str() == "arm_l_ik")
        .expect("IK constraint");
    let ConstraintKind::TwoBoneIk { root, mid, tip, .. } = &constraint.kind else {
        panic!("two_bone_ik expected");
    };
    assert_eq!(
        (root.as_str(), mid.as_str(), tip.as_str()),
        ("arm_l", "forearm_l", "hand_l")
    );

    store.undo(store.revision()).expect("undo");
    assert_eq!(store.revision(), 2);
    assert_eq!(
        store.document().skeleton.nodes.len(),
        base_document().skeleton.nodes.len()
    );
    let base_constraints = base_document().constraints.len();
    assert_eq!(store.document().constraints.len(), base_constraints);
    store.redo(store.revision()).expect("redo");
    assert_eq!(store.document().constraints.len(), base_constraints + 1);
}

#[test]
fn asymmetric_missing_limb_drops_only_its_landmarks_and_inverse_kinematics() {
    let data = fixture("asymmetric-missing-limb.json");
    let document = base_document();
    let request = request_for(&data);
    let plan = plan(&document, &request).expect("partial chains are accepted");

    let expected = &data["expected"];
    let created: Vec<&str> = plan.nodes.iter().map(|node| node.id.as_str()).collect();
    let create_order: Vec<&str> = expected["create_order"]
        .as_array()
        .expect("create_order")
        .iter()
        .map(|entry| entry.as_str().expect("id"))
        .collect();
    assert_eq!(created, create_order);
    for absent in expected["absent"].as_array().expect("absent") {
        let absent = absent.as_str().expect("id");
        assert!(!created.contains(&absent), "{absent} is never planned");
    }

    let dropped: Vec<&str> = plan
        .omissions
        .iter()
        .filter(|omission| omission.kind == RigOmissionKind::Constraint)
        .map(|omission| omission.id.as_str())
        .collect();
    assert_eq!(dropped, vec!["arm_r_ik"], "only the absent arm chain drops");
    assert!(
        plan.omissions
            .iter()
            .any(|omission| omission.id == "arm_r_ik"
                && omission.reason == RigOmissionReason::MissingLandmark)
    );
    assert_eq!(plan.constraints.len(), 1);
    assert_eq!(plan.constraints[0].id.as_str(), "leg_r_ik");
    assert_eq!(plan.slot_bindings.len(), 2);

    for (id, parent) in expected["parents"].as_object().expect("parents") {
        let planned = plan
            .nodes
            .iter()
            .find(|node| node.id.as_str() == id)
            .expect("node");
        assert_eq!(planned.parent.as_ref().map(NodeId::as_str), parent.as_str());
    }

    let mut store = DocumentStore::new(document).expect("store");
    apply(&mut store, &plan);
    assert!(
        store
            .document()
            .skeleton
            .nodes
            .iter()
            .all(|node| !["arm_r", "forearm_r", "hand_r"].contains(&node.id.as_str()))
    );
    assert_eq!(
        store.document().constraints.len(),
        base_document().constraints.len() + 1
    );
}

#[test]
fn a_locked_manual_correction_survives_the_rerun_and_still_solves_its_child() {
    let symmetric = fixture("symmetric-humanoid.json");
    let locked_fixture = fixture("locked-rerun.json");
    let mut store = DocumentStore::new(base_document()).expect("store");
    let first = request_for(&symmetric);
    let first_plan = plan(store.document(), &first).expect("first plan");
    apply(&mut store, &first_plan);

    let correction = &locked_fixture["corrections"][0];
    let corrected_rest: Transform2d =
        serde_json::from_value(correction["rest"].clone()).expect("correction rest");
    let revision = store.revision();
    store
        .apply(
            revision,
            Command::SetNodePose {
                node: NodeId::from("forearm_l"),
                local: Some(corrected_rest),
                rest: Some(corrected_rest),
                length: Some(Some(correction["length"].as_f64().expect("length"))),
                keep_world: false,
            },
        )
        .expect("manual correction");
    store
        .apply(
            store.revision(),
            Command::SetLockedBones {
                nodes: vec![NodeId::from("forearm_l")],
            },
        )
        .expect("lock correction");

    let mut rerun = request_for(&symmetric);
    if let Some(edits) = locked_fixture["rerun_anchor_edits"].as_object() {
        for anchor in &mut rerun.anchors {
            if let Some(edit) = edits.get(anchor.id.as_str()) {
                anchor.x = edit["x"].as_f64().expect("x");
                anchor.y = edit["y"].as_f64().expect("y");
            }
        }
    }
    let rerun_plan = plan(store.document(), &rerun).expect("rerun plan");
    let forearm = rerun_plan
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "forearm_l")
        .expect("forearm");
    assert_eq!(forearm.action, RigNodeAction::Preserve, "locked stays put");
    assert_eq!(forearm.pivot, point(&correction["pivot"]));
    assert_eq!(forearm.length, Some(24.0));
    assert!(
        rerun_plan
            .omissions
            .iter()
            .any(|omission| omission.id == "forearm_l"
                && omission.reason == RigOmissionReason::Locked)
    );
    let hand = rerun_plan
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "hand_l")
        .expect("hand");
    assert_eq!(hand.action, RigNodeAction::Update);
    assert_eq!(
        hand.rest.translation,
        point(&locked_fixture["expected"]["recomputed"]["hand_l"]["translation"])
    );
    assert_eq!(hand.length, Some(14.0));

    let node_count = store.document().skeleton.nodes.len();
    let revision = store.revision();
    apply(&mut store, &rerun_plan);
    assert_eq!(store.revision(), revision + 1, "one revision for the rerun");
    assert_eq!(
        store.document().skeleton.nodes.len(),
        node_count,
        "no duplicate joint is created"
    );
    assert_eq!(node(store.document(), "forearm_l").rest, corrected_rest);
    assert_eq!(node(store.document(), "forearm_l").length, Some(24.0));
    assert_eq!(
        node(store.document(), "hand_l").rest.translation,
        point(&locked_fixture["expected"]["recomputed"]["hand_l"]["translation"])
    );
    assert_eq!(node(store.document(), "hand_l").length, Some(14.0));
}

#[test]
fn a_selection_applies_only_its_chains_and_reports_the_rest() {
    let data = fixture("symmetric-humanoid.json");
    let mut request = request_for(&data);
    request.selection = Some(vec![NodeId::from("arm_l")]);
    // The slot and IK below lie outside the selection and must stay untouched.
    request.slots = vec![RigSlotBinding {
        slot: avengine_animator_schema::SlotId::from("arm_slot"),
        bone: NodeId::from("leg_l"),
    }];
    let asymmetric = fixture("asymmetric-missing-limb.json");
    let leg_ik: RigConstraint =
        serde_json::from_value(asymmetric["expected"]["constraints"][0].clone())
            .expect("leg IK parses");
    request.constraints.push(leg_ik);
    let document = base_document();
    let plan = plan(&document, &request).expect("selection plan");

    let selected: Vec<&str> = plan
        .nodes
        .iter()
        .filter(|node| node.selected)
        .map(|node| node.id.as_str())
        .collect();
    assert_eq!(
        selected,
        vec!["torso", "chest", "arm_l", "forearm_l", "hand_l"]
    );
    assert!(
        plan.slot_bindings.is_empty(),
        "the unselected slot binding is skipped"
    );
    assert_eq!(
        plan.constraints.len(),
        1,
        "only the selected arm IK remains"
    );
    assert_eq!(plan.constraints[0].id.as_str(), "arm_l_ik");
    assert!(
        plan.omissions
            .iter()
            .any(|omission| omission.kind == RigOmissionKind::Slot
                && omission.id == "arm_slot"
                && omission.reason == RigOmissionReason::Unselected)
    );
    assert!(
        plan.omissions
            .iter()
            .any(|omission| omission.kind == RigOmissionKind::Constraint
                && omission.id == "leg_r_ik"
                && omission.reason == RigOmissionReason::Unselected)
    );

    let mut store = DocumentStore::new(document).expect("store");
    apply(&mut store, &plan);
    for id in ["head", "leg_l", "leg_r"] {
        assert!(
            store
                .document()
                .skeleton
                .nodes
                .iter()
                .all(|node| node.id.as_str() != id),
            "{id} stays outside the selected chain"
        );
    }
    assert_eq!(
        node(store.document(), "arm_l")
            .parent
            .as_ref()
            .map(NodeId::as_str),
        Some("chest")
    );
    let arm_slot = store
        .document()
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .expect("arm slot");
    assert_eq!(
        arm_slot.bone.as_str(),
        "arm",
        "the unselected slot keeps its binding"
    );
    assert!(
        store
            .document()
            .constraints
            .iter()
            .all(|constraint| { constraint.id.as_str() != "leg_r_ik" })
    );
}

#[test]
fn an_explicitly_empty_selection_is_refused_instead_of_widening() {
    let data = fixture("symmetric-humanoid.json");
    let mut request = request_for(&data);
    request.selection = Some(Vec::new());
    let error = plan(&base_document(), &request).expect_err("empty selection refuses");
    assert_eq!(
        error.code,
        avengine_animator_document::ErrorCode::InvalidArgument
    );
    // An omitted selection is still the documented apply-all default.
    let mut request = request_for(&data);
    request.selection = None;
    let plan = plan(&base_document(), &request).expect("omitted selection plans all");
    assert!(plan.nodes.iter().all(|node| node.selected));
}

#[test]
fn stale_revision_and_duplicate_ids_are_refused_atomically() {
    let data = fixture("symmetric-humanoid.json");
    let mut store = DocumentStore::new(base_document()).expect("store");
    let request = request_for(&data);
    let initial = plan(store.document(), &request).expect("plan");
    let before = store.snapshot();
    let error = store
        .apply(
            1,
            Command::Batch {
                commands: initial.commands(),
            },
        )
        .expect_err("stale revision");
    assert_eq!(
        error.code,
        avengine_animator_document::ErrorCode::StaleRevision
    );
    assert_eq!(store.snapshot(), before);

    let revision = store.revision();
    store
        .apply(
            revision,
            Command::Batch {
                commands: initial.commands(),
            },
        )
        .expect("first apply");

    // A rerun may not silently reparent an existing joint.
    let mut moved = request_for(&data);
    for link in &mut moved.links {
        if link.child.as_str() == "torso" {
            link.parent = NodeId::from("body");
        }
    }
    let error = plan(store.document(), &moved).expect_err("reparent refusal");
    assert_eq!(
        error.code,
        avengine_animator_document::ErrorCode::InvalidArgument
    );
    assert!(matches!(error, CommandError { .. }));
}

const ORBIT: &str = "../../editor/demo/orbit.json";

fn orbit_document() -> AnimDocument {
    serde_json::from_value(read(ORBIT)).expect("the Orbit demo document parses")
}

/// The Setup panel draft: one anchor per slot bone at its rest origin, in
/// document order, with no links and no orientation of its own.
fn orbit_anchors(document: &AnimDocument) -> Vec<RigAnchor> {
    let worlds = base_origins(document);
    let mut seen = std::collections::BTreeSet::new();
    document
        .slots
        .iter()
        .filter(|slot| seen.insert(slot.bone.clone()))
        .map(|slot| {
            let origin = worlds[&slot.bone];
            RigAnchor {
                id: slot.bone.clone(),
                x: origin.x,
                y: origin.y,
                rotation_rad: None,
                scale: None,
            }
        })
        .collect()
}

fn orbit_request(document: &AnimDocument) -> RigRequest {
    let anchors = orbit_anchors(document);
    // The confirmed hierarchy the panel's role inference reproduces for Orbit:
    // every anchored joint keeps the parent it already has in the document.
    let links = anchors
        .iter()
        .filter_map(|anchor| {
            let parent = node(document, anchor.id.as_str()).parent.clone()?;
            Some(avengine_animator_document::rig_from_landmarks::RigLink {
                parent,
                child: anchor.id.clone(),
            })
        })
        .collect();
    RigRequest {
        anchors,
        links,
        slots: Vec::new(),
        constraints: Vec::new(),
        locked: Vec::new(),
        selection: None,
    }
}

fn assert_worlds_match(before: &AnimDocument, after: &AnimDocument) {
    let expected = rest_skeleton(before);
    let actual = rest_skeleton(after);
    assert_eq!(expected.len(), actual.len(), "no joint is added or dropped");
    for sample in &expected {
        let now = actual
            .iter()
            .find(|entry| entry.id == sample.id)
            .unwrap_or_else(|| panic!("{} still exists", sample.id.as_str()));
        let (want, got) = (sample.world, now.world);
        for (name, left, right) in [
            ("m11", want.m11, got.m11),
            ("m12", want.m12, got.m12),
            ("m21", want.m21, got.m21),
            ("m22", want.m22, got.m22),
            ("tx", want.tx, got.tx),
            ("ty", want.ty, got.ty),
        ] {
            assert!(
                (left - right).abs() < 1e-9,
                "{} world {name}: {left} != {right} after the auto-rig apply",
                sample.id.as_str()
            );
        }
    }
}

#[test]
fn an_orbit_rerun_keeps_the_authored_rest_pose_and_orientation() {
    let document = orbit_document();
    let request = orbit_request(&document);
    let plan = plan(&document, &request).expect("the Orbit panel draft plans");
    assert!(
        plan.nodes
            .iter()
            .all(|node| node.action == RigNodeAction::Update),
        "a draft over the authored rig creates nothing: {:?}",
        plan.nodes
            .iter()
            .map(|node| (node.id.as_str(), node.action))
            .collect::<Vec<_>>()
    );

    // Every planned rest transform equals the authored one, so an apply cannot
    // re-aim a bone whose artwork the request did not name.
    for planned in &plan.nodes {
        let authored = node(&document, planned.id.as_str()).rest;
        let id = planned.id.as_str();
        assert_eq!(
            planned.rest.rotation_rad, authored.rotation_rad,
            "{id} keeps its authored rest rotation"
        );
        assert_eq!(planned.rest.scale, authored.scale, "{id} keeps its rest scale");
        assert!(
            (planned.rest.translation.x - authored.translation.x).abs() < 1e-9
                && (planned.rest.translation.y - authored.translation.y).abs() < 1e-9,
            "{id} keeps its authored rest translation: {:?} != {:?}",
            planned.rest.translation,
            authored.translation
        );
    }

    // The reported screen-right forearm: a 92 degree authored rest rotation and
    // a 54 unit link that the panel anchor names only by its origin.
    let forearm_r = plan
        .nodes
        .iter()
        .find(|planned| planned.id.as_str() == "forearm.R")
        .expect("forearm.R is planned");
    assert!(
        (forearm_r.rest.rotation_rad - 1.605_702_911_834_783).abs() < 1e-12,
        "forearm.R keeps its {:.4} rad rest rotation, not a zeroed one",
        forearm_r.rest.rotation_rad
    );
    assert!(
        (forearm_r.rest.translation.y + 54.0).abs() < 1e-9
            && forearm_r.rest.translation.x.abs() < 1e-9,
        "forearm.R keeps its authored (0, -54) local link: {:?}",
        forearm_r.rest.translation
    );

    let mut store = DocumentStore::new(document.clone()).expect("store");
    apply(&mut store, &plan);
    assert_worlds_match(&document, store.document());
}

#[test]
fn an_orbit_selection_leaves_the_other_limbs_unselected() {
    let document = orbit_document();
    let mut request = orbit_request(&document);
    request.selection = Some(vec![NodeId::from("upper_arm.L")]);
    let plan = plan(&document, &request).expect("a narrowed Orbit draft plans");
    let selected: Vec<&str> = plan
        .nodes
        .iter()
        .filter(|planned| planned.selected)
        .map(|planned| planned.id.as_str())
        .collect();
    assert_eq!(
        selected,
        vec!["pelvis", "chest", "upper_arm.L", "forearm.L"],
        "the selected chain and the ancestors it needs"
    );
    for id in ["upper_arm.R", "forearm.R", "thigh.R", "shin.R", "head"] {
        assert!(
            !plan
                .nodes
                .iter()
                .find(|planned| planned.id.as_str() == id)
                .is_some_and(|planned| planned.selected),
            "{id} stays outside the selected chain"
        );
    }
    let mut store = DocumentStore::new(document.clone()).expect("store");
    apply(&mut store, &plan);
    assert_worlds_match(&document, store.document());
}

#[test]
fn an_explicit_anchor_orientation_overrides_the_authored_one() {
    let document = orbit_document();
    let mut request = orbit_request(&document);
    let anchor = request
        .anchors
        .iter_mut()
        .find(|anchor| anchor.id.as_str() == "forearm.R")
        .expect("forearm.R is anchored");
    anchor.rotation_rad = Some(-0.25);
    anchor.scale = Some(Vec2::new(2.0, 3.0));
    let point = Vec2::new(anchor.x, anchor.y);
    let plan = plan(&document, &request).expect("an oriented draft plans");
    let forearm_r = plan
        .nodes
        .iter()
        .find(|planned| planned.id.as_str() == "forearm.R")
        .expect("forearm.R is planned");
    assert_eq!(forearm_r.rest.rotation_rad, -0.25);
    assert_eq!(forearm_r.rest.scale, Vec2::new(2.0, 3.0));

    let mut store = DocumentStore::new(document).expect("store");
    apply(&mut store, &plan);
    let world = rest_skeleton(store.document())
        .into_iter()
        .find(|sample| sample.id.as_str() == "forearm.R")
        .expect("forearm.R samples")
        .world;
    assert!(
        (world.tx - point.x).abs() < 1e-9 && (world.ty - point.y).abs() < 1e-9,
        "an explicit orientation still pivots on its anchor: ({}, {}) != ({}, {})",
        world.tx,
        world.ty,
        point.x,
        point.y
    );
}
