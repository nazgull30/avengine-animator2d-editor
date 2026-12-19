//! Host tests for the WASM auto-rig JSON methods over the landmark fixtures.
//!
//! Each case loads the real base document, asks the public JSON envelope to
//! preview or apply, and checks the resulting revision and plan. The read-only
//! preview, inferred links, atomic apply, stale-revision refusal and locked
//! rerun are covered.

use std::fs;

use avengine_animator_wasm::AnimatorWasm;
use serde_json::{Value, json};

const BASE: &str = "../../crates/schema/tests/fixtures/rig_v2.json";
const FIXTURES: &str = "../../mcp/tests/fixtures/rig-from-landmarks";

fn read(path: &str) -> Value {
    let root = env!("CARGO_MANIFEST_DIR");
    let text = fs::read_to_string(format!("{root}/{path}")).expect("fixture reads");
    serde_json::from_str(&text).expect("fixture parses")
}

fn parse(text: &str) -> Value {
    serde_json::from_str(text).expect("adapter returned valid JSON")
}

fn loaded() -> AnimatorWasm {
    let mut animator = AnimatorWasm::new();
    let loaded = parse(&animator.load_json(&read(BASE).to_string()));
    assert_eq!(loaded["ok"], true, "base document loads: {loaded}");
    animator
}

fn request(data: &Value) -> Value {
    json!({
        "anchors": data["anchors"],
        "links": data["links"],
        "slots": data["expected"]["slots"],
        "constraints": data["expected"]["constraints"],
    })
}

#[test]
fn preview_is_read_only_and_returns_the_parent_first_plan() {
    let data = read(&format!("{FIXTURES}/symmetric-humanoid.json"));
    let animator = loaded();
    let before = parse(&animator.snapshot_json());
    let report = parse(&animator.rig_from_landmarks_preview_json(&request(&data).to_string()));

    assert_eq!(report["ok"], true, "preview succeeds: {report}");
    assert_eq!(report["revision"], 0);
    let nodes = report["plan"]["nodes"].as_array().expect("nodes");
    assert_eq!(nodes.len(), 15);
    assert_eq!(nodes[0]["id"], "torso");
    assert_eq!(nodes[0]["parent"], "root");
    assert_eq!(nodes[0]["action"], "create");
    assert_eq!(report["plan"]["slot_bindings"].as_array().unwrap().len(), 2);
    assert_eq!(report["plan"]["constraints"].as_array().unwrap().len(), 1);
    assert_eq!(report["plan"]["omissions"].as_array().unwrap().len(), 0);
    assert_eq!(
        parse(&animator.snapshot_json()),
        before,
        "preview never writes"
    );
}

#[test]
fn missing_links_are_inferred_from_landmark_roles() {
    let data = read(&format!("{FIXTURES}/symmetric-humanoid.json"));
    let animator = loaded();
    let report = parse(
        &animator
            .rig_from_landmarks_preview_json(&json!({ "anchors": data["anchors"] }).to_string()),
    );
    assert_eq!(report["ok"], true, "inferred preview succeeds: {report}");
    let nodes = report["plan"]["nodes"].as_array().expect("nodes");
    let parent_of = |id: &str| {
        nodes
            .iter()
            .find(|node| node["id"] == id)
            .and_then(|node| node["parent"].as_str().map(str::to_owned))
            .unwrap_or_else(|| panic!("node {id} planned"))
    };
    assert_eq!(parent_of("torso"), "root");
    assert_eq!(parent_of("chest"), "torso");
    assert_eq!(parent_of("arm_l"), "chest");
    assert_eq!(parent_of("forearm_l"), "arm_l");
    assert_eq!(parent_of("hand_l"), "forearm_l");
    assert_eq!(parent_of("leg_l"), "torso");
    assert_eq!(parent_of("shin_l"), "leg_l");
    assert_eq!(parent_of("foot_l"), "shin_l");
    assert!(nodes.iter().all(|node| node["inferred_parent"] == true));
}

#[test]
fn apply_is_one_revision_and_a_rerun_never_duplicates_joints() {
    let data = read(&format!("{FIXTURES}/symmetric-humanoid.json"));
    let mut animator = loaded();
    let mut wire = request(&data);
    wire["base_revision"] = json!(0);
    let applied = parse(&animator.rig_from_landmarks_apply_json(&wire.to_string()));
    assert_eq!(applied["ok"], true, "apply succeeds: {applied}");
    assert_eq!(applied["revision"], 1);
    let document = parse(&animator.snapshot_json());
    let nodes = document["document"]["skeleton"]["nodes"]
        .as_array()
        .expect("nodes")
        .len();
    assert_eq!(nodes, 5 + 15);

    // A fresh apply at the new revision is a rerun: it updates in place.
    wire["base_revision"] = json!(1);
    let rerun = parse(&animator.rig_from_landmarks_apply_json(&wire.to_string()));
    assert_eq!(rerun["ok"], true, "rerun succeeds: {rerun}");
    assert_eq!(rerun["revision"], 2);
    let after = parse(&animator.snapshot_json());
    assert_eq!(
        after["document"]["skeleton"]["nodes"]
            .as_array()
            .unwrap()
            .len(),
        nodes,
        "no duplicate joint"
    );
    assert!(
        rerun["plan"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|node| node["action"] == "update"),
        "every existing unlocked joint updates"
    );
}

#[test]
fn an_explicitly_empty_selection_is_refused() {
    let data = read(&format!("{FIXTURES}/symmetric-humanoid.json"));
    let mut animator = loaded();
    let mut wire = request(&data);
    wire["selection"] = json!([]);
    let report = parse(&animator.rig_from_landmarks_preview_json(&wire.to_string()));
    assert_eq!(report["ok"], false);
    assert_eq!(report["error"]["code"], "invalid_argument");
    assert_eq!(parse(&animator.snapshot_json())["revision"], 0);
}

#[test]
fn apply_refuses_a_stale_revision_without_writing() {
    let data = read(&format!("{FIXTURES}/symmetric-humanoid.json"));
    let mut animator = loaded();
    let mut wire = request(&data);
    wire["base_revision"] = json!(7);
    let before = parse(&animator.snapshot_json());
    let report = parse(&animator.rig_from_landmarks_apply_json(&wire.to_string()));
    assert_eq!(report["ok"], false);
    assert_eq!(report["error"]["code"], "stale_revision");
    assert_eq!(parse(&animator.snapshot_json()), before);
}

#[test]
fn selection_applies_only_the_chosen_chain() {
    let data = read(&format!("{FIXTURES}/symmetric-humanoid.json"));
    let mut animator = loaded();
    let mut wire = request(&data);
    wire["base_revision"] = json!(0);
    wire["selection"] = json!(["arm_l"]);
    let report = parse(&animator.rig_from_landmarks_apply_json(&wire.to_string()));
    assert_eq!(report["ok"], true, "selected apply succeeds: {report}");
    let document = parse(&animator.snapshot_json());
    let ids: Vec<&str> = document["document"]["skeleton"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["id"].as_str().unwrap())
        .collect();
    for id in ["arm_l", "forearm_l", "hand_l"] {
        assert!(ids.contains(&id), "{id} is created");
    }
    for id in ["head", "leg_l", "leg_r"] {
        assert!(!ids.contains(&id), "{id} stays outside the selection");
    }
}

#[test]
fn a_locked_joint_survives_the_rerun() {
    let data = read(&format!("{FIXTURES}/symmetric-humanoid.json"));
    let mut animator = loaded();
    let mut wire = request(&data);
    wire["base_revision"] = json!(0);
    assert_eq!(
        parse(&animator.rig_from_landmarks_apply_json(&wire.to_string()))["ok"],
        true
    );
    let correction = read(&format!("{FIXTURES}/locked-rerun.json"))["corrections"][0].clone();
    // Apply the correction through the ordinary command envelope.
    let mut pose = json!({
        "base_revision": 1,
        "command": {
            "type": "set_node_pose",
            "node": "forearm_l",
            "local": correction["rest"],
            "rest": correction["rest"],
            "length": correction["length"],
        },
    });
    let corrected = parse(&animator.apply_command_json(&pose.to_string()));
    assert_eq!(corrected["ok"], true, "correction applies: {corrected}");
    pose["base_revision"] = json!(2);
    pose["command"] = json!({ "type": "set_locked_bones", "nodes": ["forearm_l"] });
    assert_eq!(
        parse(&animator.apply_command_json(&pose.to_string()))["ok"],
        true
    );

    let rerun_wire = read(&format!("{FIXTURES}/locked-rerun.json"));
    let mut wire = request(&data);
    if let Some(edits) = rerun_wire["rerun_anchor_edits"].as_object() {
        for anchor in wire["anchors"].as_array_mut().expect("anchors") {
            if let Some(edit) = edits.get(anchor["id"].as_str().expect("id")) {
                anchor["x"] = edit["x"].clone();
                anchor["y"] = edit["y"].clone();
            }
        }
    }
    wire["base_revision"] = json!(3);
    let report = parse(&animator.rig_from_landmarks_apply_json(&wire.to_string()));
    assert_eq!(report["ok"], true, "rerun succeeds: {report}");
    let plan = report["plan"]["nodes"].as_array().unwrap();
    assert!(plan.iter().any(|node| node["id"] == "forearm_l"
        && node["action"] == "preserve"
        && node["length"] == 24.0));
    assert!(
        report["plan"]["omissions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|omission| omission["id"] == "forearm_l" && omission["reason"] == "locked")
    );
    let document = parse(&animator.snapshot_json());
    let forearm = document["document"]["skeleton"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == "forearm_l")
        .expect("forearm");
    assert_eq!(forearm["length"], 24.0);
    assert_eq!(
        forearm["rest"],
        json!({
            "translation": { "x": 26.0, "y": 0.0 },
            "rotation_rad": 0.0,
            "scale": { "x": 1.0, "y": 1.0 }
        })
    );
    let hand = document["document"]["skeleton"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == "hand_l")
        .expect("hand");
    assert_eq!(hand["rest"]["translation"], json!({ "x": 14.0, "y": 0.0 }));
    assert_eq!(hand["length"], 14.0);
}
