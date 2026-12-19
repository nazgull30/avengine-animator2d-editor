//! Focused regressions for deterministic motion variants: the same request
//! reproduces identical variants, every variant keeps the base clip's duration
//! and evaluated support position (including under animated parent motion),
//! variants produce distinct poses, and invalid requests build nothing.

use avengine_animator_runtime::{
    MAX_MOTION_VARIANTS, MAX_VARIANT_SAMPLES, MIN_VARIANT_SAMPLES, MotionVariantError,
    MotionVariantsRequest, NoiseChannel, SampleRequest, SupportPoint, bake_motion_variant_interval,
    generate_motion_variants, sample,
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

fn linear_keys(keys: &[(f64, Vec2)]) -> Vec<Vec2Key> {
    keys.iter()
        .map(|&(time_s, value)| Vec2Key {
            time_s,
            value,
            interpolation: Interpolation::Linear,
        })
        .collect()
}

fn root_track() -> NodeTransformTrack {
    NodeTransformTrack {
        node: "root".into(),
        translation: linear_keys(&[(0.0, Vec2::new(0.0, 0.0)), (2.0, Vec2::new(2.0, 0.0))]),
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 2.0,
                value: 0.4,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: Vec::new(),
        shear: Vec::new(),
    }
}

fn hip_track() -> NodeTransformTrack {
    NodeTransformTrack {
        node: "hip".into(),
        translation: linear_keys(&[(0.0, Vec2::new(0.0, 0.0)), (2.0, Vec2::new(0.0, 0.5))]),
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 2.0,
                value: -0.5,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: Vec::new(),
        shear: Vec::new(),
    }
}

fn make_doc() -> AnimDocument {
    let doc = AnimDocument {
        schema_version: 1,
        name: "motion_variants_test_rig".into(),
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
                node("hip", Some("root"), transform(0.0, 1.0, 0.0)),
                node("foot", Some("hip"), transform(0.5, -1.0, 0.0)),
                node("arm", Some("root"), transform(-1.0, 1.0, 0.1)),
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
        clips: vec![Clip {
            id: "walk".into(),
            name: "Walk".into(),
            duration_s: 2.0,
            looping: false,
            mask: None,
        time_map: None,
            transform_tracks: vec![root_track(), hip_track()],
            attachment_tracks: Vec::new(),
            draw_order_tracks: Vec::new(),
            influence_tracks: Vec::new(),
            mesh_deform_tracks: Vec::new(),
            events: Vec::new(),
            color_tracks: Default::default(),
            path_tracks: Default::default(),
        }],
        poses: Vec::new(),
    };
    doc.validate().expect("motion-variants test rig validates");
    doc
}

fn channel(node: &str, x: f64, y: f64, rotation_rad: f64) -> NoiseChannel {
    NoiseChannel {
        node: node.into(),
        translation_units: Vec2::new(x, y),
        rotation_rad,
    }
}

fn support() -> SupportPoint {
    SupportPoint {
        node: "foot".into(),
        local: Vec2::ZERO,
        target: None,
    }
}

fn request() -> MotionVariantsRequest {
    MotionVariantsRequest {
        clip: "walk".into(),
        pose: None,
        skin: "default".into(),
        seed: 11,
        count: 3,
        key_interval_s: 0.25,
        channels: vec![
            channel("hip", 0.2, 0.1, 0.15),
            channel("arm", 0.4, -0.2, -0.3),
        ],
        support: support(),
        sample_count: 41,
    }
}

fn approx(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "expected {expected} +/- {tolerance}, got {actual}"
    );
}

fn support_world(doc: &AnimDocument, node: &str, local: Vec2, time_s: f64) -> Vec2 {
    let sample = sample(
        doc,
        &SampleRequest {
            clip: Some(ClipId::from("walk")),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("base sampling succeeds");
    let node_sample = sample
        .nodes
        .iter()
        .find(|item| item.id.as_str() == node)
        .expect("support node is sampled");
    node_sample.world.transform_point(local)
}

fn node_local(sample: &avengine_animator_runtime::Sample, node: &str) -> Transform2d {
    sample
        .nodes
        .iter()
        .find(|item| item.id.as_str() == node)
        .expect("sampled node exists")
        .local
}

#[test]
fn same_request_reproduces_identical_variants() {
    let doc = make_doc();
    let request = request();
    let first = generate_motion_variants(&doc, &request).expect("variants generate");
    let second = generate_motion_variants(&doc, &request).expect("variants regenerate");

    assert_eq!(first, second);
    assert_eq!(first.len(), 3);
    for (index, variant) in first.iter().enumerate() {
        assert_eq!(variant.index, index);
        assert_eq!(variant.duration_s, 2.0);
        assert_eq!(variant.offsets.len(), 2);
    }
    assert_ne!(first[0].seed, first[1].seed);
    assert_ne!(first[1].seed, first[2].seed);
}

#[test]
fn variants_preserve_duration_and_report_the_base_grid() {
    let doc = make_doc();
    let variants = generate_motion_variants(&doc, &request()).expect("variants generate");
    let times = variants[0].sample_times();
    assert_eq!(times.len(), 41);
    approx(times[0], 0.0, 1e-12);
    approx(times[40], 2.0, 1e-12);
    for variant in &variants {
        assert_eq!(variant.duration_s, doc.clips[0].duration_s);
        assert_eq!(variant.sample_times(), times);
    }
}

#[test]
fn support_position_is_preserved_under_parent_motion() {
    let doc = make_doc();
    // The foot rides a hip that both translates and rotates inside the clip, so
    // its world position moves measurably before any variant is applied.
    let start = support_world(&doc, "foot", Vec2::ZERO, 0.0);
    let end = support_world(&doc, "foot", Vec2::ZERO, 2.0);
    assert!(
        (end.x - start.x).hypot(end.y - start.y) > 0.5,
        "parent motion must move the support point"
    );

    let variants = generate_motion_variants(&doc, &request()).expect("variants generate");
    for variant in &variants {
        let drift = variant.support_drift(&doc).expect("drift is measured");
        assert_eq!(drift.samples, 41);
        assert!(
            drift.max_drift_units <= 1e-9,
            "variant {} drifted {} units at {}s",
            variant.index,
            drift.max_drift_units,
            drift.max_drift_time_s
        );
    }
}

#[test]
fn variants_evaluate_to_distinct_poses() {
    let doc = make_doc();
    let variants = generate_motion_variants(&doc, &request()).expect("variants generate");
    let base = sample(
        &doc,
        &SampleRequest {
            clip: Some(ClipId::from("walk")),
            pose: None,
            skin: "default".into(),
            time_s: 0.75,
        },
    )
    .expect("base sample succeeds");

    let mut poses = Vec::new();
    for variant in &variants {
        let sampled = variant
            .sample_at(&doc, 0.75)
            .expect("variant sample succeeds");
        let hip = node_local(&sampled, "hip");
        assert_ne!(hip, node_local(&base, "hip"));
        poses.push((hip, node_local(&sampled, "arm")));
    }
    assert_ne!(poses[0], poses[1]);
    assert_ne!(poses[1], poses[2]);
    assert_ne!(poses[0], poses[2]);
}

#[test]
fn moving_target_keeps_the_support_point_in_its_frame() {
    let mut request = request();
    request.support = SupportPoint {
        node: "foot".into(),
        local: Vec2::new(0.1, -0.2),
        target: Some("hip".into()),
    };
    let doc = make_doc();
    let variants = generate_motion_variants(&doc, &request).expect("variants generate");
    for variant in &variants {
        for time_s in [0.0, 0.5, 1.25, 2.0] {
            let (base, posed) = variant
                .support_points(&doc, time_s)
                .expect("frame support points resolve");
            approx(posed.x, base.x, 1e-9);
            approx(posed.y, base.y, 1e-9);
        }
    }
}

#[test]
fn non_finite_sample_time_is_rejected() {
    let doc = make_doc();
    let variants = generate_motion_variants(&doc, &request()).expect("variants generate");
    match variants[0].sample_at(&doc, f64::NAN) {
        Err(MotionVariantError::InvalidTime { time_s }) => assert!(time_s.is_nan()),
        other => panic!("expected invalid time, got {other:?}"),
    }
    assert!(variants[0].support_points(&doc, f64::INFINITY).is_err());
}

#[test]
fn invalid_requests_build_nothing() {
    let doc = make_doc();

    let mut unknown_clip = request();
    unknown_clip.clip = "missing".into();
    assert!(matches!(
        generate_motion_variants(&doc, &unknown_clip),
        Err(MotionVariantError::UnknownClip { .. })
    ));

    let mut unknown_skin = request();
    unknown_skin.skin = "missing".into();
    assert!(matches!(
        generate_motion_variants(&doc, &unknown_skin),
        Err(MotionVariantError::UnknownSkin { .. })
    ));

    let mut unknown_support = request();
    unknown_support.support.node = "missing".into();
    assert!(matches!(
        generate_motion_variants(&doc, &unknown_support),
        Err(MotionVariantError::UnknownSupportNode { .. })
    ));

    let mut unknown_target = request();
    unknown_target.support.target = Some("missing".into());
    assert!(matches!(
        generate_motion_variants(&doc, &unknown_target),
        Err(MotionVariantError::UnknownSupportTarget { .. })
    ));

    let mut no_channels = request();
    no_channels.channels.clear();
    assert!(matches!(
        generate_motion_variants(&doc, &no_channels),
        Err(MotionVariantError::Procedural { .. })
    ));

    let mut zero_amplitudes = request();
    zero_amplitudes.channels = vec![channel("hip", 0.0, 0.0, 0.0)];
    assert!(matches!(
        generate_motion_variants(&doc, &zero_amplitudes),
        Err(MotionVariantError::NoEffectiveChannels)
    ));

    let mut duplicate_channel = request();
    duplicate_channel.channels = vec![channel("hip", 0.1, 0.0, 0.0), channel("hip", 0.2, 0.0, 0.0)];
    assert!(matches!(
        generate_motion_variants(&doc, &duplicate_channel),
        Err(MotionVariantError::Procedural { .. })
    ));

    let mut bad_interval = request();
    bad_interval.key_interval_s = 0.0;
    assert!(matches!(
        generate_motion_variants(&doc, &bad_interval),
        Err(MotionVariantError::Procedural { .. })
    ));

    let mut too_many_variants = request();
    too_many_variants.count = MAX_MOTION_VARIANTS + 1;
    assert!(matches!(
        generate_motion_variants(&doc, &too_many_variants),
        Err(MotionVariantError::InvalidVariantCount { .. })
    ));

    let mut zero_variants = request();
    zero_variants.count = 0;
    assert!(matches!(
        generate_motion_variants(&doc, &zero_variants),
        Err(MotionVariantError::InvalidVariantCount { .. })
    ));

    let mut too_few_samples = request();
    too_few_samples.sample_count = MIN_VARIANT_SAMPLES - 1;
    assert!(matches!(
        generate_motion_variants(&doc, &too_few_samples),
        Err(MotionVariantError::InvalidSampleCount { .. })
    ));

    let mut too_many_samples = request();
    too_many_samples.sample_count = MAX_VARIANT_SAMPLES + 1;
    assert!(matches!(
        generate_motion_variants(&doc, &too_many_samples),
        Err(MotionVariantError::InvalidSampleCount { .. })
    ));

    let mut non_finite_support = request();
    non_finite_support.support.local = Vec2::new(f64::NAN, 0.0);
    assert!(matches!(
        generate_motion_variants(&doc, &non_finite_support),
        Err(MotionVariantError::Procedural { .. })
    ));

    let mut out_of_range_amplitude = request();
    out_of_range_amplitude.channels = vec![channel("hip", 2_000_000.0, 0.0, 0.0)];
    assert!(matches!(
        generate_motion_variants(&doc, &out_of_range_amplitude),
        Err(MotionVariantError::Procedural { .. })
    ));
}

#[test]
fn generation_leaves_the_document_unchanged() {
    let doc = make_doc();
    let snapshot = doc.clone();
    let variants = generate_motion_variants(&doc, &request()).expect("variants generate");
    let _ = variants[0].sample_at(&doc, 0.5).expect("overlay samples");
    assert_eq!(doc, snapshot);
}

fn baked_doc(doc: &AnimDocument, baked: &avengine_animator_runtime::BakedMotionVariant) -> AnimDocument {
    let mut next = doc.clone();
    next.clips[0] = baked.clip.clone();
    next
}

#[test]
fn variant_bake_reproduces_preview_samples_and_keeps_outside_keys() {
    let doc = make_doc();
    let request = request();
    let variant = generate_motion_variants(&doc, &request)
        .expect("variants generate")
        .remove(0);
    let source = doc.clips[0].clone();
    let baked = bake_motion_variant_interval(&doc, &request, 0, 0.25, 1.75, 20)
        .expect("variant interval bakes");
    assert_eq!(baked.variant, 0);
    assert_eq!(baked.frames, 31);
    assert_eq!(baked.clip.duration_s, source.duration_s);
    assert_eq!(baked.keys_before, clip_key_count(&source));
    assert!(baked.keys_after > baked.keys_before);

    for track in &source.transform_tracks {
        let next = baked
            .clip
            .transform_tracks
            .iter()
            .find(|entry| entry.node == track.node)
            .expect("existing track survives");
        for key in &track.translation {
            if key.time_s < 0.25 || key.time_s > 1.75 {
                assert!(
                    next.translation.iter().any(|kept| kept.time_s == key.time_s
                        && kept.value == key.value
                        && kept.interpolation == key.interpolation),
                    "outside translation key at {} is preserved",
                    key.time_s
                );
            }
        }
        for key in &track.rotation {
            if key.time_s < 0.25 || key.time_s > 1.75 {
                assert!(
                    next.rotation.iter().any(|kept| kept.time_s == key.time_s
                        && kept.value == key.value
                        && kept.interpolation == key.interpolation),
                    "outside rotation key at {} is preserved",
                    key.time_s
                );
            }
        }
    }
    for track in &baked.clip.transform_tracks {
        for key in &track.translation {
            if key.time_s >= 0.25 && key.time_s <= 1.75 {
                assert_eq!(key.interpolation, Interpolation::Linear);
            }
        }
    }

    let next = baked_doc(&doc, &baked);
    for step in 0..=30 {
        let time_s = 0.25 + step as f64 / 20.0;
        let expected = variant
            .baked_locals_at(&doc, time_s)
            .expect("preview locals")
            .0;
        let got = sample(
            &next,
            &SampleRequest {
                clip: Some(ClipId::from("walk")),
                pose: None,
                skin: "default".into(),
                time_s,
            },
        )
        .expect("baked sample");
        for (id, local) in expected {
            let node = got
                .nodes
                .iter()
                .find(|entry| entry.id == id)
                .unwrap_or_else(|| panic!("baked sample has node {id:?}"));
            approx(node.local.translation.x, local.translation.x, 1e-9);
            approx(node.local.translation.y, local.translation.y, 1e-9);
            approx(node.local.rotation_rad, local.rotation_rad, 1e-9);
            approx(node.local.scale.x, local.scale.x, 1e-9);
            approx(node.local.scale.y, local.scale.y, 1e-9);
        }
    }
}

fn clip_key_count(clip: &Clip) -> usize {
    clip.transform_tracks
        .iter()
        .map(|track| track.translation.len() + track.rotation.len() + track.scale.len())
        .sum()
}

#[test]
fn variant_bake_is_deterministic_and_leaves_the_document_unchanged() {
    let doc = make_doc();
    let snapshot = doc.clone();
    let request = request();
    let first = bake_motion_variant_interval(&doc, &request, 1, 0.0, 2.0, 24).expect("first bake");
    let second =
        bake_motion_variant_interval(&doc, &request, 1, 0.0, 2.0, 24).expect("second bake");
    assert_eq!(first, second);
    assert_eq!(doc, snapshot);
}

#[test]
fn variant_bake_rejects_bad_interval_fps_and_variant() {
    let doc = make_doc();
    let request = request();
    assert!(matches!(
        bake_motion_variant_interval(&doc, &request, 0, 1.5, 0.5, 20),
        Err(MotionVariantError::InvalidBakeInterval { .. })
    ));
    assert!(matches!(
        bake_motion_variant_interval(&doc, &request, 0, 0.0, 0.5, 0),
        Err(MotionVariantError::InvalidBakeFps { .. })
    ));
    assert!(matches!(
        bake_motion_variant_interval(&doc, &request, 0, 0.0, 0.5, 121),
        Err(MotionVariantError::InvalidBakeFps { .. })
    ));
    assert!(matches!(
        bake_motion_variant_interval(&doc, &request, 9, 0.0, 0.5, 20),
        Err(MotionVariantError::UnknownVariant { index: 9, count: 3 })
    ));
}
