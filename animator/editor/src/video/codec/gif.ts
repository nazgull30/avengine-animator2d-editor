import { throwIfAborted, VideoEncodeError } from "./errors";
import type { CodecRequest } from "./types";

/**
 * Maximum pixel bytes buffered for the palette sampling pass. The first few
 * frames are kept in memory so the global palette can be computed without
 * painting any frame twice: `draw()` is still called exactly once per frame.
 */
const SAMPLE_BYTE_BUDGET = 24 * 1024 * 1024;
const MAX_SAMPLED_FRAMES = 8;


/**
 * Interpretation of the caller's retry-ladder value. `encode.ts` walks
 * `[256, 128, 64, 32]` (255 first for transparent output) as "best setting
 * first, cheapest last", so a lower value asks for a smaller file.
 *
 * A rung chooses two things:
 *
 * 1. `colors` — the size of the one global colour table. The table is written
 *    once for the whole file, so this is purely a fidelity/code-width dial: a
 *    smaller table merges nearby shades, which both shortens the LZW codes and
 *    lets more pixels keep the index they already show.
 * 2. `frameStep` — emit one frame in `frameStep` and stretch the delays, which
 *    keeps the duration and the motion at a lower frame rate.
 *
 * There is deliberately no per-channel tolerance. An opaque pixel is left
 * unpainted only when its quantized index is exactly the index already on
 * screen, so what a viewer sees is always exactly the quantized target of the
 * current frame: nothing can drift, and no contour can be skipped for being
 * numerically close (a black outline over the editor's `#21252d` background is
 * only 45 levels away and still repaints).
 *
 * The size is therefore bought with palette size and frame rate, never with
 * visible error. The last rung uses 192 entries at one frame in five to
 * preserve shadow detail at a lower frame rate.
 */
interface GifPlan {
  /** Palette colour entries, excluding the reserved delta marker. */
  colors: number;
  /** Emit one of every `frameStep` frames, stretching delays to keep duration. */
  frameStep: number;
}

function planFor(colors: number, transparent: boolean): GifPlan {
  const usable = Math.min(256, Math.max(2, Math.floor(colors)));
  if (transparent) return { colors: usable, frameStep: 1 };
  if (usable >= 192) return { colors: 256, frameStep: 1 };
  if (usable >= 96) return { colors: 192, frameStep: 2 };
  if (usable >= 48) return { colors: 160, frameStep: 3 };
  // The last rung emits one frame in five; dropping from 40 to 24 emitted
  // frames more than pays for going back to a 192-entry table, which keeps the
  // characters' shading far closer than 128 entries would.
  return { colors: 192, frameStep: 5 };
}

/** Colour bits needed to address `entries` palette slots, at least the GIF minimum. */
function bitsFor(entries: number): number {
  let bits = 1;
  while (1 << bits < entries) bits += 1;
  return Math.max(2, bits);
}

/**
 * GIF encoding runs entirely in JavaScript: no WebCodecs support exists for
 * GIF. Two encoders share one structure:
 *
 * - One palette is quantized from frames sampled across the clip and written as
 *   the global colour table, so colours stay stable from frame to frame and no
 *   per-frame colour table is stored.
 * - Opaque output is stored as a chain of deltas: a pixel is left unpainted
 *   only when its quantized index is exactly the index already on screen, so
 *   the displayed colour is always the quantized target of the current frame
 *   and nothing can drift. Unpainted pixels get the reserved marker index and
 *   `dispose: 1` keeps the previous frame in place. The marker is a real
 *   palette slot that pixel matching never sees, so no visible pixel can be
 *   matched onto it and turn transparent.
 * - Because the delta is exact at the index level, a contour is never skipped
 *   for being numerically close to the colour behind it: a black outline over
 *   the editor's `#21252d` background is 45 levels away and repaints, which is
 *   what removes the trails on dark backgrounds. Size is bought with palette
 *   size and frame rate, never with visible error.
 * - Transparent output cannot use deltas: a pixel that becomes transparent
 *   would leave the previous frame showing through instead of being cleared.
 *   It writes every frame in full with `dispose: 2` on the same global palette
 *   and forces fully transparent pixels onto one reserved index.
 *
 * Frame delays are distributed in centiseconds with a running round, so the
 * summed duration matches `frameCount / fps` instead of accumulating the
 * per-frame rounding error.
 */
export async function encodeGif(request: CodecRequest, colors: number): Promise<Blob & { gif: GifTimeline }> {
  const { GIFEncoder, quantize, applyPalette } = await import("gifenc");
  const { size, fps, frameCount, transparent, signal, progress } = request;

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { alpha: transparent, willReadFrequently: true });
  if (!ctx) throw new VideoEncodeError("encoder_failed", "Canvas 2D is unavailable");

  const plan = planFor(colors, transparent);
  const format = transparent ? "rgba4444" : "rgb565";
  const pixelBytes = size * size * 4;

  /** Source frame indices that are written to the file, in order. */
  const kept: number[] = [];
  for (let index = 0; index < frameCount; index += plan.frameStep) kept.push(index);
  if (kept[kept.length - 1] !== frameCount - 1) kept.push(frameCount - 1);

  const drawFrame = async (index: number): Promise<Uint8ClampedArray> => {
    try {
      await request.draw(canvas, index);
    } catch (error) {
      throw new VideoEncodeError(
        "frame_draw",
        `draw() failed for frame ${index}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return ctx.getImageData(0, 0, size, size).data;
  };

  // ---- Palette sampling -------------------------------------------------
  // One draw per frame is part of the contract, so sampled frames are buffered
  // and reused for encoding instead of being repainted.
  const sampledFrames = Math.max(
    1,
    Math.min(MAX_SAMPLED_FRAMES, Math.floor(SAMPLE_BYTE_BUDGET / pixelBytes)),
  );
  const sampleCount = Math.min(sampledFrames, kept.length);
  const sampledIndices = new Set<number>();
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const position = Math.round((sample * (kept.length - 1)) / Math.max(1, sampleCount - 1));
    sampledIndices.add(kept[position]);
  }

  const buffered = new Map<number, Uint8ClampedArray>();
  const samplePixels = new Uint8Array(pixelBytes * sampledIndices.size);
  let sampled = 0;
  for (const index of [...sampledIndices].sort((a, b) => a - b)) {
    throwIfAborted(signal);
    const pixels = await drawFrame(index);
    buffered.set(index, pixels);
    samplePixels.set(pixels, pixelBytes * sampled);
    sampled += 1;
    // Yield so a long GIF export stays cancellable and keeps the tab responsive.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    throwIfAborted(signal);
  }

  // ---- Global palette ---------------------------------------------------
  // Two slots are reserved and are never a matching target: the opaque delta
  // marker and the transparent clear slot. Matching a real pixel onto a
  // reserved slot writes "leave whatever is already on screen here", which is
  // exactly the ghost/trail defect: dark pixels vanished and the previous
  // frame kept showing through. Both slots are therefore kept out of
  // `matchPalette`, which is the only table `applyPalette` ever sees, and
  // appended afterwards at a known index.
  let palette: number[][];
  let matchPalette: number[][];
  let transparentIndex = -1;
  let markerIndex = -1;
  let colorDepth: number;
  if (transparent) {
    const quantized = quantize(samplePixels, Math.min(255, plan.colors), {
      format: "rgba4444",
      oneBitAlpha: true,
    });
    const found = quantized.findIndex((entry) => (entry[3] ?? 255) === 0);
    matchPalette = found < 0 ? quantized : quantized.filter((_, at) => at !== found);
    // A sampled-frames palette may lack a clear slot, but a later frame may
    // still need one, so it is appended when missing.
    const clearEntry: number[] = found < 0 ? [0, 0, 0, 0] : quantized[found];
    transparentIndex = matchPalette.length;
    palette = [...matchPalette, clearEntry];
    colorDepth = bitsFor(palette.length);
  } else {
    matchPalette = quantize(samplePixels, Math.min(255, plan.colors), { format: "rgb565" });
    markerIndex = matchPalette.length;
    palette = [...matchPalette, [0, 0, 0]];
    colorDepth = bitsFor(palette.length);
  }

  // ---- Encode -----------------------------------------------------------
  const gif = GIFEncoder();
  let emittedCentiseconds = 0;
  /** Indexed pixels of the previous opaque frame, as actually displayed. */
  let previous: Uint8Array | null = null;
  let reported = 0;

  const report = (value: number): void => {
    const fraction = Math.min(1, Math.max(0, value));
    if (fraction <= reported) return;
    reported = fraction;
    progress(fraction);
  };

  for (let position = 0; position < kept.length; position += 1) {
    throwIfAborted(signal);
    const sourceIndex = kept[position];
    const bufferedPixels = buffered.get(sourceIndex);
    if (bufferedPixels) buffered.delete(sourceIndex);
    const pixels = bufferedPixels ?? (await drawFrame(sourceIndex));
    const indexed = applyPalette(pixels, matchPalette, format);

    let frameIndices: Uint8Array = indexed;
    if (transparent) {
      for (let pixel = 0, offset = 3; pixel < indexed.length; pixel += 1, offset += 4) {
        if (pixels[offset] < 128) indexed[pixel] = transparentIndex;
      }
    } else if (previous) {
      // Delta chain: a pixel is left unpainted only when its quantized index is
      // exactly the index already on screen. The displayed colour is therefore
      // always the quantized target of the current frame, never an older shade:
      // no tolerance, no contour skipped, no anchor to drift from.
      frameIndices = indexed.slice();
      for (let pixel = 0; pixel < indexed.length; pixel += 1) {
        const shown = previous[pixel];
        if (shown === markerIndex || shown === transparentIndex) {
          // A reserved slot in the baseline means "not really painted"; the
          // palettes above make this impossible, so repaint rather than guess.
          continue;
        }
        if (indexed[pixel] === shown) frameIndices[pixel] = markerIndex;
      }
    }

    const nextSource = position + 1 < kept.length ? kept[position + 1] : frameCount;
    const targetCentiseconds = Math.round((nextSource * 100) / fps);
    const delayCentiseconds = Math.max(1, targetCentiseconds - emittedCentiseconds);
    emittedCentiseconds += delayCentiseconds;

    if (transparent) {
      gif.writeFrame(frameIndices, size, size, {
        // The global colour table is written with the first frame only.
        palette: position === 0 ? palette : undefined,
        colorDepth,
        delay: delayCentiseconds * 10,
        repeat: position === 0 ? 0 : undefined,
        // Restore to background so a cleared pixel really stays transparent.
        dispose: 2,
        transparent: true,
        transparentIndex,
      });
    } else {
      gif.writeFrame(frameIndices, size, size, {
        palette: position === 0 ? palette : undefined,
        colorDepth,
        delay: delayCentiseconds * 10,
        repeat: position === 0 ? 0 : undefined,
        // Keep the previous frame so unchanged pixels can stay unpainted.
        dispose: 1,
        transparent: position > 0,
        transparentIndex: position > 0 ? markerIndex : 0,
      });
    }

    if (!transparent) previous = indexed;
    report((sourceIndex + 1) / frameCount);
    // Yield so a long GIF export stays cancellable and keeps the tab responsive.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    throwIfAborted(signal);
  }

  if (reported < 1) report(1);
  gif.finish();
  const blob = new Blob([gif.bytesView() as BlobPart], { type: "image/gif" });
  return Object.assign(blob, {
    gif: { size, frames: kept.length, centiseconds: emittedCentiseconds },
  });
}

export interface GifTimeline {
  size: number;
  frames: number;
  centiseconds: number;
}
