//! Skeletal playback and baked frames drive the same host objects.
//!
//! Frame boundaries are exact samples. Between frames, a host that interpolates
//! baked world matrices approximates the live sampler, and a denser bake lowers
//! that error. Rotation interpolation remains a host choice, so live sampling
//! stays authoritative whenever the host can call the runtime.

use avengine_animator_runtime::{Affine2, NodeSample, sample_skeleton};
use avengine_animator_runtime_acceptance::{
    HostSkeleton, bake_frames, bone_document, lerp_baked_frames,
};
use avengine_animator_schema::{AnimDocument, ClipId};

fn approx(left: f64, right: f64, epsilon: f64, label: &str) {
    assert!(
        (left - right).abs() <= epsilon,
        "{label}: expected {right} but got {left} (eps {epsilon})"
    );
}

fn identity(_bone: &str) -> Affine2 {
    Affine2::IDENTITY
}

fn worlds(nodes: &[NodeSample]) -> std::collections::BTreeMap<String, Affine2> {
    nodes
        .iter()
        .map(|node| (node.id.as_str().to_owned(), node.world))
        .collect()
}

fn max_translation_error(document: &AnimDocument, clip: &ClipId, fps: u32, samples: usize) -> f64 {
    let frames = bake_frames(document, clip, fps, fps as usize + 1).expect("bake succeeds");
    let mut worst: f64 = 0.0;
    for step in 1..samples {
        let t = step as f64 / samples as f64;
        let scaled = t * f64::from(fps);
        let left_index = scaled.floor() as usize;
        let right_index = (left_index + 1).min(frames.len() - 1);
        let baked = lerp_baked_frames(&frames[left_index], &frames[right_index], t);
        let live = worlds(&sample_skeleton(document, Some(clip), t).expect("live sample succeeds"));
        for (id, expected) in &live {
            let actual = baked.get(id).expect("baked bone id");
            let dx = actual.tx - expected.tx;
            let dy = actual.ty - expected.ty;
            worst = worst.max((dx * dx + dy * dy).sqrt());
        }
    }
    worst
}

#[test]
fn baked_frame_boundaries_reproduce_skeletal_playback_exactly() {
    let document = bone_document();
    let clip: ClipId = "wave".into();
    let frames = bake_frames(&document, &clip, 30, 31).expect("bake succeeds");
    assert_eq!(frames.len(), 31);

    let mut host = HostSkeleton::bind(&document, identity);
    let mut baked_host = HostSkeleton::bind(&document, identity);

    for frame in &frames {
        let nodes = sample_skeleton(&document, Some(&clip), frame.time_s).expect("live sample");
        host.apply(&nodes).expect("live host apply");
        for (id, world) in &frame.bones {
            let live = host.world(id).expect("live bone");
            approx(live.m11, world.m11, 1e-12, id);
            approx(live.m12, world.m12, 1e-12, id);
            approx(live.m21, world.m21, 1e-12, id);
            approx(live.m22, world.m22, 1e-12, id);
            approx(live.tx, world.tx, 1e-12, id);
            approx(live.ty, world.ty, 1e-12, id);
        }
        baked_host
            .apply(&nodes_for_frame(frame))
            .expect("baked host apply");
    }
    assert_eq!(baked_host.len(), host.len());
}

fn nodes_for_frame(frame: &avengine_animator_runtime_acceptance::BakedFrame) -> Vec<NodeSample> {
    frame
        .bones
        .iter()
        .map(|(id, world)| NodeSample {
            id: id.as_str().into(),
            parent: None,
            local: avengine_animator_schema::Transform2d::IDENTITY,
            world: *world,
        })
        .collect()
}

#[test]
fn baked_playback_wraps_a_looping_clip_like_the_runtime() {
    let document = bone_document();
    let clip: ClipId = "wave".into();
    let frames = bake_frames(&document, &clip, 30, 30).expect("bake succeeds");

    // Runtime normalizes one full duration into the loop, and the baked
    // player selects the same frame time from its ring. A frame boundary must
    // reproduce the live sample exactly.
    let phase = 7.0 / 30.0;
    let baked = &frames[7];
    let live = worlds(&sample_skeleton(&document, Some(&clip), 1.0 + phase).expect("live sample"));
    assert_eq!(baked.time_s, phase);
    for (id, world) in &baked.bones {
        let live_world = live.get(id).expect("live bone id");
        approx(live_world.tx, world.tx, 1e-12, id);
        approx(live_world.ty, world.ty, 1e-12, id);
    }
    assert_eq!(baked.bones.len(), live.len());
}

#[test]
fn denser_bakes_reduce_between_frame_host_interpolation_error() {
    let document = bone_document();
    let clip: ClipId = "wave".into();
    let coarse = max_translation_error(&document, &clip, 10, 40);
    let medium = max_translation_error(&document, &clip, 30, 40);
    let fine = max_translation_error(&document, &clip, 60, 40);

    assert!(coarse > 0.0, "a coarse bake cannot be exact between frames");
    assert!(
        medium <= coarse + 1e-12,
        "30 fps {medium} should not exceed 10 fps {coarse}"
    );
    assert!(
        fine <= medium + 1e-12,
        "60 fps {fine} should not exceed 30 fps {medium}"
    );
    assert!(
        fine < coarse,
        "60 fps {fine} must improve on 10 fps {coarse}"
    );
    assert!(
        fine < 1e-3,
        "60 fps translation error {fine} stayed bounded"
    );
}
