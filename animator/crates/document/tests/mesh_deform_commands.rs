//! Focused tests for the sparse mesh deformation authoring commands.
//!
//! Covered here: creation captures the geometry binding, upserts merge only the
//! selected vertices and never rewrite other offsets, times or easing, zero
//! offsets and empty key payloads have one canonical meaning, moves and deletes
//! keep the rest of the track intact, batched edits are atomic, stale revisions
//! and undo/redo behave like every other command, the JSON wire shape is stable
//! and the shared runtime sampler returns the authored known positions.

use avengine_animator_document::{Command, DocumentStore, ErrorCode};
use avengine_animator_runtime::sample_mesh_deform_offsets;
use avengine_animator_schema::{
    AnimDocument, AssetId, AttachmentId, AttachmentKind, Clip, Interpolation, MeshDeformTrack,
    MeshGeometryBinding, MeshVertexOffset, SkinId, SlotId, Vec2,
};

const BASE_RON: &str = r#"(
    schema_version: 2,
    name: "mesh_deform_commands",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [(
            id: "root",
            name: "Root",
            parent: None,
            rest: (
                translation: (x: 0.0, y: 0.0),
                rotation_rad: 0.0,
                scale: (x: 1.0, y: 1.0),
            ),
            local: (
                translation: (x: 0.0, y: 0.0),
                rotation_rad: 0.0,
                scale: (x: 1.0, y: 1.0),
            ),
            length: None,
        )],
    ),
    slots: [(
        id: "body",
        name: "Body",
        bone: "root",
        layer: "base",
        default_attachment: Some("skin"),
        draw_order: 0,
    )],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(
            slot: "body",
            attachments: [(
                id: "skin",
                name: "Skin",
                pivot: (
                    offset: (x: 0.0, y: 0.0),
                    rotation_rad: 0.0,
                ),
                kind: (
                    kind: "mesh",
                    asset: "hero",
                    region: None,
                    vertices: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 2.0, y: 0.0),
                    ],
                    uvs: [
                        (x: 0.0, y: 0.0),
                        (x: 1.0, y: 0.0),
                        (x: 0.0, y: 1.0),
                        (x: 1.0, y: 1.0),
                    ],
                    triangles: [[0, 1, 2], [1, 3, 2]],
                    bone_influences: [],
                ),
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

fn fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(BASE_RON).expect("deformation fixture validates");
    doc.clips.push(Clip {
        id: "wave".into(),
        name: "Wave".to_owned(),
        duration_s: 2.0,
        looping: false,
        mask: None,
        time_map: None,
        transform_tracks: Vec::new(),
        attachment_tracks: Vec::new(),
        draw_order_tracks: Vec::new(),
        influence_tracks: Vec::new(),
        mesh_deform_tracks: Vec::new(),
        events: Vec::new(),
        color_tracks: Default::default(),
        path_tracks: Default::default(),
    });
    doc.validate()
        .expect("fixture with an empty clip validates");
    doc
}

fn store() -> DocumentStore {
    DocumentStore::new(fixture()).expect("fixture store")
}

fn attachment() -> AttachmentId {
    "skin".into()
}

fn off(vertex: u16, x: f64, y: f64) -> MeshVertexOffset {
    MeshVertexOffset {
        vertex,
        offset: Vec2::new(x, y),
    }
}

fn set(
    time_s: f64,
    offsets: Vec<MeshVertexOffset>,
    interpolation: Option<Interpolation>,
) -> Command {
    Command::SetMeshDeformKey {
        clip: "wave".into(),
        attachment: attachment(),
        time_s,
        offsets,
        interpolation,
    }
}

fn move_key(from_time_s: f64, to_time_s: f64) -> Command {
    Command::MoveMeshDeformKey {
        clip: "wave".into(),
        attachment: attachment(),
        from_time_s,
        to_time_s,
    }
}

fn remove(time_s: f64) -> Command {
    Command::RemoveMeshDeformKey {
        clip: "wave".into(),
        attachment: attachment(),
        time_s,
    }
}

fn track(store: &DocumentStore) -> Option<&MeshDeformTrack> {
    store.document().clips[0].mesh_deform_tracks.first()
}

fn track_or_panic(store: &DocumentStore) -> &MeshDeformTrack {
    track(store).expect("track exists")
}

fn key_offsets(store: &DocumentStore, time_s: f64) -> Vec<MeshVertexOffset> {
    track_or_panic(store)
        .keys
        .iter()
        .find(|key| key.time_s == time_s)
        .unwrap_or_else(|| panic!("key at {time_s} exists"))
        .offsets
        .clone()
}

fn expected_geometry() -> MeshGeometryBinding {
    let doc = fixture();
    let AttachmentKind::Mesh {
        vertices,
        triangles,
        ..
    } = &doc.skins[0].slots[0].attachments[0].kind
    else {
        panic!("fixture attachment is a mesh");
    };
    MeshGeometryBinding {
        vertices: vertices.clone(),
        triangles: triangles.clone(),
    }
}

#[test]
fn upsert_merges_selected_vertices_and_preserves_other_keys_and_easing() {
    let mut store = store();
    store
        .apply(
            0,
            set(0.0, vec![off(1, 0.5, 1.0)], Some(Interpolation::Stepped)),
        )
        .expect("first write creates the track");
    assert_eq!(store.revision(), 1);

    // The created track captures the exact geometry binding of the mesh.
    assert_eq!(track_or_panic(&store).geometry, expected_geometry());
    assert_eq!(track_or_panic(&store).attachment, attachment());

    // A second frame carries several vertices and the default easing.
    store
        .apply(1, set(1.0, vec![off(0, 1.0, 0.0), off(3, -2.0, 3.0)], None))
        .expect("second key is inserted at its own time");
    // A later write at the first time touches only vertex 2 and keeps the
    // authored vertex 1 offsets and the stepped easing.
    store
        .apply(2, set(0.0, vec![off(2, 0.25, -0.5)], None))
        .expect("upsert merges into the existing key");

    let track = track_or_panic(&store);
    let times: Vec<f64> = track.keys.iter().map(|key| key.time_s).collect();
    assert_eq!(times, vec![0.0, 1.0]);
    assert_eq!(track.keys[0].interpolation, Interpolation::Stepped);
    assert_eq!(track.keys[1].interpolation, Interpolation::Linear);
    assert_eq!(
        key_offsets(&store, 0.0),
        vec![off(1, 0.5, 1.0), off(2, 0.25, -0.5)]
    );
    assert_eq!(
        key_offsets(&store, 1.0),
        vec![off(0, 1.0, 0.0), off(3, -2.0, 3.0)]
    );

    // Supplying an easing replaces it explicitly; other keys stay untouched.
    store
        .apply(
            3,
            set(
                0.0,
                vec![off(2, 0.25, -0.5)],
                Some(Interpolation::CubicBezier {
                    control1: Vec2::new(0.25, 0.0),
                    control2: Vec2::new(0.75, 1.0),
                }),
            ),
        )
        .expect("explicit easing replaces only the addressed key");
    assert_eq!(
        track_or_panic(&store).keys[0].interpolation,
        Interpolation::CubicBezier {
            control1: Vec2::new(0.25, 0.0),
            control2: Vec2::new(0.75, 1.0),
        }
    );
    assert_eq!(
        key_offsets(&store, 0.0),
        vec![off(1, 0.5, 1.0), off(2, 0.25, -0.5)]
    );
}

#[test]
fn zero_offsets_and_empty_key_payloads_have_one_canonical_meaning() {
    let mut store = store();
    store
        .apply(0, set(0.0, vec![off(1, 0.5, 1.0), off(2, -1.0, 0.0)], None))
        .expect("initial key");
    // An explicit zero removes the sparse entry instead of storing a zero.
    store
        .apply(1, set(0.0, vec![off(1, 0.0, 0.0)], None))
        .expect("zero offset removes the vertex entry");
    assert_eq!(key_offsets(&store, 0.0), vec![off(2, -1.0, 0.0)]);
    assert_eq!(track_or_panic(&store).keys.len(), 1);

    // Removing the last non-zero entry leaves a valid all-zero key.
    store
        .apply(2, set(0.0, vec![off(2, 0.0, 0.0)], None))
        .expect("an all-zero key is valid");
    assert!(key_offsets(&store, 0.0).is_empty());

    // An empty payload at a new time creates the same all-zero state and never
    // an empty track.
    store
        .apply(3, set(1.5, Vec::new(), None))
        .expect("empty payload creates an all-zero key");
    let track = track_or_panic(&store);
    assert_eq!(track.keys.len(), 2);
    assert!(track.keys[1].offsets.is_empty());
    assert_eq!(track.keys[1].time_s, 1.5);

    // Sampling an all-zero key still reports the track with zero offsets.
    let samples = sample_mesh_deform_offsets(Some(&store.document().clips[0]), 1.5);
    assert_eq!(samples.len(), 1);
    assert_eq!(samples[0].offsets, vec![Vec2::ZERO; 4]);
}

#[test]
fn move_preserves_offsets_and_easing_and_rejects_conflicting_times() {
    let mut store = store();
    let easing = Interpolation::CubicBezier {
        control1: Vec2::new(0.1, 0.2),
        control2: Vec2::new(0.8, 0.9),
    };
    store
        .apply(
            0,
            set(0.0, vec![off(1, 2.0, -3.0), off(2, 0.5, 0.5)], Some(easing)),
        )
        .expect("first key");
    store
        .apply(1, set(1.0, vec![off(3, 4.0, 4.0)], None))
        .expect("second key");

    store
        .apply(2, move_key(0.0, 0.5))
        .expect("moving to a free time succeeds");
    let track = track_or_panic(&store);
    assert_eq!(
        track.keys.iter().map(|key| key.time_s).collect::<Vec<_>>(),
        vec![0.5, 1.0]
    );
    let moved = &track.keys[0];
    assert_eq!(moved.interpolation, easing);
    assert_eq!(moved.offsets, vec![off(1, 2.0, -3.0), off(2, 0.5, 0.5)]);

    // Moving onto an occupied time is a conflict and changes nothing.
    let before = store.snapshot();
    let revision = store.revision();
    let error = store
        .apply(revision, move_key(0.5, 1.0))
        .expect_err("conflicting target time is rejected");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), revision);
    assert_eq!(store.snapshot().document, before.document);
    assert_eq!(
        track_or_panic(&store)
            .keys
            .iter()
            .map(|key| key.time_s)
            .collect::<Vec<_>>(),
        vec![0.5, 1.0]
    );

    // A missing source key or track is unknown, not a silent insert.
    assert_eq!(
        store.apply(revision, move_key(1.75, 1.9)).unwrap_err().code,
        ErrorCode::UnknownId
    );
    let error = store
        .apply(
            revision,
            Command::MoveMeshDeformKey {
                clip: "wave".into(),
                attachment: "plain".into(),
                from_time_s: 0.5,
                to_time_s: 0.6,
            },
        )
        .expect_err("unknown attachment is rejected");
    assert_eq!(error.code, ErrorCode::UnknownId);

    // Moving to the same time is a no-op success that keeps the state.
    store
        .apply(revision, move_key(0.5, 0.5))
        .expect("same-time move succeeds");
    assert_eq!(store.snapshot().document, before.document);
}

#[test]
fn removing_the_last_key_prunes_the_track_and_missing_keys_are_unknown() {
    let mut store = store();
    store
        .apply(0, set(0.0, vec![off(1, 1.0, 1.0)], None))
        .expect("first key");
    store
        .apply(1, set(2.0, vec![off(2, 1.0, 1.0)], None))
        .expect("second key");

    store
        .apply(2, remove(0.0))
        .expect("removing one key keeps the track");
    assert_eq!(track_or_panic(&store).keys.len(), 1);
    assert_eq!(track_or_panic(&store).keys[0].time_s, 2.0);

    store
        .apply(3, remove(2.0))
        .expect("removing the last key prunes the track");
    assert!(store.document().clips[0].mesh_deform_tracks.is_empty());

    let error = store
        .apply(4, remove(2.0))
        .expect_err("removing a key without a track is rejected");
    assert_eq!(error.code, ErrorCode::UnknownId);
    assert!(store.document().clips[0].mesh_deform_tracks.is_empty());

    // A later write recreates the track with a fresh captured binding.
    store
        .apply(4, set(1.0, vec![off(3, 0.25, 0.25)], None))
        .expect("track is recreated on the next write");
    assert_eq!(track_or_panic(&store).geometry, expected_geometry());
    assert_eq!(key_offsets(&store, 1.0), vec![off(3, 0.25, 0.25)]);
}

#[test]
fn batched_deform_edits_are_one_atomic_revision_and_roll_back() {
    let mut store = store();
    let batch = Command::Batch {
        commands: vec![
            set(0.0, vec![off(1, 1.0, 0.0)], None),
            set(0.5, vec![off(1, 2.0, 0.0), off(2, 0.0, 1.0)], None),
            set(
                1.0,
                vec![off(1, 3.0, 0.0), off(2, 0.0, 2.0)],
                Some(Interpolation::Stepped),
            ),
        ],
    };
    store.apply(0, batch).expect("batch applies");
    assert_eq!(store.revision(), 1);
    let track = track_or_panic(&store);
    assert_eq!(
        track.keys.iter().map(|key| key.time_s).collect::<Vec<_>>(),
        vec![0.0, 0.5, 1.0]
    );
    assert_eq!(track.keys[2].interpolation, Interpolation::Stepped);

    // One undo removes the whole batch, and redo restores it.
    store.undo(1).expect("undo");
    assert!(store.document().clips[0].mesh_deform_tracks.is_empty());
    store.redo(2).expect("redo");
    assert_eq!(track_or_panic(&store).keys.len(), 3);

    // A later command in the batch fails, so no part of it is committed.
    let before = store.snapshot();
    let revision = store.revision();
    let error = store
        .apply(
            revision,
            Command::Batch {
                commands: vec![
                    set(0.0, vec![off(1, 9.0, 0.0)], None),
                    set(1.5, vec![off(99, 1.0, 1.0)], None),
                ],
            },
        )
        .expect_err("out-of-range vertex rejects the batch");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert_eq!(store.revision(), revision);
    assert_eq!(store.snapshot().document, before.document);
}

#[test]
fn stale_revision_and_undo_redo_follow_the_store_contract() {
    let mut store = store();
    store
        .apply(0, set(0.0, vec![off(1, 1.0, 2.0)], None))
        .expect("initial write");
    let error = store
        .apply(0, set(0.5, vec![off(2, 1.0, 1.0)], None))
        .expect_err("stale base revision");
    assert_eq!(error.code, ErrorCode::StaleRevision);
    assert_eq!(error.expected, Some(0));
    assert_eq!(error.actual, Some(1));

    store.undo(1).expect("undo");
    assert!(store.document().clips[0].mesh_deform_tracks.is_empty());
    store.redo(2).expect("redo");
    assert_eq!(key_offsets(&store, 0.0), vec![off(1, 1.0, 2.0)]);
}

#[test]
fn deform_commands_share_the_json_wire_contract() {
    let mut store = store();
    let request = serde_json::json!({
        "base_revision": 0,
        "command": {
            "type": "set_mesh_deform_key",
            "clip": "wave",
            "attachment": "skin",
            "time_s": 0.5,
            "offsets": [
                {"vertex": 1, "offset": {"x": 0.5, "y": 0.0}},
                {"vertex": 2, "offset": {"x": 0.0, "y": -0.25}},
            ],
            "interpolation": {"mode": "stepped"},
        },
    });
    let response: serde_json::Value =
        serde_json::from_str(&store.apply_json(&request.to_string())).expect("envelope parses");
    assert_eq!(response["ok"], true);
    assert_eq!(response["revision"], 1);
    let track = track_or_panic(&store);
    assert_eq!(track.keys[0].time_s, 0.5);
    assert_eq!(track.keys[0].interpolation, Interpolation::Stepped);
    assert_eq!(
        track.keys[0].offsets,
        vec![off(1, 0.5, 0.0), off(2, 0.0, -0.25)]
    );

    // Omitting `interpolation` and `offsets` keeps the wire payload compact.
    let request = serde_json::json!({
        "base_revision": 1,
        "command": {
            "type": "set_mesh_deform_key",
            "clip": "wave",
            "attachment": "skin",
            "time_s": 1.5,
        },
    });
    let response: serde_json::Value =
        serde_json::from_str(&store.apply_json(&request.to_string())).expect("envelope parses");
    assert_eq!(response["ok"], true);
    assert_eq!(response["revision"], 2);
    assert!(key_offsets(&store, 1.5).is_empty());

    let failure: serde_json::Value = serde_json::from_str(
        &store.apply_json(
            &serde_json::json!({
                "base_revision": 2,
                "command": {
                    "type": "move_mesh_deform_key",
                    "clip": "wave",
                    "attachment": "skin",
                    "from_time_s": 0.5,
                    "to_time_s": 1.5,
                },
            })
            .to_string(),
        ),
    )
    .expect("failure envelope parses");
    assert_eq!(failure["ok"], false);
    assert_eq!(failure["revision"], 2);
    assert_eq!(failure["error"]["code"], "invalid_argument");

    let failure: serde_json::Value = serde_json::from_str(
        &store.apply_json(
            &serde_json::json!({
                "base_revision": 2,
                "command": {
                    "type": "remove_mesh_deform_key",
                    "clip": "wave",
                    "attachment": "plain",
                    "time_s": 1.5,
                },
            })
            .to_string(),
        ),
    )
    .expect("failure envelope parses");
    assert_eq!(failure["error"]["code"], "unknown_id");
}

#[test]
fn authored_keys_sample_known_positions_through_the_shared_runtime() {
    let mut store = store();
    store
        .apply(0, set(0.0, Vec::new(), None))
        .expect("all-zero first key");
    store
        .apply(1, set(1.0, vec![off(1, 2.0, 0.0)], None))
        .expect("second key");
    // An authored zero at the start is the same as an absent entry.
    store
        .apply(2, set(0.0, vec![off(1, 0.0, 0.0)], None))
        .expect("explicit zero start");

    let clip = &store.document().clips[0];
    let at_start = sample_mesh_deform_offsets(Some(clip), 0.0);
    assert_eq!(at_start.len(), 1);
    assert_eq!(at_start[0].attachment, attachment());
    assert_eq!(at_start[0].offsets, vec![Vec2::ZERO; 4]);

    // Linear midpoint: vertex 1 moves half of its authored 2 unit offset, and
    // the deformed rest-space position is the rest vertex plus that offset.
    let middle = sample_mesh_deform_offsets(Some(clip), 0.5);
    assert_eq!(middle[0].offsets[1], Vec2::new(1.0, 0.0));
    assert_eq!(
        Vec2::new(1.0 + middle[0].offsets[1].x, middle[0].offsets[1].y),
        Vec2::new(2.0, 0.0)
    );
    assert_eq!(middle[0].offsets[0], Vec2::ZERO);

    // The end holds the authored state, and past the last key it is clamped.
    let end = sample_mesh_deform_offsets(Some(clip), 1.0);
    assert_eq!(end[0].offsets[1], Vec2::new(2.0, 0.0));
    let clamped = sample_mesh_deform_offsets(Some(clip), 2.0);
    assert_eq!(clamped[0].offsets, end[0].offsets);
}

#[test]
fn linked_attachments_key_their_canonical_source_and_detach_independently() {
    let mut store = store();
    store
        .apply(
            0,
            Command::CreateLinkedMeshAttachment {
                source: attachment(),
                skin: SkinId::from("default"),
                id: AttachmentId::from("skin_link"),
                name: String::from("Skin Link"),
                asset: AssetId::from("hero"),
                region: None,
                pivot: None,
            },
        )
        .expect("link is created");
    let link = AttachmentId::from("skin_link");

    // A key addressed to the link itself is rejected and names the source.
    let error = store
        .apply(
            1,
            Command::SetMeshDeformKey {
                clip: "wave".into(),
                attachment: link.clone(),
                time_s: 0.0,
                offsets: vec![off(1, 1.0, 0.0)],
                interpolation: None,
            },
        )
        .expect_err("a linked mesh cannot own a deformation track");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("linked mesh"), "{}", error.message);
    assert!(error.message.contains("skin"), "{}", error.message);
    assert!(store.document().clips[0].mesh_deform_tracks.is_empty());
    assert_eq!(store.revision(), 1);

    // Keys on the canonical source are the only authored state, and they sample
    // once per track no matter how many links resolve that source.
    store
        .apply(1, set(0.0, vec![off(1, 1.0, 0.0)], None))
        .expect("source key");
    let samples = sample_mesh_deform_offsets(Some(&store.document().clips[0]), 0.0);
    assert_eq!(samples.len(), 1);
    assert_eq!(samples[0].attachment, attachment());

    // Detaching copies the current geometry into a concrete mesh, so it can own
    // its own track while the source keeps the authored one.
    store
        .apply(
            2,
            Command::DetachLinkedMeshAttachment {
                slot: SlotId::from("body"),
                attachment: link.clone(),
            },
        )
        .expect("link detaches");
    store
        .apply(
            3,
            Command::SetMeshDeformKey {
                clip: "wave".into(),
                attachment: link.clone(),
                time_s: 0.5,
                offsets: vec![off(1, 0.0, 1.0)],
                interpolation: None,
            },
        )
        .expect("the detached mesh owns an independent track");
    let attachments: Vec<&str> = store.document().clips[0]
        .mesh_deform_tracks
        .iter()
        .map(|track| track.attachment.as_str())
        .collect();
    assert_eq!(attachments, ["skin", "skin_link"]);
    let detached = store.document().skins[0].slots[0]
        .attachments
        .iter()
        .find(|entry| entry.id == link)
        .expect("detached attachment stays");
    assert!(matches!(detached.kind, AttachmentKind::Mesh { .. }));
}
