import { ImageAssets } from "../imageAssets";
import { BUNDLED_RIG_TABLE } from "./bundledRigGlobs";
import {
  bindPackCharacter,
  createBundledPack,
  packPartPaths,
  type CharacterPack,
  type PackBinding,
  type PackDocument,
} from "./characterPacks";

export {
  CharacterPackError,
  bindPackCharacter,
  createBundledPack,
  createSourcePack,
  documentImageIds,
  packCharacterOfDocument,
  packFiles,
  packPartPaths,
} from "./characterPacks";
export type {
  CharacterPack,
  PackBinding,
  PackDocument,
  PackFileSource,
  PackId,
} from "./characterPacks";

// The example packs this build carries.
//
// A pack is a directory under `examples/` holding an optional rig document; the
// list below is exactly the pack table the bundler found, so adding a pack to the
// repository adds a character with no code change and removing it removes the
// character without a build error. There is no fixed character name, no
// allowlist of asset ids and no per-character special case: a rig's own
// `textures` map is the only authority for which art it binds.
//
// Art is optional. A rig drawn from procedural shapes declares no textures, so it
// opens with an empty image registry and still renders; a rig with art binds
// exactly the parts its document declares. When the build carries no `examples/`
// tree at all the pack is empty and every lookup below is a no-op, not a failure.

/** Example rigs as one pack; empty when the build carries no `examples/` tree. */
export const BUNDLED_PACK: CharacterPack = createBundledPack(BUNDLED_RIG_TABLE, {
  id: "examples",
  label: "Example rigs",
});

/** Sorted character ids the build carries example documents for; possibly none. */
export const BUNDLED_PACK_CHARACTERS: readonly string[] = BUNDLED_PACK.characters;

/**
 * Sorted character ids whose pack ships a `license.txt` beside its document,
 * possibly none. The picker marks these entries and the shell never drops the
 * file, so the art is only ever offered together with its terms.
 */
export const BUNDLED_PACK_LICENSED: readonly string[] = BUNDLED_PACK.licensed;

/** True when this build carries a `license.txt` for `id`. */
export function hasBundledLicense(id: unknown): boolean {
  return typeof id === "string" && BUNDLED_PACK_LICENSED.includes(id);
}

/**
 * Exact `license.txt` text of one example pack, or undefined when it ships none
 * or this build does not carry that pack. The text is returned byte for byte
 * after UTF-8 decoding: it is third-party terms, never edited or reflowed.
 */
export async function loadBundledLicenseText(id: unknown): Promise<string | undefined> {
  if (typeof id !== "string" || !hasBundledLicense(id)) return undefined;
  try {
    return await BUNDLED_PACK.licenseText(id);
  } catch (error) {
    throw new Error(`examples/${id}: cannot read license.txt`, { cause: error });
  }
}

/** True when this build carries the example pack directory for `id`. */
export function hasBundledCharacter(id: unknown): boolean {
  return typeof id === "string" && BUNDLED_PACK_CHARACTERS.includes(id);
}

/** Raw document text of an example rig, or undefined when it is absent. */
export async function loadBundledCharacterText(
  id: unknown,
): Promise<string | undefined> {
  // Absence is decided by the build-time table, so `undefined` means "this build
  // has no such pack", never "the read failed". A pack the table lists but whose
  // document cannot be read is a real failure and is reported with its id instead
  // of masquerading as an optional pack that is not installed.
  if (typeof id !== "string" || !hasBundledCharacter(id)) return undefined;
  try {
    return await BUNDLED_PACK.documentText(id);
  } catch (error) {
    throw new Error(`examples/${id}: cannot read animator.ron`, {
      cause: error,
    });
  }
}

/**
 * Document text of one example project. Returns undefined instead of throwing
 * when the pack is not part of this build, so the shell can hide the entry.
 */
export function loadExampleProjectText(id: unknown): Promise<string | undefined> {
  return loadBundledCharacterText(id);
}

/** Declared part paths of one example character, in first-use order. */
export function bundledPackPartPaths(
  document: PackDocument,
  id: unknown,
): string[] {
  return typeof id === "string" && hasBundledCharacter(id)
    ? packPartPaths(document)
    : [];
}

export type BundledPackBindingOptions = {
  /** Require every id the document asks for to be declared and present. */
  strict?: boolean;
  signal?: AbortSignal;
  /** Called with the processed and declared image counts. */
  onProgress?: (completed: number, total: number) => void;
};

/**
 * Bind an example rig's declared art into a caller-owned registry, following the
 * rig's own `textures` map. The document must name exactly one character and it
 * must be the pack the art came from, so no two skins can swap parts. A rig with
 * no `textures` map asks for no art, so this resolves with nothing bound.
 */
export function populateBundledPackAssets(
  images: ImageAssets,
  document: PackDocument,
  character: string,
  options: BundledPackBindingOptions = {},
): Promise<PackBinding> {
  return bindPackCharacter(images, BUNDLED_PACK, {
    character,
    document,
    strict: options.strict ?? false,
    signal: options.signal,
    onProgress: options.onProgress,
  });
}

/**
 * A fresh registry for one example rig. A failure disposes it, so no half-loaded
 * textures outlive the call. Empty when the rig declares no art (procedural
 * shapes) or when this build carries no such pack: the document still opens and
 * reports its ids as unbound.
 */
export async function createBundledPackAssets(
  document: PackDocument,
  character: string,
  options: BundledPackBindingOptions = {},
): Promise<ImageAssets> {
  const images = new ImageAssets();
  try {
    await populateBundledPackAssets(images, document, character, options);
    return images;
  } catch (error) {
    images.dispose();
    throw error;
  }
}
