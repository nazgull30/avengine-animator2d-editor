use avengine_animator_runtime::{
    BreathingRequest, CubicEasing, MAX_TRANSLATION_AMPLITUDE_UNITS, MIN_DURATION_S,
    MIN_MOTION_ARC_WAYPOINTS, MotionArcRequest, MotionArcWaypoint, ProceduralError, Sample,
    SampleRequest, generate_breathing_clip, generate_motion_arc_clip, sample,
};
use avengine_animator_schema::{
    AnimDocument, ClipId, Node, NodeId, Skeleton, Skin, Transform2d, Units, Vec2,
};

fn transform(tx: f64, ty: f64, rotation_rad: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    }
}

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
        name: "motion_arc_test_rig".into(),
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
                    transform(0.0, 0.0, 0.0),
                    transform(0.0, 0.0, 0.0),
                ),
                node(
                    "torso",
                    Some("root"),
                    transform(0.0, 10.0, 0.0),
                    transform(1.0, 2.0, 0.3),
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
    doc.validate().expect("minimal test rig validates");
    doc
}

fn waypoint(time_s: f64, x: f64, y: f64) -> MotionArcWaypoint {
    MotionArcWaypoint {
        time_s,
        translation: Vec2::new(x, y),
    }
}

fn arc_request() -> MotionArcRequest {
    MotionArcRequest {
        clip: "jump_arc".into(),
        name: "Jump Arc".into(),
        node: "torso".into(),
        duration_s: 1.0,
        waypoints: vec![
            waypoint(0.0, 0.0, 0.0),
            waypoint(0.4, 4.0, 3.0),
            waypoint(1.0, 8.0, 0.0),
        ],
        arc_height: 1.5,
        easing: CubicEasing::SMOOTH,
    }
}

fn with_clip(doc: &AnimDocument, clip: &avengine_animator_schema::Clip) -> AnimDocument {
    let mut candidate = doc.clone();
    candidate.clips.push(clip.clone());
    candidate.validate().expect("generated clip validates");
    candidate
}

fn sample_translation(doc: &AnimDocument, clip: &str, time_s: f64) -> Vec2 {
    let sample: Sample = sample(
        doc,
        &SampleRequest {
            clip: Some(ClipId::from(clip)),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("sampling motion arc succeeds");
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "torso")
        .expect("torso exists")
        .local
        .translation
}

fn assert_close(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "expected {expected}, got {actual}"
    );
}

fn assert_vec_close(actual: Vec2, expected: Vec2, tolerance: f64) {
    assert_close(actual.x, expected.x, tolerance);
    assert_close(actual.y, expected.y, tolerance);
}

#[test]
fn waypoints_keep_exact_positions_and_times_with_adjustable_midpoint_height() {
    let doc = make_doc();
    let before = doc.clone();
    let request = arc_request();
    let clip = generate_motion_arc_clip(&doc, &request).expect("motion arc generates");
    assert_eq!(doc, before, "input document must stay unchanged");

    assert_eq!(clip.id.as_str(), "jump_arc");
    assert_eq!(clip.name, "Jump Arc");
    assert_eq!(clip.duration_s, 1.0);
    assert!(!clip.looping);
    assert!(clip.mask.is_none());
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.draw_order_tracks.is_empty());
    assert!(clip.events.is_empty());
    assert_eq!(clip.transform_tracks.len(), 1);
    let track = &clip.transform_tracks[0];
    assert_eq!(track.node.as_str(), "torso");
    assert!(track.rotation.is_empty());
    assert!(track.scale.is_empty());

    let expected_interpolation = request.easing.interpolation();
    let times: Vec<f64> = track.translation.iter().map(|key| key.time_s).collect();
    assert_eq!(times, vec![0.0, 0.2, 0.4, 0.7, 1.0]);
    for key in &track.translation {
        assert_eq!(key.interpolation, expected_interpolation);
    }
    assert_eq!(track.translation[0].value, Vec2::new(0.0, 0.0));
    assert_eq!(track.translation[2].value, Vec2::new(4.0, 3.0));
    assert_eq!(track.translation[4].value, Vec2::new(8.0, 0.0));
    assert_eq!(track.translation[1].value, Vec2::new(2.0, 3.0));
    assert_eq!(track.translation[3].value, Vec2::new(6.0, 3.0));

    let generated = with_clip(&doc, &clip);
    for waypoint in &request.waypoints {
        let actual = sample_translation(&generated, "jump_arc", waypoint.time_s);
        assert_vec_close(actual, waypoint.translation, 1e-12);
    }

    let first_midpoint = sample_translation(&generated, "jump_arc", 0.2);
    assert_vec_close(first_midpoint, Vec2::new(2.0, 3.0), 1e-12);
    let chord_y = (0.0 + 3.0) * 0.5;
    assert_close(first_midpoint.y - chord_y, request.arc_height, 1e-12);

    let second_midpoint = sample_translation(&generated, "jump_arc", 0.7);
    assert_vec_close(second_midpoint, Vec2::new(6.0, 3.0), 1e-12);
    let chord_y = (3.0 + 0.0) * 0.5;
    assert_close(second_midpoint.y - chord_y, request.arc_height, 1e-12);
}

#[test]
fn zero_and_negative_heights_keep_midpoints_on_or_below_the_chord() {
    let doc = make_doc();
    let request = MotionArcRequest {
        waypoints: vec![waypoint(0.0, 0.0, 0.0), waypoint(1.0, 2.0, 4.0)],
        arc_height: 0.0,
        ..arc_request()
    };
    let clip = generate_motion_arc_clip(&doc, &request).expect("zero-height arc generates");
    let generated = with_clip(&doc, &clip);
    let midpoint = sample_translation(&generated, "jump_arc", 0.5);
    assert_vec_close(midpoint, Vec2::new(1.0, 2.0), 1e-12);
    assert_eq!(clip.transform_tracks[0].translation.len(), 3);

    let downward = MotionArcRequest {
        arc_height: -1.25,
        ..request
    };
    let clip = generate_motion_arc_clip(&doc, &downward).expect("negative-height arc generates");
    let generated = with_clip(&doc, &clip);
    let midpoint = sample_translation(&generated, "jump_arc", 0.5);
    assert_vec_close(midpoint, Vec2::new(1.0, 2.0 - 1.25), 1e-12);
}

#[test]
fn waypoints_inside_the_clip_hold_at_clip_boundaries() {
    let doc = make_doc();
    let request = MotionArcRequest {
        duration_s: 2.0,
        waypoints: vec![waypoint(0.5, 2.0, 1.0), waypoint(1.5, 6.0, 5.0)],
        arc_height: 0.5,
        ..arc_request()
    };
    let clip = generate_motion_arc_clip(&doc, &request).expect("bounded arc generates");
    let track = &clip.transform_tracks[0];
    let times: Vec<f64> = track.translation.iter().map(|key| key.time_s).collect();
    assert_eq!(times, vec![0.0, 0.5, 1.0, 1.5, 2.0]);
    assert_eq!(track.translation[0].value, Vec2::new(2.0, 1.0));
    assert_eq!(track.translation[2].value, Vec2::new(4.0, 3.5));
    assert_eq!(track.translation[4].value, Vec2::new(6.0, 5.0));

    let generated = with_clip(&doc, &clip);
    assert_vec_close(
        sample_translation(&generated, "jump_arc", 0.0),
        Vec2::new(2.0, 1.0),
        1e-12,
    );
    assert_vec_close(
        sample_translation(&generated, "jump_arc", 0.5),
        Vec2::new(2.0, 1.0),
        1e-12,
    );
    assert_vec_close(
        sample_translation(&generated, "jump_arc", 1.0),
        Vec2::new(4.0, 3.5),
        1e-12,
    );
    assert_vec_close(
        sample_translation(&generated, "jump_arc", 1.5),
        Vec2::new(6.0, 5.0),
        1e-12,
    );
    assert_vec_close(
        sample_translation(&generated, "jump_arc", 2.0),
        Vec2::new(6.0, 5.0),
        1e-12,
    );
}

#[test]
fn motion_arc_rejects_degenerate_and_invalid_inputs_without_mutating_document() {
    let doc = make_doc();
    let before = doc.clone();
    let base = arc_request();

    for waypoints in [Vec::new(), vec![waypoint(0.0, 0.0, 0.0)]] {
        assert_eq!(
            generate_motion_arc_clip(
                &doc,
                &MotionArcRequest {
                    waypoints: waypoints.clone(),
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::TooFewWaypoints {
                count: waypoints.len(),
                min: MIN_MOTION_ARC_WAYPOINTS,
            }
        );
    }

    let duplicate = vec![waypoint(0.5, 0.0, 0.0), waypoint(0.5, 1.0, 1.0)];
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                waypoints: duplicate,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::WaypointTimesNotIncreasing {
            index: 1,
            previous_time_s: 0.5,
            time_s: 0.5,
        }
    );
    let descending = vec![waypoint(0.5, 0.0, 0.0), waypoint(0.4, 1.0, 1.0)];
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                waypoints: descending,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::WaypointTimesNotIncreasing {
            index: 1,
            previous_time_s: 0.5,
            time_s: 0.4,
        }
    );

    for time_s in [-0.1, 1.1] {
        let waypoints = vec![waypoint(time_s, 0.0, 0.0), waypoint(1.2, 1.0, 0.0)];
        assert_eq!(
            generate_motion_arc_clip(
                &doc,
                &MotionArcRequest {
                    waypoints,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::ParameterOutOfRange {
                parameter: "waypoints[0].time_s".into(),
                value: time_s,
                min: 0.0,
                max: 1.0,
            }
        );
    }
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                waypoints: vec![waypoint(0.0, 0.0, 0.0), waypoint(1.1, 1.0, 0.0)],
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "waypoints[1].time_s".into(),
            value: 1.1,
            min: 0.0,
            max: 1.0,
        }
    );
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                waypoints: vec![waypoint(f64::NAN, 0.0, 0.0), waypoint(1.0, 1.0, 0.0)],
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "waypoints[0].time_s".into()
        }
    );
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                waypoints: vec![waypoint(0.0, f64::INFINITY, 0.0), waypoint(1.0, 1.0, 0.0)],
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "waypoints[0].translation.x".into()
        }
    );
    let too_far = MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0;
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                waypoints: vec![waypoint(0.0, 0.0, 0.0), waypoint(1.0, too_far, 0.0)],
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "waypoints[1].translation.x".into(),
            value: too_far,
            min: -MAX_TRANSLATION_AMPLITUDE_UNITS,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        }
    );
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                arc_height: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "arc_height".into()
        }
    );
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                arc_height: too_far,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "arc_height".into(),
            value: too_far,
            min: -MAX_TRANSLATION_AMPLITUDE_UNITS,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        }
    );
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                node: "missing".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::UnknownNode {
            node: "missing".into()
        }
    );
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                clip: "1bad".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidClipId {
            clip: "1bad".into()
        }
    );
    let existing = generate_motion_arc_clip(&doc, &base).unwrap();
    let doc_with_clip = with_clip(&doc, &existing);
    assert_eq!(
        generate_motion_arc_clip(&doc_with_clip, &base).unwrap_err(),
        ProceduralError::DuplicateClip {
            clip: "jump_arc".into()
        }
    );
    for duration_s in [0.0, MIN_DURATION_S - 0.001] {
        assert_eq!(
            generate_motion_arc_clip(
                &doc,
                &MotionArcRequest {
                    duration_s,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::InvalidDuration { duration_s }
        );
    }
    assert_eq!(
        generate_motion_arc_clip(
            &doc,
            &MotionArcRequest {
                easing: CubicEasing {
                    control1: Vec2::new(0.5, f64::INFINITY),
                    control2: Vec2::new(0.63, 1.0),
                },
                ..base
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidEasing {
            parameter: "easing.control1.y".into()
        }
    );

    let mut invalid_doc = doc.clone();
    invalid_doc.units.pixels_per_unit = -1.0;
    assert!(matches!(
        generate_motion_arc_clip(&invalid_doc, &arc_request()).unwrap_err(),
        ProceduralError::InvalidDocument { .. }
    ));
    assert_eq!(doc, before, "rejected requests must not mutate document");
}

#[test]
fn motion_arc_is_deterministic_and_leaves_existing_procedural_output_unchanged() {
    let doc = make_doc();
    let request = arc_request();
    let first = generate_motion_arc_clip(&doc, &request).expect("first generation succeeds");
    let second = generate_motion_arc_clip(&doc, &request).expect("second generation succeeds");
    assert_eq!(first, second);

    let generated = with_clip(&doc, &first);
    let times = [0.0, 0.13, 0.2, 0.4, 0.7, 0.88, 1.0];
    let forward: Vec<Vec2> = times
        .iter()
        .map(|&time_s| sample_translation(&generated, "jump_arc", time_s))
        .collect();
    let backward: Vec<Vec2> = times
        .iter()
        .rev()
        .map(|&time_s| sample_translation(&generated, "jump_arc", time_s))
        .collect();
    assert_eq!(forward, backward.into_iter().rev().collect::<Vec<_>>());
    for (time_s, expected) in times.iter().zip(&forward) {
        assert_eq!(
            sample_translation(&generated, "jump_arc", *time_s),
            *expected
        );
    }

    let breathing_request = BreathingRequest {
        clip: "breath_loop".into(),
        name: "Breathing".into(),
        torso: "torso".into(),
        duration_s: 2.0,
        torso_translation_units: Vec2::new(0.0, 0.5),
        torso_rotation_rad: 0.25,
        easing: CubicEasing::SMOOTH,
    };
    let breathing = generate_breathing_clip(&doc, &breathing_request)
        .expect("existing breathing generator still works");
    assert_eq!(breathing.id.as_str(), "breath_loop");
    assert!(breathing.looping);
    assert_eq!(breathing.transform_tracks.len(), 1);
    assert_eq!(breathing.transform_tracks[0].translation.len(), 3);
    assert_eq!(breathing.transform_tracks[0].rotation.len(), 3);
}
