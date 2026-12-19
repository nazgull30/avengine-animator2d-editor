use avengine_animator_runtime::{
    MAX_AMPLITUDE_GAIN, MAX_DURATION_S, MIN_DURATION_S, Sample, SampleRequest, SecondaryChannel,
    SecondaryMotionError, SecondaryMotionRequest, generate_secondary_motion_clip, sample,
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

fn scalar_key(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn vec2_key(time_s: f64, x: f64, y: f64) -> Vec2Key {
    Vec2Key {
        time_s,
        value: Vec2::new(x, y),
        interpolation: Interpolation::Linear,
    }
}

fn source_clip() -> Clip {
    Clip {
        id: "drive".into(),
        name: "Drive".into(),
        duration_s: 0.8,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![
            NodeTransformTrack {
                node: "upper".into(),
                translation: Vec::new(),
                rotation: vec![
                    scalar_key(0.0, 0.1),
                    scalar_key(0.2, 0.6),
                    scalar_key(0.8, 0.4),
                ],
                scale: Vec::new(),
                shear: Vec::new(),
            },
            NodeTransformTrack {
                node: "other".into(),
                translation: vec![
                    vec2_key(0.0, 5.0, 6.0),
                    vec2_key(0.4, 6.0, 7.0),
                    vec2_key(0.8, 5.0, 6.0),
                ],
                rotation: Vec::new(),
                scale: Vec::new(),
                shear: Vec::new(),
            },
        ],
        attachment_tracks: Vec::new(),
        draw_order_tracks: Vec::new(),
        influence_tracks: Vec::new(),
        mesh_deform_tracks: Vec::new(),
        events: Vec::new(),
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    }
}

fn make_doc() -> AnimDocument {
    let doc = AnimDocument {
        schema_version: 1,
        name: "secondary_motion_test_rig".into(),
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
                node("other", Some("root"), transform(5.0, 6.0, 0.7)),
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
        clips: vec![source_clip()],
        poses: Vec::new(),
    };
    doc.validate().expect("secondary motion test rig validates");
    doc
}

fn with_clip(doc: &AnimDocument, clip: &Clip) -> AnimDocument {
    let mut candidate = doc.clone();
    candidate.clips.push(clip.clone());
    candidate
        .validate()
        .expect("generated secondary motion clip validates");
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

fn baseline(doc: &AnimDocument, node_id: &str) -> Transform2d {
    doc.skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == node_id)
        .expect("fixture node exists")
        .local
}

fn assert_close(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "expected {expected}, got {actual}"
    );
}

fn base_request() -> SecondaryMotionRequest {
    SecondaryMotionRequest {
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
    }
}

#[test]
fn secondary_motion_derives_lagged_scaled_response_and_preserves_source_motion() {
    let doc = make_doc();
    let before = doc.clone();
    let source = doc
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "drive")
        .unwrap();
    let request = base_request();

    let clip = generate_secondary_motion_clip(&doc, &request).expect("response derives");
    assert_eq!(doc, before, "input document stays unchanged");
    assert_eq!(clip.id.as_str(), "derived");
    assert_eq!(clip.name, "Derived Secondary");
    assert_close(clip.duration_s, 1.35, 1e-12);
    assert_eq!(clip.duration_s, 0.8 + 0.15 + 0.4);
    assert!(!clip.looping);
    assert_eq!(clip.mask, source.mask);
    assert_eq!(clip.attachment_tracks, source.attachment_tracks);
    assert_eq!(clip.draw_order_tracks, source.draw_order_tracks);
    assert_eq!(clip.influence_tracks, source.influence_tracks);
    assert_eq!(clip.mesh_deform_tracks, source.mesh_deform_tracks);
    assert_eq!(clip.events, source.events);

    assert_eq!(clip.transform_tracks.len(), 3);
    assert_eq!(
        clip.transform_tracks[0], source.transform_tracks[0],
        "driving track is copied unchanged"
    );
    assert_eq!(
        clip.transform_tracks[1], source.transform_tracks[1],
        "unrelated track is copied unchanged"
    );
    let response = &clip.transform_tracks[2];
    assert_eq!(response.node.as_str(), "tip");
    assert!(response.translation.is_empty());
    assert!(response.scale.is_empty());
    assert_eq!(response.rotation.len(), 8);

    let expected: [f64; 8] = [-0.1, -0.1, 0.15, 0.05, -0.175, -0.0625, -0.11875, -0.1];
    for (key, value) in response.rotation.iter().zip(expected) {
        assert_close(key.value, value, 1e-12);
    }
    assert_eq!(response.rotation[0].interpolation, Interpolation::Stepped);
    assert_eq!(response.rotation[1].time_s, 0.15);
    assert_close(response.rotation[2].time_s, 0.35, 1e-12);
    assert_close(response.rotation[3].time_s, 0.95, 1e-12);
    assert_close(response.rotation[7].time_s, 1.35, 1e-12);
    assert_close(response.rotation[7].value, -0.1, 1e-12);

    let generated = with_clip(&doc, &clip);
    let driver_base = baseline(&doc, "upper").rotation_rad;
    let follower_base = baseline(&doc, "tip").rotation_rad;
    for time_s in [0.0, 0.1, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.35] {
        let source_sample = sample_doc(&generated, "drive", time_s);
        let derived_sample = sample_doc(&generated, "derived", time_s);
        assert_eq!(
            node_local(&derived_sample, "upper"),
            node_local(&source_sample, "upper"),
            "driving motion is preserved at {time_s}"
        );
        assert_eq!(
            node_local(&derived_sample, "other"),
            node_local(&source_sample, "other"),
            "unrelated motion is preserved at {time_s}"
        );
        assert_eq!(
            node_local(&derived_sample, "root"),
            baseline(&doc, "root"),
            "unbound node stays at baseline at {time_s}"
        );
    }

    for source_time_s in [0.0, 0.1, 0.2, 0.4, 0.8] {
        let follower = node_local(
            &sample_doc(&generated, "derived", source_time_s + 0.15),
            "tip",
        )
        .rotation_rad;
        let driver =
            node_local(&sample_doc(&generated, "drive", source_time_s), "upper").rotation_rad;
        let expected = follower_base + 0.5 * (driver - driver_base);
        assert_close(follower, expected, 1e-12);
    }

    let at_start = node_local(&sample_doc(&generated, "derived", 0.14), "tip");
    assert_close(at_start.rotation_rad, follower_base, 1e-12);
    let at_end = node_local(&sample_doc(&generated, "derived", 1.35), "tip");
    assert_close(at_end.rotation_rad, follower_base, 1e-12);
    assert_eq!(at_end.scale, Vec2::ONE);
}

#[test]
fn secondary_motion_tracks_driver_changes_and_amplitude_and_lag() {
    let doc = make_doc();

    let unlagged = generate_secondary_motion_clip(
        &doc,
        &SecondaryMotionRequest {
            lag_s: 0.0,
            amplitude: 1.0,
            settling_s: 0.0,
            ..base_request()
        },
    )
    .expect("unlagged response derives");
    let doubled = generate_secondary_motion_clip(
        &doc,
        &SecondaryMotionRequest {
            lag_s: 0.0,
            amplitude: 2.0,
            settling_s: 0.0,
            ..base_request()
        },
    )
    .expect("doubled response derives");
    let lagged = generate_secondary_motion_clip(
        &doc,
        &SecondaryMotionRequest {
            lag_s: 0.2,
            amplitude: 1.0,
            settling_s: 0.0,
            ..base_request()
        },
    )
    .expect("lagged response derives");

    let unlagged_doc = with_clip(&doc, &unlagged);
    let doubled_doc = with_clip(&doc, &doubled);
    let lagged_doc = with_clip(&doc, &lagged);
    let follower_base = baseline(&doc, "tip").rotation_rad;

    let single_delta =
        node_local(&sample_doc(&unlagged_doc, "derived", 0.2), "tip").rotation_rad - follower_base;
    let double_delta =
        node_local(&sample_doc(&doubled_doc, "derived", 0.2), "tip").rotation_rad - follower_base;
    assert_close(single_delta, 0.5, 1e-12);
    assert_close(double_delta, 1.0, 1e-12);

    // Lag shifts the entire response: lagged at t = 0.2 + lag equals unlagged at t.
    for source_time_s in [0.0, 0.1, 0.2, 0.4, 0.8] {
        let shifted = node_local(
            &sample_doc(&lagged_doc, "derived", source_time_s + 0.2),
            "tip",
        );
        let direct = node_local(&sample_doc(&unlagged_doc, "derived", source_time_s), "tip");
        assert_close(shifted.rotation_rad, direct.rotation_rad, 1e-12);
    }
    let before_lag = node_local(&sample_doc(&lagged_doc, "derived", 0.19), "tip");
    assert_close(before_lag.rotation_rad, follower_base, 1e-12);

    // Changing the actual driving channel changes the derived output.
    let mut changed_doc = doc.clone();
    let changed_source = changed_doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "drive")
        .unwrap();
    changed_source.transform_tracks[0].rotation[1].value = 0.9;
    let changed = generate_secondary_motion_clip(
        &changed_doc,
        &SecondaryMotionRequest {
            lag_s: 0.0,
            amplitude: 1.0,
            settling_s: 0.0,
            ..base_request()
        },
    )
    .expect("changed driver derives");
    let changed_with_clip = with_clip(&changed_doc, &changed);
    let changed_delta = node_local(&sample_doc(&changed_with_clip, "derived", 0.2), "tip")
        .rotation_rad
        - follower_base;
    assert_close(changed_delta, 0.8, 1e-12);
    assert!((changed_delta - single_delta).abs() > 0.2);
}

#[test]
fn secondary_motion_zero_motion_and_zero_amplitude_copy_source_without_tracks() {
    let doc = make_doc();
    let source = doc.clips[0].clone();

    // A zero gain produces the preserved source timeline without a follower track.
    let zero_gain = generate_secondary_motion_clip(
        &doc,
        &SecondaryMotionRequest {
            amplitude: 0.0,
            ..base_request()
        },
    )
    .expect("zero gain derives");
    assert_eq!(zero_gain.id.as_str(), "derived");
    assert_eq!(zero_gain.duration_s, source.duration_s);
    assert_eq!(zero_gain.transform_tracks, source.transform_tracks);

    // No driver channel at all is also no motion.
    let mut missing_doc = doc.clone();
    missing_doc.clips[0].transform_tracks[0].rotation.clear();
    let missing = generate_secondary_motion_clip(&missing_doc, &base_request())
        .expect("missing driver channel derives");
    assert_eq!(missing.duration_s, source.duration_s);
    assert_eq!(
        missing.transform_tracks,
        missing_doc.clips[0].transform_tracks
    );

    // A constant driver channel has no motion to respond to.
    let mut constant_doc = doc.clone();
    constant_doc.clips[0].transform_tracks[0].rotation =
        vec![scalar_key(0.0, 0.1), scalar_key(0.8, 0.1)];
    let constant = generate_secondary_motion_clip(&constant_doc, &base_request())
        .expect("constant driver derives");
    assert_eq!(constant.duration_s, source.duration_s);
    assert_eq!(
        constant.transform_tracks,
        constant_doc.clips[0].transform_tracks
    );

    for generated in [&zero_gain, &missing, &constant] {
        let generated_doc = with_clip(&doc, generated);
        for time_s in [0.0, 0.2, 0.5, 0.8, 1.35] {
            let sample = sample_doc(&generated_doc, "derived", time_s);
            assert_eq!(node_local(&sample, "tip"), baseline(&doc, "tip"));
            assert_eq!(
                node_local(&sample, "other"),
                node_local(&sample_doc(&generated_doc, "drive", time_s), "other")
            );
        }
    }
}

#[test]
fn secondary_motion_settling_decays_with_damping_and_ends_on_baseline() {
    let doc = make_doc();
    let follower_base = baseline(&doc, "tip").rotation_rad;
    let mut tails = Vec::new();
    for damping in [0.25, 0.75] {
        let clip = generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                lag_s: 0.1,
                amplitude: 1.0,
                oscillations: 1,
                damping,
                settling_s: 0.4,
                ..base_request()
            },
        )
        .expect("settling response derives");
        let generated = with_clip(&doc, &clip);
        let active_end_s = 0.8 + 0.1;
        let end_delta = node_local(&sample_doc(&generated, "derived", active_end_s), "tip")
            .rotation_rad
            - follower_base;
        assert_close(end_delta, 0.3, 1e-12);
        let first_tail = node_local(
            &sample_doc(&generated, "derived", active_end_s + 0.2),
            "tip",
        )
        .rotation_rad
            - follower_base;
        assert_close(first_tail, -0.3 * damping, 1e-12);
        let settled = node_local(
            &sample_doc(&generated, "derived", active_end_s + 0.4),
            "tip",
        );
        assert_close(settled.rotation_rad, follower_base, 1e-12);
        tails.push(first_tail.abs());
    }
    assert!(tails[0] < tails[1], "damping controls settling decay");
}

#[test]
fn secondary_motion_wraps_lag_for_looping_source_and_preserves_loop_seam() {
    let mut doc = make_doc();
    doc.clips[0].looping = true;
    doc.clips[0].transform_tracks[0].rotation[2].value = 0.1;
    doc.validate().expect("looping fixture validates");
    let request = SecondaryMotionRequest {
        lag_s: 0.2,
        amplitude: 0.5,
        oscillations: 1,
        damping: 0.5,
        settling_s: 0.0,
        ..base_request()
    };
    let clip = generate_secondary_motion_clip(&doc, &request).expect("looping response derives");
    assert!(clip.looping);
    assert_close(clip.duration_s, 0.8, 0.0);
    assert_eq!(clip.transform_tracks.len(), 3);
    let rotation = &clip.transform_tracks[2].rotation;
    assert_eq!(rotation.len(), 4);
    assert_eq!(rotation[0].time_s, 0.0);
    assert_eq!(rotation[3].time_s, 0.8);
    assert_close(rotation[0].value, rotation[3].value, 0.0);

    let generated = with_clip(&doc, &clip);
    let driver_base = baseline(&doc, "upper").rotation_rad;
    let follower_base = baseline(&doc, "tip").rotation_rad;
    let at_start = node_local(&sample_doc(&generated, "derived", 0.0), "tip").rotation_rad;
    let at_end = node_local(&sample_doc(&generated, "derived", 0.8), "tip").rotation_rad;
    assert_close(at_start, at_end, 0.0);
    for time_s in [0.0, 0.1, 0.2, 0.4, 0.6, 0.79] {
        let follower = node_local(&sample_doc(&generated, "derived", time_s), "tip").rotation_rad;
        let source_time_s = (time_s - 0.2).rem_euclid(0.8);
        let driver =
            node_local(&sample_doc(&generated, "drive", source_time_s), "upper").rotation_rad;
        assert_close(
            follower,
            follower_base + 0.5 * (driver - driver_base),
            1e-12,
        );
    }

    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                settling_s: 0.1,
                ..request
            }
        )
        .unwrap_err(),
        SecondaryMotionError::SettlingOnLoopingSource { settling_s: 0.1 }
    );
}

#[test]
fn secondary_motion_preserves_existing_follower_channel_and_rejects_conflicts() {
    let mut doc = make_doc();
    doc.clips[0].transform_tracks.push(NodeTransformTrack {
        node: "tip".into(),
        translation: vec![vec2_key(0.0, 2.0, 3.0), vec2_key(0.8, 2.5, 3.5)],
        rotation: Vec::new(),
        scale: Vec::new(),
        shear: Vec::new(),
    });
    doc.validate()
        .expect("follower translation fixture validates");
    let source_tip_translation = doc.clips[0].transform_tracks[2].translation.clone();

    let clip =
        generate_secondary_motion_clip(&doc, &base_request()).expect("merged response derives");
    assert_eq!(clip.transform_tracks.len(), 3);
    assert_eq!(clip.transform_tracks[2].node.as_str(), "tip");
    assert_eq!(
        clip.transform_tracks[2].translation, source_tip_translation,
        "existing follower translation motion is preserved"
    );
    assert!(!clip.transform_tracks[2].rotation.is_empty());

    let mut conflict_doc = doc.clone();
    conflict_doc.clips[0].transform_tracks[2].rotation =
        vec![scalar_key(0.0, -0.1), scalar_key(0.8, 0.2)];
    conflict_doc.validate().expect("conflict fixture validates");
    let before = conflict_doc.clone();
    assert_eq!(
        generate_secondary_motion_clip(&conflict_doc, &base_request()).unwrap_err(),
        SecondaryMotionError::FollowerChannelAlreadyAnimated {
            node: "tip".into(),
            channel: SecondaryChannel::Rotation,
        }
    );
    assert_eq!(conflict_doc, before);
}

#[test]
fn secondary_motion_rejects_invalid_inputs_without_mutating_document() {
    let doc = make_doc();
    let before = doc.clone();
    let base = base_request();

    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                clip: "1bad".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::InvalidClipId {
            clip: "1bad".into()
        }
    );
    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                clip: "drive".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::DuplicateClip {
            clip: "drive".into()
        }
    );
    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                source_clip: "missing".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::UnknownSourceClip {
            clip: "missing".into()
        }
    );
    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                driver: "ghost".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::UnknownNode {
            node: "ghost".into()
        }
    );
    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                follower: "ghost".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::UnknownNode {
            node: "ghost".into()
        }
    );
    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                follower_channel: SecondaryChannel::Translation,
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::IncompatibleChannels {
            driver: SecondaryChannel::Rotation,
            follower: SecondaryChannel::Translation,
        }
    );

    for (field, mutate) in [
        (
            "lag_s",
            (|request: &mut SecondaryMotionRequest| request.lag_s = f64::NAN)
                as fn(&mut SecondaryMotionRequest),
        ),
        ("amplitude", |request| request.amplitude = f64::INFINITY),
        ("damping", |request| request.damping = f64::NAN),
        ("settling_s", |request| {
            request.settling_s = f64::NEG_INFINITY
        }),
    ] {
        let mut request = base.clone();
        mutate(&mut request);
        let expected = SecondaryMotionError::NonFiniteParameter {
            parameter: field.into(),
        };
        assert_eq!(
            generate_secondary_motion_clip(&doc, &request).unwrap_err(),
            expected
        );
        assert_eq!(
            generate_secondary_motion_clip(&doc, &request).unwrap_err(),
            expected
        );
    }

    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                lag_s: -0.01,
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::ParameterOutOfRange {
            parameter: "lag_s".into(),
            value: -0.01,
            min: 0.0,
            max: MAX_DURATION_S,
        }
    );
    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                amplitude: MAX_AMPLITUDE_GAIN + 1.0,
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::ParameterOutOfRange {
            parameter: "amplitude".into(),
            value: MAX_AMPLITUDE_GAIN + 1.0,
            min: -MAX_AMPLITUDE_GAIN,
            max: MAX_AMPLITUDE_GAIN,
        }
    );
    for damping in [0.0, 1.0, -0.5, 1.5] {
        assert_eq!(
            generate_secondary_motion_clip(
                &doc,
                &SecondaryMotionRequest {
                    damping,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            SecondaryMotionError::ParameterOutOfRange {
                parameter: "damping".into(),
                value: damping,
                min: 0.0,
                max: 1.0,
            }
        );
    }
    for oscillations in [0, 33] {
        assert_eq!(
            generate_secondary_motion_clip(
                &doc,
                &SecondaryMotionRequest {
                    oscillations,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            SecondaryMotionError::ParameterOutOfRange {
                parameter: "oscillations".into(),
                value: f64::from(oscillations),
                min: 1.0,
                max: 32.0,
            }
        );
    }
    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                settling_s: -0.1,
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::ParameterOutOfRange {
            parameter: "settling_s".into(),
            value: -0.1,
            min: 0.0,
            max: MAX_DURATION_S,
        }
    );
    assert_eq!(
        generate_secondary_motion_clip(
            &doc,
            &SecondaryMotionRequest {
                lag_s: MAX_DURATION_S,
                settling_s: MIN_DURATION_S,
                ..base.clone()
            }
        )
        .unwrap_err(),
        SecondaryMotionError::InvalidOutputDuration {
            duration_s: 0.8 + MAX_DURATION_S + MIN_DURATION_S,
        }
    );

    let mut invalid_doc = doc.clone();
    invalid_doc.clips[0].duration_s = 0.0;
    assert!(matches!(
        generate_secondary_motion_clip(&invalid_doc, &base),
        Err(SecondaryMotionError::InvalidDocument { .. })
    ));
    assert_eq!(doc, before, "invalid requests never mutate the document");
}
