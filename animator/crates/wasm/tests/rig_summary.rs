//! Host tests for the bounded read-only rig summary over the WASM JSON adapter.

use avengine_animator_wasm::AnimatorWasm;
use serde_json::{Value, json};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn parse(text: &str) -> Value {
    serde_json::from_str(text).expect("adapter returned valid JSON")
}

fn loaded() -> AnimatorWasm {
    let mut animator = AnimatorWasm::new();
    let loaded = parse(&animator.load_json(ORBIT_JSON));
    assert_eq!(loaded["ok"], true);
    animator
}

fn node(id: &str) -> Value {
    json!({ "kind": "node", "node": id })
}

#[test]
fn rig_summary_reports_roles_pairs_chains_and_unknown_deterministically() {
    let mut animator = loaded();
    let orbit: Value = serde_json::from_str(ORBIT_JSON).expect("orbit fixture");
    let mut custom = orbit.clone();
    // Unnamed branching nodes: names must not affect chain structure or order.
    for node_value in custom["skeleton"]["nodes"].as_array_mut().expect("nodes") {
        node_value["name"] = json!("");
    }
    // Keep only a partial set of annotated nodes, with one target carrying two
    // roles and one tag-only annotation that does not classify its node.
    custom["annotations"] = json!([
        { "target": node("chest"), "roles": ["socket", "root_motion"], "tags": ["upper_body"] },
        { "target": node("upper_arm.L"), "roles": ["socket"] },
        { "target": node("head"), "tags": ["decorative"] },
        { "target": { "kind": "clip", "clip": "wave" }, "roles": ["loop"] }
    ]);
    custom["symmetric_pairs"] = json!([
        { "left": node("upper_arm.L"), "right": node("upper_arm.R") },
        { "left": node("forearm.L"), "right": node("forearm.R") }
    ]);
    let reloaded = parse(&animator.load_json(&custom.to_string()));
    assert_eq!(reloaded["ok"], true);

    let summary = parse(&animator.rig_summary_json("{}"));
    assert_eq!(summary["ok"], true);
    assert_eq!(summary["revision"], 0);
    assert_eq!(summary["total_roles"], 4);
    assert_eq!(summary["truncated"], false);
    // Roles are sorted by role label, then target ObjectRef; a target with two
    // roles appears under both instead of one being chosen silently.
    assert_eq!(
        summary["roles"],
        json!([
            { "role": "loop", "target": { "kind": "clip", "clip": "wave" } },
            { "role": "root_motion", "target": node("chest") },
            { "role": "socket", "target": node("chest") },
            { "role": "socket", "target": node("upper_arm.L") }
        ])
    );
    assert_eq!(
        summary["symmetric_pairs"],
        json!([
            { "left": node("upper_arm.L"), "right": node("upper_arm.R") },
            { "left": node("forearm.L"), "right": node("forearm.R") }
        ])
    );
    assert_eq!(summary["total_symmetric_pairs"], 2);
    // Depth-first sibling order follows the skeleton array, not node names.
    assert_eq!(
        summary["chains"],
        json!([
            ["root", "pelvis", "chest", "head"],
            ["root", "pelvis", "chest", "upper_arm.L", "forearm.L"],
            ["root", "pelvis", "chest", "upper_arm.R", "forearm.R"],
            ["root", "pelvis", "thigh.L", "shin.L"],
            ["root", "pelvis", "thigh.R", "shin.R"]
        ])
    );
    assert_eq!(summary["total_chains"], 5);
    // Only nodes carrying at least one role are classified; tag-only and
    // unannotated nodes stay in skeleton array order under unknown.
    let unknown = summary["unknown"].as_array().expect("unknown");
    assert_eq!(summary["total_unknown"], 10);
    assert_eq!(unknown.len(), 10);
    assert_eq!(
        unknown,
        &vec![
            node("root"),
            node("pelvis"),
            node("head"),
            node("forearm.L"),
            node("upper_arm.R"),
            node("forearm.R"),
            node("thigh.L"),
            node("shin.L"),
            node("thigh.R"),
            node("shin.R"),
        ]
    );

    // Reads never change the revision or snapshot.
    let before = animator.snapshot_json();
    let again = parse(&animator.rig_summary_json("{}"));
    assert_eq!(again, summary);
    assert_eq!(animator.snapshot_json(), before);
    assert_eq!(animator.revision(), 0.0);
}

#[test]
fn rig_summary_bounds_each_list_and_reports_complete_totals() {
    let mut animator = loaded();
    let orbit: Value = serde_json::from_str(ORBIT_JSON).expect("orbit fixture");
    let mut custom = orbit;
    custom["annotations"] = json!([
        { "target": node("root"), "roles": ["a", "b"] },
        { "target": node("pelvis"), "roles": ["a"] },
        { "target": node("chest"), "roles": ["c"] }
    ]);
    custom["symmetric_pairs"] = json!([
        { "left": node("pelvis"), "right": node("chest") },
        { "left": node("head"), "right": node("root") }
    ]);
    assert_eq!(parse(&animator.load_json(&custom.to_string()))["ok"], true);

    let bounded = parse(&animator.rig_summary_json(r#"{"limit":2}"#));
    assert_eq!(bounded["roles"].as_array().expect("roles").len(), 2);
    assert_eq!(bounded["total_roles"], 4);
    assert_eq!(
        bounded["symmetric_pairs"].as_array().expect("pairs").len(),
        2
    );
    assert_eq!(bounded["total_symmetric_pairs"], 2);
    assert_eq!(bounded["chains"].as_array().expect("chains").len(), 2);
    assert_eq!(bounded["total_chains"], 5);
    assert_eq!(bounded["unknown"].as_array().expect("unknown").len(), 2);
    assert_eq!(bounded["total_unknown"], 9);
    assert_eq!(bounded["truncated"], true);

    // A limit that still cuts an unannotated partial rig keeps the shared flag.
    let exact = parse(&animator.rig_summary_json(r#"{"limit":256}"#));
    assert_eq!(exact["truncated"], false);
    assert_eq!(exact["roles"].as_array().expect("roles").len(), 4);
    assert_eq!(exact["unknown"].as_array().expect("unknown").len(), 9);
}

#[test]
fn rig_summary_rejects_closed_request_errors_without_writing() {
    let animator = loaded();
    let before = animator.snapshot_json();
    for (request, code) in [
        (r#"{"limit":0}"#, "invalid_argument"),
        (r#"{"limit":257}"#, "invalid_argument"),
        (r#"{"extra":true}"#, "parse_error"),
        (r#"{"limit":"two"}"#, "parse_error"),
    ] {
        let rejected = parse(&animator.rig_summary_json(request));
        assert_eq!(rejected["ok"], false, "{request}");
        assert_eq!(rejected["revision"], 0, "{request}");
        assert_eq!(rejected["error"]["code"], code, "{request}");
    }
    assert_eq!(animator.snapshot_json(), before);
}

#[test]
fn rig_summary_default_limit_is_bounded_at_sixty_four() {
    let mut animator = loaded();
    let orbit: Value = serde_json::from_str(ORBIT_JSON).expect("orbit fixture");
    let mut custom = orbit;
    let roles: Vec<Value> = (0..80)
        .map(|index| json!({ "role": format!("role_{index:02}"), "target": node("root") }))
        .collect();
    // One annotation per target cannot repeat root; use distinct targets from
    // the fixture's 12 nodes and split roles across them.
    let _ = roles;
    let mut annotations = Vec::new();
    for (index, node_value) in custom["skeleton"]["nodes"]
        .as_array()
        .expect("nodes")
        .iter()
        .enumerate()
    {
        let id = node_value["id"].as_str().expect("id");
        let roles: Vec<Value> = (0..8)
            .map(|slot| json!(format!("role_{:02}_{}", index, slot)))
            .collect();
        annotations.push(json!({ "target": node(id), "roles": roles }));
    }
    custom["annotations"] = Value::Array(annotations);
    assert_eq!(parse(&animator.load_json(&custom.to_string()))["ok"], true);
    let summary = parse(&animator.rig_summary_json("{}"));
    assert_eq!(summary["total_roles"], 96);
    assert_eq!(summary["roles"].as_array().expect("roles").len(), 64);
    assert_eq!(summary["truncated"], true);
}
