// Browser fixture for saving accepted atlas regions as unplaced declarations.
//
// One real session, one unmarked page and no slot at all: the page the viewer
// shows declares no slot, so applying is impossible and the only handoff is the
// declaration record. The fixture stages records exactly like the editor's
// project does, through the same pure module, and keeps no document revision,
// attachment or lock for a declaration.

import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { ImageAssets } from "../src/imageAssets";
import { AtlasViewer } from "../src/projectUi/AtlasViewer";
import {
  declarationRecord,
  mergeRecords,
  withStaged,
} from "../src/projectUi/atlasDeclarations";
import { createAnimatorSession } from "../src/session";
import rig from "./fixtures/textured/rig.json";

let images = new ImageAssets();
let viewerRoot;
let session;
let staged = [];
const hosts = new Map();

function host(name) {
  let element = hosts.get(name);
  if (!element) {
    element = document.body.appendChild(document.createElement("div"));
    element.className = name;
    hosts.set(name, element);
  }
  return element;
}

async function sheet(width, height, paint) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext("2d"));
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  return new File([blob], "page.png", { type: "image/png" });
}

window.fixture = {
  async load({ withSlots = false, existingRecord = null } = {}) {
    session = await createAnimatorSession();
    const document = {
      ...rig,
      textures: { ...(rig.textures ?? {}), unmarked: "parts/unmarked.png" },
    };
    // The no-slot view: the page is declared, but nothing can draw it. The
    // stored document stays valid; the viewer only reads the display copy.
    this.noSlots = !withSlots;
    session.loadJson(JSON.stringify(document));
    await images.load(
      "body",
      await sheet(12, 10, (context) => {
        context.fillStyle = "rgb(60,90,240)";
        context.fillRect(0, 0, 12, 10);
      }),
    );
    await images.load(
      "unmarked",
      await sheet(64, 48, (context) => {
        context.fillStyle = "rgb(210,40,60)";
        context.fillRect(8, 8, 20, 14);
        context.fillStyle = "rgba(30,190,120,0.42)";
        context.fillRect(40, 6, 14, 14);
        context.fillStyle = "rgb(240,220,80)";
        context.fillRect(58, 40, 2, 2);
      }),
    );
    staged = existingRecord
      ? [{ path: "fixtures/textured/rig.atlas.json", bytes: new TextEncoder().encode(existingRecord) }]
      : [];
    this.slots = withSlots;
    this.mount();
  },
  mount() {
    const snapshot = session.snapshot();
    const shown = this.noSlots
      ? { ...snapshot.document, slots: [] }
      : snapshot.document;
    viewerRoot ??= createRoot(host("viewer-host"));
    viewerRoot.render(
      <AtlasViewer
        images={images}
        textures={snapshot.document.textures ?? {}}
        document={shown}
        filename="fixtures/textured/rig.json"
        close={() => {
          window.fixture.closed = true;
        }}
        edit={{
          apply: () => ({ ok: false, message: "no slot draws this page" }),
          undo: () => {},
          redo: () => {},
          canUndo: false,
          canRedo: false,
        }}
        declare={(rows, page) => {
          const existing =
            staged.find((file) => file.path.endsWith("rig.atlas.json")) ?? null;
          const opened = staged.filter((file) => file !== existing);
          try {
            const record = declarationRecord(
              rows,
              { image: "fixtures/textured/rig.atlas.png", width: page.width, height: page.height },
              existing,
            );
            staged = withStaged(opened, record);
            return { ok: true, path: record.path, text: record.text, added: record.added.length };
          } catch (failure) {
            return { ok: false, message: failure.message };
          }
        }}
      />,
    );
  },
  stagedRecords() {
    return mergeRecords([], staged).map((file) => ({
      path: file.path,
      text: new TextDecoder().decode(file.bytes),
    }));
  },
  reset() {
    staged = [];
    this.mount();
  },
  revision() {
    return session.revision;
  },
  documentJson() {
    return session.exportJson().document;
  },
  view() {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    return {
      suggestions: canvas.dataset.suggestions ?? "",
      regions: Number(canvas.dataset.regions),
    };
  },
  setLanguage(language) {
    localStorage.setItem("avengine.animator.help.language", language);
    document.documentElement.dataset.helpLanguage = language;
    globalThis.dispatchEvent(
      new CustomEvent("animator-help-language", { detail: language }),
    );
  },
  unmount() {
    viewerRoot?.unmount();
    session?.dispose();
    session = undefined;
    viewerRoot = undefined;
    images.dispose();
    images = new ImageAssets();
    for (const element of hosts.values()) element.remove();
    hosts.clear();
  },
};
