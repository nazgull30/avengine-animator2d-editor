// Turn a decoded PSD into an animator document plus its per-layer textures.
//
// One visible raster layer becomes one slot with one image attachment on a
// single root node. Layer bounds become the attachment pivot offset and size,
// PSD stacking becomes ascending `draw_order`, layer opacity is already folded
// into the pixels, and the four representable blend modes become slot blend
// modes. Everything the document cannot express is named in the summary the
// caller reports, so a partial import is never silent.

import { ImageAssets } from "../imageAssets";
import { MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS } from "../imageHeader";
import { readPsd, type PsdGap, type PsdLayer } from "./read";

/** More art than this is not a layer import; it is a whole project. */
const MAX_LAYERS = 512;
const MAX_PIXELS = 67108864;

export type PsdProject = {
  /** Serialized animator document, schema v2. */
  text: string;
  filename: string;
  images: ImageAssets;
  /** Human sentence naming what was imported and what was left behind. */
  summary: string;
};

function assetId(index: number) {
  return `psd.layer.${index}`;
}

function texturePath(index: number) {
  return `textures/psd-layer-${index}.png`;
}

function identity() {
  return {
    translation: { x: 0, y: 0 },
    rotation_rad: 0,
    scale: { x: 1, y: 1 },
  };
}

const GAP_LABELS: Record<PsdGap["code"], [string, string]> = {
  hidden: ["hidden layer", "hidden layers"],
  group: ["grouped layer", "grouped layers"],
  clipping: ["clipping layer", "clipping layers"],
  mask: ["layer mask", "layer masks"],
  adjustment: ["adjustment layer", "adjustment layers"],
  effects: ["layer effect", "layer effects"],
  blend: ["unsupported blend mode", "unsupported blend modes"],
  compression: ["unsupported compression", "unsupported compression"],
  empty: ["empty layer", "empty layers"],
};

/** One readable sentence for the PSD features the document cannot carry. */
export function gapSummary(gaps: readonly PsdGap[]) {
  if (!gaps.length) return "";
  const parts = gaps.map((gap) => {
    const [one, many] = GAP_LABELS[gap.code];
    const detail = gap.detail?.length ? ` (${gap.detail.join(", ")})` : "";
    return `${gap.count} ${gap.count === 1 ? one : many}${detail}`;
  });
  return ` Not carried over: ${parts.join("; ")}.`;
}

/** Document JSON for the imported layers, canvas-centered like the PSD. */
export function psdDocument(
  image: { width: number; height: number; layers: readonly PsdLayer[] },
  name: string,
) {
  const textures: Record<string, string> = {};
  const entries = image.layers.map((layer, index) => {
    const asset = assetId(index);
    textures[asset] = texturePath(index);
    return {
      slot: `slot.${index}`,
      attachment: `psd.${index}`,
      asset,
      name: layer.name,
      blend: layer.blend,
      // PSD bounds are top-left based and the rig is Y-up, so a layer center is
      // mirrored around the canvas center.
      offset: {
        x: layer.left + layer.width / 2 - image.width / 2,
        y: image.height / 2 - (layer.top + layer.height / 2),
      },
      size: { x: layer.width, y: layer.height },
    };
  });
  return {
    schema_version: 2,
    name,
    units: { pixels_per_unit: 1 },
    skeleton: {
      nodes: [
        {
          id: "root",
          name: "Root",
          parent: null,
          rest: identity(),
          local: identity(),
          length: null,
        },
      ],
    },
    slots: entries.map((entry, index) => ({
      id: entry.slot,
      name: entry.name,
      bone: "root",
      layer: "art",
      default_attachment: entry.attachment,
      draw_order: index,
      ...(entry.blend === "normal" ? {} : { blend_mode: entry.blend }),
    })),
    skins: [
      {
        id: "default",
        name: "PSD",
        slots: entries.map((entry) => ({
          slot: entry.slot,
          attachments: [
            {
              id: entry.attachment,
              name: entry.name,
              pivot: { offset: entry.offset, rotation_rad: 0 },
              kind: {
                kind: "image",
                asset: entry.asset,
                region: null,
                size: entry.size,
              },
            },
          ],
        })),
      },
    ],
    default_skin: "default",
    layers: [
      { id: "art", name: "Art", visible: true, locked: false, mask: null },
    ],
    clips: [],
    textures,
  };
}

async function png(width: number, height: number, rgba: Uint8Array) {
  if (
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  )
    throw Error("An imported layer is larger than the editor supports.");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("This browser cannot encode imported layers.");
  context.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error("Cannot encode an imported layer."))),
      "image/png",
    ),
  );
}

/**
 * Decode one PSD file into a document and a populated image registry.
 *
 * Throws with a readable message when the file itself cannot be represented;
 * features that are merely unsupported are listed in `summary` instead.
 */
export async function readPsdProject(file: File): Promise<PsdProject> {
  const image = readPsd(new Uint8Array(await file.arrayBuffer()));
  if (image.layers.length > MAX_LAYERS)
    throw Error(`This PSD has more than ${MAX_LAYERS} importable layers.`);
  const name = file.name.replace(/\.psd$/i, "") || "PSD import";
  const document = psdDocument(image, name);
  let pixels = 0;
  const encoded: { asset: string; blob: Blob }[] = [];
  for (const [index, layer] of image.layers.entries()) {
    pixels += layer.width * layer.height;
    if (pixels > MAX_PIXELS)
      throw Error("Imported layers exceed the supported pixel count.");
    if (layer.rgba.length !== layer.width * layer.height * 4)
      throw Error("An imported layer has an invalid size.");
    encoded.push({
      asset: assetId(index),
      blob: await png(layer.width, layer.height, layer.rgba),
    });
  }
  const images = new ImageAssets();
  try {
    for (const { asset, blob } of encoded) {
      const bind = new File([blob], `${asset}.png`, { type: "image/png" });
      if (!(await images.load(asset, bind)))
        throw Error("An imported layer was replaced while loading.");
    }
  } catch (error) {
    images.dispose();
    throw error;
  }
  const count = image.layers.length;
  return {
    text: JSON.stringify(document),
    filename: file.name,
    images,
    summary:
      `Imported ${count} raster layer${count === 1 ? "" : "s"} from ${file.name}` +
      `.${gapSummary(image.gaps)}`,
  };
}
