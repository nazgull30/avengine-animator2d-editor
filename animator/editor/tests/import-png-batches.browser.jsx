import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { ImageAssets } from "../src/imageAssets";
import { ImageBindings } from "../src/assets/ImageBindings";
import { createAnimatorSession } from "../src/session";
import { newRig } from "../src/RigSetup";
import { prepareWrite, readImages } from "../src/projectUi/transfer";
import { buildProjectZip, openProjectZip } from "../src/portable/io";

let images = new ImageAssets();
const root = createRoot(document.querySelector("aside"));

function render(requiredIds, registry = images) {
  if (registry !== images) {
    images.dispose();
    images = registry;
  }
  root.render(<ImageBindings images={images} requiredIds={requiredIds} />);
}

async function digest(file) {
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function alphaAt(file, points) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    return points.map(
      ([x, y]) => context.getImageData(x, y, 1, 1).data[3],
    );
  } finally {
    bitmap.close();
  }
}

window.fixture = {
  get images() {
    return images;
  },
  render,
  digest,
  alphaAt,
  createAnimatorSession,
  newRig,
  prepareWrite,
  readImages,
  buildProjectZip,
  openProjectZip,
  close() {
    root.unmount();
    images.dispose();
  },
};
