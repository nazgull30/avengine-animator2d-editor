// Atlas authoring refusals in the browser: the panel's own controls and a real
// WebAssembly store, so a write to a locked record is refused by Rust exactly
// as it is in the editor and the panel is asked to say that in both interface
// languages.
//
// The viewer is deliberately not mounted. The panel is presentational and the
// refusal it renders comes from the shared store, which is the only thing this
// check wants to prove: the alert follows the language for a lock the panel
// recognizes and keeps the raw diagnostic for one it does not.

import React from "react";
import { createRoot } from "react-dom/client";
import {
  AtlasAuthoringPanel,
  lockRefusal,
} from "../src/projectUi/AtlasAuthoringPanel";
import { drawCommand } from "../src/projectUi/atlasAuthoring";
import { createAnimatorSession } from "../src/session";
import rig from "./fixtures/textured/rig.json";

const host = document.createElement("div");
host.className = "refusal-host";
document.body.append(host);

let session;
let root;
let language = "ru";
let error = null;
let applied = [];

function snapshot() {
  return session.snapshot().document;
}

function render() {
  const document = snapshot();
  root ??= createRoot(host);
  root.render(
    <AtlasAuthoringPanel
      language={language}
      asset="body"
      assetPath="parts/body.png"
      pageSize={{ width: 64, height: 48 }}
      skin="default"
      skins={document.skins.map((skin) => ({ id: skin.id, name: skin.name }))}
      slots={document.slots}
      assets={Object.keys(document.textures ?? {})}
      selected={null}
      draft={{
        rect: { x: 8, y: 8, width: 16, height: 16 },
        source: "draw",
      }}
      editing
      drawing={false}
      busy={false}
      writable
      canUndo={false}
      canRedo={false}
      message={null}
      error={error}
      newSlot="body_slot"
      newSize={{ x: 4, y: 4 }}
      lockedAttachments={document.locked_attachments ?? []}
      lockedAssets={document.locked_assets ?? []}
      slotAttachments={() => []}
      onEditing={() => {}}
      onDrawing={() => {}}
      onDraft={() => {}}
      onApplyDraft={() => {
        // The same command the viewer sends for a drawn region.
        apply(
          drawCommand({
            slot: "body_slot",
            asset: "body",
            attachment: "body_slot.drawn",
            rect: { x: 8, y: 8, width: 16, height: 16 },
            size: { x: 4, y: 4 },
          }),
        );
      }}
      onCancelDraft={() => {}}
      onNewSlot={() => {}}
      onNewSize={() => {}}
      onCommand={apply}
      onUndo={() => {}}
      onRedo={() => {}}
    />,
  );
}

/** Apply one command through the store and keep whatever refusal comes back. */
function apply(command) {
  applied.push(command);
  try {
    session.apply(session.revision, command);
    error = null;
    render();
    return true;
  } catch (failure) {
    error = failure instanceof Error ? failure.message : String(failure);
    render();
    return false;
  }
}

window.fixture = {
  async load() {
    session = await createAnimatorSession();
    session.loadJson(JSON.stringify(rig));
    language = "ru";
    error = null;
    applied = [];
    render();
  },
  /** The commands the panel sent, in order. */
  get applied() {
    return applied;
  },
  /** The refusal text the store produced, which is what the panel renders. */
  get error() {
    return error;
  },
  lockAssets(assets) {
    return apply({ type: "set_locked_assets", assets });
  },
  lockAttachments(attachments) {
    return apply({ type: "set_locked_attachments", attachments });
  },
  /** A real refused edit of one locked attachment, through the store. */
  editLockedAttachment() {
    apply({
      type: "set_image_attachment_region",
      slot: "body_slot",
      attachment: "body_image",
      region: { type: "region", region: [0, 0, 4, 4] },
    });
    return error;
  },
  /** The panel's own apply control, clicking through the real document store. */
  applyDrawnRegion() {
    return new Promise((resolve) => {
      const button = [...host.querySelectorAll("button")].find(
        (candidate) =>
          candidate.textContent?.trim() === "Применить" ||
          candidate.textContent?.trim() === "Apply",
      );
      if (!button) {
        resolve("no apply control");
        return;
      }
      button.click();
      requestAnimationFrame(() => resolve(error));
    });
  },
  /** A refusal nobody here recognizes, kept verbatim. */
  showDiagnostic(text) {
    error = text;
    render();
  },
  setLanguage(next) {
    language = next;
    render();
  },
  /** The panel's own recognizer, so both known refusals are checked directly. */
  recognize(text) {
    return lockRefusal(text);
  },
  alertText() {
    return host.querySelector(".atlasAuthoringError")?.textContent ?? null;
  },
  alertKind() {
    return host.querySelector(".atlasAuthoringError")?.dataset.refusal ?? null;
  },
  revision() {
    return session.revision;
  },
  documentJson() {
    return session.exportJson().document;
  },
  unmount() {
    root?.unmount();
    session?.dispose();
  },
};
