// Editing overlays drawn from a renderer-independent description.
//
// `skeletalOverlay` covers bones, joints, world axes, translation, IK, look-at,
// foot-lock, path-anchor, path-control and direct-point handles.
// `pathOverlay` covers authored bone paths and the sampled motion guide.
// `balanceOverlay` covers the rendered silhouette, support points and centre of
// mass of the runtime balance report.
// Both consume the shared `ViewTransform`, so a future WebGPU overlay encoder
// and the current PixiJS gizmo project the same world coordinates.

export * from "./transform.ts";
export * from "./primitives.ts";
export * from "./skeletal.ts";
export * from "./path.ts";
export * from "./live.ts";
export * from "./balance.ts";
export * from "./atlas.ts";
