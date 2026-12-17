//! Focused regressions for the atomic `set_node_parent` document command.
//!
//! Each case changes a parent and then compares sampled worlds at the command's
//! reference frames. The tolerance matches the runtime's documented
//! `AFFINE_TRS_TOLERANCE`; measured errors in these fixtures stay below 1e-12.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_runtime::{sample, Affine2, SampleRequest};
use avengine_animator_schema::{AnimDocument, ClipId, Node, NodeId, Transform2d, Vec2};

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");
const EPSILON: f64 = 1e-12;

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn trs(tx: f64, ty: f64, rotation: f64, sx: f64, sy: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad: rotation,
        scale: Vec2::new(sx, sy),
    }
}

fn node_mut<'a>(document: &'a mut AnimDocument, id: &str) -> &'a mut Node {
    document
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
}

/// Pose the root with a rotation, a translation and (optionally non-uniform)
/// scale so inheritance is exercised instead of identity composition.
fn pose_root(document: &mut AnimDocument, scale: Vec2) {
    let pose = Transform2d {
        translation: Vec2::new(10.0, -4.0),
        rotation_rad: 0.6,
        scale,
    };
    let root = node_mut(document, "root");
    root.rest = pose;
    root.local = pose;
}

fn world_at(document: &AnimDocument, clip: Option<&str>, time_s: f64, id: &str) -> Affine2 {
    let request = SampleRequest {
        clip: clip.map(ClipId::from),
        pose: None,
        skin: document.default_skin.clone(),
        time_s,
    };
    let sampled = sample(document, &request).expect("sample succeeds");
    sampled
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node sampled")
        .world
}

fn reference_times(document: &AnimDocument, node: &str) -> Vec<f64> {
    let mut times: Vec<f64> = Vec::new();
    for clip in &document.clips {
        let Some(track) = clip
            .transform_tracks
            .iter()
            .find(|track| track.node.as_str() == node)
        else {
            continue;
        };
        times.extend(track.translation.iter().map(|key| key.time_s));
        times.extend(track.rotation.iter().map(|key| key.time_s));
        times.extend(track.scale.iter().map(|key| key.time_s));
    }
    times.sort_by(f64::total_cmp);
    times.dedup_by(|a, b| a == b);
    times
}

fn assert_close(actual: Affine2, expected: Affine2, context: &str) {
    let entries = [
        (actual.m11, expected.m11),
        (actual.m12, expected.m12),
        (actual.m21, expected.m21),
        (actual.m22, expected.m22),
        (actual.tx, expected.tx),
        (actual.ty, expected.ty),
    ];
    for (index, (actual, expected)) in entries.iter().enumerate() {
        let limit = EPSILON * (1.0 + actual.abs().max(expected.abs()));
        assert!(
            (actual - expected).abs() <= limit,
            "{context}: entry {index} expected {expected}, got {actual}"
        );
    }
}

fn assert_worlds_match(
    before: &AnimDocument,
    after: &AnimDocument,
    clip: Option<&str>,
    times: &[f64],
    ids: &[&str],
) {
    for &time_s in times {
        for id in ids {
            assert_close(
                world_at(after, clip, time_s, id),
                world_at(before, clip, time_s, id),
                &format!("{id} clip {clip:?} at {time_s}"),
            );
        }
    }
}

#[test]
fn reparent_preserves_world_at_base_and_clip_keys() {
    let mut document = orbit_document();
    pose_root(&mut document, Vec2::new(1.7, 1.7));
    let before = document.clone();
    let mut store = DocumentStore::new(document).expect("valid store");
    let revision = store
        .apply(
            0,
            Command::SetNodeParent {
                node: NodeId::from("upper_arm.L"),
                parent: Some(NodeId::from("root")),
            },
        )
        .expect("reparent succeeds");
    assert_eq!(revision, 1);
    let after = store.document().clone();

    assert_worlds_match(&before, &after, None, &[0.0], &["upper_arm.L", "forearm.L"]);
    let times = reference_times(&before, "upper_arm.L");
    assert_eq!(times.len(), 5, "orbit keeps five arm rotation keys");
    assert_worlds_match(
        &before,
        &after,
        Some("wave"),
        &times,
        &["upper_arm.L", "forearm.L"],
    );

    // The rotation channel keeps its authored keys and easing; the previously
    // absent translation and scale channels gain one key per reference frame.
    let clip = store
        .document()
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == "wave")
        .expect("wave clip");
    let track = clip
        .transform_tracks
        .iter()
        .find(|track| track.node.as_str() == "upper_arm.L")
        .expect("arm track");
    assert_eq!(track.rotation.len(), 5);
    assert_eq!(track.translation.len(), 5);
    assert_eq!(track.scale.len(), 5);
    assert_eq!(
        track
            .rotation
            .iter()
            .map(|key| key.time_s)
            .collect::<Vec<_>>(),
        times
    );
}

#[test]
fn reparent_honors_independent_inheritance_flags() {
    let mut document = orbit_document();
    pose_root(&mut document, Vec2::new(2.0, 2.0));
    node_mut(&mut document, "upper_arm.L").inherit_rotation = false;
    node_mut(&mut document, "upper_arm.L").inherit_scale = true;
    let before = document.clone();
    let mut store = DocumentStore::new(document).expect("valid store");
    store
        .apply(
            0,
            Command::SetNodeParent {
                node: NodeId::from("upper_arm.L"),
                parent: Some(NodeId::from("root")),
            },
        )
        .expect("flagged reparent succeeds");

    assert_worlds_match(&before, store.document(), None, &[0.0], &["upper_arm.L"]);
    let times = reference_times(&before, "upper_arm.L");
    assert_worlds_match(
        &before,
        store.document(),
        Some("wave"),
        &times,
        &["upper_arm.L"],
    );
}

#[test]
fn reparent_rejects_cycles_self_parents_and_missing_nodes_atomically() {
    let document = orbit_document();
    let mut store = DocumentStore::new(document.clone()).expect("valid store");
    let cases = [
        (
            "upper_arm.L",
            Some("upper_arm.L"),
            ErrorCode::InvalidArgument,
        ),
        ("chest", Some("forearm.L"), ErrorCode::InvalidArgument),
        ("chest", Some("missing"), ErrorCode::UnknownId),
    ];
    for (node, parent, code) in cases {
        let error = store
            .apply(
                0,
                Command::SetNodeParent {
                    node: NodeId::from(node),
                    parent: parent.map(NodeId::from),
                },
            )
            .expect_err("rejected");
        assert_eq!(error.code, code, "{node} -> {parent:?}");
        assert_eq!(store.revision(), 0);
        assert_eq!(store.document(), &document);
    }
}

#[test]
fn reparent_rejects_a_required_shear_atomically() {
    let mut document = orbit_document();
    // A rotated, non-uniformly scaled parent makes the compensated local of a
    // rotated child sheared, which `Transform2d` cannot represent.
    document.skeleton.nodes.push(Node {
        id: NodeId::from("anchor"),
        name: "Anchor".to_owned(),
        parent: Some(NodeId::from("root")),
        rest: trs(0.0, 0.0, 0.7, 2.0, 1.0),
        local: trs(0.0, 0.0, 0.7, 2.0, 1.0),
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    });
    document.validate().expect("anchor document validates");
    let before = document.clone();
    let mut store = DocumentStore::new(document).expect("valid store");
    let error = store
        .apply(
            0,
            Command::SetNodeParent {
                node: NodeId::from("upper_arm.L"),
                parent: Some(NodeId::from("anchor")),
            },
        )
        .expect_err("unrepresentable local rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &before);
}

#[test]
fn reparent_is_one_undo_step_and_redo_replays_it() {
    let mut document = orbit_document();
    pose_root(&mut document, Vec2::new(1.7, 1.7));
    let before = document.clone();
    let mut store = DocumentStore::new(document).expect("valid store");
    let revision = store
        .apply(
            0,
            Command::SetNodeParent {
                node: NodeId::from("upper_arm.L"),
                parent: Some(NodeId::from("root")),
            },
        )
        .expect("reparent succeeds");
    let after = store.document().clone();
    assert_ne!(&before, &after);

    assert_eq!(store.undo(revision).expect("undo"), 2);
    assert_eq!(store.document(), &before);
    assert_eq!(store.redo(2).expect("redo"), 3);
    assert_eq!(store.document(), &after);
}
