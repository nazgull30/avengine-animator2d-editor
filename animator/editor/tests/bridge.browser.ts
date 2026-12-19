import {
  createAnimatorSession,
  type AnimatorSession,
} from "../src/session/index";
import {
  BrowserMcpBridgeClient,
  type BridgeChangeEvent,
  type BridgeConnectionStatus,
  type BridgePreviewRequest,
} from "../src/bridge/index";
import { CheckpointStore } from "../src/bridge/checkpoint";

type GuardRecord = {
  format: string;
  contentLength: number;
  revision: number;
};

let session: AnimatorSession | null = null;
let client: BrowserMcpBridgeClient | null = null;
let dirty = false;
let guardMode: "reject-dirty" | "allow" = "reject-dirty";
let statuses: BridgeConnectionStatus[] = [];
let changes: BridgeChangeEvent[] = [];
// One namespace per started session, matching the mounted editor's store.
let checkpoints = new CheckpointStore();
let guardRequests: GuardRecord[] = [];
let previewRequests: BridgePreviewRequest[] = [];
let previewMode: "ok" | "throw" | "invalid" | "nonpng" | "oversize" = "ok";

function syntheticPreview(mode: typeof previewMode): string {
  if (mode === "throw") throw Error("synthetic preview failure");
  if (mode === "invalid") return "not base64!";
  if (mode === "nonpng") return "aGVsbG8=";
  if (mode === "oversize") {
    return "iVBORw0KGg" + "A".repeat(9 * 1024 * 1024 + 2);
  }
  return "iVBORw0KGgo=";
}

function requireSession(): AnimatorSession {
  if (!session) throw Error("browser bridge session is not started");
  return session;
}

function sampleForearm(): number | null {
  const current = session;
  if (!current || current.disposed) return null;
  try {
    if (!current.loaded) return null;
    const sample = current.sample({
      clip: "wave",
      pose: null,
      skin: "orbit",
      time_s: 0.75,
    });
    return (
      sample.nodes.find((node) => node.id === "forearm.R")?.local.rotation_rad ??
      null
    );
  } catch {
    return null;
  }
}

function state() {
  const current = session;
  return {
    revision: current && !current.disposed ? current.revision : null,
    loaded: current && !current.disposed ? current.loaded : false,
    disposed: current ? current.disposed : true,
    value: sampleForearm(),
    dirty,
    guardMode,
    status: client ? client.status : null,
    url: client ? client.url : null,
    statuses: [...statuses],
    changes: [...changes],
    guardRequests: [...guardRequests],
    previewRequests: [...previewRequests],
    previewMode,
  };
}

export async function start(
  orbitText: string,
  port: number,
  secret: string,
  options: { preview?: boolean } = {},
) {
  if (client) await client.close();
  if (session) session.dispose();
  dirty = false;
  guardMode = "reject-dirty";
  statuses = [];
  changes = [];
  guardRequests = [];
  previewRequests = [];
  previewMode = "ok";
  checkpoints = new CheckpointStore();

  const active = await createAnimatorSession();
  const loadedRevision = active.loadJson(orbitText);
  if (loadedRevision !== 0) {
    throw Error(`fresh browser session loaded at ${loadedRevision}`);
  }
  session = active;
  client = new BrowserMcpBridgeClient({
    port,
    secret,
    getSession: () => session,
    getCheckpoints: () => checkpoints,
    onChange: (event) => {
      changes.push(event);
    },
    onConnectionStatus: (status) => {
      statuses.push(status);
    },
    guardOpen: (request) => {
      guardRequests.push({
        format: request.format,
        contentLength: request.content.length,
        revision: request.session.revision,
      });
      if (guardMode === "allow") return true;
      return !dirty;
    },
    ...(options.preview === false
      ? {}
      : {
          onPreview: async (request: BridgePreviewRequest) => {
            previewRequests.push(request);
            return syntheticPreview(previewMode);
          },
        }),
  });
  await client.connect();
  return state();
}

export function browserEdit(baseRevision: number, value: number) {
  const active = requireSession();
  const revision = active.setKeyframe(baseRevision, {
    clip: "wave",
    node: "forearm.R",
    channel: "rotation",
    time_s: 0.75,
    value,
    interpolation: { mode: "linear" },
  });
  dirty = true;
  return { revision, value: sampleForearm() };
}

export function setGuardMode(mode: "reject-dirty" | "allow") {
  guardMode = mode;
  return state();
}

export function setPreviewMode(
  mode: "ok" | "throw" | "invalid" | "nonpng" | "oversize",
) {
  previewMode = mode;
  return state();
}

export function getState() {
  return state();
}

export async function disconnect() {
  if (client) await client.close();
  return state();
}
