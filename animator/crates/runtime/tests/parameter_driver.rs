//! Focused tests for dependency-ordered `parameter_driver` sampling.
//!
//! The fixture is a three-node v3 skeleton `a -> b -> c` with one clip that
//! keys `a.rotation`; every case drives one local channel from another through
//! the shared sampling path, so keyed sources, blend weighting, clamping and
//! order-independent multi-hop evaluation are visible on sampled locals.

use avengine_animator_runtime::{
    EvaluationStep, Sample, SampleRequest, evaluation_order, sample,
};
use avengine_animator_schema::{
    AnimDocument, Constraint, ConstraintId, ConstraintKind, Interpolation, NodeId,
    ParameterChannel, ScalarKey,
};

const V3_RON: &str = r#"(
    schema_version: 3,
    name: "parameter drivers",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "a",
                name: "A",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "b",
                name: "B",
                parent: Some("a"),
                rest: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "c",
                name: "C",
                parent: Some("b"),
                rest: (translation: (x: 2.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 2.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
    ),
    slots: [],
    skins: [(id: "default", name: "Default", slots: [])],
    default_skin: "default",
    layers: [],
    masks: [],
    poses: [],
    clips: [(
        id: "turn",
        name: "Turn",
        duration_s: 2.0,
        looping: false,
        mask: None,
        transform_tracks: [(
            node: "a",
            translation: [],
            rotation: [
                (time_s: 0.0, value: 0.0, interpolation: (mode: "linear")),
                (time_s: 2.0, value: 1.0, interpolation: (mode: "linear")),
            ],
            scale: [],
        )],
        attachment_tracks: [],
        draw_order_tracks: [],
        events: [],
    )],
    constraints: [],
)"#;

fn base() -> AnimDocument {
    AnimDocument::from_ron(V3_RON).expect("v3 driver fixture is valid")
}

fn driver(
    id: &str,
    driver_node: &str,
    driver_channel: ParameterChannel,
    target_node: &str,
    target_channel: ParameterChannel,
) -> Constraint {
    Constraint {
        id: ConstraintId::from(id),
        name: id.to_owned(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::ParameterDriver {
            driver: NodeId::from(driver_node),
            driver_channel,
            driver_from: -1.0,
            driver_to: 1.0,
            target: NodeId::from(target_node),
            target_channel,
            target_from: 0.0,
            target_to: 10.0,
        },
    }
}

fn clip_request(time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: Some("turn".into()),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn local(sample: &Sample, id: &str) -> avengine_animator_schema::Transform2d {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
        .local
}

fn close_to(actual: f64, expected: f64, tolerance: f64, context: &str) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{context}: expected {expected}, got {actual}"
    );
}

#[test]
fn a_keyed_driver_maps_its_sampled_value_onto_the_target() {
    let mut document = base();
    document.constraints.push(driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    document.validate().expect("driver document validates");

    // a.rotation runs 0 -> 1 rad over two seconds, so the mid-sample is 0.5.
    let sample = sample(&document, &clip_request(1.0)).expect("samples");
    close_to(local(&sample, "a").rotation_rad, 0.5, 1e-12, "driver value");
    // progress = (0.5 + 1) / 2 = 0.75, mapped onto 0..10.
    close_to(
        local(&sample, "b").translation.x,
        7.5,
        1e-12,
        "mapped value",
    );
    // Untouched components keep their sampled values.
    close_to(
        local(&sample, "b").translation.y,
        0.0,
        0.0,
        "other component",
    );
    close_to(
        local(&sample, "b").rotation_rad,
        0.0,
        0.0,
        "target rotation",
    );
}

#[test]
fn the_mapping_holds_at_both_ends_instead_of_extrapolating() {
    let mut document = base();
    document.constraints.push(driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    document.validate().expect("driver document validates");
    // Clip keys stay inside the driver range, so clamp both ends by shrinking
    // the driver range around them.
    if let ConstraintKind::ParameterDriver {
        driver_from,
        driver_to,
        ..
    } = &mut document.constraints[0].kind
    {
        *driver_from = 0.25;
        *driver_to = 0.75;
    }
    document.validate().expect("narrowed range is valid");

    let low = sample(&document, &clip_request(0.0)).expect("samples");
    close_to(local(&low, "b").translation.x, 0.0, 0.0, "clamped low end");
    let high = sample(&document, &clip_request(2.0)).expect("samples");
    close_to(
        local(&high, "b").translation.x,
        10.0,
        0.0,
        "clamped high end",
    );
}

#[test]
fn a_multi_hop_chain_is_evaluated_in_dependency_order_not_array_order() {
    let mut forward = base();
    forward.constraints.push(driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    // b.translation_x then drives c.rotation over its own 0..10 range.
    forward.constraints.push(Constraint {
        id: ConstraintId::from("b_to_c"),
        name: "b_to_c".to_owned(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::ParameterDriver {
            driver: NodeId::from("b"),
            driver_channel: ParameterChannel::TranslationX,
            driver_from: 0.0,
            driver_to: 10.0,
            target: NodeId::from("c"),
            target_channel: ParameterChannel::Rotation,
            target_from: 0.0,
            target_to: -2.0,
        },
    });
    forward.validate().expect("chain validates");

    // The same chain stored backwards: a resolver that trusted array order would
    // read the un-driven b.translation_x here.
    let mut reversed = forward.clone();
    reversed.constraints.reverse();

    let time_s = 1.0;
    let forward_sample = sample(&forward, &clip_request(time_s)).expect("samples");
    let reversed_sample = sample(&reversed, &clip_request(time_s)).expect("samples");
    assert_eq!(
        forward_sample, reversed_sample,
        "array order must not matter"
    );

    // Closed form: a.rotation 0.5 -> 7.5 -> c.rotation -1.5.
    close_to(
        local(&forward_sample, "c").rotation_rad,
        -1.5,
        1e-12,
        "second hop",
    );
}

#[test]
fn a_blend_weights_the_driver_like_any_other_entry() {
    let mut document = base();
    let mut entry = driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    );
    entry.blend = 0.25;
    document.constraints.push(entry);
    document.validate().expect("driver document validates");

    let sample = sample(&document, &clip_request(1.0)).expect("samples");
    // The un-driven b.translation_x is 1.0 (its local); the driven value is 7.5.
    close_to(
        local(&sample, "b").translation.x,
        1.0 + (7.5 - 1.0) * 0.25,
        1e-12,
        "blended driver",
    );
}

#[test]
fn one_node_can_drive_another_channel_of_itself_and_scale_channels_work() {
    let mut document = base();
    document.constraints.push(driver(
        "a_scale_to_rotation",
        "a",
        ParameterChannel::ScaleX,
        "a",
        ParameterChannel::Rotation,
    ));
    if let ConstraintKind::ParameterDriver {
        driver_from,
        driver_to,
        ..
    } = &mut document.constraints[0].kind
    {
        *driver_from = 1.0;
        *driver_to = 2.0;
    }
    if let ConstraintKind::ParameterDriver {
        target_from,
        target_to,
        ..
    } = &mut document.constraints[0].kind
    {
        *target_from = 0.0;
        *target_to = 0.5;
    }
    // The driving scale is keyed on the same node so the mapping is observable.
    let mut clip = document.clips[0].clone();
    let track = clip
        .transform_tracks
        .iter_mut()
        .find(|track| track.node.as_str() == "a")
        .expect("clip keys a");
    track.scale = vec![
        avengine_animator_schema::Vec2Key {
            time_s: 0.0,
            value: avengine_animator_schema::Vec2::new(1.0, 1.0),
            interpolation: Interpolation::Linear,
        },
        avengine_animator_schema::Vec2Key {
            time_s: 2.0,
            value: avengine_animator_schema::Vec2::new(2.0, 1.0),
            interpolation: Interpolation::Linear,
        },
    ];
    document.clips[0] = clip;
    document.validate().expect("driver document validates");

    let sample = sample(&document, &clip_request(1.0)).expect("samples");
    close_to(local(&sample, "a").scale.x, 1.5, 1e-12, "driver scale");
    close_to(
        local(&sample, "a").rotation_rad,
        0.25,
        1e-12,
        "driven rotation",
    );
}

#[test]
fn a_keyed_influence_track_weights_a_driver_across_the_clip() {
    let mut document = base();
    document.constraints.push(driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    document.clips[0]
        .influence_tracks
        .push(avengine_animator_schema::InfluenceTrack {
            constraint: ConstraintId::from("a_to_b"),
            keys: vec![
                ScalarKey {
                    time_s: 0.0,
                    value: 0.0,
                    interpolation: Interpolation::Linear,
                },
                ScalarKey {
                    time_s: 2.0,
                    value: 1.0,
                    interpolation: Interpolation::Linear,
                },
            ],
        });
    document.validate().expect("driver document validates");

    let start = sample(&document, &clip_request(0.0)).expect("samples");
    close_to(
        local(&start, "b").translation.x,
        1.0,
        1e-12,
        "zero influence leaves the target",
    );
    let mid = sample(&document, &clip_request(1.0)).expect("samples");
    // influence 0.5 between the undriven 1.0 and the fully driven 7.5.
    close_to(
        local(&mid, "b").translation.x,
        1.0 + (7.5 - 1.0) * 0.5,
        1e-12,
        "keyed influence",
    );
}

#[test]
fn a_disabled_driver_leaves_the_target_untouched() {
    let mut document = base();
    let mut entry = driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    );
    entry.enabled = false;
    document.constraints.push(entry);
    document.validate().expect("driver document validates");

    let sample = sample(&document, &clip_request(1.0)).expect("samples");
    close_to(
        local(&sample, "b").translation.x,
        1.0,
        0.0,
        "disabled driver is inert",
    );
}

#[test]
fn a_document_without_drivers_samples_exactly_as_before() {
    let document = base();
    let sample = sample(&document, &clip_request(1.0)).expect("samples");
    close_to(local(&sample, "a").rotation_rad, 0.5, 1e-12, "clip value");
    close_to(local(&sample, "b").translation.x, 1.0, 0.0, "base local");
    close_to(local(&sample, "c").translation.x, 2.0, 0.0, "base local");
}

#[test]
fn a_driver_and_independent_inheritance_compose_on_the_same_rig() {
    // `a` turns 0.5 rad while `b` drops its parent's rotation and is driven on
    // its own rotation: the driver must land on the sampled local, and the world
    // must use the filtered parent frame rather than `a`'s full frame.
    let mut document = base();
    document.skeleton.nodes[1].inherit_rotation = false;
    let mut entry = driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::Rotation,
    );
    if let ConstraintKind::ParameterDriver { target_to, .. } = &mut entry.kind {
        *target_to = 0.8;
    }
    document.constraints.push(entry);
    document
        .validate()
        .expect("a driver and an independent inheritance flag coexist");

    let driven = sample(&document, &clip_request(1.0)).expect("samples");
    // progress = (0.5 + 1) / 2 = 0.75, mapped onto 0..0.8 rad, in document axes.
    close_to(
        local(&driven, "b").rotation_rad,
        0.6,
        1e-12,
        "driven rotation",
    );
    let b = driven
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "b")
        .expect("node present");
    // Dropping the parent rotation keeps `b` at its local offset instead of
    // swinging it onto `a`'s 0.5 rad arc.
    close_to(b.world.tx, 1.0, 1e-12, "b world x");
    close_to(b.world.ty, 0.0, 1e-12, "b world y");
    close_to(b.world.m11, 0.6f64.cos(), 1e-12, "b world m11");
    close_to(b.world.m21, 0.6f64.sin(), 1e-12, "b world m21");

    // The same document with full inheritance still composes the driven local
    // onto the parent rotation, so the two features stay independent.
    document.skeleton.nodes[1].inherit_rotation = true;
    document.validate().expect("full inheritance is valid");
    let mirrored = sample(&document, &clip_request(1.0)).expect("samples");
    close_to(
        local(&mirrored, "b").rotation_rad,
        0.6,
        1e-12,
        "driven rotation is flag-independent",
    );
    let mirrored_b = mirrored
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "b")
        .expect("node present");
    close_to(mirrored_b.world.tx, 0.5f64.cos(), 1e-12, "inherited world x");
    close_to(mirrored_b.world.ty, 0.5f64.sin(), 1e-12, "inherited world y");
}

#[test]
fn a_driver_on_a_scale_channel_survives_dropped_parent_scale() {
    // `a` keeps scale 1; `b` drops the parent scale and is driven on scale x,
    // so the sampled world must carry the driven scale and no parent stretch.
    let mut document = base();
    document.skeleton.nodes[0].local.scale = avengine_animator_schema::Vec2::new(2.0, 2.0);
    document.skeleton.nodes[1].inherit_scale = false;
    document.skeleton.nodes[1].inherit_rotation = false;
    let mut entry = driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::ScaleX,
    );
    if let ConstraintKind::ParameterDriver {
        target_from,
        target_to,
        ..
    } = &mut entry.kind
    {
        *target_from = 1.0;
        *target_to = 3.0;
    }
    document.constraints.push(entry);
    document.validate().expect("driver and dropped parent scale coexist");

    let driven = sample(&document, &clip_request(1.0)).expect("samples");
    // progress 0.75 over 1..3 gives 2.5 on `b`'s own scale.
    close_to(local(&driven, "b").scale.x, 2.5, 1e-12, "driven scale");
    let b = driven
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "b")
        .expect("node present");
    // The parent's 2x scale is dropped alongside its rotation, so the world
    // linear part is the driven 2.5, not 5, and the origin stays at the offset.
    close_to(b.world.m11, 2.5, 1e-12, "b world scale x");
    close_to(b.world.m21, 0.0, 1e-12, "b world rotation is dropped");
    close_to(b.world.tx, 1.0, 1e-12, "b world x");
}

#[test]
fn the_reported_order_matches_the_sampler_prepass_and_document_stack() {
    let mut document = base();
    // Store the two-hop chain backwards: the consumer first, its writer last.
    document.constraints.push(Constraint {
        id: ConstraintId::from("b_to_c"),
        name: "b_to_c".to_owned(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::ParameterDriver {
            driver: NodeId::from("b"),
            driver_channel: ParameterChannel::TranslationX,
            driver_from: 0.0,
            driver_to: 10.0,
            target: NodeId::from("c"),
            target_channel: ParameterChannel::Rotation,
            target_from: 0.0,
            target_to: -2.0,
        },
    });
    document.constraints.push(driver(
        "a_to_b",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    document.constraints.push(Constraint {
        id: ConstraintId::from("limit"),
        name: "limit".to_owned(),
        enabled: true,
        blend: 1.0,
        kind: ConstraintKind::RotationLimit {
            node: NodeId::from("c"),
            min_rad: -3.0,
            max_rad: 3.0,
        },
    });
    document.validate().expect("backwards chain and limit validate");

    let order = evaluation_order(&document).expect("order resolves");
    let ids = |steps: &[EvaluationStep]| -> Vec<String> {
        steps.iter().map(|step| step.id.to_string()).collect()
    };
    assert_eq!(ids(&order.driver_prepass), ["a_to_b", "b_to_c"]);
    assert_eq!(
        order
            .driver_prepass
            .iter()
            .map(|step| step.document_index)
            .collect::<Vec<_>>(),
        [1, 0]
    );
    assert_eq!(
        order
            .driver_prepass
            .iter()
            .map(|step| step.driver_depth)
            .collect::<Vec<_>>(),
        [Some(0), Some(1)]
    );
    // Drivers never run in the document-ordered stack phase.
    assert_eq!(ids(&order.constraint_stack), ["limit"]);
    assert_eq!(order.constraint_stack[0].document_index, 2);
    assert_eq!(order.constraint_stack[0].driver_depth, None);

    // An empty stack reports two empty phases rather than failing.
    let plain = evaluation_order(&base()).expect("plain document resolves");
    assert!(plain.driver_prepass.is_empty());
    assert!(plain.constraint_stack.is_empty());

    // The same document that the sampler rejects fails the same way here.
    let mut duplicate = base();
    duplicate.constraints.push(driver(
        "first",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    duplicate.constraints.push(driver(
        "second",
        "a",
        ParameterChannel::Rotation,
        "b",
        ParameterChannel::TranslationX,
    ));
    let sample_error = sample(&duplicate, &clip_request(0.0)).expect_err("duplicate writer fails");
    let order_error = evaluation_order(&duplicate).expect_err("duplicate writer fails");
    assert_eq!(order_error, sample_error);
}
