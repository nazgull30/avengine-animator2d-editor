// One rendered still of a sampled pose, for dialogs that have no stage.
//
// The studio keeps a single live stage. A dialog that previews a clip before it
// is committed used to mount a second stage of its own; it now asks the shared
// preview renderer for one frame instead. The request is debounced so a dragged
// slider or a playing clock renders at most one still per pause, and a stale
// request is dropped instead of overwriting a newer picture.

import { useEffect, useRef, useState } from "react";
import type { ImageAssets } from "../imageAssets";
import type { AnimatorSession } from "../session";
import { renderPreview } from "./index";

export type StillPreviewProps = {
  /** Session that holds the candidate document, never the edited project. */
  session: AnimatorSession;
  images: ImageAssets;
  clip: string;
  skin: string;
  /** Playhead the still is rendered at. */
  time_s: number;
  /** Draw the skeletal overlay over the artwork. */
  bones?: boolean;
  /** Cell size in pixels; the pose is fitted inside it. */
  width?: number;
  height?: number;
  label: string;
  fail?(message: string): void;
};

export function StillPreview({
  session,
  images,
  clip,
  skin,
  time_s,
  bones = true,
  width = 420,
  height = 440,
  label,
  fail,
}: StillPreviewProps) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [still, shoot] = useState(""), [pending, busy] = useState(false);
  useEffect(() => {
    let live = true;
    busy(true);
    const timer = setTimeout(() => {
      void renderPreview(
        session,
        images,
        { clip, skin },
        {
          times_s: [time_s],
          cell_width: width,
          cell_height: height,
          columns: 1,
          bones,
        },
      ).then(
        (png) => {
          if (!live) return;
          busy(false);
          shoot(`data:image/png;base64,${png}`);
        },
        (failure: unknown) => {
          if (!live) return;
          busy(false);
          fail?.(failure instanceof Error ? failure.message : String(failure));
        },
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, images, clip, skin, time_s, bones, width, height, fail]);
  useEffect(() => {
    const target = canvas.current;
    if (!target || !still) return;
    const image = new Image();
    image.onload = () => {
      const context = target.getContext("2d");
      if (!context) return;
      const fit = Math.min(target.width / image.width, target.height / image.height);
      const drawWidth = Math.max(1, Math.round(image.width * fit)),
        drawHeight = Math.max(1, Math.round(image.height * fit));
      context.clearRect(0, 0, target.width, target.height);
      context.drawImage(
        image,
        (target.width - drawWidth) / 2,
        (target.height - drawHeight) / 2,
        drawWidth,
        drawHeight,
      );
    };
    image.src = still;
  }, [still]);
  return (
    <canvas
      ref={canvas}
      width={width}
      height={height}
      aria-label={label}
      aria-busy={pending || !still}
      data-still={still ? "ready" : "rendering"}
    />
  );
}
