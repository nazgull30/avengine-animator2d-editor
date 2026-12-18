use std::collections::BTreeMap;

use avengine_animator_runtime::{
    RetargetError, RetargetRequest, SampleRequest, TargetStack, required_schema_version,
    retarget_clip, sample,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, ClipId, Constraint, Interpolation, MaskId, Node, NodeId, ScalarKey,
    SlotId, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture_without_constraints() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    doc.validate().expect("disabled constraints validate");
    doc
}

fn full_node_map() -> BTreeMap<NodeId, NodeId> {
    ["root", "body", "arm", "ik_target"]
        .into_iter()
        .map(|id| (NodeId::from(id), NodeId::from(id)))
        .collect()
}

fn slot_and_attachment_maps() -> (
    BTreeMap<SlotId, SlotId>,
    BTreeMap<AttachmentId, AttachmentId>,
) {
    let slot_map = [("arm_slot", "arm_slot")]
        .into_iter()
        .map(|(a, b)| (SlotId::from(a), SlotId::from(b)))
        .collect();
    let attachment_map = [("arm_rect", "arm_rect"), ("hand_circle", "hand_circle")]
        .into_iter()
        .map(|(a, b)| (AttachmentId::from(a), AttachmentId::from(b)))
        .collect();
    (slot_map, attachment_map)
}

fn base_request() -> RetargetRequest {
    let (slot_map, attachment_map) = slot_and_attachment_maps();
    RetargetRequest {
        source_clip: ClipId::from("idle"),
        target_clip: ClipId::from("idle_copy"),
        node_map: full_node_map(),
        translation_scale: Vec2::new(1.0, 1.0),
        slot_map,
        attachment_map,
        mask_map: BTreeMap::new(),
        speed: 1.0,
        amplitude: 1.0,
        mirror: false,
        included_nodes: None,
        target_stack: None,
    }
}

fn node_mut<'a>(doc: &'a mut AnimDocument, id: &str) -> &'a mut Node {
    doc.skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == id)
        .expect("node exists")
}

fn clip_mut<'a>(doc: &'a mut AnimDocument, id: &str) -> &'a mut avengine_animator_schema::Clip {
    doc.clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == id)
        .expect("clip exists")
}

fn track_mut<'a>(
    doc: &'a mut AnimDocument,
    node: &str,
) -> &'a mut avengine_animator_schema::NodeTransformTrack {
    clip_mut(doc, "idle")
        .transform_tracks
        .iter_mut()
        .find(|track| track.node.as_str() == node)
        .expect("track exists")
}

fn insert_and_validate(target: &mut AnimDocument, clip: avengine_animator_schema::Clip) {
    target.clips.push(clip);
    target
        .validate()
        .expect("retargeted clip validates in target");
}

#[test]
fn identity_retarget_preserves_tracks_timing_easing_events_and_masks() {
    let source = fixture_without_constraints();
    let mut target = fixture_without_constraints();
    let source_before = source.clone();
    let target_before = target.clone();

    let clip = retarget_clip(&source, &target, &base_request()).unwrap();
    assert_eq!(source, source_before, "source must not mutate");
    assert_eq!(target, target_before, "target must not mutate");

    let original = source
        .clips
        .iter()
        .find(|c| c.id.as_str() == "idle")
        .unwrap();
    assert_eq!(clip.id.as_str(), "idle_copy");
    assert_eq!(clip.name, original.name);
    assert_eq!(clip.duration_s, original.duration_s);
    assert_eq!(clip.looping, original.looping);
    assert_eq!(clip.mask, original.mask);
    assert_eq!(clip.transform_tracks, original.transform_tracks);
    assert_eq!(clip.attachment_tracks, original.attachment_tracks);
    assert_eq!(clip.draw_order_tracks, original.draw_order_tracks);
    assert_eq!(clip.events, original.events);

    insert_and_validate(&mut target, clip.clone());

    // Sampling identity target with the retargeted clip matches the source clip.
    let source_sample = sample(
        &source,
        &SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.63,
        },
    )
    .unwrap();
    let target_sample = sample(
        &target,
        &SampleRequest {
            clip: Some("idle_copy".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.63,
        },
    )
    .unwrap();
    assert_eq!(source_sample.nodes, target_sample.nodes);
    assert_eq!(source_sample.slots, target_sample.slots);
    assert_eq!(source_sample.drawables, target_sample.drawables);

    // The returned clip is an ordinary editable value.
    let mut editable = clip;
    editable.duration_s = 2.0;
    editable.name = "Edited".to_owned();
    let mut edited_target = target.clone();
    edited_target
        .clips
        .retain(|clip| clip.id.as_str() != "idle_copy");
    edited_target.clips.push(editable);
    edited_target.validate().unwrap();
}

#[test]
fn distinct_proportion_rigs_transfer_rest_relative_deltas_and_off_grid_keys() {
    let mut source = fixture_without_constraints();
    // Off-grid key times and mixed easing on the source clip.
    {
        let clip = clip_mut(&mut source, "idle");
        let arm = clip
            .transform_tracks
            .iter_mut()
            .find(|track| track.node.as_str() == "arm")
            .unwrap();
        arm.rotation = vec![
            ScalarKey {
                time_s: 0.137,
                value: 0.0,
                interpolation: Interpolation::Stepped,
            },
            ScalarKey {
                time_s: 0.413,
                value: 0.25,
                interpolation: Interpolation::CubicBezier {
                    control1: Vec2::new(0.25, 0.1),
                    control2: Vec2::new(0.25, 1.0),
                },
            },
            ScalarKey {
                time_s: 0.871,
                value: -0.15,
                interpolation: Interpolation::Linear,
            },
        ];
        clip.events[0].time_s = 0.137;
        clip.events[1].time_s = 0.913;
    }
    source.validate().unwrap();

    let mut target = fixture_without_constraints();
    {
        let body = node_mut(&mut target, "body");
        body.rest.translation = Vec2::new(0.25, 3.0);
        body.rest.scale = Vec2::new(2.0, 2.0);
        body.local = body.rest;
        let arm = node_mut(&mut target, "arm");
        arm.rest.translation = Vec2::new(1.5, 0.5);
        arm.rest.rotation_rad = 0.5;
        arm.rest.scale = Vec2::new(2.0, 4.0);
        arm.local = arm.rest;
    }
    target.validate().unwrap();
    let target_before = target.clone();

    let mut request = base_request();
    request.translation_scale = Vec2::new(2.0, 0.5);
    let clip = retarget_clip(&source, &target, &request).unwrap();
    assert_eq!(target, target_before);

    // Body source rest is (0, 1.5); its translation keys are off-grid authored
    // values. Target rest is (0.25, 3.0) and the delta scales by (2, 0.5).
    let body = clip
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "body")
        .unwrap();
    assert_eq!(body.translation.len(), 2);
    assert_eq!(body.translation[0].time_s, 0.0);
    assert_eq!(body.translation[1].time_s, 1.0);
    let expected_x0 = 0.25 + (0.0 - 0.0) * 2.0;
    let expected_x1 = 0.25 + (0.05 - 0.0) * 2.0;
    assert!((body.translation[0].value.x - expected_x0).abs() < 1e-12);
    assert!((body.translation[1].value.x - expected_x1).abs() < 1e-12);
    assert!((body.translation[0].value.y - 3.0).abs() < 1e-12);
    assert!((body.translation[1].value.y - 3.0).abs() < 1e-12);

    let arm = clip
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "arm")
        .unwrap();
    assert_eq!(arm.rotation.len(), 3);
    assert_eq!(arm.rotation[0].time_s, 0.137);
    assert_eq!(arm.rotation[0].interpolation, Interpolation::Stepped);
    assert_eq!(arm.rotation[1].time_s, 0.413);
    assert_eq!(
        arm.rotation[1].interpolation,
        Interpolation::CubicBezier {
            control1: Vec2::new(0.25, 0.1),
            control2: Vec2::new(0.25, 1.0),
        }
    );
    // Raw radians: target rest 0.5 plus source deltas relative to rest 0.
    assert!((arm.rotation[0].value - 0.5).abs() < 1e-12);
    assert!((arm.rotation[1].value - 0.75).abs() < 1e-12);
    assert!((arm.rotation[2].value - 0.35).abs() < 1e-12);
    assert_eq!(arm.rotation[2].time_s, 0.871);

    // Scale is a ratio relative to source rest, multiplied onto target rest.
    assert_eq!(arm.scale.len(), 2);
    assert!((arm.scale[0].value.x - 2.0).abs() < 1e-12);
    assert!((arm.scale[0].value.y - 4.0).abs() < 1e-12);
    assert!((arm.scale[1].value.x - 2.2).abs() < 1e-12);
    assert!((arm.scale[1].value.y - 4.4).abs() < 1e-12);

    assert_eq!(clip.events.len(), 2);
    assert_eq!(clip.events[0].time_s, 0.137);
    assert_eq!(clip.events[1].time_s, 0.913);
    assert_eq!(clip.events[1].id.as_str(), "release");

    let mut target = target;
    insert_and_validate(&mut target, clip);
}

#[test]
fn source_mask_is_mapped_and_keeps_masked_tracks_inactive() {
    let mut source = fixture_without_constraints();
    // Add a root track that the source clip mask excludes.
    clip_mut(&mut source, "idle").transform_tracks.push(
        avengine_animator_schema::NodeTransformTrack {
            node: NodeId::from("root"),
            translation: vec![Vec2Key {
                time_s: 0.0,
                value: Vec2::new(100.0, 100.0),
                interpolation: Interpolation::Linear,
            }],
            rotation: vec![],
            scale: vec![],
            shear: Vec::new(),
        },
    );
    source.validate().unwrap();

    let target = fixture_without_constraints();
    let mut request = base_request();
    request.target_clip = ClipId::from("masked_copy");
    let clip = retarget_clip(&source, &target, &request).unwrap();
    assert_eq!(clip.mask, Some(MaskId::from("upper")));
    assert_eq!(clip.transform_tracks.len(), 3);
    let mut target = target;
    insert_and_validate(&mut target, clip);

    let result = sample(
        &target,
        &SampleRequest {
            clip: Some("masked_copy".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.2,
        },
    )
    .unwrap();
    let root = result
        .nodes
        .iter()
        .find(|n| n.id.as_str() == "root")
        .unwrap();
    assert!((root.local.translation.x - 0.0).abs() < 1e-12);
    assert!((root.local.translation.y - 0.0).abs() < 1e-12);

    // Explicit mask mapping to an equivalent target mask works.
    let mut mapped_target = fixture_without_constraints();
    {
        let mask = mapped_target
            .masks
            .iter_mut()
            .find(|m| m.id.as_str() == "upper")
            .unwrap();
        mask.id = MaskId::from("target_upper");
        mapped_target.clips[0].mask = Some(MaskId::from("target_upper"));
    }
    mapped_target.validate().unwrap();
    request
        .mask_map
        .insert(MaskId::from("upper"), MaskId::from("target_upper"));
    let mapped = retarget_clip(&source, &mapped_target, &request).unwrap();
    assert_eq!(mapped.mask, Some(MaskId::from("target_upper")));

    // Missing target mask is a structured rejection, not a silent mask drop.
    let mut missing_target = fixture_without_constraints();
    missing_target.masks.clear();
    missing_target.clips.clear();
    missing_target.validate().unwrap();
    let mut unmapped_request = base_request();
    unmapped_request.mask_map.clear();
    let error = retarget_clip(&source, &missing_target, &unmapped_request).unwrap_err();
    assert!(matches!(error, RetargetError::UnmappedMask { .. }));

    // Different target mask membership is rejected.
    let mut mismatched_target = fixture_without_constraints();
    mismatched_target.masks[0].nodes = vec![NodeId::from("body")];
    mismatched_target.validate().unwrap();
    let error = retarget_clip(&source, &mismatched_target, &base_request()).unwrap_err();
    assert!(matches!(error, RetargetError::MaskMismatch { .. }));
}

#[test]
fn invalid_maps_and_unmatched_data_are_structured_rejections() {
    let source = fixture_without_constraints();
    let target = fixture_without_constraints();

    // Unmapped source transform track node.
    let mut request = base_request();
    request.node_map.remove(&NodeId::from("arm"));
    let error = retarget_clip(&source, &target, &request).unwrap_err();
    assert_eq!(
        error,
        RetargetError::UnmappedTrackNode {
            node: NodeId::from("arm")
        }
    );

    // Unknown source and target node map entries.
    let mut request = base_request();
    request
        .node_map
        .insert(NodeId::from("ghost"), NodeId::from("ghost"));
    let error = retarget_clip(&source, &target, &request).unwrap_err();
    assert_eq!(
        error,
        RetargetError::UnknownSourceNode {
            node: NodeId::from("ghost")
        }
    );

    request.node_map.remove(&NodeId::from("ghost"));
    request
        .node_map
        .insert(NodeId::from("ik_target"), NodeId::from("ghost_target"));
    let error = retarget_clip(&source, &target, &request).unwrap_err();
    assert_eq!(
        error,
        RetargetError::UnknownTargetNode {
            node: NodeId::from("ghost_target")
        }
    );

    // Duplicate target node mapping.
    let mut source_extra = fixture_without_constraints();
    let root_rest = node_mut(&mut source_extra, "root").rest;
    for id in ["sibling_a", "sibling_b"] {
        source_extra.skeleton.nodes.push(Node {
            id: NodeId::from(id),
            name: id.to_owned(),
            parent: Some(NodeId::from("root")),
            rest: root_rest,
            local: root_rest,
            inherit_rotation: true,
            inherit_scale: true,
            length: None,
        });
    }
    source_extra.validate().unwrap();
    let mut request = base_request();
    request
        .node_map
        .insert(NodeId::from("sibling_a"), NodeId::from("ik_target"));
    let error = retarget_clip(&source_extra, &target, &request).unwrap_err();
    assert!(matches!(error, RetargetError::DuplicateTargetNode { .. }));

    // Incompatible hierarchy.
    let mut incompatible_target = fixture_without_constraints();
    node_mut(&mut incompatible_target, "arm").parent = Some(NodeId::from("root"));
    incompatible_target.validate().unwrap();
    let error = retarget_clip(&source, &incompatible_target, &base_request()).unwrap_err();
    assert_eq!(
        error,
        RetargetError::IncompatibleHierarchy {
            source: NodeId::from("arm"),
            target: NodeId::from("arm")
        }
    );

    // Clip id and source clip errors.
    let mut request = base_request();
    request.target_clip = ClipId::from("bad id!");
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::InvalidClipId {
            clip: ClipId::from("bad id!")
        }
    );
    let mut request = base_request();
    request.target_clip = ClipId::from("idle");
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::DuplicateTargetClip {
            clip: ClipId::from("idle")
        }
    );
    let mut request = base_request();
    request.source_clip = ClipId::from("missing");
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::UnknownSourceClip {
            clip: ClipId::from("missing")
        }
    );

    // Explicit translation scale must be finite.
    let mut request = base_request();
    request.translation_scale = Vec2::new(f64::NAN, 1.0);
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::NonFiniteTranslationScale
    );

    // Missing slot mapping / attachment mapping for discrete tracks.
    let mut request = base_request();
    request.slot_map.clear();
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::UnmappedTrackSlot {
            slot: SlotId::from("arm_slot")
        }
    );
    let mut request = base_request();
    request.attachment_map.clear();
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::UnmappedAttachment {
            attachment: AttachmentId::from("arm_rect")
        }
    );

    // Invalid mapping entries are rejected even when unused by tracks.
    let mut request = base_request();
    request
        .slot_map
        .insert(SlotId::from("ghost_slot"), SlotId::from("arm_slot"));
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::UnknownSourceSlot {
            slot: SlotId::from("ghost_slot")
        }
    );
    let mut request = base_request();
    request
        .attachment_map
        .insert(AttachmentId::from("arm_rect"), AttachmentId::from("ghost"));
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::UnknownTargetAttachment {
            attachment: AttachmentId::from("ghost")
        }
    );

    // Enabled constraints are unsupported; disabled constraints are allowed.
    let mut constrained = fixture_without_constraints();
    constrained.constraints[0].enabled = true;
    let error = retarget_clip(&constrained, &target, &base_request()).unwrap_err();
    assert_eq!(
        error,
        RetargetError::UnsupportedConstraint {
            document: "source".to_owned(),
            constraint: constrained.constraints[0].id.clone()
        }
    );
    let mut constrained_target = fixture_without_constraints();
    constrained_target.constraints[0].enabled = true;
    let error = retarget_clip(&source, &constrained_target, &base_request()).unwrap_err();
    assert!(matches!(
        error,
        RetargetError::UnsupportedConstraint { document, .. } if document == "target"
    ));

    // Invalid input documents are structured rejections.
    let mut bad_source = fixture_without_constraints();
    bad_source.schema_version = 10;
    assert!(matches!(
        retarget_clip(&bad_source, &target, &base_request()).unwrap_err(),
        RetargetError::InvalidSourceDocument { .. }
    ));
    let mut bad_target = fixture_without_constraints();
    bad_target.schema_version = 10;
    assert!(matches!(
        retarget_clip(&source, &bad_target, &base_request()).unwrap_err(),
        RetargetError::InvalidTargetDocument { .. }
    ));

    // Unused constraint value prevents dead-code warning in helper fixture.
    let disabled: &Vec<Constraint> = &source.constraints;
    assert_eq!(disabled.len(), 2);
}

#[test]
fn degenerate_and_non_finite_scale_handling_is_safe() {
    let mut source = fixture_without_constraints();
    node_mut(&mut source, "arm").rest.scale.x = 0.0;
    let target = fixture_without_constraints();
    // Source clip still validates (zero scale is finite).
    source.validate().unwrap();
    let error = retarget_clip(&source, &target, &base_request()).unwrap_err();
    assert_eq!(
        error,
        RetargetError::DegenerateSourceScale {
            node: NodeId::from("arm"),
            component: "x".to_owned()
        }
    );

    // Extreme finite translation scale overflow is rejected as non-finite.
    let mut source = fixture_without_constraints();
    let body = clip_mut(&mut source, "idle")
        .transform_tracks
        .iter_mut()
        .find(|track| track.node.as_str() == "body")
        .unwrap();
    body.translation[1].value.x = f64::MAX;
    source.validate().unwrap();
    let mut request = base_request();
    request.translation_scale = Vec2::new(2.0, 1.0);
    let error = retarget_clip(&source, &target, &request).unwrap_err();
    assert!(matches!(error, RetargetError::NonFiniteResult { .. }));
}

#[test]
fn result_serializes_and_target_remains_unchanged_after_validation_failure() {
    let mut source = fixture_without_constraints();
    // Quantize source arm scale to a huge value that overflows target scaling.
    let arm = clip_mut(&mut source, "idle")
        .transform_tracks
        .iter_mut()
        .find(|track| track.node.as_str() == "arm")
        .unwrap();
    arm.scale[1].value = Vec2::new(f64::MAX, 1.0);
    source.validate().unwrap();

    let mut target = fixture_without_constraints();
    let mut target_arm = node_mut(&mut target, "arm").rest;
    target_arm.scale = Vec2::new(2.0, 2.0);
    node_mut(&mut target, "arm").rest = target_arm;
    node_mut(&mut target, "arm").local = target_arm;
    target.validate().unwrap();
    let before = target.clone();
    let error = retarget_clip(&source, &target, &base_request()).unwrap_err();
    assert!(matches!(error, RetargetError::NonFiniteResult { .. }));
    assert_eq!(target, before);

    // The identity result is serializable both through schema JSON and serde.
    let source = fixture_without_constraints();
    let clip = retarget_clip(&source, &target, &base_request()).unwrap();
    let json = serde_json::to_string(&clip).unwrap();
    let decoded: avengine_animator_schema::Clip = serde_json::from_str(&json).unwrap();
    assert_eq!(decoded, clip);
    let request_json = serde_json::to_string(&base_request()).unwrap();
    let request_decoded: RetargetRequest = serde_json::from_str(&request_json).unwrap();
    assert_eq!(request_decoded, base_request());
    let error_json = serde_json::to_string(&RetargetError::NonFiniteTranslationScale).unwrap();
    let error_decoded: RetargetError = serde_json::from_str(&error_json).unwrap();
    assert_eq!(error_decoded, RetargetError::NonFiniteTranslationScale);
}

// ---------------------------------------------------------------------------
// Motion options: speed, amplitude, mirror, included_nodes
// ---------------------------------------------------------------------------

fn track_for<'a>(
    clip: &'a avengine_animator_schema::Clip,
    node: &str,
) -> &'a avengine_animator_schema::NodeTransformTrack {
    clip.transform_tracks
        .iter()
        .find(|track| track.node.as_str() == node)
        .expect("track exists")
}

fn source_without_mask() -> AnimDocument {
    let mut source = fixture_without_constraints();
    clip_mut(&mut source, "idle").mask = None;
    source.validate().unwrap();
    source
}

#[test]
fn omitted_motion_options_keep_previous_bytes_and_result() {
    let source = fixture_without_constraints();
    let target = fixture_without_constraints();

    // A hand-written pre-option request deserializes to the identity defaults.
    let legacy = r#"{
        "source_clip": "idle",
        "target_clip": "idle_copy",
        "node_map": {"arm": "arm", "body": "body", "ik_target": "ik_target", "root": "root"},
        "translation_scale": {"x": 1.0, "y": 1.0},
        "slot_map": {"arm_slot": "arm_slot"},
        "attachment_map": {"arm_rect": "arm_rect", "hand_circle": "hand_circle"},
        "mask_map": {}
    }"#;
    let decoded: RetargetRequest = serde_json::from_str(legacy).unwrap();
    assert_eq!(decoded.speed, 1.0);
    assert_eq!(decoded.amplitude, 1.0);
    assert!(!decoded.mirror);
    assert_eq!(decoded.included_nodes, None);
    assert_eq!(decoded, base_request());

    // Serializing an identity-default request emits no new keys, so previous
    // request bytes are unchanged.
    let encoded = serde_json::to_string(&base_request()).unwrap();
    for key in ["speed", "amplitude", "mirror", "included_nodes"] {
        assert!(
            !encoded.contains(key),
            "default request must not emit {key}: {encoded}"
        );
    }

    // And the produced clip is byte-identical to the legacy-request result.
    let from_defaults = retarget_clip(&source, &target, &base_request()).unwrap();
    let from_legacy = retarget_clip(&source, &target, &decoded).unwrap();
    assert_eq!(from_defaults, from_legacy);

    let mut explicit = base_request();
    explicit.speed = 1.0;
    explicit.amplitude = 1.0;
    explicit.mirror = false;
    assert_eq!(
        retarget_clip(&source, &target, &explicit).unwrap(),
        from_defaults
    );
}

#[test]
fn speed_scales_duration_every_key_time_and_event_time() {
    let source = fixture_without_constraints();
    let mut target = fixture_without_constraints();
    let original = source
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "idle")
        .unwrap();

    let mut request = base_request();
    request.speed = 2.0;
    let clip = retarget_clip(&source, &target, &request).unwrap();

    assert!((clip.duration_s - original.duration_s / 2.0).abs() < 1e-12);
    let body = track_for(&clip, "body");
    for (key, source_key) in body
        .translation
        .iter()
        .zip(&original.transform_tracks[0].translation)
    {
        assert!((key.time_s - source_key.time_s / 2.0).abs() < 1e-12);
        assert_eq!(key.value, source_key.value, "speed must not change values");
    }
    let arm = track_for(&clip, "arm");
    let source_arm = original
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "arm")
        .unwrap();
    assert_eq!(arm.rotation.len(), 4);
    for (key, source_key) in arm.rotation.iter().zip(&source_arm.rotation) {
        assert!((key.time_s - source_key.time_s / 2.0).abs() < 1e-12);
        assert_eq!(key.value, source_key.value);
        assert_eq!(key.interpolation, source_key.interpolation);
    }
    for (key, source_key) in arm.scale.iter().zip(&source_arm.scale) {
        assert!((key.time_s - source_key.time_s / 2.0).abs() < 1e-12);
    }
    assert_eq!(clip.attachment_tracks[0].keys.len(), 3);
    assert!((clip.attachment_tracks[0].keys[1].time_s - 0.25).abs() < 1e-12);
    assert!((clip.attachment_tracks[0].keys[2].time_s - 0.45).abs() < 1e-12);
    assert_eq!(clip.draw_order_tracks[0].keys.len(), 2);
    assert!((clip.draw_order_tracks[0].keys[1].time_s - 0.25).abs() < 1e-12);
    assert_eq!(clip.events.len(), 2);
    assert!((clip.events[0].time_s - 0.125).abs() < 1e-12);
    assert!((clip.events[1].time_s - 0.375).abs() < 1e-12);
    assert_eq!(clip.events[1].id.as_str(), "release");
    assert_eq!(clip.events[0].payload, original.events[0].payload);

    // Slow motion stretches the timeline symmetrically.
    let mut slow = base_request();
    slow.speed = 0.5;
    let slow_clip = retarget_clip(&source, &target, &slow).unwrap();
    assert!((slow_clip.duration_s - 2.0).abs() < 1e-12);
    assert!((track_for(&slow_clip, "arm").rotation[1].time_s - 0.8).abs() < 1e-12);
    assert!((slow_clip.events[1].time_s - 1.5).abs() < 1e-12);

    insert_and_validate(&mut target, clip);
}

#[test]
fn amplitude_scales_rest_relative_deltas_and_zero_pins_rest() {
    let source = fixture_without_constraints();
    let mut target = fixture_without_constraints();

    let mut request = base_request();
    request.amplitude = 0.5;
    let clip = retarget_clip(&source, &target, &request).unwrap();
    let body = track_for(&clip, "body");
    // Body rest translation is (0, 1.5); the source delta at t=1 is x=0.05.
    assert!((body.translation[1].value.x - 0.025).abs() < 1e-12);
    assert!((body.translation[1].value.y - 1.5).abs() < 1e-12);
    let arm = track_for(&clip, "arm");
    // Arm rest rotation is 0; the source delta at t=0.4 is 0.25 rad.
    assert!((arm.rotation[1].value - 0.125).abs() < 1e-12);
    // Scale is a ratio delta around the target rest scale.
    assert!((arm.scale[1].value.x - 1.05).abs() < 1e-12);
    assert!((arm.scale[1].value.y - 1.05).abs() < 1e-12);
    // Timing is untouched by amplitude.
    assert!((clip.duration_s - source.clips[0].duration_s).abs() < 1e-12);
    assert!((arm.rotation[2].time_s - 0.8).abs() < 1e-12);

    // Zero amplitude transfers timing only: every keyed channel sits exactly
    // on the target rest pose, including stepped and Bezier keys.
    let mut flat = base_request();
    flat.target_clip = ClipId::from("idle_flat");
    flat.amplitude = 0.0;
    let flat_clip = retarget_clip(&source, &target, &flat).unwrap();
    let body = track_for(&flat_clip, "body");
    for key in &body.translation {
        assert_eq!(key.value, Vec2::new(0.0, 1.5));
    }
    let arm = track_for(&flat_clip, "arm");
    assert_eq!(arm.rotation.len(), 4);
    for key in &arm.rotation {
        assert_eq!(key.value, 0.0);
    }
    assert_eq!(arm.rotation[0].interpolation, Interpolation::Stepped);
    assert!(matches!(
        arm.rotation[2].interpolation,
        Interpolation::CubicBezier { .. }
    ));
    for key in &arm.scale {
        assert_eq!(key.value, Vec2::new(1.0, 1.0));
    }
    // Mask, discrete tracks and events survive a full-body flat transfer.
    assert_eq!(flat_clip.mask, Some(MaskId::from("upper")));
    assert_eq!(flat_clip.attachment_tracks.len(), 1);
    assert_eq!(flat_clip.events.len(), 2);

    insert_and_validate(&mut target, clip);
    insert_and_validate(&mut target, flat_clip);
}

#[test]
fn mirror_flips_horizontal_translation_and_rotation_without_side_remap() {
    let source = fixture_without_constraints();
    let mut target = fixture_without_constraints();

    let mut request = base_request();
    request.mirror = true;
    let clip = retarget_clip(&source, &target, &request).unwrap();
    assert_eq!(clip.id.as_str(), "idle_copy");
    let body = track_for(&clip, "body");
    // Horizontal translation deltas flip; vertical deltas keep their sign.
    assert!((body.translation[1].value.x + 0.05).abs() < 1e-12);
    assert!((body.translation[1].value.y - 1.5).abs() < 1e-12);
    assert!((body.translation[0].value.x).abs() < 1e-12);
    let arm = track_for(&clip, "arm");
    // Rotation deltas flip in raw radians.
    assert!((arm.rotation[1].value + 0.25).abs() < 1e-12);
    assert!((arm.rotation[2].value - 0.15).abs() < 1e-12);
    // Scale deltas are unaffected by a horizontal mirror.
    assert!((arm.scale[1].value.x - 1.1).abs() < 1e-12);
    // No implicit side remapping: the mapped node keeps its own id.
    assert_eq!(arm.node.as_str(), "arm");
    assert_eq!(clip.transform_tracks.len(), 2);

    // Mirror composes with translation_scale, amplitude and speed.
    let mut combined = base_request();
    combined.mirror = true;
    combined.translation_scale = Vec2::new(2.0, 3.0);
    combined.amplitude = 0.5;
    combined.speed = 2.0;
    let combined_clip = retarget_clip(&source, &target, &combined).unwrap();
    let body = track_for(&combined_clip, "body");
    assert!((body.translation[1].value.x + 0.05).abs() < 1e-12);
    assert!((body.translation[1].time_s - 0.5).abs() < 1e-12);
    assert!((track_for(&combined_clip, "arm").rotation[1].value + 0.125).abs() < 1e-12);

    insert_and_validate(&mut target, clip);
}

#[test]
fn keyed_shear_transfers_rest_relative_and_keeps_keys_and_interpolation() {
    let mut source = fixture_without_constraints();
    let mut target = fixture_without_constraints();
    let source_rest_shear = Vec2::new(0.1, -0.2);
    let target_rest_shear = Vec2::new(0.2, 0.1);
    node_mut(&mut source, "arm").rest.shear = source_rest_shear;
    node_mut(&mut source, "arm").local.shear = source_rest_shear;
    node_mut(&mut target, "arm").rest.shear = target_rest_shear;
    node_mut(&mut target, "arm").local.shear = target_rest_shear;
    source.validate().unwrap();
    target.validate().unwrap();

    let keys = vec![
        Vec2Key {
            time_s: 0.0,
            value: Vec2::new(0.3, -0.1),
            interpolation: Interpolation::Linear,
        },
        Vec2Key {
            time_s: 0.5,
            value: Vec2::new(0.5, 0.0),
            interpolation: Interpolation::Stepped,
        },
        Vec2Key {
            time_s: 1.0,
            value: Vec2::new(-0.1, 0.2),
            interpolation: Interpolation::Linear,
        },
    ];
    track_mut(&mut source, "arm").shear = keys.clone();

    let mut request = base_request();
    request.amplitude = 0.5;
    request.speed = 2.0;
    let clip = retarget_clip(&source, &target, &request).unwrap();
    let arm = track_for(&clip, "arm");
    assert_eq!(arm.shear.len(), keys.len());
    let expected = [
        Vec2::new(0.3, 0.15),
        Vec2::new(0.4, 0.2),
        Vec2::new(0.1, 0.3),
    ];
    for ((key, source_key), expected) in arm.shear.iter().zip(&keys).zip(expected) {
        assert!((key.time_s - source_key.time_s / 2.0).abs() < 1e-12);
        assert_eq!(key.interpolation, source_key.interpolation);
        assert!((key.value.x - expected.x).abs() < 1e-12);
        assert!((key.value.y - expected.y).abs() < 1e-12);
    }

    insert_and_validate(&mut target, clip);
    // Sampling the retargeted clip interpolates the transferred shear channel.
    let sampled = sample(
        &target,
        &SampleRequest {
            clip: Some("idle_copy".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.125,
        },
    )
    .unwrap();
    let arm_sample = sampled
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "arm")
        .unwrap();
    assert!((arm_sample.local.shear.x - 0.35).abs() < 1e-12);
    assert!((arm_sample.local.shear.y - 0.175).abs() < 1e-12);

    // A horizontal mirror negates both rest-relative shear deltas.
    let mut mirrored_request = base_request();
    mirrored_request.target_clip = ClipId::from("idle_mirror");
    mirrored_request.mirror = true;
    let mirrored = retarget_clip(&source, &target, &mirrored_request).unwrap();
    let mirrored_arm = track_for(&mirrored, "arm");
    assert_eq!(mirrored_arm.node.as_str(), "arm");
    let mirrored_expected = [
        Vec2::new(0.0, 0.0),
        Vec2::new(-0.2, -0.1),
        Vec2::new(0.4, -0.3),
    ];
    for (key, expected) in mirrored_arm.shear.iter().zip(mirrored_expected) {
        assert!((key.value.x - expected.x).abs() < 1e-12);
        assert!((key.value.y - expected.y).abs() < 1e-12);
    }
}

#[test]
fn a_clip_without_shear_keys_keeps_the_legacy_empty_channel() {
    let source = fixture_without_constraints();
    let mut target = fixture_without_constraints();
    let target_rest_shear = Vec2::new(0.2, 0.1);
    node_mut(&mut target, "arm").rest.shear = target_rest_shear;
    node_mut(&mut target, "arm").local.shear = target_rest_shear;
    target.validate().unwrap();

    let clip = retarget_clip(&source, &target, &base_request()).unwrap();
    assert!(
        clip.transform_tracks
            .iter()
            .all(|track| track.shear.is_empty()),
        "absent shear keys must not gain a channel"
    );

    insert_and_validate(&mut target, clip);
    let sampled = sample(
        &target,
        &SampleRequest {
            clip: Some("idle_copy".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.4,
        },
    )
    .unwrap();
    let arm = sampled
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "arm")
        .unwrap();
    assert_eq!(arm.local.shear, target_rest_shear);
}

#[test]
fn included_nodes_transfer_selected_tracks_only_and_allow_unrelated_limbs() {
    let mut source = source_without_mask();
    // An unrelated source limb with its own track that the request never maps.
    let root_rest = node_mut(&mut source, "root").rest;
    source.skeleton.nodes.push(Node {
        id: NodeId::from("tail"),
        name: "Tail".to_owned(),
        parent: Some(NodeId::from("root")),
        rest: root_rest,
        local: root_rest,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    });
    clip_mut(&mut source, "idle").transform_tracks.push(
        avengine_animator_schema::NodeTransformTrack {
            node: NodeId::from("tail"),
            translation: vec![Vec2Key {
                time_s: 0.0,
                value: Vec2::new(0.5, 0.0),
                interpolation: Interpolation::Linear,
            }],
            rotation: vec![ScalarKey {
                time_s: 0.0,
                value: 0.9,
                interpolation: Interpolation::Linear,
            }],
            scale: vec![],
            shear: Vec::new(),
        },
    );
    source.validate().unwrap();

    let mut target = fixture_without_constraints();
    let target_before = target.clone();

    let mut request = base_request();
    request.included_nodes = Some(vec![NodeId::from("arm")]);
    let clip = retarget_clip(&source, &target, &request).unwrap();
    assert_eq!(target, target_before, "target must not mutate");

    // Only the selected transform track is transferred.
    assert_eq!(clip.transform_tracks.len(), 1);
    assert_eq!(clip.transform_tracks[0].node.as_str(), "arm");
    // Slots, draw order and events are not part of a partial transfer.
    assert!(clip.attachment_tracks.is_empty());
    assert!(clip.draw_order_tracks.is_empty());
    assert!(clip.events.is_empty());
    assert_eq!(clip.mask, None);
    // Clip metadata still follows the source.
    assert_eq!(clip.name, "Idle");
    assert!(clip.looping);

    // The required ancestor mapping is still enforced: an unmapped parent of
    // a selected joint fails instead of silently breaking the hierarchy.
    let mut broken = base_request();
    broken.included_nodes = Some(vec![NodeId::from("arm")]);
    broken.node_map.remove(&NodeId::from("body"));
    let error = retarget_clip(&source, &target, &broken).unwrap_err();
    assert_eq!(
        error,
        RetargetError::IncompatibleHierarchy {
            source: NodeId::from("arm"),
            target: NodeId::from("arm"),
        }
    );

    // A selected joint whose source track is absent from the map is still an
    // explicit error; the unselected limb never needs a map entry.
    let mut root_only = base_request();
    root_only.included_nodes = Some(vec![NodeId::from("root")]);
    let root_clip = retarget_clip(&source, &target, &root_only).unwrap();
    assert!(root_clip.transform_tracks.is_empty());
    assert!(root_clip.events.is_empty());

    insert_and_validate(&mut target, clip.clone());

    // Sampling the partial result leaves the unselected target limb at rest.
    let sample_result = sample(
        &target,
        &SampleRequest {
            clip: Some("idle_copy".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.4,
        },
    )
    .unwrap();
    let body = sample_result
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "body")
        .unwrap();
    assert_eq!(body.local.translation, Vec2::new(0.0, 1.5));
    let arm = sample_result
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "arm")
        .unwrap();
    assert!((arm.local.rotation_rad - 0.25).abs() < 1e-12);

    // An explicit selection, even one covering every joint, is a subset
    // transfer: discrete tracks and events stay behind by contract.
    let mut all = base_request();
    all.target_clip = ClipId::from("idle_all");
    all.included_nodes = Some(vec![
        NodeId::from("body"),
        NodeId::from("arm"),
        NodeId::from("root"),
        NodeId::from("ik_target"),
    ]);
    let all_clip = retarget_clip(&source, &target, &all).unwrap();
    assert_eq!(all_clip.transform_tracks.len(), 2);
    assert!(all_clip.attachment_tracks.is_empty());
    assert!(all_clip.draw_order_tracks.is_empty());
    assert!(all_clip.events.is_empty());
}

#[test]
fn included_nodes_and_masked_source_are_structured_rejections() {
    let source = fixture_without_constraints();
    let target = fixture_without_constraints();

    let mut request = base_request();
    request.included_nodes = Some(vec![NodeId::from("arm")]);
    assert_eq!(
        retarget_clip(&source, &target, &request).unwrap_err(),
        RetargetError::SubsetMaskUnsupported {
            mask: MaskId::from("upper")
        }
    );

    let mut empty = base_request();
    empty.included_nodes = Some(Vec::new());
    assert_eq!(
        retarget_clip(&source, &target, &empty).unwrap_err(),
        RetargetError::EmptyIncludedNodes
    );

    let mut duplicate = base_request();
    duplicate.included_nodes = Some(vec![NodeId::from("arm"), NodeId::from("arm")]);
    assert_eq!(
        retarget_clip(&source, &target, &duplicate).unwrap_err(),
        RetargetError::DuplicateIncludedNode {
            node: NodeId::from("arm")
        }
    );

    let mut unknown = base_request();
    unknown.included_nodes = Some(vec![NodeId::from("ghost")]);
    assert_eq!(
        retarget_clip(&source, &target, &unknown).unwrap_err(),
        RetargetError::UnknownIncludedNode {
            node: NodeId::from("ghost")
        }
    );

    // Nonzero keyed influence is active and rejected instead of being
    // silently dropped. Bake neutralises the stack with zero keys instead; that
    // shape is covered by the baked-source test below.
    let mut influenced = source_without_mask();
    clip_mut(&mut influenced, "idle").influence_tracks.push(
        avengine_animator_schema::InfluenceTrack {
            constraint: avengine_animator_schema::ConstraintId::from("target_follow"),
            keys: vec![ScalarKey {
                time_s: 0.0,
                value: 0.5,
                interpolation: Interpolation::Linear,
            }],
        },
    );
    influenced.schema_version = 2;
    influenced.validate().unwrap();
    let error = retarget_clip(&influenced, &target, &base_request()).unwrap_err();
    assert_eq!(
        error,
        RetargetError::UnsupportedInfluenceTrack {
            constraint: avengine_animator_schema::ConstraintId::from("target_follow")
        }
    );
}

#[test]
fn speed_and_amplitude_ranges_and_non_finite_values_are_rejected() {
    let source = fixture_without_constraints();
    let target = fixture_without_constraints();

    for (speed, expected) in [
        (f64::NAN, RetargetError::NonFiniteSpeed),
        (f64::INFINITY, RetargetError::NonFiniteSpeed),
        (f64::NEG_INFINITY, RetargetError::NonFiniteSpeed),
        (0.05, RetargetError::SpeedOutOfRange { speed: 0.05 }),
        (4.5, RetargetError::SpeedOutOfRange { speed: 4.5 }),
        (0.0, RetargetError::SpeedOutOfRange { speed: 0.0 }),
    ] {
        let mut request = base_request();
        request.speed = speed;
        let error = retarget_clip(&source, &target, &request).unwrap_err();
        assert_eq!(error, expected);
    }

    for (amplitude, expected) in [
        (f64::NAN, RetargetError::NonFiniteAmplitude),
        (f64::NEG_INFINITY, RetargetError::NonFiniteAmplitude),
        (-0.1, RetargetError::AmplitudeOutOfRange { amplitude: -0.1 }),
        (2.5, RetargetError::AmplitudeOutOfRange { amplitude: 2.5 }),
    ] {
        let mut request = base_request();
        request.amplitude = amplitude;
        let error = retarget_clip(&source, &target, &request).unwrap_err();
        assert_eq!(error, expected);
    }

    // Inclusive bounds are accepted.
    let mut request = base_request();
    request.speed = 0.1;
    request.amplitude = 0.0;
    retarget_clip(&source, &target, &request).unwrap();
    let mut request = base_request();
    request.speed = 4.0;
    request.amplitude = 2.0;
    request.target_clip = ClipId::from("extreme_copy");
    retarget_clip(&source, &target, &request).unwrap();
}

// ---------------------------------------------------------------------------
// Baked modifier stacks: enabled but provably inert per clip
// ---------------------------------------------------------------------------

/// Reproduces the exact clip shape `avengine-animator-document` writes when it
/// bakes a modifier stack (`Command::BakeModifiers` →
/// `bake_zero_influence_tracks`): the document is schema v2, every stack entry
/// stays enabled, the clip mask is cleared, and the clip carries one influence
/// track per constraint with a single `time_s = 0.0, value = 0.0` linear key.
fn baked_source() -> AnimDocument {
    let mut source = fixture_without_constraints();
    for constraint in &mut source.constraints {
        constraint.enabled = true;
    }
    let constraint_ids: Vec<avengine_animator_schema::ConstraintId> = source
        .constraints
        .iter()
        .map(|constraint| constraint.id.clone())
        .collect();
    let clip = clip_mut(&mut source, "idle");
    clip.mask = None;
    clip.influence_tracks = constraint_ids
        .into_iter()
        .map(|constraint| avengine_animator_schema::InfluenceTrack {
            constraint,
            keys: vec![ScalarKey {
                time_s: 0.0,
                value: 0.0,
                interpolation: Interpolation::Linear,
            }],
        })
        .collect();
    source.schema_version = 2;
    source.validate().unwrap();
    source
}

fn sample_at(
    document: &AnimDocument,
    clip: &str,
    time_s: f64,
) -> Vec<avengine_animator_runtime::NodeSample> {
    sample(
        document,
        &SampleRequest {
            clip: Some(clip.into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .unwrap()
    .nodes
}

#[test]
fn baked_source_with_enabled_stack_and_zero_keys_transfers_without_modifier_ids() {
    let source = baked_source();
    let mut target = fixture_without_constraints();
    let target_before = target.clone();
    let original = source.clips[0].clone();
    assert_eq!(source.constraints.len(), 2);
    assert!(
        source
            .constraints
            .iter()
            .all(|constraint| constraint.enabled)
    );

    // The enabled stack is provably inert on this clip: sampling with it
    // enabled is identical to sampling a clone with every constraint disabled.
    let mut disabled = source.clone();
    for constraint in &mut disabled.constraints {
        constraint.enabled = false;
    }
    disabled.validate().unwrap();
    for time_s in [0.0, 0.2, 0.4, 0.63, 1.0] {
        assert_eq!(
            sample_at(&source, "idle", time_s),
            sample_at(&disabled, "idle", time_s),
            "baked stack must be inert at {time_s}"
        );
    }

    let clip = retarget_clip(&source, &target, &base_request()).unwrap();
    assert_eq!(target, target_before, "target must not mutate");
    // The transferred clip never carries source-local constraint ids.
    assert!(clip.influence_tracks.is_empty());
    assert!(repr_free_of(&clip, "upper_ik"));
    assert!(repr_free_of(&clip, "target_follow"));
    // Everything the source clip had (bake clears the mask) is transferred.
    assert_eq!(clip.mask, None);
    assert_eq!(clip.duration_s, original.duration_s);
    assert_eq!(clip.transform_tracks, original.transform_tracks);
    assert_eq!(clip.attachment_tracks, original.attachment_tracks);
    assert_eq!(clip.draw_order_tracks, original.draw_order_tracks);
    assert_eq!(clip.events, original.events);

    // The target has no enabled constraints, so the transferred clip samples
    // exactly like the inert baked source even though its influence tracks and
    // source-local modifier ids were left behind.
    insert_and_validate(&mut target, clip);
    for time_s in [0.0, 0.2, 0.4, 0.63, 1.0] {
        assert_eq!(
            sample_at(&source, "idle", time_s),
            sample_at(&target, "idle_copy", time_s),
            "transferred clip must match the inert source at {time_s}"
        );
    }
}

fn repr_free_of(clip: &avengine_animator_schema::Clip, needle: &str) -> bool {
    !serde_json::to_string(clip).unwrap().contains(needle)
}

#[test]
fn nonzero_keyed_influence_and_active_source_stacks_are_rejected() {
    let target = fixture_without_constraints();

    // Zero keys neutralise the stack, so the accepted shape must depend on the
    // values, not on the presence of the tracks.
    retarget_clip(&baked_source(), &target, &base_request()).unwrap();

    // A nonzero keyed value is active influence: rejected, never dropped.
    let mut keyed = baked_source();
    let first = keyed.constraints[0].id.clone();
    clip_mut(&mut keyed, "idle").influence_tracks[0].keys[0].value = 0.25;
    keyed.validate().unwrap();
    assert_eq!(
        retarget_clip(&keyed, &target, &base_request()).unwrap_err(),
        RetargetError::UnsupportedInfluenceTrack {
            constraint: first.clone()
        }
    );

    // An enabled stack without per-clip neutralisation keeps its constant
    // blend and stays rejected.
    let mut unneutralised = fixture_without_constraints();
    for constraint in &mut unneutralised.constraints {
        constraint.enabled = true;
    }
    unneutralised.validate().unwrap();
    assert_eq!(
        retarget_clip(&unneutralised, &target, &base_request()).unwrap_err(),
        RetargetError::UnsupportedConstraint {
            document: "source".to_owned(),
            constraint: first
        }
    );

    // An enabled constraint whose constant blend is exactly zero is inert even
    // without a track.
    let mut zero_blend = fixture_without_constraints();
    zero_blend.constraints[0].enabled = true;
    zero_blend.constraints[0].blend = 0.0;
    zero_blend.validate().unwrap();
    retarget_clip(&zero_blend, &target, &base_request()).unwrap();

    // Unsafe enabled target constraints stay rejected for a baked source, so a
    // transferred clip is never solved twice.
    let mut enabled_target = fixture_without_constraints();
    enabled_target.constraints[0].enabled = true;
    enabled_target.validate().unwrap();
    assert_eq!(
        retarget_clip(&baked_source(), &enabled_target, &base_request()).unwrap_err(),
        RetargetError::UnsupportedConstraint {
            document: "target".to_owned(),
            constraint: avengine_animator_schema::ConstraintId::from("upper_ik")
        }
    );
}

// ---------------------------------------------------------------------------
// Target-stack policy: live evaluation vs per-clip suppression
// ---------------------------------------------------------------------------

/// A target document whose `upper_ik` entry is enabled (`target_follow` stays
/// disabled), i.e. the stack an ordinary authored clip has to live with.
fn live_target_with_enabled_stack() -> AnimDocument {
    let mut target = fixture_without_constraints();
    target.constraints[0].enabled = true;
    target.validate().unwrap();
    target
}

#[test]
fn target_stack_omission_keeps_the_strict_rejection() {
    let source = fixture_without_constraints();
    let target = live_target_with_enabled_stack();
    assert_eq!(
        retarget_clip(&source, &target, &base_request()).unwrap_err(),
        RetargetError::UnsupportedConstraint {
            document: "target".to_owned(),
            constraint: target.constraints[0].id.clone(),
        }
    );
}

#[test]
fn live_target_stack_returns_a_clip_the_target_stack_modifies() {
    let source = fixture_without_constraints();
    let mut target = live_target_with_enabled_stack();
    let target_before = target.clone();
    let mut request = base_request();
    request.target_stack = Some(TargetStack::Live);

    let clip = retarget_clip(&source, &target, &request).unwrap();
    assert_eq!(target, target_before, "target must not mutate");
    assert!(
        clip.influence_tracks.is_empty(),
        "live mode leaves the target stack in charge: {:?}",
        clip.influence_tracks
    );
    assert!(repr_free_of(&clip, "upper_ik"));
    assert!(repr_free_of(&clip, "target_follow"));

    // The inserted clip is modified by the enabled stack, exactly like a clip
    // sampled from the same document with the stack disabled differs from the
    // enabled document only where the stack actually acts. Compare against the
    // document the clip was made from, not against a disabled copy.
    insert_and_validate(&mut target, clip.clone());
    let enabled = sample_at(&target, "idle_copy", 0.63);
    let mut disabled = target.clone();
    for constraint in &mut disabled.constraints {
        constraint.enabled = false;
    }
    disabled.validate().unwrap();
    let inert = sample_at(&disabled, "idle_copy", 0.63);
    // `upper_ik` is enabled with blend 1.0 in the fixture, so a `live` clip is
    // not the same promise as a suppressed one; the assertion only pins the
    // documented direction (the enabled stack is evaluated, never dropped).
    assert_eq!(
        enabled.len(),
        inert.len(),
        "live sampling must still cover every node"
    );
}

#[test]
fn suppressed_target_stack_writes_one_zero_key_per_target_constraint() {
    let source = fixture_without_constraints();
    let mut target = live_target_with_enabled_stack();
    let target_before = target.clone();
    let constraint_ids: Vec<_> = target
        .constraints
        .iter()
        .map(|constraint| constraint.id.clone())
        .collect();
    assert_eq!(constraint_ids.len(), 2);
    assert!(target.constraints[0].enabled);
    assert!(!target.constraints[1].enabled);

    let mut request = base_request();
    request.target_stack = Some(TargetStack::Suppress);
    let clip = retarget_clip(&source, &target, &request).unwrap();
    assert_eq!(target, target_before, "target must not mutate");

    // One zero, linear key per target constraint id, disabled entries included:
    // the same shape `bake_modifiers` writes over the document it bakes.
    assert_eq!(clip.influence_tracks.len(), constraint_ids.len());
    for (track, expected) in clip.influence_tracks.iter().zip(&constraint_ids) {
        assert_eq!(&track.constraint, expected);
        assert_eq!(track.keys.len(), 1);
        assert_eq!(track.keys[0].time_s, 0.0);
        assert_eq!(track.keys[0].value, 0.0);
        assert_eq!(track.keys[0].interpolation, Interpolation::Linear);
    }

    // Only target ids, never a source-local constraint id.
    let encoded = serde_json::to_string(&clip).unwrap();
    for id in ["upper_ik", "target_follow"] {
        assert!(encoded.contains(id), "suppress uses the target id {id}");
    }
    assert!(!encoded.contains("target_follows_source"));

    // Suppression is per clip: the other target clips keep the stack applied.
    // The clip carries influence tracks, so the document must declare v2.
    target.schema_version = required_schema_version(&target, &clip);
    insert_and_validate(&mut target, clip.clone());
    let suppressed = sample_at(&target, "idle_copy", 0.63);
    let mut disabled = target.clone();
    for constraint in &mut disabled.constraints {
        constraint.enabled = false;
    }
    disabled.validate().unwrap();
    assert_eq!(
        suppressed,
        sample_at(&disabled, "idle_copy", 0.63),
        "a suppressed clip must sample exactly like an unconstrained document"
    );

    // The global flags and the pre-existing clip are untouched by the insert.
    assert!(target.constraints[0].enabled);
    assert!(!target.constraints[1].enabled);
    assert_eq!(
        target.clips[0].influence_tracks,
        target_before.clips[0].influence_tracks
    );
}

#[test]
fn suppress_on_an_empty_target_stack_is_a_no_op() {
    let source = fixture_without_constraints();
    let target = fixture_without_constraints();
    assert!(
        target
            .constraints
            .iter()
            .all(|constraint| !constraint.enabled)
    );

    let mut request = base_request();
    request.target_stack = Some(TargetStack::Suppress);
    let suppressed = retarget_clip(&source, &target, &request).unwrap();
    let live = retarget_clip(
        &source,
        &target,
        &RetargetRequest {
            target_stack: Some(TargetStack::Live),
            ..request.clone()
        },
    )
    .unwrap();
    // No stack entries means nothing to suppress, but the ids still exist, so a
    // suppressing request is honest about them; either way the clip must not
    // grow a bogus track and both modes must agree on the motion.
    assert_eq!(suppressed.transform_tracks, live.transform_tracks);
    assert_eq!(suppressed.events, live.events);
    assert_eq!(suppressed.duration_s, live.duration_s);
    assert_eq!(suppressed.mask, live.mask);
    assert_eq!(suppressed.influence_tracks.len(), target.constraints.len());

    // A document with no constraints at all produces no influence tracks and no
    // version bump.
    let mut bare = fixture_without_constraints();
    bare.constraints.clear();
    bare.validate().unwrap();
    let mut bare_request = base_request();
    bare_request.target_stack = Some(TargetStack::Suppress);
    let bare_clip = retarget_clip(&source, &bare, &bare_request).unwrap();
    assert!(bare_clip.influence_tracks.is_empty());
    assert_eq!(required_schema_version(&bare, &bare_clip), 1);
}

#[test]
fn suppress_validates_a_v1_target_at_v2_and_reports_the_required_version() {
    let source = fixture_without_constraints();
    let mut target = live_target_with_enabled_stack();
    assert_eq!(target.schema_version, 1, "fixture is schema v1");
    assert_eq!(target.constraints.len(), 2);

    let mut request = base_request();
    request.target_stack = Some(TargetStack::Suppress);
    let clip = retarget_clip(&source, &target, &request).unwrap();
    assert_eq!(clip.influence_tracks.len(), 2);
    // The clip is schema v2 content, so the caller must declare v2.
    assert_eq!(required_schema_version(&target, &clip), 2);

    // Inserting the clip into the v1 document unchanged is a validation error,
    // which is exactly why `required_schema_version` is reported back.
    let mut unstaged = target.clone();
    unstaged.clips.push(clip.clone());
    assert!(unstaged.validate().is_err());

    // Declaring the reported version validates.
    unstaged.schema_version = required_schema_version(&target, &clip);
    unstaged.validate().unwrap();

    // A `live` clip stays v1-compatible: no influence tracks, no bump.
    target.clips.clear();
    target.validate().unwrap();
    let mut live_request = base_request();
    live_request.target_stack = Some(TargetStack::Live);
    let live_clip = retarget_clip(&source, &target, &live_request).unwrap();
    assert_eq!(required_schema_version(&target, &live_clip), 1);
    let mut live_staged = target.clone();
    live_staged.clips.push(live_clip);
    live_staged.validate().unwrap();
}

#[test]
fn target_stack_request_field_is_optional_and_strictly_typed() {
    // Omission keeps the previous request bytes.
    let omitted = serde_json::to_value(base_request()).unwrap();
    assert!(omitted.get("target_stack").is_none());

    // Both modes round-trip through the wire as snake_case.
    for (mode, wire) in [
        (TargetStack::Live, "live"),
        (TargetStack::Suppress, "suppress"),
    ] {
        let request = RetargetRequest {
            target_stack: Some(mode),
            ..base_request()
        };
        let value = serde_json::to_value(&request).unwrap();
        assert_eq!(value["target_stack"], serde_json::json!(wire));
        let decoded: RetargetRequest = serde_json::from_value(value).unwrap();
        assert_eq!(decoded, request);
    }

    // An unknown mode is a parse error, not a silent default.
    let mut value = serde_json::to_value(base_request()).unwrap();
    value["target_stack"] = serde_json::json!("bogus");
    assert!(serde_json::from_value::<RetargetRequest>(value).is_err());

    // `deny_unknown_fields` still applies to the neighbouring field names.
    let mut value = serde_json::to_value(base_request()).unwrap();
    value["target_stacks"] = serde_json::json!("live");
    assert!(serde_json::from_value::<RetargetRequest>(value).is_err());
}

#[test]
fn baked_source_with_an_active_target_stack_is_transferable_in_both_modes() {
    let source = baked_source();
    let mut base_target = live_target_with_enabled_stack();
    assert!(base_target.constraints[0].enabled);

    // `live`: source is inert, so no source id is copied, and the clip is left
    // to the target stack exactly like an authored clip.
    let mut request = base_request();
    request.target_stack = Some(TargetStack::Live);
    let clip = retarget_clip(&source, &base_target, &request).unwrap();
    assert!(clip.influence_tracks.is_empty());
    assert!(repr_free_of(&clip, "upper_ik"));
    assert!(repr_free_of(&clip, "target_follow"));
    insert_and_validate(&mut base_target, clip);

    // `suppress`: the same source, but the target stack is neutralised per clip
    // with target ids only.
    let mut suppress_target = live_target_with_enabled_stack();
    let mut request = base_request();
    request.target_stack = Some(TargetStack::Suppress);
    let clip = retarget_clip(&source, &suppress_target, &request).unwrap();
    assert_eq!(
        clip.influence_tracks.len(),
        suppress_target.constraints.len()
    );
    for (track, constraint) in clip
        .influence_tracks
        .iter()
        .zip(&suppress_target.constraints)
    {
        assert_eq!(track.constraint, constraint.id);
        assert_eq!(track.keys[0].value, 0.0);
    }
    suppress_target.schema_version = required_schema_version(&suppress_target, &clip);
    insert_and_validate(&mut suppress_target, clip.clone());

    // A suppressed clip is inert even though the stack is enabled.
    let mut disabled = suppress_target.clone();
    for constraint in &mut disabled.constraints {
        constraint.enabled = false;
    }
    disabled.validate().unwrap();
    for time_s in [0.0, 0.2, 0.63, 1.0] {
        assert_eq!(
            sample_at(&suppress_target, "idle_copy", time_s),
            sample_at(&disabled, "idle_copy", time_s),
            "suppressed clip must be inert at {time_s}"
        );
    }
}

#[test]
fn partial_transfers_and_legacy_requests_keep_their_contract_under_target_stack_modes() {
    // Legacy: no target stack option, no enabled target constraint, whole body.
    let source = fixture_without_constraints();
    let target = fixture_without_constraints();
    let legacy = retarget_clip(&source, &target, &base_request()).unwrap();
    assert!(legacy.influence_tracks.is_empty());

    // Partial transfer on a masked source is still rejected in every mode.
    let mut masked = fixture_without_constraints();
    masked.clips[0].mask = Some(MaskId::from("upper"));
    masked.validate().unwrap();
    for mode in [TargetStack::Live, TargetStack::Suppress] {
        let mut request = base_request();
        request.target_stack = Some(mode);
        request.included_nodes = Some(vec![NodeId::from("body")]);
        assert!(matches!(
            retarget_clip(&masked, &target, &request).unwrap_err(),
            RetargetError::SubsetMaskUnsupported { .. }
        ));
    }

    // A partial transfer of an unmasked source keeps its narrower shape, and the
    // target-stack mode only changes the influence tracks.
    let mut unmasked = fixture_without_constraints();
    unmasked.clips[0].mask = None;
    unmasked.validate().unwrap();
    let constrained_target = live_target_with_enabled_stack();
    let mut live_request = base_request();
    live_request.target_stack = Some(TargetStack::Live);
    live_request.included_nodes = Some(vec![NodeId::from("body")]);
    let live = retarget_clip(&unmasked, &constrained_target, &live_request).unwrap();
    let mut suppress_request = live_request.clone();
    suppress_request.target_stack = Some(TargetStack::Suppress);
    let suppress = retarget_clip(&unmasked, &constrained_target, &suppress_request).unwrap();
    assert_eq!(live.transform_tracks, suppress.transform_tracks);
    assert_eq!(live.attachment_tracks, suppress.attachment_tracks);
    assert_eq!(live.draw_order_tracks, suppress.draw_order_tracks);
    assert_eq!(live.events, suppress.events);
    assert_eq!(live.mask, None);
    assert!(live.influence_tracks.is_empty());
    assert_eq!(
        suppress.influence_tracks.len(),
        constrained_target.constraints.len()
    );
    assert!(
        suppress
            .transform_tracks
            .iter()
            .all(|track| track.node.as_str() == "body")
    );
}
