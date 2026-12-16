//! Deterministic triangle defect diagnostics over sampled mesh draws.
//!
//! Every fixture mesh is a unit square split into two counter-clockwise
//! triangles `[0, 1, 2]` and `[1, 3, 2]`: vertices `(0, 0)`, `(1, 0)`, `(0, 1)`
//! and `(1, 1)`, each authored area `0.5`. Expected areas below are derived
//! from the fixture transforms by hand, never from the runtime's own algebra.

use avengine_animator_runtime::{
    DEFAULT_MESH_MIN_AREA_RATIO, MAX_MESH_DIAGNOSTIC_ISSUES, MeshTriangleDiagnosticsError,
    MeshTriangleDiagnosticsRequest, MeshTriangleIssueKind, MeshTriangleThresholds, SampleRequest,
    diagnose_mesh_triangles, evaluate_mesh_triangles, sample, triangle_signed_area,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentKind, CorrectiveShapeId, MeshCorrectiveShape, MeshVertexOffset, Vec2,
};

/// Square mesh fixture with one root bone, an unweighted mesh and one clip.
fn simple_document(clip_body: &str) -> AnimDocument {
    let ron = format!(
        r#"(
    schema_version: 2,
    name: "mesh_triangle_diagnostics",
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
                    vertices: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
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
)"#
    );
    AnimDocument::from_ron(&ron).expect("mesh triangle fixture validates")
}

/// Two-bone fixture whose mesh is weighted `50/50` between root and arm.
const WEIGHTED_RON: &str = r#"(
    schema_version: 2,
    name: "mesh_triangle_weighted",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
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
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("root"),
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
            ),
        ],
    ),
    slots: [(
        id: "cloth",
        name: "Cloth",
        bone: "root",
        layer: "base",
        default_attachment: Some("cloth"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "cloth",
            attachments: [(
                id: "cloth",
                name: "Cloth",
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
                        (x: 1.0, y: 1.0),
                    ],
                    uvs: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                    ],
                    triangles: [[0, 1, 2], [1, 3, 2]],
                    bone_influences: [
                        (bone: "root", weights: [1.0, 0.5, 1.0, 0.5]),
                        (bone: "arm", weights: [0.0, 0.5, 0.0, 0.5]),
                    ],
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
        id: "wave",
        name: "Wave",
        duration_s: 1.0,
        looping: false,
        transform_tracks: [(
            node: "arm",
            rotation: [
                (time_s: 0.0, value: 0.0),
                (time_s: 1.0, value: 0.5),
            ],
        )],
    )],
)"#;

fn weighted_document() -> AnimDocument {
    AnimDocument::from_ron(WEIGHTED_RON).expect("weighted mesh fixture validates")
}

fn request(sample_count: u32) -> MeshTriangleDiagnosticsRequest {
    MeshTriangleDiagnosticsRequest {
        clip: "probe".into(),
        pose: None,
        skin: "default".into(),
        sample_count,
        thresholds: MeshTriangleThresholds::default(),
    }
}

#[test]
fn healthy_clip_reports_no_defects() {
    let document =
        simple_document(r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false"#);
    let report = diagnose_mesh_triangles(&document, &request(3)).expect("diagnostics run");

    assert_eq!(report.sample_count, 3);
    assert_eq!(report.samples_evaluated, 3);
    assert_eq!(report.triangle_evaluations, 6);
    assert_eq!(report.skipped_triangles, 0);
    assert_eq!(report.collapsed_evaluations, 0);
    assert_eq!(report.inverted_evaluations, 0);
    assert!(report.issues.is_empty());
    assert!(!report.truncated);
    assert_eq!(report.slots.len(), 1);
    assert_eq!(report.slots[0].triangle_count, 2);
    assert!(!report.slots[0].mirrored);
    assert_eq!(report.slots[0].orientation_undefined_samples, 0);
    assert!((report.slots[0].min_area_ratio.expect("ratio") - 1.0).abs() < 1e-12);
}

#[test]
fn flattening_scale_reports_collapsed_triangles() {
    let document = simple_document(
        r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false,
        transform_tracks: [(
            node: "root",
            scale: [
                (time_s: 0.0, value: (x: 1.0, y: 1.0)),
                (time_s: 1.0, value: (x: 1.0, y: 0.0)),
            ],
        )]"#,
    );
    // Times 0.0 (healthy) and 1.0 (flattened to a line).
    let report = diagnose_mesh_triangles(&document, &request(2)).expect("diagnostics run");

    assert_eq!(report.collapsed_evaluations, 2);
    assert_eq!(report.inverted_evaluations, 0);
    assert_eq!(report.issues.len(), 2);
    assert!(
        report
            .issues
            .iter()
            .all(|issue| issue.kind == MeshTriangleIssueKind::Collapsed)
    );
    assert_eq!(report.issues[0].triangle, 0);
    assert_eq!(report.issues[1].triangle, 1);
    assert!((report.issues[0].time_s - 1.0).abs() < 1e-12);
    assert_eq!(report.issues[0].area_ratio, None);
    assert_eq!(report.issues[0].signed_area_units2, 0.0);
    assert_eq!(report.slots[0].orientation_undefined_samples, 1);
}

#[test]
fn local_foldover_reports_one_inverted_triangle() {
    let document = simple_document(
        r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false,
        mesh_deform_tracks: [(
            attachment: "skin",
            geometry: (
                vertices: [
                    (x: 0.0, y: 0.0),
                    (x: 1.0, y: 0.0),
                    (x: 0.0, y: 1.0),
                    (x: 1.0, y: 1.0),
                ],
                triangles: [(0, 1, 2), (1, 3, 2)],
            ),
            keys: [
                (time_s: 0.0, offsets: []),
                (time_s: 1.0, offsets: [(vertex: 2, offset: (x: 0.0, y: -2.0))]),
            ],
        )]"#,
    );
    let report = diagnose_mesh_triangles(&document, &request(2)).expect("diagnostics run");

    assert_eq!(report.inverted_evaluations, 1);
    assert_eq!(report.collapsed_evaluations, 0);
    assert_eq!(report.issues.len(), 1);
    let issue = &report.issues[0];
    assert_eq!(issue.kind, MeshTriangleIssueKind::Inverted);
    assert_eq!(issue.triangle, 0);
    assert_eq!(issue.slot, "body".into());
    assert_eq!(issue.attachment, "skin".into());
    assert!((issue.time_s - 1.0).abs() < 1e-12);
    // Folded vertex 2 to (0, -1): area flips from +0.5 to -0.5.
    assert!((issue.signed_area_units2 + 0.5).abs() < 1e-12);
    assert!((issue.predicted_area_units2.expect("prediction") - 0.5).abs() < 1e-12);
    assert!((issue.area_ratio.expect("ratio") - 1.0).abs() < 1e-12);
    assert_eq!(report.slots[0].inverted_evaluations, 1);
    assert!(!report.slots[0].mirrored);
}

#[test]
fn global_mirroring_is_not_an_inversion() {
    let document = simple_document(
        r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false,
        transform_tracks: [(
            node: "root",
            scale: [(time_s: 0.0, value: (x: -1.0, y: 1.0))],
        )]"#,
    );
    let report = diagnose_mesh_triangles(&document, &request(2)).expect("diagnostics run");

    assert_eq!(report.collapsed_evaluations, 0);
    assert_eq!(report.inverted_evaluations, 0);
    assert!(report.issues.is_empty());
    assert!(report.slots[0].mirrored);
    assert!((report.slots[0].min_area_ratio.expect("ratio") - 1.0).abs() < 1e-12);

    // The evaluated draw really is mirrored: both triangles wind clockwise in
    // document space while their authored area stays positive.
    let sampled =
        sample(&document, &SampleRequest::clip("probe", "default", 1.0)).expect("sample succeeds");
    let triangles = evaluate_mesh_triangles(&document, &sampled, None).expect("evaluation");
    assert_eq!(triangles.len(), 2);
    for triangle in &triangles {
        assert!(triangle.rest_signed_area_units2 > 0.0);
        assert!(triangle.signed_area_units2 < 0.0);
        assert_eq!(triangle.orientation_sign, -1.0);
    }
    assert!((triangles[0].positions[1].x + 1.0).abs() < 1e-12);
}

#[test]
fn weighted_skinning_moves_vertices_without_defects() {
    let document = weighted_document();
    let mut request = request(3);
    request.clip = "wave".into();
    let report = diagnose_mesh_triangles(&document, &request).expect("diagnostics run");

    assert_eq!(report.triangle_evaluations, 6);
    assert_eq!(report.collapsed_evaluations, 0);
    assert_eq!(report.inverted_evaluations, 0);
    assert!(report.issues.is_empty());
    assert_eq!(report.slots[0].slot, "cloth".into());
    assert_eq!(report.slots[0].triangle_count, 2);

    // Rotating the arm by 0.5 rad blends each half-weighted vertex between the
    // rest point and the rotated point; the authored winding survives.
    let sampled =
        sample(&document, &SampleRequest::clip("wave", "default", 1.0)).expect("sample succeeds");
    let triangles = evaluate_mesh_triangles(&document, &sampled, None).expect("evaluation");
    let (sin, cos) = 0.5f64.sin_cos();
    let expected = Vec2::new(0.5 * (1.0 + cos), 0.5 * sin);
    assert!((triangles[0].positions[1].x - expected.x).abs() < 1e-12);
    assert!((triangles[0].positions[1].y - expected.y).abs() < 1e-12);
    assert!(triangles[0].signed_area_units2 > 0.0);
    assert!(triangles[1].signed_area_units2 > 0.0);
    assert!(triangles[0].predicted_area_units2.expect("prediction") > 0.0);
}

#[test]
fn sparse_deformation_leaves_untouched_vertices_at_rest() {
    let document = simple_document(
        r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false,
        mesh_deform_tracks: [(
            attachment: "skin",
            geometry: (
                vertices: [
                    (x: 0.0, y: 0.0),
                    (x: 1.0, y: 0.0),
                    (x: 0.0, y: 1.0),
                    (x: 1.0, y: 1.0),
                ],
                triangles: [(0, 1, 2), (1, 3, 2)],
            ),
            keys: [
                (time_s: 0.0, offsets: []),
                (
                    time_s: 1.0,
                    offsets: [(vertex: 1, offset: (x: 0.1, y: 0.1))],
                ),
            ],
        )]"#,
    );
    let report = diagnose_mesh_triangles(&document, &request(3)).expect("diagnostics run");
    assert!(report.issues.is_empty());
    assert_eq!(report.triangle_evaluations, 6);

    let sampled =
        sample(&document, &SampleRequest::clip("probe", "default", 1.0)).expect("sample succeeds");
    let triangles = evaluate_mesh_triangles(&document, &sampled, None).expect("evaluation");
    let first = &triangles[0];
    assert!((first.positions[0].x).abs() < 1e-12);
    assert!((first.positions[0].y).abs() < 1e-12);
    assert!((first.positions[1].x - 1.1).abs() < 1e-12);
    assert!((first.positions[1].y - 0.1).abs() < 1e-12);
    assert!((first.positions[2].x).abs() < 1e-12);
    assert!((first.positions[2].y - 1.0).abs() < 1e-12);
    // Vertex 3 is absent from both keys, so it keeps its rest point.
    assert!((triangles[1].positions[1].x - 1.0).abs() < 1e-12);
    assert!((triangles[1].positions[1].y - 1.0).abs() < 1e-12);
    assert!((triangles[1].positions[2].x).abs() < 1e-12);
    assert!((triangles[1].positions[2].y - 1.0).abs() < 1e-12);

    assert_eq!(
        triangle_signed_area(first.positions[0], first.positions[1], first.positions[2],),
        first.signed_area_units2
    );
}

#[test]
fn report_truncates_but_counts_stay_complete() {
    let document = simple_document(
        r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false,
        transform_tracks: [(
            node: "root",
            scale: [(time_s: 0.0, value: (x: 1.0, y: 0.0))],
        )]"#,
    );
    let report = diagnose_mesh_triangles(&document, &request(40)).expect("diagnostics run");

    assert_eq!(report.triangle_evaluations, 80);
    assert_eq!(report.collapsed_evaluations, 80);
    assert_eq!(report.issues.len(), MAX_MESH_DIAGNOSTIC_ISSUES);
    assert!(report.truncated);
    assert_eq!(report.slots[0].collapsed_evaluations, 80);
    assert_eq!(report.slots[0].orientation_undefined_samples, 40);
    assert!(
        report
            .issues
            .iter()
            .all(|issue| issue.kind == MeshTriangleIssueKind::Collapsed)
    );
}

#[test]
fn request_validation_rejects_invalid_input() {
    let document =
        simple_document(r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false"#);

    let mut bad = request(2);
    bad.clip = "missing".into();
    assert_eq!(
        diagnose_mesh_triangles(&document, &bad),
        Err(MeshTriangleDiagnosticsError::UnknownClip {
            clip: "missing".into()
        })
    );

    let mut bad = request(2);
    bad.skin = "missing".into();
    assert_eq!(
        diagnose_mesh_triangles(&document, &bad),
        Err(MeshTriangleDiagnosticsError::UnknownSkin {
            skin: "missing".into()
        })
    );

    let mut bad = request(2);
    bad.pose = Some("missing".into());
    assert_eq!(
        diagnose_mesh_triangles(&document, &bad),
        Err(MeshTriangleDiagnosticsError::UnknownPose {
            pose: "missing".into()
        })
    );

    let mut bad = request(0);
    bad.sample_count = 0;
    assert!(matches!(
        diagnose_mesh_triangles(&document, &bad),
        Err(MeshTriangleDiagnosticsError::InvalidSampleCount { .. })
    ));

    let mut bad = request(2);
    bad.sample_count = 4096;
    assert!(matches!(
        diagnose_mesh_triangles(&document, &bad),
        Err(MeshTriangleDiagnosticsError::InvalidSampleCount { .. })
    ));

    let mut bad = request(2);
    bad.thresholds.min_area_ratio = -1.0;
    assert!(matches!(
        diagnose_mesh_triangles(&document, &bad),
        Err(MeshTriangleDiagnosticsError::InvalidThreshold { .. })
    ));

    let mut bad = request(2);
    bad.thresholds.min_area_ratio = f64::NAN;
    assert!(matches!(
        diagnose_mesh_triangles(&document, &bad),
        Err(MeshTriangleDiagnosticsError::InvalidThreshold { .. })
    ));

    let mut bad = request(2);
    bad.thresholds.min_area_units2 = Some(f64::INFINITY);
    assert!(matches!(
        diagnose_mesh_triangles(&document, &bad),
        Err(MeshTriangleDiagnosticsError::InvalidThreshold { .. })
    ));

    assert_eq!(
        MeshTriangleThresholds::default().min_area_ratio,
        DEFAULT_MESH_MIN_AREA_RATIO
    );
}

#[test]
fn corrective_shapes_reach_triangle_diagnostics() {
    let mut document = simple_document(
        r#"id: "probe", name: "Probe", duration_s: 1.0, looping: false,
        transform_tracks: [(
            node: "root",
            rotation: [
                (time_s: 0.0, value: 0.0),
                (time_s: 1.0, value: 1.5707963267948966),
            ],
        )]"#,
    );
    // The shape is neutral at 0° and fully applied at 90°, where vertex 2 is
    // pulled from (0, 1) to (0, -1) in attachment-local space, so triangle 0
    // folds over once the root is rotated a quarter turn.
    let AttachmentKind::Mesh {
        corrective_shapes, ..
    } = &mut document.skins[0].slots[0].attachments[0].kind
    else {
        panic!("expected a mesh attachment");
    };
    corrective_shapes.push(MeshCorrectiveShape {
        id: CorrectiveShapeId::from("fold"),
        name: "Fold".to_owned(),
        driver: "root".into(),
        from_deg: 0.0,
        to_deg: 90.0,
        offsets: vec![MeshVertexOffset {
            vertex: 2,
            offset: Vec2::new(0.0, -2.0),
        }],
    });

    // The diagnostics read the same evaluated draws as a renderer, so they must
    // see the corrected geometry instead of the uncorrected rest mesh.
    let report = diagnose_mesh_triangles(&document, &request(2)).expect("diagnostics run");
    assert_eq!(report.triangle_evaluations, 4);
    assert_eq!(report.collapsed_evaluations, 0);
    assert_eq!(report.inverted_evaluations, 1);
    assert_eq!(report.issues.len(), 1);
    let issue = &report.issues[0];
    assert_eq!(issue.kind, MeshTriangleIssueKind::Inverted);
    assert_eq!(issue.triangle, 0);
    assert!((issue.time_s - 1.0).abs() < 1e-12);
    // Corrected rest corner (0, -1) rotated a quarter turn is (1, 0), so the
    // authored +0.5 area becomes -0.5 while the prediction stays 0.5.
    assert!((issue.signed_area_units2 + 0.5).abs() < 1e-12);
    assert!((issue.predicted_area_units2.expect("prediction") - 0.5).abs() < 1e-12);

    let sampled =
        sample(&document, &SampleRequest::clip("probe", "default", 1.0)).expect("sample succeeds");
    let triangles = evaluate_mesh_triangles(&document, &sampled, None).expect("evaluation");
    assert!((triangles[0].positions[2].x - 1.0).abs() < 1e-12);
    assert!((triangles[0].positions[2].y).abs() < 1e-12);

    // Without the shape the same clip is healthy, which proves the finding came
    // from the corrective and not from the rig rotation.
    if let AttachmentKind::Mesh {
        corrective_shapes, ..
    } = &mut document.skins[0].slots[0].attachments[0].kind
    {
        corrective_shapes.clear();
    }
    let clean = diagnose_mesh_triangles(&document, &request(2)).expect("diagnostics run");
    assert_eq!(clean.inverted_evaluations, 0);
    assert_eq!(clean.collapsed_evaluations, 0);
    assert!(clean.issues.is_empty());
}
