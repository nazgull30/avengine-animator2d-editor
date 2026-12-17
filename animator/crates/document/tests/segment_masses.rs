//! Direct segment-mass edit tests: canonical order, validation and persistence.

use avengine_animator_document::{
    find_segment_mass, remove_segment_mass, segment_mass, set_segment_mass, SegmentMassEditError,
};
use avengine_animator_schema::{AnimDocument, NodeId};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

#[test]
fn assign_replace_and_remove_keep_canonical_order() {
    let mut doc = orbit_document();
    assert_eq!(segment_mass(&doc, &node("chest")), None);
    assert!(set_segment_mass(&mut doc, &node("chest"), 5.0).unwrap());
    assert!(!set_segment_mass(&mut doc, &node("chest"), 5.0).unwrap());
    assert_eq!(doc.segment_masses.len(), 1);
    assert_eq!(find_segment_mass(&doc, &node("chest")).unwrap().mass, 5.0);

    // Insert lower and higher ids in non-sorted order.
    assert!(set_segment_mass(&mut doc, &node("shin.R"), 2.0).unwrap());
    assert!(set_segment_mass(&mut doc, &node("forearm.L"), 1.0).unwrap());
    let ids: Vec<&str> = doc
        .segment_masses
        .iter()
        .map(|entry| entry.node.as_str())
        .collect();
    let mut sorted = ids.clone();
    sorted.sort_unstable();
    assert_eq!(ids, sorted, "assignments stay sorted by node id");

    assert!(set_segment_mass(&mut doc, &node("forearm.L"), 3.0).unwrap());
    assert_eq!(segment_mass(&doc, &node("forearm.L")), Some(3.0));
    doc.validate().expect("edited document validates");

    assert!(remove_segment_mass(&mut doc, &node("shin.R")));
    assert!(!remove_segment_mass(&mut doc, &node("shin.R")));
    assert_eq!(segment_mass(&doc, &node("shin.R")), None);
    doc.validate().expect("valid after removal");
}

#[test]
fn invalid_edits_leave_document_untouched() {
    let mut doc = orbit_document();
    let before = doc.clone();
    assert_eq!(
        set_segment_mass(&mut doc, &node("missing"), 1.0),
        Err(SegmentMassEditError::UnknownNode {
            node: node("missing")
        })
    );
    for bad in [0.0, -2.0, f64::NAN, f64::INFINITY] {
        assert!(matches!(
            set_segment_mass(&mut doc, &node("chest"), bad),
            Err(SegmentMassEditError::InvalidMass { node: assigned, .. }) if assigned == node("chest")
        ));
    }
    assert_eq!(doc, before);
}

#[test]
fn assigned_masses_persist_and_omit_when_empty() {
    let mut doc = orbit_document();
    let empty_json = doc.to_json().unwrap();
    assert!(!empty_json.contains("segment_masses"));

    set_segment_mass(&mut doc, &node("chest"), 4.5).unwrap();
    set_segment_mass(&mut doc, &node("head"), 1.5).unwrap();
    let json = doc.to_json().unwrap();
    let ron = doc.to_ron().unwrap();
    assert!(json.contains("segment_masses"));
    assert!(ron.contains("segment_masses"));
    let from_json = AnimDocument::from_json(&json).unwrap();
    let from_ron = AnimDocument::from_ron(&ron).unwrap();
    assert_eq!(from_json, doc);
    assert_eq!(from_ron, doc);
    assert_eq!(segment_mass(&from_json, &node("chest")), Some(4.5));
    assert_eq!(segment_mass(&from_ron, &node("head")), Some(1.5));
}
