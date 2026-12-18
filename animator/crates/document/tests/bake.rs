//! Focused tests for `Command::BakeModifiers`: clip-in-place baking through the
//! runtime sampler, frame/endpoint/loop-seam keys, keyed influence, masked
//! clips, clip-local zero influence, atomic rejection, undo/redo and the wire
//! shape.

use avengine_animator_document::{
    Command, DocumentStore, ErrorCode, KeyValue, MAX_BAKE_FPS, MAX_BAKE_FRAMES,
    MAX_BAKE_NODE_SAMPLES, MIN_BAKE_FPS, TransformChannel,
};
use avengine_animator_runtime::{Affine2, SampleRequest, sample};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKey, AttachmentTrack, ClipId, ConstraintId,
    ConstraintKind, DrawOrderKey, DrawOrderTrack, EventId, EventKey, Interpolation, Mask, MaskId,
    NodeId, SCHEMA_VERSION, SCHEMA_VERSION_V2, SpringHistory, Transform2d, Vec2,
};
use serde_json::{Value, json};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

/// Orbit fixture plus a second clip so "this clip only" edits are observable.
fn two_clip_document() -> AnimDocument {
    let mut document = orbit_document();
    let mut second = document.clips[0].clone();
    second.id = ClipId::from("wave2");
    second.name = "Wave copy".to_owned();
    second.influence_tracks.clear();
    document.clips.push(second);
    document
}

fn bake(clip: &str, fps: u32) -> Command {
    Command::BakeModifiers {
        clip: ClipId::from(clip),
        fps,
    }
}

fn set_shear(target: &str, time_s: f64, value: Vec2) -> Command {
    Command::SetKeyframe {
        clip: ClipId::from("wave"),
        node: NodeId::from(target),
        channel: TransformChannel::Shear,
        time_s,
        value: KeyValue::Vec2(value),
        interpolation: Interpolation::Linear,
    }
}

fn add_constraint(id: &str, kind: ConstraintKind) -> Command {
    Command::AddConstraint {
        id: ConstraintId::from(id),
        name: id.to_owned(),
        enabled: true,
        blend: 1.0,
        kind,
    }
}

/// v1 `ik` kind over the left leg, aimed at the head, so the bake observes a
/// real solved pose without needing a v2 document first.
fn leg_ik() -> ConstraintKind {
    ConstraintKind::Ik {
        chain: vec![NodeId::from("thigh.L"), NodeId::from("shin.L")],
        target: NodeId::from("head"),
        iterations: 8,
        tolerance: 0.01,
        pole: None,
    }
}

/// v2 `look_at` kind with a rotation clamp, used for keyed-influence coverage.
fn head_look_at() -> ConstraintKind {
    ConstraintKind::LookAt {
        node: NodeId::from("head"),
        target: Vec2::new(2.0, 3.0),
        offset_rad: 0.25,
        max_angle_rad: Some(0.5),
    }
}

fn set_influence(clip: &str, constraint: &str, time_s: f64, value: f64) -> Command {
    Command::SetInfluenceKey {
        clip: ClipId::from(clip),
        constraint: ConstraintId::from(constraint),
        time_s,
        value,
        interpolation: Interpolation::Linear,
    }
}

/// Sample both documents at the same clip times and require identical locals
/// and world matrices for every node, plus identical resolved slots when the
/// clip carried no mask.
fn assert_sample_point_parity(before: &AnimDocument, after: &AnimDocument, times: &[f64]) {
    for time_s in times {
        let expected = sample(
            before,
            &avengine_animator_runtime::SampleRequest::clip("wave", "orbit", *time_s),
        )
        .unwrap_or_else(|error| panic!("unbaked sample at {time_s} failed: {error}"));
        let actual = sample(
            after,
            &avengine_animator_runtime::SampleRequest::clip("wave", "orbit", *time_s),
        )
        .unwrap_or_else(|error| panic!("baked sample at {time_s} failed: {error}"));
        assert_eq!(expected.nodes.len(), actual.nodes.len());
        for (expected_node, actual_node) in expected.nodes.iter().zip(actual.nodes.iter()) {
            assert_eq!(expected_node.id, actual_node.id);
            assert_transform_close(
                expected_node.local,
                actual_node.local,
                *time_s,
                expected_node.id.as_str(),
            );
            assert_affine_close(
                expected_node.world,
                actual_node.world,
                *time_s,
                expected_node.id.as_str(),
            );
        }
        assert_eq!(expected.slots, actual.slots, "slots at {time_s}");
        assert_eq!(
            expected.drawables, actual.drawables,
            "drawables at {time_s}"
        );
    }
}

const EPSILON: f64 = 1e-12;

fn assert_transform_close(expected: Transform2d, actual: Transform2d, time_s: f64, node: &str) {
    assert_vec_close(
        expected.translation,
        actual.translation,
        time_s,
        node,
        "translation",
    );
    assert!(
        (expected.rotation_rad - actual.rotation_rad).abs() <= EPSILON,
        "node {node} rotation at {time_s}: expected {}, got {}",
        expected.rotation_rad,
        actual.rotation_rad
    );
    assert_vec_close(expected.scale, actual.scale, time_s, node, "scale");
    assert_vec_close(
        expected.shear,
        actual.shear,
        time_s,
        node,
        "shear",
    );
}

fn assert_vec_close(expected: Vec2, actual: Vec2, time_s: f64, node: &str, channel: &str) {
    assert!(
        (expected.x - actual.x).abs() <= EPSILON && (expected.y - actual.y).abs() <= EPSILON,
        "node {node} {channel} at {time_s}: expected {expected:?}, got {actual:?}"
    );
}

fn assert_affine_close(expected: Affine2, actual: Affine2, time_s: f64, node: &str) {
    let close = (expected.m11 - actual.m11).abs() <= EPSILON
        && (expected.m12 - actual.m12).abs() <= EPSILON
        && (expected.m21 - actual.m21).abs() <= EPSILON
        && (expected.m22 - actual.m22).abs() <= EPSILON
        && (expected.tx - actual.tx).abs() <= EPSILON
        && (expected.ty - actual.ty).abs() <= EPSILON;
    assert!(
        close,
        "node {node} world at {time_s}: expected {expected:?}, got {actual:?}"
    );
}

fn clip_json(document: &AnimDocument, clip: &str) -> Value {
    let clip = document
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == clip)
        .expect("clip exists");
    serde_json::to_value(clip).expect("clip serializes")
}

#[test]
fn bake_replaces_the_clip_with_solved_local_keys_and_zero_influence() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    assert_eq!(store.apply(0, add_constraint("leg", leg_ik())).unwrap(), 1);
    // `ik` is a v1 kind, so the document is still schema v1 before the bake.
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    let original = store.document().clone();

    assert_eq!(store.apply(1, bake("wave", 30)).unwrap(), 2);
    let baked = store.document();
    assert_eq!(baked.schema_version, SCHEMA_VERSION_V2);
    assert!(
        baked
            .constraints
            .iter()
            .any(|entry| entry.id.as_str() == "leg")
    );

    let clip = baked
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == "wave")
        .expect("clip exists");
    // 2 s at 30 fps is 60 intervals plus the exact endpoint.
    let expected_frames = 61;
    assert_eq!(clip.id.as_str(), "wave");
    assert_eq!(clip.name, "Wave");
    assert_eq!(clip.duration_s, 2.0);
    assert!(clip.looping);
    assert_eq!(clip.mask, None);
    assert_eq!(clip.transform_tracks.len(), baked.skeleton.nodes.len());
    for (track, node) in clip
        .transform_tracks
        .iter()
        .zip(baked.skeleton.nodes.iter())
    {
        assert_eq!(track.node, node.id);
        assert_eq!(track.translation.len(), expected_frames);
        assert_eq!(track.rotation.len(), expected_frames);
        assert_eq!(track.scale.len(), expected_frames);
        assert!(
            track
                .rotation
                .iter()
                .all(|key| key.interpolation == Interpolation::Linear)
        );
        // Strictly increasing, starting at 0 and ending on the exact duration.
        let times: Vec<f64> = track.rotation.iter().map(|key| key.time_s).collect();
        assert!(times.windows(2).all(|pair| pair[0] < pair[1]));
        assert_eq!(times[0], 0.0);
        assert_eq!(times[times.len() - 1], clip.duration_s);
        for channel in &track.translation {
            assert_eq!(channel.interpolation, Interpolation::Linear);
        }
    }

    // Every stack entry is neutralised on this clip only, with a constant zero.
    assert_eq!(clip.influence_tracks.len(), baked.constraints.len());
    for (track, constraint) in clip.influence_tracks.iter().zip(baked.constraints.iter()) {
        assert_eq!(track.constraint, constraint.id);
        assert_eq!(track.keys.len(), 1);
        assert_eq!(track.keys[0].time_s, 0.0);
        assert_eq!(track.keys[0].value, 0.0);
    }

    assert_sample_point_parity(
        &original,
        baked,
        &[0.0, 3.0 / 30.0, 0.5, 1.0, 1.5, 59.0 / 30.0, 2.0],
    );
}

#[test]
fn bake_keys_land_on_frames_and_reach_the_exact_non_integer_endpoint() {
    let mut document = orbit_document();
    document.clips[0].duration_s = 2.05;
    let mut store = DocumentStore::new(document).expect("valid store");
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();

    // 2.05 s * 30 fps = 61.5 intervals: 62 frame times plus the endpoint.
    store.apply(1, bake("wave", 30)).unwrap();
    let baked = store.document().clone();
    let clip = &baked.clips[0];
    let times: Vec<f64> = clip.transform_tracks[0]
        .rotation
        .iter()
        .map(|key| key.time_s)
        .collect();
    assert_eq!(times.len(), 63);
    assert_eq!(times[0], 0.0);
    for (index, time_s) in times.iter().enumerate().take(62) {
        assert!((time_s - index as f64 / 30.0).abs() <= 1e-15);
    }
    assert_eq!(times[62], 2.05);
    assert!(times.windows(2).all(|pair| pair[0] < pair[1]));

    let original = {
        let mut unbaked = orbit_document();
        unbaked.clips[0].duration_s = 2.05;
        let mut store = DocumentStore::new(unbaked).expect("valid store");
        store.apply(0, add_constraint("leg", leg_ik())).unwrap();
        store.document().clone()
    };
    assert_sample_point_parity(
        &original,
        &baked,
        &[0.0, 1.0 / 30.0, 0.5, 1.0, 61.0 / 30.0, 2.05],
    );

    // The loop seam repeats the frame-0 pose at the exact duration.
    for track in &clip.transform_tracks {
        assert_eq!(track.rotation[0].value, track.rotation[62].value);
        assert_eq!(track.translation[0].value, track.translation[62].value);
        assert_eq!(track.scale[0].value, track.scale[62].value);
    }

    // A non-looping clip keeps the clamped end pose instead of the seam.
    let mut non_looping = orbit_document();
    non_looping.clips[0].looping = false;
    let mut store = DocumentStore::new(non_looping).expect("valid store");
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();
    let before = store.document().clone();
    store.apply(1, bake("wave", 30)).unwrap();
    let after = store.document().clone();
    let clip = &after.clips[0];
    assert_eq!(
        clip.transform_tracks[0].rotation.last().unwrap().time_s,
        2.0
    );
    assert_sample_point_parity(&before, &after, &[0.0, 0.5, 1.9, 2.0]);
}

#[test]
fn bake_uses_the_runtime_keyed_influence_and_rejects_modifiers_that_do_nothing() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(0, add_constraint("look", head_look_at()))
        .unwrap();
    // Fade the modifier out across the clip; the bake must reproduce exactly
    // that keyed-influence pose, not the constant blend pose.
    store
        .apply(1, set_influence("wave", "look", 0.0, 1.0))
        .unwrap();
    store
        .apply(2, set_influence("wave", "look", 2.0, 0.0))
        .unwrap();
    let before = store.document().clone();

    // Sanity: the keyed influence actually changes the pose compared with a
    // disabled modifier, so the parity check below is meaningful.
    let mut disabled = before.clone();
    disabled.constraints[0].enabled = false;
    let at_full = sample(
        &before,
        &avengine_animator_runtime::SampleRequest::clip("wave", "orbit", 0.0),
    )
    .expect("sample");
    let at_none = sample(
        &disabled,
        &avengine_animator_runtime::SampleRequest::clip("wave", "orbit", 0.0),
    )
    .expect("sample");
    assert_ne!(at_full.nodes[3].local, at_none.nodes[3].local);

    assert_eq!(store.apply(3, bake("wave", 24)).unwrap(), 4);
    let after = store.document().clone();
    let clip = &after.clips[0];
    assert_eq!(clip.influence_tracks.len(), 1);
    assert_eq!(clip.influence_tracks[0].constraint.as_str(), "look");
    assert_eq!(clip.influence_tracks[0].keys[0].value, 0.0);
    assert_sample_point_parity(&before, &after, &[0.0, 0.25, 1.0, 3.0 / 24.0, 2.0]);
}

#[test]
fn bake_spring_bone_with_non_unit_mass_matches_the_live_sample() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply(
            0,
            add_constraint(
                "spring",
                ConstraintKind::SpringBone {
                    node: NodeId::from("head"),
                    stiffness: 24.0,
                    damping: 0.35,
                    mass: 2.0,
                    gravity: Vec2::new(0.0, -4.0),
                    max_offset: 0.3,
                    history: SpringHistory {
                        capacity: 32,
                        samples: Vec::new(),
                    },
                },
            ),
        )
        .unwrap();
    let before = store.document().clone();
    assert_eq!(before.schema_version, SCHEMA_VERSION_V2);

    store.apply(1, bake("wave", 30)).unwrap();
    let after = store.document().clone();
    // Every probe is a baked frame time, so the stored keys reproduce the
    // live spring replay exactly rather than interpolating between frames.
    assert_sample_point_parity(&before, &after, &[0.0, 0.5, 1.0, 1.5, 2.0]);
}

#[test]
fn bake_preserves_attachments_events_draw_order_and_the_other_clip() {
    let mut document = two_clip_document();
    document.clips[0].attachment_tracks = vec![AttachmentTrack {
        slot: avengine_animator_schema::SlotId::from("slot.head"),
        keys: vec![
            AttachmentKey {
                time_s: 0.0,
                attachment: Some(AttachmentId::from("orbit.head")),
            },
            AttachmentKey {
                time_s: 1.0,
                attachment: None,
            },
        ],
    }];
    document.clips[0].draw_order_tracks = vec![DrawOrderTrack {
        slot: avengine_animator_schema::SlotId::from("slot.head"),
        keys: vec![
            DrawOrderKey {
                time_s: 0.0,
                draw_order: 10,
            },
            DrawOrderKey {
                time_s: 1.0,
                draw_order: 1,
            },
        ],
    }];
    document.clips[0].events = vec![
        EventKey {
            time_s: 0.0,
            id: EventId::from("impact"),
            payload: [("power".to_owned(), "1".to_owned())].into(),
        },
        EventKey {
            time_s: 1.5,
            id: EventId::from("impact"),
            payload: [("power".to_owned(), "2".to_owned())].into(),
        },
    ];
    let mut store = DocumentStore::new(document).expect("valid store");
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();
    let before = store.document().clone();
    let second_before = clip_json(&before, "wave2");

    store.apply(1, bake("wave", 30)).unwrap();
    let after = store.document().clone();
    let baked = after
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == "wave")
        .expect("clip exists");
    let source = before
        .clips
        .iter()
        .find(|entry| entry.id.as_str() == "wave")
        .unwrap();

    assert_eq!(baked.attachment_tracks, source.attachment_tracks);
    assert_eq!(baked.draw_order_tracks, source.draw_order_tracks);
    assert_eq!(baked.events, source.events);
    assert_eq!(baked.name, source.name);
    assert_eq!(baked.duration_s, source.duration_s);
    assert_eq!(baked.looping, source.looping);

    // The other clip keeps its transform and influence tracks untouched.
    assert_eq!(clip_json(&after, "wave2"), second_before);
    assert_eq!(after.clips.len(), before.clips.len());
    assert_eq!(after.skeleton, before.skeleton);
    assert_eq!(after.slots, before.slots);
    assert_eq!(after.skins, before.skins);
    assert_eq!(after.constraints, before.constraints);
    assert_eq!(after.layers, before.layers);
    assert_eq!(after.masks, before.masks);

    assert_sample_point_parity(&before, &after, &[0.0, 0.5, 1.0, 1.5, 2.0]);
}

#[test]
fn bake_clears_the_clip_mask_so_every_solved_joint_is_kept() {
    let mut document = orbit_document();
    document.masks = vec![Mask {
        id: MaskId::from("upper"),
        name: "upper body".to_owned(),
        nodes: vec![NodeId::from("head")],
        slots: vec![],
        invert: false,
    }];
    document.clips[0].mask = Some(MaskId::from("upper"));
    let mut store = DocumentStore::new(document).expect("valid store");
    // A v1 document carrying a clip mask is valid; the bake still upgrades it.
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();
    let before = store.document().clone();

    store.apply(1, bake("wave", 30)).unwrap();
    let after = store.document().clone();
    assert_eq!(after.schema_version, SCHEMA_VERSION_V2);
    let baked = &after.clips[0];
    assert_eq!(baked.mask, None);
    // Every node is keyed, including the ones the mask excluded.
    assert_eq!(baked.transform_tracks.len(), after.skeleton.nodes.len());
    // The mask itself stays in the document for other clips and layers.
    assert_eq!(after.masks, before.masks);

    assert_sample_point_parity(
        &before,
        &after,
        &[0.0, 0.25, 23.0 / 30.0, 0.5, 59.0 / 30.0, 2.0],
    );
}

#[test]
fn bake_rejects_bad_input_without_touching_the_document() {
    // No modifier stack at all.
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let original = store.document().clone();
    let error = store.apply(0, bake("wave", 30)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("modifier-stack"));
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &original);

    // Unknown clip.
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();
    let error = store.apply(1, bake("nope", 30)).unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownId);

    // fps outside the integer bounds.
    for fps in [MIN_BAKE_FPS - 1, MAX_BAKE_FPS + 1, 1000] {
        let error = store.apply(1, bake("wave", fps)).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidArgument, "fps {fps}");
        assert_eq!(store.revision(), 1, "fps {fps}");
    }

    // Accepted boundary frame rates still bake.
    store.apply(1, bake("wave", MIN_BAKE_FPS)).unwrap();
    let baked = store.document().clone();
    assert_eq!(baked.clips[0].transform_tracks[0].rotation.len(), 3);
    store.undo(2).unwrap();
    store.apply(3, bake("wave", MAX_BAKE_FPS)).unwrap();
    assert_eq!(
        store.document().clips[0].transform_tracks[0].rotation.len(),
        241
    );
}

#[test]
fn bake_bounds_frames_and_joint_samples_before_allocating() {
    // 200 s at 120 fps needs 24 000 intervals, above the frame budget.
    let mut document = orbit_document();
    document.clips[0].duration_s = 200.0;
    let mut store = DocumentStore::new(document).expect("valid store");
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();
    let before = store.document().clone();
    let error = store.apply(1, bake("wave", 120)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains(&MAX_BAKE_FRAMES.to_string()));
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document(), &before);

    // 84 s at 120 fps fits the frame budget but not the 12-node sample budget.
    let mut document = orbit_document();
    document.clips[0].duration_s = 84.0;
    let mut store = DocumentStore::new(document).expect("valid store");
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();
    let error = store.apply(1, bake("wave", 120)).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains(&MAX_BAKE_NODE_SAMPLES.to_string()));
    assert_eq!(store.revision(), 1);
}

#[test]
fn bake_is_one_undoable_revision_and_round_trips_on_the_wire() {
    let payload: Command =
        serde_json::from_value(json!({"type": "bake_modifiers", "clip": "wave", "fps": 30}))
            .expect("wire example deserializes");
    assert_eq!(payload, bake("wave", 30));
    assert_eq!(
        serde_json::to_value(&payload).unwrap(),
        json!({"type": "bake_modifiers", "clip": "wave", "fps": 30})
    );

    let mut store = DocumentStore::new(two_clip_document()).expect("valid store");
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();
    let v1 = store.document().clone();
    let v1_json = v1.to_json().unwrap();

    let request = json!({
        "base_revision": 1,
        "command": {"type": "bake_modifiers", "clip": "wave", "fps": 30},
    });
    let response: Value = serde_json::from_str(&store.apply_json(&request.to_string())).unwrap();
    assert_eq!(response, json!({"ok": true, "revision": 2}));
    let baked = store.document().clone();
    let baked_json = baked.to_json().unwrap();
    assert_eq!(baked.schema_version, SCHEMA_VERSION_V2);
    assert_eq!(
        clip_json(&baked, "wave2"),
        clip_json(&v1, "wave2"),
        "the second clip is untouched"
    );

    assert_eq!(store.undo(2).unwrap(), 3);
    assert_eq!(store.document().to_json().unwrap(), v1_json);
    assert_eq!(store.document().schema_version, SCHEMA_VERSION);
    assert_eq!(store.redo(3).unwrap(), 4);
    assert_eq!(store.document().to_json().unwrap(), baked_json);

    // A missing fps is a parse error, not a silent default.
    let missing = json!({
        "base_revision": 4,
        "command": {"type": "bake_modifiers", "clip": "wave"},
    });
    let response: Value = serde_json::from_str(&store.apply_json(&missing.to_string())).unwrap();
    assert_eq!(response["ok"], json!(false));
    assert_eq!(response["revision"], json!(4));
    assert_eq!(response["error"]["code"], json!("parse_error"));
    assert_eq!(store.revision(), 4);
}

#[test]
fn bake_modifiers_preserves_keyed_shear_through_undo_and_reopen() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, add_constraint("leg", leg_ik())).unwrap();
    store
        .apply(1, set_shear("chest", 0.0, Vec2::ZERO))
        .expect("identity shear key accepted");
    let authored = Vec2::new(0.22, -0.17);
    store
        .apply(2, set_shear("chest", 2.0, authored))
        .expect("authored shear key accepted");
    let before = store.document().clone();
    assert!(
        before.clips[0]
            .transform_tracks
            .iter()
            .find(|track| track.node == NodeId::from("chest"))
            .expect("chest track")
            .shear
            .len()
            == 2
    );

    let times = [0.0, 0.5, 1.0, 1.5, 2.0];
    let expected: Vec<Vec2> = times
        .iter()
        .map(|time_s| {
            sample(
                &before,
                &SampleRequest::clip("wave", "orbit", *time_s),
            )
            .expect("pre-bake sample")
            .nodes
            .iter()
            .find(|entry| entry.id == NodeId::from("chest"))
            .expect("chest sampled")
            .local
            .shear
        })
        .collect();
    assert!(expected.iter().any(|shear| *shear != Vec2::ZERO));

    store.apply(3, bake("wave", 20)).expect("bake applies");
    let baked = store.document().clone();
    let chest = baked.clips[0]
        .transform_tracks
        .iter()
        .find(|track| track.node == NodeId::from("chest"))
        .expect("baked chest track");
    assert!(
        !chest.shear.is_empty(),
        "baked track keys the authored shear"
    );
    let actual: Vec<Vec2> = times
        .iter()
        .map(|time_s| {
            sample(
                &baked,
                &SampleRequest::clip("wave", "orbit", *time_s),
            )
            .expect("post-bake sample")
            .nodes
            .iter()
            .find(|entry| entry.id == NodeId::from("chest"))
            .expect("chest sampled")
            .local
            .shear
        })
        .collect();
    for (time_s, (want, got)) in times.iter().zip(expected.iter().zip(&actual)) {
        assert_vec_close(*want, *got, *time_s, "chest", "shear");
    }

    let revision = store.undo(4).expect("bake undoes");
    assert_eq!(store.document(), &before);
    store.redo(revision).expect("bake redoes");

    let reopened = AnimDocument::from_json(&baked.to_json().expect("baked serializes"))
        .expect("baked document reopens");
    let reopened_chest = reopened.clips[0]
        .transform_tracks
        .iter()
        .find(|track| track.node == NodeId::from("chest"))
        .expect("reopened chest track");
    assert_eq!(reopened_chest.shear.len(), chest.shear.len());
    for (time_s, want) in times.iter().zip(&actual) {
        let got = sample(
            &reopened,
            &SampleRequest::clip("wave", "orbit", *time_s),
        )
        .expect("reopened sample")
        .nodes
        .iter()
        .find(|entry| entry.id == NodeId::from("chest"))
        .expect("chest sampled")
        .local
        .shear;
        assert_vec_close(*want, got, *time_s, "chest", "shear");
    }

    let legacy = orbit_document();
    assert_eq!(legacy.skeleton.nodes[0].local.shear, Vec2::ZERO);
    assert!(
        !clip_json(&legacy, "wave")["transform_tracks"][0]
            .as_object()
            .expect("track object")
            .contains_key("shear"),
        "an untouched identity clip still omits shear"
    );
}
