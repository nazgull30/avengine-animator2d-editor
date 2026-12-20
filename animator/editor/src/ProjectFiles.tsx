import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { newRig } from "./RigSetup";
import { Shortcuts } from "./shortcuts/Shortcuts";
import { Help } from "./help/Help";
import { CharacterPicker, exampleLabel } from "./CharacterPicker";
import { adoptAssetRenames, type ImageAssets } from "./imageAssets";
import { ProjectMenu } from "./projectUi/ProjectMenu";
import { ProjectLoading, type LoadingState } from "./projectUi/Loading";
import { AtlasDialog } from "./projectUi/AtlasDialog";
import { AtlasViewer, type AtlasViewerEdit } from "./projectUi/AtlasViewer";
import type { AtlasHighlight } from "./projectUi/atlasPages";
import {
  declarationPath,
  declarationRecord,
  mergeRecords,
  withStaged,
  type DeclarationFile,
  type DeclarationRow,
} from "./projectUi/atlasDeclarations";
import { atlasNames } from "./projectUi/atlas";
import type { Command } from "./session/commands";
import {
  directoryPicker,
  downloadBlob,
  prepareWrite,
  projectLicense,
  projectRecords,
  readImages,
  type Folder,
  type OpenPortable,
} from "./projectUi/transfer";
import {
  savedAtlasRecords,
  type SavedAtlasRecord,
} from "./projectUi/atlasRecords";
import { readLockedAssets } from "./projectUi/atlasLocks";
import {
  buildProjectZip,
  ensureWritePermission,
  isPortableIoError,
  openProjectDirectory,
  openProjectFileList,
  openProjectZip,
  writeProjectDirectory,
  type ProjectWriteFile,
} from "./portable/io";
import {
  createBundledPackAssets,
  documentImageIds,
  hasBundledCharacter,
  loadBundledCharacterText,
  loadBundledLicenseText,
  packCharacterOfDocument,
} from "./examples/bundledCharacters";
import { readPsdProject } from "./psd/project";
import { fileImageKind, textureSuffix } from "./projectImages";
import { Recovery, useRecovery } from "./recovery/Recovery";
import type { RecoveryDraft } from "./recovery/store";
import { Download, FilePlus, FolderOpen } from "lucide-react";
import { createAnimatorSession, type AnimatorSession } from "./session";
import { recordActivity } from "./activity/store";

export type Project = {
  session: AnimatorSession;
  filename: string;
  fresh?: boolean;
  initialClip?: string;
  images?: ImageAssets;
  folder?: Folder;
  characterId?: string;
  /**
   * Exact `license.txt` bytes the project was opened with, when it has any:
   * an example pack's terms, or a folder or package project's own file. Every
   * save and export writes them beside the document unchanged.
   */
  license?: Uint8Array;
  /**
   * Atlas record sidecars the project was opened with, byte for byte. A save
   * rewrites the same bytes beside the document, so members this editor does
   * not model, and declarations with no attachment, survive the handoff.
   */
  records?: readonly ProjectWriteFile[];
  /**
   * Saved atlas records summarised for the viewer, read-only. A reopened
   * folder or package surfaces every explicit declaration here, including an
   * entry that packs no region, without importing it or binding a dummy
   * attachment. Nothing in this list is ever written back.
   */
  atlasRecords?: readonly SavedAtlasRecord[];
  /** One-off message the opened project wants shown above the workspace. */
  notice?: string;
};

export type PortableGuard = {
  busy(): boolean;
  confirmOpen(): Promise<boolean>;
};

/**
 * Exact `license.txt` bytes of one example pack, or undefined when the pack
 * ships none. Third-party text is encoded as UTF-8 bytes and never edited, so
 * an export carries the same line endings the file was committed with.
 */
async function exampleLicense(
  id: string | undefined,
): Promise<Uint8Array | undefined> {
  const text = await loadBundledLicenseText(id);
  return text === undefined ? undefined : new TextEncoder().encode(text);
}

export function ProjectFiles({
  project,
  portableGuard,
  onFileWork,
  dirty,
  pauseForHelp,
  video,
  images: registry,
  saved,
  opened,
  report,
  selected,
  skin,
  select,
  onAtlasHighlight,
}: {
  project: Project;
  portableGuard?: React.Ref<PortableGuard>;
  onFileWork?: () => void;
  dirty: boolean;
  pauseForHelp: () => void;
  video: React.ReactNode;
  images: ImageAssets;
  saved: (portable: boolean) => void;
  opened: (project: Project) => void;
  report: (message: string) => void;
  /** Bone the editor has selected, so the atlas can follow it. */
  selected?: string;
  /** Skin the editor draws; other skins' regions are marked unused. */
  skin?: string;
  /** Select a bone in the editor from an atlas region. */
  select?: (id: string) => void;
  /** Matching attachments published for the stage highlight. */
  onAtlasHighlight?: (highlight: AtlasHighlight | null) => void;
}) {
  const { session, filename } = project;
  const recovery = useRecovery(project);
  const picker = useRef<HTMLInputElement>(null);
  const [reading, showReading] = useState(false);
  const [loading, setLoading] = useState<LoadingState | null>(null);
  const [loadingVisible, showLoading] = useState(false);
  const loadingShown = useRef(false);
  const loadingProgress = useRef<LoadingState | null>(null);
  const loadingTimer = useRef<number | undefined>(undefined);
  const loadingAbort = useRef<AbortController | null>(null);
  const working = useRef(false);
  function setReading(value: boolean) {
    working.current = value;
    if (value) onFileWork?.();
    showReading(value);
  }
  /** Start the delayed popup for one example load; the delay hides warm switches. */
  function beginLoading(label: string): AbortController {
    const controller = new AbortController();
    loadingAbort.current = controller;
    loadingProgress.current = { label, stage: "document" };
    loadingShown.current = false;
    window.clearTimeout(loadingTimer.current);
    loadingTimer.current = window.setTimeout(() => {
      if (loadingAbort.current !== controller || !loadingProgress.current) return;
      loadingShown.current = true;
      showLoading(true);
      setLoading(loadingProgress.current);
    }, 180);
    return controller;
  }
  function updateLoading(patch: Partial<LoadingState>) {
    const current = loadingProgress.current;
    if (!current) return;
    const next = { ...current, ...patch };
    loadingProgress.current = next;
    if (loadingShown.current) setLoading(next);
  }
  function finishLoading(controller: AbortController) {
    if (loadingAbort.current && loadingAbort.current !== controller) return;
    window.clearTimeout(loadingTimer.current);
    loadingShown.current = false;
    showLoading(false);
    loadingAbort.current = null;
    loadingProgress.current = null;
    setLoading(null);
  }
  function cancelLoading() {
    const controller = loadingAbort.current;
    if (!controller) return;
    controller.abort();
    finishLoading(controller);
  }
  function abortIfRequested(signal: AbortSignal) {
    if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  const [folder, setFolder] = useState(project.folder);
  const [atlasOpen, showAtlas] = useState(false);
  const [viewerOpen, showViewer] = useState(false);
  // The atlas viewer writes through the shared document store like every other
  // panel. Both depth counters live here so the undo and redo buttons stay
  // honest without a second history, and every change republishes this file so
  // the viewer re-reads the snapshot and keeps its selection.
  const atlasHistory = useRef({ undo: 0, redo: 0 });
  // Textures map before the last atlas write, so an asset rename can move the
  // browser binding to the new id without re-reading unchanged bytes.
  const atlasTextures = useRef<Readonly<Record<string, string>>>(
    session.snapshot().document.textures ?? {},
  );
  const [atlasHistoryState, setAtlasHistoryState] = useState({
    undo: false,
    redo: false,
  });
  // A new project starts from its own textures; no rename crosses projects.
  useEffect(() => {
    atlasTextures.current = session.snapshot().document.textures ?? {};
  }, [session]);
  const atlasEditApi = useMemo<AtlasViewerEdit>(() => {
    const sync = () =>
      setAtlasHistoryState({
        undo: atlasHistory.current.undo > 0,
        redo: atlasHistory.current.redo > 0,
      });
    const publish = () => {
      const next = session.snapshot().document.textures ?? {};
      adoptAssetRenames(registry, atlasTextures.current, next);
      atlasTextures.current = next;
    };
    return {
      apply(command: Command) {
        try {
          session.apply(session.revision, command);
        } catch (failure) {
          return {
            ok: false as const,
            message: failure instanceof Error ? failure.message : String(failure),
          };
        }
        atlasHistory.current.undo += 1;
        atlasHistory.current.redo = 0;
        publish();
        sync();
        return { ok: true as const };
      },
      undo() {
        try {
          session.undo(session.revision);
        } catch {
          atlasHistory.current.undo = 0;
          sync();
          return;
        }
        atlasHistory.current.undo = Math.max(0, atlasHistory.current.undo - 1);
        atlasHistory.current.redo += 1;
        publish();
        sync();
      },
      redo() {
        try {
          session.redo(session.revision);
        } catch {
          atlasHistory.current.redo = 0;
          sync();
          return;
        }
        atlasHistory.current.redo = Math.max(0, atlasHistory.current.redo - 1);
        atlasHistory.current.undo += 1;
        publish();
        sync();
      },
      get canUndo() {
        return atlasHistoryState.undo;
      },
      get canRedo() {
        return atlasHistoryState.redo;
      },
    };
  }, [session, atlasHistoryState]);

  /**
   * Declaration records a suggestion batch staged in this session.
   *
   * A record is a project file, not a document revision, so staging it writes
   * nothing to disk and touches no history: the normal save and the ZIP export
   * carry it beside the document, exactly like a record the project opened
   * with. The opened records stay authoritative for every path not staged.
   */
  const [stagedRecords, setStagedRecords] = useState<readonly DeclarationFile[]>([]);
  const projectRecordFiles = useMemo(
    () => mergeRecords(project.records ?? [], stagedRecords),
    [project.records, stagedRecords],
  );
  // Staged declarations belong to the project they were authored in, so a
  // different project starts with its own record bytes only.
  useEffect(() => {
    setStagedRecords([]);
  }, [project.session]);
  /**
   * Stage accepted regions as unplaced declarations in the project record.
   *
   * The record the project already carries is merged, never replaced, so its
   * unknown members and existing declarations survive byte-exact while the new
   * rows are appended. The callback answers with the record it staged, so the
   * viewer can name the path and offer the download fallback.
   */
  function declareAtlasRegions(
    rows: readonly DeclarationRow[],
    page: { readonly width: number; readonly height: number },
  ):
    | { ok: true; path: string; text: string; added: number }
    | { ok: false; message: string } {
    const path = declarationPath(filename);
    const existing =
      projectRecordFiles.find((file) => file.path === path) ?? null;
    try {
      const record = declarationRecord(
        rows,
        {
          image: atlasNames(filename).imageName,
          width: page.width,
          height: page.height,
        },
        existing,
      );
      setStagedRecords((previous) => withStaged(previous, record));
      return { ok: true, path: record.path, text: record.text, added: record.added.length };
    } catch (failure) {
      return {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      };
    }
  }

  const folderInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const stamp = () => ({
    revision: session.revision,
    generation: registry.generation,
  });
  const pending = useRef<ReturnType<typeof stamp> | null>(null);
  useEffect(() => {
    function cancel() {
      pending.current = null;
    }
    const inputs = [picker.current, folderInput.current, zipInput.current];
    inputs.forEach((input) => input?.addEventListener("cancel", cancel));
    return () =>
      inputs.forEach((input) => input?.removeEventListener("cancel", cancel));
  }, []);
  function choose(input: HTMLInputElement | null) {
    onFileWork?.();
    pending.current = stamp();
    input?.click();
  }
  function picked() {
    const base = pending.current ?? stamp();
    pending.current = null;
    return base;
  }
  function current(base: ReturnType<typeof stamp>) {
    return (
      picker.current?.isConnected &&
      base.revision === session.revision &&
      base.generation === registry.generation
    );
  }
  const unsaved = useRef(dirty);
  useLayoutEffect(() => {
    unsaved.current = dirty;
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function confirmDiscard(filename: string) {
    // Bound artwork is project data, not a local edit: a bundled example, a
    // portable folder and the default demo carry their own images, and opening
    // another project rebinds its own. Only an unsaved change can be lost, so
    // only an unsaved change asks, while the sentence still names the bindings
    // that will be replaced.
    const bound = registry.ids().length > 0;
    return !unsaved.current || window.confirm(
      (bound ? "Local image bindings will be cleared. " : "") +
        (unsaved.current ? "Discard unsaved changes and open " : "Open ") +
        `${filename}?`,
    );
  }
  const busy = () => working.current || pending.current !== null;
  useImperativeHandle(portableGuard, () => ({
    busy,
    async confirmOpen() {
      const base = stamp();
      await recovery.flush();
      return !!current(base) && !busy() && !registry.loading && confirmDiscard("animator.ron");
    },
  }));

  async function open(
    source?: File | string | RecoveryDraft | OpenPortable,
    base = stamp(),
  ) {
    if (reading || working.current) return;
    const example = typeof source === "string";
    const file = source instanceof File ? source : undefined;
    const draft =
      source && typeof source === "object" && !(source instanceof File)
        ? source
        : undefined;
    const filename =
      typeof source === "function"
        ? "animator.ron"
        : example
          ? `${source}.ron`
          : (draft?.project_label ?? file?.name ?? "Untitled.json");
    // Ask before the work starts for an example; its popup must not sit behind
    // a browser confirmation. Other sources keep their existing check.
    if (example && !confirmDiscard(filename)) return;
    setReading(true);
    const controller = example ? beginLoading(exampleLabel(source)) : null;
    if (controller)
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    let candidate: AnimatorSession | undefined;
    let images: ImageAssets | undefined;
    try {
      if (controller) {
        abortIfRequested(controller.signal);
        updateLoading({ stage: "document" });
      }
      const extension =
        draft?.format ?? filename.split(".").pop()?.toLowerCase();
      if (extension !== "ron" && extension !== "json" && extension !== "psd")
        throw new Error("Choose a .psd, .ron or .json project.");
      // A PSD becomes a new rig built by the layer importer; it reads its own
      // raster layers and needs no project source.
      const imported = extension === "psd" && file ? await readPsdProject(file) : undefined;
      const portable =
        imported || typeof source !== "function" ? undefined : await source();
      const text = imported
        ? imported.text
        : portable
          ? await portable.source.readDocumentText()
          : example
            ? await loadBundledCharacterText(source)
            : (draft?.text ??
              (file ? await file.text() : JSON.stringify(newRig())));
      if (text === undefined)
        throw new Error("This example pack is not available in this build.");
      if (controller) {
        abortIfRequested(controller.signal);
        updateLoading({ stage: "rig" });
      }
      candidate = await createAnimatorSession();
      candidate.load(text, extension === "ron" ? "ron" : "json");
      // Do not touch the live store (including undo/redo) until the new rig samples.
      const { document } = candidate.snapshot();
      const initialClip =
        example && document.clips.some((clip) => clip.id === "idle")
          ? "idle"
          : document.clips[0]?.id;
      candidate.sample({
        clip: initialClip ?? null,
        skin: document.default_skin,
        pose: null,
        time_s: 0,
      });
      // Portable sources own their images. A loose file or a draft can only
      // resolve its declared textures against the example pack its own skin ids
      // identify. A rig drawn from procedural shapes declares no `textures` map,
      // so it opens with an empty registry and nothing to bind; only a document
      // that asks for art reads a pack.
      let characterId: string | undefined;
      if (controller) {
        abortIfRequested(controller.signal);
        updateLoading({
          stage: "images",
          completed: 0,
          total: documentImageIds(document).length,
        });
      }
      if (imported) {
        // The importer already decoded one registry for exactly these layers.
        images = imported.images;
      } else if (portable) {
        images = await readImages(portable.source, document.textures ?? {});
      } else {
        const id = example ? source : packCharacterOfDocument(document);
        if (id && hasBundledCharacter(id)) {
          characterId = id;
          if (Object.keys(document.textures ?? {}).length)
            images = await createBundledPackAssets(document, id, {
              strict: example,
              signal: controller?.signal,
              onProgress: (completed, total) =>
                updateLoading({ stage: "images", completed, total }),
            });
        } else if (!example && hasBundledCharacter(draft?.character_id)) {
          // A recovered draft keeps its pack id even when the rig needs no art.
          characterId = draft?.character_id ?? undefined;
        }
      }
      // A licensed project keeps its terms beside its document: a portable
      // source supplies its own bytes and an example pack supplies the text it
      // was offered with. A project without a licence stays undefined.
      if (controller) {
        abortIfRequested(controller.signal);
        updateLoading({ stage: "finish" });
      }
      const license = portable
        ? await projectLicense(portable.source)
        : await exampleLicense(characterId);
      const records = portable
        ? await projectRecords(portable.source)
        : undefined;
      // The saved records are only described: their bytes stay untouched and
      // the document learns nothing, so reopening a folder or a package never
      // imports a sidecar, invents a placement or asks to reimport.
      const atlasRecords = records
        ? savedAtlasRecords(
            records,
            document.textures ?? {},
            readLockedAssets(document),
          )
        : undefined;
      await recovery.flush();
      // A remote replacement can remount us while the file is being read.
      if (!picker.current?.isConnected) return;
      if (!current(base)) {
        report("Project changed while opening. Choose the file again.");
        return;
      }
      // Example confirmation already ran before reading; other sources check here.
      if (!example && !confirmDiscard(filename)) return;
      if (controller) abortIfRequested(controller.signal);
      if (example) {
        recordActivity({
          key: "exampleOpened",
          severity: "success",
          params: { name: exampleLabel(source) },
        });
      } else if (!source || imported) {
        recordActivity({ key: "projectCreated", severity: "info" });
      } else {
        recordActivity({
          key: "projectOpened",
          severity: "info",
          params: { name: filename },
        });
      }
      opened({
        session: candidate,
        filename,
        characterId,
        license,
        records,
        atlasRecords,
        folder: portable?.folder,
        fresh: !source || !!draft || !!imported,
        initialClip,
        images,
        notice: imported?.summary,
      });
      candidate = undefined;
      images = undefined;
    } catch (error) {
      if (
        picker.current?.isConnected &&
        !(error instanceof DOMException && error.name === "AbortError")
      )
        report(`Cannot open ${filename}: ${String(error)}`);
    } finally {
      images?.dispose();
      candidate?.dispose();
      if (controller) finishLoading(controller);
      setReading(false);
    }
  }

  async function save(packageZip: boolean, as = false) {
    if (reading) return;
    const base = stamp();
    const check = () => {
      if (!current(base))
        throw new Error("Project changed while saving. Save again.");
    };
    setReading(true);
    try {
      let target: Folder | undefined;
      if (!packageZip) {
        target =
          (!as && folder) || (await directoryPicker()?.({ mode: "readwrite" }));
        if (!target)
          throw new Error(
            "Folder writing is unavailable. Use Export Package ZIP instead.",
          );
        await ensureWritePermission(target);
        check();
      }
      const plan = await prepareWrite(
        session,
        registry,
        project.license,
        projectRecordFiles,
      );
      check();
      if (target) {
        await writeProjectDirectory(target, plan, {
          confirm: async (paths) =>
            !!current(base) &&
            window.confirm(
              `Replace ${paths.length} existing file(s) in “${target.name}”?\n` +
                paths.slice(0, 6).join("\n") +
                (paths.length > 6 ? "\n…" : ""),
            ),
        });
        check();
        setFolder(target);
      } else {
        downloadBlob(
          filename.replace(/\.(ron|json|psd)$/i, "") + ".zip",
          buildProjectZip(plan),
        );
      }
      saved(true);
      report("");
    } catch (error) {
      if (
        !picker.current?.isConnected ||
        (error instanceof DOMException && error.name === "AbortError")
      )
        return;
      if (
        isPortableIoError(error) &&
        error.code === "confirm_declined" &&
        current(base)
      )
        return;
      report(`Cannot save project: ${String(error)}`);
    } finally {
      setReading(false);
    }
  }

  /**
   * Why a loose download cannot represent the document truthfully, or `null`.
   * A loose save writes only the document, so a replacement whose bytes have a
   * different format than its declared path leaves that path stale until a
   * folder or package write allocates a matching one.
   */
  async function looseStalePaths(): Promise<string[] | null> {
    const declared = session.snapshot().document.textures ?? {};
    const stale: string[] = [];
    for (const id of registry.ids()) {
      const path = declared[id];
      const file = registry.file(id);
      if (!path || !file) continue;
      const kind = await fileImageKind(file);
      if (kind && !path.endsWith(textureSuffix(kind)))
        stale.push(`${id} holds ${kind.toUpperCase()} bytes but the document names ${path}`);
    }
    return stale.length ? stale.sort() : null;
  }

  async function download(format: "ron" | "json") {
    try {
      const stale = await looseStalePaths();
      if (
        stale &&
        !window.confirm(
          `Save ${format.toUpperCase()} writes only the document, so these replacement image bytes are left out and their paths stay stale: ${stale.slice(0, 3).join("; ")}${stale.length > 3 ? "; …" : ""}. Use Project → Export Package ZIP or Save Project to write the images with matching paths. Save the document anyway?`,
        )
      )
        return;
      const { document } = session.export(format);
      downloadBlob(
        filename.replace(/\.(ron|json|psd)$/i, "") + "." + format,
        new Blob([document], {
          type:
            format === "json" ? "application/json" : "text/plain;charset=utf-8",
        }),
      );
      saved(false);
      report("");
    } catch (error) {
      report(`Cannot save: ${String(error)}`);
    }
  }

  return (
    <div className="projectWithHelp">
      <div className="project">
        <ProjectMenu
          busy={reading}
          folder={folder?.name}
          openFolder={() => {
            const pick = directoryPicker();
            if (!pick) return choose(folderInput.current);
            void open(async () => {
              const folder = await pick({ mode: "read" });
              return { folder, source: await openProjectDirectory(folder) };
            });
          }}
          openZip={() => choose(zipInput.current)}
          importPsd={() => choose(picker.current)}
          saveFolder={(as) => void save(false, as)}
          exportZip={() => void save(true)}
          packAtlas={() => showAtlas(true)}
          inspectAtlas={() => showViewer(true)}
        />
        <input
          hidden
          ref={folderInput}
          type="file"
          aria-label="Project folder"
          {...{ webkitdirectory: "" }}
          multiple
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (files.length)
              void open(
                async () => ({ source: await openProjectFileList(files) }),
                picked(),
              );
          }}
        />
        <input
          hidden
          ref={zipInput}
          type="file"
          aria-label="Project package"
          accept=".zip"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file)
              void open(
                async () => ({ source: await openProjectZip(file) }),
                picked(),
              );
          }}
        />
        <input
          hidden
          ref={picker}
          type="file"
          aria-label="Project file"
          accept=".json,.ron,.psd"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void open(file, picked());
          }}
        />
        <button
          disabled={reading}
          aria-label="New project"
          onClick={() => void open()}
        >
          <FilePlus size={15} /> New
        </button>
        <button disabled={reading} onClick={() => choose(picker.current)}>
          <FolderOpen size={15} />
          Open
        </button>
        <CharacterPicker disabled={reading} onOpen={open} />
        {(["ron", "json"] as const).map((format) => (
          <button
            key={format}
            disabled={reading}
            onClick={() => void download(format)}
          >
            <Download size={14} />
            Save {format.toUpperCase()}
          </button>
        ))}
      </div>
      {atlasOpen && (
        <AtlasDialog
          images={registry}
          textures={session.snapshot().document.textures ?? {}}
          filename={filename}
          close={() => showAtlas(false)}
        />
      )}
      {viewerOpen && (
        <AtlasViewer
          images={registry}
          textures={session.snapshot().document.textures ?? {}}
          document={session.snapshot().document}
          filename={filename}
          selectedBone={selected}
          skin={skin}
          selectBone={select}
          onHighlight={onAtlasHighlight}
          records={project.atlasRecords ?? []}
          close={() => {
            onAtlasHighlight?.(null);
            showViewer(false);
          }}
          edit={atlasEditApi}
          declare={declareAtlasRegions}
        />
      )}
      <Recovery
        recovery={recovery}
        disabled={reading}
        restore={open}
        pause={pauseForHelp}
      />
      {video}
      <Help
        pause={pauseForHelp}
        onOpenOrbit={
          hasBundledCharacter("orbit") ? () => void open("orbit") : undefined
        }
      />
      <Shortcuts pause={pauseForHelp} />
      {loadingVisible && loading && (
        <ProjectLoading state={loading} onCancel={cancelLoading} />
      )}
    </div>
  );
}
