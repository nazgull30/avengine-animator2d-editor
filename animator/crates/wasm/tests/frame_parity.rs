//! Native half of the native/browser frame parity check.
//!
//! The shared fixture in `tests/fixtures/frame_parity.json` names documents and
//! `SampleRequest`s. This test evaluates them through the production runtime
//! (`sample` plus `mesh_drawables`) on the host target and compares the result
//! with the committed `frame_parity_native.json` snapshot. The Node companion
//! `tests/frame_parity.mjs` evaluates the same fixture through the committed
//! browser WebAssembly package and compares it with the same snapshot, so the
//! snapshot is the bridge between the two compiled targets.
//!
//! Regenerate the snapshot after an intended runtime change:
//!
//!   cargo test --locked -p avengine-animator-wasm --test frame_parity
//!   UPDATE_FRAME_PARITY=1 cargo test --locked -p avengine-animator-wasm \
//!     --test frame_parity

use std::fs;
use std::path::{Path, PathBuf};

use avengine_animator_runtime::{Sample, SampleRequest, mesh_drawables, sample};
use avengine_animator_schema::AnimDocument;
use serde_json::{Value, json};

/// Absolute tolerance for every sampled number, in rig units or radians.
///
/// Both targets run the same `f64` runtime, so the only expected divergence is
/// the platform libm behind `sin`, `cos` and `atan2`, whose results may differ
/// by a few ulps on large-world rigs. A nanometre-scale bound stays far below
/// the smallest authored distance while still allowing that last-bit noise.
const TOLERANCE: f64 = 1e-9;

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("repository root resolves")
}

fn read_fixture() -> Value {
    let text = fs::read_to_string(fixture_dir().join("frame_parity.json"))
        .expect("frame parity fixture is readable");
    serde_json::from_str(&text).expect("frame parity fixture parses")
}

fn load_document(documents: &Value, id: &str) -> AnimDocument {
    let entry = documents
        .as_array()
        .expect("documents is an array")
        .iter()
        .find(|document| document["id"] == id)
        .unwrap_or_else(|| panic!("document {id} is listed in the fixture"));
    let path = repo_root().join(entry["path"].as_str().expect("document path"));
    let text = fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{} is readable: {error}", path.display()));
    match entry["format"].as_str().expect("document format") {
        "json" => AnimDocument::from_json(&text),
        "ron" => AnimDocument::from_ron(&text),
        other => panic!("unknown document format {other}"),
    }
    .unwrap_or_else(|error| panic!("{id} validates: {error}"))
}

fn sample_request(request: &Value) -> SampleRequest {
    SampleRequest {
        clip: request.get("clip").and_then(Value::as_str).map(Into::into),
        pose: request.get("pose").and_then(Value::as_str).map(Into::into),
        skin: request["skin"]
            .as_str()
            .expect("request skin")
            .to_owned()
            .into(),
        time_s: request["time_s"].as_f64().expect("request time_s"),
    }
}

fn vec2(value: &avengine_animator_schema::Vec2) -> Value {
    json!({ "x": value.x, "y": value.y })
}

/// One canonical frame: sampled node locals and worlds plus every resolved
/// mesh drawable. Field order is irrelevant to the comparison, and both sides
/// emit the same keys.
fn frame_of(request: &Value, document: &AnimDocument) -> Value {
    let sampled: Sample = sample(document, &sample_request(request))
        .unwrap_or_else(|error| panic!("{} samples: {error}", request["id"]));
    let meshes = mesh_drawables(document, &sampled)
        .unwrap_or_else(|error| panic!("{} meshes resolve: {error}", request["id"]));
    json!({
        "id": request["id"],
        "document": request["document"],
        "clip": request.get("clip"),
        "pose": request.get("pose"),
        "skin": request["skin"],
        "time_s": request["time_s"],
        "nodes": sampled.nodes.iter().map(|node| json!({
            "id": node.id,
            "parent": node.parent,
            "local": {
                "translation": vec2(&node.local.translation),
                "rotation_rad": node.local.rotation_rad,
                "scale": vec2(&node.local.scale),
            },
            "world": {
                "m11": node.world.m11,
                "m12": node.world.m12,
                "m21": node.world.m21,
                "m22": node.world.m22,
                "tx": node.world.tx,
                "ty": node.world.ty,
            },
        })).collect::<Vec<_>>(),
        "meshes": meshes.iter().map(|mesh| json!({
            "slot": mesh.slot,
            "attachment": mesh.attachment,
            "source_attachment": mesh.source_attachment,
            "layer": mesh.layer,
            "draw_order": mesh.draw_order,
            "asset": mesh.asset,
            "region": mesh.region,
            "positions": mesh.positions.iter().map(vec2).collect::<Vec<_>>(),
            "uvs": mesh.uvs.iter().map(vec2).collect::<Vec<_>>(),
            "indices": mesh.indices,
        })).collect::<Vec<_>>(),
    })
}

/// Recursively compare numbers with `TOLERANCE`, tracking the worst difference
/// and where it occurred, and require identical structure everywhere else.
fn compare(expected: &Value, actual: &Value, path: &str, worst: &mut (f64, String)) {
    match (expected, actual) {
        (Value::Number(left), Value::Number(right)) => {
            let left = left.as_f64().expect("number");
            let right = right.as_f64().expect("number");
            let difference = (left - right).abs();
            if difference > worst.0 {
                *worst = (difference, path.to_owned());
            }
        }
        (Value::Array(left), Value::Array(right)) => {
            assert_eq!(
                left.len(),
                right.len(),
                "{path}: array lengths differ ({left_value} vs {right_value})",
                left_value = left.len(),
                right_value = right.len()
            );
            for (index, (left, right)) in left.iter().zip(right).enumerate() {
                compare(left, right, &format!("{path}[{index}]"), worst);
            }
        }
        (Value::Object(left), Value::Object(right)) => {
            let mut left_keys = left.keys().collect::<Vec<_>>();
            let mut right_keys = right.keys().collect::<Vec<_>>();
            left_keys.sort_unstable();
            right_keys.sort_unstable();
            assert_eq!(left_keys, right_keys, "{path}: object keys differ");
            for (key, left) in left {
                compare(
                    left,
                    right.get(key).expect("key exists"),
                    &format!("{path}.{key}"),
                    worst,
                );
            }
        }
        _ => assert_eq!(expected, actual, "{path}: value differs"),
    }
}

#[test]
fn native_frames_match_the_committed_snapshot() {
    let fixture = read_fixture();
    let frames = fixture["requests"]
        .as_array()
        .expect("requests is an array")
        .iter()
        .map(|request| {
            let document = load_document(
                &fixture["documents"],
                request["document"].as_str().expect("document"),
            );
            let first = frame_of(request, &document);
            let second = frame_of(request, &document);
            assert_eq!(
                first, second,
                "{}: native sampling is not deterministic",
                request["id"]
            );
            first
        })
        .collect::<Vec<_>>();
    let actual = json!({ "format": 1, "frames": frames });

    if std::env::var("UPDATE_FRAME_PARITY").as_deref() == Ok("1") {
        let path = fixture_dir().join("frame_parity_native.json");
        fs::write(&path, format!("{actual:#}\n")).expect("snapshot is writable");
        eprintln!("updated {}", path.display());
        return;
    }

    let text = fs::read_to_string(fixture_dir().join("frame_parity_native.json"))
        .expect("committed native snapshot is readable; regenerate it with UPDATE_FRAME_PARITY=1");
    let expected: Value = serde_json::from_str(&text).expect("native snapshot parses");
    let mut worst = (0.0, String::from("<none>"));
    compare(&expected, &actual, "$", &mut worst);
    assert!(
        worst.0 <= TOLERANCE,
        "native snapshot drift {difference} at {path} exceeds {TOLERANCE}",
        difference = worst.0,
        path = worst.1
    );
    eprintln!(
        "native frame parity: {count} frames, worst difference {difference} at {path}",
        count = frames.len(),
        difference = worst.0,
        path = worst.1
    );
}
