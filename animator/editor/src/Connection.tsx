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

export type ActiveEditor = {
  session: AnimatorSession;
  images: ImageAssets;
  clip: string | null;
  skin: string;
  dirty: boolean;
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
  function close() {
    const old = client.current;
    client.current = null;
    old?.close();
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
          const png = await renderPreview(
            session,
            images,
            { clip: editor.clip, skin: editor.skin, node: editor.view.state.joint },
            request,
          );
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
