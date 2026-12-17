import { needsSourceBake } from "../TransferStack";
import { suggestJointMap } from "../jointMap";
import { supportedSchemaVersion } from "./schemaVersions";
import { bundledMotions, categoryOf } from "../motionLibrary/catalog";
import {
  createMotionLibraryStore, MOTION_CATEGORIES, MotionStoreError,
  type MotionCategory, type MotionLibraryStore, type MotionRecordMeta,
} from "../motionLibrary/store";
import { createAnimatorSession, SessionError, type AnimatorSession } from "../session";
import type { AnimDocument } from "../session/types";
import type { BridgeEnvelope } from "./client";

type Source = "saved" | "bundled";
type Transfer = {
  action: "transfer"; base_revision: number; source: Source; id: string;
  target_clip: string; updated_at?: number; node_map?: Record<string, string>;
  target_stack?: "live" | "suppress"; bake_fps?: number;
};
export type LibraryRequest =
  | { action: "list"; source?: Source; query?: string; category?: MotionCategory; offset?: number; limit?: number }
  | { action: "save"; base_revision: number; label: string; clip?: string; category?: MotionCategory }
  | Transfer;

const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function valid(a: Record<string, unknown>): a is LibraryRequest {
  const only = (...keys: string[]) => Object.keys(a).every(k => k === "action" || keys.includes(k));
  const source = a.source === "saved" || a.source === "bundled";
  if (a.category !== undefined && !MOTION_CATEGORIES.some(c => c === a.category)) return false;
  if (a.action === "list") return only("source", "query", "category", "offset", "limit") &&
    (a.source === undefined || source) && (a.query === undefined || typeof a.query === "string") &&
    (a.offset === undefined || integer(a.offset)) && (a.limit === undefined || (integer(a.limit) && a.limit > 0 && a.limit <= 50));
  if (!integer(a.base_revision)) return false;
  if (a.action === "save") return only("base_revision", "label", "clip", "category") && text(a.label) &&
    (a.clip === undefined || text(a.clip));
  const map = a.node_map;
  return a.action === "transfer" && only("base_revision", "source", "id", "updated_at", "target_clip", "node_map", "target_stack", "bake_fps") &&
    (a.bake_fps === undefined || (integer(a.bake_fps) && a.bake_fps >= 1 && a.bake_fps <= 120)) &&
    source && text(a.id) && text(a.target_clip) &&
    (a.updated_at === undefined || (a.source === "saved" && integer(a.updated_at))) &&
    (a.target_stack === undefined || a.target_stack === "live" || a.target_stack === "suppress") &&
    (map === undefined || (!!map && typeof map === "object" && !Array.isArray(map) &&
      Object.entries(map).every(([k, v]) => text(k) && text(v))));
}

function saved({ id, label, category, clip_id, updated_at }: MotionRecordMeta) {
  return { source: "saved" as const, id, label, category, clip_id, updated_at };
}

async function list(store: () => MotionLibraryStore, args: Extract<LibraryRequest, { action: "list" }>) {
  const personal = args.source === "bundled" ? null : await store().list();
  const catalog = args.source === "saved" ? null : await bundledMotions();
  const query = args.query?.trim().toLowerCase() ?? "";
  const matches = [
    ...(personal?.entries.map(saved) ?? []),
    ...(catalog?.entries.map(({ key, label, category, clipId }) =>
      ({ source: "bundled", id: key, label, category, clip_id: clipId })) ?? []),
  ].filter(e => (!args.category || e.category === args.category) &&
    [e.label, e.clip_id, e.id, e.category].some(s => s?.toLowerCase().includes(query)));
  const offset = args.offset ?? 0;
  return {
    entries: matches.slice(offset, offset + (args.limit ?? 20)), total: matches.length,
    skipped: (personal?.skipped.length ?? 0) + (catalog?.skipped.length ?? 0),
  };
}

async function readMotion(store: () => MotionLibraryStore, args: Transfer) {
  if (args.source === "saved") {
    const record = await store().get(args.id);
    if (args.updated_at !== undefined && args.updated_at !== record.updated_at)
      throw new MotionStoreError("conflict", "Saved motion changed. List again.");
    return { ron: record.document.ron, clip: record.clip_id };
  }
  const motion = (await bundledMotions()).entries.find(e => e.key === args.id);
  if (!motion?.clipId) throw new MotionStoreError("not_found", "Unknown bundled motion");
  return { ron: await motion.read(), clip: motion.clipId };
}

// Match discrete tracks only by exact IDs, as in Transfer clip. The runtime
// checks required mappings, hierarchy, masks and constraint compatibility.
function common(from: string[], to: string[]) {
  const ids = new Set(to);
  return Object.fromEntries(from.filter(id => ids.has(id)).map(id => [id, id]));
}
const attachments = (doc: AnimDocument) => doc.skins.flatMap(s => s.slots.flatMap(slot => slot.attachments.map(a => a.id)));

/** The caller refreshes the editor once on a successful transfer, never on save/list. */
export async function executeLibrary(
  session: AnimatorSession, args: Record<string, unknown>, currentClip: string | null,
): Promise<BridgeEnvelope> {
  const fail = (code: string, message: string): BridgeEnvelope =>
    ({ ok: false, revision: session.disposed ? 0 : session.revision, error: { code, message } });
  if (!valid(args)) return fail("invalid_argument", "Invalid animator_library arguments");
  const stale = () => fail("stale_revision", "Project changed. Inspect the current revision first.");
  let connection: MotionLibraryStore | undefined;
  const store = () => connection ??= createMotionLibraryStore();
  try {
    if (args.action === "list") {
      const page = await list(store, args);
      return { ok: true, revision: session.revision, ...page };
    }
    if (!session.loaded) return fail("no_document", "Open a project first");
    if (session.revision !== args.base_revision) return stale();
    const { document: doc } = session.snapshot();
    if (args.action === "save") {
      const clip = doc.clips.find(c => c.id === (args.clip ?? currentClip));
      if (!clip) return fail("invalid_argument", "Select a clip or supply an existing clip ID");
      const snapshot = session.exportRon();
      if (snapshot.revision !== args.base_revision) return stale();
      const { entry } = await store().save({
        label: args.label, category: args.category ?? categoryOf(clip.id), clip_id: clip.id,
        ron: snapshot.document, summary: {
          clip_name: clip.name, clip_duration_s: clip.duration_s,
          node_count: doc.skeleton.nodes.length, clip_count: doc.clips.length,
        },
      });
      return { ok: true, revision: snapshot.revision, entry: saved(entry) };
    }
    if (doc.clips.some(c => c.id === args.target_clip)) return fail("duplicate_clip", "Choose a new target_clip ID");
    // Opening a different project can reset the revision to the same number.
    const before = session.exportJson().document;
    const motion = await readMotion(store, args);
    const scratch = await createAnimatorSession();
    try {
      if (session.revision !== args.base_revision || session.exportJson().document !== before) return stale();
      const base = scratch.loadRon(motion.ron);
      const source = scratch.snapshot().document;
      const from = source.skeleton.nodes, to = doc.skeleton.nodes;
      const map = { ...suggestJointMap(from, to).map, ...args.node_map };
      const sources = new Set(from.map(n => n.id)), targets = new Set(to.map(n => n.id));
      if (Object.entries(map).some(([k, v]) => !sources.has(k) || !targets.has(v)) ||
          new Set(Object.values(map)).size !== Object.keys(map).length)
        return fail("invalid_argument", "Joint mappings must use existing IDs and distinct targets");
      const clip = source.clips.find(c => c.id === motion.clip);
      if (!clip) return fail("not_found", "Source clip not found in motion snapshot");
      const bake = needsSourceBake(source, clip);
      if (bake) {
        if (!args.bake_fps) return fail("retarget_error", "Source has active modifiers. Supply bake_fps.");
        scratch.apply(base, { type: "bake_modifiers", clip: motion.clip, fps: args.bake_fps });
      }
      const result = session.retarget({
        base_revision: args.base_revision, source: bake ? scratch.exportJson().document : motion.ron,
        source_format: bake ? "json" : "ron",
        source_clip: motion.clip, target_clip: args.target_clip, node_map: map,
        translation_scale: { x: 1, y: 1 }, target_stack: args.target_stack,
        slot_map: common(source.slots.map(s => s.id), doc.slots.map(s => s.id)),
        attachment_map: common(attachments(source), attachments(doc)),
        mask_map: bake ? {} : common(source.masks.map(m => m.id), doc.masks.map(m => m.id)),
      });
      const schema_version = Math.max(doc.schema_version, result.schema_version) as AnimDocument["schema_version"];
      if (!supportedSchemaVersion(schema_version)) return fail("retarget_error", "Unsupported schema version");
      const revision = session.apply(args.base_revision, {
        type: "replace_document", document: { ...doc, schema_version, clips: [...doc.clips, result.clip] },
      });
      return { ok: true, revision, clip_id: result.clip.id, duration_s: result.clip.duration_s, mapped: Object.keys(map).length };
    } finally {
      scratch.dispose();
    }
  } catch (error) {
    if (error instanceof MotionStoreError) return fail(error.kind, error.message);
    if (error instanceof SessionError) return fail(error.code, error.message.slice(0, 512));
    return fail("library_error", "Motion library operation failed");
  } finally {
    connection?.close();
  }
}
