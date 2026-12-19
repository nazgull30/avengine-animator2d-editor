//! Focused regressions for baking procedural clip motion into editable keys:
//! sampled parity at and between keys, a selected sub-interval, stepped holds,
//! measured error under coarse and tight tolerances, and rejected options.

use avengine_animator_runtime::{
    BakedProceduralMotion, CubicEasing, PeriodicChannel, PeriodicMotionRequest,
    ProceduralBakeError, ProceduralBakeOptions, Sample, SampleRequest, SecondaryChannel,
    SecondaryMotionRequest, bake_procedural_motion, generate_periodic_motion_clip,
    generate_secondary_motion_clip, sample,
};
use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Interpolation, Node, NodeId, NodeTransformTrack, ScalarKey,
    Skeleton, Skin, Transform2d, Units, Vec2, Vec2Key,
};

fn transform(tx: f64, ty: f64, rotation_rad: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    }
}

fn node(id: &str, parent: Option<&str>, local: Transform2d) -> Node {
    Node {
        id: NodeId::from(id),
        name: id.to_owned(),
        parent: parent.map(NodeId::from),
        rest: local,
        local,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    }
}

fn make_doc() -> AnimDocument {
    let doc = AnimDocument {
        schema_version: 1,
        name: "procedural_bake_test_rig".into(),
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
                node("root", None, transform(0.0, 0.0, 0.0)),
                node("upper", Some("root"), transform(1.0, 2.0, 0.1)),
                node("tip", Some("upper"), transform(2.0, 3.0, -0.1)),
                node("bob", Some("root"), transform(1.0, 2.0, 0.3)),
                node("sway", Some("root"), transform(-1.5, 0.5, -0.2)),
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
        clips: vec![drive_clip()],
        poses: Vec::new(),
    };
    doc.validate().expect("procedural bake test rig validates");
    doc
}

fn drive_clip() -> Clip {
    Clip {
        id: "drive".into(),
        name: "Drive".into(),
        duration_s: 0.8,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![NodeTransformTrack {
            node: "upper".into(),
            translation: Vec::new(),
            rotation: vec![
                ScalarKey {
                    time_s: 0.0,
                    value: 0.1,
                    interpolation: Interpolation::Linear,
                },
                ScalarKey {
                    time_s: 0.2,
                    value: 0.6,
                    interpolation: Interpolation::CubicBezier {
                        control1: Vec2::new(0.25, 0.1),
                        control2: Vec2::new(0.75, 0.9),
                    },
                },
                ScalarKey {
                    time_s: 0.8,
                    value: 0.4,
                    interpolation: Interpolation::Linear,
                },
            ],
            scale: vec![Vec2Key {
                time_s: 0.0,
                value: Vec2::ONE,
                interpolation: Interpolation::Linear,
            }],
            shear: Vec::new(),
        }],
        attachment_tracks: Vec::new(),
        draw_order_tracks: Vec::new(),
        influence_tracks: Vec::new(),
        mesh_deform_tracks: Vec::new(),
        events: Vec::new(),
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    }
}

fn with_clip(doc: &AnimDocument, clip: &Clip) -> AnimDocument {
    let mut candidate = doc.clone();
    candidate.clips.push(clip.clone());
    candidate
        .validate()
        .expect("generated procedural clip validates");
    candidate
}

fn sample_doc(doc: &AnimDocument, clip: &str, time_s: f64) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: Some(ClipId::from(clip)),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("sampling clip succeeds")
}

fn node_local(sample: &Sample, node: &str) -> Transform2d {
    sample
        .nodes
        .iter()
        .find(|sample_node| sample_node.id.as_str() == node)
        .expect("node exists")
        .local
}

fn periodic_clip(doc: &AnimDocument) -> Clip {
    generate_periodic_motion_clip(
        doc,
        &PeriodicMotionRequest {
            clip: "periodic".into(),
            name: "Periodic".into(),
            duration_s: 2.4,
            period_s: 0.8,
            channels: vec![
                PeriodicChannel {
                    node: "bob".into(),
                    translation_units: Vec2::new(0.5, 0.0),
                    rotation_rad: 0.2,
                    phase_cycles: 0.0,
                },
                PeriodicChannel {
                    node: "sway".into(),
                    translation_units: Vec2::new(0.0, 0.4),
                    rotation_rad: -0.1,
                    phase_cycles: 0.25,
                },
            ],
            easing: CubicEasing::SMOOTH,
        },
    )
    .expect("periodic clip generates")
}

fn secondary_clip(doc: &AnimDocument) -> Clip {
    generate_secondary_motion_clip(
        doc,
        &SecondaryMotionRequest {
            clip: "derived".into(),
            name: "Derived Secondary".into(),
            source_clip: "drive".into(),
            driver: "upper".into(),
            driver_channel: SecondaryChannel::Rotation,
            follower: "tip".into(),
            follower_channel: SecondaryChannel::Rotation,
            lag_s: 0.15,
            amplitude: 0.5,
            oscillations: 2,
            damping: 0.5,
            settling_s: 0.4,
        },
    )
    .expect("secondary clip generates")
}

fn assert_locals_close(expected: Transform2d, actual: Transform2d, tolerance: f64, context: &str) {
    let translation_error = Vec2::new(
        expected.translation.x - actual.translation.x,
        expected.translation.y - actual.translation.y,
    );
    assert!(
        translation_error.x.hypot(translation_error.y) <= tolerance,
        "{context}: translation {expected:?} vs {actual:?}"
    );
    assert!(
        (expected.rotation_rad - actual.rotation_rad).abs() <= tolerance,
        "{context}: rotation {expected:?} vs {actual:?}"
    );
    let scale_error = Vec2::new(
        expected.scale.x - actual.scale.x,
        expected.scale.y - actual.scale.y,
    );
    assert!(
        scale_error.x.hypot(scale_error.y) <= tolerance,
        "{context}: scale {expected:?} vs {actual:?}"
    );
}

fn baked_key_times(clip: &Clip, node: &str) -> Vec<f64> {
    let track = clip
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == node)
        .expect("track exists");
    let mut times: Vec<f64> = track
        .rotation
        .iter()
        .map(|key| key.time_s)
        .chain(track.translation.iter().map(|key| key.time_s))
        .chain(track.scale.iter().map(|key| key.time_s))
        .collect();
    times.sort_by(f64::total_cmp);
    times.dedup();
    times
}

fn assert_clip_parity_within(
    source: &Clip,
    baked: &BakedProceduralMotion,
    nodes: &[&str],
    start_s: f64,
    end_s: f64,
    tolerance: f64,
) {
    let doc = make_doc();
    let source_doc = with_clip(&doc, source);
    let baked_doc = with_clip(&doc, &baked.clip);
    assert!(
        baked.max_error <= tolerance,
        "measured error {} exceeds tolerance {tolerance}",
        baked.max_error
    );

    for node in nodes {
        let baked_track = baked
            .clip
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == *node)
            .expect("baked track exists");
        for key in &baked_track.rotation {
            let time_s = key.time_s;
            let expected = node_local(&sample_doc(&source_doc, source.id.as_str(), time_s), node);
            let actual = node_local(&sample_doc(&baked_doc, source.id.as_str(), time_s), node);
            assert!(
                (expected.rotation_rad - actual.rotation_rad).abs() <= 1e-12,
                "rotation key {node} at {time_s}: {expected:?} vs {actual:?}"
            );
        }
        for key in &baked_track.translation {
            let time_s = key.time_s;
            let expected = node_local(&sample_doc(&source_doc, source.id.as_str(), time_s), node);
            let actual = node_local(&sample_doc(&baked_doc, source.id.as_str(), time_s), node);
            assert!(
                (expected.translation.x - actual.translation.x).abs() <= 1e-12
                    && (expected.translation.y - actual.translation.y).abs() <= 1e-12,
                "translation key {node} at {time_s}: {expected:?} vs {actual:?}"
            );
        }
        for key in &baked_track.scale {
            let time_s = key.time_s;
            let expected = node_local(&sample_doc(&source_doc, source.id.as_str(), time_s), node);
            let actual = node_local(&sample_doc(&baked_doc, source.id.as_str(), time_s), node);
            assert!(
                (expected.scale.x - actual.scale.x).abs() <= 1e-12
                    && (expected.scale.y - actual.scale.y).abs() <= 1e-12,
                "scale key {node} at {time_s}: {expected:?} vs {actual:?}"
            );
        }
        let times = baked_key_times(&baked.clip, node);
        let points: Vec<f64> = times
            .windows(2)
            .filter(|pair| pair[1] > start_s && pair[0] < end_s)
            .map(|pair| (pair[0] + pair[1]) * 0.5)
            .collect();
        for time_s in points {
            let expected = node_local(&sample_doc(&source_doc, source.id.as_str(), time_s), node);
            let actual = node_local(&sample_doc(&baked_doc, source.id.as_str(), time_s), node);
            assert_locals_close(
                expected,
                actual,
                tolerance,
                &format!("between keys {node} at {time_s}"),
            );
        }
    }
}

#[test]
fn periodic_motion_bakes_to_linear_keys_and_matches_at_and_between_keys() {
    let doc = make_doc();
    let source = periodic_clip(&doc);
    let baked = bake_procedural_motion(
        &source,
        &ProceduralBakeOptions {
            start_s: 0.0,
            end_s: source.duration_s,
            tolerance: 1e-4,
            samples_per_span: 8,
        },
    )
    .expect("periodic clip bakes");

    assert!(baked.keys_after > baked.keys_before);
    assert!(baked.max_error <= 1e-4);
    assert_eq!(baked.clip.duration_s, source.duration_s);
    assert!(baked.clip.looping);
    assert_eq!(baked.clip.mask, source.mask);
    assert_eq!(baked.clip.events, source.events);
    for track in &baked.clip.transform_tracks {
        assert!(
            track
                .rotation
                .iter()
                .all(|key| key.interpolation == Interpolation::Linear),
            "baked periodic rotation is linear"
        );
        assert!(
            track
                .translation
                .iter()
                .all(|key| key.interpolation == Interpolation::Linear),
            "baked periodic translation is linear"
        );
    }
    assert_clip_parity_within(
        &source,
        &baked,
        &["bob", "sway"],
        0.0,
        source.duration_s,
        1e-4,
    );
}

#[test]
fn secondary_motion_bakes_a_selected_interval_and_keeps_outside_keys() {
    let doc = make_doc();
    let source = secondary_clip(&doc);
    let baked = bake_procedural_motion(
        &source,
        &ProceduralBakeOptions {
            start_s: 0.3,
            end_s: 1.1,
            tolerance: 1e-4,
            samples_per_span: 8,
        },
    )
    .expect("secondary clip bakes");

    assert!(baked.max_error <= 1e-4);
    assert_eq!(baked.clip.name, source.name);
    assert_eq!(baked.clip.duration_s, source.duration_s);
    assert_eq!(baked.clip.attachment_tracks, source.attachment_tracks);
    assert_eq!(baked.clip.draw_order_tracks, source.draw_order_tracks);
    assert_eq!(baked.clip.influence_tracks, source.influence_tracks);
    assert_eq!(baked.clip.mesh_deform_tracks, source.mesh_deform_tracks);

    for (source_track, baked_track) in source
        .transform_tracks
        .iter()
        .zip(baked.clip.transform_tracks.iter())
    {
        assert_eq!(source_track.node, baked_track.node);
        let outside_before: Vec<_> = source_track
            .rotation
            .iter()
            .filter(|key| key.time_s < 0.3)
            .collect();
        let baked_before: Vec<_> = baked_track
            .rotation
            .iter()
            .filter(|key| key.time_s < 0.3)
            .collect();
        assert_eq!(outside_before, baked_before);
        let outside_after: Vec<_> = source_track
            .rotation
            .iter()
            .filter(|key| key.time_s > 1.1)
            .collect();
        let baked_after: Vec<_> = baked_track
            .rotation
            .iter()
            .filter(|key| key.time_s > 1.1)
            .collect();
        assert_eq!(outside_after, baked_after);
    }

    let source_doc = with_clip(&doc, &source);
    let baked_doc = with_clip(&doc, &baked.clip);
    for time_s in [0.3, 0.5, 0.7, 0.9, 1.1] {
        let expected = node_local(&sample_doc(&source_doc, "derived", time_s), "tip");
        let actual = node_local(&sample_doc(&baked_doc, "derived", time_s), "tip");
        assert_locals_close(expected, actual, 1e-12, &format!("boundary {time_s}"));
    }
    assert_clip_parity_within(&source, &baked, &["tip"], 0.3, 1.1, 1e-4);
}

#[test]
fn stepped_holds_stay_exact_and_tighter_tolerance_adds_keys() {
    let doc = make_doc();
    let source = secondary_clip(&doc);
    let response = source
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "tip")
        .expect("response track exists");
    assert_eq!(response.rotation[0].interpolation, Interpolation::Stepped);

    let coarse = bake_procedural_motion(
        &source,
        &ProceduralBakeOptions {
            start_s: 0.0,
            end_s: source.duration_s,
            tolerance: 1e-2,
            samples_per_span: 8,
        },
    )
    .expect("coarse bake succeeds");
    let tight = bake_procedural_motion(
        &source,
        &ProceduralBakeOptions {
            start_s: 0.0,
            end_s: source.duration_s,
            tolerance: 1e-5,
            samples_per_span: 8,
        },
    )
    .expect("tight bake succeeds");

    assert!(tight.keys_after > coarse.keys_after);
    assert!(coarse.max_error <= 1e-2);
    assert!(tight.max_error <= 1e-5);
    let tight_tip = tight
        .clip
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "tip")
        .unwrap();
    assert_eq!(tight_tip.rotation[0], response.rotation[0]);
    assert_eq!(tight_tip.rotation[1], response.rotation[1]);
    assert_clip_parity_within(&source, &tight, &["tip"], 0.0, source.duration_s, 1e-5);
}

#[test]
fn invalid_options_are_rejected_before_any_bake() {
    let doc = make_doc();
    let source = periodic_clip(&doc);
    let valid = ProceduralBakeOptions {
        start_s: 0.0,
        end_s: source.duration_s,
        tolerance: 1e-3,
        samples_per_span: 8,
    };

    for (start_s, end_s) in [
        (-0.1, 1.0),
        (1.0, 0.5),
        (0.5, 0.5),
        (0.0, source.duration_s + 0.1),
        (f64::NAN, 1.0),
        (0.0, f64::INFINITY),
    ] {
        let error = bake_procedural_motion(
            &source,
            &ProceduralBakeOptions {
                start_s,
                end_s,
                ..valid.clone()
            },
        )
        .unwrap_err();
        assert!(matches!(error, ProceduralBakeError::InvalidInterval { .. }));
    }

    for tolerance in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        let error = bake_procedural_motion(
            &source,
            &ProceduralBakeOptions {
                tolerance,
                ..valid.clone()
            },
        )
        .unwrap_err();
        assert!(matches!(
            error,
            ProceduralBakeError::InvalidTolerance { .. }
        ));
    }

    for samples_per_span in [0, 257] {
        let error = bake_procedural_motion(
            &source,
            &ProceduralBakeOptions {
                samples_per_span,
                ..valid
            },
        )
        .unwrap_err();
        assert!(matches!(
            error,
            ProceduralBakeError::InvalidSamplesPerSpan { .. }
        ));
    }
}

#[test]
fn whole_clip_helper_uses_the_clip_duration_and_reports_zero_without_keys() {
    let doc = make_doc();
    let source = periodic_clip(&doc);
    let options = ProceduralBakeOptions::whole_clip(&source);
    assert_eq!(options.start_s, 0.0);
    assert_eq!(options.end_s, source.duration_s);

    let mut empty = source.clone();
    for track in &mut empty.transform_tracks {
        track.translation.clear();
        track.rotation.clear();
        track.scale.clear();
    }
    let baked = bake_procedural_motion(&empty, &options).expect("empty clip bakes");
    assert_eq!(baked.keys_before, 0);
    assert_eq!(baked.keys_after, 0);
    assert_eq!(baked.max_error, 0.0);
    assert_eq!(baked.clip, empty);
}
