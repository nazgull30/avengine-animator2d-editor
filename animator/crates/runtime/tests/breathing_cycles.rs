//! Focused regressions for the procedural breathing generator: only requested
//! channels are authored over the torso local baseline, the peak carries the
//! exact requested amplitudes at half duration, looping poses close exactly at
//! the seam and smooth easing leaves zero velocity on both sides of the seam.

use avengine_animator_runtime::{
    BreathingRequest, CubicEasing, ProceduralError, Sample, SampleRequest, generate_breathing_clip,
    sample,
};
use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Node, NodeId, Skeleton, Skin, Transform2d, Units, Vec2,
};

fn node(id: &str, parent: Option<&str>, rest: Transform2d, local: Transform2d) -> Node {
    Node {
        id: NodeId::from(id),
        name: id.to_owned(),
        parent: parent.map(NodeId::from),
        rest,
        local,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    }
}

fn make_doc() -> AnimDocument {
    let doc = AnimDocument {
        schema_version: 1,
        name: "breathing_cycles_test_rig".into(),
        textures: Default::default(),
        annotations: Vec::new(),
        symmetric_pairs: Vec::new(),
        contact_points: Vec::new(),
        segment_masses: Vec::new(),
        locked_bones: Vec::new(),
        locked_tracks: Vec::new(),
        locked_keys: Vec::new(),
        locked_time_ranges: Vec::new(),
        locked_color_keys: Vec::new(),
        locked_attachments: Vec::new(),
        locked_assets: Vec::new(),
        clip_notes: Vec::new(),
        units: Units::default(),
        skeleton: Skeleton {
            nodes: vec![
                node(
                    "root",
                    None,
                    Transform2d {
                        translation: Vec2::ZERO,
                        rotation_rad: 0.0,
                        scale: Vec2::ONE,
                        shear: Vec2::ZERO,
                    },
                    Transform2d {
                        translation: Vec2::ZERO,
                        rotation_rad: 0.0,
                        scale: Vec2::ONE,
                        shear: Vec2::ZERO,
                    },
                ),
                node(
                    "torso",
                    Some("root"),
                    Transform2d {
                        translation: Vec2::new(1.25, -2.5),
                        rotation_rad: 0.3,
                        scale: Vec2::new(1.4, 0.7),
                        shear: Vec2::ZERO,
                    },
                    Transform2d {
                        translation: Vec2::new(1.25, -2.5),
                        rotation_rad: 0.3,
                        scale: Vec2::new(1.4, 0.7),
                        shear: Vec2::ZERO,
                    },
                ),
                node(
                    "head",
                    Some("torso"),
                    Transform2d {
                        translation: Vec2::new(0.0, 4.0),
                        rotation_rad: -0.2,
                        scale: Vec2::ONE,
                        shear: Vec2::ZERO,
                    },
                    Transform2d {
                        translation: Vec2::new(0.0, 4.0),
                        rotation_rad: -0.2,
                        scale: Vec2::ONE,
                        shear: Vec2::ZERO,
                    },
                ),
            ],
        },
        slots: Vec::new(),
        skins: vec![Skin {
            id: "default".into(),
            name: "Default".into(),
            slots: Vec::new(),
        }],
        default_skin: "default".into(),
        constraints: Vec::new(),
        layers: Vec::new(),
        masks: Vec::new(),
        slot_range_masks: Vec::new(),
        clips: Vec::new(),
        poses: Vec::new(),
    };
    doc.validate()
        .expect("minimal breathing test rig validates");
    doc
}

fn request() -> BreathingRequest {
    BreathingRequest {
        clip: "breath_loop".into(),
        name: "Breathing".into(),
        torso: "torso".into(),
        duration_s: 2.4,
        torso_translation_units: Vec2::new(0.75, -0.5),
        torso_rotation_rad: -0.4,
        easing: CubicEasing::SMOOTH,
    }
}

fn with_clip(doc: &AnimDocument, clip: &Clip) -> AnimDocument {
    let mut candidate = doc.clone();
    candidate.clips.push(clip.clone());
    candidate.validate().expect("generated clip validates");
    candidate
}

fn sample_local(doc: &AnimDocument, clip: &str, node: &str, time_s: f64) -> Transform2d {
    let sample: Sample = sample(
        doc,
        &SampleRequest {
            clip: Some(ClipId::from(clip)),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("sampling breathing clip succeeds");
    sample
        .nodes
        .iter()
        .find(|sample_node| sample_node.id.as_str() == node)
        .expect("sampled node exists")
        .local
}

fn assert_close(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "expected {expected}, got {actual}"
    );
}

#[test]
fn authors_only_requested_channels_over_local_baseline_with_exact_amplitude() {
    let doc = make_doc();
    let before = doc.clone();
    let request = request();
    let clip = generate_breathing_clip(&doc, &request).expect("breathing clip generates");
    assert_eq!(doc, before, "input document must stay unchanged");

    assert_eq!(clip.id.as_str(), "breath_loop");
    assert_eq!(clip.name, "Breathing");
    assert_eq!(clip.duration_s, 2.4);
    assert!(clip.looping);
    assert!(clip.mask.is_none());
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.draw_order_tracks.is_empty());
    assert!(clip.influence_tracks.is_empty());
    assert!(clip.mesh_deform_tracks.is_empty());
    assert!(clip.events.is_empty());
    assert_eq!(clip.transform_tracks.len(), 1);
    let track = &clip.transform_tracks[0];
    assert_eq!(track.node.as_str(), "torso");
    assert!(track.scale.is_empty(), "scale is never authored");

    let baseline = Vec2::new(1.25, -2.5);
    let peak = Vec2::new(
        baseline.x + request.torso_translation_units.x,
        baseline.y + request.torso_translation_units.y,
    );
    assert_eq!(
        track
            .translation
            .iter()
            .map(|key| key.time_s)
            .collect::<Vec<_>>(),
        vec![0.0, 1.2, 2.4]
    );
    assert_eq!(
        track
            .translation
            .iter()
            .map(|key| key.value)
            .collect::<Vec<_>>(),
        vec![baseline, peak, baseline]
    );
    let baseline_rotation = 0.3;
    let peak_rotation = baseline_rotation + request.torso_rotation_rad;
    assert_eq!(
        track
            .rotation
            .iter()
            .map(|key| key.time_s)
            .collect::<Vec<_>>(),
        vec![0.0, 1.2, 2.4]
    );
    assert_eq!(
        track
            .rotation
            .iter()
            .map(|key| key.value)
            .collect::<Vec<_>>(),
        vec![baseline_rotation, peak_rotation, baseline_rotation]
    );
    let expected_interpolation = request.easing.interpolation();
    for key in &track.translation {
        assert_eq!(key.interpolation, expected_interpolation);
    }
    for key in &track.rotation {
        assert_eq!(key.interpolation, expected_interpolation);
    }

    let torso = doc
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "torso")
        .unwrap();
    assert_eq!(torso.rest.translation, baseline);
    assert_eq!(torso.rest.rotation_rad, 0.3);
    assert_eq!(torso.local.translation, baseline);
    assert_eq!(torso.local.rotation_rad, 0.3);

    let generated = with_clip(&doc, &clip);
    let at_start = sample_local(&generated, "breath_loop", "torso", 0.0);
    let at_peak = sample_local(&generated, "breath_loop", "torso", 1.2);
    assert_eq!(
        at_start,
        Transform2d {
            translation: baseline,
            rotation_rad: 0.3,
            scale: Vec2::new(1.4, 0.7),
            shear: Vec2::ZERO,
        }
    );
    assert_eq!(
        at_peak,
        Transform2d {
            translation: peak,
            rotation_rad: peak_rotation,
            scale: Vec2::new(1.4, 0.7),
            shear: Vec2::ZERO,
        }
    );
}

#[test]
fn zero_amplitudes_omit_channels_and_partial_translation_keeps_other_component() {
    let doc = make_doc();
    let base = request();

    let translation_only = generate_breathing_clip(
        &doc,
        &BreathingRequest {
            clip: "x_only".into(),
            torso_translation_units: Vec2::new(0.6, 0.0),
            torso_rotation_rad: 0.0,
            ..base.clone()
        },
    )
    .unwrap();
    let track = &translation_only.transform_tracks[0];
    assert_eq!(track.translation.len(), 3);
    assert_eq!(
        track
            .translation
            .iter()
            .map(|key| key.value)
            .collect::<Vec<_>>(),
        vec![
            Vec2::new(1.25, -2.5),
            Vec2::new(1.85, -2.5),
            Vec2::new(1.25, -2.5)
        ]
    );
    assert!(track.rotation.is_empty());

    let rotation_only = generate_breathing_clip(
        &doc,
        &BreathingRequest {
            clip: "rotation_only".into(),
            torso_translation_units: Vec2::ZERO,
            torso_rotation_rad: 0.4,
            ..base.clone()
        },
    )
    .unwrap();
    let track = &rotation_only.transform_tracks[0];
    assert!(track.translation.is_empty());
    assert_eq!(
        track
            .rotation
            .iter()
            .map(|key| key.value)
            .collect::<Vec<_>>(),
        vec![0.3, 0.7, 0.3]
    );

    let empty = generate_breathing_clip(
        &doc,
        &BreathingRequest {
            clip: "empty".into(),
            torso_translation_units: Vec2::ZERO,
            torso_rotation_rad: 0.0,
            ..base
        },
    )
    .unwrap();
    assert!(empty.transform_tracks.is_empty());
    assert!(empty.looping);
}

#[test]
fn loop_seam_matches_pose_and_has_zero_velocity_on_both_sides_with_smooth_easing() {
    let doc = make_doc();
    let request = request();
    let clip = generate_breathing_clip(&doc, &request).expect("breathing clip generates");
    let generated = with_clip(&doc, &clip);
    let duration = request.duration_s;
    let baseline = sample_local(&generated, "breath_loop", "torso", 0.0);

    let mut authored = generated.clone();
    authored
        .clips
        .iter_mut()
        .find(|candidate| candidate.id.as_str() == "breath_loop")
        .unwrap()
        .looping = false;
    assert_eq!(
        sample_local(&authored, "breath_loop", "torso", duration),
        baseline,
        "authored end pose matches time zero exactly"
    );
    assert_eq!(
        sample_local(&generated, "breath_loop", "torso", duration),
        baseline,
        "wrapped end pose matches time zero exactly"
    );
    assert_eq!(
        sample_local(&generated, "breath_loop", "torso", duration + 0.3),
        sample_local(&generated, "breath_loop", "torso", 0.3),
        "second cycle repeats the first"
    );

    let h = 1e-5;
    let start = sample_local(&generated, "breath_loop", "torso", 0.0);
    let after_start = sample_local(&generated, "breath_loop", "torso", h);
    let before_end = sample_local(&authored, "breath_loop", "torso", duration - h);
    let end = sample_local(&authored, "breath_loop", "torso", duration);
    assert_eq!(start, baseline);
    assert_eq!(end, baseline);

    let start_velocity = Vec2::new(
        (after_start.translation.x - start.translation.x) / h,
        (after_start.translation.y - start.translation.y) / h,
    );
    let end_velocity = Vec2::new(
        (end.translation.x - before_end.translation.x) / h,
        (end.translation.y - before_end.translation.y) / h,
    );
    let start_rotation_velocity = (after_start.rotation_rad - start.rotation_rad) / h;
    let end_rotation_velocity = (end.rotation_rad - before_end.rotation_rad) / h;

    for component in [
        start_velocity.x,
        start_velocity.y,
        end_velocity.x,
        end_velocity.y,
    ] {
        assert_close(component, 0.0, 1e-3);
    }
    for rate in [start_rotation_velocity, end_rotation_velocity] {
        assert_close(rate, 0.0, 1e-3);
    }
    assert_close(start_velocity.x, end_velocity.x, 1e-3);
    assert_close(start_velocity.y, end_velocity.y, 1e-3);
    assert_close(start_rotation_velocity, end_rotation_velocity, 1e-3);
}

#[test]
fn non_smooth_easing_still_closes_the_seam_pose_exactly() {
    let doc = make_doc();
    let request = BreathingRequest {
        clip: "linear_breath".into(),
        easing: CubicEasing {
            control1: Vec2::new(0.25, 0.0),
            control2: Vec2::new(0.75, 1.0),
        },
        ..request()
    };
    let clip = generate_breathing_clip(&doc, &request).expect("breathing clip generates");
    let generated = with_clip(&doc, &clip);
    let mut authored = generated.clone();
    authored
        .clips
        .iter_mut()
        .find(|candidate| candidate.id.as_str() == "linear_breath")
        .unwrap()
        .looping = false;
    assert_eq!(
        sample_local(&authored, "linear_breath", "torso", request.duration_s),
        sample_local(&generated, "linear_breath", "torso", 0.0)
    );
}

#[test]
fn rejects_non_finite_and_out_of_range_amplitudes_without_partial_clip() {
    let doc = make_doc();
    let base = request();
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                torso_rotation_rad: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "torso_rotation_rad".into(),
        }
    );
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                torso_translation_units: Vec2::new(0.0, f64::NEG_INFINITY),
                ..base
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "torso_translation_units.y".into(),
        }
    );
    assert!(doc.clips.is_empty());
}
