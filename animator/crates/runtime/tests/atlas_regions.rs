//! Atlas region preview and validation over a real document: shared aliases,
//! unused regions, trimmed versus untrimmed sampling, bounded rows and blocking
//! violations.

use avengine_animator_runtime::{
    MAX_ATLAS_REGION_ROWS, AtlasRegionQuery, preview_atlas_regions, validate_atlas_regions,
};
use avengine_animator_schema::{AnimDocument, AssetId, AtlasMetadata, SlotId};

const ATLAS: &str = r#"{
  "format": "avengine.texture-atlas",
  "version": 2,
  "image": "hero.atlas.png",
  "size": { "width": 128, "height": 64 },
  "padding": 1,
  "regions": [
    {
      "asset": "hero.torso",
      "x": 8,
      "y": 8,
      "width": 20,
      "height": 10,
      "source": { "width": 20, "height": 10 },
      "trim": { "x": 2, "y": 2, "width": 16, "height": 6 },
      "pivot": { "x": 10, "y": 5 }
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
      "height": 4
    }
  ]
}"#;

const DOCUMENT: &str = r#"(
    schema_version: 2,
    name: "atlas_regions",
    units: (pixels_per_unit: 1.0),
    skeleton: (nodes: [(
        id: "root",
        name: "Root",
        parent: None,
        rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
        length: None,
    )]),
    slots: [
        (id: "body", name: "Body", bone: "root", layer: "base", default_attachment: None, draw_order: 0),
        (id: "gear", name: "Gear", bone: "root", layer: "base", default_attachment: None, draw_order: 1),
    ],
    skins: [(
        id: "default",
        name: "Default",
        slots: [
            (
                slot: "body",
                attachments: [
                    (
                        id: "torso.left",
                        name: "Torso Left",
                        pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                        kind: (kind: "image", asset: "hero.sheet", region: Some([10, 10, 16, 6]), size: (x: 16.0, y: 6.0)),
                    ),
                    (
                        id: "torso.right",
                        name: "Torso Right",
                        pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                        kind: (kind: "image", asset: "hero.sheet", region: Some([8, 8, 20, 10]), size: (x: 20.0, y: 10.0)),
                    ),
                    (
                        id: "arm",
                        name: "Arm",
                        pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                        kind: (kind: "image", asset: "hero.sheet", region: Some([40, 8, 8, 8]), size: (x: 8.0, y: 8.0)),
                    ),
                ],
            ),
            (
                slot: "gear",
                attachments: [
                    (
                        id: "stray",
                        name: "Stray",
                        pivot: (offset: (x: 0.0, y: 0.0), rotation_rad: 0.0),
                        kind: (kind: "image", asset: "hero.sheet", region: Some([100, 40, 8, 8]), size: (x: 8.0, y: 8.0)),
                    ),
                ],
            ),
        ],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {"hero.sheet": "textures/hero.atlas.png"},
)"#;

fn document(ron: &str) -> AnimDocument {
    AnimDocument::from_ron(ron).expect("document parses")
}

fn atlas() -> AtlasMetadata {
    AtlasMetadata::parse_json(ATLAS).expect("record parses")
}

fn sheet() -> AssetId {
    AssetId::new("hero.sheet")
}

#[test]
fn preview_reports_shared_aliases_and_unused_regions() {
    // Move the stray attachment onto a declared region so the document only
    // names regions the record carries.
    let source = DOCUMENT.replace(
        "region: Some([100, 40, 8, 8]), size: (x: 8.0, y: 8.0)",
        "region: Some([40, 8, 8, 8]), size: (x: 8.0, y: 8.0)",
    );
    let preview = preview_atlas_regions(
        &document(&source),
        &atlas(),
        &sheet(),
        &AtlasRegionQuery::default(),
    )
    .expect("preview succeeds");
    assert_eq!(preview.image, "hero.atlas.png");
    assert_eq!(preview.version, 2);
    assert_eq!(preview.size, [128, 64]);
    assert_eq!(preview.padding, 1);
    assert_eq!(preview.region_count, 3);
    assert_eq!(preview.rows.len(), 3);
    assert!(!preview.truncated);
    assert_eq!(preview.shared_regions, 2);
    assert_eq!(preview.unused_regions, 1);
    assert_eq!(preview.undeclared_attachments, 0);
    let torso = &preview.rows[0];
    assert_eq!(torso.asset, AssetId::new("hero.torso"));
    assert_eq!(torso.cell, [8, 8, 20, 10]);
    assert_eq!(torso.source, [20, 10]);
    assert_eq!(torso.trim, Some([2, 2, 16, 6]));
    assert_eq!(torso.rotated, 0);
    assert_eq!(torso.pivot, [10.0, 5.0]);
    assert!(torso.shared);
    assert!(!torso.unused);
    // The trimmed and the untrimmed attachment both belong to the region.
    assert_eq!(
        torso
            .attachments
            .iter()
            .map(|row| row.attachment.as_str())
            .collect::<Vec<_>>(),
        vec!["torso.left", "torso.right"]
    );
    assert_eq!(torso.attachments[0].region, Some([10, 10, 16, 6]));
    assert_eq!(torso.attachments[1].region, Some([8, 8, 20, 10]));
    let unused = preview
        .rows
        .iter()
        .find(|row| row.asset == AssetId::new("hero.unused"))
        .expect("unused region is still reported");
    assert!(unused.unused);
    assert!(unused.attachments.is_empty());
}

#[test]
fn preview_filters_by_region_asset_and_slot_and_stays_bounded() {
    let source = DOCUMENT.to_owned();
    let document = document(&source);
    let atlas = atlas();
    let by_asset = preview_atlas_regions(
        &document,
        &atlas,
        &sheet(),
        &AtlasRegionQuery {
            asset: Some(AssetId::new("hero.arm")),
            slot: None,
            limit: 0,
        },
    )
    .expect("preview succeeds");
    assert_eq!(by_asset.rows.len(), 1);
    assert_eq!(by_asset.rows[0].asset, AssetId::new("hero.arm"));
    // The counters describe the whole sheet, not the filtered page.
    assert_eq!(by_asset.region_count, 3);
    assert_eq!(by_asset.unused_regions, 1);

    let by_slot = preview_atlas_regions(
        &document,
        &atlas,
        &sheet(),
        &AtlasRegionQuery {
            asset: None,
            slot: Some(SlotId::new("gear")),
            limit: 0,
        },
    )
    .expect("preview succeeds");
    assert!(by_slot.rows.is_empty(), "no declared region has a gear row");

    let bounded = preview_atlas_regions(
        &document,
        &atlas,
        &sheet(),
        &AtlasRegionQuery {
            asset: None,
            slot: None,
            limit: 2,
        },
    )
    .expect("preview succeeds");
    assert_eq!(bounded.rows.len(), 2);
    assert!(bounded.truncated);
    let clamped = preview_atlas_regions(
        &document,
        &atlas,
        &sheet(),
        &AtlasRegionQuery {
            asset: None,
            slot: None,
            limit: usize::MAX,
        },
    )
    .expect("preview succeeds");
    assert!(clamped.rows.len() <= MAX_ATLAS_REGION_ROWS);
    // The stray attachment samples no declared region and is counted, not
    // silently dropped.
    assert_eq!(bounded.undeclared_attachments, 1);
}

#[test]
fn validation_refuses_a_region_outside_the_sheet() {
    let source = DOCUMENT.replace(
        "region: Some([100, 40, 8, 8])",
        "region: Some([124, 40, 8, 8])",
    );
    let violation = validate_atlas_regions(&document(&source), &atlas(), &sheet())
        .expect_err("a region outside the sheet is a violation");
    assert_eq!(violation.code, "region_out_of_bounds");
    assert_eq!(
        violation.attachment.as_ref().map(|id| id.as_str()),
        Some("stray")
    );
    assert!(violation.detail.contains("128x64"));
}

#[test]
fn validation_refuses_a_region_the_record_does_not_declare() {
    let source = DOCUMENT.to_owned();
    let violation = validate_atlas_regions(&document(&source), &atlas(), &sheet())
        .expect_err("an undeclared attachment region is a violation");
    assert_eq!(violation.code, "undeclared_region");
    assert!(violation.detail.contains("100:40"));
}

#[test]
fn validation_accepts_shared_and_trimmed_regions() {
    let source = DOCUMENT.replace(
        "region: Some([100, 40, 8, 8]), size: (x: 8.0, y: 8.0)",
        "region: Some([40, 8, 8, 8]), size: (x: 8.0, y: 8.0)",
    );
    validate_atlas_regions(&document(&source), &atlas(), &sheet())
        .expect("declared, shared and trimmed regions all validate");
    // A whole-image attachment records no region and is skipped rather than
    // reported as undeclared.
    let whole = source.replace(
        "region: Some([8, 8, 20, 10]), size: (x: 20.0, y: 10.0)",
        "region: None, size: (x: 20.0, y: 10.0)",
    );
    validate_atlas_regions(&document(&whole), &atlas(), &sheet())
        .expect("a whole-image attachment does not violate the sheet");
}

#[test]
fn an_invalid_record_is_a_violation_not_a_panic() {
    let mut record = atlas();
    record.size.width = 0;
    let violation = validate_atlas_regions(&document(DOCUMENT), &record, &sheet())
        .expect_err("an invalid record is a violation");
    assert_eq!(violation.code, "invalid_atlas");
    let mut empty = atlas();
    empty.regions.clear();
    let violation = validate_atlas_regions(&document(DOCUMENT), &empty, &sheet())
        .expect_err("a record that declares nothing leaves every region undeclared");
    assert_eq!(violation.code, "undeclared_region");
}

#[test]
fn a_newer_record_version_is_refused_before_previewing() {
    let broken = ATLAS.replace("\"version\": 2", "\"version\": 9");
    let error = AtlasMetadata::parse_json(&broken).expect_err("newer version is refused");
    assert_eq!(error.code.as_str(), "unsupported_version");
}
