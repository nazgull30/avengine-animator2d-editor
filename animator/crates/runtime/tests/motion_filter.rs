//! Focused tests for deterministic jitter suppression: measured motion
//! diagnostics improve on noisy keys, anchors and endpoints stay bit-exact,
//! clean linear motion and short clips stay unchanged, all transform channels
//! filter without changing timing, and invalid options are rejected.

use avengine_animator_runtime::{
    MotionDiagnosticsRequest, MotionFilterError, MotionFilterOptions, MotionIssueThresholds,
    diagnose_motion, filter_clip_motion,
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
    clip.mask = None;
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.events.clear();
    clip.transform_tracks.clear();
    doc.validate().expect("base document validates");
    doc
}

fn linear_key(time_s: f64, x: f64, y: f64) -> Vec2Key {
    Vec2Key {
        time_s,
        value: Vec2::new(x, y),
        interpolation: Interpolation::Linear,
    }
}

fn rotation_key(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn translation_track(node: &str, keys: Vec<Vec2Key>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: node.into(),
        translation: keys,
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    }
}

fn doc_with_translation(keys: Vec<Vec2Key>) -> AnimDocument {
    let mut doc = base_document();
    doc.clips[0].looping = false;
    doc.clips[0].duration_s = 1.0;
    doc.clips[0].transform_tracks = vec![translation_track("body", keys)];
    doc.validate().expect("noisy document validates");
    doc
}

fn request() -> MotionDiagnosticsRequest {
    MotionDiagnosticsRequest {
        clip: "idle".into(),
        pose: None,
        skin: "default".into(),
        sample_count: 33,
        contact_windows: vec![],
        joint_limits: vec![],
        stretch_tolerances: vec![],
        thresholds: MotionIssueThresholds::default(),
    }
}

fn body_jerk(doc: &AnimDocument) -> f64 {
    let report = diagnose_motion(doc, &request()).expect("motion diagnoses");
    report
        .nodes
        .iter()
        .find(|node| node.node.as_str() == "body")
        .expect("body diagnostics")
        .jerk_peak_units_per_s3
}

fn key_bits(key: &Vec2Key) -> (u64, u64, u64) {
    (
        key.time_s.to_bits(),
        key.value.x.to_bits(),
        key.value.y.to_bits(),
    )
}

#[test]
fn noisy_motion_reduces_measured_jitter() {
    // 11 keys at 0.1 s steps with an alternating 0.08-unit vertical jitter over
    // a clean straight horizontal travel. Endpoints already sit on the trend.
    let keys: Vec<Vec2Key> = (0..11)
        .map(|index| {
            let time_s = f64::from(index) / 10.0;
            let jitter = if index % 2 == 1 { 0.08 } else { 0.0 };
            linear_key(time_s, time_s, jitter)
        })
        .collect();
    let before_doc = doc_with_translation(keys);
    let before_jerk = body_jerk(&before_doc);
    assert!(before_jerk > 1.0, "fixture must actually be noisy");

    let filtered = filter_clip_motion(&before_doc.clips[0], &MotionFilterOptions::default())
        .expect("default options filter");
    assert!(
        filtered.filtered_keys >= 9,
        "interior noisy keys are rewritten, got {}",
        filtered.filtered_keys
    );

    let mut after_doc = before_doc.clone();
    after_doc.clips[0] = filtered.clip;
    after_doc.validate().expect("filtered document validates");
    let after_jerk = body_jerk(&after_doc);
    assert!(
        after_jerk < before_jerk * 0.75,
        "measured jerk should drop: {before_jerk} -> {after_jerk}"
    );
}

#[test]
fn protected_interior_keys_and_endpoints_stay_bit_exact() {
    let mut keys: Vec<Vec2Key> = (0..21)
        .map(|index| {
            let time_s = f64::from(index) / 20.0;
            let jitter = if index % 2 == 1 { 0.08 } else { 0.0 };
            linear_key(time_s, time_s, jitter)
        })
        .collect();
    // Distinct authored values at the protected interior keys make accidental
    // smoothing visible, and the second anchor carries a non-default easing.
    keys[5].value = Vec2::new(0.25, 0.31);
    keys[15].value = Vec2::new(0.75, -0.27);
    keys[15].interpolation = Interpolation::CubicBezier {
        control1: Vec2::new(0.25, 0.0),
        control2: Vec2::new(0.75, 1.0),
    };
    let clip = Clip {
        transform_tracks: vec![translation_track("body", keys.clone())],
        ..base_document().clips[0].clone()
    };
    let options = MotionFilterOptions {
        anchor_times: vec![0.25, 0.75],
        ..MotionFilterOptions::default()
    };
    let filtered = filter_clip_motion(&clip, &options).expect("filters with anchors");
    let out_keys = &filtered.clip.transform_tracks[0].translation;

    for index in [0, 5, 15, 20] {
        assert_eq!(
            key_bits(&out_keys[index]),
            key_bits(&keys[index]),
            "anchor/endpoint key {index} must stay bit-exact"
        );
    }
    assert_eq!(
        out_keys[15].interpolation, keys[15].interpolation,
        "protected key easing stays exact"
    );
    assert_ne!(
        key_bits(&out_keys[1]),
        key_bits(&keys[1]),
        "unprotected interior key 1 should be filtered"
    );
    assert_ne!(
        key_bits(&out_keys[6]),
        key_bits(&keys[6]),
        "unprotected interior key 6 should be filtered"
    );
}

#[test]
fn clean_linear_motion_is_unchanged() {
    let keys: Vec<Vec2Key> = (0..11)
        .map(|index| {
            let time_s = f64::from(index) / 10.0;
            linear_key(time_s, time_s * 2.0, 0.5 * time_s - 1.0)
        })
        .collect();
    let mut track = translation_track("body", keys.clone());
    track.rotation = (0..11)
        .map(|index| {
            let time_s = f64::from(index) / 10.0;
            rotation_key(time_s, 0.75 * time_s)
        })
        .collect();
    track.scale = (0..11)
        .map(|index| {
            let time_s = f64::from(index) / 10.0;
            Vec2Key {
                time_s,
                value: Vec2::new(1.0 + 0.1 * time_s, 2.0 - 0.2 * time_s),
                interpolation: Interpolation::Linear,
            }
        })
        .collect();
    let clip = Clip {
        transform_tracks: vec![track],
        ..base_document().clips[0].clone()
    };
    let filtered =
        filter_clip_motion(&clip, &MotionFilterOptions::default()).expect("clean motion filters");
    assert_eq!(filtered.filtered_keys, 0);
    assert_eq!(filtered.clip, clip, "clean linear motion must be untouched");
}

#[test]
fn short_clips_are_unchanged() {
    for length in 1..=4_usize {
        let keys: Vec<Vec2Key> = (0..length)
            .map(|index| {
                let time_s = f64::from(index as u32) / 8.0;
                let jitter = if index % 2 == 1 { 0.2 } else { 0.0 };
                linear_key(time_s, time_s, jitter)
            })
            .collect();
        let clip = Clip {
            transform_tracks: vec![translation_track("body", keys)],
            ..base_document().clips[0].clone()
        };
        let filtered = filter_clip_motion(&clip, &MotionFilterOptions::default())
            .expect("short clip filters as no-op");
        assert_eq!(filtered.filtered_keys, 0, "length {length}");
        assert_eq!(filtered.clip, clip, "short clip length {length} untouched");
    }
}

#[test]
fn filters_all_transform_channels_without_changing_timing() {
    let times: Vec<f64> = (0..11).map(|index| f64::from(index) / 19.0).collect();
    let noisy = |index: usize| if index % 2 == 1 { 0.06 } else { 0.0 };
    let mut track = NodeTransformTrack {
        node: "body".into(),
        translation: times
            .iter()
            .enumerate()
            .map(|(index, &time_s)| linear_key(time_s, time_s, noisy(index)))
            .collect(),
        rotation: times
            .iter()
            .enumerate()
            .map(|(index, &time_s)| rotation_key(time_s, time_s + noisy(index)))
            .collect(),
        scale: times
            .iter()
            .enumerate()
            .map(|(index, &time_s)| Vec2Key {
                time_s,
                value: Vec2::new(1.0 + time_s + noisy(index), 1.0 - time_s - noisy(index)),
                interpolation: Interpolation::Linear,
            })
            .collect(),
        shear: Vec::new(),
    };
    let expected_times = times.clone();
    let clip = Clip {
        transform_tracks: vec![track.clone()],
        ..base_document().clips[0].clone()
    };
    let filtered = filter_clip_motion(
        &clip,
        &MotionFilterOptions {
            passes: 2,
            strength: 0.75,
            ..MotionFilterOptions::default()
        },
    )
    .expect("filters all channels");
    track = filtered.clip.transform_tracks[0].clone();
    for (index, &time_s) in expected_times.iter().enumerate() {
        assert_eq!(track.translation[index].time_s.to_bits(), time_s.to_bits());
        assert_eq!(track.rotation[index].time_s.to_bits(), time_s.to_bits());
        assert_eq!(track.scale[index].time_s.to_bits(), time_s.to_bits());
    }
    assert_ne!(
        track.translation[1].value,
        clip.transform_tracks[0].translation[1].value
    );
    assert_ne!(
        track.rotation[1].value,
        clip.transform_tracks[0].rotation[1].value
    );
    assert_ne!(
        track.scale[1].value,
        clip.transform_tracks[0].scale[1].value
    );
    // Endpoints stay exact in every channel.
    for index in [0, 10] {
        assert_eq!(
            track.translation[index].time_s.to_bits(),
            times[index].to_bits()
        );
        assert_eq!(
            track.translation[index].value,
            clip.transform_tracks[0].translation[index].value
        );
        assert_eq!(
            track.rotation[index].value,
            clip.transform_tracks[0].rotation[index].value
        );
        assert_eq!(
            track.scale[index].value,
            clip.transform_tracks[0].scale[index].value
        );
    }
}

#[test]
fn filtering_is_deterministic_and_validates_options() {
    let keys: Vec<Vec2Key> = (0..9)
        .map(|index| {
            let time_s = f64::from(index) / 8.0;
            let jitter = if index % 2 == 1 { 0.05 } else { 0.0 };
            linear_key(time_s, time_s, jitter)
        })
        .collect();
    let clip = Clip {
        transform_tracks: vec![translation_track("body", keys)],
        ..base_document().clips[0].clone()
    };
    let options = MotionFilterOptions {
        passes: 2,
        strength: 0.5,
        tolerance: 1e-7,
        anchor_times: vec![0.25],
    };
    let first = filter_clip_motion(&clip, &options).expect("first filter");
    let second = filter_clip_motion(&clip, &options).expect("second filter");
    assert_eq!(first, second, "same input and options yield identical bits");

    let zero_passes = filter_clip_motion(
        &clip,
        &MotionFilterOptions {
            passes: 0,
            ..MotionFilterOptions::default()
        },
    )
    .expect("zero passes");
    assert_eq!(zero_passes.clip, clip);
    assert_eq!(zero_passes.filtered_keys, 0);

    let zero_strength = filter_clip_motion(
        &clip,
        &MotionFilterOptions {
            strength: 0.0,
            ..MotionFilterOptions::default()
        },
    )
    .expect("zero strength");
    assert_eq!(zero_strength.clip, clip);
    assert_eq!(zero_strength.filtered_keys, 0);

    assert_eq!(
        filter_clip_motion(
            &clip,
            &MotionFilterOptions {
                strength: 1.5,
                ..MotionFilterOptions::default()
            }
        ),
        Err(MotionFilterError::InvalidStrength { strength: 1.5 })
    );
    assert_eq!(
        filter_clip_motion(
            &clip,
            &MotionFilterOptions {
                tolerance: -0.1,
                ..MotionFilterOptions::default()
            }
        ),
        Err(MotionFilterError::InvalidTolerance { tolerance: -0.1 })
    );
    assert!(matches!(
        filter_clip_motion(
            &clip,
            &MotionFilterOptions {
                anchor_times: vec![f64::NAN],
                ..MotionFilterOptions::default()
            }
        ),
        Err(MotionFilterError::InvalidAnchorTime { .. })
    ));
}

#[test]
fn vector_components_below_tolerance_stay_bit_exact() {
    let keys: Vec<Vec2Key> = (0..11)
        .map(|index| {
            let time_s = f64::from(index) / 10.0;
            let noise_x = if index % 2 == 1 { 0.08 } else { 0.0 };
            let noise_y = if index % 2 == 1 { 1e-8 } else { 0.0 };
            linear_key(time_s, time_s + noise_x, noise_y)
        })
        .collect();
    let clip = Clip {
        transform_tracks: vec![translation_track("body", keys.clone())],
        ..base_document().clips[0].clone()
    };
    let filtered = filter_clip_motion(
        &clip,
        &MotionFilterOptions {
            tolerance: 1e-6,
            ..MotionFilterOptions::default()
        },
    )
    .expect("filters noisy x while ignoring tiny y");
    let out_keys = &filtered.clip.transform_tracks[0].translation;
    assert_ne!(
        key_bits(&out_keys[1]).1,
        key_bits(&keys[1]).1,
        "x change above tolerance is written"
    );
    for (index, (before, after)) in keys.iter().zip(out_keys).enumerate() {
        assert_eq!(
            after.value.y.to_bits(),
            before.value.y.to_bits(),
            "y change at or below tolerance leaves key {index} y bit-exact"
        );
    }
}

#[test]
fn filter_preserves_authored_shear_bit_for_bit() {
    let keys: Vec<Vec2Key> = (0..11)
        .map(|index| {
            let time_s = f64::from(index) / 10.0;
            let jitter = if index % 2 == 1 { 0.08 } else { 0.0 };
            linear_key(time_s, time_s, jitter)
        })
        .collect();
    let shear: Vec<Vec2Key> = (0..5)
        .map(|index| {
            let time_s = f64::from(index) / 4.0;
            linear_key(time_s, 0.1 * time_s, -0.05 * time_s)
        })
        .collect();
    let mut doc = doc_with_translation(keys);
    doc.clips[0].transform_tracks[0].shear = shear.clone();
    doc.validate().expect("sheared document validates");

    let filtered = filter_clip_motion(&doc.clips[0], &MotionFilterOptions::default())
        .expect("default options filter");
    let out = &filtered.clip.transform_tracks[0].shear;
    assert_eq!(out.len(), shear.len());
    for (before, after) in shear.iter().zip(out) {
        assert_eq!(key_bits(before), key_bits(after), "shear key is untouched");
        assert_eq!(before.interpolation, after.interpolation);
    }
}
