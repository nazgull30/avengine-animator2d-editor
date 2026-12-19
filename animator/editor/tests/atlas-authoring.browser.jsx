// Atlas region authoring in the browser: one real session, one page and the
// viewer's own authoring panel, so every assertion runs against the shared
// document store exactly as the editor does.
//
// The document starts as the textured rig fixture, which has whole-image
// attachments only. Setup then adds one explicit region on the same page, so
// the same screen carries both an adjustable region and a whole-image
// attachment that must stay locked.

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
const lockRequests = [];
/** Keep the bound bytes with a renamed asset, as the editor does per write. */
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

/** A 64 × 48 page with an opaque block where the explicit region samples. */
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
  get lockRequests() {
    return lockRequests;
  },
  get images() {
    return images;
  },
  /** Load the fixture document and one decodable page, then add a region. */
  async load() {
    session = await createAnimatorSession();
    session.loadJson(JSON.stringify(rig));
    knownTextures = session.snapshot().document.textures ?? {};
    await images.load(
      "body",
      await sheet(pageWidth, pageHeight, (context) => {
        context.fillStyle = "rgb(210,40,60)";
        context.fillRect(8, 8, 24, 16);
        context.fillStyle = "rgba(30,190,120,0.6)";
        context.fillRect(36, 4, 24, 20);
      }),
    );
    await images.load(
      "head",
      await sheet(12, 10, (context) => {
        context.fillStyle = "rgb(60,90,240)";
        context.fillRect(0, 0, 12, 10);
      }),
    );
    this.apply({
      type: "create_image_attachment",
      slot: "body_slot",
      id: "body_slot.body_part",
      name: "body part",
      asset: "body",
      region: [8, 8, 24, 16],
      pivot: { offset: { x: 3.5, y: 2 }, rotation_rad: -Math.PI / 2 },
      size: { x: 12, y: 8 },
    });
    history = { undo: 0, redo: 0 };
    lockRequests.length = 0;
  },
  /** Every command the surface emitted, in order. */
  commands: [],
  /**
   * The same apply/undo pair ProjectFiles lends the viewer, against the real
   * WebAssembly store: a lock command is applied exactly like a region edit.
   */
  apply(command) {
    this.commands.push(command);
    if (command.type === "set_locked_attachments")
      window.fixture.lockRequests.push([...command.attachments]);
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
    // The editor republishes the project after every write, which re-renders
    // the viewer with a fresh snapshot; mounting again is the same step.
    if (viewerRoot) this.mount();
    return { ok: true };
  },
  /**
   * Publish the project to the viewer exactly as the editor does: the same
   * root is re-rendered with a fresh snapshot, so the viewer keeps its own
   * selection, zoom and edit mode across a write.
   */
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
          undo: () => {
            session.undo(session.revision);
            history.undo = Math.max(0, history.undo - 1);
            history.redo += 1;
            syncTextures();
            window.fixture.mount();
          },
          redo: () => {
            session.redo(session.revision);
            history.redo = Math.max(0, history.redo - 1);
            history.undo += 1;
            syncTextures();
            window.fixture.mount();
          },
          canUndo: history.undo > 0,
          canRedo: history.redo > 0,
        }}
      />,
    );
  },
  /** Re-mount after a command so the viewer reads the fresh snapshot. */
  remount({ history: keepHistory = true } = {}) {
    if (!keepHistory) history = { undo: 0, redo: 0 };
    this.mount();
  },
  /** Canvas-relative CSS position of one page pixel. */
  toCss(pageX, pageY) {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    const [zoom, x, y] = canvas.dataset.view.split(",").map(Number);
    return { x: x + pageX * zoom, y: y + pageY * zoom };
  },
  view() {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    const [zoom, x, y] = canvas.dataset.view.split(",").map(Number);
    return {
      zoom,
      x,
      y,
      regions: Number(canvas.dataset.regions),
      selected: canvas.dataset.selected,
      draft: canvas.dataset.draft ?? "",
    };
  },
  /**
   * Straight RGBA of one page pixel as the stage actually painted it. The
   * dataset view is in CSS pixels, so the device-pixel ratio is applied
   * before reading the backing canvas.
   */
  stagePixel(pageX, pageY) {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    const [zoom, x, y] = canvas.dataset.view.split(",").map(Number);
    const ratio = canvas.width / canvas.clientWidth;
    const px = Math.floor((x + (pageX + 0.5) * zoom) * ratio);
    const py = Math.floor((y + (pageY + 0.5) * zoom) * ratio);
    return [
      ...canvas.getContext("2d").getImageData(px, py, 1, 1).data,
    ];
  },
  revision() {
    return session.revision;
  },
  /** Exact document bytes, so "nothing was written" is provable. */
  documentJson() {
    return session.exportJson().document;
  },
  /** The document's own attachment lock list, read from the live store. */
  lockedAttachments() {
    const document = session.snapshot().document;
    return Array.isArray(document.locked_attachments)
      ? [...document.locked_attachments]
      : [];
  },
  /**
   * Reload the exported document in a fresh session, which is what saving and
   * reopening a project does. The viewer then reads the reopened store, so a
   * lock or a region that did not survive the round trip shows up here.
   */
  reopenFromBytes() {
    const text = session.exportJson().document;
    session.dispose();
    return createAnimatorSession().then((fresh) => {
      session = fresh;
      session.loadJson(text);
      knownTextures = session.snapshot().document.textures ?? {};
      window.fixture.mount();
      return { revision: session.revision, bytes: session.exportJson().document };
    });
  },
  /** Every attachment of the default skin, flattened with its geometry. */
  attachments() {
    const document = session.snapshot().document;
    const skin = document.skins.find((entry) => entry.id === "default");
    return skin.slots.flatMap((slotSkin) =>
      slotSkin.attachments.map((attachment) => ({
        slot: slotSkin.slot,
        id: attachment.id,
        name: attachment.name,
        kind: attachment.kind.kind,
        asset: attachment.kind.asset ?? null,
        region: attachment.kind.region ?? null,
        size: attachment.kind.size ?? null,
        pivot: attachment.pivot,
      })),
    );
  },
  textureKeys() {
    return Object.keys(session.snapshot().document.textures ?? {}).sort();
  },
  /** Decoded size and exact bound bytes of one asset, or why it has none. */
  boundImage(id) {
    const file = images.file(id);
    const view = images.view(id);
    return typeof view === "string"
      ? { problem: view, bytes: file ? file.size : 0 }
      : {
          width: view.width,
          height: view.height,
          bytes: file ? file.size : 0,
          type: file?.type ?? "",
        };
  },
  /** Asset ids the browser holds decoded bytes for. */
  boundAssets() {
    return images.ids();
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
