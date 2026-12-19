// Whole-texture locks for the atlas viewer and the browser image bindings.
//
// A texture asset is locked as a whole through the document's `locked_assets`
// list: the store compares the declared path and every attachment that samples
// the asset before and after each command, so a locked sheet refuses a region
// edit, a crop, an import that rewrites its cells, an asset rename and a whole
// document replacement without naming any of them. `set_locked_assets` is the
// explicit path and always works, so a lock never traps a document.
//
// This module is the client half: it reads the snapshot, builds the one lock
// command a caller may send, and answers whether a byte change is allowed. Two
// declarations of the same file are one texture, so a lock is resolved through
// the declared path: an asset id that spells the same file differently, or that
// shares it with a locked id, is covered by that lock and cannot have its bytes
// replaced or dropped while the lock stands.
//
// Everything here is pure. No DOM, no React, no WASM: the viewer supplies the
// snapshot, and this module answers with typed commands or refusal messages, so
// a refusal is decided before anything is decoded, written or stamped.

import type { AssetId } from "../imageAssets";

/** The texture side of a document snapshot: declared files and the lock list. */
export type TextureLockDocument = {
  readonly textures?: Readonly<Record<AssetId, string>>;
  readonly locked_assets?: readonly AssetId[];
};

/** The one command that replaces the asset lock list as a whole. */
export type SetLockedAssetsCommand = {
  readonly type: "set_locked_assets";
  readonly assets: AssetId[];
};

/** The two byte changes a locked texture refuses. */
export type TextureByteAction = "replace" | "remove";

/**
 * One normalised file path, so `./parts/body.png`, `parts//body.png` and
 * `parts\body.png` name the same texture.
 *
 * Paths stay case-sensitive and are never resolved against anything: only the
 * spelling differences a writer or a picker produces are united, so two ids
 * that declare the same file are found while two different files stay apart.
 */
export function normalizeTexturePath(path: string): string {
  const forward = path.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  const segments: string[] = [];
  for (const segment of forward.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === ".." && segments.length && segments[segments.length - 1] !== "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join("/");
}

/** The lock list a snapshot holds, in the order the document keeps it. */
export function readLockedAssets(document: TextureLockDocument | null | undefined): AssetId[] {
  const declared = document?.locked_assets;
  if (!Array.isArray(declared)) return [];
  const seen = new Set<AssetId>();
  const kept: AssetId[] = [];
  for (const asset of declared) {
    if (typeof asset !== "string" || !asset || seen.has(asset)) continue;
    seen.add(asset);
    kept.push(asset);
  }
  return kept;
}

/** Whether the document locks `asset` itself. */
export function isAssetLocked(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
): boolean {
  return readLockedAssets(document).includes(asset);
}

/** The declared file of one asset, or `null` when it declares none. */
export function texturePath(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
): string | null {
  const declared = document?.textures?.[asset];
  return typeof declared === "string" && declared.trim() ? declared : null;
}

/**
 * Every declared asset id that names the same file as `asset`, including
 * `asset` itself.
 *
 * An asset without a declared path has no aliases: without a file there is
 * nothing two bindings can share.
 */
export function assetsSharingPath(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
): AssetId[] {
  const path = texturePath(document, asset);
  if (!path) return [asset];
  const target = normalizeTexturePath(path);
  if (!target) return [asset];
  const shared = new Set<AssetId>([asset]);
  for (const [id, declared] of Object.entries(document?.textures ?? {})) {
    if (typeof declared !== "string" || !declared.trim()) continue;
    if (normalizeTexturePath(declared) === target) shared.add(id);
  }
  return [...shared].sort();
}

/**
 * The locked id that covers `asset`, directly or through a shared file.
 *
 * The asset's own lock wins, so a screen that shows a locked page names the
 * lock the user just placed; otherwise the first locked alias in lock-list
 * order is reported, which keeps the message stable.
 */
export function lockedAssetFor(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
): AssetId | null {
  const locked = readLockedAssets(document);
  if (!locked.length) return null;
  if (locked.includes(asset)) return asset;
  const aliases = new Set(assetsSharingPath(document, asset));
  return locked.find((entry) => aliases.has(entry)) ?? null;
}

/** Whether any declaration of this asset's file is locked. */
export function textureIsLocked(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
): boolean {
  return lockedAssetFor(document, asset) !== null;
}

/**
 * Lock one texture without touching any other lock.
 *
 * The supplied order is kept and an existing entry is not repeated, so locking
 * a texture that is already locked produces the list the document holds and a
 * write of it changes nothing.
 */
export function lockTextureCommand(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
): SetLockedAssetsCommand {
  const locked = readLockedAssets(document);
  return {
    type: "set_locked_assets",
    assets: locked.includes(asset) ? locked : [...locked, asset],
  };
}

/**
 * Unlock exactly the lock that covers `asset`.
 *
 * The covering id is removed and every unrelated lock stays, including a lock
 * on a sibling that declares another file. Unlocking an asset that is not
 * locked writes the list as it stands.
 */
export function unlockTextureCommand(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
): SetLockedAssetsCommand {
  const locked = readLockedAssets(document);
  const covering = lockedAssetFor(document, asset);
  return {
    type: "set_locked_assets",
    assets: covering ? locked.filter((entry) => entry !== covering) : locked,
  };
}

/**
 * One click of the whole-texture control: the state it moves to and the single
 * command that gets there.
 */
export function toggleTextureLock(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
): { locked: boolean; command: SetLockedAssetsCommand } {
  const covering = lockedAssetFor(document, asset);
  return covering
    ? { locked: false, command: unlockTextureCommand(document, asset) }
    : { locked: true, command: lockTextureCommand(document, asset) };
}

/**
 * Whether the document lets this asset's bytes be replaced or dropped, and the
 * sentence to show when it does not.
 *
 * The decision is made from the snapshot alone, before a file is read and
 * before the binding is touched, so a refusal changes neither bytes nor
 * history. A lock reached through a shared file names both ids, because the
 * caller asked about one id and the lock lives on another.
 */
export function textureByteRefusal(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
  action: TextureByteAction,
): string | null {
  const covering = lockedAssetFor(document, asset);
  if (!covering) return null;
  const verb = action === "replace" ? "replace" : "remove";
  if (covering === asset)
    return `texture ${asset} is locked; unlock it before you ${verb} its image`;
  return `texture ${covering} is locked and declares the same file as ${asset}; unlock it before you ${verb} this image`;
}

/**
 * Whether a locked texture still accepts a first binding.
 *
 * Opening a project binds the bytes its own document declares, which is not an
 * edit of a locked texture: a lock covers the file the project already points
 * at, so only changing an existing binding on a locked file is refused.
 */
export function byteChangeIsRefused(
  document: TextureLockDocument | null | undefined,
  asset: AssetId,
  action: TextureByteAction,
  bound: boolean,
): string | null {
  if (!bound) return null;
  return textureByteRefusal(document, asset, action);
}
