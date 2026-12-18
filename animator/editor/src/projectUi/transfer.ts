import { ImageAssets } from "../imageAssets";
import {
  fileImageKind,
  loadProjectImages,
  planProjectImages,
} from "../projectImages";
import { createAnimatorSession, type AnimatorSession } from "../session";
import {
  LICENSE_PATH,
  planProjectWrite,
  type DirectoryHandleLike,
  type ProjectSource,
  type TextureMap,
} from "../portable/io";

export type Folder = DirectoryHandleLike;
export type OpenPortable = () => Promise<{
  source: ProjectSource;
  folder?: Folder;
}>;

export function directoryPicker() {
  return (
    window as Window & {
      showDirectoryPicker?: (options: {
        mode: "read" | "readwrite";
      }) => Promise<Folder>;
    }
  ).showDirectoryPicker?.bind(window);
}

export async function readImages(source: ProjectSource, textures: TextureMap) {
  const images = new ImageAssets();
  try {
    const result = await loadProjectImages(
      images,
      source.bindTextures(textures),
      source,
    );
    const issue = result.issues.find((item) => item.blocking);
    if (issue) throw new Error(`${issue.asset}: ${issue.detail}`);
    return images;
  } catch (error) {
    images.dispose();
    throw error;
  }
}

// All declared images were decoded into immutable Files before publishing the
// project. Never re-read a folder (which may have changed) to supply save bytes.
// `license` carries the terms the project was opened with, so a rig offered by a
// licensed example keeps them beside its document on a folder save and a ZIP.
export async function prepareWrite(
  session: AnimatorSession,
  images: ImageAssets,
  license?: Uint8Array,
) {
  const { document } = session.snapshot();
  const declared = { ...document.textures };
  for (const [id, path] of Object.entries(declared)) {
    const file = images.file(id);
    const kind = file && (await fileImageKind(file));
    // A replacement may change format. Allocate a fresh path instead of
    // writing WebP bytes to a PNG path (or deleting the old file).
    if (kind && !path.endsWith(`.${kind}`)) delete declared[id];
  }
  const plan = await planProjectImages(images, { textures: declared });
  plan.assertComplete();
  const scratch = await createAnimatorSession();
  try {
    const { textures } = plan;
    scratch.loadJson(JSON.stringify({ ...document, textures }));
    const serialized = scratch.snapshot().document.textures ?? {};
    if (Object.entries(textures).some(([id, path]) => serialized[id] !== path))
      throw new Error("This editor build cannot serialize project textures.");
    return await planProjectWrite(null, {
      documentText: scratch.exportRon().document,
      textures,
      readTexture: plan.readTexture,
      license,
    });
  } finally {
    scratch.dispose();
  }
}

/**
 * Exact `license.txt` bytes a portable project holds, or undefined when it has
 * none. The file is third-party text: it is read once here so a save or export
 * writes the same bytes without ever re-reading a folder that may have moved.
 */
export async function projectLicense(
  source: ProjectSource,
): Promise<Uint8Array | undefined> {
  if (!source.files.some(({ path }) => path === LICENSE_PATH)) return undefined;
  return new Uint8Array(await source.readFile(LICENSE_PATH));
}

export function downloadBlob(name: string, blob: Blob) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}
