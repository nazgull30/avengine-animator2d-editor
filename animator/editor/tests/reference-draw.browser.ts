// Browser-side checks for the isolated guide drawing layer.
//
// The runner opens a real Chromium page, imports this module and receives plain
// numbers: canvas alpha/colour samples after each draw, the presented video
// frame index read back from the drawn surface, and the disposal state. Nothing
// here imports the stage, the preview or the WebGPU renderer.

import { defaults } from "../src/reference/media.ts";
import {
  createGuideBrowserLayer,
  createGuideMedia,
  type GuideMedia,
  type GuideBrowserLayer,
} from "../src/renderer/reference/browser.ts";
import { ghostTints, pinnedTint } from "../src/renderer/reference/ghosts.ts";
import { planReferenceLayers } from "../src/renderer/reference/plan.ts";
import { encodeVideo } from "../src/video/encode.ts";

const view = { width: 200, height: 200 };
const camera = { x: 100, y: 100, scale: 10 };

type Rgba = [number, number, number, number];

type Report = {
  image: { alpha: number; rgb: Rgba; count: number };
  hidden: { count: number; maxAlpha: number };
  transparent: { count: number; maxAlpha: number };
  ghosts: {
    node: Rgba;
    marker: Rgba;
    media: Rgba;
    expectedNode: Rgba;
    expectedMarker: Rgba;
  };
  video: {
    shown: number[];
    expected: number[];
    times: number[];
    targets: number[];
    duration: number;
  };
  exported: { count: number; maxAlpha: number };
  disposal: {
    disposed: boolean;
    canvases: number;
    videoSource: boolean;
    videoPaused: boolean;
    pendingSettled: boolean;
    afterDisposeCount: number;
    switchedCanvases: number;
    switchedWidth: number;
    mediaReleased: boolean;
  };
};

function affine(tx: number, ty: number) {
  return { m11: 1, m12: 0, m21: 0, m22: 1, tx, ty };
}

/** Two joints so the base dot and the selected marker never overlap. */
function sample() {
  return {
    nodes: [
      { id: "ghost.base", world: affine(0, 0) },
      { id: "ghost.joint", world: affine(0.8, 0) },
    ],
    slots: [],
    drawables: [],
  };
}

function host(size = view) {
  const element = document.createElement("div");
  element.style.cssText = `position:relative;width:${size.width}px;height:${size.height}px;background:#000`;
  document.body.appendChild(element);
  return element;
}

function pixels(layer: GuideBrowserLayer) {
  const context = layer.canvas.getContext("2d");
  if (!context) throw Error("missing 2D context");
  return context.getImageData(0, 0, layer.canvas.width, layer.canvas.height).data;
}

function at(layer: GuideBrowserLayer, x: number, y: number): Rgba {
  const context = layer.canvas.getContext("2d");
  if (!context) throw Error("missing 2D context");
  const [r, g, b, a] = context.getImageData(x, y, 1, 1).data;
  return [r, g, b, a];
}

function maxAlpha(layer: GuideBrowserLayer) {
  const data = pixels(layer);
  let max = 0;
  for (let at = 3; at < data.length; at += 4) max = Math.max(max, data[at]);
  return max;
}

function solidPng(color: string, size = 40) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) throw Error("missing 2D context");
  context.fillStyle = color;
  context.fillRect(0, 0, size, size);
  return canvas.toDataURL("image/png");
}

/** Over-composite one tinted dot over an opaque backdrop channel by channel. */
function over(top: number, bottom: number, alpha: number) {
  return Math.round(top * alpha + bottom * (1 - alpha));
}

function channels(color: number): [number, number, number] {
  return [(color >> 16) & 255, (color >> 8) & 255, color & 255];
}

function mediaPlan(
  source: { name: string; kind: "image" | "video"; url?: string },
  settings: Partial<typeof defaults>,
  time_s: number,
  duration_s: number,
  natural = { width: 40, height: 40 },
) {
  return planReferenceLayers(
    {
      source,
      settings: { ...defaults, ...settings },
      time_s,
      duration_s,
      view,
      natural,
      frame: 0,
      frame_count: 0,
      loop: false,
      onion: false,
      preview: false,
    },
    () => undefined,
  );
}

/** Grayscale frames spell a frame index in the drawn pixel value. */
function frameValue(index: number) {
  return 16 + index * 10;
}

async function footage(): Promise<{ url: string; duration: number; blob: Blob }> {
  const frames = 20;
  const rate = 10;
  const blob = await encodeVideo({
    format: "webm",
    size: 120,
    fps: rate,
    frameCount: frames,
    transparent: false,
    signal: new AbortController().signal,
    progress: () => {},
    draw: (canvas, index) => {
      const context = canvas.getContext("2d");
      if (!context) throw Error("missing 2D context");
      const value = frameValue(index);
      context.fillStyle = `rgb(${value}, ${value}, ${value})`;
      context.fillRect(0, 0, canvas.width, canvas.height);
    },
  });
  const url = URL.createObjectURL(blob);
  const probe = document.createElement("video");
  probe.muted = true;
  probe.preload = "auto";
  probe.src = url;
  await new Promise<void>((done, fail) => {
    probe.addEventListener("loadedmetadata", () => done(), { once: true });
    probe.addEventListener("error", () => fail(Error("footage failed to decode")), {
      once: true,
    });
  });
  const duration = probe.duration;
  probe.removeAttribute("src");
  probe.load();
  return { url, duration, blob };
}

export async function run(): Promise<Report> {
  // 1. Reference image: contain fit, opacity and a drawn frame on a real canvas.
  const imageLayer = createGuideBrowserLayer({ host: host(), view, ratio: 1 });
  const white = createGuideMedia({
    name: "white.png",
    kind: "image",
    url: solidPng("#fff"),
  });
  imageLayer.setMedia(white);
  const imagePlan = mediaPlan(
    { name: "white.png", kind: "image", url: white.source.url },
    { opacity: 0.5 },
    0,
    0,
  );
  if (!imagePlan) throw Error("no image plan");
  const count = (await imageLayer.present(imagePlan)) ? 1 : -1;
  const image = { alpha: at(imageLayer, 100, 100)[3], rgb: at(imageLayer, 100, 100), count };

  const hiddenPlan = mediaPlan(
    { name: "white.png", kind: "image", url: white.source.url },
    { visible: false },
    0,
    0,
  );
  if (!hiddenPlan) throw Error("no hidden plan");
  const hidden = { count: imageLayer.render(hiddenPlan), maxAlpha: maxAlpha(imageLayer) };

  const clearPlan = mediaPlan(
    { name: "white.png", kind: "image", url: white.source.url },
    { opacity: 0 },
    0,
    0,
  );
  if (!clearPlan) throw Error("no transparent plan");
  const transparent = {
    count: imageLayer.render(clearPlan),
    maxAlpha: maxAlpha(imageLayer),
  };
  imageLayer.dispose();
  white.element.removeAttribute("src");

  // 2. Ghosts and pin over an opaque black reference: the bottom-to-top order
  //    decides which tint wins where the guides overlap the media.
  const ghostLayer = createGuideBrowserLayer({
    host: host(),
    view,
    ratio: 1,
    camera,
  });
  const black = createGuideMedia({
    name: "black.png",
    kind: "image",
    url: solidPng("#000"),
  });
  ghostLayer.setMedia(black);
  const sampled = sample();
  const ghostPlan = planReferenceLayers(
    {
      source: { name: "black.png", kind: "image", url: black.source.url },
      settings: { ...defaults, opacity: 1, scale: 1 },
      time_s: 0.4,
      duration_s: 0,
      view,
      natural: { width: 40, height: 40 },
      frame: 5,
      frame_count: 20,
      loop: false,
      onion: true,
      preview: false,
      camera,
      selected: "ghost.joint",
      pinned: { sample: sampled, clip: "idle", skin: "default", time_s: 0.5 },
    },
    () => sampled,
  );
  await ghostLayer.present(ghostPlan);
  if (ghostLayer.render(ghostPlan) !== 4) {
    throw Error("expected reference, past, future and pinned guides");
  }
  // Node dot and selected marker get the same guide stack, so one composition
  // covers both; the media pixel below stays the opaque black reference.
  let composed: number[] = [0, 0, 0];
  let markerComposed: number[] = [0, 0, 0];
  for (const tint of [ghostTints.past, ghostTints.future, pinnedTint]) {
    const rgba = channels(tint.color);
    composed = composed.map((bottom, index) =>
      over(rgba[index], bottom, tint.overlay_alpha),
    );
    // The selected marker sits on its node, so its dot paints twice per guide.
    markerComposed = markerComposed
      .map((bottom, index) => over(rgba[index], bottom, tint.overlay_alpha))
      .map((bottom, index) => over(rgba[index], bottom, tint.overlay_alpha));
  }
  const ghosts = {
    node: at(ghostLayer, 100, 100),
    marker: at(ghostLayer, 108, 100),
    media: at(ghostLayer, 20, 20),
    expectedNode: [...composed, 255] as Rgba,
    expectedMarker: [...markerComposed, 255] as Rgba,
  };

  const exportCount = ghostLayer.render(ghostPlan) ? ghostLayer.renderExport() : -1;
  const exported = { count: exportCount, maxAlpha: maxAlpha(ghostLayer) };
  ghostLayer.dispose();

  // 3. A paused reference video: every plan seek presents the mapped frame.
  const media = await footage();
  const videoLayer = createGuideBrowserLayer({ host: host(), view, ratio: 1 });
  const handle: GuideMedia = createGuideMedia({
    name: "timecode.webm",
    kind: "video",
    url: media.url,
  });
  videoLayer.setMedia(handle);
  const shown: number[] = [];
  const times: number[] = [];
  const targets: number[] = [];
  const expectedFrames: number[] = [];
  const cases = [
    { time_s: 0.42, speed: 1, offset_s: 0, loop: false, frame: 3 },
    { time_s: 0.3, speed: 2, offset_s: 0, loop: false, frame: 12 },
    { time_s: 0.9, speed: 4, offset_s: 0, loop: true, frame: 1 },
  ];
  for (const entry of cases) {
    const duration = media.duration;
    const target = (entry.frame + 0.5) / 10;
    const offset_s = target - entry.time_s * entry.speed;
    const settings = { ...defaults, opacity: 1, speed: entry.speed, offset_s, loop: entry.loop };
    const plan = planReferenceLayers(
      {
        source: { name: "timecode.webm", kind: "video", url: media.url },
        settings,
        time_s: entry.time_s,
        duration_s: duration,
        view,
        natural: { width: 120, height: 120 },
        frame: 0,
        frame_count: 0,
        loop: false,
        onion: false,
        preview: false,
      },
      () => undefined,
    );
    if (plan?.media?.seek_s === undefined) {
      throw Error("no video seek in the plan");
    }
    if (!(await videoLayer.present(plan))) throw Error(`seek ${entry.frame} did not present`);
    const value = at(videoLayer, 100, 100)[0];
    shown.push(Math.round((value - 16) / 10));
    expectedFrames.push(entry.frame);
    times.push(handle.element instanceof HTMLVideoElement ? handle.element.currentTime : -1);
    targets.push(plan.media.seek_s);
  }

  // 4. Disposal on a project switch: no canvas, released video, settled waits.
  const switchHost = host({ width: 100, height: 100 });
  const switchLayer = createGuideBrowserLayer({
    host: switchHost,
    view: { width: 100, height: 100 },
    ratio: 1,
  });
  const switchMedia = createGuideMedia({
    name: "timecode.webm",
    kind: "video",
    url: media.url,
  });
  switchLayer.setMedia(switchMedia);
  const switchPlan = planReferenceLayers(
    {
      source: { name: "timecode.webm", kind: "video", url: media.url },
      settings: { ...defaults, opacity: 1 },
      time_s: 1.8,
      duration_s: media.duration,
      view: { width: 100, height: 100 },
      natural: { width: 120, height: 120 },
      frame: 0,
      frame_count: 0,
      loop: false,
      onion: false,
      preview: false,
    },
    () => undefined,
  );
  const pendingPresent = switchLayer.present(switchPlan);
  switchLayer.dispose();
  const pendingSettled = await pendingPresent;
  const video = switchMedia.element as HTMLVideoElement;
  const videoSource = video.hasAttribute("src");
  const videoPaused = video.paused;
  const mediaReleased = video.readyState === 0;
  switchLayer.setMedia(createGuideMedia({ name: "late.png", kind: "image" }));
  const afterDisposeCount = switchLayer.render(switchPlan);
  const canvasesAfterDispose = switchHost.querySelectorAll("canvas").length;

  const switched = createGuideBrowserLayer({
    host: switchHost,
    view: { width: 100, height: 100 },
    ratio: 1,
  });
  const switchedMedia = createGuideMedia({
    name: "white.png",
    kind: "image",
    url: solidPng("#fff"),
  });
  switched.setMedia(switchedMedia);
  const switchedPlan = planReferenceLayers(
    {
      source: { name: "white.png", kind: "image", url: switchedMedia.source.url },
      settings: { ...defaults, opacity: 1 },
      time_s: 0,
      duration_s: 0,
      view: { width: 100, height: 100 },
      natural: { width: 40, height: 40 },
      frame: 0,
      frame_count: 0,
      loop: false,
      onion: false,
      preview: false,
    },
    () => undefined,
  );
  await switched.present(switchedPlan);
  switched.render(switchedPlan);

  videoLayer.dispose();

  // 5. Leave one real layer rendered for the runner's Chromium screenshot.
  const shotHost = host({ width: 120, height: 120 });
  shotHost.id = "guide-shot";
  shotHost.style.cssText += ";position:fixed;left:0;top:0";
  const shotLayer = createGuideBrowserLayer({
    host: shotHost,
    view: { width: 120, height: 120 },
    ratio: 1,
  });
  const shotMedia = createGuideMedia({
    name: "white.png",
    kind: "image",
    url: solidPng("#fff"),
  });
  shotLayer.setMedia(shotMedia);
  const shotPlan = mediaPlan(
    { name: "white.png", kind: "image", url: shotMedia.source.url },
    { opacity: 0.5 },
    0,
    0,
  );
  if (!shotPlan) throw Error("no screenshot plan");
  await shotLayer.present(shotPlan);
  shotLayer.render(shotPlan);

  return {
    image,
    hidden,
    transparent,
    ghosts,
    video: { shown, expected: expectedFrames, times, targets, duration: media.duration },
    exported,
    disposal: {
      disposed: switchLayer.disposed,
      canvases: canvasesAfterDispose,
      videoSource,
      videoPaused,
      pendingSettled,
      afterDisposeCount,
      switchedCanvases: switchHost.querySelectorAll("canvas").length,
      switchedWidth: switched.canvas.width,
      mediaReleased,
    },
  };
}
