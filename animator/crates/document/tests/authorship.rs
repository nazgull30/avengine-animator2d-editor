use avengine_animator_document::{
    ApplyRequest, ApplyResponse, Command, DocumentStore, EditAuthor, ErrorCode, KeyValue,
    TransformChannel,
};
use avengine_animator_schema::{AnimDocument, ClipId, Interpolation, NodeId};
use serde_json::Value;

const ORBIT_JSON: &str = include_str!("../../../editor/demo/orbit.json");

fn orbit_document() -> AnimDocument {
    AnimDocument::from_json(ORBIT_JSON).expect("orbit fixture is valid")
}

fn set_rotation(time_s: f64, value: f64) -> Command {
    Command::SetKeyframe {
        clip: ClipId::from("wave"),
        node: NodeId::from("upper_arm.L"),
        channel: TransformChannel::Rotation,
        time_s,
        value: KeyValue::Scalar(value),
        interpolation: Interpolation::Stepped,
    }
}

fn request(base_revision: u64, command: &Command, author: Option<&str>) -> String {
    let mut body = serde_json::json!({
        "base_revision": base_revision,
        "command": command,
    });
    if let Some(author) = author {
        body["author"] = Value::String(author.to_owned());
    }
    body.to_string()
}

#[test]
fn author_defaults_to_human_and_tracks_the_current_state() {
    assert_eq!(EditAuthor::default(), EditAuthor::Human);

    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    assert_eq!(store.current_author(), None);

    assert_eq!(store.apply(0, set_rotation(0.25, 0.1)).unwrap(), 1);
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    assert_eq!(
        store
            .apply_as(1, set_rotation(0.3, 0.2), EditAuthor::Agent)
            .unwrap(),
        2
    );
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
}

#[test]
fn a_batch_is_one_attributed_history_step() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, set_rotation(0.25, 0.1)).unwrap();
    let human_document = store.document().clone();

    let batch = Command::Batch {
        commands: vec![set_rotation(0.5, 0.2), set_rotation(0.75, 0.3)],
    };
    store.apply_as(1, batch, EditAuthor::Agent).unwrap();
    let agent_document = store.document().clone();

    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
    assert_eq!(store.undo(2).unwrap(), 3);
    assert_eq!(store.document(), &human_document);
    assert_eq!(store.current_author(), Some(EditAuthor::Human));
    assert_eq!(store.redo(3).unwrap(), 4);
    assert_eq!(store.document(), &agent_document);
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
}

#[test]
fn failed_edits_leave_attribution_and_history_untouched() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store.apply(0, set_rotation(0.25, 0.1)).unwrap();
    let before = store.snapshot();

    let failing = Command::Batch {
        commands: vec![set_rotation(0.5, 0.2), set_rotation(3.0, 0.3)],
    };
    let error = store
        .apply_as(1, failing, EditAuthor::Agent)
        .expect_err("out of range key fails validation");
    assert_eq!(error.code, ErrorCode::InvalidDocument);
    assert_eq!(store.snapshot(), before);
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    let stale = store
        .apply_as(0, set_rotation(0.5, 0.2), EditAuthor::Agent)
        .expect_err("stale revision rejected");
    assert_eq!(stale.code, ErrorCode::StaleRevision);
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    assert_eq!(store.undo(1).unwrap(), 2);
    assert_eq!(store.current_author(), None);
}

#[test]
fn undo_and_redo_move_provenance_with_the_document_state() {
    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    store
        .apply_as(0, set_rotation(0.25, 0.1), EditAuthor::Agent)
        .unwrap();
    let agent_document = store.document().clone();
    store.apply(1, set_rotation(0.3, 0.2)).unwrap();
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    assert_eq!(store.undo(2).unwrap(), 3);
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
    assert_eq!(store.document(), &agent_document);
    assert_eq!(store.undo(3).unwrap(), 4);
    assert_eq!(store.current_author(), None);
    assert_eq!(store.redo(4).unwrap(), 5);
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
    assert_eq!(store.redo(5).unwrap(), 6);
    assert_eq!(store.current_author(), Some(EditAuthor::Human));

    // A new edit clears redo but keeps the document's provenance.
    store.undo(6).unwrap();
    store
        .apply_as(7, set_rotation(0.4, 0.4), EditAuthor::Agent)
        .unwrap();
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
    assert_eq!(store.redo(8).unwrap_err().code, ErrorCode::InvalidArgument);
}

#[test]
fn legacy_requests_stay_typed_and_authorless_on_the_wire() {
    let legacy: ApplyRequest =
        serde_json::from_str(&request(0, &set_rotation(0.25, 0.1), None)).unwrap();
    assert_eq!(legacy.author, EditAuthor::Human);
    let human = serde_json::to_value(ApplyRequest {
        base_revision: 0,
        command: set_rotation(0.25, 0.1),
        author: EditAuthor::Human,
    })
    .unwrap();
    assert_eq!(human.get("author"), None);

    let agent: ApplyRequest =
        serde_json::from_str(&request(0, &set_rotation(0.25, 0.1), Some("agent"))).unwrap();
    assert_eq!(agent.author, EditAuthor::Agent);
    let agent = serde_json::to_value(ApplyRequest {
        base_revision: 0,
        command: set_rotation(0.25, 0.1),
        author: EditAuthor::Agent,
    })
    .unwrap();
    assert_eq!(agent["author"], "agent");

    let mut store = DocumentStore::new(orbit_document()).expect("valid store");
    let success = store.apply_json(&request(0, &set_rotation(0.25, 0.1), Some("agent")));
    let response: ApplyResponse = serde_json::from_str(&success).unwrap();
    assert!(matches!(response, ApplyResponse::Success(_)));
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));

    let failure = store.apply_json(&request(1, &set_rotation(0.3, 0.2), Some("robot")));
    let value: Value = serde_json::from_str(&failure).unwrap();
    assert_eq!(value["ok"], false);
    assert_eq!(value["revision"], 1);
    assert_eq!(value["error"]["code"], "parse_error");
    assert_eq!(store.revision(), 1);
    assert_eq!(store.current_author(), Some(EditAuthor::Agent));
}
