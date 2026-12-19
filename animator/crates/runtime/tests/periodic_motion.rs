//! Focused regressions for the procedural periodic-motion generator: an
//! adjustable period decouples oscillation length from clip duration,
//! channels carry independent phases, and smooth easing leaves an exact
//! zero-velocity loop seam while invalid requests author nothing.

use avengine_animator_runtime::{
    CubicEasing, MIN_PERIOD_S, PeriodicChannel, PeriodicMotionError, PeriodicMotionRequest, Sample,
    SampleRequest, generate_periodic_motion_clip, sample,
};
use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Node, NodeId, Skeleton, Skin, Transform2d, Units, Vec2,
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
        name: "periodic_motion_test_rig".into(),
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
        clips: Vec::new(),
        poses: Vec::new(),
    };
    doc.validate().expect("periodic motion test rig validates");
    doc
}

fn request() -> PeriodicMotionRequest {
    PeriodicMotionRequest {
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
    }
}

fn with_clip(doc: &AnimDocument, clip: &Clip) -> AnimDocument {
    let mut candidate = doc.clone();
    candidate.clips.push(clip.clone());
    candidate
        .validate()
        .expect("generated periodic motion clip validates");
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
    .expect("sampling periodic motion succeeds");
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
        "expected {expected}, got {actual} (tolerance {tolerance})"
    );
}

#[test]
fn adjustable_period_repeats_offsets_with_independent_channel_phases() {
    let doc = make_doc();
    let request = request();
    let clip = generate_periodic_motion_clip(&doc, &request).expect("periodic clip generates");
    let generated = with_clip(&doc, &clip);

    // Three 0.8 s periods inside a 2.4 s clip: peaks repeat once per period.
    for cycle in 0..3 {
        let peak_s = f64::from(cycle) * request.period_s;
        let bob = sample_local(&generated, "periodic", "bob", peak_s);
        assert_close(bob.translation.x, 1.0 + 0.5, 1e-9);
        assert_close(bob.translation.y, 2.0, 1e-9);
        assert_close(bob.rotation_rad, 0.3 + 0.2, 1e-9);

        let trough_s = peak_s + request.period_s * 0.5;
        let bob_trough = sample_local(&generated, "periodic", "bob", trough_s);
        assert_close(bob_trough.translation.x, 1.0 - 0.5, 1e-9);
        assert_close(bob_trough.rotation_rad, 0.3 - 0.2, 1e-9);
    }

    // The sway channel is independent: its peak is a quarter period later.
    let sway_peak_s = request.period_s * 0.25;
    let sway = sample_local(&generated, "periodic", "sway", sway_peak_s);
    assert_close(sway.translation.x, -1.5, 1e-9);
    assert_close(sway.translation.y, 0.5 + 0.4, 1e-9);
    assert_close(sway.rotation_rad, -0.2 - 0.1, 1e-9);
    let sway_trough = sample_local(&generated, "periodic", "sway", sway_peak_s + 0.4);
    assert_close(sway_trough.translation.y, 0.5 - 0.4, 1e-9);

    // Sampling one period later repeats each channel exactly.
    for time_s in [0.1, 0.33, 0.62] {
        assert_eq!(
            sample_local(&generated, "periodic", "bob", time_s),
            sample_local(&generated, "periodic", "bob", time_s + request.period_s)
        );
        assert_eq!(
            sample_local(&generated, "periodic", "sway", time_s),
            sample_local(&generated, "periodic", "sway", time_s + request.period_s)
        );
    }
}

#[test]
fn smooth_easing_closes_the_loop_seam_with_zero_velocity() {
    let doc = make_doc();
    let request = request();
    let clip = generate_periodic_motion_clip(&doc, &request).expect("periodic clip generates");
    let generated = with_clip(&doc, &clip);
    let duration = request.duration_s;

    let mut authored = generated.clone();
    authored
        .clips
        .iter_mut()
        .find(|candidate| candidate.id.as_str() == "periodic")
        .unwrap()
        .looping = false;
    assert_eq!(
        sample_local(&authored, "periodic", "bob", duration),
        sample_local(&generated, "periodic", "bob", 0.0),
        "authored end pose matches time zero exactly"
    );
    assert_eq!(
        sample_local(&authored, "periodic", "sway", duration),
        sample_local(&generated, "periodic", "sway", 0.0),
        "authored end pose matches time zero exactly"
    );
    assert_eq!(
        sample_local(&generated, "periodic", "sway", duration + 0.37),
        sample_local(&generated, "periodic", "sway", 0.37),
        "second loop repeats the first"
    );

    let h = 1e-5;
    for node in ["bob", "sway"] {
        let start = sample_local(&generated, "periodic", node, 0.0);
        let after_start = sample_local(&generated, "periodic", node, h);
        let before_end = sample_local(&authored, "periodic", node, duration - h);
        let end = sample_local(&authored, "periodic", node, duration);

        let start_velocity = Vec2::new(
            (after_start.translation.x - start.translation.x) / h,
            (after_start.translation.y - start.translation.y) / h,
        );
        let end_velocity = Vec2::new(
            (end.translation.x - before_end.translation.x) / h,
            (end.translation.y - before_end.translation.y) / h,
        );
        assert_close(start_velocity.x, 0.0, 1e-3);
        assert_close(start_velocity.y, 0.0, 1e-3);
        assert_close(end_velocity.x, 0.0, 1e-3);
        assert_close(end_velocity.y, 0.0, 1e-3);
        assert_close(
            (after_start.rotation_rad - start.rotation_rad) / h,
            0.0,
            1e-3,
        );
        assert_close((end.rotation_rad - before_end.rotation_rad) / h, 0.0, 1e-3);
    }
}

#[test]
fn rejects_invalid_requests_without_partial_clips() {
    let doc = make_doc();
    let base = request();

    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                period_s: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::NonFiniteParameter {
            parameter: "period_s".into(),
        }
    );
    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                period_s: 0.0,
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::ParameterOutOfRange {
            parameter: "period_s".into(),
            value: 0.0,
            min: MIN_PERIOD_S,
            max: avengine_animator_runtime::MAX_DURATION_S,
        }
    );
    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                period_s: 0.25,
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::NonIntegralCycleCount {
            duration_s: 2.4,
            period_s: 0.25,
        }
    );
    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                channels: Vec::new(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::EmptyChannels
    );
    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                channels: vec![
                    base.channels[0].clone(),
                    PeriodicChannel {
                        node: "missing".into(),
                        ..base.channels[1].clone()
                    },
                ],
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::UnknownNode {
            node: "missing".into(),
        }
    );
    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                channels: vec![base.channels[0].clone(), base.channels[0].clone()],
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::DuplicateChannelNode { node: "bob".into() }
    );

    let mut bad_phase = base.channels.clone();
    bad_phase[1].phase_cycles = f64::INFINITY;
    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                channels: bad_phase,
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::NonFiniteParameter {
            parameter: "channels[1].phase_cycles".into(),
        }
    );

    let mut bad_translation = base.channels.clone();
    bad_translation[0].translation_units = Vec2::new(0.0, f64::NAN);
    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                channels: bad_translation,
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::NonFiniteParameter {
            parameter: "channels[0].translation_units.y".into(),
        }
    );

    let mut bad_rotation = base.channels.clone();
    bad_rotation[1].rotation_rad = std::f64::consts::PI + 0.1;
    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                channels: bad_rotation,
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::ParameterOutOfRange {
            parameter: "channels[1].rotation_rad".into(),
            value: std::f64::consts::PI + 0.1,
            min: -std::f64::consts::PI,
            max: std::f64::consts::PI,
        }
    );

    assert_eq!(
        generate_periodic_motion_clip(
            &doc,
            &PeriodicMotionRequest {
                easing: CubicEasing {
                    control1: Vec2::new(1.5, 0.0),
                    control2: Vec2::new(0.63, 1.0),
                },
                ..base.clone()
            }
        )
        .unwrap_err(),
        PeriodicMotionError::InvalidEasing {
            parameter: "easing.control1.x".into(),
        }
    );

    assert!(doc.clips.is_empty(), "invalid requests author nothing");
}

#[test]
fn rejects_duplicate_clip_ids() {
    let doc = make_doc();
    let clip = generate_periodic_motion_clip(&doc, &request()).expect("periodic clip generates");
    let generated = with_clip(&doc, &clip);
    assert_eq!(
        generate_periodic_motion_clip(&generated, &request()).unwrap_err(),
        PeriodicMotionError::DuplicateClip {
            clip: "periodic".into(),
        }
    );
}
