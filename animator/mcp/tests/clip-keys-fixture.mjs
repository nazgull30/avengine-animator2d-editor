// Fixtures for the bounded clip-key page checks.
//
// `largeDocument` builds a valid schema v2 document with one clip whose
// transform tracks carry enough keys that a document-sized read is wasteful, so
// the page bounds and the complete total can be asserted. The inspect tables
// name the closed argument set of every advertised `animator_inspect` mode; the
// parser and `tools.json` are checked against them.

const transform = () => ({
  translation: { x: 1, y: 0 },
  rotation_rad: 0,
  scale: { x: 1, y: 1 },
});

/**
 * A rig with `nodeCount` animated chain nodes and `keyCount` keys per channel.
 *
 * @param {number} nodeCount Number of animated nodes (one transform track each).
 * @param {number} keyCount Keys per transform channel and node.
 * @returns {object} A valid schema v2 document.
 */
export function largeDocument(nodeCount, keyCount) {
  const nodes = [
    {
      id: "root",
      name: "Root",
      parent: null,
      rest: transform(),
      local: transform(),
      length: null,
    },
  ];
  const tracks = [];
  for (let index = 0; index < nodeCount; index += 1) {
    const id = `chain_${index}`;
    nodes.push({
      id,
      name: `Chain ${index}`,
      parent: index === 0 ? "root" : `chain_${index - 1}`,
      rest: transform(),
      local: transform(),
      length: 4,
    });
    const keys = Array.from({ length: keyCount }, (_unused, key) => ({
      time_s: key / 10,
      value: 0,
      interpolation: { mode: "linear" },
    }));
    const pairs = Array.from({ length: keyCount }, (_unused, key) => ({
      time_s: key / 10,
      value: { x: 0, y: 0 },
      interpolation: { mode: "linear" },
    }));
    tracks.push({
      node: id,
      translation: pairs,
      rotation: keys,
      scale: pairs,
      shear: pairs,
    });
  }
  return {
    schema_version: 2,
    name: "Large",
    units: { pixels_per_unit: 1 },
    skeleton: { nodes },
    slots: [
      {
        id: "slot.root",
        name: "Root",
        bone: "root",
        layer: "body",
        default_attachment: "root.art",
        draw_order: 0,
      },
    ],
    skins: [
      {
        id: "default",
        name: "Default",
        slots: [
          {
            slot: "slot.root",
            attachments: [
              {
                id: "root.art",
                name: "Root",
                kind: { kind: "rect", size: { x: 4, y: 20 } },
                pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
              },
            ],
          },
        ],
      },
    ],
    default_skin: "default",
    constraints: [],
    layers: [{ id: "body", name: "Body", visible: true, locked: false, mask: null }],
    masks: [],
    clips: [
      {
        id: "idle",
        name: "Idle",
        duration_s: keyCount / 10,
        looping: true,
        mask: null,
        transform_tracks: tracks,
        attachment_tracks: [],
        draw_order_tracks: [],
        events: [],
      },
    ],
    poses: [],
  };
}

/** Every advertised `animator_inspect` mode, in schema order. */
export const inspectModes = [
  "summary",
  "snapshot",
  "order",
  "limits",
  "contact_points",
  "symmetry",
  "rig",
  "contact_windows",
  "landmarks",
  "clip_notes",
  "clip_keys",
];

/** The closed argument set each mode owns, minus `mode`. */
export const inspectFields = {
  summary: [],
  snapshot: [],
  order: [],
  limits: ["node", "clip", "time_s", "rotation_rad"],
  contact_points: ["clip", "time_s"],
  symmetry: ["target", "suffixes", "candidates", "limit"],
  rig: ["limit"],
  contact_windows: ["clip", "sample_count", "max_slide_units", "limit"],
  landmarks: ["hints", "max_distance", "tie_epsilon", "limit"],
  clip_notes: ["clip", "cursor", "limit"],
  clip_keys: ["clip", "node", "channels", "cursor", "limit"],
};

/** One accepted value per advertised field on the Orbit fixture. */
export const validInspectArgs = {
  node: "head",
  clip: "wave",
  time_s: 0.5,
  rotation_rad: 0.1,
  target: { kind: "node", node: "head" },
  suffixes: [{ from: ".L", to: ".R" }],
  candidates: [{ kind: "node", node: "head" }],
  limit: 4,
  hints: [{ layer: "slot.head", landmark: "head" }],
  max_distance: 0.5,
  tie_epsilon: 0.0001,
  channels: ["rotation"],
  sample_count: 32,
  max_slide_units: 0.5,
};

/**
 * A cursor of the right kind for one paging mode.
 *
 * Both page cursors are `[version, revision|null, clip, index]`; a null revision
 * skips the revision check, so the token only addresses a position.
 */
export const cursorFor = (mode, clip = "wave") =>
  Buffer.from(JSON.stringify([1, null, clip, 0]), "utf8").toString("base64url");
