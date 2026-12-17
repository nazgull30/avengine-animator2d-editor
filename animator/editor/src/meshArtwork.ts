import type { AssetId, ImageRegion } from "./imageAssets";

// Only the paths used by image bindings, not a document validator.
export type ArtworkSkin = {
  slots: readonly {
    slot?: string;
    attachments: readonly {
      id?: string;
      kind: {
        kind: string;
        asset?: AssetId;
        region?: ImageRegion | null;
      };
    }[];
  }[];
};

/** Structural view of a document's skins and attachments. */
export type ArtworkDocument = { skins: readonly ArtworkSkin[] };

/** One mesh attachment that samples a pixel region of a bound image. */
export type MeshArtworkRegion = {
  slot: string;
  attachment: string;
  region: ImageRegion;
};

/** A replacement image can hold this declaration only inside its own pixels. */
export function regionFits(
  region: ImageRegion,
  width: number,
  height: number,
) {
  return region[0] + region[2] <= width && region[1] + region[3] <= height;
}

/**
 * Mesh and linked-mesh attachments grouped by the image asset they sample.
 * Only attachments with an explicit pixel region can become incompatible when
 * the image changes dimensions; a whole-image mesh keeps valid normalized UVs.
 */
export function meshArtworkRegions(
  document: ArtworkDocument,
): Record<AssetId, MeshArtworkRegion[]> {
  const grouped: Record<AssetId, MeshArtworkRegion[]> = {};
  for (const skin of document.skins)
    for (const slot of skin.slots)
      for (const attachment of slot.attachments) {
        const { kind } = attachment;
        if (
          (kind.kind !== "mesh" && kind.kind !== "linked_mesh") ||
          !kind.asset ||
          !kind.region
        )
          continue;
        const next: MeshArtworkRegion = {
          slot: slot.slot ?? "?",
          attachment: attachment.id ?? "?",
          region: kind.region,
        };
        const list = (grouped[kind.asset] ??= []);
        if (
          !list.some(
            (item) =>
              item.slot === next.slot &&
              item.attachment === next.attachment &&
              item.region === next.region,
          )
        )
          list.push(next);
      }
  return grouped;
}

/** Declared regions a replacement image of these dimensions cannot hold. */
export function blockingMeshRegions(
  regions: readonly MeshArtworkRegion[] | undefined,
  width: number,
  height: number,
) {
  return (regions ?? []).filter(
    ({ region }) => !regionFits(region, width, height),
  );
}
