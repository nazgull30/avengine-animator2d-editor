//! Stable bone ids drive host-owned objects through sampled world transforms.
//!
//! The host binds one object per document bone id, then writes each runtime
//! frame into those objects. Reordering the document skeleton must not change
//! which host object receives which bone.

use avengine_animator_runtime::{Affine2, sample_skeleton};
use avengine_animator_runtime_acceptance::{HostSkeleton, bone_document, reordered_bone_document};

fn approx(left: f64, right: f64) {
    assert!(
        (left - right).abs() <= 1e-9,
        "expected {right} but got {left}"
    );
}

fn translation(x: f64, y: f64) -> Affine2 {
    Affine2 {
        tx: x,
        ty: y,
        ..Affine2::IDENTITY
    }
}

fn host_offsets(bone: &str) -> Affine2 {
    if bone == "hand" {
        translation(0.0, 0.25)
    } else {
        Affine2::IDENTITY
    }
}

fn sample_frames(document: &avengine_animator_schema::AnimDocument) -> Vec<Vec<(String, Affine2)>> {
    [0.0, 0.25, 0.5, 0.75, 1.0]
        .into_iter()
        .map(|time_s| {
            let nodes = sample_skeleton(document, Some(&"wave".into()), time_s)
                .expect("bone sample succeeds");
            nodes
                .into_iter()
                .map(|node| (node.id.as_str().to_owned(), node.world))
                .collect()
        })
        .collect()
}

#[test]
fn stable_bone_ids_drive_host_objects_across_sampled_worlds() {
    let document = bone_document();
    let frames = sample_frames(&document);

    let mut host = HostSkeleton::bind(&document, host_offsets);
    assert_eq!(host.len(), 4);

    let entity = host.get("hand").expect("hand bound").entity;
    let mut hand_worlds = Vec::new();
    for (time_s, frame) in [0.0, 0.25, 0.5, 0.75, 1.0].into_iter().zip(&frames) {
        let nodes =
            sample_skeleton(&document, Some(&"wave".into()), time_s).expect("bone sample succeeds");
        host.apply(&nodes).expect("every sampled bone is bound");

        for (id, world) in frame {
            let object = host.get(id).expect("bound id");
            assert_eq!(object.entity, {
                let index = document
                    .skeleton
                    .nodes
                    .iter()
                    .position(|node| node.id.as_str() == id)
                    .expect("known bone");
                index as u64 + 1
            });
            let expected = world.mul(object.offset);
            approx(object.world.m11, expected.m11);
            approx(object.world.m12, expected.m12);
            approx(object.world.m21, expected.m21);
            approx(object.world.m22, expected.m22);
            approx(object.world.tx, expected.tx);
            approx(object.world.ty, expected.ty);
        }
        hand_worlds.push(host.world("hand").expect("hand world"));
    }

    // The host object identity is stable across every sampled frame.
    assert_eq!(host.get("hand").expect("hand bound").entity, entity);

    // At rest the hand sits at the end of the chain plus the host offset.
    approx(hand_worlds[0].tx, 1.95);
    approx(hand_worlds[0].ty, 2.0);

    // At half a second the torso translation and arm rotation compose through
    // the sampled world matrix, and the host-owned offset still applies.
    approx(hand_worlds[2].tx, 1.814_112_574_454_703_3);
    approx(hand_worlds[2].ty, 2.423_635_914_497_8);
    assert!(
        (hand_worlds[2].ty - hand_worlds[0].ty).abs() > 0.4,
        "the rotating arm must move the hand"
    );

    // A looping clip wraps one full duration back onto its first frame.
    approx(hand_worlds[4].tx, hand_worlds[0].tx);
    approx(hand_worlds[4].ty, hand_worlds[0].ty);
}

#[test]
fn host_mapping_survives_skeleton_array_reordering() {
    let ordered = bone_document();
    let reordered = reordered_bone_document();
    assert_ne!(
        ordered
            .skeleton
            .nodes
            .iter()
            .map(|node| node.id.as_str())
            .collect::<Vec<_>>(),
        reordered
            .skeleton
            .nodes
            .iter()
            .map(|node| node.id.as_str())
            .collect::<Vec<_>>(),
    );

    let mut ordered_host = HostSkeleton::bind(&ordered, host_offsets);
    let mut reordered_host = HostSkeleton::bind(&reordered, host_offsets);

    for time_s in [0.0, 0.25, 0.5, 0.75, 1.0] {
        let left_nodes =
            sample_skeleton(&ordered, Some(&"wave".into()), time_s).expect("ordered sample");
        let right_nodes =
            sample_skeleton(&reordered, Some(&"wave".into()), time_s).expect("reordered sample");
        ordered_host.apply(&left_nodes).expect("ordered apply");
        reordered_host.apply(&right_nodes).expect("reordered apply");

        for id in ["root", "torso", "arm", "hand"] {
            let left_world = ordered_host.world(id).expect("ordered host bone");
            let right_world = reordered_host.world(id).expect("reordered host bone");
            approx(left_world.m11, right_world.m11);
            approx(left_world.m12, right_world.m12);
            approx(left_world.m21, right_world.m21);
            approx(left_world.m22, right_world.m22);
            approx(left_world.tx, right_world.tx);
            approx(left_world.ty, right_world.ty);
        }
    }
}

#[test]
fn host_binding_reports_unbound_sampled_bones_instead_of_inserting_them() {
    let document = bone_document();

    // A host with no bindings must report the sampled bones instead of
    // silently creating objects for them.
    let mut partial = HostSkeleton::default();
    let error = partial
        .apply(&sample_skeleton(&document, Some(&"wave".into()), 0.0).expect("sample"))
        .expect_err("no host objects are bound");
    assert!(error.contains("root"));
    assert_eq!(partial.len(), 0);
}
