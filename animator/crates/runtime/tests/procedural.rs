use avengine_animator_runtime::{
    AnticipationRequest, BindingRole, BreathingRequest, CubicEasing, FollowThroughRequest,
    MAX_FOLLOW_THROUGH_CYCLES, MAX_ROTATION_AMPLITUDE_RAD, MAX_TRANSLATION_AMPLITUDE_UNITS,
    MIN_DURATION_S, MIN_FOLLOW_THROUGH_CYCLES, ProceduralError, Sample, SampleRequest,
    WalkCycleBindings, WalkCyclePhases, WalkCycleRequest, generate_anticipation_clip,
    generate_breathing_clip, generate_follow_through_clip, generate_walk_cycle_clip, sample,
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
        name: "procedural_test_rig".into(),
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
                    transform(0.0, 10.0, 0.1),
                ),
                node(
                    "left_leg",
                    Some("torso"),
                    transform(-2.0, -8.0, 0.0),
                    transform(-2.0, -8.0, 0.25),
                ),
                node(
                    "right_leg",
                    Some("torso"),
                    transform(2.0, -8.0, 0.0),
                    transform(2.0, -8.0, -0.15),
                ),
                node(
                    "left_arm",
                    Some("torso"),
                    transform(-3.0, 4.0, 0.0),
                    transform(-3.0, 4.0, 0.1),
                ),
                node(
                    "right_arm",
                    Some("torso"),
                    transform(3.0, 4.0, 0.0),
                    transform(3.0, 4.0, -0.2),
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
        .expect("minimal procedural test rig validates");
    doc
}

fn with_clip(doc: &AnimDocument, clip: &Clip) -> AnimDocument {
    let mut candidate = doc.clone();
    candidate.clips.push(clip.clone());
    candidate
        .validate()
        .expect("generated clip validates in the document");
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
    .expect("sampling generated clip succeeds")
}

fn node_local(sample: &Sample, node: &str) -> Transform2d {
    sample
        .nodes
        .iter()
        .find(|sample_node| sample_node.id.as_str() == node)
        .expect("node exists")
        .local
}

fn node_rotation(doc: &AnimDocument, clip: &str, node: &str, time_s: f64) -> f64 {
    node_local(&sample_doc(doc, clip, time_s), node).rotation_rad
}

fn node_translation(doc: &AnimDocument, clip: &str, node: &str, time_s: f64) -> Vec2 {
    node_local(&sample_doc(doc, clip, time_s), node).translation
}

fn assert_close(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "expected {expected}, got {actual}"
    );
}

fn walk_bindings() -> WalkCycleBindings {
    WalkCycleBindings {
        left_leg: "left_leg".into(),
        right_leg: "right_leg".into(),
        left_arm: "left_arm".into(),
        right_arm: "right_arm".into(),
        torso: Some("torso".into()),
    }
}

fn opposing_walk_request() -> WalkCycleRequest {
    WalkCycleRequest {
        clip: "walk_loop".into(),
        name: "Walk Loop".into(),
        bindings: walk_bindings(),
        duration_s: 1.2,
        leg_swing_rad: 0.5,
        arm_swing_rad: 0.3,
        torso_bob_units: Vec2::new(0.0, 0.2),
        phases: WalkCyclePhases {
            leg_phase_offset_cycles: 0.5,
            arm_phase_offset_cycles: 0.5,
            torso_phase_offset_cycles: 0.0,
        },
        easing: CubicEasing::SMOOTH,
        stride_units: None,
        speed_units_per_s: None,
        support_fraction: None,
        lift_units: None,
        weight_shift_units: None,
        arm_counter_swing: None,
    }
}

#[test]
fn breathing_authors_rest_relative_peak_with_smooth_loop_seam() {
    let doc = make_doc();
    let before = doc.clone();
    let request = BreathingRequest {
        clip: "breath_loop".into(),
        name: "Breathing".into(),
        torso: "torso".into(),
        duration_s: 2.0,
        torso_translation_units: Vec2::new(0.0, 0.5),
        torso_rotation_rad: 0.25,
        easing: CubicEasing::SMOOTH,
    };
    let clip = generate_breathing_clip(&doc, &request).expect("breathing clip generates");
    assert_eq!(doc, before, "input document must stay unchanged");

    assert_eq!(clip.id.as_str(), "breath_loop");
    assert_eq!(clip.name, "Breathing");
    assert_eq!(clip.duration_s, 2.0);
    assert!(clip.looping);
    assert!(clip.mask.is_none());
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.draw_order_tracks.is_empty());
    assert!(clip.events.is_empty());
    assert_eq!(clip.transform_tracks.len(), 1);
    let track = &clip.transform_tracks[0];
    assert_eq!(track.node.as_str(), "torso");
    assert!(track.scale.is_empty());

    let expected_interpolation = request.easing.interpolation();
    assert_eq!(track.translation.len(), 3);
    assert_eq!(track.translation[0].time_s, 0.0);
    assert_eq!(track.translation[1].time_s, 1.0);
    assert_eq!(track.translation[2].time_s, 2.0);
    assert_eq!(track.translation[0].value, Vec2::new(0.0, 10.0));
    assert_eq!(track.translation[1].value, Vec2::new(0.0, 10.5));
    assert_eq!(track.translation[2].value, Vec2::new(0.0, 10.0));
    for key in &track.translation {
        assert_eq!(key.interpolation, expected_interpolation);
    }

    assert_eq!(track.rotation.len(), 3);
    assert_eq!(track.rotation[0].value, 0.1);
    assert_eq!(track.rotation[1].value, 0.35);
    assert_eq!(track.rotation[2].value, 0.1);
    for key in &track.rotation {
        assert_eq!(key.interpolation, expected_interpolation);
    }

    // Rest transforms are untouched; generated keys are built over the local pose.
    let torso = doc
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "torso")
        .unwrap();
    assert_eq!(torso.rest.rotation_rad, 0.0);
    assert_eq!(torso.local.rotation_rad, 0.1);

    let generated = with_clip(&doc, &clip);
    let at_start = sample_doc(&generated, "breath_loop", 0.0);
    let at_peak = sample_doc(&generated, "breath_loop", 1.0);
    let at_wrap = sample_doc(&generated, "breath_loop", 2.0);
    assert_eq!(
        node_local(&at_start, "torso"),
        node_local(&at_wrap, "torso")
    );
    assert_eq!(
        node_local(&at_start, "torso"),
        Transform2d {
            translation: Vec2::new(0.0, 10.0),
            rotation_rad: 0.1,
            scale: Vec2::ONE,
            shear: Vec2::ZERO,
        }
    );
    assert_eq!(
        node_local(&at_peak, "torso"),
        Transform2d {
            translation: Vec2::new(0.0, 10.5),
            rotation_rad: 0.35,
            scale: Vec2::ONE,
            shear: Vec2::ZERO,
        }
    );

    // Authored end before wrap matches start exactly.
    let mut non_looping = generated.clone();
    non_looping
        .clips
        .iter_mut()
        .find(|candidate| candidate.id.as_str() == "breath_loop")
        .unwrap()
        .looping = false;
    assert_eq!(
        node_local(&sample_doc(&non_looping, "breath_loop", 2.0), "torso"),
        node_local(&at_start, "torso")
    );

    // Zero channels are omitted rather than emitted as redundant tracks.
    let rotation_only = generate_breathing_clip(
        &doc,
        &BreathingRequest {
            torso_translation_units: Vec2::ZERO,
            ..request.clone()
        },
    )
    .unwrap();
    assert!(rotation_only.transform_tracks[0].translation.is_empty());
    assert_eq!(rotation_only.transform_tracks[0].rotation.len(), 3);
    let empty = generate_breathing_clip(
        &doc,
        &BreathingRequest {
            torso_translation_units: Vec2::ZERO,
            torso_rotation_rad: 0.0,
            ..request
        },
    )
    .unwrap();
    assert!(empty.transform_tracks.is_empty());
    assert!(empty.looping);
}

#[test]
fn walk_samples_opposing_limbs_and_torso_bob() {
    let doc = make_doc();
    let before = doc.clone();
    let request = opposing_walk_request();
    let clip = generate_walk_cycle_clip(&doc, &request).expect("walk clip generates");
    assert_eq!(doc, before, "input document must stay unchanged");

    assert!(clip.looping);
    assert_eq!(clip.duration_s, 1.2);
    assert_eq!(clip.transform_tracks.len(), 5);
    let track_nodes: Vec<&str> = clip
        .transform_tracks
        .iter()
        .map(|track| track.node.as_str())
        .collect();
    assert_eq!(
        track_nodes,
        vec!["left_leg", "right_leg", "left_arm", "right_arm", "torso"]
    );
    let expected_interpolation = request.easing.interpolation();
    for track in &clip.transform_tracks {
        for key in &track.translation {
            assert_eq!(key.interpolation, expected_interpolation);
        }
        for key in &track.rotation {
            assert_eq!(key.interpolation, expected_interpolation);
        }
    }
    for limb in &clip.transform_tracks[..4] {
        assert!(limb.translation.is_empty());
        assert!(limb.rotation.len() >= 3);
        assert_eq!(limb.rotation.first().unwrap().time_s, 0.0);
        assert_eq!(limb.rotation.last().unwrap().time_s, 1.2);
        assert_eq!(
            limb.rotation.first().unwrap().value,
            limb.rotation.last().unwrap().value
        );
    }
    let torso = clip
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "torso")
        .unwrap();
    assert!(torso.rotation.is_empty());
    assert_eq!(torso.translation.first().unwrap().time_s, 0.0);
    assert_eq!(torso.translation.last().unwrap().time_s, 1.2);
    assert_eq!(
        torso.translation.first().unwrap().value,
        torso.translation.last().unwrap().value
    );

    let generated = with_clip(&doc, &clip);

    // Time 0: left leg forward (+), right leg back (-), arms opposing same-side legs.
    assert_close(
        node_rotation(&generated, "walk_loop", "left_leg", 0.0),
        0.75,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "right_leg", 0.0),
        -0.65,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "left_arm", 0.0),
        -0.2,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "right_arm", 0.0),
        0.1,
        1e-12,
    );
    assert_eq!(
        node_translation(&generated, "walk_loop", "torso", 0.0),
        Vec2::new(0.0, 10.2)
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "torso", 0.0),
        0.1,
        1e-12,
    );

    // Half cycle: all limb signs reverse and the bob reaches its trough.
    assert_close(
        node_rotation(&generated, "walk_loop", "left_leg", 0.6),
        -0.25,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "right_leg", 0.6),
        0.35,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "left_arm", 0.6),
        0.4,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "right_arm", 0.6),
        -0.5,
        1e-12,
    );
    assert_close(
        node_translation(&generated, "walk_loop", "torso", 0.6).y,
        9.8,
        1e-12,
    );

    // Quarter cycle: eased crossings pass through the local baselines.
    assert_close(
        node_rotation(&generated, "walk_loop", "left_leg", 0.3),
        0.25,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "right_leg", 0.3),
        -0.15,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "left_arm", 0.3),
        0.1,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_loop", "right_arm", 0.3),
        -0.2,
        1e-12,
    );
    assert_close(
        node_translation(&generated, "walk_loop", "torso", 0.3).y,
        10.0,
        1e-12,
    );
}

#[test]
fn phases_and_overlap_move_limbs_independently() {
    let doc = make_doc();
    let request = WalkCycleRequest {
        clip: "walk_overlap".into(),
        name: "Overlap".into(),
        bindings: walk_bindings(),
        duration_s: 1.0,
        leg_swing_rad: 0.4,
        arm_swing_rad: 0.2,
        torso_bob_units: Vec2::new(0.0, 0.1),
        phases: WalkCyclePhases {
            leg_phase_offset_cycles: 0.25,
            arm_phase_offset_cycles: 0.25,
            torso_phase_offset_cycles: 0.25,
        },
        easing: CubicEasing::SMOOTH,
        stride_units: None,
        speed_units_per_s: None,
        support_fraction: None,
        lift_units: None,
        weight_shift_units: None,
        arm_counter_swing: None,
    };
    let clip = generate_walk_cycle_clip(&doc, &request).unwrap();
    let generated = with_clip(&doc, &clip);

    // Left leg is at its peak at 0; right leg peaks a quarter cycle later.
    assert_close(
        node_rotation(&generated, "walk_overlap", "left_leg", 0.0),
        0.25 + 0.4,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_overlap", "right_leg", 0.0),
        -0.15,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_overlap", "right_leg", 0.25),
        -0.15 + 0.4,
        1e-12,
    );

    // Arms are offset a quarter cycle from their same-side leg.
    assert_close(
        node_rotation(&generated, "walk_overlap", "left_arm", 0.0),
        0.1,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_overlap", "left_arm", 0.25),
        0.1 + 0.2,
        1e-12,
    );
    let right_arm_phase = 0.25 + 0.25;
    assert_close(
        node_rotation(&generated, "walk_overlap", "right_arm", 0.0),
        -0.2 - 0.2,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_overlap", "right_arm", 0.25),
        -0.2,
        1e-12,
    );
    assert_close(
        node_rotation(&generated, "walk_overlap", "right_arm", 0.5),
        -0.2 + 0.2,
        1e-12,
    );
    assert!(right_arm_phase > 0.0);

    // Torso bob peaks a quarter cycle after the left leg.
    assert_close(
        node_translation(&generated, "walk_overlap", "torso", 0.0).y,
        10.0,
        1e-12,
    );
    assert_close(
        node_translation(&generated, "walk_overlap", "torso", 0.25).y,
        10.1,
        1e-12,
    );

    // Negative phase offsets wrap modulo one.
    let wrapped = WalkCycleRequest {
        phases: WalkCyclePhases {
            leg_phase_offset_cycles: 0.25 - 1.0,
            arm_phase_offset_cycles: 0.25 - 1.0,
            torso_phase_offset_cycles: 0.25 - 1.0,
        },
        ..request
    };
    assert_eq!(generate_walk_cycle_clip(&doc, &wrapped).unwrap(), clip);
}

#[test]
fn arbitrary_phase_loops_have_exact_seam_and_smooth_boundaries() {
    let doc = make_doc();
    let request = WalkCycleRequest {
        clip: "walk_offgrid".into(),
        name: "Off Grid".into(),
        bindings: walk_bindings(),
        duration_s: 1.6,
        leg_swing_rad: 0.45,
        arm_swing_rad: 0.25,
        torso_bob_units: Vec2::new(0.05, 0.2),
        phases: WalkCyclePhases {
            leg_phase_offset_cycles: 0.125,
            arm_phase_offset_cycles: 0.333,
            torso_phase_offset_cycles: 0.618,
        },
        easing: CubicEasing::SMOOTH,
        stride_units: None,
        speed_units_per_s: None,
        support_fraction: None,
        lift_units: None,
        weight_shift_units: None,
        arm_counter_swing: None,
    };
    let clip = generate_walk_cycle_clip(&doc, &request).unwrap();
    for track in &clip.transform_tracks {
        for keys in [
            track
                .rotation
                .iter()
                .map(|key| key.time_s)
                .collect::<Vec<_>>(),
            track
                .translation
                .iter()
                .map(|key| key.time_s)
                .collect::<Vec<_>>(),
        ] {
            if keys.is_empty() {
                continue;
            }
            assert_eq!(keys[0], 0.0);
            assert_eq!(*keys.last().unwrap(), 1.6);
            for pair in keys.windows(2) {
                assert!(pair[1] > pair[0], "key times must be strictly increasing");
            }
        }
        assert_eq!(
            track.rotation.first().map(|key| key.value),
            track.rotation.last().map(|key| key.value)
        );
        assert_eq!(
            track.translation.first().map(|key| key.value),
            track.translation.last().map(|key| key.value)
        );
    }

    let generated = with_clip(&doc, &clip);
    let mut non_looping = generated.clone();
    non_looping.clips[0].looping = false;
    let at_start = sample_doc(&non_looping, "walk_offgrid", 0.0);
    let at_end = sample_doc(&non_looping, "walk_offgrid", 1.6);
    assert_eq!(at_start.nodes, at_end.nodes);
    assert_eq!(
        sample_doc(&generated, "walk_offgrid", 0.0).nodes,
        sample_doc(&generated, "walk_offgrid", 1.6).nodes
    );

    // Near-seam samples converge smoothly under the zero-slope SMOOTH easing.
    let epsilon = 1e-4;
    let near_start = sample_doc(&non_looping, "walk_offgrid", epsilon);
    let near_end = sample_doc(&non_looping, "walk_offgrid", 1.6 - epsilon);
    for (start_node, end_node) in near_start.nodes.iter().zip(&near_end.nodes) {
        assert!((start_node.local.rotation_rad - end_node.local.rotation_rad).abs() < 1e-6);
        assert!((start_node.local.translation.x - end_node.local.translation.x).abs() < 1e-6);
        assert!((start_node.local.translation.y - end_node.local.translation.y).abs() < 1e-6);
    }
}

#[test]
fn proportions_amplitudes_duration_and_optional_torso_are_tunable() {
    let doc = make_doc();
    let request = opposing_walk_request();
    let base_clip = generate_walk_cycle_clip(&doc, &request).unwrap();

    // Different rig local baselines offset authored keys without changing deltas.
    let mut tall = make_doc();
    for skeleton_node in &mut tall.skeleton.nodes {
        match skeleton_node.id.as_str() {
            "torso" => {
                skeleton_node.local.translation.y = 30.0;
                skeleton_node.local.rotation_rad = 0.4;
            }
            "left_leg" => skeleton_node.local.rotation_rad = 0.55,
            "right_arm" => skeleton_node.local.translation.x = 5.0,
            _ => {}
        }
    }
    tall.validate().unwrap();
    let tall_clip = generate_walk_cycle_clip(&tall, &request).unwrap();
    assert_eq!(
        tall_clip
            .transform_tracks
            .iter()
            .map(|track| track.node.clone())
            .collect::<Vec<_>>(),
        base_clip
            .transform_tracks
            .iter()
            .map(|track| track.node.clone())
            .collect::<Vec<_>>()
    );
    for (base_track, tall_track) in base_clip
        .transform_tracks
        .iter()
        .zip(&tall_clip.transform_tracks)
    {
        assert_eq!(base_track.rotation.len(), tall_track.rotation.len());
        for (base_key, tall_key) in base_track.rotation.iter().zip(&tall_track.rotation) {
            assert_eq!(base_key.time_s, tall_key.time_s);
            let base_delta = base_key.value
                - doc
                    .skeleton
                    .nodes
                    .iter()
                    .find(|node| node.id == base_track.node)
                    .unwrap()
                    .local
                    .rotation_rad;
            let tall_delta = tall_key.value
                - tall
                    .skeleton
                    .nodes
                    .iter()
                    .find(|node| node.id == tall_track.node)
                    .unwrap()
                    .local
                    .rotation_rad;
            assert_close(tall_delta, base_delta, 1e-12);
        }
        assert_eq!(base_track.translation.len(), tall_track.translation.len());
        for (base_key, tall_key) in base_track.translation.iter().zip(&tall_track.translation) {
            assert_eq!(base_key.time_s, tall_key.time_s);
            let base_node = doc
                .skeleton
                .nodes
                .iter()
                .find(|node| node.id == base_track.node)
                .unwrap();
            let tall_node = tall
                .skeleton
                .nodes
                .iter()
                .find(|node| node.id == tall_track.node)
                .unwrap();
            assert_close(
                tall_key.value.x - tall_node.local.translation.x,
                base_key.value.x - base_node.local.translation.x,
                1e-12,
            );
            assert_close(
                tall_key.value.y - tall_node.local.translation.y,
                base_key.value.y - base_node.local.translation.y,
                1e-12,
            );
        }
    }

    // Duration scales key times; amplitude scales rotation deltas.
    let scaled = WalkCycleRequest {
        duration_s: 2.4,
        leg_swing_rad: 0.25,
        arm_swing_rad: 0.6,
        torso_bob_units: Vec2::new(0.0, 0.4),
        ..opposing_walk_request()
    };
    let scaled_clip = generate_walk_cycle_clip(&doc, &scaled).unwrap();
    let scaled_generated = with_clip(&doc, &scaled_clip);
    assert_close(
        node_rotation(&scaled_generated, "walk_loop", "left_leg", 0.0),
        0.25 + 0.25,
        1e-12,
    );
    assert_close(
        node_rotation(&scaled_generated, "walk_loop", "right_leg", 0.0),
        -0.15 - 0.25,
        1e-12,
    );
    assert_close(
        node_rotation(&scaled_generated, "walk_loop", "left_arm", 0.0),
        0.1 - 0.6,
        1e-12,
    );
    assert_close(
        node_rotation(&scaled_generated, "walk_loop", "left_leg", 0.6),
        0.25,
        1e-12,
    );
    assert_close(
        node_rotation(&scaled_generated, "walk_loop", "left_leg", 1.2),
        0.0,
        1e-12,
    );
    assert_eq!(
        node_translation(&scaled_generated, "walk_loop", "torso", 0.0),
        Vec2::new(0.0, 10.4)
    );
    assert_eq!(
        scaled_clip
            .transform_tracks
            .iter()
            .map(|track| track.node.as_str())
            .collect::<Vec<_>>(),
        vec!["left_leg", "right_leg", "left_arm", "right_arm", "torso"]
    );

    // Omitting the torso binding removes the torso track; zero bob is also omitted.
    let no_torso = WalkCycleRequest {
        clip: "walk_no_torso".into(),
        bindings: WalkCycleBindings {
            torso: None,
            ..walk_bindings()
        },
        torso_bob_units: Vec2::ZERO,
        ..opposing_walk_request()
    };
    let no_torso_clip = generate_walk_cycle_clip(&doc, &no_torso).unwrap();
    assert_eq!(no_torso_clip.transform_tracks.len(), 4);
    assert!(
        no_torso_clip
            .transform_tracks
            .iter()
            .all(|track| track.node.as_str() != "torso")
    );

    let zero_bob = WalkCycleRequest {
        clip: "walk_zero_bob".into(),
        torso_bob_units: Vec2::ZERO,
        ..opposing_walk_request()
    };
    let zero_bob_clip = generate_walk_cycle_clip(&doc, &zero_bob).unwrap();
    assert_eq!(zero_bob_clip.transform_tracks.len(), 4);

    // Zero limb swing omits rotation tracks for those limbs.
    let legs_only = WalkCycleRequest {
        clip: "legs_only".into(),
        arm_swing_rad: 0.0,
        ..no_torso
    };
    let legs_only_clip = generate_walk_cycle_clip(&doc, &legs_only).unwrap();
    assert_eq!(
        legs_only_clip
            .transform_tracks
            .iter()
            .map(|track| track.node.as_str())
            .collect::<Vec<_>>(),
        vec!["left_leg", "right_leg"]
    );
}

#[test]
fn invalid_bindings_ids_ranges_easing_and_documents_are_rejected() {
    let doc = make_doc();
    let base_breath = BreathingRequest {
        clip: "breath".into(),
        name: String::new(),
        torso: "torso".into(),
        duration_s: 2.0,
        torso_translation_units: Vec2::new(0.0, 0.5),
        torso_rotation_rad: 0.25,
        easing: CubicEasing::SMOOTH,
    };
    let base_walk = opposing_walk_request();

    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                torso: "missing".into(),
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::UnknownBindingNode {
            role: BindingRole::Torso,
            node: "missing".into(),
        }
    );
    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                bindings: WalkCycleBindings {
                    left_leg: "missing".into(),
                    ..walk_bindings()
                },
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::UnknownBindingNode {
            role: BindingRole::LeftLeg,
            node: "missing".into(),
        }
    );
    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                bindings: WalkCycleBindings {
                    right_leg: "left_leg".into(),
                    ..walk_bindings()
                },
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::DuplicateBinding {
            first: BindingRole::LeftLeg,
            second: BindingRole::RightLeg,
            node: "left_leg".into(),
        }
    );
    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                bindings: WalkCycleBindings {
                    left_arm: "torso".into(),
                    ..walk_bindings()
                },
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::DuplicateBinding {
            first: BindingRole::LeftArm,
            second: BindingRole::Torso,
            node: "torso".into(),
        }
    );

    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                clip: "1bad".into(),
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidClipId {
            clip: "1bad".into()
        }
    );
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                clip: "has space".into(),
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidClipId {
            clip: "has space".into()
        }
    );

    let existing = generate_breathing_clip(&doc, &base_breath).unwrap();
    let doc_with_clip = with_clip(&doc, &existing);
    assert_eq!(
        generate_breathing_clip(
            &doc_with_clip,
            &BreathingRequest {
                clip: "breath".into(),
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::DuplicateClip {
            clip: "breath".into()
        }
    );

    for duration in [0.0, -1.0, MIN_DURATION_S - 0.001, 3600.5] {
        assert_eq!(
            generate_breathing_clip(
                &doc,
                &BreathingRequest {
                    duration_s: duration,
                    ..base_breath.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::InvalidDuration {
                duration_s: duration
            }
        );
    }
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                duration_s: f64::NAN,
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "duration_s".into()
        }
    );
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                torso_translation_units: Vec2::new(0.0, f64::INFINITY),
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "torso_translation_units.y".into()
        }
    );
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                torso_translation_units: Vec2::new(MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0, 0.0),
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "torso_translation_units.x".into(),
            value: MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0,
            min: -MAX_TRANSLATION_AMPLITUDE_UNITS,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        }
    );
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                torso_rotation_rad: MAX_ROTATION_AMPLITUDE_RAD + 0.01,
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "torso_rotation_rad".into(),
            value: MAX_ROTATION_AMPLITUDE_RAD + 0.01,
            min: -MAX_ROTATION_AMPLITUDE_RAD,
            max: MAX_ROTATION_AMPLITUDE_RAD,
        }
    );
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                easing: CubicEasing {
                    control1: Vec2::new(1.1, 0.0),
                    control2: Vec2::new(0.63, 1.0),
                },
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidEasing {
            parameter: "easing.control1.x".into()
        }
    );
    assert_eq!(
        generate_breathing_clip(
            &doc,
            &BreathingRequest {
                easing: CubicEasing {
                    control1: Vec2::new(0.37, f64::NAN),
                    control2: Vec2::new(0.63, 1.0),
                },
                ..base_breath.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidEasing {
            parameter: "easing.control1.y".into()
        }
    );

    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                leg_swing_rad: f64::NAN,
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "leg_swing_rad".into()
        }
    );
    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                arm_swing_rad: -MAX_ROTATION_AMPLITUDE_RAD - 0.01,
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "arm_swing_rad".into(),
            value: -MAX_ROTATION_AMPLITUDE_RAD - 0.01,
            min: -MAX_ROTATION_AMPLITUDE_RAD,
            max: MAX_ROTATION_AMPLITUDE_RAD,
        }
    );
    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                torso_bob_units: Vec2::new(0.0, MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0),
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "torso_bob_units.y".into(),
            value: MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0,
            min: -MAX_TRANSLATION_AMPLITUDE_UNITS,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        }
    );
    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                phases: WalkCyclePhases {
                    arm_phase_offset_cycles: f64::NEG_INFINITY,
                    ..base_walk.phases.clone()
                },
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "phases.arm_phase_offset_cycles".into()
        }
    );
    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                bindings: WalkCycleBindings {
                    torso: None,
                    ..walk_bindings()
                },
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::TorsoBobWithoutBinding
    );
    assert_eq!(
        generate_walk_cycle_clip(
            &doc,
            &WalkCycleRequest {
                easing: CubicEasing {
                    control1: Vec2::new(0.37, 0.0),
                    control2: Vec2::new(f64::NAN, 1.0),
                },
                ..base_walk.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidEasing {
            parameter: "easing.control2.x".into()
        }
    );

    let mut invalid_doc = make_doc();
    invalid_doc.units.pixels_per_unit = -1.0;
    assert!(matches!(
        generate_breathing_clip(&invalid_doc, &base_breath).unwrap_err(),
        ProceduralError::InvalidDocument { .. }
    ));

    // Structured errors stay JSON round-trippable when finite.
    let error = generate_walk_cycle_clip(
        &doc,
        &WalkCycleRequest {
            bindings: WalkCycleBindings {
                right_leg: "left_leg".into(),
                ..walk_bindings()
            },
            ..base_walk
        },
    )
    .unwrap_err();
    let json = serde_json::to_string(&error).unwrap();
    assert_eq!(
        serde_json::from_str::<ProceduralError>(&json).unwrap(),
        error
    );
}

#[test]
fn generated_clips_are_editable_serializable_and_leave_unbound_nodes_alone() {
    let mut doc = make_doc();
    // A decoy whose display name looks like a role must never be inferred.
    let mut decoy = node(
        "decoy",
        Some("root"),
        transform(4.0, 0.0, 0.0),
        transform(4.0, 0.0, 0.0),
    );
    decoy.name = "Left Leg".into();
    doc.skeleton.nodes.push(decoy);
    doc.validate().unwrap();
    let before = doc.clone();

    let request = opposing_walk_request();
    let clip = generate_walk_cycle_clip(&doc, &request).unwrap();
    assert_eq!(doc, before, "generation must not mutate the input");
    assert!(
        clip.transform_tracks
            .iter()
            .all(|track| track.node.as_str() != "decoy")
    );
    assert_eq!(clip.attachment_tracks.len(), 0);
    assert_eq!(clip.draw_order_tracks.len(), 0);
    assert_eq!(clip.events.len(), 0);

    let request_json = serde_json::to_string(&request).unwrap();
    assert_eq!(
        serde_json::from_str::<WalkCycleRequest>(&request_json).unwrap(),
        request
    );
    let breath_request = BreathingRequest {
        clip: "breath".into(),
        name: String::new(),
        torso: "torso".into(),
        duration_s: 1.0,
        torso_translation_units: Vec2::new(0.0, 0.25),
        torso_rotation_rad: 0.05,
        easing: CubicEasing::SMOOTH,
    };
    let breath_json = serde_json::to_string(&breath_request).unwrap();
    assert_eq!(
        serde_json::from_str::<BreathingRequest>(&breath_json).unwrap(),
        breath_request
    );
    let clip_json = serde_json::to_string(&clip).unwrap();
    let decoded: Clip = serde_json::from_str(&clip_json).unwrap();
    assert_eq!(decoded.id, clip.id);
    assert_eq!(decoded.name, clip.name);
    assert_eq!(decoded.duration_s, clip.duration_s);
    assert_eq!(decoded.looping, clip.looping);
    assert_eq!(decoded.mask, clip.mask);
    assert_eq!(decoded.transform_tracks.len(), clip.transform_tracks.len());
    for (decoded_track, track) in decoded.transform_tracks.iter().zip(&clip.transform_tracks) {
        assert_eq!(decoded_track.node, track.node);
        assert_eq!(decoded_track.rotation.len(), track.rotation.len());
        for (left, right) in decoded_track.rotation.iter().zip(&track.rotation) {
            assert_eq!(left.time_s, right.time_s);
            assert_eq!(left.interpolation, right.interpolation);
            assert_close(left.value, right.value, 1e-12);
        }
        assert_eq!(decoded_track.translation.len(), track.translation.len());
        for (left, right) in decoded_track.translation.iter().zip(&track.translation) {
            assert_eq!(left.time_s, right.time_s);
            assert_eq!(left.interpolation, right.interpolation);
            assert_close(left.value.x, right.value.x, 1e-12);
            assert_close(left.value.y, right.value.y, 1e-12);
        }
    }
    assert!(decoded.attachment_tracks.is_empty());
    assert!(decoded.draw_order_tracks.is_empty());
    assert!(decoded.events.is_empty());

    let mut generated = with_clip(&doc, &clip);
    let sample_before = sample_doc(&generated, "walk_loop", 0.3);

    // The returned clip is an ordinary editable schema value.
    let mut edited = clip.clone();
    edited.name = "Edited Walk".into();
    edited.duration_s = 1.5;
    for track in &mut edited.transform_tracks {
        for key in &mut track.rotation {
            key.time_s *= 1.25;
        }
        for key in &mut track.translation {
            key.time_s *= 1.25;
        }
    }
    generated
        .clips
        .retain(|candidate| candidate.id.as_str() != "walk_loop");
    generated.clips.push(edited);
    generated.validate().expect("edited clip remains valid");
    assert_eq!(
        generated.constraints.len(),
        0,
        "no foot locking or IK added"
    );
    assert_eq!(generated.slots, before.slots);
    assert_eq!(generated.skins, before.skins);
    assert_eq!(generated.layers, before.layers);
    assert_eq!(generated.masks, before.masks);
    assert_eq!(generated.poses, before.poses);
    assert_eq!(generated.skeleton, before.skeleton);
    assert_eq!(sample_before.time_s, 0.3);
}

fn anticipation_request() -> AnticipationRequest {
    AnticipationRequest {
        clip: "anticipation".into(),
        name: "Anticipation".into(),
        node: "left_arm".into(),
        duration_s: 0.8,
        translation_units: Vec2::new(-1.5, 0.75),
        rotation_rad: -0.3,
        easing: CubicEasing::SMOOTH,
    }
}

#[test]
fn anticipation_ramps_to_prepared_pose_and_preserves_unaffected_motion() {
    let doc = make_doc();
    let before = doc.clone();
    let request = anticipation_request();
    let clip = generate_anticipation_clip(&doc, &request).expect("anticipation clip generates");
    assert_eq!(doc, before, "input document must stay unchanged");

    assert_eq!(clip.id.as_str(), "anticipation");
    assert_eq!(clip.name, "Anticipation");
    assert_eq!(clip.duration_s, 0.8);
    assert!(!clip.looping, "preparation is a one-shot clip");
    assert!(clip.mask.is_none());
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.draw_order_tracks.is_empty());
    assert!(clip.events.is_empty());
    assert_eq!(clip.transform_tracks.len(), 1);
    let track = &clip.transform_tracks[0];
    assert_eq!(track.node.as_str(), "left_arm");
    assert!(track.scale.is_empty());

    let expected_interpolation = request.easing.interpolation();
    assert_eq!(track.translation.len(), 2);
    assert_eq!(track.translation[0].time_s, 0.0);
    assert_eq!(track.translation[1].time_s, 0.8);
    assert_eq!(track.translation[0].value, Vec2::new(-3.0, 4.0));
    assert_eq!(track.translation[1].value, Vec2::new(-4.5, 4.75));
    for key in &track.translation {
        assert_eq!(key.interpolation, expected_interpolation);
    }
    assert_eq!(track.rotation.len(), 2);
    assert_eq!(track.rotation[0].time_s, 0.0);
    assert_eq!(track.rotation[1].time_s, 0.8);
    assert_close(track.rotation[0].value, 0.1, 1e-12);
    assert_close(track.rotation[1].value, -0.2, 1e-12);
    for key in &track.rotation {
        assert_eq!(key.interpolation, expected_interpolation);
    }

    let arm = doc
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "left_arm")
        .unwrap();
    assert_close(arm.rest.rotation_rad, 0.0, 1e-12);
    assert_close(arm.local.rotation_rad, 0.1, 1e-12);

    let generated = with_clip(&doc, &clip);
    let at_start = sample_doc(&generated, "anticipation", 0.0);
    let at_middle = sample_doc(&generated, "anticipation", 0.4);
    let at_end = sample_doc(&generated, "anticipation", 0.8);
    assert_eq!(
        node_local(&at_start, "left_arm"),
        Transform2d {
            translation: Vec2::new(-3.0, 4.0),
            rotation_rad: 0.1,
            scale: Vec2::ONE,
            shear: Vec2::ZERO,
        }
    );
    let end = node_local(&at_end, "left_arm");
    assert_eq!(end.translation, Vec2::new(-4.5, 4.75));
    assert_close(end.rotation_rad, -0.2, 1e-12);
    assert_eq!(end.scale, Vec2::ONE);
    let middle = node_local(&at_middle, "left_arm");
    assert_close(middle.translation.x, -3.75, 1e-6);
    assert_close(middle.translation.y, 4.375, 1e-6);
    assert_close(middle.rotation_rad, -0.05, 1e-6);
    assert_eq!(middle.scale, Vec2::ONE);
    assert_eq!(at_start.time_s, 0.0);
    assert_eq!(at_middle.time_s, 0.4);

    for node_id in ["root", "torso", "left_leg", "right_leg", "right_arm"] {
        let baseline = doc
            .skeleton
            .nodes
            .iter()
            .find(|node| node.id.as_str() == node_id)
            .unwrap()
            .local;
        for time_s in [0.0, 0.4, 0.8] {
            let sample = sample_doc(&generated, "anticipation", time_s);
            assert_eq!(node_local(&sample, node_id), baseline);
        }
    }
}

#[test]
fn anticipation_controls_duration_amplitude_and_direction_independently() {
    let doc = make_doc();
    let base = anticipation_request();

    let short = generate_anticipation_clip(
        &doc,
        &AnticipationRequest {
            duration_s: 0.3,
            ..base.clone()
        },
    )
    .unwrap();
    let long = generate_anticipation_clip(
        &doc,
        &AnticipationRequest {
            duration_s: 1.7,
            ..base.clone()
        },
    )
    .unwrap();
    assert_eq!(short.transform_tracks[0].translation[0].time_s, 0.0);
    assert_eq!(short.transform_tracks[0].translation[1].time_s, 0.3);
    assert_eq!(long.transform_tracks[0].translation[0].time_s, 0.0);
    assert_eq!(long.transform_tracks[0].translation[1].time_s, 1.7);
    assert_eq!(
        short.transform_tracks[0].translation[1].value,
        long.transform_tracks[0].translation[1].value,
        "duration must not change the prepared pose"
    );
    assert_eq!(
        short.transform_tracks[0].rotation[1].value,
        long.transform_tracks[0].rotation[1].value
    );
    assert_eq!(short.duration_s, 0.3);
    assert_eq!(long.duration_s, 1.7);
    let short_mid = node_local(
        &sample_doc(&with_clip(&doc, &short), "anticipation", 0.15),
        "left_arm",
    );
    let long_mid = node_local(
        &sample_doc(&with_clip(&doc, &long), "anticipation", 0.85),
        "left_arm",
    );
    assert_eq!(short_mid.translation, long_mid.translation);
    assert_eq!(short_mid.rotation_rad, long_mid.rotation_rad);

    let small = generate_anticipation_clip(
        &doc,
        &AnticipationRequest {
            translation_units: Vec2::new(-0.5, 0.25),
            rotation_rad: -0.1,
            ..base.clone()
        },
    )
    .unwrap();
    assert_eq!(small.transform_tracks[0].translation[0].time_s, 0.0);
    assert_eq!(
        small.transform_tracks[0].translation[1].time_s, 0.8,
        "amplitude must not change key timing"
    );
    assert_eq!(small.transform_tracks[0].rotation[0].time_s, 0.0);
    assert_eq!(small.transform_tracks[0].rotation[1].time_s, 0.8);
    assert_eq!(small.duration_s, 0.8);
    assert_eq!(
        small.transform_tracks[0].translation[1].value,
        Vec2::new(-3.5, 4.25)
    );
    assert_close(small.transform_tracks[0].rotation[1].value, 0.0, 1e-12);

    let negative = generate_anticipation_clip(
        &doc,
        &AnticipationRequest {
            translation_units: Vec2::new(1.5, -0.75),
            rotation_rad: 0.3,
            ..base
        },
    )
    .unwrap();
    assert_eq!(
        negative.transform_tracks[0].translation[1].value,
        Vec2::new(-1.5, 3.25),
        "direction follows the translation vector sign"
    );
    assert_close(negative.transform_tracks[0].rotation[1].value, 0.4, 1e-12);
}

#[test]
fn anticipation_zero_amplitude_omits_tracks_and_channels() {
    let doc = make_doc();
    let request = anticipation_request();

    let translation_only = generate_anticipation_clip(
        &doc,
        &AnticipationRequest {
            rotation_rad: 0.0,
            ..request.clone()
        },
    )
    .unwrap();
    assert_eq!(translation_only.transform_tracks.len(), 1);
    assert_eq!(translation_only.transform_tracks[0].translation.len(), 2);
    assert!(translation_only.transform_tracks[0].rotation.is_empty());

    let rotation_only = generate_anticipation_clip(
        &doc,
        &AnticipationRequest {
            translation_units: Vec2::ZERO,
            ..request.clone()
        },
    )
    .unwrap();
    assert_eq!(rotation_only.transform_tracks.len(), 1);
    assert!(rotation_only.transform_tracks[0].translation.is_empty());
    assert_eq!(rotation_only.transform_tracks[0].rotation.len(), 2);
    let rotation_sample = node_local(
        &sample_doc(&with_clip(&doc, &rotation_only), "anticipation", 0.8),
        "left_arm",
    );
    assert_eq!(rotation_sample.translation, Vec2::new(-3.0, 4.0));
    assert_close(rotation_sample.rotation_rad, -0.2, 1e-12);

    let empty = generate_anticipation_clip(
        &doc,
        &AnticipationRequest {
            translation_units: Vec2::ZERO,
            rotation_rad: 0.0,
            ..request
        },
    )
    .unwrap();
    assert!(!empty.looping);
    assert_eq!(empty.duration_s, 0.8);
    assert!(empty.transform_tracks.is_empty());
    let generated = with_clip(&doc, &empty);
    for time_s in [0.0, 0.4, 0.8] {
        let sample = sample_doc(&generated, "anticipation", time_s);
        let arm = doc
            .skeleton
            .nodes
            .iter()
            .find(|node| node.id.as_str() == "left_arm")
            .unwrap();
        assert_eq!(node_local(&sample, "left_arm"), arm.local);
    }
}

#[test]
fn anticipation_rejects_invalid_inputs_without_mutating_document() {
    let doc = make_doc();
    let before = doc.clone();
    let base = anticipation_request();

    assert_eq!(
        generate_anticipation_clip(
            &doc,
            &AnticipationRequest {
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
        generate_anticipation_clip(
            &doc,
            &AnticipationRequest {
                clip: "1bad".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidClipId {
            clip: "1bad".into()
        }
    );
    let existing = generate_anticipation_clip(&doc, &base).unwrap();
    let doc_with_clip = with_clip(&doc, &existing);
    assert_eq!(
        generate_anticipation_clip(&doc_with_clip, &base).unwrap_err(),
        ProceduralError::DuplicateClip {
            clip: "anticipation".into()
        }
    );

    for duration_s in [0.0, -1.0, MIN_DURATION_S - 0.001, 3600.5] {
        assert_eq!(
            generate_anticipation_clip(
                &doc,
                &AnticipationRequest {
                    duration_s,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::InvalidDuration { duration_s }
        );
    }
    assert_eq!(
        generate_anticipation_clip(
            &doc,
            &AnticipationRequest {
                duration_s: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "duration_s".into()
        }
    );
    assert_eq!(
        generate_anticipation_clip(
            &doc,
            &AnticipationRequest {
                translation_units: Vec2::new(f64::INFINITY, 0.0),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "translation_units.x".into()
        }
    );
    assert_eq!(
        generate_anticipation_clip(
            &doc,
            &AnticipationRequest {
                translation_units: Vec2::new(0.0, -(MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0)),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "translation_units.y".into(),
            value: -(MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0),
            min: -MAX_TRANSLATION_AMPLITUDE_UNITS,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        }
    );
    assert_eq!(
        generate_anticipation_clip(
            &doc,
            &AnticipationRequest {
                rotation_rad: MAX_ROTATION_AMPLITUDE_RAD + 0.01,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "rotation_rad".into(),
            value: MAX_ROTATION_AMPLITUDE_RAD + 0.01,
            min: -MAX_ROTATION_AMPLITUDE_RAD,
            max: MAX_ROTATION_AMPLITUDE_RAD,
        }
    );
    assert_eq!(
        generate_anticipation_clip(
            &doc,
            &AnticipationRequest {
                rotation_rad: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "rotation_rad".into()
        }
    );
    assert_eq!(
        generate_anticipation_clip(
            &doc,
            &AnticipationRequest {
                easing: CubicEasing {
                    control1: Vec2::new(1.1, 0.0),
                    control2: Vec2::new(0.63, 1.0),
                },
                ..base
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidEasing {
            parameter: "easing.control1.x".into()
        }
    );
    assert_eq!(doc, before, "rejected requests must not mutate document");
}

fn follow_through_request() -> FollowThroughRequest {
    FollowThroughRequest {
        clip: "follow_through".into(),
        name: "Follow Through".into(),
        node: "left_arm".into(),
        duration_s: 2.0,
        lead_stop_s: 0.5,
        translation_units: Vec2::new(-1.5, 0.75),
        rotation_rad: -0.3,
        oscillations: 2,
        damping: 0.5,
        easing: CubicEasing::SMOOTH,
    }
}

#[test]
fn follow_through_starts_after_lead_stop_and_preserves_anticipation_and_unrelated_nodes() {
    let doc = make_doc();
    let anticipation = generate_anticipation_clip(&doc, &anticipation_request()).unwrap();
    let anticipation_only = with_clip(&doc, &anticipation);
    let doc_with_anticipation = anticipation_only.clone();
    let before = doc_with_anticipation.clone();
    let request = follow_through_request();
    let clip = generate_follow_through_clip(&doc_with_anticipation, &request)
        .expect("follow-through clip generates");
    assert_eq!(
        doc_with_anticipation, before,
        "input document must stay unchanged"
    );
    assert_eq!(
        doc_with_anticipation.clips[0], anticipation,
        "existing anticipation clip must be preserved"
    );
    assert_eq!(
        clip,
        generate_follow_through_clip(&doc_with_anticipation, &request).unwrap(),
        "generation must be deterministic"
    );

    assert_eq!(clip.id.as_str(), "follow_through");
    assert_eq!(clip.name, "Follow Through");
    assert_eq!(clip.duration_s, 2.0);
    assert!(!clip.looping, "follow-through settles and is one-shot");
    assert!(clip.mask.is_none());
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.draw_order_tracks.is_empty());
    assert!(clip.events.is_empty());
    assert_eq!(clip.transform_tracks.len(), 1);
    let track = &clip.transform_tracks[0];
    assert_eq!(track.node.as_str(), "left_arm");
    assert!(track.scale.is_empty());

    let expected_interpolation = request.easing.interpolation();
    let expected_times = [0.0, 0.5, 0.6875, 1.0625, 1.4375, 1.8125, 2.0];
    let expected_translations = [
        Vec2::new(-3.0, 4.0),
        Vec2::new(-3.0, 4.0),
        Vec2::new(-4.5, 4.75),
        Vec2::new(-2.25, 3.625),
        Vec2::new(-3.375, 4.1875),
        Vec2::new(-2.8125, 3.90625),
        Vec2::new(-3.0, 4.0),
    ];
    let expected_rotations = [0.1, 0.1, -0.2, 0.25, 0.025, 0.1375, 0.1];
    assert_eq!(track.translation.len(), expected_times.len());
    assert_eq!(track.rotation.len(), expected_times.len());
    for (index, expected_time) in expected_times.iter().enumerate() {
        let translation_key = &track.translation[index];
        let rotation_key = &track.rotation[index];
        assert_close(translation_key.time_s, *expected_time, 1e-12);
        assert_close(rotation_key.time_s, *expected_time, 1e-12);
        assert_eq!(translation_key.value, expected_translations[index]);
        assert_close(rotation_key.value, expected_rotations[index], 1e-12);
        assert_eq!(translation_key.interpolation, expected_interpolation);
        assert_eq!(rotation_key.interpolation, expected_interpolation);
    }

    let generated = with_clip(&doc_with_anticipation, &clip);
    let arm_base = transform(-3.0, 4.0, 0.1);
    for time_s in [0.0, 0.25, 0.5] {
        let arm = node_local(
            &sample_doc(&generated, "follow_through", time_s),
            "left_arm",
        );
        assert_eq!(
            arm, arm_base,
            "trailing node holds baseline until the leading node stops"
        );
    }
    for (time_s, expected_translation, expected_rotation) in [
        (0.6875, expected_translations[2], expected_rotations[2]),
        (1.0625, expected_translations[3], expected_rotations[3]),
        (1.4375, expected_translations[4], expected_rotations[4]),
        (1.8125, expected_translations[5], expected_rotations[5]),
        (2.0, expected_translations[6], expected_rotations[6]),
    ] {
        let arm = node_local(
            &sample_doc(&generated, "follow_through", time_s),
            "left_arm",
        );
        assert_eq!(arm.translation, expected_translation);
        assert_close(arm.rotation_rad, expected_rotation, 1e-12);
    }
    let first_sample = sample_doc(&generated, "follow_through", 0.6875);
    assert_eq!(
        first_sample,
        sample_doc(&generated, "follow_through", 0.6875),
        "sampling must be deterministic"
    );

    for node_id in ["root", "torso", "left_leg", "right_leg", "right_arm"] {
        let baseline = doc
            .skeleton
            .nodes
            .iter()
            .find(|node| node.id.as_str() == node_id)
            .unwrap()
            .local;
        for time_s in [0.0, 0.25, 0.5, 0.6875, 1.0625, 2.0] {
            let sample = sample_doc(&generated, "follow_through", time_s);
            assert_eq!(node_local(&sample, node_id), baseline);
        }
    }

    let preserved_arm = node_local(&sample_doc(&generated, "anticipation", 0.4), "left_arm");
    let anticipation_arm = node_local(
        &sample_doc(&anticipation_only, "anticipation", 0.4),
        "left_arm",
    );
    assert_eq!(preserved_arm, anticipation_arm);
}

#[test]
fn follow_through_decays_peaks_and_settles_at_baseline() {
    let doc = make_doc();
    let request = FollowThroughRequest {
        duration_s: 4.0,
        lead_stop_s: 0.0,
        translation_units: Vec2::new(1.0, -2.0),
        rotation_rad: 0.4,
        oscillations: 4,
        damping: 0.5,
        ..follow_through_request()
    };
    let clip = generate_follow_through_clip(&doc, &request).unwrap();
    assert_eq!(
        clip,
        generate_follow_through_clip(&doc, &request).unwrap(),
        "generation must be deterministic"
    );
    assert_eq!(clip.transform_tracks.len(), 1);
    let track = &clip.transform_tracks[0];
    let peak_count = 2 * request.oscillations as usize;
    assert_eq!(track.translation.len(), peak_count + 2);
    assert_eq!(track.rotation.len(), peak_count + 2);
    assert_eq!(track.translation[0].time_s, 0.0);
    assert_eq!(track.translation[0].value, Vec2::new(-3.0, 4.0));
    assert_eq!(track.translation[peak_count + 1].time_s, 4.0);
    assert_eq!(
        track.translation[peak_count + 1].value,
        Vec2::new(-3.0, 4.0)
    );
    assert_close(track.rotation[0].value, 0.1, 1e-12);
    assert_close(track.rotation[peak_count + 1].value, 0.1, 1e-12);

    let mut previous_magnitude = f64::INFINITY;
    let mut expected_magnitude = 1.0;
    for peak in 0..peak_count {
        let index = peak + 1;
        let expected_time = (2.0 * peak as f64 + 1.0) * 0.25;
        assert_close(track.translation[index].time_s, expected_time, 1e-12);
        assert_close(track.rotation[index].time_s, expected_time, 1e-12);
        let sign = if peak % 2 == 0 { 1.0 } else { -1.0 };
        let factor = sign * expected_magnitude;
        assert_close(track.translation[index].value.x, -3.0 + factor, 1e-12);
        assert_close(track.translation[index].value.y, 4.0 - 2.0 * factor, 1e-12);
        assert_close(track.rotation[index].value, 0.1 + 0.4 * factor, 1e-12);
        let magnitude = (factor * factor * 5.0).sqrt();
        assert!(
            magnitude < previous_magnitude,
            "each successive peak must decrease"
        );
        previous_magnitude = magnitude;
        expected_magnitude *= request.damping;
    }
    assert!(
        previous_magnitude / 5.0_f64.sqrt() < 0.01,
        "late peaks must be small before settling"
    );

    let generated = with_clip(&doc, &clip);
    let base = transform(-3.0, 4.0, 0.1);
    assert_eq!(
        node_local(&sample_doc(&generated, "follow_through", 0.0), "left_arm"),
        base
    );
    let end = node_local(&sample_doc(&generated, "follow_through", 4.0), "left_arm");
    assert_eq!(end.translation, base.translation);
    assert_close(end.rotation_rad, base.rotation_rad, 1e-12);
    let near_end = node_local(&sample_doc(&generated, "follow_through", 3.999), "left_arm");
    assert!(
        (near_end.translation.x - base.translation.x).abs() < 0.001
            && (near_end.rotation_rad - base.rotation_rad).abs() < 0.001,
        "motion must converge to the baseline before the end"
    );
}

#[test]
fn follow_through_zero_motion_omits_tracks_and_channels() {
    let doc = make_doc();
    let request = follow_through_request();

    let translation_only = generate_follow_through_clip(
        &doc,
        &FollowThroughRequest {
            rotation_rad: 0.0,
            ..request.clone()
        },
    )
    .unwrap();
    assert_eq!(translation_only.transform_tracks.len(), 1);
    assert_eq!(translation_only.transform_tracks[0].translation.len(), 7);
    assert!(translation_only.transform_tracks[0].rotation.is_empty());

    let rotation_only = generate_follow_through_clip(
        &doc,
        &FollowThroughRequest {
            translation_units: Vec2::ZERO,
            ..request.clone()
        },
    )
    .unwrap();
    assert_eq!(rotation_only.transform_tracks.len(), 1);
    assert!(rotation_only.transform_tracks[0].translation.is_empty());
    assert_eq!(rotation_only.transform_tracks[0].rotation.len(), 7);
    let rotation_sample = node_local(
        &sample_doc(&with_clip(&doc, &rotation_only), "follow_through", 0.6875),
        "left_arm",
    );
    assert_eq!(rotation_sample.translation, Vec2::new(-3.0, 4.0));
    assert_close(rotation_sample.rotation_rad, -0.2, 1e-12);

    let empty = generate_follow_through_clip(
        &doc,
        &FollowThroughRequest {
            translation_units: Vec2::ZERO,
            rotation_rad: 0.0,
            ..request
        },
    )
    .unwrap();
    assert!(!empty.looping);
    assert_eq!(empty.duration_s, 2.0);
    assert!(empty.transform_tracks.is_empty());
    let generated = with_clip(&doc, &empty);
    let arm = doc
        .skeleton
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "left_arm")
        .unwrap();
    for time_s in [0.0, 0.5, 0.6875, 1.0625, 2.0] {
        let sample = sample_doc(&generated, "follow_through", time_s);
        assert_eq!(node_local(&sample, "left_arm"), arm.local);
    }
}

#[test]
fn follow_through_rejects_invalid_inputs_without_mutating_document() {
    let doc = make_doc();
    let before = doc.clone();
    let base = follow_through_request();

    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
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
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                clip: "1bad".into(),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidClipId {
            clip: "1bad".into()
        }
    );
    let existing = generate_follow_through_clip(&doc, &base).unwrap();
    let doc_with_clip = with_clip(&doc, &existing);
    assert_eq!(
        generate_follow_through_clip(&doc_with_clip, &base).unwrap_err(),
        ProceduralError::DuplicateClip {
            clip: "follow_through".into()
        }
    );

    for duration_s in [0.0, -1.0, MIN_DURATION_S - 0.001, 3600.5] {
        assert_eq!(
            generate_follow_through_clip(
                &doc,
                &FollowThroughRequest {
                    duration_s,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::InvalidDuration { duration_s }
        );
    }
    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                duration_s: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "duration_s".into()
        }
    );

    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                lead_stop_s: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "lead_stop_s".into()
        }
    );
    for lead_stop_s in [-0.1, 0.96, 2.0] {
        assert_eq!(
            generate_follow_through_clip(
                &doc,
                &FollowThroughRequest {
                    duration_s: 1.0,
                    lead_stop_s,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::ParameterOutOfRange {
                parameter: "lead_stop_s".into(),
                value: lead_stop_s,
                min: 0.0,
                max: 1.0 - MIN_DURATION_S,
            }
        );
    }

    for oscillations in [MIN_FOLLOW_THROUGH_CYCLES - 1, MAX_FOLLOW_THROUGH_CYCLES + 1] {
        assert_eq!(
            generate_follow_through_clip(
                &doc,
                &FollowThroughRequest {
                    oscillations,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::ParameterOutOfRange {
                parameter: "oscillations".into(),
                value: f64::from(oscillations),
                min: f64::from(MIN_FOLLOW_THROUGH_CYCLES),
                max: f64::from(MAX_FOLLOW_THROUGH_CYCLES),
            }
        );
    }
    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                damping: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "damping".into()
        }
    );
    for damping in [0.0, -0.5, 1.0, 1.5] {
        assert_eq!(
            generate_follow_through_clip(
                &doc,
                &FollowThroughRequest {
                    damping,
                    ..base.clone()
                }
            )
            .unwrap_err(),
            ProceduralError::ParameterOutOfRange {
                parameter: "damping".into(),
                value: damping,
                min: 0.0,
                max: 1.0,
            }
        );
    }

    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                translation_units: Vec2::new(f64::INFINITY, 0.0),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "translation_units.x".into()
        }
    );
    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                translation_units: Vec2::new(0.0, -(MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0)),
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "translation_units.y".into(),
            value: -(MAX_TRANSLATION_AMPLITUDE_UNITS + 1.0),
            min: -MAX_TRANSLATION_AMPLITUDE_UNITS,
            max: MAX_TRANSLATION_AMPLITUDE_UNITS,
        }
    );
    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                rotation_rad: MAX_ROTATION_AMPLITUDE_RAD + 0.01,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::ParameterOutOfRange {
            parameter: "rotation_rad".into(),
            value: MAX_ROTATION_AMPLITUDE_RAD + 0.01,
            min: -MAX_ROTATION_AMPLITUDE_RAD,
            max: MAX_ROTATION_AMPLITUDE_RAD,
        }
    );
    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                rotation_rad: f64::NAN,
                ..base.clone()
            }
        )
        .unwrap_err(),
        ProceduralError::NonFiniteParameter {
            parameter: "rotation_rad".into()
        }
    );
    assert_eq!(
        generate_follow_through_clip(
            &doc,
            &FollowThroughRequest {
                easing: CubicEasing {
                    control1: Vec2::new(1.1, 0.0),
                    control2: Vec2::new(0.63, 1.0),
                },
                ..base
            }
        )
        .unwrap_err(),
        ProceduralError::InvalidEasing {
            parameter: "easing.control1.x".into()
        }
    );

    let mut invalid_doc = doc.clone();
    invalid_doc.units.pixels_per_unit = -1.0;
    assert!(matches!(
        generate_follow_through_clip(&invalid_doc, &follow_through_request()).unwrap_err(),
        ProceduralError::InvalidDocument { .. }
    ));
    assert_eq!(doc, before, "rejected requests must not mutate document");
}
