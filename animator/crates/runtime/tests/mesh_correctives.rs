//! Pose-driven corrective mesh shape sampling.
//!
//! A corrective is a sparse attachment-local offset set on the mesh attachment,
//! blended by one driver bone's sampled **local** rotation over a directed
//! degree arc. The fixture is a rigid quad on an identity root bone, so a
//! deformed document-space vertex is exactly `rest vertex + keyed offset +
//! blended corrective offset` and every expected number below is derived from
//! the documented blend formula rather than from the runtime.
//!
//! Blend contract under test:
//! `span = rem_euclid(to_deg - from_deg, 360)`,
//! `progress = rem_euclid(driver_deg - from_deg, 360) / span`,
//! `weight = 0` outside the arc and `smoothstep(progress)` inside it.

use avengine_animator_runtime::{
    MeshDeformOverride, Sample, SampleRequest, corrective_shape_weight_deg, mesh_drawables, sample,
    skin_mesh_slot, skin_mesh_slot_with_deform,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentKind, Clip, CorrectiveShapeId, Interpolation, MeshCorrectiveShape,
    MeshDeformKey, MeshDeformTrack, MeshGeometryBinding, MeshVertexOffset, NodeId, Vec2,
};

/// v2 quad mesh on the identity `root` bone plus an unused `arm` child bone
/// that only drives correctives.
const BASE_RON: &str = r#"(
    schema_version: 2,
    name: "correctives",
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
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
        ],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("body_mesh"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "body_mesh",
                name: "Body",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (
                    kind: "mesh",
                    asset: "hero_body",
                    region: None,
                    vertices: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 1.0, y: 1.0),
                        (x: 0.0, y: 1.0),
                    ],
                    uvs: [
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 0.0),
                    ],
                    triangles: [[0, 1, 2], [0, 2, 3]],
                ),
            )],
        )],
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

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(BASE_RON).expect("corrective fixture validates")
}

fn mesh_vertices(doc: &AnimDocument) -> Vec<Vec2> {
    let AttachmentKind::Mesh { vertices, .. } = &doc.skins[0].slots[0].attachments[0].kind else {
        panic!("fixture attachment is a mesh");
    };
    vertices.clone()
}

fn mesh_geometry(doc: &AnimDocument) -> MeshGeometryBinding {
    let AttachmentKind::Mesh {
        vertices,
        triangles,
        ..
    } = &doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture attachment is a mesh");
    };
    MeshGeometryBinding {
        vertices: vertices.clone(),
        triangles: triangles.clone(),
    }
}

fn offset(vertex: u16, x: f64, y: f64) -> MeshVertexOffset {
    MeshVertexOffset {
        vertex,
        offset: Vec2::new(x, y),
    }
}

fn shape(
    id: &str,
    from_deg: f64,
    to_deg: f64,
    offsets: Vec<MeshVertexOffset>,
) -> MeshCorrectiveShape {
    MeshCorrectiveShape {
        id: CorrectiveShapeId::new(id),
        name: id.to_owned(),
        driver: NodeId::from("arm"),
        from_deg,
        to_deg,
        offsets,
    }
}

/// Fixture with one 0..90 degree corrective that moves vertex 0 by `(10, 0)`,
/// the arm bone driven to `driver_deg`, and no clip.
fn document(driver_deg: f64) -> AnimDocument {
    let mut doc = fixture();
    match &mut doc.skins[0].slots[0].attachments[0].kind {
        AttachmentKind::Mesh {
            corrective_shapes, ..
        } => {
            *corrective_shapes = vec![shape("elbow", 0.0, 90.0, vec![offset(0, 10.0, 0.0)])];
        }
        other => panic!("fixture attachment is a mesh, got {other:?}"),
    }
    for node in &mut doc.skeleton.nodes {
        if node.id.as_str() == "arm" {
            node.local.rotation_rad = driver_deg.to_radians();
        }
    }
    doc.validate().expect("corrective document validates");
    doc
}

fn request(clip: Option<&str>, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: clip.map(Into::into),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn sample_without_clip(doc: &AnimDocument) -> Sample {
    sample(doc, &request(None, 0.0)).expect("fixture samples")
}

/// Document-space vertices of the corrective mesh for one driver angle.
fn positions_at(driver_deg: f64) -> Vec<Vec2> {
    let doc = document(driver_deg);
    let sample = sample_without_clip(&doc);
    skin_mesh_slot(&doc, &sample, &"body".into()).expect("mesh binds")
}

fn assert_roughly(actual: Vec2, expected: Vec2) {
    assert!(
        (actual.x - expected.x).abs() < 1e-9 && (actual.y - expected.y).abs() < 1e-9,
        "expected ({}, {}), got ({}, {})",
        expected.x,
        expected.y,
        actual.x,
        actual.y
    );
}

fn clip_with_keyed_offset(doc: &AnimDocument) -> Clip {
    Clip {
        id: "wave".into(),
        name: "Wave".into(),
        duration_s: 2.0,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![],
        attachment_tracks: vec![],
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        mesh_deform_tracks: vec![MeshDeformTrack {
            attachment: "body_mesh".into(),
            geometry: mesh_geometry(doc),
            keys: vec![MeshDeformKey {
                time_s: 0.0,
                offsets: vec![offset(0, 1.0, 0.0)],
                interpolation: Interpolation::Linear,
            }],
        }],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    }
}

// ---------------------------------------------------------------- blending

#[test]
fn the_start_of_the_arc_is_exactly_neutral() {
    let vertices = mesh_vertices(&document(0.0));
    let positions = positions_at(0.0);
    for (index, vertex) in vertices.iter().enumerate() {
        assert_eq!(
            positions[index], *vertex,
            "vertex {index} must be untouched"
        );
    }
}

#[test]
fn the_arc_midpoint_applies_half_of_the_correction() {
    // smoothstep(0.5) == 0.5
    let positions = positions_at(45.0);
    assert_roughly(positions[0], Vec2::new(5.0, 0.0));
    assert_roughly(positions[1], Vec2::new(1.0, 0.0));
}

#[test]
fn the_end_of_the_arc_applies_the_full_correction() {
    let positions = positions_at(90.0);
    assert_roughly(positions[0], Vec2::new(10.0, 0.0));
    assert_roughly(positions[3], Vec2::new(0.0, 1.0));
}

#[test]
fn angles_outside_the_arc_are_neutral_on_both_sides() {
    for driver_deg in [-10.0, 135.0, 300.0] {
        let positions = positions_at(driver_deg);
        assert_roughly(positions[0], Vec2::new(0.0, 0.0));
    }
}

#[test]
fn a_wrapping_arc_blends_through_the_half_turn() {
    let mut doc = document(0.0);
    match &mut doc.skins[0].slots[0].attachments[0].kind {
        AttachmentKind::Mesh {
            corrective_shapes, ..
        } => {
            // A 20 degree arc from 170 to -170, crossing the +-180 seam.
            *corrective_shapes = vec![shape("seam", 170.0, -170.0, vec![offset(0, 10.0, 0.0)])];
        }
        other => panic!("fixture attachment is a mesh, got {other:?}"),
    }
    doc.validate().expect("wrapping corrective validates");

    let positions = |deg: f64| {
        let mut doc = doc.clone();
        for node in &mut doc.skeleton.nodes {
            if node.id.as_str() == "arm" {
                node.local.rotation_rad = deg.to_radians();
            }
        }
        let sample = sample_without_clip(&doc);
        skin_mesh_slot(&doc, &sample, &"body".into()).expect("mesh binds")
    };

    // 175 degrees is a quarter of the arc: smoothstep(0.25) == 0.15625.
    assert_roughly(positions(175.0)[0], Vec2::new(1.5625, 0.0));
    // 180 degrees is the arc midpoint: smoothstep(0.5) == 0.5.
    assert_roughly(positions(180.0)[0], Vec2::new(5.0, 0.0));
    // 190 and -170 are both the far end of the arc.
    assert_roughly(positions(190.0)[0], Vec2::new(10.0, 0.0));
    assert_roughly(positions(-170.0)[0], Vec2::new(10.0, 0.0));
    // 160 degrees is just outside the arc, on the near side.
    assert_roughly(positions(160.0)[0], Vec2::new(0.0, 0.0));
}

#[test]
fn the_weight_helper_matches_the_sampled_blend() {
    assert_eq!(corrective_shape_weight_deg(0.0, 0.0, 90.0), 0.0);
    assert_eq!(corrective_shape_weight_deg(90.0, 0.0, 90.0), 1.0);
    assert_eq!(corrective_shape_weight_deg(-10.0, 0.0, 90.0), 0.0);
    assert_eq!(corrective_shape_weight_deg(45.0, 0.0, 90.0), 0.5);
    assert_eq!(corrective_shape_weight_deg(180.0, 170.0, -170.0), 0.5);
    assert_eq!(corrective_shape_weight_deg(10.0, 170.0, -170.0), 0.0);
    assert_eq!(corrective_shape_weight_deg(f64::NAN, 0.0, 90.0), 0.0);
    assert_eq!(corrective_shape_weight_deg(10.0, 90.0, 90.0), 0.0);
}

// ------------------------------------------ combination with keyed deform

#[test]
fn keyed_deformation_and_correctives_add_exactly_once() {
    let mut doc = document(45.0);
    doc.clips.push(clip_with_keyed_offset(&doc));
    doc.validate()
        .expect("keyed deformation document validates");

    let sample = sample(&doc, &request(Some("wave"), 1.0)).expect("fixture samples");
    let positions = skin_mesh_slot(&doc, &sample, &"body".into()).expect("mesh binds");
    // Rest (0, 0) + keyed (1, 0) + half of the corrective (5, 0).
    assert_roughly(positions[0], Vec2::new(6.0, 0.0));

    let drawables = mesh_drawables(&doc, &sample).expect("drawables resolve");
    assert_roughly(drawables[0].positions[0], Vec2::new(6.0, 0.0));
}

#[test]
fn an_explicit_deform_override_replaces_keyed_offsets_but_keeps_correctives_once() {
    let mut doc = document(45.0);
    doc.clips.push(clip_with_keyed_offset(&doc));
    doc.validate()
        .expect("keyed deformation document validates");

    let sample = sample(&doc, &request(Some("wave"), 1.0)).expect("fixture samples");
    // A composed sample already blended its layers: the override is the whole
    // keyed contribution, so the corrective must still be added only once.
    let overrides = [MeshDeformOverride {
        slot: "body".into(),
        offsets: vec![Vec2::new(2.0, 0.0), Vec2::ZERO, Vec2::ZERO, Vec2::ZERO],
    }];
    let positions = skin_mesh_slot_with_deform(&doc, &sample, &"body".into(), Some(&overrides))
        .expect("mesh binds");
    assert_roughly(positions[0], Vec2::new(7.0, 0.0));
}

#[test]
fn overlapping_correctives_add_independently_of_order() {
    let mut doc = document(90.0);
    match &mut doc.skins[0].slots[0].attachments[0].kind {
        AttachmentKind::Mesh {
            corrective_shapes, ..
        } => {
            *corrective_shapes = vec![
                shape("first", 0.0, 90.0, vec![offset(0, 10.0, 0.0)]),
                shape("second", 0.0, 90.0, vec![offset(0, 0.0, 4.0)]),
            ];
        }
        other => panic!("fixture attachment is a mesh, got {other:?}"),
    }
    doc.validate().expect("two correctives validate");
    let sample = sample_without_clip(&doc);
    let positions = skin_mesh_slot(&doc, &sample, &"body".into()).expect("mesh binds");
    assert_roughly(positions[0], Vec2::new(10.0, 4.0));
}
