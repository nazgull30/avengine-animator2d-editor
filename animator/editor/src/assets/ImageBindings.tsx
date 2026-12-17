import { useEffect, useReducer, useRef, useState } from "react";
import { ChevronDown, ImagePlus, Images, RefreshCw } from "lucide-react";
import type { AssetId, ImageAssets, ImageRegion } from "../imageAssets";
import { imageHeaderDimensions } from "../imageHeader";
import { importImageFile } from "../svgImport";
import "./bindings.css";

// Only the paths used by image bindings, not a document validator.
type Skin = {
  slots: readonly {
    slot?: string;
    attachments: readonly {
      id?: string;
      kind: {
        kind: string;
        asset?: AssetId;
        region?: ImageRegion | null;
      };
    }[];
  }[];
};

/** One mesh attachment that samples a pixel region of a bound image. */
export type MeshArtworkRegion = {
  slot: string;
  attachment: string;
  region: ImageRegion;
};

export function requiredImageIds(document: {
  skins: readonly Skin[];
}): AssetId[] {
  const ids = new Set<AssetId>();
  for (const skin of document.skins)
    for (const slot of skin.slots)
      for (const { kind } of slot.attachments)
        if ((kind.kind === "image" || kind.kind === "mesh" || kind.kind === "linked_mesh") && kind.asset) ids.add(kind.asset);
  return [...ids];
}

/**
 * Mesh and linked-mesh attachments grouped by the image asset they sample.
 * Only attachments with an explicit pixel region can become incompatible when
 * the image changes dimensions; a whole-image mesh keeps valid normalized UVs.
 */
export function meshArtworkRegions(document: {
  skins: readonly Skin[];
}): Record<AssetId, MeshArtworkRegion[]> {
  const grouped: Record<AssetId, MeshArtworkRegion[]> = {};
  for (const skin of document.skins)
    for (const slot of skin.slots)
      for (const attachment of slot.attachments) {
        const { kind } = attachment;
        if (
          (kind.kind !== "mesh" && kind.kind !== "linked_mesh") ||
          !kind.asset ||
          !kind.region
        )
          continue;
        const next: MeshArtworkRegion = {
          slot: slot.slot ?? "?",
          attachment: attachment.id ?? "?",
          region: kind.region,
        };
        const list = (grouped[kind.asset] ??= []);
        if (
          !list.some(
            (item) =>
              item.slot === next.slot &&
              item.attachment === next.attachment &&
              item.region === next.region,
          )
        )
          list.push(next);
      }
  return grouped;
}

function regionFits(region: ImageRegion, width: number, height: number) {
  return region[0] + region[2] <= width && region[1] + region[3] <= height;
}

export type ImageBindingsProps = {
  images: ImageAssets;
  requiredIds: readonly AssetId[];
  /** Mesh regions per asset, so a replacement can warn before it is applied. */
  meshArtwork?: Record<AssetId, readonly MeshArtworkRegion[]>;
};

export function ImageBindings({
  images,
  requiredIds,
  meshArtwork = {},
}: ImageBindingsProps) {
  const ids = [...new Set(requiredIds)];
  const [selection, select] = useState<AssetId>();
  const [batch, setBatch] = useState<string>();
  const id = selection && ids.includes(selection) ? selection : ids[0];
  const [, refresh] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    const unsubscribe = images.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, [images]);
  const bound = ids.filter((key) => images.file(key)).length;

  return (
    <section className="image-bindings" aria-label="Image bindings">
      <h3>
        <Images size={15} aria-hidden /> Images
        {id && (
          <span>
            {bound} / {ids.length} bound
          </span>
        )}
      </h3>
      {!id ? (
        <small>No image attachments in this document.</small>
      ) : (
        <>
          <div className="ib-select">
            <select
              aria-label="Asset ID"
              value={id}
              title={id}
              onChange={(event) => select(event.target.value)}
            >
              {ids.map((key) => (
                <option key={key} value={key}>
                  {key}
                  {images.file(key) ? "" : " · Missing"}
                </option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden />
          </div>
          <Binding
            key={id}
            images={images}
            id={id}
            ids={ids}
            mesh={meshArtwork}
            report={setBatch}
          />
          {batch && (
            <div role="alert" className="ib-batch">
              {batch}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Binding({
  images,
  id,
  ids,
  mesh,
  report,
}: {
  images: ImageAssets;
  id: AssetId;
  ids: readonly AssetId[];
  mesh: Record<AssetId, readonly MeshArtworkRegion[]>;
  report: (message: string | undefined) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [failure, setFailure] = useState<{ file?: File; message: string }>();
  const file = images.file(id);
  const result = images.resolve(id);
  const error =
    failure && failure.file === file
      ? failure.message
      : typeof result === "string" && result !== `${id}: missing image`
        ? result
        : null;

  /**
   * A new image that cannot hold a mesh's declared pixel region would leave
   * that attachment without artwork, so ask before publishing bytes. Cancel
   * keeps the previous image and changes no document field: UVs, weights,
   * topology and IDs are never rewritten here.
   */
  async function confirmArtwork(target: AssetId, source: File) {
    const regions = mesh[target];
    if (!regions?.length) return true;
    let dimensions: { width: number; height: number };
    try {
      dimensions = imageHeaderDimensions(
        new Uint8Array(await source.slice(0, 30).arrayBuffer()),
      );
    } catch {
      // Invalid bytes stay rejected by ImageAssets.load with its own message.
      return true;
    }
    const blocked = regions.filter(
      ({ region }) =>
        !regionFits(region, dimensions.width, dimensions.height),
    );
    if (!blocked.length) return true;
    const list = blocked
      .map(({ slot, attachment }) => `${slot} / ${attachment}`)
      .join(", ");
    const sizes = [
      ...new Set(
        blocked.map(
          ({ region }) =>
            `${region[2]}×${region[3]} at ${region[0]},${region[1]}`
        ),
      ),
    ].join(", ");
    const detail = `${blocked.length === 1 ? "mesh region" : "mesh regions"} ${sizes}`;
    return window.confirm(
      `${target}: the new ${dimensions.width}×${dimensions.height} image cannot hold the ${detail} used by ${list}. Mesh UVs, weights, topology and IDs stay unchanged; choose Cancel to keep the previous image.`
    );
  }

  /**
   * One file replaces this binding. Several bind this asset and the following
   * ones in selection order, so a batch never reshuffles the remaining list.
   * Each file is tried independently: one bad entry keeps the other bindings
   * and leaves its own slot unchanged. A cancelled mesh warning skips that
   * entry without touching the previous image or the document.
   */
  async function bind(files: FileList) {
    const list = Array.from(files);
    const start = ids.indexOf(id);
    const targets = ids.slice(start, start + list.length);
    if (targets.length === 0) {
      setFailure({ file, message: "No later image binding for another file." });
      return;
    }
    const failures: string[] = [];
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index];
      try {
        const source = await importImageFile(list[index]);
        if (!(await confirmArtwork(target, source))) continue;
        if (!(await images.load(target, source)))
          failures.push(`${target}: a newer image replaced this one.`);
      } catch (reason) {
        const message =
          reason instanceof Error ? reason.message : "Unable to load image.";
        failures.push(
          message.startsWith(`${target}:`)
            ? message
            : `${target}: ${message}`,
        );
        if (target === id) setFailure({ file, message });
      }
    }
    if (!failures.some((message) => message.startsWith(`${id}:`)))
      setFailure(undefined);
    const overflow = list.length - targets.length;
    const messages = [...failures];
    if (overflow)
      messages.push(
        `${overflow} extra file${overflow === 1 ? "" : "s"} ignored; there is no later image binding.`,
      );
    report(
      list.length > 1 && messages.length ? messages.join(" ") : undefined,
    );
  }

  return (
    <>
      <input
        hidden
        ref={input}
        type="file"
        accept="image/png,image/webp,image/svg+xml,.png,.webp,.svg"
        multiple
        onChange={({ currentTarget }) => {
          if (currentTarget.files?.length) void bind(currentTarget.files);
          currentTarget.value = "";
        }}
      />
      <button
        type="button"
        className="ib-drop"
        data-dragging={dragging}
        onClick={() => input.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setDragging(false);
          void bind(event.dataTransfer.files);
        }}
      >
        <span>
          {file ? <RefreshCw size={15} /> : <ImagePlus size={16} />}
          {file ? "Replace image" : "Choose image"}
        </span>
        <small>or drop PNG, WebP or SVG files</small>
      </button>
      <div role="status" className="ib-status" data-bound={!!file}>
        <span>{file ? "Bound" : "Missing"}</span>
        {file && <bdi title={file.name}>{file.name}</bdi>}
      </div>
      {error && (
        <div role="alert">
          {error}
          {file && ". Previous image kept."}
        </div>
      )}
    </>
  );
}
