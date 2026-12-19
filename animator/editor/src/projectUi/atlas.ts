// Browser side of texture atlas packing: collect the project's bound images,
// plan a deterministic sheet, paint it losslessly and hand back the PNG plus
// its machine-readable region map. No document is read or written here beyond
// the caller's `textures` map.
import {
  AtlasError,
  atlasJson,
  planAtlas,
  type AtlasIssue,
  type AtlasPlan,
} from "../atlas";
import type { ImageAssets } from "../imageAssets";
import { buildZip } from "../portable/zip";

export type AtlasBuild = {
  readonly plan: AtlasPlan;
  readonly bundle: Blob;
  readonly bundleName: string;
  readonly imageName: string;
  readonly metadataName: string;
};

export function atlasNames(filename: string) {
  const stem = filename.replace(/\.(ron|json|psd)$/i, "") || "project";
  return {
    imageName: `${stem}.atlas.png`,
    metadataName: `${stem}.atlas.json`,
    bundleName: `${stem}.atlas.zip`,
  };
}

/** Images a project declares plus any bound extras, always sorted by asset id. */
export function atlasSources(
  images: ImageAssets,
  textures: Readonly<Record<string, string>>,
) {
  const ids = [
    ...new Set([...Object.keys(textures), ...images.ids()]),
  ].sort();
  const items: { id: string; width: number; height: number }[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const file = images.file(id);
    const view = images.view(id);
    if (!file || typeof view === "string") {
      missing.push(id);
      continue;
    }
    // The atlas plans in whole-image pixels, so a bound region never shrinks it.
    items.push({ id, width: view.width, height: view.height });
  }
  return { ids, items, missing };
}

/** Plan the current project, refusing to silently omit a declared asset. */
export function planProjectAtlas(
  images: ImageAssets,
  textures: Readonly<Record<string, string>>,
): AtlasPlan {
  const { items, missing } = atlasSources(images, textures);
  const issues: AtlasIssue[] = missing.map((id) => ({
    code: "missing_image",
    asset: id,
    detail: `${id} has no image bytes; bind it in Setup or remove it from the project textures.`,
  }));
  if (issues.length) throw new AtlasError(issues);
  return planAtlas(items);
}

/**
 * Draw each image at its planned region, preserving pixels and alpha. The
 * canvas starts transparent and regions are never scaled.
 */
export async function renderAtlas(
  images: ImageAssets,
  plan: AtlasPlan,
  imageName: string,
  textures: Readonly<Record<string, string>>,
  metadataName: string,
): Promise<AtlasBuild> {
  const canvas = document.createElement("canvas");
  canvas.width = plan.width;
  canvas.height = plan.height;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = canvas.getContext("2d", { alpha: true });
  } catch {
    context = null;
  }
  if (!context)
    throw new Error(
      `This browser cannot allocate a ${plan.width}×${plan.height} atlas canvas; remove or shrink some textures and try again.`,
    );
  const bitmaps: ImageBitmap[] = [];
  try {
    for (const region of plan.regions) {
      const file = images.file(region.asset);
      if (!file)
        throw new AtlasError([
          {
            code: "missing_image",
            asset: region.asset,
            detail: `${region.asset} has no image bytes; bind it in Setup or remove it from the project textures.`,
          },
        ]);
      let bitmap: ImageBitmap;
      try {
        bitmap = await createImageBitmap(file, { premultiplyAlpha: "none" });
      } catch {
        throw new AtlasError([
          {
            code: "invalid_dimension",
            asset: region.asset,
            detail: `${region.asset} could not be decoded; replace the image and try again.`,
          },
        ]);
      }
      bitmaps.push(bitmap);
      if (bitmap.width !== region.width || bitmap.height !== region.height)
        throw new AtlasError([
          {
            code: "invalid_dimension",
            asset: region.asset,
            detail: `${region.asset} changed size while packing; bind it again and retry.`,
          },
        ]);
      context.drawImage(bitmap, region.x, region.y, region.width, region.height);
    }
    const png = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!png)
      throw new Error(
        "The browser could not encode the atlas PNG; remove or shrink some textures and try again.",
      );
    const json = atlasJson(plan, imageName, textures);
    // One archive keeps the sheet and its map together; a browser gesture
    // allows one download, and separate files could be saved apart.
    const bundle = buildZip(
      [
        { path: imageName, bytes: new Uint8Array(await png.arrayBuffer()) },
        { path: metadataName, bytes: new TextEncoder().encode(json) },
      ],
      { compression: "store" },
    );
    return {
      plan,
      bundle: new Blob([new Uint8Array(bundle)], {
        type: "application/zip",
      }),
      bundleName: metadataName.replace(/\.json$/, ".zip"),
      imageName,
      metadataName,
    };
  } finally {
    for (const bitmap of bitmaps) bitmap.close();
  }
}
