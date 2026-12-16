//! Top-level `textures` reference map: parsing, validation and round trips.
//!
//! The map is declarative only: it maps an image `AssetId` to a canonical
//! relative PNG/WebP path. The schema never loads image bytes, so these tests
//! exercise parsing, validation and encoding rather than file access.

use avengine_animator_schema::{AnimDocument, AssetId, ContractError, ValidationError};

const BASE_RON: &str = r#"(
    schema_version: 1,
    name: "texture_refs",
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
        default_attachment: Some("body_image"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "body_image",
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

const FIXTURE_V2_RON: &str = include_str!("fixtures/rig_v2.ron");

fn base_document() -> AnimDocument {
    AnimDocument::from_ron(BASE_RON).expect("base document validates")
}

/// Insert one `textures` entry list into a RON document body.
fn with_textures(document: &str, entries: &str) -> String {
    let field = format!("    textures: {{{entries}}},\n    ");
    let start = document.find("(\n").expect("document body") + 2;
    let mut out = String::with_capacity(document.len() + field.len());
    out.push_str(&document[..start]);
    out.push_str(&field);
    out.push_str(&document[start..]);
    out
}

/// Parse the base document with one JSON-encoded texture path entry.
///
/// JSON quoting keeps control characters and other escapes unambiguous, so a
/// rejection here is a path-validation failure rather than a quoting artefact.
fn parse_with_json_path(path: &str) -> Result<AnimDocument, ContractError> {
    let json = base_document().to_json().expect("JSON serialization");
    let mut value: serde_json::Value = serde_json::from_str(&json).expect("JSON object");
    value["textures"] = serde_json::json!({ "hero_body": path });
    AnimDocument::from_json(&serde_json::to_string(&value).expect("JSON serialization"))
}

fn path_error(value: &str) -> ValidationError {
    match parse_with_json_path(value).expect_err("unsafe path must be rejected") {
        ContractError::Validation(error) => error,
        other => panic!("expected a validation error, got {other:?}"),
    }
}

#[test]
fn omitted_textures_parse_empty_and_are_not_emitted() {
    let document = base_document();
    assert!(document.textures.is_empty(), "default map is empty");

    let ron = document.to_ron().expect("RON serialization");
    let json = document.to_json().expect("JSON serialization");
    assert!(!ron.contains("textures"), "empty map is omitted from RON");
    assert!(!json.contains("textures"), "empty map is omitted from JSON");

    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON round trip"),
        document
    );
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip"),
        document
    );
}

#[test]
fn omitted_textures_stay_omitted_for_v2_documents() {
    let document = AnimDocument::from_ron(FIXTURE_V2_RON).expect("v2 fixture parses");
    assert!(document.textures.is_empty());
    let ron = document.to_ron().expect("RON serialization");
    assert!(!ron.contains("textures"), "v2 output is unchanged");
}

#[test]
fn textures_roundtrip_through_ron_and_json() {
    let ron = with_textures(
        BASE_RON,
        "\"hero_body\": \"parts/body.png\", \"hero_arm\": \"parts/arms/arm.webp\"",
    );
    let document = AnimDocument::from_ron(&ron).expect("document with textures validates");
    assert_eq!(document.textures.len(), 2);
    let body = AssetId::new("hero_body");
    let arm = AssetId::new("hero_arm");
    assert_eq!(
        document.textures.get(&body),
        Some(&"parts/body.png".to_owned())
    );
    assert_eq!(
        document.textures.get(&arm),
        Some(&"parts/arms/arm.webp".to_owned())
    );

    let ron_out = document.to_ron().expect("RON serialization");
    assert_eq!(
        AnimDocument::from_ron(&ron_out).expect("RON round trip"),
        document
    );

    let json_out = document.to_json().expect("JSON serialization");
    assert_eq!(
        AnimDocument::from_json(&json_out).expect("JSON round trip"),
        document
    );

    // Both encodings describe the same document, including the map.
    assert_eq!(
        AnimDocument::from_json(&json_out).expect("JSON reparse"),
        AnimDocument::from_ron(&ron_out).expect("RON reparse")
    );
}

#[test]
fn json_documents_carry_textures_too() {
    let ron = with_textures(BASE_RON, "\"hero_body\": \"parts/body.png\"");
    let ron_document = AnimDocument::from_ron(&ron).expect("RON document");
    let json = ron_document.to_json().expect("JSON serialization");
    let parsed = AnimDocument::from_json(&json).expect("JSON document");
    assert_eq!(parsed.textures.len(), 1);
    assert_eq!(parsed, ron_document);
}

#[test]
fn an_image_asset_may_have_no_texture_reference() {
    // The image attachment references `hero_body` and the map is empty.
    let document = base_document();
    assert!(document.textures.is_empty());

    // A mixed document maps only a subset of its image assets.
    let mixed = with_textures(BASE_RON, "\"unrelated_asset\": \"parts/sheet.webp\"");
    let document = AnimDocument::from_ron(&mixed).expect("partial map is allowed");
    assert_eq!(document.textures.len(), 1);
    assert!(!document.textures.contains_key(&AssetId::new("hero_body")));
}

#[test]
fn textures_are_allowed_at_every_supported_version() {
    for (version, body) in [(1_u32, BASE_RON), (2_u32, FIXTURE_V2_RON)] {
        let with_map = with_textures(body, "\"hero_body\": \"parts/body.png\"");
        let document = AnimDocument::from_ron(&with_map)
            .unwrap_or_else(|error| panic!("v{version} document rejected: {error:?}"));
        assert_eq!(document.schema_version, version);
        assert_eq!(document.textures.len(), 1);
    }
}

#[test]
fn unsafe_texture_paths_are_rejected() {
    for value in [
        "",
        "/parts/body.png",
        "~/parts/body.png",
        "C:/body.png",
        "../body.png",
        "parts/../body.png",
        "./body.png",
        "parts/./body.png",
        "parts//body.png",
        "/parts",
        "parts/body.png/",
        "parts/",
        "parts\\body.png",
        "parts/body.png?cache=1",
        "parts/body.png#frag",
        "parts/%2e%2e/body.png",
        "parts/bo%64y.png",
        "parts/body\u{7}.png",
        "parts/body\n.png",
        "parts/body.jpg",
        "parts/body.gif",
        "parts/body",
        ".png",
        "body.PNG",
    ] {
        let error = path_error(value);
        assert!(
            matches!(error, ValidationError::InvalidValue { .. }),
            "path {value:?} produced {error:?}"
        );
    }
}

#[test]
fn texture_path_errors_name_the_map_entry() {
    let ron = with_textures(BASE_RON, "\"hero_body\": \"../escape.png\"");
    let error = AnimDocument::from_ron(&ron).expect_err("traversal is rejected");
    match error {
        ContractError::Validation(ValidationError::InvalidValue { path, message }) => {
            assert_eq!(path, "textures.hero_body");
            assert!(!message.is_empty());
        }
        other => panic!("unexpected error {other:?}"),
    }
}

#[test]
fn texture_keys_follow_the_identifier_grammar() {
    for key in ["1bad", "", "bad key", "bad/key"] {
        let ron = with_textures(BASE_RON, &format!("\"{key}\": \"parts/body.png\""));
        let error = AnimDocument::from_ron(&ron).expect_err("invalid asset id is rejected");
        assert!(
            matches!(error, ContractError::Validation(ValidationError::InvalidId { kind, .. }) if kind == "asset"),
            "key {key:?} produced {error:?}"
        );
    }
}

#[test]
fn dotfile_names_are_allowed_but_dot_segments_are_not() {
    let ron = with_textures(BASE_RON, "\"hero_body\": \"parts/.body.png\"");
    let document = AnimDocument::from_ron(&ron).expect("dotfile name is a normal segment");
    assert_eq!(document.textures.len(), 1);
}

#[test]
fn non_string_texture_values_are_rejected() {
    let ron = with_textures(BASE_RON, "\"hero_body\": 7");
    assert!(AnimDocument::from_ron(&ron).is_err());
}
