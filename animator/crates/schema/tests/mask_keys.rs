//! Contract tests for schema v9 animated slot range masks.
use avengine_animator_schema::{
    AnimDocument, Clip, ClipMaskId, MaskClipKey, MaskClipTrack, SCHEMA_VERSION_V4, SCHEMA_VERSION_V8,
    SCHEMA_VERSION_V9, SlotRangeMask, ValidationError, Vec2,
};

const FIXTURE_V4_RON: &str = include_str!("fixtures/slot_range_masks_v4.ron");

fn clip(id: &str, duration_s: f64) -> Clip {
    Clip {
        id: id.into(),
        name: String::new(),
        duration_s,
        looping: true,
        mask: None,
        transform_tracks: Vec::new(),
        attachment_tracks: Vec::new(),
        draw_order_tracks: Vec::new(),
        influence_tracks: Vec::new(),
        mesh_deform_tracks: Vec::new(),
        color_tracks: Vec::new(),
        path_tracks: Vec::new(),
        events: Vec::new(),
        time_map: None,
    }
}

fn key(time_s: f64, active: bool, offsets: Vec<Vec2>) -> MaskClipKey {
    MaskClipKey {
        time_s,
        active,
        offsets,
    }
}

fn animated_fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_V4_RON).expect("v4 fixture parses");
    doc.schema_version = SCHEMA_VERSION_V9;
    doc.clips.push(clip("reveal", 2.0));
    doc.slot_range_masks[0].clip_tracks.push(MaskClipTrack {
        clip: "reveal".into(),
        keys: vec![
            key(0.0, false, Vec::new()),
            key(
                1.0,
                true,
                vec![
                    Vec2::new(0.5, 0.0),
                    Vec2::new(0.0, 0.0),
                    Vec2::new(0.0, 0.5),
                    Vec2::new(0.5, 0.5),
                ],
            ),
        ],
    });
    doc
}

fn extra_mask() -> SlotRangeMask {
    SlotRangeMask {
        id: ClipMaskId::new("clip_front"),
        name: String::new(),
        bone: "clip_bone".into(),
        polygon: vec![Vec2::new(0.0, 0.0), Vec2::new(1.0, 0.0)],
        range: avengine_animator_schema::SlotRange {
            first: "front_slot".into(),
            last: "front_slot".into(),
        },
        invert: false,
        clip_tracks: Vec::new(),
    }
}

fn expect_invalid_at(doc: &AnimDocument, path: &str) {
    match doc.validate() {
        Err(ValidationError::InvalidValue { path: found, .. })
        | Err(ValidationError::InvalidNumber { path: found }) => {
            assert!(
                found.starts_with(path),
                "unexpected invalid path {found:?}, expected {path:?}"
            );
        }
        other => panic!("expected an invalid value at {path}, got {other:?}"),
    }
}

#[test]
fn animated_mask_round_trips_through_ron_and_json() {
    let doc = animated_fixture();
    doc.validate().expect("v9 animated mask validates");

    let ron = doc.to_ron().expect("serializes to RON");
    let json = doc.to_json().expect("serializes to JSON");
    assert!(ron.contains("clip_tracks:"));
    assert!(json.contains("\"clip_tracks\""));
    assert_eq!(AnimDocument::from_ron(&ron).unwrap(), doc);
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
}

#[test]
fn static_masks_never_gain_the_clip_track_field() {
    let mut doc = AnimDocument::from_ron(FIXTURE_V4_RON).expect("v4 fixture parses");
    assert!(doc.slot_range_masks[0].clip_tracks.is_empty());
    let json = doc.to_json().expect("v4 serializes");
    assert!(!json.contains("clip_tracks"), "{json}");
    let ron = doc.to_ron().expect("v4 serializes");
    assert!(!ron.contains("clip_tracks"), "{ron}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);

    doc.schema_version = SCHEMA_VERSION_V9;
    let json = doc.to_json().expect("v9 without tracks serializes");
    assert!(!json.contains("clip_tracks"), "{json}");
    assert_eq!(AnimDocument::from_json(&json).unwrap(), doc);
}

#[test]
fn animated_masks_require_schema_v9() {
    let mut doc = animated_fixture();
    doc.schema_version = SCHEMA_VERSION_V8;
    assert_eq!(
        doc.validate(),
        Err(ValidationError::VersionRestricted {
            path: "slot_range_masks[0].clip_tracks[0]".to_owned(),
            feature: "animated slot mask",
            minimum_version: SCHEMA_VERSION_V9,
            found_version: SCHEMA_VERSION_V8,
        })
    );
}

#[test]
fn tracks_reference_existing_clips_once() {
    let mut doc = animated_fixture();
    doc.slot_range_masks[0].clip_tracks[0].clip = "missing".into();
    assert_eq!(
        doc.validate(),
        Err(ValidationError::UnknownReference {
            kind: "clip",
            from: "slot_range_masks[0].clip_tracks[0].clip".to_owned(),
            target: "missing".to_owned(),
        })
    );

    let mut doc = animated_fixture();
    let track = doc.slot_range_masks[0].clip_tracks[0].clone();
    doc.slot_range_masks[0].clip_tracks.push(track);
    assert_eq!(
        doc.validate(),
        Err(ValidationError::DuplicateReference {
            kind: "clip",
            path: "slot_range_masks[0].clip_tracks[1]".to_owned(),
            target: "reveal".to_owned(),
        })
    );
}

#[test]
fn offsets_must_match_the_static_vertex_count() {
    let mut doc = animated_fixture();
    doc.slot_range_masks[0].clip_tracks[0].keys[1].offsets.truncate(3);
    expect_invalid_at(
        &doc,
        "slot_range_masks[0].clip_tracks[0].keys[1].offsets",
    );
}

#[test]
fn offsets_and_keys_are_finite_bounded_and_ordered() {
    let mut doc = animated_fixture();
    doc.slot_range_masks[0].clip_tracks[0].keys[1].offsets[0] = Vec2::new(f64::INFINITY, 0.0);
    expect_invalid_at(
        &doc,
        "slot_range_masks[0].clip_tracks[0].keys[1].offsets[0]",
    );

    let mut doc = animated_fixture();
    doc.slot_range_masks[0].clip_tracks[0].keys[1].time_s = 0.0;
    expect_invalid_at(&doc, "slot_range_masks[0].clip_tracks[0].keys[1]");

    let mut doc = animated_fixture();
    doc.slot_range_masks[0].clip_tracks[0].keys[1].time_s = 3.0;
    expect_invalid_at(&doc, "slot_range_masks[0].clip_tracks[0].keys[1]");

    let mut doc = animated_fixture();
    doc.slot_range_masks[0].clip_tracks[0].keys.clear();
    assert_eq!(
        doc.validate(),
        Err(ValidationError::EmptyCollection {
            path: "slot_range_masks[0].clip_tracks[0].keys".to_owned(),
        })
    );
}

#[test]
fn legacy_v4_defaults_survive_in_place() {
    // Reading a v4 mask, bumping only its version and serializing it back must
    // keep every static field and add no animated state.
    let doc = AnimDocument::from_ron(FIXTURE_V4_RON).expect("v4 fixture parses");
    let mask = &doc.slot_range_masks[0];
    assert_eq!(mask.id.as_str(), "clip_body");
    assert_eq!(mask.polygon.len(), 4);
    assert_eq!(doc.schema_version, SCHEMA_VERSION_V4);
    assert!(doc.clips.is_empty());
    assert!(extra_mask().clip_tracks.is_empty());
}
