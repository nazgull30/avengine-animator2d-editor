use avengine_animator_runtime::{
    CubicEasing, MAX_SQUASH_STRETCH_AMPLITUDE, MIN_DURATION_S, ProceduralError, Sample,
    SampleRequest, SquashStretchRequest, generate_squash_stretch_clip, sample,
};
use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, Node, NodeId, Skeleton, Skin, Transform2d, Units, Vec2,
};

fn transform(tx: f64, ty: f64, rotation_rad: f64, scale: Vec2) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad,
        scale,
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
        name: "squash_stretch_test_rig".into(),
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
                    transform(0.0, 0.0, 0.0, Vec2::new(1.5, 0.75)),
                    transform(0.0, 0.0, 0.0, Vec2::new(1.5, 0.75)),
                ),
                node(
                    "torso",
                    Some("root"),
                    transform(1.0, 10.0, 0.0, Vec2::ONE),
                    transform(1.25, 2.5, 0.3, Vec2::new(2.5, 4.0)),
                ),
                node(
                    "head",
                    Some("torso"),
                    transform(0.0, 5.0, 0.0, Vec2::new(0.5, 1.5)),
                    transform(0.25, 4.5, -0.2, Vec2::new(1.2, 0.8)),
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

fn request() -> SquashStretchRequest {
    SquashStretchRequest {
        clip: "land_squash".into(),
        name: "Land Squash".into(),
        node: "torso".into(),
        duration_s: 2.0,
        peak_time_s: 0.4,
        amplitude: 0.25,
        easing: CubicEasing {
            control1: Vec2::new(0.0, 0.0),
            control2: Vec2::new(1.0, 1.0),
        },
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
    .expect("sampling squash-and-stretch succeeds");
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

fn assert_vec_close(actual: Vec2, expected: Vec2, tolerance: f64) {
    assert_close(actual.x, expected.x, tolerance);
    assert_close(actual.y, expected.y, tolerance);
}

#[test]
fn authors_volume_preserving_peak_and_exact_baseline_return() {
    let doc = make_doc();
    let before = doc.clone();
    let request = request();
    let clip = generate_squash_stretch_clip(&doc, &request).expect("squash and stretch generates");
    assert_eq!(doc, before, "input document must stay unchanged");

    assert_eq!(clip.id.as_str(), "land_squash");
    assert_eq!(clip.name, "Land Squash");
    assert_eq!(clip.duration_s, 2.0);
    assert!(!clip.looping);
    assert!(clip.mask.is_none());
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.draw_order_tracks.is_empty());
    assert!(clip.influence_tracks.is_empty());
    assert!(clip.mesh_deform_tracks.is_empty());
    assert!(clip.events.is_empty());
    assert_eq!(clip.transform_tracks.len(), 1);

    let track = &clip.transform_tracks[0];
    assert_eq!(track.node.as_str(), "torso");
    assert!(track.translation.is_empty());
    assert!(track.rotation.is_empty());
    let times: Vec<f64> = track.scale.iter().map(|key| key.time_s).collect();
    assert_eq!(times, vec![0.0, 0.4, 2.0]);
    let expected_interpolation = request.easing.interpolation();
    for key in &track.scale {
        assert_eq!(key.interpolation, expected_interpolation);
    }

    let baseline = Vec2::new(2.5, 4.0);
    let factor = 1.0 + request.amplitude;
    let peak = Vec2::new(baseline.x / factor, baseline.y * factor);
    assert_vec_close(peak, Vec2::new(2.0, 5.0), 1e-12);
    assert_eq!(track.scale[0].value, baseline);
    assert_eq!(track.scale[1].value, peak);
    assert_eq!(track.scale[2].value, baseline);
    assert_close(peak.x * peak.y, baseline.x * baseline.y, 1e-12);

    let generated = with_clip(&doc, &clip);
    assert_vec_close(
        sample_local(&generated, "land_squash", "torso", 0.0).scale,
        baseline,
        1e-12,
    );
    assert_vec_close(
        sample_local(&generated, "land_squash", "torso", 0.4).scale,
        peak,
        1e-12,
    );
    let returned = sample_local(&generated, "land_squash", "torso", 2.0).scale;
    assert_eq!(returned, baseline, "original proportions return exactly");
}

#[test]
fn intermediate_sampling_respects_peak_timing_and_easing() {
    let doc = make_doc();
    let request = request();
    let clip = generate_squash_stretch_clip(&doc, &request).expect("squash and stretch generates");
    let generated = with_clip(&doc, &clip);

    let baseline = Vec2::new(2.5, 4.0);
    let factor = 1.0 + request.amplitude;
    let peak = Vec2::new(baseline.x / factor, baseline.y * factor);
    let halfway_up = Vec2::new((baseline.x + peak.x) * 0.5, (baseline.y + peak.y) * 0.5);

    // Linear-reproducing Bezier controls make the half-segment value exact.
    assert_vec_close(
        sample_local(&generated, "land_squash", "torso", 0.2).scale,
        halfway_up,
        1e-12,
    );
    // The descending segment is longer (0.4..2.0), so its midpoint is at 1.2.
    assert_vec_close(
        sample_local(&generated, "land_squash", "torso", 1.2).scale,
        halfway_up,
        1e-12,
    );

    let rising = sample_local(&generated, "land_squash", "torso", 0.1).scale;
    assert!(rising.y > baseline.y && rising.y < peak.y);
    assert!(rising.x < baseline.x && rising.x > peak.x);
    let falling = sample_local(&generated, "land_squash", "torso", 1.8).scale;
    assert!(falling.y > baseline.y && falling.y < peak.y);
    assert!(falling.x < baseline.x && falling.x > peak.x);
}

#[test]
fn preserves_unaffected_channels_and_unbound_nodes() {
    let doc = make_doc();
    let baseline_torso = doc.skeleton.nodes[1].local;
    let baseline_head = doc.skeleton.nodes[2].local;
    let baseline_root = doc.skeleton.nodes[0].local;
    let clip =
        generate_squash_stretch_clip(&doc, &request()).expect("squash and stretch generates");
    let generated = with_clip(&doc, &clip);

    for time_s in [0.0, 0.1, 0.4, 1.2, 2.0] {
        let torso = sample_local(&generated, "land_squash", "torso", time_s);
        assert_eq!(torso.translation, baseline_torso.translation);
        assert_eq!(torso.rotation_rad, baseline_torso.rotation_rad);
        assert_eq!(
            sample_local(&generated, "land_squash", "head", time_s),
            baseline_head
        );
        assert_eq!(
            sample_local(&generated, "land_squash", "root", time_s),
            baseline_root
        );
    }
}

#[test]
fn zero_amplitude_authors_no_track_and_keeps_exact_sample() {
    let doc = make_doc();
    let mut request = request();
    request.amplitude = 0.0;
    let clip = generate_squash_stretch_clip(&doc, &request).expect("zero amplitude generates");
    assert!(clip.transform_tracks.is_empty());
    assert!(!clip.looping);

    let generated = with_clip(&doc, &clip);
    for node in ["root", "torso", "head"] {
        assert_eq!(
            sample_local(&generated, "land_squash", node, 0.4),
            doc.skeleton
                .nodes
                .iter()
                .find(|candidate| candidate.id.as_str() == node)
                .expect("node exists")
                .local
        );
    }
}

#[test]
fn request_round_trips_and_defaults_name() {
    let mut request = request();
    request.name.clear();
    let json = serde_json::to_string(&request).expect("request serializes");
    let restored: SquashStretchRequest = serde_json::from_str(&json).expect("request parses");
    assert_eq!(restored, request);

    let clip = generate_squash_stretch_clip(&make_doc(), &restored).expect("clip generates");
    assert_eq!(clip.name, "");
}

#[test]
fn maximum_accepted_amplitude_keeps_positive_finite_scale() {
    let doc = make_doc();
    let mut request = request();
    request.amplitude = MAX_SQUASH_STRETCH_AMPLITUDE;
    let clip = generate_squash_stretch_clip(&doc, &request).expect("maximum amplitude generates");
    let peak = clip.transform_tracks[0].scale[1].value;
    assert!(peak.x > 0.0 && peak.x.is_finite());
    assert!(peak.y > 0.0 && peak.y.is_finite());
}

#[test]
fn rejects_invalid_requests_without_mutating_document() {
    let doc = make_doc();
    let before = doc.clone();

    let mut invalid = request();
    invalid.node = "missing".into();
    assert!(matches!(
        generate_squash_stretch_clip(&doc, &invalid),
        Err(ProceduralError::UnknownNode { .. })
    ));

    let mut invalid = request();
    invalid.amplitude = f64::NAN;
    assert!(matches!(
        generate_squash_stretch_clip(&doc, &invalid),
        Err(ProceduralError::NonFiniteParameter { parameter }) if parameter == "amplitude"
    ));

    let mut invalid = request();
    invalid.amplitude = f64::INFINITY;
    assert!(matches!(
        generate_squash_stretch_clip(&doc, &invalid),
        Err(ProceduralError::NonFiniteParameter { parameter }) if parameter == "amplitude"
    ));

    for amplitude in [-0.1, MAX_SQUASH_STRETCH_AMPLITUDE + 0.1] {
        let mut invalid = request();
        invalid.amplitude = amplitude;
        assert!(matches!(
            generate_squash_stretch_clip(&doc, &invalid),
            Err(ProceduralError::ParameterOutOfRange { parameter, .. }) if parameter == "amplitude"
        ));
    }

    for peak_time_s in [0.0, 2.0, -0.1, 2.1] {
        let mut invalid = request();
        invalid.peak_time_s = peak_time_s;
        assert!(matches!(
            generate_squash_stretch_clip(&doc, &invalid),
            Err(ProceduralError::ParameterOutOfRange { parameter, .. }) if parameter == "peak_time_s"
        ));
    }

    let mut invalid = request();
    invalid.peak_time_s = f64::NAN;
    assert!(matches!(
        generate_squash_stretch_clip(&doc, &invalid),
        Err(ProceduralError::NonFiniteParameter { parameter }) if parameter == "peak_time_s"
    ));

    for duration_s in [f64::NAN, 0.0, MIN_DURATION_S - 0.001, 3600.1] {
        let mut invalid = request();
        invalid.duration_s = duration_s;
        let error = generate_squash_stretch_clip(&doc, &invalid).unwrap_err();
        if duration_s.is_nan() {
            assert!(matches!(error, ProceduralError::NonFiniteParameter { .. }));
        } else {
            assert!(matches!(error, ProceduralError::InvalidDuration { .. }));
        }
    }

    let mut invalid = request();
    invalid.easing.control1.x = 1.1;
    assert!(matches!(
        generate_squash_stretch_clip(&doc, &invalid),
        Err(ProceduralError::InvalidEasing { .. })
    ));

    let mut invalid = request();
    invalid.clip = "not a valid id!".into();
    assert!(matches!(
        generate_squash_stretch_clip(&doc, &invalid),
        Err(ProceduralError::InvalidClipId { .. })
    ));

    let existing = generate_squash_stretch_clip(&doc, &request()).expect("initial clip generates");
    let mut populated = doc.clone();
    populated.clips.push(existing);
    assert!(matches!(
        generate_squash_stretch_clip(&populated, &request()),
        Err(ProceduralError::DuplicateClip { .. })
    ));

    let mut invalid_zero = request();
    invalid_zero.amplitude = 0.0;
    invalid_zero.node = "missing".into();
    assert!(matches!(
        generate_squash_stretch_clip(&doc, &invalid_zero),
        Err(ProceduralError::UnknownNode { .. })
    ));

    assert_eq!(
        doc, before,
        "failed requests must leave the document unchanged"
    );
}
