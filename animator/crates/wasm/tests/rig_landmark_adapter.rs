//! Host tests for the assembled-project adapter over the read-only landmark
//! proposal engine and its WASM JSON method.
//!
//! Every case loads one real, editable document, mutates only that copy and
//! asks the adapter through the public JSON envelope, so the assertions cover
//! the same path the editor and a headless consumer take.

use avengine_animator_wasm::AnimatorWasm;
use serde_json::{json, Value};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
/// The assembled layered fixture: ten named layers above a single root bone, so
/// a fresh import has no rig to propose onto yet.
const ASSEMBLY_JSON: &str = include_str!("../../../mcp/tests/fixtures/assembly/animator.json");

fn parse(text: &str) -> Value {
    serde_json::from_str(text).expect("adapter returned valid JSON")
}

fn orbit() -> Value {
    serde_json::from_str(ORBIT_JSON).expect("orbit fixture parses")
}

fn loaded(document: &Value) -> AnimatorWasm {
    let mut animator = AnimatorWasm::new();
    let loaded = parse(&animator.load_json(&document.to_string()));
    assert_eq!(loaded["ok"], true, "fixture loads: {loaded}");
    animator
}

fn propose(animator: &AnimatorWasm, request: Value) -> Value {
    parse(&animator.rig_landmark_proposals_json(&request.to_string()))
}

fn slot(id: &str) -> Value {
    json!({ "kind": "slot", "slot": id })
}

#[test]
fn orbit_slot_names_decide_every_layer_without_geometry() {
    let animator = loaded(&orbit());
    let report = propose(&animator, json!({}));

    assert_eq!(report["ok"], true);
    assert_eq!(report["revision"], 0);
    assert_eq!(report["total_proposals"], 11);
    assert_eq!(report["total_ambiguous"], 0);
    assert_eq!(report["total_missing"], 0);
    assert_eq!(report["total_rejected_hints"], 0);
    assert_eq!(report["truncated"], false);
    for proposal in report["proposals"].as_array().expect("proposals") {
        assert_eq!(proposal["layer"], proposal["slot"]);
        assert_eq!(proposal["basis"], "name");
        assert_eq!(proposal["confidence"], 0.9);
        assert!(proposal["landmark"].is_string());
    }
    // The slot name is also role evidence: `Thigh.L` is the left thigh.
    let thigh = report["proposals"]
        .as_array()
        .expect("proposals")
        .iter()
        .find(|proposal| proposal["layer"] == "slot.thigh.L")
        .expect("thigh proposal");
    assert_eq!(thigh["role"]["role"], "thigh");
    assert_eq!(thigh["role"]["side"], "left");
    assert_eq!(thigh["role"]["basis"], "name");
}

#[test]
fn geometry_stays_disabled_until_the_caller_opts_in() {
    let mut document = orbit();
    for (index, slot_value) in document["slots"]
        .as_array_mut()
        .expect("slots")
        .iter_mut()
        .enumerate()
    {
        slot_value["name"] = json!(format!("layer_{index:02}"));
    }
    let animator = loaded(&document);

    let defaulted = propose(&animator, json!({}));
    assert_eq!(defaulted["total_proposals"], 11);
    assert_eq!(defaulted["total_missing"], 11);
    for missing in defaulted["missing"].as_array().expect("missing") {
        assert_eq!(missing["reason"], "geometry-disabled");
    }

    let placed = propose(&animator, json!({ "max_distance": 400.0 }));
    assert_eq!(placed["total_missing"], 0);
    let proposals = placed["proposals"].as_array().expect("proposals");
    assert_eq!(proposals.len(), 11);
    for proposal in proposals {
        let decided = proposal["basis"] == "geometry"
            && proposal["confidence"] == 0.6
            && proposal["landmark"].is_string();
        let tied = proposal["basis"].is_null()
            && !proposal["candidates"]
                .as_array()
                .expect("candidates")
                .is_empty();
        assert!(decided || tied, "geometry either decides or reports a tie");
    }

    let refused =
        parse(&animator.rig_landmark_proposals_json(&json!({ "max_distance": -1.0 }).to_string()));
    assert_eq!(refused["ok"], false);
    assert_eq!(refused["error"]["code"], "invalid_argument");
    assert_eq!(refused["revision"], 0);
}

#[test]
fn equal_landmark_names_are_reported_as_ambiguous_with_stable_ids() {
    let mut document = orbit();
    document["skeleton"]["nodes"]
        .as_array_mut()
        .expect("nodes")
        .push(json!({
            "id": "wing.L",
            "name": "Wing",
            "parent": "chest",
            "local": { "translation": { "x": -40.0, "y": 70.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } },
            "rest": { "translation": { "x": -40.0, "y": 70.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } }
        }));
    document["skeleton"]["nodes"]
        .as_array_mut()
        .expect("nodes")
        .push(json!({
            "id": "wing.R",
            "name": "Wing",
            "parent": "chest",
            "local": { "translation": { "x": 40.0, "y": 70.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } },
            "rest": { "translation": { "x": 40.0, "y": 70.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } }
        }));
    document["slots"][0]["name"] = json!("Wing");
    let animator = loaded(&document);

    let report = propose(&animator, json!({}));
    assert_eq!(report["total_ambiguous"], 1);
    let ambiguous = &report["ambiguous"][0];
    assert_eq!(ambiguous["layer"], "slot.thigh.L");
    assert_eq!(ambiguous["slot"], "slot.thigh.L");
    assert_eq!(ambiguous["candidates"], json!(["wing.L", "wing.R"]));
    let proposal = &report["proposals"][0];
    assert_eq!(proposal["landmark"], Value::Null);
    assert_eq!(proposal["basis"], Value::Null);
    assert_eq!(proposal["confidence"], 0.0);
    assert_eq!(proposal["candidates"], json!(["wing.L", "wing.R"]));
}

#[test]
fn request_hints_decide_manually_and_annotations_persist_them() {
    let animator = loaded(&orbit());
    let hinted = propose(
        &animator,
        json!({ "hints": [{ "layer": "slot.head", "landmark": "pelvis" }] }),
    );
    let proposal = hinted["proposals"]
        .as_array()
        .expect("proposals")
        .iter()
        .find(|proposal| proposal["layer"] == "slot.head")
        .expect("head proposal");
    assert_eq!(proposal["landmark"], "pelvis");
    assert_eq!(proposal["basis"], "manual");
    assert_eq!(proposal["confidence"], 1.0);
    assert_eq!(proposal["hint_source"], "request");

    // The same assignment survives as an ordinary slot annotation, which the
    // undoable annotation command writes.
    let mut document = orbit();
    document["annotations"] = json!([
        { "target": slot("slot.head"), "roles": ["landmark:pelvis"] }
    ]);
    let annotated = loaded(&document);
    let report = propose(&annotated, json!({}));
    let proposal = report["proposals"]
        .as_array()
        .expect("proposals")
        .iter()
        .find(|proposal| proposal["layer"] == "slot.head")
        .expect("head proposal");
    assert_eq!(proposal["landmark"], "pelvis");
    assert_eq!(proposal["basis"], "manual");
    assert_eq!(proposal["hint_source"], "annotation");

    // An explicit request hint wins over the persisted annotation.
    let overridden = propose(
        &annotated,
        json!({ "hints": [{ "layer": "slot.head", "landmark": "head" }] }),
    );
    let proposal = overridden["proposals"]
        .as_array()
        .expect("proposals")
        .iter()
        .find(|proposal| proposal["layer"] == "slot.head")
        .expect("head proposal");
    assert_eq!(proposal["landmark"], "head");
    assert_eq!(proposal["hint_source"], "request");
}

#[test]
fn locked_layers_and_bones_refuse_manual_assignments() {
    let mut document = orbit();
    document["locked_attachments"] = json!(["orbit.head"]);
    document["locked_bones"] = json!(["pelvis"]);
    let animator = loaded(&document);

    let report = propose(
        &animator,
        json!({ "hints": [
            { "layer": "slot.head", "landmark": "head" },
            { "layer": "slot.chest", "landmark": "pelvis" },
            { "layer": "slot.head", "landmark": "chest" }
        ] }),
    );
    assert_eq!(
        report["rejected_hints"],
        json!([
            { "layer": "slot.head", "landmark": "head", "reason": "locked" },
            { "layer": "slot.chest", "landmark": "pelvis", "reason": "locked" },
            { "layer": "slot.head", "landmark": "chest", "reason": "duplicate-layer" }
        ])
    );
    let proposal = report["proposals"]
        .as_array()
        .expect("proposals")
        .iter()
        .find(|proposal| proposal["layer"] == "slot.head")
        .expect("head proposal");
    assert_eq!(proposal["basis"], "name");
    assert_eq!(proposal["layer_locked"], true);
}

#[test]
fn unknown_hint_ids_are_refused_instead_of_guessed() {
    let animator = loaded(&orbit());
    let report = propose(
        &animator,
        json!({ "hints": [
            { "layer": "slot.missing", "landmark": "head" },
            { "layer": "slot.head", "landmark": "ghost" }
        ] }),
    );
    assert_eq!(
        report["rejected_hints"],
        json!([
            { "layer": "slot.missing", "landmark": "head", "reason": "unknown-layer" },
            { "layer": "slot.head", "landmark": "ghost", "reason": "unknown-landmark" }
        ])
    );
}

#[test]
fn slots_without_a_placement_are_missing_rather_than_fitted() {
    let mut document = orbit();
    let mut extra = document["slots"][0].clone();
    extra["id"] = json!("slot.extra");
    extra["name"] = json!("layer_extra");
    extra["default_attachment"] = Value::Null;
    document["slots"].as_array_mut().expect("slots").push(extra);
    let animator = loaded(&document);

    let report = propose(&animator, json!({ "max_distance": 400.0 }));
    let missing = report["missing"]
        .as_array()
        .expect("missing")
        .iter()
        .find(|missing| missing["layer"] == "slot.extra")
        .expect("extra slot is missing");
    assert_eq!(missing["reason"], "no-placement");
    assert_eq!(missing["slot"], "slot.extra");
    assert_eq!(missing["layer_locked"], false);
}

#[test]
fn proposals_are_read_only_and_bound_by_limit() {
    let animator = loaded(&orbit());
    let before = parse(&animator.snapshot_json());
    let first = propose(&animator, json!({ "limit": 2 }));
    let second = propose(&animator, json!({ "limit": 2 }));
    assert_eq!(first, second);
    assert_eq!(first["total_proposals"], 11);
    assert_eq!(first["proposals"].as_array().expect("proposals").len(), 2);
    assert_eq!(first["truncated"], true);
    assert_eq!(first["revision"], 0);
    let after = parse(&animator.snapshot_json());
    assert_eq!(before, after);

    let bad = parse(&animator.rig_landmark_proposals_json(&json!({ "limit": 0 }).to_string()));
    assert_eq!(bad["ok"], false);
    assert_eq!(bad["error"]["code"], "invalid_argument");

    let unparsed = parse(&animator.rig_landmark_proposals_json("{"));
    assert_eq!(unparsed["ok"], false);
    assert_eq!(unparsed["error"]["code"], "parse_error");
}

#[test]
fn a_freshly_assembled_project_reports_missing_layers_instead_of_inventing_a_rig() {
    let document: Value = serde_json::from_str(ASSEMBLY_JSON).expect("assembly fixture parses");
    let animator = loaded(&document);
    let report = propose(&animator, json!({ "max_distance": 400.0 }));
    assert_eq!(
        report["total_proposals"],
        document["slots"].as_array().expect("slots").len()
    );
    assert_eq!(report["total_missing"], report["total_proposals"]);
    assert_eq!(report["total_rejected_hints"], 0);
    let mut layers: Vec<&str> = report["missing"]
        .as_array()
        .expect("missing")
        .iter()
        .map(|missing| missing["layer"].as_str().expect("layer id"))
        .collect();
    layers.sort_unstable();
    assert_eq!(
        layers,
        ["arm.L", "arm.R", "back", "front", "head", "leg.L", "leg.R", "middle", "odd", "torso"]
    );
    for missing in report["missing"].as_array().expect("missing") {
        assert_eq!(missing["reason"], "no-placement");
        assert_eq!(missing["layer"], missing["slot"]);
    }
}
