//! Focused tests for `Command::BakeMotionVariant`: one deterministic motion
//! variant interval becomes ordinary editable keys in one revision, keys
//! outside the interval are preserved, undo/redo restore the exact documents and
//! rejected requests write nothing.

use avengine_animator_document::{
    Command, CommandMetricDetail, DocumentStore, ErrorCode, KeyValue, TransformChannel,
};
use avengine_animator_runtime::{
    CubicEasing, MotionVariantsRequest, NoiseChannel, PeriodicChannel, PeriodicMotionRequest,
    SampleRequest, SupportPoint, generate_periodic_motion_clip, sample,
};
use avengine_animator_schema::{
    AnimDocument, ClipId, Interpolation, LockedKey, Node, NodeId, Skeleton, Skin, Transform2d,
    Units, Vec2,
};

fn transform(tx: f64, ty: f64, rotation_rad: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    }
}

fn node(id: &str, parent: Option<&str>, local: Transform2d) -> Node {
    Node {
        id: NodeId::from(id),
        name: id.to_owned(),
        parent: parent.map(NodeId::from),
        rest: local,
        local,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    }
}

fn document_with_periodic_clip() -> AnimDocument {
    let mut doc = AnimDocument {
        schema_version: 1,
        name: "bake_motion_variant_rig".into(),
        textures: Default::default(),
        annotations: Vec::new(),
        symmetric_pairs: Vec::new(),
        contact_points: Vec::new(),
        segment_masses: Vec::new(),
        units: Units::default(),
        skeleton: Skeleton {
            nodes: vec![
                node("root", None, transform(0.0, 0.0, 0.0)),
                node("bob", Some("root"), transform(1.0, 2.0, 0.3)),
            ],
        },
        slots: Vec::new(),
        skins: vec![Skin {
            id: "default".into(),
            name: "Default".into(),
            slots: Vec::new(),
        }],
        default_skin: "default".into(),
        constraints: Vec::new(),
        layers: Vec::new(),
        masks: Vec::new(),
        slot_range_masks: Vec::new(),
        clips: Vec::new(),
        poses: Vec::new(),
        clip_notes: Vec::new(),
        locked_bones: Vec::new(),
        locked_tracks: Vec::new(),
        locked_keys: Vec::new(),
        locked_time_ranges: Vec::new(),
        locked_color_keys: Vec::new(),
        locked_attachments: Vec::new(),
        locked_assets: Vec::new(),
    };
    doc.validate().expect("fixture validates");
    let clip = generate_periodic_motion_clip(
        &doc,
        &PeriodicMotionRequest {
            clip: "periodic".into(),
            name: "Periodic".into(),
            duration_s: 2.0,
            period_s: 1.0,
            channels: vec![PeriodicChannel {
                node: "bob".into(),
                translation_units: Vec2::new(0.5, 0.0),
                rotation_rad: 0.2,
                phase_cycles: 0.0,
            }],
            easing: CubicEasing::SMOOTH,
        },
    )
    .expect("periodic clip generates");
    doc.clips.push(clip);
    doc
}

fn request() -> MotionVariantsRequest {
    MotionVariantsRequest {
        clip: ClipId::from("periodic"),
        pose: None,
        skin: "default".into(),
        seed: 7,
        count: 2,
        key_interval_s: 0.5,
        channels: vec![NoiseChannel {
            node: "bob".into(),
            translation_units: Vec2::new(0.1, 0.0),
            rotation_rad: 0.05,
        }],
        support: SupportPoint {
            node: "bob".into(),
            local: Vec2::ZERO,
            target: None,
        },
        sample_count: 21,
    }
}

fn command(start_s: f64, end_s: f64, fps: u32) -> Command {
    Command::BakeMotionVariant {
        request: request(),
        variant: 0,
        start_s,
        end_s,
        fps,
    }
}

#[test]
fn bake_motion_variant_is_one_undoable_revision_and_preserves_outside_keys() {
    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    let before = store.document().clone();
    let source = before.clips[0].clone();

    let (revision, metrics) = store
        .apply_with_metrics(0, command(0.5, 1.5, 20))
        .expect("command applies");
    assert_eq!(revision, 1);
    assert_eq!(metrics.len(), 1);
    let CommandMetricDetail::BakeMotionVariant {
        variant,
        frames,
        keys_before,
        keys_after,
    } = &metrics[0]
    else {
        panic!("expected motion-variant bake metric, got {:?}", metrics[0]);
    };
    assert_eq!(*variant, 0);
    assert_eq!(*frames, 21);
    assert!(*keys_after > *keys_before);

    let after = store.document().clone();
    assert_eq!(after.schema_version, 1, "the bake is version-neutral");
    assert_eq!(after.skeleton, before.skeleton);
    assert_eq!(after.clips[0].duration_s, source.duration_s);
    for track in &source.transform_tracks {
        let next = after.clips[0]
            .transform_tracks
            .iter()
            .find(|entry| entry.node == track.node)
            .expect("track survives");
        for key in &track.translation {
            if key.time_s < 0.5 || key.time_s > 1.5 {
                assert!(
                    next.translation
                        .iter()
                        .any(|kept| kept.time_s == key.time_s && kept.value == key.value),
                    "outside translation key at {} is preserved",
                    key.time_s
                );
            }
        }
    }

    store.undo(1).expect("bake undoes");
    assert_eq!(store.document(), &before);
    store.redo(2).expect("bake redoes");
    assert_eq!(store.document(), &after);
}

#[test]
fn bake_motion_variant_rejects_bad_input_atomically() {
    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    let before = store.document().clone();

    let error = store
        .apply(0, command(1.5, 0.5, 20))
        .expect_err("inverted interval is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &before);

    let error = store
        .apply(0, command(0.0, 1.0, 0))
        .expect_err("zero fps is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.document(), &before);

    let Command::BakeMotionVariant {
        request,
        variant,
        start_s,
        end_s,
        fps,
    } = command(0.0, 1.0, 20)
    else {
        unreachable!();
    };
    let error = store
        .apply(
            0,
            Command::BakeMotionVariant {
                request,
                variant: 5,
                start_s,
                end_s,
                fps,
            },
        )
        .expect_err("unknown variant is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &before);
}

#[test]
fn bake_motion_variant_round_trips_through_json() {
    let command = command(0.25, 1.75, 24);
    let json = serde_json::to_value(&command).expect("command serializes");
    assert_eq!(json["type"], "bake_motion_variant");
    assert_eq!(json["variant"], 0);
    assert_eq!(json["fps"], 24);
    let parsed: Command = serde_json::from_value(json).expect("command deserializes");
    assert_eq!(parsed, command);

    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    store.apply(0, parsed).expect("parsed command applies");
    assert_eq!(store.revision(), 1);
}

#[test]
fn bake_motion_variant_refuses_a_locked_channel_node_atomically() {
    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    store
        .apply(
            0,
            Command::SetLockedBones {
                nodes: vec![NodeId::from("bob")],
            },
        )
        .expect("lock accepted");
    let before = store.snapshot();

    let error = store
        .apply(1, command(0.5, 1.5, 20))
        .expect_err("a locked channel node refuses the variant bake");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("bob"), "{}", error.message);
    assert_eq!(store.revision(), 1);
    assert_eq!(store.document(), &before.document);

    // The rejected bake never entered history: one undo removes only the lock.
    let revision = store.undo(1).expect("undo of the accepted lock");
    assert_eq!(revision, 2);
    assert!(store.document().locked_bones.is_empty());
    assert_eq!(store.document().clips, before.document.clips);
}

#[test]
fn unlocked_variant_bake_writes_interval_keys_in_one_batch() {
    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    store
        .apply(
            0,
            Command::SetLockedBones {
                nodes: vec![NodeId::from("bob")],
            },
        )
        .expect("lock accepted");
    let before = store.snapshot();

    let revision = store
        .apply(
            1,
            Command::Batch {
                commands: vec![
                    Command::SetLockedBones {
                        nodes: Vec::new(),
                    },
                    command(0.5, 1.5, 20),
                    Command::SetLockedBones {
                        nodes: vec![NodeId::from("bob")],
                    },
                ],
            },
        )
        .expect("a batch unlocks before it bakes");
    assert_eq!(revision, 2);
    assert_eq!(store.document().locked_bones, vec![NodeId::from("bob")]);
    assert_ne!(store.document().clips, before.document.clips);
}

#[test]
fn bake_motion_variant_keys_interval_shear_and_preserves_locks() {
    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    store
        .apply(
            0,
            Command::SetKeyframe {
                clip: ClipId::from("periodic"),
                node: NodeId::from("bob"),
                channel: TransformChannel::Shear,
                time_s: 0.0,
                value: KeyValue::Vec2(Vec2::ZERO),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("identity shear key accepted");
    store
        .apply(
            1,
            Command::SetKeyframe {
                clip: ClipId::from("periodic"),
                node: NodeId::from("bob"),
                channel: TransformChannel::Shear,
                time_s: 2.0,
                value: KeyValue::Vec2(Vec2::new(0.3, -0.2)),
                interpolation: Interpolation::Linear,
            },
        )
        .expect("authored shear key accepted");
    let locked = LockedKey {
        clip: ClipId::from("periodic"),
        node: NodeId::from("bob"),
        channel: TransformChannel::Shear,
        time_s: 0.0,
    };
    store
        .apply(
            2,
            Command::SetLockedKeys {
                keys: vec![locked.clone()],
            },
        )
        .expect("shear key lock accepted");
    let before = store.document().clone();
    let times = [0.0, 0.5, 1.0, 1.5, 2.0];
    let expected: Vec<Vec2> = times
        .iter()
        .map(|time_s| {
            sample(
                &before,
                &SampleRequest::clip("periodic", "default", *time_s),
            )
            .expect("pre-bake sample")
            .nodes
            .iter()
            .find(|entry| entry.id == NodeId::from("bob"))
            .expect("bob sampled")
            .local
            .shear
        })
        .collect();

    store.apply(3, command(0.5, 1.5, 20)).expect("bake applies");
    let baked = store.document().clone();
    assert_eq!(baked.locked_keys, vec![locked]);
    let bob = baked.clips[0]
        .transform_tracks
        .iter()
        .find(|track| track.node == NodeId::from("bob"))
        .expect("baked bob track");
    assert_eq!(
        bob.shear.len(),
        23,
        "every bake frame keys the shear and outside keys stay"
    );
    assert!(bob.shear.iter().any(|key| key.time_s == 0.0));
    assert!(bob.shear.iter().any(|key| key.time_s == 2.0));
    assert!(
        bob.shear
            .iter()
            .any(|key| key.time_s == 1.0 && key.value != Vec2::ZERO)
    );
    for (time_s, want) in times.iter().zip(&expected) {
        let got = sample(
            &baked,
            &SampleRequest::clip("periodic", "default", *time_s),
        )
        .expect("post-bake sample")
        .nodes
        .iter()
        .find(|entry| entry.id == NodeId::from("bob"))
        .expect("bob sampled")
        .local
        .shear;
        assert!(
            (want.x - got.x).abs() < 1e-9 && (want.y - got.y).abs() < 1e-9,
            "bob shear at {time_s}: expected {want:?}, got {got:?}"
        );
    }

    let revision = store.undo(4).expect("bake undoes");
    assert_eq!(store.document(), &before);
    store.redo(revision).expect("bake redoes");
    let reopened = AnimDocument::from_json(&baked.to_json().expect("baked serializes"))
        .expect("baked document reopens");
    let reopened_bob = reopened.clips[0]
        .transform_tracks
        .iter()
        .find(|track| track.node == NodeId::from("bob"))
        .expect("reopened bob track");
    assert_eq!(reopened_bob.shear.len(), bob.shear.len());
    for (time_s, want) in times.iter().zip(&expected) {
        let got = sample(
            &reopened,
            &SampleRequest::clip("periodic", "default", *time_s),
        )
        .expect("reopened sample")
        .nodes
        .iter()
        .find(|entry| entry.id == NodeId::from("bob"))
        .expect("bob sampled")
        .local
        .shear;
        assert!(
            (want.x - got.x).abs() < 1e-9 && (want.y - got.y).abs() < 1e-9,
            "reopened bob shear at {time_s}: expected {want:?}, got {got:?}"
        );
    }
    assert_eq!(reopened.locked_keys, baked.locked_keys);
}
