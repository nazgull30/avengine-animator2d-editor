import { VideoEncodeError } from "./errors";
import { encodeFrames, selectCodec, type CodecCandidate } from "./webcodecs";
import type { CodecRequest } from "./types";

/**
 * MP4 candidates, most preferred first, H.264 only.
 *
 * H.264 in `avc1` + a populated `avcC` is the one video track every common
 * player decodes: AVFoundation/QuickTime, Windows Media, Android, browsers.
 * AV1-in-MP4 is deliberately not a fallback — most desktop players cannot
 * decode it, so a "successful" export would be an unplayable file. When a
 * browser has no H.264 encoder the export fails with `codec_unavailable`
 * instead of writing something the user cannot open.
 */
const MP4_CANDIDATES: ReadonlyArray<CodecCandidate & { container: "avc" }> = [
  { codec: "avc1.640028", label: "H.264 High 4.0", container: "avc" },
  { codec: "avc1.4d002a", label: "H.264 Main 4.2", container: "avc" },
  { codec: "avc1.42001f", label: "H.264 Baseline 3.1", container: "avc" },
];

/** NAL framing a WebCodecs H.264 chunk actually uses. */
export type AvcSampleFormat = "avcc" | "annexb";

/** Parsed `AVCDecoderConfigurationRecord` fields this pipeline cares about. */
export interface AvcDecoderConfig {
  configurationVersion: number;
  profileIndication: number;
  profileCompatibility: number;
  levelIndication: number;
  nalLengthSize: number;
  sps: Uint8Array[];
  pps: Uint8Array[];
}

const NAL_TYPE_SPS = 7;
const NAL_TYPE_PPS = 8;

/** Byte length of the start code at `offset`, or 0 when there is none. */
function startCodeLength(data: Uint8Array, offset: number): number {
  if (offset + 3 <= data.length && data[offset] === 0 && data[offset + 1] === 0) {
    if (data[offset + 2] === 1) return 3;
    if (offset + 4 <= data.length && data[offset + 2] === 0 && data[offset + 3] === 1) return 4;
  }
  return 0;
}

/**
 * Split an Annex-B byte stream into NAL units without start codes. Trailing
 * zero bytes of a start code are not part of the NAL, so a `00 00 00 01` and a
 * `00 00 01` stream both produce identical units.
 */
export function splitAnnexBNals(data: Uint8Array): Uint8Array[] {
  const nals: Uint8Array[] = [];
  let cursor = 0;
  let start = -1;
  while (cursor < data.length) {
    const size = startCodeLength(data, cursor);
    if (size > 0) {
      if (start >= 0) {
        let end = cursor;
        while (end > start && data[end - 1] === 0) end -= 1;
        if (end > start) nals.push(data.subarray(start, end));
      }
      cursor += size;
      start = cursor;
      continue;
    }
    cursor += 1;
  }
  if (start >= 0) {
    let end = data.length;
    while (end > start && data[end - 1] === 0) end -= 1;
    if (end > start) nals.push(data.subarray(start, end));
  }
  return nals;
}

/**
 * True when a sample *starts* like an Annex-B stream.
 *
 * Ambiguous on its own: a length-prefixed AVCC sample whose first NAL unit is
 * 256..511 bytes long begins `00 00 01 xx`, which is byte-identical to a 3-byte
 * start code, and a 1-byte NAL would look like a 4-byte start code. Chromium's
 * H.264 output really does produce such samples, so callers must not decide
 * framing from this alone; use `detectAvcSampleFraming`, which validates the
 * whole sample and prefers a decoder description's declared length size.
 */
export function isAnnexB(data: Uint8Array): boolean {
  return startCodeLength(data, 0) > 0;
}

/** NAL type of a unit's first byte (H.264 `nal_unit_header.nal_unit_type`). */
function nalType(nal: Uint8Array): number {
  return nal.length === 0 ? 0 : nal[0] & 0x1f;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Re-frame Annex-B NAL units as 32-bit length-prefixed AVCC units. */
export function annexBToAvcc(data: Uint8Array, nals?: Uint8Array[]): Uint8Array {
  const units = nals ?? splitAnnexBNals(data);
  const parts: Uint8Array[] = [];
  for (const unit of units) {
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, unit.length, false);
    parts.push(header, unit);
  }
  return concat(parts);
}

/**
 * Walk a length-prefixed sample. Returns the NAL units, or `null` when the
 * sample is not consistently framed with `lengthSize`-byte lengths, which is
 * how AVCC and Annex-B content are told apart without guessing.
 */
export function splitAvccNals(data: Uint8Array, lengthSize: number): Uint8Array[] | null {
  if (lengthSize < 1 || lengthSize > 4) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const nals: Uint8Array[] = [];
  let offset = 0;
  while (offset + lengthSize <= data.length) {
    let length = 0;
    for (let index = 0; index < lengthSize; index += 1) length = length * 256 + data[offset + index];
    offset += lengthSize;
    if (length <= 0 || offset + length > data.length) return null;
    nals.push(new Uint8Array(view.buffer, view.byteOffset + offset, length));
    offset += length;
  }
  return offset === data.length && nals.length > 0 ? nals : null;
}

/**
 * Read the parts of an `AVCDecoderConfigurationRecord` that decide
 * decodability. Returns `null` for a truncated or empty record — the exact
 * shape a muxer writes when the encoder supplied no decoder description, and
 * the reason AVFoundation reports `kVTVideoDecoderUnsupportedDataFormatErr`
 * (-12911) for such a file.
 */
export function parseAvcDecoderConfig(bytes: Uint8Array): AvcDecoderConfig | null {
  if (bytes.length < 7) return null;
  if (bytes[0] !== 1) return null;
  const record: AvcDecoderConfig = {
    configurationVersion: bytes[0],
    profileIndication: bytes[1],
    profileCompatibility: bytes[2],
    levelIndication: bytes[3],
    nalLengthSize: (bytes[4] & 0x03) + 1,
    sps: [],
    pps: [],
  };
  let offset = 5;
  const spsCount = bytes[offset] & 0x1f;
  offset += 1;
  for (let index = 0; index < spsCount; index += 1) {
    if (offset + 2 > bytes.length) return null;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    if (length === 0 || offset + length > bytes.length) return null;
    record.sps.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  if (offset + 1 > bytes.length) return null;
  const ppsCount = bytes[offset];
  offset += 1;
  for (let index = 0; index < ppsCount; index += 1) {
    if (offset + 2 > bytes.length) return null;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    if (length === 0 || offset + length > bytes.length) return null;
    record.pps.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  if (record.sps.length === 0 || record.pps.length === 0) return null;
  return record;
}

/**
 * Build a complete `AVCDecoderConfigurationRecord` from SPS/PPS NAL units.
 * Profile, compatibility and level are copied from the stream's own SPS
 * sequence-parameter-set header, so a codec string that over-requests a level
 * cannot mismatch the bitstream it describes.
 */
export function buildAvcDecoderConfig(
  sps: Uint8Array[],
  pps: Uint8Array[],
  nalLengthSize = 4,
): Uint8Array {
  if (sps.length === 0 || pps.length === 0) {
    throw new VideoEncodeError("encoder_failed", "H.264 stream carries no SPS/PPS to describe");
  }
  if (sps.length > 31 || pps.length > 255) {
    throw new VideoEncodeError("encoder_failed", "H.264 stream carries too many SPS/PPS units");
  }
  if (nalLengthSize < 1 || nalLengthSize > 4) {
    throw new VideoEncodeError("encoder_failed", `invalid NAL length size ${nalLengthSize}`);
  }
  const head = sps[0];
  if (head.length < 4) {
    throw new VideoEncodeError("encoder_failed", "H.264 SPS is too short to describe");
  }
  const parts: number[] = [
    1, // configurationVersion
    head[1], // AVCProfileIndication
    head[2], // profile_compatibility
    head[3], // AVCLevelIndication
    0xfc | (nalLengthSize - 1), // reserved 111111 + lengthSizeMinusOne
    0xe0 | sps.length, // reserved 111 + numOfSequenceParameterSets
  ];
  for (const unit of sps) {
    parts.push((unit.length >> 8) & 0xff, unit.length & 0xff, ...unit);
  }
  parts.push(pps.length);
  for (const unit of pps) {
    parts.push((unit.length >> 8) & 0xff, unit.length & 0xff, ...unit);
  }
  return Uint8Array.from(parts);
}

/**
 * Length-prefix width of a length-prefixed sample: 4, 2 or 1 bytes, or `null`
 * when the bytes are not length-prefixed at all.
 */
export function avccLengthSize(
  data: Uint8Array,
  candidates: readonly number[] = [4, 2, 1],
): number | null {
  for (const size of candidates) {
    if (splitAvccNals(data, size)) return size;
  }
  return null;
}

/** Framing of one H.264 sample, as established by validating its structure. */
export interface AvcSampleFraming {
  format: AvcSampleFormat;
  /** Length-prefix width for AVCC, 4 for Annex-B (samples are reframed to 4). */
  lengthSize: number;
  nals: Uint8Array[];
}

/**
 * Decide how one sample is framed.
 *
 * A whole-sample AVCC walk is the strong signal, so length prefixes are tried
 * before any start-code sniffing, and the decoder description's declared length
 * size is tried first. This is what keeps a 256..511-byte leading NAL from
 * being mistaken for a `00 00 01` start code.
 */
export function detectAvcSampleFraming(
  data: Uint8Array,
  declaredLengthSize = 4,
): AvcSampleFraming {
  const order = [declaredLengthSize, 4, 2, 1].filter(
    (size, index, all) => Number.isInteger(size) && size >= 1 && size <= 4 && all.indexOf(size) === index,
  );
  for (const size of order) {
    const nals = splitAvccNals(data, size);
    if (nals) return { format: "avcc", lengthSize: size, nals };
  }
  if (startCodeLength(data, 0) > 0) {
    const nals = splitAnnexBNals(data);
    if (nals.length > 0) return { format: "annexb", lengthSize: 4, nals };
  }
  throw new VideoEncodeError(
    "encoder_failed",
    "H.264 sample is neither length-prefixed nor start-code delimited",
  );
}

/** NAL units of one H.264 sample in whichever framing the encoder produced. */
export function avcSampleNals(data: Uint8Array, declaredLengthSize = 4): Uint8Array[] {
  return detectAvcSampleFraming(data, declaredLengthSize).nals;
}

interface AvcSamplePlan {
  /** Payload with 32-bit length prefixes, matching the `avcC` we write. */
  payload: Uint8Array;
  /** SPS/PPS units carried in this sample, if any. */
  sps: Uint8Array[];
  pps: Uint8Array[];
  format: AvcSampleFormat;
}

/** Normalise one H.264 sample to 32-bit AVCC framing and collect its SPS/PPS. */
export function planAvcSample(data: Uint8Array, declaredLengthSize = 4): AvcSamplePlan {
  const framing = detectAvcSampleFraming(data, declaredLengthSize);
  const sps: Uint8Array[] = [];
  const pps: Uint8Array[] = [];
  for (const nal of framing.nals) {
    const type = nalType(nal);
    if (type === NAL_TYPE_SPS) sps.push(nal);
    else if (type === NAL_TYPE_PPS) pps.push(nal);
  }
  const alreadyFramed = framing.format === "avcc" && framing.lengthSize === 4;
  return {
    payload: alreadyFramed ? data : annexBToAvcc(data, framing.nals),
    sps,
    pps,
    format: framing.format,
  };
}

export async function encodeMp4(request: CodecRequest, bitrate: number): Promise<Blob> {
  const { Muxer, ArrayBufferTarget } = await import("mp4-muxer");
  if (request.transparent) {
    throw new VideoEncodeError(
      "transparent_unsupported",
      "MP4 output is opaque; use WebM or GIF for transparency",
    );
  }

  const picked = await selectCodec(MP4_CANDIDATES, (codec) => ({
    codec,
    width: request.size,
    height: request.size,
    bitrate,
    framerate: request.fps,
    latencyMode: "quality",
    avc: codec.startsWith("avc1") ? { format: "avc" } : undefined,
  }));
  if (!picked) {
    throw new VideoEncodeError(
      "codec_unavailable",
      "This browser has no H.264 encoder, and MP4 output requires H.264 to stay playable; export WebM instead",
    );
  }
  const container = MP4_CANDIDATES.find((entry) => entry.codec === picked.candidate.codec)!;
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: {
      codec: container.container,
      width: request.size,
      height: request.size,
      frameRate: request.fps,
    },
    fastStart: "in-memory",
    firstTimestampBehavior: "strict",
  });

  // H.264 needs a real sample description, and browsers differ on what they
  // hand back: some provide a decoded `AVCDecoderConfigurationRecord`, some
  // provide nothing and put SPS/PPS in band, and some switch to Annex-B start
  // codes even when `avc: { format: "avc" }` was requested. Whatever arrives,
  // the file must end up as `avc1` + a populated `avcC` + length-prefixed
  // samples; anything else is an MP4 that AVFoundation refuses to decode.
  let description: Uint8Array | null = null;
  let declaredLengthSize = 4;
  let sps: Uint8Array[] = [];
  let pps: Uint8Array[] = [];

  const handleAvcChunk = (
    chunk: EncodedVideoChunk,
    meta: EncodedVideoChunkMetadata | undefined,
  ): { chunk: EncodedVideoChunk; meta: EncodedVideoChunkMetadata | undefined } => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);

    // The description is read first: its declared `lengthSizeMinusOne` is the
    // authoritative framing hint, so a `00 00 01 xx` prefix (an AVCC length of
    // 256..511 bytes) is never mistaken for an Annex-B start code.
    const supplied = meta?.decoderConfig?.description;
    const suppliedBytes =
      supplied instanceof ArrayBuffer
        ? new Uint8Array(supplied)
        : supplied instanceof Uint8Array
          ? supplied
          : null;
    const parsed = suppliedBytes ? parseAvcDecoderConfig(suppliedBytes) : null;
    if (parsed) {
      sps = parsed.sps;
      pps = parsed.pps;
      declaredLengthSize = parsed.nalLengthSize;
    }

    const plan = planAvcSample(data, declaredLengthSize);
    if (plan.sps.length > 0 && !parsed) sps = plan.sps;
    if (plan.pps.length > 0 && !parsed) pps = plan.pps;

    const payload = plan.payload;

    if (!description) {
      if (sps.length === 0 || pps.length === 0) {
        throw new VideoEncodeError(
          "encoder_failed",
          "The H.264 encoder produced no SPS/PPS, so the MP4 could not carry a decodable avcC",
        );
      }
      // Always rebuild at 32-bit framing: the record and the samples then agree
      // by construction instead of by trusting the encoder.
      description = buildAvcDecoderConfig(sps, pps, 4);
    }

    const rewritten = new EncodedVideoChunk({
      type: chunk.type,
      timestamp: chunk.timestamp,
      duration: chunk.duration ?? undefined,
      data: payload,
    });
    const decoderConfig: VideoDecoderConfig = {
      ...(meta?.decoderConfig ?? { codec: picked.candidate.codec }),
      codec: meta?.decoderConfig?.codec ?? picked.candidate.codec,
      codedWidth: meta?.decoderConfig?.codedWidth ?? request.size,
      codedHeight: meta?.decoderConfig?.codedHeight ?? request.size,
      description: description.buffer.slice(
        description.byteOffset,
        description.byteOffset + description.byteLength,
      ) as ArrayBuffer,
    };
    return { chunk: rewritten, meta: { ...meta, decoderConfig } };
  };

  return encodeFrames(
    request,
    picked.config,
    {
      chunk(chunk, meta) {
        const prepared = handleAvcChunk(chunk, meta);
        muxer.addVideoChunk(prepared.chunk, prepared.meta, chunk.timestamp);
      },
      finalize() {
        muxer.finalize();
        return new Blob([muxer.target.buffer], { type: "video/mp4" });
      },
    },
    { alphaLayer: false },
  );
}
