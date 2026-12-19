//! Focused regressions for the atomic joint, limb and bound-part commands:
//! `add_node`, `set_node_pose`, the unbound `set_node_parent`, `mirror_nodes`,
//! `set_attachment_pivot` and `set_slot_default_attachment`.
//!
//! Every case checks three things at once: the visible rest pose the new
//! command must preserve, that only the named bytes changed, and that a refusal
//! or a lock leaves the document, revision and history untouched.

use avengine_animator_document::{Command, DocumentStore, ErrorCode, MirrorAxis, MirrorRest};
use avengine_animator_runtime::{Affine2, rest_skeleton, sample_skeleton};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, ClipId, Interpolation, Mask, MaskId, NodeId, Pivot, ScalarKey,
    SlotId, Transform2d, Vec2,
};

const RON: &str = r#"(
    schema_version: 1,
    name: "skeleton_commands",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [
        (
            id: "root",
            name: "Root",
            parent: None,
            rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            length: Some(4.0),
        ),
        (
            id: "arm.L",
            name: "Left arm",
            parent: Some("root"),
            rest: (translation: (x: 10.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 10.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            length: Some(8.0),
        ),
        (
            id: "hand.L",
            name: "Left hand",
            parent: Some("arm.L"),
            rest: (translation: (x: 5.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 5.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            length: Some(3.0),
        ),
        (
            id: "thigh.R",
            name: "Right thigh",
            parent: Some("root"),
            rest: (translation: (x: 8.0, y: 2.0), rotation_rad: 0.3, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 8.0, y: 2.0), rotation_rad: 0.3, scale: (x: 1.0, y: 1.0)),
            inherit_rotation: false,
            inherit_scale: false,
            length: Some(6.0),
        ),
        (
            id: "shin.R",
            name: "Right shin",
            parent: Some("thigh.R"),
            rest: (translation: (x: 6.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 6.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            inherit_rotation: false,
            length: Some(5.0),
        ),
    ]),
    slots: [(
        id: "body",
        name: "Body",
        bone: "arm.L",
        layer: "base",
        default_attachment: Some("a.part"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [
                (
                    id: "a.part",
                    name: "Part A",
                    pivot: (offset: (x: 1.0, y: 2.0), rotation_rad: 0.25),
                    kind: (kind: "image", asset: "hero.sheet", region: Some([0, 0, 8, 8]), size: (x: 8.0, y: 8.0)),
                ),
                (id: "b.part", name: "Part B", pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0), kind: (kind: "rect", size: (x: 2.0, y: 2.0))),
            ],
        )],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {"hero.sheet": "textures/hero.sheet.png"},
    clips: [(
        id: "hold",
        name: "Hold",
        duration_s: 1.0,
        looping: true,
        mask: None,
        transform_tracks: [(
            node: "hand.L",
            translation: [(time_s: 0.5, value: (x: 7.0, y: 1.0))],
            rotation: [],
            scale: [],
            shear: [],
        )],
    )],
)"#;

fn store() -> DocumentStore {
    DocumentStore::new(AnimDocument::from_ron(RON).expect("fixture parses")).expect("valid")
}

/// The shared fixture with one clip mask that allows exactly `allowed` nodes.
fn masked_document(allowed: &[&str]) -> AnimDocument {
    let mut document = AnimDocument::from_ron(RON).expect("fixture parses");
    document.masks.push(Mask {
        id: MaskId::from("clip.nodes"),
        name: String::new(),
        nodes: allowed.iter().map(|id| node(id)).collect(),
        slots: Vec::new(),
        invert: false,
    });
    document.clips[0].mask = Some(MaskId::from("clip.nodes"));
    document
}

/// A masked clip whose only track rotates `arm.L`, so the clip moves the child.
fn arm_rotating_clip_document() -> AnimDocument {
    let mut document = masked_document(&["arm.L"]);
    let track = &mut document.clips[0].transform_tracks[0];
    track.node = node("arm.L");
    track.translation.clear();
    track.rotation = vec![ScalarKey {
        time_s: 0.5,
        value: 0.4,
        interpolation: Interpolation::Linear,
    }];
    document
}

fn node(id: &str) -> NodeId {
    NodeId::from(id)
}

fn slot(id: &str) -> SlotId {
    SlotId::from(id)
}

fn attachment_id(id: &str) -> AttachmentId {
    AttachmentId::from(id)
}

fn translation(x: f64, y: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(x, y),
        ..Transform2d::IDENTITY
    }
}

fn base_world(document: &AnimDocument, id: &str) -> Affine2 {
    sample_skeleton(document, None, 0.0)
        .expect("base pose samples")
        .into_iter()
        .find(|sample| sample.id == node(id))
        .expect("node samples")
        .world
}

fn clip_world(document: &AnimDocument, id: &str, time_s: f64) -> Affine2 {
    sample_skeleton(document, Some(&"hold".into()), time_s)
        .expect("clip samples")
        .into_iter()
        .find(|sample| sample.id == node(id))
        .expect("node samples")
        .world
}

fn assert_close(actual: Affine2, expected: Affine2) {
    let tolerance = 1e-12;
    for (a, b) in [
        (actual.m11, expected.m11),
        (actual.m12, expected.m12),
        (actual.m21, expected.m21),
        (actual.m22, expected.m22),
        (actual.tx, expected.tx),
        (actual.ty, expected.ty),
    ] {
        assert!((a - b).abs() <= tolerance, "{actual:?} != {expected:?}");
    }
}

#[test]
fn add_node_places_one_joint_at_the_parents_tip_and_undoes_once() {
    let mut store = store();
    let before = store.snapshot();
    let parent_world = base_world(&before.document, "hand.L");
    store
        .apply(
            0,
            Command::AddNode {
                id: node("finger.L"),
                name: "Finger".to_owned(),
                parent: Some(node("hand.L")),
                local: translation(2.0, 0.0),
                rest: None,
                length: Some(1.5),
                inherit_rotation: true,
                inherit_scale: true,
            },
        )
        .expect("placement commits");
    assert_eq!(store.revision(), 1);
    let placed = store
        .document()
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("finger.L"))
        .expect("placed node exists");
    assert_eq!(placed.rest, placed.local, "rest defaults to local");
    assert_eq!(placed.local, translation(2.0, 0.0));
    assert_eq!(placed.length, Some(1.5));
    assert_close(
        base_world(store.document(), "finger.L"),
        parent_world.mul(Affine2::from_transform(placed.local)),
    );
    // No other node, clip or attachment byte moved.
    assert_eq!(store.document().clips, before.document.clips);
    assert_eq!(store.document().slots, before.document.slots);
    store.undo(1).expect("one undo removes the joint");
    assert_eq!(store.document(), &before.document);
}

#[test]
fn add_node_refuses_a_taken_id_an_unknown_or_locked_parent_atomically() {
    let mut store = store();
    let current = store.snapshot();
    let refused = [
        (
            Command::AddNode {
                id: node("hand.L"),
                name: String::new(),
                parent: Some(node("root")),
                local: Transform2d::IDENTITY,
                rest: None,
                length: None,
                inherit_rotation: true,
                inherit_scale: true,
            },
            ErrorCode::InvalidArgument,
        ),
        (
            Command::AddNode {
                id: node("finger.L"),
                name: String::new(),
                parent: Some(node("missing")),
                local: Transform2d::IDENTITY,
                rest: None,
                length: None,
                inherit_rotation: true,
                inherit_scale: true,
            },
            ErrorCode::UnknownId,
        ),
        (
            Command::AddNode {
                id: node("finger.L"),
                name: String::new(),
                parent: Some(node("hand.L")),
                local: Transform2d::IDENTITY,
                rest: None,
                length: Some(0.0),
                inherit_rotation: true,
                inherit_scale: true,
            },
            ErrorCode::InvalidArgument,
        ),
    ];
    for (command, code) in refused {
        let error = store.apply(0, command).expect_err("placement refused");
        assert_eq!(error.code, code, "{}", error.message);
        assert_eq!(store.revision(), 0);
        assert_eq!(store.snapshot(), current);
    }
    store
        .apply(
            0,
            Command::SetLockedBones {
                nodes: vec![node("hand.L")],
            },
        )
        .expect("lock commits");
    let locked = store.snapshot();
    let error = store
        .apply(
            1,
            Command::AddNode {
                id: node("finger.L"),
                name: String::new(),
                parent: Some(node("hand.L")),
                local: Transform2d::IDENTITY,
                rest: None,
                length: None,
                inherit_rotation: true,
                inherit_scale: true,
            },
        )
        .expect_err("a locked parent refuses a new child");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("locked"));
    assert_eq!(store.snapshot(), locked);
    assert_eq!(store.revision(), 1);
}

#[test]
fn set_node_pose_rewrites_one_joint_and_leaves_every_other_byte() {
    let mut store = store();
    let before = store.snapshot();
    let other_world = base_world(&before.document, "hand.L");
    store
        .apply(
            0,
            Command::SetNodePose {
                node: node("arm.L"),
                local: Some(translation(12.0, 1.0)),
                rest: None,
                length: None,
                keep_world: false,
            },
        )
        .expect("pose edit commits");
    assert_eq!(store.revision(), 1);
    let arm = store
        .document()
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("arm.L"))
        .expect("arm exists");
    assert_eq!(arm.local, translation(12.0, 1.0));
    assert_eq!(arm.rest, translation(10.0, 0.0), "unbound edit keeps rest");
    assert_eq!(arm.length, Some(8.0));
    // The child moved because keep_world was not requested.
    assert_ne!(base_world(store.document(), "hand.L"), other_world);
    assert_eq!(store.document().clips, before.document.clips);
    store.undo(1).expect("one undo reverts the pose");
    assert_eq!(store.document(), &before.document);
}

#[test]
fn set_node_pose_keep_world_preserves_the_child_at_every_reference_frame() {
    let mut store = store();
    let before = store.snapshot();
    let child_base = base_world(&before.document, "hand.L");
    let child_rest = rest_skeleton(&before.document)
        .into_iter()
        .find(|sample| sample.id == node("hand.L"))
        .expect("child rest samples")
        .world;
    let child_clip = clip_world(&before.document, "hand.L", 0.5);
    store
        .apply(
            0,
            Command::SetNodePose {
                node: node("arm.L"),
                local: Some(translation(12.0, 0.0)),
                rest: Some(translation(11.0, 0.0)),
                length: Some(Some(9.0)),
                keep_world: true,
            },
        )
        .expect("keep-world pose edit commits");
    let after = store.document();
    assert_eq!(
        after
            .skeleton
            .nodes
            .iter()
            .find(|entry| entry.id == node("arm.L"))
            .expect("arm exists")
            .local,
        translation(12.0, 0.0)
    );
    assert_close(base_world(after, "hand.L"), child_base);
    assert_close(
        rest_skeleton(after)
            .into_iter()
            .find(|sample| sample.id == node("hand.L"))
            .expect("child rest samples")
            .world,
        child_rest,
    );
    assert_close(clip_world(after, "hand.L", 0.5), child_clip);
    // The compensation lands in the clip as keys at the reference time.
    let track = after.clips[0]
        .transform_tracks
        .iter()
        .find(|track| track.node == node("hand.L"))
        .expect("child track exists");
    assert!(track.translation.iter().any(|key| key.time_s == 0.5));
    store
        .undo(1)
        .expect("one undo reverts the pose and its keys");
    assert_eq!(store.document(), &before.document);
}

#[test]
fn set_node_pose_clears_an_explicit_length_and_leaves_an_omitted_one() {
    let mut store = store();
    let before = store.snapshot();
    store
        .apply(
            0,
            Command::SetNodePose {
                node: node("arm.L"),
                local: None,
                rest: None,
                length: Some(None),
                keep_world: false,
            },
        )
        .expect("explicit null clears the length");
    let arm = store
        .document()
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("arm.L"))
        .expect("arm exists");
    assert_eq!(arm.length, None, "an explicit null clears the authored length");
    assert_eq!(arm.local, translation(10.0, 0.0), "the local stays as it was");
    assert_eq!(store.document().clips, before.document.clips);
    store.undo(1).expect("one undo restores the length");
    assert_eq!(store.document(), &before.document);

    store
        .apply(
            store.revision(),
            Command::SetNodePose {
                node: node("arm.L"),
                local: None,
                rest: None,
                length: None,
                keep_world: false,
            },
        )
        .expect("an omitted length still commits as a no-op");
    let arm = store
        .document()
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("arm.L"))
        .expect("arm exists");
    assert_eq!(arm.length, Some(8.0), "an omitted length leaves the authored value");
    store
        .undo(store.revision())
        .expect("one undo reverts the no-op revision");
    let current = store.snapshot();
    assert_eq!(store.document(), &before.document);

    let refused = store
        .apply(
            current.revision,
            Command::SetNodePose {
                node: node("arm.L"),
                local: None,
                rest: None,
                length: Some(Some(0.0)),
                keep_world: false,
            },
        )
        .expect_err("a non-positive length is still refused");
    assert_eq!(refused.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), current.revision);
    assert_eq!(store.snapshot(), current);
}

#[test]
fn set_node_pose_keep_world_compensates_a_clip_that_masks_out_the_edited_joint() {
    let document = masked_document(&["hand.L"]);
    let before = document.clone();
    let child_base = base_world(&document, "hand.L");
    let child_clip = clip_world(&document, "hand.L", 0.5);
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(
            0,
            Command::SetNodePose {
                node: node("arm.L"),
                local: Some(translation(12.0, 0.0)),
                rest: None,
                length: None,
                keep_world: true,
            },
        )
        .expect("a masked-out parent still compensates its allowed child");
    let after = store.document();
    assert_close(base_world(after, "hand.L"), child_base);
    assert_close(clip_world(after, "hand.L", 0.5), child_clip);
    assert_eq!(after.masks, before.masks, "the mask bytes stay identical");
    assert!(
        after.clips[0]
            .transform_tracks
            .iter()
            .all(|track| track.node != node("arm.L")),
        "the excluded joint gains no track"
    );
    let track = after.clips[0]
        .transform_tracks
        .iter()
        .find(|track| track.node == node("hand.L"))
        .expect("the allowed child track exists");
    assert!(track.translation.iter().any(|key| key.time_s == 0.5));
    store.undo(1).expect("one undo reverts the pose and its keys");
    assert_eq!(store.document(), &before);
}

#[test]
fn set_node_pose_keep_world_refuses_a_compensation_key_on_a_masked_out_child() {
    let document = arm_rotating_clip_document();
    let before = document.clone();
    let mut store = DocumentStore::new(document).expect("valid store");
    let error = store
        .apply(
            0,
            Command::SetNodePose {
                node: node("arm.L"),
                local: Some(translation(12.0, 0.0)),
                rest: None,
                length: None,
                keep_world: true,
            },
        )
        .expect_err("a masked-out child cannot take a compensation key");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("mask"), "{}", error.message);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &before);
}

#[test]
fn set_node_parent_keep_world_refuses_a_key_its_clip_mask_excludes() {
    let document = arm_rotating_clip_document();
    let before = document.clone();
    let mut store = DocumentStore::new(document).expect("valid store");
    let error = store
        .apply(
            0,
            Command::SetNodeParent {
                node: node("hand.L"),
                parent: Some(node("root")),
                keep_world: true,
            },
        )
        .expect_err("a masked-out moved node cannot take a compensation key");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("mask"), "{}", error.message);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &before);
}

#[test]
fn an_unbound_parent_change_keeps_the_authored_pose() {
    let mut store = store();
    let before = store.snapshot();
    store
        .apply(
            0,
            Command::SetNodeParent {
                node: node("hand.L"),
                parent: Some(node("root")),
                keep_world: false,
            },
        )
        .expect("unbound reparent commits");
    let after = store.document();
    let hand = after
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("hand.L"))
        .expect("hand exists");
    assert_eq!(hand.parent, Some(node("root")));
    assert_eq!(hand.local, translation(5.0, 0.0));
    assert_eq!(hand.rest, translation(5.0, 0.0));
    assert_eq!(after.clips, before.document.clips);
    store.undo(1).expect("one undo restores the parent");
    assert_eq!(store.document(), &before.document);
}

#[test]
fn mirror_nodes_reflects_only_joints_that_drop_inheritance() {
    let mut store = store();
    let before = store.snapshot();
    store
        .apply(
            0,
            Command::MirrorNodes {
                axis: MirrorAxis::X,
                nodes: Vec::new(),
                rest: MirrorRest::Keep,
            },
        )
        .expect("mirror commits");
    let after = store.document();
    let thigh = after
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("thigh.R"))
        .expect("thigh exists");
    assert_eq!(thigh.local.translation, Vec2::new(-8.0, 2.0));
    assert_eq!(thigh.local.rotation_rad, -0.3);
    assert_eq!(thigh.local.scale, Vec2::new(-1.0, 1.0));
    // Full reflection with both flags dropped: x from the axis, y is its twin.
    let shin = after
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("shin.R"))
        .expect("shin exists");
    assert_eq!(shin.local.translation, Vec2::new(-6.0, 0.0));
    // Rest is byte-identical under the default keep policy.
    for node in &after.skeleton.nodes {
        let original = before
            .document
            .skeleton
            .nodes
            .iter()
            .find(|entry| entry.id == node.id)
            .expect("node existed before");
        assert_eq!(node.rest, original.rest);
    }
    // A node that inherits both flags is never mirrored.
    let arm = after
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("arm.L"))
        .expect("arm exists");
    assert_eq!(arm.local, translation(10.0, 0.0));
    store.undo(1).expect("one undo reverts the mirror");
    assert_eq!(store.document(), &before.document);
}

#[test]
fn mirror_nodes_honors_the_rest_policy_and_locked_bones() {
    let mut store = store();
    store
        .apply(
            0,
            Command::MirrorNodes {
                axis: MirrorAxis::Y,
                nodes: vec![node("thigh.R")],
                rest: MirrorRest::Local,
            },
        )
        .expect("mirror commits");
    let thigh = store
        .document()
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("thigh.R"))
        .expect("thigh exists");
    assert_eq!(thigh.local.translation, Vec2::new(8.0, -2.0));
    assert_eq!(thigh.local.rotation_rad, -0.3);
    assert_eq!(thigh.rest, thigh.local, "rest binds the mirrored pose");
    // An unselected joint is untouched.
    let shin = store
        .document()
        .skeleton
        .nodes
        .iter()
        .find(|entry| entry.id == node("shin.R"))
        .expect("shin exists");
    assert_eq!(shin.local, translation(6.0, 0.0));

    let before_lock = store.snapshot();
    store
        .apply(
            1,
            Command::SetLockedBones {
                nodes: vec![node("thigh.R")],
            },
        )
        .expect("lock commits");
    let locked = store.snapshot();
    let error = store
        .apply(
            2,
            Command::MirrorNodes {
                axis: MirrorAxis::X,
                nodes: Vec::new(),
                rest: MirrorRest::Keep,
            },
        )
        .expect_err("a locked bone refuses the mirror");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("locked"));
    assert_eq!(store.snapshot(), locked);
    store.undo(2).expect("undo the lock");
    assert_eq!(store.document(), &before_lock.document);
}

#[test]
fn mirror_nodes_reflects_a_posed_root_on_both_axes() {
    let posed = Transform2d {
        translation: Vec2::new(10.0, -4.0),
        rotation_rad: 0.6,
        scale: Vec2::new(1.7, 1.2),
        shear: Vec2::ZERO,
    };
    for axis in [MirrorAxis::X, MirrorAxis::Y] {
        let mut document = AnimDocument::from_ron(RON).expect("fixture parses");
        let root = document
            .skeleton
            .nodes
            .iter_mut()
            .find(|entry| entry.id == node("root"))
            .expect("root exists");
        root.local = posed;
        root.rest = posed;
        let original = document.clone();
        let child_before = base_world(&document, "arm.L");
        let mut store = DocumentStore::new(document).expect("valid store");
        store
            .apply(
                0,
                Command::MirrorNodes {
                    axis,
                    nodes: Vec::new(),
                    rest: MirrorRest::Keep,
                },
            )
            .expect("whole-rig mirror commits");
        let after = store.document();
        let root_after = after
            .skeleton
            .nodes
            .iter()
            .find(|entry| entry.id == node("root"))
            .expect("root exists");
        let expected_root = if axis == MirrorAxis::X {
            Transform2d {
                translation: Vec2::new(-10.0, -4.0),
                rotation_rad: -0.6,
                scale: Vec2::new(-1.7, 1.2),
                shear: Vec2::ZERO,
            }
        } else {
            Transform2d {
                translation: Vec2::new(10.0, 4.0),
                rotation_rad: -0.6,
                scale: Vec2::new(1.7, -1.2),
                shear: Vec2::ZERO,
            }
        };
        assert_eq!(root_after.local, expected_root, "the posed root reflects");
        assert_eq!(root_after.rest, posed, "rest stays byte-identical by default");
        // A child that inherits both flags follows the reflected root and is
        // never reflected a second time.
        let arm_after = after
            .skeleton
            .nodes
            .iter()
            .find(|entry| entry.id == node("arm.L"))
            .expect("arm exists");
        assert_eq!(arm_after.local, translation(10.0, 0.0));
        let child_after = base_world(after, "arm.L");
        let expected_world = if axis == MirrorAxis::X {
            Affine2 {
                m11: -child_before.m11,
                m12: -child_before.m12,
                m21: child_before.m21,
                m22: child_before.m22,
                tx: -child_before.tx,
                ty: child_before.ty,
            }
        } else {
            Affine2 {
                m11: child_before.m11,
                m12: child_before.m12,
                m21: -child_before.m21,
                m22: -child_before.m22,
                tx: child_before.tx,
                ty: -child_before.ty,
            }
        };
        assert_close(child_after, expected_world);
        store.undo(1).expect("one undo reverts the whole-rig mirror");
        assert_eq!(store.document(), &original);
    }
}

#[test]
fn mirroring_a_posed_root_twice_restores_the_authored_pose() {
    let posed = Transform2d {
        translation: Vec2::new(10.0, -4.0),
        rotation_rad: 0.6,
        scale: Vec2::new(1.7, 1.2),
        shear: Vec2::ZERO,
    };
    let mut document = AnimDocument::from_ron(RON).expect("fixture parses");
    let root = document
        .skeleton
        .nodes
        .iter_mut()
        .find(|entry| entry.id == node("root"))
        .expect("root exists");
    root.local = posed;
    root.rest = posed;
    let original = document.clone();
    let mut store = DocumentStore::new(document).expect("valid store");
    for revision in 0..2 {
        store
            .apply(
                revision,
                Command::MirrorNodes {
                    axis: MirrorAxis::X,
                    nodes: Vec::new(),
                    rest: MirrorRest::Keep,
                },
            )
            .expect("mirror commits");
    }
    assert_eq!(store.document(), &original, "two reflections restore every local");
    store.undo(2).expect("undo the second mirror");
    store.undo(store.revision()).expect("undo the first mirror");
    assert_eq!(store.document(), &original);
}

#[test]
fn set_attachment_pivot_moves_only_the_artwork_and_respects_locks() {
    let mut store = store();
    let before = store.snapshot();
    let bone_world = base_world(&before.document, "arm.L");
    let pivot = Pivot {
        offset: Vec2::new(3.0, 4.0),
        rotation_rad: 0.5,
    };
    store
        .apply(
            0,
            Command::SetAttachmentPivot {
                slot: slot("body"),
                attachment: attachment_id("a.part"),
                pivot,
            },
        )
        .expect("pivot edit commits");
    let after = store.document();
    assert_eq!(
        after
            .skins
            .iter()
            .flat_map(|skin| skin.slots.iter())
            .flat_map(|slot| slot.attachments.iter())
            .find(|entry| entry.id == attachment_id("a.part"))
            .expect("attachment exists")
            .pivot,
        pivot
    );
    // Only the pivot moved: every node and every other attachment byte stayed.
    assert_eq!(after.skeleton, before.document.skeleton);
    let other = after
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot| slot.attachments.iter())
        .find(|entry| entry.id == attachment_id("b.part"))
        .expect("other attachment exists");
    let previous = before
        .document
        .skins
        .iter()
        .flat_map(|skin| skin.slots.iter())
        .flat_map(|slot| slot.attachments.iter())
        .find(|entry| entry.id == attachment_id("b.part"))
        .expect("other attachment existed");
    assert_eq!(other, previous);
    let expected = bone_world.mul(Affine2::from_transform(Transform2d {
        translation: pivot.offset,
        rotation_rad: pivot.rotation_rad,
        ..Transform2d::IDENTITY
    }));
    assert_close(
        base_world(after, "arm.L").mul(Affine2::from_transform(Transform2d {
            translation: pivot.offset,
            rotation_rad: pivot.rotation_rad,
            ..Transform2d::IDENTITY
        })),
        expected,
    );

    let locked = store.snapshot();
    store
        .apply(
            1,
            Command::SetLockedAttachments {
                attachments: vec![attachment_id("a.part")],
            },
        )
        .expect("attachment lock commits");
    let error = store
        .apply(
            2,
            Command::SetAttachmentPivot {
                slot: slot("body"),
                attachment: attachment_id("a.part"),
                pivot: Pivot::ZERO,
            },
        )
        .expect_err("a locked attachment refuses a pivot edit");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("locked"));
    assert_eq!(store.revision(), 2);
    store.undo(2).expect("undo the lock");
    assert_eq!(store.document(), &locked.document);

    store
        .apply(
            3,
            Command::SetLockedAssets {
                assets: vec!["hero.sheet".into()],
            },
        )
        .expect("asset lock commits");
    let error = store
        .apply(
            4,
            Command::SetAttachmentPivot {
                slot: slot("body"),
                attachment: attachment_id("a.part"),
                pivot: Pivot::ZERO,
            },
        )
        .expect_err("a locked asset refuses a pivot edit");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("locked"));
    // A rect attachment samples no asset, so the same lock does not block it.
    store
        .apply(
            4,
            Command::SetAttachmentPivot {
                slot: slot("body"),
                attachment: attachment_id("b.part"),
                pivot: Pivot::ZERO,
            },
        )
        .expect("an asset-free attachment is not blocked by an asset lock");
}

#[test]
fn set_attachment_pivot_refuses_unknown_ids_and_non_finite_pivots() {
    let mut store = store();
    let current = store.snapshot();
    for (command, code) in [
        (
            Command::SetAttachmentPivot {
                slot: slot("missing"),
                attachment: attachment_id("a.part"),
                pivot: Pivot::ZERO,
            },
            ErrorCode::UnknownId,
        ),
        (
            Command::SetAttachmentPivot {
                slot: slot("body"),
                attachment: attachment_id("missing"),
                pivot: Pivot::ZERO,
            },
            ErrorCode::UnknownId,
        ),
        (
            Command::SetAttachmentPivot {
                slot: slot("body"),
                attachment: attachment_id("a.part"),
                pivot: Pivot {
                    offset: Vec2::new(f64::NAN, 0.0),
                    rotation_rad: 0.0,
                },
            },
            ErrorCode::InvalidArgument,
        ),
    ] {
        let error = store.apply(0, command).expect_err("pivot refused");
        assert_eq!(error.code, code, "{}", error.message);
        assert_eq!(store.snapshot(), current);
    }
}

#[test]
fn set_slot_default_attachment_selects_one_part_and_refuses_unknown_parts() {
    let mut store = store();
    let before = store.snapshot();
    store
        .apply(
            0,
            Command::SetSlotDefaultAttachment {
                slot: slot("body"),
                attachment: attachment_id("b.part"),
                skin: None,
            },
        )
        .expect("selection commits");
    let after = store.document();
    assert_eq!(
        after
            .slots
            .iter()
            .find(|entry| entry.id == slot("body"))
            .expect("slot exists")
            .default_attachment,
        Some(attachment_id("b.part"))
    );
    // Only the slot selection changed.
    assert_eq!(after.skins, before.document.skins);
    assert_eq!(after.skeleton, before.document.skeleton);
    assert_eq!(after.clips, before.document.clips);

    let current = store.snapshot();
    for (command, code) in [
        (
            Command::SetSlotDefaultAttachment {
                slot: slot("body"),
                attachment: attachment_id("missing"),
                skin: None,
            },
            ErrorCode::InvalidArgument,
        ),
        (
            Command::SetSlotDefaultAttachment {
                slot: slot("body"),
                attachment: attachment_id("a.part"),
                skin: Some("missing".into()),
            },
            ErrorCode::UnknownId,
        ),
        (
            Command::SetSlotDefaultAttachment {
                slot: slot("missing"),
                attachment: attachment_id("a.part"),
                skin: None,
            },
            ErrorCode::UnknownId,
        ),
    ] {
        let error = store.apply(1, command).expect_err("selection refused");
        assert_eq!(error.code, code, "{}", error.message);
        assert_eq!(store.snapshot(), current);
    }
    store.undo(1).expect("one undo reverts the selection");
    assert_eq!(store.document(), &before.document);
}

const PARTIAL_CLIP_RON: &str = r#"(
    schema_version: 1,
    name: "partial_clip",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [
        (id: "root", name: "Root", parent: None,
         rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
         local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
         length: None),
        (id: "upper", name: "Upper", parent: Some("root"),
         rest: (translation: (x: 10.0, y: 0.0), rotation_rad: 0.5, scale: (x: 1.0, y: 1.0)),
         local: (translation: (x: 10.0, y: 0.0), rotation_rad: 0.5, scale: (x: 1.0, y: 1.0)),
         length: Some(8.0)),
        (id: "hand", name: "Hand", parent: Some("upper"),
         rest: (translation: (x: 5.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
         local: (translation: (x: 5.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
         length: Some(3.0)),
    ]),
    slots: [(id: "body", name: "Body", bone: "hand", layer: "base",
        default_attachment: Some("part"), draw_order: 0)],
    skins: [(id: "default", name: "Default", slots: [(
        slot: "body",
        attachments: [(id: "part", name: "Part",
            pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
            kind: (kind: "rect", size: (x: 2.0, y: 2.0)))],
    )])],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    clips: [(id: "swing", name: "Swing", duration_s: 1.0, looping: true, mask: None,
        transform_tracks: [(
            node: "upper",
            translation: [],
            rotation: [(time_s: 0.0, value: 0.5), (time_s: 1.0, value: 0.8)],
            scale: [],
        )],
    )],
)"#;

/// A clip that keys only the edited joint's rotation still leaves the child's
/// authored translation channel live, so keep_world must compensate there too.
#[test]
fn set_node_pose_keep_world_survives_a_partially_keyed_clip() {
    let document = AnimDocument::from_ron(PARTIAL_CLIP_RON).expect("fixture parses");
    let before = document.clone();
    let hand_at = |document: &AnimDocument, clip: Option<&ClipId>, time_s: f64| {
        sample_skeleton(document, clip, time_s)
            .expect("samples")
            .into_iter()
            .find(|sample| sample.id == NodeId::from("hand"))
            .expect("hand samples")
            .world
    };
    let swing_clip = ClipId::from("swing");
    let base = hand_at(&document, None, 0.0);
    let swing = hand_at(&document, Some(&swing_clip), 0.5);
    let mut store = DocumentStore::new(document.clone()).expect("valid store");
    store
        .apply(
            0,
            Command::SetNodePose {
                node: NodeId::from("upper"),
                local: Some(Transform2d {
                    translation: Vec2::new(10.0, 0.0),
                    rotation_rad: 0.2,
                    scale: Vec2::new(1.0, 1.0),
                    ..Transform2d::IDENTITY
                }),
                rest: None,
                length: None,
                keep_world: true,
            },
        )
        .expect("keep-world pose edit commits");
    assert_close(hand_at(store.document(), None, 0.0), base);
    assert_close(hand_at(store.document(), Some(&swing_clip), 0.5), swing);
    // The compensation lands as a hand key at a clip reference time, and one
    // undo reverts the pose together with those keys.
    assert!(
        store.document().clips[0]
            .transform_tracks
            .iter()
            .any(|track| { track.node == NodeId::from("hand") && !track.translation.is_empty() })
    );
    store
        .undo(1)
        .expect("one undo reverts the pose and its keys");
    assert_eq!(store.document(), &before);
}
