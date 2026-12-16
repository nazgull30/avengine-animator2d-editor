import { BUNDLED_RIG_TABLE } from "../examples/bundledRigGlobs";
import type { BundledRigTable } from "../examples/characterPacks";
import { createAnimatorSession } from "../session";
import { MOTION_CATEGORIES, type MotionCategory } from "./store";

export type MotionSource = {
  key: string;
  label: string;
  category: MotionCategory;
  clipId?: string;
  // Only trusted bundled loaders return URLs. A project supplies original bytes.
  texture?: (id: string, path: string) => Promise<string | Blob | undefined>;
  read: () => Promise<string>;
};

export function categoryOf(id: string): MotionCategory {
  const words = id.toLowerCase().split(/[^a-z]+/);
  return (
    MOTION_CATEGORIES.find((category) => words.includes(category)) ?? "other"
  );
}

const title = (s: string) =>
  s.replace(/[-_]/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase());

// Discover clips from the same examples the editor can open. Index once on
// first use; never retain the indexing session or decode art to list a clip.
export async function collectBundled(rigs: BundledRigTable) {
  const entries: MotionSource[] = [];
  const skipped: string[] = [];
  if (!Object.keys(rigs).length) return { entries, skipped };

  const scratch = await createAnimatorSession();
  try {
    for (const [id, rig] of Object.entries(rigs)) {
      try {
        scratch.loadRon(await rig.document());
        for (const clip of scratch.snapshot().document.clips) {
          entries.push({
            key: `rig:${id}:${clip.id}`,
            read: rig.document,
            texture: async (_asset, path) =>
              Object.hasOwn(rig.parts, path) ? rig.parts[path]() : undefined,
            clipId: clip.id,
            category: categoryOf(clip.id),
            label: `${clip.name || title(clip.id)} · ${title(id)}`,
          });
        }
      } catch {
        skipped.push(id);
      }
    }
  } finally {
    scratch.dispose();
  }
  return { entries, skipped };
}

let catalog: ReturnType<typeof collectBundled> | undefined;
export function bundledMotions() {
  return (catalog ??= collectBundled(BUNDLED_RIG_TABLE));
}
