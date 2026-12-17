import { imageHeaderDimensions, imageHeaderPixels } from "../imageHeader";
import { ImageAssets } from "../imageAssets";
import { openProjectZip } from "../portable/io";
import { readImages } from "../projectUi/transfer";
import { createAnimatorSession } from "../session";

export const packageLimit = 64 * 1024 * 1024;
export const imageLimit = 16 * 1024 * 1024;
export const textureLimit = 512;

// Check dimensions before giving untrusted compressed bytes to the bitmap decoder.
export function imageFile(bytes: Uint8Array<ArrayBuffer>, mime: string) {
  const { width, height } = imageHeaderDimensions(bytes, mime);
  return {
    file: new File([bytes], mime === "image/png" ? "asset.png" : "asset.webp", { type: mime }),
    width,
    height,
  };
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
      totalPixels += imageHeaderPixels(header);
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
      total += imageHeaderPixels(
        new Uint8Array(await blob.slice(0, 30).arrayBuffer()),
        blob.type || undefined,
      );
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
