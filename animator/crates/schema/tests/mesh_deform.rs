//! Sparse mesh deformation key tracks: encoding, compatibility and malformed
//! input.
//!
//! `Clip.mesh_deform_tracks` is additive v2 content. A track addresses one mesh
//! attachment by its document-unique id and carries sparse per-vertex offsets,
//! so the same offsets also prove that a track still addresses the mesh
//! topology it was authored against. These tests exercise encoding and
//! validation only; nothing is sampled, interpolated or skinned here.

use avengine_animator_schema::{
    AnimDocument, Attachment, AttachmentKind, ContractError, Interpolation, MeshDeformKey,
    MeshDeformTrack, MeshGeometryBinding, MeshVertexOffset, Pivot, SCHEMA_VERSION, SCHEMA_VERSION_V2,
    SCHEMA_VERSION_V3, ValidationError, Vec2,
};

/// v1 document with a plain image attachment and one keyless clip. A
/// `mesh_deform_tracks` field is absent, so this is exactly the shape old
/// documents and nonmesh wires already have.
const V1_RON: &str = r#"(
    schema_version: 1,
    name: "deform",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [(
            id: "root",
            name: "Root",
            parent: None,
            rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            length: None,
        )],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("body_image"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "body_image",
                name: "Body",
                pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                kind: (kind: "image", asset: "hero_body", region: None, size: (x: 1.0, y: 1.0)),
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
    clips: [(
        id: "idle",
        name: "Idle",
        duration_s: 2.0,
        looping: false,
        mask: None,
        events: [],
    )],
)"#;

/// v2 document whose single attachment is a four-vertex quad mesh.
const V2_MESH_RON: &str = r#"(
    schema_version: 2,
    name: "deform",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [(
            id: "root",
            name: "Root",
            parent: None,
            rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
            length: None,
        )],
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
    clips: [(
        id: "idle",
        name: "Idle",
        duration_s: 2.0,
        looping: false,
        mask: None,
        events: [],
    )],
)"#;

fn v1_document() -> AnimDocument {
    AnimDocument::from_ron(V1_RON).expect("v1 document validates")
}

fn v2_mesh_document() -> AnimDocument {
    AnimDocument::from_ron(V2_MESH_RON).expect("v2 mesh document validates")
}

/// Geometry binding matching the four-vertex quad in [`V2_MESH_RON`].
fn quad_geometry() -> MeshGeometryBinding {
    MeshGeometryBinding {
        vertices: vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(1.0, 1.0),
            Vec2::new(0.0, 1.0),
        ],
        triangles: vec![[0, 1, 2], [0, 2, 3]],
    }
}

fn offset(vertex: u16, x: f64, y: f64) -> MeshVertexOffset {
    MeshVertexOffset {
        vertex,
        offset: Vec2::new(x, y),
    }
}

fn key(time_s: f64, offsets: Vec<MeshVertexOffset>) -> MeshDeformKey {
    MeshDeformKey {
        time_s,
        offsets,
        interpolation: Interpolation::Linear,
    }
}

/// v2 mesh document whose only clip carries the supplied deform track.
fn document_with_track(track: MeshDeformTrack) -> AnimDocument {
    let mut doc = v2_mesh_document();
    doc.clips[0].mesh_deform_tracks = vec![track];
    doc
}

fn valid_track() -> MeshDeformTrack {
    MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: vec![
            key(0.0, vec![offset(0, 0.0, 0.0)]),
            key(1.0, vec![offset(0, 0.5, -0.5), offset(3, 0.25, 0.25)]),
        ],
    }
}

// ---------------------------------------------------------------- compatibility

#[test]
fn v1_document_without_deform_tracks_round_trips_without_the_field() {
    let doc = v1_document();
    doc.validate().expect("v1 document validates");

    let ron = doc.to_ron().expect("v1 document serializes");
    let json = doc.to_json().expect("v1 document serializes");
    assert!(!ron.contains("mesh_deform_tracks"), "RON: {ron}");
    assert!(!json.contains("mesh_deform_tracks"), "JSON: {json}");

    assert_eq!(AnimDocument::from_ron(&ron).expect("RON reparses"), doc);
    assert_eq!(AnimDocument::from_json(&json).expect("JSON reparses"), doc);
}

#[test]
fn v2_document_without_deform_tracks_keeps_the_old_wire_shape() {
    let doc = v2_mesh_document();
    let ron = doc.to_ron().expect("v2 document serializes");
    assert!(!ron.contains("mesh_deform_tracks"), "RON: {ron}");
    assert_eq!(AnimDocument::from_ron(&ron).expect("RON reparses"), doc);
}

#[test]
fn sparse_track_round_trips_through_ron_and_json() {
    let doc = document_with_track(valid_track());
    doc.validate().expect("sparse deform track validates");

    let ron = doc.to_ron().expect("document serializes");
    let json = doc.to_json().expect("document serializes");
    assert!(ron.contains("mesh_deform_tracks"));
    assert!(json.contains("mesh_deform_tracks"));

    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON reparses"),
        doc,
        "RON must preserve the sparse offsets exactly"
    );
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON reparses"),
        doc,
        "JSON must preserve the sparse offsets exactly"
    );
}

#[test]
fn sparse_offsets_may_name_a_subset_of_vertices() {
    let doc = document_with_track(valid_track());
    doc.validate().expect("a key may name only moving vertices");
    let track = &doc.clips[0].mesh_deform_tracks[0];
    assert_eq!(track.keys[0].offsets.len(), 1);
    assert_eq!(track.keys[1].offsets.len(), 2);
}

#[test]
fn a_key_with_no_offsets_is_a_valid_all_zero_state() {
    let doc = document_with_track(MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: vec![key(0.0, Vec::new()), key(2.0, Vec::new())],
    });
    doc.validate().expect("an empty offsets list is a zero state");
}

#[test]
fn offset_values_are_attachment_local_rig_units_not_pixels() {
    // Deformation offsets are additive in the attachment-local frame, so a
    // non-unit pixel scale must not change what the document stores.
    let mut doc = document_with_track(valid_track());
    doc.units.pixels_per_unit = 4.0;
    doc.validate().expect("scale does not rewrite offsets");
    assert_eq!(
        doc.clips[0].mesh_deform_tracks[0].keys[1].offsets[1],
        offset(3, 0.25, 0.25)
    );
}

// ------------------------------------------------------------- version gating

#[test]
fn v1_document_rejects_mesh_deform_tracks() {
    let mut doc = v1_document();
    doc.clips[0].mesh_deform_tracks = vec![MeshDeformTrack {
        attachment: "body_image".into(),
        geometry: quad_geometry(),
        keys: vec![key(0.0, vec![offset(0, 0.0, 0.0)])],
    }];
    let error = doc.validate().expect_err("v1 cannot carry deform tracks");
    assert_eq!(
        error,
        ValidationError::VersionRestricted {
            path: "clips[0].mesh_deform_tracks[0]".to_owned(),
            feature: "clip mesh_deform_tracks",
            minimum_version: SCHEMA_VERSION_V2,
            found_version: SCHEMA_VERSION,
        }
    );
    // Parsing succeeds and only validation rejects, so an old reader never
    // silently accepts deformation content that it cannot honour.
    let json = doc.to_json().expect("serializes");
    assert!(matches!(
        AnimDocument::from_json(&json),
        Err(ContractError::Validation(ValidationError::VersionRestricted { .. }))
    ));
}

// ------------------------------------------------------------- bad references

#[test]
fn unknown_attachment_is_rejected() {
    let mut track = valid_track();
    track.attachment = "missing_mesh".into();
    let error = document_with_track(track)
        .validate()
        .expect_err("unknown attachment");
    assert!(matches!(
        error,
        ValidationError::UnknownReference { kind: "attachment", .. }
    ));
}

#[test]
fn a_non_mesh_attachment_cannot_carry_deformation() {
    let mut doc = v2_mesh_document();
    doc.skins[0].slots[0].attachments[0].id = "body_image".into();
    doc.slots[0].default_attachment = Some("body_image".into());
    doc.skins[0].slots[0].attachments[0].kind = avengine_animator_schema::AttachmentKind::Image {
        asset: "hero_body".into(),
        region: None,
        size: Vec2::new(1.0, 1.0),
    };
    doc.clips[0].mesh_deform_tracks = vec![MeshDeformTrack {
        attachment: "body_image".into(),
        geometry: quad_geometry(),
        keys: vec![key(0.0, vec![offset(0, 0.0, 0.0)])],
    }];
    let error = doc.validate().expect_err("image attachment is not a mesh");
    match error {
        ValidationError::InvalidValue { path, message } => {
            assert_eq!(path, "clips[0].mesh_deform_tracks[0].attachment");
            assert!(message.contains("mesh attachment"), "{message}");
        }
        other => panic!("unexpected error: {other:?}"),
    }
}

#[test]
fn only_one_track_per_attachment_is_allowed() {
    let mut doc = document_with_track(valid_track());
    doc.clips[0]
        .mesh_deform_tracks
        .push(valid_track());
    let error = doc.validate().expect_err("duplicate track");
    assert!(matches!(
        error,
        ValidationError::DuplicateReference {
            kind: "attachment",
            ..
        }
    ));
}

#[test]
fn a_track_needs_at_least_one_key() {
    let doc = document_with_track(MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: Vec::new(),
    });
    let error = doc.validate().expect_err("empty keys");
    assert_eq!(
        error,
        ValidationError::EmptyCollection {
            path: "clips[0].mesh_deform_tracks[0].keys".to_owned(),
        }
    );
}

// ------------------------------------------------------------------ bad times

#[test]
fn key_times_must_be_strictly_increasing() {
    let doc = document_with_track(MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: vec![
            key(0.5, vec![offset(0, 0.0, 0.0)]),
            key(0.5, vec![offset(0, 1.0, 0.0)]),
        ],
    });
    let error = doc.validate().expect_err("repeated key time");
    assert!(matches!(
        error,
        ValidationError::InvalidKeys { ref path, .. } if path == "clips[0].mesh_deform_tracks[0].keys[1]"
    ));

    let doc = document_with_track(MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: vec![
            key(1.0, vec![offset(0, 0.0, 0.0)]),
            key(0.5, vec![offset(0, 1.0, 0.0)]),
        ],
    });
    let error = doc.validate().expect_err("descending key time");
    assert!(matches!(error, ValidationError::InvalidKeys { .. }));
}

#[test]
fn key_times_must_stay_inside_the_clip_range() {
    for time_s in [-0.5, 2.5] {
        let doc = document_with_track(MeshDeformTrack {
            attachment: "body_mesh".into(),
            geometry: quad_geometry(),
            keys: vec![key(time_s, vec![offset(0, 0.0, 0.0)])],
        });
        let error = doc.validate().expect_err("time outside clip");
        assert!(
            matches!(error, ValidationError::InvalidValue { .. }),
            "{time_s} produced {error:?}"
        );
    }

    let doc = document_with_track(MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: vec![key(f64::NAN, vec![offset(0, 0.0, 0.0)])],
    });
    let error = doc.validate().expect_err("non-finite time");
    assert!(matches!(error, ValidationError::InvalidNumber { .. }));
}

#[test]
fn key_interpolation_is_validated() {
    let mut track = valid_track();
    track.keys[0].interpolation = Interpolation::CubicBezier {
        control1: Vec2::new(1.5, 0.0),
        control2: Vec2::new(1.0, 1.0),
    };
    let error = document_with_track(track)
        .validate()
        .expect_err("control x outside 0..=1");
    assert!(matches!(error, ValidationError::InvalidValue { .. }));
}

// ------------------------------------------------------------ bad topology

#[test]
fn a_vertex_index_outside_the_mesh_is_incompatible_topology() {
    let doc = document_with_track(MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: vec![key(0.0, vec![offset(4, 0.0, 0.0)])],
    });
    let error = doc.validate().expect_err("index past the quad");
    match error {
        ValidationError::InvalidValue { path, message } => {
            assert_eq!(path, "clips[0].mesh_deform_tracks[0].keys[0].offsets[0].vertex");
            assert!(message.contains("outside"), "{message}");
        }
        other => panic!("unexpected error: {other:?}"),
    }
}

#[test]
fn reordered_vertex_indices_are_rejected_instead_of_sorted() {
    let doc = document_with_track(MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: vec![key(0.0, vec![offset(2, 0.0, 0.0), offset(1, 0.0, 0.0)])],
    });
    let error = doc.validate().expect_err("reordered indices");
    assert!(matches!(
        error,
        ValidationError::InvalidKeys { ref path, ref message }
            if path == "clips[0].mesh_deform_tracks[0].keys[0].offsets[1]"
                && message.contains("strictly increasing")
    ));
}

#[test]
fn duplicate_vertex_indices_are_rejected() {
    let doc = document_with_track(MeshDeformTrack {
        attachment: "body_mesh".into(),
        geometry: quad_geometry(),
        keys: vec![key(0.0, vec![offset(1, 0.0, 0.0), offset(1, 0.5, 0.5)])],
    });
    let error = doc.validate().expect_err("duplicate vertex index");
    assert!(matches!(
        error,
        ValidationError::InvalidKeys { ref path, ref message }
            if path == "clips[0].mesh_deform_tracks[0].keys[0].offsets[1]"
                && message.contains("duplicate")
    ));
}

#[test]
fn non_finite_offsets_are_rejected() {
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let doc = document_with_track(MeshDeformTrack {
            attachment: "body_mesh".into(),
            geometry: quad_geometry(),
            keys: vec![key(0.0, vec![offset(0, bad, 0.0)])],
        });
        let error = doc.validate().expect_err("non-finite offset");
        assert!(
            matches!(error, ValidationError::InvalidNumber { .. }),
            "{bad} produced {error:?}"
        );
    }
}

#[test]
fn unknown_fields_are_rejected_when_parsing() {
    let ron = V2_MESH_RON.replace(
        "        events: [],",
        "        mesh_deform_tracks: [(\n            attachment: \"body_mesh\",\n            keys: [(\n                time_s: 0.0,\n                offsets: [(vertex: 0, offset: (x: 0.0, y: 0.0), weight: 1.0)],\n            )],\n        )],\n        events: [],",
    );
    let error = AnimDocument::from_ron(&ron).expect_err("unknown offset field");
    assert!(matches!(error, ContractError::RonParse(_)), "{error:?}");
}

// ------------------------------------------------------ geometry binding

#[test]
fn track_geometry_binding_round_trips_through_ron_and_json() {
    let doc = document_with_track(valid_track());
    doc.validate().expect("binding validates");

    let ron = doc.to_ron().expect("document serializes");
    let json = doc.to_json().expect("document serializes");
    assert!(ron.contains("geometry"), "RON: {ron}");
    assert!(json.contains("\"geometry\""), "JSON: {json}");

    let reparsed_ron = AnimDocument::from_ron(&ron).expect("RON reparses");
    let reparsed_json = AnimDocument::from_json(&json).expect("JSON reparses");
    assert_eq!(reparsed_ron, doc, "RON must preserve the binding exactly");
    assert_eq!(reparsed_json, doc, "JSON must preserve the binding exactly");
    assert_eq!(
        reparsed_json.clips[0].mesh_deform_tracks[0].geometry,
        quad_geometry()
    );
}

#[test]
fn replaced_vertices_with_the_same_count_are_rejected() {
    let mut doc = document_with_track(valid_track());
    if let avengine_animator_schema::AttachmentKind::Mesh { vertices, .. } =
        &mut doc.skins[0].slots[0].attachments[0].kind
    {
        // Same vertex count, one point moved: an offset written for the old
        // rest point would now deform the wrong geometry.
        vertices[3] = Vec2::new(0.25, 1.0);
    }
    let error = doc.validate().expect_err("replaced vertex");
    match error {
        ValidationError::InvalidValue { path, message } => {
            assert_eq!(
                path,
                "clips[0].mesh_deform_tracks[0].geometry.vertices"
            );
            assert!(message.contains("replaced or reordered"), "{message}");
        }
        other => panic!("unexpected error: {other:?}"),
    }
}

#[test]
fn reordered_vertices_with_the_same_count_are_rejected() {
    let mut track = valid_track();
    track.geometry.vertices.swap(0, 2);
    let error = document_with_track(track)
        .validate()
        .expect_err("reordered vertices");
    match error {
        ValidationError::InvalidValue { path, message } => {
            assert_eq!(
                path,
                "clips[0].mesh_deform_tracks[0].geometry.vertices"
            );
            assert!(message.contains("reordered"), "{message}");
        }
        other => panic!("unexpected error: {other:?}"),
    }
}

#[test]
fn reordered_triangles_are_rejected_even_with_the_same_count() {
    let mut track = valid_track();
    track.geometry.triangles = vec![[0, 2, 3], [0, 1, 2]];
    let error = document_with_track(track)
        .validate()
        .expect_err("reordered triangles");
    match error {
        ValidationError::InvalidValue { path, message } => {
            assert_eq!(
                path,
                "clips[0].mesh_deform_tracks[0].geometry.triangles"
            );
            assert!(message.contains("reordered or retriangulated"), "{message}");
        }
        other => panic!("unexpected error: {other:?}"),
    }
}

#[test]
fn a_binding_with_an_extra_triangle_is_rejected() {
    let mut track = valid_track();
    track.geometry.triangles.push([1, 2, 3]);
    let error = document_with_track(track)
        .validate()
        .expect_err("triangle count mismatch");
    assert!(matches!(error, ValidationError::InvalidValue { .. }));
}

// ---------------------------------------------------------------- v3 linked meshes

/// v3 document whose skin carries the v2 quad plus a linked mesh that reuses
/// it under a second texture. Deform tracks are still authored against the
/// concrete source mesh, never against the link.
fn v3_linked_document() -> AnimDocument {
    let mut doc = v2_mesh_document();
    doc.schema_version = SCHEMA_VERSION_V3;
    doc.skins[0].slots[0].attachments.push(Attachment {
        id: "body_link".into(),
        name: "Body Link".to_owned(),
        pivot: Pivot::ZERO,
        kind: AttachmentKind::LinkedMesh {
            source: "body_mesh".into(),
            asset: "hero_body_alt".into(),
            region: None,
        },
    });
    doc
}

#[test]
fn v3_linked_mesh_allows_a_track_on_the_canonical_source() {
    let mut doc = v3_linked_document();
    doc.clips[0].mesh_deform_tracks = vec![valid_track()];
    doc.validate()
        .expect("a v3 link keeps source geometry addressable by deform tracks");
    let ron = doc.to_ron().expect("emit");
    let parsed = AnimDocument::from_ron(&ron).expect("reparse");
    assert_eq!(parsed.clips[0].mesh_deform_tracks[0].attachment.as_str(), "body_mesh");
}

#[test]
fn a_deform_track_cannot_address_a_linked_mesh() {
    let mut doc = v3_linked_document();
    let mut track = valid_track();
    track.attachment = "body_link".into();
    doc.clips[0].mesh_deform_tracks = vec![track];
    let error = doc.validate().expect_err("a link carries no geometry of its own");
    match error {
        ValidationError::InvalidValue { path, message } => {
            assert_eq!(path, "clips[0].mesh_deform_tracks[0].attachment");
            assert!(message.contains("mesh attachment"), "{message}");
        }
        other => panic!("unexpected error: {other:?}"),
    }
}
