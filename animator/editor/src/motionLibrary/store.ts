// Browser-local personal Motion Library.
//
// One entry keeps a selected clip ID together with the source document
// snapshot it was authored in, so a later retarget resolves the same rig and
// node IDs instead of a detached copy. The snapshot is opaque RON text: this
// module never parses, rewrites or compresses it, and it stores no images or
// attachment pixels.
//
// Metadata lives in its own IndexedDB object store, so listing entries never
// reads a snapshot body. The database is namespaced per caller and each record
// carries a record version, so a future schema can migrate entries instead of
// guessing at their shape.

export const MOTION_CATEGORIES = [
  "idle",
  "walk",
  "run",
  "attack",
  "hit",
  "death",
  "jump",
  "other",
] as const;

export type MotionCategory = (typeof MOTION_CATEGORIES)[number];

export const MOTION_CATEGORY_LABELS: Record<MotionCategory, string> = {
  idle: "Idle",
  walk: "Walk",
  run: "Run",
  attack: "Attack",
  hit: "Hit",
  death: "Death",
  jump: "Jump",
  other: "Other",
};

/** IndexedDB database version owned by this module. */
export const MOTION_STORE_SCHEMA_VERSION = 1;

/** Shape version stamped on every stored record. */
export const MOTION_RECORD_VERSION = 1;

/** Database name prefix; the caller namespace is appended verbatim. */
export const MOTION_DB_PREFIX = "avengine.animator.motion-library";

/** Default namespace for the editor's personal library. */
export const MOTION_DEFAULT_NAMESPACE = "default";

/** Largest source snapshot this store accepts, in UTF-8 bytes. */
export const MOTION_MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

const MAX_LABEL_LENGTH = 120;
const MAX_CLIP_ID_LENGTH = 256;
const MAX_ENTRY_ID_LENGTH = 128;
const MAX_FILE_NAME_LENGTH = 512;
const MAX_NAMESPACE_LENGTH = 120;

const META_STORE = "entries";
const PAYLOAD_STORE = "payloads";
const LABEL_INDEX = "by_label_key";
const UPDATED_INDEX = "by_updated";
const CATEGORY_INDEX = "by_category";

export type MotionStoreErrorKind =
  | "unavailable"
  | "invalid_input"
  | "duplicate_label"
  | "duplicate_id"
  | "conflict"
  | "not_found"
  | "corrupt_record"
  | "quota_exceeded"
  | "unsupported_version"
  | "blocked"
  | "aborted"
  | "unknown";

export type MotionStoreErrorDetail = {
  field?: string;
  existing_id?: string;
  existing_label?: string;
  bytes?: number;
  limit?: number;
  cause?: string;
};

/**
 * Typed failure of a library operation. Callers branch on `kind`; the raw
 * IndexedDB error is never surfaced untyped, and `detail.cause` carries its
 * message for evidence and logs.
 */
export class MotionStoreError extends Error {
  readonly kind: MotionStoreErrorKind;
  readonly detail: MotionStoreErrorDetail;

  constructor(
    kind: MotionStoreErrorKind,
    message: string,
    detail: MotionStoreErrorDetail = {},
  ) {
    super(message);
    this.name = "MotionStoreError";
    this.kind = kind;
    this.detail = detail;
  }
}

/**
 * Caller-supplied clip facts derived from the parsed document. This store does
 * not parse RON, so these stay optional and are only listed as metadata.
 */
export type MotionSourceSummary = {
  clip_name: string | null;
  clip_duration_s: number | null;
  node_count: number | null;
  clip_count: number | null;
};

/** One listed entry; never contains the snapshot body. */
export type MotionRecordMeta = {
  id: string;
  record_version: number;
  label: string;
  category: MotionCategory;
  /** Selected clip in the stored document; keeps the rig reference explicit. */
  clip_id: string;
  source_file_name: string | null;
  source_bytes: number;
  summary: MotionSourceSummary;
  created_at: number;
  updated_at: number;
};

export type MotionSourceDocument = {
  format: "ron";
  file_name: string | null;
  /** Verbatim document text, including every node and clip it references. */
  ron: string;
};

/** One entry with its snapshot; returned only by `get`. */
export type MotionRecord = MotionRecordMeta & {
  document: MotionSourceDocument;
};

export type MotionSaveInput = {
  label: string;
  /** Validated at runtime; a bad value is `invalid_input`, not a silent "other". */
  category: MotionCategory | string;
  clip_id: string;
  ron: string;
  file_name?: string | null;
  summary?: Partial<MotionSourceSummary> | null;
  /** Stable caller-chosen ID; omitted means a generated one. */
  id?: string | null;
};

export type MotionSaveOptions = {
  /** Replace the entry that already owns this label instead of failing. */
  overwrite?: boolean;
  /** Reject the write when the stored entry changed since it was listed. */
  expected_updated_at?: number | null;
};

export type MotionSaveResult = {
  entry: MotionRecordMeta;
  created: boolean;
  replaced_id: string | null;
};

export type MotionSkippedEntry = {
  id: string;
  reason: string;
};

export type MotionListResult = {
  entries: MotionRecordMeta[];
  /** Unreadable records are reported, not silently dropped or thrown. */
  skipped: MotionSkippedEntry[];
};

export type MotionLibraryStore = {
  readonly namespace: string;
  readonly databaseName: string;
  list(): Promise<MotionListResult>;
  get(id: string): Promise<MotionRecord>;
  save(input: MotionSaveInput, options?: MotionSaveOptions): Promise<MotionSaveResult>;
  remove(id: string): Promise<boolean>;
  close(): void;
};

export type CreateMotionLibraryStoreOptions = {
  namespace?: string;
  /** `undefined` uses `globalThis.indexedDB`; `null` reports `unavailable`. */
  factory?: IDBFactory | null;
};

type StoredMeta = MotionRecordMeta & { label_key: string };
type StoredPayload = { id: string; document: MotionSourceDocument };

/** Database name for a namespace; one namespace cannot see another. */
export function motionDatabaseName(namespace: string = MOTION_DEFAULT_NAMESPACE): string {
  const trimmed = namespace.trim();
  if (!trimmed) {
    throw new MotionStoreError("invalid_input", "Motion library namespace is empty.", {
      field: "namespace",
    });
  }
  if (trimmed.length > MAX_NAMESPACE_LENGTH) {
    throw new MotionStoreError(
      "invalid_input",
      `Motion library namespace exceeds ${MAX_NAMESPACE_LENGTH} characters.`,
      { field: "namespace", limit: MAX_NAMESPACE_LENGTH },
    );
  }
  return `${MOTION_DB_PREFIX}.${trimmed}`;
}

export function isMotionCategory(value: unknown): value is MotionCategory {
  return (
    typeof value === "string" && (MOTION_CATEGORIES as readonly string[]).includes(value)
  );
}

function invalidInput(field: string, message: string): MotionStoreError {
  return new MotionStoreError("invalid_input", `Invalid ${field}: ${message}.`, { field });
}

function textBytes(text: string): number {
  if (typeof TextEncoder === "function") return new TextEncoder().encode(text).byteLength;
  return text.length;
}

function errorName(error: unknown): string {
  if (error && typeof error === "object") {
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "";
}

function mapStorageError(error: unknown, context: string): MotionStoreError {
  if (error instanceof MotionStoreError) return error;
  const name = errorName(error);
  const cause = errorMessage(error);
  if (name === "QuotaExceededError") {
    return new MotionStoreError(
      "quota_exceeded",
      "The browser storage quota is exhausted; free browser data and retry.",
      { cause },
    );
  }
  if (name === "AbortError") {
    return new MotionStoreError("aborted", `Motion library ${context} was aborted.`, { cause });
  }
  if (name === "VersionError" || name === "DataError") {
    return new MotionStoreError(
      "unsupported_version",
      "The stored motion library uses a newer schema than this editor understands.",
      { cause },
    );
  }
  return new MotionStoreError("unknown", `Motion library ${context} failed.`, { cause });
}

function normalizeLabel(label: unknown): { label: string; labelKey: string } {
  if (typeof label !== "string") throw invalidInput("label", "expected text");
  const trimmed = label.trim();
  if (!trimmed) throw invalidInput("label", "expected a non-empty label");
  if (trimmed.length > MAX_LABEL_LENGTH) {
    throw new MotionStoreError(
      "invalid_input",
      `Invalid label: exceeds ${MAX_LABEL_LENGTH} characters.`,
      { field: "label", limit: MAX_LABEL_LENGTH },
    );
  }
  return { label: trimmed, labelKey: trimmed.toLowerCase() };
}

function normalizeEntryId(value: unknown): string {
  if (typeof value !== "string") throw invalidInput("id", "expected text");
  const trimmed = value.trim();
  if (!trimmed) throw invalidInput("id", "expected a non-empty ID");
  if (trimmed.length > MAX_ENTRY_ID_LENGTH) {
    throw new MotionStoreError("invalid_input", "Invalid id: too long.", {
      field: "id",
      limit: MAX_ENTRY_ID_LENGTH,
    });
  }
  return trimmed;
}

function normalizeClipId(value: unknown): string {
  if (typeof value !== "string") throw invalidInput("clip_id", "expected text");
  const trimmed = value.trim();
  if (!trimmed) throw invalidInput("clip_id", "expected a selected clip ID");
  if (trimmed.length > MAX_CLIP_ID_LENGTH) {
    throw new MotionStoreError("invalid_input", "Invalid clip_id: too long.", {
      field: "clip_id",
      limit: MAX_CLIP_ID_LENGTH,
    });
  }
  return trimmed;
}

function normalizeFileName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidInput("file_name", "expected text");
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_FILE_NAME_LENGTH) {
    throw new MotionStoreError("invalid_input", "Invalid file_name: too long.", {
      field: "file_name",
      limit: MAX_FILE_NAME_LENGTH,
    });
  }
  return trimmed;
}

function normalizeOptionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidInput(field, "expected text");
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new MotionStoreError("invalid_input", `Invalid ${field}: too long.`, {
      field,
      limit: maxLength,
    });
  }
  return trimmed;
}

function normalizeOptionalNumber(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw invalidInput(field, "expected a finite non-negative number");
  }
  return value;
}

function normalizeSummary(value: unknown): MotionSourceSummary {
  if (value !== undefined && value !== null && typeof value !== "object") {
    throw invalidInput("summary", "expected an object");
  }
  const source = (value ?? {}) as Partial<MotionSourceSummary>;
  return {
    clip_name: normalizeOptionalText(source.clip_name, "summary.clip_name", MAX_CLIP_ID_LENGTH),
    clip_duration_s: normalizeOptionalNumber(source.clip_duration_s, "summary.clip_duration_s"),
    node_count: normalizeOptionalNumber(source.node_count, "summary.node_count"),
    clip_count: normalizeOptionalNumber(source.clip_count, "summary.clip_count"),
  };
}

function generateEntryId(): string {
  const cryptoApi: Crypto | undefined =
    typeof crypto === "undefined" ? undefined : (crypto as Crypto);
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `motion-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function summaryProblem(value: unknown): string | null {
  if (!value || typeof value !== "object") return "missing summary";
  const summary = value as Partial<MotionSourceSummary>;
  const textFields: Array<keyof MotionSourceSummary> = ["clip_name"];
  for (const field of textFields) {
    const fieldValue = summary[field];
    if (fieldValue !== null && typeof fieldValue !== "string") return `invalid ${field}`;
  }
  const numberFields: Array<keyof MotionSourceSummary> = [
    "clip_duration_s",
    "node_count",
    "clip_count",
  ];
  for (const field of numberFields) {
    const fieldValue = summary[field];
    if (fieldValue !== null && (typeof fieldValue !== "number" || !Number.isFinite(fieldValue))) {
      return `invalid ${field}`;
    }
  }
  return null;
}

function metaProblem(value: unknown): string | null {
  if (!value || typeof value !== "object") return "record is not an object";
  const meta = value as Partial<StoredMeta>;
  if (typeof meta.id !== "string" || !meta.id.trim()) return "missing id";
  if (meta.record_version !== MOTION_RECORD_VERSION) {
    return `unsupported record_version ${String(meta.record_version)}`;
  }
  if (typeof meta.label !== "string" || !meta.label.trim()) return "missing label";
  if (typeof meta.label_key !== "string" || !meta.label_key) return "missing label_key";
  if (!isMotionCategory(meta.category)) return "unknown category";
  if (typeof meta.clip_id !== "string" || !meta.clip_id) return "missing clip_id";
  if (typeof meta.source_bytes !== "number" || !Number.isFinite(meta.source_bytes)) {
    return "invalid source_bytes";
  }
  if (typeof meta.created_at !== "number" || !Number.isFinite(meta.created_at)) {
    return "invalid created_at";
  }
  if (typeof meta.updated_at !== "number" || !Number.isFinite(meta.updated_at)) {
    return "invalid updated_at";
  }
  if (meta.source_file_name !== null && typeof meta.source_file_name !== "string") {
    return "invalid source_file_name";
  }
  return summaryProblem(meta.summary);
}

function payloadProblem(value: unknown, id: string): string | null {
  if (!value || typeof value !== "object") return "snapshot is missing";
  const payload = value as Partial<StoredPayload>;
  if (payload.id !== id) return "snapshot belongs to another entry";
  const document = payload.document as Partial<MotionSourceDocument> | undefined;
  if (!document || typeof document !== "object") return "snapshot document is missing";
  if (document.format !== "ron") return "snapshot format is not ron";
  if (typeof document.ron !== "string" || !document.ron.trim()) return "snapshot text is empty";
  if (document.file_name !== null && typeof document.file_name !== "string") {
    return "invalid snapshot file_name";
  }
  return null;
}

function toPublicMeta(stored: StoredMeta): MotionRecordMeta {
  return {
    id: stored.id,
    record_version: stored.record_version,
    label: stored.label,
    category: stored.category,
    clip_id: stored.clip_id,
    source_file_name: stored.source_file_name,
    source_bytes: stored.source_bytes,
    summary: {
      clip_name: stored.summary.clip_name,
      clip_duration_s: stored.summary.clip_duration_s,
      node_count: stored.summary.node_count,
      clip_count: stored.summary.clip_count,
    },
    created_at: stored.created_at,
    updated_at: stored.updated_at,
  };
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new MotionStoreError("aborted", "Motion library transaction was aborted."));
  });
}

function resolveFactory(factory: IDBFactory | null | undefined): IDBFactory {
  if (factory === undefined) {
    if (typeof indexedDB === "undefined" || !indexedDB) {
      throw new MotionStoreError(
        "unavailable",
        "This browser has no IndexedDB support, so the motion library cannot be stored.",
      );
    }
    return indexedDB;
  }
  if (factory === null) {
    throw new MotionStoreError(
      "unavailable",
      "This browser has no IndexedDB support, so the motion library cannot be stored.",
    );
  }
  return factory;
}

/**
 * Open the namespaced database once. A stored database with a newer version is
 * reported as `unsupported_version` rather than silently rewritten.
 */
function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(name, MOTION_STORE_SCHEMA_VERSION);
    } catch (error) {
      reject(mapStorageError(error, "open"));
      return;
    }
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(META_STORE)) {
        const meta = database.createObjectStore(META_STORE, { keyPath: "id" });
        meta.createIndex(LABEL_INDEX, "label_key", { unique: false });
        meta.createIndex(UPDATED_INDEX, "updated_at", { unique: false });
        meta.createIndex(CATEGORY_INDEX, "category", { unique: false });
      }
      if (!database.objectStoreNames.contains(PAYLOAD_STORE)) {
        database.createObjectStore(PAYLOAD_STORE, { keyPath: "id" });
      }
    };
    request.onblocked = () => {
      reject(
        new MotionStoreError(
          "blocked",
          "Another editor tab holds the motion library open; close it and retry.",
        ),
      );
    };
    request.onerror = () => {
      reject(mapStorageError(request.error, "open"));
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

/**
 * Create a library handle for one namespace. Entry IDs and labels are unique
 * inside that namespace only; `save` without `overwrite` never replaces an
 * existing entry.
 */
export function createMotionLibraryStore(
  options: CreateMotionLibraryStoreOptions = {},
): MotionLibraryStore {
  const factory = resolveFactory(options.factory);
  const namespace =
    options.namespace === undefined ? MOTION_DEFAULT_NAMESPACE : options.namespace.trim();
  const databaseName = motionDatabaseName(namespace);

  let database: IDBDatabase | null = null;
  let opening: Promise<IDBDatabase> | null = null;

  function db(): Promise<IDBDatabase> {
    if (database) return Promise.resolve(database);
    if (!opening) {
      opening = openDatabase(factory, databaseName).then(
        (opened) => {
          database = opened;
          opening = null;
          return opened;
        },
        (error: unknown) => {
          opening = null;
          throw error instanceof MotionStoreError
            ? error
            : mapStorageError(error, "open");
        },
      );
    }
    return opening;
  }

  async function list(): Promise<MotionListResult> {
    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE], "readonly");
      const stored = await requestResult<unknown[]>(
        transaction.objectStore(META_STORE).getAll() as IDBRequest<unknown[]>,
      );
      await transactionDone(transaction);
      const entries: MotionRecordMeta[] = [];
      const skipped: MotionSkippedEntry[] = [];
      for (const candidate of stored) {
        const problem = metaProblem(candidate);
        if (problem) {
          const id = (candidate as { id?: unknown } | null)?.id;
          skipped.push({ id: typeof id === "string" ? id : "", reason: problem });
          continue;
        }
        entries.push(toPublicMeta(candidate as StoredMeta));
      }
      entries.sort((left, right) => {
        if (right.updated_at !== left.updated_at) return right.updated_at - left.updated_at;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
      return { entries, skipped };
    } catch (error) {
      throw mapStorageError(error, "list");
    }
  }

  async function get(id: string): Promise<MotionRecord> {
    const entryId = normalizeEntryId(id);
    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE, PAYLOAD_STORE], "readonly");
      const metaRequest = transaction.objectStore(META_STORE).get(entryId) as IDBRequest<
        unknown
      >;
      const payloadRequest = transaction.objectStore(PAYLOAD_STORE).get(entryId) as IDBRequest<
        unknown
      >;
      const [storedMeta, storedPayload] = await Promise.all([
        requestResult(metaRequest),
        requestResult(payloadRequest),
      ]);
      await transactionDone(transaction);
      if (!storedMeta) {
        throw new MotionStoreError("not_found", `No motion library entry with ID ${entryId}.`, {
          existing_id: entryId,
        });
      }
      const metaIssue = metaProblem(storedMeta);
      if (metaIssue) {
        throw new MotionStoreError(
          "corrupt_record",
          `Motion library entry ${entryId} cannot be read: ${metaIssue}.`,
          { existing_id: entryId, cause: metaIssue },
        );
      }
      const payloadIssue = payloadProblem(storedPayload, entryId);
      if (payloadIssue) {
        throw new MotionStoreError(
          "corrupt_record",
          `Motion library entry ${entryId} cannot be read: ${payloadIssue}.`,
          { existing_id: entryId, cause: payloadIssue },
        );
      }
      const meta = storedMeta as StoredMeta;
      const payload = storedPayload as StoredPayload;
      return {
        ...toPublicMeta(meta),
        document: {
          format: "ron",
          file_name: payload.document.file_name,
          ron: payload.document.ron,
        },
      };
    } catch (error) {
      throw mapStorageError(error, "read");
    }
  }

  async function save(
    input: MotionSaveInput,
    saveOptions: MotionSaveOptions = {},
  ): Promise<MotionSaveResult> {
    if (!input || typeof input !== "object") {
      throw invalidInput("input", "expected a save request");
    }
    const { label, labelKey } = normalizeLabel(input.label);
    if (!isMotionCategory(input.category)) {
      throw new MotionStoreError(
        "invalid_input",
        `Invalid category: expected one of ${MOTION_CATEGORIES.join(", ")}.`,
        { field: "category" },
      );
    }
    const category = input.category;
    const clipId = normalizeClipId(input.clip_id);
    if (typeof input.ron !== "string") throw invalidInput("ron", "expected document text");
    const ron = input.ron;
    if (!ron.trim()) throw invalidInput("ron", "expected a non-empty document snapshot");
    const sourceBytes = textBytes(ron);
    if (sourceBytes > MOTION_MAX_SNAPSHOT_BYTES) {
      throw new MotionStoreError(
        "invalid_input",
        `Invalid ron: snapshot exceeds ${MOTION_MAX_SNAPSHOT_BYTES} bytes.`,
        { field: "ron", bytes: sourceBytes, limit: MOTION_MAX_SNAPSHOT_BYTES },
      );
    }
    const fileName = normalizeFileName(input.file_name);
    const summary = normalizeSummary(input.summary);
    const requestedId =
      input.id === undefined || input.id === null ? null : normalizeEntryId(input.id);
    const overwrite = saveOptions.overwrite === true;
    const expectedUpdatedAt =
      saveOptions.expected_updated_at === undefined || saveOptions.expected_updated_at === null
        ? null
        : normalizeOptionalNumber(saveOptions.expected_updated_at, "expected_updated_at");

    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE, PAYLOAD_STORE], "readwrite");
      const metaStore = transaction.objectStore(META_STORE);
      const labelRequest = metaStore.index(LABEL_INDEX).get(labelKey) as IDBRequest<unknown>;
      const idRequest = requestedId
        ? (metaStore.get(requestedId) as IDBRequest<unknown>)
        : null;
      const [labelMatch, idMatch] = await Promise.all([
        requestResult(labelRequest),
        idRequest ? requestResult(idRequest) : Promise.resolve(null),
      ]);

      const byLabel = labelMatch && typeof labelMatch === "object" ? (labelMatch as StoredMeta) : null;
      const byId = idMatch && typeof idMatch === "object" ? (idMatch as StoredMeta) : null;

      if (byLabel && byId && byLabel.id !== byId.id) {
        throw new MotionStoreError(
          "conflict",
          `Label "${label}" and ID ${String(requestedId)} belong to different entries.`,
          { field: "label", existing_id: byLabel.id, existing_label: byLabel.label },
        );
      }
      if (byLabel && !overwrite) {
        throw new MotionStoreError(
          "duplicate_label",
          `The motion library already has an entry labelled "${byLabel.label}".`,
          { field: "label", existing_id: byLabel.id, existing_label: byLabel.label },
        );
      }
      if (byId && !overwrite) {
        throw new MotionStoreError(
          "duplicate_id",
          `The motion library already uses ID ${byId.id}.`,
          { field: "id", existing_id: byId.id },
        );
      }

      const replaced = overwrite ? (byLabel ?? byId) : null;
      if (replaced && expectedUpdatedAt !== null && replaced.updated_at !== expectedUpdatedAt) {
        throw new MotionStoreError(
          "conflict",
          `Motion library entry ${replaced.id} changed since it was listed.`,
          {
            existing_id: replaced.id,
            existing_label: replaced.label,
            cause: `stored updated_at ${replaced.updated_at} != expected ${expectedUpdatedAt}`,
          },
        );
      }

      const now = Date.now();
      const id = replaced?.id ?? requestedId ?? generateEntryId();
      const createdAt = replaced?.created_at ?? now;
      const updatedAt = replaced ? Math.max(now, replaced.updated_at + 1) : now;
      const storedMeta: StoredMeta = {
        id,
        record_version: MOTION_RECORD_VERSION,
        label,
        label_key: labelKey,
        category,
        clip_id: clipId,
        source_file_name: fileName,
        source_bytes: sourceBytes,
        summary,
        created_at: createdAt,
        updated_at: updatedAt,
      };
      const storedPayload: StoredPayload = {
        id,
        document: { format: "ron", file_name: fileName, ron },
      };

      await Promise.all([
        requestResult(metaStore.put(storedMeta)),
        requestResult(transaction.objectStore(PAYLOAD_STORE).put(storedPayload)),
      ]);
      await transactionDone(transaction);

      return {
        entry: toPublicMeta(storedMeta),
        created: !replaced,
        replaced_id: replaced ? replaced.id : null,
      };
    } catch (error) {
      throw mapStorageError(error, "save");
    }
  }

  async function remove(id: string): Promise<boolean> {
    const entryId = normalizeEntryId(id);
    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE, PAYLOAD_STORE], "readwrite");
      const metaStore = transaction.objectStore(META_STORE);
      const existing = await requestResult(metaStore.get(entryId) as IDBRequest<unknown>);
      await Promise.all([
        requestResult(metaStore.delete(entryId)),
        requestResult(transaction.objectStore(PAYLOAD_STORE).delete(entryId)),
      ]);
      await transactionDone(transaction);
      return Boolean(existing);
    } catch (error) {
      throw mapStorageError(error, "remove");
    }
  }

  function close(): void {
    const handle = database;
    database = null;
    opening = null;
    if (handle) handle.close();
  }

  return { namespace, databaseName, list, get, save, remove, close };
}
