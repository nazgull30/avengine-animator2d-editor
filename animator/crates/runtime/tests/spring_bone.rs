//! Focused tests for the schema v2 `spring_bone` solver.
//!
//! The cases build on the committed `rig_v2` fixture and cover the contract the
//! runtime README states: real secondary motion driven by the unconstrained
//! animated pose (the node's own motion and every inherited parent transform),
//! an authored [`SpringHistory`] seed, a bounded fixed-step replay that is a
//! pure function of document plus time, and hard bounds on displacement and
//! velocity so extreme inputs stay finite.

use avengine_animator_runtime::{NodeSample, Sample, SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, Clip, Constraint, ConstraintKind, InfluenceTrack, Interpolation, NodeId,
    NodeTransformTrack, ScalarKey, SpringHistory, SpringSample, Vec2, Vec2Key,
};

const FIXTURE_V2: &str = include_str!("../../schema/tests/fixtures/rig_v2.ron");

/// Rest local translation of the spring node in `rig_v2`.
const FOREARM_LOCAL: Vec2 = Vec2 { x: 1.2, y: 0.0 };

fn v2_base() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V2).expect("rig_v2 parses and validates");
    doc.constraints.clear();
    for clip in &mut doc.clips {
        clip.influence_tracks.clear();
    }
    doc.validate().expect("cleared v2 document validates");
    doc
}

fn request(clip: Option<&str>, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: clip.map(Into::into),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
}

/// Local translation of `id` minus its rest translation in `rig_v2`.
fn offset(sample: &Sample, id: &str) -> Vec2 {
    let local = node(sample, id).local.translation;
    Vec2::new(local.x - FOREARM_LOCAL.x, local.y - FOREARM_LOCAL.y)
}

fn length(vector: Vec2) -> f64 {
    vector.x.hypot(vector.y)
}

fn clip_mut<'a>(doc: &'a mut AnimDocument, id: &str) -> &'a mut Clip {
    doc.clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == id)
        .expect("clip present")
}

/// `aim_cycle` reduced to an empty, unmasked timeline of the requested length.
fn bare_clip(doc: &mut AnimDocument, duration_s: f64, looping: bool) -> &mut Clip {
    let clip = clip_mut(doc, "aim_cycle");
    clip.duration_s = duration_s;
    clip.looping = looping;
    clip.mask = None;
    clip.transform_tracks.clear();
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.influence_tracks.clear();
    clip.events.clear();
    clip
}

fn vec2_key(time_s: f64, x: f64, y: f64) -> Vec2Key {
    Vec2Key {
        time_s,
        value: Vec2::new(x, y),
        interpolation: Interpolation::Linear,
    }
}

fn scalar_key(time_s: f64, value: f64) -> ScalarKey {
    ScalarKey {
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

fn translation_track(node: &str, keys: Vec<Vec2Key>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: NodeId::from(node),
        translation: keys,
        rotation: Vec::new(),
        scale: Vec::new(),
        shear: Vec::new(),
    }
}

fn rotation_track(node: &str, keys: Vec<ScalarKey>) -> NodeTransformTrack {
    NodeTransformTrack {
        node: NodeId::from(node),
        translation: Vec::new(),
        rotation: keys,
        scale: Vec::new(),
        shear: Vec::new(),
    }
}

struct SpringSpec {
    id: &'static str,
    node: &'static str,
    stiffness: f64,
    damping: f64,
    mass: f64,
    gravity: Vec2,
    max_offset: f64,
    capacity: u32,
    samples: Vec<SpringSample>,
    blend: f64,
    enabled: bool,
}

impl SpringSpec {
    fn new() -> Self {
        Self {
            id: "arm_spring",
            node: "forearm",
            stiffness: 12.0,
            damping: 0.4,
            mass: 1.0,
            gravity: Vec2::new(0.0, 0.0),
            max_offset: 0.5,
            capacity: 256,
            samples: Vec::new(),
            blend: 1.0,
            enabled: true,
        }
    }

    fn create(&self) -> Constraint {
        Constraint {
            id: self.id.into(),
            name: String::new(),
            enabled: self.enabled,
            blend: self.blend,
            kind: ConstraintKind::SpringBone {
                node: NodeId::from(self.node),
                stiffness: self.stiffness,
                damping: self.damping,
                mass: self.mass,
                gravity: self.gravity,
                max_offset: self.max_offset,
                history: SpringHistory {
                    capacity: self.capacity,
                    samples: self.samples.clone(),
                },
            },
        }
    }
}

fn approx(left: f64, right: f64, epsilon: f64) {
    assert!(
        (left - right).abs() <= epsilon,
        "expected {right} but got {left} (eps {epsilon})"
    );
}

fn assert_finite_sample(sample: &Sample) {
    for item in &sample.nodes {
        for value in [
            item.local.translation.x,
            item.local.translation.y,
            item.local.rotation_rad,
            item.local.scale.x,
            item.local.scale.y,
            item.world.m11,
            item.world.m12,
            item.world.m21,
            item.world.m22,
            item.world.tx,
            item.world.ty,
        ] {
            assert!(value.is_finite(), "non-finite node field in {}", item.id);
        }
    }
}

#[test]
fn spring_lags_behind_motion_and_recovers_to_rest() {
    let mut doc = v2_base();
    // The whole hierarchy translates 4 units/s for half a second, then holds.
    bare_clip(&mut doc, 10.0, false).transform_tracks = vec![translation_track(
        "body",
        vec![
            vec2_key(0.0, 0.0, 1.5),
            vec2_key(0.5, 2.0, 1.5),
            vec2_key(10.0, 2.0, 1.5),
        ],
    )];
    doc.constraints.push(SpringSpec::new().create());
    doc.validate().unwrap();

    // During the move the trailing mass is measurably behind its target.
    let moving = sample(&doc, &request(Some("aim_cycle"), 0.25)).unwrap();
    assert_finite_sample(&moving);
    let lag = length(offset(&moving, "forearm"));
    assert!(lag > 0.01, "expected inertial lag while moving, got {lag}");
    assert!(
        lag <= 0.5 + 1e-9,
        "lag must stay inside max_offset, got {lag}"
    );

    // Long after the move stopped the offset decays back to rest.
    let settled = sample(&doc, &request(Some("aim_cycle"), 8.0)).unwrap();
    let residual = length(offset(&settled, "forearm"));
    assert!(
        residual < 1e-3,
        "expected the spring to recover, residual {residual}"
    );

    // Only translation moves: the authored rotation and scale are untouched.
    approx(node(&settled, "forearm").local.rotation_rad, 0.0, 1e-12);
    approx(node(&settled, "forearm").local.scale.x, 1.0, 1e-12);
    approx(node(&settled, "forearm").local.scale.y, 1.0, 1e-12);
}

#[test]
fn parent_rotation_drives_a_spring_with_empty_history() {
    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false).transform_tracks = vec![rotation_track(
        "arm",
        vec![scalar_key(0.0, 0.0), scalar_key(0.5, 1.0)],
    )];
    doc.constraints.push(SpringSpec::new().create());
    doc.validate().unwrap();

    // The spring node owns no track of its own: every bit of motion is
    // inherited parent motion, so an empty history still yields real lag.
    let moving = sample(&doc, &request(Some("aim_cycle"), 0.25)).unwrap();
    assert_finite_sample(&moving);
    assert!(
        length(offset(&moving, "forearm")) > 1e-3,
        "parent rotation must drive the spring, got {:?}",
        offset(&moving, "forearm")
    );
}

/// The same document without any animation produces an exactly zero offset:
/// secondary motion is driven by motion, never invented at rest.
#[test]
fn a_static_drive_keeps_the_spring_at_exact_rest() {
    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false);
    doc.constraints.push(SpringSpec::new().create());
    doc.validate().unwrap();

    for time_s in [0.0, 0.25, 1.0, 8.0] {
        let sampled = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        let rest = offset(&sampled, "forearm");
        assert_eq!(rest.x, 0.0);
        assert_eq!(rest.y, 0.0);
    }
}

#[test]
fn authored_history_seeds_the_replay() {
    // A 40-step window is 0.667 s, so a sample at t = 0 is in effect at the
    // origin of every sample below.
    let mut offset_seed = SpringSpec::new();
    offset_seed.capacity = 40;
    offset_seed.damping = 0.1;
    offset_seed.samples = vec![SpringSample {
        time_s: 0.0,
        offset: Vec2::new(0.3, 0.0),
        velocity: Vec2::new(0.0, 0.0),
    }];
    let mut velocity_seed = SpringSpec::new();
    velocity_seed.capacity = 40;
    velocity_seed.damping = 0.1;
    velocity_seed.samples = vec![SpringSample {
        time_s: 0.0,
        offset: Vec2::new(0.0, 0.0),
        velocity: Vec2::new(2.0, 0.0),
    }];

    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false);
    doc.constraints.push(offset_seed.create());
    doc.validate().unwrap();
    let author = sample(&doc, &request(Some("aim_cycle"), 1.0)).unwrap();
    let authored = offset(&author, "forearm");
    // The authored offset decays but is clearly still present, on whichever
    // side of the oscillation the replay ends up.
    let authored_length = length(authored);
    assert!(
        authored_length > 0.05 && authored_length <= 0.3,
        "got {authored:?}"
    );
    approx(authored.y, 0.0, 1e-12);

    // Authored velocity alone also carries motion the static drive cannot.
    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false);
    doc.constraints.push(velocity_seed.create());
    doc.validate().unwrap();
    let pushed = sample(&doc, &request(Some("aim_cycle"), 1.0)).unwrap();
    assert!(length(offset(&pushed, "forearm")) > 0.01);

    // An empty (or too old) history seeds rest instead.
    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false);
    doc.constraints.push(SpringSpec::new().create());
    doc.validate().unwrap();
    let rest = sample(&doc, &request(Some("aim_cycle"), 1.0)).unwrap();
    assert_eq!(offset(&rest, "forearm").x, 0.0);
    assert_eq!(offset(&rest, "forearm").y, 0.0);
}

#[test]
fn looped_and_seeked_sampling_is_order_independent() {
    let mut doc = v2_base();
    // `aim_cycle` keeps its authored looping arm rotation track.
    doc.constraints.push(SpringSpec::new().create());
    doc.validate().unwrap();

    let times = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95];
    let forward: Vec<Sample> = times
        .iter()
        .map(|time_s| sample(&doc, &request(Some("aim_cycle"), *time_s)).unwrap())
        .collect();

    // Repeated, reversed and shuffled seeks never change a sample.
    let reversed: Vec<Sample> = times
        .iter()
        .rev()
        .map(|time_s| sample(&doc, &request(Some("aim_cycle"), *time_s)).unwrap())
        .collect();
    let shuffled: Vec<Sample> = [3usize, 0, 6, 1, 5, 2, 4]
        .iter()
        .map(|index| sample(&doc, &request(Some("aim_cycle"), times[*index])).unwrap())
        .collect();

    for index in 0..times.len() {
        assert_eq!(
            forward[index].nodes,
            reversed[times.len() - 1 - index].nodes
        );
    }
    for (position, index) in [3usize, 0, 6, 1, 5, 2, 4].iter().enumerate() {
        assert_eq!(forward[*index].nodes, shuffled[position].nodes);
    }

    // With a 60-step window the replay covers exactly one period of the
    // 1.0 s loop, so the next loop reports the same secondary motion.
    let mut period_doc = v2_base();
    let mut spec = SpringSpec::new();
    spec.capacity = 60;
    period_doc.constraints.push(spec.create());
    period_doc.validate().unwrap();
    let first = sample(&period_doc, &request(Some("aim_cycle"), 0.3)).unwrap();
    let second = sample(&period_doc, &request(Some("aim_cycle"), 1.3)).unwrap();
    let (first_offset, second_offset) = (offset(&first, "forearm"), offset(&second, "forearm"));
    approx(first_offset.x, second_offset.x, 1e-6);
    approx(first_offset.y, second_offset.y, 1e-6);
}

#[test]
fn extreme_parameters_stay_finite() {
    let mut doc = v2_base();
    bare_clip(&mut doc, 1.0, true).transform_tracks = vec![rotation_track(
        "arm",
        vec![scalar_key(0.0, 0.0), scalar_key(1.0, 0.5)],
    )];
    let mut spec = SpringSpec::new();
    spec.stiffness = 1.0e12;
    spec.damping = 0.0;
    spec.gravity = Vec2::new(1.0e6, -1.0e6);
    spec.max_offset = 1.0e6;
    spec.capacity = 256;
    doc.constraints.push(spec.create());
    doc.validate().unwrap();

    for time_s in [-5.0, 0.0, 0.5, 1.0e6] {
        let sampled = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_finite_sample(&sampled);
        assert!(length(offset(&sampled, "forearm")) <= 1.0e6);
    }
}

#[test]
fn zero_influence_is_an_exact_noop_and_never_mutates_the_document() {
    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false);
    let mut spec = SpringSpec::new();
    spec.damping = 0.1;
    spec.samples = vec![SpringSample {
        time_s: 0.0,
        offset: Vec2::new(0.3, 0.1),
        velocity: Vec2::new(1.0, 0.0),
    }];
    doc.constraints.push(spec.create());
    clip_mut(&mut doc, "aim_cycle").influence_tracks = vec![InfluenceTrack {
        constraint: "arm_spring".into(),
        keys: vec![scalar_key(0.0, 0.0)],
    }];
    doc.validate().unwrap();

    let before = doc.clone();
    let with_spring = sample(&doc, &request(Some("aim_cycle"), 1.0)).unwrap();
    assert_eq!(doc, before, "sampling must never mutate the document");

    let mut without = before.clone();
    without.constraints.clear();
    without
        .clips
        .iter_mut()
        .for_each(|clip| clip.influence_tracks.clear());
    without.validate().unwrap();
    let plain = sample(&without, &request(Some("aim_cycle"), 1.0)).unwrap();
    assert_eq!(with_spring.nodes, plain.nodes);
}

/// Without a clip the drive is the constant animated pose, so the replay
/// settles on the analytic equilibrium `mass * gravity / stiffness`.
#[test]
fn no_clip_settles_on_the_static_equilibrium() {
    let mut doc = v2_base();
    let mut spec = SpringSpec::new();
    spec.stiffness = 4.0;
    spec.damping = 1.0;
    spec.gravity = Vec2::new(0.0, -1.0);
    doc.constraints.push(spec.create());
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(None, 0.0)).unwrap();
    let settled = offset(&sampled, "forearm");
    approx(settled.x, 0.0, 1e-9);
    // 256 steps of critically damped decay reach -0.25 to well under 1e-3.
    approx(settled.y, -0.25, 1e-3);

    // The static drive has no time dependence: another time is identical.
    let later = sample(&doc, &request(None, 3.0)).unwrap();
    let later_offset = offset(&later, "forearm");
    approx(later_offset.x, settled.x, 1e-9);
    approx(later_offset.y, settled.y, 1e-9);
}

/// A unit mass is the legacy behavior: it must reproduce the original
/// integration exactly, and an authored `1.0` is indistinguishable from the
/// field's default.
#[test]
fn a_unit_mass_preserves_the_original_replay() {
    let moving = |mass: Option<f64>| {
        let mut doc = v2_base();
        bare_clip(&mut doc, 10.0, false).transform_tracks = vec![translation_track(
            "body",
            vec![vec2_key(0.0, 0.0, 1.5), vec2_key(0.5, 2.0, 1.5)],
        )];
        let mut spec = SpringSpec::new();
        if let Some(mass) = mass {
            spec.mass = mass;
        }
        doc.constraints.push(spec.create());
        doc.validate().unwrap();
        doc
    };
    let defaulted = moving(None);
    let authored = moving(Some(1.0));

    for time_s in [0.1, 0.25, 0.5, 1.0] {
        let a = sample(&defaulted, &request(Some("aim_cycle"), time_s)).unwrap();
        let b = sample(&authored, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_eq!(a.nodes, b.nodes, "unit mass at {time_s}");
    }
}

/// A heavier mass responds more slowly for the same stiffness and damping, so
/// its lag is measurably larger, while the unit mass stays bounded.
#[test]
fn a_non_unit_mass_changes_the_response_measurably() {
    let moving = |mass: f64| {
        let mut doc = v2_base();
        bare_clip(&mut doc, 10.0, false).transform_tracks = vec![translation_track(
            "body",
            vec![vec2_key(0.0, 0.0, 1.5), vec2_key(0.5, 2.0, 1.5)],
        )];
        let mut spec = SpringSpec::new();
        spec.mass = mass;
        doc.constraints.push(spec.create());
        doc.validate().unwrap();
        doc
    };
    let light = moving(1.0);
    let heavy = moving(4.0);

    let light_lag = length(offset(
        &sample(&light, &request(Some("aim_cycle"), 0.1)).unwrap(),
        "forearm",
    ));
    let heavy_lag = length(offset(
        &sample(&heavy, &request(Some("aim_cycle"), 0.1)).unwrap(),
        "forearm",
    ));
    assert!(
        heavy_lag > light_lag + 1e-3,
        "a heavier mass must lag more: light {light_lag}, heavy {heavy_lag}"
    );
    assert!(heavy_lag <= 0.5 + 1e-9, "mass must not escape max_offset");

    // Under the same gravity acceleration the equilibrium offset scales with
    // mass: `mass * gravity / stiffness`.
    let settled = |mass: f64| {
        let mut doc = v2_base();
        bare_clip(&mut doc, 10.0, false);
        let mut spec = SpringSpec::new();
        spec.stiffness = 4.0;
        spec.damping = 1.0;
        spec.mass = mass;
        spec.gravity = Vec2::new(0.0, -1.0);
        doc.constraints.push(spec.create());
        doc.validate().unwrap();
        offset(&sample(&doc, &request(None, 0.0)).unwrap(), "forearm")
    };
    approx(settled(1.0).y, -0.25, 1e-3);
    approx(settled(1.5).y, -0.375, 5e-3);
}

/// The solver keeps the incoming local for a hand-built document that bypasses
/// validation with a non-positive or non-finite mass, instead of producing NaN.
#[test]
fn an_invalid_mass_leaves_the_incoming_pose_unchanged() {
    let plain = v2_base();
    let baseline = sample(&plain, &request(Some("aim_cycle"), 0.25)).unwrap();

    for mass in [0.0, -2.0, f64::NAN, f64::INFINITY] {
        let mut doc = v2_base();
        bare_clip(&mut doc, 10.0, false).transform_tracks = vec![translation_track(
            "body",
            vec![vec2_key(0.0, 0.0, 1.5), vec2_key(0.5, 2.0, 1.5)],
        )];
        let mut spec = SpringSpec::new();
        spec.mass = mass;
        doc.constraints.push(spec.create());
        // Deliberately skip `validate` to exercise the solver's own guard.
        let sampled = sample(&doc, &request(Some("aim_cycle"), 0.25)).unwrap();
        assert_finite_sample(&sampled);
        assert_eq!(
            offset(&sampled, "forearm"),
            offset(&baseline, "forearm"),
            "mass {mass} must keep the incoming local"
        );
    }
}

#[test]
fn displacement_never_exceeds_max_offset() {
    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false).transform_tracks = vec![translation_track(
        "body",
        vec![vec2_key(0.0, 0.0, 1.5), vec2_key(0.3, 40.0, 1.5)],
    )];
    let mut spec = SpringSpec::new();
    spec.stiffness = 0.0;
    spec.damping = 0.0;
    spec.gravity = Vec2::new(0.0, -1000.0);
    doc.constraints.push(spec.create());
    doc.validate().unwrap();

    for time_s in [0.1, 0.3, 1.0, 6.0] {
        let sampled = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_finite_sample(&sampled);
        let displacement = length(offset(&sampled, "forearm"));
        assert!(
            displacement <= 0.5 + 1e-9,
            "offset {displacement} escaped max_offset at {time_s}"
        );
    }
}

#[test]
fn stack_order_applies_the_spring_on_top_of_earlier_entries() {
    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false).transform_tracks = vec![rotation_track(
        "arm",
        vec![scalar_key(0.0, 0.0), scalar_key(0.5, 1.0)],
    )];
    doc.constraints.push(SpringSpec::new().create());
    // A later entry still sees the spring's output and clamps it normally.
    doc.constraints.push(Constraint {
        id: "forearm_limit".into(),
        name: String::new(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::RotationLimit {
            node: NodeId::from("forearm"),
            min_rad: -0.5,
            max_rad: 0.5,
        },
    });
    doc.validate().unwrap();

    let sampled = sample(&doc, &request(Some("aim_cycle"), 0.25)).unwrap();
    assert_finite_sample(&sampled);
    // The spring's translational lag survives the later rotation limit.
    assert!(length(offset(&sampled, "forearm")) > 1e-3);
    approx(node(&sampled, "forearm").local.rotation_rad, 0.0, 1e-12);
}

// ---------------------------------------------------------------------------
// Overlapping secondary motion for adjacent parent→child `spring_bone` entries
// ---------------------------------------------------------------------------

/// Rest local translation of `body`, `arm` and `forearm` in `rig_v2`.
const BODY_LOCAL: Vec2 = Vec2 { x: 0.0, y: 1.5 };
const ARM_LOCAL: Vec2 = Vec2 { x: 0.75, y: 0.25 };

/// Local translation of `id` minus its rest translation in `rig_v2`.
fn displacement(sample: &Sample, id: &str, rest: Vec2) -> Vec2 {
    let local = node(sample, id).local.translation;
    Vec2::new(local.x - rest.x, local.y - rest.y)
}

fn body_displacement(sample: &Sample) -> Vec2 {
    displacement(sample, "body", BODY_LOCAL)
}

fn arm_displacement(sample: &Sample) -> Vec2 {
    displacement(sample, "arm", ARM_LOCAL)
}

fn chain_spec(id: &'static str, node: &'static str) -> SpringSpec {
    SpringSpec {
        id,
        node,
        ..SpringSpec::new()
    }
}

/// `root` turns 0.6 rad over half a second, so every child origin moves and the
/// whole `body → arm → forearm` stack has a moving drive to trail behind.
fn chain_doc(nodes: &[&'static str]) -> AnimDocument {
    let mut doc = v2_base();
    bare_clip(&mut doc, 10.0, false).transform_tracks = vec![rotation_track(
        "root",
        vec![
            scalar_key(0.0, 0.0),
            scalar_key(0.5, 0.6),
            scalar_key(10.0, 0.6),
        ],
    )];
    let names = ["body_spring", "arm_spring", "forearm_spring"];
    for (slot, node) in nodes.iter().enumerate() {
        let id: &'static str = names[slot];
        doc.constraints.push(chain_spec(id, node).create());
    }
    doc.validate().unwrap();
    doc
}

#[test]
fn earlier_spring_movement_feeds_the_next_chain_link() {
    let full = chain_doc(&["body", "arm", "forearm"]);
    let one_link = chain_doc(&["arm", "forearm"]);
    let standalone = chain_doc(&["forearm"]);
    let body_only = chain_doc(&["body"]);

    for time_s in [0.1, 0.25, 0.4, 0.8] {
        let sampled_full = sample(&full, &request(Some("aim_cycle"), time_s)).unwrap();
        let sampled_link = sample(&one_link, &request(Some("aim_cycle"), time_s)).unwrap();
        let sampled_alone = sample(&standalone, &request(Some("aim_cycle"), time_s)).unwrap();
        let sampled_body = sample(&body_only, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_finite_sample(&sampled_full);

        let tip_full = offset(&sampled_full, "forearm");
        let tip_link = offset(&sampled_link, "forearm");
        let tip_alone = offset(&sampled_alone, "forearm");
        let gap = |left: Vec2, right: Vec2| length(Vec2::new(left.x - right.x, left.y - right.y));

        // Each extra link above the tip changes the tip's motion: the chain is
        // coupled, not a set of independent per-joint springs.
        assert!(
            gap(tip_full, tip_alone) > 1e-4,
            "the fed tip must differ from the standalone tip at {time_s}: {tip_full:?} vs {tip_alone:?}"
        );
        assert!(
            gap(tip_link, tip_alone) > 1e-4,
            "one feeding link must already change the tip at {time_s}"
        );
        assert!(
            gap(tip_full, tip_link) > 1e-6,
            "the second feeding link must add its own contribution at {time_s}"
        );

        // The chain never reaches backwards: the head spring is identical to
        // the same spring sampled alone.
        assert_eq!(
            body_displacement(&sampled_full),
            body_displacement(&sampled_body)
        );
        assert!(
            length(offset(&sampled_full, "forearm")) <= 0.5 + 1e-9,
            "the fed link keeps its own max_offset"
        );
    }
}

#[test]
fn individual_lag_stays_tunable_along_a_fed_chain() {
    let soft_tip = {
        let mut doc = chain_doc(&["arm", "forearm"]);
        if let ConstraintKind::SpringBone { stiffness, .. } = &mut doc.constraints[1].kind {
            *stiffness = 4.0;
        }
        doc.validate().unwrap();
        doc
    };
    let stiff_tip = {
        let mut doc = chain_doc(&["arm", "forearm"]);
        if let ConstraintKind::SpringBone { stiffness, .. } = &mut doc.constraints[1].kind {
            *stiffness = 120.0;
        }
        doc.validate().unwrap();
        doc
    };

    let soft = sample(&soft_tip, &request(Some("aim_cycle"), 0.25)).unwrap();
    let stiff = sample(&stiff_tip, &request(Some("aim_cycle"), 0.25)).unwrap();
    let (soft_tip_offset, stiff_tip_offset) = (offset(&soft, "forearm"), offset(&stiff, "forearm"));

    // Both links read the same parent feed, but their own stiffness decides how
    // far each trails: that is the per-entry lag knob of the chain.
    assert!(length(soft_tip_offset) > length(stiff_tip_offset) + 1e-3);
    assert!(length(soft_tip_offset) <= 0.5 + 1e-9);
    assert!(length(stiff_tip_offset) <= 0.5 + 1e-9);
    // The feed itself does not depend on the child's parameters.
    assert_eq!(arm_displacement(&soft), arm_displacement(&stiff));
}

/// `mass` shapes the same point-mass integration rather than selecting a
/// different solver. `stiffness` and `damping` remain per-entry tuning knobs,
/// and repeatability must hold for every authored mass.
#[test]
fn a_tuned_chain_repeats_identically_and_damping_tunes_the_settle() {
    let chain_with_tip = |damping: f64| {
        let mut doc = chain_doc(&["arm", "forearm"]);
        if let ConstraintKind::SpringBone { damping: tip, .. } = &mut doc.constraints[1].kind {
            *tip = damping;
        }
        doc.validate().unwrap();
        doc
    };
    let light = chain_with_tip(0.05);
    let heavy = chain_with_tip(0.95);
    let rebuilt = chain_with_tip(0.05);

    // The same document and time always yields the same chain, and an
    // independently rebuilt document with the same parameters agrees exactly.
    for time_s in [0.55, 0.7, 1.0, 1.5] {
        let first = sample(&light, &request(Some("aim_cycle"), time_s)).unwrap();
        let second = sample(&light, &request(Some("aim_cycle"), time_s)).unwrap();
        let twin = sample(&rebuilt, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_eq!(first.nodes, second.nodes, "repeat at {time_s}");
        assert_eq!(first.nodes, twin.nodes, "rebuild at {time_s}");
    }

    // The 0.6 rad drive stops at 0.5 s. Near-critical damping settles the fed
    // tip quickly, while light damping keeps a measurably larger trail.
    for time_s in [1.5, 2.0, 3.0] {
        let light_trail = length(offset(
            &sample(&light, &request(Some("aim_cycle"), time_s)).unwrap(),
            "forearm",
        ));
        let heavy_trail = length(offset(
            &sample(&heavy, &request(Some("aim_cycle"), time_s)).unwrap(),
            "forearm",
        ));
        assert!(
            light_trail > heavy_trail + 1e-3,
            "damping must tune the settle at {time_s}: light {light_trail}, heavy {heavy_trail}"
        );
        assert!(light_trail <= 0.5 + 1e-9);
    }
}

#[test]
fn non_unit_masses_stay_repeatable_along_a_chain() {
    let tuned_chain = |masses: [f64; 2]| {
        let mut doc = chain_doc(&["arm", "forearm"]);
        for (constraint, mass) in doc.constraints.iter_mut().zip(masses) {
            if let ConstraintKind::SpringBone { mass: value, .. } = &mut constraint.kind {
                *value = mass;
            }
        }
        doc.validate().unwrap();
        doc
    };
    let heavy = tuned_chain([2.0, 3.0]);
    let rebuilt = tuned_chain([2.0, 3.0]);
    let unit = tuned_chain([1.0, 1.0]);

    for time_s in [0.1, 0.25, 0.5, 1.0] {
        let first = sample(&heavy, &request(Some("aim_cycle"), time_s)).unwrap();
        let second = sample(&heavy, &request(Some("aim_cycle"), time_s)).unwrap();
        let twin = sample(&rebuilt, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_eq!(first.nodes, second.nodes, "repeat at {time_s}");
        assert_eq!(first.nodes, twin.nodes, "rebuild at {time_s}");
        assert_finite_sample(&first);

        let unit_sample = sample(&unit, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_ne!(
            offset(&first, "forearm"),
            offset(&unit_sample, "forearm"),
            "a non-unit mass must change the fed tip at {time_s}"
        );
    }
}

#[test]
fn a_disabled_zero_weight_or_later_link_leaves_the_child_standalone() {
    let standalone = sample(&chain_doc(&["forearm"]), &request(Some("aim_cycle"), 0.25)).unwrap();

    // Disabled earlier entry.
    let mut disabled = chain_doc(&["arm", "forearm"]);
    disabled.constraints[0].enabled = false;
    disabled.validate().unwrap();
    let disabled_sample = sample(&disabled, &request(Some("aim_cycle"), 0.25)).unwrap();
    assert_eq!(disabled_sample.nodes, standalone.nodes);

    // Zero influence earlier entry.
    let mut muted = chain_doc(&["arm", "forearm"]);
    clip_mut(&mut muted, "aim_cycle").influence_tracks = vec![InfluenceTrack {
        constraint: "body_spring".into(),
        keys: vec![scalar_key(0.0, 0.0)],
    }];
    muted.validate().unwrap();
    let muted_sample = sample(&muted, &request(Some("aim_cycle"), 0.25)).unwrap();
    assert_eq!(muted_sample.nodes, standalone.nodes);

    // Document order decides: a child spring placed before its parent spring
    // cannot observe it and stays standalone.
    let mut reordered = v2_base();
    bare_clip(&mut reordered, 10.0, false).transform_tracks = vec![rotation_track(
        "root",
        vec![
            scalar_key(0.0, 0.0),
            scalar_key(0.5, 0.6),
            scalar_key(10.0, 0.6),
        ],
    )];
    reordered
        .constraints
        .push(chain_spec("forearm_spring", "forearm").create());
    reordered
        .constraints
        .push(chain_spec("arm_spring", "arm").create());
    reordered.validate().unwrap();
    let reordered_sample = sample(&reordered, &request(Some("aim_cycle"), 0.25)).unwrap();
    assert_eq!(
        offset(&reordered_sample, "forearm"),
        offset(&standalone, "forearm")
    );
}

#[test]
fn unrelated_springs_neither_feed_nor_disturb_each_other() {
    const TARGET_LOCAL: Vec2 = Vec2 { x: 1.5, y: 0.5 };

    let forearm_only = chain_doc(&["forearm"]);
    let mut target_only = chain_doc(&[]);
    target_only
        .constraints
        .push(chain_spec("target_spring", "ik_target").create());
    target_only.validate().unwrap();
    let mut combined = chain_doc(&["forearm"]);
    // `ik_target` is a sibling branch of `root`, so neither node is an ancestor
    // of the other and no chain link exists between them.
    combined
        .constraints
        .push(chain_spec("target_spring", "ik_target").create());
    combined.validate().unwrap();

    for time_s in [0.1, 0.25, 0.6, 2.0] {
        let alone = sample(&forearm_only, &request(Some("aim_cycle"), time_s)).unwrap();
        let target = sample(&target_only, &request(Some("aim_cycle"), time_s)).unwrap();
        let both = sample(&combined, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_eq!(
            offset(&alone, "forearm"),
            offset(&both, "forearm"),
            "an unrelated spring must not perturb the tip at {time_s}"
        );
        assert_eq!(
            displacement(&target, "ik_target", TARGET_LOCAL),
            displacement(&both, "ik_target", TARGET_LOCAL),
            "the unrelated spring must not be disturbed at {time_s}"
        );
    }
}

#[test]
fn chained_springs_stay_pure_under_seeks_and_loops() {
    let mut doc = v2_base();
    let clip = bare_clip(&mut doc, 1.0, true);
    clip.transform_tracks = vec![rotation_track(
        "root",
        vec![scalar_key(0.0, 0.0), scalar_key(1.0, 0.5)],
    )];
    for (slot, node) in ["body", "arm", "forearm"].iter().enumerate() {
        let id: &'static str = ["body_spring", "arm_spring", "forearm_spring"][slot];
        let mut spec = chain_spec(id, node);
        // One period of the 1.0 s loop, so the chain repeats per loop.
        spec.capacity = 60;
        doc.constraints.push(spec.create());
    }
    doc.validate().unwrap();

    let times = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95];
    let forward: Vec<Sample> = times
        .iter()
        .map(|time_s| sample(&doc, &request(Some("aim_cycle"), *time_s)).unwrap())
        .collect();
    let reversed: Vec<Sample> = times
        .iter()
        .rev()
        .map(|time_s| sample(&doc, &request(Some("aim_cycle"), *time_s)).unwrap())
        .collect();
    let order = [3usize, 0, 6, 1, 5, 2, 4];
    let shuffled: Vec<Sample> = order
        .iter()
        .map(|index| sample(&doc, &request(Some("aim_cycle"), times[*index])).unwrap())
        .collect();

    for index in 0..times.len() {
        assert_eq!(
            forward[index].nodes,
            reversed[times.len() - 1 - index].nodes
        );
        assert_eq!(forward[order[index]].nodes, shuffled[index].nodes);
    }

    let first = sample(&doc, &request(Some("aim_cycle"), 0.3)).unwrap();
    let second = sample(&doc, &request(Some("aim_cycle"), 1.3)).unwrap();
    for rest in [
        ("body", BODY_LOCAL),
        ("arm", ARM_LOCAL),
        ("forearm", FOREARM_LOCAL),
    ] {
        let (a, b) = (
            displacement(&first, rest.0, rest.1),
            displacement(&second, rest.0, rest.1),
        );
        approx(a.x, b.x, 1e-6);
        approx(a.y, b.y, 1e-6);
    }
}

/// One frame at the spring solver's fixed replay step, so a frame-aligned
/// sequence places the replay windows end to end across the loop boundary.
const FRAME_S: f64 = 1.0 / 60.0;

/// A looping one-second `root` rotation driving a three-link non-unit-mass
/// `body -> arm -> forearm` chain. The masses, stiffnesses and travel limits
/// differ per link so a seek has to reproduce the fed chain, not one spring.
fn loop_chain_doc() -> AnimDocument {
    let mut doc = v2_base();
    let clip = bare_clip(&mut doc, 1.0, true);
    // The loop endpoint returns to the start value, so the seam is continuous:
    // a wrapped seek cannot change which side of a discontinuous key it lands
    // on just because `rem_euclid` shifted the phase by one ulp.
    clip.transform_tracks = vec![rotation_track(
        "root",
        vec![
            scalar_key(0.0, 0.0),
            scalar_key(0.5, 0.6),
            scalar_key(1.0, 0.0),
        ],
    )];
    for (id, node, mass, stiffness, damping, max_offset) in [
        ("body_spring", "body", 0.5, 9.0, 0.5, 0.4),
        ("arm_spring", "arm", 2.0, 14.0, 0.45, 0.35),
        ("forearm_spring", "forearm", 3.5, 20.0, 0.4, 0.3),
    ] {
        let mut spec = chain_spec(id, node);
        spec.mass = mass;
        spec.stiffness = stiffness;
        spec.damping = damping;
        spec.max_offset = max_offset;
        // Keep the replay window below one loop period so the origin crosses
        // the loop boundary at low times, where the seed is rest.
        spec.capacity = 30;
        doc.constraints.push(spec.create());
    }
    doc.validate().unwrap();
    doc
}

/// Compare every sampled node field within `epsilon`.
fn assert_nodes_close(left: &Sample, right: &Sample, epsilon: f64, label: &str) {
    assert_eq!(left.nodes.len(), right.nodes.len());
    for (a, b) in left.nodes.iter().zip(&right.nodes) {
        assert_eq!(a.id, b.id);
        for (value, reference) in [
            (a.local.translation.x, b.local.translation.x),
            (a.local.translation.y, b.local.translation.y),
            (a.local.rotation_rad, b.local.rotation_rad),
            (a.local.scale.x, b.local.scale.x),
            (a.local.scale.y, b.local.scale.y),
            (a.world.m11, b.world.m11),
            (a.world.m12, b.world.m12),
            (a.world.m21, b.world.m21),
            (a.world.m22, b.world.m22),
            (a.world.tx, b.world.tx),
            (a.world.ty, b.world.ty),
        ] {
            assert!(
                (value - reference).abs() <= epsilon,
                "{label}: expected {reference} but got {value} (eps {epsilon})"
            );
        }
    }
}

/// Direct seeks at the same frame times must equal a sequential playback that
/// sampled every earlier frame, for a non-unit-mass chain: the replay carries
/// no live state from the previous frame. Repeated and nonmonotone seeks,
/// including the wrapped loop boundary, change nothing.
#[test]
fn direct_seeks_match_sequential_playback_for_a_massive_chain() {
    let doc = loop_chain_doc();
    let before = doc.clone();

    // Sequential playback: one sample per 1/60 s frame across two loops,
    // including the exact `duration_s` seek that wraps to the start.
    let playback: Vec<Sample> = (0..=120)
        .map(|frame| sample(&doc, &request(Some("aim_cycle"), frame as f64 * FRAME_S)).unwrap())
        .collect();

    // The tip really moves, so this is not a degenerate all-zero comparison.
    assert!(length(offset(&playback[17], "forearm")) > 1e-3);
    assert_eq!(playback[0].nodes, playback[60].nodes);

    // Direct seeks in a repeated, nonmonotone order at the same frames.
    let script = [
        0usize, 17, 17, 60, 1, 119, 59, 120, 2, 45, 45, 90, 0, 30, 15, 90,
    ];
    for &frame in &script {
        let direct = sample(&doc, &request(Some("aim_cycle"), frame as f64 * FRAME_S)).unwrap();
        assert_eq!(
            direct.nodes, playback[frame].nodes,
            "direct seek differs from sequential playback at frame {frame}"
        );
    }

    // A backward sweep and the same frames reached from later loops.
    for frame in (0..=120).rev() {
        let time_s = frame as f64 * FRAME_S;
        let direct = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_eq!(direct.nodes, playback[frame].nodes, "reverse frame {frame}");
        if frame % 10 == 0 {
            // `+ 3.0` is three whole loop periods, so only floating-point
            // normalization separates the wrapped time from the frame time.
            let wrapped = sample(&doc, &request(Some("aim_cycle"), time_s + 3.0)).unwrap();
            assert_nodes_close(
                &wrapped,
                &playback[frame],
                1e-9,
                &format!("frame {frame} wrapped"),
            );
        }
    }

    // The wrapped end of the loop is the start, and sampling mutates nothing.
    let at_end = sample(&doc, &request(Some("aim_cycle"), 1.0)).unwrap();
    assert_eq!(at_end.nodes, playback[0].nodes);
    assert_eq!(doc, before);
}

/// The free `sample` entry point, the `Sampler` trait path on an independent
/// document clone and a fresh direct seek agree bit for bit. Document scope is
/// local: sampling one request leaves the document and later requests intact.
#[test]
fn spring_sampling_paths_and_document_clones_agree() {
    let doc = loop_chain_doc();
    let clone = doc.clone();

    for time_s in [0.0, 0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95, 1.0] {
        let direct = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        let via_trait = <Sample as avengine_animator_runtime::Sampler>::evaluate(
            &clone,
            &request(Some("aim_cycle"), time_s),
        )
        .unwrap();
        assert_eq!(
            direct.nodes, via_trait.nodes,
            "sample and Sampler paths differ at {time_s}"
        );
    }

    // A clip switch away and back does not change the spring result.
    let with_clip = sample(&doc, &request(Some("aim_cycle"), 0.4)).unwrap();
    let _without_clip = sample(&doc, &request(None, 0.4)).unwrap();
    let again = sample(&doc, &request(Some("aim_cycle"), 0.4)).unwrap();
    assert_eq!(with_clip.nodes, again.nodes);
    assert_eq!(doc, clone);
}

#[test]
fn a_chained_stack_stays_bounded_at_extreme_parameters() {
    let mut doc = v2_base();
    bare_clip(&mut doc, 1.0, true).transform_tracks = vec![rotation_track(
        "root",
        vec![scalar_key(0.0, 0.0), scalar_key(1.0, 2.5)],
    )];
    for (slot, node) in ["body", "arm", "forearm"].iter().enumerate() {
        let id: &'static str = ["body_spring", "arm_spring", "forearm_spring"][slot];
        let mut spec = chain_spec(id, node);
        spec.stiffness = 1.0e12;
        spec.damping = 0.0;
        spec.gravity = Vec2::new(1.0e6, -1.0e6);
        spec.max_offset = 2.0;
        spec.capacity = 256;
        doc.constraints.push(spec.create());
    }
    doc.validate().unwrap();

    for time_s in [-5.0, 0.0, 0.25, 1.0, 1.0e6] {
        let sampled = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_finite_sample(&sampled);
        // Per-entry bounds compose along the chain: no link escapes its own
        // `max_offset`, so the summed displacement stays finite and bounded.
        for (offset_value, node) in [
            (body_displacement(&sampled), "body"),
            (arm_displacement(&sampled), "arm"),
            (offset(&sampled, "forearm"), "forearm"),
        ] {
            assert!(
                length(offset_value) <= 2.0 + 1e-9,
                "{node} escaped its max_offset at {time_s}: {offset_value:?}"
            );
        }
    }
}

#[test]
fn chained_sampling_cost_stays_proportional_to_the_spring_count() {
    use std::time::{Duration, Instant};

    // A bake is one `sample` per key time, so 120 samples is the cost shape of
    // baking a 120-key clip. A recursive chain replay would grow with
    // `capacity ^ depth` instead of `depth`, and blow through this guard.
    let single = chain_doc(&["forearm"]);
    let chain = chain_doc(&["body", "arm", "forearm"]);
    let times: Vec<f64> = (0..120).map(|index| index as f64 / 120.0).collect();
    let run = |doc: &AnimDocument| {
        let started = Instant::now();
        for time_s in &times {
            sample(doc, &request(Some("aim_cycle"), *time_s)).unwrap();
        }
        started.elapsed()
    };

    // Warm both paths so the comparison is not dominated by first-touch costs.
    let _ = run(&single);
    let _ = run(&chain);
    let single_time = run(&single).max(Duration::from_micros(10));
    let chain_time = run(&chain);

    assert!(
        chain_time <= single_time * 6 + Duration::from_millis(250),
        "a three-link chain must stay within a small multiple of one spring: \
         one spring {single_time:?}, three-link chain {chain_time:?}"
    );
}

/// A looping one-second clip whose start and end poses differ: the root rotates
/// `0.0 -> 0.3 -> 0.6` rad, so the authored jump sits exactly on the loop seam.
/// Sampling just below `duration_s` and at it therefore reads opposite sides of
/// that jump, while the same requested time stays a pure function of the
/// document. The non-unit-mass chain is the same one the continuous-loop parity
/// test uses.
fn seam_chain_doc() -> AnimDocument {
    let mut doc = v2_base();
    let clip = bare_clip(&mut doc, 1.0, true);
    clip.transform_tracks = vec![rotation_track(
        "root",
        vec![
            scalar_key(0.0, 0.0),
            scalar_key(0.5, 0.3),
            scalar_key(1.0, 0.6),
        ],
    )];
    for (id, node, mass, stiffness, damping, max_offset) in [
        ("body_spring", "body", 0.5, 9.0, 0.5, 0.4),
        ("arm_spring", "arm", 2.0, 14.0, 0.45, 0.35),
        ("forearm_spring", "forearm", 3.5, 20.0, 0.4, 0.3),
    ] {
        let mut spec = chain_spec(id, node);
        spec.mass = mass;
        spec.stiffness = stiffness;
        spec.damping = damping;
        spec.max_offset = max_offset;
        // The window stays below one loop period, so its origin crosses the
        // loop boundary at low times where the seed is rest.
        spec.capacity = 30;
        doc.constraints.push(spec.create());
    }
    doc.validate().unwrap();
    doc
}

/// The remaining seam sensitivity of a looping clip with different start and end
/// poses is the authored discontinuity, never drift at one requested frame.
///
/// At an identical frame time a direct seek is bit-identical to sequential
/// playback, to a repeated seek and to a reverse sweep, and the exact seam wraps
/// to the start frame. Adjacent representable times sit on opposite sides of the
/// authored jump (this fixture measures `0.57` rig units of forearm lag between
/// `1.0` and `next_down(1.0)`); each side is exactly reproducible and is not
/// averaged across. A whole-period shifted request is a different `f64`, so its
/// replay instants can land on the other side of the seam and legitimately
/// differ: of the 121 frame times, 24 differ by up to `4.4e-2` under a `+3.0`
/// shift, and each of those has a replay instant exactly on the seam in one
/// representation; the remaining shifted times stay within `1e-12`. That shift
/// is compared to itself only, so no tolerance pretends the seam is continuous.
#[test]
fn a_discontinuous_loop_seam_is_not_same_frame_drift() {
    let doc = seam_chain_doc();
    let before = doc.clone();

    // Sequential playback at the fixed replay step across two loops.
    let playback: Vec<Sample> = (0..=120)
        .map(|frame| sample(&doc, &request(Some("aim_cycle"), frame as f64 * FRAME_S)).unwrap())
        .collect();

    // Both sides of the authored jump are real motion, so this is not a
    // degenerate comparison.
    assert!(length(offset(&playback[17], "forearm")) > 1e-3);

    // Same requested `f64` => bit-identical output, whatever the order or path.
    // This is the property drift at one frame would break.
    let script = [0usize, 17, 17, 60, 1, 119, 59, 120, 2, 45, 45, 90, 0, 30];
    for &frame in &script {
        let direct = sample(&doc, &request(Some("aim_cycle"), frame as f64 * FRAME_S)).unwrap();
        assert_eq!(
            direct.nodes, playback[frame].nodes,
            "direct seek differs from sequential playback at frame {frame}"
        );
    }
    for frame in (0..=120).rev() {
        let direct = sample(&doc, &request(Some("aim_cycle"), frame as f64 * FRAME_S)).unwrap();
        assert_eq!(direct.nodes, playback[frame].nodes, "reverse frame {frame}");
    }

    // The exact seam wraps to the start frame bit for bit; it is not a separate
    // third value and it is not smoothed toward the end pose.
    let at_seam = sample(&doc, &request(Some("aim_cycle"), 1.0)).unwrap();
    let at_start = sample(&doc, &request(Some("aim_cycle"), 0.0)).unwrap();
    assert_eq!(at_seam.nodes, at_start.nodes);
    assert_eq!(at_seam.nodes, playback[0].nodes);

    // Adjacent representable times around the seam. Each is sampled as a
    // sequential-playback frame and as a direct seek at the same `f64`, so a
    // repeating call on either side cannot drift.
    let below = f64::from_bits(1.0f64.to_bits() - 1);
    let above = f64::from_bits(1.0f64.to_bits() + 1);
    let mut neighbouring = Vec::new();
    for time_s in [below, 1.0, above] {
        let playback_sample = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        let direct = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        assert_eq!(playback_sample.nodes, direct.nodes, "neighbour {time_s}");
        neighbouring.push(playback_sample);
    }
    let (below_sample, seam_sample, above_sample) =
        (&neighbouring[0], &neighbouring[1], &neighbouring[2]);

    // Just above the seam is already the wrapped start pose, so it agrees with
    // the seam itself to rounding. Just below it is still driven by the end
    // pose, so it must not: the jump is the authored discontinuity, and no
    // tolerance hides it or forces continuity.
    assert_nodes_close(above_sample, seam_sample, 1e-12, "just above the seam");
    let seam_lag = offset(seam_sample, "forearm");
    let below_lag = offset(below_sample, "forearm");
    let jump = (below_lag.x - seam_lag.x).hypot(below_lag.y - seam_lag.y);
    assert!(
        jump > 1e-2,
        "expected the authored seam jump below the loop end, measured {jump}"
    );

    // A whole-period shift is a different `f64` request: its replay instants can
    // land on the opposite side of the seam. It is only required to be a pure
    // function of its own time, never equal to the unshifted frame.
    for frame in [0usize, 1, 17, 45, 60, 90] {
        let shifted = frame as f64 * FRAME_S + 3.0;
        let first = sample(&doc, &request(Some("aim_cycle"), shifted)).unwrap();
        let second = sample(&doc, &request(Some("aim_cycle"), shifted)).unwrap();
        assert_eq!(first.nodes, second.nodes, "shifted frame {frame}");
    }

    // The free entry point and the `Sampler` trait agree on both seam sides too.
    for time_s in [below, 1.0, above] {
        let direct = sample(&doc, &request(Some("aim_cycle"), time_s)).unwrap();
        let via_trait = <Sample as avengine_animator_runtime::Sampler>::evaluate(
            &doc,
            &request(Some("aim_cycle"), time_s),
        )
        .unwrap();
        assert_eq!(direct.nodes, via_trait.nodes, "paths differ at {time_s}");
    }

    assert_eq!(doc, before, "sampling mutated the document");
}

/// Largest absolute difference over the fields a whole-period shift must
/// preserve: local translation/rotation and the resulting world translation.
fn max_node_difference(left: &Sample, right: &Sample) -> f64 {
    let mut largest: f64 = 0.0;
    for (a, b) in left.nodes.iter().zip(&right.nodes) {
        assert_eq!(a.id, b.id);
        for (value, reference) in [
            (a.local.translation.x, b.local.translation.x),
            (a.local.translation.y, b.local.translation.y),
            (a.local.rotation_rad, b.local.rotation_rad),
            (a.world.tx, b.world.tx),
            (a.world.ty, b.world.ty),
        ] {
            largest = largest.max((value - reference).abs());
        }
    }
    largest
}

/// The same fixture as [`seam_chain_doc`] but with an authored end rotation.
///
/// `0.6` is the discontinuous seam used by the seam test; `0.0` makes the loop
/// endpoint match the start, so the only difference between the two documents is
/// the authored jump, not the replay.
fn seam_chain_doc_with_end(end_rotation: f64) -> AnimDocument {
    let mut doc = seam_chain_doc();
    let clip = clip_mut(&mut doc, "aim_cycle");
    clip.transform_tracks = vec![rotation_track(
        "root",
        vec![
            scalar_key(0.0, 0.0),
            scalar_key(0.5, 0.3),
            scalar_key(1.0, end_rotation),
        ],
    )];
    doc.validate().unwrap();
    doc
}

/// A whole-period shift repeats the clip phase, so any difference at a shifted
/// frame is either the authored loop discontinuity or hidden replay state.
///
/// A `root` track whose end matches its start is exactly whole-period invariant:
/// all `121` frame times agree within `1e-12` under `+1`, `+2`, `+3` and `+5`
/// periods, so the replay carries no live state into a later loop. The
/// discontinuous fixture differs only where the one authored jump crosses a
/// replay instant: `24` of `121` frames under `+3.0`, up to `4.4e-2`, while
/// every request repeated at the same `f64` stays bit-identical. That count and
/// magnitude are the seam itself, never drift at an equivalent frame.
#[test]
fn whole_period_shifts_only_differ_across_an_authored_seam() {
    let continuous = seam_chain_doc_with_end(0.0);
    for shift in [1.0f64, 2.0, 3.0, 5.0] {
        for frame in 0..=120usize {
            let time_s = frame as f64 * FRAME_S;
            let base = sample(&continuous, &request(Some("aim_cycle"), time_s)).unwrap();
            let shifted =
                sample(&continuous, &request(Some("aim_cycle"), time_s + shift)).unwrap();
            let difference = max_node_difference(&base, &shifted);
            assert!(
                difference <= 1e-12,
                "continuous loop drifted by {difference} at frame {frame} under +{shift}"
            );
        }
    }

    let discontinuous = seam_chain_doc();
    let mut differing = 0usize;
    let mut furthest: f64 = 0.0;
    for frame in 0..=120usize {
        let time_s = frame as f64 * FRAME_S;
        let shifted = time_s + 3.0;
        let base = sample(&discontinuous, &request(Some("aim_cycle"), time_s)).unwrap();
        let moved = sample(&discontinuous, &request(Some("aim_cycle"), shifted)).unwrap();
        // Same requested `f64` => bit-identical, shifted or not.
        assert_eq!(
            base.nodes,
            sample(&discontinuous, &request(Some("aim_cycle"), time_s))
                .unwrap()
                .nodes
        );
        assert_eq!(
            moved.nodes,
            sample(&discontinuous, &request(Some("aim_cycle"), shifted))
                .unwrap()
                .nodes
        );
        let difference = max_node_difference(&base, &moved);
        if difference > 1e-12 {
            differing += 1;
            furthest = furthest.max(difference);
        }
    }
    assert_eq!(differing, 24, "the seam-neighbour count changed");
    assert!(
        (4.0e-2..=4.4e-2).contains(&furthest),
        "the seam-neighbour magnitude changed: {furthest}"
    );
}
