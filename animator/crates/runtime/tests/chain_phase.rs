use avengine_animator_runtime::{
    generate_chain_phase_clip, sample, ChainPhaseError, ChainPhaseRequest, CubicEasing, Sample,
    SampleRequest, MAX_ROTATION_AMPLITUDE_RAD, MAX_TRANSLATION_AMPLITUDE_UNITS, MIN_DURATION_S,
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
        name: "chain_phase_test_rig".into(),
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
                node("mid", Some("upper"), transform(2.0, 3.0, 0.2)),
                node("tip", Some("mid"), transform(3.0, 4.0, -0.1)),
                node("other", Some("root"), transform(5.0, 6.0, 0.7)),
                node("other_child", Some("other"), transform(0.5, -0.5, -0.4)),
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
    doc.validate().expect("chain phase test rig validates");
    doc
}

fn with_clip(doc: &AnimDocument, clip: &Clip) -> AnimDocument {
    let mut candidate = doc.clone();
    candidate.clips.push(clip.clone());
    candidate
        .validate()
        .expect("generated chain phase clip validates");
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
    .expect("sampling generated chain phase clip succeeds")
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

fn base_request() -> ChainPhaseRequest {
    ChainPhaseRequest {
        clip: "chain_phase".into(),
        name: "Chain Phase".into(),
        chain: vec!["root".into(), "upper".into(), "mid".into()],
        duration_s: 0.8,
        delay_s: 0.05,
        translation_units: Vec2::new(1.0, -0.5),
        rotation_rad: 0.4,
        easing: CubicEasing::SMOOTH,
    }
}

#[test]
fn chain_phase_delays_neighboring_links_and_preserves_unaffected_motion() {
    let doc = make_doc();
    let before = doc.clone();
    let chain = ["root", "upper", "mid", "tip"];
    let delta_translation = Vec2::new(1.0, -0.5);
    let delta_rotation = 0.4;
    let delay_s = 0.2;
    let duration_s = 0.8;
    let motion_duration_s = 0.2;
    let request = ChainPhaseRequest {
        clip: "chain_phase".into(),
        name: "Chain Phase".into(),
        chain: chain.iter().map(|id| NodeId::from(*id)).collect(),
        duration_s,
        delay_s,
        translation_units: delta_translation,
        rotation_rad: delta_rotation,
        easing: CubicEasing::SMOOTH,
    };

    let clip = generate_chain_phase_clip(&doc, &request).expect("chain phase clip generates");
    assert_eq!(doc, before, "input document must stay unchanged");
    assert_eq!(clip.id.as_str(), "chain_phase");
    assert_eq!(clip.name, "Chain Phase");
    assert_eq!(clip.duration_s, duration_s);
    assert!(!clip.looping, "chain phase is a one-shot clip");
    assert!(clip.mask.is_none());
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.draw_order_tracks.is_empty());
    assert!(clip.influence_tracks.is_empty());
    assert!(clip.mesh_deform_tracks.is_empty());
    assert!(clip.events.is_empty());
    assert_eq!(clip.transform_tracks.len(), chain.len());
    assert_eq!(doc.constraints.len(), 0, "no constraints added");

    for (index, node_id) in chain.iter().enumerate() {
        let track = &clip.transform_tracks[index];
        assert_eq!(track.node.as_str(), *node_id);
        assert!(track.scale.is_empty());

        let start_s = index as f64 * delay_s;
        let end_s = start_s + motion_duration_s;
        let base = baseline(&doc, node_id);

        assert_eq!(track.translation.len(), if start_s > 0.0 { 3 } else { 2 });
        assert_eq!(track.translation[0].time_s, 0.0);
        assert_eq!(track.translation[0].value, base.translation);
        if start_s > 0.0 {
            assert_eq!(track.translation[1].time_s, start_s);
            assert_eq!(track.translation[1].value, base.translation);
        }
        let translation_end = track.translation.last().unwrap();
        assert_close(translation_end.time_s, end_s, 1e-12);
        assert_eq!(
            translation_end.value,
            Vec2::new(
                base.translation.x + delta_translation.x,
                base.translation.y + delta_translation.y
            )
        );

        assert_eq!(track.rotation.len(), if start_s > 0.0 { 3 } else { 2 });
        assert_eq!(track.rotation[0].time_s, 0.0);
        assert_close(track.rotation[0].value, base.rotation_rad, 1e-12);
        if start_s > 0.0 {
            assert_eq!(track.rotation[1].time_s, start_s);
            assert_close(track.rotation[1].value, base.rotation_rad, 1e-12);
        }
        let rotation_end = track.rotation.last().unwrap();
        assert_close(rotation_end.time_s, end_s, 1e-12);
        assert_close(
            rotation_end.value,
            base.rotation_rad + delta_rotation,
            1e-12,
        );
    }

    let generated = with_clip(&doc, &clip);

    // Neighboring links start exactly delay_s apart, so each reaches the same
    // midpoint motion at a staggered time. Measure that offset across all links.
    for (index, node_id) in chain.iter().enumerate() {
        let base = baseline(&doc, node_id);
        let midpoint_s = index as f64 * delay_s + motion_duration_s * 0.5;
        let sample = sample_doc(&generated, "chain_phase", midpoint_s);
        let local = node_local(&sample, node_id);
        assert_close(
            local.translation.x - base.translation.x,
            delta_translation.x * 0.5,
            1e-6,
        );
        assert_close(
            local.translation.y - base.translation.y,
            delta_translation.y * 0.5,
            1e-6,
        );
        assert_close(
            local.rotation_rad - base.rotation_rad,
            delta_rotation * 0.5,
            1e-6,
        );
        assert_eq!(local.scale, Vec2::ONE);

        // Before this link's own start it still holds its exact baseline.
        if index > 0 {
            let before_start = sample_doc(&generated, "chain_phase", index as f64 * delay_s);
            assert_eq!(node_local(&before_start, node_id), base);
        }
        // At its prepared-pose time it has reached the full delta.
        let at_end = sample_doc(
            &generated,
            "chain_phase",
            index as f64 * delay_s + motion_duration_s,
        );
        let ended = node_local(&at_end, node_id);
        assert_close(
            ended.translation.x,
            base.translation.x + delta_translation.x,
            1e-12,
        );
        assert_close(
            ended.translation.y,
            base.translation.y + delta_translation.y,
            1e-12,
        );
        assert_close(
            ended.rotation_rad,
            base.rotation_rad + delta_rotation,
            1e-12,
        );
    }

    // The combined key schedule measures as exact delay_s steps between every
    // neighboring pair.
    for pair in clip.transform_tracks.windows(2) {
        let previous = &pair[0];
        let next = &pair[1];
        let previous_start = if previous.translation.len() == 3 {
            previous.translation[1].time_s
        } else {
            previous.translation[0].time_s
        };
        let next_start = next.translation[if next.translation.len() == 3 { 1 } else { 0 }].time_s;
        assert_close(next_start - previous_start, delay_s, 1e-12);
        let previous_end = previous.translation.last().unwrap().time_s;
        let next_end = next.translation.last().unwrap().time_s;
        assert_close(next_end - previous_end, delay_s, 1e-12);
    }

    // Unrelated branches keep their document motion at every sampled time and
    // every keyed link keeps its rest scale.
    for time_s in [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8] {
        let sample = sample_doc(&generated, "chain_phase", time_s);
        assert_eq!(node_local(&sample, "other"), baseline(&doc, "other"));
        assert_eq!(
            node_local(&sample, "other_child"),
            baseline(&doc, "other_child")
        );
        for node_id in chain {
            assert_eq!(
                node_local(&sample, node_id).scale,
                Vec2::ONE,
                "scale stays unchanged for {node_id}"
            );
        }
    }
    for node in &doc.skeleton.nodes {
        let after = doc
            .skeleton
            .nodes
            .iter()
            .find(|candidate| candidate.id == node.id)
            .unwrap();
        assert_eq!(after.rest, node.rest, "rest transforms are never changed");
    }
}

#[test]
fn chain_phase_zero_delay_keeps_all_links_in_phase() {
    let doc = make_doc();
    let chain = ["root", "upper", "mid"];
    let delta_translation = Vec2::new(0.8, 0.4);
    let delta_rotation = -0.25;
    let request = ChainPhaseRequest {
        clip: "in_phase".into(),
        name: "In Phase".into(),
        chain: chain.iter().map(|id| NodeId::from(*id)).collect(),
        duration_s: 0.6,
        delay_s: 0.0,
        translation_units: delta_translation,
        rotation_rad: delta_rotation,
        easing: CubicEasing::SMOOTH,
    };

    let clip = generate_chain_phase_clip(&doc, &request).expect("zero delay is valid");
    assert_eq!(clip.duration_s, 0.6);
    assert_eq!(clip.transform_tracks.len(), chain.len());
    for track in &clip.transform_tracks {
        assert_eq!(track.translation.len(), 2);
        assert_eq!(track.translation[0].time_s, 0.0);
        assert_eq!(track.translation[1].time_s, 0.6);
        assert_eq!(track.rotation.len(), 2);
        assert_eq!(track.rotation[0].time_s, 0.0);
        assert_eq!(track.rotation[1].time_s, 0.6);
    }

    let generated = with_clip(&doc, &clip);
    for time_s in [0.0, 0.15, 0.3, 0.45, 0.6] {
        let sample = sample_doc(&generated, "in_phase", time_s);
        let root = node_local(&sample, "root");
        let root_base = baseline(&doc, "root");
        for node_id in chain {
            let local = node_local(&sample, node_id);
            let base = baseline(&doc, node_id);
            assert_close(
                local.translation.x - base.translation.x,
                root.translation.x - root_base.translation.x,
                1e-12,
            );
            assert_close(
                local.translation.y - base.translation.y,
                root.translation.y - root_base.translation.y,
                1e-12,
            );
            assert_close(
                local.rotation_rad - base.rotation_rad,
                root.rotation_rad - root_base.rotation_rad,
                1e-12,
            );
        }
    }
    let mid = node_local(&sample_doc(&generated, "in_phase", 0.3), "mid");
    let mid_base = baseline(&doc, "mid");
    assert_close(
        mid.translation.x - mid_base.translation.x,
        delta_translation.x * 0.5,
        1e-6,
    );
    assert_close(
        mid.rotation_rad - mid_base.rotation_rad,
        delta_rotation * 0.5,
        1e-6,
    );
}

#[test]
fn chain_phase_zero_motion_omits_tracks_without_changing_pose() {
    let doc = make_doc();
    let request = ChainPhaseRequest {
        clip: "empty_phase".into(),
        name: "Empty Phase".into(),
        chain: vec!["root".into(), "upper".into(), "mid".into()],
        duration_s: 0.8,
        delay_s: 0.1,
        translation_units: Vec2::ZERO,
        rotation_rad: 0.0,
        easing: CubicEasing::SMOOTH,
    };

    let clip = generate_chain_phase_clip(&doc, &request).expect("zero motion generates");
    assert_eq!(clip.duration_s, 0.8);
    assert!(!clip.looping);
    assert!(clip.transform_tracks.is_empty());

    let generated = with_clip(&doc, &clip);
    for time_s in [0.0, 0.2, 0.5, 0.8] {
        let sample = sample_doc(&generated, "empty_phase", time_s);
        for node in &doc.skeleton.nodes {
            assert_eq!(node_local(&sample, node.id.as_str()), node.local);
        }
    }
}

#[test]
fn chain_phase_rejects_invalid_inputs_without_mutating_document() {
    let doc = make_doc();
    let before = doc.clone();
    let base = base_request();

    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                chain: Vec::new(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::EmptyChain
    );
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                chain: vec!["root".into(), "ghost".into()],
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::UnknownNode {
            node: "ghost".into()
        }
    );
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                chain: vec!["root".into(), "root".into()],
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::DuplicateChainNode {
            node: "root".into()
        }
    );
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                chain: vec!["root".into(), "mid".into()],
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::NonAdjacentChainLink {
            previous: "root".into(),
            node: "mid".into()
        }
    );
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                clip: "1bad".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::InvalidClipId {
            clip: "1bad".into()
        }
    );
    let existing = generate_chain_phase_clip(&doc, &base).unwrap();
    let doc_with_clip = with_clip(&doc, &existing);
    assert_eq!(
        generate_chain_phase_clip(&doc_with_clip, &base).unwrap_err(),
        ChainPhaseError::DuplicateClip {
            clip: "chain_phase".into()
        }
    );

    for duration_s in [0.0, -1.0, MIN_DURATION_S - 0.001, 3600.5] {
        assert_eq!(
            generate_chain_phase_clip(
                &doc,
                &ChainPhaseRequest {
                    duration_s,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ChainPhaseError::InvalidDuration { duration_s }
        );
    }
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                duration_s: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::NonFiniteParameter {
            parameter: "duration_s".into()
        }
    );

    for delay_s in [f64::NAN, f64::INFINITY] {
        assert_eq!(
            generate_chain_phase_clip(
                &doc,
                &ChainPhaseRequest {
                    delay_s,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ChainPhaseError::NonFiniteParameter {
                parameter: "delay_s".into()
            }
        );
    }
    let max_delay_s = (base.duration_s - MIN_DURATION_S) / 2.0;
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                delay_s: -0.01,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::ParameterOutOfRange {
            parameter: "delay_s".into(),
            value: -0.01,
            min: 0.0,
            max: max_delay_s
        }
    );
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                delay_s: max_delay_s + 0.01,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::ParameterOutOfRange {
            parameter: "delay_s".into(),
            value: max_delay_s + 0.01,
            min: 0.0,
            max: max_delay_s
        }
    );
    let boundary = generate_chain_phase_clip(
        &doc,
        &ChainPhaseRequest {
            delay_s: max_delay_s,
            ..base.clone()
        },
    )
    .expect("delay leaving exactly MIN_DURATION_S is valid");
    let last_track = boundary.transform_tracks.last().unwrap();
    assert_close(last_track.translation.last().unwrap().time_s, 0.8, 1e-12);
    assert_close(
        last_track.translation.last().unwrap().time_s
            - last_track.translation[last_track.translation.len() - 2].time_s,
        MIN_DURATION_S,
        1e-12,
    );

    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                translation_units: Vec2::new(f64::INFINITY, 0.0),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::NonFiniteParameter {
            parameter: "translation_units.x".into()
        }
    );
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                translation_units: Vec2::new(0.0, MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::ParameterOutOfRange {
            parameter: "translation_units.y".into(),
            value: MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0,
            min: -MAX_TRANSLATION_AMPLITUDE_UNITS,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS
        }
    );
    assert_eq!(
        generate_chain_phase_clip(
            &doc,
            &ChainPhaseRequest {
                rotation_rad: MAX_ROTATION_AMPLITUDE_RAD + 0.1,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ChainPhaseError::ParameterOutOfRange {
            parameter: "rotation_rad".into(),
            value: MAX_ROTATION_AMPLITUDE_RAD + 0.1,
            min: -MAX_ROTATION_AMPLITUDE_RAD,
            max: MAX_ROTATION_AMPLITUDE_RAD
        }
    );
    for (easing, parameter) in [
        (
            CubicEasing {
                control1: Vec2::new(-0.1, 0.0),
                control2: Vec2::new(0.63, 1.0),
            },
            "easing.control1.x",
        ),
        (
            CubicEasing {
                control1: Vec2::new(0.37, f64::NAN),
                control2: Vec2::new(0.63, 1.0),
            },
            "easing.control1.y",
        ),
        (
            CubicEasing {
                control1: Vec2::new(0.37, 0.0),
                control2: Vec2::new(1.1, 1.0),
            },
            "easing.control2.x",
        ),
    ] {
        assert_eq!(
            generate_chain_phase_clip(
                &doc,
                &ChainPhaseRequest {
                    easing,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ChainPhaseError::InvalidEasing {
                parameter: parameter.into()
            }
        );
    }

    assert_eq!(doc, before, "invalid requests must not mutate the document");
}
