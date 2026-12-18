//! Contract tests for the standalone additive pose-angle modifier preset.

use avengine_animator_runtime::{
    ANGLE_MODIFIER_MAX_FADE_FRACTION, ANGLE_MODIFIER_VERSION, AngleJoint, AngleModifierError,
    AngleModifierPreset, Sample, SampleAngleError, SampleRequest, angle_fade_factor,
    resolve_angle_offsets, resolve_angle_offsets_at_time, sample, sample_angle_modifier,
};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintKind, NodeId, Transform2d, Vec2,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates")
}

fn fixture_without_constraints() -> AnimDocument {
    let mut doc = fixture();
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    doc.validate().expect("disabled constraints still validate");
    doc
}

/// Fixture plus a second clip `wave` that is a byte copy of `idle`.
fn fixture_with_second_clip() -> AnimDocument {
    let mut doc = fixture_without_constraints();
    let mut wave = doc.clips[0].clone();
    wave.id = "wave".into();
    wave.name = "Wave".into();
    doc.clips.push(wave);
    doc.validate().expect("second clip still validates");
    doc
}

fn req(clip: &str, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: Some(clip.into()),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn preset(clip: &str, joints: Vec<AngleJoint>) -> AngleModifierPreset {
    AngleModifierPreset {
        version: ANGLE_MODIFIER_VERSION,
        clip: clip.into(),
        fade_fraction: None,
        joints,
    }
}

fn faded_preset(clip: &str, fade_fraction: f64, joints: Vec<AngleJoint>) -> AngleModifierPreset {
    AngleModifierPreset {
        fade_fraction: Some(fade_fraction),
        ..preset(clip, joints)
    }
}

fn smoothstep(t: f64) -> f64 {
    t * t * (3.0 - 2.0 * t)
}

fn delta_deg(modified: &Sample, base: &Sample, id: &str) -> f64 {
    (rotation(modified, id) - rotation(base, id)).to_degrees()
}

fn joint(node: &str, weight: f64, min_deg: f64, max_deg: f64) -> AngleJoint {
    AngleJoint {
        node: node.into(),
        weight,
        min_deg,
        max_deg,
    }
}

fn rotation(sample: &Sample, id: &str) -> f64 {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
        .local
        .rotation_rad
}

fn approx(left: f64, right: f64) {
    assert!(
        (left - right).abs() <= 1e-12,
        "expected {right} but got {left}"
    );
}

fn modifier(error: SampleAngleError) -> AngleModifierError {
    match error {
        SampleAngleError::Modifier(error) => error,
        SampleAngleError::Sample(error) => panic!("expected modifier error, got sample {error:?}"),
    }
}

#[test]
fn zero_angle_and_other_clip_are_bit_identical_to_the_ordinary_sample() {
    let doc = fixture();
    let arm_preset = preset("idle", vec![joint("arm", 1.0, -30.0, 30.0)]);

    for time_s in [0.0, 0.2, 0.4, 0.8] {
        let request = req("idle", time_s);
        let ordinary = sample(&doc, &request).expect("ordinary sample");
        let neutral =
            sample_angle_modifier(&doc, &request, &arm_preset, 0.0).expect("neutral modifier");
        assert_eq!(ordinary, neutral, "zero angle must be neutral at {time_s}");
        assert_eq!(
            serde_json::to_string(&ordinary).unwrap(),
            serde_json::to_string(&neutral).unwrap(),
            "zero angle envelope must serialize identically at {time_s}"
        );
    }

    // An empty joint list is neutral for any finite angle on its own clip.
    let empty = preset("idle", Vec::new());
    let request = req("idle", 0.3);
    assert_eq!(
        sample(&doc, &request).unwrap(),
        sample_angle_modifier(&doc, &request, &empty, 90.0).unwrap()
    );

    // A different sampled clip is neutral even with a non-zero angle.
    let two_clips = fixture_with_second_clip();
    let wave = req("wave", 0.3);
    let idle_preset = preset("idle", vec![joint("arm", 1.0, -180.0, 180.0)]);
    assert_eq!(
        sample(&two_clips, &wave).unwrap(),
        sample_angle_modifier(&two_clips, &wave, &idle_preset, 45.0).unwrap(),
        "preset clip must gate the modifier"
    );

    // The neutral path is decided before any sampling, so the offsets are None.
    assert!(
        resolve_angle_offsets(&two_clips, &idle_preset, 45.0, wave.clip.as_ref())
            .unwrap()
            .is_none()
    );
    assert!(
        resolve_angle_offsets(&two_clips, &idle_preset, 0.0, Some(&"idle".into()))
            .unwrap()
            .is_none()
    );
}

#[test]
fn offsets_apply_weight_then_signed_degree_clamp_in_radians() {
    let doc = fixture_without_constraints();
    let request = req("idle", 0.2);
    let base = sample(&doc, &request).unwrap();
    let base_arm = rotation(&base, "arm");

    let cases: [(f64, f64, f64, f64, f64); 10] = [
        // (weight, min_deg, max_deg, angle_deg, expected offset degrees)
        (1.0, -30.0, 30.0, 10.0, 10.0),
        (0.5, -30.0, 30.0, 10.0, 5.0),
        (-1.0, -30.0, 30.0, 10.0, -10.0),
        (1.0, -30.0, 30.0, 90.0, 30.0),
        (1.0, -30.0, 30.0, -90.0, -30.0),
        (2.0, -180.0, 180.0, 120.0, 180.0),
        (-2.0, -180.0, 180.0, 120.0, -180.0),
        (1.0, -5.0, 5.0, 2.0, 2.0),
        (1.0, 0.0, 0.0, 45.0, 0.0),
        (0.0, -180.0, 180.0, 45.0, 0.0),
    ];

    for (weight, min_deg, max_deg, angle_deg, expected_deg) in cases {
        let preset = preset("idle", vec![joint("arm", weight, min_deg, max_deg)]);
        let modified = sample_angle_modifier(&doc, &request, &preset, angle_deg).unwrap();
        approx(
            rotation(&modified, "arm"),
            base_arm + expected_deg.to_radians(),
        );
        // Only the listed node and only its rotation changes.
        let base_body = rotation(&base, "body");
        approx(rotation(&modified, "body"), base_body);
        for (left, right) in base.nodes.iter().zip(&modified.nodes) {
            assert_eq!(left.id, right.id);
            assert_eq!(left.world.tx, right.world.tx);
            assert_eq!(left.local.scale, right.local.scale);
        }
    }

    // A positive authored offset turns counter-clockwise in the +Y-up space,
    // i.e. toward authored up; the sign is never inverted by the runtime.
    let up = preset("idle", vec![joint("arm", 1.0, -180.0, 180.0)]);
    let modified = sample_angle_modifier(&doc, &request, &up, 15.0).unwrap();
    assert!(rotation(&modified, "arm") > base_arm);
}

#[test]
fn independent_joints_and_clamp_per_node() {
    let doc = fixture_without_constraints();
    let request = req("idle", 0.6);
    let base = sample(&doc, &request).unwrap();
    let preset = preset(
        "idle",
        vec![
            joint("body", 1.0, -10.0, 10.0),
            joint("arm", 0.25, -20.0, 20.0),
            joint("ik_target", 2.0, -180.0, 180.0),
        ],
    );
    let modified = sample_angle_modifier(&doc, &request, &preset, 40.0).unwrap();
    approx(
        rotation(&modified, "body"),
        rotation(&base, "body") + 10.0_f64.to_radians(),
    );
    approx(
        rotation(&modified, "arm"),
        rotation(&base, "arm") + 10.0_f64.to_radians(),
    );
    approx(
        rotation(&modified, "ik_target"),
        rotation(&base, "ik_target") + 80.0_f64.to_radians(),
    );
}

#[test]
fn constraints_consume_the_offset_before_they_solve() {
    // A transform constraint that copies `root` rotation onto `arm` overwrites
    // the animated local, so it proves the modifier ran before the pass.
    let mut doc = fixture_without_constraints();
    doc.constraints.push(Constraint {
        id: "copy_root_rotation".into(),
        name: "Copy Root Rotation".into(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::Transform {
            node: "arm".into(),
            target: "root".into(),
            translation: false,
            rotation: true,
            scale: false,
            offset: Transform2d {
                translation: Vec2::ZERO,
                rotation_rad: 0.25,
                scale: Vec2::ONE,
                shear: Vec2::ZERO,
            },
        },
    });
    doc.validate().expect("constraint document validates");

    let request = req("idle", 0.2);
    let base = sample(&doc, &request).unwrap();
    approx(rotation(&base, "arm"), 0.25);

    let copy_preset = preset("idle", vec![joint("arm", 1.0, -180.0, 180.0)]);
    let modified = sample_angle_modifier(&doc, &request, &copy_preset, 30.0).unwrap();
    // Pre-constraint offset is replaced by the constraint copy, not added on top.
    approx(rotation(&modified, "arm"), 0.25);

    // A node without a constraint keeps the offset in the same pass.
    let arm_preset = preset("idle", vec![joint("body", 1.0, -180.0, 180.0)]);
    let modified = sample_angle_modifier(&doc, &request, &arm_preset, 30.0).unwrap();
    approx(
        rotation(&modified, "body"),
        rotation(&base, "body") + 30.0_f64.to_radians(),
    );
}

#[test]
fn looping_clip_stays_continuous_and_never_accumulates() {
    let doc = fixture_without_constraints();
    let preset = preset("idle", vec![joint("arm", 1.0, -180.0, 180.0)]);
    let offset = 10.0_f64.to_radians();

    let mut previous_delta: Option<f64> = None;
    for step in 0..=100 {
        let time_s = f64::from(step) / 100.0;
        let request = req("idle", time_s);
        let base = sample(&doc, &request).unwrap();
        let modified = sample_angle_modifier(&doc, &request, &preset, 10.0).unwrap();
        let delta = rotation(&modified, "arm") - rotation(&base, "arm");
        approx(delta, offset);
        if let Some(previous) = previous_delta {
            approx(delta, previous);
        }
        previous_delta = Some(delta);
    }

    // Wrapping endpoints and repeated identical requests are deterministic and
    // identical, so no state carries between calls.
    let first = sample_angle_modifier(&doc, &req("idle", 1.0), &preset, 10.0).unwrap();
    let start = sample_angle_modifier(&doc, &req("idle", 0.0), &preset, 10.0).unwrap();
    assert_eq!(first, start, "looping endpoints must coincide");
    for _ in 0..3 {
        assert_eq!(
            sample_angle_modifier(&doc, &req("idle", 1.0), &preset, 10.0).unwrap(),
            first
        );
    }

    // The document itself is never modified by a modified sample.
    let before = doc.to_json().unwrap();
    for _ in 0..3 {
        sample_angle_modifier(&doc, &req("idle", 0.5), &preset, -25.0).unwrap();
    }
    assert_eq!(doc.to_json().unwrap(), before);
}

#[test]
fn malformed_presets_are_rejected_even_on_the_neutral_path() {
    let doc = fixture();
    let request = req("idle", 0.0);
    let good = joint("arm", 1.0, -30.0, 30.0);

    let mut wrong_version = preset("idle", vec![good.clone()]);
    wrong_version.version = 2;
    assert_eq!(
        modifier(sample_angle_modifier(&doc, &request, &wrong_version, 0.0).unwrap_err()),
        AngleModifierError::UnsupportedVersion { version: 2 }
    );

    let unknown_clip = preset("missing", vec![good.clone()]);
    assert_eq!(
        modifier(sample_angle_modifier(&doc, &request, &unknown_clip, 0.0).unwrap_err()),
        AngleModifierError::UnknownClip {
            clip: "missing".into()
        }
    );

    let unknown_node = preset("idle", vec![joint("ghost", 1.0, -30.0, 30.0)]);
    assert_eq!(
        modifier(sample_angle_modifier(&doc, &request, &unknown_node, 0.0).unwrap_err()),
        AngleModifierError::UnknownNode {
            node: "ghost".into()
        }
    );

    let duplicate = preset("idle", vec![good.clone(), good.clone()]);
    assert_eq!(
        modifier(sample_angle_modifier(&doc, &request, &duplicate, 0.0).unwrap_err()),
        AngleModifierError::DuplicateNode { node: "arm".into() }
    );

    for weight in [2.5, -2.5, f64::INFINITY] {
        let out_of_range = preset("idle", vec![joint("arm", weight, -30.0, 30.0)]);
        let expected = if weight.is_finite() {
            AngleModifierError::WeightOutOfRange {
                node: "arm".into(),
                weight,
            }
        } else {
            AngleModifierError::NonFiniteWeight { node: "arm".into() }
        };
        assert_eq!(
            modifier(sample_angle_modifier(&doc, &request, &out_of_range, 0.0).unwrap_err()),
            expected
        );
    }
    let nan_weight = preset("idle", vec![joint("arm", f64::NAN, -30.0, 30.0)]);
    assert_eq!(
        modifier(sample_angle_modifier(&doc, &request, &nan_weight, 0.0).unwrap_err()),
        AngleModifierError::NonFiniteWeight { node: "arm".into() }
    );

    let inverted = preset("idle", vec![joint("arm", 1.0, 30.0, -30.0)]);
    assert_eq!(
        modifier(sample_angle_modifier(&doc, &request, &inverted, 0.0).unwrap_err()),
        AngleModifierError::InvertedLimits {
            node: "arm".into(),
            min_deg: 30.0,
            max_deg: -30.0,
        }
    );

    let not_enclosing = preset("idle", vec![joint("arm", 1.0, 5.0, 10.0)]);
    assert_eq!(
        modifier(sample_angle_modifier(&doc, &request, &not_enclosing, 0.0).unwrap_err()),
        AngleModifierError::LimitsNotEnclosingZero {
            node: "arm".into(),
            min_deg: 5.0,
            max_deg: 10.0,
        }
    );

    for (min_deg, max_deg, value, limit) in [
        (-181.0, 30.0, -181.0, "min_deg"),
        (-30.0, 181.0, 181.0, "max_deg"),
    ] {
        let out_of_range = preset("idle", vec![joint("arm", 1.0, min_deg, max_deg)]);
        assert_eq!(
            modifier(sample_angle_modifier(&doc, &request, &out_of_range, 0.0).unwrap_err()),
            AngleModifierError::LimitOutOfRange {
                node: "arm".into(),
                limit: limit.to_owned(),
                value,
            }
        );
    }

    let nan_limit = preset("idle", vec![joint("arm", 1.0, f64::NAN, 30.0)]);
    assert_eq!(
        modifier(sample_angle_modifier(&doc, &request, &nan_limit, 0.0).unwrap_err()),
        AngleModifierError::NonFiniteLimit {
            node: "arm".into(),
            limit: "min_deg".to_owned(),
        }
    );

    for angle in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let valid = preset("idle", vec![good.clone()]);
        assert_eq!(
            modifier(sample_angle_modifier(&doc, &request, &valid, angle).unwrap_err()),
            AngleModifierError::NonFiniteAngle
        );
    }

    // Preset limits are inclusive at exactly +/-180 and weight at exactly +/-2.
    let unconstrained = fixture_without_constraints();
    let inclusive = preset("idle", vec![joint("arm", 2.0, -180.0, 180.0)]);
    let modified = sample_angle_modifier(&unconstrained, &request, &inclusive, 90.0).unwrap();
    approx(
        rotation(&modified, "arm"),
        rotation(&sample(&unconstrained, &request).unwrap(), "arm") + 180.0_f64.to_radians(),
    );
}

#[test]
fn ordinary_sample_failures_surface_unchanged() {
    let doc = fixture();
    let preset = preset("idle", vec![joint("arm", 1.0, -30.0, 30.0)]);
    match sample_angle_modifier(&doc, &req("ghost", 0.0), &preset, 0.0).unwrap_err() {
        SampleAngleError::Sample(error) => assert_eq!(
            error,
            avengine_animator_runtime::SampleError::UnknownClip {
                clip: "ghost".into()
            }
        ),
        other => panic!("expected sampler error, got {other:?}"),
    }
    match sample_angle_modifier(&doc, &req("idle", f64::NAN), &preset, 0.0).unwrap_err() {
        SampleAngleError::Sample(error) => {
            assert_eq!(error, avengine_animator_runtime::SampleError::NonFiniteTime);
        }
        other => panic!("expected sampler error, got {other:?}"),
    }
}

#[test]
fn preset_json_contract_round_trips_and_rejects_unknown_fields() {
    let json = r#"{
        "version": 1,
        "clip": "idle",
        "joints": [
            {"node": "arm", "weight": 1.0, "min_deg": -30.0, "max_deg": 30.0}
        ]
    }"#;
    let parsed: AngleModifierPreset = serde_json::from_str(json).expect("preset parses");
    assert_eq!(parsed.version, ANGLE_MODIFIER_VERSION);
    assert_eq!(parsed.clip.as_str(), "idle");
    assert_eq!(parsed.joints.len(), 1);
    assert_eq!(parsed.joints[0].node.as_str(), "arm");

    let round_trip: AngleModifierPreset =
        serde_json::from_str(&serde_json::to_string(&parsed).unwrap()).unwrap();
    assert_eq!(round_trip, parsed);

    let doc = fixture();
    let request = req("idle", 0.1);
    assert_eq!(
        sample_angle_modifier(&doc, &request, &parsed, 12.5).unwrap(),
        sample_angle_modifier(&doc, &request, &round_trip, 12.5).unwrap()
    );

    let unknown_field = json.replace("\"version\": 1", "\"version\": 1, \"extra\": 0");
    assert!(serde_json::from_str::<AngleModifierPreset>(&unknown_field).is_err());
    let missing_bounds = json.replace(", \"min_deg\": -30.0, \"max_deg\": 30.0", "");
    assert!(serde_json::from_str::<AngleModifierPreset>(&missing_bounds).is_err());
    let renamed = json.replace("\"min_deg\"", "\"min\"");
    assert!(serde_json::from_str::<AngleModifierPreset>(&renamed).is_err());

    // Node ids in a preset are ordinary document node ids.
    assert_eq!(NodeId::from("arm").as_str(), "arm");
}

#[test]
fn absent_fade_fraction_is_the_previous_contract_exactly() {
    let doc = fixture_without_constraints();
    let absent = preset("idle", vec![joint("arm", 1.0, -180.0, 180.0)]);
    let explicit_zero = faded_preset("idle", 0.0, vec![joint("arm", 1.0, -180.0, 180.0)]);

    for time_s in [0.0, 0.13, 0.5, 0.999, 1.0] {
        let request = req("idle", time_s);
        let without = sample_angle_modifier(&doc, &request, &absent, 25.0).unwrap();
        let with_zero = sample_angle_modifier(&doc, &request, &explicit_zero, 25.0).unwrap();
        assert_eq!(
            without, with_zero,
            "absent must equal explicit 0 at {time_s}"
        );
        assert_eq!(
            serde_json::to_string(&without).unwrap(),
            serde_json::to_string(&with_zero).unwrap()
        );
        assert_eq!(
            resolve_angle_offsets_at_time(&doc, &absent, 25.0, Some(&"idle".into()), time_s)
                .unwrap(),
            resolve_angle_offsets_at_time(&doc, &explicit_zero, 25.0, Some(&"idle".into()), time_s)
                .unwrap(),
        );
    }

    // Every frame of a clip with no fade carries the full clamped offset, and
    // the serialized preset keeps the older three-key shape byte for byte.
    assert_eq!(angle_fade_factor(0.0, 0.0, 1.0), 1.0);
    assert_eq!(angle_fade_factor(0.0, 0.5, 1.0), 1.0);
    assert_eq!(angle_fade_factor(0.0, 1.0, 1.0), 1.0);
    assert_eq!(absent.effective_fade_fraction(), 0.0);
    assert_eq!(
        serde_json::to_string(&absent).unwrap(),
        r#"{"version":1,"clip":"idle","joints":[{"node":"arm","weight":1.0,"min_deg":-180.0,"max_deg":180.0}]}"#
    );
    // An older file without the key parses to the same preset.
    let older: AngleModifierPreset = serde_json::from_str(
        r#"{"version":1,"clip":"idle","joints":[{"node":"arm","weight":1.0,"min_deg":-180.0,"max_deg":180.0}]}"#,
    )
    .expect("older preset parses");
    assert_eq!(older, absent);
}

#[test]
fn fade_endpoints_are_exactly_the_ordinary_sample() {
    let doc = fixture_without_constraints();
    let preset = faded_preset("idle", 0.2, vec![joint("arm", 1.0, -180.0, 180.0)]);

    // `idle` is a looping 1 s clip, so 1.0 wraps to the same phase as 0.0.
    for time_s in [0.0, 1.0, 2.0] {
        let request = req("idle", time_s);
        let ordinary = sample(&doc, &request).unwrap();
        let modified = sample_angle_modifier(&doc, &request, &preset, 30.0).unwrap();
        assert_eq!(ordinary, modified, "endpoint {time_s} must be neutral");
        assert_eq!(
            serde_json::to_string(&ordinary).unwrap(),
            serde_json::to_string(&modified).unwrap()
        );
        assert!(
            resolve_angle_offsets_at_time(&doc, &preset, 30.0, Some(&"idle".into()), time_s)
                .unwrap()
                .is_none(),
            "a zero envelope must resolve to the neutral path"
        );
    }

    // A non-looping clip clamps at both ends into the same neutral frames.
    let mut clamped = fixture_without_constraints();
    clamped.clips[0].looping = false;
    clamped.validate().expect("non-looping clip validates");
    for time_s in [-0.5, 0.0, 1.0, 4.0] {
        let request = req("idle", time_s);
        assert_eq!(
            sample(&clamped, &request).unwrap(),
            sample_angle_modifier(&clamped, &request, &preset, 30.0).unwrap(),
            "clamped endpoint {time_s} must be neutral"
        );
    }
}

#[test]
fn fade_ramps_are_smooth_monotone_and_symmetric() {
    let doc = fixture_without_constraints();
    let preset = faded_preset("idle", 0.2, vec![joint("arm", 1.0, -180.0, 180.0)]);

    let factor_at = |time_s: f64| {
        let request = req("idle", time_s);
        let base = sample(&doc, &request).unwrap();
        let modified = sample_angle_modifier(&doc, &request, &preset, 30.0).unwrap();
        delta_deg(&modified, &base, "arm") / 30.0
    };

    assert_eq!(factor_at(0.0), 0.0);
    assert_eq!(factor_at(1.0), 0.0);

    let mut previous = 0.0;
    for step in 0..=100 {
        let phase = f64::from(step) / 100.0;
        let factor = factor_at(phase);
        let expected = if phase <= 0.2 {
            smoothstep(phase / 0.2)
        } else if phase >= 0.8 {
            smoothstep((1.0 - phase) / 0.2)
        } else {
            1.0
        };
        approx(factor, expected);
        // The envelope never overshoots, stays inside [0, 1] and its largest
        // single-step change is far below one full offset (no visible step).
        assert!(
            (-1e-9..=1.0 + 1e-9).contains(&factor),
            "factor {factor} at {phase}"
        );
        if phase <= 0.5 {
            assert!(factor >= previous - 1e-12, "not monotone at {phase}");
        }
        previous = factor;
        // Symmetry about the clip midpoint.
        approx(factor_at(1.0 - phase), factor);
    }

    // The ramp is a Hermite curve, so the first and last steps are small while
    // the middle of a ramp moves fastest.
    let early = factor_at(0.01) - factor_at(0.0);
    let middle = factor_at(0.1) - factor_at(0.09);
    assert!(early < middle, "ramp must ease in: {early} vs {middle}");
}

#[test]
fn fade_leaves_the_clip_interior_unchanged() {
    let doc = fixture_without_constraints();
    let plain = preset("idle", vec![joint("arm", 1.0, -180.0, 180.0)]);
    let preset = faded_preset("idle", 0.2, vec![joint("arm", 1.0, -180.0, 180.0)]);

    for time_s in [0.2, 0.35, 0.5, 0.65, 0.8] {
        let request = req("idle", time_s);
        let full = sample_angle_modifier(&doc, &request, &plain, 40.0).unwrap();
        let faded = sample_angle_modifier(&doc, &request, &preset, 40.0).unwrap();
        assert_eq!(full, faded, "interior {time_s} must be unchanged");
        assert_eq!(
            serde_json::to_string(&full).unwrap(),
            serde_json::to_string(&faded).unwrap()
        );
        assert_eq!(
            resolve_angle_offsets(&doc, &plain, 40.0, Some(&"idle".into())).unwrap(),
            resolve_angle_offsets_at_time(&doc, &preset, 40.0, Some(&"idle".into()), time_s)
                .unwrap()
        );

        // Nodes outside the preset keep their exact animated values: the fade
        // only scales the listed joints, it never touches anything else.
        let base = sample(&doc, &request).unwrap();
        for (base_node, faded_node) in base.nodes.iter().zip(&faded.nodes) {
            if base_node.id.as_str() != "arm" {
                assert_eq!(base_node.local, faded_node.local);
                assert_eq!(base_node.world, faded_node.world);
            }
        }
        // Drawables bound to an unlisted node are untouched as well; the listed
        // joint's own drawable carries the offset by design.
        for (base_drawable, faded_drawable) in base.drawables.iter().zip(&faded.drawables) {
            if base_drawable.slot.as_str() != "arm_slot" {
                assert_eq!(base_drawable, faded_drawable);
            } else {
                assert_ne!(base_drawable, faded_drawable);
            }
        }
    }
}

#[test]
fn malformed_fade_fraction_is_rejected_even_on_the_neutral_path() {
    let doc = fixture();
    let request = req("idle", 0.0);
    let joint = joint("arm", 1.0, -30.0, 30.0);

    for fade_fraction in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let malformed = faded_preset("idle", fade_fraction, vec![joint.clone()]);
        assert_eq!(
            modifier(sample_angle_modifier(&doc, &request, &malformed, 0.0).unwrap_err()),
            AngleModifierError::NonFiniteFadeFraction
        );
    }
    for fade_fraction in [-0.01, 0.500_001, 1.0, 2.0] {
        let malformed = faded_preset("idle", fade_fraction, vec![joint.clone()]);
        assert_eq!(
            modifier(sample_angle_modifier(&doc, &request, &malformed, 0.0).unwrap_err()),
            AngleModifierError::FadeFractionOutOfRange { fade_fraction }
        );
        assert_eq!(
            malformed.validate(&doc).unwrap_err(),
            AngleModifierError::FadeFractionOutOfRange { fade_fraction }
        );
        assert!(
            resolve_angle_offsets_at_time(&doc, &malformed, 15.0, Some(&"idle".into()), 0.5)
                .is_err()
        );
    }

    // Both bounds are inclusive, and a wider envelope stops at the next step.
    for fade_fraction in [0.0, ANGLE_MODIFIER_MAX_FADE_FRACTION] {
        let accepted = faded_preset("idle", fade_fraction, vec![joint.clone()]);
        accepted.validate(&doc).expect("bound is inclusive");
        assert!(accepted.effective_fade_fraction() >= 0.0);
    }
    let half = faded_preset(
        "idle",
        ANGLE_MODIFIER_MAX_FADE_FRACTION,
        vec![joint.clone()],
    );
    assert_eq!(angle_fade_factor(0.5, 0.5, 1.0), 1.0);
    assert_eq!(angle_fade_factor(0.5, 0.25, 1.0), 0.5);
    assert_eq!(angle_fade_factor(0.5, 0.0, 1.0), 0.0);
    assert_eq!(angle_fade_factor(0.5, 1.0, 1.0), 0.0);
    let mid = sample_angle_modifier(&doc, &req("idle", 0.5), &half, 30.0).unwrap();
    let full =
        sample_angle_modifier(&doc, &req("idle", 0.5), &preset("idle", vec![joint]), 30.0).unwrap();
    assert_eq!(
        mid, full,
        "a half envelope meets exactly 1.0 at the midpoint"
    );
}

#[test]
fn fade_follows_wrapped_and_clamped_sample_time() {
    let doc = fixture_without_constraints();
    let preset = faded_preset("idle", 0.2, vec![joint("arm", 1.0, -180.0, 180.0)]);

    // Looping: every wrapped equivalent of one phase samples the same frame.
    // Wrapping carries float error, so compare the frame field for field with a
    // tolerance instead of by bit equality.
    let reference = sample_angle_modifier(&doc, &req("idle", 0.1), &preset, 30.0).unwrap();
    for time_s in [1.1, 2.1, -0.9] {
        let wrapped = sample_angle_modifier(&doc, &req("idle", time_s), &preset, 30.0).unwrap();
        approx(wrapped.time_s, reference.time_s);
        let base = sample(&doc, &req("idle", time_s)).unwrap();
        approx(
            delta_deg(&wrapped, &base, "arm"),
            delta_deg(&reference, &sample(&doc, &req("idle", 0.1)).unwrap(), "arm"),
        );
    }
    // Factored by the wrapped phase, not the raw time.
    approx(
        angle_fade_factor(0.2, 0.1_f64.rem_euclid(1.0), 1.0),
        angle_fade_factor(0.2, 0.1, 1.0),
    );
    assert!(angle_fade_factor(0.2, 0.1, 1.0) < 1.0);

    // Non-looping: out-of-range times clamp to the neutral endpoints.
    let mut clamped = fixture_without_constraints();
    clamped.clips[0].looping = false;
    clamped.validate().expect("non-looping clip validates");
    let start = sample_angle_modifier(&clamped, &req("idle", -4.0), &preset, 30.0).unwrap();
    let end = sample_angle_modifier(&clamped, &req("idle", 9.0), &preset, 30.0).unwrap();
    assert_eq!(start, sample(&clamped, &req("idle", 0.0)).unwrap());
    assert_eq!(end, sample(&clamped, &req("idle", 1.0)).unwrap());
    assert_eq!(
        sample_angle_modifier(&clamped, &req("idle", 0.5), &preset, 30.0).unwrap(),
        sample_angle_modifier(&doc, &req("idle", 0.5), &preset, 30.0).unwrap(),
        "the interior is the same frame on a clamped clip"
    );

    // A degenerate duration has no ramp to apply.
    assert_eq!(angle_fade_factor(0.2, 0.0, 0.0), 1.0);
    assert_eq!(angle_fade_factor(0.2, 0.0, -1.0), 1.0);
    // A non-finite time leaves the envelope alone; the sampler still rejects it.
    assert_eq!(angle_fade_factor(0.2, f64::NAN, 1.0), 1.0);
}

#[test]
fn explicit_null_fade_fraction_is_rejected_while_absent_is_accepted() {
    let with_field = |value: &str| {
        format!(
            r#"{{
                "version": 1,
                "clip": "idle",
                "fade_fraction": {value},
                "joints": [
                    {{"node": "arm", "weight": 1.0, "min_deg": -30.0, "max_deg": 30.0}}
                ]
            }}"#
        )
    };
    let absent = r#"{
        "version": 1,
        "clip": "idle",
        "joints": [
            {"node": "arm", "weight": 1.0, "min_deg": -30.0, "max_deg": 30.0}
        ]
    }"#;

    // Absent stays the previous contract: parses to `None` and samples un-faded.
    let absent: AngleModifierPreset = serde_json::from_str(absent).expect("absent key parses");
    assert_eq!(absent.fade_fraction, None);
    assert_eq!(absent.effective_fade_fraction(), 0.0);

    // An explicit JSON null is not "absent": it is a malformed preset.
    for null in ["null", " null "] {
        let error = serde_json::from_str::<AngleModifierPreset>(&with_field(null))
            .expect_err("explicit null must be rejected");
        assert!(
            error.to_string().contains("fade_fraction"),
            "unexpected error: {error}"
        );
    }

    // A real number still parses, round-trips and is serialized.
    let numerator: AngleModifierPreset =
        serde_json::from_str(&with_field("0.2")).expect("number parses");
    assert_eq!(numerator.fade_fraction, Some(0.2));
    let serialized = serde_json::to_string(&numerator).unwrap();
    assert!(
        serialized.contains(r#""fade_fraction":0.2"#),
        "{serialized}"
    );
    assert_eq!(
        serde_json::from_str::<AngleModifierPreset>(&serialized).unwrap(),
        numerator
    );

    // Serialization never emits the key for `None`, so older files and the
    // editor's absent-field path keep byte-identical output.
    let serialized_absent = serde_json::to_string(&absent).unwrap();
    assert!(!serialized_absent.contains("fade_fraction"));
    assert_eq!(
        serialized_absent,
        r#"{"version":1,"clip":"idle","joints":[{"node":"arm","weight":1.0,"min_deg":-30.0,"max_deg":30.0}]}"#
    );

    // An explicit null handed to the sampler cannot come from a parsed preset,
    // but validation of a `Some(0.0)` preset still follows the old behaviour.
    let doc = fixture();
    let explicit_zero = faded_preset("idle", 0.0, vec![joint("arm", 1.0, -30.0, 30.0)]);
    explicit_zero.validate(&doc).expect("zero fade validates");
}
