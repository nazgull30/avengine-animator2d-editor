// Independent Canvas2D reference painter for a renderer-neutral `StageSample`.
//
// The default live stage is gone, so the browser harnesses that used to read its
// display list now paint the same sample here instead. This is deliberately a
// second, small implementation: it shares only the sample and the camera
// projection with the editor, so its pixels stay an independent expectation for
// artwork, draw order, slot blend modes, clip masks and mesh geometry. It never
// imports a renderer package.

import { cameraProjection } from "../../src/editorCamera.ts";

const PLACEHOLDER = "#89b6ff";
const IDENTITY = { r: 1, g: 1, b: 1, a: 1 };

// F M F: both the artwork and the presentation surface are Y-down.
function viewMatrix(world) {
  return [
    world.m11,
    -world.m21,
    -world.m12,
    world.m22,
    world.tx,
    -world.ty,
  ];
}

function compositeFor(blend) {
  switch (blend) {
    case "additive":
      return "lighter";
    case "multiply":
      return "multiply";
    case "screen":
      return "screen";
    default:
      return "source-over";
  }
}

function tinted(source, tint) {
  if (!tint || (tint.r === 255 && tint.g === 255 && tint.b === 255)) {
    return source;
  }
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0);
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = `rgb(${tint.r} ${tint.g} ${tint.b})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(source, 0, 0);
  return canvas;
}

// Map the source rectangle the region selects onto the destination triangle.
function triangleTransform(uv, dest) {
  const [p0, p1, p2] = uv;
  const [d0, d1, d2] = dest;
  const denominator =
    (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
  if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-9) {
    return undefined;
  }
  const a = ((d1.x - d0.x) * (p2.y - p0.y) - (d2.x - d0.x) * (p1.y - p0.y)) / denominator;
  const c = ((d2.x - d0.x) * (p1.x - p0.x) - (d1.x - d0.x) * (p2.x - p0.x)) / denominator;
  const b = ((d1.y - d0.y) * (p2.y - p0.y) - (d2.y - d0.y) * (p1.y - p0.y)) / denominator;
  const d = ((d2.y - d0.y) * (p1.x - p0.x) - (d1.y - d0.y) * (p2.x - p0.x)) / denominator;
  return [a, b, c, d, d0.x - a * p0.x - c * p0.y, d0.y - b * p0.x - d * p0.y];
}

function clipPath(ctx, polygon, invert, width, height) {
  ctx.beginPath();
  if (invert) {
    ctx.rect(-width * 4, -height * 4, width * 8, height * 8);
    ctx.moveTo(polygon[0].x, -polygon[0].y);
    for (const point of polygon.slice(1)) ctx.lineTo(point.x, -point.y);
  } else {
    ctx.moveTo(polygon[0].x, -polygon[0].y);
    for (const point of polygon.slice(1)) ctx.lineTo(point.x, -point.y);
  }
  ctx.closePath();
  ctx.clip(invert ? "evenodd" : "nonzero");
}

function paintMesh(ctx, mesh, sample, view) {
  const positions = mesh.positions;
  const uvs = mesh.uvs;
  const region = view ? view.region : undefined;
  const texture = view ? view.bitmap : undefined;
  for (let at = 0; at + 2 < mesh.indices.length; at += 3) {
    const indices = [mesh.indices[at], mesh.indices[at + 1], mesh.indices[at + 2]];
    const dest = indices.map((index) => ({
      x: positions[index].x,
      y: -positions[index].y,
    }));
    ctx.beginPath();
    ctx.moveTo(dest[0].x, dest[0].y);
    ctx.lineTo(dest[1].x, dest[1].y);
    ctx.lineTo(dest[2].x, dest[2].y);
    ctx.closePath();
    if (!texture || !region) {
      ctx.fillStyle = PLACEHOLDER;
      ctx.fill();
      continue;
    }
    const uv = indices.map((index) => ({
      x: region.x + uvs[index].x * region.width,
      y: region.y + uvs[index].y * region.height,
    }));
    const transform = triangleTransform(uv, dest);
    if (!transform) continue;
    ctx.save();
    ctx.clip();
    ctx.transform(...transform);
    ctx.drawImage(texture, 0, 0);
    ctx.restore();
  }
}

/**
 * Paint one sample onto `canvas` and return its diagnostics.
 *
 * `images` is an `ImageAssets` instance or `undefined` for a missing-artwork
 * pass. The canvas keeps its backing size; the painter scales from the camera.
 */
export function paintPose(canvas, sample, images, options = {}) {
  const camera = options.camera ?? { x: 0, y: 0, zoom: 1 };
  const { x, y, scale } = cameraProjection(camera);
  const width = canvas.width;
  const height = canvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.restore();
  ctx.save();
  ctx.translate(width / 2 + x, height / 2 + y);
  ctx.scale(scale, scale);
  const diagnostics = [];
  const slots = new Map(sample.slots.map((slot) => [slot.id, slot]));
  const meshes = new Map(
    (sample.meshes ?? []).map((mesh) => [mesh.attachment, mesh]),
  );
  const clips = new Map(
    (sample.slot_clips ?? []).map((clip) => [clip.id, clip]),
  );
  for (const drawable of sample.drawables) {
    const slot = slots.get(drawable.slot);
    if (!slot?.visible) continue;
    const id = drawable.attachment_id;
    const kind = drawable.kind;
    const meshKind = kind.kind === "mesh" || kind.kind === "linked_mesh";
    const mesh = meshKind ? meshes.get(id) : undefined;
    const asset = meshKind ? mesh?.asset : kind.kind === "image" ? kind.asset : undefined;
    const region = meshKind ? mesh?.region : kind.kind === "image" ? kind.region : undefined;
    const view = asset && images ? images.view(asset, region ?? null) : undefined;
    if (meshKind && (!mesh || mesh.slot !== drawable.slot)) {
      diagnostics.push(`${id}: missing sampled mesh geometry`);
    }
    if (typeof view === "string") diagnostics.push(`${id}: ${view}`);
    if (asset && !images) diagnostics.push(`${id}: ${asset}: missing image`);
    const tint = drawable.tint ?? slot.tint ?? IDENTITY;
    ctx.save();
    const clip = clips.get(drawable.clip_mask ?? slot.clip_mask ?? "");
    if (clip) clipPath(ctx, clip.polygon, clip.invert, width, height);
    ctx.globalCompositeOperation = compositeFor(slot.blend_mode);
    ctx.globalAlpha = tint.a;
    if (meshKind) {
      if (mesh) paintMesh(ctx, mesh, sample, typeof view === "string" ? undefined : view);
    } else if (kind.kind === "image") {
      ctx.transform(...viewMatrix(drawable.attachment_world));
      if (typeof view === "string" || !view) {
        ctx.fillStyle = PLACEHOLDER;
        ctx.fillRect(-kind.size.x / 2, -kind.size.y / 2, kind.size.x, kind.size.y);
      } else {
        ctx.drawImage(
          tinted(view.bitmap, drawable.tint ?? slot.tint),
          view.region.x,
          view.region.y,
          view.region.width,
          view.region.height,
          -kind.size.x / 2,
          -kind.size.y / 2,
          kind.size.x,
          kind.size.y,
        );
      }
    } else {
      ctx.transform(...viewMatrix(drawable.attachment_world));
      if (kind.kind === "rect") {
        ctx.fillStyle = PLACEHOLDER;
        ctx.fillRect(-kind.size.x / 2, -kind.size.y / 2, kind.size.x, kind.size.y);
      } else if (kind.kind === "circle") {
        ctx.fillStyle = PLACEHOLDER;
        ctx.beginPath();
        ctx.arc(0, 0, kind.radius, 0, Math.PI * 2);
        ctx.fill();
      } else if (kind.kind === "polygon") {
        ctx.fillStyle = PLACEHOLDER;
        ctx.beginPath();
        kind.points.forEach((point, index) =>
          index ? ctx.lineTo(point.x, -point.y) : ctx.moveTo(point.x, -point.y),
        );
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }
  ctx.restore();
  return diagnostics;
}
