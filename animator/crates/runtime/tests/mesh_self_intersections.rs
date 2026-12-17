//! Deterministic self-intersection findings for posed mesh draws.
//!
//! Every region expectation is derived by hand from the triangle vertices, not
//! from the runtime's clipping helpers.

use avengine_animator_runtime::{
    mesh_self_intersections, sample, MeshSelfIntersectionOptions, SampleRequest,
};
use avengine_animator_schema::{AnimDocument, Vec2};

const PROBE_BODY: &str = r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false"#;

fn format_vertices(vertices: &[(f64, f64)]) -> String {
    vertices
        .iter()
        .map(|(x, y)| format!("(x: {x:?}, y: {y:?})"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn format_uvs(vertices: &[(f64, f64)]) -> String {
    (0..vertices.len())
        .map(|index| {
            let u = f64::from(u8::try_from(index % 2).expect("parity fits"));
            let v = f64::from(u8::try_from((index / 2) % 2).expect("parity fits"));
            format!("(x: {u:.1}, y: {v:.1})")
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn format_triangles(triangles: &[[u16; 3]]) -> String {
    triangles
        .iter()
        .map(|[a, b, c]| format!("[{a}, {b}, {c}]"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn single_slot_document(
    vertices: &[(f64, f64)],
    triangles: &[[u16; 3]],
    clip_body: &str,
) -> AnimDocument {
    let ron = format!(
        r#"(
    schema_version: 2,
    name: "mesh_self_intersections",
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
                pivot: (
                    offset: (x: 0.0, y: 0.0),
                    rotation_rad: 0.0,
                ),
                kind: (
                    kind: "mesh",
                    asset: "hero",
                    region: None,
                    vertices: [{}],
                    uvs: [{}],
                    triangles: [{}],
                    bone_influences: [],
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
    clips: [({clip_body})],
)"#,
        format_vertices(vertices),
        format_uvs(vertices),
        format_triangles(triangles),
    );
    AnimDocument::from_ron(&ron).expect("single-slot mesh fixture validates")
}

fn two_slot_document(
    body_vertices: &[(f64, f64)],
    body_triangles: &[[u16; 3]],
    arm_vertices: &[(f64, f64)],
    arm_triangles: &[[u16; 3]],
) -> AnimDocument {
    let ron = format!(
        r#"(
    schema_version: 2,
    name: "mesh_self_intersections_slots",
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
            default_attachment: Some("body_skin"),
            draw_order: 0,
        ),
        (
            id: "arm",
            name: "Arm",
            bone: "root",
            layer: "base",
            default_attachment: Some("arm_skin"),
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
                    id: "body_skin",
                    name: "Body Skin",
                    pivot: (
                        offset: (x: 0.0, y: 0.0),
                        rotation_rad: 0.0,
                    ),
                    kind: (
                        kind: "mesh",
                        asset: "hero",
                        region: None,
                        vertices: [{}],
                        uvs: [{}],
                        triangles: [{}],
                        bone_influences: [],
                    ),
                )],
            ),
            (
                slot: "arm",
                attachments: [(
                    id: "arm_skin",
                    name: "Arm Skin",
                    pivot: (
                        offset: (x: 0.0, y: 0.0),
                        rotation_rad: 0.0,
                    ),
                    kind: (
                        kind: "mesh",
                        asset: "hero",
                        region: None,
                        vertices: [{}],
                        uvs: [{}],
                        triangles: [{}],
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
    clips: [({PROBE_BODY})],
)"#,
        format_vertices(body_vertices),
        format_uvs(body_vertices),
        format_triangles(body_triangles),
        format_vertices(arm_vertices),
        format_uvs(arm_vertices),
        format_triangles(arm_triangles),
    );
    AnimDocument::from_ron(&ron).expect("two-slot mesh fixture validates")
}

fn probe_sample(document: &AnimDocument, time_s: f64) -> avengine_animator_runtime::Sample {
    sample(
        document,
        &SampleRequest {
            clip: Some("probe".into()),
            pose: None,
            skin: "default".into(),
            time_s,
        },
    )
    .expect("probe samples")
}

fn findings(
    document: &AnimDocument,
    options: &MeshSelfIntersectionOptions,
) -> Vec<avengine_animator_runtime::MeshSelfIntersection> {
    let sample = probe_sample(document, 0.0);
    mesh_self_intersections(document, &sample, None, options).expect("intersections evaluate")
}

fn assert_close(actual: Vec2, expected: Vec2) {
    assert!(
        (actual.x - expected.x).abs() < 1e-9 && (actual.y - expected.y).abs() < 1e-9,
        "expected ({}, {}), got ({}, {})",
        expected.x,
        expected.y,
        actual.x,
        actual.y
    );
}

/// Two disconnected triangles; the smaller second triangle overlaps the first
/// corner at `(0.5, 0.5)`, leaving the exact triangle intersection
/// `(0.5, 0.5)`, `(1.5, 0.5)`, `(0.5, 1.5)` of area `0.5`.
fn overlapping_document() -> AnimDocument {
    single_slot_document(
        &[
            (0.0, 0.0),
            (2.0, 0.0),
            (0.0, 2.0),
            (0.5, 0.5),
            (3.5, 0.5),
            (0.5, 3.5),
        ],
        &[[0, 1, 2], [3, 4, 5]],
        PROBE_BODY,
    )
}

#[test]
fn true_intersection_reports_highlight_region() {
    let document = overlapping_document();
    let findings = findings(&document, &MeshSelfIntersectionOptions::default());

    assert_eq!(findings.len(), 1);
    let finding = &findings[0];
    assert_eq!(finding.first.slot, "body".into());
    assert_eq!(finding.first.attachment, "skin".into());
    assert_eq!(finding.first.triangle, 0);
    assert_eq!(finding.first.vertices, [0, 1, 2]);
    assert_eq!(finding.second.triangle, 1);
    assert_eq!(finding.second.vertices, [3, 4, 5]);
    assert!((finding.overlap_area_units2 - 0.5).abs() < 1e-9);
    assert_eq!(finding.region.len(), 3);
    assert_close(finding.region[0], Vec2::new(0.5, 0.5));
    assert_close(finding.region[1], Vec2::new(1.5, 0.5));
    assert_close(finding.region[2], Vec2::new(0.5, 1.5));
}

#[test]
fn folded_adjacent_triangles_still_report_positive_overlap() {
    let document = single_slot_document(
        &[(0.0, 0.0), (4.0, 0.0), (0.0, 4.0), (4.0, 2.0), (2.0, 4.0)],
        &[[0, 1, 2], [0, 3, 4]],
        PROBE_BODY,
    );
    let findings = findings(&document, &MeshSelfIntersectionOptions::default());

    assert_eq!(findings.len(), 1);
    let finding = &findings[0];
    assert_eq!(finding.first.vertices, [0, 1, 2]);
    assert_eq!(finding.second.vertices, [0, 3, 4]);
    assert!((finding.overlap_area_units2 - 8.0 / 3.0).abs() < 1e-9);
    assert_eq!(finding.region.len(), 3);
    assert_close(finding.region[0], Vec2::new(0.0, 0.0));
    assert_close(finding.region[1], Vec2::new(8.0 / 3.0, 4.0 / 3.0));
    assert_close(finding.region[2], Vec2::new(4.0 / 3.0, 8.0 / 3.0));
}

#[test]
fn shared_edges_and_vertices_are_not_positive_area_overlaps() {
    let shared_edge = single_slot_document(
        &[(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0)],
        &[[0, 1, 2], [1, 3, 2]],
        PROBE_BODY,
    );
    assert!(findings(&shared_edge, &MeshSelfIntersectionOptions::default()).is_empty());

    // Two triangles in separate slots meeting only at the origin.
    let shared_vertex = two_slot_document(
        &[(0.0, 0.0), (1.0, 0.0), (0.0, 1.0)],
        &[[0, 1, 2]],
        &[(0.0, 0.0), (2.0, 0.0), (0.0, -2.0)],
        &[[0, 2, 1]],
    );
    assert!(findings(&shared_vertex, &MeshSelfIntersectionOptions::default()).is_empty());
}

#[test]
fn exact_boundary_contact_and_degenerate_triangles_are_ignored() {
    // Distinct indices at identical coordinates touch along the top edge of
    // the square and share no interior area.
    let touching_edge = single_slot_document(
        &[
            (0.0, 0.0),
            (1.0, 0.0),
            (0.0, 1.0),
            (1.0, 1.0),
            (0.0, 1.0),
            (1.0, 1.0),
            (0.5, 2.0),
        ],
        &[[0, 1, 2], [1, 3, 2], [4, 5, 6]],
        PROBE_BODY,
    );
    assert!(findings(&touching_edge, &MeshSelfIntersectionOptions::default()).is_empty());

    // A posed flattening scale collapses both triangles onto a line. Their
    // zero-area geometry must neither panic nor produce an overlap region.
    let flattened = single_slot_document(
        &[
            (0.0, 0.0),
            (2.0, 0.0),
            (0.0, 2.0),
            (0.5, 0.5),
            (3.5, 0.5),
            (0.5, 3.5),
        ],
        &[[0, 1, 2], [3, 4, 5]],
        r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false,
        transform_tracks: [(
            node: "root",
            scale: [(time_s: 0.0, value: (x: 1.0, y: 0.0))],
        )]"#,
    );
    let sample = probe_sample(&flattened, 0.0);
    let found = mesh_self_intersections(
        &flattened,
        &sample,
        None,
        &MeshSelfIntersectionOptions::default(),
    )
    .expect("degenerate geometry evaluates");
    assert!(found.is_empty());
}

#[test]
fn separated_triangles_and_near_touching_gap_report_nothing() {
    let separated = single_slot_document(
        &[
            (0.0, 0.0),
            (1.0, 0.0),
            (0.0, 1.0),
            (3.0, 3.0),
            (4.0, 3.0),
            (3.0, 4.0),
        ],
        &[[0, 1, 2], [3, 4, 5]],
        PROBE_BODY,
    );
    assert!(findings(&separated, &MeshSelfIntersectionOptions::default()).is_empty());

    // The second triangle stops 1e-6 above the first hypotenuse x + y = 2.
    let gap = 1e-6;
    let near_touch = single_slot_document(
        &[
            (0.0, 0.0),
            (2.0, 0.0),
            (0.0, 2.0),
            (0.0, 2.0),
            (2.0, 0.0),
            (1.0, 1.0 + gap),
        ],
        &[[0, 1, 2], [3, 4, 5]],
        PROBE_BODY,
    );
    assert!(findings(&near_touch, &MeshSelfIntersectionOptions::default()).is_empty());
}

#[test]
fn permitted_slot_and_attachment_pairs_are_excluded() {
    let document = two_slot_document(
        &[(0.0, 0.0), (2.0, 0.0), (0.0, 2.0)],
        &[[0, 1, 2]],
        &[(0.5, 0.5), (3.5, 0.5), (0.5, 3.5)],
        &[[0, 1, 2]],
    );
    let default_findings = findings(&document, &MeshSelfIntersectionOptions::default());
    assert_eq!(default_findings.len(), 1);
    assert_eq!(default_findings[0].first.slot, "body".into());
    assert_eq!(default_findings[0].second.slot, "arm".into());

    let permitted_slots = MeshSelfIntersectionOptions {
        permitted_slot_pairs: vec![["arm".into(), "body".into()]],
        permitted_attachment_pairs: Vec::new(),
    };
    assert!(findings(&document, &permitted_slots).is_empty());

    let permitted_attachments = MeshSelfIntersectionOptions {
        permitted_slot_pairs: Vec::new(),
        permitted_attachment_pairs: vec![["arm_skin".into(), "body_skin".into()]],
    };
    assert!(findings(&document, &permitted_attachments).is_empty());

    let unrelated = MeshSelfIntersectionOptions {
        permitted_slot_pairs: vec![["arm".into(), "other".into()]],
        permitted_attachment_pairs: vec![["body_skin".into(), "other".into()]],
    };
    assert_eq!(findings(&document, &unrelated).len(), 1);
}

#[test]
fn posed_scale_transform_moves_the_highlight_region() {
    let document = single_slot_document(
        &[
            (0.0, 0.0),
            (2.0, 0.0),
            (0.0, 2.0),
            (0.5, 0.5),
            (3.5, 0.5),
            (0.5, 3.5),
        ],
        &[[0, 1, 2], [3, 4, 5]],
        r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false,
        transform_tracks: [(
            node: "root",
            scale: [(time_s: 0.0, value: (x: 2.0, y: 2.0))],
        )]"#,
    );
    let options = MeshSelfIntersectionOptions::default();
    let sample = probe_sample(&document, 0.0);
    let findings = mesh_self_intersections(&document, &sample, None, &options).expect("evaluate");

    assert_eq!(findings.len(), 1);
    let finding = &findings[0];
    // Uniform scale 2 doubles coordinates and multiplies area by 4.
    assert!((finding.overlap_area_units2 - 2.0).abs() < 1e-9);
    assert_close(finding.region[0], Vec2::new(1.0, 1.0));
    assert_close(finding.region[1], Vec2::new(3.0, 1.0));
    assert_close(finding.region[2], Vec2::new(1.0, 3.0));
}

#[test]
fn cyclic_triangle_order_and_repeated_calls_are_deterministic() {
    let normal = overlapping_document();
    let rotated = single_slot_document(
        &[
            (0.0, 0.0),
            (2.0, 0.0),
            (0.0, 2.0),
            (0.5, 0.5),
            (3.5, 0.5),
            (0.5, 3.5),
        ],
        &[[0, 1, 2], [4, 5, 3]],
        PROBE_BODY,
    );
    let options = MeshSelfIntersectionOptions::default();
    let first = findings(&normal, &options);
    let second = findings(&normal, &options);
    let reordered = findings(&rotated, &options);

    assert_eq!(first, second);
    assert_eq!(first.len(), 1);
    assert_eq!(reordered.len(), 1);
    assert_eq!(first[0].region, reordered[0].region);
    assert!((first[0].overlap_area_units2 - reordered[0].overlap_area_units2).abs() < 1e-9);
}
