import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { History, Trash2, X } from "lucide-react";
import type { Project } from "../ProjectFiles";
import {
  createRecoveryScheduler, createRecoveryStore, RecoveryStoreError,
  type RecoveryDraft, type RecoveryListResult, type RecoveryScheduler, type RecoveryStore,
} from "./store";
import "./recovery.css";

function problem(error: unknown) {
  const kind = error instanceof RecoveryStoreError ? error.kind : "unavailable";
  if (kind === "quota_exceeded") return "Local storage full. Delete old drafts or save a file.";
  if (kind === "blocked") return "Storage blocked. Close other editor tabs and retry.";
  if (kind === "invalid_input") return "Cannot store this project. Save a file instead.";
  if (kind === "not_found") return "Draft no longer available. Reopen this list.";
  return `Local recovery unavailable (${kind}). Save a file instead.`;
}

// Workspace remounts on every open, including remote replacements that reuse
// the session. Capture text here, never read a replaced session during disposal.
export function useRecovery({ session, filename, characterId }: Project) {
  const revision = session.revision;
  const previous = useRef(revision);
  const handle = useRef<{ store: RecoveryStore; scheduler: RecoveryScheduler } | null>(null);
  const [savedAt, setSavedAt] = useState<number | "pending" | null>(null);
  const [failure, setFailure] = useState("");
  const latest = useRef<string | null>(null);
  useLayoutEffect(() => {
    try {
      const store = createRecoveryStore();
      const scheduler = createRecoveryScheduler({
        store: {
          ...store,
          async save(input, options) {
            const saved = await store.save(input, options);
            if (latest.current === input.text) {
              setFailure("");
              setSavedAt(saved.updated_at);
              latest.current = null;
            }
            return saved;
          },
        },
        onError: (error) => setFailure(problem(error)),
      });
      handle.current = { store, scheduler };
      return () => {
        handle.current = null;
        void scheduler.dispose().finally(() => store.close());
      };
    } catch (error) {
      setFailure(problem(error));
    }
  }, []);

  useLayoutEffect(() => {
    if (revision === previous.current || !handle.current) return;
    previous.current = revision;
    try {
      const text = session.export("json").document;
      latest.current = text;
      handle.current.scheduler.schedule({
        project_label: filename, format: "json", text, character_id: characterId,
      });
      setSavedAt("pending");
    } catch (error) {
      setFailure(problem(error));
    }
  }, [session, revision, filename, characterId]);

  async function flush() {
    // Errors are visible in the toolbar; keep old drafts accessible even if
    // this write fails (e.g. the user must delete drafts to free space).
    await handle.current?.scheduler.flush().catch(() => undefined);
  }
  async function remove(id: string) {
    const active = handle.current;
    if (!active) return;
    if (id !== active.scheduler.draftId) return active.store.remove(id);
    latest.current = null;
    await active.scheduler.clear();
    if (!active.scheduler.pending()) {
      setSavedAt(null);
      setFailure("");
    }
  }
  const state = failure ? "error" : savedAt === "pending" ? "pending" : savedAt === null ? "ready" : "saved";
  const status = failure || (savedAt === "pending" ? "Saving locally…" : savedAt === null
    ? "Ready for edits" : `Saved locally at ${new Date(savedAt).toLocaleTimeString()}`);
  return { handle, state, status, flush, remove };
}

export function Recovery({ recovery, restore, disabled, pause }: {
  recovery: ReturnType<typeof useRecovery>;
  restore: (draft: RecoveryDraft) => Promise<void>;
  disabled: boolean;
  pause: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<RecoveryListResult>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { handle, status, state } = recovery;
  async function run(action: (store: RecoveryStore) => Promise<void>) {
    if (busy || !handle.current) return;
    setBusy(true);
    setError("");
    try {
      await action(handle.current.store);
    } catch (cause) {
      setError(problem(cause));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button className="draftTrigger" aria-label="Autosave & recovery" aria-haspopup="dialog"
      title={`Autosave & recovery · ${status}`} disabled={disabled || busy}
      data-state={state}
      onClick={() => {
        pause();
        dialog.current?.showModal();
        setList(undefined);
        void run(async (store) => {
          await recovery.flush();
          setList(await store.list());
        });
      }}>
      <History size={16} />
    </button>
    {createPortal(<dialog className="draftDialog" ref={dialog} aria-label="Autosave & recovery"
      onKeyDown={(event) => event.stopPropagation()}>
      <div className="draftHead">
        <strong>Autosave & recovery</strong>
        <button aria-label="Close recovery" onClick={() => dialog.current?.close()}><X size={15} /></button>
      </div>
      <div role="status">{status}</div>
      <p>Drafts stay in this browser only. Restore opens an unsaved copy and leaves your saved file unchanged; Save writes the copy to a file. Restore disconnects MCP. Custom images and reference media aren’t stored; rebind them after restoring.</p>
      {error && <p role="alert">{error}</p>}
      {list?.skipped.length ? <p>Unreadable drafts: {list.skipped.length}</p> : null}
      {busy && !list && <p>Checking local drafts…</p>}
      {list && !list.drafts.length && <p>No local drafts yet.</p>}
      {list?.drafts.map((draft) => <div className="draftRow" key={draft.id}>
        <div><strong>{draft.project_label}</strong><br />{new Date(draft.updated_at).toLocaleString()}</div>
        <button disabled={busy} onClick={() => void run(async (store) => {
          const snapshot = await store.get(draft.id);
          if (!dialog.current?.open) return;
          dialog.current.close();
          await restore(snapshot);
        })}>Restore</button>
        <button aria-label={`Delete ${draft.project_label}`} disabled={busy} onClick={() => {
          if (window.confirm(`Delete the local draft of ${draft.project_label}? This cannot be undone.`))
            void run(async (store) => {
              await recovery.remove(draft.id);
              setList(await store.list());
            });
        }}><Trash2 size={15} /></button>
      </div>)}
    </dialog>, document.body)}
  </>;
}
