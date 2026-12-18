//! Mask influence over layered mixing and single-clip sampling.
//!
//! These checks pin the contract that a mask only removes the channels, slots
//! and geometry it excludes: every unmasked node keeps its exact base channel
//! values, an upper layer that a mask excludes cannot disturb a lower layer,
//! and a disabled layer restores the base pose unchanged. Requests saved before
//! `MixLayer::mask` / `MixLayer::enabled` existed keep mixing every layer.
//!
//! Expected values are derived from the fixtures' simple transforms rather
//! than from the runtime's own algebra.

use avengine_animator_runtime::{
    mix, mix_with_mesh_deform, sample, skin_mesh_slot, skin_mesh_slot_with_deform,
    DiscreteTrackPolicy, MixLayer, MixLayerMode, MixRequest, NodeSample, Sample, SampleRequest,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentKind, Clip, Interpolation, Mask, MeshDeformKey, MeshDeformTrack,
    MeshGeometryBinding, MeshVertexOffset, NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
};

const RIG_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

const MESH_RON: &str = r#"(
    schema_version: 2,
    name: "mesh_deform",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [(
            id: "root",
            name: "Root",
            parent: None,
            rest: (
                translation: (x: 0.0, y: 0.0),
                rotation_rad: 0.0,
                scale: (x: 1.0, y: 1.0),
            ),
            local: (
                translation: (x: 0.0, y: 0.0),
                rotation_rad: 0.0,
                scale: (x: 1.0, y: 1.0),
            ),
            length: None,
        )],
    ),
    slots: [
        (
            id: "body",
            name: "Body",
            bone: "root",
            layer: "base",
            default_attachment: Some("skin"),
            draw_order: 0,
        ),
        (
            id: "extra",
            name: "Extra",
            bone: "root",
            layer: "base",
            default_attachment: Some("plain"),
            draw_order: 1,
        ),
    ],
    skins: [(
        id: "default",
        name: "Default",
        slots: [
            (
                slot: "body",
                attachments: [(
                    id: "skin",
                    name: "Skin",
                    pivot: (
                        offset: (x: 0.0, y: 0.0),
                        rotation_rad: 0.0,
                    ),
                    kind: (
                        kind: "mesh",
                        asset: "hero",
                        region: None,
                        vertices: [
                            (x: 0.0, y: 0.0),
                            (x: 1.0, y: 0.0),
                            (x: 0.0, y: 1.0),
                            (x: 2.0, y: 0.0),
                        ],
                        uvs: [
                            (x: 0.0, y: 0.0),
                            (x: 1.0, y: 0.0),
                            (x: 0.0, y: 1.0),
                            (x: 1.0, y: 1.0),
                        ],
                        triangles: [[0, 1, 2], [1, 3, 2]],
                        bone_influences: [],
                    ),
                )],
            ),
            (
                slot: "extra",
                attachments: [(
                    id: "plain",
                    name: "Plain",
                    pivot: (
                        offset: (x: 0.0, y: 0.0),
                        rotation_rad: 0.0,
                    ),
                    kind: (
                        kind: "mesh",
                        asset: "hero",
                        region: None,
                        vertices: [
                            (x: 0.0, y: 0.0),
                            (x: 1.0, y: 0.0),
                            (x: 0.0, y: 1.0),
                        ],
                        uvs: [
                            (x: 0.0, y: 0.0),
                            (x: 1.0, y: 0.0),
                            (x: 0.0, y: 1.0),
                        ],
                        triangles: [[0, 1, 2]],
                        bone_influences: [],
                    ),
                )],
            ),
        ],
    )],
    default_skin: "default",
    layers: [(
        id: "base",
        name: "Base",
        visible: true,
        locked: false,
        mask: None,
    )],
)"#;

fn rig() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(RIG_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    doc.validate().expect("disabled constraints validate");
    doc
}

fn mesh_rig() -> AnimDocument {
    AnimDocument::from_ron(MESH_RON).expect("mesh fixture parses and validates")
}

fn mix_request(layers: Vec<MixLayer>) -> MixRequest {
    MixRequest {
        pose: None,
        skin: "default".into(),
        layers,
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    }
}

fn layer(clip: &str, weight: f64, mode: MixLayerMode, mask: Option<&str>) -> MixLayer {
    MixLayer {
        clip: clip.into(),
        time_s: 0.0,
        weight,
        mode,
        enabled: true,
        mask: mask.map(Into::into),
    }
}

fn node<'a>(sample: &'a Sample, id: &str) -> &'a NodeSample {
    sample
        .nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .expect("node present")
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

/// One clip track per node, keyed at both ends with the same scalar value.
fn track(
    node: &str,
    translation: Option<(f64, f64)>,
    rotation_rad: Option<f64>,
    scale: Option<(f64, f64)>,
) -> NodeTransformTrack {
    let vec2_keys = |value: Option<(f64, f64)>| {
        value
            .map(|(x, y)| {
                [0.0, 1.0]
                    .into_iter()
                    .map(|time_s| Vec2Key {
                        time_s,
                        value: Vec2::new(x, y),
                        interpolation: Interpolation::Linear,
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    NodeTransformTrack {
        node: node.into(),
        translation: vec2_keys(translation),
        rotation: rotation_rad
            .map(|value| {
                [0.0, 1.0]
                    .into_iter()
                    .map(|time_s| ScalarKey {
                        time_s,
                        value,
                        interpolation: Interpolation::Linear,
                    })
                    .collect()
            })
            .unwrap_or_default(),
        scale: vec2_keys(scale),
        shear: Vec::new(),
    }
}

fn add_track(doc: &mut AnimDocument, clip_id: &str, track: NodeTransformTrack) {
    let clip = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == clip_id)
        .expect("clip exists");
    clip.transform_tracks.push(track);
}

fn node_mask(id: &str, nodes: &[&str], invert: bool) -> Mask {
    Mask {
        id: id.into(),
        name: id.into(),
        nodes: nodes.iter().map(|node| (*node).into()).collect(),
        slots: vec![],
        invert,
    }
}

fn slot_mask(id: &str, slots: &[&str], invert: bool) -> Mask {
    Mask {
        id: id.into(),
        name: id.into(),
        nodes: vec![],
        slots: slots.iter().map(|slot| (*slot).into()).collect(),
        invert,
    }
}

fn base_with_pose(doc: &AnimDocument, pose: &str) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: None,
            pose: Some(pose.into()),
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("base pose samples")
}

fn body_geometry(doc: &AnimDocument) -> MeshGeometryBinding {
    match &doc.skins[0].slots[0].attachments[0].kind {
        AttachmentKind::Mesh {
            vertices,
            triangles,
            ..
        } => MeshGeometryBinding {
            vertices: vertices.clone(),
            triangles: triangles.clone(),
        },
        _ => panic!("body attachment is a mesh"),
    }
}

fn deform_clip(doc: &AnimDocument, id: &str, x: f64, y: f64) -> Clip {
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
            geometry: body_geometry(doc),
            keys: vec![MeshDeformKey {
                time_s: 0.0,
                offsets: vec![MeshVertexOffset {
                    vertex: 0,
                    offset: Vec2::new(x, y),
                }],
                interpolation: Interpolation::Linear,
            }],
        }],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    }
}

fn slot_vertices(doc: &AnimDocument, sample: &Sample, slot: &str) -> Vec<Vec2> {
    skin_mesh_slot(doc, sample, &slot.into()).expect("mesh slot binds")
}

fn rest_vertices() -> Vec<Vec2> {
    vec![
        Vec2::new(0.0, 0.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(0.0, 1.0),
        Vec2::new(2.0, 0.0),
    ]
}

// ---------------------------------------------------------------------------
// Node masks over one layer
// ---------------------------------------------------------------------------

#[test]
fn node_mask_preserves_every_unmasked_base_channel_exactly() {
    let mut doc = rig();
    add_empty_clip(&mut doc, "a");
    // The clip keys every channel of body and root translation.
    add_track(
        &mut doc,
        "a",
        track("body", Some((4.0, 5.0)), Some(3.0), Some((7.0, 8.0))),
    );
    add_track(&mut doc, "a", track("root", Some((9.0, 9.0)), None, None));
    doc.masks.push(node_mask("body_only", &["body"], false));
    doc.validate().expect("masked clip validates");

    let base = base_with_pose(&doc, "aim");
    let masked = mix(
        &doc,
        &MixRequest {
            pose: Some("aim".into()),
            ..mix_request(vec![layer(
                "a",
                1.0,
                MixLayerMode::Override,
                Some("body_only"),
            )])
        },
    )
    .expect("masked mix samples");

    // The allowed node takes every keyed channel.
    assert_eq!(node(&masked, "body").local.translation, Vec2::new(4.0, 5.0));
    assert_eq!(node(&masked, "body").local.rotation_rad, 3.0);
    assert_eq!(node(&masked, "body").local.scale, Vec2::new(7.0, 8.0));
    // Excluded and unkeyed nodes keep their base pose channels exactly.
    assert_eq!(node(&masked, "root").local, node(&base, "root").local);
    assert_eq!(node(&masked, "arm").local, node(&base, "arm").local);
    assert_eq!(
        node(&masked, "ik_target").local,
        node(&base, "ik_target").local
    );
}

#[test]
fn every_layer_mode_preserves_masked_out_nodes_and_only_shifts_allowed_ones() {
    let mut doc = rig();
    add_empty_clip(&mut doc, "a");
    add_track(&mut doc, "a", track("body", Some((4.0, 5.0)), None, None));
    add_track(&mut doc, "a", track("root", Some((9.0, 9.0)), None, None));
    doc.masks.push(node_mask("body_only", &["body"], false));
    doc.validate().expect("masked clip validates");

    let base = base_with_pose(&doc, "aim");
    for mode in [MixLayerMode::Override, MixLayerMode::Additive] {
        for weight in [0.25, 1.0] {
            let mixed = mix(
                &doc,
                &MixRequest {
                    pose: Some("aim".into()),
                    ..mix_request(vec![layer("a", weight, mode, Some("body_only"))])
                },
            )
            .expect("masked mix samples");
            assert_eq!(
                node(&mixed, "root").local,
                node(&base, "root").local,
                "{mode:?} at weight {weight} leaked into the masked-out root"
            );
            assert_eq!(node(&mixed, "arm").local, node(&base, "arm").local);
            // The allowed node blends (4, 5) over its base (0, 1.5) in both
            // modes because the running value starts at the base.
            assert!(
                (node(&mixed, "body").local.translation.y - (1.5 + 3.5 * weight)).abs() <= 1e-12
            );
        }
    }
}

#[test]
fn inverted_node_mask_animates_only_the_excluded_nodes() {
    let mut doc = rig();
    add_empty_clip(&mut doc, "a");
    add_track(&mut doc, "a", track("body", Some((4.0, 5.0)), None, None));
    add_track(&mut doc, "a", track("root", Some((9.0, 9.0)), None, None));
    doc.masks.push(node_mask("body_only", &["body"], true));
    doc.validate().expect("inverted mask validates");

    let base = base_with_pose(&doc, "aim");
    let mixed = mix(
        &doc,
        &MixRequest {
            pose: Some("aim".into()),
            ..mix_request(vec![layer(
                "a",
                1.0,
                MixLayerMode::Override,
                Some("body_only"),
            )])
        },
    )
    .expect("inverted mask mix samples");
    assert_eq!(node(&mixed, "body").local, node(&base, "body").local);
    assert_eq!(node(&mixed, "root").local.translation, Vec2::new(9.0, 9.0));
}

// ---------------------------------------------------------------------------
// Multiple, disabled and legacy layers
// ---------------------------------------------------------------------------

#[test]
fn masked_upper_layer_keeps_the_lower_layer_channels_exactly() {
    let mut doc = rig();
    add_empty_clip(&mut doc, "a");
    add_track(
        &mut doc,
        "a",
        track("body", Some((4.0, 5.0)), Some(2.0), None),
    );
    add_empty_clip(&mut doc, "b");
    add_track(
        &mut doc,
        "b",
        track("body", Some((40.0, 50.0)), Some(20.0), None),
    );
    add_track(&mut doc, "b", track("root", Some((9.0, 9.0)), None, None));
    doc.masks.push(node_mask("no_body", &["body"], true));
    doc.validate().expect("two-layer mask fixture validates");

    let lower = mix(
        &doc,
        &mix_request(vec![layer("a", 0.5, MixLayerMode::Override, None)]),
    )
    .expect("lower layer samples");
    let stacked = mix(
        &doc,
        &mix_request(vec![
            layer("a", 0.5, MixLayerMode::Override, None),
            layer("b", 1.0, MixLayerMode::Override, Some("no_body")),
        ]),
    )
    .expect("two-layer mix samples");

    // Layer b excludes body entirely, so every body channel is layer a's.
    assert_eq!(node(&stacked, "body").local, node(&lower, "body").local);
    // Root is outside the mask of b and has no track in a, so b moves it.
    assert_eq!(
        node(&stacked, "root").local.translation,
        Vec2::new(9.0, 9.0)
    );
}

#[test]
fn disabled_masked_layer_restores_the_base_pose() {
    let mut doc = rig();
    add_empty_clip(&mut doc, "a");
    add_track(
        &mut doc,
        "a",
        track("body", Some((4.0, 5.0)), Some(2.0), None),
    );
    add_track(&mut doc, "a", track("root", Some((9.0, 9.0)), None, None));
    doc.masks.push(node_mask("body_only", &["body"], false));
    doc.validate().expect("disabled layer fixture validates");

    let base = base_with_pose(&doc, "aim");
    let mut disabled = layer("a", 1.0, MixLayerMode::Override, Some("body_only"));
    disabled.enabled = false;
    let mixed = mix(
        &doc,
        &MixRequest {
            pose: Some("aim".into()),
            ..mix_request(vec![disabled])
        },
    )
    .expect("disabled layer mix samples");
    for id in ["root", "body", "arm", "ik_target"] {
        assert_eq!(node(&mixed, id).local, node(&base, id).local);
    }
}

#[test]
fn legacy_layers_without_mask_or_enabled_fields_mix_every_channel() {
    let mut doc = rig();
    add_empty_clip(&mut doc, "a");
    add_track(&mut doc, "a", track("body", Some((4.0, 5.0)), None, None));
    add_track(&mut doc, "a", track("root", Some((9.0, 9.0)), None, None));
    doc.validate().expect("unmasked clip validates");

    // A request stored before the mask and enabled fields existed.
    let legacy: MixLayer =
        serde_json::from_str(r#"{"clip":"a","time_s":0.0,"weight":1.0,"mode":"override"}"#)
            .expect("legacy layer parses");
    assert_eq!(legacy.mask, None);
    assert!(legacy.enabled);

    let unmasked = mix(
        &doc,
        &mix_request(vec![layer("a", 1.0, MixLayerMode::Override, None)]),
    )
    .expect("unmasked mix samples");
    let restored = mix(&doc, &mix_request(vec![legacy])).expect("legacy mix samples");
    assert_eq!(restored, unmasked);
    assert_eq!(
        node(&restored, "root").local.translation,
        Vec2::new(9.0, 9.0)
    );
}

// ---------------------------------------------------------------------------
// Slot masks over mesh deformation in both sampling paths
// ---------------------------------------------------------------------------

#[test]
fn clip_mask_excludes_mesh_deformation_in_single_clip_and_layer_paths() {
    let mut doc = mesh_rig();
    doc.masks.push(slot_mask("no_body", &["body"], true));
    let mut clip = deform_clip(&doc, "masked", 3.0, 4.0);
    clip.mask = Some("no_body".into());
    doc.clips.push(clip);
    doc.validate()
        .expect("masked deformation fixture validates");

    let single = sample(
        &doc,
        &SampleRequest {
            clip: Some("masked".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("single clip samples");
    assert_eq!(
        slot_vertices(&doc, &single, "body"),
        rest_vertices(),
        "a clip mask excluding the slot removed its deformation from the clip"
    );

    let (composed, deform) = mix_with_mesh_deform(
        &doc,
        &mix_request(vec![layer("masked", 1.0, MixLayerMode::Override, None)]),
    )
    .expect("masked layer mix samples");
    assert!(deform.is_empty());
    assert_eq!(
        skin_mesh_slot_with_deform(&doc, &composed, &"body".into(), Some(&deform))
            .expect("composed mesh binds"),
        rest_vertices()
    );
}

#[test]
fn clip_mask_that_admits_the_slot_deforms_it_in_both_paths() {
    let mut doc = mesh_rig();
    doc.masks.push(slot_mask("body_only", &["body"], false));
    let mut clip = deform_clip(&doc, "masked", 3.0, 4.0);
    clip.mask = Some("body_only".into());
    doc.clips.push(clip);
    doc.validate().expect("admitting mask fixture validates");

    let single = sample(
        &doc,
        &SampleRequest {
            clip: Some("masked".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .expect("single clip samples");
    let deformed = vec![
        Vec2::new(3.0, 4.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(0.0, 1.0),
        Vec2::new(2.0, 0.0),
    ];
    assert_eq!(slot_vertices(&doc, &single, "body"), deformed);

    let (composed, deform) = mix_with_mesh_deform(
        &doc,
        &mix_request(vec![layer("masked", 1.0, MixLayerMode::Override, None)]),
    )
    .expect("admitting layer mix samples");
    assert_eq!(
        skin_mesh_slot_with_deform(&doc, &composed, &"body".into(), Some(&deform))
            .expect("composed mesh binds"),
        deformed
    );
}
