// Browser GPU upload of one decoded project image.
//
// ImageAssets decodes each asset once into a renderer-neutral `DecodedImage`;
// this module only supplies the straight-alpha RGBA8 payload `upload_texture`
// consumes. It never decodes anything itself, so the GPU upload and the
// temporary PixiJS adapter share one bitmap and one raster per asset.

import type { DecodedImage, DecodedRgba } from "../decodedImage";

/** Straight-alpha RGBA8 texels, `width * height * 4` bytes, top-down. */
export type RgbaImage = DecodedRgba;

/** Upload bytes for `image`; rasterised once and cached in the decoded image. */
export function uploadBytes(image: DecodedImage): Promise<RgbaImage> {
  return image.rgba8();
}
