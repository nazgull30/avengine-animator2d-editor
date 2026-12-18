//! Runtime resolution of linked mesh attachments.
//!
//! A `linked_mesh` attachment keeps its own identity, pivot, `asset` and
//! `region` while reusing the source mesh's vertices, UVs and bone weights. At
//! rest and under a pose the link must therefore produce exactly the source's
//! skinned positions, differ only by the target pivot, and report the canonical
//! source attachment for future deformation.

use avengine_animator_runtime::{
    CrossfadeRequest, DiscreteTrackPolicy, MeshBindingError, MixLayer, MixLayerMode, MixRequest,
    SampleRequest, crossfade_with_mesh_deform, mesh_drawables, mesh_drawables_with_deform,
    mix_with_mesh_deform, sample, skin_mesh_slot,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKey, AttachmentKind, AttachmentTrack, Clip, Interpolation,
    MeshDeformKey, MeshDeformTrack, MeshGeometryBinding, MeshVertexOffset, Pivot, Vec2,
};

const LINKED_MESH_RON: &str = r#"(
    schema_version: 3,
    name: "linked_mesh_runtime",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("root"),
                rest: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
    ),
    poses: [(
        id: "raise",
        name: "Raise",
        nodes: [(
            node: "arm",
            transform: (translation: (x: 1.0, y: 2.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        )],
    )],
    slots: [(
        id: "body",
        name: "Body",
        bone: "arm",
        layer: "base",
        default_attachment: Some("skin"),
        draw_order: 0,
    )],
    skins: [
        (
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
                        bone_influences: [
                            (bone: "root", weights: [0.5, 0.5, 1.0]),
                            (bone: "arm", weights: [0.5, 0.5, 0.0]),
                        ],
                    ),
                )],
            )],
        ),
        (
            id: "alt",
            name: "Alt",
            slots: [(
                slot: "body",
                attachments: [(
                    id: "skin_alt",
                    name: "Skin Alt",
                    pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                    kind: (
                        kind: "linked_mesh",
                        source: "skin",
                        asset: "hero_body_alt",
                        region: Some([4, 8, 16, 16]),
                    ),
                )],
            )],
        ),
    ],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
)"#;

/// Weighted positions of the shared mesh at the `raise` pose: root contributes
/// its identity skin and `arm` moves `(0, 2)`.
const RAISE_POINTS: [(f64, f64); 3] = [(1.0, 1.0), (2.0, 1.0), (1.0, 1.0)];

fn fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(LINKED_MESH_RON).expect("linked mesh fixture validates");
    // Skin switching selects a slot attachment through a discrete clip track: a
    // slot's `default_attachment` must belong to the default skin, so the shared
    // mesh is shown there and the link is selected at runtime by this clip.
    doc.clips.push(Clip {
        id: "switch_alt".into(),
        name: "Switch to Alt".into(),
        duration_s: 1.0,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![],
        attachment_tracks: vec![AttachmentTrack {
            slot: "body".into(),
            keys: vec![AttachmentKey {
                time_s: 0.0,
                attachment: Some("skin_alt".into()),
            }],
        }],
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        mesh_deform_tracks: vec![],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    });
    doc.validate().expect("clip fixture validates");
    doc
}

fn request(pose: Option<&str>, skin: &str, clip: Option<&str>) -> SampleRequest {
    SampleRequest {
        clip: clip.map(Into::into),
        pose: pose.map(Into::into),
        skin: skin.into(),
        time_s: 0.0,
    }
}

fn point_of(draw: &avengine_animator_runtime::MeshDraw, index: usize) -> (f64, f64) {
    (draw.positions[index].x, draw.positions[index].y)
}

fn link_pivot_mut(doc: &mut AnimDocument) -> &mut Pivot {
    &mut doc.skins[1].slots[0].attachments[0].pivot
}

#[test]
fn skin_switch_keeps_geometry_and_changes_only_texture() {
    let doc = fixture();
    let default_draws =
        mesh_drawables(&doc, &sample(&doc, &request(None, "default", None)).unwrap())
            .expect("default skin resolves");
    let alt_draws = mesh_drawables(
        &doc,
        &sample(&doc, &request(None, "alt", Some("switch_alt"))).unwrap(),
    )
    .expect("alt skin resolves");

    assert_eq!(default_draws.len(), 1);
    assert_eq!(alt_draws.len(), 1);
    let source = &default_draws[0];
    let link = &alt_draws[0];

    // Target identity and pivot belong to the link; geometry does not.
    assert_eq!(source.attachment, AttachmentId::from("skin"));
    assert_eq!(source.source_attachment, AttachmentId::from("skin"));
    assert_eq!(link.attachment, AttachmentId::from("skin_alt"));
    assert_eq!(link.source_attachment, AttachmentId::from("skin"));

    // Two skins, two distinct textures and regions.
    assert_eq!(source.asset.as_str(), "hero_body");
    assert_eq!(source.region, None);
    assert_eq!(link.asset.as_str(), "hero_body_alt");
    assert_eq!(link.region, Some([4, 8, 16, 16]));

    // Shared UVs, indices and rest-pose positions.
    assert_eq!(link.uvs, source.uvs);
    assert_eq!(link.indices, source.indices);
    assert_eq!(link.positions, source.positions);
    assert_eq!(link.slot, source.slot);
}

#[test]
fn weighted_link_reuses_source_weights_under_a_pose() {
    let doc = fixture();
    for (skin, clip) in [("default", None), ("alt", Some("switch_alt"))] {
        let sample = sample(&doc, &request(Some("raise"), skin, clip)).unwrap();
        let draws = mesh_drawables(&doc, &sample).unwrap();
        assert_eq!(draws.len(), 1);
        for (index, expected) in RAISE_POINTS.iter().enumerate() {
            let actual = point_of(&draws[0], index);
            assert!(
                (actual.0 - expected.0).abs() < 1e-9 && (actual.1 - expected.1).abs() < 1e-9,
                "{skin} vertex {index}: expected {expected:?}, got {actual:?}"
            );
        }
        let bound = skin_mesh_slot(&doc, &sample, &"body".into()).expect("link binds");
        assert_eq!(bound, draws[0].positions);
    }
}

#[test]
fn link_uses_its_own_pivot_on_top_of_source_geometry() {
    let mut doc = fixture();
    link_pivot_mut(&mut doc).offset = Vec2::new(3.0, 0.0);
    let sample = sample(&doc, &request(Some("raise"), "alt", Some("switch_alt"))).unwrap();
    let draws = mesh_drawables(&doc, &sample).unwrap();
    assert_eq!(draws.len(), 1);
    for (index, expected) in RAISE_POINTS.iter().enumerate() {
        let actual = point_of(&draws[0], index);
        let shifted = (expected.0 + 3.0, expected.1);
        assert!(
            (actual.0 - shifted.0).abs() < 1e-9 && (actual.1 - shifted.1).abs() < 1e-9,
            "vertex {index}: expected {shifted:?}, got {actual:?}"
        );
    }
}

#[test]
fn broken_link_reports_its_slot_and_attachment() {
    let mut doc = fixture();
    let sample = sample(&doc, &request(None, "alt", Some("switch_alt"))).unwrap();
    // Simulate an invalid edit that turns the source into a non-mesh attachment.
    doc.skins[0].slots[0].attachments[0].kind = AttachmentKind::Image {
        asset: "hero_body".into(),
        region: None,
        size: Vec2::new(1.0, 1.0),
    };
    assert_eq!(
        mesh_drawables(&doc, &sample),
        Err(MeshBindingError::BrokenLink {
            slot: "body".into(),
            attachment: "skin_alt".into(),
        })
    );
}

// --- Canonical source deformation and vertex order across skins ---------------

/// Attachment-local deformation keyed on the canonical source `skin`: vertex 1
/// moves by `(x, y)` and vertex 2 by `(0, 0.25)`. Both are inside the shared
/// geometry, so a link must reproduce them in the same vertex order.
fn deform_clip(id: &str, select: Option<&str>, x: f64, y: f64) -> Clip {
    let doc = fixture();
    let AttachmentKind::Mesh {
        vertices,
        triangles,
        ..
    } = &doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture source is a mesh");
    };
    Clip {
        id: id.into(),
        name: id.into(),
        duration_s: 1.0,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![],
        attachment_tracks: select
            .map(|attachment| {
                vec![AttachmentTrack {
                    slot: "body".into(),
                    keys: vec![AttachmentKey {
                        time_s: 0.0,
                        attachment: Some(attachment.into()),
                    }],
                }]
            })
            .unwrap_or_default(),
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        mesh_deform_tracks: vec![MeshDeformTrack {
            attachment: "skin".into(),
            geometry: MeshGeometryBinding {
                vertices: vertices.clone(),
                triangles: triangles.clone(),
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

fn document_with(clips: Vec<Clip>) -> AnimDocument {
    let mut doc = fixture();
    doc.clips.extend(clips);
    doc.validate().expect("linked deform fixture validates");
    doc
}

fn assert_points(actual: &[Vec2], expected: &[(f64, f64)], context: &str) {
    assert_eq!(actual.len(), expected.len(), "{context}: vertex count");
    for (index, (actual, expected)) in actual.iter().zip(expected).enumerate() {
        assert!(
            (actual.x - expected.0).abs() < 1e-9 && (actual.y - expected.1).abs() < 1e-9,
            "{context} vertex {index}: expected {expected:?}, got ({}, {})",
            actual.x,
            actual.y
        );
    }
}

fn occupied(positions: &[Vec2], context: &str) -> Vec<(f64, f64)> {
    assert_eq!(positions.len(), 3, "{context}: vertex count");
    positions.iter().map(|p| (p.x, p.y)).collect()
}

fn mix_request_for(skin: &str, clip: &str, weight: f64) -> MixRequest {
    MixRequest {
        pose: None,
        skin: skin.into(),
        layers: vec![MixLayer {
            clip: clip.into(),
            time_s: 0.0,
            weight,
            mode: MixLayerMode::Override,
            enabled: true,
            mask: None,
        }],
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    }
}

fn crossfade_request_for(skin: &str, from: &str, to: &str, blend: f64) -> CrossfadeRequest {
    CrossfadeRequest {
        from_clip: from.into(),
        from_time_s: 0.0,
        to_clip: to.into(),
        to_time_s: 0.0,
        blend,
        mask: None,
        pose: None,
        skin: skin.into(),
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    }
}

/// Deformed minus rest positions, which must equal the canonical source offsets
/// indexed by vertex order for every skin and sampling path.
fn deltas(rest: &[Vec2], deformed: &[Vec2], context: &str) -> Vec<(f64, f64)> {
    assert_eq!(rest.len(), deformed.len(), "{context}: vertex count");
    rest.iter()
        .zip(deformed)
        .map(|(rest, deformed)| (deformed.x - rest.x, deformed.y - rest.y))
        .collect()
}

/// Assert `(0, 0)` for vertex 0, the authored `(x, y)` for vertex 1 and the
/// authored `(0, 0.25)` for vertex 2.
fn assert_offsets(actual: &[(f64, f64)], expected: [(f64, f64); 3], context: &str) {
    assert_eq!(actual.len(), expected.len(), "{context}: vertex count");
    for (index, (actual, expected)) in actual.iter().zip(expected).enumerate() {
        assert!(
            (actual.0 - expected.0).abs() < 1e-9 && (actual.1 - expected.1).abs() < 1e-9,
            "{context} vertex {index}: expected offset {expected:?}, got {actual:?}"
        );
    }
}

#[test]
fn direct_clip_deforms_a_link_from_its_canonical_source_in_vertex_order() {
    let doc = document_with(vec![
        deform_clip("deform_source", None, 2.0, 0.5),
        deform_clip("deform_link", Some("skin_alt"), 2.0, 0.5),
    ]);
    let source_rest = mesh_drawables(&doc, &sample(&doc, &request(None, "default", None)).unwrap())
        .expect("source rest binds");
    let link_rest = mesh_drawables(
        &doc,
        &sample(&doc, &request(None, "alt", Some("switch_alt"))).unwrap(),
    )
    .expect("link rest binds");
    // Both skins share one canonical geometry, so their rest frames coincide.
    assert_eq!(source_rest[0].positions, link_rest[0].positions);

    let source = mesh_drawables(
        &doc,
        &sample(&doc, &request(None, "default", Some("deform_source"))).unwrap(),
    )
    .expect("source deforms");
    let link = mesh_drawables(
        &doc,
        &sample(&doc, &request(None, "alt", Some("deform_link"))).unwrap(),
    )
    .expect("link deforms");

    assert_eq!(source.len(), 1);
    assert_eq!(link.len(), 1);
    assert_eq!(source[0].source_attachment, AttachmentId::from("skin"));
    assert_eq!(link[0].attachment, AttachmentId::from("skin_alt"));
    // A link reports the canonical source so callers follow the same offsets.
    assert_eq!(link[0].source_attachment, AttachmentId::from("skin"));
    assert_offsets(
        &deltas(
            &source_rest[0].positions,
            &source[0].positions,
            "default skin source",
        ),
        [(0.0, 0.0), (2.0, 0.5), (0.0, 0.25)],
        "default skin source",
    );
    assert_offsets(
        &deltas(&link_rest[0].positions, &link[0].positions, "alt skin link"),
        [(0.0, 0.0), (2.0, 0.5), (0.0, 0.25)],
        "alt skin link",
    );
    // The shared surface keeps its winding and UVs on both skins.
    assert_eq!(link[0].indices, source[0].indices);
    assert_eq!(link[0].uvs, source[0].uvs);
}

#[test]
fn mix_blends_canonical_offsets_for_both_skins() {
    let doc = document_with(vec![
        deform_clip("deform_source", None, 4.0, 1.0),
        deform_clip("deform_link", Some("skin_alt"), 4.0, 1.0),
    ]);
    let (rest_sample, rest_deform) =
        mix_with_mesh_deform(&doc, &mix_request_for("alt", "switch_alt", 1.0))
            .expect("link rest mix samples");
    let link_rest = mesh_drawables_with_deform(&doc, &rest_sample, Some(&rest_deform))
        .expect("link rest binds");

    for (skin, clip) in [("default", "deform_source"), ("alt", "deform_link")] {
        let (sample, deform) = mix_with_mesh_deform(&doc, &mix_request_for(skin, clip, 1.0))
            .expect("mix samples");
        let draws = mesh_drawables_with_deform(&doc, &sample, Some(&deform))
            .expect("mix binds");
        assert_eq!(draws[0].source_attachment, AttachmentId::from("skin"));
        assert_offsets(
            &deltas(&link_rest[0].positions, &draws[0].positions, skin),
            [(0.0, 0.0), (4.0, 1.0), (0.0, 0.25)],
            &format!("mixed {skin}"),
        );
    }

    // Half weight keeps half of the canonical offset on the link, still by index.
    let (sample, deform) = mix_with_mesh_deform(&doc, &mix_request_for("alt", "deform_link", 0.5))
        .expect("half-weight mix samples");
    let draws =
        mesh_drawables_with_deform(&doc, &sample, Some(&deform)).expect("half-weight binds");
    assert_offsets(
        &deltas(&link_rest[0].positions, &draws[0].positions, "half-weight link"),
        [(0.0, 0.0), (2.0, 0.5), (0.0, 0.125)],
        "half-weight mixed link",
    );
}

#[test]
fn crossfade_blends_canonical_offsets_identically_for_source_and_link() {
    let doc = document_with(vec![
        deform_clip("fade_a_source", None, 2.0, 0.0),
        deform_clip("fade_b_source", None, 6.0, 1.0),
        deform_clip("fade_a_link", Some("skin_alt"), 2.0, 0.0),
        deform_clip("fade_b_link", Some("skin_alt"), 6.0, 1.0),
    ]);
    let (rest_sample, rest_deform) =
        crossfade_with_mesh_deform(&doc, &crossfade_request_for("alt", "switch_alt", "switch_alt", 0.0))
            .expect("link rest crossfade samples");
    let link_rest = mesh_drawables_with_deform(&doc, &rest_sample, Some(&rest_deform))
        .expect("link rest binds");

    for (blend, x, y) in [(0.0, 2.0, 0.0), (0.5, 4.0, 0.5), (1.0, 6.0, 1.0)] {
        let (source_sample, source_deform) = crossfade_with_mesh_deform(
            &doc,
            &crossfade_request_for("default", "fade_a_source", "fade_b_source", blend),
        )
        .expect("source crossfade samples");
        let (link_sample, link_deform) = crossfade_with_mesh_deform(
            &doc,
            &crossfade_request_for("alt", "fade_a_link", "fade_b_link", blend),
        )
        .expect("link crossfade samples");
        let source = mesh_drawables_with_deform(&doc, &source_sample, Some(&source_deform))
            .expect("source crossfade binds");
        let link = mesh_drawables_with_deform(&doc, &link_sample, Some(&link_deform))
            .expect("link crossfade binds");

        let link_offsets = deltas(&link_rest[0].positions, &link[0].positions, "crossfaded link");
        let source_offsets = deltas(
            &link_rest[0].positions,
            &source[0].positions,
            "crossfaded source",
        );
        assert_eq!(link[0].source_attachment, AttachmentId::from("skin"));
        assert_offsets(
            &link_offsets,
            [(0.0, 0.0), (x, y), (0.0, 0.25)],
            "crossfaded link",
        );
        // Both skins blend the canonical track to exactly the same offsets.
        assert_eq!(link_offsets, source_offsets);
    }
}

#[test]
fn detached_link_stops_following_canonical_source_offsets() {
    let mut doc = document_with(vec![
        deform_clip("deform_source", None, 2.0, 0.5),
        deform_clip("deform_link", Some("skin_alt"), 2.0, 0.5),
    ]);
    let link_rest = mesh_drawables(
        &doc,
        &sample(&doc, &request(None, "alt", Some("switch_alt"))).unwrap(),
    )
    .expect("link rest binds");
    // Detach: the link becomes an independent concrete mesh with its own copy of
    // the shared geometry, so the source track no longer reaches it.
    let AttachmentKind::Mesh {
        asset,
        region,
        vertices,
        uvs,
        triangles,
        bone_influences,
        bone_weight_locks,
        corrective_shapes,
    } = doc.skins[0].slots[0].attachments[0].kind.clone()
    else {
        panic!("fixture source is a mesh");
    };
    doc.skins[1].slots[0].attachments[0].kind = AttachmentKind::Mesh {
        asset,
        region,
        vertices,
        uvs,
        triangles,
        bone_influences,
        bone_weight_locks,
        corrective_shapes,
    };
    doc.validate().expect("detached fixture validates");

    let detached = mesh_drawables(
        &doc,
        &sample(&doc, &request(None, "alt", Some("deform_link"))).unwrap(),
    )
    .expect("detached mesh binds");
    assert_eq!(detached[0].attachment, AttachmentId::from("skin_alt"));
    assert_eq!(detached[0].source_attachment, AttachmentId::from("skin_alt"));
    assert_offsets(
        &deltas(
            &link_rest[0].positions,
            &detached[0].positions,
            "detached mesh",
        ),
        [(0.0, 0.0), (0.0, 0.0), (0.0, 0.0)],
        "detached mesh ignores the source track",
    );

    // The source keeps its own deformation, so detaching is independent.
    let source_rest = mesh_drawables(&doc, &sample(&doc, &request(None, "default", None)).unwrap())
        .expect("source rest binds");
    let source = mesh_drawables(
        &doc,
        &sample(&doc, &request(None, "default", Some("deform_source"))).unwrap(),
    )
    .expect("source still deforms");
    assert_offsets(
        &deltas(&source_rest[0].positions, &source[0].positions, "source"),
        [(0.0, 0.0), (2.0, 0.5), (0.0, 0.25)],
        "source keeps its track",
    );
}

// --- Canonical corrective shapes across a link -------------------------------

/// Give the fixture a pose that turns `arm` a full quarter turn, the arc end of
/// the corrective shape used below, so the shape is fully applied.
fn bend_pose(doc: &mut AnimDocument) {
    use avengine_animator_schema::{Pose, PoseEntry, Transform2d};
    doc.poses.push(Pose {
        id: "bend".into(),
        name: "Bend".to_owned(),
        nodes: vec![PoseEntry {
            node: "arm".into(),
            transform: Transform2d {
                translation: Vec2::new(1.0, 0.0),
                rotation_rad: std::f64::consts::FRAC_PI_2,
                scale: Vec2::new(1.0, 1.0),
                shear: Vec2::ZERO,
            },
        }],
    });
    doc.validate().expect("bend pose fixture validates");
}

/// Positions of both skins in the fixture under the `bend` pose: the source
/// skin first, then the linked skin.
fn bent_points(doc: &AnimDocument) -> [[(f64, f64); 3]; 2] {
    [("default", None), ("alt", Some("switch_alt"))].map(|(skin, clip)| {
        let sample = sample(doc, &request(Some("bend"), skin, clip)).expect("bend samples");
        let draws = mesh_drawables(doc, &sample).expect("bend binds");
        assert_eq!(draws.len(), 1);
        [
            point_of(&draws[0], 0),
            point_of(&draws[0], 1),
            point_of(&draws[0], 2),
        ]
    })
}

#[test]
fn link_applies_canonical_correctives_exactly_once() {
    use avengine_animator_schema::{CorrectiveShapeId, MeshCorrectiveShape};

    // Variant A: the canonical source carries one full-weight corrective that
    // pulls vertex 2 down by half a rig unit in attachment-local space, a shift
    // small enough to keep the rest triangle counter-clockwise.
    let mut shaped = fixture();
    bend_pose(&mut shaped);
    let AttachmentKind::Mesh {
        corrective_shapes, ..
    } = &mut shaped.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture source is a mesh");
    };
    corrective_shapes.push(MeshCorrectiveShape {
        id: CorrectiveShapeId::from("bend"),
        name: "Bend".to_owned(),
        driver: "arm".into(),
        from_deg: 0.0,
        to_deg: 90.0,
        offsets: vec![MeshVertexOffset {
            vertex: 2,
            offset: Vec2::new(0.0, -0.5),
        }],
    });
    shaped.validate().expect("shaped fixture validates");

    // Variant B: no corrective at all, but the same authored offset baked into
    // the shared rest vertex. Applying the shape once must equal this exactly.
    let mut baked = fixture();
    bend_pose(&mut baked);
    let AttachmentKind::Mesh { vertices, .. } = &mut baked.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture source is a mesh");
    };
    vertices[2].y -= 0.5;
    baked.validate().expect("baked fixture validates");

    let shaped_points = bent_points(&shaped);
    let baked_points = bent_points(&baked);
    for (skin, skin_points) in shaped_points.iter().enumerate() {
        for (index, shaped_point) in skin_points.iter().enumerate() {
            let baked_point = baked_points[skin][index];
            assert!(
                (shaped_point.0 - baked_point.0).abs() < 1e-9
                    && (shaped_point.1 - baked_point.1).abs() < 1e-9,
                "skin {skin} vertex {index}: corrective {shaped_point:?} should match  the baked vertex {baked_point:?}"
            );
        }
    }
    // Shared geometry means the link and its canonical source agree corner for
    // corner, so the shape was applied once in each skin.
    for (skin, skin_points) in shaped_points.iter().enumerate() {
        assert_eq!(*skin_points, shaped_points[0], "skin {skin} differs from the source");
    }

    // The check is not vacuous: without the shape the same pose differs.
    let mut unshaped = fixture();
    bend_pose(&mut unshaped);
    let plain_points = bent_points(&unshaped);
    assert!(
        (plain_points[0][2].0 - shaped_points[0][2].0).abs() > 1e-6
            || (plain_points[0][2].1 - shaped_points[0][2].1).abs() > 1e-6,
        "the corrective must move vertex 2: plain {:?} shaped {:?}",
        plain_points[0],
        shaped_points[0]
    );
}
