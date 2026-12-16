import { VideoEncodeError } from "./errors";
import { encodeFrames, selectCodec, type CodecCandidate } from "./webcodecs";
import { WebmWriter, webmColourFrom, type WebmColour } from "./webm-writer";
import type { CodecRequest } from "./types";

const WEBM_CANDIDATES: ReadonlyArray<CodecCandidate & { container: string }> = [
  { codec: "vp09.00.10.08", label: "VP9", container: "V_VP9" },
  { codec: "vp8", label: "VP8", container: "V_VP8" },
  { codec: "av01.0.04M.08", label: "AV1", container: "V_AV1" },
];

/**
 * Alpha WebM is only decodable by Chromium with a VP8 colour track plus a VP8
 * alpha layer; VP9 and AV1 carry no alpha stream here.
 */
const WEBM_ALPHA_CANDIDATES: ReadonlyArray<CodecCandidate & { container: string }> = [
  { codec: "vp8", label: "VP8", container: "V_VP8" },
];

export async function encodeWebm(request: CodecRequest, bitrate: number): Promise<Blob> {
  const candidates = request.transparent ? WEBM_ALPHA_CANDIDATES : WEBM_CANDIDATES;
  const picked = await selectCodec(candidates, (codec) => ({
    codec,
    width: request.size,
    height: request.size,
    bitrate,
    framerate: request.fps,
    latencyMode: "quality",
  }));
  if (!picked) {
    throw new VideoEncodeError(
      "codec_unavailable",
      request.transparent
        ? "This browser has no VP8 encoder, which alpha WebM requires"
        : "This browser has no WebM video encoder (tried VP9, VP8 and AV1)",
    );
  }
  const container = candidates.find((entry) => entry.codec === picked.candidate.codec)!;
  // The track header is written with the first chunk, once the encoder has
  // reported the colour space it actually produced. Until then there is no
  // colour evidence, so the writer falls back to the measured BT.601 limited
  // pair.
  let writer: WebmWriter | null = null;
  const writerFor = (colour: WebmColour): WebmWriter => {
    writer ??= new WebmWriter(
      {
        width: request.size,
        height: request.size,
        fps: request.fps,
        codecId: container.container,
        alpha: request.transparent,
        colour,
      },
      // Matroska `Duration` is expressed in TimestampScale units (milliseconds).
      (request.frameCount * 1000) / request.fps,
    );
    return writer;
  };

  return encodeFrames(
    request,
    picked.config,
    {
      chunk(chunk, meta, alpha) {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const timestampMs = Math.round(chunk.timestamp / 1000);
        writerFor(webmColourFrom(meta?.decoderConfig?.colorSpace)).addFrame(
          data,
          timestampMs,
          chunk.type === "key",
          alpha,
        );
      },
      finalize() {
        const active = writer ?? writerFor(webmColourFrom(undefined));
        return new Blob([active.finish() as BlobPart], { type: "video/webm" });
      },
    },
    { alphaLayer: request.transparent && container.container !== "V_AV1" },
  );
}
