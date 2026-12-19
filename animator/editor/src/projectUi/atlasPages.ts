// Bounded atlas pages for the texture-atlas viewer.
//
// A *page* is one texture asset: the document's declared `textures` entry, or
// an image bound in the browser, or both. Its *regions* are the attachments
// that name it. Nothing here packs, trims, binds or writes; the viewer only
// reads what the project already declares, so no edit, lock or revision is
// involved.
//
// Coordinates stay in the two spaces the audit records: region rectangles are
// source pixels with a top-left origin inside the page bitmap, and a rig size
// is project units. A region-less attachment covers the whole page, which is
// exactly what the renderer does.
//
// This module has no DOM and no React import, so it is exercised headlessly.

/** Kinds that name a texture asset; the rest draw without one. */
export type AtlasRegionKind = "image" | "mesh" | "linked_mesh";

/** Pivot shape the viewer reads; extra document members are ignored. */
export type AtlasPivot = {
  readonly offset: { readonly x: number; readonly y: number };
  readonly rotation_rad: number;
};

/** Attachment shape the viewer reads; other kinds carry no asset. */
export type AtlasAttachment = {
  readonly id: string;
  readonly name: string;
  readonly pivot: AtlasPivot;
  readonly kind:
    | {
        readonly kind: AtlasRegionKind;
        readonly asset: string;
        readonly region: readonly [number, number, number, number] | null;
        readonly size?: { readonly x: number; readonly y: number };
        readonly vertices?: readonly unknown[];
      }
    | { readonly kind: "rect" | "circle" | "polygon" };
};

/** Skin shape the viewer reads. */
export type AtlasSkin = {
  readonly id: string;
  readonly name: string;
  readonly slots: readonly {
    readonly slot: string;
    readonly attachments: readonly AtlasAttachment[];
  }[];
};

/** Slot identity and label, joined from `Skeleton.slots`. */
export type AtlasSlot = {
  readonly id: string;
  readonly name: string;
  /** Owning `Skeleton.nodes` id, when the caller can supply it. */
  readonly bone?: string;
};

/** One attachment that samples the page. */
export type AtlasPageRegion = {
  /** Document-wide stable attachment id, the only identity of a region. */
  readonly attachment: string;
  readonly name: string;
  readonly slot: string;
  readonly slotName: string;
  /** Owning bone id, else `null` when the slot does not resolve. */
  readonly bone: string | null;
  readonly skin: string;
  readonly skinName: string;
  readonly kind: AtlasRegionKind;
  /** Source pixels, or the whole page when the attachment declares none. */
  readonly source: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  /** Whether the document stores a region instead of covering the page. */
  readonly explicit: boolean;
  /** Declared rig-unit size, for an image attachment. */
  readonly rigSize: { readonly width: number; readonly height: number } | null;
  readonly pivot: { readonly x: number; readonly y: number; readonly rotationRad: number };
  /** Mesh vertex count; `0` outside a mesh kind. */
  readonly vertices: number;
  /** Lower-cased text the search box matches against. */
  readonly search: string;
};

/** One texture asset the viewer can show. */
export type AtlasPage = {
  readonly asset: string;
  /** Document-relative path when the project declares one, else `null`. */
  readonly path: string | null;
  /** Decoded page size, or `null` when the asset has no readable bytes. */
  readonly size: { readonly width: number; readonly height: number } | null;
  /** Why the page has no size; the viewer shows it unchanged. */
  readonly problem: string | null;
  /** Attachments that sample this page, sorted by slot then attachment id. */
  readonly regions: readonly AtlasPageRegion[];
  /** Distinct rectangles behind those attachments; shared coordinates count once. */
  readonly rectangles: number;
};

export type AtlasPageInput = {
  /** The document's `textures` map: asset id → project-relative path. */
  readonly textures: Readonly<Record<string, string>>;
  /** Asset ids bound in the browser, declared by the document or not. */
  readonly bound: readonly string[];
  /** Decoded pixel size per asset, or the refusal text when there are no bytes. */
  readonly decoded: (asset: string) => { width: number; height: number } | string;
  readonly skins: readonly AtlasSkin[];
  readonly slots: readonly AtlasSlot[];
};

function wholePage(size: { width: number; height: number }) {
  return { x: 0, y: 0, width: size.width, height: size.height };
}

function sourceOf(
  attachment: AtlasAttachment,
  size: { width: number; height: number } | null,
) {
  const region =
    attachment.kind.kind === "image" ||
    attachment.kind.kind === "mesh" ||
    attachment.kind.kind === "linked_mesh"
      ? attachment.kind.region
      : null;
  if (region)
    return {
      source: { x: region[0], y: region[1], width: region[2], height: region[3] },
      explicit: true,
    };
  return { source: size ? wholePage(size) : null, explicit: false };
}

/** Every asset the viewer offers as a page, sorted by id. */
export function atlasPageAssets(
  textures: Readonly<Record<string, string>>,
  bound: readonly string[],
) {
  return [...new Set([...Object.keys(textures), ...bound])].sort();
}

/**
 * Build one page per texture asset, with the attachments that sample it.
 *
 * An attachment whose asset the document never declares still appears, so a
 * missing `textures` entry is visible instead of silent. Pages keep their
 * declared path even when the bytes are missing, because that path is what a
 * person needs to rebind.
 */
export function buildAtlasPages(input: AtlasPageInput): AtlasPage[] {
  const slotNames = new Map(input.slots.map((slot) => [slot.id, slot.name]));
  const slotBones = new Map(
    input.slots.map((slot) => [slot.id, slot.bone ?? null]),
  );
  const perAsset = new Map<string, AtlasPageRegion[]>();
  for (const skin of input.skins)
    for (const slotSkin of skin.slots)
      for (const attachment of slotSkin.attachments) {
        if (
          attachment.kind.kind !== "image" &&
          attachment.kind.kind !== "mesh" &&
          attachment.kind.kind !== "linked_mesh"
        )
          continue;
        const kind = attachment.kind;
        const decoded = input.decoded(kind.asset);
        const size = typeof decoded === "string" ? null : decoded;
        const { source, explicit } = sourceOf(attachment, size);
        const slotName = slotNames.get(slotSkin.slot) ?? slotSkin.slot;
        const bone = slotBones.get(slotSkin.slot) ?? null;
        const rigSize =
          kind.kind === "image" && kind.size
            ? { width: kind.size.x, height: kind.size.y }
            : null;
        const region: AtlasPageRegion = {
          attachment: attachment.id,
          name: attachment.name,
          slot: slotSkin.slot,
          slotName,
          bone,
          skin: skin.id,
          skinName: skin.name,
          kind: kind.kind,
          source,
          explicit,
          rigSize,
          pivot: {
            x: attachment.pivot.offset.x,
            y: attachment.pivot.offset.y,
            rotationRad: attachment.pivot.rotation_rad,
          },
          vertices: kind.vertices?.length ?? 0,
          search: [
            attachment.id,
            attachment.name,
            slotSkin.slot,
            slotName,
            bone ?? "",
            skin.id,
            skin.name,
            kind.kind,
            kind.asset,
            source ? `${source.width}×${source.height}` : "",
          ]
            .join(" ")
            .toLowerCase(),
        };
        const rows = perAsset.get(kind.asset);
        if (rows) rows.push(region);
        else perAsset.set(kind.asset, [region]);
      }
  const assets = atlasPageAssets(input.textures, input.bound);
  // An asset that only appears as an attachment source still needs a page, or
  // its regions would be unreachable.
  for (const asset of perAsset.keys())
    if (!assets.includes(asset)) assets.push(asset);
  assets.sort();
  return assets.map((asset) => {
    const decoded = input.decoded(asset);
    const size = typeof decoded === "string" ? null : decoded;
    const regions = (perAsset.get(asset) ?? []).sort(
      (a, b) =>
        (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0) ||
        (a.attachment < b.attachment ? -1 : a.attachment > b.attachment ? 1 : 0),
    );
    const rectangles = new Set(
      regions.map((region) =>
        region.source
          ? `${region.source.x},${region.source.y},${region.source.width},${region.source.height}`
          : "unknown",
      ),
    );
    return {
      asset,
      path: input.textures[asset] ?? null,
      size,
      problem: typeof decoded === "string" ? decoded : null,
      regions,
      rectangles: rectangles.size,
    };
  });
}

/** Regions whose id, name, slot, skin, kind or size matches every query word. */
export function filterRegions(
  regions: readonly AtlasPageRegion[],
  query: string,
): AtlasPageRegion[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...regions];
  return regions.filter((region) =>
    words.every((word) => region.search.includes(word)),
  );
}

/** Stable identity of one region row: its skin, slot and attachment id. */
export function atlasRegionKey(region: AtlasPageRegion) {
  return `${region.skin}/${region.slot}/${region.attachment}`;
}

/**
 * Every region under one page pixel, smallest first and then by stable row
 * key. A rectangle shared by several attachments keeps a fixed order, so a
 * caller can walk the aliases of one packed cell instead of only the first.
 */
export function regionsAtPixel(
  regions: readonly AtlasPageRegion[],
  x: number,
  y: number,
): AtlasPageRegion[] {
  const area = (region: AtlasPageRegion) =>
    region.source ? region.source.width * region.source.height : Infinity;
  return regions
    .filter((region) => {
      if (!region.source) return false;
      const { source } = region;
      return (
        x >= source.x &&
        y >= source.y &&
        x < source.x + source.width &&
        y < source.y + source.height
      );
    })
    .sort(
      (a, b) =>
        area(a) - area(b) ||
        (atlasRegionKey(a) < atlasRegionKey(b)
          ? -1
          : atlasRegionKey(a) > atlasRegionKey(b)
            ? 1
            : 0),
    );
}

/** Region under one page pixel, choosing the smallest match for shared cells. */
export function regionAtPixel(
  regions: readonly AtlasPageRegion[],
  x: number,
  y: number,
): AtlasPageRegion | null {
  return regionsAtPixel(regions, x, y)[0] ?? null;
}

/** Strongest reason one row is linked to the focused region. */
export type AtlasLinkReason = "rectangle" | "attachment" | "slot" | "bone";

/**
 * One packed rectangle, or `""` for a whole-page region. Coordinates are only
 * a link between regions the document actually stores, never a whole page.
 */
export function regionRectangleKey(region: AtlasPageRegion) {
  if (!region.source || !region.explicit) return "";
  return `${region.source.x},${region.source.y},${region.source.width},${region.source.height}`;
}

/**
 * Every row on the same page that matches the focused region, with the first
 * reason that holds: shared rectangle, then attachment id, then slot id, then
 * bone. The focused row itself is not a match.
 */
export function linkReasons(
  regions: readonly AtlasPageRegion[],
  focus: AtlasPageRegion,
): Map<string, AtlasLinkReason> {
  const result = new Map<string, AtlasLinkReason>();
  const rectangle = regionRectangleKey(focus);
  const self = atlasRegionKey(focus);
  for (const region of regions) {
    const key = atlasRegionKey(region);
    if (key === self) continue;
    let reason: AtlasLinkReason | null = null;
    if (rectangle && regionRectangleKey(region) === rectangle) reason = "rectangle";
    else if (region.attachment === focus.attachment) reason = "attachment";
    else if (region.slot === focus.slot) reason = "slot";
    else if (focus.bone !== null && region.bone === focus.bone) reason = "bone";
    if (reason) result.set(key, reason);
  }
  return result;
}

/** Regions whose slot is bound to one bone, in page order. */
export function regionsForBone(
  regions: readonly AtlasPageRegion[],
  bone: string | null | undefined,
): AtlasPageRegion[] {
  if (!bone) return [];
  return regions.filter((region) => region.bone === bone);
}

/**
 * Regions the chosen skin does not draw: another skin owns them, so they are
 * present in the atlas and unused by the current one.
 */
export function unusedRegions(
  regions: readonly AtlasPageRegion[],
  skin: string | null | undefined,
): AtlasPageRegion[] {
  if (!skin) return [];
  return regions.filter((region) => region.skin !== skin);
}

/** Whether the chosen skin draws this region. */
export function regionIsUnused(
  region: AtlasPageRegion,
  skin: string | null | undefined,
) {
  return !!skin && region.skin !== skin;
}

/** One selection shared with the stage: a bone plus the attachments it names. */
export type AtlasHighlight = {
  readonly bone: string | null;
  readonly attachments: readonly string[];
};
