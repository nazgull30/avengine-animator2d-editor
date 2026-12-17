//! Clip notes: free-form authoring commentary anchored to one clip and time.
//!
//! The tests cover both encodings, the version-neutral empty case, the clip
//! reference and time range checks and the text grammar. Notes never affect
//! sampling, so only the schema contract is exercised here.
use avengine_animator_schema::{
    AnimDocument, ClipNote, MAX_CLIP_NOTE_LEN, SCHEMA_VERSION, ValidationError,
};

const FIXTURE_JSON: &str = include_str!("fixtures/rig_v1.json");

fn fixture() -> AnimDocument {
    AnimDocument::from_json(FIXTURE_JSON).expect("fixture should parse and validate")
}

fn note(clip: &str, time_s: f64, text: &str) -> ClipNote {
    ClipNote {
        clip: clip.into(),
        time_s,
        text: text.to_owned(),
    }
}

#[test]
fn documents_without_notes_keep_their_encodings() {
    let document = fixture();
    assert!(document.clip_notes.is_empty());
    let json = document.to_json().expect("fixture serializes to JSON");
    let ron = document.to_ron().expect("fixture serializes to RON");
    assert!(!json.contains("clip_notes"));
    assert!(!ron.contains("clip_notes"));
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip"),
        document
    );
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON round trip"),
        document
    );
}

#[test]
fn notes_round_trip_in_both_encodings() {
    let mut document = fixture();
    document.clip_notes = vec![
        note("idle", 0.0, "Keep the weight on the back foot."),
        note("idle", 0.75, "Second beat lands here."),
    ];
    let json = document.to_json().expect("JSON serializes");
    let ron = document.to_ron().expect("RON serializes");
    assert_eq!(
        AnimDocument::from_json(&json).expect("JSON round trip"),
        document
    );
    assert_eq!(
        AnimDocument::from_ron(&ron).expect("RON round trip"),
        document
    );
    assert!(json.contains("Keep the weight on the back foot."));
}

#[test]
fn an_empty_note_list_is_omitted() {
    let mut document = fixture();
    document.clip_notes.clear();
    assert!(!document.to_json().expect("JSON").contains("clip_notes"));
    assert!(!document.to_ron().expect("RON").contains("clip_notes"));
    assert_eq!(document.schema_version, SCHEMA_VERSION);
}

#[test]
fn a_note_must_name_an_existing_clip() {
    let mut document = fixture();
    document.clip_notes = vec![note("missing", 0.0, "Nowhere.")];
    assert!(matches!(
        document.validate(),
        Err(ValidationError::UnknownReference { kind: "clip", .. })
    ));
}

#[test]
fn a_note_time_must_stay_inside_its_clip() {
    let mut document = fixture();
    document.clip_notes = vec![note("idle", 1.5, "Beyond the clip.")];
    assert!(matches!(
        document.validate(),
        Err(ValidationError::InvalidValue { .. })
    ));
}

#[test]
fn note_text_follows_one_small_grammar() {
    for text in ["", " padded ", "line\nbreak"] {
        let mut document = fixture();
        document.clip_notes = vec![note("idle", 0.0, text)];
        assert!(document.validate().is_err(), "{text:?} should be rejected");
    }
    let mut document = fixture();
    let longest = "a".repeat(MAX_CLIP_NOTE_LEN);
    document.clip_notes = vec![note("idle", 0.0, &longest)];
    document.validate().expect("the longest note is valid");
    let mut too_long = fixture();
    too_long.clip_notes = vec![note("idle", 0.0, &format!("{longest}a"))];
    assert!(too_long.validate().is_err());
}
