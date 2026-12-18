//! Additive layer weights against a nontrivial base pose.
//!
//! Every check compares the mixed result with an independently built
//! expectation: the unlayered `sample` of the same pose, the clip's authored
//! absolute values at unit weight, or the linear ramp
//! `base + weight * (full - base)` at an intermediate weight. The base pose is
//! the fixture's `aim` pose, which changes an arm's rotation, so the additive
//! delta is `keyed - pose` and not `keyed - rest`.

use avengine_animator_runtime::{
    DiscreteTrackPolicy, MixLayer, MixLayerMode, MixRequest, Sample, SampleRequest, mix,
    mix_with_mesh_deform, sample,
};
use avengine_animator_schema::{
    AnimDocument, Clip, Interpolation, MeshDeformKey, MeshDeformTrack, MeshGeometryBinding,
    MeshVertexOffset, NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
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

fn layer(clip: &str, weight: f64, mode: MixLayerMode) -> MixLayer {
    MixLayer {
        clip: clip.into(),
        time_s: 0.0,
        weight,
        mode,
        enabled: true,
        mask: None,
    }
}

fn request(pose: Option<&str>, layers: Vec<MixLayer>) -> MixRequest {
    MixRequest {
        pose: pose.map(Into::into),
        skin: "default".into(),
        layers,
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    }
}

fn pose_sample(doc: &AnimDocument, pose: &str) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: None,
            pose: Some(pose.into()),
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

fn approx(left: f64, right: f64, epsilon: f64, context: &str) {
    assert!(
        (left - right).abs() <= epsilon,
        "{context}: expected {right} but got {left} (eps {epsilon})"
    );
}

/// A clip that keys all three transform channels of one node to constants far
/// from the `aim` pose: rotation well past pi, translation and a scale above 1.
fn add_offset_clip(doc: &mut AnimDocument, id: &str) {
    let mut clip = doc.clips[0].clone();
    clip.id = id.into();
    clip.mask = None;
    clip.transform_tracks.clear();
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.events.clear();
    clip.transform_tracks.push(NodeTransformTrack {
        node: "arm".into(),
        translation: vec![
            Vec2Key {
                time_s: 0.0,
                value: Vec2::new(1.5, -0.25),
                interpolation: Interpolation::Linear,
            },
            Vec2Key {
                time_s: 1.0,
                value: Vec2::new(1.5, -0.25),
                interpolation: Interpolation::Linear,
            },
        ],
        rotation: vec![
            ScalarKey {
                time_s: 0.0,
                value: 5.0,
                interpolation: Interpolation::Linear,
            },
            ScalarKey {
                time_s: 1.0,
                value: 5.0,
                interpolation: Interpolation::Linear,
            },
        ],
        scale: vec![
            Vec2Key {
                time_s: 0.0,
                value: Vec2::new(1.6, 0.4),
                interpolation: Interpolation::Linear,
            },
            Vec2Key {
                time_s: 1.0,
                value: Vec2::new(1.6, 0.4),
                interpolation: Interpolation::Linear,
            },
        ],
        shear: Vec::new(),
    });
    doc.clips.push(clip);
}

/// The `aim` base pose values the offset clip is measured against.
const BASE_ROTATION: f64 = 0.5;
const BASE_TRANSLATION: Vec2 = Vec2 { x: 0.75, y: 0.25 };
const BASE_SCALE: Vec2 = Vec2 { x: 1.0, y: 1.0 };

#[test]
fn zero_weight_additive_reproduces_the_base_pose_exactly() {
    let mut doc = fixture();
    add_offset_clip(&mut doc, "offset");
    doc.validate().unwrap();
    let base = pose_sample(&doc, "aim");

    for zero in [0.0, -0.0] {
        let (mixed, deform) = mix_with_mesh_deform(
            &doc,
            &request(
                Some("aim"),
                vec![layer("offset", zero, MixLayerMode::Additive)],
            ),
        )
        .unwrap();
        assert_eq!(mixed, base, "weight {zero} must resolve the unlayered pose");
        assert_eq!(mixed.clip, None);
        assert_eq!(mixed.time_s, 0.0);
        assert!(deform.is_empty(), "weight {zero} folds no deformation");
    }

    // A weight-zero layer is inert but keeps its authored weight.
    let paused = layer("offset", 0.0, MixLayerMode::Additive);
    assert_eq!(paused.weight, 0.0);
    assert_eq!(
        mix(&doc, &request(Some("aim"), vec![paused])).unwrap(),
        base
    );
}

#[test]
fn unit_weight_additive_applies_the_full_offset() {
    let mut doc = fixture();
    add_offset_clip(&mut doc, "offset");
    doc.validate().unwrap();
    let mixed = mix(
        &doc,
        &request(
            Some("aim"),
            vec![layer("offset", 1.0, MixLayerMode::Additive)],
        ),
    )
    .unwrap();
    // Unit weight removes the base pose entirely: the authored keys win.
    assert_eq!(node(&mixed, "arm").local.rotation_rad, 5.0);
    approx(
        node(&mixed, "arm").local.translation.x,
        1.5,
        1e-12,
        "unit translation x",
    );
    approx(
        node(&mixed, "arm").local.translation.y,
        -0.25,
        1e-12,
        "unit translation y",
    );
    approx(
        node(&mixed, "arm").local.scale.x,
        1.6,
        1e-12,
        "unit scale x",
    );
    approx(
        node(&mixed, "arm").local.scale.y,
        0.4,
        1e-12,
        "unit scale y",
    );
}

#[test]
fn intermediate_additive_weights_scale_each_channel_offset() {
    let mut doc = fixture();
    add_offset_clip(&mut doc, "offset");
    doc.validate().unwrap();
    let full = mix(
        &doc,
        &request(
            Some("aim"),
            vec![layer("offset", 1.0, MixLayerMode::Additive)],
        ),
    )
    .unwrap();

    for weight in [0.1, 0.25, 0.5, 0.75, 0.9] {
        let mixed = mix(
            &doc,
            &request(
                Some("aim"),
                vec![layer("offset", weight, MixLayerMode::Additive)],
            ),
        )
        .unwrap();
        let context = format!("weight {weight}");
        approx(
            node(&mixed, "arm").local.rotation_rad,
            BASE_ROTATION + weight * (5.0 - BASE_ROTATION),
            1e-12,
            &format!("{context} rotation"),
        );
        approx(
            node(&mixed, "arm").local.translation.x,
            BASE_TRANSLATION.x + weight * (1.5 - BASE_TRANSLATION.x),
            1e-12,
            &format!("{context} translation x"),
        );
        approx(
            node(&mixed, "arm").local.translation.y,
            BASE_TRANSLATION.y + weight * (-0.25 - BASE_TRANSLATION.y),
            1e-12,
            &format!("{context} translation y"),
        );
        approx(
            node(&mixed, "arm").local.scale.x,
            BASE_SCALE.x + weight * (1.6 - BASE_SCALE.x),
            1e-12,
            &format!("{context} scale x"),
        );
        approx(
            node(&mixed, "arm").local.scale.y,
            BASE_SCALE.y + weight * (0.4 - BASE_SCALE.y),
            1e-12,
            &format!("{context} scale y"),
        );
        // Intermediate weights stay strictly between the pose and the keys.
        approx(
            node(&mixed, "arm").local.rotation_rad,
            node(&full, "arm").local.rotation_rad - (1.0 - weight) * (5.0 - BASE_ROTATION),
            1e-12,
            &format!("{context} ramp from full"),
        );
    }
}

#[test]
fn stacked_additive_weights_sum_their_own_pose_offsets() {
    let mut doc = fixture();
    add_offset_clip(&mut doc, "offset");
    add_offset_clip(&mut doc, "second");
    // The second clip offsets the same node by a different constant rotation.
    doc.clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == "second")
        .unwrap()
        .transform_tracks
        .iter_mut()
        .find(|track| track.node.as_str() == "arm")
        .unwrap()
        .rotation = vec![ScalarKey {
        time_s: 0.0,
        value: -1.5,
        interpolation: Interpolation::Linear,
    }];
    doc.validate().unwrap();

    let first = 0.5;
    let second = 0.25;
    let mixed = mix(
        &doc,
        &request(
            Some("aim"),
            vec![
                layer("offset", first, MixLayerMode::Additive),
                layer("second", second, MixLayerMode::Additive),
            ],
        ),
    )
    .unwrap();
    // base + w1 * (5.0 - base) + w2 * (-1.5 - base)
    let expected = BASE_ROTATION + first * (5.0 - BASE_ROTATION) + second * (-1.5 - BASE_ROTATION);
    approx(
        node(&mixed, "arm").local.rotation_rad,
        expected,
        1e-12,
        "stacked rotation",
    );
}

#[test]
fn zero_weight_additive_leaves_an_enabled_constraint_base_blend_intact() {
    let mut doc = fixture();
    add_offset_clip(&mut doc, "offset");
    let constraint = doc
        .constraints
        .iter_mut()
        .find(|constraint| constraint.id.as_str() == "upper_ik")
        .unwrap();
    constraint.enabled = true;
    doc.validate().unwrap();
    let base = pose_sample(&doc, "aim");

    let mixed = mix(
        &doc,
        &request(
            Some("aim"),
            vec![layer("offset", 0.0, MixLayerMode::Additive)],
        ),
    )
    .unwrap();
    assert_eq!(
        mixed, base,
        "a weight-zero additive layer must not disturb the constrained base pose"
    );
}

#[test]
fn additive_mesh_deform_scales_and_stacks_offsets_from_rest() {
    let mut doc = deform_document();
    doc.clips.push(deform_clip("deform_a", 2.0, 0.5));
    doc.clips.push(deform_clip("deform_b", -1.0, 0.25));
    doc.validate().unwrap();

    let deform_of = |layers: Vec<MixLayer>| {
        let (_, deform) = mix_with_mesh_deform(&doc, &request(Some("lean"), layers)).unwrap();
        deform
    };

    // A weight-zero additive layer keeps the rest geometry, so it reports no
    // deformation at all rather than a zeroed override.
    let zero = deform_of(vec![layer("deform_a", 0.0, MixLayerMode::Additive)]);
    assert!(
        zero.is_empty(),
        "a weight-zero additive layer must not report deformation"
    );

    let full = deform_of(vec![layer("deform_a", 1.0, MixLayerMode::Additive)]);
    assert_eq!(full.len(), 1, "one slot deforms");
    assert_eq!(full[0].slot.as_str(), "body");
    assert_eq!(full[0].offsets[1], Vec2::new(2.0, 0.5));
    assert_eq!(full[0].offsets[2], Vec2::new(0.0, 0.25));

    for (half, full) in [(0.5, &full[0].offsets), (0.25, &full[0].offsets)] {
        let scaled = deform_of(vec![layer("deform_a", half, MixLayerMode::Additive)]);
        for (index, (scaled, full)) in scaled[0].offsets.iter().zip(full).enumerate() {
            approx(
                scaled.x,
                full.x * half,
                1e-12,
                &format!("weight {half} vertex {index} x"),
            );
            approx(
                scaled.y,
                full.y * half,
                1e-12,
                &format!("weight {half} vertex {index} y"),
            );
        }
    }

    // Two additive deform layers sum their own rest-relative offsets.
    let stacked = deform_of(vec![
        layer("deform_a", 0.5, MixLayerMode::Additive),
        layer("deform_b", 0.5, MixLayerMode::Additive),
    ]);
    assert_eq!(stacked[0].offsets[1], Vec2::new(0.5, 0.375));
    assert_eq!(stacked[0].offsets[2], Vec2::new(0.0, 0.25));
}

const DEFORM_RON: &str = r#"(
    schema_version: 3,
    name: "additive_deform",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [(
            id: "root",
            name: "Root",
            parent: None,
            rest: (translation: (x: 1.0, y: 2.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 1.0, y: 2.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            length: None,
        )],
    ),
    poses: [(
        id: "lean",
        name: "Lean",
        nodes: [(
            node: "root",
            transform: (translation: (x: 3.0, y: 2.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        )],
    )],
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("skin"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "skin",
                name: "Skin",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (
                    kind: "mesh",
                    asset: "hero_body",
                    region: None,
                    vertices: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                    uvs: [(x: 0.0, y: 0.0), (x: 1.0, y: 0.0), (x: 0.0, y: 1.0)],
                    triangles: [[0, 1, 2]],
                    bone_influences: [(bone: "root", weights: [1.0, 1.0, 1.0])],
                ),
            )],
        )],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
)"#;

fn deform_document() -> AnimDocument {
    AnimDocument::from_ron(DEFORM_RON).expect("deform fixture parses and validates")
}

/// A deform clip that offsets vertex 1 by `(x, y)` and vertex 2 by `(0, 0.25)`.
fn deform_clip(id: &str, x: f64, y: f64) -> Clip {
    Clip {
        id: id.into(),
        name: id.into(),
        duration_s: 1.0,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![],
        attachment_tracks: vec![],
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        mesh_deform_tracks: vec![MeshDeformTrack {
            attachment: "skin".into(),
            geometry: MeshGeometryBinding {
                vertices: vec![
                    Vec2::new(0.0, 0.0),
                    Vec2::new(1.0, 0.0),
                    Vec2::new(0.0, 1.0),
                ],
                triangles: vec![[0, 1, 2]],
            },
            keys: vec![MeshDeformKey {
                time_s: 0.0,
                offsets: vec![
                    MeshVertexOffset {
                        vertex: 1,
                        offset: Vec2::new(x, y),
                    },
                    MeshVertexOffset {
                        vertex: 2,
                        offset: Vec2::new(0.0, 0.25),
                    },
                ],
                interpolation: Interpolation::Linear,
            }],
        }],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    }
}
