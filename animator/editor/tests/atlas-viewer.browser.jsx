import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { ImageAssets } from "../src/imageAssets";
import { AtlasViewer } from "../src/projectUi/AtlasViewer";
import { ProjectMenu } from "../src/projectUi/ProjectMenu";
import { createAnimatorSession } from "../src/session";

let images = new ImageAssets();
let viewerRoot;
let menuRoot;
let session;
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

/**
 * One page with an opaque red region, a half-transparent region and a fully
 * transparent square, so the alpha view and the checkerboard both have pixels
 * to answer for.
 */
async function page(width, height, paint) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  paint(context, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  return new File([blob], "page.png", { type: "image/png" });
}

const sheetWidth = 64;
const sheetHeight = 48;

function sheetPaint(context) {
  // Opaque red block, the exact rectangle of the `hand.left` region.
  context.fillStyle = "rgb(220,30,40)";
  context.fillRect(8, 8, 24, 16);
  // Half-transparent green block for `hand.right`.
  context.fillStyle = "rgba(20,200,80,0.5)";
  context.fillRect(40, 4, 20, 20);
  // A fully transparent square the alpha view must paint black.
  context.clearRect(56, 40, 8, 8);
}

const pivot = (x, y, rotation_rad = 0) => ({
  offset: { x, y },
  rotation_rad,
});

const projectDocument = {
  slots: [
    { id: "body", name: "Body" },
    { id: "hand", name: "Hand" },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "hand",
          attachments: [
            {
              id: "hand.left",
              name: "left hand",
              pivot: pivot(3.5, 2),
              kind: {
                kind: "image",
                asset: "sheet",
                region: [8, 8, 24, 16],
                size: { x: 12, y: 8 },
              },
            },
            {
              id: "hand.right",
              name: "right hand",
              pivot: pivot(-3.5, 2, Math.PI / 2),
              kind: {
                kind: "image",
                asset: "sheet",
                region: [40, 4, 20, 20],
                size: { x: 10, y: 10 },
              },
            },
          ],
        },
        {
          slot: "body",
          attachments: [
            {
              id: "body.torso",
              name: "torso",
              pivot: pivot(0, 6),
              kind: {
                kind: "mesh",
                asset: "sheet",
                region: [8, 8, 24, 16],
                vertices: [
                  { x: 0, y: 0 },
                  { x: 1, y: 0 },
                  { x: 0, y: 1 },
                ],
                uvs: [],
                triangles: [],
                bone_influences: [],
              },
            },
            {
              id: "body.plain",
              name: "plain",
              pivot: pivot(),
              kind: {
                kind: "image",
                asset: "loose",
                region: null,
                size: { x: 6, y: 5 },
              },
            },
          ],
        },
      ],
    },
  ],
};

const textures = { sheet: "parts/sheet.png", loose: "parts/loose.png" };

/**
 * Two skins over one page: `hand.open` and `hand.fist` share a packed
 * rectangle across skins, `body.torso` sits on another bone and another cell,
 * and the alternate skin's region is unused while the default skin is drawn.
 */
const linkedDocument = {
  slots: [
    { id: "hand", name: "Hand", bone: "hand.bone" },
    { id: "body", name: "Body", bone: "body.bone" },
  ],
  skins: [
    {
      id: "default",
      name: "Default",
      slots: [
        {
          slot: "hand",
          attachments: [
            {
              id: "hand.open",
              name: "open hand",
              pivot: pivot(3.5, 2),
              kind: {
                kind: "image",
                asset: "sheet",
                region: [8, 8, 24, 16],
                size: { x: 12, y: 8 },
              },
            },
          ],
        },
        {
          slot: "body",
          attachments: [
            {
              id: "body.torso",
              name: "torso",
              pivot: pivot(0, 6),
              kind: {
                kind: "image",
                asset: "sheet",
                region: [40, 4, 20, 20],
                size: { x: 10, y: 10 },
              },
            },
          ],
        },
      ],
    },
    {
      id: "alternate",
      name: "Alternate",
      slots: [
        {
          slot: "hand",
          attachments: [
            {
              id: "hand.fist",
              name: "fist",
              pivot: pivot(3.5, 2),
              kind: {
                kind: "image",
                asset: "sheet",
                region: [8, 8, 24, 16],
                size: { x: 12, y: 8 },
              },
            },
          ],
        },
      ],
    },
  ],
};

window.fixture = {
  get images() {
    return images;
  },
  /** Bone the viewer's region pick sent to the editor. */
  selectedBone: null,
  /** Last highlight the viewer published for the stage. */
  atlasHighlight: null,
  closed: false,
  async load() {
    await images.load(
      "sheet",
      await page(sheetWidth, sheetHeight, sheetPaint),
    );
    await images.load(
      "loose",
      await page(12, 10, (context) => {
        context.fillStyle = "rgb(60,90,240)";
        context.fillRect(0, 0, 12, 10);
      }),
    );
  },
  mountViewer({
    textures: declared = textures,
    document: doc = projectDocument,
    filename = "hero.ron",
    selectedBone,
    skin,
    selectBone,
    onHighlight,
  } = {}) {
    viewerRoot?.unmount();
    window.fixture.closed = false;
    window.fixture.selectedBone = null;
    window.fixture.atlasHighlight = null;
    viewerRoot = createRoot(host("viewer-host"));
    viewerRoot.render(
      <AtlasViewer
        images={images}
        textures={declared}
        document={doc}
        filename={filename}
        selectedBone={selectedBone}
        skin={skin}
        selectBone={(bone) => {
          window.fixture.selectedBone = bone;
          selectBone?.(bone);
        }}
        onHighlight={(next) => {
          window.fixture.atlasHighlight = next;
          onHighlight?.(next);
        }}
        close={() => {
          window.fixture.closed = true;
        }}
      />,
    );
  },
  /**
   * Load the real Spineboy example: its packed PNG into the image registry and
   * its RON document through the committed WebAssembly parser. The viewer then
   * reads a real editable project instead of a fixture, so "no edit" can be
   * asserted against the session revision.
   */
  async openSpineboy() {
    session = await createAnimatorSession();
    const ron = await (await fetch("/fixture-spineboy.ron")).text();
    const blob = await (await fetch("/fixture-spineboy.png")).blob();
    await images.load(
      "spineboy",
      new File([blob], "spineboy.png", { type: "image/png" }),
    );
    session.loadRon(ron);
  },
  projectState() {
    return {
      revision: session?.revision ?? null,
      textures: session ? session.snapshot().document.textures : null,
    };
  },
  mountProjectViewer(filename = "examples/spineboy/animator.ron") {
    const snapshot = session.snapshot();
    viewerRoot?.unmount();
    viewerRoot = createRoot(host("viewer-host"));
    viewerRoot.render(
      <AtlasViewer
        images={images}
        textures={snapshot.document.textures ?? {}}
        document={snapshot.document}
        filename={filename}
        close={() => {
          window.fixture.closed = true;
        }}
      />,
    );
  },
  mountMenu() {
    menuRoot?.unmount();
    menuRoot = createRoot(host("menu-host"));
    window.fixture.inspected = 0;
    window.fixture.packed = 0;
    menuRoot.render(
      <ProjectMenu
        busy={false}
        openFolder={() => {}}
        importPsd={() => {}}
        openZip={() => {}}
        saveFolder={() => {}}
        exportZip={() => {}}
        packAtlas={() => {
          window.fixture.packed += 1;
        }}
        inspectAtlas={() => {
          window.fixture.inspected += 1;
        }}
      />,
    );
  },
  /** Canvas pixel at one CSS coordinate, with the drawing-buffer ratio applied. */
  readCanvas(cssX, cssY) {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    if (!canvas) return null;
    const context = canvas.getContext("2d");
    const ratio = canvas.width / canvas.clientWidth;
    const data = context.getImageData(
      Math.round(cssX * ratio),
      Math.round(cssY * ratio),
      1,
      1,
    ).data;
    return [data[0], data[1], data[2], data[3]];
  },
  /** Page pixel → CSS coordinates of the same point, from the painted view. */
  view() {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    const [zoom, x, y] = canvas.dataset.view.split(",").map(Number);
    return {
      zoom,
      x,
      y,
      regions: Number(canvas.dataset.regions),
      alpha: canvas.dataset.alpha,
      selected: canvas.dataset.selected,
      captions: canvas.dataset.captions,
      caption: canvas.dataset.caption,
      followedInView: canvas.dataset.followedInView,
      links: canvas.dataset.links,
      followed: canvas.dataset.followed,
      unused: canvas.dataset.unused,
    };
  },
  /** The linked two-skin fixture document, without touching the base one. */
  linkedDocument,
  /** The fixture project exactly as the viewer received it. */
  documentState() {
    return JSON.stringify({ document: projectDocument, textures });
  },
  /** True when any pixel in a small box around a CSS point is close to `rgb`. */
  hasColourNear(cssX, cssY, rgb, radius = 2) {
    const canvas = document.querySelector(".atlasViewerStage canvas");
    const context = canvas.getContext("2d");
    const ratio = canvas.width / canvas.clientWidth;
    const size = radius * 2 + 1;
    const data = context.getImageData(
      Math.round((cssX - radius) * ratio),
      Math.round((cssY - radius) * ratio),
      Math.round(size * ratio),
      Math.round(size * ratio),
    ).data;
    for (let at = 0; at < data.length; at += 4) {
      if (
        Math.abs(data[at] - rgb[0]) <= 24 &&
        Math.abs(data[at + 1] - rgb[1]) <= 24 &&
        Math.abs(data[at + 2] - rgb[2]) <= 24
      )
        return true;
    }
    return false;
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
    menuRoot?.unmount();
    session?.dispose();
    session = undefined;
    viewerRoot = undefined;
    menuRoot = undefined;
    images.dispose();
    images = new ImageAssets();
    for (const element of hosts.values()) element.remove();
    hosts.clear();
  },
};
