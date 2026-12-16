import { openProjectZip } from "../portable/io";
import { fileImageKind, textureSuffix } from "../projectImages";
import { createAnimatorSession } from "../session";
import { categoryOf, type MotionSource } from "./catalog";

export type ProjectLibrary = {
  key: string;
  label: string;
  motions: MotionSource[];
  close: () => void;
};

// Tab-local only. RetargetDialog unmounts after insert; the same library can
// supply another clip without reopening the archive or touching IndexedDB.
export const libraries = new Map<string, ProjectLibrary>();
let sequence = 0;

export async function readLibrary(file: File): Promise<ProjectLibrary> {
  const source = await openProjectZip(file);
  try {
    const ron = new TextDecoder("utf-8", { fatal: true }).decode(
      await source.readDocument(),
    );
    const scratch = await createAnimatorSession();
    try {
      scratch.loadRon(ron);
      const doc = scratch.snapshot().document;
      if (!doc.clips.length) throw Error("No clips in this library.");
      const textures = source.bindTextures(doc.textures ?? {});
      const key = `project:${++sequence}`;
      const names = new Set<string>();
      const duplicates = new Set<string>();
      for (const { name } of doc.clips) {
        if (names.has(name)) duplicates.add(name);
        names.add(name);
      }
      async function texture(id: string) {
        const path = textures.paths.get(id);
        if (!path) return;
        const blob = await textures.blob(id);
        const kind = await fileImageKind(blob);
        if (kind && path.endsWith(textureSuffix(kind))) return blob;
      }
      return {
        key,
        label: `${doc.name} · ${file.name}`,
        close: () => source.clearCache(),
        motions: doc.clips.map(({ id, name }) => ({
          key: `${key}:${id}`,
          label: duplicates.has(name) ? `${name} · ${id}` : name || id,
          category: categoryOf(id),
          clipId: id,
          read: async () => ron,
          texture,
        })),
      };
    } finally {
      scratch.dispose();
    }
  } finally {
    source.clearCache();
  }
}
