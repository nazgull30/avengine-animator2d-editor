//! Isolated tests for deterministic contact-drift correction: measured
//! displacement drops inside the selected interval, keys and sampled motion
//! outside stay exact, stationary and moving targets both work, boundaries are
//! respected, and invalid requests are rejected.

use avengine_animator_runtime::{
    ContactDriftError, ContactDriftRequest, Sample, correct_contact_drift,
};
use avengine_animator_schema::{
    AnimDocument, Interpolation, NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn approx(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "expected {expected} +/- {tolerance}, got {actual}"
    );
}

fn base_document() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    let clip = &mut doc.clips[0];
    clip.mask = None;
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.events.clear();
    clip.transform_tracks.clear();
    doc.validate().expect("base document validates");
    doc
}

fn translation_track(node: &str, keys: Vec<(f64, Vec2)>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: node.into(),
        translation: keys
            .into_iter()
            .map(|(time_s, value)| Vec2Key {
                time_s,
                value,
                interpolation: Interpolation::Linear,
            })
            .collect(),
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    }
}

fn doc_with_tracks(tracks: Vec<NodeTransformTrack>) -> AnimDocument {
    let mut doc = base_document();
    doc.clips[0].looping = false;
    doc.clips[0].duration_s = 1.0;
    doc.clips[0].transform_tracks = tracks;
    doc.validate().expect("modified document validates");
    doc
}

fn request(node: &str, start_s: f64, end_s: f64) -> ContactDriftRequest {
    ContactDriftRequest {
        clip: "idle".into(),
        pose: None,
        skin: "default".into(),
        node: node.into(),
        local: Vec2::new(0.0, 0.0),
        start_s,
        end_s,
        target: None,
    }
}

fn node_world_origin(sample: &Sample, node: &str) -> Vec2 {
    let node = sample
        .nodes
        .iter()
        .find(|item| item.id.as_str() == node)
        .expect("node sampled");
    Vec2::new(node.world.tx, node.world.ty)
}

fn node_local_translation(sample: &Sample, node: &str) -> Vec2 {
    sample
        .nodes
        .iter()
        .find(|item| item.id.as_str() == node)
        .expect("node sampled")
        .local
        .translation
}

#[test]
fn world_anchored_correction_removes_displacement_and_preserves_outside_motion() {
    let doc = doc_with_tracks(vec![translation_track(
        "body",
        vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(3.0, 0.0))],
    )]);
    let request = request("body", 0.15, 0.85);
    let correction = correct_contact_drift(&doc, &request).expect("correction prepares");
    approx(correction.before_displacement_units, 2.1, 1e-12);

    let before_start = correction
        .sample_at(&doc, 0.15)
        .expect("before start sample");
    // Start boundary is bit-exact original since it already defines the anchor.
    let original_start = avengine_animator_runtime::sample(
        &doc,
        &avengine_animator_runtime::SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.15,
        },
    )
    .expect("original start");
    assert_eq!(before_start, original_start);

    let start = correction
        .sample_at(&doc, request.start_s)
        .expect("corrected start");
    let end = correction
        .sample_at(&doc, request.end_s)
        .expect("corrected end");
    let anchor = Vec2::new(0.45, 0.0);
    approx(node_world_origin(&start, "body").x, anchor.x, 1e-12);
    approx(node_world_origin(&end, "body").x, anchor.x, 1e-12);
    approx(node_world_origin(&end, "body").y, anchor.y, 1e-12);
    approx(
        correction
            .corrected_displacement_units(&doc)
            .expect("corrected displacement"),
        0.0,
        1e-12,
    );

    let middle = correction
        .sample_at(&doc, 0.5)
        .expect("corrected middle");
    approx(node_world_origin(&middle, "body").x, anchor.x, 1e-12);

    // Outside the closed interval every sample is untouched, bit for bit.
    for time_s in [0.0, 0.05, 0.9, 1.0] {
        let corrected = correction
            .sample_at(&doc, time_s)
            .expect("outside sample");
        let original = avengine_animator_runtime::sample(
            &doc,
            &avengine_animator_runtime::SampleRequest {
                clip: Some("idle".into()),
                pose: None,
                skin: "default".into(),
                time_s,
            },
        )
        .expect("original outside sample");
        assert_eq!(corrected, original, "time {time_s} must be untouched");
    }

    // The document and every authored key remain unchanged.
    let snapshot = doc.clone();
    let _ = correction
        .sample_at(&doc, 0.5)
        .expect("sampling leaves document unchanged");
    assert_eq!(doc, snapshot);
    assert_eq!(
        doc.clips[0].transform_tracks[0].translation[1],
        snapshot.clips[0].transform_tracks[0].translation[1]
    );
}

#[test]
fn moving_target_pins_relative_pose_without_moving_the_target() {
    let mut root = translation_track(
        "root",
        vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))],
    );
    root.rotation = vec![
        ScalarKey {
            time_s: 0.0,
            value: 0.0,
            interpolation: Interpolation::Linear,
        },
        ScalarKey {
            time_s: 1.0,
            value: 0.5,
            interpolation: Interpolation::Linear,
        },
    ];
    let body = translation_track(
        "body",
        vec![
            (0.0, Vec2::new(0.0, 1.5)),
            (1.0, Vec2::new(3.0, 1.5)),
        ],
    );
    let doc = doc_with_tracks(vec![root, body]);
    let mut request = request("body", 0.2, 0.8);
    request.target = Some("root".into());
    let correction = correct_contact_drift(&doc, &request).expect("moving target correction");
    assert!(correction.before_displacement_units > 1.0);

    let start = correction.sample_at(&doc, 0.2).expect("start");
    let end = correction.sample_at(&doc, 0.8).expect("end");
    let start_target = {
        let node = start
            .nodes
            .iter()
            .find(|item| item.id.as_str() == "root")
            .expect("target sampled");
        avengine_animator_runtime::Affine2 {
            m11: node.world.m11,
            m12: node.world.m12,
            m21: node.world.m21,
            m22: node.world.m22,
            tx: node.world.tx,
            ty: node.world.ty,
        }
    };
    let end_target = {
        let node = end
            .nodes
            .iter()
            .find(|item| item.id.as_str() == "root")
            .expect("target sampled");
        avengine_animator_runtime::Affine2 {
            m11: node.world.m11,
            m12: node.world.m12,
            m21: node.world.m21,
            m22: node.world.m22,
            tx: node.world.tx,
            ty: node.world.ty,
        }
    };
    let inverse_start = start_target.try_inverse().expect("invertible target start");
    let inverse_end = end_target.try_inverse().expect("invertible target end");
    let relative_start = inverse_start.transform_point(node_world_origin(&start, "body"));
    let relative_end = inverse_end.transform_point(node_world_origin(&end, "body"));
    approx(relative_end.x, relative_start.x, 1e-12);
    approx(relative_end.y, relative_start.y, 1e-12);
    approx(
        correction
            .corrected_displacement_units(&doc)
            .expect("corrected relative displacement"),
        0.0,
        1e-12,
    );

    // The moving target itself is not part of the corrected subtree.
    let original_middle = avengine_animator_runtime::sample(
        &doc,
        &avengine_animator_runtime::SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.5,
        },
    )
    .expect("original middle");
    let corrected_middle = correction.sample_at(&doc, 0.5).expect("middle");
    approx(
        node_world_origin(&corrected_middle, "root").x,
        node_world_origin(&original_middle, "root").x,
        0.0,
    );
    approx(
        node_world_origin(&corrected_middle, "root").y,
        node_world_origin(&original_middle, "root").y,
        0.0,
    );
    assert_eq!(
        corrected_middle
            .nodes
            .iter()
            .find(|item| item.id.as_str() == "root")
            .unwrap(),
        original_middle
            .nodes
            .iter()
            .find(|item| item.id.as_str() == "root")
            .unwrap()
    );

    // Everything after the interval remains original.
    let outside = correction.sample_at(&doc, 0.81).expect("outside");
    let original_outside = avengine_animator_runtime::sample(
        &doc,
        &avengine_animator_runtime::SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.81,
        },
    )
    .expect("original outside");
    assert_eq!(outside, original_outside);
}

#[test]
fn interval_boundaries_and_stationary_contacts_are_exact() {
    let doc = doc_with_tracks(vec![translation_track(
        "body",
        vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))],
    )]);
    let request = request("body", 0.25, 0.75);
    let correction = correct_contact_drift(&doc, &request).expect("prepares");
    approx(correction.before_displacement_units, 1.0, 1e-12);

    // Exact start and all strictly-outside times equal the original sample.
    for time_s in [0.0, 0.1, 0.25, 0.750001, 0.9, 1.0] {
        let corrected = correction.sample_at(&doc, time_s).expect("boundary sample");
        let original = avengine_animator_runtime::sample(
            &doc,
            &avengine_animator_runtime::SampleRequest {
                clip: Some("idle".into()),
                pose: None,
                skin: "default".into(),
                time_s,
            },
        )
        .expect("original boundary sample");
        assert_eq!(corrected, original, "boundary time {time_s}");
    }
    let end = correction.sample_at(&doc, 0.75).expect("end boundary");
    approx(node_world_origin(&end, "body").x, 0.5, 1e-12);

    // A stationary contact reports zero displacement before and after, and the
    // corrected sample stays equal to the authored one.
    let stationary_doc = doc_with_tracks(vec![translation_track(
        "body",
        vec![(0.0, Vec2::new(1.0, 1.0)), (1.0, Vec2::new(1.0, 1.0))],
    )]);
    let stationary = correct_contact_drift(&stationary_doc, &request).expect("stationary");
    approx(stationary.before_displacement_units, 0.0, 0.0);
    approx(
        stationary
            .corrected_displacement_units(&stationary_doc)
            .expect("stationary corrected"),
        0.0,
        0.0,
    );
    let original = avengine_animator_runtime::sample(
        &stationary_doc,
        &avengine_animator_runtime::SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.5,
        },
    )
    .expect("original stationary");
    assert_eq!(
        stationary.sample_at(&stationary_doc, 0.5).expect("stationary"),
        original
    );
}

#[test]
fn descendant_bones_and_slots_follow_the_corrected_node_translation() {
    let doc = doc_with_tracks(vec![translation_track(
        "body",
        vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))],
    )]);
    let correction = correct_contact_drift(&doc, &request("body", 0.0, 1.0)).expect("prepares");
    let original = avengine_animator_runtime::sample(
        &doc,
        &avengine_animator_runtime::SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s: 1.0,
        },
    )
    .expect("original");
    let corrected = correction.sample_at(&doc, 1.0).expect("corrected");
    for node in &corrected.nodes {
        if node.id.as_str() == "body" {
            approx(node.local.translation.x, 0.0, 1e-12);
            continue;
        }
        let old = original
            .nodes
            .iter()
            .find(|item| item.id == node.id)
            .expect("same nodes");
        if node.id.as_str() == "arm" {
            approx(node.world.tx, old.world.tx - 2.0, 1e-12);
            approx(node.world.ty, old.world.ty, 0.0);
            approx(node.local.translation.x, old.local.translation.x, 0.0);
        }
    }
    // Slots attached to moved bones translate with them; untouched slots keep
    // their exact attachment world.
    for slot in &corrected.slots {
        let old = original
            .slots
            .iter()
            .find(|item| item.id == slot.id)
            .expect("same slots");
        if let (Some(world), Some(old_world)) = (&slot.attachment_world, &old.attachment_world) {
            if slot.bone.as_str() == "body" || slot.bone.as_str() == "arm" {
                approx(world.tx, old_world.tx - 2.0, 1e-12);
                approx(world.ty, old_world.ty, 0.0);
            } else {
                assert_eq!(world, old_world);
            }
        }
    }
}

#[test]
fn local_point_offset_is_held_even_while_the_node_rotates() {
    let mut rotation = translation_track("body", vec![(0.0, Vec2::new(0.0, 0.0))]);
    rotation.rotation = vec![
        ScalarKey {
            time_s: 0.0,
            value: 0.0,
            interpolation: Interpolation::Linear,
        },
        ScalarKey {
            time_s: 1.0,
            value: std::f64::consts::FRAC_PI_2,
            interpolation: Interpolation::Linear,
        },
    ];
    let doc = doc_with_tracks(vec![rotation]);
    let mut request = request("body", 0.2, 0.8);
    request.local = Vec2::new(1.5, -0.25);
    let correction = correct_contact_drift(&doc, &request).expect("local point correction");
    assert!(correction.before_displacement_units > 0.1);

    let point_at = |sample: &Sample| {
        let node = sample
            .nodes
            .iter()
            .find(|item| item.id.as_str() == "body")
            .expect("body sampled");
        node.world.transform_point(request.local)
    };
    let start = correction.sample_at(&doc, 0.2).expect("start");
    let middle = correction.sample_at(&doc, 0.5).expect("middle");
    let end = correction.sample_at(&doc, 0.8).expect("end");
    let anchor = point_at(&start);
    let middle_point = point_at(&middle);
    let end_point = point_at(&end);
    approx(middle_point.x, anchor.x, 1e-12);
    approx(middle_point.y, anchor.y, 1e-12);
    approx(end_point.x, anchor.x, 1e-12);
    approx(end_point.y, anchor.y, 1e-12);
    approx(
        correction
            .corrected_displacement_units(&doc)
            .expect("corrected local displacement"),
        0.0,
        1e-12,
    );

    // The node origin itself moved to compensate the rotating offset, while
    // local rotation stayed authored.
    let middle_node = middle
        .nodes
        .iter()
        .find(|item| item.id.as_str() == "body")
        .expect("body sampled middle");
    assert_ne!(middle_node.world.tx, 0.0);
    approx(
        middle_node.local.rotation_rad,
        std::f64::consts::FRAC_PI_2 * 0.5,
        1e-12,
    );
}

#[test]
fn invalid_requests_and_times_are_rejected_deterministically() {
    let doc = doc_with_tracks(vec![translation_track(
        "body",
        vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))],
    )]);
    let valid = request("body", 0.25, 0.75);

    let mut bad = valid.clone();
    bad.clip = "missing_clip".into();
    assert_eq!(
        correct_contact_drift(&doc, &bad),
        Err(ContactDriftError::UnknownClip {
            clip: "missing_clip".into()
        })
    );

    let mut bad = valid.clone();
    bad.skin = "missing_skin".into();
    assert_eq!(
        correct_contact_drift(&doc, &bad),
        Err(ContactDriftError::UnknownSkin {
            skin: "missing_skin".into()
        })
    );

    let mut bad = valid.clone();
    bad.pose = Some("missing_pose".into());
    assert_eq!(
        correct_contact_drift(&doc, &bad),
        Err(ContactDriftError::UnknownPose {
            pose: "missing_pose".into()
        })
    );

    let mut bad = valid.clone();
    bad.node = "missing_node".into();
    assert_eq!(
        correct_contact_drift(&doc, &bad),
        Err(ContactDriftError::UnknownContactNode {
            node: "missing_node".into()
        })
    );

    let mut bad = valid.clone();
    bad.target = Some("missing_target".into());
    assert_eq!(
        correct_contact_drift(&doc, &bad),
        Err(ContactDriftError::UnknownContactTarget {
            node: "missing_target".into()
        })
    );

    let mut bad = valid.clone();
    bad.node = "root".into();
    bad.target = Some("body".into());
    assert_eq!(
        correct_contact_drift(&doc, &bad),
        Err(ContactDriftError::ContactTargetDescendant {
            node: "root".into(),
            target: "body".into()
        })
    );

    for (start_s, end_s) in [
        (f64::NAN, 0.75),
        (0.25, f64::INFINITY),
        (-0.1, 0.75),
        (0.75, 0.75),
        (0.8, 0.2),
        (0.25, 1.5),
    ] {
        let mut bad = valid.clone();
        bad.start_s = start_s;
        bad.end_s = end_s;
        assert!(
            matches!(
                correct_contact_drift(&doc, &bad),
                Err(ContactDriftError::InvalidWindow { .. })
            ),
            "window {start_s}..{end_s} must be rejected"
        );
    }

    let correction = correct_contact_drift(&doc, &valid).expect("valid correction");
    assert!(matches!(
        correction.sample_at(&doc, f64::NAN),
        Err(ContactDriftError::InvalidTime { time_s }) if time_s.is_nan()
    ));

    // Repeating preparation and sampling yields identical results.
    let again = correct_contact_drift(&doc, &valid).expect("repeat");
    assert_eq!(correction, again);
    for time_s in [0.0, 0.25, 0.5, 0.75, 1.0] {
        assert_eq!(
            correction.sample_at(&doc, time_s),
            again.sample_at(&doc, time_s)
        );
    }
}
