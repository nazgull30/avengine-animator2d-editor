//! Document-command tests for symmetric pairs: explicit declaration, canonical
//! order, the reference and conflict lifecycle, and persistence through the
//! store's RON/JSON round trip. Pairs are metadata only, so they never change
//! the objects they name or their annotations.
use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, find_object_annotation, find_symmetric_pair,
    remove_symmetric_pair, set_symmetric_pair, symmetric_counterpart,
};
use avengine_animator_schema::{
    AnimDocument, ConstraintId, ConstraintKind, NodeId, ObjectRef, SymmetricPair, Transform2d,
    ValidationError,
};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> ObjectRef {
    ObjectRef::Node {
        node: NodeId::from(id),
    }
}

fn constraint(id: &str) -> ObjectRef {
    ObjectRef::Constraint {
        constraint: ConstraintId::from(id),
    }
}

fn set_pair(left: ObjectRef, right: ObjectRef) -> Command {
    Command::SetSymmetricPair { left, right }
}

fn labels(document: &AnimDocument) -> Vec<String> {
    document
        .symmetric_pairs
        .iter()
        .map(SymmetricPair::label)
        .collect()
}

#[test]
fn set_and_remove_pair_through_the_store() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let revision = store
        .apply(0, set_pair(node("chest"), node("pelvis")))
        .expect("pair is accepted");
    assert_eq!(revision, 1);

    let stored = find_symmetric_pair(store.document(), &node("chest")).expect("pair is stored");
    assert!(stored.contains(&node("pelvis")));
    assert_eq!(
        symmetric_counterpart(store.document(), &node("chest")),
        Some(&node("pelvis"))
    );
    assert_eq!(
        symmetric_counterpart(store.document(), &node("pelvis")),
        Some(&node("chest"))
    );

    // Declaring the same pair in the other order is a no-op rather than a
    // second entry.
    let revision = store
        .apply(1, set_pair(node("pelvis"), node("chest")))
        .expect("reversed declaration is accepted");
    assert_eq!(revision, 2);
    assert_eq!(store.document().symmetric_pairs.len(), 1);

    let revision = store
        .apply(
            2,
            Command::RemoveSymmetricPair {
                left: node("pelvis"),
                right: node("chest"),
            },
        )
        .expect("pair is removed in either order");
    assert_eq!(revision, 3);
    assert!(store.document().symmetric_pairs.is_empty());
    // Removing an absent pair still succeeds: the postcondition holds.
    store
        .apply(
            3,
            Command::RemoveSymmetricPair {
                left: node("pelvis"),
                right: node("chest"),
            },
        )
        .expect("absent pair is not an error");
}

#[test]
fn pairs_are_stored_in_canonical_order_and_survive_encoding() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, set_pair(node("pelvis"), node("chest")))
        .expect("pair accepted");
    store
        .apply(1, set_pair(node("head"), node("root")))
        .expect("pair accepted");
    let document = store.document();
    let ordered = labels(document);
    assert_eq!(ordered.len(), 2);

    let json = document.to_json().expect("json emits");
    let ron = document.to_ron().expect("ron emits");
    let from_json = AnimDocument::from_json(&json).expect("json parses and validates");
    let from_ron = AnimDocument::from_ron(&ron).expect("ron parses and validates");
    assert_eq!(labels(&from_json), ordered, "json preserves pair order");
    assert_eq!(labels(&from_ron), ordered, "ron preserves pair order");
    // Canonical storage means the two ends are ordered by ObjectRef, so the
    // declaration order of a single pair is not visible in the document.
    for pair in &document.symmetric_pairs {
        assert!(pair.left <= pair.right, "pair ends are canonical");
    }
    let mut sorted = document.symmetric_pairs.clone();
    sorted.sort();
    assert_eq!(sorted, document.symmetric_pairs, "pairs are sorted");
}

#[test]
fn unknown_self_and_conflicting_pairs_are_rejected_atomically() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let missing = ObjectRef::Node {
        node: NodeId::from("missing_bone"),
    };
    let error = store
        .apply(0, set_pair(node("chest"), missing))
        .expect_err("unknown end is rejected");
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert!(store.document().symmetric_pairs.is_empty());

    let error = store
        .apply(0, set_pair(node("chest"), node("chest")))
        .expect_err("self pair is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);

    store
        .apply(0, set_pair(node("chest"), node("pelvis")))
        .expect("pair accepted");
    let before = store.document().clone();
    let error = store
        .apply(1, set_pair(node("chest"), node("head")))
        .expect_err("conflict is rejected instead of silently replacing");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before, "rejected edit leaves no trace");
}

#[test]
fn pairs_leave_annotations_and_objects_untouched() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(
            0,
            Command::SetObjectAnnotation {
                target: node("chest"),
                roles: vec!["socket".to_owned()],
                tags: vec!["left_side".to_owned()],
            },
        )
        .expect("annotation accepted");
    let revision = store
        .apply(1, set_pair(node("chest"), node("pelvis")))
        .expect("pair accepted");
    assert_eq!(revision, 2);
    let annotation =
        find_object_annotation(store.document(), &node("chest")).expect("annotation remains");
    assert_eq!(annotation.roles, vec!["socket".to_owned()]);
    assert_eq!(annotation.tags, vec!["left_side".to_owned()]);
    assert_eq!(
        store.document().skeleton.nodes.len(),
        orbit_document().skeleton.nodes.len()
    );

    // An annotation edit does not disturb the pair either.
    store
        .apply(
            2,
            Command::RemoveObjectAnnotation {
                target: node("chest"),
            },
        )
        .expect("annotation removed");
    assert_eq!(
        symmetric_counterpart(store.document(), &node("chest")),
        Some(&node("pelvis"))
    );
}

#[test]
fn deleting_an_object_drops_its_pair_in_the_same_revision() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(
            0,
            Command::AddConstraint {
                id: ConstraintId::from("mirror_pose"),
                name: String::new(),
                enabled: true,
                blend: 1.0,
                kind: ConstraintKind::Transform {
                    node: NodeId::from("chest"),
                    target: NodeId::from("pelvis"),
                    translation: true,
                    rotation: false,
                    scale: false,
                    offset: Transform2d::default(),
                },
            },
        )
        .expect("constraint added");
    let pair_target = constraint("mirror_pose");
    let paired_node = node("pelvis");
    store
        .apply(1, set_pair(pair_target.clone(), paired_node.clone()))
        .expect("pair accepted");
    assert_eq!(store.document().symmetric_pairs.len(), 1);

    store
        .apply(
            2,
            Command::DeleteConstraint {
                id: ConstraintId::from(pair_target.id()),
            },
        )
        .expect("constraint deleted");
    assert!(
        store.document().symmetric_pairs.is_empty(),
        "a pair never outlives an object it names"
    );
    store
        .document()
        .validate()
        .expect("the document stays valid without the dangling pair");
}

#[test]
fn the_document_helpers_match_command_behavior() {
    let mut document = orbit_document();
    assert!(set_symmetric_pair(&mut document, node("chest"), node("pelvis")).expect("accepted"));
    assert!(!set_symmetric_pair(&mut document, node("pelvis"), node("chest")).expect("idempotent"));
    assert_eq!(
        set_symmetric_pair(&mut document, node("chest"), node("head"))
            .expect_err("conflict")
            .to_string(),
        "node chest is already paired with node pelvis; cannot also pair it with node head"
    );
    assert!(remove_symmetric_pair(
        &mut document,
        &node("pelvis"),
        &node("chest")
    ));
    assert!(!remove_symmetric_pair(
        &mut document,
        &node("pelvis"),
        &node("chest")
    ));
    assert_eq!(
        set_symmetric_pair(&mut document, node("chest"), node("chest"))
            .expect_err("self pair")
            .to_string(),
        "node chest cannot be paired with itself"
    );

    // Directly injecting a dangling pair is caught by validation.
    document
        .symmetric_pairs
        .push(SymmetricPair::new(node("chest"), node("missing")));
    assert!(matches!(
        document.validate(),
        Err(ValidationError::UnknownReference { .. })
    ));
}

#[test]
fn pair_with_a_constraint_keeps_other_constraint_data_intact() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let first = ConstraintId::from("mirror_pose");
    store
        .apply(
            0,
            Command::AddConstraint {
                id: first.clone(),
                name: "Mirror".to_owned(),
                enabled: true,
                blend: 0.5,
                kind: ConstraintKind::Transform {
                    node: NodeId::from("chest"),
                    target: NodeId::from("pelvis"),
                    translation: true,
                    rotation: true,
                    scale: false,
                    offset: Transform2d::default(),
                },
            },
        )
        .expect("constraint added");
    let count = store.document().constraints.len();
    store
        .apply(1, set_pair(constraint(first.as_str()), node("pelvis")))
        .expect("pair accepted");
    assert_eq!(store.document().constraints.len(), count);
    let stored = store
        .document()
        .constraints
        .iter()
        .find(|entry| entry.id == first)
        .expect("constraint remains");
    assert_eq!(stored.name, "Mirror");
    assert!((stored.blend - 0.5).abs() < f64::EPSILON);
    assert!(stored.enabled);
}
