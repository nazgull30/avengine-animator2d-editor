import { useEffect, useRef, useState } from "react";
import { Cable, Unplug } from "lucide-react";
import {
  BrowserMcpBridgeClient,
  type BridgeConnectionStatus,
  type BridgeChangeEvent,
} from "./bridge";
import {
  launched,
  manageConnection,
  type ConnectionState,
} from "./bridge/managed";
import type { AssetHost } from "./bridge/assets";
import type { CheckpointStore } from "./bridge/checkpoint";
import type { ImageAssets } from "./imageAssets";
import { renderPreview } from "./preview";
import type { AnimatorSession } from "./session";
import { executeView, type EditorView } from "./bridge/view";
import { screenshotFailure } from "./bridge/screenshot";
import { stageView, type Camera } from "./editorCamera";
import {
  createScreenshotHandler,
  MAX_BRIDGE_CAPTURE_SIDE,
  type ScreenshotHandler,
} from "./capture/bridge";
import { captureOverlayView, stageCapture } from "./capture/stageView";
import { captureOverlayDraws } from "./capture/overlay";
import { CaptureRequestError } from "./capture/request";
import type { CaptureHost } from "./capture/handler";
import { createPreviewHandler, type PreviewHandler } from "./capture/preview";

export type ActiveEditor = {
  session: AnimatorSession;
  images: ImageAssets;
  clip: string | null;
  skin: string;
  dirty: boolean;
  /** Renderer selected for the stage; `webgpu` also renders clean captures. */
  renderer: "webgpu";
  /** Camera the stage draws with, so a screenshot keeps zoom, pan and mirror. */
  camera: Camera;
  /** Document rig units per stage unit the camera multiplies. */
  pixelsPerUnit: number;
  /** Preview reflection currently applied to the stage. */
  mirrored: boolean;
  view: EditorView;
  assets: AssetHost;
  checkpoints: CheckpointStore;
  changed: (event: BridgeChangeEvent) => void;
};

// The transport outlives individual projects, but never owns their stores.
export function useConnection() {
  const active = useRef<ActiveEditor | null>(null);
  const client = useRef<BrowserMcpBridgeClient | null>(null);
  const [managed] = useState(launched);
  const [state, status] = useState<ConnectionState>("idle");
  const stop = useRef<(() => void) | null>(null);
  const enabled = useRef(managed);
  const previewHandler = useRef<PreviewHandler | null>(null);
  const screenshotHandler = useRef<ScreenshotHandler | null>(null);
  function close() {
    const old = client.current;
    client.current = null;
    old?.close();
    previewHandler.current?.close();
    screenshotHandler.current?.close();
    previewHandler.current = null;
    screenshotHandler.current = null;
  }
  function cancel() {
    stop.current?.();
    stop.current = null;
    close();
  }
  function disconnect() {
    enabled.current = false;
    cancel();
    status("disconnected");
  }
  function reconnect() {
    if (!managed) return;
    cancel();
    enabled.current = true;
    stop.current = manageConnection(status, open, close);
  }
  useEffect(() => {
    function resume() {
      if (enabled.current && !stop.current) reconnect();
    }
    function suspend() {
      cancel();
      status("disconnected");
    }
    resume();
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", resume);
      cancel();
    };
  }, []);
  function open(
    port: number,
    secret: string,
    update: (state: BridgeConnectionStatus["state"]) => void,
  ) {
    try {
      function assets() {
        if (client.current !== peer || !active.current) throw Error("No active editor");
        return active.current.assets;
      }
      // One capture host over the mounted editor: the document text, the
      // revision and the selected clip/skin are read per request, so an
      // unsaved edit reaches the next clean capture without reopening it.
      const capture: CaptureHost = {
        source() {
          const editor = active.current;
          if (!editor) return null;
          try {
            return {
              ron: editor.session.exportRon().document,
              assetOwner: editor.images,
              assetGeneration: editor.images.generation,
              assets: {
                ids: () => editor.images.ids(),
                file: (id) => editor.images.blob(id),
                // The stage already decoded these; a capture borrows the same
                // texels instead of decoding every blob a second time.
                decoded: (id) => editor.images.decoded(id),
              },
            };
          } catch {
            return null;
          }
        },
        revision: () => active.current?.session.revision ?? 0,
        current: () => ({
          clip: active.current?.clip ?? null,
          skin: active.current?.skin ?? "",
        }),
      };
      const preview = createPreviewHandler(capture);
      const screenshot = createScreenshotHandler(capture);
      previewHandler.current = preview;
      screenshotHandler.current = screenshot;
      const peer: BrowserMcpBridgeClient = new BrowserMcpBridgeClient({
        port,
        secret,
        getSession: () =>
          client.current === peer ? (active.current?.session ?? null) : null,
        getCheckpoints: () =>
          client.current === peer ? (active.current?.checkpoints ?? null) : null,
        // Setup previews rest pose but retains the selected library clip.
        getSelectedClip: () => active.current?.view.state.clip ?? null,
        guardOpen: ({ session }) => {
          const editor = active.current;
          return (
            editor?.session === session &&
            (!editor.dirty ||
              window.confirm(
                "Discard unsaved changes and open the project from MCP?",
              ))
          );
        },
        onChange: (event) => active.current?.changed(event),
        assetHost: {
          current: () => assets().current(),
          confirmOpen: () => assets().confirmOpen(),
          open: (project) => assets().open(project),
          replaceImages: (next) => assets().replaceImages(next),
          reference: (file) => assets().reference(file),
          applied: (revision) => assets().applied?.(revision),
        },
        onView: (args) => executeView(active.current!.session, args, () => active.current!.view),
        onPreview: async (request) => {
          const editor = active.current;
          if (!editor || client.current !== peer)
            throw Error("No active editor");
          const { session, images } = editor;
          const revision = session.revision;
          const canvas = () =>
            renderPreview(
              session,
              images,
              { clip: editor.clip, skin: editor.skin, node: editor.view.state.joint },
              request,
            );
          // Every preview request captures on the offscreen Rust renderer,
          // which seeks the named timestamps instead of reading a presented
          // stage. Bones and diagnostic overlays are painted by the capture
          // plan too, so a request that asks for them keeps the same route.
          const overlays =
            request.bones || (request.overlays?.length ?? 0) > 0;
          const png =
            !overlays
              ? await preview
                  .preview({
                    width: request.cell_width,
                    height: request.cell_height,
                    times_s: request.times_s,
                    columns: request.columns,
                    ...(request.clip === undefined ? {} : { clip: request.clip }),
                    ...(request.skin === undefined ? {} : { skin: request.skin }),
                  })
                  .then((captured) => captured.png)
                  // An unusable package, adapter or unsupported request falls
                  // back to the canvas preview instead of failing the tool.
                  .catch(canvas)
              : await canvas();
          // Remote open can reuse the same session and revision, but each
          // mounted project owns a fresh image collection.
          const current = active.current;
          if (
            client.current !== peer ||
            current?.session !== session ||
            current.images !== images ||
            session.revision !== revision ||
            (!request.clip && current.clip !== editor.clip) ||
            (!request.skin && current.skin !== editor.skin)
          )
            throw Error("Project changed during preview");
          return png;
        },
        onScreenshot: async (session, request) => {
          const editor = active.current;
          if (!editor || client.current !== peer) return null;
          if (!session.loaded) return null;
          // Every screenshot is rendered by the shared clean capture path from
          // the document text; the presented Rust canvas only supplies the
          // camera and device ratio the stage actually drew with. A missing
          // canvas is reported instead of silently copying a DOM surface.
          const stage = document.querySelector<HTMLCanvasElement>(
            '[data-renderer="webgpu"] canvas',
          );
          if (!stage) {
            return screenshotFailure(
              session.revision,
              "stage_unavailable",
              "A single visible editor stage is required.",
            );
          }
          // The screenshot takes the camera the stage actually drew with, so a
          // zoom, pan or mirror reaches the capture instead of being refitted.
          // The stage caps its device ratio to the renderer's texture limit, so
          // the ratio comes from the backing store it presented rather than
          // from the window's device ratio.
          const ratio =
            stage.clientWidth > 0 && stage.width > 0
              ? stage.width / stage.clientWidth
              : Math.min(globalThis.devicePixelRatio || 1, 2);
          const presented = stageView(
            editor.camera,
            editor.pixelsPerUnit,
            stage.clientWidth || 1,
            stage.clientHeight || 1,
            ratio,
            editor.mirrored,
          );
          const target = stageCapture(presented, MAX_BRIDGE_CAPTURE_SIDE);
          const wantsOverlay = request.bones || request.overlays.length > 0;
          if (
            !window.confirm(
              "Share the current stage with the connected MCP client? This includes visible project artwork and stage overlays, but not the reference backdrop or editor panels.",
            )
          ) {
            return screenshotFailure(
              session.revision,
              "permission_denied",
              "Stage screenshot was not approved.",
            );
          }
          const { view } = editor;
          const time_s = view.state.time_s;
          try {
            // Requested overlays are built from the capture's own seek and
            // camera, so they follow the frame the Rust pass renders rather
            // than the presented overlay layer.
            const overlay = wantsOverlay
              ? captureOverlayDraws(
                  {
                    session,
                    clip: editor.clip,
                    skin: editor.skin,
                    time_s,
                    selected: view.state.joint ?? "",
                    bones: request.bones,
                    overlays: request.overlays,
                    ...(request.node === undefined ? {} : { node: request.node }),
                  },
                  captureOverlayView(presented, target.factor),
                )
              : undefined;
            return await screenshot.screenshot({
              width: target.width,
              height: target.height,
              // The clean capture has no canvas to snapshot, so the playhead,
              // selection and revision are read here and named in the request.
              time_s,
              clip: editor.clip,
              skin: editor.skin,
              camera: target.camera,
              ...(overlay === undefined ? {} : { overlay }),
            });
          } catch (error) {
            // A requested overlay the capture cannot draw, or an unusable
            // package or adapter, is reported instead of returning a different
            // picture.
            const code =
              error instanceof CaptureRequestError ? error.code : "capture_failed";
            const message =
              error instanceof Error ? error.message : "Cannot draw the requested overlay.";
            return screenshotFailure(session.revision, code, message);
          }
        },
        onVideoExport: async (options, signal, progress) => {
          const editor = active.current;
          if (!editor || client.current !== peer)
            throw Error("No active editor");
          const { session, images } = editor;
          // The capture renderer is imported only when an export actually starts.
          const { exportSelectedVideo } = await import("./video/capture/select");
          return exportSelectedVideo({ session, images, options, signal, progress });
        },
        onConnectionStatus: ({ state }) => {
          if (client.current === peer) update(state);
        },
      });
      client.current = peer;
      void peer.connect().catch(() => {
        if (client.current !== peer) return;
        close();
        update("error");
      });
    } catch {
      update("error");
    }
  }
  function connect(port: number, secret: string) {
    if (managed) return;
    cancel();
    open(port, secret, status);
  }
  return { active, state, connect, disconnect, managed, reconnect };
}

export function Connection({
  state,
  connect,
  disconnect,
  managed,
  reconnect,
}: ReturnType<typeof useConnection>) {
  const port = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const online = state === "connected";
  const busy = state === "connecting" || state === "authenticating";
  const running = online || busy || state === "retrying";
  const label =
    state === "occupied"
      ? "In use in another tab"
      : state === "retrying"
        ? "Reconnecting…"
        : online
          ? "Connected"
          : busy
            ? "Connecting…"
            : state === "error"
              ? "Connection failed"
              : "Disconnected";
  function submit() {
    if (!port.current?.reportValidity() || !secret.current?.reportValidity())
      return;
    const value = secret.current.value;
    secret.current.value = "";
    connect(port.current.valueAsNumber, value);
  }
  return (
    <div className="connection" data-state={state}>
      <button
        popoverTarget="mcp-panel"
        title={`Local MCP · ${label}`}
        aria-label={`MCP · ${label}`}
      >
        <Cable size={15} /> MCP <i />
      </button>
      <div
        id="mcp-panel"
        popover="auto"
        onBeforeToggle={(event) => {
          if (event.newState === "closed" && secret.current)
            secret.current.value = "";
        }}
      >
        <h3>
          Local MCP <small role="status">{label}</small>
        </h3>
        {managed ? (
          <>
            <p>
              {online
                ? "Sharing this project and its undo history."
                : running
                  ? "Waiting for the local launcher."
                  : state === "occupied"
                    ? "Disconnect the other tab first."
                    : state === "error"
                      ? "Exclusive browser access unavailable."
                      : "Connect this tab to the local launcher."}
            </p>
            <button
              onClick={running ? disconnect : reconnect}
              onKeyDown={(event) => event.stopPropagation()}
            >
              {running ? <Unplug size={15} /> : <Cable size={15} />}
              {running ? "Disconnect" : "Reconnect"}
            </button>
          </>
        ) : online || busy ? (
          <>
            <p>
              {online
                ? "Sharing this project and its undo history."
                : "Waiting for the local server."}
            </p>
            <button onClick={disconnect}>
              <Unplug size={15} /> Disconnect
            </button>
          </>
        ) : (
          <>
            <p>
              Allow a trusted local server to read and edit the active project.
            </p>
            <label>
              127.0.0.1 :{" "}
              <input
                ref={port}
                aria-label="MCP port"
                type="number"
                min="1"
                max="65535"
                required
              />
            </label>
            <label>
              Secret{" "}
              <input
                ref={secret}
                aria-label="MCP secret"
                type="password"
                autoComplete="off"
                required
                onKeyDown={(e) => {
                  if (e.key === "Enter") submit();
                }}
              />
            </label>
            {state === "error" && (
              <p role="alert">Check the port, origin and secret.</p>
            )}
            <button onClick={submit}>Connect</button>
          </>
        )}
      </div>
    </div>
  );
}
