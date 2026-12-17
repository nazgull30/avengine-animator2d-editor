/// <reference types="vite/client" />
// The one place the studio's build mentions the example pack tree.
//
// Both globs are optional by construction: Vite expands a glob over the files
// that exist at build time, so a checkout with no `examples/` directory yields an
// empty table and the studio builds and runs with no example rig instead of
// failing on a missing import. Nothing is fetched at module load: every value is
// a lazy loader, so opening the studio still reads no rig document or image.
//
// A pack is one directory under `examples/` that holds an optional rig document
// (`animator.ron`) and, when the rig is drawn from art rather than procedural
// shapes, a `parts/` directory of images the document's own `textures` map names
// with pack-relative paths. Paths inside a pack are data, not code: the table
// maps a pack directory to the files it holds, and `characterPacks.ts` remains
// the only code that decides which of those files a document may bind.

import { rigTableFrom, type BundledRigTable } from "./characterPacks";

// The glob patterns are literals on purpose: the bundler must be able to expand
// them statically, and a pattern built at run time would silently match nothing.
const rigDocuments = import.meta.glob<string>(
  "../../../../examples/*/animator.ron",
  { query: "?raw", import: "default" },
);

const rigParts = import.meta.glob<string>(
  "../../../../examples/*/parts/**/*.{webp,png}",
  { query: "?url", import: "default" },
);

// A licensed pack ships its terms as `license.txt` beside `animator.ron`. The
// text is bundled verbatim and only read on demand, so the picker can name the
// licence and the caller can forward the exact file without a network request.
const rigLicenses = import.meta.glob<string>(
  "../../../../examples/*/license.txt",
  { query: "?raw", import: "default" },
);

/** Optional example packs: empty when the studio carries no `examples/` tree. */
export const BUNDLED_RIG_TABLE: BundledRigTable = rigTableFrom(
  rigDocuments,
  rigParts,
  rigLicenses,
);

/** Sorted example pack directory names the build found, possibly none. */
export const BUNDLED_RIG_IDS: readonly string[] = Object.freeze(
  Object.keys(BUNDLED_RIG_TABLE),
);
