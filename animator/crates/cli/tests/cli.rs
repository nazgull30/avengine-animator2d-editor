use std::fs;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use avengine_animator_schema::AnimDocument;
use serde_json::{Value, json};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn orbit_path() -> PathBuf {
    manifest_dir().join("../../editor/demo/orbit.json")
}

fn ik_fixture_path() -> PathBuf {
    manifest_dir().join("../schema/tests/fixtures/rig_v1.ron")
}

fn run_cli(args: &[String]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_avengine-animator-cli"))
        .args(args)
        .stdin(Stdio::null())
        .output()
        .expect("spawn animator CLI")
}

fn run_ok(args: &[String]) -> String {
    let output = run_cli(args);
    assert!(
        output.status.success(),
        "expected success for {args:?}, got {:?}\nstdout: {}\nstderr: {}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).expect("stdout is UTF-8")
}

fn run_json(args: &[String]) -> (i32, Value) {
    let output = run_cli(args);
    let code = output.status.code().expect("process exit code");
    let stdout = String::from_utf8(output.stdout).expect("stdout is UTF-8");
    let value: Value = serde_json::from_str(&stdout).unwrap_or_else(|error| {
        panic!(
            "stdout is not JSON: {error}\nargs: {args:?}\nstdout: {stdout}\nstderr: {}",
            String::from_utf8_lossy(&output.stderr)
        )
    });
    (code, value)
}

fn arg(value: impl AsRef<std::ffi::OsStr>) -> String {
    value.as_ref().to_string_lossy().into_owned()
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |duration| duration.as_nanos());
        let index = COUNTER.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "avengine-animator-cli-{label}-{}-{nanos}-{index}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn validate_reports_multiple_paths_and_per_file_failures() {
    let temp = TempDir::new("validate");
    let invalid = temp.path("invalid.ron");
    fs::write(
        &invalid,
        r#"(
    schema_version: 10,
    name: "Bad",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: []),
    slots: [],
    skins: [],
    default_skin: "default",
    constraints: [],
    layers: [],
    masks: [],
    clips: [],
    poses: [],
)"#,
    )
    .expect("write invalid fixture");

    let orbit = arg(orbit_path());
    let ik = arg(ik_fixture_path());
    let missing = arg(temp.path("missing.json"));
    let invalid_arg = arg(&invalid);

    let (code, envelope) = run_json(&["validate".into(), orbit.clone(), ik.clone()]);
    assert_eq!(code, 0, "{envelope}");
    assert_eq!(envelope["ok"], json!(true));
    assert_eq!(envelope["results"].as_array().unwrap().len(), 2);
    assert_eq!(envelope["results"][0]["path"], json!(orbit));
    assert_eq!(envelope["results"][0]["ok"], json!(true));
    assert_eq!(envelope["results"][0]["format"], json!("json"));
    assert_eq!(envelope["results"][0]["name"], json!("Orbit"));
    assert_eq!(envelope["results"][1]["format"], json!("ron"));
    assert_eq!(envelope["results"][1]["ok"], json!(true));

    let (code, envelope) = run_json(&[
        "validate".into(),
        orbit.clone(),
        missing.clone(),
        invalid_arg.clone(),
        ik.clone(),
    ]);
    assert_eq!(code, 1, "{envelope}");
    assert_eq!(envelope["ok"], json!(false));
    let results = envelope["results"].as_array().unwrap();
    assert_eq!(results.len(), 4);
    assert_eq!(results[0]["ok"], json!(true));
    assert_eq!(results[1]["path"], json!(missing));
    assert_eq!(results[1]["ok"], json!(false));
    assert_eq!(results[1]["error"]["code"], json!("io_error"));
    assert_eq!(results[2]["ok"], json!(false));
    assert_eq!(
        results[2]["error"]["code"],
        json!("unsupported_schema_version")
    );
    assert_eq!(results[3]["ok"], json!(true));

    let (code, envelope) = run_json(&["validate".into()]);
    assert_eq!(code, 2);
    assert_eq!(envelope["ok"], json!(false));
    assert_eq!(envelope["error"]["code"], json!("invalid_argument"));
}

#[test]
fn inspect_and_sample_orbit_with_explicit_clip_time_and_skin() {
    let orbit = arg(orbit_path());

    let (code, inspected) = run_json(&["inspect".into(), orbit.clone()]);
    assert_eq!(code, 0, "{inspected}");
    assert_eq!(inspected["ok"], json!(true));
    assert_eq!(inspected["format"], json!("json"));
    let summary = &inspected["summary"];
    assert_eq!(summary["schema_version"], json!(1));
    assert_eq!(summary["name"], json!("Orbit"));
    assert_eq!(summary["default_skin"], json!("orbit"));
    assert_eq!(summary["node_count"], json!(12));
    assert_eq!(summary["slot_count"], json!(11));
    assert_eq!(summary["skin_count"], json!(1));
    assert_eq!(summary["clip_count"], json!(1));
    assert_eq!(summary["pose_count"], json!(0));
    assert_eq!(summary["clip_ids"], json!(["wave"]));
    assert_eq!(summary["node_ids"].as_array().unwrap().len(), 12);

    let base = vec![
        "sample".into(),
        orbit.clone(),
        "--clip".into(),
        "wave".into(),
        "--time".into(),
        "0.5".into(),
        "--skin".into(),
        "orbit".into(),
    ];
    let (code, sampled) = run_json(&base);
    assert_eq!(code, 0, "{sampled}");
    assert_eq!(sampled["ok"], json!(true));
    assert_eq!(sampled["format"], json!("json"));
    let sample = &sampled["sample"];
    assert_eq!(sample["time_s"], json!(0.5));
    assert_eq!(sample["clip"], json!("wave"));
    assert_eq!(sample["skin"], json!("orbit"));
    assert_eq!(sample["nodes"].as_array().unwrap().len(), 12);
    assert_eq!(sample["slots"].as_array().unwrap().len(), 11);
    assert!(!sample["drawables"].as_array().unwrap().is_empty());
    let slot = sample["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|slot| slot["id"] == json!("slot.head"))
        .expect("orbit head slot");
    assert_eq!(slot["visible"], json!(true));
    assert_eq!(slot["attachment_id"], json!("orbit.head"));

    // A looping clip wraps explicit times into [0, duration_s).
    let mut wrapped = base.clone();
    let time_index = wrapped.iter().position(|arg| arg == "--time").unwrap() + 1;
    wrapped[time_index] = "2.5".into();
    let (code, wrapped_sample) = run_json(&wrapped);
    assert_eq!(code, 0, "{wrapped_sample}");
    assert_eq!(wrapped_sample["sample"]["time_s"], json!(0.5));
    assert_eq!(
        wrapped_sample["sample"]["nodes"],
        sampled["sample"]["nodes"]
    );
    assert_eq!(
        wrapped_sample["sample"]["drawables"],
        sampled["sample"]["drawables"]
    );

    let (code, error) = run_json(&[
        "sample".into(),
        orbit.clone(),
        "--time".into(),
        "0.5".into(),
    ]);
    assert_eq!(code, 2);
    assert_eq!(error["ok"], json!(false));
    assert_eq!(error["error"]["code"], json!("invalid_argument"));
}

#[test]
fn sample_ik_fixture_reaches_target_and_uses_pole() {
    let (code, sampled) = run_json(&[
        "sample".into(),
        arg(ik_fixture_path()),
        "--skin".into(),
        "default".into(),
        "--time".into(),
        "0".into(),
    ]);
    assert_eq!(code, 0, "{sampled}");
    assert_eq!(sampled["format"], json!("ron"));
    let nodes = sampled["sample"]["nodes"].as_array().unwrap();
    let node = |id: &str| {
        nodes
            .iter()
            .find(|node| node["id"] == json!(id))
            .unwrap_or_else(|| panic!("missing node {id}"))
    };
    let arm = node("arm");
    let target = node("ik_target");
    let world = &arm["world"];
    let tip_x = world["m11"].as_f64().unwrap() * 1.2 + world["tx"].as_f64().unwrap();
    let tip_y = world["m21"].as_f64().unwrap() * 1.2 + world["ty"].as_f64().unwrap();
    let target_x = target["world"]["tx"].as_f64().unwrap();
    let target_y = target["world"]["ty"].as_f64().unwrap();
    let error = (tip_x - target_x).hypot(tip_y - target_y);
    assert!(
        error <= 0.001,
        "CLI IK sample missed target by {error}: tip ({tip_x}, {tip_y}) target ({target_x}, {target_y})"
    );
    let body = node("body");
    let base = (
        body["world"]["tx"].as_f64().unwrap(),
        body["world"]["ty"].as_f64().unwrap(),
    );
    let elbow = (world["tx"].as_f64().unwrap(), world["ty"].as_f64().unwrap());
    let cross = (target_x - base.0) * (elbow.1 - base.1) - (target_y - base.1) * (elbow.0 - base.0);
    assert!(cross > 0.0, "upper pole should place elbow on pole side");
    assert!(body["local"]["rotation_rad"].as_f64().unwrap().abs() > 1e-6);
    assert!(arm["local"]["rotation_rad"].as_f64().unwrap().abs() > 1e-6);
}

#[test]
fn apply_batch_outputs_validated_document_and_failed_batch_keeps_input_unchanged() {
    let temp = TempDir::new("apply");
    let input = temp.path("orbit.json");
    let original = fs::read(orbit_path()).expect("read orbit fixture");
    fs::write(&input, &original).expect("copy orbit fixture");

    let good_commands = temp.path("good.json");
    fs::write(
        &good_commands,
        serde_json::to_string_pretty(&json!([
            {
                "type": "set_keyframe",
                "clip": "wave",
                "node": "head",
                "channel": "rotation",
                "time_s": 0.25,
                "value": 0.5,
                "interpolation": { "mode": "linear" }
            },
            {
                "type": "set_keyframe",
                "clip": "wave",
                "node": "head",
                "channel": "translation",
                "time_s": 0.25,
                "value": { "x": 1.0, "y": 2.0 }
            }
        ]))
        .unwrap(),
    )
    .expect("write good commands");

    let (code, document) = run_json(&[
        "apply".into(),
        arg(&input),
        "--commands".into(),
        arg(&good_commands),
        "--format".into(),
        "json".into(),
    ]);
    assert_eq!(code, 0, "{document}");
    assert_eq!(document["name"], json!("Orbit"));
    let track = document["clips"][0]["transform_tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|track| track["node"] == json!("head"))
        .expect("head track");
    let rotation_key = track["rotation"]
        .as_array()
        .unwrap()
        .iter()
        .find(|key| key["time_s"] == json!(0.25))
        .expect("rotation key");
    assert_eq!(rotation_key["value"], json!(0.5));
    let translation_key = track["translation"]
        .as_array()
        .unwrap()
        .iter()
        .find(|key| key["time_s"] == json!(0.25))
        .expect("translation key");
    assert_eq!(translation_key["value"], json!({"x": 1.0, "y": 2.0}));
    assert_eq!(
        fs::read(&input).unwrap(),
        original,
        "input must stay unchanged"
    );

    // A failed batch rolls back completely and writes no output file.
    let bad_commands = temp.path("bad.json");
    fs::write(
        &bad_commands,
        serde_json::to_string(&json!([
            {
                "type": "set_keyframe",
                "clip": "wave",
                "node": "head",
                "channel": "rotation",
                "time_s": 0.3,
                "value": 0.75
            },
            {
                "type": "set_keyframe",
                "clip": "missing_clip",
                "node": "head",
                "channel": "rotation",
                "time_s": 0.4,
                "value": 0.1
            }
        ]))
        .unwrap(),
    )
    .expect("write bad commands");
    let blocked_output = temp.path("blocked.json");
    let (code, failed) = run_json(&[
        "apply".into(),
        arg(&input),
        "--commands".into(),
        arg(&bad_commands),
        "--output".into(),
        arg(&blocked_output),
    ]);
    assert_eq!(code, 1, "{failed}");
    assert_eq!(failed["ok"], json!(false));
    assert_eq!(failed["error"]["code"], json!("unknown_id"));
    assert!(
        failed["error"]["message"]
            .as_str()
            .unwrap()
            .contains("missing_clip")
    );
    assert_eq!(
        fs::read(&input).unwrap(),
        original,
        "failed batch changed input"
    );
    assert!(
        !blocked_output.exists(),
        "failed apply created an output file"
    );

    // Stale base revision is reported with canonical expected/actual fields.
    let (code, stale) = run_json(&[
        "apply".into(),
        arg(&input),
        "--commands".into(),
        arg(&good_commands),
        "--base-revision".into(),
        "7".into(),
    ]);
    assert_eq!(code, 1, "{stale}");
    assert_eq!(stale["error"]["code"], json!("stale_revision"));
    assert_eq!(stale["error"]["expected"], json!(7));
    assert_eq!(stale["error"]["actual"], json!(0));
    assert_eq!(
        fs::read(&input).unwrap(),
        original,
        "stale apply changed input"
    );

    // Envelope form carries base_revision too.
    let envelope_commands = temp.path("envelope.json");
    fs::write(
        &envelope_commands,
        serde_json::to_string(&json!({
            "base_revision": 3,
            "commands": [{
                "type": "set_keyframe",
                "clip": "wave",
                "node": "head",
                "channel": "rotation",
                "time_s": 0.25,
                "value": 0.5
            }]
        }))
        .unwrap(),
    )
    .expect("write envelope commands");
    let (code, stale) = run_json(&[
        "apply".into(),
        arg(&input),
        "--commands".into(),
        arg(&envelope_commands),
    ]);
    assert_eq!(code, 1, "{stale}");
    assert_eq!(stale["error"]["code"], json!("stale_revision"));
    assert_eq!(stale["error"]["expected"], json!(3));
}

#[test]
fn output_paths_refuse_overwrite_without_force_and_apply_writes_after_success() {
    let temp = TempDir::new("outputs");
    let input = temp.path("orbit.json");
    let original = fs::read(orbit_path()).expect("read orbit fixture");
    fs::write(&input, &original).expect("copy orbit fixture");
    let existing = temp.path("existing.json");
    fs::write(&existing, b"sentinel\n").expect("write existing output");

    let commands = temp.path("commands.json");
    fs::write(
        &commands,
        serde_json::to_string(&json!([{
            "type": "set_keyframe",
            "clip": "wave",
            "node": "head",
            "channel": "rotation",
            "time_s": 0.25,
            "value": 0.5
        }]))
        .unwrap(),
    )
    .expect("write commands");

    let (code, rejected) = run_json(&[
        "apply".into(),
        arg(&input),
        "--commands".into(),
        arg(&commands),
        "--output".into(),
        arg(&existing),
    ]);
    assert_eq!(code, 1, "{rejected}");
    assert_eq!(rejected["error"]["code"], json!("output_exists"));
    assert_eq!(fs::read(&existing).unwrap(), b"sentinel\n");
    assert_eq!(fs::read(&input).unwrap(), original);

    let stdout = run_ok(&[
        "apply".into(),
        arg(&input),
        "--commands".into(),
        arg(&commands),
        "--output".into(),
        arg(&existing),
        "--force".into(),
    ]);
    assert!(stdout.is_empty(), "file output should not duplicate stdout");
    let written: Value =
        serde_json::from_str(&fs::read_to_string(&existing).unwrap()).expect("valid JSON output");
    assert_eq!(written["name"], json!("Orbit"));
    assert_eq!(fs::read(&input).unwrap(), original, "--force changed input");

    // Output equal to input is also refused without --force.
    let (code, rejected) = run_json(&[
        "convert".into(),
        arg(&input),
        "--to".into(),
        "ron".into(),
        "--output".into(),
        arg(&input),
    ]);
    assert_eq!(code, 1, "{rejected}");
    assert_eq!(rejected["error"]["code"], json!("output_exists"));
    assert_eq!(fs::read(&input).unwrap(), original);
}

#[test]
fn a_forced_write_cut_off_before_the_rename_keeps_the_previous_output() {
    let temp = TempDir::new("interrupted-write");
    let input = temp.path("orbit.json");
    let original = fs::read(orbit_path()).expect("read orbit fixture");
    fs::write(&input, &original).expect("copy orbit fixture");

    // A directory where the output file belongs makes the final rename fail
    // after the temporary file was already written and synced, which is what an
    // interrupted replacement looks like from the outside. Nothing may be lost
    // or left behind.
    let blocked = temp.path("blocked.ron");
    fs::create_dir_all(&blocked).expect("create blocking directory");
    let (code, failed) = run_json(&[
        "convert".into(),
        arg(&input),
        "--to".into(),
        "ron".into(),
        "--force".into(),
        "--output".into(),
        arg(&blocked),
    ]);
    assert_eq!(code, 1, "{failed}");
    assert_eq!(failed["error"]["code"], json!("io_error"));
    assert!(
        blocked.is_dir(),
        "a failed save replaced the existing path"
    );
    assert_eq!(fs::read(&input).unwrap(), original);
    let leftovers: Vec<String> = fs::read_dir(&temp.0)
        .expect("list temp dir")
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".tmp-"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "a failed save left temporary files behind: {leftovers:?}"
    );

    // A half-written temporary file from an earlier crash never blocks a later
    // save, and is never mistaken for the output.
    let stale = temp.path(".fresh.ron.tmp-1-1");
    fs::write(&stale, b"half written").expect("write stale temp");
    let fresh = temp.path("fresh.ron");
    fs::write(&fresh, b"old output").expect("write previous output");
    run_ok(&[
        "convert".into(),
        arg(&input),
        "--to".into(),
        "ron".into(),
        "--force".into(),
        "--output".into(),
        arg(&fresh),
    ]);
    assert!(fs::read_to_string(&fresh)
        .unwrap()
        .contains("schema_version"));
    assert_eq!(fs::read(&stale).unwrap(), b"half written");
    assert_eq!(fs::read(&input).unwrap(), original);
}

#[test]
fn invalid_documents_fail_every_command_with_machine_readable_diagnostics() {
    let temp = TempDir::new("invalid");
    let orbit: Value = serde_json::from_str(&fs::read_to_string(orbit_path()).unwrap()).unwrap();

    let mut unsupported = orbit.clone();
    unsupported["schema_version"] = json!(10);
    let unsupported_path = temp.path("unsupported.json");
    fs::write(
        &unsupported_path,
        serde_json::to_string(&unsupported).unwrap(),
    )
    .unwrap();

    let mut multiple_roots = orbit.clone();
    multiple_roots["skeleton"]["nodes"][2]["parent"] = Value::Null;
    let multiple_roots_path = temp.path("multiple_roots.json");
    fs::write(
        &multiple_roots_path,
        serde_json::to_string(&multiple_roots).unwrap(),
    )
    .unwrap();

    let (code, inspected) = run_json(&["inspect".into(), arg(&unsupported_path)]);
    assert_eq!(code, 1, "{inspected}");
    assert_eq!(inspected["ok"], json!(false));
    assert_eq!(
        inspected["error"]["code"],
        json!("unsupported_schema_version")
    );
    assert_eq!(inspected["error"]["variant"], json!("UnsupportedVersion"));

    let (code, converted) = run_json(&[
        "convert".into(),
        arg(&multiple_roots_path),
        "--to".into(),
        "ron".into(),
    ]);
    assert_eq!(code, 1, "{converted}");
    assert_eq!(converted["ok"], json!(false));
    assert_eq!(converted["error"]["code"], json!("invalid_document"));
    assert_eq!(converted["error"]["variant"], json!("MultipleRoots"));

    let commands = temp.path("commands.json");
    fs::write(&commands, "[]").unwrap();
    let (code, applied) = run_json(&[
        "apply".into(),
        arg(&unsupported_path),
        "--commands".into(),
        arg(&commands),
    ]);
    assert_eq!(code, 1, "{applied}");
    assert_eq!(applied["ok"], json!(false));
    assert_eq!(
        applied["error"]["code"],
        json!("unsupported_schema_version")
    );

    let (code, sampled) = run_json(&[
        "sample".into(),
        arg(&multiple_roots_path),
        "--skin".into(),
        "orbit".into(),
        "--time".into(),
        "0".into(),
    ]);
    assert_eq!(code, 1, "{sampled}");
    assert_eq!(sampled["ok"], json!(false));
    assert_eq!(sampled["error"]["code"], json!("invalid_document"));

    let (code, parse_error) = run_json(&["inspect".into(), arg(temp.path("missing.json"))]);
    assert_eq!(code, 1);
    assert_eq!(parse_error["error"]["code"], json!("io_error"));
}

#[test]
fn convert_roundtrips_json_ron_and_ron_json() {
    let temp = TempDir::new("convert");
    let orbit_arg = arg(orbit_path());
    let original_text = fs::read_to_string(orbit_path()).unwrap();
    let original: AnimDocument =
        AnimDocument::from_json(&original_text).expect("orbit fixture validates");

    let ron_path = temp.path("orbit.ron");
    let stdout = run_ok(&[
        "convert".into(),
        orbit_arg.clone(),
        "--to".into(),
        "ron".into(),
        "--output".into(),
        arg(&ron_path),
    ]);
    assert!(stdout.is_empty());
    let ron_text = fs::read_to_string(&ron_path).expect("written RON");
    assert!(ron_text.contains("schema_version"));
    assert!(!ron_text.trim_start().starts_with('{'));

    let json_path = temp.path("orbit.json");
    run_ok(&[
        "convert".into(),
        arg(&ron_path),
        "--to".into(),
        "json".into(),
        "--output".into(),
        arg(&json_path),
    ]);
    let roundtripped_text = fs::read_to_string(&json_path).unwrap();
    let roundtripped =
        AnimDocument::from_json(&roundtripped_text).expect("roundtripped JSON validates");
    assert_eq!(roundtripped, original);

    let stdout_text = run_ok(&[
        "convert".into(),
        arg(&ron_path),
        "--format".into(),
        "json".into(),
    ]);
    let stdout_document = AnimDocument::from_json(&stdout_text).expect("stdout JSON validates");
    assert_eq!(stdout_document, original);
    let _ = serde_json::from_str::<Value>(&stdout_text).expect("stdout is JSON");

    let ron_again = temp.path("orbit-again.ron");
    run_ok(&[
        "convert".into(),
        arg(&json_path),
        "--to".into(),
        "ron".into(),
        "--output".into(),
        arg(&ron_again),
    ]);
    assert_eq!(
        fs::read_to_string(&ron_path).unwrap(),
        fs::read_to_string(&ron_again).unwrap(),
        "RON roundtrip must be deterministic"
    );

    let (code, envelope) = run_json(&["validate".into(), arg(&ron_path), arg(&json_path)]);
    assert_eq!(code, 0, "{envelope}");
    assert_eq!(envelope["results"][0]["format"], json!("ron"));
    assert_eq!(envelope["results"][1]["format"], json!("json"));
}

#[test]
fn utf8_bom_json_documents_and_command_files_are_detected_and_parsed() {
    let temp = TempDir::new("bom");
    let orbit_text = fs::read_to_string(orbit_path()).expect("read orbit fixture");
    let mut bom_json = vec![0xEF, 0xBB, 0xBF];
    bom_json.extend_from_slice(orbit_text.as_bytes());
    let bom_path = temp.path("orbit-bom.json");
    fs::write(&bom_path, &bom_json).expect("write BOM JSON fixture");

    let (code, envelope) = run_json(&["validate".into(), arg(&bom_path)]);
    assert_eq!(code, 0, "{envelope}");
    assert_eq!(envelope["ok"], json!(true));
    assert_eq!(envelope["results"][0]["format"], json!("json"));
    assert_eq!(envelope["results"][0]["name"], json!("Orbit"));

    let converted = run_ok(&[
        "convert".into(),
        arg(&bom_path),
        "--to".into(),
        "ron".into(),
    ]);
    let original: AnimDocument =
        AnimDocument::from_json(&orbit_text).expect("orbit fixture validates");
    assert_eq!(
        AnimDocument::from_ron(&converted).expect("converted RON validates"),
        original
    );

    let mut bom_commands = vec![0xEF, 0xBB, 0xBF];
    bom_commands.extend_from_slice(b"[]");
    let commands_path = temp.path("commands-bom.json");
    fs::write(&commands_path, bom_commands).expect("write BOM commands fixture");
    let (code, applied) = run_json(&[
        "apply".into(),
        arg(orbit_path()),
        "--commands".into(),
        arg(&commands_path),
        "--format".into(),
        "json".into(),
    ]);
    assert_eq!(code, 0, "{applied}");
    assert_eq!(applied["name"], json!("Orbit"));

    let empty_bom = temp.path("empty-bom.json");
    fs::write(&empty_bom, b"\xEF\xBB\xBF  \n").expect("write BOM-only fixture");
    let (code, error) = run_json(&["inspect".into(), arg(&empty_bom)]);
    assert_eq!(code, 1);
    assert_eq!(error["error"]["code"], json!("parse_error"));
    assert_eq!(
        error["error"]["message"],
        json!("document content is empty")
    );
}

#[test]
fn forced_output_refuses_input_and_commands_aliases_and_keeps_unrelated_replacements() {
    let temp = TempDir::new("protected");
    let input = temp.path("orbit.json");
    let original = fs::read(orbit_path()).expect("read orbit fixture");
    fs::write(&input, &original).expect("copy orbit fixture");
    let sub = temp.path("sub");
    fs::create_dir_all(&sub).expect("create subdir");
    let normalized_input = sub.join("..").join("orbit.json");

    let (code, direct) = run_json(&[
        "convert".into(),
        arg(&input),
        "--to".into(),
        "ron".into(),
        "--force".into(),
        "--output".into(),
        arg(&input),
    ]);
    assert_eq!(code, 1, "{direct}");
    assert_eq!(direct["ok"], json!(false));
    assert_eq!(direct["error"]["code"], json!("output_protected"));
    assert_eq!(
        fs::read(&input).unwrap(),
        original,
        "convert replaced its input"
    );

    let (code, normalized) = run_json(&[
        "convert".into(),
        arg(&input),
        "--to".into(),
        "json".into(),
        "--force".into(),
        "--output".into(),
        arg(&normalized_input),
    ]);
    assert_eq!(code, 1, "{normalized}");
    assert_eq!(normalized["error"]["code"], json!("output_protected"));
    assert_eq!(
        fs::read(&input).unwrap(),
        original,
        "convert replaced its input through a normalized alias"
    );

    #[cfg(unix)]
    {
        let symlink = temp.path("orbit-link.json");
        std::os::unix::fs::symlink(&input, &symlink).expect("create symlink alias");
        let (code, linked) = run_json(&[
            "convert".into(),
            arg(&input),
            "--to".into(),
            "ron".into(),
            "--force".into(),
            "--output".into(),
            arg(&symlink),
        ]);
        assert_eq!(code, 1, "{linked}");
        assert_eq!(linked["error"]["code"], json!("output_protected"));
        assert_eq!(
            fs::read(&input).unwrap(),
            original,
            "convert replaced its input through a symlink alias"
        );
        assert!(
            fs::canonicalize(&symlink).unwrap() == fs::canonicalize(&input).unwrap(),
            "symlink alias must remain intact"
        );
    }

    let commands = temp.path("commands.json");
    let commands_bytes = serde_json::to_vec(&json!([{
        "type": "set_keyframe",
        "clip": "wave",
        "node": "head",
        "channel": "rotation",
        "time_s": 0.25,
        "value": 0.5
    }]))
    .unwrap();
    fs::write(&commands, &commands_bytes).expect("write commands");
    let normalized_commands = sub.join("..").join("commands.json");

    let (code, apply_input) = run_json(&[
        "apply".into(),
        arg(&input),
        "--commands".into(),
        arg(&commands),
        "--force".into(),
        "--output".into(),
        arg(&input),
    ]);
    assert_eq!(code, 1, "{apply_input}");
    assert_eq!(apply_input["error"]["code"], json!("output_protected"));
    assert_eq!(
        fs::read(&input).unwrap(),
        original,
        "apply replaced its input"
    );
    assert_eq!(fs::read(&commands).unwrap(), commands_bytes);

    let (code, apply_commands) = run_json(&[
        "apply".into(),
        arg(&input),
        "--commands".into(),
        arg(&commands),
        "--force".into(),
        "--output".into(),
        arg(&normalized_commands),
    ]);
    assert_eq!(code, 1, "{apply_commands}");
    assert_eq!(apply_commands["error"]["code"], json!("output_protected"));
    assert_eq!(
        fs::read(&commands).unwrap(),
        commands_bytes,
        "apply replaced its commands file through a normalized alias"
    );
    assert_eq!(fs::read(&input).unwrap(), original);

    // Forced replacement of an unrelated explicit output still works.
    let unrelated = temp.path("unrelated.ron");
    fs::write(&unrelated, b"old output").expect("write unrelated output");
    run_ok(&[
        "convert".into(),
        arg(&input),
        "--to".into(),
        "ron".into(),
        "--force".into(),
        "--output".into(),
        arg(&unrelated),
    ]);
    let converted = fs::read_to_string(&unrelated).unwrap();
    assert!(converted.contains("schema_version"));
    assert_eq!(fs::read(&input).unwrap(), original);
}

#[test]
fn help_version_and_usage_errors_are_machine_readable() {
    let help = run_ok(&["--help".into()]);
    assert!(help.contains("avengine-animator-cli validate"));
    assert!(help.contains("--commands"));

    let version = run_ok(&["--version".into()]);
    assert!(version.starts_with("avengine-animator-cli "));

    let (code, unknown) = run_json(&["frobnicate".into()]);
    assert_eq!(code, 2);
    assert_eq!(unknown["ok"], json!(false));
    assert_eq!(unknown["error"]["code"], json!("invalid_argument"));

    let (code, bad_flag) = run_json(&["inspect".into(), "--bogus".into()]);
    assert_eq!(code, 2);
    assert_eq!(bad_flag["error"]["code"], json!("invalid_argument"));

    let commands = arg(manifest_dir().join("fixtures-does-not-exist.json"));
    let (code, bad_commands) = run_json(&[
        "apply".into(),
        arg(orbit_path()),
        "--commands".into(),
        commands,
    ]);
    assert_eq!(code, 1);
    assert_eq!(bad_commands["error"]["code"], json!("io_error"));
}
