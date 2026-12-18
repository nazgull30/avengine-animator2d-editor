// Optional character packs: the art a rig may bind, kept out of the build.
//
// A pack is a read-only set of files: one rig document (`animator.ron`) and the
// part images that document's own `textures` map names. Nothing here invents a
// mapping. The document's `textures` map is the only authority for
// asset id -> canonical forward-slash relative path, and every path is checked
// with the same grammar the schema and the portable IO layer use.
//
// Art is optional. Every lookup returns `undefined` when the pack does not hold
// the file, so a checkout without an `examples/` tree still resolves, builds and
// runs with no bound images, and a missing part is a reported gap rather than a
// thrown build failure. No URL is created at module load, and nothing here reads
// an absolute path or the network at run time.
//
// This module is deliberately free of Vite glob literals and of `ImageAssets`,
// so Node can import it directly: `bundledRigGlobs.ts` supplies the bundler
// table and the caller supplies the registry (`ImageSink`).

import { DEFAULT_LIMITS, fail, type PortableIoLimits } from "../portable/errors";
import {
  validateRelativePath,
  validateTextureMap,
} from "../portable/path";
import type { AssetId } from "../imageAssets";

/** Pack identity, e.g. `bundled` or a portable project's own label. */
export type PackId = string;

/**
 * One rig directory's optional files. `document` is the lazy `?raw` loader Vite
 * emits, `parts` maps a canonical document-relative path (`parts/body.webp`) to
 * that file's lazy `?url` loader. A table with no entry for a rig means the
 * pack tree is absent, not that the build failed.
 */
export type RigSources = {
  readonly document: () => Promise<string>;
  readonly parts: Readonly<Record<string, () => Promise<string>>>;
  /**
   * Optional `license.txt` beside the document, as exact UTF-8 text. A pack that
   * carries licensed art ships that file next to `animator.ron`, and it is read
   * unchanged so the caller can show or forward the upstream terms verbatim.
   */
  readonly license?: () => Promise<string>;
};

export type BundledRigTable = Readonly<Record<string, RigSources>>;

/**
 * The third-party licence a pack keeps beside its document. It is a fixed name
 * at the rig directory root, never a path a document may point at.
 */
const LICENSE_PATH = "license.txt";

/**
 * How many part files one binding reads at a time. A rig of a hundred parts
 * would otherwise serialize a round trip per part; a small bound keeps the
 * burst from starving the rest of the page on a slow connection.
 */
const PARALLEL_PART_READS = 8;

/** A rig or skin id: a plain directory-level identifier, never a path. */
const CHARACTER_ID = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function isCharacterId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    CHARACTER_ID.test(value) &&
    value !== "." &&
    value !== ".."
  );
}

/**
 * Reject anything that is not a plain character id. Ids select a filesystem
 * directory, so `..`, a slash, an empty value and a padded value are all
 * refused before a lookup.
 */
export function assertCharacterId(value: unknown, field = "character"): string {
  if (!isCharacterId(value))
    fail("asset_invalid", `${field} ${JSON.stringify(value)} is not a character id`, {
      path: typeof value === "string" ? value : undefined,
    });
  return value as string;
}

type Attachment = {
  readonly kind: { readonly kind: string; readonly asset?: AssetId };
};

/** The document region a pack reads. Structural, never a validator. */
export type PackDocument = {
  readonly skins?: readonly {
    readonly id?: unknown;
    readonly slots?: readonly {
      readonly attachments?: readonly Attachment[];
    }[];
  }[];
  /** Shared `textures` contract: asset id -> document-relative PNG/WebP path. */
  readonly textures?: unknown;
};

/** Image ids a document asks for, in first-use order. Not a validator. */
export function documentImageIds(document: PackDocument): AssetId[] {
  const ids = new Set<AssetId>();
  for (const skin of document.skins ?? [])
    for (const slot of skin.slots ?? [])
      for (const { kind } of slot.attachments ?? [])
        if ((kind.kind === "image" || kind.kind === "mesh" || kind.kind === "linked_mesh") && kind.asset) ids.add(kind.asset);
  return [...ids];
}

/**
 * The one character a document names through its own skin ids, or undefined
 * when it names none or several. An ambiguous document binds nothing, so one
 * character's art can never be attached to another character's project.
 */
export function packCharacterOfDocument(
  document: PackDocument | null | undefined,
): string | undefined {
  const found = new Set<string>();
  for (const skin of document?.skins ?? [])
    if (isCharacterId(skin?.id)) found.add(skin.id as string);
  const [only, ...others] = [...found].sort();
  return others.length ? undefined : only;
}

/**
 * A read-only pack. A single-document pack (a portable project, a ZIP) has one
 * `single` character and ignores the id for lookups; a multi-rig pack lists the
 * rigs it holds. Either way the document's `textures` map decides the paths.
 */
export type CharacterPack = {
  readonly id: PackId;
  readonly label: string;
  /** Character ids the pack offers, sorted. Empty when it cannot name one. */
  readonly characters: readonly string[];
  /** Character id when the pack holds exactly one document. */
  readonly single: string | undefined;
  /**
   * Character ids whose pack carries a `license.txt`, sorted. The file is third
   * party text: it is never parsed, rewritten or dropped, and it always sits
   * beside the `animator.ron` it licenses.
   */
  readonly licensed: readonly string[];
  /** Exact `license.txt` text of one character, or undefined when it has none. */
  licenseText(character: string): Promise<string | undefined>;
  /** Raw document text of one character, or undefined when absent. */
  documentText(character: string): Promise<string | undefined>;
  /** Original bytes of one part as a `File`, or undefined when absent. */
  partFile(character: string, path: string): Promise<File | undefined>;
};

/** Thrown when a pack cannot safely bind the document it was given. */
export class CharacterPackError extends Error {
  readonly code:
    | "character_unknown"
    | "character_ambiguous"
    | "pack_mismatch"
    | "texture_missing";

  constructor(
    code: CharacterPackError["code"],
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "CharacterPackError";
    this.code = code;
  }
}

/** Replaces the browser `fetch`; must return the approved bytes unchanged. */
export type PackReader = (url: string) => Promise<Blob>;

export type BundledPackOptions = {
  readonly id?: PackId;
  readonly label?: string;
  /** Reader override for tests; never a way to obtain unapproved bytes. */
  readonly read?: PackReader;
};

function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function typeOf(path: string): string {
  const name = fileNameOf(path);
  const dot = name.lastIndexOf(".");
  return `image/${dot <= 0 ? "webp" : name.slice(dot + 1).toLowerCase()}`;
}

async function fetchBlob(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw Error(`HTTP ${response.status} for pack asset`);
  return response.blob();
}

/** Validate one texture value against the shared path grammar. */
export function texturePath(value: unknown, what = "texture path"): string {
  return validateRelativePath(value, {
    limits: DEFAULT_LIMITS,
    texture: true,
    what,
  });
}

/**
 * Build a pack from a bundler table of optional rig directories. The character
 * list is the table's own keys, sorted, so adding a rig to the pack tree adds a
 * character without a code change and removing it removes the character without
 * a build error.
 */
export function createBundledPack(
  table: BundledRigTable,
  options: BundledPackOptions = {},
): CharacterPack {
  const ids = Object.freeze(Object.keys(table).filter(isCharacterId).sort());
  const read = options.read ?? fetchBlob;
  const rig = (character: unknown): RigSources | undefined =>
    isCharacterId(character) ? table[character] : undefined;
  return {
    id: options.id ?? "bundled",
    label: options.label ?? "Example rigs",
    characters: ids,
    single: ids.length === 1 ? ids[0] : undefined,
    licensed: Object.freeze(ids.filter((id) => table[id].license !== undefined)),
    async documentText(character) {
      const sources = rig(character);
      return sources ? await sources.document() : undefined;
    },
    async licenseText(character) {
      const sources = rig(character);
      return sources?.license ? await sources.license() : undefined;
    },
    async partFile(character, path) {
      const sources = rig(character);
      if (!sources) return undefined;
      const relative = texturePath(path, `parts of ${character}`);
      const loader = sources.parts[relative];
      if (!loader) return undefined;
      const blob = await read(await loader());
      return new File([blob], fileNameOf(relative), { type: blob.type || typeOf(relative) });
    },
  };
}

/**
 * A file source the portable IO layer already produces (`ProjectSource`):
 * canonical paths plus a byte reader. Bytes are returned unchanged, so a save
 * writes back exactly what the pack supplied.
 */
export type PackFileSource = {
  readonly files: readonly { readonly path: string; readonly size: number }[];
  readFile(path: string): Promise<Uint8Array>;
};

export type SourcePackOptions = {
  readonly character?: string;
  /** Document path inside the source; `animator.ron` by default. */
  readonly documentPath?: string;
};

/**
 * Build a pack from an opened portable project (directory, file list or ZIP).
 * Such a project holds one document, so its character id comes from that
 * document's own skin ids; pass `character` only when the caller already knows
 * it. Parts are read through the source, so the original bytes survive to ZIP.
 */
export function createSourcePack(
  source: PackFileSource,
  options: SourcePackOptions & { id?: PackId; label?: string } = {},
): CharacterPack {
  const documentPath = options.documentPath ?? "animator.ron";
  const single = options.character ? assertCharacterId(options.character) : undefined;
  // A project opened from a folder or a ZIP lists its own files, so the licence
  // is found by name beside the document instead of being guessed.
  const licensed = source.files.some(({ path }) => path === LICENSE_PATH);
  return {
    id: options.id ?? "project",
    label: options.label ?? "Project pack",
    characters: single ? Object.freeze([single]) : Object.freeze([]),
    single,
    licensed: Object.freeze(single && licensed ? [single] : []),
    async licenseText(character) {
      if (!licensed) return undefined;
      if (single !== undefined && isCharacterId(character) && character !== single)
        return undefined;
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(
          await source.readFile(LICENSE_PATH),
        );
      } catch {
        return undefined;
      }
    },
    async documentText(character) {
      if (single !== undefined && isCharacterId(character) && character !== single)
        return undefined;
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(
          await source.readFile(documentPath),
        );
      } catch {
        return undefined;
      }
    },
    async partFile(character, path) {
      if (single !== undefined && isCharacterId(character) && character !== single)
        return undefined;
      const relative = texturePath(path);
      try {
        const bytes = await source.readFile(relative);
        return new File([new Uint8Array(bytes)], fileNameOf(relative), {
          type: typeOf(relative),
        });
      } catch {
        return undefined;
      }
    },
  };
}

/** A registry the binding writes into; `ImageAssets` satisfies this. */
export type ImageSink = {
  load(id: AssetId, file: File): Promise<boolean>;
};

export type PackBindingRequest = {
  /** Character the caller believes this document belongs to. */
  readonly character?: string;
  /** Session-parsed document (`session.snapshot()`); never a parsed string. */
  readonly document: PackDocument;
  readonly limits?: PortableIoLimits;
  /** Require every id the document asks for to be declared and present. */
  readonly strict?: boolean;
  readonly signal?: AbortSignal;
  /**
   * Called with the settled and declared image counts. A rig settles each part
   * as its bytes arrive rather than in document order, so the caller counts
   * completions instead of assuming the next index landed.
   */
  readonly onProgress?: (completed: number, total: number) => void;
};

export type PackBinding = {
  /** Ids this call bound, in first-use order. */
  readonly bound: readonly AssetId[];
  /** Ids the document asks for that stayed unbound, in first-use order. */
  readonly unbound: readonly AssetId[];
};

/**
 * Bind one character's declared art into a caller-owned registry.
 *
 * The identity chain is: the pack offers the character, the document names that
 * same single character through its own skin ids, and the document's `textures`
 * map supplies each path. A pack, a document and a character that do not agree
 * bind nothing, so no skin can accidentally receive another skin's art.
 */
export async function bindPackCharacter(
  images: ImageSink,
  pack: CharacterPack,
  request: PackBindingRequest,
): Promise<PackBinding> {
  const { document, strict = false } = request;
  const limits = request.limits ?? DEFAULT_LIMITS;
  const declaredCharacter = packCharacterOfDocument(document);
  if (declaredCharacter === undefined)
    throw new CharacterPackError(
      "character_ambiguous",
      `pack ${pack.id}: the document names no single character id`,
    );
  if (request.character !== undefined && request.character !== declaredCharacter)
    throw new CharacterPackError(
      "pack_mismatch",
      `pack ${pack.id}: document names "${declaredCharacter}", not "${request.character}"`,
    );
  if (pack.single !== undefined && pack.single !== declaredCharacter)
    throw new CharacterPackError(
      "pack_mismatch",
      `pack ${pack.id}: holds "${pack.single}", not "${declaredCharacter}"`,
    );
  if (pack.characters.length && !pack.characters.includes(declaredCharacter))
    throw new CharacterPackError(
      "character_unknown",
      `pack ${pack.id} does not offer character "${declaredCharacter}"`,
    );

  const textures = validateTextureMap(document.textures ?? {}, limits);
  const bound: AssetId[] = [];
  const unbound: AssetId[] = [];
  const ids = documentImageIds(document);
  const total = ids.length;
  request.onProgress?.(0, total);
  // Bytes first, with bounded concurrency: a rig with tens of parts would
  // otherwise spend one round trip per part in document order, and on a real
  // host that waterfall, not decoding, dominates the open. Publishing stays in
  // document order below, so the bound/unbound lists and the one failure the
  // shell reports are exactly what a sequential bind produced.
  const declared = ids
    .map((id) => ({ id, path: textures[id] }))
    .filter((part): part is { id: AssetId; path: string } => part.path !== undefined);
  const fetched = new Map<AssetId, { file?: File; error?: unknown }>();
  const settled = new Set<AssetId>();
  // A part whose document declares no path needs no bytes, so it is settled
  // before the first read rather than counted later in document order.
  for (const id of ids) if (textures[id] === undefined) settled.add(id);
  let reported = 0;
  const report = () => {
    // A cancelled bind reports nothing more, even if a read is still landing.
    if (request.signal?.aborted) return;
    if (settled.size === reported) return;
    reported = settled.size;
    request.onProgress?.(reported, total);
  };
  let next = 0;
  const readParts = async () => {
    while (next < declared.length) {
      if (request.signal?.aborted) return;
      const { id, path } = declared[next++];
      let result: { file?: File; error?: unknown };
      try {
        result = { file: await pack.partFile(declaredCharacter, path) };
      } catch (error) {
        result = { error };
      }
      fetched.set(id, result);
      settled.add(id);
      report();
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(PARALLEL_PART_READS, declared.length) },
      readParts,
    ),
  );
  for (const id of ids) {
    if (request.signal?.aborted) throw request.signal.reason;
    const path = textures[id];
    if (path === undefined) {
      if (strict)
        throw new CharacterPackError(
          "texture_missing",
          `${declaredCharacter}: "${id}" has no textures entry in the document`,
        );
      unbound.push(id);
      continue;
    }
    // A pack's own reader can fail (a dev-server denial, a dropped request, an
    // undecodable ZIP entry). Name the id and the path so the single failure
    // line the shell shows still identifies the missing art instead of a bare
    // reader error. Nothing was published for this id, so the registry keeps
    // exactly the ids bound before it.
    const read = fetched.get(id);
    if (!read || read.error !== undefined)
      throw new CharacterPackError(
        "texture_missing",
        `${pack.id}/${declaredCharacter}: cannot read "${id}" from "${path}"`,
        { cause: read?.error },
      );
    const file = read.file;
    if (!file) {
      if (strict)
        throw new CharacterPackError(
          "texture_missing",
          `${pack.id}/${declaredCharacter}: "${path}" is not present`,
        );
      unbound.push(id);
      continue;
    }
    // A superseded request publishes nothing, so a fresh registry only ever
    // sees `true`; anything else means another writer owns the id.
    let published: boolean;
    try {
      published = await images.load(id, file);
    } catch (error) {
      throw new CharacterPackError(
        "texture_missing",
        `${pack.id}/${declaredCharacter}: "${path}" cannot be loaded`,
        { cause: error },
      );
    }
    if (!published) {
      unbound.push(id);
      continue;
    }
    bound.push(id);
  }
  report();
  return { bound, unbound };
}

/** The parts a packed character declares, in first-use order. */
export function packPartPaths(document: PackDocument): string[] {
  const textures = validateTextureMap(document.textures ?? {}, DEFAULT_LIMITS);
  return documentImageIds(document)
    .map((id) => textures[id])
    .filter((path): path is string => path !== undefined);
}

/**
 * Byte reader for a save: every declared part of one character, read from the
 * pack, with the original bytes and no re-encode step. `paths` is canonical and
 * document-relative, matching the `textures` values a writer emits.
 */
export async function packFiles(
  pack: CharacterPack,
  character: string,
  document: PackDocument,
): Promise<{ paths: readonly string[]; readFile(path: string): Promise<Uint8Array> }> {
  const paths = Object.freeze(packPartPaths(document));
  const declared = assertCharacterId(character);
  return {
    paths,
    async readFile(path) {
      const relative = texturePath(path);
      if (!paths.includes(relative))
        fail("texture_missing", `"${relative}" is not a declared part of ${declared}`, {
          path: relative,
        });
      const file = await pack.partFile(declared, relative);
      if (!file) fail("texture_missing", `"${relative}" is not present`, { path: relative });
      return new Uint8Array(await file.arrayBuffer());
    },
  };
}

/**
 * Fold the two flat bundler glob tables into one table keyed by rig directory
 * and then by canonical document-relative part path.
 *
 * A file whose rig directory is not a plain character id, or whose relative path
 * the shared grammar rejects, is dropped with no side effect: the committed art
 * pipeline owns naming, and a stray file must not make the studio unbuildable.
 * An empty input pair yields an empty table, which is the no-example-pack case.
 */
export function rigTableFrom(
  documents: Readonly<Record<string, () => Promise<string>>>,
  parts: Readonly<Record<string, () => Promise<string>>>,
  licenses: Readonly<Record<string, () => Promise<string>>> = {},
): BundledRigTable {
  type Entry = {
    document: () => Promise<string>;
    parts: Record<string, () => Promise<string>>;
    license?: () => Promise<string>;
  };
  const table: Record<string, Entry> = {};
  const segmentsOf = (path: string) => path.split("/");

  for (const [path, load] of Object.entries(documents)) {
    const segments = segmentsOf(path);
    try {
      const id = assertCharacterId(segments[segments.length - 2], "rig directory");
      const entry = (table[id] ??= { document: load, parts: {} });
      entry.document = load;
    } catch {
      // Not a rig directory this studio can name.
    }
  }

  for (const [path, load] of Object.entries(parts)) {
    const segments = segmentsOf(path);
    let id: string;
    let relative: string;
    try {
      // `.../rigs/<rig>/parts/<rest>` -> `<rig>` and `parts/<rest>`; a nested
      // directory under `parts` stays part of the relative path.
      const marker = segments.lastIndexOf("parts");
      if (marker < 2) continue;
      id = assertCharacterId(segments[marker - 1], "rig directory");
      relative = texturePath(segments.slice(marker).join("/"));
    } catch {
      continue;
    }
    const entry = table[id];
    if (entry) entry.parts[relative] = load;
  }

  // A licence only joins a rig directory this table already holds, so a stray
  // `license.txt` never invents a character and never attaches to a neighbour.
  for (const [path, load] of Object.entries(licenses)) {
    const segments = segmentsOf(path);
    if (segments[segments.length - 1] !== LICENSE_PATH) continue;
    const entry = table[segments[segments.length - 2]];
    if (entry) entry.license = load;
  }

  const frozen: Record<string, RigSources> = {};
  for (const id of Object.keys(table).sort()) {
    const entry = table[id];
    frozen[id] = Object.freeze({
      document: entry.document,
      parts: Object.freeze(entry.parts),
      ...(entry.license === undefined ? {} : { license: entry.license }),
    });
  }
  return Object.freeze(frozen);
}
