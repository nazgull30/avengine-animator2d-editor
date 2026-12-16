import { ImageAssets } from "../imageAssets";
import { openProjectZip } from "../portable/io";
import { readImages } from "../projectUi/transfer";
import { createAnimatorSession } from "../session";

export const packageLimit = 64 * 1024 * 1024;
export const imageLimit = 16 * 1024 * 1024;
export const textureLimit = 512;

// Check dimensions before giving untrusted compressed bytes to the bitmap decoder.
function pixels(bytes: Uint8Array, mime: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (i: number) => String.fromCharCode(...bytes.subarray(i, i + 4));
  let width = 0, height = 0;
  if (mime === "image/png" && tag(0) === "\x89PNG" && tag(4) === "\r\n\x1a\n" &&
      view.getUint32(8) === 13 && tag(12) === "IHDR") {
    width = view.getUint32(16);
    height = view.getUint32(20);
  } else if (mime === "image/webp" && tag(0) === "RIFF" && tag(8) === "WEBP") {
    const kind = tag(12);
    if (kind === "VP8X") {
      width = 1 + (view.getUint32(24, true) & 0xffffff);
      height = 1 + (view.getUint32(26, true) >>> 8);
    } else if (kind === "VP8L" && bytes[20] === 0x2f) {
      const packed = view.getUint32(21, true);
      width = 1 + (packed & 0x3fff);
      height = 1 + ((packed >>> 14) & 0x3fff);
    } else if (kind === "VP8 ") {
      width = view.getUint16(26, true) & 0x3fff;
      height = view.getUint16(28, true) & 0x3fff;
    }
  }
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16777216)
    throw Error("Invalid image format or dimensions");
  return width * height;
}

export function imageFile(bytes: Uint8Array<ArrayBuffer>, mime: string) {
  pixels(bytes, mime);
  return new File([bytes], mime === "image/png" ? "asset.png" : "asset.webp", { type: mime });
}

// ImageAssets.load publishes on decode, before its promise resolves. Never run
// that operation on the live registry when the document can change mid-decode.
export async function withBinding(current: ImageAssets, id: string, file: File, check: () => void) {
  const next = new ImageAssets();
  let totalBytes = 0, totalPixels = 0;
  try {
    for (const key of new Set([...current.ids(), id])) {
      check();
      const input = key === id ? file : current.file(key);
      if (!input) throw Error("Texture changed");
      totalBytes += input.size;
      if (input.size > imageLimit || totalBytes > packageLimit) throw Error("Texture byte limit exceeded");
      const header = new Uint8Array(await input.slice(0, 30).arrayBuffer());
      // Local files may lack a MIME label; ImageAssets already verified their signatures.
      totalPixels += pixels(header, header[0] === 0x89 ? "image/png" : "image/webp");
      if (totalPixels > 67108864) throw Error("Texture pixel limit exceeded");
      check();
      if (!(await next.load(key, input))) throw Error("Texture changed");
    }
    return next;
  } catch (error) {
    next.dispose();
    throw error;
  }
}

export async function stageProject(bytes: Uint8Array<ArrayBuffer>, check: () => void) {
  const source = await openProjectZip(new Blob([bytes]), { limits: {
    maxArchiveBytes: packageLimit, maxTotalBytes: packageLimit,
    maxTextureBytes: imageLimit, maxEntries: 1024,
  } });
  const session = await createAnimatorSession();
  try {
    check();
    session.load(await source.readDocumentText(), "ron");
    const { document } = session.snapshot();
    const initialClip = document.clips[0]?.id;
    session.sample({ clip: initialClip ?? null, skin: document.default_skin, pose: null, time_s: 0 });
    const textures = document.textures ?? {};
    const bound = source.bindTextures(textures);
    if (bound.paths.size > textureLimit) throw Error("Too many textures");
    let total = 0;
    for (const id of bound.paths.keys()) {
      check();
      const blob = await bound.blob(id);
      total += pixels(new Uint8Array(await blob.slice(0, 30).arrayBuffer()), blob.type);
      if (total > 67108864) throw Error("Texture pixel limit exceeded");
    }
    check();
    const images = await readImages(source, textures);
    return { session, images, initialClip, filename: "animator.ron" };
  } catch (error) {
    session.dispose();
    throw error;
  } finally {
    source.clearCache();
  }
}
