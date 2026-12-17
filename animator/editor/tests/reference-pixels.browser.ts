// Pixel metrics for reference-frame comparisons.
//
// Every source (stage canvas, exported PNG frame, decoded video frame) is
// reduced to the same small text record before it leaves the browser: coverage,
// a painted-pixel bounding box, the mean colour of painted pixels and a
// 16x16 occupancy grid. No image bytes cross into a test report, so a failure
// can be read and diffed as numbers.
//
// "Painted" means noticeably different from the backdrop, measured against the
// median corner pixel. That works for an opaque stage backdrop and for a
// transparent PNG frame, where the corner is fully clear.

export type PixelMetrics = {
  width: number;
  height: number;
  /** Pixels that differ from the backdrop by more than the paint threshold. */
  coverage: number;
  /** Painted extent in pixels, or null when nothing is painted. */
  bbox: [number, number, number, number] | null;
  /** Mean unpremultiplied RGB of the painted pixels. */
  mean: [number, number, number];
  /** Painted counts per 16x16 cell, row-major. */
  grid: number[];
  /**
   * Mean RGB over *every* pixel of each 16x16 cell, row-major, three values per
   * cell. Occupancy alone cannot see a textured mesh whose folds move inside an
   * unchanged silhouette; this can.
   */
  colors: number[];
};

export const GRID_COLUMNS = 16;
export const GRID_ROWS = 16;

// L1 distance across RGBA from the backdrop. Below this the pixel is a shading
// or codec artifact rather than artwork: 24/1020 cannot hide a real shape.
const PAINT = 24;

function backdrop(pixels: Uint8ClampedArray, width: number, height: number) {
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + width - 1) * 4,
  ].map((offset) => [
    pixels[offset],
    pixels[offset + 1],
    pixels[offset + 2],
    pixels[offset + 3],
  ]);
  return [0, 1, 2, 3].map((channel) => {
    const values = corners.map((corner) => corner[channel]).sort((a, b) => a - b);
    return values[1];
  });
}

/** Reduce one decoded frame to text metrics. */
export function metricsOf(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): PixelMetrics {
  const base = backdrop(pixels, width, height);
  const cells = GRID_COLUMNS * GRID_ROWS;
  const grid = new Array<number>(cells).fill(0);
  const counts = new Array<number>(cells).fill(0);
  const colors = new Array<number>(cells * 3).fill(0);
  let coverage = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let y = 0; y < height; y += 1) {
    const row = Math.min(GRID_ROWS - 1, Math.floor((y * GRID_ROWS) / height));
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const column = Math.min(GRID_COLUMNS - 1, Math.floor((x * GRID_COLUMNS) / width));
      const cell = row * GRID_COLUMNS + column;
      counts[cell] += 1;
      colors[cell * 3] += pixels[offset];
      colors[cell * 3 + 1] += pixels[offset + 1];
      colors[cell * 3 + 2] += pixels[offset + 2];
      const distance =
        Math.abs(pixels[offset] - base[0]) +
        Math.abs(pixels[offset + 1] - base[1]) +
        Math.abs(pixels[offset + 2] - base[2]) +
        Math.abs(pixels[offset + 3] - base[3]);
      if (distance <= PAINT) continue;
      coverage += 1;
      grid[cell] += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sumR += pixels[offset];
      sumG += pixels[offset + 1];
      sumB += pixels[offset + 2];
    }
  }
  return {
    width,
    height,
    coverage,
    bbox: coverage ? [minX, minY, maxX, maxY] : null,
    mean: coverage
      ? [
          Math.round(sumR / coverage),
          Math.round(sumG / coverage),
          Math.round(sumB / coverage),
        ]
      : [0, 0, 0],
    grid,
    colors: colors.map((total, index) =>
      Math.round(total / Math.max(1, counts[Math.floor(index / 3)])),
    ),
  };
}

function bytesOf(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

async function bitmapMetrics(bitmap: ImageBitmap) {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  if (!context) throw Error("no 2D context for a decoded frame");
  context.drawImage(bitmap, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return metricsOf(data, width, height);
}

/** Decode one PNG frame (base64) to metrics. */
export async function metricsFromPng(text: string): Promise<PixelMetrics> {
  const bytes = bytesOf(text);
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50) throw Error("frame is not a PNG");
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  try {
    return await bitmapMetrics(bitmap);
  } finally {
    bitmap.close();
  }
}

/**
 * Decode the frames at selected times of one video (base64) to metrics.
 *
 * A paused element only decodes from the nearest keyframe, and real-time
 * playback in headless Chromium drops presented frames, so neither is a
 * reliable frame source on its own. Instead each probe seeks slightly before
 * its target and plays forward until the requested frame is presented:
 * decoding then runs in order from that keyframe, which reconstructs the frame
 * completely, and the burst stops as soon as the target is reached.
 *
 * `background` is painted under every frame because the codec may carry alpha.
 * The reported `time` is the presented media time, so a caller can tell an
 * exact hit from a neighbouring frame.
 */
export async function metricsFromVideo(
  text: string,
  background: [number, number, number],
  times: number[],
): Promise<{ time: number; metrics: PixelMetrics }[]> {
  const bytes = bytesOf(text);
  const url = URL.createObjectURL(new Blob([bytes], { type: "video/webm" }));
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  const settle = () =>
    new Promise<void>((resolve) => {
      const done = () => resolve();
      if ("requestVideoFrameCallback" in video) video.requestVideoFrameCallback(done);
      setTimeout(done, 400);
    });
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(Error("video decode failed"));
    });
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) throw Error("no 2D context for a decoded video");
    const paint = () => {
      context.fillStyle = `rgb(${background[0]}, ${background[1]}, ${background[2]})`;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(video, 0, 0);
      const { data, width, height } = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      );
      return metricsOf(data, width, height);
    };
    const seekTo = async (time: number) => {
      video.currentTime = time;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (Math.abs(video.currentTime - time) < 0.01) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await settle();
    };
    // One burst decodes forward from a pre-roll seek and paints every
    // presented frame until the target time is reached.
    const burst = async (time: number) => {
      const start = Math.min(
        Math.max(0, time - 0.2),
        Math.max(0, video.duration - 1.5 / 30),
      );
      await seekTo(start);
      const painted: { time: number; metrics: PixelMetrics }[] = [];
      await new Promise<void>((resolve) => {
        let finished = false;
        const stop = () => {
          if (finished) return;
          finished = true;
          video.pause();
          resolve();
        };
        const next = (_now: number, meta: { mediaTime: number }) => {
          painted.push({ time: meta.mediaTime, metrics: paint() });
          if (meta.mediaTime >= time - 0.01 || video.ended) {
            stop();
            return;
          }
          video.requestVideoFrameCallback(next);
        };
        video.requestVideoFrameCallback(next);
        video.addEventListener("ended", stop, { once: true });
        void video.play().catch(stop);
        setTimeout(stop, 4000);
      });
      return painted;
    };
    const result: { time: number; metrics: PixelMetrics }[] = [];
    for (const time of times) {
      // Headless presentation is flaky, and a burst can decode only part of a
      // frame. Retry and keep the attempt that carried the most ink: a fully
      // reconstructed frame always paints more than a partial one.
      let best: { time: number; metrics: PixelMetrics } | null = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const painted = await burst(time).catch(() => []);
        if (!painted.length) continue;
        const fullest = Math.max(...painted.map((entry) => entry.metrics.coverage));
        const usable = painted.filter((entry) => entry.metrics.coverage >= fullest / 2);
        const candidate = usable.reduce((closest, entry) =>
          Math.abs(entry.time - time) < Math.abs(closest.time - time) ? entry : closest,
        );
        if (!best || candidate.metrics.coverage > best.metrics.coverage) best = candidate;
      }
      if (!best) {
        // Last resort: read the paused surface at the requested time. A frame
        // decoded from the nearest keyframe may be partial, but it still shows
        // where the reel is, and the caller records its media time.
        await seekTo(time);
        best = { time: video.currentTime, metrics: paint() };
      }
      result.push(best);
    }
    return result;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
