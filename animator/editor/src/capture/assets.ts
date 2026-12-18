// Asset adapter for the shared offscreen renderer.
//
// The renderer uploads one texture per referenced asset before it draws, so a
// surface that renders a document from text alone has to answer for every
// picture the sampled poses name. A document can reference artwork the editor
// has not loaded yet; rather than failing the frame, such an asset is served as
// one opaque white texel, which keeps the attachment's silhouette in place of
// the missing picture exactly like the canvas stage's placeholder.
//
// Decoded texels the editor already holds are passed through untouched: the
// capture uploads those bytes instead of decoding the same blob a second time.

import type { DecodedImage } from "../decodedImage";
import type { StageSample } from "../sampleStage";
import type { CaptureAssets } from "./frame";

/** What a surface can answer about the editor's images. */
export type AssetSource = {
  ids(): readonly string[];
  blob(id: string): Blob | undefined;
  decoded?(id: string): DecodedImage | undefined;
};

/** One opaque white pixel, encoded once per page. */
let placeholder: Blob | undefined;

function missingTexel(): Blob {
  if (placeholder) return placeholder;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas 2D is unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 1, 1);
  const encoded = canvas.toDataURL("image/png").split(",")[1] ?? "";
  const bytes = Uint8Array.from(atob(encoded), (value) => value.charCodeAt(0));
  placeholder = new Blob([bytes], { type: "image/png" });
  return placeholder;
}

/** Every asset id the sampled poses actually draw. */
export function sampledAssets(
  samples: readonly Pick<StageSample, "drawables" | "meshes">[],
): Set<string> {
  const ids = new Set<string>();
  for (const sample of samples) {
    for (const drawable of sample.drawables)
      if (drawable.kind.kind === "image") ids.add(drawable.kind.asset);
    for (const mesh of sample.meshes ?? []) ids.add(mesh.asset);
  }
  return ids;
}

/**
 * Capture assets over the editor's image collection.
 *
 * `required` names the assets the document references; any of those the editor
 * has no bytes for upload the shared white texel instead.
 */
export function documentAssets(
  images: AssetSource,
  required: Iterable<string>,
): CaptureAssets {
  const known = new Set(images.ids());
  const missing = new Set<string>();
  for (const id of required) if (!known.has(id)) missing.add(id);
  return {
    ids: () => [...images.ids(), ...missing],
    file: (id) => images.blob(id) ?? (missing.has(id) ? missingTexel() : undefined),
    decoded: (id) => images.decoded?.(id),
  };
}
