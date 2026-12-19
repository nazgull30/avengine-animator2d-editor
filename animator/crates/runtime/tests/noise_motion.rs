//! Focused regressions for the procedural seeded noise-motion generator: the
//! same seed reproduces byte-identical clips, a different seed changes the
//! offsets, every authored and sampled value stays inside the requested bounds,
//! zero amplitudes leave channels untouched and invalid requests author
//! nothing.

use avengine_animator_runtime::{
    MAX_NOISE_CHANNELS, MAX_NOISE_KEYS_PER_CHANNEL, MIN_NOISE_INTERVAL_S, NoiseChannel,
    NoiseMotionRequest, ProceduralError, Sample, SampleRequest, generate_noise_motion_clip, sample,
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
        name: "noise_motion_test_rig".into(),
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
    doc.validate().expect("noise motion test rig validates");
    doc
}

fn channel(node: &str, x: f64, y: f64, rotation_rad: f64) -> NoiseChannel {
    NoiseChannel {
        node: node.into(),
        translation_units: Vec2::new(x, y),
        rotation_rad,
    }
}

fn request(seed: u64) -> NoiseMotionRequest {
    NoiseMotionRequest {
        clip: "noise".into(),
        name: "Noise".into(),
        duration_s: 2.0,
        seed,
        key_interval_s: 0.2,
        channels: vec![
            channel("bob", 0.5, -0.25, 0.2),
            channel("sway", 0.3, 0.1, -0.15),
        ],
    }
}

fn with_clip(doc: &AnimDocument, clip: &avengine_animator_schema::Clip) -> AnimDocument {
    let mut candidate = doc.clone();
    candidate.clips.push(clip.clone());
    candidate
        .validate()
        .expect("generated noise motion clip validates");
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
    .expect("sampling noise motion succeeds");
    sample
        .nodes
        .iter()
        .find(|sample_node| sample_node.id.as_str() == node)
        .expect("sampled node exists")
        .local
}

fn base_local(doc: &AnimDocument, node: &str) -> Transform2d {
    doc.skeleton
        .nodes
        .iter()
        .find(|candidate| candidate.id.as_str() == node)
        .expect("base node exists")
        .local
}

#[test]
fn same_seed_reproduces_identical_clip() {
    let doc = make_doc();
    let request = request(7);
    let first = generate_noise_motion_clip(&doc, &request).expect("noise clip generates");
    let second = generate_noise_motion_clip(&doc, &request).expect("noise clip regenerates");
    assert_eq!(first, second);
    assert_eq!(first.transform_tracks.len(), 2);
    assert!(first.looping);
    assert_eq!(first.duration_s, 2.0);
}

#[test]
fn different_seeds_change_the_offsets() {
    let doc = make_doc();
    let first = generate_noise_motion_clip(&doc, &request(7)).expect("seed 7 generates");
    let second = generate_noise_motion_clip(&doc, &request(8)).expect("seed 8 generates");
    assert_ne!(first, second);
    let first_keys = &first.transform_tracks[0].translation;
    let second_keys = &second.transform_tracks[0].translation;
    assert_eq!(first_keys.len(), second_keys.len());
    assert!(
        first_keys
            .iter()
            .zip(second_keys)
            .any(|(left, right)| left.value != right.value),
        "a different seed must change at least one translation offset"
    );
}

#[test]
fn keyed_and_sampled_values_stay_inside_the_requested_bounds() {
    let doc = make_doc();
    let request = request(11);
    let clip = generate_noise_motion_clip(&doc, &request).expect("noise clip generates");
    let bounds: Vec<(&str, Vec2, f64)> = request
        .channels
        .iter()
        .map(|channel| {
            (
                channel.node.as_str(),
                channel.translation_units,
                channel.rotation_rad,
            )
        })
        .collect();

    for track in &clip.transform_tracks {
        let base = base_local(&doc, track.node.as_str());
        let (_, translation, rotation) = bounds
            .iter()
            .find(|(node, _, _)| *node == track.node.as_str())
            .expect("track belongs to a request channel");
        assert!(track.scale.is_empty(), "noise never keys scale");
        assert!(!track.translation.is_empty());
        assert!(!track.rotation.is_empty());
        for key in &track.translation {
            assert!((key.value.x - base.translation.x).abs() <= translation.x.abs());
            assert!((key.value.y - base.translation.y).abs() <= translation.y.abs());
        }
        for key in &track.rotation {
            assert!((key.value - base.rotation_rad).abs() <= rotation.abs());
        }
        let first = track.translation.first().expect("translation keys exist");
        let last = track.translation.last().expect("translation keys exist");
        assert_eq!(first.time_s, 0.0);
        assert_eq!(last.time_s, clip.duration_s);
        assert_eq!(first.value, last.value);
        let first_rotation = track.rotation.first().expect("rotation keys exist");
        let last_rotation = track.rotation.last().expect("rotation keys exist");
        assert_eq!(first_rotation.value, last_rotation.value);
        assert!(
            track
                .translation
                .windows(2)
                .all(|pair| pair[0].time_s < pair[1].time_s)
        );
    }

    let candidate = with_clip(&doc, &clip);
    let mut time_s = 0.0;
    while time_s <= clip.duration_s {
        for (node, translation, rotation) in &bounds {
            let base = base_local(&doc, node);
            let sampled = sample_local(&candidate, "noise", node, time_s);
            assert!((sampled.translation.x - base.translation.x).abs() <= translation.x.abs());
            assert!((sampled.translation.y - base.translation.y).abs() <= translation.y.abs());
            assert!((sampled.rotation_rad - base.rotation_rad).abs() <= rotation.abs());
            assert_eq!(sampled.scale, base.scale, "scale is preserved");
        }
        time_s += 0.05;
    }
}

#[test]
fn zero_amplitude_omits_the_channel_and_preserves_other_values() {
    let doc = make_doc();
    let request = NoiseMotionRequest {
        channels: vec![
            channel("bob", 0.0, 0.0, 0.0),
            channel("sway", 0.2, 0.1, 0.05),
        ],
        ..request(3)
    };
    let clip = generate_noise_motion_clip(&doc, &request).expect("noise clip generates");
    assert_eq!(clip.transform_tracks.len(), 1);
    let track = &clip.transform_tracks[0];
    assert_eq!(track.node.as_str(), "sway");
    assert!(track.scale.is_empty());

    let candidate = with_clip(&doc, &clip);
    let bob = sample_local(&candidate, "noise", "bob", 0.9);
    assert_eq!(bob, base_local(&doc, "bob"));
    let sway = sample_local(&candidate, "noise", "sway", 0.9);
    assert_eq!(sway.scale, base_local(&doc, "sway").scale);
}

#[test]
fn adding_a_channel_does_not_disturb_existing_channels() {
    let doc = make_doc();
    let mut bob_only = request(5);
    bob_only.channels.truncate(1);
    let bob_clip = generate_noise_motion_clip(&doc, &bob_only).expect("bob clip generates");
    let combined = generate_noise_motion_clip(&doc, &request(5)).expect("combined clip generates");
    assert_eq!(bob_clip.transform_tracks[0], combined.transform_tracks[0]);
}

#[test]
fn generation_leaves_the_document_untouched() {
    let doc = make_doc();
    let before = doc.clone();
    generate_noise_motion_clip(&doc, &request(13)).expect("noise clip generates");
    assert_eq!(doc, before);
}

#[test]
fn invalid_inputs_are_rejected_without_authoring() {
    let doc = make_doc();
    let mut invalid = request(1);
    invalid.channels.clear();
    assert_eq!(
        generate_noise_motion_clip(&doc, &invalid).unwrap_err(),
        ProceduralError::EmptyChannels
    );

    let mut too_many = request(1);
    too_many.channels = vec![channel("bob", 0.0, 0.0, 0.0); MAX_NOISE_CHANNELS + 1];
    assert_eq!(
        generate_noise_motion_clip(&doc, &too_many).unwrap_err(),
        ProceduralError::TooManyChannels {
            channels: MAX_NOISE_CHANNELS + 1,
            max: MAX_NOISE_CHANNELS,
        }
    );

    let mut unknown = request(1);
    unknown.channels[0].node = "missing".into();
    assert_eq!(
        generate_noise_motion_clip(&doc, &unknown).unwrap_err(),
        ProceduralError::UnknownNode {
            node: "missing".into(),
        }
    );

    let mut duplicate = request(1);
    duplicate.channels[1].node = "bob".into();
    assert_eq!(
        generate_noise_motion_clip(&doc, &duplicate).unwrap_err(),
        ProceduralError::DuplicateChannelNode { node: "bob".into() }
    );

    let mut nan_duration = request(1);
    nan_duration.duration_s = f64::NAN;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &nan_duration).unwrap_err(),
        ProceduralError::NonFiniteParameter { .. }
    ));

    let mut nan_interval = request(1);
    nan_interval.key_interval_s = f64::NAN;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &nan_interval).unwrap_err(),
        ProceduralError::NonFiniteParameter { .. }
    ));

    let mut nan_amplitude = request(1);
    nan_amplitude.channels[0].translation_units.x = f64::NAN;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &nan_amplitude).unwrap_err(),
        ProceduralError::NonFiniteParameter { .. }
    ));

    let mut nan_rotation = request(1);
    nan_rotation.channels[0].rotation_rad = f64::NAN;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &nan_rotation).unwrap_err(),
        ProceduralError::NonFiniteParameter { .. }
    ));

    let mut short_duration = request(1);
    short_duration.duration_s = 0.01;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &short_duration).unwrap_err(),
        ProceduralError::InvalidDuration { .. }
    ));

    let mut small_interval = request(1);
    small_interval.key_interval_s = 0.01;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &small_interval).unwrap_err(),
        ProceduralError::InvalidKeyInterval { .. }
    ));

    let mut long_interval = request(1);
    long_interval.key_interval_s = 2.5;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &long_interval).unwrap_err(),
        ProceduralError::InvalidKeyInterval { .. }
    ));

    let mut large_rotation = request(1);
    large_rotation.channels[0].rotation_rad = std::f64::consts::PI + 0.01;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &large_rotation).unwrap_err(),
        ProceduralError::ParameterOutOfRange { .. }
    ));

    let mut large_translation = request(1);
    large_translation.channels[0].translation_units.y = 1_000_001.0;
    assert!(matches!(
        generate_noise_motion_clip(&doc, &large_translation).unwrap_err(),
        ProceduralError::ParameterOutOfRange { .. }
    ));

    let mut invalid_id = request(1);
    invalid_id.clip = "not a valid id".into();
    assert!(matches!(
        generate_noise_motion_clip(&doc, &invalid_id).unwrap_err(),
        ProceduralError::InvalidClipId { .. }
    ));

    let mut invalid_version = doc.clone();
    invalid_version.schema_version = 99;
    assert!(matches!(
        generate_noise_motion_clip(&invalid_version, &request(1)).unwrap_err(),
        ProceduralError::InvalidDocument { .. }
    ));

    let existing = generate_noise_motion_clip(&doc, &request(1)).expect("noise clip generates");
    let with_existing = with_clip(&doc, &existing);
    assert_eq!(
        generate_noise_motion_clip(&with_existing, &request(1)).unwrap_err(),
        ProceduralError::DuplicateClip {
            clip: "noise".into()
        }
    );

    let mut too_many_keys = request(1);
    too_many_keys.duration_s = 3600.0;
    too_many_keys.key_interval_s = MIN_NOISE_INTERVAL_S;
    assert_eq!(
        generate_noise_motion_clip(&doc, &too_many_keys).unwrap_err(),
        ProceduralError::TooManyKeys {
            keys: MAX_NOISE_KEYS_PER_CHANNEL + 1,
            max: MAX_NOISE_KEYS_PER_CHANNEL,
        }
    );
}
