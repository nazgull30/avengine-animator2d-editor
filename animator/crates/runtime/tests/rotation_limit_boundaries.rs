//! Focused boundary tests for authored `rotation_limit` constraints.
//!
//! These pin the two readings that editors, diagnostics and automation depend
//! on: the sampler clamp at its inclusive endpoints and just outside them, and
//! the read-only introspection in `runtime::rotation_limit`, which reports the
//! authored interval plus the influence the sampler actually resolves.
//!
//! Conventions under test, all authored-space radians with +Y up (a positive
//! rotation turns counter-clockwise toward authored up, nothing is wrapped or
//! mirrored):
//! - `min_rad..=max_rad` is inclusive;
//! - a raw angle with a `2*pi`-equivalent inside the interval is untouched;
//! - a disabled entry resolves influence `0` and never clamps;
//! - a partially blended entry is applied and blended, so it is not enforced;
//! - a span of one full turn passes schema validation but the solver skips it.

use avengine_animator_runtime::{
    effective_rotation_limits, effective_rotation_limits_at, rotation_limit_accepts, sample,
    NodeSample, Sample, SampleRequest,
};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintKind, Interpolation, NodeTransformTrack, ScalarKey,
    Transform2d, Vec2,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");
const TAU: f64 = std::f64::consts::TAU;

fn trs(x: f64, y: f64, rotation_rad: f64, sx: f64, sy: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(x, y),
        rotation_rad,
        scale: Vec2::new(sx, sy),
        shear: Vec2::ZERO,
    }
}

/// `rig_v2` with every constraint and influence track removed: a validated v2
/// skeleton whose cases add the entries they want to measure.
fn v2_base() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    doc.constraints.clear();
    for clip in &mut doc.clips {
        clip.influence_tracks.clear();
    }
    doc.validate().expect("cleared v2 document validates");
    doc
}

fn limit(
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

fn request(clip: Option<&str>, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: clip.map(Into::into),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn rotation(sample: &Sample, id: &str) -> f64 {
    sample
        .nodes
        .iter()
        .find(|node: &&NodeSample| node.id.as_str() == id)
        .expect("node present")
        .local
        .rotation_rad
}

/// Sample one node rotation with a single enabled, fully blended limit.
fn clamped(pre: f64, min_rad: f64, max_rad: f64) -> f64 {
    let mut doc = v2_base();
    doc.skeleton.nodes[2].local = trs(0.75, 0.25, pre, 1.0, 1.0);
    doc.constraints
        .push(limit("limit", "arm", min_rad, max_rad, 1.0, true));
    doc.validate().expect("limit fixture validates");
    rotation(&sample(&doc, &request(None, 0.0)).expect("samples"), "arm")
}

#[test]
fn exact_endpoints_are_inclusive_and_untouched() {
    for (pre, min_rad, max_rad) in [
        (-0.5, -0.5, 0.5),
        (0.5, -0.5, 0.5),
        (0.25, 0.25, 0.25),
        (-0.125, -0.5, 0.5),
    ] {
        assert_eq!(
            clamped(pre, min_rad, max_rad),
            pre,
            "pre {pre} inside inclusive {min_rad}..={max_rad} must stay bit-identical"
        );
        assert!(rotation_limit_accepts(min_rad, max_rad, pre));
    }
}

#[test]
fn just_outside_each_endpoint_clamps_to_that_endpoint() {
    // The interval is inclusive, but a clamp ends on the endpoint through
    // `nearest_equivalent`, so a value within a few ulps of the authored bound
    // is expected rather than bit identity; an authored value exactly on the
    // endpoint is untouched (see the previous test).
    let (min_rad, max_rad) = (-0.5, 0.5);
    let near = |got: f64, expected: f64| {
        assert!(
            (got - expected).abs() < 1e-12,
            "clamp returned {got}, expected {expected}"
        );
    };
    near(clamped(max_rad + 1e-9, min_rad, max_rad), max_rad);
    near(clamped(min_rad - 1e-9, min_rad, max_rad), min_rad);
    near(clamped(TAU - 0.5 - 1e-9, min_rad, max_rad), TAU + min_rad);
    assert!(!rotation_limit_accepts(max_rad, max_rad, max_rad + 1e-9));
    assert!(!rotation_limit_accepts(min_rad, max_rad, min_rad - 1e-9));
}

#[test]
fn a_full_turn_equivalent_is_accepted_unchanged() {
    // 6.2 rad is `TAU - 0.083`; the solver only accepts it because the
    // equivalent -0.083 lies inside the interval. Nothing is re-wrapped.
    let (min_rad, max_rad) = (-0.1, 0.1);
    assert_eq!(clamped(6.2, min_rad, max_rad), 6.2);
    assert!(rotation_limit_accepts(min_rad, max_rad, 6.2));
    // Beyond that equivalence the clamp lands on the authored endpoint on the
    // branch nearest the incoming raw angle, so the returned value is
    // `max_rad + TAU` rather than a wrapped `0.1`.
    let beyond = clamped(TAU + 0.15, min_rad, max_rad);
    assert!((beyond - (0.1 + TAU)).abs() < 1e-12, "got {beyond}");
}

#[test]
fn disabled_limit_is_reported_but_never_clamps() {
    let mut doc = v2_base();
    doc.skeleton.nodes[2].local = trs(0.75, 0.25, 1.0, 1.0, 1.0);
    doc.constraints
        .push(limit("limit", "arm", -0.5, 0.5, 1.0, false));
    doc.validate().expect("disabled limit validates");

    let sampled = sample(&doc, &request(None, 0.0)).expect("samples");
    assert_eq!(rotation(&sampled, "arm"), 1.0);

    let limits = effective_rotation_limits(&doc, &"arm".into());
    assert_eq!(limits.len(), 1);
    let entry = &limits[0];
    assert_eq!(entry.constraint, "limit".into());
    assert_eq!((entry.min_rad, entry.max_rad), (-0.5, 0.5));
    assert_eq!(entry.influence, 0.0);
    assert!(!entry.enabled);
    assert!(!entry.keyed);
    assert!(entry.span_inside_one_turn);
    assert!(!entry.enforced);
}

#[test]
fn blended_limit_is_applied_without_being_enforced() {
    let mut doc = v2_base();
    doc.skeleton.nodes[2].local = trs(0.75, 0.25, 1.0, 1.0, 1.0);
    doc.constraints
        .push(limit("limit", "arm", -0.5, 0.5, 0.25, true));
    doc.validate().expect("blended limit validates");

    let sampled = sample(&doc, &request(None, 0.0)).expect("samples");
    let blended = rotation(&sampled, "arm");
    assert!((blended - 0.875).abs() < 1e-12, "got {blended}");
    assert!(blended > 0.5, "a quarter influence stays outside the limit");

    let limits = effective_rotation_limits(&doc, &"arm".into());
    assert_eq!(limits[0].influence, 0.25);
    assert!(limits[0].enabled);
    assert!(!limits[0].keyed);
    assert!(limits[0].span_inside_one_turn);
    assert!(!limits[0].enforced);

    let mut full = v2_base();
    full.skeleton.nodes[2].local = trs(0.75, 0.25, 1.0, 1.0, 1.0);
    full.constraints
        .push(limit("limit", "arm", -0.5, 0.5, 1.0, true));
    full.validate().expect("full limit validates");
    let sampled = sample(&full, &request(None, 0.0)).expect("samples");
    assert_eq!(rotation(&sampled, "arm"), 0.5);
    let limits = effective_rotation_limits(&full, &"arm".into());
    assert_eq!(limits[0].influence, 1.0);
    assert!(limits[0].enforced);
}

#[test]
fn a_full_turn_span_passes_validation_but_is_inert() {
    let mut doc = v2_base();
    doc.skeleton.nodes[2].local = trs(0.75, 0.25, std::f64::consts::PI + 0.1, 1.0, 1.0);
    doc.constraints.push(limit(
        "limit",
        "arm",
        -std::f64::consts::PI,
        std::f64::consts::PI,
        1.0,
        true,
    ));
    doc.validate().expect("a one-turn span is a valid document");

    let pre = std::f64::consts::PI + 0.1;
    assert_eq!(clamped_with(&doc, "arm"), pre);
    let limits = effective_rotation_limits(&doc, &"arm".into());
    assert!(!limits[0].span_inside_one_turn);
    assert!(!limits[0].enforced);
    assert!(rotation_limit_accepts(
        -std::f64::consts::PI,
        std::f64::consts::PI,
        pre
    ));
}

fn clamped_with(doc: &AnimDocument, node: &str) -> f64 {
    let sampled = sample(doc, &request(None, 0.0)).expect("samples");
    rotation(&sampled, node)
}

#[test]
fn introspection_lists_only_this_node_in_sampler_order() {
    let mut doc = v2_base();
    doc.constraints
        .push(limit("a", "arm", -0.5, 0.5, 1.0, true));
    doc.constraints
        .push(limit("b", "forearm", -1.0, 1.0, 1.0, true));
    doc.constraints
        .push(limit("c", "arm", -0.25, 0.25, 1.0, false));
    doc.constraints
        .push(limit("d", "arm", -2.0, 2.0, 0.5, true));
    doc.validate().expect("stack validates");

    let limits = effective_rotation_limits(&doc, &"arm".into());
    let ids: Vec<&str> = limits
        .iter()
        .map(|entry| entry.constraint.as_str())
        .collect();
    assert_eq!(ids, ["a", "c", "d"]);
    let indices: Vec<usize> = limits.iter().map(|entry| entry.document_index).collect();
    assert_eq!(indices, [0, 2, 3]);
    let enforced: Vec<bool> = limits.iter().map(|entry| entry.enforced).collect();
    assert_eq!(enforced, [true, false, false]);
    assert!(effective_rotation_limits(&doc, &"body".into()).is_empty());
}

#[test]
fn keyed_influence_lowers_the_effective_limit_at_a_time() {
    let mut doc = v2_base();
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
                value: 3.0,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: vec![],
        shear: Vec::new(),
    }];
    doc.constraints
        .push(limit("limit", "arm", -1.5, 1.5, 0.0, true));
    doc.clips[0].influence_tracks = vec![avengine_animator_schema::InfluenceTrack {
        constraint: "limit".into(),
        keys: vec![
            ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 0.5,
                value: 1.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: 0.25,
                interpolation: Interpolation::Linear,
            },
        ],
    }];
    doc.validate().expect("keyed influence document validates");

    let clip: avengine_animator_schema::ClipId = "aim_cycle".into();
    let arm: avengine_animator_schema::NodeId = "arm".into();
    let at_start = effective_rotation_limits_at(&doc, &arm, Some(&clip), 0.0);
    assert_eq!(at_start[0].influence, 0.0);
    assert!(at_start[0].keyed);
    assert!(at_start[0].enabled);
    assert!(!at_start[0].enforced);

    let at_mid = effective_rotation_limits_at(&doc, &arm, Some(&clip), 0.5);
    assert_eq!(at_mid[0].influence, 1.0);
    assert!(at_mid[0].enforced);

    let at_end = effective_rotation_limits_at(&doc, &arm, Some(&clip), 1.0);
    assert!((at_end[0].influence - 0.25).abs() < 1e-12);
    assert!(at_end[0].keyed);
    assert!(!at_end[0].enforced);

    // Without a clip there is no keyed curve to read, so the same entry falls
    // back to its authored constant `blend` and must not claim to be keyed.
    let static_read = effective_rotation_limits(&doc, &arm);
    assert_eq!(static_read[0].influence, 0.0);
    assert!(!static_read[0].keyed);
    assert!(!static_read[0].enforced);

    // At the fully enforced midpoint the exact endpoint is untouched; at the
    // quarter-influenced end the clamp is blended and stays outside.
    let mid = rotation(
        &sample(&doc, &request(Some("aim_cycle"), 0.5)).expect("samples"),
        "arm",
    );
    assert_eq!(mid, 1.5);
    let end = rotation(
        &sample(&doc, &request(Some("aim_cycle"), 1.0)).expect("samples"),
        "arm",
    );
    assert!((end - 2.625).abs() < 1e-12, "got {end}");
}
