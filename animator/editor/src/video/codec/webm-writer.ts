/**
 * Minimal WebM (Matroska) writer with real alpha-layer support.
 *
 * The available browser muxers cannot carry the `BlockAdditions` alpha layer,
 * so the encoder writes the container itself: one video track, clusters of
 * blocks, an `Info` duration patched at the end, and per-frame `BlockAdditions`
 * with `BlockAddID = 1` when transparency is requested. An alpha frame is a
 * `BlockGroup`, where the keyframe flag has no meaning: Chromium infers a random
 * access point from the absence of `ReferenceBlock`, so every non-key frame
 * references the previous one explicitly. Without it a decoder marks every
 * alpha frame seekable and a seek presents one frozen picture.
 */

const ID_EBML = 0x1a45dfa3;
const ID_EBML_VERSION = 0x4286;
const ID_EBML_READ_VERSION = 0x42f7;
const ID_EBML_MAX_ID_LENGTH = 0x42f2;
const ID_EBML_MAX_SIZE_LENGTH = 0x42f3;
const ID_DOCTYPE = 0x4282;
const ID_DOCTYPE_VERSION = 0x4287;
const ID_DOCTYPE_READ_VERSION = 0x4285;
const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMESTAMP_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_MUXING_APP = 0x4d80;
const ID_WRITING_APP = 0x5741;
const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_UID = 0x73c5;
const ID_TRACK_TYPE = 0x83;
const ID_FLAG_LACING = 0x9c;
const ID_DEFAULT_DURATION = 0x23e383;
const ID_CODEC_ID = 0x86;
const ID_VIDEO = 0xe0;
const ID_PIXEL_WIDTH = 0xb0;
const ID_PIXEL_HEIGHT = 0xba;
const ID_ALPHA_MODE = 0x53c0;
const ID_COLOUR = 0x55b0;
const ID_MATRIX_COEFFICIENTS = 0x55b1;
const ID_RANGE = 0x55b9;
const ID_CLUSTER = 0x1f43b675;
const ID_TIMESTAMP = 0xe7;
const ID_SIMPLE_BLOCK = 0xa3;
const ID_BLOCK_GROUP = 0xa0;
const ID_BLOCK = 0xa1;
const ID_REFERENCE_BLOCK = 0xfb;
const ID_BLOCK_ADDITIONS = 0x75a1;
const ID_BLOCK_MORE = 0xa6;
const ID_BLOCK_ADD_ID = 0xee;
const ID_BLOCK_ADDITIONAL = 0xa5;

const UNKNOWN_SIZE = Uint8Array.of(0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff);
const TRACK_NUMBER = 1;
const ALPHA_ADD_ID = 1;

/**
 * Colour signalling for the encoded video.
 *
 * The browser encoders convert the canvas to YUV and report the model they used
 * on every encoded chunk metadata, so the writer follows the reported matrix and
 * range instead of assuming one. The reported model is a browser property, not a
 * constant of this codec: Chromium 131 converted with BT.601 into limited-range
 * YUV (white on luma 235, black on 16), while Chromium 160 converts with BT.709
 * into full-range YUV (residual 0.61 against BT.709 full range and above 15 for
 * every other model, measured by `tests/video-alpha.mjs`). A build that reports
 * no colour space at all still falls back to the older BT.601 limited pair, and
 * without a `Colour` element the range and matrix are undefined, so a player or a
 * bare `VideoDecoder` may assume BT.709 and shift the colours. Primaries and
 * transfer stay unspecified because they were not verified.
 */
export interface WebmColour {
  /** Matroska `MatrixCoefficients`, e.g. 5 for BT.470BG and 6 for SMPTE 170M. */
  matrix: number;
  /** Matroska `Range`: 1 limited, 2 full. */
  range: number;
}

/** Fallback for an encoder that reports no colour space: BT.601, limited range. */
export const WEBM_COLOUR_BT601_LIMITED: WebmColour = { matrix: 5, range: 1 };

/** WebCodecs matrix names mapped to Matroska `MatrixCoefficients`. */
const MATROSKA_MATRIX: Readonly<Record<string, number>> = {
  bt709: 1,
  bt470bg: 5,
  smpte170m: 6,
};

/** Map the encoder's reported colour space onto what this writer can declare. */
export function webmColourFrom(
  colorSpace: VideoColorSpaceInit | null | undefined,
): WebmColour {
  if (!colorSpace) return WEBM_COLOUR_BT601_LIMITED;
  const matrix =
    typeof colorSpace.matrix === "string" ? MATROSKA_MATRIX[colorSpace.matrix] : undefined;
  return {
    matrix: matrix ?? WEBM_COLOUR_BT601_LIMITED.matrix,
    range: colorSpace.fullRange === true ? 2 : 1,
  };
}

function idBytes(id: number): Uint8Array {
  if (id <= 0xff) return Uint8Array.of(id);
  if (id <= 0xffff) return Uint8Array.of(id >> 8, id & 0xff);
  if (id <= 0xffffff) return Uint8Array.of(id >> 16, (id >> 8) & 0xff, id & 0xff);
  return Uint8Array.of(id >>> 24, (id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff);
}

function sizeBytes(length: number): Uint8Array {
  if (length < 0x7f) return Uint8Array.of(0x80 | length);
  if (length < 0x3fff) return Uint8Array.of(0x40 | (length >> 8), length & 0xff);
  if (length < 0x1fffff) {
    return Uint8Array.of(0x20 | (length >> 16), (length >> 8) & 0xff, length & 0xff);
  }
  if (length < 0x0fffffff) {
    return Uint8Array.of(
      0x10 | (length >> 24),
      (length >> 16) & 0xff,
      (length >> 8) & 0xff,
      length & 0xff,
    );
  }
  return Uint8Array.of(
    0x08 | (Math.floor(length / 2 ** 32) & 0x07),
    Math.floor(length / 2 ** 24) & 0xff,
    Math.floor(length / 2 ** 16) & 0xff,
    Math.floor(length / 2 ** 8) & 0xff,
    length & 0xff,
  );
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function element(id: number, payload: Uint8Array): Uint8Array {
  return concat([idBytes(id), sizeBytes(payload.byteLength), payload]);
}

function master(id: number, children: Uint8Array[]): Uint8Array {
  return element(id, concat(children));
}

function uintPayload(value: number): Uint8Array {
  if (value === 0) return Uint8Array.of(0);
  const bytes: number[] = [];
  let rest = value;
  while (rest > 0) {
    bytes.unshift(rest & 0xff);
    rest = Math.floor(rest / 256);
  }
  return Uint8Array.from(bytes);
}

function uint(id: number, value: number): Uint8Array {
  return element(id, uintPayload(value));
}

function float64(id: number, value: number): Uint8Array {
  const payload = new Uint8Array(8);
  new DataView(payload.buffer).setFloat64(0, value, false);
  return element(id, payload);
}

/**
 * `ReferenceBlock` for the previous frame: one signed byte, -1. A BlockGroup
 * signals a random access point by omitting it; Chromium never reads the
 * keyframe flag from a Block inside a BlockGroup.
 */
const REFERENCE_PREVIOUS = element(ID_REFERENCE_BLOCK, Uint8Array.of(0xff));

function ascii(id: number, value: string): Uint8Array {
  return element(id, new TextEncoder().encode(value));
}

export interface WebmWriterOptions {
  width: number;
  height: number;
  fps: number;
  /** Matroska codec id, e.g. `V_VP9`. */
  codecId: string;
  /** Write `AlphaMode = 1` and attach alpha layers per frame. */
  alpha: boolean;
  /** Track colour signalling; defaults to the measured BT.601 limited pair. */
  colour?: WebmColour;
}

/**
 * Streams encoded frames into a single WebM chunk list; `finish()` assembles the
 * bytes and patches the media duration into the `Info` element.
 */
export class WebmWriter {
  readonly #durationNs: number;
  readonly #parts: Uint8Array[] = [];
  #durationOffset = -1;
  #cluster: Uint8Array[] | null = null;
  #clusterTimestamp = -1;
  #lastTimestamp = -1;
  #finished = false;
  #bytes = 0;

  constructor(options: WebmWriterOptions, durationNs: number) {
    this.#durationNs = durationNs;

    const ebml = master(ID_EBML, [
      uint(ID_EBML_VERSION, 1),
      uint(ID_EBML_READ_VERSION, 1),
      uint(ID_EBML_MAX_ID_LENGTH, 4),
      uint(ID_EBML_MAX_SIZE_LENGTH, 8),
      ascii(ID_DOCTYPE, "webm"),
      uint(ID_DOCTYPE_VERSION, 2),
      uint(ID_DOCTYPE_READ_VERSION, 2),
    ]);
    const infoHead = concat([
      uint(ID_TIMESTAMP_SCALE, 1_000_000),
      float64(ID_DURATION, 0),
      ascii(ID_MUXING_APP, "animator-video-encode"),
      ascii(ID_WRITING_APP, "animator-video-encode"),
    ]);
    const tracks = master(ID_TRACKS, [
      master(ID_TRACK_ENTRY, [
        uint(ID_TRACK_NUMBER, TRACK_NUMBER),
        uint(ID_TRACK_UID, 1),
        uint(ID_TRACK_TYPE, 1),
        uint(ID_FLAG_LACING, 0),
        ascii(ID_CODEC_ID, options.codecId),
        uint(ID_DEFAULT_DURATION, Math.round(1e9 / options.fps)),
        master(ID_VIDEO, [
          uint(ID_PIXEL_WIDTH, options.width),
          uint(ID_PIXEL_HEIGHT, options.height),
          ...(options.alpha ? [uint(ID_ALPHA_MODE, 1)] : []),
          master(ID_COLOUR, [
            uint(ID_MATRIX_COEFFICIENTS, options.colour?.matrix ?? WEBM_COLOUR_BT601_LIMITED.matrix),
            uint(ID_RANGE, options.colour?.range ?? WEBM_COLOUR_BT601_LIMITED.range),
          ]),
        ]),
      ]),
    ]);
    const segmentHead = concat([idBytes(ID_SEGMENT), UNKNOWN_SIZE]);
    const timestampScaleElement = uint(ID_TIMESTAMP_SCALE, 1_000_000);
    this.#parts.push(ebml, segmentHead);
    // Absolute offset of the `Duration` float payload: segment head, `Info`
    // element header, the timestamp-scale element and the `Duration` id/size.
    this.#durationOffset =
      ebml.byteLength +
      segmentHead.byteLength +
      idBytes(ID_INFO).byteLength +
      sizeBytes(infoHead.byteLength).byteLength +
      timestampScaleElement.byteLength +
      idBytes(ID_DURATION).byteLength +
      sizeBytes(8).byteLength;
    this.#parts.push(master(ID_INFO, [
      timestampScaleElement,
      float64(ID_DURATION, 0),
      ascii(ID_MUXING_APP, "animator-video-encode"),
      ascii(ID_WRITING_APP, "animator-video-encode"),
    ]), tracks);
    for (const part of this.#parts) this.#bytes += part.byteLength;
  }

  /** Append one encoded frame at `timestampMs`, optionally with its alpha layer. */
  addFrame(frame: Uint8Array, timestampMs: number, keyFrame: boolean, alpha?: Uint8Array): void {
    if (this.#finished) throw Error("webm: writer already finished");
    if (timestampMs < this.#lastTimestamp) {
      throw Error("webm: timestamps must be monotonically increasing");
    }
    this.#lastTimestamp = timestampMs;

    const clusterStart =
      this.#cluster === null || timestampMs - this.#clusterTimestamp >= 1000;
    if (clusterStart) {
      this.#flushCluster();
      this.#cluster = [];
      this.#clusterTimestamp = timestampMs;
      this.#cluster.push(uint(ID_TIMESTAMP, timestampMs));
    }

    const relative = timestampMs - this.#clusterTimestamp;
    if (relative < -32768 || relative > 32767) {
      this.#flushCluster();
      this.#cluster = [uint(ID_TIMESTAMP, timestampMs)];
      this.#clusterTimestamp = timestampMs;
    }
    const prelude = new Uint8Array(4);
    const view = new DataView(prelude.buffer);
    view.setUint8(0, 0x80 | TRACK_NUMBER);
    view.setInt16(1, timestampMs - this.#clusterTimestamp, false);
    view.setUint8(3, keyFrame ? 0x80 : 0x00);
    const block = concat([prelude, frame]);

    this.#cluster!.push(
      alpha
        ? master(ID_BLOCK_GROUP, [
            element(ID_BLOCK, block),
            // A BlockGroup has no usable keyframe flag: Chromium infers a
            // random access point from the absence of this element, so an
            // omitted ReferenceBlock would mark every alpha frame a keyframe
            // and a seek would then present one frozen picture.
            ...(keyFrame ? [] : [REFERENCE_PREVIOUS]),
            master(ID_BLOCK_ADDITIONS, [
              master(ID_BLOCK_MORE, [
                uint(ID_BLOCK_ADD_ID, ALPHA_ADD_ID),
                element(ID_BLOCK_ADDITIONAL, alpha),
              ]),
            ]),
          ])
        : element(ID_SIMPLE_BLOCK, block),
    );
  }

  #flushCluster(): void {
    if (!this.#cluster || this.#cluster.length === 0) {
      this.#cluster = null;
      return;
    }
    const bytes = master(ID_CLUSTER, this.#cluster);
    this.#parts.push(bytes);
    this.#bytes += bytes.byteLength;
    this.#cluster = null;
  }

  finish(): Uint8Array {
    if (this.#finished) throw Error("webm: writer already finished");
    this.#flushCluster();
    const out = new Uint8Array(this.#bytes);
    let offset = 0;
    for (const part of this.#parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    if (this.#durationOffset < 0) throw Error("webm: missing duration slot");
    new DataView(out.buffer).setFloat64(this.#durationOffset, this.#durationNs, false);
    this.#finished = true;
    return out;
  }
}
