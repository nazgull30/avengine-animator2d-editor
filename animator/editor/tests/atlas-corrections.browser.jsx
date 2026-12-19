// Browser fixture for the atlas correction sequence.
//
// Dedicated to the corrected-apply check: one real session and one unmarked
// page whose alpha holds exactly two proposals and one filtered fragment. Every
// write goes through the shared WebAssembly store, so an apply, an undo and a
// redo read the document exactly as the editor does. This fixture paints the
// same page as the suggestion fixture but makes no claim about the preview; the
// test owns the correction sequence it types into the controls.

import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { adoptAssetRenames, ImageAssets } from "../src/imageAssets";
import { AtlasViewer } from "../src/projectUi/AtlasViewer";
import { createAnimatorSession } from "../src/session";
import rig from "./fixtures/textured/rig.json";

let images = new ImageAssets();
let viewerRoot;
let session;
let history = { undo: 0, redo: 0 };
let knownTextures = {};
const hosts = new Map();

function syncTextures() {
  const next = session.snapshot().document.textures ?? {};
  adoptAssetRenames(images, knownTextures, next);
  knownTextures = next;
}

function host(name) {
  let element = hosts.get(name);
  if (!element) {
    element = document.body.appendChild(document.createElement("div"));
    element.className = name;
    hosts.set(name, element);
  }
  return element;
}

/** One PNG file painted on a 2D canvas, so the browser decodes real bytes. */
async function sheet(width, height, paint) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext("2d"), width, height);
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  return new File([blob], "page.png", { type: "image/png" });
}

const pageWidth = 64;
const pageHeight = 48;

window.fixture = {
  commands: [],
  get images() {
    return images;
  },
  async load() {
    session = await createAnimatorSession();
    const document = {
      ...rig,
      textures: {
        ...(rig.textures ?? {}),
        unmarked: "parts/unmarked.png",
      },
    };
    session.loadJson(JSON.stringify(document));
    knownTextures = session.snapshot().document.textures ?? {};
    await images.load(
      "body",
      await sheet(12, 10, (context) => {
        context.fillStyle = "rgb(60,90,240)";
        context.fillRect(0, 0, 12, 10);
      }),
    );
    await images.load(
      "head",
      await sheet(12, 10, (context) => {
        context.fillStyle = "rgb(90,200,120)";
        context.fillRect(0, 0, 12, 10);
      }),
    );
    await images.load(
      "unmarked",
      await sheet(pageWidth, pageHeight, (context) => {
        // The solid proposal the test re-bounds to a single 18 x 14 crop.
        context.fillStyle = "rgb(210,40,60)";
        context.fillRect(8, 8, 20, 14);
        // The faint proposal the test splits, merges and rejects.
        context.fillStyle = "rgba(30,190,120,0.42)";
        context.fillRect(40, 6, 14, 14);
        // Four pixels: below the minimum area, reported as filtered.
        context.fillStyle = "rgb(240,220,80)";
        context.fillRect(58, 40, 2, 2);
      }),
    );
    history = { undo: 0, redo: 0 };
    this.commands.length = 0;
    this.closed = false;
  },
  apply(command) {
    this.commands.push(command);
    try {
      session.apply(session.revision, command);
    } catch (failure) {
      return {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      };
    }
    history.undo += 1;
    history.redo = 0;
    syncTextures();
    if (viewerRoot) this.mount();
    return { ok: true };
  },
  mount() {
    const snapshot = session.snapshot();
    viewerRoot ??= createRoot(host("viewer-host"));
    viewerRoot.render(
      <AtlasViewer
        images={images}
        textures={snapshot.document.textures ?? {}}
        document={snapshot.document}
        filename="fixtures/textured/rig.json"
        close={() => {
          window.fixture.closed = true;
        }}
        edit={{
          apply: (command) => window.fixture.apply(command),
          undo: () => window.fixture.undo(),
          redo: () => window.fixture.redo(),
          canUndo: history.undo > 0,
          canRedo: history.redo > 0,
        }}
      />,
    );
  },
  undo() {
    session.undo(session.revision);
    history.undo = Math.max(0, history.undo - 1);
    history.redo += 1;
    syncTextures();
    this.mount();
  },
  redo() {
    session.redo(session.revision);
    history.redo = Math.max(0, history.redo - 1);
    history.undo += 1;
    syncTextures();
    this.mount();
  },
  canUndo() {
    return history.undo > 0;
  },
  canRedo() {
    return history.redo > 0;
  },
  revision() {
    return session.revision;
  },
  documentJson() {
    return session.exportJson().document;
  },
  attachments() {
    const document = session.snapshot().document;
    const skin = document.skins.find((entry) => entry.id === "default");
    return skin.slots.flatMap((slotSkin) =>
      slotSkin.attachments.map((attachment) => ({
        slot: slotSkin.slot,
        id: attachment.id,
        kind: attachment.kind.kind,
        asset: attachment.kind.asset ?? null,
        region: attachment.kind.region ?? null,
        size: attachment.kind.size ?? null,
      })),
    );
  },
  lockedAttachments() {
    const document = session.snapshot().document;
    return Array.isArray(document.locked_attachments)
      ? [...document.locked_attachments]
      : [];
  },
  view() {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    return {
      suggestions: canvas.dataset.suggestions ?? "",
      active: canvas.dataset.suggestionActive ?? "",
      checked: canvas.dataset.suggestionChecked ?? "",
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
