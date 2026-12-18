// Draw order for the editing guides that sit beneath the artwork.
//
// Reference media is a local-only overlay, onion skins are re-evaluated
// document frames and the pinned pose is one captured frame. All three draw
// before the current artwork, bottom to top, and a renderer that walks
// `guideLayerOrder` reproduces the PixiJS stack without owning its own list.

export type GuideLayer = "reference" | "past" | "future" | "pinned";

/** Bottom to top. `reference` is the furthest layer behind the canvas. */
export const guideLayerOrder: readonly GuideLayer[] = [
  "reference",
  "past",
  "future",
  "pinned",
];

export function guideLayerRank(layer: GuideLayer) {
  const rank = guideLayerOrder.indexOf(layer);
  return rank < 0 ? guideLayerOrder.length : rank;
}

/** Stable sort: guides keep their production order inside one layer. */
export function sortByGuideLayer<T extends { layer: GuideLayer }>(
  guides: readonly T[],
): T[] {
  return guides
    .map((guide, index) => ({ guide, index }))
    .sort(
      (a, b) =>
        guideLayerRank(a.guide.layer) - guideLayerRank(b.guide.layer) ||
        a.index - b.index,
    )
    .map(({ guide }) => guide);
}
