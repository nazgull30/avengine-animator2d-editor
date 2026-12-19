//! Host tests for the bounded temporal contact-window inspection over the WASM
//! JSON adapter: authored `foot_lock` windows stay explicit, stationary authored
//! contact points become inferred windows, and a point without evidence is
//! reported as unsupported instead of a guessed interval.

use avengine_animator_wasm::AnimatorWasm;
use serde_json::{Value, json};

fn parse(text: &str) -> Value {
    serde_json::from_str(text).expect("adapter returned valid JSON")
}

fn node(id: &str, parent: Option<&str>) -> Value {
    json!({
        "id": id,
        "name": id,
        "parent": parent,
        "rest": { "translation": { "x": 0.0, "y": 0.0 }, "rotation_rad": 0.0,
                  "scale": { "x": 1.0, "y": 1.0 } },
        "local": { "translation": { "x": 0.0, "y": 0.0 }, "rotation_rad": 0.0,
                   "scale": { "x": 1.0, "y": 1.0 } },
        "length": 1.0
    })
}

fn translation(node: &str, keys: Value) -> Value {
    json!({
        "node": node,
        "translation": keys,
        "rotation": [],
        "scale": []
    })
}

fn key(time_s: f64, y: f64) -> Value {
    json!({
        "time_s": time_s,
        "value": { "x": 0.0, "y": y },
        "interpolation": { "mode": "linear" }
    })
}

/// A two-second clip: `foot` stays planted for the first half second and then
/// lifts, while `wrist` moves continuously for the whole clip.
fn document() -> Value {
    json!({
        "schema_version": 2,
        "name": "contact_windows",
        "units": { "pixels_per_unit": 1.0 },
        "default_skin": "default",
        "skeleton": {
            "nodes": [
                node("root", None),
                node("foot", Some("root")),
                node("hand", Some("root")),
                node("wrist", Some("hand"))
            ]
        },
        "slots": [],
        "skins": [{ "id": "default", "name": "Default", "slots": [] }],
        "clips": [{
            "id": "step",
            "name": "Step",
            "duration_s": 2.0,
            "looping": false,
            "mask": null,
            "transform_tracks": [
                translation("foot", json!([
                    key(0.0, 0.0), key(0.5, 0.0), key(0.75, 0.6), key(1.0, 1.2), key(2.0, 2.0)
                ])),
                translation("wrist", json!([key(0.0, 0.0), key(2.0, 2.0)]))
            ],
            "attachment_tracks": [],
            "draw_order_tracks": [],
            "influence_tracks": []
        }],
        "constraints": [{
            "id": "hand_lock",
            "name": "hand_lock",
            "enabled": true,
            "blend": 1.0,
            "kind": {
                "kind": "foot_lock",
                "node": "hand",
                "anchor": { "x": 0.0, "y": 0.0 },
                "windows": [{ "start_s": 0.25, "end_s": 1.0 }]
            }
        }],
        "contact_points": [
            { "id": "toe", "node": "foot", "kind": "contact", "local": { "x": 0.0, "y": 0.0 } },
            { "id": "palm", "node": "hand", "kind": "support", "local": { "x": 0.0, "y": 0.0 } },
            { "id": "sway", "node": "wrist", "kind": "contact", "local": { "x": 0.0, "y": 0.0 } }
        ]
    })
}

fn loaded() -> (AnimatorWasm, Value) {
    let document = document();
    let mut animator = AnimatorWasm::new();
    assert_eq!(
        parse(&animator.load_json(&document.to_string()))["ok"],
        true
    );
    (animator, document)
}

#[test]
fn contact_windows_separate_explicit_and_inferred_and_report_gaps() {
    let (animator, _) = loaded();
    let windows = parse(
        &animator.contact_windows_json(&json!({ "clip": "step", "sample_count": 9 }).to_string()),
    );
    assert_eq!(windows["ok"], true);
    assert_eq!(windows["revision"], 0);
    assert_eq!(windows["duration_s"], 2.0);
    assert_eq!(windows["sample_count"], 9);
    assert_eq!(windows["max_slide_units"], 0.0);
    assert_eq!(windows["total_windows"], 2);
    assert_eq!(windows["truncated"], false);
    // Explicit first in document order, with the points authored on its node.
    assert_eq!(
        windows["windows"],
        json!([
            {
                "source": "explicit",
                "constraint": "hand_lock",
                "node": "hand",
                "points": ["palm"],
                "enabled": true,
                "start_s": 0.25,
                "end_s": 1.0
            },
            {
                "source": "inferred",
                "point": "toe",
                "node": "foot",
                "kind": "contact",
                "start_s": 0.0,
                "end_s": 0.5,
                "samples": 3
            }
        ])
    );
    // The covered point is not inferred twice; the moving point has no evidence.
    assert_eq!(windows["total_unsupported"], 1);
    assert_eq!(
        windows["unsupported"],
        json!([{ "point": "sway", "node": "wrist", "reason": "no_evidence" }])
    );
}

#[test]
fn contact_windows_honour_the_shared_limit_and_tolerance() {
    let (animator, _) = loaded();
    let bounded = parse(&animator.contact_windows_json(
        &json!({ "clip": "step", "sample_count": 9, "limit": 1 }).to_string(),
    ));
    assert_eq!(bounded["windows"].as_array().expect("windows").len(), 1);
    assert_eq!(bounded["total_windows"], 2);
    assert_eq!(bounded["total_unsupported"], 1);
    assert_eq!(bounded["truncated"], true);

    // A tolerance above the planted segment's exact drift keeps the inference
    // and never widens it into the moving interval.
    let tolerant = parse(&animator.contact_windows_json(
        &json!({ "clip": "step", "sample_count": 9, "max_slide_units": 0.01 }).to_string(),
    ));
    assert_eq!(tolerant["max_slide_units"], 0.01);
    assert_eq!(tolerant["total_windows"], 2);
}

#[test]
fn contact_windows_reject_closed_request_errors_without_writing() {
    let (animator, _) = loaded();
    let before = parse(&animator.snapshot_json());
    for (request, code) in [
        (json!({ "clip": "missing" }), "unknown_id"),
        (
            json!({ "clip": "step", "sample_count": 2 }),
            "invalid_argument",
        ),
        (
            json!({ "clip": "step", "sample_count": 4097 }),
            "invalid_argument",
        ),
        (json!({ "clip": "step", "limit": 0 }), "invalid_argument"),
        (json!({ "clip": "step", "limit": 257 }), "invalid_argument"),
        (
            json!({ "clip": "step", "max_slide_units": -1.0 }),
            "invalid_argument",
        ),
        (json!({ "clip": "step", "extra": 1 }), "parse_error"),
        (json!({}), "parse_error"),
    ] {
        let failure = parse(&animator.contact_windows_json(&request.to_string()));
        assert_eq!(failure["ok"], false, "{request}");
        assert_eq!(failure["error"]["code"], code, "{request}");
        assert_eq!(failure["revision"], 0);
    }
    assert_eq!(parse(&animator.snapshot_json()), before);
    assert_eq!(
        parse(&animator.contact_windows_json(&json!({ "clip": "step" }).to_string()))["revision"],
        0
    );
}
