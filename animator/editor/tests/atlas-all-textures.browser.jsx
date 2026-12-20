import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { ImageAssets } from "../src/imageAssets";
import { AtlasViewer } from "../src/projectUi/AtlasViewer";
import { createAnimatorSession } from "../src/session";

let images = new ImageAssets();
let viewerRoot;
let session;
let currentDocument = { skins: [], slots: [] };
let currentTextures = {};
let currentFilename = "many.ron";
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

const slotDefs = [
  { id: "slot.body", name: "Body", bone: "bone.body" },
  { id: "slot.arm", name: "Arm", bone: "bone.arm" },
  { id: "slot.leg", name: "Leg", bone: "bone.leg" },
];

function makeFile(width, height, format, name, colour) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = colour;
  // Leave a transparent strip on the right so thumbnails must preserve alpha.
  context.fillRect(0, 0, Math.max(1, Math.round(width * 0.7)), height);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      resolve(new File([blob], name, { type: `image/${format}` }));
    }, `image/${format}`);
  });
}

function attachment(asset, id, size) {
  return {
    id,
    name: asset,
    pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
    kind: {
      kind: "image",
      asset,
      region: null,
      size: { x: size.width / 2, y: size.height / 2 },
    },
  };
}

const fixture = {
  get images() {
    return images;
  },
  gridExpected: null,
  atlasHighlight: null,
  closed: false,
  selectedBone: null,
  async loadGrid() {
    viewerRoot?.unmount();
    session?.dispose();
    session = undefined;
    images.dispose();
    images = new ImageAssets();
    const textures = {};
    const attachments = new Map(slotDefs.map((slot) => [slot.id, []]));
    const add = (asset, path, file, slot, size, id = `${asset}.art`) => {
      textures[asset] = path;
      attachments.get(slot).push(attachment(asset, id, size));
      return images.load(asset, file);
    };
    for (let index = 1; index <= 22; index += 1) {
      const id = String(index).padStart(2, "0");
      const asset = `png.${id}`;
      const width = index % 2 ? 72 : 36;
      const height = index % 2 ? 24 : 60;
      const slot = slotDefs[(index - 1) % slotDefs.length].id;
      const file = await makeFile(
        width,
        height,
        "png",
        `part-${id}.png`,
        `hsl(${index * 17} 70% 55%)`,
      );
      await add(asset, `parts/part-${id}.png`, file, slot, { width, height });
    }
    for (let index = 1; index <= 8; index += 1) {
      const id = String(index).padStart(2, "0");
      const asset = `webp.${id}`;
      const width = 36 + (index % 3) * 12;
      const height = 24 + (index % 2) * 12;
      const slot = slotDefs[index % slotDefs.length].id;
      const file = await makeFile(
        width,
        height,
        "webp",
        `part-${id}.webp`,
        `hsl(${index * 41} 75% 50%)`,
      );
      await add(asset, `parts/part-${id}.webp`, file, slot, { width, height });
    }
    // One file shared by two slots/bones under one asset id, plus an alias id
    // that declares the same path.
    const sharedBytes = await makeFile(64, 32, "png", "shared.png", "#e05a4f");
    await images.load("shared.part", sharedBytes);
    await images.load(
      "shared.alias",
      new File([await sharedBytes.arrayBuffer()], "shared.png", { type: "image/png" }),
    );
    textures["shared.part"] = "parts/shared.png";
    textures["shared.alias"] = "parts/shared.png";
    attachments
      .get("slot.body")
      .push(attachment("shared.part", "shared.part.art", { width: 64, height: 32 }));
    attachments
      .get("slot.arm")
      .push(attachment("shared.part", "shared.part.arm", { width: 64, height: 32 }));
    attachments
      .get("slot.leg")
      .push(attachment("shared.alias", "shared.alias.art", { width: 64, height: 32 }));
    // Declared files with no readable bytes: one referenced, one unused.
    textures["missing.part"] = "parts/missing.png";
    textures["missing.only"] = "parts/missing-only.webp";
    attachments
      .get("slot.leg")
      .push(attachment("missing.part", "missing.part.art", { width: 40, height: 20 }));
    // A browser binding with no declared document path.
    const bound = await makeFile(50, 25, "png", "extra.png", "#4f8de0");
    await images.load("bound.extra", bound);
    currentDocument = {
      slots: slotDefs,
      skins: [
        {
          id: "default",
          name: "Default",
          slots: slotDefs.map((slot) => ({
            slot: slot.id,
            attachments: attachments.get(slot.id),
          })),
        },
      ],
    };
    currentTextures = textures;
    currentFilename = "many.ron";
    fixture.gridExpected = {
      total: 35,
      loaded: 33,
      missing: 2,
      webp: 8,
      shared: ["shared.part", "shared.alias"],
    };
  },
  async openExample(name) {
    viewerRoot?.unmount();
    session?.dispose();
    images.dispose();
    images = new ImageAssets();
    session = await createAnimatorSession();
    const ron = await (
      await fetch(`/fixture-examples/${name}/animator.ron`)
    ).text();
    session.loadRon(ron);
    const snapshot = session.snapshot();
    const textures = snapshot.document.textures ?? {};
    for (const [id, path] of Object.entries(textures)) {
      const response = await fetch(
        `/fixture-examples/${name}/${path.split("/").map(encodeURIComponent).join("/")}`,
      );
      if (!response.ok) continue;
      const blob = await response.blob();
      const type = path.toLowerCase().endsWith(".webp")
        ? "image/webp"
        : "image/png";
      await images.load(
        id,
        new File([blob], path.split("/").pop(), { type }),
      );
    }
    currentDocument = snapshot.document;
    currentTextures = textures;
    currentFilename = `examples/${name}/animator.ron`;
  },
  mount() {
    viewerRoot?.unmount();
    fixture.closed = false;
    fixture.atlasHighlight = null;
    viewerRoot = createRoot(host("viewer-host"));
    viewerRoot.render(
      <AtlasViewer
        images={images}
        textures={currentTextures}
        document={currentDocument}
        filename={currentFilename}
        onHighlight={(next) => {
          fixture.atlasHighlight = next;
        }}
        close={() => {
          fixture.closed = true;
        }}
      />,
    );
  },
  projectState() {
    return {
      revision: session?.revision ?? null,
      textures: currentTextures,
      imageGeneration: images.generation,
      imageLoadStarts: images.loadStarts,
      snapshot: JSON.stringify({
        document: currentDocument,
        textures: currentTextures,
      }),
    };
  },
  view() {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    if (!canvas) return null;
    const [zoom, x, y] = canvas.dataset.view.split(",").map(Number);
    return {
      zoom,
      x,
      y,
      regions: Number(canvas.dataset.regions),
      selected: canvas.dataset.selected,
      captions: canvas.dataset.captions,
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
    viewerRoot = undefined;
    session = undefined;
    images.dispose();
    for (const element of hosts.values()) element.remove();
    hosts.clear();
  },
};

window.fixture = fixture;
