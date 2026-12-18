//! Native checks for the recipe the browser host renders.
//!
//! The browser harness only sees integer counts from the same shared frame
//! builder, so this test asserts those counts against the real example project
//! on the host without a device, a browser or a serialized mesh.

use std::path::Path;

use avengine_animator_render::{Frame, Geometry, Presentation};
use avengine_animator_schema::AnimDocument;
use avengine_animator_wasm_render::recipe::{
    self, CLEAR, CLEAR_RGBA8, INSTANCE_SCALE, INSTANCES, TARGET_HEIGHT, TARGET_WIDTH,
};

fn fabric_document() -> AnimDocument {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../examples/fabric")
        .join("animator.ron");
    let source = std::fs::read_to_string(&path).expect("read examples/fabric/animator.ron");
    let document = AnimDocument::from_ron(&source).expect("parse examples/fabric/animator.ron");
    document.validate().expect("validate the fabric document");
    document
}

/// One example project by directory name, parsed and validated once.
fn example(name: &str) -> AnimDocument {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../examples")
        .join(name)
        .join("animator.ron");
    let source =
        std::fs::read_to_string(&path).unwrap_or_else(|_| panic!("read {}", path.display()));
    let document =
        AnimDocument::from_ron(&source).unwrap_or_else(|_| panic!("parse {}", path.display()));
    document
        .validate()
        .unwrap_or_else(|error| panic!("validate {}: {error}", path.display()));
    document
}

fn plan(json: &str) -> recipe::Evaluation {
    serde_json::from_str(json).expect("parse an evaluation plan")
}

fn presentation() -> Presentation {
    Presentation::new(1.0, INSTANCE_SCALE, [160.0, 80.0], f64::from(TARGET_HEIGHT))
}

fn near(a: f32, b: f32, what: &str) {
    assert!((a - b).abs() < 1.0e-3, "{what}: {a} vs {b}");
}

/// Draw lists agree item by item within a small float tolerance.
fn assert_frames_close(a: &Frame, b: &Frame) {
    assert_eq!(a.list.items.len(), b.list.items.len());
    for (left, right) in a.list.items.iter().zip(&b.list.items) {
        assert_eq!(
            (&left.slot, &left.attachment),
            (&right.slot, &right.attachment)
        );
        match (&left.geometry, &right.geometry) {
            (
                Geometry::Quad {
                    center_px: lc,
                    size_px: ls,
                    uv_rect: lu,
                },
                Geometry::Quad {
                    center_px: rc,
                    size_px: rs,
                    uv_rect: ru,
                },
            ) => {
                for i in 0..2 {
                    near(lc[i], rc[i], "quad center");
                    near(ls[i], rs[i], "quad size");
                    near(lu[i], ru[i], "quad uv");
                }
            }
            (
                Geometry::Mesh {
                    positions_px: lp,
                    uvs: luv,
                    indices: li,
                },
                Geometry::Mesh {
                    positions_px: rp,
                    uvs: ruv,
                    indices: ri,
                },
            ) => {
                assert_eq!((lp.len(), luv.len(), li), (rp.len(), ruv.len(), ri));
                for (l, r) in lp.iter().zip(rp) {
                    near(l[0], r[0], "mesh x");
                    near(l[1], r[1], "mesh y");
                }
                for (l, r) in luv.iter().zip(ruv) {
                    near(l[0], r[0], "mesh u");
                    near(l[1], r[1], "mesh v");
                }
            }
            _ => panic!("geometry kinds differ"),
        }
    }
}

/// The active skin and the setup pose drive the same shared frame builder.
#[test]
fn evaluation_uses_the_active_skin_and_the_setup_pose() {
    let document = example("mix-and-match");
    let blue = plan(r#"{"skin":"mix-and-match","clip":"idle"}"#);
    let winter = plan(r#"{"skin":"mix-and-match:winter-red-cape","clip":"idle"}"#);
    let setup = plan(r#"{"skin":"mix-and-match"}"#);
    blue.validate(&document).expect("the default outfit exists");
    winter.validate(&document).expect("another outfit exists");
    setup.validate(&document).expect("setup needs only a skin");
    let pres = presentation();
    let a = recipe::frame_at(&document, &blue, 0.25, pres).expect("blue outfit");
    let b = recipe::frame_at(&document, &winter, 0.25, pres).expect("spring outfit");
    let c = recipe::frame_at(&document, &setup, 0.25, pres).expect("setup pose");
    assert_ne!(a.list, b.list, "the two outfits draw different art");
    assert_ne!(a.list, c.list, "the setup pose differs from a clip frame");
    assert!(a.clip.is_some(), "a clip frame names its clip");
    assert!(c.clip.is_none(), "setup samples no clip");
}

/// A loop wraps once inside the sampler for the same advancing playhead.
#[test]
fn evaluation_loop_wraps_once_for_one_playhead() {
    let document = example("fabric");
    let breeze = plan(r#"{"skin":"fabric","clip":"breeze"}"#);
    breeze.validate(&document).expect("breeze resolves");
    let pres = presentation();
    let direct = recipe::frame_at(&document, &breeze, 0.25, pres).expect("0.25 s");
    let wrapped = recipe::frame_at(&document, &breeze, 2.25, pres).expect("2.25 s");
    assert!((direct.time_s - 0.25).abs() < 1.0e-12);
    assert!(
        (wrapped.time_s - 0.25).abs() < 1.0e-12,
        "{} wrapped",
        wrapped.time_s
    );
    assert_frames_close(&direct, &wrapped);
}

/// A unit-weight override layer composes exactly the idle single clip.
#[test]
fn evaluation_mix_single_layer_matches_the_plain_sample() {
    let document = example("fabric");
    let plain = plan(r#"{"skin":"fabric","clip":"gust"}"#);
    let mixed = plan(
        r#"{"skin":"fabric","clip":"breeze","layers":[{"clip":"gust","weight":1.0,"mode":"override"}]}"#,
    );
    plain.validate(&document).expect("gust resolves");
    mixed.validate(&document).expect("the layer stack resolves");
    let pres = presentation();
    let single = recipe::frame_at(&document, &plain, 0.5, pres).expect("plain gust");
    let layered = recipe::frame_at(&document, &mixed, 0.5, pres).expect("mixed gust");
    assert_frames_close(&single, &layered);
}

/// A crossfade reaches each source clip at its endpoints.
#[test]
fn evaluation_crossfade_endpoints_match_the_two_clips() {
    let document = example("fabric");
    let breeze = plan(r#"{"skin":"fabric","clip":"breeze"}"#);
    let gust = plan(r#"{"skin":"fabric","clip":"gust"}"#);
    let fade = |weight: f64| {
        plan(&format!(
            r#"{{"skin":"fabric","clip":"breeze","crossfade":{{"clip":"gust","weight":{weight}}}}}"#
        ))
    };
    let pres = presentation();
    let left = recipe::frame_at(&document, &breeze, 0.5, pres).expect("breeze");
    let right = recipe::frame_at(&document, &gust, 0.5, pres).expect("gust");
    let start = recipe::frame_at(&document, &fade(0.0), 0.5, pres).expect("blend 0");
    let end = recipe::frame_at(&document, &fade(1.0), 0.5, pres).expect("blend 1");
    let middle = recipe::frame_at(&document, &fade(0.5), 0.5, pres).expect("blend 0.5");
    assert_frames_close(&left, &start);
    assert_frames_close(&right, &end);
    assert_ne!(middle.list, start.list);
}

/// An additive angle pose renders through the plan and differs from the clip.
///
/// The editor's Preview angle modifier is a preview-only runtime sample, so a
/// capture could not reproduce it before the plan carried one. A zero angle is
/// neutral, while a real angle moves the frame the way the sampler does.
#[test]
fn evaluation_angle_pose_moves_the_frame_and_stays_neutral_at_zero() {
    let document = example("fabric");
    let plain = plan(r#"{"skin":"fabric","clip":"breeze"}"#);
    let preset = r#"{"version":1,"clip":"breeze","joints":[{"node":"fold_a","weight":1.0,"min_deg":-180.0,"max_deg":180.0}]}"#;
    let neutral = plan(&format!(
        r#"{{"skin":"fabric","clip":"breeze","angle":{{"preset":{preset},"angle_deg":0.0}}}}"#
    ));
    let posed = plan(&format!(
        r#"{{"skin":"fabric","clip":"breeze","angle":{{"preset":{preset},"angle_deg":35.0}}}}"#
    ));
    neutral
        .validate(&document)
        .expect("the neutral angle resolves");
    posed
        .validate(&document)
        .expect("the angle preset resolves");
    let pres = presentation();
    let reference = recipe::frame_at(&document, &plain, 0.75, pres).expect("plain frame");
    let still = recipe::frame_at(&document, &neutral, 0.75, pres).expect("neutral frame");
    let turned = recipe::frame_at(&document, &posed, 0.75, pres).expect("posed frame");
    assert_frames_close(&reference, &still);
    assert_ne!(
        reference.list.items, turned.list.items,
        "the angle modifier must move the posed joints"
    );
}

/// An angle pose is exclusive with a mix and reports a mismatched clip.
#[test]
fn evaluation_angle_slot_rejects_a_mix_and_another_clip() {
    let document = example("fabric");
    let preset = r#"{"version":1,"clip":"breeze","joints":[{"node":"fold_a","weight":1.0,"min_deg":-180.0,"max_deg":180.0}]}"#;
    let mixed = plan(&format!(
        r#"{{"skin":"fabric","clip":"breeze","layers":[{{"clip":"gust","mode":"override"}}],"angle":{{"preset":{preset},"angle_deg":10.0}}}}"#
    ));
    let error = mixed.validate(&document).expect_err("a mix and an angle");
    assert!(error.contains("cannot be combined"), "{error}");
    let mismatched = plan(&format!(
        r#"{{"skin":"fabric","clip":"gust","angle":{{"preset":{preset},"angle_deg":10.0}}}}"#
    ));
    let error = mismatched
        .validate(&document)
        .expect_err("a preset on another clip");
    assert!(error.contains("targets clip breeze"), "{error}");
}

/// Path spacing and slot colour tracks change geometry and tint over time.
#[test]
fn evaluation_path_animation_and_slot_colours_move() {
    let document = example("vine");
    let vine = plan(r#"{"skin":"vine","clip":"grow"}"#);
    vine.validate(&document).expect("the vine clip resolves");
    let pres = presentation();
    let start = recipe::frame_at(&document, &vine, 0.0, pres).expect("first frame");
    let grown = recipe::frame_at(&document, &vine, 10.4, pres).expect("grown frame");
    assert!(!start.list.items.is_empty());
    assert_eq!(start.list.items.len(), grown.list.items.len());
    assert_eq!(start.list.items[0].slot, grown.list.items[0].slot);
    assert_ne!(
        start.list.items[0].tint, grown.list.items[0].tint,
        "the slot colour track changes the tint"
    );
    let positions = |frame: &Frame| match &frame.list.items[0].geometry {
        Geometry::Mesh { positions_px, .. } => positions_px.clone(),
        Geometry::Quad {
            center_px, size_px, ..
        } => vec![*center_px, *size_px],
    };
    assert_ne!(
        positions(&start),
        positions(&grown),
        "the path spacing moved the chain"
    );
}

/// A malformed or stale plan reports before any frame is built.
#[test]
fn evaluation_rejects_unknown_fields_and_ids() {
    let document = example("fabric");
    assert!(serde_json::from_str::<recipe::Evaluation>(r#"{"skin":"fabric","time_s":0}"#).is_err());
    let unknown = plan(r#"{"skin":"missing","clip":"breeze"}"#);
    let error = unknown.validate(&document).expect_err("unknown skin");
    assert!(error.contains("unknown skin"), "{error}");
    let clip = plan(r#"{"skin":"fabric","clip":"missing"}"#);
    let error = clip.validate(&document).expect_err("unknown clip");
    assert!(error.contains("unknown clip"), "{error}");
}

/// The recipe targets the same two-halves frame the native host receipt uses.
#[test]
fn recipe_matches_the_native_host_frame() {
    assert_eq!((TARGET_WIDTH, TARGET_HEIGHT), (320, 160));
    assert_eq!(CLEAR_RGBA8, [10, 13, 18, 255]);
    assert!((CLEAR[0] - 10.0 / 255.0).abs() < f64::EPSILON);
    assert_eq!(INSTANCE_SCALE, 0.4);
    assert_eq!(INSTANCES[0].clip, "breeze");
    assert_eq!(INSTANCES[1].clip, "gust");
    assert_eq!(INSTANCES[0].origin_px, [80.0, 100.0]);
    assert_eq!(INSTANCES[1].origin_px, [240.0, 100.0]);
}

/// Each recipe instance draws one untextured quad and one textured triangle mesh.
#[test]
fn recipe_frames_draw_one_quad_and_one_mesh_each() {
    let document = fabric_document();
    let mut total = recipe::GeometryCounts::default();
    for instance in INSTANCES {
        let frame: Frame = recipe::frame(&document, instance).expect("frame for the fabric clip");
        let counts = recipe::geometry_counts(&frame.list);
        assert_eq!(counts.items, 2, "{} items", instance.clip);
        assert_eq!(counts.quads, 1, "{} quads", instance.clip);
        assert_eq!(counts.meshes, 1, "{} meshes", instance.clip);
        assert!(counts.mesh_vertices > 0, "{} vertices", instance.clip);
        assert!(
            counts.mesh_indices.is_multiple_of(3),
            "{} triangles",
            instance.clip
        );
        assert_eq!(
            counts.mesh_indices,
            frame
                .list
                .items
                .iter()
                .filter_map(|item| match &item.geometry {
                    Geometry::Mesh { indices, .. } => Some(indices.len() as u32),
                    Geometry::Quad { .. } => None,
                })
                .sum::<u32>(),
            "{} index count",
            instance.clip
        );
        total.items += counts.items;
        total.quads += counts.quads;
        total.meshes += counts.meshes;
        total.mesh_vertices += counts.mesh_vertices;
        total.mesh_indices += counts.mesh_indices;
    }
    assert_eq!(total.items, 4);
    assert_eq!(total.quads, 2);
    assert_eq!(total.meshes, 2);
    assert!(total.mesh_vertices > 0);
    assert!(total.mesh_indices > 0);
}

/// The two clips differ, so the two halves cannot be the same pixels.
#[test]
fn recipe_clips_are_different_frames() {
    let document = fabric_document();
    let left = recipe::frame(&document, INSTANCES[0]).expect("breeze frame");
    let right = recipe::frame(&document, INSTANCES[1]).expect("gust frame");
    let left_mesh = recipe::geometry_counts(&left.list).mesh_vertices;
    let right_mesh = recipe::geometry_counts(&right.list).mesh_vertices;
    assert!(left_mesh > 0 && right_mesh > 0);
    assert!(
        left.list.items != right.list.items || left_mesh != right_mesh,
        "the two sampled clips produce different draw lists"
    );
}

/// A document without a skin is reported, never silently drawn empty.
#[test]
fn recipe_reports_a_document_without_a_skin() {
    let document = fabric_document();
    let mut bare = document;
    bare.skins.clear();
    let error = recipe::frame(&bare, INSTANCES[0]).expect_err("no skin is an error");
    assert_eq!(error, "the project has no skin");
}
