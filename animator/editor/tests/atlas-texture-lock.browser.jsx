// Whole-texture locks in the browser: one real session, one page and the
// viewer's own lock control, so every assertion runs against the shared
// document store exactly as the editor does.
//
// The document declares two ids for one file, `body` and `torso`, and a second
// sheet `head`. The alias is what the lock rule is about: the store locks one
// id, while the browser binding must refuse to replace or drop the bytes of the
// other id because it names the same file.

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

/** The fixture rig with a second id that declares the same file as `body`. */
function fixtureDocument() {
  return {
    ...rig,
    textures: {
      body: "parts/body.png",
      torso: "parts/body.png",
      head: "parts/head.png",
    },
  };
}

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

function bodySheet() {
  return sheet(64, 48, (context) => {
    context.fillStyle = "rgb(210,40,60)";
    context.fillRect(8, 8, 24, 16);
    context.fillStyle = "rgba(30,190,120,0.6)";
    context.fillRect(36, 4, 24, 20);
  });
}

window.fixture = {
  get images() {
    return images;
  },
  commands: [],
  /** Load the document, bind both ids of one file and place one region. */
  async load() {
    session = await createAnimatorSession();
    session.loadJson(JSON.stringify(fixtureDocument()));
    knownTextures = session.snapshot().document.textures ?? {};
    const page = await bodySheet();
    await images.load("body", page);
    // The alias id holds its own binding of the same bytes, so a refusal has
    // something to keep rather than only an absent entry.
    await images.load("torso", new File([page], "page.png", { type: "image/png" }));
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
      pivot: { offset: { x: 3.5, y: 2 }, rotation_rad: 0 },
      size: { x: 12, y: 8 },
    });
    history = { undo: 0, redo: 0 };
    this.commands.length = 0;
  },
  /**
   * The same apply/undo pair ProjectFiles lends the viewer, against the real
   * WebAssembly store: a lock command is applied exactly like a region edit.
   */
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
  /** Publish the project to the viewer exactly as the editor does. */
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
  view() {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    const [zoom, x, y] = canvas.dataset.view.split(",").map(Number);
    return {
      zoom,
      x,
      y,
      regions: Number(canvas.dataset.regions),
      locked: canvas.dataset.textureLock ?? "",
    };
  },
  /** Straight RGBA of one page pixel as the stage actually painted it. */
  stagePixel(pageX, pageY) {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    const [zoom, x, y] = canvas.dataset.view.split(",").map(Number);
    const ratio = canvas.width / canvas.clientWidth;
    const px = Math.floor((x + (pageX + 0.5) * zoom) * ratio);
    const py = Math.floor((y + (pageY + 0.5) * zoom) * ratio);
    return [...canvas.getContext("2d").getImageData(px, py, 1, 1).data];
  },
  revision() {
    return session.revision;
  },
  /** Undo and redo depth the viewer's edit handle sees, as the editor tracks it. */
  historyDepth() {
    return { undo: history.undo, redo: history.redo };
  },
  documentJson() {
    return session.exportJson().document;
  },
  /** The document's own whole-texture lock list, read from the live store. */
  lockedAssets() {
    const document = session.snapshot().document;
    return Array.isArray(document.locked_assets)
      ? [...document.locked_assets]
      : [];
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
        };
  },
  boundAssets() {
    return images.ids();
  },
  /** Publish generation and the exact file each binding holds. */
  bindings() {
    const held = {};
    for (const id of images.ids()) {
      const file = images.file(id);
      held[id] = file ? `${file.name}:${file.size}:${file.type}` : "";
    }
    return { generation: images.generation, held };
  },
  /**
   * Replace one binding's bytes through the real registry, which is what the
   * Setup panel and a dropped file do. A locked texture refuses before the
   * decode, so the request reports the reason and publishes nothing.
   */
  async replace(id) {
    try {
      const page = await bodySheet();
      await images.load(id, new File([page], "replacement.png", { type: "image/png" }));
      return { ok: true };
    } catch (failure) {
      return {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      };
    }
  },
  /** Drop one binding's bytes, as unbinding a texture does. */
  remove(id) {
    try {
      return { ok: images.clear(id) };
    } catch (failure) {
      return {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      };
    }
  },
  /** Reload the exported document in a fresh session, as save and reopen does. */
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
