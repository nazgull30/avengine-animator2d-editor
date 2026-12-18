//! Focused tests for tolerance-bounded transform-key simplification: linear
//! and nonlinear curves reduce keys within tolerance, between-key error is
//! checked as well as original key times, endpoints and kept key bits survive,
//! rotation wrapping uses the shortest angle, zero tolerance is a no-op and
//! invalid options are rejected.

use std::collections::BTreeSet;

use avengine_animator_runtime::{
    MotionSimplifyError, MotionSimplifyOptions, sample_skeleton, simplify_clip_motion,
};
use avengine_animator_schema::{
    AnimDocument, Clip, Interpolation, NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn base_document() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    let clip = &mut doc.clips[0];
    clip.name.clear();
    clip.mask = None;
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.events.clear();
    clip.influence_tracks.clear();
    clip.transform_tracks.clear();
    clip.looping = false;
    clip.duration_s = 1.0;
    doc.validate().expect("base document validates");
    doc
}

fn base_clip() -> Clip {
    base_document().clips[0].clone()
}

fn document_with(clip: Clip) -> AnimDocument {
    let mut doc = base_document();
    doc.clips[0] = clip;
    doc.validate().expect("document validates");
    doc
}

fn linear_vec2_key(time_s: f64, x: f64, y: f64) -> Vec2Key {
    Vec2Key {
        time_s,
        value: Vec2::new(x, y),
        interpolation: Interpolation::Linear,
    }
}

fn linear_scalar_key(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn scalar_key(time_s: f64, value: f64, interpolation: Interpolation) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation,
    }
}

fn translation_track(keys: Vec<Vec2Key>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: "body".into(),
        translation: keys,
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    }
}

fn wrapped_angle_error(a: f64, b: f64) -> f64 {
    let difference = (a - b).rem_euclid(std::f64::consts::TAU);
    if difference > std::f64::consts::PI {
        std::f64::consts::TAU - difference
    } else {
        difference
    }
}

fn local_pose_error(before: &AnimDocument, after: &AnimDocument, time_s: f64) -> f64 {
    let clip_id = before.clips[0].id.clone();
    let before_nodes = sample_skeleton(before, Some(&clip_id), time_s).expect("samples before");
    let after_nodes = sample_skeleton(after, Some(&clip_id), time_s).expect("samples after");
    let before_body = &before_nodes
        .iter()
        .find(|node| node.id.as_str() == "body")
        .expect("body before")
        .local;
    let after_body = &after_nodes
        .iter()
        .find(|node| node.id.as_str() == "body")
        .expect("body after")
        .local;
    let translation_error = (before_body.translation.x - after_body.translation.x)
        .hypot(before_body.translation.y - after_body.translation.y);
    let rotation_error = wrapped_angle_error(before_body.rotation_rad, after_body.rotation_rad);
    let scale_error =
        (before_body.scale.x - after_body.scale.x).hypot(before_body.scale.y - after_body.scale.y);
    translation_error.max(rotation_error).max(scale_error)
}

fn key_times(clip: &Clip) -> Vec<f64> {
    let mut times = BTreeSet::new();
    for track in &clip.transform_tracks {
        for key in track.translation.iter().map(|key| key.time_s) {
            times.insert(key.to_bits());
        }
        for key in track.rotation.iter().map(|key| key.time_s) {
            times.insert(key.to_bits());
        }
        for key in track.scale.iter().map(|key| key.time_s) {
            times.insert(key.to_bits());
        }
    }
    // The bit-set keeps ordering deterministic for non-negative time values;
    // this helper is only used by fixtures whose times are finite and sorted.
    let mut values: Vec<f64> = times.into_iter().map(f64::from_bits).collect();
    values.sort_by(f64::total_cmp);
    values
}

/// Compare the runtime's sampled local transform over every channel key
/// time and `subdivisions` interiors per union interval. This is intentionally
/// denser than the simplifier's default check to measure real output error.
fn dense_max_error(before: &AnimDocument, after: &AnimDocument, subdivisions: u32) -> f64 {
    let times = key_times(&before.clips[0]);
    let mut max_error = 0.0_f64;
    for &time_s in &times {
        max_error = max_error.max(local_pose_error(before, after, time_s));
    }
    for window in times.windows(2) {
        let start = window[0];
        let end = window[1];
        for step in 1..subdivisions {
            let fraction = f64::from(step) / f64::from(subdivisions);
            let time_s = start + (end - start) * fraction;
            max_error = max_error.max(local_pose_error(before, after, time_s));
        }
    }
    max_error
}

#[test]
fn linear_motion_reduces_keys_and_preserves_endpoints() {
    let times: Vec<f64> = (0..=20).map(|index| f64::from(index) / 20.0).collect();
    let mut track = NodeTransformTrack {
        node: "body".into(),
        translation: times
            .iter()
            .map(|&time_s| linear_vec2_key(time_s, 2.0 * time_s, 1.0 - 0.5 * time_s))
            .collect(),
        rotation: times
            .iter()
            .map(|&time_s| linear_scalar_key(time_s, 0.75 * time_s))
            .collect(),
        scale: times
            .iter()
            .map(|&time_s| linear_vec2_key(time_s, 1.0 + 0.1 * time_s, 2.0 - 0.2 * time_s))
            .collect(),
        shear: Vec::new(),
    };
    let original = track.clone();
    let clip = Clip {
        transform_tracks: vec![track.clone()],
        ..base_clip()
    };
    let options = MotionSimplifyOptions {
        tolerance: 1e-9,
        ..MotionSimplifyOptions::default()
    };
    let result = simplify_clip_motion(&clip, &options).expect("linear clip simplifies");
    assert_eq!(result.keys_before, 63);
    assert_eq!(result.removed_keys, 57);
    assert_eq!(result.keys_after, 6);
    assert!(result.max_error <= options.tolerance);

    track = result.clip.transform_tracks[0].clone();
    // Every channel keeps only its original first and last key bit-for-bit.
    for (kept, expected) in track
        .translation
        .iter()
        .zip([original.translation[0], original.translation[20]])
    {
        assert_eq!(kept.time_s.to_bits(), expected.time_s.to_bits());
        assert_eq!(kept.value.x.to_bits(), expected.value.x.to_bits());
        assert_eq!(kept.value.y.to_bits(), expected.value.y.to_bits());
        assert_eq!(kept.interpolation, expected.interpolation);
    }
    for (kept, expected) in track
        .rotation
        .iter()
        .zip([original.rotation[0], original.rotation[20]])
    {
        assert_eq!(kept.time_s.to_bits(), expected.time_s.to_bits());
        assert_eq!(kept.value.to_bits(), expected.value.to_bits());
        assert_eq!(kept.interpolation, expected.interpolation);
    }
    for (kept, expected) in track
        .scale
        .iter()
        .zip([original.scale[0], original.scale[20]])
    {
        assert_eq!(kept.time_s.to_bits(), expected.time_s.to_bits());
        assert_eq!(kept.value.x.to_bits(), expected.value.x.to_bits());
        assert_eq!(kept.value.y.to_bits(), expected.value.y.to_bits());
        assert_eq!(kept.interpolation, expected.interpolation);
    }

    let before = document_with(clip);
    let after = document_with(result.clip);
    let measured = dense_max_error(&before, &after, 64);
    assert!(
        measured <= options.tolerance,
        "dense sampled error {measured} must stay within {}",
        options.tolerance
    );
    eprintln!(
        "linear reduction: {} -> {} keys ({} removed), dense max error {measured:e}",
        result.keys_before, result.keys_after, result.removed_keys
    );
}

#[test]
fn nonlinear_quadratic_curve_reduces_only_within_tolerance() {
    let times: Vec<f64> = (0..=16).map(|index| f64::from(index) / 16.0).collect();
    let track = translation_track(
        times
            .iter()
            .map(|&time_s| {
                let y = 4.0 * time_s * (1.0 - time_s);
                linear_vec2_key(time_s, time_s, y)
            })
            .collect(),
    );
    let original_translation = track.translation.clone();
    let clip = Clip {
        transform_tracks: vec![track],
        ..base_clip()
    };
    let before = document_with(clip.clone());

    let tight = simplify_clip_motion(
        &clip,
        &MotionSimplifyOptions {
            tolerance: 1e-6,
            ..MotionSimplifyOptions::default()
        },
    )
    .expect("tight tolerance simplifies");
    assert_eq!(
        tight.removed_keys, 0,
        "curved interior keys exceed tight tolerance"
    );
    assert_eq!(tight.clip, clip);

    let options = MotionSimplifyOptions {
        tolerance: 0.02,
        ..MotionSimplifyOptions::default()
    };
    let reduced = simplify_clip_motion(&clip, &options).expect("loose tolerance simplifies");
    assert!(reduced.removed_keys > 0, "quadratic curve should drop keys");
    assert_eq!(reduced.keys_before, 17);
    assert_eq!(reduced.keys_after, 17 - reduced.removed_keys);
    assert!(reduced.clip.transform_tracks[0].translation.len() < 17);

    // Kept keys are an exact subsequence of the authored keys, and endpoints
    // remain bit-exact.
    let mut cursor = 0;
    for kept in &reduced.clip.transform_tracks[0].translation {
        let found = original_translation[cursor..]
            .iter()
            .position(|original| {
                kept.time_s.to_bits() == original.time_s.to_bits()
                    && kept.value.x.to_bits() == original.value.x.to_bits()
                    && kept.value.y.to_bits() == original.value.y.to_bits()
                    && kept.interpolation == original.interpolation
            })
            .expect("kept key must be an authored key");
        cursor += found + 1;
    }
    let out_keys = &reduced.clip.transform_tracks[0].translation;
    assert_eq!(out_keys.first(), original_translation.first());
    assert_eq!(out_keys.last(), original_translation.last());

    let after = document_with(reduced.clip);
    let measured = dense_max_error(&before, &after, 64);
    assert!(
        measured <= options.tolerance,
        "dense sampled error {measured} must stay within {}",
        options.tolerance
    );
    eprintln!(
        "quadratic reduction: {} -> {} keys ({} removed), dense max error {measured:e}",
        reduced.keys_before, reduced.keys_after, reduced.removed_keys
    );
}

#[test]
fn between_key_error_blocks_removal_even_when_original_times_match() {
    // All three keys lie on a straight line, but the first segment is eased.
    // Removing the middle key makes the leading cubic span twice as long, so
    // the curves agree at t = 0, 0.5, 1 while diverging between key times.
    let cubic = Interpolation::CubicBezier {
        control1: Vec2::new(0.25, 0.0),
        control2: Vec2::new(0.75, 1.0),
    };
    let keys = vec![
        Vec2Key {
            time_s: 0.0,
            value: Vec2::new(0.0, 0.0),
            interpolation: cubic,
        },
        linear_vec2_key(0.5, 1.0, 1.0),
        linear_vec2_key(1.0, 2.0, 2.0),
    ];
    let clip = Clip {
        transform_tracks: vec![translation_track(keys)],
        ..base_clip()
    };
    let options = MotionSimplifyOptions {
        tolerance: 1e-4,
        ..MotionSimplifyOptions::default()
    };
    let result = simplify_clip_motion(&clip, &options).expect("eased clip simplifies");
    assert_eq!(
        result.removed_keys, 0,
        "between-key deviation must keep the middle key"
    );

    // Confirm the middle key would look removable if only original key times
    // were compared, then confirm stricter sampling keeps it.
    let before = document_with(clip.clone());
    let bypass = simplify_clip_motion(
        &clip,
        &MotionSimplifyOptions {
            samples_per_span: 1,
            ..options.clone()
        },
    )
    .expect("original-time-only check runs");
    assert_eq!(
        bypass.removed_keys, 1,
        "checking only original key times cannot see the eased between-key error"
    );
    let bypass_after = document_with(bypass.clip);
    for time_s in [0.0, 0.5, 1.0] {
        assert!(
            local_pose_error(&before, &bypass_after, time_s) <= options.tolerance,
            "original key time {time_s} matches"
        );
    }
    let between = [0.125, 0.25, 0.375, 0.625, 0.75, 0.875]
        .iter()
        .map(|&time_s| local_pose_error(&before, &bypass_after, time_s))
        .fold(0.0_f64, f64::max);
    assert!(
        between > options.tolerance,
        "between-key deviation {between} must exceed tolerance"
    );

    let loose = simplify_clip_motion(
        &clip,
        &MotionSimplifyOptions {
            tolerance: 0.5,
            ..options
        },
    )
    .expect("loose tolerance removes the eased middle key");
    assert_eq!(loose.removed_keys, 1);
    eprintln!("between-key max deviation at original-time-only check: {between:e}");
}

#[test]
fn rotation_error_wraps_to_the_shortest_angle() {
    // Stepped values 0 and one full turn are the same pose. Raw subtraction
    // would see 2*pi error and keep the middle key; wrapped error removes it.
    let clip = Clip {
        transform_tracks: vec![NodeTransformTrack {
            node: "body".into(),
            translation: vec![],
            rotation: vec![
                scalar_key(0.0, 0.0, Interpolation::Stepped),
                scalar_key(0.5, std::f64::consts::TAU, Interpolation::Stepped),
                scalar_key(1.0, 0.0, Interpolation::Stepped),
            ],
            scale: vec![],
            shear: Vec::new(),
        }],
        ..base_clip()
    };
    let options = MotionSimplifyOptions {
        tolerance: 1e-9,
        ..MotionSimplifyOptions::default()
    };
    let result = simplify_clip_motion(&clip, &options).expect("wrapped rotation simplifies");
    assert_eq!(result.removed_keys, 1);
    assert_eq!(result.keys_after, 2);
    let rotation = &result.clip.transform_tracks[0].rotation;
    assert_eq!(rotation.len(), 2);
    assert_eq!(rotation[0].time_s.to_bits(), 0.0_f64.to_bits());
    assert_eq!(rotation[0].value.to_bits(), 0.0_f64.to_bits());
    assert_eq!(rotation[1].time_s.to_bits(), 1.0_f64.to_bits());
    assert_eq!(rotation[1].value.to_bits(), 0.0_f64.to_bits());

    let before = document_with(clip);
    let after = document_with(result.clip);
    let measured = dense_max_error(&before, &after, 32);
    assert!(
        measured <= options.tolerance,
        "wrapped max error {measured}"
    );
}

#[test]
fn zero_tolerance_is_noop_and_short_channels_stay_unchanged() {
    let keys = vec![
        linear_vec2_key(0.0, 0.0, 0.0),
        linear_vec2_key(0.4, 0.7, 0.9),
        linear_vec2_key(1.0, 2.0, -0.5),
    ];
    let clip = Clip {
        transform_tracks: vec![translation_track(keys)],
        ..base_clip()
    };
    let result = simplify_clip_motion(
        &clip,
        &MotionSimplifyOptions {
            tolerance: 0.0,
            ..MotionSimplifyOptions::default()
        },
    )
    .expect("zero tolerance is accepted");
    assert_eq!(result.clip, clip);
    assert_eq!(result.keys_before, 3);
    assert_eq!(result.keys_after, 3);
    assert_eq!(result.removed_keys, 0);
    assert_eq!(result.max_error, 0.0);

    for length in 0..=2_usize {
        let short_keys: Vec<Vec2Key> = (0..length)
            .map(|index| linear_vec2_key(f64::from(index as u32), 1.0, 2.0))
            .collect();
        let short_clip = Clip {
            transform_tracks: vec![translation_track(short_keys)],
            ..base_clip()
        };
        let unchanged = simplify_clip_motion(
            &short_clip,
            &MotionSimplifyOptions {
                tolerance: 10.0,
                ..MotionSimplifyOptions::default()
            },
        )
        .expect("short channel simplifies as no-op");
        assert_eq!(unchanged.clip, short_clip, "length {length}");
        assert_eq!(unchanged.removed_keys, 0);
    }
}

#[test]
fn options_are_validated_and_simplification_is_deterministic() {
    let keys = vec![
        linear_vec2_key(0.0, 0.0, 0.9),
        linear_vec2_key(0.5, 1.0, 0.1),
        linear_vec2_key(1.0, 2.04, -0.06),
    ];
    let clip = Clip {
        transform_tracks: vec![translation_track(keys)],
        ..base_clip()
    };
    let options = MotionSimplifyOptions {
        tolerance: 2.0,
        samples_per_span: 8,
    };
    let first = simplify_clip_motion(&clip, &options).expect("first run");
    let second = simplify_clip_motion(&clip, &options).expect("second run");
    assert_eq!(first, second, "same input yields identical bits and counts");
    assert!(first.removed_keys > 0);
    assert!(first.max_error <= options.tolerance);

    for tolerance in [-1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(matches!(
            simplify_clip_motion(
                &clip,
                &MotionSimplifyOptions {
                    tolerance,
                    ..options.clone()
                }
            ),
            Err(MotionSimplifyError::InvalidTolerance { .. })
        ));
    }
    for samples_per_span in [0, 257] {
        assert!(matches!(
            simplify_clip_motion(
                &clip,
                &MotionSimplifyOptions {
                    samples_per_span,
                    ..options.clone()
                }
            ),
            Err(MotionSimplifyError::InvalidSamplesPerSpan { .. })
        ));
    }
}

#[test]
fn simplify_preserves_authored_shear_and_counts_its_keys() {
    let mut clip = base_clip();
    let mut track = translation_track(vec![
        linear_vec2_key(0.0, 0.0, 0.0),
        linear_vec2_key(0.25, 0.25, 0.0),
        linear_vec2_key(0.5, 0.5, 0.0),
        linear_vec2_key(0.75, 0.75, 0.0),
        linear_vec2_key(1.0, 1.0, 0.0),
    ]);
    let shear = vec![
        linear_vec2_key(0.0, 0.0, 0.0),
        linear_vec2_key(0.25, 0.1, -0.1),
        linear_vec2_key(1.0, 0.4, -0.4),
    ];
    track.shear = shear.clone();
    clip.transform_tracks = vec![track];

    let simplified = simplify_clip_motion(
        &clip,
        &MotionSimplifyOptions {
            tolerance: 0.05,
            samples_per_span: 8,
        },
    )
    .expect("clip simplifies");
    assert_eq!(simplified.clip.transform_tracks[0].shear, shear);
    assert_eq!(simplified.keys_before, 8);
    assert_eq!(
        simplified.keys_after,
        simplified.clip.transform_tracks[0].translation.len() + shear.len()
    );
    assert!(simplified.removed_keys > 0);
}
