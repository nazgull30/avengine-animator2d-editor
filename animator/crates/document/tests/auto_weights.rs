//! Hand-checkable tests for deterministic automatic mesh weights: rest-space
//! bone segments, mesh pivots, transformed rigs, zero-length bones, exact and
//! positive-distance ties, explicit locks, validation and normalized output.

use avengine_animator_document::{
    AutomaticWeightError, MeshWeightNormalizationError, assign_automatic_mesh_weights,
};
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentKind, MESH_BONE_INFLUENCE_SUM_TOLERANCE, MeshBoneInfluence,
    Node, NodeId, Pivot, SCHEMA_VERSION_V2, SlotId, Transform2d, Vec2,
};

const BASE_RON: &str = r#"(
    schema_version: 1,
    name: "mesh_rig",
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
)"#;

fn node(id: &str, parent: Option<&str>, rest: Transform2d, length: Option<f64>) -> Node {
    Node {
        id: NodeId::from(id),
        name: id.to_owned(),
        parent: parent.map(NodeId::from),
        rest,
        local: Transform2d::IDENTITY,
        inherit_rotation: true,
        inherit_scale: true,
        length,
    }
}

fn at(x: f64, y: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(x, y),
        ..Transform2d::IDENTITY
    }
}

fn document(nodes: Vec<Node>, slot_bone: &str, pivot: Pivot, vertices: Vec<Vec2>) -> AnimDocument {
    let mut doc = AnimDocument::from_ron(BASE_RON).expect("base document validates");
    doc.schema_version = SCHEMA_VERSION_V2;
    doc.skeleton.nodes = nodes;
    doc.slots[0].bone = NodeId::from(slot_bone);
    let attachment = &mut doc.skins[0].slots[0].attachments[0];
    attachment.pivot = pivot;
    attachment.kind = AttachmentKind::Mesh {
        asset: AssetId::new("hero_body"),
        region: None,
        vertices: vertices.clone(),
        uvs: vec![Vec2::new(0.0, 0.0); vertices.len()],
        triangles: vec![[0, 1, 2]],
        bone_influences: Vec::new(),
        bone_weight_locks: Vec::new(),
        corrective_shapes: Vec::new(),
    };
    doc
}

fn unlocked(bones: usize, vertices: usize) -> Vec<Vec<Option<f64>>> {
    vec![vec![None; vertices]; bones]
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 1e-12,
        "expected {expected}, got {actual}"
    );
}

fn weights(influences: &[MeshBoneInfluence]) -> Vec<Vec<f64>> {
    influences
        .iter()
        .map(|influence| influence.weights.clone())
        .collect()
}

fn assert_normalized(influences: &[MeshBoneInfluence], vertex_count: usize) {
    for vertex in 0..vertex_count {
        let total: f64 = influences
            .iter()
            .map(|influence| influence.weights[vertex])
            .sum();
        assert!(
            (total - 1.0).abs() <= MESH_BONE_INFLUENCE_SUM_TOLERANCE,
            "vertex {vertex} sums to {total}"
        );
        for influence in influences {
            let weight = influence.weights[vertex];
            assert!(
                (0.0..=1.0).contains(&weight),
                "weight {weight} out of range"
            );
        }
    }
}

fn slot() -> SlotId {
    SlotId::from("body")
}

fn bone(name: &str) -> NodeId {
    NodeId::from(name)
}

#[test]
fn zero_length_bones_weight_by_inverse_square_distance_and_handle_ties() {
    let doc = document(
        vec![
            node("root", None, Transform2d::IDENTITY, None),
            node("tip", Some("root"), at(2.0, 0.0), None),
        ],
        "root",
        Pivot::ZERO,
        vec![
            Vec2::new(0.5, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 0.0),
            Vec2::new(2.0, 0.0),
        ],
    );

    let result = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &unlocked(2, 4),
    )
    .expect("weights assign");

    assert_eq!(result[0].bone, bone("root"));
    assert_eq!(result[1].bone, bone("tip"));
    let w = weights(&result);
    // 0.5 vs 1.5 -> (1/3)^2 ratio -> 0.9 / 0.1.
    approx(w[0][0], 0.9);
    approx(w[1][0], 0.1);
    // Positive-distance tie.
    approx(w[0][1], 0.5);
    approx(w[1][1], 0.5);
    // Exact zero distance wins all mass.
    approx(w[0][2], 1.0);
    approx(w[1][2], 0.0);
    approx(w[0][3], 0.0);
    approx(w[1][3], 1.0);
    assert_normalized(&result, 4);

    // Reordering the selected chain only reorders output rows.
    let reordered = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("tip"), bone("root")],
        &unlocked(2, 4),
    )
    .expect("reordered weights assign");
    assert_eq!(reordered[0].bone, bone("tip"));
    assert_eq!(reordered[1].bone, bone("root"));
    assert_eq!(weights(&reordered)[0], w[1]);
    assert_eq!(weights(&reordered)[1], w[0]);
}

#[test]
fn coincident_bones_share_exact_ties_equally() {
    let doc = document(
        vec![
            node("root", None, Transform2d::IDENTITY, None),
            node("twin", Some("root"), Transform2d::IDENTITY, None),
        ],
        "root",
        Pivot::ZERO,
        vec![Vec2::new(0.0, 0.0), Vec2::new(1.0, 0.0)],
    );
    let result = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("twin")],
        &unlocked(2, 2),
    )
    .expect("tie weights assign");
    let w = weights(&result);
    for vertex in 0..2 {
        approx(w[0][vertex], 0.5);
        approx(w[1][vertex], 0.5);
    }
    assert_normalized(&result, 2);
}

#[test]
fn bone_length_forms_segments_and_absent_length_is_a_point() {
    let doc = document(
        vec![
            node("root", None, Transform2d::IDENTITY, Some(2.0)),
            node("tip", Some("root"), at(4.0, 0.0), None),
        ],
        "root",
        Pivot::ZERO,
        vec![Vec2::new(3.0, 0.0), Vec2::new(1.0, 0.0)],
    );
    let result = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &unlocked(2, 2),
    )
    .expect("segment weights assign");
    let w = weights(&result);
    // (3, 0) is distance 1 from the root segment endpoint (2, 0) and distance
    // 1 from the point tip (4, 0): an equal tie. Without segment geometry the
    // root origin distance 3 would have lost 1:1/9.
    approx(w[0][0], 0.5);
    approx(w[1][0], 0.5);
    // (1, 0) lies on the root segment -> zero distance wins all mass.
    approx(w[0][1], 1.0);
    approx(w[1][1], 0.0);
    assert_normalized(&result, 2);
}

#[test]
fn transformed_rig_and_mesh_pivot_map_into_rest_document_space() {
    let root_rest = Transform2d {
        translation: Vec2::new(10.0, 0.0),
        rotation_rad: std::f64::consts::FRAC_PI_2,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    };
    let doc = document(
        vec![
            node("root", None, root_rest, None),
            node("tip", Some("root"), at(2.0, 0.0), None),
        ],
        "root",
        Pivot {
            offset: Vec2::new(1.0, 0.0),
            rotation_rad: std::f64::consts::FRAC_PI_2,
        },
        // Root maps a local point to (10 - y, x); the child tip is at (10, 2).
        // The pivot origin is (10, 1) with total rotation pi, so this local
        // vertex maps to document rest point (10, 0.5).
        vec![Vec2::new(0.0, 0.5)],
    );
    let result = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &unlocked(2, 1),
    )
    .expect("transformed weights assign");
    let w = weights(&result);
    // Distances from (10, 0.5) to root (10, 0) and tip (10, 2): 0.5 vs 1.5.
    approx(w[0][0], 0.9);
    approx(w[1][0], 0.1);
    assert_normalized(&result, 1);
}

#[test]
fn explicit_locks_preserve_bits_and_fill_remaining_mass() {
    let doc = document(
        vec![
            node("root", None, Transform2d::IDENTITY, None),
            node("tip", Some("root"), at(2.0, 0.0), None),
        ],
        "root",
        Pivot::ZERO,
        vec![Vec2::new(0.5, 0.0), Vec2::new(0.0, 0.0)],
    );
    let locked_root = 0.2_f64;
    let locks = vec![vec![Some(locked_root), Some(0.4)], vec![None, None]];
    let result = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &locks,
    )
    .expect("locks are possible because unlocked bones exist");

    // Locked sum below 1 is allowed: unlocked weights fill the remainder.
    assert_eq!(result[0].weights[0].to_bits(), locked_root.to_bits());
    assert_eq!(result[0].weights[1].to_bits(), 0.4_f64.to_bits());
    approx(result[1].weights[0], 0.8);
    approx(result[1].weights[1], 0.6);
    assert_normalized(&result, 2);
}

#[test]
fn impossible_or_invalid_locks_surface_normalization_errors() {
    let doc = document(
        vec![
            node("root", None, Transform2d::IDENTITY, None),
            node("tip", Some("root"), at(2.0, 0.0), None),
        ],
        "root",
        Pivot::ZERO,
        vec![Vec2::new(0.5, 0.0)],
    );

    let too_low_all_locked = vec![vec![Some(0.2)], vec![Some(0.6)]];
    let error = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &too_low_all_locked,
    )
    .expect_err("locked sum below 1 with no unlocked bone is impossible");
    assert_eq!(
        error,
        AutomaticWeightError::Normalization(MeshWeightNormalizationError::ImpossibleLocks {
            vertex: 0
        })
    );

    let too_high_doc = document(
        vec![
            node("root", None, Transform2d::IDENTITY, None),
            node("tip", Some("root"), at(2.0, 0.0), None),
            node("hand", Some("tip"), at(4.0, 0.0), None),
        ],
        "root",
        Pivot::ZERO,
        vec![Vec2::new(0.5, 0.0)],
    );
    let too_high = vec![vec![Some(0.7)], vec![Some(0.6)], vec![None]];
    let error = assign_automatic_mesh_weights(
        &too_high_doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip"), bone("hand")],
        &too_high,
    )
    .expect_err("locked sums above 1 among locked bones exceed tolerance");
    assert_eq!(
        error,
        AutomaticWeightError::Normalization(MeshWeightNormalizationError::ImpossibleLocks {
            vertex: 0
        })
    );

    let invalid_locked_value = vec![vec![Some(1.5)], vec![None]];
    let error = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &invalid_locked_value,
    )
    .expect_err("locked value outside 0..=1 is invalid");
    assert_eq!(
        error,
        AutomaticWeightError::Normalization(MeshWeightNormalizationError::InvalidWeight {
            influence: 0,
            vertex: 0,
        })
    );

    let error = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &[vec![None]],
    )
    .expect_err("missing lock row");
    assert_eq!(
        error,
        AutomaticWeightError::Normalization(MeshWeightNormalizationError::LockRowCountMismatch {
            expected: 2,
            actual: 1,
        })
    );

    let error = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &[vec![None], vec![None, None]],
    )
    .expect_err("extra lock column");
    assert_eq!(
        error,
        AutomaticWeightError::Normalization(
            MeshWeightNormalizationError::LockColumnCountMismatch {
                influence: 1,
                expected: 1,
                actual: 2,
            }
        )
    );
}

#[test]
fn validates_slot_attachment_chain_geometry_and_rig() {
    let ok_nodes = vec![
        node("root", None, Transform2d::IDENTITY, None),
        node("tip", Some("root"), at(2.0, 0.0), None),
    ];
    let doc = document(
        ok_nodes.clone(),
        "root",
        Pivot::ZERO,
        vec![Vec2::new(0.5, 0.0)],
    );

    let error = assign_automatic_mesh_weights(
        &doc,
        &"other".into(),
        &"body_mesh".into(),
        &[bone("root")],
        &unlocked(1, 1),
    )
    .expect_err("unknown slot");
    assert!(matches!(error, AutomaticWeightError::UnknownSlot { .. }));

    let error = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"missing".into(),
        &[bone("root")],
        &unlocked(1, 1),
    )
    .expect_err("unknown attachment");
    assert!(matches!(
        error,
        AutomaticWeightError::UnknownAttachment { .. }
    ));

    let mut non_mesh = doc.clone();
    non_mesh.skins[0].slots[0].attachments[0].kind = AttachmentKind::Image {
        asset: AssetId::new("hero_body"),
        region: None,
        size: Vec2::ONE,
    };
    let error = assign_automatic_mesh_weights(
        &non_mesh,
        &slot(),
        &"body_mesh".into(),
        &[bone("root")],
        &unlocked(1, 1),
    )
    .expect_err("not a mesh");
    assert_eq!(
        error,
        AutomaticWeightError::NotMesh {
            attachment: "body_mesh".into()
        }
    );

    let error = assign_automatic_mesh_weights(&doc, &slot(), &"body_mesh".into(), &[], &[])
        .expect_err("empty chain");
    assert_eq!(error, AutomaticWeightError::EmptyChain);

    let error = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("root")],
        &unlocked(2, 1),
    )
    .expect_err("duplicate chain bone");
    assert_eq!(error, AutomaticWeightError::DuplicateBone { index: 1 });

    let error = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("ghost")],
        &unlocked(2, 1),
    )
    .expect_err("missing chain bone");
    assert_eq!(
        error,
        AutomaticWeightError::MissingBone {
            node: bone("ghost")
        }
    );

    let mut missing_slot_bone = doc.clone();
    missing_slot_bone.slots[0].bone = NodeId::from("ghost");
    let error = assign_automatic_mesh_weights(
        &missing_slot_bone,
        &slot(),
        &"body_mesh".into(),
        &[bone("root")],
        &unlocked(1, 1),
    )
    .expect_err("missing slot bone");
    assert_eq!(
        error,
        AutomaticWeightError::MissingBone {
            node: bone("ghost")
        }
    );

    let mut empty_vertices = doc.clone();
    empty_vertices.skins[0].slots[0].attachments[0].kind = AttachmentKind::Mesh {
        asset: AssetId::new("hero_body"),
        region: None,
        vertices: Vec::new(),
        uvs: Vec::new(),
        triangles: Vec::new(),
        bone_influences: Vec::new(),
        bone_weight_locks: Vec::new(),
        corrective_shapes: Vec::new(),
    };
    let error = assign_automatic_mesh_weights(
        &empty_vertices,
        &slot(),
        &"body_mesh".into(),
        &[bone("root")],
        &[],
    )
    .expect_err("empty vertices");
    assert_eq!(error, AutomaticWeightError::EmptyVertices);

    let mut bad_vertex = doc.clone();
    bad_vertex.skins[0].slots[0].attachments[0].kind = AttachmentKind::Mesh {
        asset: AssetId::new("hero_body"),
        region: None,
        vertices: vec![Vec2::new(f64::NAN, 0.0)],
        uvs: vec![Vec2::new(0.0, 0.0)],
        triangles: Vec::new(),
        bone_influences: Vec::new(),
        bone_weight_locks: Vec::new(),
        corrective_shapes: Vec::new(),
    };
    let error = assign_automatic_mesh_weights(
        &bad_vertex,
        &slot(),
        &"body_mesh".into(),
        &[bone("root")],
        &unlocked(1, 1),
    )
    .expect_err("non-finite vertex");
    assert_eq!(error, AutomaticWeightError::InvalidVertex { index: 0 });

    let mut bad_pivot = doc.clone();
    bad_pivot.skins[0].slots[0].attachments[0].pivot = Pivot {
        offset: Vec2::new(f64::INFINITY, 0.0),
        rotation_rad: 0.0,
    };
    let error = assign_automatic_mesh_weights(
        &bad_pivot,
        &slot(),
        &"body_mesh".into(),
        &[bone("root")],
        &unlocked(1, 1),
    )
    .expect_err("non-finite pivot");
    assert_eq!(error, AutomaticWeightError::InvalidPivot);

    let bad_length = document(
        vec![node("root", None, Transform2d::IDENTITY, Some(-1.0))],
        "root",
        Pivot::ZERO,
        vec![Vec2::new(0.5, 0.0)],
    );
    let error = assign_automatic_mesh_weights(
        &bad_length,
        &slot(),
        &"body_mesh".into(),
        &[bone("root")],
        &unlocked(1, 1),
    )
    .expect_err("negative bone length");
    assert_eq!(
        error,
        AutomaticWeightError::InvalidBoneLength { node: bone("root") }
    );

    let mut bad_rest = doc.clone();
    bad_rest.skeleton.nodes[0].rest.translation.x = f64::NAN;
    let error = assign_automatic_mesh_weights(
        &bad_rest,
        &slot(),
        &"body_mesh".into(),
        &[bone("root")],
        &unlocked(1, 1),
    )
    .expect_err("non-finite rest transform");
    assert_eq!(
        error,
        AutomaticWeightError::InvalidRig { node: bone("root") }
    );
}

#[test]
fn scaled_to_zero_bone_segment_behaves_like_a_point() {
    let collapsed_root = Transform2d {
        translation: Vec2::new(0.0, 0.0),
        rotation_rad: 0.0,
        scale: Vec2::new(0.0, 1.0),
        shear: Vec2::ZERO,
    };
    let doc = document(
        vec![
            node("root", None, collapsed_root, Some(2.0)),
            node("tip", Some("root"), at(0.0, 2.0), None),
        ],
        "root",
        Pivot::ZERO,
        vec![Vec2::new(0.0, 0.5)],
    );
    let result = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &unlocked(2, 1),
    )
    .expect("collapsed segment weights assign");
    let w = weights(&result);
    // Root tail collapses to its origin (0, 0) while the tip stays at (0, 2);
    // distances from (0, 0.5) are 0.5 and 1.5.
    approx(w[0][0], 0.9);
    approx(w[1][0], 0.1);
    assert_normalized(&result, 1);
}

#[test]
fn assigned_influences_validate_as_a_normalized_mesh_document() {
    let mut doc = document(
        vec![
            node("root", None, Transform2d::IDENTITY, Some(1.0)),
            node("tip", Some("root"), at(1.0, 0.0), Some(1.0)),
        ],
        "root",
        Pivot {
            offset: Vec2::new(0.25, 0.0),
            rotation_rad: 0.0,
        },
        vec![
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(0.0, 1.0),
        ],
    );
    let influences = assign_automatic_mesh_weights(
        &doc,
        &slot(),
        &"body_mesh".into(),
        &[bone("root"), bone("tip")],
        &unlocked(2, 3),
    )
    .expect("weights assign");
    assert_normalized(&influences, 3);

    let AttachmentKind::Mesh {
        bone_influences,
        uvs,
        ..
    } = &mut doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture is a mesh");
    };
    *bone_influences = influences;
    *uvs = vec![
        Vec2::new(0.0, 0.0),
        Vec2::new(1.0, 0.0),
        Vec2::new(0.0, 1.0),
    ];
    doc.validate()
        .expect("automatic weights satisfy whole-document mesh validation");
}

fn trs(tx: f64, ty: f64, rotation: f64, sx: f64, sy: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad: rotation,
        scale: Vec2::new(sx, sy),
        shear: Vec2::ZERO,
    }
}

/// Rest hierarchy used by the inheritance tests: a rotated, non-uniformly
/// scaled root at `(10, 0)`, a `body` child at local `(1, 0)` with one unit of
/// length, and a `marker` child whose full-inheritance rest point is
/// `(11, 0)` on document axes (both compose exactly in binary).
fn flagged_rest_rig(inherit_rotation: bool, inherit_scale: bool) -> AnimDocument {
    let mut body = node("body", Some("root"), at(1.0, 0.0), Some(1.0));
    body.inherit_rotation = inherit_rotation;
    body.inherit_scale = inherit_scale;
    document(
        vec![
            node(
                "root",
                None,
                trs(10.0, 0.0, std::f64::consts::FRAC_PI_2, 2.0, 4.0),
                None,
            ),
            body,
            node("marker", Some("root"), at(0.0, -0.25), None),
        ],
        "root",
        Pivot::ZERO,
        vec![
            Vec2::new(0.0, -0.5),
            Vec2::new(0.5, 0.0),
            Vec2::new(0.0, 0.0),
        ],
    )
}

#[test]
fn automatic_weights_resolve_rest_hierarchy_through_independent_flags() {
    // Vertex 0 sits at document `(12, 0)` through the root's rest world.
    // `body` opts out of both parent rotation and scale, so its rest segment
    // runs from `T(10, 0) * (1, 0) = (11, 0)` to `(12, 0)` and the vertex is on
    // its tip, while the `marker` point sits a full unit away at `(11, 0)`.
    let filtered = assign_automatic_mesh_weights(
        &flagged_rest_rig(false, false),
        &slot(),
        &"body_mesh".into(),
        &[bone("body"), bone("marker")],
        &unlocked(2, 3),
    )
    .expect("weights assign");
    approx(weights(&filtered)[0][0], 1.0);
    approx(weights(&filtered)[1][0], 0.0);
    assert_normalized(&filtered, 3);

    // Control: full inheritance puts the body segment at `(10, 2)`..`(10, 4)`,
    // whose nearest end is `2*sqrt(2)` away, so the one-unit marker takes most of
    // the mass: `1:8` inverse-square split.
    let inherited = assign_automatic_mesh_weights(
        &flagged_rest_rig(true, true),
        &slot(),
        &"body_mesh".into(),
        &[bone("body"), bone("marker")],
        &unlocked(2, 3),
    )
    .expect("weights assign");
    approx(weights(&inherited)[0][0], 1.0 / 9.0);
    approx(weights(&inherited)[1][0], 8.0 / 9.0);
    assert_normalized(&inherited, 3);
}

#[test]
fn automatic_weights_keep_the_default_inheritance_behaviour() {
    let flagged = flagged_rest_rig(true, true);
    // A legacy document cannot spell the flags at all; setting them explicitly
    // to their default must not move a single weight.
    assert!(!flagged.to_ron().unwrap().contains("inherit_"));
    let explicit =
        AnimDocument::from_ron(&flagged.to_ron().expect("serializes")).expect("round trip parses");

    let from_flagged = assign_automatic_mesh_weights(
        &flagged,
        &slot(),
        &"body_mesh".into(),
        &[bone("body"), bone("marker")],
        &unlocked(2, 3),
    )
    .expect("weights assign");
    let from_explicit = assign_automatic_mesh_weights(
        &explicit,
        &slot(),
        &"body_mesh".into(),
        &[bone("body"), bone("marker")],
        &unlocked(2, 3),
    )
    .expect("weights assign");
    assert_eq!(weights(&from_flagged), weights(&from_explicit));
}
