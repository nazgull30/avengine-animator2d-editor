// Renderer-independent execution of the guide plan.
//
// A renderer supplies a sink and receives the guides bottom to top, so the same
// plan drives the DOM reference layer, the PixiJS ghost containers and a
// WebGPU overlay encoder. Nothing is drawn for a hidden or fully transparent
// reference, and an export sink receives no guides at all.

import type { OnionGhost, PinnedLayer } from "./ghosts.ts";
import type { ReferenceMediaPlan } from "./media.ts";
import {
  referenceGuides,
  withoutGuides,
  type ReferencePlan,
} from "./plan.ts";

export type GuideSink = {
  reference?(plan: ReferenceMediaPlan): void;
  ghost?(plan: OnionGhost): void;
  pinned?(plan: PinnedLayer): void;
};

/**
 * Draws every visible guide bottom to top and returns how many it handed to the
 * sink. A missing handler skips its layer, so a sink may support a subset.
 */
export function renderReferenceLayers(
  plan: ReferencePlan,
  sink: GuideSink,
): number {
  let drawn = 0;
  for (const guide of referenceGuides(plan)) {
    if (guide.layer === "reference") {
      if (!guide.visible || !(guide.opacity > 0) || !sink.reference) continue;
      sink.reference(guide);
    } else if (guide.layer === "pinned") {
      if (!sink.pinned) continue;
      sink.pinned(guide);
    } else {
      if (!sink.ghost) continue;
      sink.ghost(guide);
    }
    drawn++;
  }
  return drawn;
}

/** Renders a clean export: guides are dropped before any sink sees the plan. */
export function renderReferenceExport(sink: GuideSink): number {
  return renderReferenceLayers(withoutGuides(), sink);
}
