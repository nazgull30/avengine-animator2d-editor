import type { ImageAssets, ImageRegion } from "../imageAssets";
import { readAlphaMask, MAX_CONVERT_COVERAGE } from "../imageAlpha";
import type { MeshArtworkRegion } from "../meshArtwork";
import { blockingMeshRegions, meshArtworkRegions } from "../meshArtwork";
import { buildProjectZip, validateAssetId } from "../portable/io";
import { prepareWrite } from "../projectUi/transfer";
import type { AnimatorSession, Command } from "../session";
import type { BridgeToolResult } from "./client";
import { imageFile, imageLimit, packageLimit, stageProject, textureLimit, withBinding } from "./assetsMedia";

export type AssetView = {
  session: AnimatorSession;
  images: ImageAssets;
  // Monotonic, including local ghost selections and pending local image work.
  epoch: number;
  // Terms the open project keeps beside its document; absent when unlicensed.
  license?: Uint8Array;
};
export type AssetHost = {
  current(): AssetView;
  confirmOpen(): Promise<boolean>;
  open(project: Awaited<ReturnType<typeof stageProject>>): void;
  replaceImages(images: ImageAssets): void;
  reference(file?: File): void;
  /** Optional refresh after a document edit made through this tool. */
  applied?(revision: number): void;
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

type LooseAttachment = {
  id?: unknown;
  kind?: {
    kind?: unknown;
    asset?: unknown;
    region?: unknown;
    vertices?: unknown;
    triangles?: unknown;
  };
};

// The editor's shared attachment union does not carry the mesh kind yet, so the
// conversion path reads only the fields it needs structurally. The last match
// wins, mirroring the document command's own search order.
function findAttachment(document: unknown, slot: string, attachment: string) {
  const skins = (document as { skins?: unknown } | null)?.skins;
  if (!Array.isArray(skins)) throw Error("Document has no skins");
  let found: LooseAttachment | undefined;
  for (const skin of skins) {
    const entries = (skin as { slots?: unknown } | null)?.slots;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if ((entry as { slot?: unknown } | null)?.slot !== slot) continue;
      const attachments = (entry as { attachments?: unknown } | null)?.attachments;
      if (!Array.isArray(attachments)) continue;
      for (const item of attachments)
        if ((item as LooseAttachment | null)?.id === attachment) found = item as LooseAttachment;
    }
  }
  return found;
}

/** Resolve the bound artwork and source region of one image attachment. */
function imageAttachment(document: unknown, slot: string, attachment: string) {
  const kind = findAttachment(document, slot, attachment)?.kind;
  if (!kind) throw Error(`Slot "${slot}" has no attachment "${attachment}"`);
  if (kind.kind !== "image") throw Error(`Attachment "${attachment}" is not an image attachment`);
  if (typeof kind.asset !== "string" || !kind.asset)
    throw Error(`Attachment "${attachment}" has no artwork`);
  const region = kind.region;
  return { asset: kind.asset, region: (region ?? null) as ImageRegion | null };
}

/** Stored geometry counts of the converted mesh attachment. */
function meshCounts(document: unknown, slot: string, attachment: string) {
  const kind = findAttachment(document, slot, attachment)?.kind;
  if (!kind || kind.kind !== "mesh") return undefined;
  if (!Array.isArray(kind.vertices) || !Array.isArray(kind.triangles)) return undefined;
  return { vertices: kind.vertices.length, triangles: kind.triangles.length };
}

/** Refuse a replacement image that cannot hold bound mesh artwork. */
function meshRegionRefusal(
  asset: string,
  width: number,
  height: number,
  blocked: readonly MeshArtworkRegion[],
) {
  const [first] = blocked;
  const sizes = [...new Set(blocked.map(({ region }) =>
    `${region[2]}×${region[3]} at ${region[0]},${region[1]}`))].join(", ");
  const count = blocked.length === 1 ? "mesh region" : `${blocked.length} mesh regions`;
  return `${asset}: the ${width}×${height} image cannot hold ${count} ${sizes} used by ${first.slot} / ${first.attachment}`;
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
          const image = imageFile(t.bytes, t.mime);
          if (t.kind === "reference") {
            const bitmap = await createImageBitmap(image.file);
            bitmap.close();
            guard();
            host.reference(image.file);
          } else {
            // A replacement must still hold every explicit mesh region that
            // samples this asset. The editor asks before publishing such an
            // image; the bridge has no approval channel, so it refuses and
            // keeps the previous texture, the document and the history intact.
            const regions = meshArtworkRegions(t.base.session.snapshot().document)[t.asset!];
            const blocked = blockingMeshRegions(regions, image.width, image.height);
            if (blocked.length)
              throw Error(meshRegionRefusal(t.asset!, image.width, image.height, blocked));
            const next = await withBinding(t.base.images, t.asset!, image.file, guard);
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
    if (action === "convert") {
      for (const key of Object.keys(args))
        if (!["action", "state", "revision", "slot", "attachment", "threshold", "grid_step"].includes(key))
          throw Error("Missing or unexpected argument");
      const slot = validateAssetId(args.slot, "slot");
      const attachment = validateAssetId(args.attachment, "attachment");
      const threshold = args.threshold;
      if (threshold !== undefined && (typeof threshold !== "number" || !Number.isFinite(threshold) ||
          threshold < 0 || threshold > 1))
        throw Error("threshold must be a finite number 0..1");
      const gridStep = args.grid_step;
      if (gridStep !== undefined && (typeof gridStep !== "number" || !Number.isSafeInteger(gridStep) ||
          gridStep < 1 || gridStep > 65535))
        throw Error("grid_step must be an integer 1..65535");
      const source = imageAttachment(base.session.snapshot().document, slot, attachment);
      const file = base.images.file(source.asset);
      if (!file) throw Error("Texture not bound");
      // The cap bounds the effective region, from the crop or the validated
      // header, so it is checked before the decoder, canvas, ImageData and
      // coverage grid allocate. Every await is followed by the stamp check, so
      // a swapped document or image registry cannot convert pixels that no
      // longer belong to the listed revision.
      const alpha = await readAlphaMask(file, source.region, () => check(base), MAX_CONVERT_COVERAGE);
      check(base);
      const command = {
        type: "convert_image_attachment_to_mesh",
        slot,
        attachment,
        alpha: {
          width: alpha.width,
          height: alpha.height,
          coverage: Array.from(alpha.coverage),
          ...(threshold === undefined ? {} : { threshold }),
          ...(gridStep === undefined ? {} : { grid_step: gridStep }),
        },
      };
      // `base.session.apply` re-checks the revision in the same atomic edit, so
      // a document change during extraction fails without a partial mesh.
      const revision = base.session.apply(base.revision, command as unknown as Command);
      const counts = meshCounts(base.session.snapshot().document, slot, attachment);
      if (!counts) throw Error("Conversion summary unavailable");
      stamp = undefined;
      host.applied?.(revision);
      return { revision, vertices: counts.vertices, triangles: counts.triangles };
    }
    if (action === "export") {
      fields(args, "state", "revision");
      const ids = base.images.ids();
      if (ids.length > textureLimit || ids.some(id => (base.images.file(id)?.size ?? 0) > imageLimit) ||
          ids.reduce((sum, id) => sum + (base.images.file(id)?.size ?? 0), 0) > packageLimit)
        throw Error("Package texture limit exceeded");
      const plan = await prepareWrite(base.session, base.images, base.license);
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
