// Browser drawing layer for the guide plan.
//
// The planners resolve the reference media, the onion ghosts and the pinned pose
// into plain data. This module draws that plan on the real browser surface: one
// absolutely positioned canvas fills the stage box and the reference image or
// paused video frame is composited first, then the tinted ghost and pin joint
// markers through the shared `ViewTransform`. It is deliberately isolated from
// the stage, the preview and the WebGPU renderer, so the same plan wiring can be
// attached to any of them later.
//
// The layer owns the media handle it is given: `dispose()` cancels a pending
// seek, clears the canvas and releases the video source, which is what a project
// switch needs. Body and mesh painting stays with the existing overlay painters;
// this layer only draws the plain guide primitives the plan already carries.

import {
  devicePixels,
  worldToScreen,
  type ViewTransform,
} from "../overlays/transform.ts";
import type { OnionGhost, PinnedLayer } from "./ghosts.ts";
import {
  referenceRectInDevicePixels,
  type MediaSize,
  type ReferenceMediaPlan,
  type ReferenceMediaSource,
} from "./media.ts";
import { withoutGuides, type ReferencePlan } from "./plan.ts";
import { renderReferenceLayers, type GuideSink } from "./render.ts";

/** Screen radius of a projected guide joint, in CSS pixels. */
export const guideNodeRadius = 2;

/** How long a decode or a seek may block before the layer gives up. */
const presentTimeoutMs = 10_000;

export type GuideMedia = {
  source: ReferenceMediaSource;
  element: HTMLImageElement | HTMLVideoElement;
};

export type GuideBrowserOptions = {
  /** Positioned container the canvas fills; the stage box in production. */
  host: HTMLElement;
  /** Stage view in CSS pixels, the same box the planners received. */
  view: MediaSize;
  /** Device pixel ratio of the drawing surface; defaults to the window's. */
  ratio?: number;
  /** Shared camera the planners projected the joint markers with. */
  camera?: ViewTransform;
  className?: string;
};

export type GuideBrowserLayer = {
  readonly canvas: HTMLCanvasElement;
  readonly ratio: number;
  readonly disposed: boolean;
  /** Resizes the device-pixel surface when the stage box or ratio changes. */
  resize(view: MediaSize, ratio?: number): void;
  /** The layer takes ownership of the handle and releases it on dispose. */
  setMedia(media?: GuideMedia): void;
  /** Draws the plan bottom to top and returns how many guides reached a sink. */
  render(plan: ReferencePlan): number;
  /** Presents the paused video frame the plan asks for, then draws the plan. */
  present(plan: ReferencePlan): Promise<boolean>;
  /** Draws a clean export: no reference media, ghosts or pin reach the canvas. */
  renderExport(): number;
  /** Re-projects the joint guides after a pan, zoom or mirror change. */
  setCamera(camera: ViewTransform | undefined): void;
  dispose(): void;
};

function cssColor(color: number) {
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

function surfaceRatio(options: GuideBrowserOptions) {
  const explicit = options.ratio;
  if (Number.isFinite(explicit) && (explicit as number) > 0) {
    return explicit as number;
  }
  const device = options.host.ownerDocument.defaultView?.devicePixelRatio;
  return Number.isFinite(device) && (device as number) > 0
    ? (device as number)
    : 1;
}

function imageReady(image: HTMLImageElement) {
  return image.complete && image.naturalWidth > 0;
}

function videoReady(video: HTMLVideoElement) {
  return video.readyState >= 2 && video.videoWidth > 0;
}

function mediaElement(media: GuideMedia | undefined) {
  return media?.element;
}

function drawableImage(
  plan: ReferenceMediaPlan,
  element: Element | null | undefined,
) {
  if (plan.kind === "video") {
    return element instanceof HTMLVideoElement && videoReady(element)
      ? element
      : undefined;
  }
  return element instanceof HTMLImageElement && imageReady(element)
    ? element
    : undefined;
}

/**
 * One canvas, one plan. The caller keeps the sizes in sync with the stage view
 * and re-plans on every frame; the layer itself holds no document state.
 */
export function createGuideBrowserLayer(
  options: GuideBrowserOptions,
): GuideBrowserLayer {
  const document = options.host.ownerDocument;
  let ratio = surfaceRatio(options);
  const canvas = document.createElement("canvas");
  canvas.dataset.guideLayer = "reference";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.pointerEvents = "none";
  if (options.className) canvas.className = options.className;
  canvas.width = Math.max(1, Math.round(options.view.width * ratio));
  canvas.height = Math.max(1, Math.round(options.view.height * ratio));
  const context = canvas.getContext("2d") as CanvasRenderingContext2D | null;
  if (!context) throw Error("The guide layer needs a Canvas2D context.");
  const surface: CanvasRenderingContext2D = context;
  options.host.appendChild(canvas);

  let media: GuideMedia | undefined;
  let cameraView = options.camera;
  let disposed = false;
  // Pending metadata, decode and seek waits; a dispose settles them all false.
  const pending = new Set<(ok: boolean) => void>();

  function waitFor(
    target: EventTarget,
    okEvents: readonly string[],
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        for (const event of okEvents) target.removeEventListener(event, onOk);
        target.removeEventListener("error", onError);
        pending.delete(finish);
        resolve(ok);
      };
      const onOk = () => finish(true);
      const onError = () => finish(false);
      const timer = setTimeout(() => finish(false), presentTimeoutMs);
      for (const event of okEvents) target.addEventListener(event, onOk);
      target.addEventListener("error", onError);
      pending.add(finish);
    });
  }

  function releaseMedia(target: GuideMedia | undefined) {
    if (!target) return;
    target.element.remove();
    if (target.element instanceof HTMLVideoElement) {
      target.element.pause();
      target.element.removeAttribute("src");
      target.element.load();
    } else {
      target.element.removeAttribute("src");
    }
  }

  async function decoded(target: GuideMedia) {
    const element = target.element;
    if (element instanceof HTMLVideoElement) {
      if (videoReady(element)) return true;
      const loaded = await waitFor(element, [
        "loadeddata",
        "canplay",
        "canplaythrough",
      ]);
      return loaded && videoReady(element);
    }
    if (imageReady(element)) return true;
    if (!(await waitFor(element, ["load"]))) return false;
    await element.decode().catch(() => undefined);
    return imageReady(element);
  }

  /** Seeks a paused video and waits until the new frame is the presented one. */
  async function seekTo(video: HTMLVideoElement, time_s: number) {
    if (video.readyState < 1 && !(await waitFor(video, ["loadedmetadata"]))) {
      return false;
    }
    if (disposed) return false;
    if (!Number.isFinite(video.duration) || video.duration <= 0) return false;
    const target = Math.min(
      Math.max(0, time_s),
      Math.max(0, video.duration - 1e-4),
    );
    if (Math.abs(video.currentTime - target) > 1e-3) {
      video.currentTime = target;
      if (!(await waitFor(video, ["seeked"]))) return false;
    }
    // Two frames settle the decoded surface before the next drawImage.
    const view = video.ownerDocument.defaultView;
    await new Promise<void>((done) => {
      if (!view) return done();
      view.requestAnimationFrame(() => view.requestAnimationFrame(() => done()));
    });
    return !disposed;
  }

  function paintMedia(plan: ReferenceMediaPlan) {
    const target = drawableImage(plan, mediaElement(media));
    if (!target) return;
    const rect = referenceRectInDevicePixels(plan, ratio);    surface.save();
    surface.globalAlpha = plan.opacity;
    surface.imageSmoothingEnabled = true;
    surface.drawImage(target, rect.x, rect.y, rect.width, rect.height);
    surface.restore();
  }

  function paintPose(
    guide: OnionGhost | PinnedLayer,
    tint: { color: number; overlay_alpha: number },
  ) {
    surface.save();
    surface.globalAlpha = tint.overlay_alpha;
    surface.fillStyle = cssColor(tint.color);
    const camera = cameraView;
    if (camera) {
      const view = devicePixels(camera, ratio);
      for (const node of guide.sample.nodes) {
        const world = node.world;
        if (!Number.isFinite(world.tx) || !Number.isFinite(world.ty)) continue;
        const point = worldToScreen(view, { x: world.tx, y: world.ty });
        surface.beginPath();
        surface.arc(point.x, point.y, guideNodeRadius * ratio, 0, Math.PI * 2);
        surface.fill();
      }
    }
    const marker = guide.marker;
    if (marker) {
      surface.beginPath();
      surface.arc(
        marker.x * ratio,
        marker.y * ratio,
        marker.radius * ratio,
        0,
        Math.PI * 2,
      );
      surface.fill();
    }
    surface.restore();
  }

  function sink(): GuideSink {
    return {
      reference: (plan) => paintMedia(plan),
      ghost: (plan) => paintPose(plan, plan.tint),
      pinned: (plan) => paintPose(plan, plan.tint),
    };
  }

  function clear() {
    surface.clearRect(0, 0, canvas.width, canvas.height);
  }

  function measure(view: MediaSize, next?: number) {
    if (Number.isFinite(next) && (next as number) > 0) ratio = next as number;
    canvas.width = Math.max(1, Math.round(view.width * ratio));
    canvas.height = Math.max(1, Math.round(view.height * ratio));
    clear();
  }

  function render(plan: ReferencePlan) {
    clear();
    if (disposed) return 0;
    return renderReferenceLayers(plan, sink());
  }

  return {
    canvas,
    get ratio() {
      return ratio;
    },
    get disposed() {
      return disposed;
    },
    setMedia(next) {
      if (disposed) {
        releaseMedia(next);
        return;
      }
      if (media === next) return;
      releaseMedia(media);
      media = next;
    },
    render,
    resize(view, next) {
      measure(view, next);
    },
    setCamera(next) {
      cameraView = next;
    },
    async present(plan) {
      const target = media;
      if (disposed || !target) return false;
      if (!(await decoded(target)) || disposed) return false;
      if (target.element instanceof HTMLVideoElement) {
        const seek_s = plan.media?.seek_s;
        if (seek_s === undefined) return false;
        if (!(await seekTo(target.element, seek_s)) || disposed) return false;
      }
      render(plan);
      return true;
    },
    renderExport() {
      clear();
      return renderReferenceLayers(withoutGuides(), sink());
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const settle of [...pending]) settle(false);
      pending.clear();
      const owned = media;
      media = undefined;
      releaseMedia(owned);
      clear();
      canvas.remove();
    },
  };
}

/**
 * Builds the detached media element the plan names. The caller feeds it to the
 * layer, which owns it from then on; a handle that never reaches a layer is
 * released directly.
 */
export type GuideMediaOptions = {
  /**
   * Runs before the source is assigned, so a listener never misses a decode
   * that the browser finishes in the same task.
   */
  attach?(element: HTMLImageElement | HTMLVideoElement): void;
};

export function createGuideMedia(
  source: ReferenceMediaSource,
  options: GuideMediaOptions = {},
): GuideMedia {
  const url = source.url ?? "";
  if (source.kind === "video") {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.disablePictureInPicture = true;
    video.setAttribute("aria-hidden", "true");
    video.pause();
    options.attach?.(video);
    if (url) video.src = url;
    return { source, element: video };
  }
  const image = document.createElement("img");
  image.alt = "";
  image.draggable = false;
  image.decoding = "async";
  image.setAttribute("aria-hidden", "true");
  options.attach?.(image);
  if (url) image.src = url;
  return { source, element: image };
}

/** Releases a media handle that never reached a layer. */
export function disposeGuideMedia(media: GuideMedia | undefined) {
  if (!media) return;
  media.element.remove();
  if (media.element instanceof HTMLVideoElement) {
    media.element.pause();
    media.element.removeAttribute("src");
    media.element.load();
  } else {
    media.element.removeAttribute("src");
  }
}
