import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { ImageAssets } from "../src/imageAssets";
import { AtlasDialog } from "../src/projectUi/AtlasDialog";
import { ProjectMenu } from "../src/projectUi/ProjectMenu";
import { createAnimatorSession } from "../src/session";
import { newRig } from "../src/RigSetup";

let images = new ImageAssets();
let dialogRoot;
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
window.fixture = {
  get images() {
    return images;
  },
  async load(spec) {
    const canvas = document.createElement("canvas");
    canvas.width = spec.width;
    canvas.height = spec.height;
    const context = canvas.getContext("2d");
    const pixels = context.createImageData(spec.width, spec.height);
    for (let y = 0; y < spec.height; y += 1)
      for (let x = 0; x < spec.width; x += 1) {
        const at = (y * spec.width + x) * 4;
        const clear = (x + y) % 5 === 0;
        const translated = (x * 3 + y) % 7 === 0;
        pixels.data[at] = spec.r;
        pixels.data[at + 1] = spec.g;
        pixels.data[at + 2] = spec.b;
        pixels.data[at + 3] = clear ? 0 : translated ? 128 : 255;
      }
    context.putImageData(pixels, 0, 0);
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    // Repeated file names are deliberate: asset ids, not names, identify rows.
    const file = new File([blob], spec.name, { type: "image/png" });
    await images.load(spec.id, file);
  },
  async openProject(textures) {
    session = await createAnimatorSession();
    const rig = newRig();
    rig.textures = textures;
    session.loadJson(JSON.stringify(rig));
  },
  projectState() {
    return {
      revision: session.revision,
      document: JSON.stringify(session.snapshot().document),
    };
  },
  mountDialog(textures, filename) {
    dialogRoot?.unmount();
    dialogRoot = createRoot(host("atlas-host"));
    dialogRoot.render(
      <AtlasDialog
        images={images}
        textures={textures}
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
  async compareAtlas(base64, metadata) {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const atlas = await createImageBitmap(
      new Blob([bytes], { type: "image/png" }),
    );
    const canvas = document.createElement("canvas");
    canvas.width = atlas.width;
    canvas.height = atlas.height;
    const context = canvas.getContext("2d");
    context.drawImage(atlas, 0, 0);
    const result = {
      size: [atlas.width, atlas.height],
      regions: [],
      transparentPadding: true,
      errors: [],
    };
    for (const region of metadata.regions) {
      const file = images.file(region.asset);
      const source = await createImageBitmap(file);
      const sourceCanvas = document.createElement("canvas");
      sourceCanvas.width = source.width;
      sourceCanvas.height = source.height;
      const sourceContext = sourceCanvas.getContext("2d");
      sourceContext.drawImage(source, 0, 0);
      const expected = sourceContext.getImageData(
        0,
        0,
        source.width,
        source.height,
      ).data;
      const actual = context.getImageData(
        region.x,
        region.y,
        region.width,
        region.height,
      ).data;
      let alphaExact = true;
      let opaqueExact = true;
      let partial = 0;
      let clear = 0;
      for (let at = 0; at < expected.length; at += 4) {
        if (actual[at + 3] !== expected[at + 3]) alphaExact = false;
        if (expected[at + 3] === 255 && actual[at] !== expected[at])
          opaqueExact = false;
        if (expected[at + 3] === 255 && actual[at + 1] !== expected[at + 1])
          opaqueExact = false;
        if (expected[at + 3] === 255 && actual[at + 2] !== expected[at + 2])
          opaqueExact = false;
        if (expected[at + 3] === 128) partial += 1;
        if (expected[at + 3] === 0) clear += 1;
      }
      source.close();
      // One gutter pixel on each side is transparent, never a neighbour.
      const borders = [
        [region.x - 1, region.y],
        [region.x, region.y - 1],
        [region.x + region.width, region.y],
        [region.x, region.y + region.height],
      ];
      for (const [x, y] of borders) {
        const alpha = context.getImageData(x, y, 1, 1).data[3];
        if (alpha !== 0) result.transparentPadding = false;
      }
      result.regions.push({
        asset: region.asset,
        size: [region.width, region.height],
        alphaExact,
        opaqueExact,
        partial,
        clear,
      });
    }
    const tail = context.getImageData(
      atlas.width - 1,
      atlas.height - 1,
      1,
      1,
    ).data[3];
    result.transparentTail = tail === 0;
    atlas.close();
    return result;
  },
  unmount() {
    dialogRoot?.unmount();
    menuRoot?.unmount();
    dialogRoot = undefined;
    menuRoot = undefined;
    session?.dispose();
    session = undefined;
    images.dispose();
    for (const element of hosts.values()) element.remove();
    hosts.clear();
  },
};
