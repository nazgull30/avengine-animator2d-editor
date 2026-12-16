import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { ImageAssets } from "../src/imageAssets";
import { ImageBindings, requiredImageIds } from "../src/assets/ImageBindings";

const images = new ImageAssets();
const root = createRoot(document.querySelector("aside"));
const skin = (...kinds) => ({
  slots: [{ attachments: kinds.map((kind) => ({ kind })) }],
});
const image = (asset) => ({ kind: "image", asset });
const ids = requiredImageIds({
  skins: [
    skin({ kind: "rect" }, image("kite.body")),
    skin({ kind: "mesh", asset: "kite.tail" }, image("kite.body")),
  ],
});
function render(requiredIds) {
  root.render(<ImageBindings images={images} requiredIds={requiredIds} />);
}
render([]);
window.fixture = {
  images,
  ids,
  render,
  close() {
    root.unmount();
    images.dispose();
  },
};
