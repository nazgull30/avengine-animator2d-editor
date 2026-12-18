use avengine_animator_runtime::{
    ContactWindow, DiagnosticIssue, IssueSeverity, JointAngleLimit, MAX_MOTION_ISSUES,
    MAX_MOTION_SAMPLES, MIN_MOTION_SAMPLES, MotionDiagnosticsError, MotionDiagnosticsRequest,
    MotionIssueKind, MotionIssueThresholds, diagnose_motion, rotation_limit_accepts,
};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintKind, Interpolation, NodeTransformTrack, SCHEMA_VERSION_V2,
    ScalarKey, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn base_document() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    let clip = &mut doc.clips[0];
    clip.mask = None;
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.events.clear();
    clip.transform_tracks.clear();
    doc.validate().expect("base document validates");
    doc
}

fn base_request(looping: bool) -> MotionDiagnosticsRequest {
    let _ = looping;
    MotionDiagnosticsRequest {
        clip: "idle".into(),
        pose: None,
        skin: "default".into(),
        sample_count: 11,
        contact_windows: vec![],
        joint_limits: vec![],
        stretch_tolerances: vec![],
        thresholds: MotionIssueThresholds::default(),
    }
}

fn translation_track(node: &str, keys: Vec<(f64, f64)>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: node.into(),
        translation: keys
            .into_iter()
            .map(|(time_s, x)| Vec2Key {
                time_s,
                value: Vec2::new(x, 0.0),
                interpolation: Interpolation::Linear,
            })
            .collect(),
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    }
}

fn body_translation_track(keys: Vec<(f64, f64)>) -> NodeTransformTrack {
    translation_track("body", keys)
}

fn doc_with_tracks(looping: bool, tracks: Vec<NodeTransformTrack>) -> AnimDocument {
    let mut doc = base_document();
    doc.clips[0].looping = looping;
    doc.clips[0].duration_s = 1.0;
    doc.clips[0].transform_tracks = tracks;
    doc.validate().expect("modified document validates");
    doc
}

fn doc_with_constant_arm_rotation(value: f64) -> AnimDocument {
    let mut doc = base_document();
    doc.clips[0].looping = false;
    doc.clips[0].duration_s = 1.0;
    doc.clips[0].transform_tracks = vec![NodeTransformTrack {
        node: "arm".into(),
        translation: vec![],
        rotation: vec![ScalarKey {
            time_s: 0.0,
            value,
            interpolation: Interpolation::Linear,
        }],
        scale: vec![],
        shear: Vec::new(),
    }];
    doc.validate().expect("constant rotation document validates");
    doc
}

fn doc_with_body_keys(looping: bool, keys: Vec<(f64, f64)>) -> AnimDocument {
    doc_with_tracks(looping, vec![body_translation_track(keys)])
}

fn rotation_limit(
    id: &str,
    node: &str,
    min_rad: f64,
    max_rad: f64,
    blend: f64,
    enabled: bool,
) -> Constraint {
    Constraint {
        id: id.into(),
        name: String::new(),
        enabled,
        blend,
        kind: ConstraintKind::RotationLimit {
            node: node.into(),
            min_rad,
            max_rad,
        },
    }
}

fn arm_rotation_track(keys: Vec<(f64, f64)>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: "arm".into(),
        translation: vec![],
        rotation: keys
            .into_iter()
            .map(|(time_s, value)| ScalarKey {
                time_s,
                value,
                interpolation: Interpolation::Linear,
            })
            .collect(),
        scale: vec![],
        shear: Vec::new(),
    }
}

fn v2_doc_with_arm_keys(keys: Vec<(f64, f64)>) -> AnimDocument {
    let mut doc = base_document();
    doc.schema_version = SCHEMA_VERSION_V2;
    doc.clips[0].looping = false;
    doc.clips[0].duration_s = 1.0;
    doc.clips[0].transform_tracks = vec![arm_rotation_track(keys)];
    doc
}

fn node_xy_track(node: &str, keys: Vec<(f64, Vec2)>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: node.into(),
        translation: keys
            .into_iter()
            .map(|(time_s, value)| Vec2Key {
                time_s,
                value,
                interpolation: Interpolation::Linear,
            })
            .collect(),
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    }
}

fn body_xy_track(keys: Vec<(f64, Vec2)>) -> NodeTransformTrack {
    node_xy_track("body", keys)
}

fn doc_with_body_xy_keys(looping: bool, keys: Vec<(f64, Vec2)>) -> AnimDocument {
    let mut doc = base_document();
    doc.clips[0].looping = looping;
    doc.clips[0].duration_s = 1.0;
    doc.clips[0].transform_tracks = vec![body_xy_track(keys)];
    doc.validate().expect("modified document validates");
    doc
}

fn scaled(scale: f64, x: f64, y: f64) -> Vec2 {
    Vec2::new(x * scale, y * scale)
}

/// L-shaped reference polyline: a single 90 degree corner exactly at 0.5 s.
fn corner_keys(scale: f64) -> Vec<(f64, Vec2)> {
    vec![
        (0.0, scaled(scale, 0.0, 0.0)),
        (0.5, scaled(scale, 1.0, 0.0)),
        (1.0, scaled(scale, 1.0, 1.0)),
    ]
}

/// Quarter-circle reference arc sampled at 65 uniform angles.
fn arc_keys(scale: f64) -> Vec<(f64, Vec2)> {
    (0..=64)
        .map(|index| {
            let fraction = index as f64 / 64.0;
            let angle = -std::f64::consts::FRAC_PI_2 + fraction * std::f64::consts::FRAC_PI_2;
            (fraction, scaled(scale, angle.cos(), angle.sin()))
        })
        .collect()
}

fn node<'a>(
    report: &'a avengine_animator_runtime::MotionDiagnosticsReport,
    id: &str,
) -> &'a avengine_animator_runtime::NodeMotionDiagnostic {
    report
        .nodes
        .iter()
        .find(|node| node.node.as_str() == id)
        .expect("node diagnostic present")
}

fn approx(left: f64, right: f64, epsilon: f64) {
    assert!(
        (left - right).abs() <= epsilon,
        "expected {right} but got {left} (eps {epsilon})"
    );
}

#[test]
fn continuous_and_broken_loops_compare_authored_end_before_wrapping() {
    let continuous = doc_with_body_keys(true, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    let request = base_request(true);
    let report = diagnose_motion(&continuous, &request).expect("continuous loop diagnoses");
    assert!(report.looping);
    let body = node(&report, "body");
    let gap = body.loop_gap.expect("looping clip reports loop gaps");
    approx(gap.local_translation_units, 0.0, 1e-12);
    approx(gap.world_translation_units, 0.0, 1e-12);
    approx(gap.local_rotation_rad, 0.0, 1e-12);
    assert!(body.velocity_peak_units_per_s > 0.0);

    // Authored end at duration_s is (2, 0), while start is (0, 0). If the end
    // were wrapped to 0 the gap would incorrectly vanish.
    let broken = doc_with_body_keys(true, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 2.0)]);
    let report = diagnose_motion(&broken, &request).expect("broken loop diagnoses");
    let body = node(&report, "body");
    let gap = body.loop_gap.expect("looping clip reports loop gaps");
    approx(gap.local_translation_units, 2.0, 1e-12);
    approx(gap.world_translation_units, 2.0, 1e-12);
    approx(gap.local_rotation_rad, 0.0, 1e-12);
    approx(gap.local_scale, 0.0, 1e-12);
    // The broken loop is still sampled through its authored timeline.
    approx(body.velocity_bounds_units_per_s.min_x, 2.0, 1e-12);
    assert!(body.velocity_bounds_units_per_s.max_x >= 2.0);
}

#[test]
fn non_looping_clip_reports_no_loop_gaps_and_known_peaks_bounds() {
    // Piecewise linear: 0 -> 1 at 0.5 s -> 0 at 1 s, sampled every 0.1 s.
    // Velocity is +2, 0 at the kink, then -2 units/s; the kink produces a
    // central second difference of -40 units/s^2 at t = 0.5 s.
    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    let report = diagnose_motion(&doc, &base_request(false)).expect("non-loop diagnoses");
    assert!(!report.looping);
    assert_eq!(report.duration_s, 1.0);
    assert_eq!(report.sample_count, 11);
    approx(report.sample_dt_s, 0.1, 1e-12);
    assert_eq!(report.samples_evaluated, 11);
    assert!(report.nodes.iter().all(|node| node.loop_gap.is_none()));

    let body = node(&report, "body");
    approx(body.velocity_peak_units_per_s, 2.0, 1e-12);
    assert!((0.0..=0.4).contains(&body.velocity_peak_time_s));
    approx(body.velocity_bounds_units_per_s.min_x, -2.0, 1e-12);
    approx(body.velocity_bounds_units_per_s.max_x, 2.0, 1e-12);
    approx(body.velocity_bounds_units_per_s.min_y, 0.0, 1e-12);
    approx(body.velocity_bounds_units_per_s.max_y, 0.0, 1e-12);
    approx(body.acceleration_peak_units_per_s2, 40.0, 1e-9);
    approx(body.acceleration_peak_time_s, 0.5, 1e-12);
    approx(body.acceleration_bounds_units_per_s2.min_x, -40.0, 1e-9);
    approx(body.acceleration_bounds_units_per_s2.max_x, 0.0, 1e-9);

    let root = node(&report, "root");
    approx(root.velocity_peak_units_per_s, 0.0, 1e-12);
    approx(root.acceleration_peak_units_per_s2, 0.0, 1e-12);
    approx(root.velocity_bounds_units_per_s.min_x, 0.0, 1e-12);
    approx(root.acceleration_bounds_units_per_s2.max_y, 0.0, 1e-12);
}

#[test]
fn path_turn_distinguishes_a_sharp_corner_from_a_smooth_arc_across_rates() {
    // Odd grids always sample the authored corner at exactly 0.5 s. The arc is
    // authored with 65 keys, so every tested grid also lands on arc keys.
    let sample_counts = [5_u32, 9, 17, 33, 65];
    for sample_count in sample_counts {
        let mut request = base_request(false);
        request.sample_count = sample_count;

        let corner = doc_with_body_xy_keys(false, corner_keys(1.0));
        let corner_report = diagnose_motion(&corner, &request).expect("corner diagnoses");
        let corner_turn = node(&corner_report, "body").path_turn;
        approx(corner_turn.max_turn_rad, std::f64::consts::FRAC_PI_2, 1e-9);
        approx(corner_turn.max_turn_time_s, 0.5, 1e-12);
        approx(
            corner_turn.total_turn_rad,
            std::f64::consts::FRAC_PI_2,
            1e-9,
        );
        approx(corner_turn.corner_ratio, 1.0, 1e-9);

        let arc = doc_with_body_xy_keys(false, arc_keys(1.0));
        let arc_report = diagnose_motion(&arc, &request).expect("arc diagnoses");
        let arc_turn = node(&arc_report, "body").path_turn;
        let steps = f64::from(sample_count - 1);
        let turns = f64::from(sample_count - 2);
        approx(
            arc_turn.max_turn_rad,
            std::f64::consts::FRAC_PI_2 / steps,
            1e-9,
        );
        // A turn needs an incoming and an outgoing displacement, so a smooth
        // traversal reports `sample_count - 2` turns, not `sample_count - 1`.
        approx(
            arc_turn.total_turn_rad,
            std::f64::consts::FRAC_PI_2 * turns / steps,
            1e-9,
        );
        approx(arc_turn.corner_ratio, 1.0 / turns, 1e-9);

        // The corner is one isolated sample-wide turn; the arc spreads the
        // same total turn over every step.
        assert!(arc_turn.max_turn_rad < corner_turn.max_turn_rad * 0.5);
        assert!(arc_turn.corner_ratio < 0.5);
    }
}

#[test]
fn path_turn_handles_straight_stationary_and_repeated_positions() {
    let straight = doc_with_body_xy_keys(
        false,
        vec![(0.0, scaled(1.0, 0.0, 0.0)), (1.0, scaled(1.0, 2.0, 1.0))],
    );
    let straight_report = diagnose_motion(&straight, &base_request(false)).expect("straight");
    let straight_turn = node(&straight_report, "body").path_turn;
    assert_eq!(straight_turn.max_turn_rad, 0.0);
    assert_eq!(straight_turn.total_turn_rad, 0.0);
    assert_eq!(straight_turn.corner_ratio, 0.0);
    assert_eq!(straight_turn.max_turn_time_s, 0.0);

    let stationary = doc_with_body_xy_keys(
        false,
        vec![
            (0.0, scaled(1.0, 0.5, -0.5)),
            (0.5, scaled(1.0, 0.5, -0.5)),
            (1.0, scaled(1.0, 0.5, -0.5)),
        ],
    );
    let stationary_report = diagnose_motion(&stationary, &base_request(false)).expect("stationary");
    let stationary_turn = node(&stationary_report, "body").path_turn;
    assert_eq!(stationary_turn.max_turn_rad, 0.0);
    assert_eq!(stationary_turn.total_turn_rad, 0.0);
    assert_eq!(stationary_turn.corner_ratio, 0.0);
    assert!(stationary_turn.max_turn_time_s.is_finite());

    // The corner position repeats at 0.4-0.6 s. Zero-length steps are skipped,
    // so the 90 degree turn is still measured once and stays finite.
    let repeated = doc_with_body_xy_keys(
        false,
        vec![
            (0.0, scaled(1.0, 0.0, 0.0)),
            (0.4, scaled(1.0, 1.0, 0.0)),
            (0.6, scaled(1.0, 1.0, 0.0)),
            (1.0, scaled(1.0, 1.0, 1.0)),
        ],
    );
    let repeated_report = diagnose_motion(&repeated, &base_request(false)).expect("repeated");
    let repeated_turn = node(&repeated_report, "body").path_turn;
    approx(
        repeated_turn.max_turn_rad,
        std::f64::consts::FRAC_PI_2,
        1e-9,
    );
    approx(
        repeated_turn.total_turn_rad,
        std::f64::consts::FRAC_PI_2,
        1e-9,
    );
    approx(repeated_turn.corner_ratio, 1.0, 1e-9);
    approx(repeated_turn.max_turn_time_s, 0.4, 1e-12);
}

#[test]
fn path_turn_is_invariant_under_uniform_scale_and_legacy_reports_parse() {
    let request = base_request(false);
    let unit_corner = doc_with_body_xy_keys(false, corner_keys(1.0));
    let scaled_corner = doc_with_body_xy_keys(false, corner_keys(7.0));
    let unit_turn = node(
        &diagnose_motion(&unit_corner, &request).expect("unit corner"),
        "body",
    )
    .path_turn;
    let scaled_turn = node(
        &diagnose_motion(&scaled_corner, &request).expect("scaled corner"),
        "body",
    )
    .path_turn;
    approx(scaled_turn.max_turn_rad, unit_turn.max_turn_rad, 1e-12);
    approx(scaled_turn.total_turn_rad, unit_turn.total_turn_rad, 1e-12);
    approx(scaled_turn.corner_ratio, unit_turn.corner_ratio, 1e-12);
    approx(
        scaled_turn.max_turn_time_s,
        unit_turn.max_turn_time_s,
        1e-12,
    );

    // A report written before path turns existed still parses; the optional
    // field defaults to a zero turn instead of failing `deny_unknown_fields`.
    let arc = doc_with_body_xy_keys(false, arc_keys(1.0));
    let report = diagnose_motion(&arc, &request).expect("arc report");
    let mut json = serde_json::to_value(&report).expect("report serializes");
    for node in json["nodes"].as_array_mut().expect("nodes array") {
        node.as_object_mut()
            .expect("node object")
            .remove("path_turn");
    }
    let restored: avengine_animator_runtime::MotionDiagnosticsReport =
        serde_json::from_value(json).expect("legacy report parses");
    assert!(
        restored
            .nodes
            .iter()
            .all(|node| node.path_turn == avengine_animator_runtime::PathTurnDiagnostic::default())
    );
}

#[test]
fn planted_contact_has_zero_slide_and_sliding_contact_reports_deviation() {
    let planted_doc = base_document();
    let mut planted_request = base_request(true);
    planted_request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: Some(0.0),
        target: None,
    }];
    let planted = diagnose_motion(&planted_doc, &planted_request).expect("planted contact");
    assert_eq!(planted.contacts.len(), 1);
    let contact = &planted.contacts[0];
    assert_eq!(contact.node, "body".into());
    assert_eq!(contact.window_index, 0);
    approx(contact.anchor_units.x, 0.0, 1e-12);
    approx(contact.anchor_units.y, 1.5, 1e-12);
    approx(contact.max_slide_units, 0.0, 1e-12);
    assert_eq!(contact.exceeds_tolerance, Some(false));

    // Linear slide 0 -> 3 rig units over 1 s; over [0, 0.5] the body slides
    // 1.5 units. An explicit root window stays planted because contacts are
    // chosen by node id, never inferred from names.
    let sliding_doc = doc_with_body_keys(false, vec![(0.0, 0.0), (1.0, 3.0)]);
    let mut sliding_request = base_request(false);
    sliding_request.contact_windows = vec![
        ContactWindow {
            node: "body".into(),
            start_s: 0.0,
            end_s: 0.5,
            max_slide_units: Some(0.5),
            target: None,
        },
        ContactWindow {
            node: "root".into(),
            start_s: 0.0,
            end_s: 0.5,
            max_slide_units: None,
            target: None,
        },
    ];
    let sliding = diagnose_motion(&sliding_doc, &sliding_request).expect("sliding contact");
    assert_eq!(sliding.samples_evaluated, 11 + 4);
    let body = &sliding.contacts[0];
    approx(body.max_slide_units, 1.5, 1e-12);
    approx(body.max_slide_time_s, 0.5, 1e-12);
    assert_eq!(body.exceeds_tolerance, Some(true));
    let root = &sliding.contacts[1];
    approx(root.max_slide_units, 0.0, 1e-12);
    assert_eq!(root.exceeds_tolerance, None);
}

#[test]
fn contact_displacement_reports_interval_endpoints_for_stationary_moving_and_returning_paths() {
    let mut request = base_request(false);
    request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: Some(0.0),
        target: None,
    }];

    let stationary = diagnose_motion(&base_document(), &request).expect("stationary contact");
    approx(stationary.contacts[0].displacement_units, 0.0, 0.0);
    approx(stationary.contacts[0].max_slide_units, 0.0, 0.0);

    // Moving path with non-grid endpoints: 0 -> 3 units over 1 s, so
    // [0.15, 0.85] displaces exactly 2.1 units.
    let moving_doc = doc_with_body_keys(false, vec![(0.0, 0.0), (1.0, 3.0)]);
    request.contact_windows[0].start_s = 0.15;
    request.contact_windows[0].end_s = 0.85;
    request.contact_windows[0].max_slide_units = None;
    let moving = diagnose_motion(&moving_doc, &request).expect("moving contact");
    let moving_contact = &moving.contacts[0];
    approx(moving_contact.displacement_units, 2.1, 1e-12);
    approx(moving_contact.max_slide_units, 2.1, 1e-12);
    approx(moving_contact.max_slide_time_s, 0.85, 1e-12);
    assert_eq!(
        moving,
        diagnose_motion(&moving_doc, &request).expect("deterministic repeat")
    );

    // A path that leaves the anchor and returns to it by the end of the
    // interval has zero displacement but still reports its excursion slide.
    let returning_doc = doc_with_body_keys(false, vec![(0.0, 0.0), (0.5, 3.0), (1.0, 0.0)]);
    request.contact_windows[0].start_s = 0.0;
    request.contact_windows[0].end_s = 1.0;
    let returning = diagnose_motion(&returning_doc, &request).expect("returning contact");
    let returning_contact = &returning.contacts[0];
    approx(returning_contact.displacement_units, 0.0, 1e-12);
    approx(returning_contact.max_slide_units, 3.0, 1e-12);
    approx(returning_contact.max_slide_time_s, 0.5, 1e-12);

    // Reports written before interval displacement existed still parse.
    let mut json = serde_json::to_value(&moving).expect("report serializes");
    json["contacts"][0]
        .as_object_mut()
        .expect("contact object")
        .remove("displacement_units");
    let restored: avengine_animator_runtime::MotionDiagnosticsReport =
        serde_json::from_value(json).expect("legacy report parses");
    approx(restored.contacts[0].displacement_units, 0.0, 0.0);
}

#[test]
fn moving_target_contact_distinguishes_moving_together_sliding_separation_and_combined() {
    // Moving together: body is a child of root, and root both translates and
    // rotates. Relative to root the body stays at its rest offset, so every
    // relative contact metric is zero despite large world motion.
    let mut root_track = node_xy_track(
        "root",
        vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))],
    );
    root_track.rotation = vec![
        ScalarKey {
            time_s: 0.0,
            value: 0.0,
            interpolation: Interpolation::Linear,
        },
        ScalarKey {
            time_s: 1.0,
            value: 0.5,
            interpolation: Interpolation::Linear,
        },
    ];
    let together = doc_with_tracks(false, vec![root_track]);
    let mut request = base_request(false);
    request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.1,
        end_s: 0.75,
        max_slide_units: Some(1e-9),
        target: Some("root".into()),
    }];
    let report = diagnose_motion(&together, &request).expect("moving together");
    let contact = &report.contacts[0];
    assert_eq!(contact.target, Some("root".into()));
    approx(contact.max_slide_units, 0.0, 1e-9);
    approx(contact.displacement_units, 0.0, 1e-9);
    approx(contact.max_separation_units, 0.0, 1e-9);
    approx(contact.max_tangential_slide_units, 0.0, 1e-9);
    assert_eq!(contact.exceeds_tolerance, Some(false));

    // Sliding: root translates 2 * t along x while body's local translation is
    // (3 * t, 1.5), so relative to root the body moves tangentially by 3 * t
    // along the initial horizontal tangent. Over [0, 0.5] that is 1.5 units.
    let sliding_doc = doc_with_tracks(
        false,
        vec![
            node_xy_track("root", vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))]),
            node_xy_track(
                "body",
                vec![(0.0, Vec2::new(0.0, 1.5)), (1.0, Vec2::new(3.0, 1.5))],
            ),
        ],
    );
    request.contact_windows[0] = ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: Some(1.0),
        target: Some("root".into()),
    };
    let sliding = diagnose_motion(&sliding_doc, &request).expect("sliding");
    let contact = &sliding.contacts[0];
    approx(contact.max_slide_units, 1.5, 1e-12);
    approx(contact.displacement_units, 1.5, 1e-12);
    approx(contact.max_separation_units, 0.0, 1e-12);
    approx(contact.max_tangential_slide_units, 1.5, 1e-12);
    approx(contact.max_tangential_slide_time_s, 0.5, 1e-12);
    assert_eq!(contact.exceeds_tolerance, Some(true));

    // Separation: body moves only along the initial target-to-node normal,
    // away from the also-moving root by 2 * t. Over [0, 0.5] that is 1.0.
    request.contact_windows[0].max_slide_units = Some(0.5);
    let separation_doc = doc_with_tracks(
        false,
        vec![
            node_xy_track("root", vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))]),
            node_xy_track(
                "body",
                vec![(0.0, Vec2::new(0.0, 1.5)), (1.0, Vec2::new(0.0, 3.5))],
            ),
        ],
    );
    let separation = diagnose_motion(&separation_doc, &request).expect("separation");
    let contact = &separation.contacts[0];
    approx(contact.max_slide_units, 1.0, 1e-12);
    approx(contact.displacement_units, 1.0, 1e-12);
    approx(contact.max_separation_units, 1.0, 1e-12);
    approx(contact.max_separation_time_s, 0.5, 1e-12);
    approx(contact.max_tangential_slide_units, 0.0, 1e-12);
    assert_eq!(contact.exceeds_tolerance, Some(true));

    // Combined: relative to the moving root the body moves (1.5, 1.0) over
    // [0, 0.5], separating by 1.0 and sliding tangentially by 1.5.
    let combined_doc = doc_with_tracks(
        false,
        vec![
            node_xy_track("root", vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))]),
            node_xy_track(
                "body",
                vec![(0.0, Vec2::new(0.0, 1.5)), (1.0, Vec2::new(3.0, 3.5))],
            ),
        ],
    );
    let combined = diagnose_motion(&combined_doc, &request).expect("combined");
    let contact = &combined.contacts[0];
    approx(contact.max_slide_units, 3.25_f64.sqrt(), 1e-12);
    approx(contact.displacement_units, 3.25_f64.sqrt(), 1e-12);
    approx(contact.max_separation_units, 1.0, 1e-12);
    approx(contact.max_tangential_slide_units, 1.5, 1e-12);
    approx(contact.max_separation_time_s, 0.5, 1e-12);
    approx(contact.max_tangential_slide_time_s, 0.5, 1e-12);
    assert_eq!(
        combined,
        diagnose_motion(&combined_doc, &request).expect("deterministic repeat")
    );

    // Older reports without the target fields still parse.
    let mut json = serde_json::to_value(&combined).expect("report serializes");
    for field in [
        "target",
        "max_separation_units",
        "max_separation_time_s",
        "max_tangential_slide_units",
        "max_tangential_slide_time_s",
    ] {
        json["contacts"][0]
            .as_object_mut()
            .expect("contact object")
            .remove(field);
    }
    let restored: avengine_animator_runtime::MotionDiagnosticsReport =
        serde_json::from_value(json).expect("legacy report parses");
    assert_eq!(restored.contacts[0].target, None);
    approx(restored.contacts[0].max_separation_units, 0.0, 0.0);
    approx(restored.contacts[0].max_tangential_slide_units, 0.0, 0.0);

    // An unknown target node is rejected before sampling.
    let mut invalid = request.clone();
    invalid.contact_windows[0].target = Some("missing".into());
    assert!(matches!(
        diagnose_motion(&combined_doc, &invalid).unwrap_err(),
        MotionDiagnosticsError::UnknownContactTarget { window_index: 0, .. }
    ));
}

#[test]
fn joint_angle_limit_violations_report_node_time_angle_and_deviation() {
    let mut doc = base_document();
    doc.clips[0].looping = false;
    doc.clips[0].duration_s = 1.0;
    doc.clips[0].transform_tracks = vec![NodeTransformTrack {
        node: "arm".into(),
        translation: vec![],
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: 0.5,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: vec![],
        shear: Vec::new(),
    }];
    doc.validate().unwrap();

    let mut request = base_request(false);
    request.joint_limits = vec![
        JointAngleLimit {
            node: "arm".into(),
            min_rad: -0.1,
            max_rad: 0.1,
        },
        JointAngleLimit {
            node: "body".into(),
            min_rad: -1.0,
            max_rad: 1.0,
        },
    ];
    let report = diagnose_motion(&doc, &request).expect("joint limits diagnose");
    let arm = &report.joint_limits[0];
    assert!(arm.violated);
    assert_eq!(arm.node, "arm".into());
    approx(arm.max_deviation_rad, 0.4, 1e-12);
    approx(arm.worst_time_s, 1.0, 1e-12);
    approx(arm.worst_angle_rad, 0.5, 1e-12);
    let body = &report.joint_limits[1];
    assert!(!body.violated);
    approx(body.max_deviation_rad, 0.0, 1e-12);
    approx(body.worst_angle_rad, 0.0, 1e-12);
}

#[test]
fn joint_angle_limits_include_their_exact_endpoints() {
    let doc = doc_with_constant_arm_rotation(0.5);
    for (min_rad, max_rad) in [(0.5, 1.0), (-1.0, 0.5), (0.5, 0.5)] {
        let mut request = base_request(false);
        request.joint_limits = vec![JointAngleLimit {
            node: "arm".into(),
            min_rad,
            max_rad,
        }];
        let report = diagnose_motion(&doc, &request).expect("joint limit diagnoses");
        let arm = &report.joint_limits[0];
        assert!(
            !arm.violated,
            "0.5 inside the inclusive {min_rad}..={max_rad} must not violate"
        );
        approx(arm.max_deviation_rad, 0.0, 0.0);
        approx(arm.worst_angle_rad, 0.5, 1e-12);
        approx(arm.worst_time_s, 0.0, 0.0);
        assert!(rotation_limit_accepts(min_rad, max_rad, 0.5));
    }
}

#[test]
fn joint_angle_limits_report_the_deviation_just_outside_each_endpoint() {
    let doc = doc_with_constant_arm_rotation(0.5);
    for (min_rad, max_rad, expected) in [
        (0.5 + 1e-9, 1.0, 1e-9),
        (-1.0, 0.5 - 1e-9, 1e-9),
        (0.0, 0.0, 0.5),
    ] {
        let mut request = base_request(false);
        request.joint_limits = vec![JointAngleLimit {
            node: "arm".into(),
            min_rad,
            max_rad,
        }];
        let report = diagnose_motion(&doc, &request).expect("joint limit diagnoses");
        let arm = &report.joint_limits[0];
        assert!(arm.violated, "0.5 outside {min_rad}..={max_rad} must violate");
        approx(arm.max_deviation_rad, expected, 1e-15);
        approx(arm.worst_angle_rad, 0.5, 1e-12);
        approx(arm.worst_time_s, 0.0, 0.0);
    }
}

/// Motion diagnostics deliberately compare raw authored local radians, while the
/// sampler clamp accepts any `2*pi`-equivalent inside the interval. A raw 6.2
/// is therefore reported as a violation even though the documented sampler
/// semantics treat it as `-0.083` inside `-0.1..=0.1`.
#[test]
fn joint_angle_limit_diagnostics_compare_raw_authored_angles() {
    let doc = doc_with_constant_arm_rotation(6.2);
    let mut request = base_request(false);
    request.joint_limits = vec![JointAngleLimit {
        node: "arm".into(),
        min_rad: -0.1,
        max_rad: 0.1,
    }];
    let report = diagnose_motion(&doc, &request).expect("joint limit diagnoses");
    let arm = &report.joint_limits[0];
    assert!(arm.violated);
    approx(arm.max_deviation_rad, 6.1, 1e-12);
    approx(arm.worst_angle_rad, 6.2, 0.0);
    assert!(rotation_limit_accepts(-0.1, 0.1, 6.2));
}

#[test]
fn authored_effective_rotation_limits_report_worst_frame_and_magnitude() {
    let mut doc = v2_doc_with_arm_keys(vec![(0.0, 0.0), (0.25, 0.5), (0.5, -0.3), (1.0, 0.05)]);
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", -0.1, 0.1, 1.0, true));
    doc.validate().expect("authored limit document validates");

    let mut request = base_request(false);
    request.sample_count = 5;
    let report = diagnose_motion(&doc, &request).expect("authored limits diagnose");
    assert_eq!(report.joint_limits.len(), 1);
    let arm = &report.joint_limits[0];
    assert_eq!(arm.node, "arm".into());
    approx(arm.limit_min_rad, -0.1, 0.0);
    approx(arm.limit_max_rad, 0.1, 0.0);
    assert!(arm.violated);
    approx(arm.max_deviation_rad, 0.4, 1e-12);
    approx(arm.worst_time_s, 0.25, 1e-12);
    approx(arm.worst_angle_rad, 0.5, 1e-12);
    assert_eq!(
        report,
        diagnose_motion(&doc, &request).expect("deterministic repeat")
    );
}

#[test]
fn authored_effective_rotation_limit_bounds_and_valid_motion_are_inclusive() {
    let inside = v2_doc_with_arm_keys(vec![(0.0, 0.3), (1.0, -0.3)]);
    let mut inside = inside;
    inside
        .constraints
        .push(rotation_limit("arm_limit", "arm", -0.5, 0.5, 1.0, true));
    inside.validate().expect("valid motion validates");
    let mut request = base_request(false);
    request.sample_count = 5;
    let report = diagnose_motion(&inside, &request).expect("valid motion diagnoses");
    let arm = &report.joint_limits[0];
    assert!(!arm.violated);
    approx(arm.max_deviation_rad, 0.0, 0.0);
    approx(arm.worst_time_s, 0.0, 0.0);
    approx(arm.worst_angle_rad, 0.3, 1e-12);

    for (min_rad, max_rad, expected) in [
        (0.5, 1.0, 0.0),
        (-1.0, 0.5, 0.0),
        (0.5 + 1e-9, 1.0, 1e-9),
        (-1.0, 0.5 - 1e-9, 1e-9),
    ] {
        let mut doc = doc_with_constant_arm_rotation(0.5);
        doc.schema_version = SCHEMA_VERSION_V2;
        doc.constraints
            .push(rotation_limit("arm_limit", "arm", min_rad, max_rad, 1.0, true));
        doc.validate().expect("bounds document validates");
        let report = diagnose_motion(&doc, &request).expect("bounds diagnose");
        let arm = &report.joint_limits[0];
        assert_eq!(arm.violated, expected > 0.0);
        approx(arm.max_deviation_rad, expected, 1e-15);
        approx(arm.worst_time_s, 0.0, 0.0);
    }
}

#[test]
fn authored_effective_rotation_limits_ignore_inactive_and_skipped_entries() {
    for constraint in [
        rotation_limit("arm_limit", "arm", -0.1, 0.1, 1.0, false),
        rotation_limit(
            "arm_limit",
            "arm",
            -std::f64::consts::PI,
            std::f64::consts::PI,
            1.0,
            true,
        ),
    ] {
        let mut doc = v2_doc_with_arm_keys(vec![(0.0, 0.5)]);
        doc.constraints.push(constraint);
        doc.validate().expect("inactive limit document validates");
        let mut request = base_request(false);
        request.sample_count = 3;
        let report = diagnose_motion(&doc, &request).expect("inactive limits diagnose");
        assert_eq!(report.joint_limits.len(), 1);
        let arm = &report.joint_limits[0];
        assert!(!arm.violated);
        approx(arm.max_deviation_rad, 0.0, 0.0);
    }
}

#[test]
fn authored_effective_rotation_limits_preserve_contact_sliding_diagnostics() {
    let mut doc = doc_with_body_keys(false, vec![(0.0, 0.0), (1.0, 2.0)]);
    doc.schema_version = SCHEMA_VERSION_V2;
    doc.clips[0].transform_tracks.push(arm_rotation_track(vec![(0.0, 0.5)]));
    doc.constraints
        .push(rotation_limit("arm_limit", "arm", -0.1, 0.1, 1.0, true));
    doc.validate().expect("combined document validates");

    let mut request = base_request(false);
    request.sample_count = 5;
    request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 1.0,
        max_slide_units: Some(0.5),
        target: None,
    }];
    let report = diagnose_motion(&doc, &request).expect("combined diagnostics");
    let contact = &report.contacts[0];
    approx(contact.max_slide_units, 2.0, 1e-12);
    approx(contact.max_slide_time_s, 1.0, 1e-12);
    assert_eq!(contact.exceeds_tolerance, Some(true));
    assert!(report.joint_limits[0].violated);
    approx(report.joint_limits[0].max_deviation_rad, 0.4, 1e-12);
}

#[test]
fn joint_angle_limit_reports_every_violating_sample_with_time_and_magnitude() {
    let doc = v2_doc_with_arm_keys(vec![
        (0.0, 0.5),
        (0.25, 0.25),
        (0.5, 0.0),
        (0.75, -0.3),
        (1.0, 0.05),
    ]);
    let mut request = base_request(false);
    request.sample_count = 5;
    request.joint_limits = vec![JointAngleLimit {
        node: "arm".into(),
        min_rad: -0.1,
        max_rad: 0.1,
    }];
    let report = diagnose_motion(&doc, &request).expect("explicit limit diagnoses");
    let arm = &report.joint_limits[0];
    assert_eq!(arm.constraint, None);
    assert!(arm.violated);
    approx(arm.max_deviation_rad, 0.4, 1e-12);
    approx(arm.worst_time_s, 0.0, 1e-12);
    assert_eq!(arm.violations.len(), 3);
    for (index, (time_s, angle, deviation)) in
        [(0.0, 0.5, 0.4), (0.25, 0.25, 0.15), (0.75, -0.3, 0.2)]
            .into_iter()
            .enumerate()
    {
        approx(arm.violations[index].time_s, time_s, 1e-12);
        approx(arm.violations[index].angle_rad, angle, 1e-12);
        approx(arm.violations[index].deviation_rad, deviation, 1e-12);
    }

    // Reports serialized before per-sample details existed still parse.
    let mut json = serde_json::to_value(&report).expect("report serializes");
    for row in json["joint_limits"].as_array_mut().expect("limit rows") {
        let row = row.as_object_mut().expect("limit object");
        row.remove("violations");
        row.remove("constraint");
    }
    let restored: avengine_animator_runtime::MotionDiagnosticsReport =
        serde_json::from_value(json).expect("legacy report parses");
    assert!(restored.joint_limits[0].violations.is_empty());
    assert_eq!(restored.joint_limits[0].constraint, None);
}

#[test]
fn stacked_rotation_limits_report_distinct_violations_and_preserve_moving_contacts() {
    let mut doc = doc_with_tracks(
        false,
        vec![
            node_xy_track("root", vec![(0.0, Vec2::new(0.0, 0.0)), (1.0, Vec2::new(2.0, 0.0))]),
            node_xy_track(
                "body",
                vec![(0.0, Vec2::new(0.0, 1.5)), (1.0, Vec2::new(3.0, 3.5))],
            ),
            arm_rotation_track(vec![
                (0.0, 0.0),
                (0.25, 0.4),
                (0.5, 0.0),
                (0.75, -0.3),
                (1.0, 0.0),
            ]),
        ],
    );
    doc.schema_version = SCHEMA_VERSION_V2;
    doc.constraints
        .push(rotation_limit("arm_first", "arm", -0.1, 0.1, 1.0, true));
    doc.constraints
        .push(rotation_limit("arm_second", "arm", -0.1, 0.1, 1.0, true));
    doc.validate().expect("stacked limit document validates");

    let mut request = base_request(false);
    request.sample_count = 5;
    request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: Some(0.5),
        target: Some("root".into()),
    }];
    let report = diagnose_motion(&doc, &request).expect("stacked diagnostics");
    assert_eq!(report.joint_limits.len(), 2);
    for (index, constraint) in ["arm_first", "arm_second"].into_iter().enumerate() {
        let row = &report.joint_limits[index];
        assert_eq!(row.constraint, Some(constraint.into()));
        assert!(row.violated);
        approx(row.max_deviation_rad, 0.3, 1e-12);
        approx(row.worst_time_s, 0.25, 1e-12);
        assert_eq!(row.violations.len(), 2);
        approx(row.violations[0].time_s, 0.25, 1e-12);
        approx(row.violations[0].deviation_rad, 0.3, 1e-12);
        approx(row.violations[1].time_s, 0.75, 1e-12);
        approx(row.violations[1].deviation_rad, 0.2, 1e-12);
    }

    let contact = &report.contacts[0];
    approx(contact.max_slide_units, 3.25_f64.sqrt(), 1e-12);
    approx(contact.max_separation_units, 1.0, 1e-12);
    approx(contact.max_tangential_slide_units, 1.5, 1e-12);
    approx(contact.max_separation_time_s, 0.5, 1e-12);
    approx(contact.max_tangential_slide_time_s, 0.5, 1e-12);
    assert_eq!(contact.exceeds_tolerance, Some(true));
    assert_eq!(
        report,
        diagnose_motion(&doc, &request).expect("deterministic repeat")
    );
}

#[test]
fn invalid_requests_are_rejected_explicitly() {
    let doc = base_document();

    let mut request = base_request(true);
    request.clip = "missing".into();
    assert_eq!(
        diagnose_motion(&doc, &request).unwrap_err(),
        MotionDiagnosticsError::UnknownClip {
            clip: "missing".into()
        }
    );

    let mut request = base_request(true);
    request.skin = "missing".into();
    assert_eq!(
        diagnose_motion(&doc, &request).unwrap_err(),
        MotionDiagnosticsError::UnknownSkin {
            skin: "missing".into()
        }
    );

    let mut request = base_request(true);
    request.pose = Some("missing".into());
    assert_eq!(
        diagnose_motion(&doc, &request).unwrap_err(),
        MotionDiagnosticsError::UnknownPose {
            pose: "missing".into()
        }
    );

    for bad_count in [0, MIN_MOTION_SAMPLES - 1, MAX_MOTION_SAMPLES + 1] {
        let mut request = base_request(true);
        request.sample_count = bad_count;
        assert_eq!(
            diagnose_motion(&doc, &request).unwrap_err(),
            MotionDiagnosticsError::InvalidSampleCount {
                sample_count: bad_count,
                min_samples: MIN_MOTION_SAMPLES,
                max_samples: MAX_MOTION_SAMPLES,
            }
        );
    }

    let mut bad_window = base_request(true);
    bad_window.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.6,
        end_s: 0.4,
        max_slide_units: None,
        target: None,
    }];
    assert!(matches!(
        diagnose_motion(&doc, &bad_window).unwrap_err(),
        MotionDiagnosticsError::InvalidContactWindow {
            window_index: 0,
            ..
        }
    ));
    bad_window.contact_windows[0].start_s = -0.1;
    bad_window.contact_windows[0].end_s = 0.5;
    assert!(matches!(
        diagnose_motion(&doc, &bad_window).unwrap_err(),
        MotionDiagnosticsError::InvalidContactWindow { .. }
    ));
    bad_window.contact_windows[0].start_s = 0.0;
    bad_window.contact_windows[0].end_s = 1.1;
    assert!(matches!(
        diagnose_motion(&doc, &bad_window).unwrap_err(),
        MotionDiagnosticsError::InvalidContactWindow { .. }
    ));
    bad_window.contact_windows[0].end_s = f64::NAN;
    assert!(matches!(
        diagnose_motion(&doc, &bad_window).unwrap_err(),
        MotionDiagnosticsError::InvalidContactWindow { .. }
    ));
    bad_window.contact_windows[0].start_s = 0.5;
    bad_window.contact_windows[0].end_s = 0.5;
    assert!(matches!(
        diagnose_motion(&doc, &bad_window).unwrap_err(),
        MotionDiagnosticsError::InvalidContactWindow { .. }
    ));
    bad_window.contact_windows[0].start_s = 0.0;
    bad_window.contact_windows[0].end_s = f64::INFINITY;
    assert!(matches!(
        diagnose_motion(&doc, &bad_window).unwrap_err(),
        MotionDiagnosticsError::InvalidContactWindow { .. }
    ));
    bad_window.contact_windows[0].end_s = 0.5;
    bad_window.contact_windows[0].max_slide_units = Some(-1.0);
    assert!(matches!(
        diagnose_motion(&doc, &bad_window).unwrap_err(),
        MotionDiagnosticsError::InvalidContactWindow { .. }
    ));
    bad_window.contact_windows[0].max_slide_units = None;
    bad_window.contact_windows[0].node = "missing".into();
    assert_eq!(
        diagnose_motion(&doc, &bad_window).unwrap_err(),
        MotionDiagnosticsError::UnknownContactNode {
            window_index: 0,
            node: "missing".into()
        }
    );

    let mut bad_limit = base_request(true);
    bad_limit.joint_limits = vec![JointAngleLimit {
        node: "missing".into(),
        min_rad: 0.0,
        max_rad: 1.0,
    }];
    assert_eq!(
        diagnose_motion(&doc, &bad_limit).unwrap_err(),
        MotionDiagnosticsError::UnknownJointLimitNode {
            limit_index: 0,
            node: "missing".into()
        }
    );
    bad_limit.joint_limits = vec![JointAngleLimit {
        node: "arm".into(),
        min_rad: 1.0,
        max_rad: -1.0,
    }];
    assert!(matches!(
        diagnose_motion(&doc, &bad_limit).unwrap_err(),
        MotionDiagnosticsError::InvalidJointLimit { .. }
    ));
    bad_limit.joint_limits = vec![
        JointAngleLimit {
            node: "arm".into(),
            min_rad: -1.0,
            max_rad: 1.0,
        },
        JointAngleLimit {
            node: "arm".into(),
            min_rad: -2.0,
            max_rad: 2.0,
        },
    ];
    assert_eq!(
        diagnose_motion(&doc, &bad_limit).unwrap_err(),
        MotionDiagnosticsError::DuplicateJointLimit { node: "arm".into() }
    );

    let mut budget = base_request(true);
    budget.sample_count = MAX_MOTION_SAMPLES;
    budget.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: None,
        target: None,
    }];
    assert_eq!(
        diagnose_motion(&doc, &budget).unwrap_err(),
        MotionDiagnosticsError::SampleBudgetExceeded {
            required_samples: MAX_MOTION_SAMPLES + 2,
            max_samples: MAX_MOTION_SAMPLES,
        }
    );

    let mut bad_duration = doc.clone();
    bad_duration.clips[0].duration_s = 0.0;
    let error = diagnose_motion(&bad_duration, &base_request(true)).unwrap_err();
    assert_eq!(
        error,
        MotionDiagnosticsError::InvalidDuration {
            clip: "idle".into(),
            duration_s: 0.0
        }
    );
    let json = serde_json::to_string(&error).unwrap();
    assert!(json.contains("\"kind\":\"invalid_duration\""));
    let roundtrip: MotionDiagnosticsError = serde_json::from_str(&json).unwrap();
    assert_eq!(roundtrip, error);
}

#[test]
fn sample_budget_limits_accept_boundaries_and_unchanged_input_roundtrips() {
    let doc = doc_with_body_keys(true, vec![(0.0, 0.0), (1.0, 1.0)]);
    let before = doc.clone();

    let mut min_request = base_request(true);
    min_request.sample_count = MIN_MOTION_SAMPLES;
    let min_report = diagnose_motion(&doc, &min_request).expect("minimum sample count accepted");
    assert_eq!(min_report.sample_count, MIN_MOTION_SAMPLES);
    assert_eq!(min_report.samples_evaluated, MIN_MOTION_SAMPLES);

    let mut max_request = base_request(true);
    max_request.sample_count = MAX_MOTION_SAMPLES;
    let max_report = diagnose_motion(&doc, &max_request).expect("maximum sample count accepted");
    assert_eq!(max_report.sample_count, MAX_MOTION_SAMPLES);
    assert_eq!(max_report.samples_evaluated, MAX_MOTION_SAMPLES);

    let full_request = base_request(true);
    let first = diagnose_motion(&doc, &full_request).expect("full report");
    let second = diagnose_motion(&doc, &full_request).expect("deterministic repeat");
    assert_eq!(first, second);
    assert_eq!(
        doc, before,
        "diagnostics must not mutate the input document"
    );
    assert!(doc.clips[0].looping, "input loop flag stays unchanged");

    let json = serde_json::to_string(&first).unwrap();
    let roundtrip: avengine_animator_runtime::MotionDiagnosticsReport =
        serde_json::from_str(&json).unwrap();
    assert_eq!(roundtrip.clip, first.clip);
    assert_eq!(roundtrip.looping, first.looping);
    assert_eq!(roundtrip.sample_count, first.sample_count);
    assert_eq!(roundtrip.nodes.len(), first.nodes.len());
    for (restored, original) in roundtrip.nodes.iter().zip(&first.nodes) {
        assert_eq!(restored.node, original.node);
        approx(
            restored.loop_gap.unwrap().world_translation_units,
            original.loop_gap.unwrap().world_translation_units,
            1e-12,
        );
        approx(
            restored.velocity_peak_units_per_s,
            original.velocity_peak_units_per_s,
            1e-12,
        );
    }
}

fn issue_kinds(
    report: &avengine_animator_runtime::MotionDiagnosticsReport,
) -> Vec<MotionIssueKind> {
    report.issues.iter().map(|issue| issue.kind).collect()
}

fn issues_for<'a>(
    report: &'a avengine_animator_runtime::MotionDiagnosticsReport,
    kind: MotionIssueKind,
    node_id: &str,
) -> Vec<&'a DiagnosticIssue> {
    report
        .issues
        .iter()
        .filter(|issue| issue.kind == kind && issue.node.as_str() == node_id)
        .collect()
}

#[test]
fn default_request_reports_no_issues_and_keeps_metric_rows() {
    // Piecewise linear motion above any plausible default, but no threshold is
    // configured, so nothing is reported.
    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    let report = diagnose_motion(&doc, &base_request(false)).expect("diagnoses");
    assert!(
        report.issues.is_empty(),
        "no configured threshold must not invent findings"
    );
    assert!(!report.truncated);
    // Metric rows and the sample budget stay exactly as before.
    assert_eq!(report.samples_evaluated, 11);
    let body = node(&report, "body");
    approx(body.velocity_peak_units_per_s, 2.0, 1e-12);
    approx(body.acceleration_peak_units_per_s2, 40.0, 1e-9);

    // A contact window without a tolerance is a measurement, never a finding.
    let mut request = base_request(false);
    request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: None,
        target: None,
    }];
    let sliding_only = diagnose_motion(&doc, &request).expect("measures slide");
    approx(sliding_only.contacts[0].max_slide_units, 1.0, 1e-12);
    assert!(sliding_only.issues.is_empty());
}

#[test]
fn explicit_contact_tolerance_reports_foot_slide_only_when_exceeded() {
    let sliding_doc = doc_with_body_keys(false, vec![(0.0, 0.0), (1.0, 3.0)]);
    let mut sliding_request = base_request(false);
    sliding_request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: Some(0.5),
        target: None,
    }];
    let sliding = diagnose_motion(&sliding_doc, &sliding_request).expect("sliding contact");
    assert_eq!(issue_kinds(&sliding), vec![MotionIssueKind::FootSlide]);
    let issue = &sliding.issues[0];
    assert_eq!(issue.kind, MotionIssueKind::FootSlide);
    assert_eq!(issue.severity, IssueSeverity::Error);
    assert_eq!(issue.node, "body".into());
    approx(issue.time_s, 0.5, 1e-12);
    approx(issue.value, 1.5, 1e-12);
    approx(issue.threshold, 0.5, 1e-12);
    assert!(!sliding.truncated);

    // A planted node inside its tolerance reports nothing.
    let mut planted_request = base_request(true);
    planted_request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: Some(0.0),
        target: None,
    }];
    let planted = diagnose_motion(&base_document(), &planted_request).expect("planted contact");
    assert_eq!(planted.contacts[0].exceeds_tolerance, Some(false));
    assert!(planted.issues.is_empty());

    // A looser tolerance still accepts the same authored slide.
    sliding_request.contact_windows[0].max_slide_units = Some(2.0);
    let accepted = diagnose_motion(&sliding_doc, &sliding_request).expect("accepted slide");
    assert!(accepted.issues.is_empty());
}

#[test]
fn rest_relative_segment_length_reports_joint_break() {
    let mut doc = base_document();
    doc.clips[0].looping = false;
    doc.clips[0].duration_s = 1.0;
    // The arm rests at (0.75, 0.25) in body space and slides to (1.25, 0.25),
    // so the body-to-arm segment stretches from 0.7906 to 1.2748 rig units.
    doc.clips[0].transform_tracks = vec![NodeTransformTrack {
        node: "arm".into(),
        translation: vec![
            Vec2Key {
                time_s: 0.0,
                value: Vec2::new(0.75, 0.25),
                interpolation: Interpolation::Linear,
            },
            Vec2Key {
                time_s: 1.0,
                value: Vec2::new(1.25, 0.25),
                interpolation: Interpolation::Linear,
            },
        ],
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    }];
    doc.validate().expect("arm slide validates");

    let rest_length = 0.75_f64.hypot(0.25);
    let stretched_length = 1.25_f64.hypot(0.25);
    let expected = stretched_length - rest_length;

    let mut request = base_request(false);
    request.thresholds = MotionIssueThresholds {
        joint_break_units: Some(0.25),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&doc, &request).expect("joint break diagnoses");
    let arm = issues_for(&report, MotionIssueKind::JointBreak, "arm");
    assert_eq!(arm.len(), 1);
    approx(arm[0].time_s, 1.0, 1e-12);
    approx(arm[0].value, expected, 1e-12);
    approx(arm[0].threshold, 0.25, 1e-12);
    assert_eq!(arm[0].severity, IssueSeverity::Warning);
    // Segments that keep their rest length stay silent.
    assert!(issues_for(&report, MotionIssueKind::JointBreak, "body").is_empty());
    assert!(issues_for(&report, MotionIssueKind::JointBreak, "ik_target").is_empty());

    // A limit above the actual stretch reports nothing.
    request.thresholds.joint_break_units = Some(1.0);
    let relaxed = diagnose_motion(&doc, &request).expect("relaxed limit diagnoses");
    assert!(relaxed.issues.is_empty());
}

#[test]
fn speed_and_rotation_spikes_report_the_measured_peak_time() {
    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    let mut request = base_request(false);
    request.thresholds = MotionIssueThresholds {
        speed_units_per_s: Some(1.0),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&doc, &request).expect("speed spike diagnoses");
    let body_issues = issues_for(&report, MotionIssueKind::SpeedSpike, "body");
    assert_eq!(body_issues.len(), 1);
    approx(body_issues[0].value, 2.0, 1e-12);
    approx(body_issues[0].threshold, 1.0, 1e-12);
    // The plateau is flat to within floating-point noise, so the finding
    // reports exactly the peak the metric row reports, inside the plateau.
    approx(
        body_issues[0].time_s,
        node(&report, "body").velocity_peak_time_s,
        0.0,
    );
    assert!((0.0..=0.4).contains(&body_issues[0].time_s));
    assert_eq!(body_issues[0].severity, IssueSeverity::Warning);
    // The static root never spikes.
    assert!(issues_for(&report, MotionIssueKind::SpeedSpike, "root").is_empty());

    // A quick 0 -> 1 rad flip between 0.45 s and 0.55 s: the central
    // difference peaks uniquely at 0.5 s (5 rad/s).
    let mut rotating = base_document();
    rotating.clips[0].looping = false;
    rotating.clips[0].duration_s = 1.0;
    rotating.clips[0].transform_tracks = vec![NodeTransformTrack {
        node: "arm".into(),
        translation: vec![],
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 0.45,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 0.55,
                value: 1.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: 1.0,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: vec![],
        shear: Vec::new(),
    }];
    rotating.validate().expect("rotation validates");

    let mut rotation_request = base_request(false);
    rotation_request.thresholds = MotionIssueThresholds {
        rotation_rad_per_s: Some(0.5),
        ..MotionIssueThresholds::default()
    };
    let rotation = diagnose_motion(&rotating, &rotation_request).expect("rotation spike diagnoses");
    let arm = issues_for(&rotation, MotionIssueKind::RotationSpike, "arm");
    assert_eq!(arm.len(), 1);
    approx(arm[0].value, 5.0, 1e-9);
    approx(arm[0].threshold, 0.5, 1e-12);
    approx(arm[0].time_s, 0.5, 1e-12);
    assert!(issues_for(&rotation, MotionIssueKind::RotationSpike, "body").is_empty());
}

#[test]
fn smooth_linear_motion_reports_no_jerk_spike() {
    // Constant world speed 3 units/s: acceleration and jerk are numerically
    // zero, so a smooth control cannot trip either spike kind.
    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (1.0, 3.0)]);
    let mut request = base_request(false);
    request.sample_count = 31;
    request.thresholds = MotionIssueThresholds {
        speed_units_per_s: Some(1.0),
        jerk_units_per_s3: Some(1e-6),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&doc, &request).expect("smooth motion diagnoses");
    let body = node(&report, "body");
    approx(body.velocity_peak_units_per_s, 3.0, 1e-9);
    approx(body.velocity_bounds_units_per_s.min_x, 3.0, 1e-9);
    approx(body.velocity_bounds_units_per_s.max_x, 3.0, 1e-9);
    assert!(
        body.acceleration_peak_units_per_s2 < 1e-9,
        "constant velocity must not accelerate: {}",
        body.acceleration_peak_units_per_s2
    );
    assert!(
        body.jerk_peak_units_per_s3 < 1e-9,
        "constant acceleration-free motion must not jerk: {}",
        body.jerk_peak_units_per_s3
    );
    approx(body.jerk_peak_time_s, 0.0, 1.0);
    // The smooth constant speed is still above its own speed limit.
    assert_eq!(
        issues_for(&report, MotionIssueKind::SpeedSpike, "body").len(),
        1
    );
    assert!(issues_for(&report, MotionIssueKind::JerkSpike, "body").is_empty());
}

#[test]
fn isolated_velocity_kink_reports_jerk_at_the_node_and_time() {
    // Piecewise linear 0 -> 1 at 0.5 s -> 0 at 1 s, sampled every 0.1 s. The
    // velocity kink at 0.5 s yields the single acceleration sample -40
    // units/s^2, so the jerk series has a two-lobe signature one grid step on
    // either side of the kink, each 40 / 0.2 = 200 rig units/s^3. Floating
    // rounding decides which equal-magnitude lobe wins, so the diagnostic is
    // asserted to land on the kink's neighbouring grid sample.
    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    let mut request = base_request(false);
    request.thresholds = MotionIssueThresholds {
        jerk_units_per_s3: Some(1.0),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&doc, &request).expect("kink diagnoses");
    let body = node(&report, "body");
    approx(body.jerk_peak_units_per_s3, 200.0, 1e-6);
    approx((body.jerk_peak_time_s - 0.5).abs(), 0.1, 1e-12);

    let jerk = issues_for(&report, MotionIssueKind::JerkSpike, "body");
    assert_eq!(jerk.len(), 1);
    assert_eq!(jerk[0].node, "body".into());
    approx(jerk[0].time_s, body.jerk_peak_time_s, 0.0);
    approx(jerk[0].value, body.jerk_peak_units_per_s3, 0.0);
    approx(jerk[0].threshold, 1.0, 1e-12);
    assert_eq!(jerk[0].severity, IssueSeverity::Warning);
    // The arm inherits the body trajectory, so it reports the same world jerk;
    // the root and the root-parented IK target stay still.
    let arm = issues_for(&report, MotionIssueKind::JerkSpike, "arm");
    assert_eq!(arm.len(), 1);
    approx(arm[0].time_s, body.jerk_peak_time_s, 0.0);
    approx(arm[0].value, body.jerk_peak_units_per_s3, 1e-9);
    for id in ["root", "ik_target"] {
        assert!(issues_for(&report, MotionIssueKind::JerkSpike, id).is_empty());
        approx(node(&report, id).jerk_peak_units_per_s3, 0.0, 1e-12);
    }

    // The limit compares strictly, so a threshold equal to the peak is met.
    request.thresholds.jerk_units_per_s3 = Some(body.jerk_peak_units_per_s3);
    let met = diagnose_motion(&doc, &request).expect("peak threshold diagnoses");
    assert!(met.issues.is_empty());
}

#[test]
fn jerk_spikes_are_located_per_node_in_time_order() {
    // Two independent moving joints with kinks at 0.3 s and 0.7 s. Both change
    // speed by 2 units/s, so both report the same peak magnitude at their own
    // one-grid-step-earlier time, and the report keeps them apart.
    let doc = doc_with_tracks(
        false,
        vec![
            translation_track("arm", vec![(0.0, 0.75), (0.3, 1.35), (1.0, 1.35)]),
            translation_track("ik_target", vec![(0.0, 0.0), (0.7, 1.4), (1.0, 1.4)]),
        ],
    );
    let mut request = base_request(false);
    request.thresholds = MotionIssueThresholds {
        jerk_units_per_s3: Some(1.0),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&doc, &request).expect("two kinks diagnose");
    let arm = issues_for(&report, MotionIssueKind::JerkSpike, "arm");
    let target = issues_for(&report, MotionIssueKind::JerkSpike, "ik_target");
    assert_eq!(arm.len(), 1);
    assert_eq!(target.len(), 1);
    // Each peak sits one grid step from its own kink, at 0.3 s and 0.7 s.
    approx((arm[0].time_s - 0.3).abs(), 0.1, 1e-12);
    approx((target[0].time_s - 0.7).abs(), 0.1, 1e-12);
    approx(arm[0].value, 100.0, 1e-6);
    approx(target[0].value, 100.0, 1e-6);
    approx(node(&report, "arm").jerk_peak_time_s, arm[0].time_s, 0.0);
    approx(
        node(&report, "ik_target").jerk_peak_time_s,
        target[0].time_s,
        0.0,
    );
    assert!(issues_for(&report, MotionIssueKind::JerkSpike, "body").is_empty());
    assert!(issues_for(&report, MotionIssueKind::JerkSpike, "root").is_empty());

    // Same kind, so the findings are ordered by their node timestamps and the
    // whole report repeats byte for byte.
    let jerk_issues: Vec<_> = report
        .issues
        .iter()
        .filter(|issue| issue.kind == MotionIssueKind::JerkSpike)
        .collect();
    assert_eq!(jerk_issues.len(), 2);
    assert_eq!(jerk_issues[0].node, "arm".into());
    assert_eq!(jerk_issues[1].node, "ik_target".into());
    let repeat = diagnose_motion(&doc, &request).expect("deterministic repeat");
    assert_eq!(report, repeat);
    assert_eq!(
        serde_json::to_string(&report).unwrap(),
        serde_json::to_string(&repeat).unwrap()
    );
}

#[test]
fn jerk_time_and_magnitude_follow_the_sample_grid() {
    // Refining the uniform grid lowers dt. The kink stays at 0.5 s, so the
    // measured jerk time moves one grid step earlier and the finite-difference
    // magnitude grows with 2 / dt^2 rig units per second cubed.
    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    for sample_count in [11_u32, 21, 41] {
        let mut request = base_request(false);
        request.sample_count = sample_count;
        let report = diagnose_motion(&doc, &request).expect("resampled kink diagnoses");
        let body = node(&report, "body");
        let dt = report.sample_dt_s;
        approx(dt, 1.0 / (f64::from(sample_count) - 1.0), 1e-15);
        // The peak lands on the kink's neighbouring grid sample either way.
        approx((body.jerk_peak_time_s - 0.5).abs(), dt, 1e-12);
        let expected = 2.0 / (dt * dt);
        assert!(
            (body.jerk_peak_units_per_s3 - expected).abs() / expected < 1e-9,
            "sample_count {sample_count}: expected {expected} rig/s^3, got {}",
            body.jerk_peak_units_per_s3
        );
    }
}

#[test]
fn jerk_needs_interior_samples_and_skips_the_timeline_edges() {
    // Three or four grid samples leave no second acceleration difference, so
    // jerk is reported as a zero peak at time 0 instead of an invented one.
    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    for sample_count in [MIN_MOTION_SAMPLES, 4] {
        let mut request = base_request(false);
        request.sample_count = sample_count;
        request.thresholds = MotionIssueThresholds {
            jerk_units_per_s3: Some(0.0),
            ..MotionIssueThresholds::default()
        };
        let report = diagnose_motion(&doc, &request).expect("short grid diagnoses");
        let body = node(&report, "body");
        approx(body.jerk_peak_units_per_s3, 0.0, 0.0);
        approx(body.jerk_peak_time_s, 0.0, 0.0);
        assert!(issues_for(&report, MotionIssueKind::JerkSpike, "body").is_empty());
    }

    // A kink at the last interior acceleration sample is still seen by the
    // jerk stencil one grid step earlier; jerk never reports a time outside
    // `[2 * dt, duration - 2 * dt]` because the ends have no central
    // acceleration sample.
    let edge = doc_with_body_keys(false, vec![(0.0, 0.0), (0.9, 1.0), (1.0, 1.0)]);
    let mut request = base_request(false);
    request.thresholds = MotionIssueThresholds {
        jerk_units_per_s3: Some(0.0),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&edge, &request).expect("edge kink diagnoses");
    let body = node(&report, "body");
    approx(body.acceleration_peak_time_s, 0.9, 1e-12);
    assert!(body.acceleration_peak_units_per_s2 > 1.0);
    approx(body.jerk_peak_time_s, 0.8, 1e-12);
    assert!(body.jerk_peak_units_per_s3 > 1.0);
    assert!((0.2..=0.8).contains(&body.jerk_peak_time_s));
    let edge_issues = issues_for(&report, MotionIssueKind::JerkSpike, "body");
    assert_eq!(edge_issues.len(), 1);
    approx(edge_issues[0].time_s, 0.8, 1e-12);
}

#[test]
fn loop_seam_reports_gap_and_velocity_mismatch_against_the_authored_end() {
    // Authored end is 1.0 while time 0 is 0.0 (gap 1.0), and the end interval
    // is flat while the start interval moves 2 units/s (mismatch 2 units/s).
    let doc = doc_with_body_keys(true, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 1.0)]);
    let mut request = base_request(true);
    request.thresholds = MotionIssueThresholds {
        loop_gap_units: Some(0.5),
        loop_velocity_units_per_s: Some(0.5),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&doc, &request).expect("loop seam diagnoses");
    let body = node(&report, "body");
    approx(
        body.loop_gap.expect("loop gap").world_translation_units,
        1.0,
        1e-12,
    );

    let gap = issues_for(&report, MotionIssueKind::LoopGap, "body");
    assert_eq!(gap.len(), 1);
    approx(gap[0].time_s, 0.0, 1e-12);
    approx(gap[0].value, 1.0, 1e-12);
    approx(gap[0].threshold, 0.5, 1e-12);

    let seam = issues_for(&report, MotionIssueKind::LoopVelocity, "body");
    assert_eq!(seam.len(), 1);
    approx(seam[0].time_s, 0.0, 1e-12);
    approx(seam[0].value, 2.0, 1e-12);
    approx(seam[0].threshold, 0.5, 1e-12);
    // The static root has no seam mismatch.
    assert!(issues_for(&report, MotionIssueKind::LoopVelocity, "root").is_empty());
    assert!(issues_for(&report, MotionIssueKind::LoopGap, "root").is_empty());

    // A non-looping clip has no seam, so the same thresholds stay silent.
    let one_shot = doc_with_body_keys(false, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 1.0)]);
    let one_shot_report = diagnose_motion(&one_shot, &request).expect("one-shot diagnoses");
    assert!(!one_shot_report.looping);
    assert!(one_shot_report.issues.is_empty());
}

#[test]
fn loop_seam_separates_seamless_pose_jump_and_velocity_only_jump() {
    // Seamless at the 5-sample grid: the authored end at (0, 0) matches time 0
    // and the two endpoint segments share the same +4 units/s slope.
    let seamless = doc_with_body_keys(
        true,
        vec![(0.0, 0.0), (0.25, 1.0), (0.75, -1.0), (1.0, 0.0)],
    );
    let mut seamless_request = base_request(true);
    seamless_request.sample_count = 5;
    seamless_request.thresholds = MotionIssueThresholds {
        loop_gap_units: Some(0.0),
        loop_velocity_units_per_s: Some(1e-12),
        ..MotionIssueThresholds::default()
    };
    let seamless_report = diagnose_motion(&seamless, &seamless_request).expect("seamless loop");
    let seamless_body = node(&seamless_report, "body");
    approx(
        seamless_body
            .loop_gap
            .expect("looping clip reports gap")
            .world_translation_units,
        0.0,
        1e-12,
    );
    assert!(seamless_report.issues.is_empty());

    // Authored end differs in pose only: the seam reports a loop_gap but the
    // steady one-sided velocities match, so no loop_velocity finding appears.
    let pose_jump = doc_with_body_keys(true, vec![(0.0, 0.0), (1.0, 3.0)]);
    let mut pose_request = base_request(true);
    pose_request.thresholds = MotionIssueThresholds {
        loop_gap_units: Some(0.5),
        loop_velocity_units_per_s: Some(0.5),
        ..MotionIssueThresholds::default()
    };
    let pose_report = diagnose_motion(&pose_jump, &pose_request).expect("pose jump loop");
    let pose_gaps = issues_for(&pose_report, MotionIssueKind::LoopGap, "body");
    assert_eq!(pose_gaps.len(), 1);
    approx(pose_gaps[0].value, 3.0, 1e-12);
    assert!(issues_for(&pose_report, MotionIssueKind::LoopVelocity, "body").is_empty());

    // Speed-only seam: the authored end equals time 0, so the pose gap is zero
    // while the endpoint velocity vectors differ by 4 units/s.
    let velocity_jump = doc_with_body_keys(true, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    let mut velocity_request = base_request(true);
    velocity_request.thresholds = MotionIssueThresholds {
        loop_gap_units: Some(0.0),
        loop_velocity_units_per_s: Some(3.5),
        ..MotionIssueThresholds::default()
    };
    let velocity_report =
        diagnose_motion(&velocity_jump, &velocity_request).expect("velocity jump loop");
    let velocity_body = node(&velocity_report, "body");
    approx(
        velocity_body
            .loop_gap
            .expect("looping clip reports gap")
            .world_translation_units,
        0.0,
        1e-12,
    );
    let seam = issues_for(&velocity_report, MotionIssueKind::LoopVelocity, "body");
    assert_eq!(seam.len(), 1);
    approx(seam[0].time_s, 0.0, 1e-12);
    approx(seam[0].value, 4.0, 1e-12);
    approx(seam[0].threshold, 3.5, 1e-12);
    assert!(issues_for(&velocity_report, MotionIssueKind::LoopGap, "body").is_empty());
}

#[test]
fn loop_rotation_gap_wraps_by_shortest_arc_and_minimum_grid_is_deterministic() {
    // A full turn ends at the same orientation as time 0 despite the raw end
    // angle being one whole turn away.
    let mut full_turn = base_document();
    full_turn.clips[0].looping = true;
    full_turn.clips[0].duration_s = 1.0;
    full_turn.clips[0].transform_tracks = vec![NodeTransformTrack {
        node: "arm".into(),
        translation: vec![],
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: std::f64::consts::TAU,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: vec![],
        shear: Vec::new(),
    }];
    full_turn.validate().expect("full turn validates");
    let mut request = base_request(true);
    request.thresholds = MotionIssueThresholds {
        loop_gap_units: Some(0.0),
        loop_velocity_units_per_s: Some(0.0),
        rotation_rad_per_s: Some(std::f64::consts::TAU + 0.5),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&full_turn, &request).expect("wrapped rotation loop");
    let arm_gap = node(&report, "arm").loop_gap.expect("looping gap");
    approx(arm_gap.local_rotation_rad, 0.0, 1e-12);
    approx(arm_gap.world_rotation_rad, 0.0, 1e-12);
    assert!(
        issues_for(&report, MotionIssueKind::RotationSpike, "arm").is_empty(),
        "constant wrapped angular speed must not fake a seam spike above its real rate"
    );
    assert!(report.issues.is_empty());

    // A real orientation change is still visible as a pose gap even when the
    // node origin stays fixed.
    let mut rotation_jump = base_document();
    rotation_jump.clips[0].looping = true;
    rotation_jump.clips[0].duration_s = 1.0;
    rotation_jump.clips[0].transform_tracks = vec![NodeTransformTrack {
        node: "arm".into(),
        translation: vec![],
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: std::f64::consts::FRAC_PI_2,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: vec![],
        shear: Vec::new(),
    }];
    rotation_jump
        .validate()
        .expect("rotation jump validates");
    let jumped = diagnose_motion(&rotation_jump, &base_request(true)).expect("rotation jump");
    let jumped_gap = node(&jumped, "arm").loop_gap.expect("looping gap");
    approx(jumped_gap.local_rotation_rad, std::f64::consts::FRAC_PI_2, 1e-12);
    approx(jumped_gap.world_rotation_rad, std::f64::consts::FRAC_PI_2, 1e-12);
    approx(jumped_gap.world_translation_units, 0.0, 1e-12);

    // Across +pi/-pi the shortest arc is 0.2 rad, not almost a full turn.
    let mut across_branch = base_document();
    across_branch.clips[0].looping = true;
    across_branch.clips[0].duration_s = 1.0;
    across_branch.clips[0].transform_tracks = vec![NodeTransformTrack {
        node: "arm".into(),
        translation: vec![],
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: std::f64::consts::PI - 0.1,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: -std::f64::consts::PI + 0.1,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: vec![],
        shear: Vec::new(),
    }];
    across_branch
        .validate()
        .expect("branch-crossing rotation validates");
    let crossed = diagnose_motion(&across_branch, &base_request(true)).expect("crossed rotation");
    let crossed_gap = node(&crossed, "arm").loop_gap.expect("looping gap");
    approx(crossed_gap.local_rotation_rad, 0.2, 1e-12);
    approx(crossed_gap.world_rotation_rad, 0.2, 1e-12);

    // The minimum three-sample grid still measures the authored seam and the
    // endpoint velocities, and repeating the request is byte-identical.
    let short = doc_with_body_keys(true, vec![(0.0, 0.0), (0.5, 1.0), (1.0, 0.0)]);
    let mut short_request = base_request(true);
    short_request.sample_count = MIN_MOTION_SAMPLES;
    short_request.thresholds = MotionIssueThresholds {
        loop_gap_units: Some(0.0),
        loop_velocity_units_per_s: Some(3.5),
        ..MotionIssueThresholds::default()
    };
    let first = diagnose_motion(&short, &short_request).expect("short loop");
    let second = diagnose_motion(&short, &short_request).expect("short loop repeat");
    assert_eq!(first, second);
    assert_eq!(
        serde_json::to_string(&first).unwrap(),
        serde_json::to_string(&second).unwrap()
    );
    approx(first.sample_dt_s, 0.5, 1e-12);
    approx(
        node(&first, "body")
            .loop_gap
            .expect("looping gap")
            .world_translation_units,
        0.0,
        1e-12,
    );
    let short_seam = issues_for(&first, MotionIssueKind::LoopVelocity, "body");
    assert_eq!(short_seam.len(), 1);
    approx(short_seam[0].value, 4.0, 1e-12);
    assert!(issues_for(&first, MotionIssueKind::LoopGap, "body").is_empty());
}

#[test]
fn floor_tests_need_an_explicit_floor_and_explicit_nodes() {
    let doc = base_document();
    // The body rests at world Y 1.5.
    let mut request = base_request(true);
    request.thresholds = MotionIssueThresholds {
        ground_y_units: Some(1.6),
        ground_nodes: vec!["body".into()],
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&doc, &request).expect("floor diagnoses");
    let body = issues_for(&report, MotionIssueKind::GroundPenetration, "body");
    assert_eq!(body.len(), 1);
    approx(body[0].value, 1.5, 1e-12);
    approx(body[0].threshold, 1.6, 1e-12);
    approx(body[0].time_s, 0.0, 1e-12);
    assert_eq!(body[0].severity, IssueSeverity::Error);

    // A floor without listed nodes never guesses which nodes are feet.
    request.thresholds.ground_nodes.clear();
    let unlisted = diagnose_motion(&doc, &request).expect("floor without nodes");
    assert!(unlisted.issues.is_empty());

    // Nodes above the floor are fine.
    request.thresholds.ground_nodes = vec!["body".into()];
    request.thresholds.ground_y_units = Some(1.0);
    let above = diagnose_motion(&doc, &request).expect("floor below the body");
    assert!(above.issues.is_empty());

    // Nodes without a floor are rejected rather than silently ignored.
    request.thresholds.ground_y_units = None;
    assert_eq!(
        diagnose_motion(&doc, &request).unwrap_err(),
        MotionDiagnosticsError::InvalidIssueThreshold {
            field: "ground_y_units".to_owned(),
            reason: "required when ground_nodes requests a floor test".to_owned(),
        }
    );

    request.thresholds.ground_y_units = Some(1.6);
    request.thresholds.ground_nodes = vec!["missing".into()];
    assert_eq!(
        diagnose_motion(&doc, &request).unwrap_err(),
        MotionDiagnosticsError::UnknownGroundNode {
            node: "missing".into()
        }
    );
}

#[test]
fn floor_levels_accept_any_finite_signed_world_y() {
    // Y is up, so a floor below the origin is a negative world Y. Push the body
    // to a negative world Y with a -5 unit local translation and check both
    // sides of the threshold.
    let mut doc = doc_with_body_keys(false, vec![(0.0, 0.0), (1.0, 0.0)]);
    for key in &mut doc.clips[0].transform_tracks[0].translation {
        key.value = Vec2::new(0.0, -5.0);
    }
    doc.validate().expect("shifted document validates");

    let mut request = base_request(false);
    request.thresholds = MotionIssueThresholds {
        ground_y_units: Some(-2.0),
        ground_nodes: vec!["body".into()],
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&doc, &request).expect("negative floor diagnoses");
    let body = issues_for(&report, MotionIssueKind::GroundPenetration, "body");
    assert_eq!(body.len(), 1, "negative floor must flag a lower Y");
    assert!(
        body[0].value < 0.0,
        "the shifted body must sit at a negative world Y: {}",
        body[0].value
    );
    approx(body[0].threshold, -2.0, 1e-12);
    assert_eq!(body[0].severity, IssueSeverity::Error);
    let lowest = body[0].value;

    // One unit lower the same node is above the floor and stays silent.
    request.thresholds.ground_y_units = Some(lowest - 1.0);
    let below = diagnose_motion(&doc, &request).expect("floor under the body");
    assert!(below.issues.is_empty());

    // One unit higher the identical node is flagged: only the sign of the floor
    // changed, not the comparison direction.
    request.thresholds.ground_y_units = Some(lowest + 1.0);
    let above = diagnose_motion(&doc, &request).expect("floor over the body");
    let flagged = issues_for(&above, MotionIssueKind::GroundPenetration, "body");
    assert_eq!(flagged.len(), 1);
    approx(flagged[0].value, lowest, 1e-12);

    // Zero and positive floors keep their previous meaning.
    for floor in [0.0, 1.6] {
        request.thresholds.ground_y_units = Some(floor);
        let old = diagnose_motion(&doc, &request).expect("non-negative floor");
        let old_body = issues_for(&old, MotionIssueKind::GroundPenetration, "body");
        assert_eq!(
            old_body.len(),
            usize::from(lowest < floor),
            "floor {floor} keeps flagging a lower Y"
        );
        if let Some(issue) = old_body.first() {
            approx(issue.threshold, floor, 1e-12);
        }
    }
}

#[test]
fn issues_are_bounded_ordered_and_flag_truncation() {
    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (1.0, 3.0)]);
    let mut request = base_request(false);
    request.contact_windows = (0..80)
        .map(|_| ContactWindow {
            node: "body".into(),
            start_s: 0.0,
            end_s: 0.5,
            max_slide_units: Some(0.0),
            target: None,
        })
        .collect();
    let report = diagnose_motion(&doc, &request).expect("eighty sliding contacts");
    assert_eq!(report.issues.len(), MAX_MOTION_ISSUES);
    assert!(report.truncated);
    // The budget is unchanged: grid samples plus two evaluations per window.
    assert_eq!(report.samples_evaluated, 11 + 2 * 80);
    // Deterministic and ordered by kind, time, node.
    let repeat = diagnose_motion(&doc, &request).expect("deterministic repeat");
    assert_eq!(report, repeat);
    for pair in report.issues.windows(2) {
        let ordering = pair[0]
            .kind
            .cmp(&pair[1].kind)
            .then_with(|| pair[0].time_s.total_cmp(&pair[1].time_s))
            .then_with(|| pair[0].node.as_str().cmp(pair[1].node.as_str()));
        assert!(
            ordering.is_le(),
            "issues must stay deterministically ordered"
        );
    }
    assert!(
        report
            .issues
            .iter()
            .all(|issue| issue.kind == MotionIssueKind::FootSlide)
    );

    // Below the cap the flag stays false.
    request.contact_windows.truncate(2);
    let bounded = diagnose_motion(&doc, &request).expect("two sliding contacts");
    assert_eq!(bounded.issues.len(), 2);
    assert!(!bounded.truncated);
}

#[test]
fn invalid_issue_thresholds_are_rejected_explicitly() {
    let doc = base_document();
    let mut request = base_request(true);

    for (field, thresholds) in [
        (
            "joint_break_units",
            MotionIssueThresholds {
                joint_break_units: Some(-1.0),
                ..MotionIssueThresholds::default()
            },
        ),
        (
            "loop_gap_units",
            MotionIssueThresholds {
                loop_gap_units: Some(f64::NAN),
                ..MotionIssueThresholds::default()
            },
        ),
        (
            "loop_velocity_units_per_s",
            MotionIssueThresholds {
                loop_velocity_units_per_s: Some(f64::INFINITY),
                ..MotionIssueThresholds::default()
            },
        ),
        (
            "speed_units_per_s",
            MotionIssueThresholds {
                speed_units_per_s: Some(-0.5),
                ..MotionIssueThresholds::default()
            },
        ),
        (
            "rotation_rad_per_s",
            MotionIssueThresholds {
                rotation_rad_per_s: Some(f64::NAN),
                ..MotionIssueThresholds::default()
            },
        ),
        (
            "jerk_units_per_s3",
            MotionIssueThresholds {
                jerk_units_per_s3: Some(-1.0),
                ..MotionIssueThresholds::default()
            },
        ),
    ] {
        request.thresholds = thresholds;
        match diagnose_motion(&doc, &request).unwrap_err() {
            MotionDiagnosticsError::InvalidIssueThreshold {
                field: reported, ..
            } => {
                assert_eq!(reported, field)
            }
            other => panic!("unexpected error for {field}: {other:?}"),
        }
    }

    // The floor is a signed world coordinate, so only non-finite values are
    // rejected; a negative floor is a floor below the origin.
    for value in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        request.thresholds = MotionIssueThresholds {
            ground_y_units: Some(value),
            ..MotionIssueThresholds::default()
        };
        assert_eq!(
            diagnose_motion(&doc, &request).unwrap_err(),
            MotionDiagnosticsError::InvalidIssueThreshold {
                field: "ground_y_units".to_owned(),
                reason: "must be finite".to_owned(),
            },
            "floor {value} must be rejected"
        );
    }

    // Zero is a valid hard limit.
    request.thresholds = MotionIssueThresholds {
        speed_units_per_s: Some(0.0),
        rotation_rad_per_s: Some(0.0),
        ..MotionIssueThresholds::default()
    };
    let report = diagnose_motion(&base_document(), &request).expect("zero limits diagnose");
    assert!(!report.truncated);
}

#[test]
fn issue_thresholds_stay_optional_in_json_and_reports_roundtrip() {
    // A request written before issue thresholds existed still parses.
    let legacy = r#"{"clip":"idle","pose":null,"skin":"default","sample_count":11,"contact_windows":[],"joint_limits":[]}"#;
    let parsed: MotionDiagnosticsRequest = serde_json::from_str(legacy).expect("legacy request");
    assert_eq!(parsed.thresholds, MotionIssueThresholds::default());

    let doc = doc_with_body_keys(false, vec![(0.0, 0.0), (1.0, 3.0)]);
    let mut request = parsed;
    request.contact_windows = vec![ContactWindow {
        node: "body".into(),
        start_s: 0.0,
        end_s: 0.5,
        max_slide_units: Some(0.5),
        target: None,
    }];
    let report = diagnose_motion(&doc, &request).expect("report with one issue");
    let json = serde_json::to_value(&report).unwrap();
    assert_eq!(json["issues"][0]["kind"], "foot_slide");
    assert_eq!(json["issues"][0]["severity"], "error");
    assert_eq!(json["truncated"], false);
    // Exact finding shape handed to the editor, MCP and WASM JSON consumers.
    assert_eq!(
        json["issues"][0],
        serde_json::json!({
            "kind": "foot_slide",
            "severity": "error",
            "node": "body",
            "time_s": 0.5,
            "value": 1.5,
            "threshold": 0.5,
        })
    );
    let roundtrip: avengine_animator_runtime::MotionDiagnosticsReport =
        serde_json::from_value(json.clone()).unwrap();
    assert_eq!(roundtrip, report);

    // A report serialized before the issue and jerk fields existed still
    // parses, with zeroed jerk metrics.
    let mut legacy_report = json;
    let object = legacy_report.as_object_mut().unwrap();
    object.remove("issues");
    object.remove("truncated");
    if let Some(nodes) = object
        .get_mut("nodes")
        .and_then(|nodes| nodes.as_array_mut())
    {
        for node in nodes {
            let node = node.as_object_mut().unwrap();
            node.remove("jerk_peak_units_per_s3");
            node.remove("jerk_peak_time_s");
        }
    }
    let restored: avengine_animator_runtime::MotionDiagnosticsReport =
        serde_json::from_value(legacy_report).unwrap();
    assert!(restored.issues.is_empty());
    assert!(!restored.truncated);
    for node in &restored.nodes {
        approx(node.jerk_peak_units_per_s3, 0.0, 0.0);
        approx(node.jerk_peak_time_s, 0.0, 0.0);
    }
}
