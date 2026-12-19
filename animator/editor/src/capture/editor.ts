// Editor-to-capture seam shared by the PNG and video export branches.
//
// The capture path renders RON text and decoded image assets, never the editor
// stage, so both exports build the same source from the mounted editor. Keeping
// the construction here means the dialog, the CLI/MCP bridge and the PNG worker
// observe one document revision, one asset list and one texture identity.

import type { ImageAssets } from "../imageAssets";
import type { AnimatorSession } from "../session";
import type { CaptureSource } from "./frame";
import type { CaptureHost } from "./handler";

/** Mounted editor state a capture export reads, never writes. */
export type CaptureEditor = {
  readonly session: AnimatorSession;
  readonly images: ImageAssets;
  readonly clip: string | null;
  readonly skin: string;
};

/**
 * Current document text and assets, including unsaved edits.
 *
 * Returns `null` when the session cannot export its RON, so a caller can fall
 * back to the stage instead of capturing a different revision.
 */
export function editorCaptureSource(editor: CaptureEditor): CaptureSource | null {
  try {
    return {
      ron: editor.session.exportRon().document,
      assetOwner: editor.images,
      assetGeneration: editor.images.generation,
      assets: {
        ids: () => editor.images.ids(),
        file: (id) => editor.images.blob(id),
      },
    };
  } catch {
    return null;
  }
}

/**
 * One hosted capture host over the mounted editor.
 *
 * The source, revision and selection are read per request, so an unsaved edit
 * reaches the next capture and an omitted request field takes the selection
 * the editor would use. A closed or unloaded session reports no document.
 */
export function editorCaptureHost(current: () => CaptureEditor | null): CaptureHost {
  const revision = (): number => {
    const editor = current();
    if (!editor) return 0;
    try {
      return editor.session.revision;
    } catch {
      return 0;
    }
  };
  return {
    source() {
      const editor = current();
      return editor ? editorCaptureSource(editor) : null;
    },
    revision,
    current() {
      const editor = current();
      return { clip: editor?.clip ?? null, skin: editor?.skin ?? "" };
    },
  };
}
