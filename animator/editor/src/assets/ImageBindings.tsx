import { useEffect, useReducer, useRef, useState } from "react";
import { ChevronDown, ImagePlus, Images, RefreshCw } from "lucide-react";
import type { AssetId, ImageAssets } from "../imageAssets";
import { importImageFile } from "../svgImport";
import "./bindings.css";

// Only the paths used by image bindings, not a document validator.
type Skin = {
  slots: readonly {
    attachments: readonly { kind: { kind: string; asset?: AssetId } }[];
  }[];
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

export type ImageBindingsProps = {
  images: ImageAssets;
  requiredIds: readonly AssetId[];
};

export function ImageBindings({ images, requiredIds }: ImageBindingsProps) {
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
  report,
}: {
  images: ImageAssets;
  id: AssetId;
  ids: readonly AssetId[];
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
   * One file replaces this binding. Several bind this asset and the following
   * ones in selection order, so a batch never reshuffles the remaining list.
   * Each file is tried independently: one bad entry keeps the other bindings
   * and leaves its own slot unchanged.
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
