// Editor-owned checkpoint snapshots for the loaded document.
//
// The browser owns the only authoritative document store, so bridge mode cannot
// keep snapshots in the MCP process the way standalone stdio does. This module
// is the editor-side counterpart: one `CheckpointStore` belongs to one mounted
// editor, and the workspace remounts that editor on every open or reset, which
// makes the namespace per-document and clears it without any extra hook. A
// snapshot holds the validated document text captured at one revision, so a
// restore is an ordinary `replace_document` through `AnimatorSession.apply`:
// the Rust store refuses a stale `base_revision` before writing, the revision
// advances and the replaced document stays one undo step.
//
// The bounds mirror the standalone tool exactly (8 checkpoints, 64-character
// names, 4 MiB of snapshot text) so one advertised schema describes both
// owners. A save never replaces a name without `replace: true` and never drops
// another snapshot to make room, and every refusal before the restore write
// leaves the document, revision and both history stacks untouched.

import type { AnimatorSession } from "../session";
import type { AnimDocument } from "../session/types";
import { diffDocuments, summarizeDocumentDiff } from "../session/preview";
import type { BridgeEnvelope } from "./client";

export const CHECKPOINT_LIMIT = 8;
export const CHECKPOINT_NAME_MAX_CHARS = 64;
export const CHECKPOINT_BUDGET_BYTES = 4 * 1024 * 1024;

export type CheckpointInfo = { name: string; revision: number; bytes: number };

type Checkpoint = CheckpointInfo & { document: AnimDocument };

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

/** One isolated snapshot namespace, owned by one loaded document. */
export class CheckpointStore {
  private readonly checkpoints = new Map<string, Checkpoint>();

  /** Drop every snapshot; the workspace does this by remounting instead. */
  clear(): void {
    this.checkpoints.clear();
  }

  get size(): number {
    return this.checkpoints.size;
  }

  totalBytes(): number {
    let total = 0;
    for (const entry of this.checkpoints.values()) total += entry.bytes;
    return total;
  }

  /** Sorted snapshot list: the wire order every response repeats. */
  list(): CheckpointInfo[] {
    return [...this.checkpoints.keys()]
      .sort()
      .map((name) => info(this.checkpoints.get(name)!));
  }

  get(name: string): CheckpointInfo | undefined {
    const entry = this.checkpoints.get(name);
    return entry === undefined ? undefined : info(entry);
  }

  /** Store one snapshot unless the name already exists; returns the refusal. */
  save(
    name: string,
    document: AnimDocument,
    revision: number,
    replace: boolean,
  ): { ok: true; entry: CheckpointInfo } | { ok: false; message: string } {
    const existing = this.checkpoints.get(name);
    if (existing !== undefined && !replace) {
      return {
        ok: false,
        message: `checkpoint ${name} already exists; pass replace:true to replace it`,
      };
    }
    if (existing === undefined && this.checkpoints.size >= CHECKPOINT_LIMIT) {
      return {
        ok: false,
        message: `checkpoint limit ${CHECKPOINT_LIMIT} reached; drop a checkpoint first`,
      };
    }
    const text = JSON.stringify(document);
    const bytes = byteLength(text);
    const used = this.totalBytes() - (existing?.bytes ?? 0);
    if (used + bytes > CHECKPOINT_BUDGET_BYTES) {
      return {
        ok: false,
        message: `checkpoint storage is limited to ${CHECKPOINT_BUDGET_BYTES} bytes; drop a checkpoint first`,
      };
    }
    const entry: Checkpoint = { name, revision, bytes, document: JSON.parse(text) };
    this.checkpoints.set(name, entry);
    return { ok: true, entry: info(entry) };
  }

  /** Remove one snapshot; the caller has already validated the name. */
  drop(name: string): CheckpointInfo | undefined {
    const entry = this.checkpoints.get(name);
    if (entry === undefined) return undefined;
    this.checkpoints.delete(name);
    return info(entry);
  }

  /** A fresh copy of the saved document, so a restore never aliases the store. */
  document(name: string): AnimDocument | undefined {
    const entry = this.checkpoints.get(name);
    return entry === undefined ? undefined : JSON.parse(JSON.stringify(entry.document));
  }
}

function info(entry: Checkpoint): CheckpointInfo {
  return { name: entry.name, revision: entry.revision, bytes: entry.bytes };
}

const ALLOWED_FIELDS = ["operation", "name", "against", "base_revision", "replace"];

/**
 * `animator_checkpoint` in bridge mode.
 *
 * Arguments are validated exactly like the standalone tool, every response has
 * the same shape, and the revision guards the same two places: `save` records
 * the snapshot's own revision, and `restore` passes the caller's
 * `base_revision` into the store so only the current document can be replaced.
 * A `SessionError` from that apply travels to the caller unchanged, which keeps
 * `stale_revision` details (expected/actual) intact.
 */
export function executeCheckpoint(
  session: AnimatorSession,
  args: Record<string, unknown>,
  store: CheckpointStore,
): BridgeEnvelope {
  const revision = session.disposed ? 0 : session.revision;
  const fail = (code: string, message: string): BridgeEnvelope => ({
    ok: false,
    revision,
    error: { code, message },
  });
  const parse = (message: string): BridgeEnvelope =>
    fail("parse_error", `parse arguments: ${message}`);
  const listed = () => ({
    checkpoints: store.list(),
    limit: CHECKPOINT_LIMIT,
    total_bytes: store.totalBytes(),
  });

  for (const key of Object.keys(args)) {
    if (!ALLOWED_FIELDS.includes(key)) return parse(`unknown field ${key}`);
  }
  const operation = args.operation;
  if (
    operation !== "save" &&
    operation !== "list" &&
    operation !== "restore" &&
    operation !== "drop" &&
    operation !== "compare"
  ) {
    return parse("operation must be save, list, restore, drop or compare");
  }
  let name: string | null = null;
  if (operation !== "list") {
    if (typeof args.name !== "string") return parse("name is required");
    const length = [...args.name].length;
    if (length === 0) return parse("checkpoint name must not be empty");
    if (length > CHECKPOINT_NAME_MAX_CHARS) {
      return parse(
        `checkpoint name must be at most ${CHECKPOINT_NAME_MAX_CHARS} characters`,
      );
    }
    name = args.name;
  }
  let against: string | null = null;
  if (args.against !== undefined) {
    if (operation !== "compare") return parse("against is only valid for compare");
    if (typeof args.against !== "string") return parse("against must be a string");
    const length = [...args.against].length;
    if (length === 0) return parse("checkpoint name must not be empty");
    if (length > CHECKPOINT_NAME_MAX_CHARS) {
      return parse(
        `checkpoint name must be at most ${CHECKPOINT_NAME_MAX_CHARS} characters`,
      );
    }
    against = args.against;
  }
  let baseRevision = 0;
  if (operation === "restore") {
    if (!Number.isSafeInteger(args.base_revision) || (args.base_revision as number) < 0) {
      return parse("base_revision must be an integer >= 0");
    }
    baseRevision = args.base_revision as number;
  }
  let replace = false;
  if (args.replace !== undefined) {
    if (typeof args.replace !== "boolean") return parse("replace must be a boolean");
    replace = args.replace;
  }

  if (!session.loaded) {
    return { ok: false, revision: 0, error: { code: "not_loaded", message: "no document is loaded" } };
  }

  if (operation === "list") {
    return { ok: true, revision, operation, ...listed() } as BridgeEnvelope;
  }
  if (name === null) return parse("name is required");

  if (operation === "save") {
    const snapshot = session.snapshot();
    const saved = store.save(name, snapshot.document, snapshot.revision, replace);
    if (!saved.ok) {
      return {
        ok: false,
        revision: snapshot.revision,
        error: { code: "invalid_argument", message: saved.message },
      };
    }
    return {
      ok: true,
      revision: snapshot.revision,
      operation,
      checkpoint: saved.entry,
      ...listed(),
    } as BridgeEnvelope;
  }

  const existing = store.get(name);
  if (existing === undefined) {
    return fail("invalid_argument", `unknown checkpoint ${name}`);
  }

  if (operation === "compare") {
    const before = store.document(name);
    if (before === undefined) return fail("invalid_argument", `unknown checkpoint ${name}`);
    let targetRevision = revision;
    let targetName: string | null = null;
    let after = session.snapshot().document;
    if (against !== null) {
      const other = store.get(against);
      const otherDocument = store.document(against);
      if (other === undefined || otherDocument === undefined) {
        return fail("invalid_argument", `unknown checkpoint ${against}`);
      }
      targetRevision = other.revision;
      targetName = other.name;
      after = otherDocument;
    }
    const diff = diffDocuments(before, after);
    const summary = summarizeDocumentDiff(diff);
    return {
      ok: true,
      revision,
      operation,
      checkpoint: existing,
      target: {
        kind: targetName === null ? "document" : "checkpoint",
        revision: targetRevision,
        ...(targetName === null ? {} : { name: targetName }),
      },
      ...listed(),
      change_count: diff.change_count,
      truncated: summary.truncated,
      changed_node_ids: summary.changed_node_ids,
      clips: summary.clips,
      changes: diff.changes,
    } as BridgeEnvelope;
  }

  if (operation === "drop") {
    store.drop(name);
    return { ok: true, revision, operation, checkpoint: existing, ...listed() } as BridgeEnvelope;
  }

  const document = store.document(name);
  if (document === undefined) {
    return fail("invalid_argument", `unknown checkpoint ${name}`);
  }
  // One explicit, revisioned replace: the store refuses a stale base_revision
  // without writing, and a successful restore is itself one undo step.
  const nextRevision = session.apply(baseRevision, {
    type: "replace_document",
    document,
  });
  return {
    ok: true,
    revision: nextRevision,
    operation,
    checkpoint: existing,
    ...listed(),
  } as BridgeEnvelope;
}
