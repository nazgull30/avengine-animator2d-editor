import { throwIfAborted, VideoEncodeError } from "./errors";
import type { CodecRequest } from "./types";

/** A codec the pipeline may try, most preferred first. */
export interface CodecCandidate {
  /** WebCodecs codec string, e.g. `vp09.00.10.08`. */
  codec: string;
  /** Container-level codec label stored by the muxer. */
  label: string;
}

export interface StreamProducer {
  /**
   * Feed one encoded video chunk; `alpha` carries an optional alpha layer payload and
   * `meta` the encoder's decoder configuration for the container.
   */
  chunk(
    chunk: EncodedVideoChunk,
    meta: EncodedVideoChunkMetadata | undefined,
    alpha?: Uint8Array,
  ): void;
  /** Collect the finished file once the encoder flushed. */
  finalize(): Blob;
}

/** Pick the first codec the browser can actually encode, without silent substitution. */
export async function selectCodec(
  candidates: readonly CodecCandidate[],
  config: (codec: string) => VideoEncoderConfig,
): Promise<{ candidate: CodecCandidate; config: VideoEncoderConfig } | null> {
  if (typeof VideoEncoder === "undefined") return null;
  for (const candidate of candidates) {
    const full = config(candidate.codec);
    try {
      const support = await VideoEncoder.isConfigSupported(full);
      if (support.supported) return { candidate, config: support.config ?? full };
    } catch {
      // An unsupported codec string throws; try the next candidate.
    }
  }
  return null;
}

const KEYFRAME_INTERVAL_S = 1;
const MAX_QUEUE = 6;

/**
 * Build the alpha layer image: full-range I420 whose luma is the source alpha
 * byte, chroma neutral. The source canvas is also flattened to opaque colour so
 * the colour plane keeps the un-premultiplied RGB instead of alpha-darkened RGB.
 */
function alphaPlanes(ctx: CanvasRenderingContext2D, size: number): Uint8Array {
  const pixels = ctx.getImageData(0, 0, size, size).data;
  const ySize = size * size;
  const planes = new Uint8Array(ySize + (ySize >> 1));
  planes.fill(128, ySize);
  for (let pixel = 0, offset = 3; pixel < ySize; pixel += 1, offset += 4) {
    planes[pixel] = pixels[offset];
    pixels[offset] = 255;
  }
  // `getImageData` returns un-premultiplied bytes; painting them back at alpha
  // 255 keeps the encoded colour identical to the drawn colour.
  ctx.putImageData(new ImageData(pixels, size, size), 0, 0);
  return planes;
}

/** Stream every frame of the request through a WebCodecs encoder into `producer`. */
export async function encodeFrames(
  request: CodecRequest,
  config: VideoEncoderConfig,
  producer: StreamProducer,
  options: { alphaLayer: boolean },
): Promise<Blob> {
  const { size, fps, frameCount, signal } = request;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { alpha: options.alphaLayer || request.transparent });
  if (!ctx) throw new VideoEncodeError("encoder_failed", "Canvas 2D is unavailable");

  const frameDurationUs = Math.round(1_000_000 / fps);
  const keyInterval = Math.max(1, Math.round(fps * KEYFRAME_INTERVAL_S));

  let failure: Error | null = null;
  const fail = (error: unknown) => {
    failure ??= error instanceof Error ? error : new Error(String(error));
  };

  // Alpha is transported as a second, independent VP8 layer: the browser
  // encoders here reject `alpha: "keep"`, so the pipeline encodes the alpha
  // plane itself and pairs it with the colour chunk by timestamp.
  const pendingColor = new Map<
    number,
    { chunk: EncodedVideoChunk; meta: EncodedVideoChunkMetadata | undefined }
  >();
  const pendingAlpha = new Map<number, Uint8Array>();
  const flushPairs = () => {
    for (const [timestamp, entry] of pendingColor) {
      const alpha = pendingAlpha.get(timestamp);
      if (!alpha) continue;
      pendingColor.delete(timestamp);
      pendingAlpha.delete(timestamp);
      try {
        producer.chunk(entry.chunk, entry.meta, alpha);
      } catch (error) {
        fail(error);
      }
    }
  };

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (failure) return;
      if (!options.alphaLayer) {
        try {
          producer.chunk(chunk, meta);
        } catch (error) {
          fail(error);
        }
        return;
      }
      pendingColor.set(chunk.timestamp, { chunk, meta });
      flushPairs();
    },
    error: fail,
  });

  let alphaEncoder: VideoEncoder | null = null;
  if (options.alphaLayer) {
    alphaEncoder = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        pendingAlpha.set(chunk.timestamp, data);
        flushPairs();
      },
      error: fail,
    });
    // The alpha plane is separate video data inside the same file, so its
    // budget must follow the requested file budget instead of a fixed rate.
    const colourBitrate = config.bitrate ?? Math.round(size * size * fps * 0.09);
    alphaEncoder.configure({
      codec: "vp8",
      width: size,
      height: size,
      bitrate: Math.max(40_000, Math.min(2_000_000, Math.round(colourBitrate * 0.35))),
      framerate: fps,
      latencyMode: "quality",
    });
  }

  const waitForQueue = async (target: VideoEncoder): Promise<void> => {
    while (target.encodeQueueSize > MAX_QUEUE) {
      throwIfAborted(signal);
      if (failure) throw failure;
      await new Promise<void>((resolve) => {
        const done = () => {
          target.removeEventListener("dequeue", done);
          resolve();
        };
        target.addEventListener("dequeue", done);
      });
    }
  };

  encoder.configure(config);
  try {
    for (let index = 0; index < frameCount; index += 1) {
      throwIfAborted(signal);
      if (failure) throw failure;

      try {
        await request.draw(canvas, index);
      } catch (error) {
        throw new VideoEncodeError(
          "frame_draw",
          `draw() failed for frame ${index}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }

      const timestamp = index * frameDurationUs;
      if (alphaEncoder) {
        // The alpha plane is its own full-range grey image: luma carries the
        // original alpha byte and both chroma planes stay neutral. Feeding an
        // explicit I420 frame avoids the encoder's limited-range RGB to YUV
        // conversion, which mapped alpha 0 to luma 16 and alpha 255 to 235.
        const planes = alphaPlanes(ctx, size);
        const alphaFrame = new VideoFrame(planes, {
          format: "I420",
          codedWidth: size,
          codedHeight: size,
          timestamp,
          duration: frameDurationUs,
          colorSpace: {
            primaries: "bt709",
            transfer: "bt709",
            matrix: "bt709",
            fullRange: true,
          },
        });
        try {
          alphaEncoder.encode(alphaFrame, { keyFrame: true });
        } finally {
          alphaFrame.close();
        }
        await waitForQueue(alphaEncoder);
      }

      const frame = new VideoFrame(canvas, {
        timestamp,
        duration: frameDurationUs,
        // The colour plane is always opaque when alpha has its own layer: the
        // browser must not premultiply the colour bytes again.
        alpha: request.transparent && !options.alphaLayer ? "keep" : "discard",
      });
      try {
        encoder.encode(frame, { keyFrame: index % keyInterval === 0 });
      } finally {
        frame.close();
      }
      await waitForQueue(encoder);
      request.progress((index + 1) / frameCount);
    }

    await encoder.flush();
    if (alphaEncoder) await alphaEncoder.flush();
    throwIfAborted(signal);
    if (failure) throw failure;
    if (pendingColor.size > 0 || pendingAlpha.size > 0) {
      throw new VideoEncodeError("encoder_failed", "Unpaired alpha layers after flush");
    }
    return producer.finalize();
  } finally {
    if (encoder.state !== "closed") encoder.close();
    if (alphaEncoder && alphaEncoder.state !== "closed") alphaEncoder.close();
  }
}
