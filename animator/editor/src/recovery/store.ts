// Browser-local autosave recovery for the standalone Animator.
//
// A recovery draft is one versioned snapshot of the open document text (RON or
// JSON) together with the project label, so a crashed, closed or reloaded tab
// can offer it back. Snapshots are opaque text: this module never parses,
// rewrites or compresses RON, and it never stores images, Ghost references,
// video, arbitrary file contents, bridge secrets, tokens or MCP settings. A
// bundled character ID is the only art-related value kept, and it is a plain
// identifier so a reload can re-supply the art that is not stored here.
//
// Metadata lives in its own object store, so listing drafts never reads a
// snapshot body. Every record carries a record version and the database has a
// schema version, so a later editor can migrate drafts instead of guessing at
// their shape. A downloaded file is an explicit copy of the document: this
// module never treats it as a save, so a download cannot silently remove a
// draft. Only an explicit `remove`, `clear` or retention pruning does that.

/** IndexedDB database version owned by this module. */
export const RECOVERY_STORE_SCHEMA_VERSION = 1;

/** Shape version stamped on every stored record. */
export const RECOVERY_RECORD_VERSION = 1;

/** Database name prefix; the caller namespace is appended verbatim. */
export const RECOVERY_DB_PREFIX = "avengine.animator.recovery";

/** Default namespace for the editor's autosave recovery drafts. */
export const RECOVERY_DEFAULT_NAMESPACE = "default";

/** Largest document snapshot this store accepts, in UTF-8 bytes. */
export const RECOVERY_MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

/** Drafts kept by default; the oldest are pruned after each save. */
export const RECOVERY_DEFAULT_MAX_DRAFTS = 12;

/** Default age after which a draft is pruned on the next save, in ms. */
export const RECOVERY_DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Default quiet period before a scheduled save is written, in ms. */
export const RECOVERY_DEFAULT_DEBOUNCE_MS = 800;

const MAX_PROJECT_LABEL_LENGTH = 120;
const MAX_CHARACTER_ID_LENGTH = 120;
const MAX_DRAFT_ID_LENGTH = 128;
const MAX_NAMESPACE_LENGTH = 120;

const META_STORE = "drafts";
const PAYLOAD_STORE = "payloads";
const UPDATED_INDEX = "by_updated";
const PROJECT_INDEX = "by_project";

/** Document text formats a recovery snapshot may carry. */
export const RECOVERY_FORMATS = ["ron", "json"] as const;

export type RecoveryFormat = (typeof RECOVERY_FORMATS)[number];

/** Input fields a caller may pass; anything else is rejected. */
const DRAFT_INPUT_FIELDS = new Set([
  "project_label",
  "text",
  "format",
  "draft_id",
  "character_id",
]);

/**
 * Fields that were explicitly excluded from recovery storage. Naming them
 * makes the rejection legible instead of a generic invalid-input error.
 */
const FORBIDDEN_INPUT_FIELDS = new Set([
  "ghost",
  "ghost_reference",
  "blob",
  "blobs",
  "file",
  "files",
  "image",
  "images",
  "video",
  "secret",
  "secrets",
  "token",
  "tokens",
  "mcp",
  "mcp_settings",
  "credentials",
]);

export type RecoveryStoreErrorKind =
  | "unavailable"
  | "invalid_input"
  | "not_found"
  | "corrupt_record"
  | "quota_exceeded"
  | "unsupported_version"
  | "blocked"
  | "aborted"
  | "closed"
  | "disposed"
  | "unknown";

export type RecoveryStoreErrorDetail = {
  field?: string;
  bytes?: number;
  limit?: number;
  existing_id?: string;
  cause?: string;
};

/**
 * Typed failure of a recovery operation. Callers branch on `kind`; the raw
 * IndexedDB error is never surfaced untyped, and `detail.cause` carries its
 * message for logs and evidence.
 */
export class RecoveryStoreError extends Error {
  readonly kind: RecoveryStoreErrorKind;
  readonly detail: RecoveryStoreErrorDetail;

  constructor(
    kind: RecoveryStoreErrorKind,
    message: string,
    detail: RecoveryStoreErrorDetail = {},
  ) {
    super(message);
    this.name = "RecoveryStoreError";
    this.kind = kind;
    this.detail = detail;
  }
}

/** One listed draft; never contains the snapshot body. */
export type RecoveryDraftMeta = {
  id: string;
  record_version: number;
  project_label: string;
  format: RecoveryFormat;
  /** Bundled character whose art may be re-supplied on reload. */
  character_id: string | null;
  text_bytes: number;
  created_at: number;
  updated_at: number;
};

/** One draft with its snapshot text; returned only by `get`. */
export type RecoveryDraft = RecoveryDraftMeta & { text: string };

export type RecoverySaveInput = {
  project_label: string;
  text: string;
  /** Validated at runtime; only `ron` or `json` are accepted. */
  format: RecoveryFormat | string;
  /**
   * Unique per open project/tab. Omitted means "use `options.draft_id`", and
   * a store handle without one generates a fresh ID for this open tab.
   */
  draft_id?: string | null;
  character_id?: string | null;
};

export type RecoverySaveOptions = {
  max_drafts?: number;
  retention_ms?: number;
  /** Omit if the store handle already owns the tab ID. */
  draft_id?: string | null;
};

export type RecoverySkippedDraft = { id: string; reason: string };

export type RecoveryListResult = {
  drafts: RecoveryDraftMeta[];
  /** Unreadable records are reported, not silently dropped or thrown. */
  skipped: RecoverySkippedDraft[];
};

export type RecoveryPruneResult = { removed: string[] };

export type RecoveryStore = {
  readonly namespace: string;
  readonly databaseName: string;
  /** Draft ID used when a save has none; stable for this open tab. */
  readonly draftId: string;
  list(): Promise<RecoveryListResult>;
  get(id: string): Promise<RecoveryDraft>;
  save(input: RecoverySaveInput, options?: RecoverySaveOptions): Promise<RecoveryDraftMeta>;
  /** Explicit removal of one draft; `false` means it was already absent. */
  remove(id: string): Promise<boolean>;
  /** Explicit removal of every draft in this database; returns the count. */
  clear(): Promise<number>;
  /** Applies the retention limits now; safe to call at startup. */
  prune(options?: RecoverySaveOptions): Promise<RecoveryPruneResult>;
  close(): void;
};

export type CreateRecoveryStoreOptions = {
  namespace?: string;
  /** `undefined` uses `globalThis.indexedDB`; `null` reports `unavailable`. */
  factory?: IDBFactory | null;
  max_drafts?: number;
  retention_ms?: number;
  draft_id?: string | null;
};

/**
 * Minimal lifecycle surface used by the scheduler. A `window` satisfies it;
 * tests pass a plain recorder, and `null` disables automatic flushing.
 */
export type RecoveryLifecycleTarget = {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  document?: { visibilityState?: string } | null;
};

export type RecoverySchedulerOptions = {
  store: RecoveryStore;
  /** Unique per open project/tab; defaults to the store's draft ID. */
  draft_id?: string | null;
  debounce_ms?: number;
  max_drafts?: number;
  retention_ms?: number;
  /** `undefined` uses the page `window`; `null` disables page listeners. */
  lifecycle?: RecoveryLifecycleTarget | null;
  /** Every failed flush is reported here as well as returned by `flush`. */
  onError?: (error: RecoveryStoreError) => void;
};

export type RecoveryScheduler = {
  readonly draftId: string;
  /** Queues the newest draft; the previous pending one is replaced. */
  schedule(input: RecoverySaveInput): void;
  /** Writes the pending draft immediately; resolves `null` when idle. */
  flush(): Promise<RecoveryDraftMeta | null>;
  /** Explicit discard of this tab's own draft, after any in-flight write. */
  clear(): Promise<number>;
  /** Stops timers and listeners after writing the last pending draft. */
  dispose(): Promise<void>;
  pending(): boolean;
  lastError(): RecoveryStoreError | null;
  readonly disposed: boolean;
};

type StoredMeta = RecoveryDraftMeta & { project_key: string };
type StoredPayload = { id: string; text: string };

/** Database name for a namespace; one namespace cannot see another. */
export function recoveryDatabaseName(
  namespace: string = RECOVERY_DEFAULT_NAMESPACE,
): string {
  const trimmed = namespace.trim();
  if (!trimmed) {
    throw new RecoveryStoreError(
      "invalid_input",
      "Recovery namespace is empty.",
      { field: "namespace" },
    );
  }
  if (trimmed.length > MAX_NAMESPACE_LENGTH) {
    throw new RecoveryStoreError(
      "invalid_input",
      `Recovery namespace exceeds ${MAX_NAMESPACE_LENGTH} characters.`,
      { field: "namespace", limit: MAX_NAMESPACE_LENGTH },
    );
  }
  return `${RECOVERY_DB_PREFIX}.${trimmed}`;
}

export function isRecoveryFormat(value: unknown): value is RecoveryFormat {
  return typeof value === "string" && (RECOVERY_FORMATS as readonly string[]).includes(value);
}

function invalidInput(field: string, message: string): RecoveryStoreError {
  return new RecoveryStoreError("invalid_input", `Invalid ${field}: ${message}.`, { field });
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

function mapStorageError(error: unknown, context: string): RecoveryStoreError {
  if (error instanceof RecoveryStoreError) return error;
  const name = errorName(error);
  const cause = errorMessage(error);
  if (name === "QuotaExceededError") {
    return new RecoveryStoreError(
      "quota_exceeded",
      "Browser storage is full, so the recovery draft could not be written; free browser data and retry.",
      { cause },
    );
  }
  if (name === "InvalidStateError" && /clos|inactive/i.test(cause)) {
    return new RecoveryStoreError(
      "aborted",
      `Recovery ${context} was aborted because the connection closed.`,
      { cause },
    );
  }
  if (name === "AbortError") {
    return new RecoveryStoreError("aborted", `Recovery ${context} was aborted.`, { cause });
  }
  if (name === "VersionError" || name === "DataError") {
    return new RecoveryStoreError(
      "unsupported_version",
      "The stored recovery drafts use a newer schema than this editor understands.",
      { cause },
    );
  }
  return new RecoveryStoreError("unknown", `Recovery ${context} failed.`, { cause });
}

function normalizeNamespace(value: unknown): string {
  if (typeof value !== "string") throw invalidInput("namespace", "expected text");
  return value.trim();
}

function normalizeProjectLabel(value: unknown): { label: string; key: string } {
  if (typeof value !== "string") throw invalidInput("project_label", "expected text");
  const label = value.trim();
  if (!label) throw invalidInput("project_label", "expected a non-empty label");
  if (label.length > MAX_PROJECT_LABEL_LENGTH) {
    throw new RecoveryStoreError(
      "invalid_input",
      `Invalid project_label: exceeds ${MAX_PROJECT_LABEL_LENGTH} characters.`,
      { field: "project_label", limit: MAX_PROJECT_LABEL_LENGTH },
    );
  }
  return { label, key: label.toLowerCase() };
}

function normalizeDraftId(value: unknown): string {
  if (typeof value !== "string") throw invalidInput("draft_id", "expected text");
  const trimmed = value.trim();
  if (!trimmed) throw invalidInput("draft_id", "expected a non-empty ID");
  if (trimmed.length > MAX_DRAFT_ID_LENGTH) {
    throw new RecoveryStoreError("invalid_input", "Invalid draft_id: too long.", {
      field: "draft_id",
      limit: MAX_DRAFT_ID_LENGTH,
    });
  }
  return trimmed;
}

/**
 * Bundled character IDs are plain identifiers, never paths, data URLs or file
 * names, so a stored value cannot smuggle an arbitrary file into a reload.
 */
function normalizeCharacterId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidInput("character_id", "expected text");
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_CHARACTER_ID_LENGTH) {
    throw new RecoveryStoreError("invalid_input", "Invalid character_id: too long.", {
      field: "character_id",
      limit: MAX_CHARACTER_ID_LENGTH,
    });
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(trimmed)) {
    throw invalidInput(
      "character_id",
      "expected a bundled character ID (letters, digits, dot, colon, dash or underscore)",
    );
  }
  return trimmed;
}

function normalizeLimit(value: unknown, field: string, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    throw invalidInput(field, "expected a finite number of at least 1");
  }
  return Math.floor(value);
}

/** Delays may be zero, which schedules the write for the next task. */
function normalizeDelay(value: unknown, field: string, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw invalidInput(field, "expected a finite non-negative number");
  }
  return Math.floor(value);
}

/** Rejects unknown and explicitly excluded fields before anything is stored. */
function checkInputShape(input: unknown): void {
  if (!input || typeof input !== "object") {
    throw invalidInput("input", "expected a draft request");
  }
  for (const field of Object.keys(input)) {
    if (DRAFT_INPUT_FIELDS.has(field)) continue;
    if (FORBIDDEN_INPUT_FIELDS.has(field)) {
      throw new RecoveryStoreError(
        "invalid_input",
        `Invalid ${field}: recovery stores document text and a project label only; ` +
          "ghost references, files, images, video, secrets, tokens and MCP settings are never saved.",
        { field },
      );
    }
    throw invalidInput(field, "unexpected field");
  }
}

function normalizeText(value: unknown, format: RecoveryFormat): string {
  if (typeof value !== "string") throw invalidInput("text", "expected document text");
  if (!value.trim()) throw invalidInput("text", "expected a non-empty document snapshot");
  const bytes = textBytes(value);
  if (bytes > RECOVERY_MAX_SNAPSHOT_BYTES) {
    throw new RecoveryStoreError(
      "invalid_input",
      `Invalid text: snapshot exceeds ${RECOVERY_MAX_SNAPSHOT_BYTES} bytes.`,
      { field: "text", bytes, limit: RECOVERY_MAX_SNAPSHOT_BYTES },
    );
  }
  if (format === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw invalidInput("text", "expected valid JSON for format json");
    }
    if (!parsed || typeof parsed !== "object") {
      throw invalidInput("text", "expected a JSON document object, not a scalar or blob");
    }
  }
  return value;
}

export function newRecoveryDraftId(): string {
  const cryptoApi: Crypto | undefined =
    typeof crypto === "undefined" ? undefined : (crypto as Crypto);
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `recovery-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function metaProblem(value: unknown): string | null {
  if (!value || typeof value !== "object") return "record is not an object";
  const meta = value as Partial<StoredMeta>;
  if (typeof meta.id !== "string" || !meta.id.trim()) return "missing id";
  if (meta.record_version !== RECOVERY_RECORD_VERSION) {
    return `unsupported record_version ${String(meta.record_version)}`;
  }
  if (typeof meta.project_label !== "string" || !meta.project_label.trim()) {
    return "missing project_label";
  }
  if (typeof meta.project_key !== "string" || !meta.project_key) return "missing project_key";
  if (!isRecoveryFormat(meta.format)) return "unknown format";
  if (meta.character_id !== null && typeof meta.character_id !== "string") {
    return "invalid character_id";
  }
  if (typeof meta.text_bytes !== "number" || !Number.isFinite(meta.text_bytes)) {
    return "invalid text_bytes";
  }
  if (typeof meta.created_at !== "number" || !Number.isFinite(meta.created_at)) {
    return "invalid created_at";
  }
  if (typeof meta.updated_at !== "number" || !Number.isFinite(meta.updated_at)) {
    return "invalid updated_at";
  }
  return null;
}

function payloadProblem(value: unknown, id: string): string | null {
  if (!value || typeof value !== "object") return "snapshot is missing";
  const payload = value as Partial<StoredPayload>;
  if (payload.id !== id) return "snapshot belongs to another draft";
  if (typeof payload.text !== "string" || !payload.text.trim()) {
    return "snapshot text is empty";
  }
  return null;
}

function toPublicMeta(stored: StoredMeta): RecoveryDraftMeta {
  return {
    id: stored.id,
    record_version: stored.record_version,
    project_label: stored.project_label,
    format: stored.format,
    character_id: stored.character_id,
    text_bytes: stored.text_bytes,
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
    transaction.onabort = () =>
      reject(
        transaction.error ??
          new RecoveryStoreError("aborted", "Recovery transaction was aborted."),
      );
  });
}

function resolveFactory(factory: IDBFactory | null | undefined): IDBFactory {
  if (factory !== undefined && factory !== null) return factory;
  if (factory === undefined) {
    const candidate = (globalThis as { indexedDB?: IDBFactory | null }).indexedDB;
    if (candidate) return candidate;
  }
  throw new RecoveryStoreError(
    "unavailable",
    "This browser has no IndexedDB support, so autosave recovery is disabled.",
  );
}

/**
 * Open the namespaced database once. A stored database with a newer version is
 * reported as `unsupported_version` rather than silently rewritten.
 */
function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(name, RECOVERY_STORE_SCHEMA_VERSION);
    } catch (error) {
      reject(mapStorageError(error, "open"));
      return;
    }
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(META_STORE)) {
        const meta = database.createObjectStore(META_STORE, { keyPath: "id" });
        meta.createIndex(UPDATED_INDEX, "updated_at", { unique: false });
        meta.createIndex(PROJECT_INDEX, "project_key", { unique: false });
      }
      if (!database.objectStoreNames.contains(PAYLOAD_STORE)) {
        database.createObjectStore(PAYLOAD_STORE, { keyPath: "id" });
      }
    };
    request.onblocked = () => {
      reject(
        new RecoveryStoreError(
          "blocked",
          "Another editor tab holds the recovery database open; close it and retry.",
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
 * Create a recovery handle for one namespace. Draft IDs are unique inside that
 * namespace only, and each open project/tab is expected to use its own ID, so
 * two tabs never overwrite each other's recoverable draft while the newest
 * write within one tab still wins.
 */
export function createRecoveryStore(
  options: CreateRecoveryStoreOptions = {},
): RecoveryStore {
  const factory = resolveFactory(options.factory);
  const namespace =
    options.namespace === undefined
      ? RECOVERY_DEFAULT_NAMESPACE
      : normalizeNamespace(options.namespace);
  const databaseName = recoveryDatabaseName(namespace);
  const maxDrafts = normalizeLimit(
    options.max_drafts,
    "max_drafts",
    RECOVERY_DEFAULT_MAX_DRAFTS,
  );
  const retentionMs = normalizeLimit(
    options.retention_ms,
    "retention_ms",
    RECOVERY_DEFAULT_RETENTION_MS,
  );
  const draftId =
    options.draft_id === undefined || options.draft_id === null
      ? newRecoveryDraftId()
      : normalizeDraftId(options.draft_id);

  let database: IDBDatabase | null = null;
  let opening: Promise<IDBDatabase> | null = null;
  let closed = false;
  let lastStamp = 0;

  /**
   * `updated_at` must order saves inside one handle even when two writes land
   * in the same millisecond, because bounded retention keeps the newest ones.
   */
  function nextUpdatedAt(previous: StoredMeta | null, now: number): number {
    const floor = previous ? previous.updated_at : 0;
    lastStamp = Math.max(now, lastStamp + 1, floor + 1);
    return lastStamp;
  }

  function db(): Promise<IDBDatabase> {
    if (closed) {
      return Promise.reject(
        new RecoveryStoreError(
          "closed",
          "This recovery store handle is closed; create a new one for this tab.",
        ),
      );
    }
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
          throw error instanceof RecoveryStoreError
            ? error
            : mapStorageError(error, "open");
        },
      );
    }
    return opening;
  }

  async function list(): Promise<RecoveryListResult> {
    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE], "readonly");
      const stored = await requestResult<unknown[]>(
        transaction.objectStore(META_STORE).getAll() as IDBRequest<unknown[]>,
      );
      await transactionDone(transaction);
      const drafts: RecoveryDraftMeta[] = [];
      const skipped: RecoverySkippedDraft[] = [];
      for (const candidate of stored) {
        const problem = metaProblem(candidate);
        if (problem) {
          const id = (candidate as { id?: unknown } | null)?.id;
          skipped.push({ id: typeof id === "string" ? id : "", reason: problem });
          continue;
        }
        drafts.push(toPublicMeta(candidate as StoredMeta));
      }
      drafts.sort((left, right) => {
        if (right.updated_at !== left.updated_at) return right.updated_at - left.updated_at;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
      return { drafts, skipped };
    } catch (error) {
      throw mapStorageError(error, "list");
    }
  }

  async function get(id: string): Promise<RecoveryDraft> {
    const draft = normalizeDraftId(id);
    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE, PAYLOAD_STORE], "readonly");
      const [storedMeta, storedPayload] = await Promise.all([
        requestResult(
          transaction.objectStore(META_STORE).get(draft) as IDBRequest<unknown>,
        ),
        requestResult(
          transaction.objectStore(PAYLOAD_STORE).get(draft) as IDBRequest<unknown>,
        ),
      ]);
      await transactionDone(transaction);
      if (!storedMeta) {
        throw new RecoveryStoreError("not_found", `No recovery draft with ID ${draft}.`, {
          existing_id: draft,
        });
      }
      const metaIssue = metaProblem(storedMeta);
      if (metaIssue) {
        throw new RecoveryStoreError(
          "corrupt_record",
          `Recovery draft ${draft} cannot be read: ${metaIssue}.`,
          { existing_id: draft, cause: metaIssue },
        );
      }
      const payloadIssue = payloadProblem(storedPayload, draft);
      if (payloadIssue) {
        throw new RecoveryStoreError(
          "corrupt_record",
          `Recovery draft ${draft} cannot be read: ${payloadIssue}.`,
          { existing_id: draft, cause: payloadIssue },
        );
      }
      return {
        ...toPublicMeta(storedMeta as StoredMeta),
        text: (storedPayload as StoredPayload).text,
      };
    } catch (error) {
      throw mapStorageError(error, "read");
    }
  }

  async function save(
    input: RecoverySaveInput,
    saveOptions: RecoverySaveOptions = {},
  ): Promise<RecoveryDraftMeta> {
    checkInputShape(input);
    const { label, key } = normalizeProjectLabel(input.project_label);
    if (!isRecoveryFormat(input.format)) {
      throw new RecoveryStoreError(
        "invalid_input",
        `Invalid format: expected ${RECOVERY_FORMATS.join(" or ")}.`,
        { field: "format" },
      );
    }
    const text = normalizeText(input.text, input.format);
    const characterId = normalizeCharacterId(input.character_id);
    const requestedId =
      input.draft_id === undefined || input.draft_id === null
        ? null
        : normalizeDraftId(input.draft_id);
    const targetId =
      requestedId ??
      (saveOptions.draft_id === undefined || saveOptions.draft_id === null
        ? draftId
        : normalizeDraftId(saveOptions.draft_id));
    const limit = normalizeLimit(saveOptions.max_drafts, "max_drafts", maxDrafts);
    const keepMs = normalizeLimit(
      saveOptions.retention_ms,
      "retention_ms",
      retentionMs,
    );
    const sourceBytes = textBytes(text);

    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE, PAYLOAD_STORE], "readwrite");
      const metaStore = transaction.objectStore(META_STORE);
      const existing = await requestResult(
        metaStore.get(targetId) as IDBRequest<unknown>,
      );
      const now = Date.now();
      const previous =
        existing && typeof existing === "object" ? (existing as StoredMeta) : null;
      const storedMeta: StoredMeta = {
        id: targetId,
        record_version: RECOVERY_RECORD_VERSION,
        project_label: label,
        project_key: key,
        format: input.format,
        character_id: characterId,
        text_bytes: sourceBytes,
        created_at: previous?.created_at ?? now,
        updated_at: nextUpdatedAt(previous, now),
      };

      await Promise.all([
        requestResult(metaStore.put(storedMeta)),
        requestResult(
          transaction.objectStore(PAYLOAD_STORE).put({ id: targetId, text }),
        ),
      ]);

      // Bounded retention: the newest `limit` drafts survive, and anything
      // older than `keepMs` is pruned. The draft just written is never pruned.
      const stored = await requestResult<unknown[]>(
        metaStore.getAll() as IDBRequest<unknown[]>,
      );
      const others = stored
        .map((candidate) => ({ candidate, problem: metaProblem(candidate) }))
        .filter(
          (entry): entry is { candidate: StoredMeta; problem: null } =>
            entry.problem === null && (entry.candidate as StoredMeta).id !== targetId,
        )
        .map((entry) => entry.candidate)
        .sort((left, right) => {
          if (right.updated_at !== left.updated_at) return right.updated_at - left.updated_at;
          return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
        });
      const cutoff = now - keepMs;
      const removable = others.filter(
        (entry, index) => index >= limit - 1 || entry.updated_at < cutoff,
      );
      const payloadStore = transaction.objectStore(PAYLOAD_STORE);
      await Promise.all(
        removable.flatMap((entry) => [
          requestResult(metaStore.delete(entry.id)),
          requestResult(payloadStore.delete(entry.id)),
        ]),
      );
      await transactionDone(transaction);
      return toPublicMeta(storedMeta);
    } catch (error) {
      throw mapStorageError(error, "save");
    }
  }

  async function remove(id: string): Promise<boolean> {
    const draft = normalizeDraftId(id);
    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE, PAYLOAD_STORE], "readwrite");
      const metaStore = transaction.objectStore(META_STORE);
      const existing = await requestResult(
        metaStore.get(draft) as IDBRequest<unknown>,
      );
      await Promise.all([
        requestResult(metaStore.delete(draft)),
        requestResult(transaction.objectStore(PAYLOAD_STORE).delete(draft)),
      ]);
      await transactionDone(transaction);
      return Boolean(existing);
    } catch (error) {
      throw mapStorageError(error, "remove");
    }
  }

  async function clear(): Promise<number> {
    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE, PAYLOAD_STORE], "readwrite");
      const metaStore = transaction.objectStore(META_STORE);
      const payloadStore = transaction.objectStore(PAYLOAD_STORE);
      const keys = await requestResult<IDBValidKey[]>(
        metaStore.getAllKeys() as IDBRequest<IDBValidKey[]>,
      );
      await Promise.all(
        keys.flatMap((key) => [
          requestResult(metaStore.delete(key)),
          requestResult(payloadStore.delete(key)),
        ]),
      );
      await transactionDone(transaction);
      return keys.length;
    } catch (error) {
      throw mapStorageError(error, "clear");
    }
  }

  async function prune(
    pruneOptions: RecoverySaveOptions = {},
  ): Promise<RecoveryPruneResult> {
    const limit = normalizeLimit(pruneOptions.max_drafts, "max_drafts", maxDrafts);
    const keepMs = normalizeLimit(
      pruneOptions.retention_ms,
      "retention_ms",
      retentionMs,
    );
    const handle = await db();
    try {
      const transaction = handle.transaction([META_STORE, PAYLOAD_STORE], "readwrite");
      const metaStore = transaction.objectStore(META_STORE);
      const payloadStore = transaction.objectStore(PAYLOAD_STORE);
      const stored = await requestResult<unknown[]>(
        metaStore.getAll() as IDBRequest<unknown[]>,
      );
      const readable = stored
        .filter((candidate) => metaProblem(candidate) === null)
        .map((candidate) => candidate as StoredMeta)
        .sort((left, right) => {
          if (right.updated_at !== left.updated_at) return right.updated_at - left.updated_at;
          return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
        });
      const cutoff = Date.now() - keepMs;
      const removable = readable.filter(
        (entry, index) => index >= limit || entry.updated_at < cutoff,
      );
      await Promise.all(
        removable.flatMap((entry) => [
          requestResult(metaStore.delete(entry.id)),
          requestResult(payloadStore.delete(entry.id)),
        ]),
      );
      await transactionDone(transaction);
      return { removed: removable.map((entry) => entry.id) };
    } catch (error) {
      throw mapStorageError(error, "prune");
    }
  }

  function close(): void {
    closed = true;
    const handle = database;
    database = null;
    opening = null;
    if (handle) handle.close();
  }

  return {
    namespace,
    databaseName,
    draftId,
    list,
    get,
    save,
    remove,
    clear,
    prune,
    close,
  };
}

function defaultLifecycleTarget(): RecoveryLifecycleTarget | null {
  const candidate = (globalThis as { window?: unknown }).window;
  if (!candidate || typeof candidate !== "object") return null;
  const host = candidate as Partial<RecoveryLifecycleTarget>;
  if (
    typeof host.addEventListener !== "function" ||
    typeof host.removeEventListener !== "function"
  ) {
    return null;
  }
  return host as RecoveryLifecycleTarget;
}

/**
 * Debounced, page-aware writer for one open project/tab.
 *
 * `schedule` keeps only the newest snapshot, so the last edit within the quiet
 * period wins. Hiding the page and `pagehide` flush immediately, because a
 * closed tab gives no later chance. `clear` is serialized behind any in-flight
 * write, and a write that starts after a clear is dropped, so a pending save
 * can never resurrect a discarded draft. A failed flush keeps the pending
 * snapshot and reports a typed error; the next `flush` retries it.
 */
export function createRecoveryScheduler(
  options: RecoverySchedulerOptions,
): RecoveryScheduler {
  const { store } = options;
  if (!store) throw invalidInput("store", "expected a recovery store");
  const debounceMs = normalizeDelay(
    options.debounce_ms,
    "debounce_ms",
    RECOVERY_DEFAULT_DEBOUNCE_MS,
  );
  const target =
    options.lifecycle === undefined ? defaultLifecycleTarget() : options.lifecycle;
  const draftId =
    options.draft_id === undefined || options.draft_id === null
      ? normalizeDraftId(store.draftId)
      : normalizeDraftId(options.draft_id);

  let pending: RecoverySaveInput | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let epoch = 0;
  let disposed = false;
  let lastErrorValue: RecoveryStoreError | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  /** Serializes operations; a rejected task never breaks the chain. */
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(task, task);
    chain = run.catch(() => undefined);
    return run;
  }

  function toRecoveryError(error: unknown): RecoveryStoreError {
    return error instanceof RecoveryStoreError
      ? error
      : mapStorageError(error, "flush");
  }

  function report(error: RecoveryStoreError): void {
    lastErrorValue = error;
    options.onError?.(error);
  }

  async function writePending(): Promise<RecoveryDraftMeta | null> {
    clearTimer();
    const snapshot = pending;
    if (!snapshot) {
      await chain.catch(() => undefined);
      return null;
    }
    const startedEpoch = epoch;
    try {
      return await enqueue(async () => {
        if (startedEpoch !== epoch) return null;
        const written = await store.save(snapshot, {
          draft_id: draftId,
          max_drafts: options.max_drafts,
          retention_ms: options.retention_ms,
        });
        // A clear during the write already removed the record, and a save that
        // started after it is dropped by the epoch check above.
        if (startedEpoch !== epoch) return null;
        if (pending === snapshot) pending = null;
        lastErrorValue = null;
        return written;
      });
    } catch (error) {
      const typed = toRecoveryError(error);
      report(typed);
      throw typed;
    }
  }

  const flushPage = (): void => {
    if (disposed) return;
    void writePending().catch(() => undefined);
  };

  const onPageHide = (): void => flushPage();
  const onVisibilityChange = (): void => {
    if (!target) return;
    const state = target.document?.visibilityState;
    if (state === "hidden") flushPage();
  };

  if (target) {
    target.addEventListener("pagehide", onPageHide);
    target.addEventListener("visibilitychange", onVisibilityChange);
  }

  function detach(): void {
    if (!target) return;
    target.removeEventListener("pagehide", onPageHide);
    target.removeEventListener("visibilitychange", onVisibilityChange);
  }

  function schedule(input: RecoverySaveInput): void {
    if (disposed) {
      throw new RecoveryStoreError(
        "disposed",
        "This recovery scheduler was disposed; create a new one for this tab.",
      );
    }
    checkInputShape(input);
    pending = {
      project_label: input.project_label,
      text: input.text,
      format: input.format,
      character_id: input.character_id,
      draft_id: draftId,
    };
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      void writePending().catch(() => undefined);
    }, debounceMs);
  }

  async function flush(): Promise<RecoveryDraftMeta | null> {
    if (disposed) {
      throw new RecoveryStoreError(
        "disposed",
        "This recovery scheduler was disposed; create a new one for this tab.",
      );
    }
    return writePending();
  }

  async function clear(): Promise<number> {
    clearTimer();
    pending = null;
    epoch += 1;
    try {
      return await enqueue(async () => (await store.remove(draftId) ? 1 : 0));
    } catch (error) {
      const typed = toRecoveryError(error);
      report(typed);
      throw typed;
    }
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    detach();
    // A disposal is a teardown, not a discard: write what is still pending so
    // leaving the editor does not drop the last edit.
    await writePending().catch(() => undefined);
    await chain.catch(() => undefined);
  }

  return {
    draftId,
    schedule,
    flush,
    clear,
    dispose,
    pending: () => pending !== null,
    lastError: () => lastErrorValue,
    get disposed() {
      return disposed;
    },
  };
}
