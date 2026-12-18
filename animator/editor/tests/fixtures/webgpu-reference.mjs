// Minimal fixtures for the reference and ghost guide planners.
//
// Samples are plain objects with the structural fields the planners and the
// shared camera need; nothing here imports PixiJS or the runtime.

export const view = { x: 640, y: 360, scale: 2 };

export const stageView = { width: 1280, height: 720 };
export const widescreen = { width: 1920, height: 1080 };
export const portrait = { width: 1000, height: 1000 };

export const settings = {
  visible: true,
  opacity: 0.4,
  scale: 1,
  x: 0,
  y: 0,
  offset_s: 0,
  speed: 1,
  loop: false,
};

export const videoSource = {
  name: "ref.mp4",
  kind: "video",
  url: "blob:reference-video",
};

export const imageSource = {
  name: "ref.png",
  kind: "image",
  url: "blob:reference-image",
};

/** One sampled frame whose joint stays identifiable by its world position. */
export function sample(tx) {
  return {
    nodes: [{ id: "orbit.root", world: { m11: 1, m12: 0, m21: 0, m22: 1, tx, ty: tx } }],
    slots: [],
    drawables: [],
  };
}

export function pinned(tx, extra = {}) {
  return {
    sample: sample(tx),
    clip: "idle",
    skin: "default",
    time_s: 0.5,
    ...extra,
  };
}

/** Records every requested time and returns an identifiable sample. */
export function frameLog() {
  const times = [];
  return {
    times,
    frames(time_s) {
      times.push(time_s);
      return sample(time_s);
    },
  };
}
