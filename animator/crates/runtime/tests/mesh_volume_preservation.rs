//! Volume-preservation measurements for a synthetic weighted reference bend.
//!
//! The fixture is a straight bar, one unit long and 0.25 thick, weighted
//! between an identity `root` bone and an `upper` bone that bends about the
//! joint at `(0.5, 0)`. Eleven cross-sections sit at `x = 0.0, 0.1, ... 1.0`,
//! each with a top and a bottom vertex, and the upper-bone weight follows a
//! smoothstep over `x in [0.2, 0.8]`:
//!
//! ```text
//! w(x) = smoothstep((x - 0.2) / 0.6) = 3t^2 - 2t^3
//! ```
//!
//! so `w = 0` at `x <= 0.2`, `w = 0.5` at the joint, and `w = 1` at `x >= 0.8`.
//! Every cross-section keeps its two vertices' weights, so each vertex is skinned
//! by the documented rest-pose blend
//!
//! ```text
//! p = j + M(w) * (v - j)          M(w) = (1 - w) I + w R(theta)
//! ```
//!
//! where `j = (0.5, 0)` and `theta` is the sampled `upper` local rotation; the
//! rig's rest and pose translations are both `(0.5, 0)`, so the skin map of
//! `upper` is exactly a rotation about `j` and `root` contributes identity.
//! Expected positions and areas below are derived from that hand formula, never
//! from the runtime's own algebra.
//!
//! Two silhouettes are compared at each bend angle:
//!
//! - **uncorrected**, the sampled weighted mesh with no deformation track;
//! - **corrected**, the same mesh with one authored sparse deformation key whose
//!   per-vertex offsets put every cross-section back on its bind thickness. The
//!   reference silhouette rotates each cross-section about the joint by its own
//!   weighted angle,
//!   `r(v) = j + R(w * theta) * (v - j)`, which is what a rotation-blended skin
//!   map would produce. The authored offset is the exact attachment-local
//!   pre-skin solution `M(w)^-1 * (r(v) - j) - (v - j)`.
//!
//! These are regression measurements of the existing sampling and sparse
//! deformation contract, not a correction algorithm: a pose-driven correction is
//! implemented separately and must not be inferred from these numbers. See the
//! crate README for the measured table, tolerances and limitations.

use avengine_animator_runtime::{
    diagnose_mesh_triangles, evaluate_mesh_triangles, sample, skin_mesh_slot, triangle_signed_area,
    MeshTriangleDiagnosticsRequest, MeshTriangleThresholds, Sample, SampleRequest,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentKind, Clip, Interpolation, MeshDeformKey, MeshDeformTrack,
    MeshGeometryBinding, MeshVertexOffset, Vec2,
};

/// Bar length: cross-sections every 0.1 from 0.0 to 1.0.
const COLUMN_XS: [f64; 11] = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
/// Half the bind cross-section height: the bar is 0.25 thick.
const HALF_THICKNESS: f64 = 0.125;
/// Joint of the two bones, in document and attachment-local units.
const JOINT_X: f64 = 0.5;
/// Number of vertices (two per column) and triangles (two per bay).
const VERTEX_COUNT: usize = COLUMN_XS.len() * 2;
const TRIANGLE_COUNT: usize = (COLUMN_XS.len() - 1) * 2;
/// Bind area of every triangle and of the whole bar.
const REST_TRIANGLE_AREA: f64 = 0.012_5;
const REST_TOTAL_AREA: f64 = 0.25;
/// Angles evaluated by every silhouette test, in degrees.
const ANGLES_DEG: [f64; 4] = [30.0, 60.0, 90.0, 120.0];
/// Upper weight of the column exactly at the joint.
const JOINT_COLUMN: usize = 5;

fn smoothstep(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Authored upper-bone weight of the column at `x`.
fn weight_at_x(x: f64) -> f64 {
    smoothstep((x - 0.2) / 0.6)
}

/// Upper-bone weight of vertex `index`, from the column the vertex belongs to.
fn weight(index: usize) -> f64 {
    weight_at_x(COLUMN_XS[index / 2])
}

fn rest_vertex(index: usize) -> Vec2 {
    let x = COLUMN_XS[index / 2];
    let y = if index.is_multiple_of(2) {
        HALF_THICKNESS
    } else {
        -HALF_THICKNESS
    };
    Vec2::new(x, y)
}

/// Counter-clockwise triangle list of the bar; both triangles of a bay have
/// bind area `REST_TRIANGLE_AREA`.
fn rest_triangles() -> Vec<[u16; 3]> {
    let mut triangles = Vec::with_capacity(TRIANGLE_COUNT);
    for column in 0..COLUMN_XS.len() - 1 {
        let top_left = (column * 2) as u16;
        let bottom_left = top_left + 1;
        let top_right = top_left + 2;
        let bottom_right = top_left + 3;
        triangles.push([top_left, bottom_left, bottom_right]);
        triangles.push([top_left, bottom_right, top_right]);
    }
    triangles
}

/// The fixture as authored RON; geometry and weights are generated from the
/// tables above so the document and the hand-derived expectations share one
/// source of truth for the *inputs* only.
fn fixture_ron() -> String {
    let mut vertices = String::new();
    let mut uvs = String::new();
    let mut root_weights = String::new();
    let mut upper_weights = String::new();
    for index in 0..VERTEX_COUNT {
        let vertex = rest_vertex(index);
        vertices.push_str(&format!("(x: {:?}, y: {:?}),\n", vertex.x, vertex.y));
        let v = (vertex.y + HALF_THICKNESS) / (2.0 * HALF_THICKNESS);
        uvs.push_str(&format!("(x: {:?}, y: {v:?}),\n", vertex.x));
        let w = weight(index);
        root_weights.push_str(&format!("{:?},", 1.0 - w));
        upper_weights.push_str(&format!("{w:?},"));
    }
    let triangles = rest_triangles()
        .iter()
        .map(|t| format!("[{}, {}, {}],", t[0], t[1], t[2]))
        .collect::<String>();
    format!(
        r#"(
    schema_version: 2,
    name: "mesh_volume_preservation",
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
                id: "upper",
                name: "Upper",
                parent: Some("root"),
                rest: (
                    translation: (x: 0.5, y: 0.0),
                    rotation_rad: 0.0,
                    scale: (x: 1.0, y: 1.0),
                ),
                local: (
                    translation: (x: 0.5, y: 0.0),
                    rotation_rad: 0.0,
                    scale: (x: 1.0, y: 1.0),
                ),
                length: None,
            ),
        ],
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
{vertices}                    ],
                    uvs: [
{uvs}                    ],
                    triangles: [{triangles}],
                    bone_influences: [
                        (bone: "root", weights: [{root_weights}]),
                        (bone: "upper", weights: [{upper_weights}]),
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
    clips: [],
)"#
    )
}

fn fixture() -> AnimDocument {
    AnimDocument::from_ron(&fixture_ron()).expect("reference bend fixture validates")
}

/// Bind vertices of the fixture attachment, in array order.
fn attachment_vertices(doc: &AnimDocument) -> Vec<Vec2> {
    let AttachmentKind::Mesh { vertices, .. } = &doc.skins[0].slots[0].attachments[0].kind else {
        panic!("fixture attachment is a mesh");
    };
    vertices.clone()
}

/// Geometry binding the deformation track must match the attachment exactly.
fn attachment_geometry(doc: &AnimDocument) -> MeshGeometryBinding {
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

/// Set the sampled bend angle on the `upper` bone's local rotation.
fn bend_to(doc: &mut AnimDocument, degrees: f64) {
    doc.skeleton.nodes[1].local.rotation_rad = degrees.to_radians();
}

fn bend_request(clip: Option<&str>) -> SampleRequest {
    SampleRequest {
        clip: clip.map(Into::into),
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    }
}

fn sample_document(doc: &AnimDocument, clip: Option<&str>) -> Sample {
    sample(doc, &bend_request(clip)).expect("reference bend fixture samples")
}

/// Document-space vertices of the bar for one sample, through real sampling.
fn positions(doc: &AnimDocument, clip: Option<&str>) -> Vec<Vec2> {
    let sample = sample_document(doc, clip);
    skin_mesh_slot(doc, &sample, &"body".into()).expect("fixture mesh binds")
}

/// Hand-derived blend matrix `M(w) = (1 - w) I + w R(theta)`, row-major
/// `[m11, m12, m21, m22]`, acting on `(v - j)`.
fn blend_matrix(w: f64, theta: f64) -> [f64; 4] {
    let (sin, cos) = theta.sin_cos();
    [1.0 - w + w * cos, -w * sin, w * sin, 1.0 - w + w * cos]
}

fn blend_determinant(w: f64, theta: f64) -> f64 {
    let [a, b, c, d] = blend_matrix(w, theta);
    a * d - b * c
}

/// Hand-derived uncorrected skinned position of vertex `index`.
fn blend_position(index: usize, theta: f64) -> Vec2 {
    let [a, b, c, d] = blend_matrix(weight(index), theta);
    let x = rest_vertex(index).x - JOINT_X;
    let y = rest_vertex(index).y;
    Vec2::new(JOINT_X + a * x + b * y, c * x + d * y)
}

/// Reference silhouette: the bind cross-section, rotated about the joint by its
/// own weighted angle `w * theta`.
fn reference_position(index: usize, theta: f64) -> Vec2 {
    let (sin, cos) = (weight(index) * theta).sin_cos();
    let x = rest_vertex(index).x - JOINT_X;
    let y = rest_vertex(index).y;
    Vec2::new(JOINT_X + cos * x - sin * y, sin * x + cos * y)
}

/// Attachment-local offset that skins to `reference_position` under the same
/// blend, i.e. the exact pre-skin solution of `M(w) * d = r - j - M(w) * (v - j)`.
fn correction_offset(index: usize, theta: f64) -> Vec2 {
    let w = weight(index);
    let [a, b, c, d] = blend_matrix(w, theta);
    let determinant = a * d - b * c;
    let target = reference_position(index, theta);
    let tx = target.x - JOINT_X;
    let ty = target.y;
    let local_x = (d * tx - b * ty) / determinant;
    let local_y = (-c * tx + a * ty) / determinant;
    Vec2::new(
        local_x - (rest_vertex(index).x - JOINT_X),
        local_y - rest_vertex(index).y,
    )
}

fn deform_key(theta: f64) -> MeshDeformKey {
    MeshDeformKey {
        time_s: 0.0,
        offsets: (0..VERTEX_COUNT)
            .map(|index| MeshVertexOffset {
                vertex: index as u16,
                offset: correction_offset(index, theta),
            })
            .collect(),
        interpolation: Interpolation::Linear,
    }
}

/// Append a one-key correction clip carrying the reference offsets.
fn add_correction_clip(doc: &mut AnimDocument, theta: f64) {
    let geometry = attachment_geometry(doc);
    doc.clips.push(Clip {
        id: "corrected".into(),
        name: "Corrected".into(),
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
            geometry: geometry.clone(),
            keys: vec![deform_key(theta)],
        }],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    });
    doc.validate().expect("correction clip validates");
}

/// Signed document-space area of the sampled triangle, and its bind area.
fn triangle_areas(doc: &AnimDocument, clip: Option<&str>) -> Vec<(f64, f64)> {
    let sample = sample_document(doc, clip);
    evaluate_mesh_triangles(doc, &sample, None)
        .expect("fixture triangles evaluate")
        .into_iter()
        .map(|triangle| {
            (
                triangle.signed_area_units2,
                triangle.rest_signed_area_units2,
            )
        })
        .collect()
}

/// Sampled vertices recovered from the evaluated triangles, checked against the
/// drawable positions so the two runtime paths stay consistent.
fn evaluate_positions(doc: &AnimDocument, clip: Option<&str>) -> Vec<Vec2> {
    let sample = sample_document(doc, clip);
    let evaluated =
        evaluate_mesh_triangles(doc, &sample, None).expect("fixture triangles evaluate");
    let mut out = vec![Vec2::ZERO; VERTEX_COUNT];
    for triangle in &evaluated {
        for corner in 0..3 {
            out[triangle.vertices[corner] as usize] = triangle.positions[corner];
        }
    }
    out
}

fn distance(a: Vec2, b: Vec2) -> f64 {
    (a.x - b.x).hypot(a.y - b.y)
}

/// Largest distance between the sampled contour points and the reference.
fn landmark_deviation(doc: &AnimDocument, clip: Option<&str>, theta: f64) -> f64 {
    let sampled = evaluate_positions(doc, clip);
    (0..VERTEX_COUNT)
        .map(|index| distance(sampled[index], reference_position(index, theta)))
        .fold(0.0, f64::max)
}

/// Thickness of every cross-section as a fraction of its bind thickness.
fn thickness_ratios(doc: &AnimDocument, clip: Option<&str>) -> Vec<f64> {
    let sampled = evaluate_positions(doc, clip);
    (0..COLUMN_XS.len())
        .map(|column| {
            distance(sampled[column * 2], sampled[column * 2 + 1]) / (2.0 * HALF_THICKNESS)
        })
        .collect()
}

fn assert_close(actual: f64, expected: f64, tolerance: f64, label: &str) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{label}: expected {expected}, got {actual} (tolerance {tolerance})"
    );
}

#[test]
fn bind_pose_is_the_authored_bar() {
    let doc = fixture();
    let vertices = attachment_vertices(&doc);
    assert_eq!(vertices.len(), VERTEX_COUNT);
    for (index, vertex) in vertices.iter().enumerate() {
        assert_eq!(*vertex, rest_vertex(index));
    }

    // Without a bend both bones carry identity skin maps, so the sampled mesh is
    // the bind mesh, every triangle keeps its authored area and winding.
    let sampled = positions(&doc, None);
    for (index, point) in sampled.iter().enumerate() {
        assert_close(distance(*point, rest_vertex(index)), 0.0, 1e-12, "bind");
    }
    let areas = triangle_areas(&doc, None);
    assert_eq!(areas.len(), TRIANGLE_COUNT);
    for (signed, rest) in areas {
        assert_close(signed, REST_TRIANGLE_AREA, 1e-12, "bind triangle area");
        assert_close(rest, REST_TRIANGLE_AREA, 1e-12, "bind rest triangle area");
    }
}

#[test]
fn uncorrected_bend_matches_the_hand_derived_blend() {
    for degrees in ANGLES_DEG {
        let mut doc = fixture();
        bend_to(&mut doc, degrees);
        let theta = degrees.to_radians();
        let sampled = positions(&doc, None);
        for (index, point) in sampled.iter().enumerate() {
            let expected = blend_position(index, theta);
            assert_close(distance(*point, expected), 0.0, 1e-12, "blend position");
        }
    }
}

#[test]
fn uncorrected_bend_thins_cross_sections_and_loses_area() {
    // Hand-derived blend determinant at the joint weight 0.5: the cross-section
    // height shrinks by sqrt(det), i.e. 0.96593 at 30 degrees, 0.86603 at 60,
    // 0.70711 at 90 and 0.5 at 120.
    let expected_joint_thickness = [
        0.965_925_826_289_068,
        0.866_025_403_784_439,
        std::f64::consts::FRAC_1_SQRT_2,
        0.5,
    ];
    // Measured per triangle area ratio against bind, minimum and maximum, plus
    // the whole-bar ratio including the sampled signed area.
    let expected_min_area = [
        0.782_549_738_929_256,
        0.489_390_503_490_794,
        0.199_074_074_074_074,
        -0.010_609_496_509_206,
    ];
    let expected_total_area = [
        0.988_357_625_966_727,
        0.956_550_068_587_105,
        0.913_100_137_174_211,
        0.870_711_155_412_237,
    ];
    let expected_inverted = [0_u32, 0, 0, 1];
    let expected_landmark_deviation = [
        0.004_259_271_713_866,
        0.016_746_824_526_945,
        0.036_611_652_351_682,
        0.062_5,
    ];

    for (angle_index, degrees) in ANGLES_DEG.iter().copied().enumerate() {
        let mut doc = fixture();
        bend_to(&mut doc, degrees);
        let theta = degrees.to_radians();

        let thickness = thickness_ratios(&doc, None);
        assert_close(
            thickness[JOINT_COLUMN],
            expected_joint_thickness[angle_index],
            1e-9,
            "joint cross-section thickness",
        );
        assert_close(
            thickness[JOINT_COLUMN],
            blend_determinant(0.5, theta).sqrt(),
            1e-12,
            "joint thickness against blend determinant",
        );
        // The rigid halves keep full thickness; only the blend band thins.
        assert_close(thickness[0], 1.0, 1e-12, "root-side thickness");
        assert_close(
            thickness[COLUMN_XS.len() - 1],
            1.0,
            1e-12,
            "tip-side thickness",
        );

        let areas = triangle_areas(&doc, None);
        let ratios: Vec<f64> = areas.iter().map(|(signed, rest)| signed / rest).collect();
        let min_ratio = ratios.iter().copied().fold(f64::INFINITY, f64::min);
        let max_ratio = ratios.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        assert_close(
            min_ratio,
            expected_min_area[angle_index],
            1e-9,
            "min area ratio",
        );
        let total = areas.iter().map(|(signed, _)| signed.abs()).sum::<f64>() / REST_TOTAL_AREA;
        assert_close(
            total,
            expected_total_area[angle_index],
            1e-9,
            "total area ratio",
        );
        let inverted = ratios.iter().filter(|ratio| **ratio <= 0.0).count() as u32;
        assert_eq!(
            inverted, expected_inverted[angle_index],
            "{degrees} degrees inverted"
        );
        if angle_index == 0 {
            assert!(max_ratio > 1.0, "outer side must stretch");
        }

        assert_close(
            landmark_deviation(&doc, None, theta),
            expected_landmark_deviation[angle_index],
            1e-9,
            "uncorrected contour deviation",
        );
    }
}

#[test]
fn uncorrected_bend_folds_a_seam_triangle_near_118_degrees() {
    // Bisect the smallest bend at which an uncorrected triangle loses its
    // winding: measured 117.9166 degrees. The check runs over real samples.
    let folded = |degrees: f64| {
        let mut doc = fixture();
        bend_to(&mut doc, degrees);
        triangle_areas(&doc, None)
            .into_iter()
            .any(|(signed, _)| signed <= 0.0)
    };
    assert!(!folded(117.0));
    assert!(folded(118.5));
    let mut low = 117.0;
    let mut high = 118.5;
    for _ in 0..40 {
        let mid = 0.5 * (low + high);
        if folded(mid) {
            high = mid;
        } else {
            low = mid;
        }
    }
    assert_close(
        0.5 * (low + high),
        117.916_6,
        1e-3,
        "first folded bend angle",
    );
}

#[test]
fn authored_sparse_correction_restores_bind_thickness_and_silhouette() {
    // Measured after the authored one-key correction: every cross-section is
    // back to its bind thickness, no triangle loses its winding, and the
    // remaining area ratios against bind are 0.835..1.157 (30 degrees),
    // 0.657..1.312 (60), 0.468..1.462 (90) and 0.272..1.604 (120).
    let expected_min_area = [
        0.834_918_495_141_340,
        0.656_588_530_455_329,
        0.467_839_840_085_967,
        0.271_667_482_181_293,
    ];
    let expected_total_area = [
        0.998_661_676_437_893,
        0.994_663_821_232_298,
        0.988_057_539_428_425,
        0.978_927_205_004_779,
    ];

    for (angle_index, degrees) in ANGLES_DEG.iter().copied().enumerate() {
        let mut doc = fixture();
        bend_to(&mut doc, degrees);
        let theta = degrees.to_radians();
        add_correction_clip(&mut doc, theta);

        // The correction is sparse in effect: the rigid halves and their exact
        // smoothstep endpoints need no offset, only the five blended columns do.
        let offsets = doc.clips[0].mesh_deform_tracks[0].keys[0].offsets.clone();
        for (index, entry) in offsets.iter().enumerate() {
            let expected_zero = weight(index) == 0.0 || weight(index) == 1.0;
            if expected_zero {
                assert_close(
                    distance(entry.offset, Vec2::ZERO),
                    0.0,
                    1e-12,
                    "sparse zero",
                );
            } else {
                assert!(
                    distance(entry.offset, Vec2::ZERO) > 1e-6,
                    "blend vertex moves"
                );
            }
        }

        let thickness = thickness_ratios(&doc, Some("corrected"));
        for (column, ratio) in thickness.iter().copied().enumerate() {
            assert_close(
                ratio,
                1.0,
                1e-9,
                &format!("corrected thickness column {column}"),
            );
        }

        let areas = triangle_areas(&doc, Some("corrected"));
        let ratios: Vec<f64> = areas.iter().map(|(signed, rest)| signed / rest).collect();
        assert!(
            ratios.iter().all(|ratio| *ratio > 0.0),
            "{degrees} degrees: corrected triangles must keep their winding"
        );
        let min_ratio = ratios.iter().copied().fold(f64::INFINITY, f64::min);
        assert_close(
            min_ratio,
            expected_min_area[angle_index],
            1e-9,
            "corrected min area",
        );
        let total = areas.iter().map(|(signed, _)| signed.abs()).sum::<f64>() / REST_TOTAL_AREA;
        assert_close(
            total,
            expected_total_area[angle_index],
            1e-9,
            "corrected total area",
        );

        // Every contour landmark lands on the reference silhouette; the
        // uncorrected deviation at the same angle is 0.0043..0.0625 units.
        assert_close(
            landmark_deviation(&doc, Some("corrected"), theta),
            0.0,
            1e-9,
            "corrected contour deviation",
        );
        assert!(
            landmark_deviation(&doc, None, theta) > 1e-3,
            "{degrees} degrees: uncorrected contour must differ from the reference"
        );
    }
}

#[test]
fn full_reverse_bend_degenerates_the_half_weight_cross_section() {
    // Documented limit: at 180 degrees the weight-0.5 blend matrix has zero
    // determinant ((1 - 2w)^2), so the joint cross-section collapses and the
    // exact inverse sparse correction does not exist there.
    let mut doc = fixture();
    bend_to(&mut doc, 180.0);
    assert_close(
        blend_determinant(0.5, std::f64::consts::PI),
        0.0,
        1e-12,
        "singular blend",
    );
    let thickness = thickness_ratios(&doc, None);
    assert_close(
        thickness[JOINT_COLUMN],
        0.0,
        1e-12,
        "collapsed joint thickness",
    );
    // The whole blend band lands on a line, so its triangles collapse.
    let ratios: Vec<f64> = triangle_areas(&doc, None)
        .into_iter()
        .map(|(signed, rest)| signed / rest)
        .collect();
    assert!(ratios.iter().any(|ratio| ratio.abs() < 1e-9));
}

#[test]
fn triangle_diagnostics_normalise_the_bend_area_loss_away() {
    // A diagnostic limitation worth pinning: `predicted_area_units2` folds the
    // skin determinant into the expectation, so the 90-degree bend reports an
    // area ratio of 0.369588 and no collapsed or inverted findings, even though
    // the evaluated area is 0.199 of the bind area. The prediction averages the
    // determinant of exactly the triangle's three corner vertices, so this is a
    // measured contract, not a tolerant range.
    let mut doc = fixture();
    bend_to(&mut doc, 90.0);
    doc.clips.push(Clip {
        id: "probe".into(),
        name: "Probe".into(),
        duration_s: 1.0,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: vec![],
        attachment_tracks: vec![],
        draw_order_tracks: vec![],
        influence_tracks: vec![],
        mesh_deform_tracks: vec![],
        events: vec![],
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    });
    doc.validate().expect("probe clip validates");

    let report = diagnose_mesh_triangles(
        &doc,
        &MeshTriangleDiagnosticsRequest {
            clip: "probe".into(),
            pose: None,
            skin: "default".into(),
            sample_count: 1,
            thresholds: MeshTriangleThresholds::default(),
        },
    )
    .expect("diagnostics run");

    assert_eq!(report.collapsed_evaluations, 0);
    assert_eq!(report.inverted_evaluations, 0);
    assert!(report.issues.is_empty());
    let ratio = report.slots[0]
        .min_area_ratio
        .expect("the fixture predicts a finite area");
    assert_close(
        ratio,
        0.369_588_285_229_202_34,
        1e-9,
        "diagnostic min area ratio",
    );

    // The same bend measured against bind loses far more per triangle.
    let min_bind_ratio = triangle_areas(&doc, None)
        .into_iter()
        .map(|(signed, rest)| signed / rest)
        .fold(f64::INFINITY, f64::min);
    assert_close(min_bind_ratio, 0.199_074_074_074_074, 1e-9, "bind min area");
    assert!(
        min_bind_ratio < ratio - 0.1,
        "bind ratio {min_bind_ratio} is far below the normalised {ratio}"
    );
}

#[test]
fn runtime_triangle_area_agrees_with_the_hand_cross_product() {
    for degrees in ANGLES_DEG {
        let mut doc = fixture();
        bend_to(&mut doc, degrees);
        let theta = degrees.to_radians();
        let sampled = evaluate_positions(&doc, None);
        for (triangle_index, indices) in rest_triangles().into_iter().enumerate() {
            let hand = triangle_signed_area(
                blend_position(indices[0] as usize, theta),
                blend_position(indices[1] as usize, theta),
                blend_position(indices[2] as usize, theta),
            );
            let runtime = triangle_signed_area(
                sampled[indices[0] as usize],
                sampled[indices[1] as usize],
                sampled[indices[2] as usize],
            );
            assert_close(hand, runtime, 1e-12, &format!("triangle {triangle_index}"));
        }
    }
}
