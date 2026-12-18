// Reference media, onion skins and the pinned pose as guide layers.
//
// `planReferenceLayers` resolves placement, opacity, seek and the sampled ghost
// window into plain data; `renderReferenceLayers` hands those guides to any
// renderer's sink in the shared bottom-to-top order. Guides are local editing
// aids, so `withoutGuides` leaves the plan an export may render.

export * from "./order.ts";
export * from "./media.ts";
export * from "./ghosts.ts";
export * from "./plan.ts";
export * from "./render.ts";
export * from "./browser.ts";
