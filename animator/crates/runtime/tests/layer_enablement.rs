//! Layer enablement: an independently disabled layer must leave no trace.
//!
//! Every check here is a differential against an evaluation that never lists
//! the layer: the base pose (`sample` without a clip), a shorter layer list, or
//! the same request with the layer enabled. That pins the documented rule that
//! enablement is a pure input and never rewrites an authored weight.

use avengine_animator_runtime::{
    DiscreteTrackPolicy, MixLayer, MixLayerMode, MixRequest, Sample, SampleRequest, mix,
    mix_with_mesh_deform, sample,
};
use avengine_animator_schema::{
    AnimDocument, AttachmentKey, AttachmentTrack, InfluenceTrack, Interpolation,
    NodeTransformTrack, ScalarKey, Vec2, Vec2Key,
};

const FIXTURE_RON: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fixture() -> AnimDocument {
    let mut doc = AnimDocument::from_ron(FIXTURE_RON).expect("fixture parses and validates");
    for constraint in &mut doc.constraints {
        constraint.enabled = false;
    }
    doc.validate().expect("disabled constraints validate");
    doc
}

fn mix_request(layers: Vec<MixLayer>) -> MixRequest {
    MixRequest {
        pose: None,
        skin: "default".into(),
        layers,
        discrete_policy: DiscreteTrackPolicy::TopmostActiveLayer,
    }
}

fn layer(clip: &str, time_s: f64, weight: f64, mode: MixLayerMode) -> MixLayer {
    MixLayer {
        clip: clip.into(),
        time_s,
        weight,
        mode,
        enabled: true,
        mask: None,
    }
}

fn base_sample(doc: &AnimDocument) -> Sample {
    sample(
        doc,
        &SampleRequest {
            clip: None,
            pose: None,
            skin: "default".into(),
            time_s: 0.0,
        },
    )
    .unwrap()
}

fn add_empty_clip(doc: &mut AnimDocument, id: &str) {
    let mut clip = doc.clips[0].clone();
    clip.id = id.into();
    clip.mask = None;
    clip.transform_tracks.clear();
    clip.attachment_tracks.clear();
    clip.draw_order_tracks.clear();
    clip.influence_tracks.clear();
    clip.events.clear();
    doc.clips.push(clip);
}

fn add_rotation_track(doc: &mut AnimDocument, clip_id: &str, node_id: &str, keys: &[(f64, f64)]) {
    let clip = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == clip_id)
        .expect("clip exists");
    clip.transform_tracks.push(NodeTransformTrack {
        node: node_id.into(),
        translation: vec![],
        rotation: keys
            .iter()
            .map(|&(time_s, value)| ScalarKey {
                time_s,
                value,
                interpolation: Interpolation::default(),
            })
            .collect(),
        scale: vec![],
        shear: Vec::new(),
    });
}

fn add_translation_track(
    doc: &mut AnimDocument,
    clip_id: &str,
    node_id: &str,
    keys: &[(f64, Vec2)],
) {
    let clip = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == clip_id)
        .expect("clip exists");
    clip.transform_tracks.push(NodeTransformTrack {
        node: node_id.into(),
        translation: keys
            .iter()
            .map(|&(time_s, value)| Vec2Key {
                time_s,
                value,
                interpolation: Interpolation::default(),
            })
            .collect(),
        rotation: vec![],
        scale: vec![],
        shear: Vec::new(),
    });
}

fn add_influence_track(
    doc: &mut AnimDocument,
    clip_id: &str,
    constraint: &str,
    keys: &[(f64, f64)],
) {
    let clip = doc
        .clips
        .iter_mut()
        .find(|clip| clip.id.as_str() == clip_id)
        .expect("clip exists");
    clip.influence_tracks.push(InfluenceTrack {
        constraint: constraint.into(),
        keys: keys
            .iter()
            .map(|&(time_s, value)| ScalarKey {
                time_s,
                value,
                interpolation: Interpolation::default(),
            })
            .collect(),
    });
}

fn assert_same_pose(actual: &Sample, expected: &Sample, context: &str) {
    assert_eq!(actual.nodes, expected.nodes, "{context}: nodes differ");
    assert_eq!(actual.slots, expected.slots, "{context}: slots differ");
    assert_eq!(
        actual.drawables, expected.drawables,
        "{context}: drawables differ"
    );
    assert_eq!(
        actual.slot_clips, expected.slot_clips,
        "{context}: slot clips differ"
    );
}

#[test]
fn disabled_override_layer_restores_the_base_pose_exactly() {
    let doc = fixture();
    let base = base_sample(&doc);
    let enabled = mix(
        &doc,
        &mix_request(vec![layer("idle", 0.4, 1.0, MixLayerMode::Override)]),
    )
    .unwrap();
    assert_ne!(
        enabled.nodes, base.nodes,
        "the fixture clip must move nodes"
    );

    let mut disabled = layer("idle", 0.4, 1.0, MixLayerMode::Override);
    disabled.enabled = false;
    let request = mix_request(vec![disabled]);
    let (mixed, deform) = mix_with_mesh_deform(&doc, &request).unwrap();
    assert_same_pose(&mixed, &base, "disabled override layer");
    assert!(deform.is_empty(), "a disabled layer folds no deformation");
    assert_eq!(mixed.clip, None);
    assert_eq!(mixed.time_s, 0.0);

    // Disabling is not a weight rewrite: the authored weight and the exact
    // enabled result survive a round trip through the flag.
    assert_eq!(request.layers[0].weight, 1.0);
    let mut reenabled = request.clone();
    reenabled.layers[0].enabled = true;
    assert_eq!(mix(&doc, &reenabled).unwrap(), enabled);
}

#[test]
fn disabled_additive_layer_restores_the_base_pose_exactly() {
    let mut doc = fixture();
    add_empty_clip(&mut doc, "other");
    add_rotation_track(&mut doc, "other", "arm", &[(0.0, 0.9), (1.0, 0.9)]);
    let base = base_sample(&doc);
    let enabled = mix(
        &doc,
        &mix_request(vec![layer("other", 0.0, 0.75, MixLayerMode::Additive)]),
    )
    .unwrap();
    assert_ne!(
        enabled.nodes, base.nodes,
        "the additive layer must move nodes"
    );

    let mut disabled = layer("other", 0.0, 0.75, MixLayerMode::Additive);
    disabled.enabled = false;
    let mixed = mix(&doc, &mix_request(vec![disabled])).unwrap();
    assert_same_pose(&mixed, &base, "disabled additive layer");
}

#[test]
fn disabled_layer_leaves_discrete_selection_to_the_lower_layer() {
    let mut doc = fixture();
    add_empty_clip(&mut doc, "other");
    // `idle` keys `arm_slot` to `hand_circle` at 0.5; the added clip hides it.
    let hide = |doc: &mut AnimDocument| {
        let clip = doc
            .clips
            .iter_mut()
            .find(|clip| clip.id.as_str() == "other")
            .expect("clip exists");
        clip.attachment_tracks.push(AttachmentTrack {
            slot: "arm_slot".into(),
            keys: vec![AttachmentKey {
                time_s: 0.0,
                attachment: None,
            }],
        });
    };
    hide(&mut doc);

    let lower = layer("idle", 0.5, 1.0, MixLayerMode::Override);
    let lower_only = mix(&doc, &mix_request(vec![lower.clone()])).unwrap();
    let lower_attachment = lower_only
        .slots
        .iter()
        .find(|slot| slot.id.as_str() == "arm_slot")
        .unwrap()
        .attachment_id
        .clone();
    assert_eq!(lower_attachment, Some("hand_circle".into()));

    let mut top = layer("other", 0.0, 1.0, MixLayerMode::Override);
    top.enabled = false;
    let with_disabled_top = mix(&doc, &mix_request(vec![lower.clone(), top.clone()])).unwrap();
    assert_eq!(
        with_disabled_top, lower_only,
        "a disabled layer must not win the topmost discrete track"
    );

    top.enabled = true;
    let with_enabled_top = mix(&doc, &mix_request(vec![lower, top])).unwrap();
    assert_eq!(
        with_enabled_top
            .slots
            .iter()
            .find(|slot| slot.id.as_str() == "arm_slot")
            .unwrap()
            .attachment_id,
        None,
        "the enabled top layer owns the discrete selection"
    );
}

#[test]
fn disabled_layer_influence_leaves_the_constraint_base_blend() {
    let mut doc = fixture();
    doc.constraints[0].enabled = true;
    doc.schema_version = avengine_animator_schema::SCHEMA_VERSION_V2;
    doc.constraints[0].blend = 1.0;
    add_influence_track(&mut doc, "idle", "upper_ik", &[(0.0, 0.0), (1.0, 0.0)]);
    doc.validate().unwrap();
    let base = base_sample(&doc);

    let enabled = mix(
        &doc,
        &mix_request(vec![layer("idle", 0.4, 1.0, MixLayerMode::Override)]),
    )
    .unwrap();
    // A keyed zero influence suppresses the constraint, so the enabled layer
    // must differ from the constrained base pose.
    assert_ne!(enabled.nodes, base.nodes);

    let mut disabled = layer("idle", 0.4, 1.0, MixLayerMode::Override);
    disabled.enabled = false;
    let request = mix_request(vec![disabled]);
    let mixed = mix(&doc, &request).unwrap();
    // Only the zero-influence key removal can explain the base pose here: the
    // clip's transform tracks are gone too, so compare against no layers.
    let without_layers = mix(&doc, &mix_request(vec![])).unwrap();
    assert_same_pose(&mixed, &without_layers, "disabled influence layer");
    assert_eq!(mixed.nodes, base.nodes);
}

#[test]
fn independent_layers_compose_deterministically_and_disable_to_lower_only() {
    let mut doc = fixture();
    add_empty_clip(&mut doc, "other");
    add_rotation_track(&mut doc, "other", "arm", &[(0.0, 0.9), (1.0, 0.9)]);
    add_translation_track(
        &mut doc,
        "other",
        "body",
        &[(0.0, Vec2::new(0.6, 1.5)), (1.0, Vec2::new(0.6, 1.5))],
    );

    let lower = layer("idle", 0.4, 1.0, MixLayerMode::Override);
    let middle = layer("other", 0.25, 0.5, MixLayerMode::Additive);
    let lower_only = mix(&doc, &mix_request(vec![lower.clone()])).unwrap();

    let mut disabled_middle = middle.clone();
    disabled_middle.enabled = false;
    let two = mix(&doc, &mix_request(vec![lower.clone(), middle.clone()])).unwrap();
    let repeated = mix(&doc, &mix_request(vec![lower.clone(), middle.clone()])).unwrap();
    assert_eq!(two, repeated, "repeated evaluation must be identical");
    assert_ne!(
        two.nodes, lower_only.nodes,
        "the middle layer must move nodes"
    );

    let with_disabled = mix(&doc, &mix_request(vec![lower, disabled_middle])).unwrap();
    assert_eq!(
        with_disabled, lower_only,
        "disabling the middle layer must equal the lower-only mix"
    );
}

#[test]
fn disabled_first_layer_keeps_a_later_layer_intact() {
    let mut doc = fixture();
    add_empty_clip(&mut doc, "other");
    add_rotation_track(&mut doc, "other", "arm", &[(0.0, 0.9), (1.0, 0.9)]);
    let base = base_sample(&doc);

    let mut first = layer("idle", 0.4, 1.0, MixLayerMode::Override);
    first.enabled = false;
    let second = layer("other", 0.0, 1.0, MixLayerMode::Override);
    let mixed = mix(&doc, &mix_request(vec![first, second])).unwrap();
    let only_second = mix(
        &doc,
        &mix_request(vec![layer("other", 0.0, 1.0, MixLayerMode::Override)]),
    )
    .unwrap();
    assert_eq!(mixed, only_second);
    assert_ne!(mixed.nodes, base.nodes);
}

#[test]
fn enabled_defaults_to_true_and_round_trips_in_requests() {
    // A request saved before the flag existed carries no `enabled` key.
    let legacy = r#"{
        "pose": null,
        "skin": "default",
        "layers": [
            {"clip": "idle", "time_s": 0.4, "weight": 1.0, "mode": "override"}
        ],
        "discrete_policy": "topmost_active_layer"
    }"#;
    let parsed: MixRequest = serde_json::from_str(legacy).expect("legacy request parses");
    assert!(parsed.layers[0].enabled, "old requests mix every layer");
    assert!(parsed.layers[0].mask.is_none());

    let doc = fixture();
    let base = base_sample(&doc);
    let legacy_mix = mix(&doc, &parsed).unwrap();
    assert_ne!(legacy_mix.nodes, base.nodes);

    let serialized = serde_json::to_value(&parsed).expect("request serializes");
    assert_eq!(serialized["layers"][0]["enabled"], serde_json::json!(true));
    let reparsed: MixRequest = serde_json::from_value(serialized).expect("round trip parses");
    assert_eq!(reparsed, parsed);

    let disabled_json = r#"{
        "pose": null,
        "skin": "default",
        "layers": [
            {"clip": "idle", "time_s": 0.4, "weight": 1.0, "mode": "override", "enabled": false}
        ],
        "discrete_policy": "topmost_active_layer"
    }"#;
    let disabled: MixRequest =
        serde_json::from_str(disabled_json).expect("disabled request parses");
    assert!(!disabled.layers[0].enabled);
    assert_same_pose(&mix(&doc, &disabled).unwrap(), &base, "disabled json layer");

    // Enablement never relaxes validation: a disabled layer still rejects an
    // out-of-range weight instead of silently ignoring it.
    let mut invalid = disabled.clone();
    invalid.layers[0].weight = 1.5;
    assert!(mix(&doc, &invalid).is_err());
}
