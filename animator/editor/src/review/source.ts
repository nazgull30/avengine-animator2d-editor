// Current-character snapshot collection for the Review Player export.
//
// The editor is the only adapter that reads the live AnimatorSession: it takes
// the RON text of the current revision (including unsaved edits), the schema
// version, the authored clips and the bound texture bytes exactly as they were
// loaded. Nothing here mutates the session, its history, the selection, the
// playhead, locks or the dirty state; the caller's image registry is only read.

import { reviewError } from "../../../review/core/errors.mjs";
import { sha256HexAsync } from "../../../review/core/sha256.mjs";
import { documentImageIds } from "../examples/characterPacks";
import { imageHeaderDimensions } from "../imageHeader";
import type { ImageAssets } from "../imageAssets";
import { imageKindOf } from "../projectImages";
import type { AnimatorSession } from "../session";

/** One clip fact consumed by the shared review builder. */
export type EditorReviewClipFact = {
  readonly id: string;
  readonly label: string;
  readonly durationMs: number;
  readonly holdMs: number;
  readonly looping: boolean;
  readonly still: boolean;
};

/** One texture fact with its exact stored bytes. */
export type EditorReviewTextureFact = {
  readonly asset: string;
  readonly mime: "image/png" | "image/webp";
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
};

/** Source metadata for the editor's current document revision. */
export type EditorReviewSourceFact = {
  readonly kind: "editor-current";
  readonly path: null;
  readonly revision: number;
  readonly documentFormat: "ron";
  readonly documentVersion: number;
  readonly documentSha256: string;
};

/** One project fact in the shape `resolveReviewProjects` expects. */
export type EditorReviewProjectFact = {
  readonly id: string;
  readonly name: string;
  readonly source: EditorReviewSourceFact;
  readonly document: { readonly format: "ron"; readonly text: string };
  readonly textures: readonly EditorReviewTextureFact[];
  readonly clips: readonly EditorReviewClipFact[];
};

/** Facts aligned with the single `current` input of a browser export. */
export type EditorReviewFacts = {
  readonly projects: readonly [EditorReviewProjectFact];
};

/** Dialog-scoped reuse of immutable File bytes keyed by File identity. */
export type ReviewTextureCache = WeakMap<File, Uint8Array>;

/** One completed snapshot step emitted while collecting editor facts. */
export type CollectReviewProgress = {
  readonly step: "document" | "texture-read" | "texture-validated";
  readonly projectId: string;
  readonly asset?: string;
};

/** Snapshot metadata handed to the export planner before texture reads begin. */
export type CollectReviewSnapshot = {
  readonly revision: number;
  readonly document: Record<string, unknown>;
  readonly textureAssets: readonly string[];
};

export type CollectReviewOptions = {
  /** Project id the facts belong to; defaults to the first input id `p0`. */
  readonly projectId?: string;
  /** Display name from the opened project; the document name wins when set. */
  readonly name?: string;
  /** Held videos/captures observe cancellation between asset reads. */
  readonly signal?: AbortSignal;
  /** Bounds one texture file read so a stalled File cannot freeze the dialog. */
  readonly readTimeoutMs?: number;
  /** Reuses validated bytes only for the same immutable File identity. */
  readonly textureCache?: ReviewTextureCache;
  /** Called after the revisioned snapshot is captured and before textures are read. */
  readonly onSnapshot?: (snapshot: CollectReviewSnapshot) => void;
  /** Called as each actual collect unit completes; never on start. */
  readonly progress?: (update: CollectReviewProgress) => void;
};

const ANIMATION_TRACK_ARRAYS = [
  "transform_tracks",
  "attachment_tracks",
  "draw_order_tracks",
  "influence_tracks",
  "mesh_deform_tracks",
  "color_tracks",
  "path_tracks",
  "events",
] as const;

function clipHasTracks(clip: unknown): boolean {
  if (!clip || typeof clip !== "object") return false;
  const record = clip as Record<string, unknown>;
  return (
    ANIMATION_TRACK_ARRAYS.some((key) => {
      const value = record[key];
      return Array.isArray(value) && value.length > 0;
    }) ||
    (record.time_map !== undefined && record.time_map !== null)
  );
}

const DEFAULT_TEXTURE_READ_TIMEOUT_MS = 30_000;

function textureReadTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TEXTURE_READ_TIMEOUT_MS;
  if (!Number.isFinite(value) || value <= 0) {
    throw reviewError("invalid_argument", "Review texture read timeout must be a positive finite number", {
      readTimeoutMs: value,
    });
  }
  return value;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException("Review export aborted", "AbortError");
  }
}

function readTextureBytes(
  file: Blob,
  asset: string,
  projectId: string,
  options: { readonly signal?: AbortSignal; readonly timeoutMs: number },
): Promise<Uint8Array> {
  const { signal, timeoutMs } = options;
  throwIfAborted(signal);
  return new Promise<Uint8Array>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: unknown, bytes?: Uint8Array) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error !== undefined) reject(error);
      else resolve(bytes!);
    };
    const onAbort = () => finish(new DOMException("Review export aborted", "AbortError"));
    timer = setTimeout(() => {
      finish(
        reviewError("render_failed", `Texture "${asset}" could not be read within ${timeoutMs} ms`, {
          projectId,
          asset,
          timeoutMs,
        }),
      );
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    file.arrayBuffer().then(
      (buffer) => finish(undefined, new Uint8Array(buffer)),
      (error) => finish(error),
    );
  });
}

function textureIds(textures: Readonly<Record<string, string>>, document: Parameters<typeof documentImageIds>[0]) {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };
  for (const id of Object.keys(textures)) add(id);
  for (const id of documentImageIds(document)) add(id);
  return ordered;
}

/** Ordered texture assets the current document declares or references. */
export function editorReviewTextureAssets(document: Record<string, unknown>): string[] {
  const declared = (document.textures ?? {}) as Record<string, string>;
  return textureIds(declared, document as unknown as Parameters<typeof documentImageIds>[0]);
}

/** Clip facts in the same shape the shared builder resolves. */
export function editorReviewClipFacts(document: Record<string, unknown>): EditorReviewClipFact[] {
  const clips = Array.isArray(document.clips) ? (document.clips as Record<string, any>[]) : [];
  return clips.map((clip) => ({
    id: clip.id,
    label: clip.name?.trim() ? clip.name : clip.id,
    durationMs: Math.max(0, Math.round(clip.duration_s * 1_000_000) / 1000),
    holdMs: 0,
    looping: Boolean(clip.looping),
    still: !clipHasTracks(clip),
  }));
}

/**
 * Read the current editor document and its bound images without changing any
 * editor state. Rejects `missing_texture` naming the asset when a declared or
 * referenced texture has no bound PNG/WebP bytes.
 */
export async function collectEditorReviewFacts(
  session: AnimatorSession,
  images: ImageAssets,
  options: CollectReviewOptions = {},
): Promise<EditorReviewFacts> {
  throwIfAborted(options.signal);
  if (session.disposed || !session.loaded) {
    throw reviewError("stale_revision", "The editor has no loaded document to export", {
      expected: 0,
      actual: session.disposed ? 0 : -1,
    });
  }
  const snapshot = session.snapshot();
  const exported = session.exportRon();
  const revision = session.revision;
  if (exported.revision !== snapshot.revision || revision !== snapshot.revision) {
    throw reviewError("stale_revision", "The document changed while reading the review snapshot", {
      expected: exported.revision,
      actual: revision,
    });
  }
  throwIfAborted(options.signal);

  const projectId = options.projectId ?? "p0";
  const timeoutMs = textureReadTimeout(options.readTimeoutMs);
  const document = snapshot.document;
  const bytes = new TextEncoder().encode(exported.document);
  const declared = document.textures ?? {};
  const textureAssets = textureIds(declared, document);
  const textures: EditorReviewTextureFact[] = [];
  options.onSnapshot?.({
    revision: snapshot.revision,
    document: document as unknown as Record<string, unknown>,
    textureAssets,
  });
  options.progress?.({ step: "document", projectId });

  for (const asset of textureAssets) {
    throwIfAborted(options.signal);
    const file = images.file(asset);
    if (!file) {
      throw reviewError("missing_texture", `Texture "${asset}" is not bound in the editor`, {
        projectId,
        asset,
      });
    }
    const cached = options.textureCache?.get(file);
    let data: Uint8Array;
    if (cached !== undefined) {
      throwIfAborted(options.signal);
      data = cached;
    } else {
      data = await readTextureBytes(file, asset, projectId, {
        signal: options.signal,
        timeoutMs,
      });
      throwIfAborted(options.signal);
      options.progress?.({ step: "texture-read", projectId, asset });
    }
    throwIfAborted(options.signal);
    const kind = imageKindOf(data);
    if (!kind) {
      throw reviewError("missing_texture", `Texture "${asset}" is not a PNG or WebP image`, {
        projectId,
        asset,
      });
    }
    const mime = kind === "png" ? "image/png" : "image/webp";
    let width = 0;
    let height = 0;
    try {
      const dimensions = imageHeaderDimensions(data, mime);
      width = dimensions.width;
      height = dimensions.height;
    } catch {
      throw reviewError("missing_texture", `Texture "${asset}" has an invalid image header`, {
        projectId,
        asset,
      });
    }
    if (cached === undefined) options.textureCache?.set(file, data);
    textures.push({ asset, mime, bytes: data, width, height });
    options.progress?.({ step: "texture-validated", projectId, asset });
  }

  const clips = editorReviewClipFacts(document as unknown as Record<string, unknown>);

  const name = document.name?.trim() || options.name?.trim() || "Current character";

  return {
    projects: [
      {
        id: projectId,
        name,
        source: {
          kind: "editor-current",
          path: null,
          revision: snapshot.revision,
          documentFormat: "ron",
          documentVersion: document.schema_version,
          documentSha256: await sha256HexAsync(bytes),
        },
        document: { format: "ron", text: exported.document },
        textures,
        clips,
      },
    ],
  };
}
