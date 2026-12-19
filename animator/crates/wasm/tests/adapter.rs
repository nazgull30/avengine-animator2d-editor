//! Host-side tests for the WASM/JS JSON adapter. They exercise the exact
//! envelopes the generated browser module returns.

use avengine_animator_schema::AnimDocument;
use avengine_animator_wasm::AnimatorWasm;
use serde_json::Value;

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const RIG_JSON: &str = include_str!("../../../crates/schema/tests/fixtures/rig_v1.json");
const RIG_RON: &str = include_str!("../../../crates/schema/tests/fixtures/rig_v1.ron");

/// One-slot mesh fixture used by the triangle diagnostics adapter test.
const MESH_TRIANGLE_RON: &str = r#"(
    schema_version: 2,
    name: "mesh_triangle_adapter",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [(
        id: "root",
        name: "Root",
        parent: None,
        rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        length: None,
    )]),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("skin"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "skin",
                name: "Skin",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (
                    kind: "mesh",
                    asset: "hero",
                    region: None,
                    vertices: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                    ],
                    uvs: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                    ],
                    triangles: [[0, 1, 2], [1, 3, 2]],
                    bone_influences: [],
                ),
            )],
        )],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    clips: [(
        id: "probe",
        name: "Probe",
        duration_s: 1.0,
        looping: false,
        mesh_deform_tracks: [(
            attachment: "skin",
            geometry: (
                vertices: [
                    (x: 0.0, y: 0.0),
                    (x: 1.0, y: 0.0),
                    (x: 0.0, y: 1.0),
                    (x: 1.0, y: 1.0),
                ],
                triangles: [(0, 1, 2), (1, 3, 2)],
            ),
            keys: [
                (time_s: 0.0, offsets: []),
                (time_s: 1.0, offsets: [(vertex: 2, offset: (x: 0.0, y: -2.0))]),
            ],
        )],
        ),
        (
            id: "flatten",
            name: "Flatten",
            duration_s: 1.0,
            looping: false,
            transform_tracks: [(
                node: "root",
                scale: [
                    (time_s: 0.0, value: (x: 1.0, y: 1.0)),
                    (time_s: 1.0, value: (x: 1.0, y: 0.0)),
                ],
            )],
        ),
    ],
)"#;

fn parse(input: &str) -> Value {
    serde_json::from_str(input).expect("adapter returns valid JSON")
}

fn node_mut<'a>(doc: &'a mut Value, id: &str) -> &'a mut Value {
    doc["skeleton"]["nodes"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|node| node["id"] == id)
        .expect("node exists")
}

fn retarget_target_json() -> String {
    let mut doc: Value = serde_json::from_str(RIG_JSON).unwrap();
    for constraint in doc["constraints"].as_array_mut().unwrap() {
        constraint["enabled"] = Value::Bool(false);
    }
    for (id, translation, rotation, scale) in [
        ("body", (0.25, 3.0), 0.0, (2.0, 2.0)),
        ("arm", (1.5, 0.5), 0.5, (2.0, 4.0)),
    ] {
        let node = node_mut(&mut doc, id);
        node["rest"]["translation"] = serde_json::json!({"x": translation.0, "y": translation.1});
        node["rest"]["rotation_rad"] = serde_json::json!(rotation);
        node["rest"]["scale"] = serde_json::json!({"x": scale.0, "y": scale.1});
        let rest = node["rest"].clone();
        node["local"] = rest;
    }
    doc.to_string()
}

fn retarget_source_json(fractional: bool, disable_constraints: bool) -> String {
    let mut doc: Value = serde_json::from_str(RIG_JSON).unwrap();
    if disable_constraints {
        for constraint in doc["constraints"].as_array_mut().unwrap() {
            constraint["enabled"] = Value::Bool(false);
        }
    }
    if fractional {
        let clip = &mut doc["clips"][0];
        let arm = clip["transform_tracks"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|track| track["node"] == "arm")
            .unwrap();
        arm["rotation"][0]["time_s"] = serde_json::json!(0.137);
        arm["rotation"][1]["time_s"] = serde_json::json!(0.413);
        arm["rotation"][2]["time_s"] = serde_json::json!(0.871);
        clip["events"][0]["time_s"] = serde_json::json!(0.137);
        clip["events"][1]["time_s"] = serde_json::json!(0.913);
    }
    doc.to_string()
}

fn retarget_request(source: &str, format: &str, target_clip: &str) -> Value {
    serde_json::json!({
        "source": source,
        "source_format": format,
        "source_clip": "idle",
        "target_clip": target_clip,
        "node_map": {
            "root": "root",
            "body": "body",
            "arm": "arm",
            "ik_target": "ik_target"
        },
        "translation_scale": {"x": 2.0, "y": 0.5},
        "slot_map": {"arm_slot": "arm_slot"},
        "attachment_map": {"arm_rect": "arm_rect", "hand_circle": "hand_circle"},
        "mask_map": {}
    })
}

#[test]
fn unloaded_handle_fails_structurally_with_revision_zero() {
    let mut animator = AnimatorWasm::new();
    assert!(!animator.is_loaded());
    assert_eq!(animator.revision(), 0.0);

    for response in [
        animator.snapshot_json(),
        animator.apply_command_json("{}"),
        animator.undo(0.0),
        animator.redo(0.0),
        animator.sample_json("{}"),
        animator.start_events_json("{}"),
        animator.advance_events_json("{}"),
        animator.diagnose_motion_json("{}"),
        animator.mix_json("{}"),
        animator.crossfade_json("{}"),
        animator.retarget_json("{}"),
        animator.generate_breathing_json("{}"),
        animator.generate_walk_cycle_json("{}"),
        animator.export_json(),
        animator.export_ron(),
    ] {
        let value = parse(&response);
        assert_eq!(value["ok"], false);
        assert_eq!(value["revision"], 0);
        assert_eq!(value["error"]["code"], "not_loaded");
    }
}

#[test]
fn load_json_and_ron_validate_and_failures_keep_existing_store() {
    let mut animator = AnimatorWasm::new();
    let loaded = parse(&animator.load_json(ORBIT_JSON));
    assert_eq!(loaded["ok"], true);
    assert_eq!(loaded["revision"], 0);
    assert!(animator.is_loaded());

    let stale = animator.load_ron("(");
    let stale = parse(&stale);
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["revision"], 0);
    assert_eq!(stale["error"]["code"], "parse_error");
    assert!(animator.is_loaded());

    let mut other = AnimatorWasm::new();
    let ron = parse(&other.load_ron(RIG_RON));
    assert_eq!(ron["ok"], true);
    let snapshot = parse(&other.snapshot_json());
    assert_eq!(snapshot["ok"], true);
    assert_eq!(snapshot["document"]["name"], "geometric_rig_v1");

    // A schema validation failure is structured and does not replace state.
    let invalid = ORBIT_JSON.replace("\"schema_version\": 1", "\"schema_version\": 10");
    let failed = parse(&animator.load_json(&invalid));
    assert_eq!(failed["ok"], false);
    assert_eq!(failed["revision"], 0);
    assert_eq!(failed["error"]["code"], "unsupported_schema_version");
    assert_eq!(failed["error"]["variant"], "UnsupportedVersion");
    let snapshot = parse(&animator.snapshot_json());
    assert_eq!(snapshot["document"]["name"], "Orbit");
}

#[test]
fn orbit_frame_18_sample_and_wrap() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);

    let request = r#"{"clip":"wave","pose":null,"skin":"orbit","time_s":0.75}"#;
    let response = parse(&animator.sample_json(request));
    assert_eq!(response["ok"], true);
    assert_eq!(response["revision"], 0);
    let sample = &response["sample"];
    assert_eq!(sample["time_s"], 0.75);
    assert_eq!(sample["drawables"].as_array().unwrap().len(), 11);
    let forearm = sample["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == "forearm.R")
        .expect("forearm.R node");
    let tx = forearm["world"]["tx"].as_f64().unwrap();
    let ty = forearm["world"]["ty"].as_f64().unwrap();
    assert!((tx - 100.991776).abs() < 1e-5, "tx was {tx}");
    assert!((ty - 177.942430).abs() < 1e-5, "ty was {ty}");

    let wrapped =
        parse(&animator.sample_json(r#"{"clip":"wave","pose":null,"skin":"orbit","time_s":2.0}"#));
    assert_eq!(wrapped["sample"]["time_s"], 0.0);

    let bad = parse(&animator.sample_json("not json"));
    assert_eq!(bad["ok"], false);
    assert_eq!(bad["revision"], 0);
    assert_eq!(bad["error"]["code"], "parse_error");

    let unknown = parse(
        &animator.sample_json(r#"{"clip":"missing","pose":null,"skin":"orbit","time_s":0.0}"#),
    );
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["revision"], 0);
    assert_eq!(unknown["error"]["code"], "sample_error");
    assert_eq!(unknown["error"]["kind"], "unknown_clip");
}

#[test]
fn key_edit_stale_rejection_undo_redo_and_ron_reimport() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);

    let edit = r#"{"base_revision":0,"command":{"type":"set_keyframe","clip":"wave","node":"forearm.R","channel":"rotation","time_s":0.75,"value":0.5,"interpolation":{"mode":"linear"}}}"#;
    let applied = parse(&animator.apply_command_json(edit));
    assert_eq!(applied["ok"], true);
    assert_eq!(applied["revision"], 1);
    assert_eq!(animator.revision(), 1.0);

    let stale = parse(&animator.apply_command_json(edit));
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["revision"], 1);
    assert_eq!(stale["error"]["code"], "stale_revision");
    assert_eq!(stale["error"]["expected"], 0);
    assert_eq!(stale["error"]["actual"], 1);

    let bad = parse(&animator.apply_command_json("not json"));
    assert_eq!(bad["ok"], false);
    assert_eq!(bad["revision"], 1);
    assert_eq!(bad["error"]["code"], "parse_error");

    let stale_undo = parse(&animator.undo(0.0));
    assert_eq!(stale_undo["ok"], false);
    assert_eq!(stale_undo["revision"], 1);
    assert_eq!(stale_undo["error"]["code"], "stale_revision");

    let undone = parse(&animator.undo(1.0));
    assert_eq!(undone["ok"], true);
    assert_eq!(undone["revision"], 2);

    let redone = parse(&animator.redo(2.0));
    assert_eq!(redone["ok"], true);
    assert_eq!(redone["revision"], 3);

    let invalid_revision = parse(&animator.undo(3.5));
    assert_eq!(invalid_revision["ok"], false);
    assert_eq!(invalid_revision["revision"], 3);
    assert_eq!(invalid_revision["error"]["code"], "invalid_argument");

    let exported = parse(&animator.export_ron());
    assert_eq!(exported["ok"], true);
    assert_eq!(exported["revision"], 3);
    assert_eq!(exported["format"], "ron");
    let ron = exported["document"].as_str().unwrap();
    assert!(ron.contains("time_s: 0.75"));

    let mut reimported = AnimatorWasm::new();
    let loaded = parse(&reimported.load_ron(ron));
    assert_eq!(loaded["ok"], true);
    assert_eq!(loaded["revision"], 0);
    let snapshot = parse(&reimported.snapshot_json());
    assert_eq!(snapshot["document"]["name"], "Orbit");

    let exported_json = parse(&animator.export_json());
    assert_eq!(exported_json["format"], "json");
    let json = exported_json["document"].as_str().unwrap();
    let mut from_json = AnimatorWasm::new();
    assert_eq!(parse(&from_json.load_json(json))["ok"], true);
    let from_snapshot = parse(&from_json.snapshot_json());
    assert_eq!(snapshot["document"], from_snapshot["document"]);

    // The edited key survives the RON reimport and samples at frame 18.
    let after = parse(
        &reimported.sample_json(r#"{"clip":"wave","pose":null,"skin":"orbit","time_s":0.75}"#),
    );
    assert_eq!(after["ok"], true);
    let forearm = after["sample"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == "forearm.R")
        .expect("forearm.R node");
    assert_eq!(forearm["local"]["rotation_rad"], 0.5);
}

#[test]
fn dark_slot_tint_layers_and_lock_roundtrip_through_the_adapter() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);

    let set_dark = r#"{"base_revision":0,"command":{"type":"set_slot_dark_tint","slot":"slot.chest","dark_tint":{"r":0.1,"g":0.0,"b":0.3,"a":1.0}}}"#;
    let applied = parse(&animator.apply_command_json(set_dark));
    assert_eq!(applied["ok"], true);
    assert_eq!(applied["revision"], 1);

    // One key per layer at the same time: the layers must not collapse.
    for (revision, layer, color) in [
        (1, "light", r#"{"r":0.9,"g":0.4,"b":0.2,"a":1.0}"#),
        (2, "dark", r#"{"r":0.2,"g":0.0,"b":0.4,"a":1.0}"#),
    ] {
        let key = format!(
            r#"{{"base_revision":{revision},"command":{{"type":"set_slot_color_key","clip":"wave","slot":"slot.chest","layer":"{layer}","time_s":0.5,"color":{color},"interpolation":{{"mode":"linear"}}}}}}"#
        );
        let keyed = parse(&animator.apply_command_json(&key));
        assert_eq!(keyed["ok"], true, "{keyed}");
        assert_eq!(keyed["revision"], revision + 1);
    }

    let sampled =
        parse(&animator.sample_json(r#"{"clip":"wave","pose":null,"skin":"orbit","time_s":0.5}"#));
    let chest = sampled["sample"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|slot| slot["id"] == "slot.chest")
        .expect("chest slot");
    assert_eq!(
        chest["tint"],
        serde_json::json!({"r":0.9,"g":0.4,"b":0.2,"a":1.0})
    );
    assert_eq!(
        chest["dark_tint"],
        serde_json::json!({"r":0.2,"g":0.0,"b":0.4,"a":1.0})
    );

    let lock = r#"{"base_revision":3,"command":{"type":"set_locked_color_keys","keys":[{"clip":"wave","slot":"slot.chest","layer":"dark","time_s":0.5}]}}"#;
    assert_eq!(parse(&animator.apply_command_json(lock))["revision"], 4);

    let refused = parse(&animator.apply_command_json(
        r#"{"base_revision":4,"command":{"type":"set_slot_color_key","clip":"wave","slot":"slot.chest","layer":"dark","time_s":0.5,"color":{"r":0.0,"g":0.0,"b":0.0,"a":1.0}}}"#,
    ));
    assert_eq!(refused["ok"], false);
    assert_eq!(refused["error"]["code"], "invalid_argument");
    assert!(
        refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("set_locked_color_keys")
    );

    // A reset refuses the locked key, so it is refused before the unlock.
    let refused_reset = parse(&animator.apply_command_json(
        r#"{"base_revision":4,"command":{"type":"reset_slot_tint","slot":"slot.chest"}}"#,
    ));
    assert_eq!(refused_reset["ok"], false);

    // The exported RON carries the dark end, both layers and the lock list.
    let exported = parse(&animator.export_ron());
    let ron = exported["document"].as_str().unwrap();
    assert!(ron.contains("dark_tint"), "{ron}");
    let mut reimported = AnimatorWasm::new();
    assert_eq!(parse(&reimported.load_ron(ron))["ok"], true);
    let snapshot = parse(&reimported.snapshot_json());
    let chest = snapshot["document"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|slot| slot["id"] == "slot.chest")
        .expect("chest slot");
    assert_eq!(
        chest["dark_tint"],
        serde_json::json!({"r":0.1,"g":0.0,"b":0.3,"a":1.0})
    );
    let tracks = snapshot["document"]["clips"][0]["color_tracks"]
        .as_array()
        .unwrap();
    assert_eq!(tracks.len(), 2);
    assert_eq!(
        snapshot["document"]["locked_color_keys"][0]["layer"],
        "Dark"
    );

    let unlock = r#"{"base_revision":4,"command":{"type":"set_locked_color_keys","keys":[]}}"#;
    assert_eq!(parse(&animator.apply_command_json(unlock))["revision"], 5);
    let reset = parse(&animator.apply_command_json(
        r#"{"base_revision":5,"command":{"type":"reset_slot_tint","slot":"slot.chest"}}"#,
    ));
    assert_eq!(reset["revision"], 6);
    let reset_snapshot = parse(&animator.snapshot_json());
    let chest = reset_snapshot["document"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|slot| slot["id"] == "slot.chest")
        .expect("chest slot");
    assert_eq!(chest.get("dark_tint"), None);
    assert_eq!(
        reset_snapshot["document"]["clips"][0].get("color_tracks"),
        None
    );
    let after_reset =
        parse(&animator.sample_json(r#"{"clip":"wave","pose":null,"skin":"orbit","time_s":0.5}"#));
    let chest = after_reset["sample"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|slot| slot["id"] == "slot.chest")
        .expect("chest slot");
    assert_eq!(chest.get("tint"), None);
    assert_eq!(chest.get("dark_tint"), None);
}

#[test]
fn shear_key_edit_lock_and_ron_reimport_preserve_the_channel() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);

    let edit = r#"{"base_revision":0,"command":{"type":"set_keyframe","clip":"wave","node":"chest","channel":"shear","time_s":0.5,"value":{"x":0.25,"y":-0.5},"interpolation":{"mode":"linear"}}}"#;
    let applied = parse(&animator.apply_command_json(edit));
    assert_eq!(applied["ok"], true);
    assert_eq!(applied["revision"], 1);

    let lock = r#"{"base_revision":1,"command":{"type":"set_locked_keys","keys":[{"clip":"wave","node":"chest","channel":"shear","time_s":0.5}]}}"#;
    let locked = parse(&animator.apply_command_json(lock));
    assert_eq!(locked["ok"], true);
    assert_eq!(locked["revision"], 2);

    let refused = parse(&animator.apply_command_json(
        r#"{"base_revision":2,"command":{"type":"set_keyframe","clip":"wave","node":"chest","channel":"shear","time_s":0.5,"value":{"x":0.9,"y":0.9},"interpolation":{"mode":"linear"}}}"#,
    ));
    assert_eq!(refused["ok"], false);
    assert_eq!(refused["error"]["code"], "invalid_argument");
    assert!(
        refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Shear")
    );

    let exported = parse(&animator.export_ron());
    let ron = exported["document"].as_str().unwrap();
    assert!(ron.contains("shear"), "{ron}");
    let mut reimported = AnimatorWasm::new();
    assert_eq!(parse(&reimported.load_ron(ron))["ok"], true);
    let snapshot = parse(&reimported.snapshot_json());
    let tracks = snapshot["document"]["clips"][0]["transform_tracks"]
        .as_array()
        .unwrap();
    let chest = tracks
        .iter()
        .find(|track| track["node"] == "chest")
        .expect("chest track");
    assert_eq!(chest["shear"][0]["time_s"], 0.5);
    assert_eq!(
        chest["shear"][0]["value"],
        serde_json::json!({"x":0.25,"y":-0.5})
    );
    assert_eq!(snapshot["document"]["locked_keys"][0]["channel"], "shear");
}

fn event_orbit_json() -> String {
    let mut document: Value = serde_json::from_str(ORBIT_JSON).expect("orbit JSON parses");
    document["clips"][0]["events"] = serde_json::json!([
        {"time_s": 0.5, "id": "half_b", "payload": {}},
        {"time_s": 0.5, "id": "half_c", "payload": {}},
        {"time_s": 0.25, "id": "quarter", "payload": {}},
        {"time_s": 0.0, "id": "zero_second", "payload": {"surface": "grass"}},
        {"time_s": 0.0, "id": "zero_first", "payload": {"surface": "stone"}}
    ]);
    serde_json::to_string(&document).expect("event document serializes")
}

fn event_ids(batch: &Value) -> Vec<&str> {
    batch["events"]
        .as_array()
        .expect("events array")
        .iter()
        .map(|event| event["id"].as_str().expect("event id"))
        .collect()
}

fn event_times(batch: &Value) -> Vec<f64> {
    batch["events"]
        .as_array()
        .expect("events array")
        .iter()
        .map(|event| event["occurrence_s"].as_f64().expect("occurrence_s"))
        .collect()
}

#[test]
fn playback_events_envelopes_ties_wraps_errors_and_no_history_change() {
    let mut animator = AnimatorWasm::new();
    let event_json = event_orbit_json();
    assert_eq!(parse(&animator.load_json(&event_json))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let started = parse(&animator.start_events_json(r#"{"clip":"wave","base_revision":0}"#));
    assert_eq!(started["ok"], true);
    assert_eq!(started["revision"], 0);
    assert_eq!(started["batch"]["clip"], "wave");
    assert_eq!(started["batch"]["looping"], true);
    assert_eq!(started["batch"]["from_s"], 0.0);
    assert_eq!(started["batch"]["to_s"], 0.0);
    assert_eq!(
        event_ids(&started["batch"]),
        vec!["zero_second", "zero_first"]
    );
    assert_eq!(
        started["batch"]["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|event| event["event_index"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![3, 4]
    );
    assert_eq!(started["batch"]["events"][0]["payload"]["surface"], "grass");

    let tied = parse(
        &animator
            .advance_events_json(r#"{"clip":"wave","from_s":0.0,"to_s":0.6,"base_revision":0}"#),
    );
    assert_eq!(tied["ok"], true);
    assert_eq!(tied["revision"], 0);
    assert_eq!(
        event_ids(&tied["batch"]),
        vec!["quarter", "half_b", "half_c"]
    );
    assert_eq!(event_times(&tied["batch"]), vec![0.25, 0.5, 0.5]);
    assert_eq!(
        tied["batch"]["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|event| event["event_index"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![2, 0, 1]
    );

    let wrapped = parse(
        &animator
            .advance_events_json(r#"{"clip":"wave","from_s":0.0,"to_s":4.25,"base_revision":0}"#),
    );
    assert_eq!(wrapped["ok"], true);
    assert_eq!(wrapped["revision"], 0);
    assert_eq!(
        event_ids(&wrapped["batch"]),
        vec![
            "quarter",
            "half_b",
            "half_c",
            "zero_second",
            "zero_first",
            "quarter",
            "half_b",
            "half_c",
            "zero_second",
            "zero_first",
            "quarter"
        ]
    );
    assert_eq!(
        event_times(&wrapped["batch"]),
        vec![0.25, 0.5, 0.5, 2.0, 2.0, 2.25, 2.5, 2.5, 4.0, 4.0, 4.25]
    );

    let stale = parse(
        &animator
            .advance_events_json(r#"{"clip":"wave","from_s":0.0,"to_s":0.6,"base_revision":7}"#),
    );
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["revision"], 0);
    assert_eq!(stale["error"]["code"], "stale_revision");
    assert_eq!(stale["error"]["expected"], 7);
    assert_eq!(stale["error"]["actual"], 0);

    let bad_revision = parse(&animator.start_events_json(r#"{"clip":"wave","base_revision":-1}"#));
    assert_eq!(bad_revision["ok"], false);
    assert_eq!(bad_revision["revision"], 0);
    assert_eq!(bad_revision["error"]["code"], "invalid_argument");

    let malformed = parse(&animator.start_events_json("not json"));
    assert_eq!(malformed["ok"], false);
    assert_eq!(malformed["revision"], 0);
    assert_eq!(malformed["error"]["code"], "parse_error");

    let bad_range =
        parse(&animator.advance_events_json(r#"{"clip":"wave","from_s":1.0,"to_s":0.5}"#));
    assert_eq!(bad_range["ok"], false);
    assert_eq!(bad_range["revision"], 0);
    assert_eq!(bad_range["error"]["code"], "playback_error");
    assert_eq!(bad_range["error"]["kind"], "invalid_time_range");
    assert_eq!(bad_range["error"]["from_s"], 1.0);
    assert_eq!(bad_range["error"]["to_s"], 0.5);

    let unknown =
        parse(&animator.advance_events_json(r#"{"clip":"missing","from_s":0.0,"to_s":1.0}"#));
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["error"]["code"], "playback_error");
    assert_eq!(unknown["error"]["kind"], "unknown_clip");

    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);

    // Playback is absent from undo history: after one edit, playback keeps
    // revision 1 and the very next undo still reverts that edit.
    let edit = r#"{"base_revision":0,"command":{"type":"set_keyframe","clip":"wave","node":"forearm.R","channel":"rotation","time_s":0.75,"value":0.5,"interpolation":{"mode":"linear"}}}"#;
    assert_eq!(parse(&animator.apply_command_json(edit))["revision"], 1);
    let after_edit = parse(&animator.snapshot_json());
    let read_events = parse(
        &animator
            .advance_events_json(r#"{"clip":"wave","from_s":0.0,"to_s":0.6,"base_revision":1}"#),
    );
    assert_eq!(read_events["ok"], true);
    assert_eq!(read_events["revision"], 1);
    assert_eq!(parse(&animator.snapshot_json()), after_edit);
    let undone = parse(&animator.undo(1.0));
    assert_eq!(undone["ok"], true);
    assert_eq!(undone["revision"], 2);
}

fn assert_rig_idle_ik(label: &str, animator: &mut AnimatorWasm) {
    let response = parse(
        &animator.sample_json(r#"{"clip":"idle","pose":null,"skin":"default","time_s":0.0}"#),
    );
    assert_eq!(response["ok"], true, "{label} idle t0 sample failed");
    assert_eq!(response["revision"], 0);
    let nodes = response["sample"]["nodes"].as_array().unwrap();
    let arm = nodes
        .iter()
        .find(|node| node["id"] == "arm")
        .expect("arm node");
    let target = nodes
        .iter()
        .find(|node| node["id"] == "ik_target")
        .expect("ik_target node");
    let world = &arm["world"];
    let m11 = world["m11"].as_f64().unwrap();
    let m21 = world["m21"].as_f64().unwrap();
    let tx = world["tx"].as_f64().unwrap();
    let ty = world["ty"].as_f64().unwrap();
    // rig_v1 arm has length 1.2 along its local +X axis.
    let tip_x = m11 * 1.2 + tx;
    let tip_y = m21 * 1.2 + ty;
    let target_x = target["world"]["tx"].as_f64().unwrap();
    let target_y = target["world"]["ty"].as_f64().unwrap();
    let distance = (tip_x - target_x).hypot(tip_y - target_y);
    assert!(
        distance <= 0.001,
        "{label} idle t0 arm tip distance {distance} exceeds 0.001 from ik_target"
    );
}

#[test]
fn rig_json_and_ron_idle_ik_reach_target_and_map_invalid_constraint() {
    let mut from_json = AnimatorWasm::new();
    let loaded = parse(&from_json.load_json(RIG_JSON));
    assert_eq!(loaded["ok"], true);
    assert_rig_idle_ik("rig_v1.json", &mut from_json);

    let mut from_ron = AnimatorWasm::new();
    let loaded = parse(&from_ron.load_ron(RIG_RON));
    assert_eq!(loaded["ok"], true);
    assert_rig_idle_ik("rig_v1.ron", &mut from_ron);

    let reversed = RIG_RON.replace("chain: [\"body\", \"arm\"]", "chain: [\"arm\", \"body\"]");
    assert_ne!(reversed, RIG_RON, "fixture IK chain must exist");
    let mut invalid = AnimatorWasm::new();
    let loaded = parse(&invalid.load_ron(&reversed));
    assert_eq!(loaded["ok"], true);
    let failed =
        parse(&invalid.sample_json(r#"{"clip":"idle","pose":null,"skin":"default","time_s":0.0}"#));
    assert_eq!(failed["ok"], false);
    assert_eq!(failed["revision"], 0);
    assert_eq!(failed["error"]["code"], "sample_error");
    assert_eq!(failed["error"]["kind"], "invalid_constraint");
    assert_eq!(failed["error"]["constraint"], "upper_ik");
    assert!(
        failed["error"]["reason"]
            .as_str()
            .is_some_and(|reason| !reason.is_empty()),
        "invalid_constraint must carry a reason"
    );
}

#[test]
fn motion_diagnostics_envelopes_peaks_bounds_contacts_limits_and_no_history() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let request = serde_json::json!({
        "clip": "wave",
        "pose": null,
        "skin": "orbit",
        "sample_count": 9,
        "contact_windows": [
            {"node": "forearm.R", "start_s": 0.0, "end_s": 1.0, "max_slide_units": 0.0}
        ],
        "joint_limits": [
            {"node": "forearm.R", "min_rad": -0.01, "max_rad": 0.01}
        ],
        "base_revision": 0
    });
    let response = parse(&animator.diagnose_motion_json(&request.to_string()));
    assert_eq!(response["ok"], true);
    assert_eq!(response["revision"], 0);
    let report = &response["report"];
    assert_eq!(report["clip"], "wave");
    assert_eq!(report["looping"], true);
    assert_eq!(report["duration_s"], 2.0);
    assert_eq!(report["sample_count"], 9);
    assert_eq!(report["sample_dt_s"], 0.25);
    assert_eq!(report["samples_evaluated"], 11);
    let nodes = report["nodes"].as_array().expect("nodes array");
    assert_eq!(nodes.len(), 12);
    let forearm = nodes
        .iter()
        .find(|node| node["node"] == "forearm.R")
        .expect("forearm.R diagnostic");
    assert!(forearm["velocity_peak_units_per_s"].as_f64().unwrap() > 0.0);
    assert!(forearm["acceleration_peak_units_per_s2"].as_f64().unwrap() >= 0.0);
    let path_turn = &forearm["path_turn"];
    assert!(path_turn["max_turn_rad"].as_f64().unwrap() >= 0.0);
    assert!(path_turn["total_turn_rad"].as_f64().unwrap() >= 0.0);
    assert!((0.0..=1.0).contains(&path_turn["corner_ratio"].as_f64().unwrap()));
    let velocity_bounds = &forearm["velocity_bounds_units_per_s"];
    assert!(
        velocity_bounds["min_x"].as_f64().unwrap() <= velocity_bounds["max_x"].as_f64().unwrap()
    );
    assert!(
        velocity_bounds["min_y"].as_f64().unwrap() <= velocity_bounds["max_y"].as_f64().unwrap()
    );
    let acceleration_bounds = &forearm["acceleration_bounds_units_per_s2"];
    assert!(
        acceleration_bounds["min_x"].as_f64().unwrap()
            <= acceleration_bounds["max_x"].as_f64().unwrap()
    );
    let gap = &forearm["loop_gap"];
    assert!(gap.is_object());
    assert!(gap["local_translation_units"].as_f64().unwrap() >= 0.0);
    assert!(gap["world_rotation_rad"].as_f64().unwrap() >= 0.0);

    let contacts = report["contacts"].as_array().expect("contacts array");
    assert_eq!(contacts.len(), 1);
    assert_eq!(contacts[0]["node"], "forearm.R");
    assert_eq!(contacts[0]["window_index"], 0);
    assert_eq!(contacts[0]["tolerance_units"], 0.0);
    assert_eq!(contacts[0]["exceeds_tolerance"], true);
    assert!(contacts[0]["max_slide_units"].as_f64().unwrap() > 0.0);
    assert!(contacts[0]["anchor_units"]["x"].is_number());

    let limits = report["joint_limits"]
        .as_array()
        .expect("joint limits array");
    assert_eq!(limits.len(), 1);
    assert_eq!(limits[0]["node"], "forearm.R");
    assert_eq!(limits[0]["violated"], true);
    assert!(limits[0]["max_deviation_rad"].as_f64().unwrap() > 0.0);
    assert!(limits[0]["worst_angle_rad"].as_f64().unwrap() > 0.01);

    // Invalid budget is rejected before sampling with structured fields.
    let budget = serde_json::json!({
        "clip": "wave",
        "pose": null,
        "skin": "orbit",
        "sample_count": 4095,
        "contact_windows": [
            {"node": "forearm.R", "start_s": 0.0, "end_s": 0.5, "max_slide_units": null}
        ]
    });
    let budget = parse(&animator.diagnose_motion_json(&budget.to_string()));
    assert_eq!(budget["ok"], false);
    assert_eq!(budget["revision"], 0);
    assert_eq!(budget["error"]["code"], "motion_error");
    assert_eq!(budget["error"]["kind"], "sample_budget_exceeded");
    assert_eq!(budget["error"]["required_samples"], 4097);
    assert_eq!(budget["error"]["max_samples"], 4096);

    let counts = parse(
        &animator
            .diagnose_motion_json(r#"{"clip":"wave","pose":null,"skin":"orbit","sample_count":2}"#),
    );
    assert_eq!(counts["error"]["code"], "motion_error");
    assert_eq!(counts["error"]["kind"], "invalid_sample_count");
    assert_eq!(counts["error"]["min_samples"], 3);
    assert_eq!(counts["error"]["max_samples"], 4096);

    let unknown_clip =
        parse(&animator.diagnose_motion_json(
            r#"{"clip":"missing","pose":null,"skin":"orbit","sample_count":3}"#,
        ));
    assert_eq!(unknown_clip["error"]["code"], "motion_error");
    assert_eq!(unknown_clip["error"]["kind"], "unknown_clip");
    assert_eq!(unknown_clip["error"]["clip"], "missing");

    let bad_window = parse(&animator.diagnose_motion_json(
        r#"{"clip":"wave","pose":null,"skin":"orbit","sample_count":3,"contact_windows":[{"node":"forearm.R","start_s":1.0,"end_s":0.5,"max_slide_units":0.0}]}"#,
    ));
    assert_eq!(bad_window["error"]["code"], "motion_error");
    assert_eq!(bad_window["error"]["kind"], "invalid_contact_window");
    assert_eq!(bad_window["error"]["window_index"], 0);

    let stale = parse(&animator.diagnose_motion_json(
        r#"{"clip":"wave","pose":null,"skin":"orbit","sample_count":3,"base_revision":7}"#,
    ));
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["revision"], 0);
    assert_eq!(stale["error"]["code"], "stale_revision");
    assert_eq!(stale["error"]["expected"], 7);
    assert_eq!(stale["error"]["actual"], 0);

    let bad_revision = parse(&animator.diagnose_motion_json(
        r#"{"clip":"wave","pose":null,"skin":"orbit","sample_count":3,"base_revision":-1}"#,
    ));
    assert_eq!(bad_revision["error"]["code"], "invalid_argument");
    let malformed = parse(&animator.diagnose_motion_json("not json"));
    assert_eq!(malformed["error"]["code"], "parse_error");

    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);

    // Motion diagnostics are absent from undo history: after one edit, a
    // diagnosis keeps revision 1 and the next undo still reverts that edit.
    let edit = r#"{"base_revision":0,"command":{"type":"set_keyframe","clip":"wave","node":"forearm.R","channel":"rotation","time_s":0.75,"value":0.5,"interpolation":{"mode":"linear"}}}"#;
    assert_eq!(parse(&animator.apply_command_json(edit))["revision"], 1);
    let after_edit = parse(&animator.snapshot_json());
    let read_motion = parse(&animator.diagnose_motion_json(
        r#"{"clip":"wave","pose":null,"skin":"orbit","sample_count":3,"base_revision":1}"#,
    ));
    assert_eq!(read_motion["ok"], true);
    assert_eq!(read_motion["revision"], 1);
    assert_eq!(parse(&animator.snapshot_json()), after_edit);
    assert_eq!(parse(&animator.undo(1.0))["revision"], 2);
}

#[test]
fn mesh_triangle_diagnostics_are_read_only_and_bounded() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_ron(MESH_TRIANGLE_RON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    // The deform track folds vertex 2 below the baseline at t = 1, so exactly
    // triangle 0 of the slot winds backwards at the final sample.
    let full = parse(&animator.diagnose_mesh_triangles_json(
        r#"{"clip":"probe","pose":null,"skin":"default","sample_count":2,"base_revision":0}"#,
    ));
    assert_eq!(full["ok"], true);
    assert_eq!(full["revision"], 0);
    let report = &full["report"];
    assert_eq!(report["clip"], "probe");
    assert_eq!(report["triangle_evaluations"], 4);
    assert_eq!(report["inverted_evaluations"], 1);
    assert_eq!(report["collapsed_evaluations"], 0);
    assert_eq!(report["truncated"], false);
    let issues = report["issues"].as_array().expect("issues array");
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0]["kind"], "inverted");
    assert_eq!(issues[0]["triangle"], 0);
    assert_eq!(issues[0]["slot"], "body");
    assert_eq!(issues[0]["attachment"], "skin");
    assert_eq!(issues[0]["time_s"], 1.0);
    assert!(issues[0]["signed_area_units2"].as_f64().unwrap() < 0.0);
    assert_eq!(report["slots"][0]["triangle_count"], 2);
    assert_eq!(report["slots"][0]["mirrored"], false);
    assert_eq!(report["slots"][0]["inverted_evaluations"], 1);

    // A flat transform collapses both triangles along a line at t = 1;
    // collapse is reported per triangle with its index and sample time.
    let collapsed = parse(&animator.diagnose_mesh_triangles_json(
        r#"{"clip":"flatten","pose":null,"skin":"default","sample_count":2}"#,
    ));
    assert_eq!(collapsed["ok"], true);
    assert_eq!(collapsed["report"]["collapsed_evaluations"], 2);
    assert_eq!(collapsed["report"]["truncated"], false);
    let collapsed_issues = collapsed["report"]["issues"]
        .as_array()
        .expect("issues array");
    assert_eq!(collapsed_issues.len(), 2);
    assert_eq!(collapsed_issues[0]["kind"], "collapsed");
    assert_eq!(collapsed_issues[0]["triangle"], 0);
    assert_eq!(collapsed_issues[1]["triangle"], 1);
    assert_eq!(collapsed_issues[0]["time_s"], 1.0);
    assert_eq!(collapsed_issues[0]["area_ratio"], serde_json::Value::Null);

    let budget = parse(&animator.diagnose_mesh_triangles_json(
        r#"{"clip":"probe","pose":null,"skin":"default","sample_count":0}"#,
    ));
    assert_eq!(budget["ok"], false);
    assert_eq!(budget["error"]["code"], "mesh_error");
    assert_eq!(budget["error"]["kind"], "invalid_sample_count");
    assert_eq!(budget["error"]["min_samples"], 1);
    assert_eq!(budget["error"]["max_samples"], 512);

    let unknown = parse(&animator.diagnose_mesh_triangles_json(
        r#"{"clip":"missing","pose":null,"skin":"default","sample_count":2}"#,
    ));
    assert_eq!(unknown["error"]["code"], "mesh_error");
    assert_eq!(unknown["error"]["kind"], "unknown_clip");

    let bad_threshold = parse(&animator.diagnose_mesh_triangles_json(
        r#"{"clip":"probe","pose":null,"skin":"default","sample_count":2,
               "thresholds":{"min_area_ratio":-1.0}}"#,
    ));
    assert_eq!(bad_threshold["error"]["code"], "mesh_error");
    assert_eq!(bad_threshold["error"]["kind"], "invalid_threshold");

    let stale = parse(&animator.diagnose_mesh_triangles_json(
        r#"{"clip":"probe","pose":null,"skin":"default","sample_count":2,"base_revision":7}"#,
    ));
    assert_eq!(stale["error"]["code"], "stale_revision");
    assert_eq!(stale["error"]["expected"], 7);
    assert_eq!(stale["error"]["actual"], 0);

    let not_loaded = parse(&AnimatorWasm::new().diagnose_mesh_triangles_json("{}"));
    assert_eq!(not_loaded["error"]["code"], "not_loaded");
    let malformed = parse(&animator.diagnose_mesh_triangles_json("not json"));
    assert_eq!(malformed["error"]["code"], "parse_error");

    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);
}

#[test]
fn motion_issue_thresholds_are_optional_exact_and_bounded() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    // Old request shape: no `thresholds` member at all. The report keeps its
    // measurement-only behaviour and gains only the empty bounds fields; the
    // sole finding comes from the explicit contact tolerance.
    let legacy = serde_json::json!({
        "clip": "wave",
        "skin": "orbit",
        "sample_count": 9,
        "contact_windows": [
            {"node": "forearm.R", "start_s": 0.0, "end_s": 1.0, "max_slide_units": 0.0}
        ]
    });
    let legacy = parse(&animator.diagnose_motion_json(&legacy.to_string()));
    assert_eq!(legacy["ok"], true);
    let issues = legacy["report"]["issues"].as_array().expect("issues array");
    assert_eq!(issues.len(), 1, "legacy request: {issues:?}");
    assert_eq!(issues[0]["kind"], "foot_slide");
    assert_eq!(issues[0]["severity"], "error");
    assert_eq!(issues[0]["node"], "forearm.R");
    assert!(issues[0]["time_s"].is_number());
    assert!(issues[0]["value"].as_f64().unwrap() > 0.0);
    assert_eq!(issues[0]["threshold"], 0.0);
    assert_eq!(legacy["report"]["truncated"], false);

    // Explicit empty object is equivalent to omitting the member.
    let empty = serde_json::json!({
        "clip": "wave",
        "skin": "orbit",
        "sample_count": 3,
        "thresholds": {}
    });
    let empty = parse(&animator.diagnose_motion_json(&empty.to_string()));
    assert_eq!(empty["ok"], true);
    assert_eq!(empty["report"]["issues"], serde_json::json!([]));
    assert_eq!(empty["report"]["truncated"], false);

    // Every runtime limit name is accepted and the report stays bounded.
    let thresholds = serde_json::json!({
        "clip": "wave",
        "skin": "orbit",
        "sample_count": 9,
        "contact_windows": [
            {"node": "forearm.R", "start_s": 0.0, "end_s": 1.0, "max_slide_units": 0.0}
        ],
        "thresholds": {
            "joint_break_units": 0.0,
            "loop_gap_units": 0.0,
            "loop_velocity_units_per_s": 0.0,
            "speed_units_per_s": 0.0,
            "rotation_rad_per_s": 0.0,
            "jerk_units_per_s3": 0.0,
            "ground_y_units": 0.0,
            "ground_nodes": ["forearm.R", "head"]
        }
    });
    let text = thresholds.to_string();
    let detailed = parse(&animator.diagnose_motion_json(&text));
    assert_eq!(detailed["ok"], true, "thresholds request: {detailed}");
    assert_eq!(detailed["revision"], 0);
    let report = &detailed["report"];
    let issues = report["issues"].as_array().expect("issues array");
    assert!(!issues.is_empty(), "thresholds produced no findings");
    assert!(issues.len() <= 64, "issues are bounded: {}", issues.len());
    for issue in issues {
        let object = issue.as_object().expect("issue object");
        let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec!["kind", "node", "severity", "threshold", "time_s", "value"]
        );
        assert!(
            matches!(issue["severity"].as_str(), Some("warning" | "error")),
            "severity: {issue}"
        );
        assert!(issue["value"].is_number() && issue["threshold"].is_number());
    }
    let kinds: std::collections::BTreeSet<&str> = issues
        .iter()
        .map(|issue| issue["kind"].as_str().expect("kind string"))
        .collect();
    assert!(kinds.contains("foot_slide"), "kinds: {kinds:?}");
    let truncated = report["truncated"].as_bool().expect("truncated bool");
    assert_eq!(
        truncated,
        issues.len() == 64,
        "{truncated} against {} findings",
        issues.len()
    );

    // Deterministic: the same request returns identical JSON.
    assert_eq!(
        animator.diagnose_motion_json(&text),
        animator.diagnose_motion_json(&text)
    );

    // Unknown threshold members are rejected instead of silently ignored.
    let unknown_member = parse(&animator.diagnose_motion_json(
        r#"{"clip":"wave","skin":"orbit","sample_count":3,"thresholds":{"speed_units":0.0}}"#,
    ));
    assert_eq!(unknown_member["ok"], false);
    assert_eq!(unknown_member["error"]["code"], "parse_error");
    assert_eq!(unknown_member["revision"], 0);

    // Invalid values and floor/node mismatches keep the runtime error fields.
    for (request, kind, field, node) in [
        (
            r#"{"clip":"wave","skin":"orbit","sample_count":3,"thresholds":{"loop_gap_units":-1.0}}"#,
            "invalid_issue_threshold",
            Some("loop_gap_units"),
            None,
        ),
        (
            r#"{"clip":"wave","skin":"orbit","sample_count":3,"thresholds":{"jerk_units_per_s3":-1.0}}"#,
            "invalid_issue_threshold",
            Some("jerk_units_per_s3"),
            None,
        ),
        (
            r#"{"clip":"wave","skin":"orbit","sample_count":3,"thresholds":{"ground_nodes":["head"]}}"#,
            "invalid_issue_threshold",
            Some("ground_y_units"),
            None,
        ),
        (
            r#"{"clip":"wave","skin":"orbit","sample_count":3,"thresholds":{"ground_y_units":0.0,"ground_nodes":["missing"]}}"#,
            "unknown_ground_node",
            None,
            Some("missing"),
        ),
    ] {
        let failure = parse(&animator.diagnose_motion_json(request));
        assert_eq!(failure["ok"], false, "{request}");
        assert_eq!(failure["error"]["code"], "motion_error", "{request}");
        assert_eq!(failure["error"]["kind"], kind, "{request}");
        if let Some(field) = field {
            assert_eq!(failure["error"]["field"], field, "{request}");
            assert!(failure["error"]["reason"].is_string(), "{request}");
        }
        if let Some(node) = node {
            assert_eq!(failure["error"]["node"], node, "{request}");
        }
        assert_eq!(failure["revision"], 0);
    }

    // The floor is a signed world Y coordinate: a negative floor below every
    // node is a valid request that finds nothing, not an invalid threshold.
    let negative_floor = parse(&animator.diagnose_motion_json(
        r#"{"clip":"wave","skin":"orbit","sample_count":3,"thresholds":{"ground_y_units":-1000.0,"ground_nodes":["head"]}}"#,
    ));
    assert_eq!(
        negative_floor["ok"], true,
        "negative floor: {negative_floor}"
    );
    assert_eq!(negative_floor["revision"], 0);
    assert_eq!(negative_floor["report"]["issues"], serde_json::json!([]));
    assert_eq!(negative_floor["report"]["truncated"], false);

    // More findings than the cap: the list stays at 64 and the flag says so.
    let many = serde_json::json!({
        "clip": "wave",
        "skin": "orbit",
        "sample_count": 9,
        "contact_windows": (0..80)
            .map(|_| serde_json::json!({
                "node": "forearm.R",
                "start_s": 0.0,
                "end_s": 0.5,
                "max_slide_units": 0.0
            }))
            .collect::<Vec<_>>()
    });
    let capped = parse(&animator.diagnose_motion_json(&many.to_string()));
    assert_eq!(capped["ok"], true, "capped request: {capped}");
    let capped_issues = capped["report"]["issues"].as_array().expect("issues array");
    assert_eq!(capped_issues.len(), 64);
    assert_eq!(capped["report"]["truncated"], true);

    // Threshold diagnostics are read-only.
    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);
}

fn mix_rig_json() -> String {
    let mut document: Value = serde_json::from_str(RIG_JSON).expect("rig JSON parses");
    document["constraints"][0]["enabled"] = Value::Bool(false);
    document["masks"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "id": "body_only",
            "name": "Body Only",
            "nodes": ["body"],
            "slots": [],
            "invert": false
        }));
    let mut other = document["clips"][0].clone();
    other["id"] = "other".into();
    other["name"] = "Other".into();
    other["mask"] = Value::Null;
    other["transform_tracks"] = serde_json::json!([
        {
            "node": "arm",
            "translation": [],
            "rotation": [
                {"time_s": 0.0, "value": 0.75, "interpolation": {"mode": "linear"}},
                {"time_s": 1.0, "value": 0.75, "interpolation": {"mode": "linear"}}
            ],
            "scale": []
        },
        {
            "node": "body",
            "translation": [
                {"time_s": 0.0, "value": {"x": 0.1, "y": 1.5}, "interpolation": {"mode": "linear"}},
                {"time_s": 1.0, "value": {"x": 0.1, "y": 1.5}, "interpolation": {"mode": "linear"}}
            ],
            "rotation": [],
            "scale": []
        }
    ]);
    other["attachment_tracks"] = serde_json::json!([]);
    other["draw_order_tracks"] = serde_json::json!([]);
    other["events"] = serde_json::json!([]);
    let mut alt = other.clone();
    alt["id"] = "alt_clip".into();
    alt["name"] = "Alt Clip".into();
    alt["transform_tracks"] = serde_json::json!([]);
    alt["attachment_tracks"] = serde_json::json!([{
        "slot": "arm_slot",
        "keys": [
            {"time_s": 0.0, "attachment": "arm_rect"},
            {"time_s": 0.5, "attachment": null}
        ]
    }]);
    alt["draw_order_tracks"] = serde_json::json!([{
        "slot": "arm_slot",
        "keys": [
            {"time_s": 0.0, "draw_order": -1},
            {"time_s": 0.5, "draw_order": 5}
        ]
    }]);
    let clips = document["clips"].as_array_mut().unwrap();
    clips.push(other);
    clips.push(alt);
    serde_json::to_string(&document).expect("mixed rig serializes")
}

fn node_local<'a>(sample: &'a Value, id: &str) -> &'a Value {
    sample["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == id)
        .expect("node present")
        .get("local")
        .expect("local transform")
}

fn slot_value<'a>(sample: &'a Value, id: &str) -> &'a Value {
    sample["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|slot| slot["id"] == id)
        .expect("slot present")
}

#[test]
fn mix_envelopes_weights_masks_discrete_policies_errors_and_no_history() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(&mix_rig_json()))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let half = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"idle","time_s":0.4,"weight":0.5,"mode":"override"}],"base_revision":0}"#,
    ));
    assert_eq!(half["ok"], true);
    assert_eq!(half["revision"], 0);
    assert_eq!(half["sample"]["clip"], Value::Null);
    assert_eq!(half["sample"]["time_s"], 0.0);
    let arm = node_local(&half["sample"], "arm");
    assert!((arm["rotation_rad"].as_f64().unwrap() - 0.125).abs() < 1e-12);
    assert!((arm["scale"]["x"].as_f64().unwrap() - 1.02).abs() < 1e-12);
    let body_x = node_local(&half["sample"], "body")["translation"]["x"]
        .as_f64()
        .unwrap();
    assert!((body_x - 0.01).abs() < 1e-12);
    assert_eq!(node_local(&half["sample"], "body")["translation"]["y"], 1.5);

    // Weight 0 preserves the base pose; weight 1 selects the layer value.
    let zero = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"idle","time_s":0.4,"weight":0.0,"mode":"override"}]}"#,
    ));
    assert_eq!(node_local(&zero["sample"], "arm")["rotation_rad"], 0.0);
    assert_eq!(node_local(&zero["sample"], "body")["translation"]["x"], 0.0);
    let one = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"idle","time_s":0.4,"weight":1.0,"mode":"override"}]}"#,
    ));
    let direct = parse(
        &animator.sample_json(r#"{"clip":"idle","pose":null,"skin":"default","time_s":0.4}"#),
    );
    assert_eq!(one["sample"]["nodes"], direct["sample"]["nodes"]);

    // Additive delta is relative to the named base pose and gated by the
    // layer mask: body_only applies body delta but leaves arm at aim 0.5.
    let masked = parse(&animator.mix_json(
        r#"{"pose":"aim","skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"other","time_s":0.0,"weight":0.5,"mode":"additive","mask":"body_only"}]}"#,
    ));
    assert_eq!(masked["ok"], true);
    assert_eq!(masked["sample"]["pose"], "aim");
    let arm_rot = node_local(&masked["sample"], "arm")["rotation_rad"]
        .as_f64()
        .unwrap();
    assert!((arm_rot - 0.5).abs() < 1e-12);
    let body_x = node_local(&masked["sample"], "body")["translation"]["x"]
        .as_f64()
        .unwrap();
    assert!((body_x - 0.05).abs() < 1e-12);

    // Topmost selects alt_clip arm_rect draw order -1; bottommost selects
    // idle hand_circle draw order 3. A zero-weight top layer is ignored.
    let topmost = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"idle","time_s":0.6,"weight":1.0,"mode":"override"},{"clip":"alt_clip","time_s":0.1,"weight":1.0,"mode":"override"}]}"#,
    ));
    let top_slot = slot_value(&topmost["sample"], "arm_slot");
    assert_eq!(top_slot["attachment_id"], "arm_rect");
    assert_eq!(top_slot["draw_order"], -1);
    let bottommost = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"bottommost_active_layer","layers":[{"clip":"idle","time_s":0.6,"weight":1.0,"mode":"override"},{"clip":"alt_clip","time_s":0.1,"weight":1.0,"mode":"override"}]}"#,
    ));
    let bottom_slot = slot_value(&bottommost["sample"], "arm_slot");
    assert_eq!(bottom_slot["attachment_id"], "hand_circle");
    assert_eq!(bottom_slot["draw_order"], 3);
    let zero_weight = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"idle","time_s":0.6,"weight":1.0,"mode":"override"},{"clip":"alt_clip","time_s":0.1,"weight":0.0,"mode":"override"}]}"#,
    ));
    assert_eq!(
        slot_value(&zero_weight["sample"], "arm_slot")["attachment_id"],
        "hand_circle"
    );

    // Invalid weight is structured with the layer index and leaves state alone.
    let invalid_weight = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"idle","time_s":0.4,"weight":1.5,"mode":"override"}]}"#,
    ));
    assert_eq!(invalid_weight["ok"], false);
    assert_eq!(invalid_weight["revision"], 0);
    assert_eq!(invalid_weight["error"]["code"], "mix_error");
    assert_eq!(invalid_weight["error"]["kind"], "invalid_weight");
    assert_eq!(invalid_weight["error"]["layer"], 0);

    let unknown_mask = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"idle","time_s":0.4,"weight":0.5,"mode":"override","mask":"missing_mask"}]}"#,
    ));
    assert_eq!(unknown_mask["error"]["code"], "mix_error");
    assert_eq!(unknown_mask["error"]["kind"], "unknown_mask");
    assert_eq!(unknown_mask["error"]["mask"], "missing_mask");
    assert_eq!(unknown_mask["error"]["layer"], 0);

    let stale = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[],"base_revision":7}"#,
    ));
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["revision"], 0);
    assert_eq!(stale["error"]["code"], "stale_revision");
    assert_eq!(stale["error"]["expected"], 7);
    assert_eq!(stale["error"]["actual"], 0);
    let bad_revision = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[],"base_revision":-1}"#,
    ));
    assert_eq!(bad_revision["error"]["code"], "invalid_argument");
    assert_eq!(
        parse(&animator.mix_json("not json"))["error"]["code"],
        "parse_error"
    );

    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);
    let edit = r#"{"base_revision":0,"command":{"type":"set_keyframe","clip":"idle","node":"arm","channel":"rotation","time_s":0.4,"value":0.5,"interpolation":{"mode":"linear"}}}"#;
    assert_eq!(parse(&animator.apply_command_json(edit))["revision"], 1);
    let after_edit = parse(&animator.snapshot_json());
    let read_mix = parse(&animator.mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer","layers":[{"clip":"idle","time_s":0.4,"weight":1.0,"mode":"override"}],"base_revision":1}"#,
    ));
    assert_eq!(read_mix["ok"], true);
    assert_eq!(read_mix["revision"], 1);
    assert_eq!(parse(&animator.snapshot_json()), after_edit);
    assert_eq!(parse(&animator.undo(1.0))["revision"], 2);
}

#[test]
fn crossfade_envelopes_endpoints_midpoint_invalid_blend_and_no_history() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(&mix_rig_json()))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let fade = |blend: f64| {
        let request = serde_json::json!({
            "from_clip": "idle",
            "from_time_s": 0.4,
            "to_clip": "other",
            "to_time_s": 0.4,
            "blend": blend,
            "mask": null,
            "pose": null,
            "skin": "default",
            "discrete_policy": "topmost_active_layer",
            "base_revision": 0
        });
        parse(&animator.crossfade_json(&request.to_string()))
    };

    let start = fade(0.0);
    assert_eq!(start["ok"], true);
    assert_eq!(start["revision"], 0);
    let arm_start = node_local(&start["sample"], "arm");
    assert!((arm_start["rotation_rad"].as_f64().unwrap() - 0.25).abs() < 1e-12);
    let body_start = node_local(&start["sample"], "body")["translation"]["x"]
        .as_f64()
        .unwrap();
    assert!((body_start - 0.02).abs() < 1e-12);

    let end = fade(1.0);
    let arm_end = node_local(&end["sample"], "arm");
    assert!((arm_end["rotation_rad"].as_f64().unwrap() - 0.75).abs() < 1e-12);
    let body_end = node_local(&end["sample"], "body")["translation"]["x"]
        .as_f64()
        .unwrap();
    assert!((body_end - 0.1).abs() < 1e-12);

    let mid = fade(0.5);
    let arm_mid = node_local(&mid["sample"], "arm");
    assert!((arm_mid["rotation_rad"].as_f64().unwrap() - 0.5).abs() < 1e-12);
    assert!((arm_mid["scale"]["x"].as_f64().unwrap() - 1.02).abs() < 1e-12);
    let body_mid = node_local(&mid["sample"], "body")["translation"]["x"]
        .as_f64()
        .unwrap();
    assert!((body_mid - 0.06).abs() < 1e-12);
    assert_eq!(fade(0.5), mid);

    let invalid_blend = fade(1.5);
    assert_eq!(invalid_blend["ok"], false);
    assert_eq!(invalid_blend["revision"], 0);
    assert_eq!(invalid_blend["error"]["code"], "mix_error");
    assert_eq!(invalid_blend["error"]["kind"], "invalid_blend");

    let stale = parse(&animator.crossfade_json(
        r#"{"from_clip":"idle","from_time_s":0.4,"to_clip":"other","to_time_s":0.4,"blend":0.5,"skin":"default","discrete_policy":"topmost_active_layer","base_revision":7}"#,
    ));
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["error"]["code"], "stale_revision");
    assert_eq!(stale["error"]["expected"], 7);
    assert_eq!(stale["error"]["actual"], 0);
    let bad_revision = parse(&animator.crossfade_json(
        r#"{"from_clip":"idle","from_time_s":0.4,"to_clip":"other","to_time_s":0.4,"blend":0.5,"skin":"default","discrete_policy":"topmost_active_layer","base_revision":-1}"#,
    ));
    assert_eq!(bad_revision["error"]["code"], "invalid_argument");
    assert_eq!(
        parse(&animator.crossfade_json("not json"))["error"]["code"],
        "parse_error"
    );

    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);
    let edit = r#"{"base_revision":0,"command":{"type":"set_keyframe","clip":"idle","node":"arm","channel":"rotation","time_s":0.4,"value":0.5,"interpolation":{"mode":"linear"}}}"#;
    assert_eq!(parse(&animator.apply_command_json(edit))["revision"], 1);
    let after_edit = parse(&animator.snapshot_json());
    let read_fade = parse(&animator.crossfade_json(
        r#"{"from_clip":"idle","from_time_s":0.4,"to_clip":"other","to_time_s":0.4,"blend":0.5,"skin":"default","discrete_policy":"topmost_active_layer","base_revision":1}"#,
    ));
    assert_eq!(read_fade["ok"], true);
    assert_eq!(read_fade["revision"], 1);
    assert_eq!(parse(&animator.snapshot_json()), after_edit);
    assert_eq!(parse(&animator.undo(1.0))["revision"], 2);
}

#[test]
fn retarget_json_preview_is_read_only_and_inserts_via_replace_document() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(
        parse(&animator.load_json(&retarget_target_json()))["ok"],
        true
    );
    let before = parse(&animator.snapshot_json());

    let mut request = retarget_request(&retarget_source_json(true, true), "json", "idle_tall");
    request["base_revision"] = serde_json::json!(0);
    let preview = parse(&animator.retarget_json(&request.to_string()));
    assert_eq!(preview["ok"], true, "preview failed: {preview}");
    assert_eq!(preview["revision"], 0);
    let clip = &preview["clip"];
    assert_eq!(clip["id"], "idle_tall");
    assert_eq!(clip["name"], "Idle");
    assert_eq!(clip["duration_s"], 1.0);
    assert_eq!(clip["looping"], true);
    assert_eq!(clip["mask"], "upper");
    assert_eq!(clip["events"][0]["time_s"], 0.137);
    assert_eq!(clip["events"][1]["time_s"], 0.913);

    let body = clip["transform_tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|track| track["node"] == "body")
        .unwrap();
    assert_eq!(body["translation"][0]["time_s"], 0.0);
    assert_eq!(body["translation"][1]["time_s"], 1.0);
    let body_x0 = body["translation"][0]["value"]["x"].as_f64().unwrap();
    let body_x1 = body["translation"][1]["value"]["x"].as_f64().unwrap();
    let body_y0 = body["translation"][0]["value"]["y"].as_f64().unwrap();
    assert!((body_x0 - 0.25).abs() < 1e-12, "body x0 {body_x0}");
    assert!((body_x1 - 0.35).abs() < 1e-12, "body x1 {body_x1}");
    assert!((body_y0 - 3.0).abs() < 1e-12, "body y0 {body_y0}");

    let arm = clip["transform_tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|track| track["node"] == "arm")
        .unwrap();
    let rotation = arm["rotation"].as_array().unwrap();
    assert_eq!(rotation.len(), 4);
    assert_eq!(rotation[0]["time_s"], 0.137);
    assert_eq!(rotation[1]["time_s"], 0.413);
    assert_eq!(rotation[2]["time_s"], 0.871);
    assert_eq!(rotation[1]["interpolation"]["mode"], "linear");
    assert_eq!(rotation[2]["interpolation"]["mode"], "cubic_bezier");
    let arm_r0 = rotation[0]["value"].as_f64().unwrap();
    let arm_r1 = rotation[1]["value"].as_f64().unwrap();
    let arm_r2 = rotation[2]["value"].as_f64().unwrap();
    assert!((arm_r0 - 0.5).abs() < 1e-12, "arm r0 {arm_r0}");
    assert!((arm_r1 - 0.75).abs() < 1e-12, "arm r1 {arm_r1}");
    assert!((arm_r2 - 0.35).abs() < 1e-12, "arm r2 {arm_r2}");
    assert_eq!(clip["attachment_tracks"][0]["slot"], "arm_slot");
    assert_eq!(
        clip["attachment_tracks"][0]["keys"][0]["attachment"],
        "arm_rect"
    );
    assert_eq!(clip["draw_order_tracks"][0]["slot"], "arm_slot");

    // Preview is read-only: revision, snapshot and history are untouched.
    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);

    // Insert the editable clip through the existing replace_document command.
    let mut document = before["document"].clone();
    document["clips"].as_array_mut().unwrap().push(clip.clone());
    let inserted = parse(
        &animator.apply_command_json(
            &serde_json::json!({
                "base_revision": 0,
                "command": {"type": "replace_document", "document": document}
            })
            .to_string(),
        ),
    );
    assert_eq!(inserted["ok"], true, "insert failed: {inserted}");
    assert_eq!(inserted["revision"], 1);
    let after_insert = parse(&animator.snapshot_json());
    assert_eq!(after_insert["revision"], 1);
    assert_eq!(
        after_insert["document"]["clips"].as_array().unwrap().len(),
        2
    );
    let sampled = parse(
        &animator
            .sample_json(r#"{"clip":"idle_tall","pose":null,"skin":"default","time_s":0.413}"#),
    );
    assert_eq!(sampled["ok"], true, "sample failed: {sampled}");
    let arm_local = sampled["sample"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == "arm")
        .unwrap()["local"]["rotation_rad"]
        .as_f64()
        .unwrap();
    assert!((arm_local - 0.75).abs() < 1e-12, "sampled arm {arm_local}");

    let exported = parse(&animator.export_ron());
    assert_eq!(exported["ok"], true);
    assert_eq!(exported["revision"], 1);
    assert!(exported["document"].as_str().unwrap().contains("idle_tall"));

    assert_eq!(parse(&animator.undo(1.0))["revision"], 2);
    let after_undo = parse(&animator.snapshot_json());
    assert_eq!(after_undo["document"]["clips"].as_array().unwrap().len(), 1);
    assert_eq!(
        after_undo["document"], before["document"],
        "undo restores the pre-insert document"
    );

    // RON external source works too, including fractional keys.
    let source_ron = RIG_RON
        .replacen("enabled: true", "enabled: false", 1)
        .replacen("time_s: 0.4,", "time_s: 0.413,", 1);
    let mut ron_request = retarget_request(&source_ron, "ron", "idle_ron");
    ron_request["translation_scale"] = serde_json::json!({"x": 1.0, "y": 1.0});
    let ron_preview = parse(&animator.retarget_json(&ron_request.to_string()));
    assert_eq!(ron_preview["ok"], true, "RON preview failed: {ron_preview}");
    assert_eq!(ron_preview["revision"], 2);
    assert_eq!(ron_preview["clip"]["id"], "idle_ron");
    let ron_arm = ron_preview["clip"]["transform_tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|track| track["node"] == "arm")
        .unwrap();
    assert_eq!(ron_arm["rotation"][1]["time_s"], 0.413);
    assert_eq!(parse(&animator.snapshot_json()), after_undo);
}

#[test]
fn retarget_json_reports_stale_bad_maps_constraints_and_source_errors() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(
        parse(&animator.load_json(&retarget_target_json()))["ok"],
        true
    );
    let before = parse(&animator.snapshot_json());
    let source = retarget_source_json(false, true);

    let mut stale_request = retarget_request(&source, "json", "idle_tall");
    stale_request["base_revision"] = serde_json::json!(7);
    let stale = parse(&animator.retarget_json(&stale_request.to_string()));
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["revision"], 0);
    assert_eq!(stale["error"]["code"], "stale_revision");
    assert_eq!(stale["error"]["expected"], 7);
    assert_eq!(stale["error"]["actual"], 0);

    let mut bad_revision = retarget_request(&source, "json", "idle_tall");
    bad_revision["base_revision"] = serde_json::json!(-1);
    assert_eq!(
        parse(&animator.retarget_json(&bad_revision.to_string()))["error"]["code"],
        "invalid_argument"
    );

    let mut unknown_request = retarget_request(&source, "json", "idle_tall");
    unknown_request["node_map"]["arm"] = serde_json::json!("ghost");
    let unknown = parse(&animator.retarget_json(&unknown_request.to_string()));
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["revision"], 0);
    assert_eq!(unknown["error"]["code"], "retarget_error");
    assert_eq!(unknown["error"]["kind"], "unknown_target_node");
    assert_eq!(unknown["error"]["node"], "ghost");

    let mut unknown_source_request = retarget_request(&source, "json", "idle_tall");
    unknown_source_request["node_map"]["ghost"] = serde_json::json!("root");
    let unknown_source = parse(&animator.retarget_json(&unknown_source_request.to_string()));
    assert_eq!(unknown_source["error"]["code"], "retarget_error");
    assert_eq!(unknown_source["error"]["kind"], "unknown_source_node");
    assert_eq!(unknown_source["error"]["node"], "ghost");

    let mut duplicate_request = retarget_request(&source, "json", "idle_tall");
    duplicate_request["node_map"]["ik_target"] = serde_json::json!("arm");
    let duplicate = parse(&animator.retarget_json(&duplicate_request.to_string()));
    assert_eq!(duplicate["error"]["code"], "retarget_error");
    assert_eq!(duplicate["error"]["kind"], "duplicate_target_node");
    assert_eq!(duplicate["error"]["source"], "ik_target");
    assert_eq!(duplicate["error"]["target"], "arm");

    let mut unmapped_request = retarget_request(&source, "json", "idle_tall");
    unmapped_request["node_map"]
        .as_object_mut()
        .unwrap()
        .remove("arm");
    let unmapped = parse(&animator.retarget_json(&unmapped_request.to_string()));
    assert_eq!(unmapped["error"]["code"], "retarget_error");
    assert_eq!(unmapped["error"]["kind"], "unmapped_track_node");
    assert_eq!(unmapped["error"]["node"], "arm");

    let mut bad_slot_request = retarget_request(&source, "json", "idle_tall");
    bad_slot_request["slot_map"]["ghost_slot"] = serde_json::json!("arm_slot");
    let bad_slot = parse(&animator.retarget_json(&bad_slot_request.to_string()));
    assert_eq!(bad_slot["error"]["code"], "retarget_error");
    assert_eq!(bad_slot["error"]["kind"], "unknown_source_slot");
    assert_eq!(bad_slot["error"]["slot"], "ghost_slot");

    let invalid_source = parse(
        &animator
            .retarget_json(&retarget_request("not a document", "json", "idle_tall").to_string()),
    );
    assert_eq!(invalid_source["error"]["code"], "retarget_error");
    assert_eq!(invalid_source["error"]["kind"], "invalid_source_document");
    assert_eq!(invalid_source["revision"], 0);

    let malformed = parse(&animator.retarget_json("not json"));
    assert_eq!(malformed["error"]["code"], "parse_error");
    assert_eq!(malformed["revision"], 0);

    // Enabled source constraint is rejected.
    let enabled_source = retarget_source_json(false, false);
    let source_constraint = parse(
        &animator
            .retarget_json(&retarget_request(&enabled_source, "json", "idle_tall").to_string()),
    );
    assert_eq!(source_constraint["error"]["code"], "retarget_error");
    assert_eq!(source_constraint["error"]["kind"], "unsupported_constraint");
    assert_eq!(source_constraint["error"]["document"], "source");
    assert_eq!(source_constraint["error"]["constraint"], "upper_ik");

    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);

    // Enabled target constraint is rejected as the target document side.
    let mut target_enabled = AnimatorWasm::new();
    assert_eq!(parse(&target_enabled.load_json(RIG_JSON))["ok"], true);
    let target_before = parse(&target_enabled.snapshot_json());
    let target_constraint = parse(
        &target_enabled.retarget_json(&retarget_request(&source, "json", "idle_tall").to_string()),
    );
    assert_eq!(target_constraint["error"]["code"], "retarget_error");
    assert_eq!(target_constraint["error"]["kind"], "unsupported_constraint");
    assert_eq!(target_constraint["error"]["document"], "target");
    assert_eq!(target_constraint["error"]["constraint"], "upper_ik");
    assert_eq!(parse(&target_enabled.snapshot_json()), target_before);
}

fn breathing_request(clip: &str) -> Value {
    serde_json::json!({
        "clip": clip,
        "name": "Breathing",
        "torso": "chest",
        "duration_s": 2.0,
        "torso_translation_units": {"x": 0.0, "y": 0.1},
        "torso_rotation_rad": 0.2,
        "easing": {
            "control1": {"x": 0.37, "y": 0.0},
            "control2": {"x": 0.63, "y": 1.0}
        }
    })
}

fn walk_request(clip: &str) -> Value {
    serde_json::json!({
        "clip": clip,
        "bindings": {
            "left_leg": "thigh.L",
            "right_leg": "thigh.R",
            "left_arm": "upper_arm.L",
            "right_arm": "upper_arm.R",
            "torso": "pelvis"
        },
        "duration_s": 1.2,
        "leg_swing_rad": 0.5,
        "arm_swing_rad": 0.4,
        "torso_bob_units": {"x": 0.0, "y": 0.08},
        "phases": {
            "leg_phase_offset_cycles": 0.5,
            "arm_phase_offset_cycles": 0.5,
            "torso_phase_offset_cycles": 0.25
        },
        "easing": {
            "control1": {"x": 0.37, "y": 0.0},
            "control2": {"x": 0.63, "y": 1.0}
        }
    })
}

fn doc_node_local<'a>(document: &'a Value, id: &str) -> &'a Value {
    &document["skeleton"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == id)
        .unwrap()["local"]
}

fn track_for<'a>(clip: &'a Value, node: &str) -> &'a Value {
    clip["transform_tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|track| track["node"] == node)
        .unwrap_or_else(|| panic!("missing track for {node}"))
}

#[test]
fn procedural_generation_previews_are_read_only_typed_and_editable() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);
    let before = parse(&animator.snapshot_json());
    let chest = doc_node_local(&before["document"], "chest").clone();

    let mut request = breathing_request("breathe_wasm");
    request["base_revision"] = serde_json::json!(0);
    let preview = parse(&animator.generate_breathing_json(&request.to_string()));
    assert_eq!(preview["ok"], true, "breathing failed: {preview}");
    assert_eq!(preview["revision"], 0);
    let clip = &preview["clip"];
    assert_eq!(clip["id"], "breathe_wasm");
    assert_eq!(clip["name"], "Breathing");
    assert_eq!(clip["duration_s"], 2.0);
    assert_eq!(clip["looping"], true);
    let chest_track = track_for(clip, "chest");
    let translation = chest_track["translation"].as_array().unwrap();
    assert_eq!(translation.len(), 3);
    assert_eq!(translation[0]["time_s"], 0.0);
    assert_eq!(translation[1]["time_s"], 1.0);
    assert_eq!(translation[2]["time_s"], 2.0);
    assert_eq!(translation[1]["interpolation"]["mode"], "cubic_bezier");
    let base_translation_x = chest["translation"]["x"].as_f64().unwrap();
    let base_translation_y = chest["translation"]["y"].as_f64().unwrap();
    let peak_x = translation[1]["value"]["x"].as_f64().unwrap();
    let peak_y = translation[1]["value"]["y"].as_f64().unwrap();
    assert!((peak_x - base_translation_x).abs() < 1e-12);
    assert!((peak_y - (base_translation_y + 0.1)).abs() < 1e-12);
    let rotation = chest_track["rotation"].as_array().unwrap();
    assert_eq!(rotation.len(), 3);
    let base_rotation = chest["rotation_rad"].as_f64().unwrap();
    let peak_rotation = rotation[1]["value"].as_f64().unwrap();
    assert!((peak_rotation - (base_rotation + 0.2)).abs() < 1e-12);
    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);

    // Preview is repeatable without mutating the store.
    let repeat = parse(&animator.generate_breathing_json(&request.to_string()));
    assert_eq!(repeat, preview);

    // Insert the typed clip as one undoable edit and sample it.
    let mut document = before["document"].clone();
    document["clips"].as_array_mut().unwrap().push(clip.clone());
    let inserted = parse(
        &animator.apply_command_json(
            &serde_json::json!({
                "base_revision": 0,
                "command": {"type": "replace_document", "document": document}
            })
            .to_string(),
        ),
    );
    assert_eq!(inserted["ok"], true, "insert failed: {inserted}");
    assert_eq!(inserted["revision"], 1);
    let sampled = parse(
        &animator.sample_json(r#"{"clip":"breathe_wasm","pose":null,"skin":"orbit","time_s":1.0}"#),
    );
    assert_eq!(sampled["ok"], true, "sample failed: {sampled}");
    let sampled_chest = sampled["sample"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == "chest")
        .unwrap();
    let sampled_y = sampled_chest["local"]["translation"]["y"].as_f64().unwrap();
    assert!((sampled_y - (base_translation_y + 0.1)).abs() < 1e-9);
    assert_eq!(parse(&animator.undo(1.0))["revision"], 2);
    assert_eq!(
        parse(&animator.snapshot_json())["document"],
        before["document"]
    );

    // Walk cycle preview on the restored revision.
    let before_walk = parse(&animator.snapshot_json());
    let mut walk = walk_request("walk_wasm");
    walk["base_revision"] = serde_json::json!(2);
    let walk_preview = parse(&animator.generate_walk_cycle_json(&walk.to_string()));
    assert_eq!(walk_preview["ok"], true, "walk failed: {walk_preview}");
    assert_eq!(walk_preview["revision"], 2);
    let walk_clip = &walk_preview["clip"];
    assert_eq!(walk_clip["id"], "walk_wasm");
    assert_eq!(walk_clip["name"], "");
    assert_eq!(walk_clip["duration_s"], 1.2);
    assert_eq!(walk_clip["looping"], true);
    for node in ["thigh.L", "thigh.R", "upper_arm.L", "upper_arm.R"] {
        let track = track_for(walk_clip, node);
        assert!(!track["rotation"].as_array().unwrap().is_empty());
        assert_eq!(track["translation"].as_array().unwrap().len(), 0);
    }
    let pelvis = track_for(walk_clip, "pelvis");
    assert!(!pelvis["translation"].as_array().unwrap().is_empty());
    assert_eq!(pelvis["rotation"].as_array().unwrap().len(), 0);
    assert_eq!(animator.revision(), 2.0);
    assert_eq!(parse(&animator.snapshot_json()), before_walk);
    let repeat_walk = parse(&animator.generate_walk_cycle_json(&walk.to_string()));
    assert_eq!(repeat_walk, walk_preview);
}

#[test]
fn procedural_generation_reports_structured_errors_without_mutation() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    // Stale and invalid revision guards.
    let mut stale = breathing_request("breathe_stale");
    stale["base_revision"] = serde_json::json!(7);
    let stale = parse(&animator.generate_breathing_json(&stale.to_string()));
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["revision"], 0);
    assert_eq!(stale["error"]["code"], "stale_revision");
    assert_eq!(stale["error"]["expected"], 7);
    assert_eq!(stale["error"]["actual"], 0);

    let mut walk_stale = walk_request("walk_stale");
    walk_stale["base_revision"] = serde_json::json!(3);
    let walk_stale = parse(&animator.generate_walk_cycle_json(&walk_stale.to_string()));
    assert_eq!(walk_stale["error"]["code"], "stale_revision");
    assert_eq!(walk_stale["error"]["expected"], 3);
    assert_eq!(walk_stale["error"]["actual"], 0);

    let mut bad_revision = breathing_request("breathe_bad_rev");
    bad_revision["base_revision"] = serde_json::json!(-1);
    assert_eq!(
        parse(&animator.generate_breathing_json(&bad_revision.to_string()))["error"]["code"],
        "invalid_argument"
    );
    assert_eq!(
        parse(&animator.generate_walk_cycle_json("not json"))["error"]["code"],
        "parse_error"
    );
    let mut unknown_field = breathing_request("breathe_unknown_field");
    unknown_field["unexpected"] = serde_json::json!(true);
    assert_eq!(
        parse(&animator.generate_breathing_json(&unknown_field.to_string()))["error"]["code"],
        "parse_error"
    );

    // Collision with an existing clip.
    let collision =
        parse(&animator.generate_breathing_json(&breathing_request("wave").to_string()));
    assert_eq!(collision["ok"], false);
    assert_eq!(collision["revision"], 0);
    assert_eq!(collision["error"]["code"], "procedural_error");
    assert_eq!(collision["error"]["kind"], "duplicate_clip");
    assert_eq!(collision["error"]["clip"], "wave");

    let walk_collision =
        parse(&animator.generate_walk_cycle_json(&walk_request("wave").to_string()));
    assert_eq!(walk_collision["error"]["code"], "procedural_error");
    assert_eq!(walk_collision["error"]["kind"], "duplicate_clip");
    assert_eq!(walk_collision["error"]["clip"], "wave");

    // Unknown and duplicate bindings.
    let mut unknown = breathing_request("breathe_unknown");
    unknown["torso"] = serde_json::json!("ghost");
    let unknown = parse(&animator.generate_breathing_json(&unknown.to_string()));
    assert_eq!(unknown["error"]["code"], "procedural_error");
    assert_eq!(unknown["error"]["kind"], "unknown_binding_node");
    assert_eq!(unknown["error"]["role"], "torso");
    assert_eq!(unknown["error"]["node"], "ghost");

    let mut walk_unknown = walk_request("walk_unknown");
    walk_unknown["bindings"]["left_arm"] = serde_json::json!("ghost");
    let walk_unknown = parse(&animator.generate_walk_cycle_json(&walk_unknown.to_string()));
    assert_eq!(walk_unknown["error"]["code"], "procedural_error");
    assert_eq!(walk_unknown["error"]["kind"], "unknown_binding_node");
    assert_eq!(walk_unknown["error"]["role"], "left_arm");
    assert_eq!(walk_unknown["error"]["node"], "ghost");

    let mut duplicate = walk_request("walk_duplicate");
    duplicate["bindings"]["right_leg"] = serde_json::json!("thigh.L");
    let duplicate = parse(&animator.generate_walk_cycle_json(&duplicate.to_string()));
    assert_eq!(duplicate["error"]["code"], "procedural_error");
    assert_eq!(duplicate["error"]["kind"], "duplicate_binding");
    assert_eq!(duplicate["error"]["first"], "left_leg");
    assert_eq!(duplicate["error"]["second"], "right_leg");
    assert_eq!(duplicate["error"]["node"], "thigh.L");

    // Parameter validation and torso-bob binding requirement.
    let mut torso_bob = walk_request("walk_no_torso");
    torso_bob["bindings"]["torso"] = Value::Null;
    let torso_bob = parse(&animator.generate_walk_cycle_json(&torso_bob.to_string()));
    assert_eq!(torso_bob["error"]["code"], "procedural_error");
    assert_eq!(torso_bob["error"]["kind"], "torso_bob_without_binding");

    let mut amplitude = walk_request("walk_amplitude");
    amplitude["leg_swing_rad"] = serde_json::json!(4.0);
    let amplitude = parse(&animator.generate_walk_cycle_json(&amplitude.to_string()));
    assert_eq!(amplitude["error"]["code"], "procedural_error");
    assert_eq!(amplitude["error"]["kind"], "parameter_out_of_range");
    assert_eq!(amplitude["error"]["parameter"], "leg_swing_rad");

    let mut easing = breathing_request("breathe_easing");
    easing["easing"]["control1"]["x"] = serde_json::json!(1.5);
    let easing = parse(&animator.generate_breathing_json(&easing.to_string()));
    assert_eq!(easing["error"]["code"], "procedural_error");
    assert_eq!(easing["error"]["kind"], "invalid_easing");
    assert_eq!(easing["error"]["parameter"], "easing.control1.x");

    // Every failure kept the store, revision and history untouched.
    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);
    let edit = r#"{"base_revision":0,"command":{"type":"set_keyframe","clip":"wave","node":"forearm.R","channel":"rotation","time_s":0.75,"value":0.5,"interpolation":{"mode":"linear"}}}"#;
    assert_eq!(parse(&animator.apply_command_json(edit))["revision"], 1);
    assert_eq!(parse(&animator.undo(1.0))["revision"], 2);
    assert_eq!(
        parse(&animator.snapshot_json())["document"],
        before["document"]
    );
}

const ANGLE_SAMPLE: &str = r#"{"clip":"idle","pose":null,"skin":"default","time_s":0.25}"#;

fn angle_request(angle_deg: f64) -> Value {
    serde_json::json!({
        "sample": {
            "clip": "idle",
            "pose": null,
            "skin": "default",
            "time_s": 0.25
        },
        "preset": {
            "version": 1,
            "clip": "idle",
            "joints": [
                {"node": "arm", "weight": 1.0, "min_deg": -30.0, "max_deg": 30.0}
            ]
        },
        "angle_deg": angle_deg
    })
}

#[test]
fn sample_angle_json_matches_ordinary_sample_and_native_runtime() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_ron(RIG_RON))["ok"], true);
    let before = parse(&animator.snapshot_json());
    let ordinary = parse(&animator.sample_json(ANGLE_SAMPLE));
    assert_eq!(ordinary["ok"], true);

    // Zero angle is the ordinary sample, envelope included.
    let neutral = parse(&animator.sample_angle_json(&angle_request(0.0).to_string()));
    assert_eq!(neutral["ok"], true);
    assert_eq!(neutral["revision"], 0);
    assert_eq!(neutral["sample"], ordinary["sample"]);

    // A non-target clip with a matching request is neutral too.
    let other_clip = parse(
        &animator.sample_angle_json(
            &serde_json::json!({
                "sample": {"clip": "idle", "pose": null, "skin": "default", "time_s": 0.25},
                "preset": {
                    "version": 1,
                    "clip": "unknown_clip",
                    "joints": [{"node": "arm", "weight": 1.0, "min_deg": -1.0, "max_deg": 1.0}]
                },
                "angle_deg": 15.0
            })
            .to_string(),
        ),
    );
    assert_eq!(other_clip["ok"], false);
    assert_eq!(other_clip["error"]["code"], "sample_angle_error");
    assert_eq!(other_clip["error"]["kind"], "unknown_clip");

    // The adapter sample equals the native runtime result exactly.
    let native = serde_json::to_value(
        avengine_animator_runtime::sample_angle_modifier(
            &AnimDocument::from_ron(RIG_RON).expect("fixture document"),
            &serde_json::from_str(ANGLE_SAMPLE).expect("sample request"),
            &serde_json::from_str(&angle_request(15.0)["preset"].to_string())
                .expect("preset request"),
            15.0,
        )
        .expect("native modified sample"),
    )
    .expect("native sample serializes");
    let modified = parse(&animator.sample_angle_json(&angle_request(15.0).to_string()));
    assert_eq!(modified["ok"], true);
    assert_eq!(modified["sample"], native);
    assert_ne!(modified["sample"], neutral["sample"]);

    // Repeated identical requests are deterministic and leave no history.
    let repeat = parse(&animator.sample_angle_json(&angle_request(15.0).to_string()));
    assert_eq!(repeat, modified);
    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);

    // The store revision is carried unchanged on failures.
    let mut mismatched = angle_request(15.0);
    mismatched["preset"]["version"] = serde_json::json!(2);
    let failed = parse(&animator.sample_angle_json(&mismatched.to_string()));
    assert_eq!(failed["ok"], false);
    assert_eq!(failed["revision"], 0);
    assert_eq!(failed["error"]["code"], "sample_angle_error");
    assert_eq!(failed["error"]["kind"], "unsupported_version");
    assert_eq!(failed["error"]["version"], 2);

    // Malformed request and unloaded handle failures.
    let parse_failure = parse(&animator.sample_angle_json("not json"));
    assert_eq!(parse_failure["ok"], false);
    assert_eq!(parse_failure["error"]["code"], "parse_error");

    let mut malformed = angle_request(15.0);
    malformed["preset"]["joints"][0]["weight"] = serde_json::json!(3.0);
    let weight = parse(&animator.sample_angle_json(&malformed.to_string()));
    assert_eq!(weight["error"]["kind"], "weight_out_of_range");
    assert_eq!(weight["error"]["node"], "arm");
    assert_eq!(weight["error"]["weight"], 3.0);

    let mut anonymous = angle_request(15.0);
    anonymous["preset"]["joints"][0]
        .as_object_mut()
        .unwrap()
        .remove("node");
    let missing_node = parse(&animator.sample_angle_json(&anonymous.to_string()));
    assert_eq!(missing_node["error"]["code"], "parse_error");

    let unloaded = AnimatorWasm::new();
    assert_eq!(
        parse(&unloaded.sample_angle_json(&angle_request(15.0).to_string()))["error"]["code"],
        "not_loaded"
    );
}

fn faded_angle_request(time_s: f64, fade_fraction: Value) -> Value {
    serde_json::json!({
        "sample": {
            "clip": "idle",
            "pose": null,
            "skin": "default",
            "time_s": time_s
        },
        "preset": {
            "version": 1,
            "clip": "idle",
            "fade_fraction": fade_fraction,
            "joints": [
                {"node": "arm", "weight": 1.0, "min_deg": -30.0, "max_deg": 30.0}
            ]
        },
        "angle_deg": 15.0
    })
}

#[test]
fn sample_angle_json_applies_the_optional_fade_fraction() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_ron(RIG_RON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let ordinary_at = |animator: &AnimatorWasm, time_s: f64| -> Value {
        let request = serde_json::json!({
            "clip": "idle",
            "pose": null,
            "skin": "default",
            "time_s": time_s
        });
        parse(&animator.sample_json(&request.to_string()))["sample"].clone()
    };

    // `idle` is a 1 s looping clip, so both endpoints are exactly neutral.
    for time_s in [0.0, 1.0] {
        let faded = parse(
            &animator.sample_angle_json(&faded_angle_request(time_s, Value::from(0.2)).to_string()),
        );
        assert_eq!(faded["ok"], true);
        assert_eq!(faded["sample"], ordinary_at(&animator, time_s));
    }

    // The interior frame equals the same preset without a fade.
    let interior =
        parse(&animator.sample_angle_json(&faded_angle_request(0.5, Value::from(0.2)).to_string()));
    let mut unfaded = faded_angle_request(0.5, Value::Null);
    unfaded["preset"]
        .as_object_mut()
        .unwrap()
        .remove("fade_fraction");
    let unfaded = parse(&animator.sample_angle_json(&unfaded.to_string()));
    assert_eq!(interior["sample"], unfaded["sample"]);
    assert_ne!(interior["sample"], ordinary_at(&animator, 0.5));

    // A malformed envelope fails through the unchanged error envelope.
    let out_of_range = parse(
        &animator.sample_angle_json(&faded_angle_request(0.5, Value::from(0.75)).to_string()),
    );
    assert_eq!(out_of_range["ok"], false);
    assert_eq!(out_of_range["error"]["code"], "sample_angle_error");
    assert_eq!(out_of_range["error"]["kind"], "fade_fraction_out_of_range");
    assert_eq!(out_of_range["error"]["fade_fraction"], 0.75);

    // An explicit JSON null is not the same as an absent field: the adapter
    // rejects it, so a caller cannot mistake "no number" for "no fade".
    let null =
        parse(&animator.sample_angle_json(&faded_angle_request(0.5, Value::Null).to_string()));
    assert_eq!(null["ok"], false);
    assert_eq!(null["error"]["code"], "parse_error");
    assert!(
        null["error"]["message"]
            .as_str()
            .unwrap_or_default()
            .contains("fade_fraction"),
        "unexpected message: {}",
        null["error"]["message"]
    );
    assert_eq!(null["revision"], 0);

    // The absent-field request is still accepted and still applies the offset.
    assert_eq!(unfaded["ok"], true);
    assert_eq!(unfaded["revision"], 0);
    assert_ne!(unfaded["sample"], ordinary_at(&animator, 0.5));

    // Fading never mutates the store or its history.
    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);
}

#[test]
fn retarget_json_applies_motion_options_and_reports_invalid_ranges() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(
        parse(&animator.load_json(&retarget_target_json()))["ok"],
        true
    );
    let before = parse(&animator.snapshot_json());
    let source = retarget_source_json(true, true);

    // speed + amplitude + mirror on the existing request shape.
    let mut request = retarget_request(&source, "json", "idle_fast");
    request["speed"] = serde_json::json!(2.0);
    request["amplitude"] = serde_json::json!(0.5);
    request["mirror"] = serde_json::json!(true);
    request["base_revision"] = serde_json::json!(0);
    let preview = parse(&animator.retarget_json(&request.to_string()));
    assert_eq!(preview["ok"], true, "option preview failed: {preview}");
    assert_eq!(preview["revision"], 0);
    let clip = &preview["clip"];
    assert_eq!(clip["id"], "idle_fast");
    assert_eq!(clip["duration_s"], 0.5);
    assert_eq!(clip["events"][0]["time_s"], 0.0685);
    assert_eq!(clip["events"][1]["time_s"], 0.4565);
    assert_eq!(clip["attachment_tracks"][0]["keys"][1]["time_s"], 0.25);
    assert_eq!(clip["draw_order_tracks"][0]["keys"][1]["time_s"], 0.25);

    let tracks = clip["transform_tracks"].as_array().unwrap();
    let body = tracks.iter().find(|track| track["node"] == "body").unwrap();
    let body_x0 = body["translation"][0]["value"]["x"].as_f64().unwrap();
    let body_x1 = body["translation"][1]["value"]["x"].as_f64().unwrap();
    let body_y1 = body["translation"][1]["value"]["y"].as_f64().unwrap();
    assert!((body_x0 - 0.25).abs() < 1e-12, "body x0 {body_x0}");
    assert!((body_x1 - 0.20).abs() < 1e-12, "body x1 {body_x1}");
    assert!((body_y1 - 3.0).abs() < 1e-12, "body y1 {body_y1}");
    assert_eq!(body["translation"][1]["time_s"], 0.5);

    let arm = tracks.iter().find(|track| track["node"] == "arm").unwrap();
    let rotation = arm["rotation"].as_array().unwrap();
    assert_eq!(rotation.len(), 4);
    assert_eq!(rotation[0]["time_s"], 0.0685);
    assert_eq!(rotation[1]["time_s"], 0.2065);
    assert_eq!(rotation[2]["time_s"], 0.4355);
    assert_eq!(rotation[3]["time_s"], 0.5);
    assert_eq!(rotation[1]["value"], 0.375);
    assert_eq!(rotation[2]["value"], 0.575);
    assert_eq!(rotation[2]["interpolation"]["mode"], "cubic_bezier");

    // The preview is still read-only.
    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);

    // A subset request while the source clip is masked is a structured
    // rejection, not a silent mask drop.
    let mut masked_subset = retarget_request(&source, "json", "idle_arm");
    masked_subset["included_nodes"] = serde_json::json!(["arm"]);
    let masked = parse(&animator.retarget_json(&masked_subset.to_string()));
    assert_eq!(masked["ok"], false);
    assert_eq!(masked["error"]["code"], "retarget_error");
    assert_eq!(masked["error"]["kind"], "subset_mask_unsupported");
    assert_eq!(masked["error"]["mask"], "upper");

    // An unmasked source supports the partial-body wire shape.
    let mut source_doc: Value = serde_json::from_str(&source).unwrap();
    source_doc["clips"][0]["mask"] = Value::Null;
    let unmasked = source_doc.to_string();
    let mut subset = retarget_request(&unmasked, "json", "idle_arm");
    subset["included_nodes"] = serde_json::json!(["arm"]);
    let subset_preview = parse(&animator.retarget_json(&subset.to_string()));
    assert_eq!(
        subset_preview["ok"], true,
        "subset failed: {subset_preview}"
    );
    let subset_clip = &subset_preview["clip"];
    assert_eq!(subset_clip["mask"], Value::Null);
    assert!(
        subset_clip["attachment_tracks"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(
        subset_clip["draw_order_tracks"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(subset_clip["events"].as_array().unwrap().is_empty());
    let subset_tracks = subset_clip["transform_tracks"].as_array().unwrap();
    assert_eq!(subset_tracks.len(), 1);
    assert_eq!(subset_tracks[0]["node"], "arm");

    // Out-of-range and unknown inputs are reported with their runtime kinds.
    let mut slow = retarget_request(&source, "json", "idle_slow");
    slow["speed"] = serde_json::json!(0.05);
    let slow = parse(&animator.retarget_json(&slow.to_string()));
    assert_eq!(slow["error"]["code"], "retarget_error");
    assert_eq!(slow["error"]["kind"], "speed_out_of_range");
    assert_eq!(slow["error"]["speed"], 0.05);

    let mut loud = retarget_request(&source, "json", "idle_loud");
    loud["amplitude"] = serde_json::json!(3.0);
    let loud = parse(&animator.retarget_json(&loud.to_string()));
    assert_eq!(loud["error"]["kind"], "amplitude_out_of_range");
    assert_eq!(loud["error"]["amplitude"], 3.0);

    let mut empty = retarget_request(&source, "json", "idle_empty");
    empty["included_nodes"] = serde_json::json!([]);
    let empty = parse(&animator.retarget_json(&empty.to_string()));
    assert_eq!(empty["error"]["kind"], "empty_included_nodes");

    let mut ghost = retarget_request(&source, "json", "idle_ghost");
    ghost["included_nodes"] = serde_json::json!(["ghost"]);
    let ghost = parse(&animator.retarget_json(&ghost.to_string()));
    assert_eq!(ghost["error"]["kind"], "unknown_included_node");
    assert_eq!(ghost["error"]["node"], "ghost");

    // The opaque legacy shape keeps working and stays at identity defaults.
    let legacy = parse(
        &animator.retarget_json(&retarget_request(&source, "json", "idle_legacy").to_string()),
    );
    assert_eq!(legacy["ok"], true, "legacy failed: {legacy}");
    assert_eq!(legacy["clip"]["duration_s"], 1.0);
    assert_eq!(legacy["clip"]["events"][0]["time_s"], 0.137);
    assert_eq!(parse(&animator.snapshot_json()), before);
}

fn baked_retarget_source_json() -> String {
    // Mirror `Command::BakeModifiers`: schema v2, every stack entry enabled, the
    // clip mask cleared, and one zero-keyed influence track per constraint.
    let mut doc: Value = serde_json::from_str(&retarget_source_json(true, false)).unwrap();
    doc["schema_version"] = serde_json::json!(2);
    let constraints = doc["constraints"].clone();
    let tracks: Vec<Value> = constraints
        .as_array()
        .unwrap()
        .iter()
        .map(|constraint| {
            serde_json::json!({
                "constraint": constraint["id"],
                "keys": [{"time_s": 0.0, "value": 0.0, "interpolation": {"mode": "linear"}}]
            })
        })
        .collect();
    let clip = &mut doc["clips"][0];
    clip["mask"] = Value::Null;
    clip["influence_tracks"] = Value::Array(tracks);
    doc.to_string()
}

#[test]
fn retarget_json_accepts_baked_zero_key_source_and_rejects_active_influence() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(
        parse(&animator.load_json(&retarget_target_json()))["ok"],
        true
    );
    let before = parse(&animator.snapshot_json());

    // A baked source keeps its enabled stack but neutralises it per clip.
    let baked = baked_retarget_source_json();
    let request = retarget_request(&baked, "json", "idle_baked");
    let preview = parse(&animator.retarget_json(&request.to_string()));
    assert_eq!(preview["ok"], true, "baked preview failed: {preview}");
    assert_eq!(preview["revision"], 0);
    let clip = &preview["clip"];
    assert_eq!(clip["id"], "idle_baked");
    assert_eq!(clip["mask"], Value::Null);
    assert!(
        clip.get("influence_tracks").is_none(),
        "source-local modifier ids must not be copied: {clip}"
    );
    let encoded = clip.to_string();
    assert!(
        !encoded.contains("upper_ik"),
        "clip carries a constraint id"
    );
    assert!(
        !encoded.contains("target_follow"),
        "clip carries a constraint id"
    );
    assert_eq!(clip["events"][0]["time_s"], 0.137);
    assert_eq!(clip["transform_tracks"].as_array().unwrap().len(), 2);

    // Inserting the preview is the ordinary one-edit route and keeps the rig
    // sampling unchanged for the target (which has no enabled constraints).
    assert_eq!(parse(&animator.snapshot_json()), before);

    // Nonzero keyed influence is active and rejected with its constraint id.
    let mut active: Value = serde_json::from_str(&baked).unwrap();
    active["clips"][0]["influence_tracks"][0]["keys"][0]["value"] = serde_json::json!(0.25);
    let active =
        parse(&animator.retarget_json(
            &retarget_request(&active.to_string(), "json", "idle_active").to_string(),
        ));
    assert_eq!(active["ok"], false);
    assert_eq!(active["revision"], 0);
    assert_eq!(active["error"]["code"], "retarget_error");
    assert_eq!(active["error"]["kind"], "unsupported_influence_track");
    assert_eq!(active["error"]["constraint"], "upper_ik");
    assert_eq!(parse(&animator.snapshot_json()), before);
}

/// The retarget target document with `upper_ik` enabled and `target_follow`
/// disabled, i.e. a live modifier stack that an ordinary authored clip sees.
fn retarget_target_json_with_enabled_stack() -> String {
    let mut doc: Value = serde_json::from_str(&retarget_target_json()).unwrap();
    let constraints = doc["constraints"].as_array_mut().unwrap();
    let ik = constraints
        .iter_mut()
        .find(|constraint| constraint["id"] == "upper_ik")
        .unwrap();
    ik["enabled"] = Value::Bool(true);
    doc.to_string()
}

fn retarget_request_with_target_stack(source: &str, target_clip: &str, mode: Value) -> Value {
    let mut request = retarget_request(source, "json", target_clip);
    request["target_stack"] = mode;
    request
}

#[test]
fn retarget_json_target_stack_modes_and_required_schema_version() {
    let mut animator = AnimatorWasm::new();
    let target = retarget_target_json_with_enabled_stack();
    assert_eq!(parse(&animator.load_json(&target))["ok"], true);
    assert_eq!(
        parse(&animator.snapshot_json())["document"]["schema_version"],
        1
    );
    let before = parse(&animator.snapshot_json());
    let source = retarget_source_json(true, true);

    // Omission keeps the historical strict rejection of an enabled target stack.
    let omitted =
        parse(&animator.retarget_json(&retarget_request(&source, "json", "idle_tall").to_string()));
    assert_eq!(omitted["ok"], false);
    assert_eq!(omitted["revision"], 0);
    assert_eq!(omitted["error"]["code"], "retarget_error");
    assert_eq!(omitted["error"]["kind"], "unsupported_constraint");
    assert_eq!(omitted["error"]["document"], "target");
    assert_eq!(omitted["error"]["constraint"], "upper_ik");
    assert_eq!(parse(&animator.snapshot_json()), before);

    // `live` accepts the stack: the returned clip carries no influence tracks
    // and stays schema v1 compatible, so the target stack modifies it later.
    let live = parse(
        &animator.retarget_json(
            &retarget_request_with_target_stack(&source, "idle_live", serde_json::json!("live"))
                .to_string(),
        ),
    );
    assert_eq!(live["ok"], true, "live preview failed: {live}");
    assert_eq!(live["revision"], 0);
    assert_eq!(live["schema_version"], 1);
    assert_eq!(live["clip"]["id"], "idle_live");
    assert!(
        live["clip"].get("influence_tracks").is_none(),
        "live must leave the target stack in charge: {}",
        live["clip"]
    );
    assert_eq!(parse(&animator.snapshot_json()), before);

    // `suppress` accepts the stack and returns one zero key per target
    // constraint id, disabled entries included, using only target ids.
    let suppressed = parse(
        &animator.retarget_json(
            &retarget_request_with_target_stack(
                &source,
                "idle_suppressed",
                serde_json::json!("suppress"),
            )
            .to_string(),
        ),
    );
    assert_eq!(
        suppressed["ok"], true,
        "suppress preview failed: {suppressed}"
    );
    assert_eq!(suppressed["revision"], 0);
    // The v1 target must be raised to v2 for the inserted clip to validate.
    assert_eq!(suppressed["schema_version"], 2);
    let tracks = suppressed["clip"]["influence_tracks"]
        .as_array()
        .expect("suppressed clip carries influence tracks");
    let mut ids: Vec<&str> = tracks
        .iter()
        .map(|track| track["constraint"].as_str().unwrap())
        .collect();
    ids.sort_unstable();
    assert_eq!(ids, ["target_follow", "upper_ik"]);
    for track in tracks {
        let keys = track["keys"].as_array().unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0]["time_s"], 0.0);
        assert_eq!(keys[0]["value"], 0.0);
        assert_eq!(keys[0]["interpolation"]["mode"], "linear");
    }
    // Timing and looping are untouched by the mode, and the store is unchanged.
    assert_eq!(suppressed["clip"]["duration_s"], live["clip"]["duration_s"]);
    assert_eq!(suppressed["clip"]["looping"], live["clip"]["looping"]);
    assert_eq!(
        suppressed["clip"]["transform_tracks"],
        live["clip"]["transform_tracks"]
    );
    assert_eq!(suppressed["clip"]["events"], live["clip"]["events"]);
    assert_eq!(parse(&animator.snapshot_json()), before);

    // An unknown mode is a strict parse error, not a silent default.
    let bad = parse(
        &animator.retarget_json(
            &retarget_request_with_target_stack(&source, "idle_bad", serde_json::json!("bogus"))
                .to_string(),
        ),
    );
    assert_eq!(bad["ok"], false);
    assert_eq!(bad["error"]["code"], "parse_error");
    assert_eq!(parse(&animator.snapshot_json()), before);
}

#[test]
fn texture_references_survive_the_wasm_session_and_both_exports() {
    let mut document: Value = serde_json::from_str(ORBIT_JSON).expect("orbit JSON parses");
    document["textures"] = serde_json::json!({
        "hero_body": "parts/body.png",
        "hero_arm": "parts/arms/arm.webp",
    });
    let content = serde_json::to_string(&document).expect("document serializes");

    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(&content))["ok"], true);
    let loaded = parse(&animator.snapshot_json());
    let textures = loaded["document"]["textures"].clone();
    assert_eq!(textures["hero_body"], "parts/body.png");
    assert_eq!(textures["hero_arm"], "parts/arms/arm.webp");

    let edit = r#"{"base_revision":0,"command":{"type":"set_keyframe","clip":"wave","node":"forearm.R","channel":"rotation","time_s":0.75,"value":0.5,"interpolation":{"mode":"linear"}}}"#;
    assert_eq!(parse(&animator.apply_command_json(edit))["ok"], true);
    assert_eq!(parse(&animator.undo(1.0))["ok"], true);

    let snapshot = parse(&animator.snapshot_json());
    assert_eq!(snapshot["document"]["textures"], textures);

    let ron = parse(&animator.export_ron());
    let ron_document = ron["document"].as_str().expect("RON content");
    assert!(ron_document.contains("parts/body.png"));
    let mut from_ron = AnimatorWasm::new();
    assert_eq!(parse(&from_ron.load_ron(ron_document))["ok"], true);
    let reimported = parse(&from_ron.snapshot_json());
    assert_eq!(reimported["document"]["textures"], textures);

    let json = parse(&animator.export_json());
    let json_document = json["document"].as_str().expect("JSON content");
    let mut from_json = AnimatorWasm::new();
    assert_eq!(parse(&from_json.load_json(json_document))["ok"], true);
    let reimported = parse(&from_json.snapshot_json());
    assert_eq!(reimported["document"]["textures"], textures);

    // Unsafe references are rejected at load, never stored or silently dropped.
    let mut unsafe_document: Value = serde_json::from_str(ORBIT_JSON).expect("orbit JSON parses");
    unsafe_document["textures"] = serde_json::json!({ "hero_body": "../escape.png" });
    let unsafe_content = serde_json::to_string(&unsafe_document).expect("document serializes");
    let mut rejected = AnimatorWasm::new();
    let response = parse(&rejected.load_json(&unsafe_content));
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["code"], "invalid_document");
    assert_eq!(rejected.is_loaded(), false);
}

// Rigid mesh fixture with identity rotation and translation (5, 7), so known
// document-space vertices are the attachment-local points plus (5, 7). The
// browser acceptance script asserts the same constants.
const RIGID_MESH_JSON: &str = r#"{
  "schema_version": 2,
  "name": "mesh_contract",
  "units": {"pixels_per_unit": 1.0},
  "skeleton": {"nodes": [{
    "id": "root",
    "name": "Root",
    "parent": null,
    "rest": {"translation": {"x": 5.0, "y": 7.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
    "local": {"translation": {"x": 5.0, "y": 7.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
    "length": null
  }]},
  "slots": [{
    "id": "body",
    "name": "Body",
    "bone": "root",
    "layer": "base",
    "default_attachment": "hero_mesh",
    "draw_order": 0
  }],
  "skins": [{
    "id": "default",
    "name": "Default",
    "slots": [{
      "slot": "body",
      "attachments": [{
        "id": "hero_mesh",
        "name": "Hero Mesh",
        "pivot": {"offset": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0},
        "kind": {
          "kind": "mesh",
          "asset": "hero",
          "region": [10, 20, 30, 40],
          "vertices": [{"x": 0.0, "y": 0.0}, {"x": 2.0, "y": 0.0}, {"x": 0.0, "y": 2.0}],
          "uvs": [{"x": 0.0, "y": 0.0}, {"x": 1.0, "y": 0.0}, {"x": 0.0, "y": 1.0}],
          "triangles": [[0, 1, 2]],
          "bone_influences": []
        }
      }]
    }]
  }],
  "default_skin": "default",
  "layers": [{"id": "base", "name": "Base", "visible": true, "locked": false, "mask": null}]
}"#;

const IMAGE_MESH_JSON: &str = r#"{
  "schema_version": 2,
  "name": "image_mesh_contract",
  "units": {"pixels_per_unit": 1.0},
  "skeleton": {"nodes": [{
    "id": "root",
    "name": "Root",
    "parent": null,
    "rest": {"translation": {"x": 3.0, "y": 4.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
    "local": {"translation": {"x": 3.0, "y": 4.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
    "length": null
  }]},
  "slots": [{
    "id": "body",
    "name": "Body",
    "bone": "root",
    "layer": "base",
    "default_attachment": "body_image",
    "draw_order": 0
  }],
  "skins": [{
    "id": "default",
    "name": "Default",
    "slots": [{
      "slot": "body",
      "attachments": [{
        "id": "body_image",
        "name": "Hero Body",
        "pivot": {"offset": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0},
        "kind": {
          "kind": "image",
          "asset": "hero_body",
          "region": [2, 1, 4, 2],
          "size": {"x": 4.0, "y": 2.0}
        }
      }]
    }]
  }],
  "default_skin": "default",
  "layers": [{"id": "base", "name": "Base", "visible": true, "locked": false, "mask": null}]
}"#;

fn mesh_request() -> &'static str {
    r#"{"clip":null,"pose":null,"skin":"default","time_s":0.0}"#
}

#[test]
fn mesh_json_reports_document_positions_and_region_relative_uvs() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(RIGID_MESH_JSON))["ok"], true);
    let response = parse(&animator.mesh_json(mesh_request()));
    assert_eq!(response["ok"], true);
    assert_eq!(response["revision"], 0);
    let meshes = response["meshes"].as_array().expect("meshes array");
    assert_eq!(meshes.len(), 1);
    let mesh = &meshes[0];
    assert_eq!(mesh["slot"], "body");
    assert_eq!(mesh["attachment"], "hero_mesh");
    assert_eq!(mesh["layer"], "base");
    assert_eq!(mesh["draw_order"], 0);
    assert_eq!(mesh["asset"], "hero");
    assert_eq!(mesh["region"], serde_json::json!([10, 20, 30, 40]));
    assert_eq!(mesh["position_space"], "document");
    assert_eq!(mesh["uv_space"], "region");
    assert_eq!(
        mesh["positions"],
        serde_json::json!([
            {"x": 5.0, "y": 7.0},
            {"x": 7.0, "y": 7.0},
            {"x": 5.0, "y": 9.0}
        ])
    );
    assert_eq!(
        mesh["uvs"],
        serde_json::json!([
            {"x": 0.0, "y": 0.0},
            {"x": 1.0, "y": 0.0},
            {"x": 0.0, "y": 1.0}
        ])
    );
    assert_eq!(mesh["indices"], serde_json::json!([0, 1, 2]));
    // Read-only: the sample wire format is unchanged and still carries meshes.
    let sampled = parse(&animator.sample_json(mesh_request()));
    assert_eq!(sampled["sample"]["drawables"][0]["kind"]["kind"], "mesh");
    assert_eq!(animator.revision(), 0.0);
}

#[test]
fn mesh_json_matches_image_conversion_uvs_and_document_space() {
    let mut document = AnimDocument::from_json(IMAGE_MESH_JSON).expect("image document parses");
    let alpha = avengine_animator_document::ImageAlphaInput::new(4, 2, vec![1.0; 8]);
    avengine_animator_document::convert_image_attachment_to_mesh(
        &mut document,
        &"body".into(),
        &"body_image".into(),
        &alpha,
    )
    .expect("solid mask converts to a mesh");
    let content = document.to_json().expect("converted document serializes");

    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(&content))["ok"], true);
    let response = parse(&animator.mesh_json(mesh_request()));
    assert_eq!(response["ok"], true);
    let meshes = response["meshes"].as_array().expect("meshes array");
    assert_eq!(meshes.len(), 1);
    let mesh = &meshes[0];
    assert_eq!(mesh["attachment"], "body_image");
    assert_eq!(mesh["asset"], "hero_body");
    assert_eq!(mesh["region"], serde_json::json!([2, 1, 4, 2]));
    assert_eq!(mesh["position_space"], "document");
    assert_eq!(mesh["uv_space"], "region");

    let positions = mesh["positions"].as_array().expect("positions");
    let uvs = mesh["uvs"].as_array().expect("uvs");
    assert_eq!(positions.len(), 4);
    assert_eq!(uvs.len(), 4);
    // Region-relative UVs map through the displayed size and the root
    // translation: local x = (u - 0.5) * 4, local y = (0.5 - v) * 2.
    for (position, uv) in positions.iter().zip(uvs) {
        let u = uv["x"].as_f64().expect("uv x");
        let v = uv["y"].as_f64().expect("uv y");
        assert!((0.0..=1.0).contains(&u) && (0.0..=1.0).contains(&v));
        assert!((position["x"].as_f64().unwrap() - ((u - 0.5) * 4.0 + 3.0)).abs() < 1e-9);
        assert!((position["y"].as_f64().unwrap() - ((0.5 - v) * 2.0 + 4.0)).abs() < 1e-9);
    }
    let indices = mesh["indices"].as_array().expect("indices");
    assert_eq!(indices.len(), 6);
    assert!(indices.iter().all(|index| index.as_u64().unwrap() < 4));
    assert_eq!(animator.revision(), 0.0);
}

#[test]
fn mesh_json_skins_weighted_meshes_through_the_runtime_helper() {
    // One bone at weight 1 with a different local translation: the skin
    // displacement is pose minus rest, so known points are vertices plus (8, 7).
    let mut document: Value = serde_json::from_str(RIGID_MESH_JSON).expect("rigid mesh parses");
    document["skeleton"]["nodes"][0]["local"]["translation"] =
        serde_json::json!({"x": 8.0, "y": 7.0});
    document["skins"][0]["slots"][0]["attachments"][0]["kind"]["bone_influences"] =
        serde_json::json!([{"bone": "root", "weights": [1.0, 1.0, 1.0]}]);
    let content = document.to_string();
    assert_eq!(
        parse(
            &AnimDocument::from_json(&content)
                .unwrap()
                .to_json()
                .unwrap()
        )["schema_version"],
        2
    );

    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(&content))["ok"], true);
    let response = parse(&animator.mesh_json(mesh_request()));
    assert_eq!(response["ok"], true);
    assert_eq!(
        response["meshes"][0]["positions"],
        serde_json::json!([
            {"x": 8.0, "y": 7.0},
            {"x": 10.0, "y": 7.0},
            {"x": 8.0, "y": 9.0}
        ])
    );
    assert_eq!(
        response["meshes"][0]["indices"],
        serde_json::json!([0, 1, 2])
    );

    // Non-mesh documents return an empty list, never an error or stale mesh.
    let mut rect = AnimatorWasm::new();
    assert_eq!(parse(&rect.load_json(RIG_JSON))["ok"], true);
    let empty = parse(&rect.mesh_json(mesh_request()));
    assert_eq!(empty["ok"], true);
    assert_eq!(empty["meshes"], serde_json::json!([]));
}

#[test]
fn mesh_json_reports_binding_errors_without_mutation() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(RIGID_MESH_JSON))["ok"], true);
    let missing =
        parse(&animator.mesh_json(r#"{"clip":null,"pose":null,"skin":"nope","time_s":0.0}"#));
    assert_eq!(missing["ok"], false);
    assert_eq!(missing["error"]["code"], "sample_error");
    assert_eq!(missing["revision"], 0);
    assert_eq!(animator.revision(), 0.0);
}

/// Add one clip that turns the rigid mesh's root from 0 to 90 degrees.
fn turning_mesh_json() -> Value {
    let mut document: Value = serde_json::from_str(RIGID_MESH_JSON).expect("mesh JSON parses");
    document["clips"] = serde_json::json!([{
        "id": "turn",
        "name": "Turn",
        "duration_s": 1.0,
        "looping": false,
        "mask": null,
        "transform_tracks": [{
            "node": "root",
            "translation": [],
            "scale": [],
            "rotation": [
                {"time_s": 0.0, "value": 0.0, "interpolation": {"mode": "linear"}},
                {"time_s": 1.0, "value": std::f64::consts::FRAC_PI_2, "interpolation": {"mode": "linear"}}
            ]
        }],
        "attachment_tracks": [],
        "draw_order_tracks": [],
        "events": []
    }]);
    document
}

fn mesh_positions(envelope: &Value) -> Vec<(f64, f64)> {
    assert_eq!(envelope["ok"], true, "mesh envelope failed: {envelope}");
    envelope["meshes"][0]["positions"]
        .as_array()
        .expect("positions array")
        .iter()
        .map(|point| {
            (
                point["x"].as_f64().expect("x number"),
                point["y"].as_f64().expect("y number"),
            )
        })
        .collect()
}

fn assert_positions_close(actual: &[(f64, f64)], expected: &[(f64, f64)]) {
    assert_eq!(actual.len(), expected.len());
    for (index, (actual, expected)) in actual.iter().zip(expected).enumerate() {
        assert!(
            (actual.0 - expected.0).abs() < 1e-9 && (actual.1 - expected.1).abs() < 1e-9,
            "vertex {index}: expected {expected:?}, got {actual:?}"
        );
    }
}

#[test]
fn mesh_angle_and_mix_envelopes_follow_the_evaluated_pose() {
    let document = turning_mesh_json();
    let mut animator = AnimatorWasm::new();
    assert_eq!(
        parse(&animator.load_json(&document.to_string()))["ok"],
        true
    );
    let before = animator.snapshot_json();

    // (5, 7) is the root; the rigid mesh spans +2 on both axes, so a quarter
    // turn maps (7, 7) to (5, 9) and (5, 9) to (3, 7).
    let base = [(5.0, 7.0), (7.0, 7.0), (5.0, 9.0)];
    let turned = [(5.0, 7.0), (5.0, 9.0), (3.0, 7.0)];
    let base_request =
        parse(&animator.mesh_json(r#"{"clip":"turn","pose":null,"skin":"default","time_s":0.0}"#));
    assert_positions_close(&mesh_positions(&base_request), &base);
    let half_turned = mesh_positions(&parse(
        &animator.mesh_json(r#"{"clip":"turn","pose":null,"skin":"default","time_s":0.5}"#),
    ));
    assert_ne!(half_turned, base, "midpoint must not equal the start pose");

    // Angle modifier: the same request as `sample_angle_json`, so geometry is
    // the modifier's evaluated pose rather than the plain clip sample at t=0.
    let angle = parse(&animator.mesh_angle_json(
        r#"{"sample":{"clip":"turn","pose":null,"skin":"default","time_s":0.0},
            "preset":{"version":1,"clip":"turn","joints":[
                {"node":"root","weight":1.0,"min_deg":0.0,"max_deg":90.0}]},
            "angle_deg":90.0}"#,
    ));
    assert_positions_close(&mesh_positions(&angle), &turned);
    // The geometry must agree with the sample envelope that produced it: a
    // rigid mesh keeps the sampled attachment world, never a re-sampled one.
    let angle_sample = parse(&animator.sample_angle_json(
        r#"{"sample":{"clip":"turn","pose":null,"skin":"default","time_s":0.0},
            "preset":{"version":1,"clip":"turn","joints":[
                {"node":"root","weight":1.0,"min_deg":0.0,"max_deg":90.0}]},
            "angle_deg":90.0}"#,
    ));
    let world = &angle_sample["sample"]["drawables"][0]["attachment_world"];
    let (m11, m12, m21, m22) = (
        world["m11"].as_f64().unwrap(),
        world["m12"].as_f64().unwrap(),
        world["m21"].as_f64().unwrap(),
        world["m22"].as_f64().unwrap(),
    );
    let (tx, ty) = (world["tx"].as_f64().unwrap(), world["ty"].as_f64().unwrap());
    let expected: Vec<(f64, f64)> = [(0.0, 0.0), (2.0, 0.0), (0.0, 2.0)]
        .iter()
        .map(|(x, y)| (m11 * x + m12 * y + tx, m21 * x + m22 * y + ty))
        .collect();
    assert_positions_close(&mesh_positions(&angle), &expected);

    // Mix: one full-weight override layer at t=1 is the clip's end pose, which
    // the ordinary sampler also reports at t=1 but not at t=0.
    let mix = parse(&animator.mesh_mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer",
            "layers":[{"clip":"turn","time_s":1.0,"weight":1.0,"mode":"override"}]}"#,
    ));
    assert_positions_close(&mesh_positions(&mix), &turned);
    assert_ne!(mesh_positions(&mix), base);

    // Crossfade: blend 0.5 of the two clip ends is the exact midpoint the
    // ordinary sampler reports at t=0.5.
    let crossfade = parse(&animator.mesh_crossfade_json(
        r#"{"from_clip":"turn","from_time_s":0.0,"to_clip":"turn","to_time_s":1.0,
            "blend":0.5,"mask":null,"pose":null,"skin":"default",
            "discrete_policy":"topmost_active_layer"}"#,
    ));
    assert_positions_close(&mesh_positions(&crossfade), &half_turned);

    // Read-only: no endpoint mutates the store, revision or history.
    assert_eq!(animator.snapshot_json(), before);
    assert_eq!(animator.revision(), 0.0);

    // Pose failures keep their owning envelope code, and stale read revisions
    // are rejected like their sample counterparts.
    let bad_angle = parse(&animator.mesh_angle_json(
        r#"{"sample":{"clip":"turn","pose":null,"skin":"default","time_s":0.0},
            "preset":{"version":1,"clip":"turn","joints":[
                {"node":"nope","weight":1.0,"min_deg":0.0,"max_deg":90.0}]},
            "angle_deg":90.0}"#,
    ));
    assert_eq!(bad_angle["ok"], false);
    assert_eq!(bad_angle["error"]["code"], "sample_angle_error");
    let stale = parse(&animator.mesh_mix_json(
        r#"{"pose":null,"skin":"default","discrete_policy":"topmost_active_layer",
            "layers":[{"clip":"turn","time_s":1.0,"weight":1.0,"mode":"override"}],
            "base_revision":7}"#,
    ));
    assert_eq!(stale["ok"], false);
    assert_eq!(stale["revision"], 0);
}

/// A schema v2 document whose `arm` node owns one of every `rotation_limit`
/// shape the reader has to distinguish, plus a keyed influence curve on the
/// `aim` entry.
const ROTATION_LIMITS_JSON: &str = r#"{
  "schema_version": 2,
  "name": "rotation_limit_read",
  "units": {"pixels_per_unit": 1.0},
  "skeleton": {"nodes": [{
    "id": "root",
    "name": "Root",
    "parent": null,
    "rest": {"translation": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
    "local": {"translation": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
    "length": null
  }, {
    "id": "arm",
    "name": "Arm",
    "parent": "root",
    "rest": {"translation": {"x": 1.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
    "local": {"translation": {"x": 1.0, "y": 0.0}, "rotation_rad": 0.75, "scale": {"x": 1.0, "y": 1.0}},
    "length": 1.0
  }]},
  "slots": [],
  "skins": [{"id": "default", "name": "Default", "slots": []}],
  "default_skin": "default",
  "layers": [{"id": "base", "name": "Base", "visible": true, "locked": false, "mask": null}],
  "constraints": [
    {"id": "tight", "name": "", "enabled": true, "blend": 1.0,
     "kind": {"kind": "rotation_limit", "node": "arm", "min_rad": -0.5, "max_rad": 0.5}},
    {"id": "off", "name": "", "enabled": false, "blend": 1.0,
     "kind": {"kind": "rotation_limit", "node": "arm", "min_rad": -1.0, "max_rad": 1.0}},
    {"id": "turn", "name": "", "enabled": true, "blend": 1.0,
     "kind": {"kind": "rotation_limit", "node": "arm", "min_rad": -3.141592653589793, "max_rad": 3.141592653589793}},
    {"id": "half", "name": "", "enabled": true, "blend": 0.25,
     "kind": {"kind": "rotation_limit", "node": "arm", "min_rad": -0.25, "max_rad": 0.25}},
    {"id": "aim", "name": "", "enabled": true, "blend": 0.0,
     "kind": {"kind": "rotation_limit", "node": "arm", "min_rad": -1.5, "max_rad": 1.5}}
  ],
  "clips": [{
    "id": "aim_cycle",
    "name": "Aim Cycle",
    "duration_s": 1.0,
    "looping": false,
    "mask": null,
    "transform_tracks": [],
    "attachment_tracks": [],
    "draw_order_tracks": [],
    "influence_tracks": [{"constraint": "aim", "keys": [
      {"time_s": 0.0, "value": 0.0, "interpolation": {"mode": "linear"}},
      {"time_s": 0.5, "value": 1.0, "interpolation": {"mode": "linear"}},
      {"time_s": 1.0, "value": 0.25, "interpolation": {"mode": "linear"}}
    ]}],
    "events": []
  }]
}"#;

#[test]
fn rotation_limits_json_reports_boundaries_units_and_keeps_the_revision() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ROTATION_LIMITS_JSON))["ok"], true);
    let before = animator.snapshot_json();
    assert_eq!(animator.revision(), 0.0);

    // Static read: no clip is named, so the keyed entry falls back to its
    // authored `blend` and every entry reports `keyed: false`.
    let statics = parse(&animator.rotation_limits_json(r#"{"node":"arm"}"#));
    assert_eq!(statics["ok"], true);
    assert_eq!(statics["revision"], 0);
    assert_eq!(statics["node"], "arm");
    assert!(
        statics.get("clip").is_none(),
        "an absent clip is not echoed"
    );
    assert!(statics.get("time_s").is_none());
    assert!(statics.get("rotation_rad").is_none());
    let limits = statics["limits"].as_array().expect("limits array");
    assert_eq!(limits.len(), 5);
    let ids: Vec<&str> = limits
        .iter()
        .map(|entry| entry["constraint"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["tight", "off", "turn", "half", "aim"]);
    let indices: Vec<u64> = limits
        .iter()
        .map(|entry| entry["document_index"].as_u64().unwrap())
        .collect();
    assert_eq!(indices, [0, 1, 2, 3, 4]);

    // The four cases stay distinguishable: disabled, full-turn nonrestricting,
    // partial and keyed (which is false without a clip).
    assert_eq!(limits[0]["enabled"], true);
    assert_eq!(limits[0]["influence"], 1.0);
    assert_eq!(limits[0]["span_inside_one_turn"], true);
    assert_eq!(limits[0]["enforced"], true);
    assert_eq!(limits[1]["enabled"], false);
    assert_eq!(limits[1]["influence"], 0.0);
    assert_eq!(limits[1]["enforced"], false);
    assert_eq!(limits[2]["span_inside_one_turn"], false);
    assert_eq!(limits[2]["enforced"], false);
    assert_eq!(limits[3]["influence"], 0.25);
    assert_eq!(limits[3]["keyed"], false);
    assert_eq!(limits[3]["enforced"], false);
    assert_eq!(limits[4]["influence"], 0.0);
    assert_eq!(limits[4]["keyed"], false);
    // An unknown node is a total read, not an error.
    assert_eq!(
        parse(&animator.rotation_limits_json(r#"{"node":"nope"}"#))["limits"],
        serde_json::json!([])
    );

    // A clip-local read resolves the keyed curve and echoes the selection.
    let keyed =
        parse(&animator.rotation_limits_json(r#"{"node":"arm","clip":"aim_cycle","time_s":0.5}"#));
    assert_eq!(keyed["ok"], true);
    assert_eq!(keyed["revision"], 0);
    assert_eq!(keyed["clip"], "aim_cycle");
    assert_eq!(keyed["time_s"], 0.5);
    let limits = keyed["limits"].as_array().expect("limits array");
    assert_eq!(limits[4]["keyed"], true);
    assert_eq!(limits[4]["influence"], 1.0);
    assert_eq!(limits[4]["enforced"], true);
    let partial =
        parse(&animator.rotation_limits_json(r#"{"node":"arm","clip":"aim_cycle","time_s":1.0}"#));
    let partial_aim = &partial["limits"][4];
    assert_eq!(partial_aim["keyed"], true);
    assert!((partial_aim["influence"].as_f64().unwrap() - 0.25).abs() < 1e-12);
    assert_eq!(partial_aim["enforced"], false);

    // Angle units are raw authored radians. The inclusive endpoints are
    // accepted bit-identically, a full-turn equivalent is accepted, and a value
    // just outside the interval is rejected.
    let unit = 1e-9;
    for (rotation_rad, accepts) in [
        (-0.5, true),
        (0.5, true),
        (0.5 + std::f64::consts::TAU, true),
        (-0.5 - unit, false),
    ] {
        let response = parse(&animator.rotation_limits_json(&format!(
            r#"{{"node":"arm","rotation_rad":{rotation_rad}}}"#
        )));
        assert_eq!(response["ok"], true);
        assert_eq!(response["rotation_rad"].as_f64(), Some(rotation_rad));
        let limits = response["limits"].as_array().expect("limits array");
        assert_eq!(
            limits[0]["accepts"], accepts,
            "tight accepts {rotation_rad}"
        );
        // A full-turn span accepts everything, because the sampler skips it.
        assert_eq!(limits[2]["accepts"], true);
    }

    // The mutually dependent pair is rejected, and the store is untouched.
    let half_selection =
        parse(&animator.rotation_limits_json(r#"{"node":"arm","clip":"aim_cycle"}"#));
    assert_eq!(half_selection["ok"], false);
    assert_eq!(half_selection["revision"], 0);
    assert_eq!(half_selection["error"]["code"], "invalid_argument");
    assert_eq!(
        half_selection["error"]["message"],
        "clip and time_s must be provided together"
    );
    let unpaired = parse(&animator.rotation_limits_json(r#"{"node":"arm","time_s":0.5}"#));
    assert_eq!(unpaired["error"]["code"], "invalid_argument");

    // A malformed request is a parse error at the same revision.
    let unknown = parse(&animator.rotation_limits_json(r#"{"node":"arm","angle_deg":90.0}"#));
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["revision"], 0);
    assert_eq!(unknown["error"]["code"], "parse_error");
    let missing = parse(&animator.rotation_limits_json(r#"{}"#));
    assert_eq!(missing["error"]["code"], "parse_error");

    // Read-only: the document, revision and history are unchanged, so a later
    // edit at the same base revision is still accepted.
    assert_eq!(animator.snapshot_json(), before);
    assert_eq!(animator.revision(), 0.0);
}

const BALANCE_JSON: &str = r#"{
  "schema_version": 1,
  "name": "balance_adapter",
  "units": { "pixels_per_unit": 1.0 },
  "skeleton": {
    "nodes": [
      {
        "id": "root",
        "name": "Root",
        "parent": null,
        "rest": { "translation": { "x": 0.0, "y": 0.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } },
        "local": { "translation": { "x": 0.0, "y": 0.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } },
        "length": null
      },
      {
        "id": "child",
        "name": "Child",
        "parent": "root",
        "rest": { "translation": { "x": 0.0, "y": 100.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } },
        "local": { "translation": { "x": 0.0, "y": 100.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } },
        "length": null
      }
    ]
  },
  "slots": [],
  "skins": [{ "id": "default", "name": "Default", "slots": [] }],
  "default_skin": "default",
  "constraints": [],
  "layers": [{ "id": "base", "name": "Base", "visible": true, "locked": false, "mask": null }],
  "masks": [],
  "clips": [
    {
      "id": "sway",
      "name": "Sway",
      "duration_s": 1.0,
      "looping": false,
      "mask": null,
      "transform_tracks": [
        {
          "node": "child",
          "translation": [
            { "time_s": 0.0, "value": { "x": 0.0, "y": 100.0 }, "interpolation": { "mode": "linear" } },
            { "time_s": 1.0, "value": { "x": 120.0, "y": 100.0 }, "interpolation": { "mode": "linear" } }
          ],
          "rotation": [],
          "scale": []
        }
      ],
      "attachment_tracks": [],
      "draw_order_tracks": [],
      "events": []
    }
  ],
  "poses": [],
  "segment_masses": [
    { "node": "root", "mass": 1.0 },
    { "node": "child", "mass": 3.0 }
  ],
  "contact_points": [
    { "id": "left", "node": "root", "kind": "support", "local": { "x": -60.0, "y": -100.0 } },
    { "id": "right", "node": "root", "kind": "support", "local": { "x": 60.0, "y": -100.0 } },
    { "id": "touch", "node": "root", "kind": "contact", "local": { "x": 999.0, "y": 999.0 } }
  ]
}"#;

const CONTACT_POINTS_JSON: &str = r#"{
  "schema_version": 1,
  "name": "contact_points_adapter",
  "units": { "pixels_per_unit": 1.0 },
  "skeleton": {
    "nodes": [
      {
        "id": "root",
        "name": "Root",
        "parent": null,
        "rest": { "translation": { "x": 10.0, "y": 20.0 }, "rotation_rad": 0.0, "scale": { "x": 2.0, "y": 3.0 } },
        "local": { "translation": { "x": 10.0, "y": 20.0 }, "rotation_rad": 0.0, "scale": { "x": 2.0, "y": 3.0 } },
        "length": null
      },
      {
        "id": "child",
        "name": "Child",
        "parent": "root",
        "rest": { "translation": { "x": 5.0, "y": 0.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } },
        "local": { "translation": { "x": 5.0, "y": 0.0 }, "rotation_rad": 0.0, "scale": { "x": 1.0, "y": 1.0 } },
        "length": 1.0
      }
    ]
  },
  "slots": [],
  "skins": [{ "id": "default", "name": "Default", "slots": [] }],
  "default_skin": "default",
  "layers": [{ "id": "base", "name": "Base", "visible": true, "locked": false, "mask": null }],
  "clips": [
    {
      "id": "slide",
      "name": "Slide",
      "duration_s": 1.0,
      "looping": false,
      "transform_tracks": [
        {
          "node": "root",
          "translation": [
            { "time_s": 0.0, "value": { "x": 10.0, "y": 20.0 } },
            { "time_s": 1.0, "value": { "x": 30.0, "y": 20.0 } }
          ]
        }
      ]
    }
  ]
}"#;

#[test]
fn balance_query_uses_evaluated_pose_and_reports_missing_data_honestly() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(BALANCE_JSON))["ok"], true);
    let before = animator.snapshot_json();

    let base = parse(&animator.balance_json(r#"{}"#));
    assert_eq!(base["ok"], true);
    assert_eq!(base["revision"], 0);
    assert_eq!(base["skin"], "default");
    assert_eq!(base["time_s"], 0.0);
    assert!(base.get("clip").is_none());
    assert_eq!(base["report"]["relation"], "inside");
    assert_eq!(base["report"]["center_of_mass"]["total_mass"], 4.0);
    assert_eq!(
        base["report"]["center_of_mass"]["center"],
        serde_json::json!({ "x": 0.0, "y": 75.0 })
    );
    assert_eq!(
        base["report"]["support_points"].as_array().unwrap().len(),
        2
    );
    assert_eq!(
        base["report"]["support_region"],
        serde_json::json!([{ "x": -60.0, "y": -100.0 }, { "x": 60.0, "y": -100.0 }])
    );
    assert_eq!(base["report"]["signed_distance"], 60.0);

    let sampled = parse(&animator.balance_json(r#"{"clip":"sway","time_s":0.5}"#));
    assert_eq!(sampled["ok"], true);
    assert_eq!(sampled["clip"], "sway");
    assert_eq!(sampled["time_s"], 0.5);
    assert_eq!(
        sampled["report"]["center_of_mass"]["center"],
        serde_json::json!({ "x": 45.0, "y": 75.0 })
    );
    assert_eq!(sampled["report"]["signed_distance"], 15.0);
    assert_eq!(animator.snapshot_json(), before);
    assert_eq!(animator.revision(), 0.0);

    let unpaired = parse(&animator.balance_json(r#"{"clip":"sway"}"#));
    assert_eq!(unpaired["error"]["code"], "invalid_argument");
    let unknown_clip = parse(&animator.balance_json(r#"{"clip":"missing","time_s":0.5}"#));
    assert_eq!(unknown_clip["error"]["code"], "balance_error");
    assert_eq!(unknown_clip["error"]["kind"], "sample_error");
    let unknown_field =
        parse(&animator.balance_json(r#"{"clip":"sway","time_s":0.5,"node":"root"}"#));
    assert_eq!(unknown_field["error"]["code"], "parse_error");

    // Orbit has no segment masses or support points: report the first shared
    // runtime failure instead of inventing a center or support region.
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);
    let missing = parse(&animator.balance_json(r#"{"clip":"wave","time_s":0.0}"#));
    assert_eq!(missing["ok"], false);
    assert_eq!(missing["error"]["code"], "balance_error");
    assert_eq!(missing["error"]["kind"], "no_segment_masses");
    assert_eq!(missing["revision"], 0);
}

#[test]
fn contact_point_commands_and_world_query_round_trip_through_the_adapter() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(CONTACT_POINTS_JSON))["ok"], true);

    // Revisioned commands edit the same point list the schema validates and
    // leave the version-neutral document at schema v1.
    let created = parse(&animator.apply_command_json(
        r#"{"base_revision":0,"command":{"type":"set_contact_point","id":"toe.R","name":"Toe","node":"child","kind":"contact","local":{"x":2.0,"y":-1.0}}}"#,
    ));
    assert_eq!(created["ok"], true);
    assert_eq!(created["revision"], 1);
    let created = parse(&animator.apply_command_json(
        r#"{"base_revision":1,"command":{"type":"set_contact_point","id":"heel.R","node":"root","kind":"support","local":{"x":1.0,"y":-1.0}}}"#,
    ));
    assert_eq!(created["revision"], 2);
    let snapshot = parse(&animator.snapshot_json());
    assert_eq!(snapshot["document"]["schema_version"], 1);
    let points = snapshot["document"]["contact_points"].as_array().unwrap();
    assert_eq!(points.len(), 2);
    assert_eq!(points[0]["id"], "heel.R");
    assert_eq!(points[0]["name"], serde_json::Value::Null);
    assert_eq!(points[1]["id"], "toe.R");

    // World query at the authored base pose and at a clip time; root scale
    // (2, 3) maps (1, -1) to (12, 17); child inherits root and adds (5, 0).
    let before = animator.snapshot_json();
    let base = parse(&animator.contact_points_json(r#"{}"#));
    assert_eq!(base["ok"], true);
    assert_eq!(base["revision"], 2);
    let points = base["points"].as_array().unwrap();
    assert_eq!(points[0]["id"], "heel.R");
    assert_eq!(points[0]["kind"], "support");
    assert_eq!(points[0]["local"], serde_json::json!({"x": 1.0, "y": -1.0}));
    assert_eq!(points[0]["world"]["x"].as_f64(), Some(12.0));
    assert_eq!(points[0]["world"]["y"].as_f64(), Some(17.0));
    assert_eq!(points[1]["id"], "toe.R");
    // Child world origin = (10 + 2*5, 20) = (20, 20); toe offset (2,-1)
    // scaled by root (2,3) adds (4,-3).
    assert_eq!(points[1]["world"]["x"].as_f64(), Some(24.0));
    assert_eq!(points[1]["world"]["y"].as_f64(), Some(17.0));

    let at_clip = parse(&animator.contact_points_json(r#"{"clip":"slide","time_s":0.5}"#));
    assert_eq!(at_clip["ok"], true);
    assert_eq!(at_clip["clip"], "slide");
    assert_eq!(at_clip["time_s"], 0.5);
    let points = at_clip["points"].as_array().unwrap();
    // Root translation moves to x=20, so heel world = (20 + 2, 20 - 3).
    assert_eq!(points[0]["world"]["x"].as_f64(), Some(22.0));
    assert_eq!(points[0]["world"]["y"].as_f64(), Some(17.0));
    // Read-only: snapshot and revision are unchanged.
    assert_eq!(animator.snapshot_json(), before);
    assert_eq!(animator.revision(), 2.0);

    // Malformed and unpaired requests fail without changing the revision.
    let unpaired = parse(&animator.contact_points_json(r#"{"clip":"slide"}"#));
    assert_eq!(unpaired["error"]["code"], "invalid_argument");
    let unknown_field =
        parse(&animator.contact_points_json(r#"{"clip":"slide","time_s":0.5,"node":"root"}"#));
    assert_eq!(unknown_field["error"]["code"], "parse_error");
    let unknown_clip = parse(&animator.contact_points_json(r#"{"clip":"missing","time_s":0.5}"#));
    assert_eq!(unknown_clip["error"]["code"], "sample_error");
    assert_eq!(animator.revision(), 2.0);

    // Replace and remove through commands, then undo and redo as one revision.
    let replaced = parse(&animator.apply_command_json(
        r#"{"base_revision":2,"command":{"type":"set_contact_point","id":"heel.R","name":"Heel","node":"root","kind":"contact","local":{"x":0.0,"y":0.0}}}"#,
    ));
    assert_eq!(replaced["revision"], 3);
    let removed = parse(&animator.apply_command_json(
        r#"{"base_revision":3,"command":{"type":"remove_contact_point","id":"toe.R"}}"#,
    ));
    assert_eq!(removed["revision"], 4);
    let snapshot = parse(&animator.snapshot_json());
    let points = snapshot["document"]["contact_points"].as_array().unwrap();
    assert_eq!(points.len(), 1);
    assert_eq!(points[0]["name"], "Heel");
    let undone = parse(&animator.undo(4.0));
    assert_eq!(undone["revision"], 5);
    let redone = parse(&animator.redo(5.0));
    assert_eq!(redone["revision"], 6);

    // Unknown node and unknown point report stable error codes.
    let bad_node = parse(&animator.apply_command_json(
        r#"{"base_revision":6,"command":{"type":"set_contact_point","id":"ghost","node":"missing","kind":"contact","local":{"x":0.0,"y":0.0}}}"#,
    ));
    assert_eq!(bad_node["error"]["code"], "unknown_id");
    let bad_point = parse(&animator.apply_command_json(
        r#"{"base_revision":6,"command":{"type":"remove_contact_point","id":"missing"}}"#,
    ));
    assert_eq!(bad_point["error"]["code"], "unknown_id");
    assert_eq!(animator.revision(), 6.0);
}

#[test]
fn path_deformation_commands_round_trip_through_the_adapter() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(RIG_JSON))["ok"], true);

    let add = r#"{"base_revision":0,"command":{"type":"add_constraint","id":"chain_on_path","enabled":true,"kind":{"kind":"bone_path","chain":["body","arm"],"path":{"start":{"x":0.0,"y":0.0},"segments":[{"kind":"cubic","control1":{"x":1.0,"y":1.0},"control2":{"x":2.0,"y":-1.0},"to":{"x":4.0,"y":0.0}}],"closed":false},"spacing":1.0,"start":0.0}}}"#;
    assert_eq!(parse(&animator.apply_command_json(add))["revision"], 1);

    // A knot and a handle displacement arrive in one sparse key, out of order;
    // the adapter sorts them and captures the curve's topology.
    let set = r#"{"base_revision":1,"command":{"type":"set_path_deform_key","clip":"idle","constraint":"chain_on_path","time_s":0.25,"offsets":[{"point":2,"offset":{"x":0.5,"y":0.5}},{"point":0,"offset":{"x":1.0,"y":0.0}}]}}"#;
    let applied = parse(&animator.apply_command_json(set));
    assert_eq!(applied["ok"], true);
    assert_eq!(applied["revision"], 2);
    let snapshot = parse(&animator.snapshot_json());
    let deform = &snapshot["document"]["clips"][0]["path_tracks"][0]["deform"];
    assert_eq!(deform["topology"]["closed"], false);
    assert_eq!(deform["topology"]["points"].as_array().unwrap().len(), 4);
    assert_eq!(deform["keys"][0]["offsets"][0]["point"], 0);
    assert_eq!(deform["keys"][0]["offsets"][1]["point"], 2);
    assert_eq!(deform["keys"][0]["interpolation"]["mode"], "linear");

    // Stepped interpolation is carried through, and an out-of-range point is a
    // stable command error that leaves the revision untouched.
    let stepped = r#"{"base_revision":2,"command":{"type":"set_path_deform_key","clip":"idle","constraint":"chain_on_path","time_s":0.5,"offsets":[{"point":3,"offset":{"x":0.0,"y":-1.0}}],"interpolation":{"mode":"stepped"}}}"#;
    assert_eq!(parse(&animator.apply_command_json(stepped))["revision"], 3);
    let bad = parse(&animator.apply_command_json(
        r#"{"base_revision":3,"command":{"type":"set_path_deform_key","clip":"idle","constraint":"chain_on_path","time_s":0.75,"offsets":[{"point":9,"offset":{"x":0.0,"y":0.0}}]}}"#,
    ));
    assert_eq!(bad["ok"], false);
    assert_eq!(bad["revision"], 3);
    assert_eq!(bad["error"]["code"], "invalid_argument");

    // Undo and redo cover the whole deformation channel, and the export keeps it.
    assert_eq!(parse(&animator.undo(3.0))["revision"], 4);
    let undone = parse(&animator.snapshot_json());
    let keys = undone["document"]["clips"][0]["path_tracks"][0]["deform"]["keys"]
        .as_array()
        .unwrap();
    assert_eq!(keys.len(), 1);
    assert_eq!(parse(&animator.redo(4.0))["revision"], 5);
    let exported = parse(&animator.export_ron());
    assert_eq!(exported["ok"], true);
    assert!(exported["document"].as_str().unwrap().contains("deform:"));

    // Removing every deformation key prunes the block and the empty track.
    assert_eq!(
        parse(&animator.apply_command_json(
            r#"{"base_revision":5,"command":{"type":"remove_path_deform_key","clip":"idle","constraint":"chain_on_path","time_s":0.25}}"#,
        ))["revision"],
        6
    );
    assert_eq!(
        parse(&animator.apply_command_json(
            r#"{"base_revision":6,"command":{"type":"remove_path_deform_key","clip":"idle","constraint":"chain_on_path","time_s":0.5}}"#,
        ))["revision"],
        7
    );
    let pruned = parse(&animator.snapshot_json());
    // An empty track list is omitted from the document, so the key is absent.
    assert!(pruned["document"]["clips"][0].get("path_tracks").is_none());
}

#[test]
fn mask_key_commands_upgrade_validate_lock_and_round_trip_through_ron() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);

    // A v4 mask first, then one animated key that upgrades to v9.
    let authored = parse(&animator.apply_command_json(
        r#"{"base_revision":0,"command":{"type":"set_slot_range_mask","id":"clip_body","name":"Body","bone":"pelvis","polygon":[{"x":-1.0,"y":-1.0},{"x":1.0,"y":-1.0},{"x":1.0,"y":1.0},{"x":-1.0,"y":1.0}],"first":"slot.pelvis","last":"slot.chest"}}"#,
    ));
    assert_eq!(authored["ok"], true);
    assert_eq!(authored["revision"], 1);
    assert_eq!(
        parse(&animator.snapshot_json())["document"]["schema_version"],
        4
    );

    let keyed = parse(&animator.apply_command_json(
        r#"{"base_revision":1,"command":{"type":"set_mask_key","mask":"clip_body","clip":"wave","time_s":0.5,"active":true,"offsets":[{"x":0.5,"y":0.0},{"x":0.5,"y":0.0},{"x":0.5,"y":0.0},{"x":0.5,"y":0.0}]}}"#,
    ));
    assert_eq!(keyed["ok"], true);
    assert_eq!(keyed["revision"], 2);
    let snapshot = parse(&animator.snapshot_json());
    assert_eq!(snapshot["document"]["schema_version"], 9);
    let keys = &snapshot["document"]["slot_range_masks"][0]["clip_tracks"][0]["keys"];
    assert_eq!(keys[0]["time_s"], 0.5);
    assert_eq!(keys[0]["active"], true);
    assert_eq!(keys[0]["offsets"].as_array().unwrap().len(), 4);

    // A stale revision and mismatched offsets write no revision.
    let stale = parse(&animator.apply_command_json(
        r#"{"base_revision":1,"command":{"type":"set_mask_key","mask":"clip_body","clip":"wave","time_s":0.75,"offsets":[]}}"#,
    ));
    assert_eq!(stale["error"]["code"], "stale_revision");
    let mismatched = parse(&animator.apply_command_json(
        r#"{"base_revision":2,"command":{"type":"set_mask_key","mask":"clip_body","clip":"wave","time_s":0.75,"offsets":[{"x":1.0,"y":0.0}]}}"#,
    ));
    assert_eq!(mismatched["ok"], false);
    assert_eq!(mismatched["error"]["code"], "invalid_argument");
    assert_eq!(animator.revision(), 2.0);

    // A locked time range refuses a mask key inserted inside its bounds.
    assert_eq!(
        parse(&animator.apply_command_json(
            r#"{"base_revision":2,"command":{"type":"set_locked_time_ranges","ranges":[{"clip":"wave","start_s":0.25,"end_s":0.75}]}}"#,
        ))["revision"],
        3
    );
    let locked = parse(&animator.apply_command_json(
        r#"{"base_revision":3,"command":{"type":"set_mask_key","mask":"clip_body","clip":"wave","time_s":0.4}}"#,
    ));
    assert_eq!(locked["ok"], false);
    assert_eq!(locked["error"]["code"], "invalid_argument");

    // Undo drops the lock, redo restores it, and the keyed mask is untouched.
    assert_eq!(parse(&animator.undo(3.0))["revision"], 4);
    let unlocked = parse(&animator.snapshot_json());
    assert!(
        unlocked["document"]["locked_time_ranges"]
            .as_array()
            .map_or(true, Vec::is_empty)
    );
    assert_eq!(
        unlocked["document"]["slot_range_masks"][0]["clip_tracks"][0]["keys"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(parse(&animator.redo(4.0))["revision"], 5);
    let sample =
        parse(&animator.sample_json(r#"{"clip":"wave","pose":null,"skin":"orbit","time_s":0.5}"#));
    assert_eq!(sample["ok"], true);

    // The keyed mask survives RON export and reimport.
    let exported = parse(&animator.export_ron());
    assert_eq!(exported["ok"], true);
    let ron = exported["document"].as_str().unwrap();
    assert!(ron.contains("clip_tracks:"), "{ron}");
    let mut reimported = AnimatorWasm::new();
    assert_eq!(parse(&reimported.load_ron(ron))["ok"], true);
    let reimported_snapshot = parse(&reimported.snapshot_json());
    assert_eq!(
        reimported_snapshot["document"]["slot_range_masks"],
        parse(&animator.snapshot_json())["document"]["slot_range_masks"]
    );
}

/// Aggregated report fixture: one visible mesh whose two triangles overlap at
/// every pose and one assigned child segment whose center of mass leaves the
/// authored support segment as the clip sways.
const MOTION_REPORT_JSON: &str = r#"{
    "schema_version": 2,
    "name": "motion_report_adapter",
    "units": {"pixels_per_unit": 1.0},
    "skeleton": {"nodes": [
        {
            "id": "root",
            "name": "Root",
            "parent": null,
            "rest": {"translation": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
            "local": {"translation": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
            "length": null
        },
        {
            "id": "child",
            "name": "Child",
            "parent": "root",
            "rest": {"translation": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
            "local": {"translation": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0, "scale": {"x": 1.0, "y": 1.0}},
            "length": 2.0
        }
    ]},
    "slots": [
        {
            "id": "body",
            "name": "Body",
            "bone": "root",
            "layer": "base",
            "default_attachment": "skin",
            "draw_order": 0
        }
    ],
    "skins": [
        {
            "id": "default",
            "name": "Default",
            "slots": [
                {
                    "slot": "body",
                    "attachments": [
                        {
                            "id": "skin",
                            "name": "Skin",
                            "pivot": {"offset": {"x": 0.0, "y": 0.0}, "rotation_rad": 0.0},
                            "kind": {
                                "kind": "mesh",
                                "asset": "hero",
                                "region": null,
                                "vertices": [
                                    {"x": 0.0, "y": 0.0},
                                    {"x": 4.0, "y": 0.0},
                                    {"x": 0.0, "y": 4.0},
                                    {"x": 1.0, "y": 1.0},
                                    {"x": 5.0, "y": 1.0},
                                    {"x": 1.0, "y": 5.0}
                                ],
                                "uvs": [
                                    {"x": 0.0, "y": 0.0},
                                    {"x": 1.0, "y": 0.0},
                                    {"x": 0.0, "y": 1.0},
                                    {"x": 0.0, "y": 0.0},
                                    {"x": 1.0, "y": 0.0},
                                    {"x": 0.0, "y": 1.0}
                                ],
                                "triangles": [[0, 1, 2], [3, 4, 5]],
                                "bone_influences": []
                            }
                        }
                    ]
                }
            ]
        }
    ],
    "default_skin": "default",
    "layers": [{"id": "base", "name": "Base", "visible": true, "locked": false, "mask": null}],
    "contact_points": [
        {"id": "left", "node": "root", "kind": "support", "local": {"x": -1.0, "y": 0.0}},
        {"id": "right", "node": "root", "kind": "support", "local": {"x": 1.0, "y": 0.0}}
    ],
    "segment_masses": [{"node": "child", "mass": 2.0}],
    "clips": [
        {
            "id": "sway",
            "name": "Sway",
            "duration_s": 1.0,
            "looping": false,
            "mask": null,
            "transform_tracks": [
                {
                    "node": "child",
                    "translation": [
                        {"time_s": 0.0, "value": {"x": 0.0, "y": 0.0}, "interpolation": {"mode": "linear"}},
                        {"time_s": 1.0, "value": {"x": 2.0, "y": 0.0}, "interpolation": {"mode": "linear"}}
                    ],
                    "rotation": [],
                    "scale": []
                }
            ],
            "attachment_tracks": [],
            "draw_order_tracks": [],
            "influence_tracks": []
        }
    ],
    "constraints": [],
    "masks": []
}"#;

const FLAWED_RON: &str = include_str!("../../../../reference/motion-quality/flawed/animator.ron");
const STYLIZED_RON: &str =
    include_str!("../../../../reference/motion-quality/stylized/animator.ron");

fn check_state(report: &Value, check: &str) -> String {
    report["checks"]
        .as_array()
        .expect("checks array")
        .iter()
        .find(|row| row["check"] == check)
        .unwrap_or_else(|| panic!("check {check} missing from {report}"))["availability"]["state"]
        .as_str()
        .expect("availability state")
        .to_owned()
}

#[test]
fn motion_report_measures_flawed_fixture_and_marks_absent_checks() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_ron(FLAWED_RON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let request = serde_json::json!({
        "clip": "limb_collapse",
        "pose": null,
        "skin": "bench",
        "sample_count": 65,
        "thresholds": {
            "joint_break_units": 1.0,
            "speed_units_per_s": 300.0,
            "ground_y_units": 0.0,
            "ground_nodes": ["tip"]
        },
        "frame_rate": 24.0,
        "arc_corner_ratio": 1.0,
        "base_revision": 0
    });
    let response = parse(&animator.motion_report_json(&request.to_string()));
    assert_eq!(response["ok"], true, "{response}");
    assert_eq!(response["revision"], 0);
    let report = &response["report"];
    assert_eq!(report["clip"], "limb_collapse");
    assert_eq!(report["duration_s"], 1.0);
    assert_eq!(report["looping"], false);
    assert_eq!(report["sample_count"], 65);
    assert_eq!(report["frame_rate"], 24.0);
    assert_eq!(report["truncated"], false);
    assert_eq!(report["source_truncated"], false);
    let checks = report["checks"].as_array().expect("checks array");
    assert_eq!(checks.len(), 9);
    assert_eq!(check_state(report, "support"), "not_configured");
    assert_eq!(check_state(report, "loop"), "not_applicable");
    assert_eq!(check_state(report, "joint_limits"), "measured");
    assert_eq!(check_state(report, "smoothness"), "measured");
    assert_eq!(check_state(report, "ground_penetration"), "measured");
    // No opt-in evidence was requested, so these stay explicitly absent.
    assert_eq!(check_state(report, "collisions"), "not_configured");
    assert_eq!(check_state(report, "balance"), "not_configured");
    assert_eq!(check_state(report, "mesh_distortion"), "not_configured");
    assert_eq!(check_state(report, "arcs"), "measured");

    let findings = report["findings"].as_array().expect("findings array");
    assert!(!findings.is_empty());
    let ground = findings
        .iter()
        .find(|finding| finding["kind"] == "ground_penetration")
        .expect("ground penetration finding");
    assert_eq!(ground["check"], "ground_penetration");
    assert_eq!(ground["severity"], "error");
    assert_eq!(ground["units"], "rig_units");
    assert_eq!(ground["threshold"], 0.0);
    assert_eq!(ground["node"], "tip");
    assert_eq!(ground["uncertainty_s"], report["sample_dt_s"]);
    let frame = ground["frame"].as_u64().expect("frame");
    assert_eq!(
        frame,
        (ground["time_s"].as_f64().unwrap() * 24.0).round() as u64
    );
    assert!(
        report["affected_frames"]
            .as_array()
            .unwrap()
            .iter()
            .any(|value| value.as_u64() == Some(frame))
    );
    assert_eq!(ground["intentional"], Value::Null);

    // Stylized intent is annotated, never deleted: the same evidence carries
    // the accepted exception.
    let exceptions = serde_json::json!({
        "clip": "limb_collapse",
        "pose": null,
        "skin": "bench",
        "sample_count": 65,
        "thresholds": {
            "joint_break_units": 1.0,
            "speed_units_per_s": 300.0,
            "ground_y_units": 0.0,
            "ground_nodes": ["tip"]
        },
        "exceptions": [{
            "check": "ground_penetration",
            "kind": "ground_penetration",
            "node": "tip",
            "from_s": 0.0,
            "to_s": 1.0,
            "reason": "authored floor contact",
            "stylization": true
        }]
    });
    let accepted = parse(&animator.motion_report_json(&exceptions.to_string()));
    assert_eq!(accepted["ok"], true, "{accepted}");
    let accepted_findings = accepted["report"]["findings"].as_array().unwrap();
    assert_eq!(accepted_findings.len(), findings.len());
    let accepted_ground = accepted_findings
        .iter()
        .find(|finding| finding["kind"] == "ground_penetration")
        .expect("annotated finding");
    assert_eq!(accepted_ground["severity"], "error");
    assert_eq!(accepted_ground["value"], ground["value"]);
    assert_eq!(
        accepted_ground["intentional"]["reason"],
        "authored floor contact"
    );
    assert_eq!(accepted_ground["intentional"]["stylization"], true);
    assert_eq!(accepted["report"]["intentional_finding_count"], 1);

    // The report is read-only and bounded: no snapshot, revision or history
    // change, and a second identical request is byte identical.
    assert_eq!(
        animator.motion_report_json(&request.to_string()),
        animator.motion_report_json(&request.to_string())
    );
    assert_eq!(parse(&animator.snapshot_json()), before);
    assert_eq!(animator.revision(), 0.0);
}

#[test]
fn motion_report_uses_real_mesh_and_support_evidence_when_asked() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(MOTION_REPORT_JSON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let absent = parse(
        &animator
            .motion_report_json(r#"{"clip":"sway","pose":null,"skin":"default","sample_count":5}"#),
    );
    assert_eq!(absent["ok"], true, "{absent}");
    assert_eq!(absent["report"]["findings"].as_array().unwrap().len(), 0);
    assert_eq!(
        check_state(&absent["report"], "collisions"),
        "not_configured"
    );
    assert_eq!(check_state(&absent["report"], "balance"), "not_configured");

    let measured = parse(&animator.motion_report_json(
        r#"{"clip":"sway","pose":null,"skin":"default","sample_count":5,"collisions":true,"balance":true,"mesh":true}"#,
    ));
    assert_eq!(measured["ok"], true, "{measured}");
    let report = &measured["report"];
    assert_eq!(check_state(report, "collisions"), "measured");
    assert_eq!(check_state(report, "balance"), "measured");
    assert_eq!(check_state(report, "mesh_distortion"), "measured");
    let findings = report["findings"].as_array().unwrap();
    let collisions: Vec<&Value> = findings
        .iter()
        .filter(|finding| finding["check"] == "collisions")
        .collect();
    assert_eq!(collisions.len(), 5);
    assert_eq!(collisions[0]["kind"], "mesh_self_intersection");
    assert_eq!(collisions[0]["slot"], "body");
    assert_eq!(collisions[0]["attachment"], "skin");
    assert_eq!(collisions[0]["triangle"], 0);
    assert_eq!(collisions[0]["units"], "square_rig_units");
    assert_eq!(collisions[0]["uncertainty_s"], 0.25);
    let balance: Vec<&Value> = findings
        .iter()
        .filter(|finding| finding["check"] == "balance")
        .collect();
    assert_eq!(balance.len(), 4);
    assert_eq!(balance[0]["kind"], "balance_outside");
    // The aggregation normalizes a balance sample, which carries the measured
    // relation and margin rather than a node of its own.
    assert_eq!(balance[0]["node"], Value::Null);
    assert!(balance[0]["value"].as_f64().unwrap() < 0.0);

    assert_eq!(parse(&animator.snapshot_json()), before);
    assert_eq!(animator.revision(), 0.0);
}

#[test]
fn motion_report_rejects_invalid_members_without_writing() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_ron(STYLIZED_RON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let bad_rate = parse(&animator.motion_report_json(
        r#"{"clip":"idle_breath","pose":null,"skin":"bench","sample_count":65,"frame_rate":0.0}"#,
    ));
    assert_eq!(bad_rate["ok"], false);
    assert_eq!(bad_rate["error"]["code"], "report_error");
    assert_eq!(bad_rate["error"]["kind"], "invalid_frame_rate");

    let bad_ratio = parse(&animator.motion_report_json(
        r#"{"clip":"idle_breath","pose":null,"skin":"bench","sample_count":65,"arc_corner_ratio":1.5}"#,
    ));
    assert_eq!(bad_ratio["error"]["code"], "report_error");
    assert_eq!(bad_ratio["error"]["kind"], "invalid_arc_corner_ratio");

    let bad_exception = parse(&animator.motion_report_json(
        r#"{"clip":"idle_breath","pose":null,"skin":"bench","sample_count":65,"exceptions":[{"check":"loop","from_s":1.0,"to_s":0.0,"reason":"x"}]}"#,
    ));
    assert_eq!(bad_exception["error"]["code"], "report_error");
    assert_eq!(bad_exception["error"]["kind"], "invalid_exception");

    let unknown = parse(&animator.motion_report_json(
        r#"{"clip":"idle_breath","pose":null,"skin":"bench","sample_count":65,"invented":true}"#,
    ));
    assert_eq!(unknown["error"]["code"], "parse_error");

    let stale = parse(&animator.motion_report_json(
        r#"{"clip":"idle_breath","pose":null,"skin":"bench","sample_count":65,"base_revision":3}"#,
    ));
    assert_eq!(stale["error"]["code"], "stale_revision");

    assert_eq!(parse(&animator.snapshot_json()), before);
    assert_eq!(animator.revision(), 0.0);
}

/// Sample one node's world through the adapter's `sample_json` envelope.
fn sampled_world(
    animator: &AnimatorWasm,
    skin: &str,
    node: &str,
    clip: Option<&str>,
    time_s: f64,
) -> Value {
    let request = match clip {
        Some(clip) => format!(r#"{{"clip":"{clip}","skin":"{skin}","time_s":{time_s}}}"#),
        None => format!(r#"{{"skin":"{skin}","time_s":{time_s}}}"#),
    };
    let sample = parse(&animator.sample_json(&request));
    assert_eq!(sample["ok"], true, "{sample}");
    sample["sample"]["nodes"]
        .as_array()
        .expect("nodes sample")
        .iter()
        .find(|entry| entry["id"] == node)
        .unwrap_or_else(|| panic!("node {node} sampled"))["world"]
        .clone()
}

/// Apply one command envelope at `base_revision` through the adapter.
fn apply_command(animator: &mut AnimatorWasm, base_revision: f64, command: &str) -> Value {
    parse(&animator.apply_command_json(&format!(
        r#"{{"base_revision":{base_revision},"command":{command}}}"#
    )))
}

/// Apply one command envelope at the adapter's current revision.
fn apply_next(animator: &mut AnimatorWasm, command: &str) -> Value {
    let base_revision = animator.revision();
    apply_command(animator, base_revision, command)
}

/// Undo the last accepted edit at the adapter's current revision.
fn undo_next(animator: &mut AnimatorWasm) -> Value {
    let base_revision = animator.revision();
    parse(&animator.undo(base_revision))
}

fn assert_affine_close(actual: &Value, expected: &Value, context: &str) {
    for field in ["m11", "m12", "m21", "m22", "tx", "ty"] {
        let a = actual[field].as_f64().expect("affine member");
        let b = expected[field].as_f64().expect("affine member");
        let tolerance = 1e-9 * (1.0 + a.abs().max(b.abs()));
        assert!((a - b).abs() <= tolerance, "{context}: {field} {a} != {b}");
    }
}

#[test]
fn skeleton_command_contract_reaches_the_adapter_atomically() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(ORBIT_JSON))["ok"], true);
    let empty = parse(&animator.snapshot_json())["document"].clone();

    // `set_node_pose` with `keep_world` re-solves the child at the base pose
    // and inside the clip that animates an ancestor, under a transformed parent.
    let child_base = sampled_world(&animator, "orbit", "forearm.L", None, 0.0);
    let child_wave = sampled_world(&animator, "orbit", "forearm.L", Some("wave"), 0.25);
    let pose = apply_next(
        &mut animator,
        r#"{"type":"set_node_pose","node":"upper_arm.L","local":{"translation":{"x":-47.0,"y":60.0},"rotation_rad":-0.2,"scale":{"x":1.0,"y":1.0}},"keep_world":true}"#,
    );
    assert_eq!(pose["ok"], true, "{pose}");
    assert_eq!(pose["revision"], 1);
    assert_affine_close(
        &sampled_world(&animator, "orbit", "forearm.L", None, 0.0),
        &child_base,
        "keep_world pose base",
    );
    assert_affine_close(
        &sampled_world(&animator, "orbit", "forearm.L", Some("wave"), 0.25),
        &child_wave,
        "keep_world pose clip",
    );
    let undone = undo_next(&mut animator);
    assert_eq!(undone["ok"], true, "{undone}");
    assert_eq!(parse(&animator.snapshot_json())["document"], empty);

    // An explicit `null` clears the authored length, while an omitted value
    // leaves it byte-identical through the same generated module.
    let length_of = |document: &Value| {
        document["skeleton"]["nodes"]
            .as_array()
            .expect("nodes")
            .iter()
            .find(|entry| entry["id"] == "upper_arm.L")
            .expect("upper arm")["length"]
            .clone()
    };
    let original_length = length_of(&empty);
    let omitted = apply_next(
        &mut animator,
        r#"{"type":"set_node_pose","node":"upper_arm.L"}"#,
    );
    assert_eq!(omitted["ok"], true, "{omitted}");
    assert_eq!(
        length_of(&parse(&animator.snapshot_json())["document"].clone()),
        original_length,
        "an omitted length leaves the authored value"
    );
    let cleared = apply_next(
        &mut animator,
        r#"{"type":"set_node_pose","node":"upper_arm.L","length":null}"#,
    );
    assert_eq!(cleared["ok"], true, "{cleared}");
    assert!(
        length_of(&parse(&animator.snapshot_json())["document"].clone()).is_null(),
        "an explicit null clears the authored length"
    );
    assert_eq!(undo_next(&mut animator)["ok"], true);
    assert_eq!(undo_next(&mut animator)["ok"], true);
    assert_eq!(parse(&animator.snapshot_json())["document"], empty);

    // `set_node_parent` with `keep_world` compensates the moved subtree under a
    // rotated new parent at every reference frame.
    let mover_base = sampled_world(&animator, "orbit", "forearm.L", None, 0.0);
    let mover_wave = sampled_world(&animator, "orbit", "forearm.L", Some("wave"), 0.5);
    let reparent = apply_next(
        &mut animator,
        r#"{"type":"set_node_parent","node":"forearm.L","parent":"upper_arm.R","keep_world":true}"#,
    );
    assert_eq!(reparent["ok"], true, "{reparent}");
    assert_affine_close(
        &sampled_world(&animator, "orbit", "forearm.L", None, 0.0),
        &mover_base,
        "keep_world reparent base",
    );
    assert_affine_close(
        &sampled_world(&animator, "orbit", "forearm.L", Some("wave"), 0.5),
        &mover_wave,
        "keep_world reparent clip",
    );
    assert_eq!(undo_next(&mut animator)["ok"], true);
    assert_eq!(parse(&animator.snapshot_json())["document"], empty);

    // `add_node` places one joint under an existing parent in one revision.
    let added = apply_next(
        &mut animator,
        r#"{"type":"add_node","id":"finger.L","name":"Finger","parent":"upper_arm.L","local":{"translation":{"x":0.0,"y":-40.0},"rotation_rad":0.0,"scale":{"x":1.0,"y":1.0}},"length":4.0}"#,
    );
    assert_eq!(added["ok"], true, "{added}");
    let document = parse(&animator.snapshot_json())["document"].clone();
    let finger = document["skeleton"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == "finger.L")
        .expect("added joint");
    assert_eq!(finger["parent"], "upper_arm.L");
    assert_eq!(finger["length"], 4.0);
    assert_eq!(undo_next(&mut animator)["ok"], true);
    assert_eq!(parse(&animator.snapshot_json())["document"], empty);

    // `set_attachment_pivot` moves only one attachment's artwork.
    let pivot = apply_next(
        &mut animator,
        r#"{"type":"set_attachment_pivot","slot":"slot.upper_arm.L","attachment":"orbit.upper_arm.L","pivot":{"offset":{"x":4.0,"y":5.0},"rotation_rad":0.2}}"#,
    );
    assert_eq!(pivot["ok"], true, "{pivot}");
    let document = parse(&animator.snapshot_json())["document"].clone();
    assert_eq!(document["skeleton"], empty["skeleton"]);
    assert_eq!(
        document["skins"][0]["slots"][4]["attachments"][0]["pivot"],
        serde_json::json!({"offset":{"x":4.0,"y":5.0},"rotation_rad":0.2})
    );
    assert_eq!(undo_next(&mut animator)["ok"], true);
    assert_eq!(parse(&animator.snapshot_json())["document"], empty);

    // A locked bone refuses the edit and leaves revision and history untouched.
    let locked = apply_next(
        &mut animator,
        r#"{"type":"set_locked_bones","nodes":["upper_arm.L"]}"#,
    );
    assert_eq!(locked["ok"], true, "{locked}");
    let before_refusal = parse(&animator.snapshot_json());
    let refused = apply_next(
        &mut animator,
        r#"{"type":"set_node_pose","node":"upper_arm.L","local":{"translation":{"x":0.0,"y":0.0},"rotation_rad":0.0,"scale":{"x":1.0,"y":1.0}}}"#,
    );
    assert_eq!(refused["ok"], false);
    assert_eq!(refused["error"]["code"], "invalid_argument");
    assert_eq!(parse(&animator.snapshot_json()), before_refusal);
    assert_eq!(undo_next(&mut animator)["ok"], true);
    assert_eq!(parse(&animator.snapshot_json())["document"], empty);
}

#[test]
fn slot_default_attachment_contract_reaches_the_adapter() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_json(RIG_JSON))["ok"], true);
    let empty = parse(&animator.snapshot_json())["document"].clone();
    let selected = apply_next(
        &mut animator,
        r#"{"type":"set_slot_default_attachment","slot":"arm_slot","attachment":"hand_circle"}"#,
    );
    assert_eq!(selected["ok"], true, "{selected}");
    let document = parse(&animator.snapshot_json())["document"].clone();
    let slot = document["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == "arm_slot")
        .expect("slot exists");
    assert_eq!(slot["default_attachment"], "hand_circle");
    assert_eq!(document["skins"], empty["skins"]);
    assert_eq!(document["skeleton"], empty["skeleton"]);
    assert_eq!(undo_next(&mut animator)["ok"], true);
    assert_eq!(parse(&animator.snapshot_json())["document"], empty);
}

/// Fixture shared with the runtime regression, so the adapter parity check
/// measures the same pose defects as the shared layer.
const POSE_DEFECT_RON: &str =
    include_str!("../../../mcp/tests/fixtures/mesh-defects/defect_mesh.ron");

#[test]
fn pose_diagnostics_are_read_only_typed_and_match_the_shared_runtime() {
    let mut animator = AnimatorWasm::new();
    assert_eq!(parse(&animator.load_ron(POSE_DEFECT_RON))["ok"], true);
    let before = parse(&animator.snapshot_json());

    let request = serde_json::json!({
        "clip": "gap_open",
        "pose": null,
        "skin": "default",
        "sample_count": 3,
        "clipping": true,
    });
    let observed = parse(&animator.pose_diagnostics_json(&request.to_string()));
    assert_eq!(observed["ok"], true, "{observed}");
    assert_eq!(observed["revision"], 0);
    assert_eq!(observed["report"]["clip"], "gap_open");
    assert_eq!(observed["report"]["sample_count"], 3);
    assert_eq!(observed["report"]["samples_evaluated"], 3);

    // Parity: the adapter report is exactly the shared runtime report for the
    // same serialized request, so the adapter adds no geometry of its own.
    let document = AnimDocument::from_ron(POSE_DEFECT_RON).expect("fixture parses");
    let runtime_request: avengine_animator_runtime::PoseDiagnosticRequest =
        serde_json::from_value(request).expect("request deserializes");
    let expected = avengine_animator_runtime::diagnose_pose_defects(&document, &runtime_request)
        .expect("runtime diagnostics run");
    assert_eq!(
        observed["report"],
        serde_json::to_value(&expected).expect("report serializes")
    );

    // Typed runtime failures keep the shared `kind` and its fields.
    let unknown = parse(&animator.pose_diagnostics_json(
        r#"{"clip":"missing","pose":null,"skin":"default","sample_count":3}"#,
    ));
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["error"]["code"], "pose_error");
    assert_eq!(unknown["error"]["kind"], "unknown_clip");
    assert_eq!(unknown["error"]["clip"], "missing");

    let skin = parse(&animator.pose_diagnostics_json(
        r#"{"clip":"gap_open","pose":null,"skin":"missing","sample_count":3}"#,
    ));
    assert_eq!(skin["error"]["kind"], "unknown_skin");
    let pose = parse(&animator.pose_diagnostics_json(
        r#"{"clip":"gap_open","pose":"missing","skin":"default","sample_count":3}"#,
    ));
    assert_eq!(pose["error"]["kind"], "unknown_pose");
    let bounds = parse(&animator.pose_diagnostics_json(
        r#"{"clip":"gap_open","pose":null,"skin":"default","sample_count":0}"#,
    ));
    assert_eq!(bounds["error"]["kind"], "invalid_sample_count");
    assert_eq!(bounds["error"]["min_samples"], 1);
    assert_eq!(bounds["error"]["max_samples"], 512);
    let threshold = parse(&animator.pose_diagnostics_json(
        r#"{"clip":"gap_open","pose":null,"skin":"default","sample_count":3,
               "thresholds":{"max_gap_units":-1.0}}"#,
    ));
    assert_eq!(threshold["error"]["code"], "pose_error");
    assert_eq!(threshold["error"]["kind"], "invalid_threshold");

    // The request is exactly the runtime one: unknown fields and malformed
    // input are parse errors, and a call without a document is not_loaded.
    let unknown_field = parse(&animator.pose_diagnostics_json(
        r#"{"clip":"gap_open","pose":null,"skin":"default","sample_count":3,"base_revision":0}"#,
    ));
    assert_eq!(unknown_field["error"]["code"], "parse_error");
    let malformed = parse(&animator.pose_diagnostics_json("not json"));
    assert_eq!(malformed["error"]["code"], "parse_error");
    let not_loaded = parse(&AnimatorWasm::new().pose_diagnostics_json("{}"));
    assert_eq!(not_loaded["error"]["code"], "not_loaded");

    // Findings stay bounded by the runtime limit and carry their sample time.
    let overlap = parse(&animator.pose_diagnostics_json(
        r#"{"clip":"clip_overlap","pose":null,"skin":"default","sample_count":64}"#,
    ));
    assert_eq!(overlap["ok"], true, "{overlap}");
    let findings = overlap["report"]["findings"]
        .as_array()
        .expect("findings array");
    assert!(!findings.is_empty());
    assert!(findings.len() <= avengine_animator_runtime::MAX_POSE_DIAGNOSTIC_FINDINGS);
    assert!(findings.iter().all(|finding| finding["time_s"].is_number()));

    assert_eq!(animator.revision(), 0.0);
    assert_eq!(parse(&animator.snapshot_json()), before);
}
