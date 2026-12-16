import type { ImageAssets } from "../imageAssets";
import { buildProjectZip, validateAssetId } from "../portable/io";
import { prepareWrite } from "../projectUi/transfer";
import type { AnimatorSession } from "../session";
import type { BridgeToolResult } from "./client";
import { imageFile, imageLimit, packageLimit, stageProject, textureLimit, withBinding } from "./assetsMedia";

export type AssetView = {
  session: AnimatorSession;
  images: ImageAssets;
  // Monotonic, including local ghost selections and pending local image work.
  epoch: number;
};
export type AssetHost = {
  current(): AssetView;
  confirmOpen(): Promise<boolean>;
  open(project: Awaited<ReturnType<typeof stageProject>>): void;
  replaceImages(images: ImageAssets): void;
  reference(file?: File): void;
};

const chunk = 768 * 1024;
const ttl = 120_000;
type Stamp = AssetView & { revision: number; generation: number; token: string };
type Transfer = {
  id: string;
  base: Stamp;
  kind: "export" | "import" | "bind" | "reference";
  mime: string;
  asset?: string;
  bytes: Uint8Array<ArrayBuffer>;
  offset: number;
  expires: number;
};

function encode(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

function decode(data: unknown) {
  if (typeof data !== "string" || !data.length || data.length > chunk * 4 / 3)
    throw Error("Invalid chunk length");
  const text = atob(data);
  if (btoa(text) !== data) throw Error("Expected canonical base64");
  return Uint8Array.from(text, c => c.charCodeAt(0));
}

function fields(args: Record<string, unknown>, ...keys: string[]) {
  if (Object.keys(args).length !== keys.length + 1 || keys.some(k => !Object.hasOwn(args, k)))
    throw Error("Missing or unexpected argument");
}

/** One owner per authenticated bridge connection. Never reuse transfers on reconnect. */
export function createAssets(host: AssetHost) {
  let stamp: Stamp | undefined;
  let transfer: Transfer | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false, busy = false;

  function drop() {
    clearTimeout(timer);
    transfer = undefined;
  }
  function check(base: Stamp) {
    if (closed) throw Error("Disconnected");
    const view = host.current();
    if (view.session !== base.session || view.images !== base.images || view.epoch !== base.epoch ||
        view.session.revision !== base.revision || view.images.generation !== base.generation) {
      drop();
      stamp = undefined;
      throw Error("Stale asset state; list again");
    }
  }
  function begin(info: Omit<Transfer, "id" | "expires" | "offset">) {
    const id = crypto.randomUUID();
    transfer = { ...info, id, expires: performance.now() + ttl, offset: 0 };
    timer = setTimeout(drop, ttl);
    return { transfer: id, size: info.bytes.length, chunk, ttl_ms: ttl, mime: info.mime };
  }
  async function execute(args: Record<string, unknown>) {
    const { action } = args;
    if (action === "list") {
      fields(args);
      const view = host.current();
      const { session, images } = view;
      const revision = session.revision, generation = images.generation;
      if (!stamp || stamp.session !== session || stamp.images !== images || stamp.epoch !== view.epoch ||
          stamp.revision !== revision || stamp.generation !== generation) {
        drop();
        stamp = { ...view, revision, generation, token: crypto.randomUUID() };
      }
      const declared = Object.keys(session.snapshot().document.textures ?? {});
      const ids = new Set([...declared, ...images.ids()]);
      if (ids.size > 4096) throw Error("Texture list limit exceeded");
      return { revision, state: stamp.token, textures: [...ids].sort().map(asset => {
        const file = images.file(asset);
        return { asset, bound: !!file, size: file?.size, mime: file?.type.slice(0, 64) };
      }) };
    }
    if (transfer && performance.now() >= transfer.expires) drop();
    if (action === "read" || action === "write" || action === "cancel" || action === "finish") {
      const t = transfer;
      if (!t || t.id !== args.transfer) throw Error("Unknown or expired transfer");
      if (action === "cancel") {
        fields(args, "transfer");
        drop();
        return { cancelled: true };
      }
      const guard = () => {
        check(t.base);
        if (transfer !== t || performance.now() >= t.expires) throw Error("Transfer expired");
      };
      guard();
      if (action === "read" || action === "write") {
        fields(args, "transfer", "offset", ...(action === "write" ? ["data"] : []));
        if (args.offset !== t.offset || t.offset >= t.bytes.length || (action === "read") !== (t.kind === "export"))
          throw Error("Unexpected direction or offset");
        if (action === "read") {
          const bytes = t.bytes.subarray(t.offset, t.offset + chunk);
          t.offset += bytes.length;
          const done = t.offset === t.bytes.length;
          if (done) drop();
          return { data: encode(bytes), offset: t.offset, done };
        }
        const bytes = decode(args.data);
        if (bytes.length > t.bytes.length - t.offset) throw Error("Upload overflow");
        t.bytes.set(bytes, t.offset);
        t.offset += bytes.length;
        return { offset: t.offset };
      }
      fields(args, "transfer");
      if (t.kind === "export" || t.offset !== t.bytes.length) throw Error("Incomplete upload");
      try {
        if (t.kind === "import") {
          const project = await stageProject(t.bytes, guard);
          try {
            guard();
            if (await host.confirmOpen() !== true) throw Error("Open declined");
            guard();
            host.open(project);
          } catch (error) {
            project.images.dispose();
            project.session.dispose();
            throw error;
          }
        } else {
          const file = imageFile(t.bytes, t.mime);
          if (t.kind === "reference") {
            const bitmap = await createImageBitmap(file);
            bitmap.close();
            guard();
            host.reference(file);
          } else {
            const next = await withBinding(t.base.images, t.asset!, file, guard);
            try {
              guard();
              host.replaceImages(next);
            } catch (error) {
              next.dispose();
              throw error;
            }
          }
        }
        stamp = undefined;
        return { applied: true };
      } finally {
        drop();
      }
    }
    const base = stamp;
    if (!base || args.state !== base.token || args.revision !== base.revision)
      throw Error("Expected current state and revision from list");
    check(base);
    if (transfer) throw Error("Finish or cancel the active transfer");
    if (action === "unbind" || action === "clear_reference") {
      fields(args, "state", "revision", ...(action === "unbind" ? ["asset"] : []));
      if (action === "unbind") {
        const id = validateAssetId(args.asset);
        if (!base.images.file(id)) throw Error("Texture not bound");
        base.images.clear(id);
      } else host.reference();
      stamp = undefined;
      return { applied: true };
    }
    if (action === "export") {
      fields(args, "state", "revision");
      const ids = base.images.ids();
      if (ids.length > textureLimit || ids.some(id => (base.images.file(id)?.size ?? 0) > imageLimit) ||
          ids.reduce((sum, id) => sum + (base.images.file(id)?.size ?? 0), 0) > packageLimit)
        throw Error("Package texture limit exceeded");
      const plan = await prepareWrite(base.session, base.images);
      check(base);
      if (plan.totalBytes > packageLimit) throw Error("Package too large");
      const zip = buildProjectZip(plan);
      if (zip.size > packageLimit) throw Error("Package too large");
      const bytes = new Uint8Array(await zip.arrayBuffer());
      check(base);
      return begin({ base, kind: action, mime: "application/zip", bytes });
    }
    if (action !== "import" && action !== "bind" && action !== "reference") throw Error("Unknown action");
    fields(args, "state", "revision", "mime", "size", ...(action === "bind" ? ["asset"] : []));
    const { size, mime } = args;
    const zip = action === "import";
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > (zip ? packageLimit : imageLimit))
      throw Error("Invalid upload size");
    if (typeof mime !== "string" || (zip ? mime !== "application/zip" : !["image/png", "image/webp"].includes(mime)))
      throw Error("Unsupported MIME");
    const asset = action === "bind" ? validateAssetId(args.asset) : undefined;
    if (asset && base.images.ids().length + Number(!base.images.file(asset)) > textureLimit)
      throw Error("Too many bindings");
    return begin({ base, kind: action, asset, mime, bytes: new Uint8Array(size) });
  }
  return {
    async call(args: unknown): Promise<BridgeToolResult> {
      const result = (value: unknown, isError = false): BridgeToolResult => ({
        content: [{ type: "text", text: JSON.stringify(value) }], isError,
      });
      if (busy || closed) return result({ error: closed ? "Disconnected" : "Busy" }, true);
      busy = true;
      try {
        if (!args || typeof args !== "object" || Array.isArray(args) || !Object.hasOwn(args, "action"))
          throw Error("Expected action object");
        return result(await execute(args as Record<string, unknown>));
      } catch (error) {
        return result({ error: error instanceof Error ? error.message.slice(0, 256) : "Asset operation failed" }, true);
      } finally {
        busy = false;
      }
    },
    close() { closed = true; stamp = undefined; drop(); },
  };
}
