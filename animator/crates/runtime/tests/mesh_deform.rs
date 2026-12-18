//! Deterministic sparse mesh deformation sampling contract.
//!
//! `Clip.mesh_deform_tracks` holds sparse offsets in attachment-local rig units.
//! The runtime interpolates them in that frame (zero for any vertex absent from
//! a key), adds them to the rest vertices, and only then applies the pivot,
//! bone and skin transforms. Expected coordinates below are derived from the
//! fixture's simple transforms rather than from the runtime's own algebra.

use avengine_animator_runtime::{
    CrossfadeRequest, DiscreteTrackPolicy, MeshBindingError, MixLayer, MixLayerMode, MixRequest,
    Sample, SampleRequest, crossfade, crossfade_with_mesh_deform, mesh_drawables,
    mesh_drawables_with_deform, mix, mix_with_mesh_deform, sample, sample_mesh_deform_offsets,
    skin_mesh_slot, skin_mesh_slot_with_deform,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentKey, AttachmentKind, AttachmentTrack, Clip, Interpolation, Mask,
    MeshDeformKey, MeshDeformTrack, MeshGeometryBinding, MeshVertexOffset, Vec2,
};

const BASE_RON: &str = r#"(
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
        (
            id: "icon",
            name: "Icon",
            bone: "root",
            layer: "base",
            default_attachment: Some("badge"),
            draw_order: 2,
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
            (
                slot: "icon",
                attachments: [(
                    id: "badge",
                    name: "Badge",
                    pivot: (
                        offset: (x: 1.0, y: 2.0),
                        rotation_rad: 0.0,
                    ),
                    kind: (
                        kind: "image",
                        asset: "hero",
                        region: None,
                        size: (x: 2.0, y: 2.0),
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

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(BASE_RON).expect("mesh deformation fixture validates")
}

/// Attachment-local rest vertices of the tracked mesh, in array order.
fn skin_vertices(doc: &AnimDocument) -> Vec<Vec2> {
    let AttachmentKind::Mesh { vertices, .. } = &doc.skins[0].slots[0].attachments[0].kind else {
        panic!("fixture attachment is a mesh");
    };
    vertices.clone()
}

/// Geometry binding the schema requires to match the tracked mesh exactly.
fn skin_geometry(doc: &AnimDocument) -> MeshGeometryBinding {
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

fn key(time_s: f64, interpolation: Interpolation, offsets: Vec<MeshVertexOffset>) -> MeshDeformKey {
    MeshDeformKey {
        time_s,
        offsets,
        interpolation,
    }
}

fn clip_with(
    doc: &AnimDocument,
    id: &str,
    duration_s: f64,
    looping: bool,
    keys: Vec<MeshDeformKey>,
) -> Clip {
    Clip {
        id: id.into(),
        name: id.into(),
        duration_s,
        looping,
        mask: None,
        time_map: None,
        transform_tracks: vec![],
        attachment_tracks: vec![],
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        mesh_deform_tracks: vec![MeshDeformTrack {
            attachment: "skin".into(),
            geometry: skin_geometry(doc),
            keys,
        }],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    }
}

fn document_with(keys: Vec<MeshDeformKey>, duration_s: f64, looping: bool) -> AnimDocument {
    let mut doc = fixture();
    doc.clips
        .push(clip_with(&doc, "wave", duration_s, looping, keys));
    doc.validate().expect("deformation clip validates");
    doc
}

fn request(clip: &str, time_s: f64) -> SampleRequest {
    SampleRequest {
        clip: Some(clip.into()),
        pose: None,
        skin: "default".into(),
        time_s,
    }
}

fn sample_at(doc: &AnimDocument, time_s: f64) -> Sample {
    sample(doc, &request("wave", time_s)).expect("fixture samples")
}

/// Deformed document-space positions of the tracked rigid mesh at `time_s`.
fn body_positions(doc: &AnimDocument, time_s: f64) -> Vec<Vec2> {
    let sample = sample_at(doc, time_s);
    skin_mesh_slot(doc, &sample, &"body".into()).expect("tracked mesh binds")
}

fn plain_positions(doc: &AnimDocument, time_s: f64) -> Vec<Vec2> {
    let sample = sample_at(doc, time_s);
    skin_mesh_slot(doc, &sample, &"extra".into()).expect("untracked mesh binds")
}

fn assert_points(actual: &[Vec2], expected: &[(f64, f64)]) {
    assert_eq!(actual.len(), expected.len());
    for (index, (actual, (x, y))) in actual.iter().zip(expected).enumerate() {
        assert!(
            (actual.x - x).abs() < 1e-9 && (actual.y - y).abs() < 1e-9,
            "vertex {index}: expected ({x}, {y}), got {actual:?}"
        );
    }
}

fn offsets_at(doc: &AnimDocument, clip_id: &str, time_s: f64) -> Vec<Vec2> {
    let clip = doc
        .clips
        .iter()
        .find(|clip| clip.id.as_str() == clip_id)
        .unwrap();
    let mut samples = sample_mesh_deform_offsets(Some(clip), time_s);
    assert_eq!(samples.len(), 1, "one track per clip in these fixtures");
    samples.pop().unwrap().offsets
}

#[test]
fn sparse_keys_interpolate_with_zero_offsets_for_absent_vertices() {
    // Three disjoint sparse keys: only v0 moves on 0->1, only v1 on 1->2, and
    // only v2 is keyed at the end. v3 is never keyed, so it stays at rest.
    let doc = document_with(
        vec![
            key(0.0, Interpolation::Linear, vec![offset(0, 1.0, 0.0)]),
            key(1.0, Interpolation::Linear, vec![offset(1, 0.0, 2.0)]),
            key(2.0, Interpolation::Linear, vec![offset(2, 4.0, 4.0)]),
        ],
        2.0,
        false,
    );

    // Rigid, identity pivot and bone: positions are exactly vertices + offset.
    let cases = [
        (0.0, [(1.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)]),
        (0.5, [(0.5, 0.0), (1.0, 1.0), (0.0, 1.0), (2.0, 0.0)]),
        (1.0, [(0.0, 0.0), (1.0, 2.0), (0.0, 1.0), (2.0, 0.0)]),
        (1.5, [(0.0, 0.0), (1.0, 1.0), (2.0, 3.0), (2.0, 0.0)]),
        (2.0, [(0.0, 0.0), (1.0, 0.0), (4.0, 5.0), (2.0, 0.0)]),
        // Endpoints hold the first and last key outside the key range.
        (-1.0, [(1.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)]),
        (3.0, [(0.0, 0.0), (1.0, 0.0), (4.0, 5.0), (2.0, 0.0)]),
    ];
    let base = skin_vertices(&doc);
    for (time_s, expected) in cases {
        assert_points(&body_positions(&doc, time_s), &expected);
        // The resolved offset list is dense and parallel to the mesh: rest
        // vertices subtracted give the same offsets, with zeros where absent.
        let offsets = offsets_at(&doc, "wave", time_s);
        let expected_offsets: Vec<(f64, f64)> = expected
            .iter()
            .zip(&base)
            .map(|((x, y), vertex)| (x - vertex.x, y - vertex.y))
            .collect();
        assert_points(&offsets, &expected_offsets);
        assert_eq!(offsets.len(), 4);
        // v3 is absent from every key and stays exactly zero.
        assert_eq!(offsets[3], Vec2::ZERO);
    }
}

#[test]
fn stepped_segments_hold_the_left_key() {
    let doc = document_with(
        vec![
            key(0.0, Interpolation::Stepped, vec![offset(0, 5.0, 0.0)]),
            key(1.0, Interpolation::Linear, vec![offset(0, 9.0, 9.0)]),
        ],
        1.0,
        false,
    );
    assert_points(
        &body_positions(&doc, 0.0),
        &[(5.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
    assert_points(
        &body_positions(&doc, 0.999),
        &[(5.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
    assert_points(
        &body_positions(&doc, 1.0),
        &[(9.0, 9.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
}

#[test]
fn cubic_bezier_easing_matches_the_documented_solver() {
    // x control points (1/3, 2/3) keep x(s) = s, so s = u; the y control points
    // (1, 0) then give y(u) = 3u(1-u)^2 + u^3, which is 0.4375 at u = 0.25.
    let third = 1.0 / 3.0;
    let two_thirds = 2.0 / 3.0;
    let doc = document_with(
        vec![
            key(
                0.0,
                Interpolation::CubicBezier {
                    control1: Vec2::new(third, 1.0),
                    control2: Vec2::new(two_thirds, 0.0),
                },
                vec![offset(0, 0.0, 0.0)],
            ),
            key(1.0, Interpolation::Linear, vec![offset(0, 2.0, 2.0)]),
        ],
        1.0,
        false,
    );
    let eased: f64 = 3.0 * 0.25 * 0.75 * 0.75 + 0.125 * 0.125;
    assert!((eased - 0.4375).abs() < 1e-12);
    assert_points(
        &body_positions(&doc, 0.25),
        &[
            (2.0 * eased, 2.0 * eased),
            (1.0, 0.0),
            (0.0, 1.0),
            (2.0, 0.0),
        ],
    );
}

#[test]
fn looping_clip_wraps_before_interpolating() {
    let doc = document_with(
        vec![
            key(0.0, Interpolation::Linear, vec![offset(0, 1.0, 0.0)]),
            key(2.0, Interpolation::Linear, vec![offset(0, 3.0, 0.0)]),
        ],
        2.0,
        true,
    );
    // t = 2 wraps to 0, so the first key holds instead of the last.
    assert_points(
        &body_positions(&doc, 2.0),
        &[(1.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
    assert_points(
        &body_positions(&doc, 1.0),
        &[(2.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
    assert_points(
        &body_positions(&doc, 2.5),
        &[(1.5, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
    assert_eq!(offsets_at(&doc, "wave", 2.5), offsets_at(&doc, "wave", 0.5));
    // A negative time wraps into the same period as `rem_euclid`.
    assert_points(
        &body_positions(&doc, -1.5),
        &[(1.5, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
}

#[test]
fn seeking_is_pure_repeatable_and_order_independent() {
    let doc = document_with(
        vec![
            key(0.0, Interpolation::Linear, vec![offset(0, 1.0, 0.0)]),
            key(1.0, Interpolation::Linear, vec![offset(0, 3.0, 4.0)]),
        ],
        1.0,
        false,
    );
    let first = sample_at(&doc, 0.3);
    let positions = skin_mesh_slot(&doc, &first, &"body".into()).unwrap();
    // Sample other times between two seeks of the same time.
    let _ = sample_at(&doc, 0.9);
    let _ = sample_at(&doc, 0.0);
    let again = sample_at(&doc, 0.3);
    assert_eq!(first, again, "sampling must not depend on call order");
    assert_eq!(
        positions,
        skin_mesh_slot(&doc, &again, &"body".into()).unwrap()
    );
    assert_eq!(offsets_at(&doc, "wave", 0.3), offsets_at(&doc, "wave", 0.3));
    assert_eq!(
        doc,
        document_with(
            vec![
                key(0.0, Interpolation::Linear, vec![offset(0, 1.0, 0.0)]),
                key(1.0, Interpolation::Linear, vec![offset(0, 3.0, 4.0)]),
            ],
            1.0,
            false,
        )
    );
}

#[test]
fn rigid_offsets_apply_before_the_pivot_and_bone_transform() {
    let mut doc = fixture();
    // Pivot T(5, -2) * R(90deg): (x, y) -> (-y + 5, x - 2).
    doc.skins[0].slots[0].attachments[0].pivot = avengine_animator_schema::Pivot {
        offset: Vec2::new(5.0, -2.0),
        rotation_rad: std::f64::consts::FRAC_PI_2,
    };
    let clip = clip_with(
        &doc,
        "wave",
        1.0,
        false,
        vec![key(
            0.0,
            Interpolation::Linear,
            vec![offset(0, 2.0, 1.0), offset(1, 0.0, -1.0)],
        )],
    );
    doc.clips.push(clip);
    doc.validate().expect("pivot deformation fixture validates");

    // Independently: v0 local (2, 1) -> world (4, 0); v1 local (1, -1) ->
    // world (6, -1); v2 (0, 1) -> (4, -2); v3 (2, 0) -> (5, 0).
    assert_points(
        &body_positions(&doc, 0.0),
        &[(4.0, 0.0), (6.0, -1.0), (4.0, -2.0), (5.0, 0.0)],
    );
}

#[test]
fn weighted_vertices_deform_in_attachment_local_space_before_skinning() {
    let mut doc = fixture();
    // Bind rest translation (10, 0), default pose local translation (12, 0):
    // every skin matrix is T(12) * T(-10) = T(2), so a rest point (vx, vy)
    // lands at (12 + vx, vy).
    doc.skeleton.nodes[0].rest.translation = Vec2::new(10.0, 0.0);
    doc.skeleton.nodes[0].local.translation = Vec2::new(12.0, 0.0);
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = &mut doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture attachment is a mesh");
    };
    *bone_influences = vec![avengine_animator_schema::MeshBoneInfluence {
        bone: "root".into(),
        weights: vec![1.0, 1.0, 1.0, 1.0],
    }];
    let clip = clip_with(
        &doc,
        "wave",
        1.0,
        false,
        vec![key(
            0.0,
            Interpolation::Linear,
            vec![offset(0, 2.0, 1.0), offset(2, -1.0, 3.0)],
        )],
    );
    doc.clips.push(clip);
    doc.validate()
        .expect("weighted deformation fixture validates");

    // v0 = (12 + 0 + 2, 0 + 0 + 1) = (14, 1); v1 = (13, 0); v2 =
    // (12 + 0 - 1, 0 + 1 + 3) = (11, 4); v3 = (14, 0).
    assert_points(
        &body_positions(&doc, 0.0),
        &[(14.0, 1.0), (13.0, 0.0), (11.0, 4.0), (14.0, 0.0)],
    );
}

#[test]
fn non_mesh_results_and_untracked_meshes_are_unchanged() {
    let plain_doc = document_with(
        vec![
            key(0.0, Interpolation::Linear, vec![offset(0, 1.0, 0.0)]),
            key(1.0, Interpolation::Linear, vec![offset(0, 3.0, 4.0)]),
        ],
        1.0,
        false,
    );
    let mut untracked = plain_doc.clone();
    untracked.clips[0].mesh_deform_tracks.clear();
    untracked.validate().expect("clip without tracks validates");

    // Sampling output carries no deformation, so everything but mesh skinning
    // is bit-identical with and without the track.
    assert_eq!(sample_at(&plain_doc, 0.25), sample_at(&untracked, 0.25));
    assert_eq!(
        plain_positions(&plain_doc, 0.25),
        plain_positions(&untracked, 0.25)
    );
    // The non-mesh image drawable is carried through unchanged.
    for (with, without) in mesh_drawables(&plain_doc, &sample_at(&plain_doc, 0.25))
        .unwrap()
        .iter()
        .zip(mesh_drawables(&untracked, &sample_at(&untracked, 0.25)).unwrap())
    {
        if with.attachment == "badge".into() {
            assert_eq!(with, &without);
        }
        if with.slot == "extra".into() {
            assert_eq!(with.positions, without.positions);
        }
    }
    // Untracked meshes skip offsets entirely, so an unknown-slot lookup still
    // errors rather than silently deforming.
    assert_eq!(
        skin_mesh_slot(&plain_doc, &sample_at(&plain_doc, 0.25), &"missing".into()),
        Err(MeshBindingError::UnknownSlot {
            slot: "missing".into()
        })
    );
    // Without a clip nothing is deformed at all.
    assert!(sample_mesh_deform_offsets(None, 0.25).is_empty());
}

fn one_shot_clip(doc: &AnimDocument, id: &str, x: f64, y: f64) -> Clip {
    clip_with(
        doc,
        id,
        1.0,
        false,
        vec![key(0.0, Interpolation::Linear, vec![offset(0, x, y)])],
    )
}

fn crossfade_request(from_clip: &str, to_clip: &str, blend: f64) -> CrossfadeRequest {
    CrossfadeRequest {
        from_clip: from_clip.into(),
        from_time_s: 0.0,
        to_clip: to_clip.into(),
        to_time_s: 0.0,
        blend,
        mask: None,
        pose: None,
        skin: "default".into(),
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    }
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

fn body_override_positions(
    doc: &AnimDocument,
    deform: &[avengine_animator_runtime::MeshDeformOverride],
    sample: &Sample,
) -> Vec<Vec2> {
    skin_mesh_slot_with_deform(doc, sample, &"body".into(), Some(deform))
        .expect("overridden mesh binds")
}

#[test]
fn crossfade_endpoints_and_midpoint_blend_sparse_mesh_offsets() {
    let mut doc = fixture();
    doc.clips.push(one_shot_clip(&doc, "a", 2.0, 0.0));
    doc.clips.push(one_shot_clip(&doc, "b", 6.0, 1.0));
    doc.validate()
        .expect("crossfade deformation fixture validates");

    // Independently: v0 = vertex (0, 0) + blended offset; other vertices keep
    // their rest coordinates because they are absent from every key.
    for (blend, expected_x, expected_y) in [(0.0, 2.0, 0.0), (0.5, 4.0, 0.5), (1.0, 6.0, 1.0)] {
        let (sample, deform) =
            crossfade_with_mesh_deform(&doc, &crossfade_request("a", "b", blend))
                .expect("crossfade samples");
        assert_points(
            &body_override_positions(&doc, &deform, &sample),
            &[(expected_x, expected_y), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
        );
        // A composed sample has `clip: None`, so the binding pass alone leaves
        // the rest mesh: offsets come exactly once from the layer blend above.
        assert_points(
            &skin_mesh_slot(&doc, &sample, &"body".into()).unwrap(),
            &[(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
        );
        assert_eq!(
            crossfade(&doc, &crossfade_request("a", "b", blend)).unwrap(),
            sample
        );
    }
}

#[test]
fn missing_track_in_one_clip_only_fades_the_other_offsets() {
    let mut doc = fixture();
    doc.clips.push(one_shot_clip(&doc, "a", 4.0, 2.0));
    let mut untracked = one_shot_clip(&doc, "b", 0.0, 0.0);
    untracked.mesh_deform_tracks.clear();
    doc.clips.push(untracked);
    doc.validate().expect("missing-track fixture validates");

    // `b` contributes nothing, so the additive half weight fades `a`'s offset.
    let (sample, deform) =
        crossfade_with_mesh_deform(&doc, &crossfade_request("a", "b", 0.5)).unwrap();
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(2.0, 1.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
    // The endpoint selecting the untracked clip has no deformation at all.
    let (sample, deform) =
        crossfade_with_mesh_deform(&doc, &crossfade_request("a", "b", 1.0)).unwrap();
    assert!(deform.is_empty());
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
    // A quarter-weight additive layer keeps only a quarter of its track.
    let (sample, deform) = mix_with_mesh_deform(
        &doc,
        &mix_request(vec![layer("a", 0.25, MixLayerMode::Additive, None)]),
    )
    .unwrap();
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(1.0, 0.5), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
}

#[test]
fn masked_layers_do_not_contribute_mesh_offsets() {
    let mut doc = fixture();
    doc.clips.push(one_shot_clip(&doc, "a", 2.0, 0.0));
    doc.clips.push(one_shot_clip(&doc, "b", 6.0, 0.0));
    doc.masks.push(Mask {
        id: "excluding_body".into(),
        name: "Excluding body".into(),
        nodes: vec![],
        slots: vec!["body".into()],
        invert: true,
    });
    doc.validate()
        .expect("masked deformation fixture validates");

    // Both crossfade layers are masked away from the slot, so no track applies.
    let mut request = crossfade_request("a", "b", 0.5);
    request.mask = Some("excluding_body".into());
    let (sample, deform) = crossfade_with_mesh_deform(&doc, &request).unwrap();
    assert!(deform.is_empty());
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );

    // Only the second override layer is masked, so the first still applies.
    let (sample, deform) = mix_with_mesh_deform(
        &doc,
        &mix_request(vec![
            layer("a", 1.0, MixLayerMode::Override, None),
            layer("b", 1.0, MixLayerMode::Override, Some("excluding_body")),
        ]),
    )
    .unwrap();
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(2.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );

    // The clip's own mask is intersected exactly like the layer mask.
    let mut masked_clip = one_shot_clip(&doc, "c", 9.0, 9.0);
    masked_clip.mask = Some("excluding_body".into());
    doc.clips.push(masked_clip);
    doc.validate().expect("clip mask fixture validates");
    let (sample, deform) = mix_with_mesh_deform(
        &doc,
        &mix_request(vec![layer("c", 1.0, MixLayerMode::Override, None)]),
    )
    .unwrap();
    assert!(deform.is_empty());
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
}

#[test]
fn weighted_geometry_receives_blended_offsets_before_skinning() {
    let mut doc = fixture();
    doc.skeleton.nodes[0].rest.translation = Vec2::new(10.0, 0.0);
    doc.skeleton.nodes[0].local.translation = Vec2::new(12.0, 0.0);
    let AttachmentKind::Mesh {
        bone_influences, ..
    } = &mut doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture attachment is a mesh");
    };
    *bone_influences = vec![avengine_animator_schema::MeshBoneInfluence {
        bone: "root".into(),
        weights: vec![1.0, 1.0, 1.0, 1.0],
    }];
    doc.clips.push(one_shot_clip(&doc, "a", 2.0, 1.0));
    doc.clips.push(one_shot_clip(&doc, "b", 4.0, 3.0));
    doc.validate().expect("weighted mix fixture validates");

    // Skin matrix is T(2); midpoint offset is (3, 2), so v0 = (12+0+3, 0+0+2)
    // and v1 = (12+1, 0) with no offset at all.
    let (sample, deform) =
        crossfade_with_mesh_deform(&doc, &crossfade_request("a", "b", 0.5)).unwrap();
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(15.0, 2.0), (13.0, 0.0), (12.0, 1.0), (14.0, 0.0)],
    );
    let (sample, deform) =
        crossfade_with_mesh_deform(&doc, &crossfade_request("a", "b", 0.0)).unwrap();
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(14.0, 1.0), (13.0, 0.0), (12.0, 1.0), (14.0, 0.0)],
    );
}

#[test]
fn layer_attachment_selection_gates_its_deform_track() {
    let mut doc = fixture();
    // Same vertices under a second attachment so the resolved slot is a real
    // mesh while the layer's deformation track addresses the other one.
    let mut alternate = doc.skins[0].slots[0].attachments[0].clone();
    alternate.id = "skin_b".into();
    alternate.name = "Skin B".into();
    doc.skins[0].slots[0].attachments.push(alternate);
    let mut selecting = one_shot_clip(&doc, "selecting", 9.0, 9.0);
    selecting.attachment_tracks.push(AttachmentTrack {
        slot: "body".into(),
        keys: vec![AttachmentKey {
            time_s: 0.0,
            attachment: Some("skin_b".into()),
        }],
    });
    doc.clips.push(selecting);
    doc.validate()
        .expect("attachment selection fixture validates");

    // The layer selects `skin_b`, so its `skin` deform track is not part of the
    // resolved attachment and must not leak into the new geometry.
    let (sample, deform) = mix_with_mesh_deform(
        &doc,
        &mix_request(vec![layer("selecting", 1.0, MixLayerMode::Override, None)]),
    )
    .unwrap();
    assert_eq!(
        sample.slots[0].attachment_id.as_ref().map(|id| id.as_str()),
        Some("skin_b")
    );
    assert!(deform.is_empty());
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );

    // A single full-weight layer with no attachment track resolves `skin` and
    // applies the same offsets ordinary sampling uses.
    let mut plain = one_shot_clip(&doc, "plain", 3.0, 4.0);
    plain.attachment_tracks.clear();
    doc.clips.push(plain);
    doc.validate().expect("plain mix fixture validates");
    let (sample, deform) = mix_with_mesh_deform(
        &doc,
        &mix_request(vec![layer("plain", 1.0, MixLayerMode::Override, None)]),
    )
    .unwrap();
    assert_points(
        &body_override_positions(&doc, &deform, &sample),
        &[(3.0, 4.0), (1.0, 0.0), (0.0, 1.0), (2.0, 0.0)],
    );
    // The single-clip path and the composed path agree for this clip.
    let single_tracked =
        skin_mesh_slot(&doc, &sample_named(&doc, "plain", 0.0), &"body".into()).unwrap();
    assert_eq!(
        single_tracked,
        body_override_positions(&doc, &deform, &sample)
    );
}

fn sample_named(doc: &AnimDocument, clip: &str, time_s: f64) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: Some(clip.into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("fixture samples")
}

#[test]
fn mix_mesh_deform_keeps_non_mesh_drawables_and_double_application_away() {
    let mut doc = fixture();
    // `sample_at` resolves the fixture's `wave` clip, so name this one `wave`.
    doc.clips.push(one_shot_clip(&doc, "wave", 2.0, 0.0));
    doc.validate().expect("fixture validates");
    let (sample, deform) = mix_with_mesh_deform(
        &doc,
        &mix_request(vec![layer("wave", 1.0, MixLayerMode::Override, None)]),
    )
    .unwrap();
    let with = mesh_drawables_with_deform(&doc, &sample, Some(&deform)).unwrap();
    let without = mesh_drawables(&doc, &sample).unwrap();
    assert_eq!(with.len(), without.len());
    // Non-mesh drawables (the image icon) are skipped by both and the untracked
    // extra mesh keeps exactly its previous positions.
    for (with, without) in with.iter().zip(&without) {
        if with.slot == "extra".into() {
            assert_eq!(with.positions, without.positions);
        }
    }
    assert!(with.iter().all(|mesh| mesh.attachment != "badge".into()));
    // The body mesh is deformed exactly once by the override.
    assert_eq!(with[0].positions[0], Vec2::new(2.0, 0.0));
    assert_eq!(without[0].positions[0], Vec2::ZERO);
    // `mix` and `crossfade` keep returning the same Sample without deformation.
    assert_eq!(
        mix(
            &doc,
            &mix_request(vec![layer("wave", 1.0, MixLayerMode::Override, None)])
        )
        .unwrap(),
        sample
    );
}
