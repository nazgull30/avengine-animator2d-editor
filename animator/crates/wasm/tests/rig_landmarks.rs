//! Host tests for the read-only layer-to-landmark proposal engine.
//!
//! Every case is data only: a reference pose expressed as landmarks, the layers
//! an assembly produced, and the suggestions the engine returns. No browser, no
//! launcher document, no MCP server and no packed atlas cell take part, which is
//! the point of the engine: a placement is an explicit reference-pose anchor and
//! is never derived from where a sheet packed a region.

use avengine_animator_schema::Vec2;
use avengine_animator_wasm::rig_landmarks::{
    Landmark, Layer, MissingProposal, MissingReason, ProposalBasis, ProposalOptions, propose,
};

fn at(x: f64, y: f64) -> Vec2 {
    Vec2::new(x, y)
}

fn landmark<'a>(
    id: &'a str,
    name: &'a str,
    parent: Option<&'a str>,
    x: f64,
    y: f64,
) -> Landmark<'a> {
    Landmark {
        id,
        name,
        parent,
        reference: at(x, y),
    }
}

fn layer<'a>(id: &'a str, name: &'a str, placement: Option<Vec2>) -> Layer<'a> {
    Layer {
        id,
        name,
        placement,
    }
}

/// A humanoid reference pose: the ids are stable rig ids, the names are display
/// text, and the positions are reference world positions in rig units.
fn humanoid<'a>() -> Vec<Landmark<'a>> {
    vec![
        landmark("root", "Root", None, 0.0, 0.0),
        landmark("pelvis", "Pelvis", Some("root"), 0.0, 0.0),
        landmark("torso", "Torso", Some("pelvis"), 0.0, 20.0),
        landmark("head", "Head", Some("torso"), 0.0, 40.0),
        landmark("upper_arm.L", "Upper Arm L", Some("torso"), 10.0, 35.0),
        landmark("forearm.L", "Forearm L", Some("upper_arm.L"), 20.0, 30.0),
        landmark("hand.L", "Hand L", Some("forearm.L"), 28.0, 26.0),
        landmark("upper_arm.R", "Upper Arm R", Some("torso"), -10.0, 35.0),
        landmark("forearm.R", "Forearm R", Some("upper_arm.R"), -20.0, 30.0),
        landmark("hand.R", "Hand R", Some("forearm.R"), -28.0, 26.0),
        landmark("thigh.L", "Thigh L", Some("pelvis"), 5.0, 0.0),
        landmark("shin.L", "Shin L", Some("thigh.L"), 5.0, -20.0),
        landmark("foot.L", "Foot L", Some("shin.L"), 7.0, -30.0),
        landmark("thigh.R", "Thigh R", Some("pelvis"), -5.0, 0.0),
        landmark("shin.R", "Shin R", Some("thigh.R"), -5.0, -20.0),
        landmark("foot.R", "Foot R", Some("shin.R"), -7.0, -30.0),
    ]
}

#[test]
fn names_and_roles_decide_without_any_geometry() {
    let landmarks = humanoid();
    let layers = [
        layer("l1", "left_arm", None),
        layer("l2", "Cape", None),
        layer("l3", "layer_014", None),
    ];
    let mut with_cape = landmarks.clone();
    with_cape.push(landmark("cape", "Cape", Some("torso"), 0.0, 10.0));

    let report = propose(&layers, &with_cape, &ProposalOptions::default());

    assert_eq!(report.proposals[0].landmark.as_deref(), Some("upper_arm.L"));
    assert_eq!(report.proposals[0].basis, Some(ProposalBasis::Role));
    assert_eq!(report.proposals[0].confidence, 0.8);

    // The written name is the artist's own vocabulary and wins outright.
    assert_eq!(report.proposals[1].landmark.as_deref(), Some("cape"));
    assert_eq!(report.proposals[1].basis, Some(ProposalBasis::Name));
    assert_eq!(report.proposals[1].confidence, 0.9);

    // An opaque name with no placement is reported, not fitted to a bone.
    assert_eq!(report.proposals[2].landmark, None);
    assert_eq!(
        report.missing,
        [MissingProposal {
            layer: "l3".to_owned(),
            reason: MissingReason::NoPlacement,
        }]
    );
}

#[test]
fn a_one_sided_rig_never_crosses_to_the_other_side() {
    let landmarks = vec![
        landmark("root", "Root", None, 0.0, 0.0),
        landmark("wing.L", "Wing L", Some("root"), 12.0, 30.0),
    ];
    let layers = [
        layer("l1", "left_wing", None),
        layer("l2", "right_wing", None),
        // Placed right next to the only wing, which still must not bind it.
        layer("l3", "right_wing", Some(at(12.0, 30.0))),
    ];
    let options = ProposalOptions {
        max_distance: 20.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    assert_eq!(report.proposals[0].landmark.as_deref(), Some("wing.L"));
    assert_eq!(report.proposals[1].landmark, None);
    assert_eq!(report.proposals[2].landmark, None);
    assert_eq!(report.proposals[2].basis, None);
    assert_eq!(report.missing.len(), 2);
    assert_eq!(report.missing[1].reason, MissingReason::NoLandmark);
}

#[test]
fn equal_name_and_role_evidence_stays_ambiguous() {
    let landmarks = humanoid();
    // `arm` names no side, so both upper arms are equally good.
    let layers = [layer("l1", "arm", None)];

    let report = propose(&layers, &landmarks, &ProposalOptions::default());

    assert_eq!(report.proposals[0].landmark, None);
    assert_eq!(report.proposals[0].basis, None);
    assert_eq!(report.proposals[0].confidence, 0.0);
    assert_eq!(
        report.proposals[0].candidates,
        ["upper_arm.L", "upper_arm.R"]
    );
    assert!(report.missing.is_empty());
}

#[test]
fn equal_geometry_stays_ambiguous_and_reports_both_candidates() {
    let landmarks = vec![
        landmark("prop.L", "Prop L", None, 10.0, 0.0),
        landmark("prop.R", "Prop R", None, -10.0, 0.0),
    ];
    let layers = [layer("l1", "layer_002", Some(at(0.0, 0.0)))];
    let options = ProposalOptions {
        max_distance: 20.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    // Both prop origins are ten units away, so the engine reports the tie
    // instead of choosing by input order.
    assert_eq!(report.proposals[0].landmark, None);
    assert_eq!(report.proposals[0].candidates, ["prop.L", "prop.R"]);
}

#[test]
fn opaque_names_resolve_by_placement_along_a_bone() {
    let landmarks = humanoid();
    // Halfway along the left forearm, which is a segment and not a point.
    let layers = [layer("l1", "layer_014", Some(at(24.0, 28.0)))];
    let options = ProposalOptions {
        max_distance: 8.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    assert_eq!(report.proposals[0].landmark.as_deref(), Some("forearm.L"));
    assert_eq!(report.proposals[0].basis, Some(ProposalBasis::Geometry));
    assert_eq!(report.proposals[0].confidence, 0.6);
    assert!(report.missing.is_empty());
}

#[test]
fn a_sided_layer_requires_a_landmark_of_its_own_side() {
    let landmarks = humanoid();
    let layers = [layer("l1", "L_leg_layer", Some(at(5.0, -10.0)))];
    let options = ProposalOptions {
        max_distance: 8.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    // `L_leg` names the left thigh, and the only left segment within reach is
    // the left thigh, so geometry may decide with the side respected.
    assert_eq!(report.proposals[0].landmark.as_deref(), Some("thigh.L"));
    assert_eq!(report.proposals[0].basis, Some(ProposalBasis::Role));
}

#[test]
fn nonhuman_names_beat_a_nearer_humanoid_bone() {
    let mut landmarks = humanoid();
    landmarks.push(landmark("tail", "Tail", Some("pelvis"), 0.0, -6.0));
    // The tail layer sits on the right thigh, which geometry would prefer, but
    // its name already names a landmark the rig has.
    let layers = [layer("l1", "tail", Some(at(-5.0, -10.0)))];
    let options = ProposalOptions {
        max_distance: 50.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    assert_eq!(report.proposals[0].landmark.as_deref(), Some("tail"));
    assert_eq!(report.proposals[0].basis, Some(ProposalBasis::Name));
}

#[test]
fn a_missing_landmark_stays_unassigned_instead_of_snapping_to_a_bone() {
    let landmarks = vec![
        landmark("root", "Root", None, 0.0, 0.0),
        landmark("torso", "Torso", Some("root"), 0.0, 20.0),
    ];
    // There is no hair bone and the layer is far outside the radius.
    let layers = [layer("l1", "hair", Some(at(0.0, 120.0)))];
    let options = ProposalOptions {
        max_distance: 16.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    assert_eq!(report.proposals[0].landmark, None);
    assert_eq!(report.missing.len(), 1);
    assert_eq!(report.missing[0].reason, MissingReason::NoLandmark);
    assert_eq!(report.missing[0].layer, "l1");
}

#[test]
fn geometry_is_opt_in() {
    let landmarks = humanoid();
    let layers = [layer("l1", "layer_009", Some(at(24.0, 28.0)))];

    let disabled = propose(&layers, &landmarks, &ProposalOptions::default());
    assert_eq!(disabled.proposals[0].landmark, None);
    assert_eq!(disabled.missing[0].reason, MissingReason::GeometryDisabled);

    let enabled = propose(
        &layers,
        &landmarks,
        &ProposalOptions {
            max_distance: 8.0,
            ..ProposalOptions::default()
        },
    );
    assert_eq!(enabled.proposals[0].landmark.as_deref(), Some("forearm.L"));
}

#[test]
fn an_unplaced_layer_is_never_a_packed_cell() {
    let landmarks = humanoid();
    // The same opaque layer twice: the packed row carries a cell rectangle, but
    // the engine only ever sees the resolved placement. Without one it stays
    // unassigned even when geometry is enabled.
    let layers = [
        layer("packed", "layer_007", None),
        layer("placed", "layer_007", Some(at(24.0, 28.0))),
    ];
    let options = ProposalOptions {
        max_distance: 8.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    assert_eq!(report.proposals[0].landmark, None);
    assert_eq!(report.missing[0].reason, MissingReason::NoPlacement);
    assert_eq!(report.proposals[1].landmark.as_deref(), Some("forearm.L"));
}

#[test]
fn manual_assignments_survive_and_refused_hints_are_reported() {
    let landmarks = humanoid();
    let layers = [
        layer("l1", "left_arm", None),
        layer("l2", "layer_003", Some(at(24.0, 28.0))),
    ];
    let hints = [
        // Contradicts the name, the role and the side, and still stands.
        ("l1", "hand.R"),
        ("l2", "shin.L"),
        ("ghost", "head"),
        ("l2", "missing_bone"),
        ("l2", "hand.L"),
    ];
    let options = ProposalOptions {
        hints: &hints,
        max_distance: 8.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    assert_eq!(report.proposals[0].landmark.as_deref(), Some("hand.R"));
    assert_eq!(report.proposals[0].basis, Some(ProposalBasis::Manual));
    assert_eq!(report.proposals[0].confidence, 1.0);
    // The first honoured hint for a layer wins; the later one is refused.
    assert_eq!(report.proposals[1].landmark.as_deref(), Some("shin.L"));
    assert_eq!(report.proposals[1].basis, Some(ProposalBasis::Manual));
    assert!(report.missing.is_empty());

    let reasons: Vec<(&str, &str)> = report
        .rejected_hints
        .iter()
        .map(|hint| (hint.reason, hint.landmark.as_str()))
        .collect();
    assert_eq!(
        reasons,
        [
            ("unknown-layer", "head"),
            ("unknown-landmark", "missing_bone"),
            ("duplicate-layer", "hand.L"),
        ]
    );
}

#[test]
fn several_layers_may_share_one_landmark() {
    let landmarks = humanoid();
    let layers = [
        layer("l1", "left_arm", None),
        layer("l2", "arm.L", None),
        layer("l3", "Forearm L", None),
    ];

    let report = propose(&layers, &landmarks, &ProposalOptions::default());

    assert_eq!(report.proposals[0].landmark.as_deref(), Some("upper_arm.L"));
    assert_eq!(report.proposals[1].landmark.as_deref(), Some("upper_arm.L"));
    assert_eq!(report.proposals[2].landmark.as_deref(), Some("forearm.L"));
    assert!(report.missing.is_empty());
}

#[test]
fn the_same_input_always_yields_the_same_report() {
    let mut landmarks = humanoid();
    landmarks.push(landmark("tail", "Tail", Some("pelvis"), 0.0, -6.0));
    let layers = [
        layer("l1", "left_arm", None),
        layer("l2", "tail", Some(at(-5.0, -10.0))),
        layer("l3", "layer_014", Some(at(24.0, 28.0))),
        layer("l4", "right_wing", None),
    ];
    let options = ProposalOptions {
        max_distance: 8.0,
        ..ProposalOptions::default()
    };

    let first = propose(&layers, &landmarks, &options);
    let second = propose(&layers, &landmarks, &options);

    assert_eq!(first, second);
    let order: Vec<&str> = first
        .proposals
        .iter()
        .map(|proposal| proposal.layer.as_str())
        .collect();
    assert_eq!(order, ["l1", "l2", "l3", "l4"]);
}

#[test]
fn a_wide_tie_epsilon_makes_nearer_bones_ambiguous() {
    let landmarks = humanoid();
    // Near the hand but close enough to the forearm end that a wide epsilon
    // treats both endings as equal.
    let layers = [layer("l1", "layer_011", Some(at(26.0, 27.0)))];
    let options = ProposalOptions {
        max_distance: 10.0,
        tie_epsilon: 5.0,
        ..ProposalOptions::default()
    };

    let report = propose(&layers, &landmarks, &options);

    assert_eq!(report.proposals[0].landmark, None);
    assert_eq!(report.proposals[0].candidates, ["forearm.L", "hand.L"]);
}
