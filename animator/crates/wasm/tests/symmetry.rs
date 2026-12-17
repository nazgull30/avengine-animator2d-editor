//! Host tests for symmetric-pair commands and bounded read-only symmetry
//! inspection over the WASM JSON adapter.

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
fn pairing_commands_apply_remove_and_persist_canonically() {
    let mut animator = loaded();
    let applied = parse(&animator.apply_command_json(&json!({
        "base_revision": 0,
        "command": {
            "type": "set_symmetric_pair",
            "left": node("pelvis"),
            "right": node("chest"),
        },
    })
    .to_string()));
    assert_eq!(applied, json!({ "ok": true, "revision": 1 }));

    let snapshot = parse(&animator.snapshot_json());
    assert_eq!(
        snapshot["document"]["symmetric_pairs"],
        json!([{ "left": node("chest"), "right": node("pelvis") }])
    );

    // Re-declaring the same pair in either order is accepted without adding a
    // second entry or changing the canonical ends.
    let reordered = parse(&animator.apply_command_json(&json!({
        "base_revision": 1,
        "command": {
            "type": "set_symmetric_pair",
            "left": node("chest"),
            "right": node("pelvis"),
        },
    })
    .to_string()));
    assert_eq!(reordered, json!({ "ok": true, "revision": 2 }));
    assert_eq!(
        parse(&animator.snapshot_json())["document"]["symmetric_pairs"]
            .as_array()
            .expect("pairs")
            .len(),
        1
    );

    // Unknown, self and conflicting pairs leave the store untouched.
    for (base_revision, command) in [
        (
            2,
            json!({
                "type": "set_symmetric_pair",
                "left": node("chest"),
                "right": node("missing"),
            }),
        ),
        (
            2,
            json!({
                "type": "set_symmetric_pair",
                "left": node("chest"),
                "right": node("chest"),
            }),
        ),
        (
            2,
            json!({
                "type": "set_symmetric_pair",
                "left": node("chest"),
                "right": node("head"),
            }),
        ),
    ] {
        let rejected = parse(&animator.apply_command_json(&json!({
            "base_revision": base_revision,
            "command": command,
        })
        .to_string()));
        assert_eq!(rejected["ok"], false);
        assert_eq!(rejected["revision"], 2);
    }
    assert_eq!(animator.revision(), 2.0);
    assert_eq!(
        parse(&animator.snapshot_json())["document"]["symmetric_pairs"],
        json!([{ "left": node("chest"), "right": node("pelvis") }])
    );

    let removed = parse(&animator.apply_command_json(&json!({
        "base_revision": 2,
        "command": {
            "type": "remove_symmetric_pair",
            "left": node("pelvis"),
            "right": node("chest"),
        },
    })
    .to_string()));
    assert_eq!(removed, json!({ "ok": true, "revision": 3 }));
    let snapshot = parse(&animator.snapshot_json());
    assert_eq!(
        snapshot["document"]
            .as_object()
            .expect("document")
            .get("symmetric_pairs"),
        None,
        "empty pairs stay omitted from a snapshot"
    );
}

#[test]
fn symmetry_json_lists_pairs_bounded_and_resolves_every_outcome() {
    let mut animator = loaded();
    for (base_revision, left, right) in [
        (0, "pelvis", "chest"),
        (1, "root", "head"),
    ] {
        let applied = parse(&animator.apply_command_json(&json!({
            "base_revision": base_revision,
            "command": {
                "type": "set_symmetric_pair",
                "left": node(left),
                "right": node(right),
            },
        })
        .to_string()));
        assert_eq!(applied["ok"], true);
    }
    let before = animator.snapshot_json();

    let listed = parse(&animator.symmetry_json("{}"));
    assert_eq!(
        listed,
        json!({
            "ok": true,
            "revision": 2,
            "pairs": [
                { "left": node("chest"), "right": node("pelvis") },
                { "left": node("head"), "right": node("root") },
            ],
            "total_pairs": 2,
            "truncated": false,
        }),
    );

    let bounded = parse(&animator.symmetry_json(r#"{"limit":1}"#));
    assert_eq!(bounded["pairs"].as_array().expect("pairs").len(), 1);
    assert_eq!(bounded["total_pairs"], 2);
    assert_eq!(bounded["truncated"], true);

    let explicit = parse(&animator.symmetry_json(&json!({
        "target": node("chest"),
        "candidates": [node("root")],
    })
    .to_string()));
    assert_eq!(
        explicit["resolution"],
        json!({
            "status": "explicit",
            "source": "explicit",
            "counterpart": node("pelvis"),
            "candidates": [],
        })
    );
    assert_eq!(explicit["target"], node("chest"));

    let inferred = parse(&animator.symmetry_json(
        r#"{"target":{"kind":"node","node":"upper_arm.L"},"suffixes":[{"from":".L","to":".R"}]}"#,
    ));
    assert_eq!(
        inferred["resolution"],
        json!({
            "status": "inferred",
            "source": "inferred",
            "counterpart": node("upper_arm.R"),
            "candidates": [],
        })
    );

    let ambiguous = parse(&animator.symmetry_json(&json!({
        "target": node("forearm.L"),
        "candidates": [
            node("upper_arm.R"),
            node("forearm.R"),
            node("upper_arm.R"),
            node("forearm.L"),
            node("missing"),
        ],
    })
    .to_string()));
    assert_eq!(
        ambiguous["resolution"],
        json!({
            "status": "ambiguous",
            "source": null,
            "counterpart": null,
            "candidates": [node("forearm.R"), node("upper_arm.R")],
        }),
        "candidates are filtered, sorted and deduplicated in ObjectRef order"
    );

    let unpaired = parse(&animator.symmetry_json(&json!({
        "target": node("forearm.L"),
    })
    .to_string()));
    assert_eq!(
        unpaired["resolution"],
        json!({
            "status": "unpaired",
            "source": null,
            "counterpart": null,
            "candidates": [],
        })
    );

    // Reads never mutate the document, revision or history.
    assert_eq!(animator.snapshot_json(), before);
    assert_eq!(animator.revision(), 2.0);
}

#[test]
fn symmetry_json_rejects_malformed_and_unbounded_requests_without_writing() {
    let animator = loaded();
    let before = animator.snapshot_json();

    let unknown_target = parse(&animator.symmetry_json(&json!({
        "target": node("missing"),
    })
    .to_string()));
    assert_eq!(unknown_target["ok"], false);
    assert_eq!(unknown_target["revision"], 0);
    assert_eq!(unknown_target["error"]["code"], "unknown_id");
    assert_eq!(unknown_target["error"]["message"], "unknown node missing");

    let too_many_suffixes = json!({
        "target": node("upper_arm.L"),
        "suffixes": (0..33)
            .map(|_| json!({ "from": ".L", "to": ".R" }))
            .collect::<Vec<_>>(),
    });
    let too_many_candidates = json!({
        "target": node("upper_arm.L"),
        "candidates": (0..257)
            .map(|_| node("upper_arm.R"))
            .collect::<Vec<_>>(),
    });
    for (request, expected) in [
        (json!({ "limit": 0 }), json!({ "code": "invalid_argument" })),
        (json!({ "limit": 257 }), json!({ "code": "invalid_argument" })),
        (too_many_suffixes, json!({ "code": "invalid_argument" })),
        (too_many_candidates, json!({ "code": "invalid_argument" })),
        (
            json!({ "target": node("upper_arm.L"), "extra": true }),
            json!({ "code": "parse_error" }),
        ),
        (
            json!({ "target": node("upper_arm.L"), "suffixes": [{ "from": ".L" }] }),
            json!({ "code": "parse_error" }),
        ),
        (
            json!({ "target": { "kind": "bone", "node": "upper_arm.L" } }),
            json!({ "code": "parse_error" }),
        ),
    ] {
        let rejected = parse(&animator.symmetry_json(&request.to_string()));
        assert_eq!(rejected["ok"], false, "{request}");
        assert_eq!(rejected["revision"], 0, "{request}");
        assert_eq!(rejected["error"]["code"], expected["code"], "{request}");
    }

    assert_eq!(animator.snapshot_json(), before);
    assert_eq!(animator.revision(), 0.0);
}

#[test]
fn symmetry_commands_survive_one_atomic_batch() {
    let mut animator = loaded();
    // A batch that sets and removes a pair is one revision and leaves no pair.
    let applied = parse(&animator.apply_command_json(&json!({
        "base_revision": 0,
        "command": {
            "type": "batch",
            "commands": [
                {
                    "type": "set_symmetric_pair",
                    "left": node("chest"),
                    "right": node("pelvis"),
                },
                {
                    "type": "remove_symmetric_pair",
                    "left": node("chest"),
                    "right": node("pelvis"),
                },
            ],
        },
    })
    .to_string()));
    assert_eq!(applied, json!({ "ok": true, "revision": 1 }));
    assert_eq!(
        parse(&animator.snapshot_json())["document"]
            .as_object()
            .expect("document")
            .get("symmetric_pairs"),
        None
    );
}
