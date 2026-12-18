use avengine_animator_runtime::{
    CrossfadeRequest, DiscreteTrackPolicy, MixError, MixLayer, MixLayerMode, MixRequest, Sample,
    SampleRequest, crossfade, mix, sample,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentKey, AttachmentTrack, DrawOrderKey, DrawOrderTrack, InfluenceTrack,
    Interpolation, Mask, NodeTransformTrack, ScalarKey, Transform2d, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    doc.validate().expect("disabled constraints validate");
    doc
}

fn mix_request(layers: Vec<MixLayer>) -> MixRequest {
    MixRequest {
        pose: None,
        skin: "default".into(),
        layers,
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    }
}

fn layer(clip: &str, time_s: f64, weight: f64, mode: MixLayerMode) -> MixLayer {
    MixLayer {
        clip: clip.into(),
        time_s,
        weight,
        mode,
        enabled: true,
        mask: None,
    }
}

fn base_sample(doc: &AnimDocument) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .unwrap()
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a avengine_animator_runtime::NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
}

fn slot<'a>(sample: &'a Sample, id: &str) -> &'a avengine_animator_runtime::SlotSample {
    sample
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == id)
        .expect("slot present")
}

fn approx(left: f64, right: f64, epsilon: f64) {
    assert!(
        (left - right).abs() <= epsilon,
        "expected {right} but got {left} (eps {epsilon})"
    );
}

fn add_empty_clip(doc: &mut AnimDocument, id: &str) {
    let mut clip = doc.clips[0].clone();
    clip.id = id.into();
    clip.mask = None;
    clip.transform_tracks.clear();
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.events.clear();
    doc.clips.push(clip);
}

fn add_rotation_track(doc: &mut AnimDocument, clip_id: &str, node_id: &str, keys: &[(f64, f64)]) {
    let clip = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == clip_id)
        .expect("clip exists");
    clip.transform_tracks.push(NodeTransformTrack {
        node: node_id.into(),
        translation: vec![],
        rotation: keys
            .iter()
            .map(|&(time_s, value)| ScalarKey {
                time_s,
                value,
                interpolation: Default::default(),
            })
            .collect(),
        scale: vec![],
        shear: Vec::new(),
    });
}

fn add_translation_track(
    doc: &mut AnimDocument,
    clip_id: &str,
    node_id: &str,
    keys: &[(f64, Vec2)],
) {
    let clip = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == clip_id)
        .expect("clip exists");
    clip.transform_tracks.push(NodeTransformTrack {
        node: node_id.into(),
        translation: keys
            .iter()
            .map(|&(time_s, value)| Vec2Key {
                time_s,
                value,
                interpolation: Default::default(),
            })
            .collect(),
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    });
}

#[test]
fn override_weights_zero_one_and_midpoint() {
    let doc = fixture();
    let base = base_sample(&doc);

    let zero = mix(
        &doc,
        &mix_request(vec![layer("idle", 0.4, 0.0, MixLayerMode::Override)]),
    )
    .unwrap();
    assert_eq!(zero.nodes, base.nodes);
    assert_eq!(zero.slots, base.slots);
    assert_eq!(zero.drawables, base.drawables);

    let one = mix(
        &doc,
        &mix_request(vec![layer("idle", 0.4, 1.0, MixLayerMode::Override)]),
    )
    .unwrap();
    let direct = sample(&doc, &SampleRequest::clip("idle", "default", 0.4)).unwrap();
    assert_eq!(one.nodes, direct.nodes);
    assert_eq!(one.slots, direct.slots);
    assert_eq!(one.drawables, direct.drawables);

    let half = mix(
        &doc,
        &mix_request(vec![layer("idle", 0.4, 0.5, MixLayerMode::Override)]),
    )
    .unwrap();
    approx(node(&half, "arm").local.rotation_rad, 0.125, 1e-12);
    approx(node(&half, "arm").local.scale.x, 1.02, 1e-12);
    approx(node(&half, "arm").local.scale.y, 1.02, 1e-12);
    approx(node(&half, "body").local.translation.x, 0.01, 1e-12);
    // Unkeyed body translation.y stays at its base value.
    approx(node(&half, "body").local.translation.y, 1.5, 1e-12);
    // Composite sample metadata is fixed and documented.
    assert_eq!(half.clip, None);
    assert_eq!(half.time_s, 0.0);
    assert_eq!(half.pose, None);
    assert_eq!(half.skin.as_str(), "default");
}

#[test]
fn override_preserves_unkeyed_and_masked_channels() {
    let mut doc = fixture();
    // Track root in idle, but the clip's `upper` mask excludes root.
    add_translation_track(
        &mut doc,
        "idle",
        "root",
        &[(0.0, Vec2::new(9.0, 9.0)), (1.0, Vec2::new(9.0, 9.0))],
    );
    doc.masks.push(Mask {
        id: "body_only".into(),
        name: "Body Only".into(),
        nodes: vec!["body".into()],
        slots: vec![],
        invert: false,
    });
    doc.validate().unwrap();

    let request = MixRequest {
        pose: Some("aim".into()),
        skin: "default".into(),
        layers: vec![MixLayer {
            clip: "idle".into(),
            time_s: 0.4,
            weight: 1.0,
            mode: MixLayerMode::Override,
            enabled: true,
            mask: Some("body_only".into()),
        }],
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    };
    let mixed = mix(&doc, &request).unwrap();
    // Base pose "aim" sets arm rotation to 0.5; layer mask excludes arm so it
    // is preserved. Body is allowed and overridden to 0.02.
    approx(node(&mixed, "arm").local.rotation_rad, 0.5, 1e-12);
    approx(node(&mixed, "arm").local.translation.x, 0.75, 1e-12);
    approx(node(&mixed, "arm").local.translation.y, 0.25, 1e-12);
    approx(node(&mixed, "arm").local.scale.x, 1.0, 1e-12);
    approx(node(&mixed, "body").local.translation.x, 0.02, 1e-12);
    // Clip mask excludes root, so root stays at its base value.
    approx(node(&mixed, "root").local.translation.x, 0.0, 1e-12);
    // The arm slot is masked out of the layer's discrete track selection too,
    // so it keeps its default attachment and draw order.
    assert_eq!(
        slot(&mixed, "arm_slot").attachment_id,
        Some("arm_rect".into())
    );
    assert_eq!(slot(&mixed, "arm_slot").draw_order, 1);
}

#[test]
fn additive_uses_base_pose_delta_and_raw_radians() {
    let mut doc = fixture();
    // `other` keys arm rotation from 5.0 (well past pi) and body x.
    add_empty_clip(&mut doc, "other");
    add_rotation_track(&mut doc, "other", "arm", &[(0.0, 5.0), (1.0, 5.0)]);
    add_translation_track(
        &mut doc,
        "other",
        "body",
        &[(0.0, Vec2::new(0.4, 1.5)), (1.0, Vec2::new(0.4, 1.5))],
    );
    doc.validate().unwrap();

    let request = MixRequest {
        pose: Some("aim".into()),
        skin: "default".into(),
        layers: vec![layer("other", 0.0, 0.5, MixLayerMode::Additive)],
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    };
    let mixed = mix(&doc, &request).unwrap();
    // Base arm rotation is 0.5; delta is 5.0 - 0.5 = 4.5, scaled by 0.5.
    approx(node(&mixed, "arm").local.rotation_rad, 2.75, 1e-12);
    // Base body x is 0.0; delta 0.4 scaled by 0.5.
    approx(node(&mixed, "body").local.translation.x, 0.2, 1e-12);
    approx(node(&mixed, "body").local.translation.y, 1.5, 1e-12);
    // Untouched arm translation stays at the base pose.
    approx(node(&mixed, "arm").local.translation.x, 0.75, 1e-12);
    approx(node(&mixed, "arm").local.scale.x, 1.0, 1e-12);

    let full = mix(
        &doc,
        &MixRequest {
            pose: Some("aim".into()),
            skin: "default".into(),
            layers: vec![layer("other", 0.0, 1.0, MixLayerMode::Additive)],
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
        },
    )
    .unwrap();
    assert_eq!(node(&full, "arm").local.rotation_rad, 5.0);

    let zero = mix(
        &doc,
        &MixRequest {
            pose: Some("aim".into()),
            skin: "default".into(),
            layers: vec![layer("other", 0.0, 0.0, MixLayerMode::Additive)],
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
        },
    )
    .unwrap();
    approx(node(&zero, "arm").local.rotation_rad, 0.5, 1e-12);
    approx(node(&zero, "body").local.translation.x, 0.0, 1e-12);
}

#[test]
fn ordered_override_then_additive_composition() {
    let mut doc = fixture();
    add_empty_clip(&mut doc, "a");
    add_rotation_track(&mut doc, "a", "arm", &[(0.0, 0.4), (1.0, 0.4)]);
    add_translation_track(
        &mut doc,
        "a",
        "body",
        &[(0.0, Vec2::new(0.2, 1.5)), (1.0, Vec2::new(0.2, 1.5))],
    );
    add_empty_clip(&mut doc, "b");
    add_rotation_track(&mut doc, "b", "arm", &[(0.0, 1.0), (1.0, 1.0)]);
    doc.validate().unwrap();

    let mixed = mix(
        &doc,
        &mix_request(vec![
            layer("a", 0.0, 1.0, MixLayerMode::Override),
            layer("b", 0.0, 0.5, MixLayerMode::Override),
        ]),
    )
    .unwrap();
    approx(node(&mixed, "arm").local.rotation_rad, 0.7, 1e-12);
    // B does not key body translation, so A's override is preserved.
    approx(node(&mixed, "body").local.translation.x, 0.2, 1e-12);

    let additive = mix(
        &doc,
        &mix_request(vec![
            layer("a", 0.0, 1.0, MixLayerMode::Override),
            layer("b", 0.0, 0.5, MixLayerMode::Additive),
        ]),
    )
    .unwrap();
    // Override gives 0.4; additive delta is (1.0 - 0.0) * 0.5.
    approx(node(&additive, "arm").local.rotation_rad, 0.9, 1e-12);
    approx(node(&additive, "body").local.translation.x, 0.2, 1e-12);
}

#[test]
fn discrete_tracks_respect_policy_weight_mask_times_and_drawables() {
    let mut doc = fixture();
    doc.masks.push(Mask {
        id: "no_slots".into(),
        name: "No Slots".into(),
        nodes: vec![],
        slots: vec![],
        invert: false,
    });
    add_empty_clip(&mut doc, "alt_clip");
    let alt = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "alt_clip")
        .unwrap();
    alt.attachment_tracks.push(AttachmentTrack {
        slot: "arm_slot".into(),
        keys: vec![
            AttachmentKey {
                time_s: 0.0,
                attachment: Some("arm_rect".into()),
            },
            AttachmentKey {
                time_s: 0.5,
                attachment: None,
            },
        ],
    });
    alt.draw_order_tracks.push(DrawOrderTrack {
        slot: "arm_slot".into(),
        keys: vec![
            DrawOrderKey {
                time_s: 0.0,
                draw_order: -1,
            },
            DrawOrderKey {
                time_s: 0.5,
                draw_order: 5,
            },
        ],
    });
    doc.validate().unwrap();

    // idle at 0.6 selects hand_circle, draw order 3.
    let topmost = mix(
        &doc,
        &mix_request(vec![
            layer("idle", 0.6, 1.0, MixLayerMode::Override),
            layer("alt_clip", 0.1, 1.0, MixLayerMode::Override),
        ]),
    )
    .unwrap();
    assert_eq!(
        slot(&topmost, "arm_slot").attachment_id,
        Some("arm_rect".into())
    );
    assert_eq!(slot(&topmost, "arm_slot").draw_order, -1);
    // draw_order -1 moves arm_slot before body_slot (draw_order 0).
    assert_eq!(
        topmost
            .drawables
            .iter()
            .map(|item| item.slot.as_str())
            .collect::<Vec<_>>(),
        vec!["arm_slot", "body_slot"]
    );

    let bottommost = mix(
        &doc,
        &MixRequest {
            discrete_policy: DiscreteTrackPolicy::BottommostActiveLayer,
            ..mix_request(vec![
                layer("idle", 0.6, 1.0, MixLayerMode::Override),
                layer("alt_clip", 0.1, 1.0, MixLayerMode::Override),
            ])
        },
    )
    .unwrap();
    assert_eq!(
        slot(&bottommost, "arm_slot").attachment_id,
        Some("hand_circle".into())
    );
    assert_eq!(slot(&bottommost, "arm_slot").draw_order, 3);

    // A zero-weight top layer does not select discrete tracks.
    let zero_weight = mix(
        &doc,
        &mix_request(vec![
            layer("idle", 0.6, 1.0, MixLayerMode::Override),
            layer("alt_clip", 0.1, 0.0, MixLayerMode::Override),
        ]),
    )
    .unwrap();
    assert_eq!(
        slot(&zero_weight, "arm_slot").attachment_id,
        Some("hand_circle".into())
    );
    assert_eq!(slot(&zero_weight, "arm_slot").draw_order, 3);

    // A layer mask excluding slots gates the layer's discrete tracks.
    let masked = mix(
        &doc,
        &MixRequest {
            discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
            ..mix_request(vec![
                layer("idle", 0.6, 1.0, MixLayerMode::Override),
                MixLayer {
                    clip: "alt_clip".into(),
                    time_s: 0.1,
                    weight: 1.0,
                    mode: MixLayerMode::Override,
                    enabled: true,
                    mask: Some("no_slots".into()),
                },
            ])
        },
    )
    .unwrap();
    assert_eq!(
        slot(&masked, "arm_slot").attachment_id,
        Some("hand_circle".into())
    );
    assert_eq!(slot(&masked, "arm_slot").draw_order, 3);

    // Attachment key `None` hides the slot at the layer's independent time.
    let hidden = mix(
        &doc,
        &mix_request(vec![layer("alt_clip", 0.6, 1.0, MixLayerMode::Override)]),
    )
    .unwrap();
    assert_eq!(slot(&hidden, "arm_slot").attachment_id, None);
    assert!(!slot(&hidden, "arm_slot").visible);
    assert!(
        hidden
            .drawables
            .iter()
            .all(|item| item.slot.as_str() != "arm_slot")
    );
    // Body slot stays visible.
    assert_eq!(
        hidden
            .drawables
            .iter()
            .map(|item| item.slot.as_str())
            .collect::<Vec<_>>(),
        vec!["body_slot"]
    );
}

#[test]
fn crossfade_endpoints_midpoint_determinism_and_discrete_policy() {
    let mut doc = fixture();
    add_empty_clip(&mut doc, "other");
    add_rotation_track(&mut doc, "other", "arm", &[(0.0, 0.75), (1.0, 0.75)]);
    add_translation_track(
        &mut doc,
        "other",
        "body",
        &[(0.0, Vec2::new(0.1, 1.5)), (1.0, Vec2::new(0.1, 1.5))],
    );
    doc.validate().unwrap();

    let make = |blend: f64| CrossfadeRequest {
        from_clip: "idle".into(),
        from_time_s: 0.4,
        to_clip: "other".into(),
        to_time_s: 0.4,
        blend,
        mask: None,
        pose: None,
        skin: "default".into(),
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    };

    let start = crossfade(&doc, &make(0.0)).unwrap();
    let idle = sample(&doc, &SampleRequest::clip("idle", "default", 0.4)).unwrap();
    assert_eq!(start.nodes, idle.nodes);
    approx(node(&start, "arm").local.rotation_rad, 0.25, 1e-12);
    approx(node(&start, "body").local.translation.x, 0.02, 1e-12);

    let end = crossfade(&doc, &make(1.0)).unwrap();
    let other = sample(&doc, &SampleRequest::clip("other", "default", 0.4)).unwrap();
    assert_eq!(end.nodes, other.nodes);
    approx(node(&end, "arm").local.rotation_rad, 0.75, 1e-12);
    approx(node(&end, "body").local.translation.x, 0.1, 1e-12);

    let mid = crossfade(&doc, &make(0.5)).unwrap();
    let mid_again = crossfade(&doc, &make(0.5)).unwrap();
    assert_eq!(mid, mid_again);
    approx(node(&mid, "arm").local.rotation_rad, 0.5, 1e-12);
    approx(node(&mid, "body").local.translation.x, 0.06, 1e-12);
    // `other` does not key arm scale: base 1.0 and idle 1.04 average to 1.02.
    approx(node(&mid, "arm").local.scale.x, 1.02, 1e-12);

    assert_eq!(
        crossfade(&doc, &make(f64::NAN)).unwrap_err(),
        MixError::InvalidBlend
    );
    assert_eq!(
        crossfade(&doc, &make(1.5)).unwrap_err(),
        MixError::InvalidBlend
    );
}

#[test]
fn post_mix_constraints_run_once_and_drive_ik() {
    // Partial constraint blend makes repeated solving observable: mixing a
    // single clip must exactly match one ordinary sample.
    let mut doc = fixture();
    doc.constraints[0].enabled = true;
    doc.constraints[0].blend = 0.5;
    doc.validate().unwrap();
    let mixed = mix(
        &doc,
        &mix_request(vec![layer("idle", 0.4, 1.0, MixLayerMode::Override)]),
    )
    .unwrap();
    let direct = sample(&doc, &SampleRequest::clip("idle", "default", 0.4)).unwrap();
    assert_eq!(mixed.nodes, direct.nodes);
    assert_eq!(mixed.slots, direct.slots);
    assert_eq!(mixed.drawables, direct.drawables);

    // Full IK after combining two layers reaches the target from the mixed
    // locals: constraints run once after local combination.
    let mut doc = fixture();
    doc.constraints[0].enabled = true;
    add_empty_clip(&mut doc, "other");
    add_rotation_track(&mut doc, "other", "arm", &[(0.0, 0.9), (1.0, 0.9)]);
    doc.validate().unwrap();
    let mixed = mix(
        &doc,
        &mix_request(vec![
            layer("idle", 0.4, 1.0, MixLayerMode::Override),
            layer("other", 0.0, 0.5, MixLayerMode::Additive),
        ]),
    )
    .unwrap();
    let tip = node(&mixed, "arm");
    let length = doc
        .skeleton
        .nodes
        .iter()
        .find(|item| item.id.as_str() == "arm")
        .unwrap()
        .length
        .unwrap();
    let tip_world = tip.world.transform_point(Vec2::new(length, 0.0));
    let target = node(&mixed, "ik_target").world;
    let distance = (tip_world.x - target.tx).hypot(tip_world.y - target.ty);
    assert!(distance <= 0.001, "IK tip distance {distance}");
}

#[test]
fn errors_are_explicit_and_serializable() {
    let doc = fixture();
    let cases = vec![
        (
            MixRequest {
                skin: "missing".into(),
                ..mix_request(vec![])
            },
            MixError::UnknownSkin {
                skin: "missing".into(),
            },
        ),
        (
            MixRequest {
                pose: Some("missing".into()),
                ..mix_request(vec![])
            },
            MixError::UnknownPose {
                pose: "missing".into(),
            },
        ),
        (
            mix_request(vec![layer("missing", 0.0, 1.0, MixLayerMode::Override)]),
            MixError::UnknownClip {
                layer: 0,
                clip: "missing".into(),
            },
        ),
        (
            MixRequest {
                layers: vec![MixLayer {
                    clip: "idle".into(),
                    time_s: 0.0,
                    weight: 1.0,
                    mode: MixLayerMode::Override,
                    enabled: true,
                    mask: Some("missing".into()),
                }],
                ..mix_request(vec![])
            },
            MixError::UnknownMask {
                layer: 0,
                mask: "missing".into(),
            },
        ),
        (
            mix_request(vec![layer("idle", f64::NAN, 1.0, MixLayerMode::Override)]),
            MixError::NonFiniteTime { layer: 0 },
        ),
        (
            mix_request(vec![layer("idle", 0.0, 1.1, MixLayerMode::Override)]),
            MixError::InvalidWeight { layer: 0 },
        ),
        (
            mix_request(vec![layer("idle", 0.0, -0.1, MixLayerMode::Override)]),
            MixError::InvalidWeight { layer: 0 },
        ),
        (
            mix_request(vec![layer(
                "idle",
                0.0,
                f64::INFINITY,
                MixLayerMode::Override,
            )]),
            MixError::InvalidWeight { layer: 0 },
        ),
    ];
    for (request, expected) in cases {
        assert_eq!(mix(&doc, &request).unwrap_err(), expected);
    }
    // Invalid IDs are still reported on a zero-weight layer.
    assert_eq!(
        mix(
            &doc,
            &mix_request(vec![layer("missing", 0.0, 0.0, MixLayerMode::Additive)])
        )
        .unwrap_err(),
        MixError::UnknownClip {
            layer: 0,
            clip: "missing".into()
        }
    );
    let error = MixError::InvalidWeight { layer: 2 };
    let json = serde_json::to_string(&error).unwrap();
    assert_eq!(serde_json::from_str::<MixError>(&json).unwrap(), error);
    let error = MixError::NonFiniteTime { layer: 1 };
    let json = serde_json::to_string(&error).unwrap();
    assert_eq!(serde_json::from_str::<MixError>(&json).unwrap(), error);
}

#[test]
fn requests_roundtrip_and_document_is_not_mutated() {
    let doc = fixture();
    let snapshot = doc.clone();
    let request = MixRequest {
        pose: Some("aim".into()),
        skin: "default".into(),
        layers: vec![
            layer("idle", 0.4, 0.5, MixLayerMode::Override),
            MixLayer {
                clip: "idle".into(),
                time_s: 2.4,
                weight: 0.25,
                mode: MixLayerMode::Additive,
                enabled: true,
                mask: Some("upper".into()),
            },
        ],
        discrete_policy: DiscreteTrackPolicy::BottommostActiveLayer,
    };
    let json = serde_json::to_string(&request).unwrap();
    let roundtrip: MixRequest = serde_json::from_str(&json).unwrap();
    assert_eq!(roundtrip, request);
    let mixed = mix(&doc, &request).unwrap();
    assert_eq!(mixed.nodes.len(), doc.skeleton.nodes.len());
    assert_eq!(doc, snapshot);

    let crossfade_request = CrossfadeRequest {
        from_clip: "idle".into(),
        from_time_s: 0.4,
        to_clip: "idle".into(),
        to_time_s: 0.4,
        blend: 0.5,
        mask: Some("upper".into()),
        pose: None,
        skin: "default".into(),
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    };
    let json = serde_json::to_string(&crossfade_request).unwrap();
    let roundtrip: CrossfadeRequest = serde_json::from_str(&json).unwrap();
    assert_eq!(roundtrip, crossfade_request);
    let faded = crossfade(&doc, &crossfade_request).unwrap();
    let direct = sample(&doc, &SampleRequest::clip("idle", "default", 0.4)).unwrap();
    assert_eq!(faded.nodes, direct.nodes);
    assert_eq!(faded.slots, direct.slots);
    assert_eq!(faded.drawables, direct.drawables);
    assert_eq!(doc, snapshot);
}

// ---------------------------------------------------------------------------
// Composite influence resolution (keyed curves, baked clips, crossfade)
// ---------------------------------------------------------------------------

fn add_influence_track(
    doc: &mut AnimDocument,
    clip_id: &str,
    constraint: &str,
    keys: Vec<(f64, f64)>,
) {
    // Influence curves are a schema v2 feature.
    doc.schema_version = avengine_animator_schema::SCHEMA_VERSION_V2;
    let clip = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == clip_id)
        .expect("clip exists");
    clip.influence_tracks
        .retain(|track| track.constraint.as_str() != constraint);
    clip.influence_tracks.push(InfluenceTrack {
        constraint: constraint.into(),
        keys: keys
            .into_iter()
            .map(|(time_s, value)| ScalarKey {
                time_s,
                value,
                interpolation: Default::default(),
            })
            .collect(),
    });
}

/// Write one solved pose into a clip as constant transform tracks and add the
/// zero-influence tracks a bake commits, i.e. exactly the shape
/// `bake_modifiers` leaves behind.
fn add_baked_clip(doc: &mut AnimDocument, id: &str, locals: &[Transform2d]) {
    doc.schema_version = avengine_animator_schema::SCHEMA_VERSION_V2;
    add_empty_clip(doc, id);
    let node_ids: Vec<String> = doc
        .skeleton
        .nodes
        .iter()
        .map(|node| node.id.to_string())
        .collect();
    let constraints: Vec<_> = doc
        .constraints
        .iter()
        .map(|constraint| constraint.id.clone())
        .collect();
    let clip = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == id)
        .expect("clip exists");
    for (node, local) in node_ids.iter().zip(locals) {
        clip.transform_tracks.push(NodeTransformTrack {
            node: node.as_str().into(),
            translation: vec![
                Vec2Key {
                    time_s: 0.0,
                    value: local.translation,
                    interpolation: Default::default(),
                },
                Vec2Key {
                    time_s: 1.0,
                    value: local.translation,
                    interpolation: Default::default(),
                },
            ],
            rotation: vec![
                ScalarKey {
                    time_s: 0.0,
                    value: local.rotation_rad,
                    interpolation: Default::default(),
                },
                ScalarKey {
                    time_s: 1.0,
                    value: local.rotation_rad,
                    interpolation: Default::default(),
                },
            ],
            scale: vec![
                Vec2Key {
                    time_s: 0.0,
                    value: local.scale,
                    interpolation: Default::default(),
                },
                Vec2Key {
                    time_s: 1.0,
                    value: local.scale,
                    interpolation: Default::default(),
                },
            ],
            shear: Vec::new(),
        });
    }
    clip.influence_tracks = constraints
        .into_iter()
        .map(|constraint| InfluenceTrack {
            constraint,
            keys: vec![ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Default::default(),
            }],
        })
        .collect();
}

#[test]
fn baked_zero_influence_single_layer_matches_the_sample() {
    let mut doc = fixture();
    doc.constraints[0].enabled = true;
    doc.constraints[0].blend = 1.0;
    doc.validate().unwrap();
    // Solve the clip once, then commit the pose exactly like `bake_modifiers`:
    // constant transform tracks plus one zero key per constraint.
    let solved = sample(&doc, &SampleRequest::clip("idle", "default", 0.4)).unwrap();
    let locals: Vec<Transform2d> = solved.nodes.iter().map(|node| node.local).collect();
    add_baked_clip(&mut doc, "baked", &locals);
    doc.validate().unwrap();

    let mixed = mix(
        &doc,
        &mix_request(vec![layer("baked", 0.4, 1.0, MixLayerMode::Override)]),
    )
    .unwrap();
    let direct = sample(&doc, &SampleRequest::clip("baked", "default", 0.4)).unwrap();
    // A baked clip already holds the solved pose; its zero influence keys must
    // suppress a second constraint pass in the mixer as they do while sampling.
    assert_eq!(mixed.nodes, direct.nodes);
    assert_eq!(direct.nodes, solved.nodes);
}

#[test]
fn crossfade_endpoints_use_the_keyed_layer_influence() {
    let mut doc = fixture();
    doc.constraints[0].enabled = true;
    doc.constraints[0].blend = 1.0;
    add_empty_clip(&mut doc, "other");
    add_influence_track(&mut doc, "idle", "upper_ik", vec![(0.0, 1.0), (1.0, 1.0)]);
    add_influence_track(&mut doc, "other", "upper_ik", vec![(0.0, 0.0), (1.0, 0.0)]);
    doc.validate().unwrap();

    let from = sample(&doc, &SampleRequest::clip("idle", "default", 0.4)).unwrap();
    let to = sample(&doc, &SampleRequest::clip("other", "default", 0.25)).unwrap();
    let request = |blend: f64| CrossfadeRequest {
        from_clip: "idle".into(),
        from_time_s: 0.4,
        to_clip: "other".into(),
        to_time_s: 0.25,
        blend,
        mask: None,
        pose: None,
        skin: "default".into(),
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    };

    // Each endpoint resolves exactly the influence curve of the clip it selects.
    assert_eq!(crossfade(&doc, &request(0.0)).unwrap().nodes, from.nodes);
    assert_eq!(crossfade(&doc, &request(1.0)).unwrap().nodes, to.nodes);

    let midpoint = crossfade(&doc, &request(0.5)).unwrap();
    assert_eq!(
        midpoint.nodes,
        crossfade(&doc, &request(0.5)).unwrap().nodes
    );
    // Two additive layers over the constant base blend 1.0: 1.0 + 0.5 * (1.0 -
    // 1.0) + 0.5 * (0.0 - 1.0).
    let expected = 1.0 + (1.0 - 1.0) * 0.5 + (0.0 - 1.0) * 0.5;
    let mut plain = doc.clone();
    for clip in &mut plain.clips {
        clip.influence_tracks.clear();
    }
    plain.constraints[0].blend = expected;
    plain.validate().unwrap();
    assert_eq!(
        midpoint.nodes,
        crossfade(&plain, &request(0.5)).unwrap().nodes
    );
}

#[test]
fn composite_influence_folds_override_and_additive_layers_in_order() {
    // Base blend 0.5, override 0.5 toward 0.8 -> 0.65, then additive 0.25 with
    // value 0.2 -> 0.65 + (0.2 - 0.5) * 0.25 = 0.575.
    let mut doc = fixture();
    doc.constraints[0].enabled = true;
    doc.constraints[0].blend = 0.5;
    add_empty_clip(&mut doc, "other");
    add_rotation_track(&mut doc, "other", "arm", &[(0.0, 0.9), (1.0, 0.9)]);
    add_influence_track(&mut doc, "idle", "upper_ik", vec![(0.0, 0.8), (1.0, 0.8)]);
    add_influence_track(&mut doc, "other", "upper_ik", vec![(0.0, 0.2), (1.0, 0.2)]);
    doc.validate().unwrap();

    let layers = vec![
        layer("idle", 0.4, 0.5, MixLayerMode::Override),
        layer("other", 0.2, 0.25, MixLayerMode::Additive),
    ];
    let mixed = mix(&doc, &mix_request(layers.clone())).unwrap();
    // Deterministic: the same request resolves the same pose every time.
    assert_eq!(
        mixed.nodes,
        mix(&doc, &mix_request(layers.clone())).unwrap().nodes
    );

    let mut plain = doc.clone();
    for clip in &mut plain.clips {
        clip.influence_tracks.clear();
    }
    plain.constraints[0].blend = 0.65 + (0.2 - 0.5) * 0.25;
    plain.validate().unwrap();
    assert_nodes_approx(
        &mixed.nodes,
        &mix(&plain, &mix_request(layers)).unwrap().nodes,
        1e-12,
    );
}

#[test]
fn keyed_influence_overrides_a_zero_legacy_blend_and_clamps_at_one() {
    let mut doc = fixture();
    doc.constraints[0].enabled = true;
    doc.constraints[0].blend = 0.0;
    add_influence_track(&mut doc, "idle", "upper_ik", vec![(0.0, 1.0), (1.0, 1.0)]);
    doc.validate().unwrap();
    let single = mix(
        &doc,
        &mix_request(vec![layer("idle", 0.4, 1.0, MixLayerMode::Override)]),
    )
    .unwrap();
    // A keyed full influence enables a legacy constraint whose blend is zero.
    let mut plain = doc.clone();
    plain.clips[0].influence_tracks.clear();
    plain.constraints[0].blend = 1.0;
    plain.validate().unwrap();
    assert_eq!(
        single.nodes,
        mix(
            &plain,
            &mix_request(vec![layer("idle", 0.4, 1.0, MixLayerMode::Override)])
        )
        .unwrap()
        .nodes
    );
    // Unkeyed, the same document keeps the constant zero blend and skips it.
    let mut unkeyed = fixture();
    unkeyed.constraints[0].enabled = true;
    unkeyed.constraints[0].blend = 0.0;
    unkeyed.validate().unwrap();
    let mut bare = unkeyed.clone();
    bare.constraints.clear();
    bare.validate().unwrap();
    assert_eq!(
        mix(
            &unkeyed,
            &mix_request(vec![layer("idle", 0.4, 1.0, MixLayerMode::Override)])
        )
        .unwrap()
        .nodes,
        mix(
            &bare,
            &mix_request(vec![layer("idle", 0.4, 1.0, MixLayerMode::Override)])
        )
        .unwrap()
        .nodes
    );

    // Bezier easing may overshoot the key values; each layer's sampled value is
    // clamped before it is folded in. Two different overshoot magnitudes must
    // therefore produce the same composite influence.
    let overshoot = |value: f64| ScalarKey {
        time_s: 0.0,
        value: 0.0,
        interpolation: Interpolation::CubicBezier {
            control1: Vec2::new(0.1, 0.0),
            control2: Vec2::new(0.9, value),
        },
    };
    let mut reference = fixture();
    reference.constraints[0].enabled = true;
    reference.constraints[0].blend = 0.75;
    add_empty_clip(&mut reference, "other");
    reference.validate().unwrap();
    let reference_layers = vec![
        layer("idle", 0.8, 0.5, MixLayerMode::Override),
        layer("other", 0.8, 0.5, MixLayerMode::Override),
    ];
    let reference_nodes = mix(&reference, &mix_request(reference_layers.clone()))
        .unwrap()
        .nodes;

    for overshoot_y in [1.5, 2.5] {
        let mut doc = reference.clone();
        doc.schema_version = avengine_animator_schema::SCHEMA_VERSION_V2;
        doc.constraints[0].blend = 0.0;
        for clip_id in ["idle", "other"] {
            let clip = doc
                .clips
                .iter_mut()
                .find(|clip| clip.id.as_str() == clip_id)
                .unwrap();
            clip.influence_tracks = vec![InfluenceTrack {
                constraint: "upper_ik".into(),
                keys: vec![
                    overshoot(overshoot_y),
                    ScalarKey {
                        time_s: 1.0,
                        value: 1.0,
                        interpolation: Interpolation::Linear,
                    },
                ],
            }];
        }
        doc.validate().unwrap();
        let mixed = mix(&doc, &mix_request(reference_layers.clone())).unwrap();
        assert_eq!(mixed.nodes, reference_nodes, "overshoot {overshoot_y}");
    }
}

/// Compare two node lists with a tolerance: composite influence arithmetic is
/// not bit-identical to an equivalent constant `blend`.
fn assert_nodes_approx(
    left: &[avengine_animator_runtime::NodeSample],
    right: &[avengine_animator_runtime::NodeSample],
    epsilon: f64,
) {
    assert_eq!(left.len(), right.len());
    for (a, b) in left.iter().zip(right) {
        for (l, r) in [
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
            assert!((l - r).abs() <= epsilon, "node {:?}: {l} != {r}", a.id);
        }
    }
}
