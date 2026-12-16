use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};

use serde_json::{Value, json};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const RON_FIXTURE: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

struct Client {
    child: Child,
    stdin: Option<ChildStdin>,
    reader: BufReader<std::process::ChildStdout>,
}

impl Client {
    fn spawn() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_avengine-animator-mcp"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn animator MCP server");
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        Self {
            child,
            stdin: Some(stdin),
            reader: BufReader::new(stdout),
        }
    }

    fn send_raw(&mut self, line: &str) {
        let stdin = self.stdin.as_mut().expect("stdin still open");
        stdin.write_all(line.as_bytes()).unwrap();
        stdin.write_all(b"\n").unwrap();
        stdin.flush().unwrap();
    }

    fn recv(&mut self) -> Option<Value> {
        let mut line = String::new();
        let read = self.reader.read_line(&mut line).unwrap();
        if read == 0 {
            return None;
        }
        Some(serde_json::from_str(&line).expect("server response is one JSON line"))
    }

    fn send(&mut self, message: &Value) -> Value {
        self.send_raw(&serde_json::to_string(message).unwrap());
        self.recv().expect("server response before EOF")
    }

    fn notify(&mut self, message: &Value) {
        self.send_raw(&serde_json::to_string(message).unwrap());
    }

    fn close_and_wait(mut self) -> (ExitStatus, String, String) {
        drop(self.stdin.take());
        let mut rest = String::new();
        self.reader.read_to_string(&mut rest).unwrap();
        let status = self.child.wait().unwrap();
        let mut stderr = String::new();
        if let Some(mut handle) = self.child.stderr.take() {
            handle.read_to_string(&mut stderr).unwrap();
        }
        (status, rest, stderr)
    }
}

fn initialize(client: &mut Client) {
    let response = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": { "name": "mcp-protocol-test", "version": "1.0" }
        }
    }));
    assert_eq!(response["id"], json!(1));
    assert_eq!(response["result"]["protocolVersion"], json!("2025-06-18"));
    assert!(response["result"]["capabilities"]["tools"].is_object());
    assert_eq!(
        response["result"]["serverInfo"]["name"],
        json!("avengine-animator-mcp")
    );
    assert!(response["result"]["serverInfo"]["version"].is_string());

    client.notify(&json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized",
        "params": {}
    }));
}

fn tool_names(client: &mut Client) -> Vec<String> {
    let response = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list",
        "params": {}
    }));
    assert_eq!(response["id"], json!(2));
    response["result"]["tools"]
        .as_array()
        .expect("tools array")
        .iter()
        .map(|tool| tool["name"].as_str().expect("tool name").to_owned())
        .collect()
}

fn call_tool(client: &mut Client, id: u64, name: &str, args: Value) -> (Value, bool) {
    let response = client.send(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": name, "arguments": args }
    }));
    assert_eq!(response["id"], json!(id));
    assert!(
        response.get("error").is_none(),
        "tool call returned JSON-RPC error: {response}"
    );
    let result = &response["result"];
    let is_error = result["isError"].as_bool().expect("isError bool");
    let text = result["content"][0]["text"]
        .as_str()
        .expect("tool result text");
    let envelope: Value = serde_json::from_str(text).expect("tool result text is JSON");
    (envelope, is_error)
}

#[test]
fn initialize_tools_and_orbit_session_lifecycle() {
    let mut client = Client::spawn();
    initialize(&mut client);
    let names = tool_names(&mut client);
    assert_eq!(
        names,
        vec![
            "animator_open",
            "animator_inspect",
            "animator_apply",
            "animator_undo",
            "animator_redo",
            "animator_sample",
            "animator_analyze",
            "animator_export",
            "animator_generate",
        ]
    );

    let (opened, is_error) = call_tool(
        &mut client,
        3,
        "animator_open",
        json!({ "content": ORBIT_JSON }),
    );
    assert!(!is_error, "open failed: {opened}");
    assert_eq!(opened["ok"], json!(true));
    assert_eq!(opened["revision"], json!(0));
    assert_eq!(opened["format"], json!("json"));
    assert_eq!(opened["summary"]["name"], json!("Orbit"));
    assert_eq!(opened["summary"]["node_count"], json!(12));
    assert_eq!(opened["summary"]["clip_ids"], json!(["wave"]));
    assert!(opened.get("document").is_none());

    let (summary, is_error) = call_tool(
        &mut client,
        4,
        "animator_inspect",
        json!({}),
    );
    assert!(!is_error);
    assert_eq!(summary["revision"], json!(0));
    assert_eq!(summary["summary"]["default_skin"], json!("orbit"));

    let (snapshot, is_error) = call_tool(
        &mut client,
        5,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert!(!is_error);
    assert_eq!(snapshot["revision"], json!(0));
    assert_eq!(snapshot["document"]["name"], json!("Orbit"));
    assert_eq!(snapshot["document"]["clips"][0]["id"], json!("wave"));

    let (sampled, is_error) = call_tool(
        &mut client,
        6,
        "animator_sample",
        json!({
            "clip": "wave",
            "pose": null,
            "skin": "orbit",
            "time_s": 0.5,
            "nodes": ["upper_arm.L", "forearm.L"]
        }),
    );
    assert!(!is_error, "sample failed: {sampled}");
    assert_eq!(sampled["revision"], json!(0));
    let sampled_nodes = sampled["sample"]["nodes"].as_array().expect("nodes array");
    assert_eq!(sampled_nodes.len(), 2);
    assert_eq!(sampled_nodes[0]["id"], json!("upper_arm.L"));
    assert_eq!(sampled_nodes[1]["id"], json!("forearm.L"));
    assert_eq!(sampled["sample"]["slots"].as_array().unwrap().len(), 11);

    let (filtered_error, is_error) = call_tool(
        &mut client,
        7,
        "animator_sample",
        json!({
            "clip": "wave",
            "skin": "orbit",
            "time_s": 0.5,
            "nodes": ["missing_node"]
        }),
    );
    assert!(is_error);
    assert_eq!(filtered_error["ok"], json!(false));
    assert_eq!(filtered_error["revision"], json!(0));
    assert_eq!(filtered_error["error"]["code"], json!("unknown_id"));

    let (ron_opened, is_error) = call_tool(
        &mut client,
        8,
        "animator_open",
        json!({ "content": RON_FIXTURE }),
    );
    assert!(!is_error, "RON open failed: {ron_opened}");
    assert_eq!(ron_opened["format"], json!("ron"));
    assert_eq!(ron_opened["summary"]["name"], json!("geometric_rig_v1"));

    // The RON fixture has an active IK constraint; sampling solves it.
    let (sample_ok, is_error) = call_tool(
        &mut client,
        9,
        "animator_sample",
        json!({ "clip": "idle", "skin": "default", "time_s": 0.0 }),
    );
    assert!(!is_error, "fixture IK sample failed: {sample_ok}");
    assert_eq!(sample_ok["ok"], json!(true));
    assert_eq!(sample_ok["revision"], json!(0));
    let fixture_nodes = sample_ok["sample"]["nodes"]
        .as_array()
        .expect("fixture nodes array");
    let arm = fixture_nodes
        .iter()
        .find(|node| node["id"] == json!("arm"))
        .expect("arm node");
    let target = fixture_nodes
        .iter()
        .find(|node| node["id"] == json!("ik_target"))
        .expect("ik_target node");
    let arm_world = &arm["world"];
    // Fixture arm length is 1.2 rig units along the arm local +X axis.
    let tip_x = arm_world["tx"].as_f64().unwrap() + arm_world["m11"].as_f64().unwrap() * 1.2;
    let tip_y = arm_world["ty"].as_f64().unwrap() + arm_world["m21"].as_f64().unwrap() * 1.2;
    let target_x = target["world"]["tx"].as_f64().unwrap();
    let target_y = target["world"]["ty"].as_f64().unwrap();
    let error = (tip_x - target_x).hypot(tip_y - target_y);
    // Fixture geometry is (0, 1.5) base, (0.75, 0.25) elbow offset, 1.2 arm
    // length, target (1.5, 0.5), pole (0.5, 2.0), 8 iterations, tolerance 0.001.
    // Assert geometric target accuracy rather than pinned incomplete-CCD.
    assert!(
        error <= 0.001,
        "arm tip ({tip_x}, {tip_y}) missed fixture target ({target_x}, {target_y}) by {error}"
    );
    let body_rotation = fixture_nodes
        .iter()
        .find(|node| node["id"] == json!("body"))
        .expect("body node")["local"]["rotation_rad"]
        .as_f64()
        .unwrap();
    let arm_rotation = arm["local"]["rotation_rad"].as_f64().unwrap();
    assert!(
        body_rotation.abs() > 1e-6 || arm_rotation.abs() > 1e-6,
        "active IK must change the sampled chain locals from rest"
    );

    let (status, rest, stderr) = client.close_and_wait();
    assert!(status.success(), "server exit status: {status} stderr: {stderr}");
    assert!(rest.is_empty(), "unexpected trailing stdout: {rest}");
}

#[test]
fn stale_batch_rollback_undo_redo_and_export_reimport() {
    let mut client = Client::spawn();
    initialize(&mut client);

    let (opened, _) = call_tool(
        &mut client,
        3,
        "animator_open",
        json!({ "content": ORBIT_JSON }),
    );
    assert_eq!(opened["revision"], json!(0));

    // Stale request reports expected/actual and leaves revision unchanged.
    let (stale, is_error) = call_tool(
        &mut client,
        4,
        "animator_apply",
        json!({
            "base_revision": 1,
            "command": {
                "type": "set_keyframe",
                "clip": "wave",
                "node": "upper_arm.L",
                "channel": "rotation",
                "time_s": 0.25,
                "value": 0.5,
                "interpolation": { "mode": "linear" }
            }
        }),
    );
    assert!(is_error);
    assert_eq!(stale["ok"], json!(false));
    assert_eq!(stale["revision"], json!(0));
    assert_eq!(stale["error"]["code"], json!("stale_revision"));
    assert_eq!(stale["error"]["expected"], json!(1));
    assert_eq!(stale["error"]["actual"], json!(0));

    // Atomic batch succeeds as revision 1 (two commands, one revision).
    let (batched, is_error) = call_tool(
        &mut client,
        5,
        "animator_apply",
        json!({
            "base_revision": 0,
            "commands": [
                {
                    "type": "set_keyframe",
                    "clip": "wave",
                    "node": "upper_arm.L",
                    "channel": "rotation",
                    "time_s": 0.25,
                    "value": 0.5,
                    "interpolation": { "mode": "linear" }
                },
                {
                    "type": "set_keyframe",
                    "clip": "wave",
                    "node": "upper_arm.L",
                    "channel": "rotation",
                    "time_s": 0.75,
                    "value": -0.25,
                    "interpolation": { "mode": "stepped" }
                }
            ]
        }),
    );
    assert!(!is_error, "batch apply failed: {batched}");
    assert_eq!(batched, json!({ "ok": true, "revision": 1 }));

    let (after_batch, _) = call_tool(
        &mut client,
        6,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_batch["revision"], json!(1));
    let after_batch_doc = after_batch["document"].clone();

    // Failed batch rolls back the valid first command and unchanged revision.
    let (rolled_back, is_error) = call_tool(
        &mut client,
        7,
        "animator_apply",
        json!({
            "base_revision": 1,
            "commands": [
                {
                    "type": "set_keyframe",
                    "clip": "wave",
                    "node": "forearm.L",
                    "channel": "rotation",
                    "time_s": 0.25,
                    "value": 0.1,
                    "interpolation": { "mode": "linear" }
                },
                {
                    "type": "remove_keyframe",
                    "clip": "wave",
                    "node": "forearm.L",
                    "channel": "rotation",
                    "time_s": 9.99
                }
            ]
        }),
    );
    assert!(is_error);
    assert_eq!(rolled_back["ok"], json!(false));
    assert_eq!(rolled_back["revision"], json!(1));
    assert_eq!(rolled_back["error"]["code"], json!("unknown_id"));

    let (after_rollback, _) = call_tool(
        &mut client,
        8,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_rollback["revision"], json!(1));
    assert_eq!(after_rollback["document"], after_batch_doc);

    // Undo restores revision 0 content under monotonic revision 2.
    let (undone, is_error) = call_tool(
        &mut client,
        9,
        "animator_undo",
        json!({ "base_revision": 1 }),
    );
    assert!(!is_error);
    assert_eq!(undone, json!({ "ok": true, "revision": 2 }));
    let (after_undo, _) = call_tool(
        &mut client,
        10,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_undo["revision"], json!(2));
    assert_eq!(after_undo["document"]["name"], json!("Orbit"));
    let undo_upper_arm = after_undo["document"]["clips"][0]["transform_tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|track| track["node"] == json!("upper_arm.L"))
        .unwrap();
    assert!(
        undo_upper_arm["rotation"]
            .as_array()
            .unwrap()
            .iter()
            .all(|key| key["time_s"] != json!(0.25))
    );

    // Redo restores the batch content under revision 3.
    let (redone, is_error) = call_tool(
        &mut client,
        11,
        "animator_redo",
        json!({ "base_revision": 2 }),
    );
    assert!(!is_error);
    assert_eq!(redone, json!({ "ok": true, "revision": 3 }));
    let (after_redo, _) = call_tool(
        &mut client,
        12,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_redo["revision"], json!(3));
    assert_eq!(after_redo["document"], after_batch_doc);

    // Stale undo fails with canonical envelope.
    let (stale_undo, is_error) = call_tool(
        &mut client,
        13,
        "animator_undo",
        json!({ "base_revision": 2 }),
    );
    assert!(is_error);
    assert_eq!(stale_undo["error"]["code"], json!("stale_revision"));
    assert_eq!(stale_undo["revision"], json!(3));

    // Export RON and JSON by content, then reimport each into the session.
    let (ron_export, is_error) = call_tool(
        &mut client,
        14,
        "animator_export",
        json!({ "format": "ron" }),
    );
    assert!(!is_error);
    assert_eq!(ron_export["revision"], json!(3));
    assert_eq!(ron_export["format"], json!("ron"));
    let ron_content = ron_export["document"].as_str().expect("RON content");

    let (json_export, is_error) = call_tool(
        &mut client,
        15,
        "animator_export",
        json!({ "format": "json" }),
    );
    assert!(!is_error);
    assert_eq!(json_export["format"], json!("json"));
    let json_content = json_export["document"].as_str().expect("JSON content");

    let (reimported_ron, is_error) = call_tool(
        &mut client,
        16,
        "animator_open",
        json!({ "content": ron_content }),
    );
    assert!(!is_error, "RON reimport failed: {reimported_ron}");
    assert_eq!(reimported_ron["format"], json!("ron"));
    assert_eq!(reimported_ron["revision"], json!(0));
    let (snapshot_ron, _) = call_tool(
        &mut client,
        17,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(snapshot_ron["document"], after_batch_doc);

    let (reimported_json, is_error) = call_tool(
        &mut client,
        18,
        "animator_open",
        json!({ "content": json_content }),
    );
    assert!(!is_error, "JSON reimport failed: {reimported_json}");
    assert_eq!(reimported_json["format"], json!("json"));
    let (snapshot_json, _) = call_tool(
        &mut client,
        19,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(snapshot_json["document"], after_batch_doc);

    let (status, rest, stderr) = client.close_and_wait();
    assert!(status.success(), "server exit status: {status} stderr: {stderr}");
    assert!(rest.is_empty());
}

#[test]
fn analyze_summary_full_reports_errors_and_preserves_history() {
    let mut client = Client::spawn();
    initialize(&mut client);
    let (opened, is_error) = call_tool(
        &mut client,
        3,
        "animator_open",
        json!({ "content": ORBIT_JSON }),
    );
    assert!(!is_error, "open failed: {opened}");

    let analyze_args = json!({
        "clip": "wave",
        "skin": "orbit",
        "sample_count": 9,
        "contact_windows": [
            { "node": "forearm.R", "start_s": 0, "end_s": 1, "max_slide_units": 0 }
        ],
        "joint_limits": [
            { "node": "forearm.R", "min_rad": -0.01, "max_rad": 0.01 }
        ]
    });
    let (summary, is_error) = call_tool(
        &mut client,
        4,
        "animator_analyze",
        analyze_args.clone(),
    );
    assert!(!is_error, "analyze summary failed: {summary}");
    assert_eq!(summary["ok"], json!(true));
    assert_eq!(summary["revision"], json!(0));
    assert!(summary.get("report").is_none());
    let compact = &summary["summary"];
    assert_eq!(compact["clip"], json!("wave"));
    assert_eq!(compact["looping"], json!(true));
    assert_eq!(compact["duration_s"], json!(2.0));
    assert_eq!(compact["sample_count"], json!(9));
    assert_eq!(compact["sample_dt_s"], json!(0.25));
    assert_eq!(compact["samples_evaluated"], json!(11));
    assert_eq!(compact["node_count"], json!(12));
    assert_eq!(compact["loop_gap_count"], json!(12));
    assert_eq!(compact["contact_count"], json!(1));
    assert_eq!(compact["contact_exceeded_count"], json!(1));
    assert_eq!(compact["joint_limit_count"], json!(1));
    assert_eq!(compact["joint_limit_violated_count"], json!(1));
    assert!(compact["velocity_peak"]["units_per_s"].as_f64().unwrap() > 0.0);
    assert!(
        compact["acceleration_peak"]["units_per_s2"]
            .as_f64()
            .unwrap()
            >= 0.0
    );
    assert!(compact["max_loop_gap"]["world_rotation_rad"].is_number());
    assert_eq!(compact["max_contact_slide"]["node"], json!("forearm.R"));
    assert_eq!(compact["max_contact_slide"]["exceeds_tolerance"], json!(true));
    assert!(compact["max_contact_slide"]["max_slide_units"].as_f64().unwrap() > 0.0);
    assert_eq!(compact["max_joint_deviation"]["violated"], json!(true));
    assert!(compact["max_joint_deviation"]["max_deviation_rad"].as_f64().unwrap() > 0.0);

    let mut full_args = analyze_args.clone();
    full_args["mode"] = json!("full");
    let (full, is_error) = call_tool(&mut client, 5, "animator_analyze", full_args);
    assert!(!is_error, "analyze full failed: {full}");
    assert_eq!(full["ok"], json!(true));
    assert_eq!(full["revision"], json!(0));
    assert!(full.get("summary").is_none());
    let report = &full["report"];
    assert_eq!(report["nodes"].as_array().unwrap().len(), 12);
    assert_eq!(report["samples_evaluated"], json!(11));
    let head = report["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["node"] == json!("head"))
        .expect("head diagnostic");
    assert!(head["velocity_peak_units_per_s"].as_f64().unwrap() > 0.0);
    assert!(head["loop_gap"].is_object());
    let contact = &report["contacts"][0];
    assert_eq!(contact["node"], json!("forearm.R"));
    assert_eq!(contact["tolerance_units"], json!(0.0));
    assert_eq!(contact["exceeds_tolerance"], json!(true));
    assert!(contact["max_slide_units"].as_f64().unwrap() > 0.0);
    let limit = &report["joint_limits"][0];
    assert_eq!(limit["violated"], json!(true));
    assert!(limit["max_deviation_rad"].as_f64().unwrap() > 0.0);
    assert!(limit["worst_angle_rad"].as_f64().unwrap() > 0.01);

    // Optional base_revision guard succeeds on the current revision and rejects
    // stale, negative, fractional or non-numeric values without changing state.
    let mut guarded_args = analyze_args.clone();
    guarded_args["base_revision"] = json!(0);
    let (guarded, is_error) = call_tool(&mut client, 6, "animator_analyze", guarded_args);
    assert!(!is_error, "guarded analyze failed: {guarded}");
    assert_eq!(guarded["revision"], json!(0));
    for (id, value, expected_code) in [
        (7, json!(7), "stale_revision"),
        (8, json!(-1), "invalid_argument"),
        (9, json!(1.5), "invalid_argument"),
        (10, json!("0"), "parse_error"),
    ] {
        let mut bad = analyze_args.clone();
        bad["base_revision"] = value;
        let (failure, is_error) = call_tool(&mut client, id, "animator_analyze", bad);
        assert!(is_error, "expected failure for base_revision: {failure}");
        assert_eq!(failure["revision"], json!(0));
        assert_eq!(failure["error"]["code"], json!(expected_code));
        if expected_code == "stale_revision" {
            assert_eq!(failure["error"]["expected"], json!(7));
            assert_eq!(failure["error"]["actual"], json!(0));
        }
    }

    // Runtime motion failures keep their structured fields.
    for (id, args, kind) in [
        (
            11,
            json!({ "clip": "wave", "skin": "orbit", "sample_count": 2 }),
            "invalid_sample_count",
        ),
        (
            12,
            json!({
                "clip": "wave",
                "skin": "orbit",
                "sample_count": 4095,
                "contact_windows": [
                    { "node": "forearm.R", "start_s": 0, "end_s": 0.5, "max_slide_units": null }
                ]
            }),
            "sample_budget_exceeded",
        ),
        (
            13,
            json!({
                "clip": "wave",
                "skin": "orbit",
                "sample_count": 3,
                "contact_windows": [
                    { "node": "forearm.R", "start_s": 1, "end_s": 0.5, "max_slide_units": 0 }
                ]
            }),
            "invalid_contact_window",
        ),
        (
            14,
            json!({ "clip": "missing", "skin": "orbit", "sample_count": 3 }),
            "unknown_clip",
        ),
    ] {
        let (failure, is_error) = call_tool(&mut client, id, "animator_analyze", args);
        assert!(is_error, "expected motion error {kind}: {failure}");
        assert_eq!(failure["ok"], json!(false));
        assert_eq!(failure["revision"], json!(0));
        assert_eq!(failure["error"]["code"], json!("motion_error"));
        assert_eq!(failure["error"]["kind"], json!(kind));
        match kind {
            "invalid_sample_count" => {
                assert_eq!(failure["error"]["sample_count"], json!(2));
                assert_eq!(failure["error"]["min_samples"], json!(3));
                assert_eq!(failure["error"]["max_samples"], json!(4096));
            }
            "sample_budget_exceeded" => {
                assert_eq!(failure["error"]["required_samples"], json!(4097));
                assert_eq!(failure["error"]["max_samples"], json!(4096));
            }
            "invalid_contact_window" => {
                assert_eq!(failure["error"]["window_index"], json!(0));
            }
            "unknown_clip" => {
                assert_eq!(failure["error"]["clip"], json!("missing"));
            }
            _ => unreachable!(),
        }
    }
    let (parse_failure, is_error) = call_tool(
        &mut client,
        15,
        "animator_analyze",
        json!({ "clip": "wave", "skin": "orbit", "sample_count": 9, "mode": "verbose" }),
    );
    assert!(is_error);
    assert_eq!(parse_failure["error"]["code"], json!("parse_error"));
    assert_eq!(parse_failure["revision"], json!(0));

    // No diagnostic call changed the snapshot, revision or undo history.
    let (snapshot_before, _) = call_tool(&mut client, 16, "animator_inspect", json!({ "mode": "snapshot" }));
    assert_eq!(snapshot_before["revision"], json!(0));
    let (edit, is_error) = call_tool(
        &mut client,
        17,
        "animator_apply",
        json!({
            "base_revision": 0,
            "command": {
                "type": "set_keyframe",
                "clip": "wave",
                "node": "forearm.R",
                "channel": "rotation",
                "time_s": 0.75,
                "value": 0.5,
                "interpolation": { "mode": "linear" }
            }
        }),
    );
    assert!(!is_error, "edit failed: {edit}");
    assert_eq!(edit["revision"], json!(1));
    let after_edit_args = json!({
        "clip": "wave",
        "skin": "orbit",
        "sample_count": 3,
        "base_revision": 1,
        "mode": "full"
    });
    let (after_edit, is_error) = call_tool(&mut client, 18, "animator_analyze", after_edit_args);
    assert!(!is_error, "analyze after edit failed: {after_edit}");
    assert_eq!(after_edit["revision"], json!(1));
    let (snapshot_after, _) = call_tool(&mut client, 19, "animator_inspect", json!({ "mode": "snapshot" }));
    assert_eq!(snapshot_after["revision"], json!(1));
    let (stale_after_edit, is_error) = call_tool(
        &mut client,
        20,
        "animator_analyze",
        json!({ "clip": "wave", "skin": "orbit", "sample_count": 3, "base_revision": 0 }),
    );
    assert!(is_error);
    assert_eq!(stale_after_edit["error"]["code"], json!("stale_revision"));
    assert_eq!(stale_after_edit["error"]["expected"], json!(0));
    assert_eq!(stale_after_edit["error"]["actual"], json!(1));
    let (undone, is_error) = call_tool(&mut client, 21, "animator_undo", json!({ "base_revision": 1 }));
    assert!(!is_error);
    assert_eq!(undone["revision"], json!(2));
    let (after_undo, _) = call_tool(&mut client, 22, "animator_inspect", json!({ "mode": "snapshot" }));
    assert_eq!(after_undo["revision"], json!(2));
    assert_eq!(after_undo["document"], snapshot_before["document"]);

    let (status, rest, stderr) = client.close_and_wait();
    assert!(status.success(), "server exit status: {status} stderr: {stderr}");
    assert!(rest.is_empty(), "unexpected trailing stdout: {rest}");
}

#[test]
fn analyze_issue_thresholds_stay_optional_and_bounded_in_both_modes() {
    let mut client = Client::spawn();
    initialize(&mut client);
    let (opened, is_error) = call_tool(
        &mut client,
        3,
        "animator_open",
        json!({ "content": ORBIT_JSON }),
    );
    assert!(!is_error, "open failed: {opened}");

    // The published schema advertises thresholds as one optional object with
    // exactly the runtime member names, and keeps the previous required set.
    let listed = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 4,
        "method": "tools/list",
        "params": {}
    }));
    let analyze = listed["result"]["tools"]
        .as_array()
        .expect("tools array")
        .iter()
        .find(|tool| tool["name"] == json!("animator_analyze"))
        .expect("animator_analyze advertised");
    let schema = &analyze["inputSchema"];
    assert_eq!(schema["required"], json!(["clip", "skin", "sample_count"]));
    assert_eq!(schema["additionalProperties"], json!(false));
    let thresholds = &schema["properties"]["thresholds"];
    assert_eq!(thresholds["type"], json!("object"));
    assert_eq!(thresholds["additionalProperties"], json!(false));
    let mut members: Vec<&str> = thresholds["properties"]
        .as_object()
        .expect("threshold properties")
        .keys()
        .map(String::as_str)
        .collect();
    members.sort_unstable();
    assert_eq!(
        members,
        vec![
            "ground_nodes",
            "ground_y_units",
            "joint_break_units",
            "loop_gap_units",
            "loop_velocity_units_per_s",
            "rotation_rad_per_s",
            "speed_units_per_s",
        ]
    );

    // Old request shape, no thresholds and no contact tolerance: no findings,
    // and the summary carries four scalar counts instead of the finding list.
    let legacy = json!({ "clip": "wave", "skin": "orbit", "sample_count": 9 });
    let (summary, is_error) = call_tool(&mut client, 5, "animator_analyze", legacy.clone());
    assert!(!is_error, "legacy summary failed: {summary}");
    let compact = &summary["summary"];
    assert_eq!(compact["issue_count"], json!(0));
    assert_eq!(compact["issue_error_count"], json!(0));
    assert_eq!(compact["issue_warning_count"], json!(0));
    assert_eq!(compact["issues_truncated"], json!(false));
    assert!(
        compact.get("issues").is_none(),
        "summary must not carry findings: {compact}"
    );

    let mut legacy_full = legacy.clone();
    legacy_full["mode"] = json!("full");
    let (detailed, is_error) = call_tool(&mut client, 6, "animator_analyze", legacy_full);
    assert!(!is_error, "legacy full failed: {detailed}");
    assert_eq!(detailed["report"]["issues"], json!([]));
    assert_eq!(detailed["report"]["truncated"], json!(false));

    // An explicit contact tolerance is the only threshold-free finding.
    let mut contact_only = legacy.clone();
    contact_only["contact_windows"] = json!([
        { "node": "forearm.R", "start_s": 0, "end_s": 1, "max_slide_units": 0 }
    ]);
    let (contact_summary, is_error) =
        call_tool(&mut client, 7, "animator_analyze", contact_only);
    assert!(!is_error, "contact summary failed: {contact_summary}");
    assert_eq!(contact_summary["summary"]["issue_count"], json!(1));
    assert_eq!(contact_summary["summary"]["issue_error_count"], json!(1));
    assert_eq!(contact_summary["summary"]["issue_warning_count"], json!(0));
    assert_eq!(contact_summary["summary"]["issues_truncated"], json!(false));

    // Exact runtime member names reach the runtime and produce findings.
    let mut thresholded = legacy.clone();
    thresholded["thresholds"] = json!({
        "joint_break_units": 0.0,
        "loop_gap_units": 0.0,
        "loop_velocity_units_per_s": 0.0,
        "speed_units_per_s": 0.0,
        "rotation_rad_per_s": 0.0,
        "ground_y_units": 0.0,
        "ground_nodes": ["forearm.R", "head"]
    });
    let (warn_summary, is_error) =
        call_tool(&mut client, 8, "animator_analyze", thresholded.clone());
    assert!(!is_error, "threshold summary failed: {warn_summary}");
    let compact = &warn_summary["summary"];
    let issue_count = compact["issue_count"].as_u64().expect("issue_count");
    let error_count = compact["issue_error_count"].as_u64().expect("errors");
    let warning_count = compact["issue_warning_count"].as_u64().expect("warnings");
    assert!(
        issue_count > 0,
        "thresholds produced no findings: {compact}"
    );
    assert_eq!(error_count + warning_count, issue_count);
    assert!(warning_count > 0, "configured limits must warn: {compact}");
    assert!(issue_count <= 64, "summary stays bounded: {compact}");
    assert_eq!(compact["issues_truncated"], json!(issue_count == 64));

    let mut thresholded_full = thresholded.clone();
    thresholded_full["mode"] = json!("full");
    let (detailed, is_error) = call_tool(&mut client, 9, "animator_analyze", thresholded_full);
    assert!(!is_error, "threshold full failed: {detailed}");
    let issues = detailed["report"]["issues"]
        .as_array()
        .expect("issues array");
    assert_eq!(issues.len() as u64, issue_count);
    for issue in issues {
        let mut keys: Vec<&str> = issue
            .as_object()
            .expect("issue object")
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec!["kind", "node", "severity", "threshold", "time_s", "value"]
        );
        assert!(matches!(
            issue["severity"].as_str(),
            Some("warning" | "error")
        ));
    }
    assert_eq!(detailed["report"]["truncated"], json!(issues.len() == 64));

    // A misspelled member is a parse error, never a silently dropped limit.
    let mut misspelled = legacy.clone();
    misspelled["thresholds"] = json!({ "speed_units": 0.0 });
    let (failure, is_error) = call_tool(&mut client, 10, "animator_analyze", misspelled);
    assert!(is_error, "misspelled member accepted: {failure}");
    assert_eq!(failure["error"]["code"], json!("parse_error"));
    assert_eq!(failure["revision"], json!(0));

    // Invalid values, a missing floor level and unknown floor nodes keep the
    // runtime error fields.
    for (id, thresholds, kind, field, node) in [
        (
            11,
            json!({ "loop_gap_units": -1.0 }),
            "invalid_issue_threshold",
            Some("loop_gap_units"),
            None,
        ),
        (
            12,
            json!({ "ground_nodes": ["head"] }),
            "invalid_issue_threshold",
            Some("ground_y_units"),
            None,
        ),
        (
            13,
            json!({ "ground_y_units": 0.0, "ground_nodes": ["missing"] }),
            "unknown_ground_node",
            None,
            Some("missing"),
        ),
    ] {
        let mut bad = legacy.clone();
        bad["thresholds"] = thresholds;
        let (failure, is_error) = call_tool(&mut client, id, "animator_analyze", bad);
        assert!(is_error, "expected motion error {kind}: {failure}");
        assert_eq!(failure["ok"], json!(false));
        assert_eq!(failure["revision"], json!(0));
        assert_eq!(failure["error"]["code"], json!("motion_error"));
        assert_eq!(failure["error"]["kind"], json!(kind));
        if let Some(field) = field {
            assert_eq!(failure["error"]["field"], json!(field));
            assert!(failure["error"]["reason"].is_string());
        }
        if let Some(node) = node {
            assert_eq!(failure["error"]["node"], json!(node));
        }
    }

    // The floor is a signed world Y coordinate: a negative floor below every
    // node is a valid request that finds nothing, not an invalid threshold.
    let mut negative_floor = legacy.clone();
    negative_floor["thresholds"] =
        json!({ "ground_y_units": -1000.0, "ground_nodes": ["head"] });
    negative_floor["mode"] = json!("full");
    let (accepted, is_error) = call_tool(&mut client, 14, "animator_analyze", negative_floor);
    assert!(!is_error, "negative floor rejected: {accepted}");
    assert_eq!(accepted["report"]["issues"], json!([]));
    assert_eq!(accepted["report"]["truncated"], json!(false));

    // More findings than the cap: the list stays at 64 and the flag says so.
    let mut many = legacy.clone();
    many["contact_windows"] = json!(
        (0..80)
            .map(|_| json!({ "node": "forearm.R", "start_s": 0, "end_s": 0.5, "max_slide_units": 0 }))
            .collect::<Vec<_>>()
    );
    let (capped_summary, is_error) = call_tool(&mut client, 15, "animator_analyze", many.clone());
    assert!(!is_error, "capped summary failed: {capped_summary}");
    assert_eq!(capped_summary["summary"]["issue_count"], json!(64));
    assert_eq!(capped_summary["summary"]["issue_error_count"], json!(64));
    assert_eq!(capped_summary["summary"]["issues_truncated"], json!(true));
    let mut many_full = many;
    many_full["mode"] = json!("full");
    let (capped_full, is_error) = call_tool(&mut client, 16, "animator_analyze", many_full);
    assert!(!is_error, "capped full failed: {capped_full}");
    assert_eq!(
        capped_full["report"]["issues"].as_array().map(Vec::len),
        Some(64)
    );
    assert_eq!(capped_full["report"]["truncated"], json!(true));

    // Analysis stayed read-only.
    let (snapshot, _) = call_tool(
        &mut client,
        17,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(snapshot["revision"], json!(0));

    let (status, rest, stderr) = client.close_and_wait();
    assert!(status.success(), "server exit status: {status} stderr: {stderr}");
    assert!(rest.is_empty(), "unexpected trailing stdout: {rest}");
    assert!(stderr.is_empty(), "unexpected stderr: {stderr}");
}

#[test]
fn malformed_requests_are_rejected_and_eof_exits_cleanly() {
    let mut client = Client::spawn();
    initialize(&mut client);

    // Parse error.
    client.send_raw("{not valid json");
    let parse_error = client.recv().expect("parse error response");
    assert_eq!(parse_error["id"], Value::Null);
    assert_eq!(parse_error["error"]["code"], json!(-32700));

    // Invalid request shape.
    let invalid = client.send(&json!([]));
    assert_eq!(invalid["id"], Value::Null);
    assert_eq!(invalid["error"]["code"], json!(-32600));

    // Missing jsonrpc version.
    let bad_version = client.send(&json!({
        "id": 50,
        "method": "tools/list"
    }));
    assert_eq!(bad_version["id"], json!(50));
    assert_eq!(bad_version["error"]["code"], json!(-32600));

    // Unknown method.
    let unknown_method = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 51,
        "method": "does/not/exist"
    }));
    assert_eq!(unknown_method["id"], json!(51));
    assert_eq!(unknown_method["error"]["code"], json!(-32601));

    // Unknown tool name.
    let unknown_tool = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 52,
        "method": "tools/call",
        "params": { "name": "animator_missing", "arguments": {} }
    }));
    assert_eq!(unknown_tool["id"], json!(52));
    assert_eq!(unknown_tool["error"]["code"], json!(-32602));

    // The preview tool is bridge-only and stays unknown in standalone mode.
    let preview = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 56,
        "method": "tools/call",
        "params": { "name": "animator_preview", "arguments": { "times_s": [0.0] } }
    }));
    assert_eq!(preview["id"], json!(56));
    assert_eq!(preview["error"]["code"], json!(-32602));
    assert!(
        preview["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Unknown tool: animator_preview")
    );

    // The video export tool is bridge-only and stays unknown in standalone mode.
    let video = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 59,
        "method": "tools/call",
        "params": {
            "name": "animator_export_video",
            "arguments": { "action": "status", "id": "0123456789abcdef0123456789abcdef" }
        }
    }));
    assert_eq!(video["id"], json!(59));
    assert_eq!(video["error"]["code"], json!(-32602));
    assert!(
        video["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Unknown tool: animator_export_video")
    );

    // Tool call before any document is loaded.
    let (not_loaded, is_error) = call_tool(
        &mut client,
        53,
        "animator_inspect",
        json!({}),
    );
    assert!(is_error);
    assert_eq!(not_loaded["error"]["code"], json!("not_loaded"));
    assert_eq!(not_loaded["revision"], json!(0));
    let (analyze_not_loaded, is_error) = call_tool(
        &mut client,
        58,
        "animator_analyze",
        json!({ "clip": "wave", "skin": "orbit", "sample_count": 3 }),
    );
    assert!(is_error);
    assert_eq!(analyze_not_loaded["error"]["code"], json!("not_loaded"));
    assert_eq!(analyze_not_loaded["revision"], json!(0));

    // Malformed tool arguments return canonical tool envelope, not a panic.
    let (bad_args, is_error) = call_tool(
        &mut client,
        54,
        "animator_open",
        json!({ "unexpected": true }),
    );
    assert!(is_error);
    assert_eq!(bad_args["ok"], json!(false));
    assert_eq!(bad_args["error"]["code"], json!("parse_error"));

    // Open invalid document fails without creating a store.
    let (bad_doc, is_error) = call_tool(
        &mut client,
        55,
        "animator_open",
        json!({ "content": "{ \"schema_version\": 1 }" }),
    );
    assert!(is_error);
    assert_eq!(bad_doc["ok"], json!(false));
    assert_eq!(bad_doc["error"]["code"], json!("parse_error"));

    // Unknown schema version maps to unsupported_schema_version.
    let mut wrong_version: Value = serde_json::from_str(ORBIT_JSON).unwrap();
    wrong_version["schema_version"] = json!(3);
    let (version_error, is_error) = call_tool(
        &mut client,
        56,
        "animator_open",
        json!({ "content": wrong_version.to_string() }),
    );
    assert!(is_error);
    assert_eq!(
        version_error["error"]["code"],
        json!("unsupported_schema_version")
    );

    // Ping still succeeds, then EOF shuts the server down cleanly.
    let pong = client.send(&json!({ "jsonrpc": "2.0", "id": 57, "method": "ping" }));
    assert_eq!(pong["id"], json!(57));
    assert_eq!(pong["result"], json!({}));

    let (status, rest, stderr) = client.close_and_wait();
    assert!(status.success(), "server exit status: {status} stderr: {stderr}");
    assert!(rest.is_empty(), "unexpected trailing stdout: {rest}");
}

#[test]
fn each_process_has_one_independent_session_store() {
    let mut first = Client::spawn();
    let mut second = Client::spawn();
    initialize(&mut first);
    initialize(&mut second);

    let (opened, _) = call_tool(
        &mut first,
        3,
        "animator_open",
        json!({ "content": ORBIT_JSON }),
    );
    assert_eq!(opened["ok"], json!(true));

    let (second_inspect, is_error) = call_tool(
        &mut second,
        4,
        "animator_inspect",
        json!({}),
    );
    assert!(is_error);
    assert_eq!(second_inspect["error"]["code"], json!("not_loaded"));

    let (first_inspect, is_error) = call_tool(
        &mut first,
        5,
        "animator_inspect",
        json!({}),
    );
    assert!(!is_error);
    assert_eq!(first_inspect["revision"], json!(0));

    let (first_status, _, _) = first.close_and_wait();
    let (second_status, _, _) = second.close_and_wait();
    assert!(first_status.success());
    assert!(second_status.success());
}

const BREATHING_REQUEST: &str = r#"{
    "clip": "breath_loop",
    "name": "Breathing",
    "torso": "chest",
    "duration_s": 2.4,
    "torso_translation_units": { "x": 0.0, "y": 0.5 },
    "torso_rotation_rad": 0.04,
    "easing": {
        "control1": { "x": 0.37, "y": 0.0 },
        "control2": { "x": 0.63, "y": 1.0 }
    }
}"#;

const WALK_REQUEST: &str = r#"{
    "clip": "walk_loop",
    "name": "Walk",
    "bindings": {
        "left_leg": "thigh.L",
        "right_leg": "thigh.R",
        "left_arm": "upper_arm.L",
        "right_arm": "upper_arm.R",
        "torso": "chest"
    },
    "duration_s": 1.0,
    "leg_swing_rad": 0.5,
    "arm_swing_rad": 0.3,
    "torso_bob_units": { "x": 0.0, "y": 0.15 },
    "phases": {
        "leg_phase_offset_cycles": 0.5,
        "arm_phase_offset_cycles": 0.5,
        "torso_phase_offset_cycles": 0.0
    },
    "easing": {
        "control1": { "x": 0.37, "y": 0.0 },
        "control2": { "x": 0.63, "y": 1.0 }
    }
}"#;

#[test]
fn generate_inserts_one_undoable_clip_and_rejects_without_mutation() {
    let mut client = Client::spawn();
    initialize(&mut client);
    let (opened, _) = call_tool(
        &mut client,
        30,
        "animator_open",
        json!({ "content": ORBIT_JSON }),
    );
    assert_eq!(opened["revision"], json!(0));

    let (breathing, is_error) = call_tool(
        &mut client,
        31,
        "animator_generate",
        json!({
            "base_revision": 0,
            "kind": "breathing",
            "request": serde_json::from_str::<Value>(BREATHING_REQUEST).unwrap()
        }),
    );
    assert!(!is_error, "breathing generation failed: {breathing}");
    assert_eq!(breathing["ok"], json!(true));
    assert_eq!(breathing["revision"], json!(1));
    assert_eq!(breathing["clip"], json!("breath_loop"));
    assert_eq!(breathing["kind"], json!("breathing"));
    assert_eq!(breathing["name"], json!("Breathing"));
    assert_eq!(breathing["duration_s"], json!(2.4));
    assert_eq!(breathing["looping"], json!(true));
    assert_eq!(breathing["node_ids"], json!(["chest"]));
    assert_eq!(breathing["track_count"], json!(1));
    assert_eq!(breathing["key_count"], json!(6));

    let (after_breathing, _) = call_tool(
        &mut client,
        32,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_breathing["revision"], json!(1));
    let breathing_doc = after_breathing["document"].clone();
    let clips = breathing_doc["clips"].as_array().unwrap();
    assert_eq!(clips.len(), 2);
    assert_eq!(clips[1]["id"], json!("breath_loop"));
    assert_eq!(clips[1]["looping"], json!(true));

    // A colliding clip id is rejected with no revision or document change.
    let (collision, is_error) = call_tool(
        &mut client,
        33,
        "animator_generate",
        json!({
            "base_revision": 1,
            "kind": "breathing",
            "request": serde_json::from_str::<Value>(BREATHING_REQUEST).unwrap()
        }),
    );
    assert!(is_error);
    assert_eq!(collision["ok"], json!(false));
    assert_eq!(collision["revision"], json!(1));
    assert_eq!(collision["error"]["code"], json!("procedural_error"));
    assert_eq!(collision["error"]["kind"], json!("duplicate_clip"));
    assert_eq!(collision["error"]["clip"], json!("breath_loop"));

    let (after_collision, _) = call_tool(
        &mut client,
        34,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_collision["document"], breathing_doc);

    // A stale base_revision is reported before request validation or mutation.
    let (stale, is_error) = call_tool(
        &mut client,
        35,
        "animator_generate",
        json!({
            "base_revision": 0,
            "kind": "walk_cycle",
            "request": serde_json::from_str::<Value>(WALK_REQUEST).unwrap()
        }),
    );
    assert!(is_error);
    assert_eq!(stale["error"]["code"], json!("stale_revision"));
    assert_eq!(stale["error"]["expected"], json!(0));
    assert_eq!(stale["error"]["actual"], json!(1));
    assert_eq!(stale["revision"], json!(1));

    // An unknown binding fails validation and leaves the store untouched.
    let mut invalid = serde_json::from_str::<Value>(BREATHING_REQUEST).unwrap();
    invalid["clip"] = json!("missing_clip");
    invalid["torso"] = json!("missing_bone");
    let (invalid, is_error) = call_tool(
        &mut client,
        36,
        "animator_generate",
        json!({ "base_revision": 1, "kind": "breathing", "request": invalid }),
    );
    assert!(is_error);
    assert_eq!(invalid["revision"], json!(1));
    assert_eq!(invalid["error"]["code"], json!("procedural_error"));
    assert_eq!(invalid["error"]["kind"], json!("unknown_binding_node"));
    assert_eq!(invalid["error"]["role"], json!("torso"));
    assert_eq!(invalid["error"]["node"], json!("missing_bone"));

    // A malformed request object is a parse error, also without mutation.
    let (malformed, is_error) = call_tool(
        &mut client,
        37,
        "animator_generate",
        json!({
            "base_revision": 1,
            "kind": "breathing",
            "request": { "clip": "bad" }
        }),
    );
    assert!(is_error);
    assert_eq!(malformed["revision"], json!(1));
    assert_eq!(malformed["error"]["code"], json!("parse_error"));

    let (after_invalid, _) = call_tool(
        &mut client,
        38,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_invalid["document"], breathing_doc);

    let (walk, is_error) = call_tool(
        &mut client,
        39,
        "animator_generate",
        json!({
            "base_revision": 1,
            "kind": "walk_cycle",
            "request": serde_json::from_str::<Value>(WALK_REQUEST).unwrap()
        }),
    );
    assert!(!is_error, "walk generation failed: {walk}");
    assert_eq!(walk["revision"], json!(2));
    assert_eq!(walk["clip"], json!("walk_loop"));
    assert_eq!(walk["kind"], json!("walk_cycle"));
    assert_eq!(
        walk["node_ids"],
        json!(["thigh.L", "thigh.R", "upper_arm.L", "upper_arm.R", "chest"])
    );
    assert_eq!(walk["track_count"], json!(5));

    let (after_walk, _) = call_tool(
        &mut client,
        40,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    let walk_doc = after_walk["document"].clone();
    assert_eq!(after_walk["document"]["clips"][2]["id"], json!("walk_loop"));

    // One replace_document revision per generation: undo and redo both work.
    let (undone, is_error) = call_tool(
        &mut client,
        41,
        "animator_undo",
        json!({ "base_revision": 2 }),
    );
    assert!(!is_error, "undo failed: {undone}");
    assert_eq!(undone, json!({ "ok": true, "revision": 3 }));
    let (after_undo, _) = call_tool(
        &mut client,
        42,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_undo["document"], breathing_doc);

    let (redone, is_error) = call_tool(
        &mut client,
        43,
        "animator_redo",
        json!({ "base_revision": 3 }),
    );
    assert!(!is_error, "redo failed: {redone}");
    assert_eq!(redone, json!({ "ok": true, "revision": 4 }));
    let (after_redo, _) = call_tool(
        &mut client,
        44,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_redo["document"], walk_doc);

    // Export carries both generated clips and reimports cleanly.
    let (exported, is_error) = call_tool(
        &mut client,
        45,
        "animator_export",
        json!({ "format": "ron" }),
    );
    assert!(!is_error, "export failed: {exported}");
    assert_eq!(exported["revision"], json!(4));
    let ron = exported["document"].as_str().expect("RON content");
    assert!(ron.contains("breath_loop"));
    assert!(ron.contains("walk_loop"));
    let (reimported, is_error) =
        call_tool(&mut client, 46, "animator_open", json!({ "content": ron }));
    assert!(!is_error, "RON reimport failed: {reimported}");
    let (after_reimport, _) = call_tool(
        &mut client,
        47,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert_eq!(after_reimport["document"], walk_doc);

    let (status, rest, stderr) = client.close_and_wait();
    assert!(
        status.success(),
        "server exit status: {status} stderr: {stderr}"
    );
    assert!(rest.is_empty());
}

#[test]
fn tools_list_generate_schema_has_exact_easing_and_runtime_optionality() {
    let mut client = Client::spawn();
    initialize(&mut client);
    let response = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list",
        "params": {}
    }));
    let tools = response["result"]["tools"].as_array().expect("tools array");
    let generate = tools
        .iter()
        .find(|tool| tool["name"] == json!("animator_generate"))
        .expect("animator_generate advertised");
    let schema = &generate["inputSchema"];
    assert_eq!(
        schema["required"],
        json!(["base_revision", "kind", "request"])
    );
    assert_eq!(
        schema["properties"]["kind"]["enum"],
        json!(["breathing", "walk_cycle"])
    );
    assert_eq!(schema["additionalProperties"], json!(false));

    let alternatives = schema["properties"]["request"]["oneOf"]
        .as_array()
        .expect("request oneOf array");
    assert_eq!(alternatives.len(), 2);
    let breathing = &alternatives[0];
    let walk = &alternatives[1];

    // Runtime BreathingRequest: name defaults to ""; all other fields required.
    assert_eq!(
        breathing["required"],
        json!([
            "clip",
            "torso",
            "duration_s",
            "torso_translation_units",
            "torso_rotation_rad",
            "easing"
        ])
    );
    assert_eq!(breathing["properties"]["name"]["default"], json!(""));
    assert_eq!(breathing["additionalProperties"], json!(false));

    // Runtime WalkCycleBindings: torso is an optional nullable node id.
    assert_eq!(
        walk["required"],
        json!([
            "clip",
            "bindings",
            "duration_s",
            "leg_swing_rad",
            "arm_swing_rad",
            "torso_bob_units",
            "phases",
            "easing"
        ])
    );
    assert_eq!(walk["properties"]["name"]["default"], json!(""));
    assert_eq!(
        walk["properties"]["bindings"]["properties"]["torso"]["type"],
        json!(["string", "null"])
    );
    assert_eq!(
        walk["properties"]["bindings"]["required"],
        json!(["left_leg", "right_leg", "left_arm", "right_arm"])
    );
    assert_eq!(walk["additionalProperties"], json!(false));

    let expected_vec2 = json!({
        "type": "object",
        "properties": {
            "x": { "type": "number" },
            "y": { "type": "number" }
        },
        "required": ["x", "y"],
        "additionalProperties": false
    });
    assert_eq!(
        breathing["properties"]["torso_translation_units"],
        expected_vec2
    );
    assert_eq!(walk["properties"]["torso_bob_units"], expected_vec2);
    assert_eq!(
        walk["properties"]["phases"]["required"],
        json!([
            "leg_phase_offset_cycles",
            "arm_phase_offset_cycles",
            "torso_phase_offset_cycles"
        ])
    );

    // CubicEasing is explicit in both request shapes, not an opaque object.
    let breathing_easing = &breathing["properties"]["easing"];
    let walk_easing = &walk["properties"]["easing"];
    assert_eq!(breathing_easing, walk_easing);
    assert_eq!(breathing_easing["type"], json!("object"));
    assert_eq!(breathing_easing["properties"]["control1"], expected_vec2);
    assert_eq!(breathing_easing["properties"]["control2"], expected_vec2);
    assert_eq!(
        breathing_easing["required"],
        json!(["control1", "control2"])
    );
    assert_eq!(breathing_easing["additionalProperties"], json!(false));

    let (status, rest, stderr) = client.close_and_wait();
    assert!(
        status.success(),
        "server exit status: {status} stderr: {stderr}"
    );
    assert!(rest.is_empty());
}

fn collect_schema_refs(value: &Value, refs: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (key, item) in map {
                if key == "$ref" {
                    refs.push(item.as_str().expect("$ref is a string").to_owned());
                }
                collect_schema_refs(item, refs);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_schema_refs(item, refs);
            }
        }
        _ => {}
    }
}

fn resolve_schema_ref<'a>(root: &'a Value, reference: &str) -> Option<&'a Value> {
    root.pointer(reference.strip_prefix('#')?)
}

#[test]
fn apply_schema_advertises_commands_by_reference_and_parse_errors_name_them() {
    let mut client = Client::spawn();
    initialize(&mut client);
    let response = client.send(&json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list",
        "params": {}
    }));
    let tools = response["result"]["tools"].as_array().expect("tools array");
    assert_eq!(tools.len(), 9, "standalone tool count is unchanged");
    let apply = tools
        .iter()
        .find(|tool| tool["name"] == json!("animator_apply"))
        .expect("animator_apply advertised");
    let schema = &apply["inputSchema"];

    // Both request shapes stay advertised and share one command definition.
    assert_eq!(
        schema["properties"]["command"]["$ref"],
        json!("#/$defs/command")
    );
    assert_eq!(
        schema["properties"]["commands"]["items"]["$ref"],
        json!("#/$defs/command")
    );
    assert_eq!(schema["required"], json!(["base_revision"]));
    assert_eq!(
        schema["anyOf"],
        json!([{ "required": ["command"] }, { "required": ["commands"] }])
    );
    assert_eq!(schema["additionalProperties"], json!(false));

    // Every reference in the advertised schema resolves inside its own $defs.
    let mut refs = Vec::new();
    collect_schema_refs(schema, &mut refs);
    assert!(refs.len() > 8, "schema uses shared references: {refs:?}");
    for reference in &refs {
        assert!(
            reference.starts_with("#/$defs/"),
            "reference {reference} names no local definition"
        );
        assert!(
            resolve_schema_ref(schema, reference).is_some(),
            "reference {reference} does not resolve"
        );
    }

    let defs = &schema["$defs"];
    let mut defined: Vec<&str> = defs
        .as_object()
        .expect("$defs object")
        .keys()
        .map(String::as_str)
        .collect();
    defined.sort_unstable();
    assert_eq!(
        defined,
        vec![
            "command",
            "constraint_kind",
            "interpolation",
            "transform2d",
            "vec2"
        ]
    );

    // The twelve Command variants, each tagged by `type` and closed.
    let commands = defs["command"]["oneOf"]
        .as_array()
        .expect("command oneOf array");
    assert_eq!(commands.len(), 12);
    let command_tags: Vec<&str> = commands
        .iter()
        .map(|variant| {
            variant["properties"]["type"]["const"]
                .as_str()
                .expect("command type const")
        })
        .collect();
    assert_eq!(
        command_tags,
        vec![
            "replace_document",
            "set_keyframe",
            "move_keyframe",
            "remove_keyframe",
            "add_constraint",
            "update_constraint",
            "move_constraint",
            "delete_constraint",
            "set_influence_key",
            "remove_influence_key",
            "bake_modifiers",
            "batch"
        ]
    );
    for variant in commands {
        assert_eq!(variant["additionalProperties"], json!(false));
        let required = variant["required"].as_array().expect("required array");
        assert!(required.contains(&json!("type")));
        for field in required {
            let field = field.as_str().expect("required field name");
            assert!(
                variant["properties"].get(field).is_some(),
                "required field {field} is not described"
            );
        }
    }

    // The eight constraint kinds with their real field names and limits.
    let kinds = defs["constraint_kind"]["oneOf"]
        .as_array()
        .expect("constraint_kind oneOf array");
    assert_eq!(kinds.len(), 8);
    let kind_tags: Vec<&str> = kinds
        .iter()
        .map(|variant| {
            variant["properties"]["kind"]["const"]
                .as_str()
                .expect("kind const")
        })
        .collect();
    assert_eq!(
        kind_tags,
        vec![
            "ik",
            "transform",
            "look_at",
            "rotation_limit",
            "spring_bone",
            "foot_lock",
            "two_bone_ik",
            "copy_transform"
        ]
    );
    let ik = &kinds[0];
    assert_eq!(
        ik["required"],
        json!(["kind", "chain", "target", "iterations", "tolerance", "pole"])
    );
    assert_eq!(ik["properties"]["iterations"]["minimum"], json!(1));
    assert_eq!(ik["properties"]["iterations"]["maximum"], json!(1024));
    assert_eq!(ik["properties"]["tolerance"]["exclusiveMinimum"], json!(0));
    assert_eq!(ik["properties"]["chain"]["minItems"], json!(1));
    assert_eq!(
        ik["properties"]["pole"]["oneOf"][1],
        json!({ "type": "null" })
    );
    let copy = &kinds[7];
    assert_eq!(
        copy["required"],
        json!(["kind", "source", "target"]),
        "coefficients keeps its serde default"
    );
    for field in [
        "translation_x",
        "translation_y",
        "rotation",
        "scale_x",
        "scale_y",
    ] {
        assert_eq!(
            copy["properties"]["coefficients"]["properties"][field]["default"],
            json!(1)
        );
        assert_eq!(
            copy["properties"]["coefficients"]["properties"][field]["maximum"],
            json!(1)
        );
    }

    // Influence keys and keyframes share the interpolation definition.
    let add = &commands[4];
    assert_eq!(add["properties"]["blend"]["default"], json!(1));
    assert_eq!(add["properties"]["name"]["default"], json!(""));
    assert_eq!(add["required"], json!(["type", "id", "enabled", "kind"]));
    let set_influence = &commands[8];
    assert_eq!(
        set_influence["properties"]["interpolation"]["$ref"],
        json!("#/$defs/interpolation")
    );
    assert_eq!(set_influence["properties"]["value"]["minimum"], json!(0));
    assert_eq!(set_influence["properties"]["value"]["maximum"], json!(1));
    let set_keyframe = &commands[1];
    assert_eq!(
        set_keyframe["properties"]["interpolation"]["$ref"],
        json!("#/$defs/interpolation")
    );
    let interpolation = &defs["interpolation"]["oneOf"];
    assert_eq!(interpolation.as_array().expect("oneOf").len(), 3);
    assert_eq!(
        interpolation[2]["properties"]["control1"]["$ref"],
        json!("#/$defs/vec2")
    );
    let bake = &commands[10];
    assert_eq!(bake["properties"]["fps"]["minimum"], json!(1));
    assert_eq!(bake["properties"]["fps"]["maximum"], json!(120));
    let batch = &commands[11];
    assert_eq!(
        batch["properties"]["commands"]["items"]["$ref"],
        json!("#/$defs/command")
    );
    let replace = &commands[0];
    assert_eq!(replace["properties"]["document"]["type"], json!("object"));

    // Descriptions stay compact: the whole tools/list stays under 17 KiB, and
    // the shared definitions are referenced instead of being duplicated.
    let tools_json = serde_json::to_string(&json!({ "tools": tools })).unwrap();
    assert!(
        tools_json.len() < 17 * 1024,
        "tools/list grew to {} bytes",
        tools_json.len()
    );

    let (opened, is_error) = call_tool(
        &mut client,
        70,
        "animator_open",
        json!({ "content": RON_FIXTURE }),
    );
    assert!(!is_error, "open v1 fixture: {opened}");
    assert_eq!(opened["revision"], json!(0));

    // A wrong kind payload names the command, the entry and the kind.
    let (bad_kind, is_error) = call_tool(
        &mut client,
        71,
        "animator_apply",
        json!({
            "base_revision": 0,
            "command": {
                "type": "add_constraint",
                "id": "arm_copy",
                "enabled": true,
                "kind": { "kind": "copy_transform", "source": "body" }
            }
        }),
    );
    assert!(is_error);
    assert_eq!(bad_kind["error"]["code"], json!("parse_error"));
    assert_eq!(bad_kind["revision"], json!(0));
    let message = bad_kind["error"]["message"]
        .as_str()
        .expect("parse error message");
    assert!(message.starts_with("parse arguments: "));
    assert!(
        message.contains("command type `add_constraint`"),
        "command type missing: {message}"
    );
    assert!(
        message.contains("kind `copy_transform`"),
        "constraint kind missing: {message}"
    );
    assert!(
        message.contains("missing field `target`"),
        "offending field missing: {message}"
    );
    assert!(
        !message.contains("schema_version"),
        "document echoed: {message}"
    );
    assert!(!message.contains("\"clips\""), "document echoed: {message}");

    // An array batch names the failing index, not just the field.
    let (bad_entry, is_error) = call_tool(
        &mut client,
        72,
        "animator_apply",
        json!({
            "base_revision": 0,
            "commands": [
                { "type": "delete_constraint", "id": "upper_ik" },
                {
                    "type": "add_constraint",
                    "id": "arm_copy",
                    "enabled": true,
                    "kind": { "kind": "copy_transform", "source": "body" }
                }
            ]
        }),
    );
    assert!(is_error);
    assert_eq!(bad_entry["error"]["code"], json!("parse_error"));
    assert_eq!(bad_entry["revision"], json!(0), "no entry was applied");
    let entry_message = bad_entry["error"]["message"].as_str().unwrap();
    assert!(
        entry_message.contains("commands[1] type `add_constraint`"),
        "entry index missing: {entry_message}"
    );

    // An unknown kind is quoted, and an over-long tag is truncated.
    let (unknown_kind, is_error) = call_tool(
        &mut client,
        73,
        "animator_apply",
        json!({
            "base_revision": 0,
            "command": {
                "type": "add_constraint",
                "id": "arm_copy",
                "enabled": true,
                "kind": { "kind": "no_such_kind" }
            }
        }),
    );
    assert!(is_error);
    let unknown_message = unknown_kind["error"]["message"].as_str().unwrap();
    assert!(unknown_message.contains("type `add_constraint`"));
    assert!(unknown_message.contains("kind `no_such_kind`"));
    let long_tag = "z".repeat(64);
    let (long_kind, is_error) = call_tool(
        &mut client,
        74,
        "animator_apply",
        json!({
            "base_revision": 0,
            "command": {
                "type": "add_constraint",
                "id": "arm_copy",
                "enabled": true,
                "kind": { "kind": long_tag.clone() }
            }
        }),
    );
    assert!(is_error);
    let long_message = long_kind["error"]["message"].as_str().unwrap();
    assert!(!long_message.contains(&long_tag), "tag not truncated");
    assert!(long_message.contains(&format!("`{}...`", "z".repeat(32))));

    // The valid routes are unchanged: one command, an array batch that also
    // carries a nested batch, and a re-pasted replace_document.
    let (single, is_error) = call_tool(
        &mut client,
        75,
        "animator_apply",
        json!({
            "base_revision": 0,
            "command": {
                "type": "set_keyframe",
                "clip": "idle",
                "node": "body",
                "channel": "rotation",
                "time_s": 0.5,
                "value": 0.1
            }
        }),
    );
    assert!(!is_error, "single command: {single}");
    assert_eq!(single["revision"], json!(1));

    let (batched, is_error) = call_tool(
        &mut client,
        76,
        "animator_apply",
        json!({
            "base_revision": 1,
            "commands": [
                {
                    "type": "batch",
                    "commands": [
                        {
                            "type": "set_influence_key",
                            "clip": "idle",
                            "constraint": "upper_ik",
                            "time_s": 0.25,
                            "value": 0.5
                        }
                    ]
                },
                {
                    "type": "remove_influence_key",
                    "clip": "idle",
                    "constraint": "upper_ik",
                    "time_s": 0.25
                }
            ]
        }),
    );
    assert!(!is_error, "nested batch: {batched}");
    assert_eq!(batched["revision"], json!(2));

    let (stale, is_error) = call_tool(
        &mut client,
        77,
        "animator_apply",
        json!({ "base_revision": 99, "command": { "type": "delete_constraint", "id": "upper_ik" } }),
    );
    assert!(is_error);
    assert_eq!(stale["error"]["code"], json!("stale_revision"));
    assert_eq!(stale["error"]["expected"], json!(99));
    assert_eq!(stale["error"]["actual"], json!(2));

    let (snapshot, is_error) = call_tool(
        &mut client,
        78,
        "animator_inspect",
        json!({ "mode": "snapshot" }),
    );
    assert!(!is_error);
    let document = snapshot["document"].clone();
    let (replaced, is_error) = call_tool(
        &mut client,
        79,
        "animator_apply",
        json!({ "base_revision": 2, "command": { "type": "replace_document", "document": document } }),
    );
    assert!(!is_error, "replace_document: {replaced}");
    assert_eq!(replaced["revision"], json!(3));

    let (status, rest, stderr) = client.close_and_wait();
    assert!(
        status.success(),
        "server exit status: {status} stderr: {stderr}"
    );
    assert!(rest.is_empty());
}

#[test]
fn texture_references_survive_open_apply_undo_and_export() {
    let mut document: Value = serde_json::from_str(ORBIT_JSON).expect("orbit object");
    document["textures"] = json!({
        "hero_body": "parts/body.png",
        "hero_arm": "parts/arms/arm.webp",
    });
    let content = serde_json::to_string(&document).expect("document serializes");

    let mut client = Client::spawn();
    initialize(&mut client);

    let (opened, is_error) = call_tool(&mut client, 3, "animator_open", json!({ "content": content }));
    assert!(!is_error, "open failed: {opened}");
    assert_eq!(opened["revision"], json!(0));

    let (snapshot, _) = call_tool(&mut client, 4, "animator_inspect", json!({ "mode": "snapshot" }));
    let textures = snapshot["document"]["textures"].clone();
    assert_eq!(textures["hero_body"], json!("parts/body.png"));
    assert_eq!(textures["hero_arm"], json!("parts/arms/arm.webp"));

    let (applied, is_error) = call_tool(
        &mut client,
        5,
        "animator_apply",
        json!({
            "base_revision": 0,
            "command": {
                "type": "set_keyframe",
                "clip": "wave",
                "node": "upper_arm.L",
                "channel": "rotation",
                "time_s": 0.25,
                "value": 0.5,
                "interpolation": { "mode": "linear" }
            }
        }),
    );
    assert!(!is_error, "apply failed: {applied}");
    assert_eq!(applied["revision"], json!(1));

    let (undone, is_error) = call_tool(&mut client, 6, "animator_undo", json!({ "base_revision": 1 }));
    assert!(!is_error, "undo failed: {undone}");
    assert_eq!(undone["revision"], json!(2));
    let (after_undo, _) = call_tool(&mut client, 7, "animator_inspect", json!({ "mode": "snapshot" }));
    assert_eq!(after_undo["document"]["textures"], textures);

    // Both export formats keep the map, so a reimport reproduces it exactly.
    let (ron_export, is_error) =
        call_tool(&mut client, 8, "animator_export", json!({ "format": "ron" }));
    assert!(!is_error);
    let ron_content = ron_export["document"].as_str().expect("RON content");
    assert!(ron_content.contains("parts/body.png"));
    assert!(ron_content.contains("parts/arms/arm.webp"));

    let (json_export, is_error) =
        call_tool(&mut client, 9, "animator_export", json!({ "format": "json" }));
    assert!(!is_error);
    let json_content = json_export["document"].as_str().expect("JSON content");

    let (reimported, is_error) =
        call_tool(&mut client, 10, "animator_open", json!({ "content": ron_content }));
    assert!(!is_error, "RON reimport failed: {reimported}");
    let (snapshot_ron, _) = call_tool(&mut client, 11, "animator_inspect", json!({ "mode": "snapshot" }));
    assert_eq!(snapshot_ron["document"]["textures"], textures);

    let (reimported, is_error) =
        call_tool(&mut client, 12, "animator_open", json!({ "content": json_content }));
    assert!(!is_error, "JSON reimport failed: {reimported}");
    let (snapshot_json, _) = call_tool(&mut client, 13, "animator_inspect", json!({ "mode": "snapshot" }));
    assert_eq!(snapshot_json["document"]["textures"], textures);

    let (status, rest, stderr) = client.close_and_wait();
    assert!(status.success(), "server exit status: {status} stderr: {stderr}");
    assert!(rest.is_empty());
}
