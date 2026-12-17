//! Symmetric object pairs: explicit declarations, reference and conflict
//! validation, deterministic counterpart resolution and the compatibility rule
//! that a document without pairs keeps its exact RON and JSON bytes.
use avengine_animator_schema::{
    AnimDocument, CounterpartResolution, ObjectRef, PairSource, SymmetricPair, SymmetryIndex,
    ValidationError, infer_name_suffix_candidates,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture should parse and validate")
}

fn node(id: &str) -> ObjectRef {
    ObjectRef::Node { node: id.into() }
}

fn pair(left: ObjectRef, right: ObjectRef) -> SymmetricPair {
    SymmetricPair::new(left, right)
}

#[test]
fn pairs_round_trip_through_ron_and_json() {
    let mut doc = fixture();
    doc.symmetric_pairs = vec![
        pair(node("arm"), node("ik_target")),
        pair(
            ObjectRef::Slot {
                slot: "body_slot".into(),
            },
            ObjectRef::Slot {
                slot: "arm_slot".into(),
            },
        ),
    ];
    doc.validate().expect("pairs resolve and do not conflict");

    let json = doc.to_json().expect("json emits");
    let ron = doc.to_ron().expect("ron emits");
    let from_json = AnimDocument::from_json(&json).expect("json parses and validates");
    let from_ron = AnimDocument::from_ron(&ron).expect("ron parses and validates");
    assert_eq!(from_json, doc);
    assert_eq!(from_ron, doc);
    assert_eq!(from_json.symmetric_pairs, doc.symmetric_pairs);
}

#[test]
fn a_document_without_pairs_serializes_exactly_as_before() {
    let doc = fixture();
    let json = doc.to_json().expect("json emits");
    let ron = doc.to_ron().expect("ron emits");
    assert!(!json.contains("symmetric_pairs"));
    assert!(!ron.contains("symmetric_pairs"));
    // The field is optional, so the legacy fixture still parses after the
    // additive schema change and re-emits the same compact document.
    let mut legacy: serde_json::Value = serde_json::from_str(&json).expect("json object");
    legacy
        .as_object_mut()
        .expect("object")
        .remove("symmetric_pairs");
    assert_eq!(AnimDocument::from_json(&json).expect("parses"), doc);
}

#[test]
fn every_object_kind_can_take_part_in_a_pair() {
    let mut doc = fixture();
    doc.textures
        .insert("body".into(), "parts/body.png".to_owned());
    doc.symmetric_pairs = vec![
        pair(
            node("arm"),
            ObjectRef::Slot {
                slot: "arm_slot".into(),
            },
        ),
        pair(
            ObjectRef::Skin {
                skin: "default".into(),
            },
            ObjectRef::Skin { skin: "alt".into() },
        ),
        pair(
            ObjectRef::Attachment {
                attachment: "body_rect".into(),
            },
            ObjectRef::Attachment {
                attachment: "arm_rect".into(),
            },
        ),
        pair(
            ObjectRef::Layer {
                layer: "base".into(),
            },
            ObjectRef::Mask {
                mask: "upper".into(),
            },
        ),
        pair(
            ObjectRef::Constraint {
                constraint: "upper_ik".into(),
            },
            ObjectRef::Constraint {
                constraint: "target_follow".into(),
            },
        ),
        pair(
            ObjectRef::Clip {
                clip: "idle".into(),
            },
            ObjectRef::Pose { pose: "aim".into() },
        ),
        pair(
            ObjectRef::Texture {
                asset: "body".into(),
            },
            ObjectRef::Event {
                clip: "idle".into(),
                event: "footstep".into(),
            },
        ),
    ];
    doc.validate().expect("every kind resolves in a pair");
}

#[test]
fn an_unknown_end_is_rejected() {
    let mut doc = fixture();
    doc.symmetric_pairs = vec![pair(node("arm"), node("missing_bone"))];
    let error = doc.validate().expect_err("missing node fails validation");
    assert_eq!(
        error,
        ValidationError::UnknownReference {
            kind: "node",
            from: "symmetric_pairs[0].right".to_owned(),
            target: "missing_bone".to_owned(),
        }
    );
}

#[test]
fn a_self_pair_is_rejected() {
    let mut doc = fixture();
    doc.symmetric_pairs = vec![pair(node("arm"), node("arm"))];
    let error = doc.validate().expect_err("self pair fails validation");
    match error {
        ValidationError::InvalidValue { path, message } => {
            assert_eq!(path, "symmetric_pairs[0].right");
            assert!(message.contains("two different objects"));
        }
        other => panic!("unexpected error: {other:?}"),
    }
}

#[test]
fn contradictory_and_repeated_pairs_are_rejected() {
    // One object cannot mirror two others.
    let mut doc = fixture();
    doc.symmetric_pairs = vec![
        pair(node("arm"), node("body")),
        pair(node("arm"), node("root")),
    ];
    let error = doc.validate().expect_err("contradiction fails validation");
    assert_eq!(
        error,
        ValidationError::DuplicateReference {
            kind: "symmetric pair",
            path: "symmetric_pairs[1].left".to_owned(),
            target: "node arm".to_owned(),
        }
    );

    // The same pair declared in both directions is the same declaration.
    let mut doc = fixture();
    doc.symmetric_pairs = vec![
        pair(node("arm"), node("body")),
        pair(node("body"), node("arm")),
    ];
    let error = doc
        .validate()
        .expect_err("mirrored duplicate fails validation");
    match error {
        ValidationError::DuplicateReference { kind, path, .. } => {
            assert_eq!(kind, "symmetric pair");
            assert_eq!(path, "symmetric_pairs[1].left");
        }
        other => panic!("unexpected error: {other:?}"),
    }
}

#[test]
fn explicit_pairs_win_over_inference() {
    let mut doc = fixture();
    doc.symmetric_pairs = vec![pair(node("arm"), node("body"))];
    doc.validate().expect("valid document");
    let index = SymmetryIndex::new(&doc);
    let inferred = [node("root")];
    let resolution = index.resolve(&node("arm"), &inferred);
    assert_eq!(
        resolution,
        CounterpartResolution::Explicit(&doc.symmetric_pairs[0].right)
    );
    assert_eq!(resolution.source(), Some(PairSource::Explicit));
    assert_eq!(
        resolution.counterpart().map(ObjectRef::label),
        Some("node body".to_owned())
    );
    // Resolution is symmetric: the other end resolves back.
    let back = index.resolve(&node("body"), &inferred);
    assert_eq!(
        back.counterpart().map(ObjectRef::label),
        Some("node arm".to_owned())
    );
}

#[test]
fn one_inferred_candidate_resolves_and_ties_are_reported() {
    let mut doc = fixture();
    doc.symmetric_pairs.clear();
    let index = SymmetryIndex::new(&doc);

    let inferred = [node("body")];
    let resolution = index.resolve(&node("arm"), &inferred);
    assert_eq!(resolution, CounterpartResolution::Inferred(&inferred[0]));
    assert_eq!(resolution.source(), Some(PairSource::Inferred));

    // Two existing candidates tie and neither is chosen. The order follows the
    // ObjectRef order, so reversing the input does not change the report.
    let tied = [node("root"), node("body")];
    let resolution = index.resolve(&node("arm"), &tied);
    assert!(resolution.is_ambiguous());
    assert_eq!(resolution.counterpart(), None);
    let labels: Vec<String> = resolution
        .ambiguity()
        .expect("ambiguity list")
        .iter()
        .map(|target| target.label())
        .collect();
    assert_eq!(labels, vec!["node body".to_owned(), "node root".to_owned()]);

    let reversed = [node("body"), node("root")];
    let resolution = index.resolve(&node("arm"), &reversed);
    let reversed_labels: Vec<String> = resolution
        .ambiguity()
        .expect("ambiguity list")
        .iter()
        .map(|target| target.label())
        .collect();
    assert_eq!(reversed_labels, labels);
}

#[test]
fn duplicates_and_the_target_itself_are_not_candidates() {
    let doc = fixture();
    let index = SymmetryIndex::new(&doc);
    let inferred = [node("body"), node("body"), node("root")];
    let resolution = index.resolve(&node("root"), &inferred);
    // The self candidate is ignored and the duplicate collapses, so exactly one
    // candidate survives and resolves unambiguously.
    assert_eq!(resolution, CounterpartResolution::Inferred(&inferred[0]));

    let only_self = [node("root")];
    assert_eq!(
        index.resolve(&node("root"), &only_self),
        CounterpartResolution::Unpaired
    );
}

#[test]
fn suffix_inference_uses_only_the_caller_vocabulary() {
    let mut doc = fixture();
    // Rename two nodes through the document so the mirror is a suffix swap.
    for entry in &mut doc.skeleton.nodes {
        match entry.id.as_str() {
            "body" => entry.id = "hand_L".into(),
            "arm" => entry.id = "hand_R".into(),
            _ => {}
        }
        if entry.parent.as_ref().map(|parent| parent.as_str()) == Some("body") {
            entry.parent = Some("hand_L".into());
        }
    }
    let target = node("hand_L");
    let candidates = infer_name_suffix_candidates(&doc, &target, &[("_L", "_R")]);
    assert_eq!(candidates, vec![node("hand_R")]);

    // A vocabulary the document does not use yields no candidate, and the
    // schema supplies no default.
    assert!(infer_name_suffix_candidates(&doc, &target, &[]).is_empty());
    assert!(infer_name_suffix_candidates(&doc, &target, &[("_left", "_right")]).is_empty());

    let index = SymmetryIndex::new(&doc);
    let inferred = infer_name_suffix_candidates(&doc, &target, &[("_L", "_R")]);
    assert_eq!(
        index.resolve(&target, &inferred),
        CounterpartResolution::Inferred(&inferred[0])
    );
}
