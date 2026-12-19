//! Focused tests for `Command::BakeProceduralMotion`: the command delegates to
//! the runtime bake, reports measured keys and error, is one undoable revision,
//! stays schema v1 and rejects bad input without touching the document.

use avengine_animator_document::{Command, CommandMetricDetail, DocumentStore, ErrorCode};
use avengine_animator_runtime::{
    CubicEasing, PeriodicChannel, PeriodicMotionRequest, ProceduralBakeOptions,
    bake_procedural_motion, generate_periodic_motion_clip,
};
use avengine_animator_schema::{
    AnimDocument, ClipId, Node, NodeId, Skeleton, Skin, Transform2d, Units, Vec2,
};

fn transform(tx: f64, ty: f64, rotation_rad: f64) -> Transform2d {
    Transform2d {
        translation: Vec2::new(tx, ty),
        rotation_rad,
        scale: Vec2::ONE,
        shear: Vec2::ZERO,
    }
}

fn node(id: &str, parent: Option<&str>, local: Transform2d) -> Node {
    Node {
        id: NodeId::from(id),
        name: id.to_owned(),
        parent: parent.map(NodeId::from),
        rest: local,
        local,
        inherit_rotation: true,
        inherit_scale: true,
        length: None,
    }
}

fn document_with_periodic_clip() -> AnimDocument {
    let mut doc = AnimDocument {
        schema_version: 1,
        name: "bake_procedural_command_rig".into(),
        textures: Default::default(),
        annotations: Vec::new(),
        symmetric_pairs: Vec::new(),
        contact_points: Vec::new(),
        segment_masses: Vec::new(),
        locked_bones: Vec::new(),
        locked_tracks: Vec::new(),
        locked_keys: Vec::new(),
        locked_time_ranges: Vec::new(),
        locked_color_keys: Vec::new(),
        locked_attachments: Vec::new(),
        locked_assets: Vec::new(),
        clip_notes: Vec::new(),
        units: Units::default(),
        skeleton: Skeleton {
            nodes: vec![
                node("root", None, transform(0.0, 0.0, 0.0)),
                node("bob", Some("root"), transform(1.0, 2.0, 0.3)),
            ],
        },
        slots: Vec::new(),
        skins: vec![Skin {
            id: "default".into(),
            name: "Default".into(),
            slots: Vec::new(),
        }],
        default_skin: "default".into(),
        constraints: Vec::new(),
        layers: Vec::new(),
        masks: Vec::new(),
        slot_range_masks: Vec::new(),
        clips: Vec::new(),
        poses: Vec::new(),
    };
    doc.validate().expect("fixture validates");
    let clip = generate_periodic_motion_clip(
        &doc,
        &PeriodicMotionRequest {
            clip: "periodic".into(),
            name: "Periodic".into(),
            duration_s: 2.0,
            period_s: 1.0,
            channels: vec![PeriodicChannel {
                node: "bob".into(),
                translation_units: Vec2::new(0.5, 0.0),
                rotation_rad: 0.2,
                phase_cycles: 0.0,
            }],
            easing: CubicEasing::SMOOTH,
        },
    )
    .expect("periodic clip generates");
    doc.clips.push(clip);
    doc
}

fn command(clip: &str, start_s: f64, end_s: f64) -> Command {
    Command::BakeProceduralMotion {
        clip: ClipId::from(clip),
        start_s,
        end_s,
        tolerance: 1e-3,
        samples_per_span: 8,
    }
}

#[test]
fn bake_procedural_motion_is_one_undoable_revision_and_reports_measured_error() {
    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    let before = store.document().clone();
    let source = before.clips[0].clone();
    let expected = bake_procedural_motion(
        &source,
        &ProceduralBakeOptions {
            start_s: 0.0,
            end_s: 2.0,
            tolerance: 1e-3,
            samples_per_span: 8,
        },
    )
    .expect("runtime bake succeeds");

    let (revision, metrics) = store
        .apply_with_metrics(0, command("periodic", 0.0, 2.0))
        .expect("command applies");
    assert_eq!(revision, 1);
    assert_eq!(metrics.len(), 1);
    let CommandMetricDetail::BakeProceduralMotion {
        keys_before,
        keys_after,
        max_error,
    } = &metrics[0]
    else {
        panic!("expected procedural bake metric, got {:?}", metrics[0]);
    };
    assert_eq!(*keys_before, expected.keys_before);
    assert_eq!(*keys_after, expected.keys_after);
    assert_eq!(*max_error, expected.max_error);
    assert!(*max_error <= 1e-3);
    assert!(*keys_after > *keys_before);

    let after = store.document().clone();
    assert_eq!(after.schema_version, 1, "the bake is version-neutral");
    assert_eq!(after.clips[0], expected.clip);
    assert_eq!(after.skeleton, before.skeleton);
    assert_eq!(after.slots, before.slots);
    assert_eq!(after.skins, before.skins);
    assert_eq!(after.constraints, before.constraints);

    store.undo(1).expect("bake undoes");
    assert_eq!(store.document(), &before);
    store.redo(2).expect("bake redoes");
    assert_eq!(store.document(), &after);
}

#[test]
fn bake_procedural_motion_rejects_unknown_clip_and_bad_interval_atomically() {
    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    let before = store.document().clone();

    let error = store
        .apply(0, command("missing", 0.0, 1.0))
        .expect_err("unknown clip is rejected");
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert_eq!(store.document(), &before);

    let error = store
        .apply(0, command("periodic", 1.5, 0.5))
        .expect_err("inverted interval is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("procedural bake interval"));
    assert_eq!(store.revision(), 0);
    assert_eq!(store.document(), &before);
}

#[test]
fn bake_procedural_motion_json_uses_defaults_and_round_trips() {
    let command: Command = serde_json::from_value(serde_json::json!({
        "type": "bake_procedural_motion",
        "clip": "periodic",
        "start_s": 0.25,
        "end_s": 1.75
    }))
    .expect("command deserializes");
    let Command::BakeProceduralMotion {
        tolerance,
        samples_per_span,
        ..
    } = &command
    else {
        panic!("expected procedural bake command");
    };
    assert_eq!(
        *tolerance,
        avengine_animator_runtime::DEFAULT_PROCEDURAL_BAKE_TOLERANCE
    );
    assert_eq!(
        *samples_per_span,
        avengine_animator_runtime::DEFAULT_PROCEDURAL_BAKE_SAMPLES_PER_SPAN
    );
    let json = serde_json::to_value(&command).expect("command serializes");
    assert_eq!(json["type"], "bake_procedural_motion");

    let mut store = DocumentStore::new(document_with_periodic_clip()).expect("valid store");
    let (_, metrics) = store
        .apply_with_metrics(0, command)
        .expect("defaulted command applies");
    let CommandMetricDetail::BakeProceduralMotion { max_error, .. } = &metrics[0] else {
        panic!("expected procedural bake metric");
    };
    assert!(*max_error <= avengine_animator_runtime::DEFAULT_PROCEDURAL_BAKE_TOLERANCE);
}
