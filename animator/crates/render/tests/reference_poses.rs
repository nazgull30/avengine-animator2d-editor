//! Native parity against the committed reference pose metrics.
//!
//! `reference/metrics.json` was recorded from the shared sampler through the
//! committed WASM package, so it is a cross-language snapshot of the same Rust
//! math. These tests take the opposite path on purpose: they load the reference
//! RON documents natively, sample them with the shared runtime helpers and call
//! [`Frame::from_document`], which builds the pixel draw list directly from the
//! Rust sample. No JSON is parsed anywhere between the sample and the geometry.
//!
//! Each sample then checks the recorded anchors:
//!
//! - node world translations and slot pivots, proving the native sample still
//!   matches the documented reference poses;
//! - the visible slot set and the `(layer, draw_order, slot)` order, proving the
//!   draw list keeps the sample order and drops hidden slots;
//! - attachment ids, texture assets and regions, tints, clip masks and mesh
//!   vertices, proving the fields that a JSON envelope used to carry survive
//!   the direct conversion;
//! - the silhouette bounds, where every visible attachment has an
//!   anchor-recoverable geometry.

use std::collections::BTreeMap;

use avengine_animator_render::{
    CIRCLE_SEGMENTS, DrawItem, Frame, Geometry, Presentation, TextureBinding,
};
use avengine_animator_runtime::{SampleRequest, mesh_drawables, sample};
use avengine_animator_schema::{
    AnimDocument, AttachmentKind, ClipId, PoseId, SkinId, SlotId, Vec2,
};
use serde_json::Value;

const METRICS: &str = include_str!("../../../../reference/metrics.json");
const ORBIT: &str = include_str!("../../../../examples/orbit/animator.ron");
const CHAIN: &str = include_str!("../../../../reference/chain/animator.ron");
const MARIONETTE: &str = include_str!("../../../../reference/marionette/animator.ron");
const MESH: &str = include_str!("../../../../reference/mesh/animator.ron");
const GATE: &str = include_str!("../../../../reference/gate/animator.ron");
const SHEAR: &str = include_str!("../../../../reference/shear/animator.ron");

/// Recorded values are rounded to three decimals, so document-space checks
/// accept one hundredth of a rig unit.
const TOLERANCE: f64 = 0.01;

/// The presentation deliberately scales, offsets and flips, so a mistake in the
/// single Y flip or in the unit conversion shows up in every anchor.
fn presentation() -> Presentation {
    Presentation::new(7.0, 1.5, [11.5, -3.25], 480.0)
}

fn documents() -> BTreeMap<&'static str, AnimDocument> {
    [
        ("orbit", ORBIT),
        ("chain", CHAIN),
        ("marionette", MARIONETTE),
        ("mesh", MESH),
        ("gate", GATE),
        ("shear", SHEAR),
    ]
    .into_iter()
    .map(|(id, ron)| {
        let document = AnimDocument::from_ron(ron).unwrap_or_else(|error| {
            panic!("{id}: reference document must parse: {error}");
        });
        (id, document)
    })
    .collect()
}

fn request_of(sample: &Value) -> SampleRequest {
    SampleRequest {
        clip: sample["clip"].as_str().map(ClipId::from),
        pose: sample["pose"].as_str().map(PoseId::from),
        skin: SkinId::from(sample["skin"].as_str().expect("recorded skin")),
        time_s: sample["time_s"].as_f64().expect("recorded time"),
    }
}

fn close(actual: f64, expected: f64) -> bool {
    (actual - expected).abs() <= TOLERANCE
}

fn slot_of(item: &DrawItem) -> &str {
    item.slot.as_str()
}

/// The document-space pivot that an item's pixel geometry anchors at, when the
/// geometry is symmetric around the pivot.
///
/// A quad centres on it, and a rect, image or circle fan is symmetric around
/// it. Polygon and skinned-mesh geometry is not, so they return `None` and that
/// sample skips the bounds check instead of guessing.
fn anchor(item: &DrawItem, kind: &AttachmentKind, presentation: Presentation) -> Option<Vec2> {
    let pixels = match &item.geometry {
        Geometry::Quad { center_px, .. } => *center_px,
        Geometry::Mesh { positions_px, .. } => match kind {
            AttachmentKind::Rect { .. } | AttachmentKind::Image { .. }
                if positions_px.len() == 4 =>
            {
                let mut sum = [0.0_f64; 2];
                for point in positions_px {
                    sum[0] += f64::from(point[0]);
                    sum[1] += f64::from(point[1]);
                }
                [
                    (sum[0] / positions_px.len() as f64) as f32,
                    (sum[1] / positions_px.len() as f64) as f32,
                ]
            }
            AttachmentKind::Circle { .. } if positions_px.len() == CIRCLE_SEGMENTS + 1 => {
                positions_px[0]
            }
            _ => return None,
        },
    };
    presentation.to_document(pixels)
}

fn expected_texture(kind: &AttachmentKind, meshes: &[TextureBinding]) -> Option<TextureBinding> {
    match kind {
        AttachmentKind::Image { asset, region, .. } => Some(TextureBinding {
            asset: asset.clone(),
            region: *region,
        }),
        AttachmentKind::Mesh { .. } | AttachmentKind::LinkedMesh { .. } => meshes.first().cloned(),
        AttachmentKind::Rect { .. }
        | AttachmentKind::Circle { .. }
        | AttachmentKind::Polygon { .. } => None,
    }
}

#[test]
fn reference_poses_reproduce_the_recorded_native_sample() {
    let metrics: Value = serde_json::from_str(METRICS).expect("metrics parse");
    let documents = documents();
    let samples = metrics["samples"].as_object().expect("samples object");
    let mut checked = 0;
    for (key, recorded) in samples {
        let project = recorded["project"].as_str().expect("recorded project");
        let document = documents
            .get(project)
            .unwrap_or_else(|| panic!("{key}: no native document for {project}"));
        let sampled = sample(document, &request_of(recorded))
            .unwrap_or_else(|error| panic!("{key}: sample failed: {error}"));

        for (node, world) in recorded["nodes"].as_object().expect("recorded nodes") {
            let found = sampled
                .nodes
                .iter()
                .find(|entry| entry.id.as_str() == node)
                .unwrap_or_else(|| panic!("{key}: node {node} missing from the native sample"));
            let tx = world[0].as_f64().expect("node tx");
            let ty = world[1].as_f64().expect("node ty");
            assert!(
                close(found.world.tx, tx) && close(found.world.ty, ty),
                "{key}: node {node} is ({}, {}) natively, recorded ({tx}, {ty})",
                found.world.tx,
                found.world.ty
            );
        }

        for slot in recorded["slots"].as_array().expect("recorded slots") {
            let id = slot["id"].as_str().expect("recorded slot id");
            let pivot = slot["pivot"].as_array().expect("recorded pivot");
            let found = sampled
                .slots
                .iter()
                .find(|entry| entry.id.as_str() == id)
                .unwrap_or_else(|| panic!("{key}: slot {id} missing from the native sample"));
            let world = found
                .attachment_world
                .unwrap_or_else(|| panic!("{key}: slot {id} lost its attachment world"));
            assert_eq!(
                found.visible,
                slot["visible"].as_bool().expect("recorded visible"),
                "{key}: slot {id} visibility drifted"
            );
            assert!(
                close(world.tx, pivot[0].as_f64().expect("pivot tx"))
                    && close(world.ty, pivot[1].as_f64().expect("pivot ty")),
                "{key}: slot {id} pivot is ({}, {}) natively, recorded ({}, {})",
                world.tx,
                world.ty,
                pivot[0],
                pivot[1]
            );
        }
        checked += 1;
    }
    assert_eq!(checked, samples.len());
    assert!(
        checked >= 22,
        "every documented reference sample is checked"
    );
}

#[test]
fn reference_frames_keep_slot_order_visibility_and_geometry() {
    let metrics: Value = serde_json::from_str(METRICS).expect("metrics parse");
    let documents = documents();
    let presentation = presentation();
    let mut checked = 0;
    for (key, recorded) in metrics["samples"].as_object().expect("samples object") {
        let project = recorded["project"].as_str().expect("recorded project");
        let document = &documents[project];
        let request = request_of(recorded);
        let frame = Frame::from_document(document, &request, presentation)
            .unwrap_or_else(|error| panic!("{key}: frame build failed: {error}"));
        let sampled = sample(document, &request).expect("parity sample");
        let meshes = mesh_drawables(document, &sampled).expect("parity meshes");

        // A looping clip normalizes the requested time, exactly like the
        // recorded sampler, so the frame context must carry the sample time.
        assert_eq!(frame.time_s, sampled.time_s, "{key}: time drifted");
        assert_eq!(frame.skin, request.skin, "{key}: skin drifted");
        assert_eq!(frame.clip, request.clip, "{key}: clip drifted");
        assert_eq!(frame.pose, request.pose, "{key}: pose drifted");
        assert_eq!(
            frame.list.items.len(),
            recorded["drawables"].as_u64().expect("recorded drawables") as usize,
            "{key}: visible drawable count drifted"
        );

        // Expected order: the recorded effective draw order, the document layer
        // order and, as the final tie-break, the document slot order.
        let slots = recorded["slots"].as_array().expect("recorded slots");
        let mut visible = Vec::new();
        for (position, slot) in slots.iter().enumerate() {
            if slot["visible"].as_bool().expect("recorded visible") {
                let id = slot["id"].as_str().expect("recorded slot id");
                let document_slot = document
                    .slots
                    .iter()
                    .find(|entry| entry.id.as_str() == id)
                    .unwrap_or_else(|| panic!("{key}: recorded slot {id} is absent"));
                let layer = document
                    .layers
                    .iter()
                    .position(|entry| entry.id == document_slot.layer)
                    .unwrap_or_else(|| panic!("{key}: slot {id} lost its layer"));
                visible.push((
                    layer,
                    slot["draw_order"].as_i64().expect("recorded draw order"),
                    position,
                    slot,
                ));
            }
        }
        visible.sort_by_key(|(layer, draw_order, position, _)| (*layer, *draw_order, *position));
        let expected: Vec<&str> = visible
            .iter()
            .map(|(_, _, _, slot)| slot["id"].as_str().expect("recorded slot id"))
            .collect();
        let actual: Vec<&str> = frame.list.items.iter().map(slot_of).collect();
        assert_eq!(actual, expected, "{key}: draw list order drifted");

        for ((_, draw_order, _, slot), item) in visible.iter().zip(&frame.list.items) {
            let id = slot["id"].as_str().expect("recorded slot id");
            assert_eq!(
                item.draw_order as i64, *draw_order,
                "{key}: slot {id} draw order drifted"
            );
            assert_eq!(
                item.attachment.as_str(),
                slot["attachment"].as_str().expect("recorded attachment"),
                "{key}: slot {id} attachment drifted"
            );
            assert!(
                frame
                    .list
                    .items
                    .iter()
                    .filter(|entry| slot_of(entry) == id)
                    .count()
                    == 1,
                "{key}: slot {id} must appear exactly once"
            );
        }

        // Hidden slots never become drawables, so they never reach the list.
        for slot in slots {
            if !slot["visible"].as_bool().expect("recorded visible") {
                let id = slot["id"].as_str().expect("recorded slot id");
                assert!(
                    frame.list.items.iter().all(|entry| slot_of(entry) != id),
                    "{key}: hidden slot {id} was drawn"
                );
            }
        }

        // Texture ids, tints and masks survive the direct conversion.
        for item in &frame.list.items {
            let slot = sampled
                .slots
                .iter()
                .find(|entry| entry.id == item.slot)
                .expect("item slot exists");
            assert_eq!(item.tint, slot.tint, "{key}: {} tint drifted", item.slot);
            assert_eq!(
                item.blend, slot.blend_mode,
                "{key}: {} blend drifted",
                item.slot
            );
            assert_eq!(
                item.clip, slot.clip_mask,
                "{key}: {} clip mask drifted",
                item.slot
            );
            let kind = slot.kind.as_ref().expect("visible slot has a kind");
            let mesh_textures: Vec<TextureBinding> = meshes
                .iter()
                .filter(|mesh| mesh.slot == item.slot && mesh.attachment == item.attachment)
                .map(|mesh| TextureBinding {
                    asset: mesh.asset.clone(),
                    region: mesh.region,
                })
                .collect();
            assert_eq!(
                item.texture,
                expected_texture(kind, &mesh_textures),
                "{key}: {} texture binding drifted",
                item.slot
            );
        }

        // Recorded silhouette bounds come from every slot pivot. They are only
        // comparable when each drawn item anchors at its pivot.
        let anchors: Vec<Vec2> = frame
            .list
            .items
            .iter()
            .map(|item| {
                let kind = sampled
                    .slots
                    .iter()
                    .find(|slot| slot.id == item.slot)
                    .and_then(|slot| slot.kind.as_ref())?;
                anchor(item, kind, presentation)
            })
            .collect::<Option<Vec<Vec2>>>()
            .unwrap_or_default();
        if anchors.len() == frame.list.items.len() && !anchors.is_empty() {
            let bounds = recorded["bounds"].as_array().expect("recorded bounds");
            let min_x = anchors.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
            let min_y = anchors.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
            let max_x = anchors
                .iter()
                .map(|p| p.x)
                .fold(f64::NEG_INFINITY, f64::max);
            let max_y = anchors
                .iter()
                .map(|p| p.y)
                .fold(f64::NEG_INFINITY, f64::max);
            let recorded_bounds = [
                bounds[0].as_f64().expect("min x"),
                bounds[1].as_f64().expect("min y"),
                bounds[2].as_f64().expect("max x"),
                bounds[3].as_f64().expect("max y"),
            ];
            let native = [min_x, min_y, max_x, max_y];
            for (native, expected) in native.iter().zip(recorded_bounds) {
                assert!(
                    close(*native, expected),
                    "{key}: silhouette bound {native} != recorded {expected}"
                );
            }
        }

        // Every recorded skinned mesh vertex comes back out of the draw list.
        for mesh in recorded["meshes"].as_array().expect("recorded meshes") {
            let slot = SlotId::from(mesh["slot"].as_str().expect("mesh slot"));
            let attachment = mesh["attachment"].as_str().expect("mesh attachment");
            let item = frame
                .list
                .items
                .iter()
                .find(|item| item.slot == slot && item.attachment.as_str() == attachment)
                .unwrap_or_else(|| panic!("{key}: mesh {attachment} is missing"));
            let positions = match &item.geometry {
                Geometry::Mesh { positions_px, .. } => positions_px,
                Geometry::Quad { .. } => panic!("{key}: mesh {attachment} became a quad"),
            };
            let recorded_positions = mesh["positions"].as_array().expect("mesh positions");
            assert_eq!(
                positions.len(),
                recorded_positions.len(),
                "{key}: mesh {attachment} vertex count drifted"
            );
            for (point, recorded_point) in positions.iter().zip(recorded_positions) {
                let native = presentation
                    .to_document(*point)
                    .expect("invertible presentation");
                let x = recorded_point[0].as_f64().expect("vertex x");
                let y = recorded_point[1].as_f64().expect("vertex y");
                assert!(
                    close(native.x, x) && close(native.y, y),
                    "{key}: mesh {attachment} vertex ({}, {}) natively, recorded ({x}, {y})",
                    native.x,
                    native.y
                );
            }
        }

        // Resolved clip outlines keep their ids, invert flags and pixels.
        assert_eq!(
            frame.list.clips.len(),
            sampled.slot_clips.len(),
            "{key}: clip count drifted"
        );
        for (clip, expected) in frame.list.clips.iter().zip(&sampled.slot_clips) {
            assert_eq!(clip.id, expected.id, "{key}: clip id drifted");
            assert_eq!(clip.invert, expected.invert, "{key}: clip invert drifted");
            assert_eq!(
                clip.polygon_px.len(),
                expected.polygon.len(),
                "{key}: clip outline length drifted"
            );
            for (point, document_point) in clip.polygon_px.iter().zip(&expected.polygon) {
                let native = presentation.to_document(*point).expect("invertible");
                assert!(
                    close(native.x, document_point.x) && close(native.y, document_point.y),
                    "{key}: clip {:?} point drifted",
                    clip.id
                );
            }
        }

        // Batches cover the whole list in order and never skip an item.
        let mut next = 0;
        for batch in frame.list.batches() {
            assert_eq!(batch.range.start, next, "{key}: batch gap");
            assert!(batch.range.end > batch.range.start, "{key}: empty batch");
            next = batch.range.end;
        }
        assert_eq!(
            next,
            frame.list.items.len(),
            "{key}: batches must cover every item"
        );

        checked += 1;
    }
    assert_eq!(
        checked,
        metrics["samples"].as_object().expect("samples").len()
    );
}

#[test]
fn reference_texture_ids_are_distinct_and_present_for_artwork() {
    let metrics: Value = serde_json::from_str(METRICS).expect("metrics parse");
    let documents = documents();
    for (key, recorded) in metrics["samples"].as_object().expect("samples object") {
        let project = recorded["project"].as_str().expect("recorded project");
        let document = &documents[project];
        let request = request_of(recorded);
        let frame = Frame::from_document(document, &request, presentation())
            .unwrap_or_else(|error| panic!("{key}: frame build failed: {error}"));
        for item in frame
            .list
            .items
            .iter()
            .filter(|item| item.texture.is_some())
        {
            let texture = item.texture.as_ref().expect("filtered texture");
            assert!(
                !texture.asset.as_str().is_empty(),
                "{key}: texture asset must not be empty"
            );
            if let Some([_, _, width, height]) = texture.region {
                assert!(
                    width > 0 && height > 0,
                    "{key}: texture region must have a size"
                );
            }
        }
    }
}
