import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { ImageAssets } from "./imageAssets";
import type { Attachment } from "./session/types";

// Draw only the selected attachment, in joint-local coordinates. Never feed
// this inspector view back into the sampled scene or the session.
export function SkinPreview({
  attachment,
  images,
}: {
  attachment: Attachment;
  images: ImageAssets;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { kind: shape, pivot } = attachment;
  const artwork = useSyncExternalStore(
    (notify) => images.subscribe(notify),
    () =>
      shape.kind === "image" ? images.view(shape.asset, shape.region) : null,
  );
  useLayoutEffect(() => {
    const view = canvas.current!;
    const ctx = view.getContext("2d")!;
    ctx.clearRect(0, 0, view.width, view.height);
    // Fit the joint origin and rotated artwork together. Like sampleStage,
    // invert Y for geometry and placement but not for the source bitmap.
    const { x, y } = pivot.offset;
    const angle = pivot.rotation_rad;
    const cos = Math.cos(angle),
      sin = Math.sin(angle);
    let left = 0,
      right = 0,
      top = 0,
      bottom = 0;
    function include(px: number, py: number) {
      left = Math.min(left, px);
      right = Math.max(right, px);
      top = Math.min(top, py);
      bottom = Math.max(bottom, py);
    }
    function corner(px: number, py: number) {
      include(x + px * cos - py * sin, -y - px * sin - py * cos);
    }
    const path = new Path2D();
    if (shape.kind === "circle") {
      const r = shape.radius;
      include(x - r, -y - r);
      include(x + r, -y + r);
      path.arc(0, 0, r, 0, Math.PI * 2);
    } else if (shape.kind === "polygon") {
      for (const p of shape.points) {
        corner(p.x, p.y);
        path.lineTo(p.x, -p.y);
      }
      path.closePath();
    } else if (shape.kind === "mesh") {
      // Preview only the attachment-local vertex outline; resolved mesh
      // geometry comes from the session mesh contract.
      for (const p of shape.vertices) {
        corner(p.x, p.y);
        path.lineTo(p.x, -p.y);
      }
      if (shape.vertices.length > 1) path.closePath();
    } else if (shape.kind === "linked_mesh") {
      // A link owns no vertices: its shared geometry is resolved by the stage
      // from `source`. Preview only the joint origin instead of inventing a
      // silhouette with this attachment's own (movable) pivot.
    } else {
      const w = shape.size.x / 2,
        h = shape.size.y / 2;
      corner(-w, -h);
      corner(w, -h);
      corner(w, h);
      corner(-w, h);
      path.rect(-w, -h, 2 * w, 2 * h);
    }
    const scale = Math.min(
      (view.width - 36) / (right - left),
      (view.height - 36) / (bottom - top),
    );
    if (!Number.isFinite(scale)) return;
    const ox = (view.width - (left + right) * scale) / 2;
    const oy = (view.height - (top + bottom) * scale) / 2;
    ctx.save();
    ctx.translate(ox + x * scale, oy - y * scale);
    ctx.rotate(-angle);
    ctx.scale(scale, scale);
    if (shape.kind === "image" && artwork && typeof artwork !== "string") {
      const { region } = artwork,
        size = shape.size;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        artwork.bitmap,
        region.x,
        region.y,
        region.width,
        region.height,
        -size.x / 2,
        -size.y / 2,
        size.x,
        size.y,
      );
    } else {
      ctx.fillStyle = "#89b6ff";
      ctx.fill(path);
    }
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(ox - 10, oy);
    ctx.lineTo(ox + 10, oy);
    ctx.moveTo(ox, oy - 10);
    ctx.lineTo(ox, oy + 10);
    ctx.strokeStyle = "#16191e";
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = "#73e5c4";
    ctx.lineWidth = 3;
    ctx.stroke();
  }, [shape, pivot, artwork]);
  return (
    <figure className="skinPreview">
      <figcaption>
        Local preview <span>+ Joint origin</span>
      </figcaption>
      <canvas
        ref={canvas}
        aria-label={`Local preview: ${attachment.name || attachment.id}`}
        width={440}
        height={192}
      />
      {typeof artwork === "string" && <small>{artwork}</small>}
    </figure>
  );
}
