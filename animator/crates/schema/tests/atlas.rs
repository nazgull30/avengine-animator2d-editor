//! Atlas record contract: v1 compatibility, v2 trim, rotation and pivot
//! placement, validation codes, deterministic edits and RON-free JSON round
//! trips.

use avengine_animator_schema::{
    ATLAS_FORMAT, ATLAS_VERSION, AssetId, AtlasAssetRecord, AtlasErrorCode, AtlasMetadata,
    AtlasPivot, AtlasRect, AtlasRegionRecord, AtlasSize, source_point_to_cell, source_rect_to_cell,
};

const V1: &str = r#"{
  "format": "avengine.texture-atlas",
  "version": 1,
  "image": "orbit.atlas.png",
  "size": { "width": 64, "height": 32 },
  "padding": 1,
  "regions": [
    {
      "asset": "orbit.chest",
      "path": "textures/orbit.chest.png",
      "x": 1,
      "y": 1,
      "width": 20,
      "height": 10,
      "source": { "width": 20, "height": 10 }
    }
  ]
}"#;

const V2: &str = r#"{
  "format": "avengine.texture-atlas",
  "version": 2,
  "image": "spineboy.atlas.png",
  "size": { "width": 128, "height": 64 },
  "padding": 1,
  "regions": [
    {
      "asset": "spineboy.torso",
      "path": null,
      "x": 4,
      "y": 8,
      "width": 20,
      "height": 10,
      "source": { "width": 10, "height": 20 },
      "trim": { "x": 2, "y": 4, "width": 3, "height": 6 },
      "rotated": 90,
      "pivot": { "x": 5, "y": 10 }
    },
    {
      "asset": "spineboy.arm",
      "path": "parts/arm.png",
      "x": 40,
      "y": 8,
      "width": 8,
      "height": 8,
      "source": { "width": 8, "height": 8 }
    }
  ],
  "assets": [
    { "asset": "spineboy.torso", "path": null, "source": { "width": 10, "height": 20 } }
  ]
}"#;

fn asset(id: &str) -> AssetId {
    AssetId::new(id)
}

#[test]
fn v1_records_parse_unchanged() {
    let record = AtlasMetadata::parse_json(V1).expect("v1 record parses");
    assert_eq!(record.format, ATLAS_FORMAT);
    assert_eq!(record.version, 1);
    assert_eq!(record.size, AtlasSize::new(64, 32));
    assert_eq!(record.padding, 1);
    assert!(record.assets.is_none());
    let region = record.region(&asset("orbit.chest")).expect("region");
    assert_eq!((region.x, region.y), (1, 1));
    assert_eq!(region.source_size(), AtlasSize::new(20, 10));
    assert_eq!(region.trim_rect(), AtlasRect::new(0, 0, 20, 10));
    assert_eq!(region.quarter_turns(), 0);
    assert_eq!(region.source_pivot(), (10.0, 5.0));
    let placement = record
        .placement(&asset("orbit.chest"))
        .expect("placement");
    assert_eq!(placement.region, [1, 1, 20, 10]);
    assert_eq!(placement.size_px, [20.0, 10.0]);
    assert_eq!(placement.offset_px, [0.0, 0.0]);
    assert_eq!(placement.rotation_rad, 0.0);
    assert!(!placement.trimmed);
}

#[test]
fn v1_records_serialize_the_same_members() {
    let record = AtlasMetadata::parse_json(V1).expect("v1 record parses");
    let text = record.to_json_pretty().expect("writes");
    let reparsed: serde_json::Value = serde_json::from_str(&text).expect("valid json");
    let region = &reparsed["regions"][0];
    for member in ["asset", "path", "x", "y", "width", "height", "source"] {
        assert!(region.get(member).is_some(), "{member} is written");
    }
    for member in ["trim", "rotated", "pivot"] {
        assert!(
            region.get(member).is_none(),
            "{member} stays absent on a v1 record"
        );
    }
    assert!(reparsed.get("assets").is_none());
    assert_eq!(AtlasMetadata::parse_json(&text).expect("round trips"), record);
}

#[test]
fn v2_trim_and_rotation_resolve_to_a_placement() {
    let record = AtlasMetadata::parse_json(V2).expect("v2 record parses");
    assert_eq!(record.version, ATLAS_VERSION);
    let region = record.region(&asset("spineboy.torso")).expect("region");
    // The 90-degree turn swaps the 10x20 source into a 20x10 cell.
    assert_eq!((region.width, region.height), (20, 10));
    assert_eq!(region.visible_cell(), AtlasRect::new(14, 10, 6, 3));
    let placement = record
        .placement(&asset("spineboy.torso"))
        .expect("placement resolves");
    assert_eq!(placement.region, [14, 10, 6, 3]);
    assert_eq!(placement.size_px, [6.0, 3.0]);
    // Pivot at the source centre, so the untrimmed artwork is centred.
    assert_eq!(placement.offset_px, [0.0, 0.0]);
    assert!((placement.rotation_rad - std::f64::consts::FRAC_PI_2).abs() < 1e-12);
    assert_eq!(placement.rotated, 90);
    assert!(placement.trimmed);
    let size = placement.size(0.5);
    assert_eq!((size.x, size.y), (3.0, 1.5));
    let pivot = placement.pivot(0.5);
    assert_eq!((pivot.offset.x, pivot.offset.y), (0.0, 0.0));
    // An untrimmed region keeps the whole cell as its region.
    let arm = record.placement(&asset("spineboy.arm")).expect("placement");
    assert_eq!(arm.region, [40, 8, 8, 8]);
    assert_eq!(arm.size_px, [8.0, 8.0]);
}

#[test]
fn a_pivot_offsets_the_visible_artwork_in_document_units() {
    let mut record = AtlasMetadata::parse_json(V1).expect("v1 record parses");
    record
        .set_pivot(&asset("orbit.chest"), AtlasPivot::new(0.0, 0.0))
        .expect("pivot moves to the top-left");
    let placement = record.placement(&asset("orbit.chest")).expect("placement");
    // 20x10 source, pivot at the top-left: the artwork centre sits half a
    // source away, with the document y axis flipped.
    assert_eq!(placement.offset_px, [10.0, -5.0]);
}

#[test]
fn cropping_stays_reversible_from_the_record_alone() {
    let mut record = AtlasMetadata::parse_json(V1).expect("v1 record parses");
    let before = record.region(&asset("orbit.chest")).cloned().expect("region");
    record
        .crop(&asset("orbit.chest"), AtlasRect::new(4, 2, 6, 4))
        .expect("crop applies");
    let region = record.region(&asset("orbit.chest")).expect("region");
    assert_eq!(region.trim, Some(AtlasRect::new(4, 2, 6, 4)));
    // The cell and the source stay where they were, so the pivot still means
    // the same thing in source pixels.
    assert_eq!((region.x, region.y), (before.x, before.y));
    assert_eq!((region.width, region.height), (before.width, before.height));
    assert_eq!(region.source, before.source);
    let placement = record.placement(&asset("orbit.chest")).expect("placement");
    assert_eq!(placement.region, [1 + 4, 1 + 2, 6, 4]);
    assert_eq!(placement.size_px, [6.0, 4.0]);
    // The offset only depends on the untrimmed source and the pivot, so a crop
    // never moves the drawn artwork.
    assert_eq!(placement.offset_px, [0.0, 0.0]);
    record.clear_trim(&asset("orbit.chest")).expect("trim clears");
    assert_eq!(
        record
            .placement(&asset("orbit.chest"))
            .expect("placement")
            .region,
        [1, 1, 20, 10]
    );
}

#[test]
fn validation_reports_stable_codes() {
    let codes = [
        (V1.replace("\"x\": 1", "\"x\": 60"), AtlasErrorCode::RegionOutOfBounds),
        (
            V1.replace("\"padding\": 1", "\"padding\": 100"),
            AtlasErrorCode::InvalidRecord,
        ),
        (
            V1.replace("\"width\": 20,", "\"width\": 0,"),
            AtlasErrorCode::InvalidRecord,
        ),
        (
            V2.replace("\"rotated\": 90", "\"rotated\": 45"),
            AtlasErrorCode::InvalidRecord,
        ),
        (
            V2.replace("\"trim\": { \"x\": 2, \"y\": 4, \"width\": 3, \"height\": 6 }",
                "\"trim\": { \"x\": 8, \"y\": 4, \"width\": 3, \"height\": 6 }"),
            AtlasErrorCode::TrimOutOfBounds,
        ),
        (
            V2.replace("\"rotated\": 90", "\"rotated\": 180"),
            AtlasErrorCode::RotatedDimensions,
        ),
        (
            V2.replace("\"format\": \"avengine.texture-atlas\"", "\"format\": \"other\""),
            AtlasErrorCode::InvalidRecord,
        ),
        (
            V2.replace("\"version\": 2", "\"version\": 9"),
            AtlasErrorCode::UnsupportedVersion,
        ),
    ];
    for (text, expected) in codes {
        let error = AtlasMetadata::parse_json(&text).expect_err("record is refused");
        assert_eq!(error.code, expected, "{}", error.message);
    }
    let duplicate = V2.replace(
        "\"asset\": \"spineboy.arm\"",
        "\"asset\": \"spineboy.torso\"",
    );
    assert_eq!(
        AtlasMetadata::parse_json(&duplicate)
            .expect_err("duplicate region is refused")
            .code,
        AtlasErrorCode::DuplicateAsset
    );
}

#[test]
fn edits_keep_identity_and_refuse_conflicts() {
    let mut record = AtlasMetadata::parse_json(V2).expect("v2 record parses");
    record
        .rename_asset(&asset("spineboy.arm"), &asset("spineboy.hand"))
        .expect("rename applies");
    assert!(record.region(&asset("spineboy.arm")).is_none());
    assert!(record.region(&asset("spineboy.hand")).is_some());
    assert_eq!(
        record
            .rename_asset(&asset("spineboy.hand"), &asset("spineboy.torso"))
            .expect_err("duplicate rename is refused")
            .code,
        AtlasErrorCode::DuplicateRename
    );
    assert_eq!(
        record
            .rename_asset(&asset("missing"), &asset("other"))
            .expect_err("unknown region is refused")
            .code,
        AtlasErrorCode::UnknownRegion
    );
    record
        .set_cell(&asset("spineboy.torso"), 4, 50)
        .expect("cell moves inside the sheet");
    assert_eq!(
        record
            .set_rotation(&asset("spineboy.torso"), 0)
            .expect_err("turned cell leaves the sheet")
            .code,
        AtlasErrorCode::RegionOutOfBounds
    );
    // A rotation that fits swaps the cell extents and keeps the source.
    record
        .set_cell(&asset("spineboy.torso"), 4, 8)
        .expect("cell moves back");
    record
        .set_rotation(&asset("spineboy.torso"), 0)
        .expect("turn clears");
    let region = record.region(&asset("spineboy.torso")).expect("region");
    assert_eq!((region.width, region.height), (10, 20));
    assert_eq!(region.quarter_turns(), 0);
    // The renamed region keeps every other member byte for byte.
    let hand = record.region(&asset("spineboy.hand")).expect("region");
    assert_eq!((hand.x, hand.y, hand.width, hand.height), (40, 8, 8, 8));
    assert_eq!(
        hand.path.as_deref(),
        Some("parts/arm.png"),
        "rename keeps the recorded path"
    );
}

#[test]
fn asset_rows_are_optional_and_rename_with_the_region() {
    let mut record = AtlasMetadata::parse_json(V2).expect("v2 record parses");
    assert_eq!(
        record.assets.as_ref().map(Vec::len),
        Some(1),
        "the optional index is preserved"
    );
    record
        .rename_asset(&asset("spineboy.torso"), &asset("spineboy.chest"))
        .expect("rename applies");
    let assets = record.assets.as_ref().expect("assets stay");
    assert_eq!(
        assets,
        &vec![AtlasAssetRecord {
            asset: asset("spineboy.chest"),
            path: None,
            source: Some(AtlasSize::new(10, 20)),
            extra: Default::default(),
        }]
    );
    let mut plain = AtlasMetadata::parse_json(V1).expect("v1 record parses");
    plain.assets = None;
    let text = plain.to_json_pretty().expect("writes");
    assert!(!text.contains("\"assets\""));
}

#[test]
fn cell_mapping_matches_the_packing_order() {
    let source = AtlasSize::new(10, 20);
    assert_eq!(source_point_to_cell(source, 0, (2.0, 4.0)), (2.0, 4.0));
    assert_eq!(source_point_to_cell(source, 90, (2.0, 4.0)), (16.0, 2.0));
    assert_eq!(source_point_to_cell(source, 180, (2.0, 4.0)), (8.0, 16.0));
    assert_eq!(source_point_to_cell(source, 270, (2.0, 4.0)), (4.0, 8.0));
    assert_eq!(
        source_rect_to_cell(source, 90, AtlasRect::new(2, 4, 3, 6)),
        AtlasRect::new(10, 2, 6, 3)
    );
    assert_eq!(
        source_rect_to_cell(source, 180, AtlasRect::new(2, 4, 3, 6)),
        AtlasRect::new(5, 10, 3, 6)
    );
}

#[test]
fn a_rotated_region_needs_its_rotated_cell() {
    let text = V2.replace(
        "\"width\": 20,\n      \"height\": 10,",
        "\"width\": 10,\n      \"height\": 20,",
    );
    assert_eq!(
        AtlasMetadata::parse_json(&text)
            .expect_err("unswapped cell is refused")
            .code,
        AtlasErrorCode::RotatedDimensions
    );
}

#[test]
fn placement_refuses_an_undeclared_region() {
    let record = AtlasMetadata::parse_json(V1).expect("v1 record parses");
    let error = record
        .placement(&asset("orbit.head"))
        .expect_err("unknown region is refused");
    assert_eq!(error.code, AtlasErrorCode::UnknownRegion);
    assert_eq!(error.code.as_str(), "unknown_region");
    let region = AtlasRegionRecord {
        asset: asset("orbit.head"),
        path: None,
        x: 0,
        y: 0,
        width: 4,
        height: 4,
        source: None,
        trim: None,
        rotated: None,
        pivot: None,
        extra: Default::default(),
    };
    assert_eq!(region.source_size(), AtlasSize::new(4, 4));
}

const FUTURE: &str = r#"{
  "format": "avengine.texture-atlas",
  "version": 2,
  "image": "hero.atlas.png",
  "size": { "width": 128, "height": 64 },
  "padding": 2,
  "generator": { "tool": "packer", "build": 7 },
  "regions": [
    {
      "asset": "hero.torso",
      "path": "textures/torso.png",
      "x": 8,
      "y": 8,
      "width": 20,
      "height": 10,
      "source": { "width": 20, "height": 10 },
      "trim": { "x": 2, "y": 2, "width": 16, "height": 6 },
      "note": "kept for the art pass",
      "nine_slice": [1, 2, 3, 4]
    },
    {
      "asset": "hero.arm",
      "x": 40,
      "y": 8,
      "width": 8,
      "height": 8
    },
    {
      "asset": "hero.unused",
      "x": 60,
      "y": 8,
      "width": 4,
      "height": 4,
      "future_member": true
    }
  ],
  "assets": [
    { "asset": "hero.torso", "path": "textures/torso.png", "license": "CC0" }
  ],
  "page_layout": "shelf"
}"#;

#[test]
fn unmodelled_members_survive_parse_and_reserialize() {
    let record = AtlasMetadata::parse_json(FUTURE).expect("future record parses");
    assert_eq!(record.extra.get("page_layout"), Some(&serde_json::json!("shelf")));
    assert_eq!(
        record.regions[0].extra.get("note"),
        Some(&serde_json::json!("kept for the art pass"))
    );
    assert_eq!(
        record.regions[0].extra.get("nine_slice"),
        Some(&serde_json::json!([1, 2, 3, 4]))
    );
    assert_eq!(
        record.regions[2].extra.get("future_member"),
        Some(&serde_json::json!(true))
    );
    assert_eq!(
        record.assets.as_ref().expect("assets")[0]
            .extra
            .get("license"),
        Some(&serde_json::json!("CC0"))
    );
    let text = record.to_json_pretty().expect("writes");
    let written: serde_json::Value = serde_json::from_str(&text).expect("valid json");
    assert_eq!(written["page_layout"], serde_json::json!("shelf"));
    assert_eq!(written["generator"]["build"], serde_json::json!(7));
    assert_eq!(written["regions"][0]["note"], serde_json::json!("kept for the art pass"));
    assert_eq!(written["regions"][2]["future_member"], serde_json::json!(true));
    assert_eq!(written["assets"][0]["license"], serde_json::json!("CC0"));
    // A second round trip is idempotent: nothing is gained or lost.
    assert_eq!(AtlasMetadata::parse_json(&text).expect("reparses"), record);
    assert_eq!(
        AtlasMetadata::parse_json(
            &record.to_json_pretty().expect("writes again")
        )
        .expect("reparses again"),
        record
    );
}

#[test]
fn editing_one_region_leaves_every_other_declaration_untouched() {
    let mut record = AtlasMetadata::parse_json(FUTURE).expect("future record parses");
    let arm = serde_json::to_value(&record.regions[1]).expect("region serializes");
    let unused = serde_json::to_value(&record.regions[2]).expect("region serializes");
    let assets = serde_json::to_value(record.assets.as_ref().expect("assets")).expect("assets");
    record
        .crop(&asset("hero.torso"), AtlasRect::new(4, 4, 8, 4))
        .expect("crop applies");
    record
        .set_pivot(&asset("hero.torso"), AtlasPivot::new(1.0, 2.0))
        .expect("pivot applies");
    // Unused declarations and unmodelled members are not pruned or rewritten.
    assert_eq!(record.regions.len(), 3);
    assert_eq!(
        serde_json::to_value(&record.regions[1]).expect("region serializes"),
        arm
    );
    assert_eq!(
        serde_json::to_value(&record.regions[2]).expect("region serializes"),
        unused
    );
    assert_eq!(
        serde_json::to_value(record.assets.as_ref().expect("assets")).expect("assets"),
        assets
    );
    assert_eq!(
        record.regions[0].extra.get("note"),
        Some(&serde_json::json!("kept for the art pass"))
    );
    record.validate().expect("the edited record is still valid");
    // The declaration nothing samples is still reported, not dropped.
    let unused_regions: Vec<&str> = record
        .regions
        .iter()
        .map(|region| region.asset.as_str())
        .collect();
    assert_eq!(
        unused_regions,
        vec!["hero.torso", "hero.arm", "hero.unused"]
    );
}

#[test]
fn an_unused_declaration_needs_no_attachment_and_stays_valid() {
    let record = AtlasMetadata::parse_json(FUTURE).expect("future record parses");
    record.validate().expect("a declaration with no attachment is valid");
    // Nothing in the record requires an attachment, a pivot or a size.
    for asset_id in ["hero.arm", "hero.unused"] {
        let placement = record.placement(&asset(asset_id)).expect("placement resolves");
        assert!(placement.region[2] > 0 && placement.region[3] > 0);
    }
}
