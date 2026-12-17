import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { AtlasError } from "../atlas";
import type { ImageAssets } from "../imageAssets";
import { atlasNames, planProjectAtlas, renderAtlas } from "./atlas";
import { downloadBlob } from "./transfer";
import "./atlas.css";

function problem(error: unknown) {
  if (error instanceof AtlasError)
    return error.issues.map((issue) => issue.detail).join(" ");
  return String(error);
}

/**
 * Shows the planned sheet before writing anything. The two downloads are the
 * sheet and its JSON region map; the open document is never modified.
 */
export function AtlasDialog({
  images,
  textures,
  filename,
  close,
}: {
  images: ImageAssets;
  textures: Readonly<Record<string, string>>;
  filename: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const names = useMemo(() => atlasNames(filename), [filename]);
  const planned = useMemo(() => {
    try {
      return { plan: planProjectAtlas(images, textures) };
    } catch (error) {
      return { error: problem(error) };
    }
  }, [images, textures]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  async function download() {
    if (!planned.plan) return;
    setBusy(true);
    setStatus("");
    try {
      const build = await renderAtlas(
        images,
        planned.plan,
        names.imageName,
        textures,
        names.metadataName,
      );
      downloadBlob(build.bundleName, build.bundle);
      setStatus(
        `Downloaded ${build.bundleName} with ${build.imageName} and ${build.metadataName}.`,
      );
    } catch (error) {
      setStatus(problem(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="atlasDialog"
      aria-label="Pack texture atlas"
      onCancel={close}
    >
      <strong>Pack texture atlas</strong>
      {planned.plan ? (
        <>
          <p>
            {planned.plan.regions.length} images packed into{" "}
            {planned.plan.width} × {planned.plan.height} px with a{" "}
            {planned.plan.padding} px transparent gutter.
          </p>
          <p className="atlasHint">
            Downloads {names.bundleName}, a ZIP holding {names.imageName} and
            its {names.metadataName} region map; the project document is not
            changed.
          </p>
        </>
      ) : (
        <p className="atlasError" role="alert">
          {planned.error}
        </p>
      )}
      {status && (
        <p className="atlasStatus" role="status">
          {status}
        </p>
      )}
      <div className="atlasActions">
        <button type="button" onClick={close}>
          Close
        </button>
        <button
          type="button"
          disabled={!planned.plan || busy}
          onClick={() => void download()}
        >
          {busy ? "Packing…" : "Download atlas"}
        </button>
      </div>
    </dialog>
  );
}
