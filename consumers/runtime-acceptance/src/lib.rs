//! Minimal external host for the animator runtime.
//!
//! Nothing here imports the editor, the atlas reader, the renderer or the WASM
//! bindings. These fixtures and helpers exist so the acceptance tests exercise
//! the same public runtime API a game or other host would link against.

use std::collections::BTreeMap;

use avengine_animator_runtime::{Affine2, NodeSample};
use avengine_animator_schema::{AnimDocument, ClipId};

/// One host-owned object bound to one stable skeleton bone id.
///
/// The host keeps its own object identity and its own attachment offset. Bone
/// ids are the only link back to the document, so array order, display names
/// and later skeleton edits cannot silently rebind an object.
#[derive(Clone, Debug, PartialEq)]
pub struct HostBone {
    /// Host-side object identity, unrelated to the document.
    pub entity: u64,
    /// Host-owned offset applied on top of the sampled bone world matrix.
    pub offset: Affine2,
    /// Last world matrix written from one sample.
    pub world: Affine2,
}

/// Host-owned skeleton keyed by stable bone id.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct HostSkeleton {
    bones: BTreeMap<String, HostBone>,
    missing: Vec<String>,
}

impl HostSkeleton {
    /// Bind one host object per document bone id, in document array order but
    /// stored by id. `offset` supplies the host-owned local transform.
    #[must_use]
    pub fn bind(document: &AnimDocument, offset: impl Fn(&str) -> Affine2) -> Self {
        let mut bones = BTreeMap::new();
        for (index, node) in document.skeleton.nodes.iter().enumerate() {
            bones.insert(
                node.id.as_str().to_owned(),
                HostBone {
                    entity: index as u64 + 1,
                    offset: offset(node.id.as_str()),
                    world: Affine2::IDENTITY,
                },
            );
        }
        Self {
            bones,
            missing: Vec::new(),
        }
    }

    /// Write one sampled frame into the host objects.
    ///
    /// Every sampled bone id must already be bound. A sampled id the host does
    /// not know is recorded in [`Self::missing`] instead of being inserted, so
    /// an unknown bone cannot silently create a host object.
    pub fn apply(&mut self, nodes: &[NodeSample]) -> Result<(), String> {
        self.missing.clear();
        for node in nodes {
            let Some(object) = self.bones.get_mut(node.id.as_str()) else {
                self.missing.push(node.id.as_str().to_owned());
                continue;
            };
            object.world = node.world.mul(object.offset);
        }
        if self.missing.is_empty() {
            Ok(())
        } else {
            Err(format!("unbound sampled bones: {:?}", self.missing))
        }
    }

    /// Host object for one stable bone id.
    #[must_use]
    pub fn get(&self, id: &str) -> Option<&HostBone> {
        self.bones.get(id)
    }

    /// Host world matrix for one stable bone id.
    #[must_use]
    pub fn world(&self, id: &str) -> Option<Affine2> {
        self.get(id).map(|bone| bone.world)
    }

    /// Host object count.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bones.len()
    }

    /// Whether no host object is bound.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bones.is_empty()
    }
}

/// One baked host frame: sampled bone worlds at a fixed frame time, keyed by
/// stable bone id rather than by array position.
#[derive(Clone, Debug, PartialEq)]
pub struct BakedFrame {
    pub index: usize,
    pub time_s: f64,
    pub bones: BTreeMap<String, Affine2>,
}

/// Sample a clip into fixed-rate host frames.
///
/// Baking uses the same public runtime sampler as live playback. The frame
/// count includes both endpoints for a non-looping clip and one full loop for a
/// looping clip; callers that play frames on a looping clock wrap the frame
/// index before lookup.
pub fn bake_frames(
    document: &AnimDocument,
    clip: &ClipId,
    fps: u32,
    frame_count: usize,
) -> Result<Vec<BakedFrame>, String> {
    let mut frames = Vec::with_capacity(frame_count);
    for index in 0..frame_count {
        let time_s = index as f64 / f64::from(fps);
        let nodes = avengine_animator_runtime::sample_skeleton(document, Some(clip), time_s)
            .map_err(|error| error.to_string())?;
        frames.push(BakedFrame {
            index,
            time_s,
            bones: nodes
                .into_iter()
                .map(|node| (node.id.as_str().to_owned(), node.world))
                .collect(),
        });
    }
    Ok(frames)
}

/// Rebuild a host frame at one arbitrary time from baked frames.
///
/// This is deliberately componentwise host interpolation, not a second
/// runtime. Tests use it to show where baked frames reproduce a live sample
/// exactly and where a host must either bake densely enough or call the live
/// sampler instead.
#[must_use]
pub fn lerp_baked_frames(
    left: &BakedFrame,
    right: &BakedFrame,
    t: f64,
) -> BTreeMap<String, Affine2> {
    let u = (t - left.time_s) / (right.time_s - left.time_s);
    left.bones
        .iter()
        .filter_map(|(id, left_world)| {
            right
                .bones
                .get(id)
                .map(|right_world| (id.clone(), lerp_affine(*left_world, *right_world, u)))
        })
        .collect()
}

/// Componentwise affine interpolation, matching a simple host baked player.
#[must_use]
pub fn lerp_affine(left: Affine2, right: Affine2, u: f64) -> Affine2 {
    let mix = |a: f64, b: f64| a + (b - a) * u;
    Affine2 {
        m11: mix(left.m11, right.m11),
        m12: mix(left.m12, right.m12),
        m21: mix(left.m21, right.m21),
        m22: mix(left.m22, right.m22),
        tx: mix(left.tx, right.tx),
        ty: mix(left.ty, right.ty),
    }
}

/// Skeleton-only host document used for bone playback and baked frames.
///
/// It has no image, atlas, mesh or texture payload, so bone acceptance never
/// pulls an asset into the runtime graph.
pub const BONE_DOCUMENT: &str = r#"(
    schema_version: 1,
    name: "runtime_acceptance_bones",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "torso",
                name: "Torso",
                parent: Some("root"),
                rest: (translation: (x: 0.0, y: 1.5), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 1.5), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.5),
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("torso"),
                rest: (translation: (x: 0.75, y: 0.25), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.75, y: 0.25), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.2),
            ),
            (
                id: "hand",
                name: "Hand",
                parent: Some("arm"),
                rest: (translation: (x: 1.2, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 1.2, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(0.4),
            ),
        ],
    ),
    slots: [
        (
            id: "body_slot",
            name: "Body",
            bone: "torso",
            layer: "base",
            default_attachment: None,
            draw_order: 0,
        ),
    ],
    skins: [(
        id: "default",
        name: "Default",
        slots: [(slot: "body_slot", attachments: [])],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    clips: [
        (
            id: "wave",
            name: "Wave",
            duration_s: 1.0,
            looping: true,
            transform_tracks: [
                (
                    node: "torso",
                    translation: [
                        (time_s: 0.0, value: (x: 0.0, y: 1.5), interpolation: (mode: "linear")),
                        (time_s: 1.0, value: (x: 0.2, y: 1.5), interpolation: (mode: "linear")),
                    ],
                    rotation: [],
                    scale: [],
                ),
                (
                    node: "arm",
                    translation: [],
                    rotation: [
                        (time_s: 0.0, value: 0.0, interpolation: (mode: "linear")),
                        (time_s: 1.0, value: 0.8, interpolation: (mode: "linear")),
                    ],
                    scale: [],
                ),
                (
                    node: "hand",
                    translation: [],
                    rotation: [
                        (time_s: 0.0, value: 0.0, interpolation: (mode: "linear")),
                        (time_s: 1.0, value: 0.4, interpolation: (mode: "linear")),
                    ],
                    scale: [],
                ),
            ],
        ),
    ],
)"#;

/// Parse the bone host document.
#[must_use]
pub fn bone_document() -> AnimDocument {
    AnimDocument::from_ron(BONE_DOCUMENT).expect("bone acceptance document parses")
}

/// A document variant with the same bone ids, clip and transforms but its
/// skeleton nodes in reverse array order.
///
/// Parent references and clip tracks are still by id, so host mapping must not
/// depend on array position.
#[must_use]
pub fn reordered_bone_document() -> AnimDocument {
    let mut document = bone_document();
    document.skeleton.nodes.reverse();
    document.validate().expect("reordered skeleton validates");
    document
}

/// Skeleton with image attachments addressing individual image assets.
pub const IMAGE_DOCUMENT: &str = r#"(
    schema_version: 1,
    name: "runtime_acceptance_individual_images",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "torso",
                name: "Torso",
                parent: Some("root"),
                rest: (translation: (x: 0.0, y: 1.5), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 1.5), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.5),
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("torso"),
                rest: (translation: (x: 0.75, y: 0.25), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.75, y: 0.25), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.2),
            ),
        ],
    ),
    slots: [
        (
            id: "torso_slot",
            name: "Torso",
            bone: "torso",
            layer: "base",
            default_attachment: Some("torso_image"),
            draw_order: 2,
        ),
        (
            id: "arm_slot",
            name: "Arm",
            bone: "arm",
            layer: "base",
            default_attachment: Some("arm_image"),
            draw_order: 1,
        ),
    ],
    skins: [(
        id: "default",
        name: "Default",
        slots: [
            (
                slot: "torso_slot",
                attachments: [(
                    id: "torso_image",
                    name: "Torso",
                    pivot: (offset: (x: 0.25, y: 0.5), rotation_rad: 0.1),
                    kind: (
                        kind: "image",
                        asset: "art.torso",
                        region: None,
                        size: (x: 1.2, y: 1.5),
                    ),
                )],
            ),
            (
                slot: "arm_slot",
                attachments: [(
                    id: "arm_image",
                    name: "Arm",
                    pivot: (offset: (x: 0.2, y: 0.0), rotation_rad: 0.0),
                    kind: (
                        kind: "image",
                        asset: "art.arm",
                        region: None,
                        size: (x: 1.4, y: 0.35),
                    ),
                )],
            ),
        ],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {
        "art.torso": "textures/torso.png",
        "art.arm": "textures/arm.png",
    },
    clips: [
        (
            id: "pose",
            name: "Pose",
            duration_s: 1.0,
            looping: true,
            transform_tracks: [
                (
                    node: "arm",
                    translation: [],
                    rotation: [
                        (time_s: 0.0, value: 0.0, interpolation: (mode: "linear")),
                        (time_s: 1.0, value: 0.5, interpolation: (mode: "linear")),
                    ],
                    scale: [],
                ),
            ],
        ),
    ],
)"#;

/// The same rig and draw order, but both images address rectangles inside one
/// packed sheet instead of individual assets.
pub const REGION_DOCUMENT: &str = r#"(
    schema_version: 1,
    name: "runtime_acceptance_packed_regions",
    units: (pixels_per_unit: 1.0),
    skeleton: (
        nodes: [
            (
                id: "root",
                name: "Root",
                parent: None,
                rest: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 0.0), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: None,
            ),
            (
                id: "torso",
                name: "Torso",
                parent: Some("root"),
                rest: (translation: (x: 0.0, y: 1.5), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.0, y: 1.5), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.5),
            ),
            (
                id: "arm",
                name: "Arm",
                parent: Some("torso"),
                rest: (translation: (x: 0.75, y: 0.25), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                local: (translation: (x: 0.75, y: 0.25), rotation_rad: 0.0, scale: (x: 1.0, y: 1.0)),
                length: Some(1.2),
            ),
        ],
    ),
    slots: [
        (
            id: "torso_slot",
            name: "Torso",
            bone: "torso",
            layer: "base",
            default_attachment: Some("torso_image"),
            draw_order: 2,
        ),
        (
            id: "arm_slot",
            name: "Arm",
            bone: "arm",
            layer: "base",
            default_attachment: Some("arm_image"),
            draw_order: 1,
        ),
    ],
    skins: [(
        id: "default",
        name: "Default",
        slots: [
            (
                slot: "torso_slot",
                attachments: [(
                    id: "torso_image",
                    name: "Torso",
                    pivot: (offset: (x: 0.25, y: 0.5), rotation_rad: 0.1),
                    kind: (
                        kind: "image",
                        asset: "art.sheet",
                        region: Some([8, 8, 48, 60]),
                        size: (x: 1.2, y: 1.5),
                    ),
                )],
            ),
            (
                slot: "arm_slot",
                attachments: [(
                    id: "arm_image",
                    name: "Arm",
                    pivot: (offset: (x: 0.2, y: 0.0), rotation_rad: 0.0),
                    kind: (
                        kind: "image",
                        asset: "art.sheet",
                        region: Some([64, 8, 56, 14]),
                        size: (x: 1.4, y: 0.35),
                    ),
                )],
            ),
        ],
    )],
    default_skin: "default",
    layers: [(id: "base", name: "Base", visible: true, locked: false, mask: None)],
    textures: {"art.sheet": "textures/atlas.png"},
    clips: [
        (
            id: "pose",
            name: "Pose",
            duration_s: 1.0,
            looping: true,
            transform_tracks: [
                (
                    node: "arm",
                    translation: [],
                    rotation: [
                        (time_s: 0.0, value: 0.0, interpolation: (mode: "linear")),
                        (time_s: 1.0, value: 0.5, interpolation: (mode: "linear")),
                    ],
                    scale: [],
                ),
            ],
        ),
    ],
)"#;

/// Parse the individual-image document.
#[must_use]
pub fn image_document() -> AnimDocument {
    AnimDocument::from_ron(IMAGE_DOCUMENT).expect("individual image document parses")
}

/// Parse the packed-region document.
#[must_use]
pub fn region_document() -> AnimDocument {
    AnimDocument::from_ron(REGION_DOCUMENT).expect("packed region document parses")
}
