use avengine_animator_runtime::{Affine2, Sample, SampleError, SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, Interpolation, NodeTransformTrack, ScalarKey, Transform2d, Vec2, Vec2Key,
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

fn req(clip: &str, pose: Option<&str>, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: Some(clip.into()),
        pose: pose.map(Into::into),
        skin: "default".into(),
        time_s,
    }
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

#[test]
fn disabled_and_zero_blend_constraints_are_skipped() {
    // Active constraints now solve instead of being rejected.
    let fixture_doc = fixture();
    let solved = sample(&fixture_doc, &req("idle", None, 0.0)).expect("active IK solves");
    assert_eq!(solved.nodes.len(), 4);

    // Disabled or zero-blend constraints are skipped per contract.
    let mut disabled = fixture();
    for constraint in &mut disabled.constraints {
        constraint.enabled = false;
    }
    disabled.constraints[1].enabled = true;
    disabled.constraints[1].blend = 0.0;
    disabled.validate().unwrap();
    sample(&disabled, &req("idle", None, 0.0)).expect("inactive constraints are skipped");
}

#[test]
fn unknown_ids_and_non_finite_time_are_errors() {
    let doc = fixture_without_constraints();
    assert_eq!(
        sample(&doc, &req("missing", None, 0.0)).unwrap_err(),
        SampleError::UnknownClip {
            clip: "missing".into()
        }
    );
    assert_eq!(
        sample(&doc, &req("idle", Some("missing"), 0.0)).unwrap_err(),
        SampleError::UnknownPose {
            pose: "missing".into()
        }
    );
    let mut request = req("idle", None, 0.0);
    request.skin = "missing".into();
    assert_eq!(
        sample(&doc, &request).unwrap_err(),
        SampleError::UnknownSkin {
            skin: "missing".into()
        }
    );
    assert_eq!(
        sample(&doc, &req("idle", None, f64::NAN)).unwrap_err(),
        SampleError::NonFiniteTime
    );
    assert_eq!(
        sample(&doc, &req("idle", None, f64::INFINITY)).unwrap_err(),
        SampleError::NonFiniteTime
    );
}

#[test]
fn fixture_samples_boundaries_tracks_slots_and_draw_order() {
    let doc = fixture_without_constraints();

    let at_zero = sample(&doc, &req("idle", None, 0.0)).unwrap();
    assert_eq!(at_zero.time_s, 0.0);
    approx(node(&at_zero, "arm").local.rotation_rad, 0.0, 1e-12);
    approx(node(&at_zero, "body").local.translation.x, 0.0, 1e-12);
    approx(node(&at_zero, "body").local.translation.y, 1.5, 1e-12);
    let arm_slot = slot(&at_zero, "arm_slot");
    assert_eq!(arm_slot.attachment_id, Some("arm_rect".into()));
    assert_eq!(arm_slot.draw_order, 1);
    assert_eq!(
        at_zero
            .drawables
            .iter()
            .map(|item| item.slot.as_str())
            .collect::<Vec<_>>(),
        vec!["body_slot", "arm_slot"]
    );

    let mid = sample(&doc, &req("idle", None, 0.5)).unwrap();
    assert_eq!(mid.time_s, 0.5);
    // body translation is linear 0.0 -> 0.05 over 1.0 s.
    approx(node(&mid, "body").local.translation.x, 0.025, 1e-12);
    // arm is linear 0.25 -> -0.15 over 0.4..0.8 s at u = 0.25.
    approx(node(&mid, "arm").local.rotation_rad, 0.15, 1e-12);
    // arm scale is linear 1.0 -> 1.1 over 1.0 s.
    approx(node(&mid, "arm").local.scale.x, 1.05, 1e-12);
    approx(node(&mid, "arm").local.scale.y, 1.05, 1e-12);
    let arm_slot = slot(&mid, "arm_slot");
    assert_eq!(arm_slot.attachment_id, Some("hand_circle".into()));
    assert_eq!(arm_slot.draw_order, 3);
    assert!(arm_slot.visible);
    let circle = arm_slot.kind.clone().unwrap();
    assert!(matches!(
        circle,
        avengine_animator_schema::AttachmentKind::Circle { radius } if (radius - 0.3).abs() < 1e-12
    ));
    let pivot = arm_slot.pivot.unwrap();
    approx(pivot.offset.x, 0.9, 1e-12);
    approx(pivot.rotation_rad, 0.25, 1e-12);
    // Draw order override puts arm above body regardless of slot index.
    assert_eq!(
        mid.drawables
            .iter()
            .map(|item| item.slot.as_str())
            .collect::<Vec<_>>(),
        vec!["body_slot", "arm_slot"]
    );
    // Attachment matrix is bone_world * T(pivot.offset) * R(pivot.rotation).
    let arm_world = node(&mid, "arm").world;
    let expected = arm_world.mul(Affine2::from_pivot(pivot));
    assert_eq!(arm_slot.attachment_world, Some(expected));
}

#[test]
fn looping_and_non_looping_boundary_normalization() {
    let doc = fixture_without_constraints();
    // Looping: wraps into [0, duration_s).
    let wrapped = sample(&doc, &req("idle", None, 1.0)).unwrap();
    assert_eq!(wrapped.time_s, 0.0);
    let negative = sample(&doc, &req("idle", None, -0.25)).unwrap();
    approx(negative.time_s, 0.75, 1e-12);
    let beyond = sample(&doc, &req("idle", None, 2.5)).unwrap();
    approx(beyond.time_s, 0.5, 1e-12);

    // Non-looping: clamps to [0, duration_s] and ends on the last key value.
    let mut non_looping = fixture_without_constraints();
    non_looping.clips[0].looping = false;
    non_looping.validate().unwrap();
    let before = sample(&non_looping, &req("idle", None, -4.0)).unwrap();
    assert_eq!(before.time_s, 0.0);
    let after = sample(&non_looping, &req("idle", None, 9.0)).unwrap();
    assert_eq!(after.time_s, 1.0);
    approx(node(&after, "arm").local.rotation_rad, 0.0, 1e-12);
    approx(node(&after, "arm").local.scale.x, 1.1, 1e-12);
    let exact_end = sample(&non_looping, &req("idle", None, 1.0)).unwrap();
    assert_eq!(exact_end.time_s, 1.0);
    approx(node(&exact_end, "arm").local.scale.x, 1.1, 1e-12);
}

#[test]
fn stepped_segments_attachment_and_draw_order_changes() {
    let doc = fixture_without_constraints();
    // arm rotation key at 0.0 is stepped until 0.4.
    let before_step = sample(&doc, &req("idle", None, 0.399)).unwrap();
    approx(node(&before_step, "arm").local.rotation_rad, 0.0, 1e-12);
    let at_step = sample(&doc, &req("idle", None, 0.4)).unwrap();
    approx(node(&at_step, "arm").local.rotation_rad, 0.25, 1e-12);

    let before_attachment = sample(&doc, &req("idle", None, 0.499)).unwrap();
    assert_eq!(
        slot(&before_attachment, "arm_slot").attachment_id,
        Some("arm_rect".into())
    );
    assert_eq!(slot(&before_attachment, "arm_slot").draw_order, 1);
    let at_attachment = sample(&doc, &req("idle", None, 0.5)).unwrap();
    assert_eq!(
        slot(&at_attachment, "arm_slot").attachment_id,
        Some("hand_circle".into())
    );
    assert_eq!(slot(&at_attachment, "arm_slot").draw_order, 3);
    let at_revert = sample(&doc, &req("idle", None, 0.9)).unwrap();
    assert_eq!(
        slot(&at_revert, "arm_slot").attachment_id,
        Some("arm_rect".into())
    );
    // Draw order stays at the last key (3) after 0.5.
    assert_eq!(slot(&at_revert, "arm_slot").draw_order, 3);

    // A track whose first key is later falls back to the slot default before it.
    let mut doc = fixture_without_constraints();
    doc.clips[0].attachment_tracks[0].keys.remove(0);
    doc.clips[0].attachment_tracks[0].keys[0].time_s = 0.5;
    doc.clips[0].draw_order_tracks[0].keys.remove(0);
    doc.clips[0].draw_order_tracks[0].keys[0].time_s = 0.5;
    doc.validate().unwrap();
    let early = sample(&doc, &req("idle", None, 0.1)).unwrap();
    assert_eq!(
        slot(&early, "arm_slot").attachment_id,
        Some("arm_rect".into())
    );
    assert_eq!(slot(&early, "arm_slot").draw_order, 1);
}

#[test]
fn cubic_bezier_easing_matches_normalized_solution() {
    let doc = fixture_without_constraints();
    // Fixture cubic segment: arm rotation -0.15 -> 0.0 over 0.8..1.0 s with
    // control1=(0.25, 0.1), control2=(0.25, 1.0). At s=0.5:
    // x(0.5) = 0.3125 and y(0.5) = 0.5375.
    // u = 0.3125 => t = 0.8 + 0.3125 * 0.2 = 0.8625.
    let mid = sample(&doc, &req("idle", None, 0.8625)).unwrap();
    let expected = -0.15 + 0.15 * 0.5375;
    approx(node(&mid, "arm").local.rotation_rad, expected, 1e-9);

    // Endpoints and monotonic progression.
    let start = sample(&doc, &req("idle", None, 0.8)).unwrap();
    approx(node(&start, "arm").local.rotation_rad, -0.15, 1e-12);
    let mut previous = -0.15;
    for step in 1..=10 {
        let t = 0.8 + 0.02 * f64::from(step);
        let current = sample(&doc, &req("idle", None, t)).unwrap();
        let value = node(&current, "arm").local.rotation_rad;
        assert!(value >= previous - 1e-12, "cubic easing must be monotone");
        assert!(value <= 0.0 + 1e-12);
        previous = value;
    }
}

#[test]
fn raw_rotation_angles_do_not_wrap_and_before_first_key_holds_first() {
    let mut doc = fixture_without_constraints();
    let clip = &mut doc.clips[0];
    clip.looping = false;
    clip.mask = None;
    clip.events.clear();
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.transform_tracks = vec![NodeTransformTrack {
        node: "arm".into(),
        translation: vec![Vec2Key {
            time_s: 0.25,
            value: Vec2::new(2.0, 3.0),
            interpolation: Interpolation::Linear,
        }],
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: 6.0,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: vec![],
        shear: Vec::new(),
    }];
    doc.validate().unwrap();

    let before_first = sample(&doc, &req("idle", None, 0.0)).unwrap();
    assert_eq!(
        node(&before_first, "arm").local.translation,
        Vec2::new(2.0, 3.0)
    );
    approx(node(&before_first, "arm").local.rotation_rad, 0.0, 1e-12);

    let half = sample(&doc, &req("idle", None, 0.5)).unwrap();
    // Raw radians: 0.0 -> 6.0 at halfway is 3.0, not wrapped to -pi.
    approx(node(&half, "arm").local.rotation_rad, 3.0, 1e-12);
    assert_eq!(node(&half, "arm").local.translation, Vec2::new(2.0, 3.0));
}

#[test]
fn pose_overlays_locals_and_clip_overlays_pose() {
    let doc = fixture_without_constraints();
    let pose_request = SampleRequest {
        clip: None,
        pose: Some("aim".into()),
        skin: "default".into(),
        time_s: 0.0,
    };
    let pose_only = sample(&doc, &pose_request).unwrap();
    approx(node(&pose_only, "arm").local.rotation_rad, 0.5, 1e-12);
    approx(node(&pose_only, "arm").local.translation.x, 0.75, 1e-12);
    // Unlisted nodes keep their document local.
    approx(node(&pose_only, "body").local.translation.y, 1.5, 1e-12);
    // Without a clip there are no events and normalized time is unchanged.
    assert_eq!(pose_only.time_s, 0.0);
    assert_eq!(pose_only.clip, None);
    assert_eq!(pose_only.pose, Some("aim".into()));

    // Clip tracks overlay the pose base.
    let combined = sample(&doc, &req("idle", Some("aim"), 0.0)).unwrap();
    approx(node(&combined, "arm").local.rotation_rad, 0.0, 1e-12);
    approx(node(&combined, "body").local.translation.y, 1.5, 1e-12);
}

#[test]
fn clip_mask_and_invert_restrict_transform_attachment_and_draw_order_tracks() {
    let mut doc = fixture_without_constraints();
    // Add a track on a node excluded by the clip mask "upper".
    doc.clips[0].transform_tracks.push(NodeTransformTrack {
        node: "ik_target".into(),
        translation: vec![Vec2Key {
            time_s: 0.0,
            value: Vec2::new(9.0, 9.0),
            interpolation: Interpolation::Linear,
        }],
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    });
    doc.validate().unwrap();

    let masked = sample(&doc, &req("idle", None, 0.5)).unwrap();
    assert_eq!(
        node(&masked, "ik_target").local.translation,
        Vec2::new(1.5, 0.5),
        "node outside the clip mask is not animated"
    );
    approx(node(&masked, "body").local.translation.x, 0.025, 1e-12);
    assert_eq!(
        slot(&masked, "arm_slot").attachment_id,
        Some("hand_circle".into())
    );

    // Inverting the clip mask animates only excluded nodes/slots.
    doc.masks[0].invert = true;
    doc.validate().unwrap();
    let inverted = sample(&doc, &req("idle", None, 0.5)).unwrap();
    assert_eq!(
        node(&inverted, "ik_target").local.translation,
        Vec2::new(9.0, 9.0)
    );
    approx(node(&inverted, "body").local.translation.x, 0.0, 1e-12);
    approx(node(&inverted, "arm").local.rotation_rad, 0.0, 1e-12);
    // arm_slot is excluded from inverted mask, so its attachment/draw-order
    // tracks are ignored and the slot default remains.
    assert_eq!(
        slot(&inverted, "arm_slot").attachment_id,
        Some("arm_rect".into())
    );
    assert_eq!(slot(&inverted, "arm_slot").draw_order, 1);
}

#[test]
fn layer_mask_and_skin_resolution_hide_slots() {
    let mut doc = fixture_without_constraints();
    // Layer mask "upper" only includes arm_slot.
    doc.layers[0].mask = Some("upper".into());
    doc.validate().unwrap();
    let masked_layer = sample(&doc, &req("idle", None, 0.0)).unwrap();
    assert!(!slot(&masked_layer, "body_slot").visible);
    assert!(slot(&masked_layer, "arm_slot").visible);
    assert_eq!(
        masked_layer
            .drawables
            .iter()
            .map(|item| item.slot.as_str())
            .collect::<Vec<_>>(),
        vec!["arm_slot"]
    );

    // Invisible layers skip their slots.
    doc.layers[0].visible = false;
    doc.validate().unwrap();
    let hidden_layer = sample(&doc, &req("idle", None, 0.0)).unwrap();
    assert!(hidden_layer.drawables.is_empty());
    assert!(hidden_layer.slots.iter().all(|slot| !slot.visible));

    // Active skin without the effective attachment hides the slot (not error).
    let mut doc = fixture_without_constraints();
    let mut request = req("idle", None, 0.0);
    request.skin = "alt".into();
    let alt = sample(&doc, &request).unwrap();
    // body_slot defaults to body_rect, absent in alt; arm_slot absent in alt.
    assert!(alt.slots.iter().all(|slot| !slot.visible));
    assert!(alt.drawables.is_empty());
    // If body_slot selects an attachment that exists in alt, it becomes visible.
    doc.clips[0].mask = None;
    doc.clips[0]
        .attachment_tracks
        .push(avengine_animator_schema::AttachmentTrack {
            slot: "body_slot".into(),
            keys: vec![avengine_animator_schema::AttachmentKey {
                time_s: 0.0,
                attachment: Some("body_triangle".into()),
            }],
        });
    doc.validate().unwrap();
    let alt_visible = sample(&doc, &request).unwrap();
    let body_slot = slot(&alt_visible, "body_slot");
    assert_eq!(body_slot.attachment_id, Some("body_triangle".into()));
    assert!(body_slot.visible);
    assert_eq!(alt_visible.drawables.len(), 1);
}

#[test]
fn active_skin_resolves_the_same_artwork_by_attachment_name() {
    // Every skin owns its own attachment ids, so a slot whose selection names
    // the default skin's id must still repaint when another outfit carries the
    // same named part. An unnamed or missing match stays hidden, and an
    // explicit track key keeps its own attachment.
    let mut doc = fixture_without_constraints();
    let alt = doc
        .skins
        .iter_mut()
        .find(|skin| skin.id.as_str() == "alt")
        .expect("the fixture carries an alt skin");
    let alt_body = alt
        .slots
        .iter_mut()
        .find(|slot_skin| slot_skin.slot.as_str() == "body_slot")
        .expect("alt carries body_slot");
    alt_body.attachments[0].name = "Body Rect".into();
    doc.validate().unwrap();

    let mut request = req("idle", None, 0.0);
    request.skin = "alt".into();
    let by_name = sample(&doc, &request).unwrap();
    let body_slot = slot(&by_name, "body_slot");
    assert_eq!(body_slot.attachment_id, Some("body_triangle".into()));
    assert!(body_slot.visible);
    // The alt skin contributes no arm_slot group, so that slot stays hidden.
    assert!(!slot(&by_name, "arm_slot").visible);

    // An exact track key still selects the active skin's own attachment.
    let mut keyed = doc.clone();
    keyed.clips[0]
        .attachment_tracks
        .push(avengine_animator_schema::AttachmentTrack {
            slot: "body_slot".into(),
            keys: vec![avengine_animator_schema::AttachmentKey {
                time_s: 0.0,
                attachment: Some("body_triangle".into()),
            }],
        });
    keyed.validate().unwrap();
    let exact = sample(&keyed, &request).unwrap();
    assert_eq!(
        slot(&exact, "body_slot").attachment_id,
        Some("body_triangle".into())
    );

    // A name absent from the active skin leaves the slot undrawn.
    let mut hidden = doc.clone();
    hidden.skins[0].slots[0].attachments[0].name = "Unmatched".into();
    hidden.validate().unwrap();
    let unmatched = sample(&hidden, &request).unwrap();
    assert!(!slot(&unmatched, "body_slot").visible);
    assert!(unmatched.drawables.is_empty());
}

#[test]
fn arbitrary_node_order_forward_kinematics_and_nonuniform_transforms() {
    let doc = fixture_without_constraints();
    let ordered = sample(&doc, &req("idle", None, 0.3)).unwrap();

    // Reverse node array order; hierarchy is defined by parent references only.
    let mut reversed = doc.clone();
    reversed.skeleton.nodes.reverse();
    reversed.validate().unwrap();
    let reordered = sample(&reversed, &req("idle", None, 0.3)).unwrap();
    for forward in &ordered.nodes {
        let backward = node(&reordered, forward.id.as_str());
        assert_eq!(forward.id, backward.id);
        assert_eq!(forward.parent, backward.parent);
        assert_eq!(forward.local, backward.local);
        assert_eq!(forward.world, backward.world);
    }
    assert_eq!(ordered.slots, reordered.slots);
    assert_eq!(ordered.drawables, reordered.drawables);

    // Non-uniform TRS: T * R * S, world = parent_world * local.
    let mut doc = fixture_without_constraints();
    doc.skeleton.nodes[0].local = Transform2d {
        translation: Vec2::new(10.0, -4.0),
        rotation_rad: 0.0,
        scale: Vec2::new(1.0, 1.0),
        shear: Vec2::ZERO,
    };
    doc.skeleton.nodes[1].local = Transform2d {
        translation: Vec2::new(1.0, 2.0),
        rotation_rad: std::f64::consts::FRAC_PI_2,
        scale: Vec2::new(2.0, 3.0),
        shear: Vec2::ZERO,
    };
    doc.validate().unwrap();
    let base = SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    };
    let sampled = sample(&doc, &base).unwrap();
    let body = node(&sampled, "body");
    // Local T * R * S at 90 degrees with scale (2, 3):
    // m11=0, m12=-3, m21=2, m22=0, tx=1, ty=2.
    let local_matrix = Affine2::from_transform(body.local);
    approx(local_matrix.m11, 0.0, 1e-12);
    approx(local_matrix.m12, -3.0, 1e-12);
    approx(local_matrix.m21, 2.0, 1e-12);
    approx(local_matrix.m22, 0.0, 1e-12);
    assert_eq!(
        body.world,
        Affine2::from_transform(doc.skeleton.nodes[0].local).mul(local_matrix)
    );
    // Point (1, 0) in body local: scale -> (2, 0), rotate 90deg -> (0, 2),
    // translate -> (1, 4); then parent translation -> (11, 0).
    let world_point = body.world.transform_point(Vec2::new(1.0, 0.0));
    approx(world_point.x, 11.0, 1e-12);
    approx(world_point.y, 0.0, 1e-12);

    // Non-uniform parent scale propagates into child world translation.
    let mut doc = fixture_without_constraints();
    doc.skeleton.nodes[0].local.scale = Vec2::new(2.0, 3.0);
    doc.skeleton.nodes[0].local.translation = Vec2::new(0.0, 0.0);
    doc.skeleton.nodes[1].local = Transform2d {
        translation: Vec2::new(1.0, 2.0),
        rotation_rad: 0.0,
        scale: Vec2::new(1.0, 1.0),
        shear: Vec2::ZERO,
    };
    doc.validate().unwrap();
    let sampled = sample(&doc, &base).unwrap();
    let body_world = node(&sampled, "body").world;
    approx(body_world.tx, 2.0, 1e-12);
    approx(body_world.ty, 6.0, 1e-12);
}

#[test]
fn orbit_demo_fixture_matches_reference_pose_at_frame_18_and_wraps() {
    const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
    let doc = AnimDocument::from_json(ORBIT_JSON).expect("orbit demo parses and validates");
    let request = SampleRequest {
        clip: Some("wave".into()),
        pose: None,
        skin: "orbit".into(),
        time_s: 18.0 / 24.0,
    };
    let frame_18 = sample(&doc, &request).unwrap();
    assert_eq!(frame_18.time_s, 0.75);
    assert_eq!(
        frame_18.drawables.len(),
        11,
        "all eleven orbit slots must be visible"
    );
    assert!(frame_18.slots.iter().all(|slot| slot.visible));
    let forearm = node(&frame_18, "forearm.R");
    approx(forearm.world.tx, 100.991776, 1e-5);
    approx(forearm.world.ty, 177.942430, 1e-5);

    // Looping 2 s clip: t = 2.0 wraps to 0.0 and matches the first pose.
    let start_request = SampleRequest {
        time_s: 0.0,
        ..request.clone()
    };
    let start = sample(&doc, &start_request).unwrap();
    let wrapped_request = SampleRequest {
        time_s: 2.0,
        ..request
    };
    let wrapped = sample(&doc, &wrapped_request).unwrap();
    assert_eq!(wrapped.time_s, 0.0);
    assert_eq!(wrapped.nodes, start.nodes);
    assert_eq!(wrapped.slots, start.slots);
    assert_eq!(wrapped.drawables, start.drawables);
}

#[test]
fn sample_result_is_serializable_and_deterministic() {
    let doc = fixture_without_constraints();
    let first = sample(&doc, &req("idle", None, 0.5)).unwrap();
    let second = sample(&doc, &req("idle", None, 0.5)).unwrap();
    assert_eq!(first, second);
    let json = serde_json::to_string(&first).unwrap();
    let restored: Sample = serde_json::from_str(&json).unwrap();
    assert_eq!(first, restored);
}
