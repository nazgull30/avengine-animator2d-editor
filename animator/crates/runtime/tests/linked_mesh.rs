//! Runtime resolution of linked mesh attachments.
//!
//! A `linked_mesh` attachment keeps its own identity, pivot, `asset` and
//! `region` while reusing the source mesh's vertices, UVs and bone weights. At
//! rest and under a pose the link must therefore produce exactly the source's
//! skinned positions, differ only by the target pivot, and report the canonical
//! source attachment for future deformation.

use avengine_animator_runtime::{
    MeshBindingError, SampleRequest, mesh_drawables, sample, skin_mesh_slot,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentId, AttachmentKey, AttachmentKind, AttachmentTrack, Clip, Pivot, Vec2,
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
