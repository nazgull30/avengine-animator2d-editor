import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { ImageAssets } from "../src/imageAssets";
import { ImageBindings, requiredImageIds } from "../src/assets/ImageBindings";
import { parseSvgSource, looksLikeSvg } from "../src/svgImport";
import { planProjectImages } from "../src/projectImages";

const images = new ImageAssets();
const root = createRoot(document.querySelector("aside"));
const skin = (...kinds) => ({
  slots: [{ attachments: kinds.map((kind) => ({ kind })) }],
});
const image = (asset) => ({ kind: "image", asset });
const ids = requiredImageIds({
  skins: [skin(image("kite.body"), image("kite.tail"))],
});
root.render(<ImageBindings images={images} requiredIds={ids} />);

async function pixels(file) {
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  context.drawImage(bitmap, 0, 0);
  const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
  const sample = (x, y) => {
    const index = (y * bitmap.width + x) * 4;
    return [...data.slice(index, index + 4)];
  };
  let opaque = 0;
  let clear = 0;
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] > 250) opaque += 1;
    else if (data[index] === 0) clear += 1;
  }
  bitmap.close();
  return {
    width: canvas.width,
    height: canvas.height,
    opaque,
    clear,
    left: sample(8, 24),
    right: sample(56, 24),
  };
}

window.fixture = {
  images,
  ids,
  parseSvgSource,
  async inspect(text) {
    const parsed = parseSvgSource(text);
    return {
      width: parsed.width,
      height: parsed.height,
      viewBox: parsed.viewBox,
      markup: parsed.markup,
      sniffed: looksLikeSvg(new TextEncoder().encode(text.slice(0, 512))),
    };
  },
  async render(name) {
    return pixels(images.file("kite.tail"));
  },
  async save(name) {
    const plan = await planProjectImages(images);
    plan.assertComplete();
    const path = plan.textures[name];
    const saved = await plan.readTexture(name, path);
    const reopened = new ImageAssets();
    try {
      await reopened.load(name, saved);
      const dims = await pixels(saved);
      const reopenedDims = await pixels(reopened.file(name));
      return { path, name: saved.name, type: saved.type, dims, reopenedDims };
    } finally {
      reopened.dispose();
    }
  },
  close() {
    root.unmount();
    images.dispose();
  },
};
