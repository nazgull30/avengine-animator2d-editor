//! Runtime tests for schema v4 slot range clipping masks.
use avengine_animator_runtime::{Sample, SampleRequest, sample};
use avengine_animator_schema::{AnimDocument, SlotRangeMask, Vec2};

const FIXTURE_V1_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");
const FIXTURE_V4_RON: &str = include_str!("../../schema/tests/fixtures/slot_range_masks_v4.ron");

fn fixture_v4() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V4_RON).expect("v4 slot range fixture parses and validates")
}

fn fixture_v1() -> AnimDocument {
    AnimDocument::from_ron(FIXTURE_V1_RON).expect("v1 fixture parses and validates")
}

fn request() -> SampleRequest {
    SampleRequest {
        clip: None,
        pose: None,
        skin: "default".into(),
        time_s: 0.0,
    }
}

fn drawable<'a>(sample: &'a Sample, slot: &str) -> &'a avengine_animator_runtime::Drawable {
    sample
        .drawables
        .iter()
        .find(|drawable| drawable.slot.as_str() == slot)
        .expect("drawable present")
}

fn approx(point: Vec2, expected: Vec2) {
    const EPSILON: f64 = 1e-9;
    assert!(
        (point.x - expected.x).abs() <= EPSILON && (point.y - expected.y).abs() <= EPSILON,
        "expected {expected:?} but got {point:?}"
    );
}

#[test]
fn only_the_slot_range_is_clipped() {
    let doc = fixture_v4();
    let sampled = sample(&doc, &request()).expect("fixture samples");
    assert_eq!(sampled.slot_clips.len(), 1);
    assert_eq!(sampled.slot_clips[0].id.as_str(), "clip_body");

    // Slots outside the range draw normally and carry no clip association.
    for outer in ["back_slot", "front_slot"] {
        let drawable = drawable(&sampled, outer);
        assert!(drawable.clip_mask.is_none(), "{outer} must stay unclipped");
    }
    assert!(sampled.slots.iter().all(|slot| slot.visible));

    // Slots inside the inclusive range are clipped, not hidden.
    for inner in ["torso_slot", "arm_slot"] {
        let drawable = drawable(&sampled, inner);
        assert_eq!(
            drawable.clip_mask.as_ref().map(|id| id.as_str()),
            Some("clip_body"),
            "{inner} must be clipped"
        );
    }
    // Draw order is unchanged by clipping.
    let slots: Vec<&str> = sampled
        .drawables
        .iter()
        .map(|drawable| drawable.slot.as_str())
        .collect();
    assert_eq!(slots, ["back_slot", "torso_slot", "arm_slot", "front_slot"]);
}

#[test]
fn clip_outline_is_transformed_by_its_bone() {
    let doc = fixture_v4();
    let sampled = sample(&doc, &request()).expect("fixture samples");
    let clip = &sampled.slot_clips[0];
    assert_eq!(clip.bone.as_str(), "clip_bone");
    let polygon = &clip.polygon;
    assert_eq!(polygon.len(), 4);
    approx(polygon[0], Vec2::new(2.0, 0.0));
    approx(polygon[1], Vec2::new(4.0, 0.0));
    approx(polygon[2], Vec2::new(4.0, 2.0));
    approx(polygon[3], Vec2::new(2.0, 2.0));
}

#[test]
fn rotated_clip_bone_rotates_the_mask() {
    let mut doc = fixture_v4();
    let bone = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "clip_bone")
        .expect("clip bone exists");
    bone.local.translation = Vec2::new(1.0, 0.0);
    bone.local.rotation_rad = std::f64::consts::FRAC_PI_2;
    doc.validate().expect("edited fixture validates");

    let sampled = sample(&doc, &request()).expect("rotated fixture samples");
    let polygon = &sampled.slot_clips[0].polygon;
    // T(1, 0) * R(90 deg) maps (x, y) to (1 - y, x).
    approx(polygon[0], Vec2::new(1.0, 0.0));
    approx(polygon[1], Vec2::new(1.0, 2.0));
    approx(polygon[2], Vec2::new(-1.0, 2.0));
    approx(polygon[3], Vec2::new(-1.0, 0.0));
}

#[test]
fn inverted_mask_is_resolved_and_still_clips_its_range() {
    let mut doc = fixture_v4();
    doc.slot_range_masks[0].invert = true;
    doc.validate().expect("inverted fixture validates");
    let sampled = sample(&doc, &request()).expect("inverted fixture samples");
    assert!(sampled.slot_clips[0].invert);
    assert_eq!(
        drawable(&sampled, "torso_slot")
            .clip_mask
            .as_ref()
            .map(|id| id.as_str()),
        Some("clip_body")
    );
    assert!(drawable(&sampled, "back_slot").clip_mask.is_none());
}

#[test]
fn legacy_samples_are_unchanged() {
    let doc = fixture_v1();
    let sampled = sample(
        &doc,
        &SampleRequest {
            clip: Some("idle".into()),
            pose: None,
            skin: "default".into(),
            time_s: 0.25,
        },
    )
    .expect("v1 fixture samples");
    assert!(sampled.slot_clips.is_empty());
    assert!(
        sampled
            .drawables
            .iter()
            .all(|drawable| drawable.clip_mask.is_none())
    );
    let json = serde_json::to_string(&sampled).expect("sample serializes");
    assert!(!json.contains("slot_clips"), "{json}");
    assert!(!json.contains("clip_mask"), "{json}");
}

#[test]
fn additional_ranges_keep_document_order() {
    let mut doc = fixture_v4();
    doc.slot_range_masks.push(SlotRangeMask {
        id: "clip_front".into(),
        name: String::new(),
        bone: "root".into(),
        polygon: vec![
            Vec2::new(-1.0, -1.0),
            Vec2::new(1.0, -1.0),
            Vec2::new(0.0, 1.0),
        ],
        range: avengine_animator_schema::SlotRange {
            first: "front_slot".into(),
            last: "front_slot".into(),
        },
        invert: false,
        clip_tracks: Vec::new(),
    });
    doc.validate().expect("two ranges validate");
    let sampled = sample(&doc, &request()).expect("two ranges sample");
    let ids: Vec<&str> = sampled
        .slot_clips
        .iter()
        .map(|clip| clip.id.as_str())
        .collect();
    assert_eq!(ids, ["clip_body", "clip_front"]);
    assert_eq!(
        drawable(&sampled, "front_slot")
            .clip_mask
            .as_ref()
            .map(|id| id.as_str()),
        Some("clip_front")
    );
}

#[test]
fn mask_bone_honours_independent_rotation_inheritance() {
    // The clip bone sits under a rotated root. Turning off only its rotation
    // inheritance must keep the mask polygon in document axes, while the slots
    // that still inherit rotate with the skeleton.
    let mut doc = fixture_v4();
    let root = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "root")
        .expect("root exists");
    root.local.rotation_rad = std::f64::consts::FRAC_PI_2;
    let clip_bone = doc
        .skeleton
        .nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "clip_bone")
        .expect("clip bone exists");
    clip_bone.inherit_rotation = false;
    doc.validate().expect("non-inheriting clip bone validates");

    let sampled = sample(&doc, &request()).expect("edited fixture samples");
    let polygon = &sampled.slot_clips[0].polygon;
    // T(2, 0) with the root rotation ignored, so (x, y) maps to (2 + x, y).
    approx(polygon[0], Vec2::new(2.0, 0.0));
    approx(polygon[1], Vec2::new(4.0, 0.0));
    approx(polygon[2], Vec2::new(4.0, 2.0));
    approx(polygon[3], Vec2::new(2.0, 2.0));

    // The inheriting torso slot still carries the rotated parent frame: the
    // root's 90 degree turn maps the torso's local (0, 1) offset to (-1, 0).
    let torso = sampled
        .nodes
        .iter()
        .find(|node| node.id.as_str() == "torso")
        .expect("torso sampled");
    approx(
        torso.world.transform_point(Vec2::new(0.0, 0.0)),
        Vec2::new(-1.0, 0.0),
    );
}
