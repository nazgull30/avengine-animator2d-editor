// Numeric container parsers shared by the independent video capture check.
//
// These read our own output only: GIF blocks, WebP RIFF/ANMF chunks, WebM EBML
// elements and MP4 boxes. No frame is inspected as a picture and no decoder is
// assumed; the browser-side part of the check decodes motion and alpha.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

function readBoxes(buffer, start = 0, end = buffer.length) {
  const boxes = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buffer.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) break;
    boxes.push({ type, start: offset, body: offset + header, end: offset + size });
    offset += size;
  }
  return boxes;
}

function findBox(buffer, boxes, path) {
  const [head, ...rest] = path;
  for (const box of boxes) {
    if (box.type !== head) continue;
    if (rest.length === 0) return box;
    return findBox(buffer, readBoxes(buffer, box.body, box.end), rest);
  }
  return null;
}

function parseMp4(buffer) {
  const top = readBoxes(buffer);
  const ftyp = top.find((box) => box.type === "ftyp");
  const moov = top.find((box) => box.type === "moov");
  if (!moov) throw Error("mp4: missing moov box");
  const moovBoxes = readBoxes(buffer, moov.body, moov.end);
  const traks = moovBoxes.filter((box) => box.type === "trak");
  if (traks.length !== 1) throw Error(`mp4: expected 1 track, found ${traks.length}`);
  const trak = readBoxes(buffer, traks[0].body, traks[0].end);
  const tkhd = trak.find((box) => box.type === "tkhd");
  const mdia = trak.find((box) => box.type === "mdia");
  const mdiaBoxes = readBoxes(buffer, mdia.body, mdia.end);
  const mdhd = mdiaBoxes.find((box) => box.type === "mdhd");
  const hdlr = mdiaBoxes.find((box) => box.type === "hdlr");
  const minf = mdiaBoxes.find((box) => box.type === "minf");
  const stbl = readBoxes(
    buffer,
    readBoxes(buffer, minf.body, minf.end).find((box) => box.type === "stbl").body,
    readBoxes(buffer, minf.body, minf.end).find((box) => box.type === "stbl").end,
  );
  const stsd = stbl.find((box) => box.type === "stsd");
  const stsdEntry = readBoxes(buffer, stsd.body + 8, stsd.end)[0];
  const stts = stbl.find((box) => box.type === "stts");
  let samples = 0;
  let ticks = 0;
  const sttsEntries = buffer.readUInt32BE(stts.body + 4);
  for (let index = 0; index < sttsEntries; index += 1) {
    const base = stts.body + 8 + index * 8;
    const count = buffer.readUInt32BE(base);
    samples += count;
    ticks += count * buffer.readUInt32BE(base + 4);
  }
  // Version 1 tables use 64-bit fields; this encoder writes version 0.
  const timescale = buffer.readUInt32BE(mdhd.body + 12);
  const duration = buffer.readUInt32BE(mdhd.body + 16);
  void ticks;
  const width = buffer.readUInt32BE(tkhd.body + 76) / 65536;
  const height = buffer.readUInt32BE(tkhd.body + 80) / 65536;
  const handler = buffer.toString("latin1", hdlr.body + 8, hdlr.body + 12);
  return {
    brand: ftyp ? buffer.toString("latin1", ftyp.body, ftyp.body + 4) : null,
    codec: stsdEntry.type,
    handler,
    samples,
    timescale,
    durationS: timescale ? duration / timescale : 0,
    width: Math.round(width),
    height: Math.round(height),
  };
}

function readVint(buffer, offset, keepMarker) {
  const first = buffer[offset];
  if (first === undefined) throw Error("ebml: truncated vint");
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8) throw Error("ebml: bad vint");
  let value = keepMarker ? first : first & (mask - 1);
  for (let index = 1; index < length; index += 1) {
    value = value * 256 + buffer[offset + index];
  }
  return { value, length };
}

function readEbmlElement(buffer, offset) {
  const id = readVint(buffer, offset, true);
  const size = readVint(buffer, offset + id.length, false);
  const dataStart = offset + id.length + size.length;
  return {
    id: id.value,
    size: size.value,
    dataStart,
    end: dataStart + size.value,
  };
}

const EBML_MASTER = new Set([0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0, 0x1f43b675, 0xa0]);

function readEbmlChildren(buffer, start, end) {
  const children = [];
  let offset = start;
  while (offset < end) {
    const element = readEbmlElement(buffer, offset);
    if (element.end > end) break;
    children.push(element);
    offset = element.end;
  }
  return children;
}

function ebmlUint(buffer, element) {
  let value = 0;
  for (let index = element.dataStart; index < element.end; index += 1) {
    value = value * 256 + buffer[index];
  }
  return value;
}

function ebmlString(buffer, element) {
  return buffer.toString("latin1", element.dataStart, element.end).replace(/\0+$/, "");
}

function parseWebm(buffer) {
  const header = readEbmlElement(buffer, 0);
  if (header.id !== 0x1a45dfa3) throw Error("webm: missing EBML header");
  const segment = readEbmlElement(buffer, header.end);
  if (segment.id !== 0x18538067) throw Error("webm: missing Segment");
  // "Unknown size" segments report the all-ones vint (2^56 - 1) as their size;
  // it is not exactly representable as a double, so compare a coarse bound.
  const segmentEnd =
    segment.size >= 2 ** 54 ? buffer.length : segment.dataStart + segment.size;
  const children = readEbmlChildren(buffer, segment.dataStart, segmentEnd);

  const info = children.find((element) => element.id === 0x1549a966);
  const tracks = children.find((element) => element.id === 0x1654ae6b);
  const clusters = children.filter((element) => element.id === 0x1f43b675);
  if (!info || !tracks) throw Error("webm: missing Info or Tracks");

  const infoFields = readEbmlChildren(buffer, info.dataStart, info.end);
  const scale = infoFields.find((element) => element.id === 0x2ad7b1);
  const duration = infoFields.find((element) => element.id === 0x4489);
  const timestampScale = scale ? ebmlUint(buffer, scale) : 1_000_000;
  const durationS = duration
    ? buffer.readDoubleBE(duration.dataStart) * timestampScale * 1e-9
    : 0;

  const trackFields = readEbmlChildren(
    buffer,
    tracks.dataStart,
    tracks.end,
  ).filter((element) => element.id === 0xae);
  if (trackFields.length !== 1) throw Error(`webm: expected 1 track, got ${trackFields.length}`);
  const track = readEbmlChildren(buffer, trackFields[0].dataStart, trackFields[0].end);
  const type = track.find((element) => element.id === 0x83);
  const codecId = track.find((element) => element.id === 0x86);
  const video = track.find((element) => element.id === 0xe0);
  if (!type || !codecId || !video) throw Error("webm: incomplete TrackEntry");
  const videoFields = readEbmlChildren(buffer, video.dataStart, video.end);
  const pixelWidth = videoFields.find((element) => element.id === 0xb0);
  const pixelHeight = videoFields.find((element) => element.id === 0xba);
  const alphaMode = videoFields.find((element) => element.id === 0x53c0);

  let frames = 0;
  let keyFrames = 0;
  let alphaFrames = 0;
  let blockGroups = 0;
  let referenceBlocks = 0;
  const colourPayloads = [];
  const alphaPayloads = [];
  for (const cluster of clusters) {
    for (const block of readEbmlChildren(buffer, cluster.dataStart, cluster.end)) {
      let blockElement = block;
      let additions = null;
      if (block.id === 0xa0) {
        blockGroups += 1;
        const groupFields = readEbmlChildren(buffer, block.dataStart, block.end);
        blockElement = groupFields.find((element) => element.id === 0xa1);
        additions = groupFields.find((element) => element.id === 0x75a1);
        // A BlockGroup marks a random access point by omitting ReferenceBlock.
        if (groupFields.some((element) => element.id === 0xfb)) referenceBlocks += 1;
        if (!blockElement) continue;
      } else if (block.id !== 0xa3) {
        continue;
      }
      frames += 1;
      const flags = buffer[blockElement.dataStart + 3];
      if (flags & 0x80) keyFrames += 1;
      colourPayloads.push(
        buffer.subarray(blockElement.dataStart + 4, blockElement.end),
      );
      if (additions) {
        const more = readEbmlChildren(buffer, additions.dataStart, additions.end).find(
          (element) => element.id === 0xa6,
        );
        if (more) {
          const moreFields = readEbmlChildren(buffer, more.dataStart, more.end);
          const addId = moreFields.find((element) => element.id === 0xee);
          const additional = moreFields.find((element) => element.id === 0xa5);
          if (addId && additional && ebmlUint(buffer, addId) === 1) {
            alphaFrames += 1;
            alphaPayloads.push(
              buffer.subarray(additional.dataStart, additional.end),
            );
          }
        }
      }
    }
  }
  return {
    codecId: ebmlString(buffer, codecId),
    trackType: ebmlUint(buffer, type),
    width: pixelWidth ? ebmlUint(buffer, pixelWidth) : 0,
    height: pixelHeight ? ebmlUint(buffer, pixelHeight) : 0,
    alphaMode: alphaMode ? ebmlUint(buffer, alphaMode) : 0,
    timestampScale,
    durationS,
    frames,
    keyFrames,
    alphaFrames,
    blockGroups,
    referenceBlocks,
    colourPayloads,
    alphaPayloads,
  };
}

function parseGif(buffer) {
  const signature = buffer.toString("latin1", 0, 6);
  if (signature !== "GIF89a" && signature !== "GIF87a") {
    throw Error(`gif: bad signature ${JSON.stringify(signature)}`);
  }
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  const flags = buffer[10];
  let offset = 13;
  if (flags & 0x80) offset += 3 * 2 ** ((flags & 0x07) + 1);
  let loops = null;
  let frames = 0;
  let transparentFrames = 0;
  const delays = [];
  let trailer = false;
  const skipSubBlocks = () => {
    while (offset < buffer.length && buffer[offset] !== 0) offset += 1 + buffer[offset];
    offset += 1;
  };
  let steps = 0;
  while (offset < buffer.length) {
    if (steps++ > buffer.length) throw Error("gif: parser did not advance");
    const marker = buffer[offset];
    if (marker === 0x3b) {
      trailer = true;
      break;
    }
    if (marker === 0x21) {
      const label = buffer[offset + 1];
      offset += 2;
      if (label === 0xf9) {
        const size = buffer[offset];
        const packed = buffer[offset + 1];
        const delay = buffer.readUInt16LE(offset + 2);
        if (packed & 0x01) transparentFrames += 1;
        delays.push(delay * 10);
        offset += 1 + size;
        skipSubBlocks();
        continue;
      }
      if (label === 0xff) {
        const size = buffer[offset];
        const app = buffer.toString("latin1", offset + 1, offset + 1 + size);
        offset += 1 + size;
        while (offset < buffer.length && buffer[offset] !== 0) {
          const blockSize = buffer[offset];
          if (app.startsWith("NETSCAPE") && blockSize >= 3) {
            loops = buffer.readUInt16LE(offset + 2);
          }
          offset += 1 + blockSize;
        }
        offset += 1;
        continue;
      }
      offset += 1 + buffer[offset];
      skipSubBlocks();
      continue;
    }
    if (marker === 0x2c) {
      frames += 1;
      const packed = buffer[offset + 9];
      const tableSize = packed & 0x80 ? 3 * 2 ** ((packed & 0x07) + 1) : 0;
      offset += 10 + tableSize;
      offset += 1; // LZW minimum code size
      skipSubBlocks();
      continue;
    }
    throw Error(`gif: unexpected block 0x${marker.toString(16)} at ${offset}`);
  }
  return {
    signature,
    width,
    height,
    loops,
    frames,
    transparentFrames,
    delays,
    trailer,
  };
}

function fourCC(buffer, offset) {
  return buffer.toString("latin1", offset, offset + 4);
}

function readU24(buffer, offset) {
  return buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
}

function chunksOf(buffer, from, to) {
  const chunks = [];
  let offset = from;
  while (offset + 8 <= to) {
    const id = fourCC(buffer, offset);
    const size = buffer.readUInt32LE(offset + 4);
    assert(offset + 8 + size <= to, `${id} payload stays inside its parent`);
    chunks.push({ id, payload: buffer.subarray(offset + 8, offset + 8 + size) });
    offset += 8 + size + (size & 1);
  }
  assert.equal(offset, to, "chunks tile their parent exactly");
  return chunks;
}

function parseWebp(buffer) {
  assert.equal(fourCC(buffer, 0), "RIFF", "RIFF signature");
  assert.equal(fourCC(buffer, 8), "WEBP", "WEBP form type");
  assert.equal(buffer.readUInt32LE(4) + 8, buffer.length, "RIFF size matches the file");
  const chunks = chunksOf(buffer, 12, buffer.length);
  const vp8x = chunks.find((entry) => entry.id === "VP8X");
  const anim = chunks.find((entry) => entry.id === "ANIM");
  assert(vp8x, "VP8X header chunk");
  assert(anim, "ANIM chunk");
  assert.equal(chunks[0].id, "VP8X", "VP8X comes first");
  assert.equal(chunks[1].id, "ANIM", "ANIM follows the header");
  const flags = vp8x.payload[0];
  const frames = chunks
    .filter((entry) => entry.id === "ANMF")
    .map((entry) => {
      const payload = entry.payload;
      assert(payload.length >= 16, "ANMF keeps its 16-byte frame header");
      const bitstream = chunksOf(payload, 16, payload.length);
      assert(bitstream.length > 0, "ANMF carries a bitstream");
      for (const part of bitstream) {
        assert(
          part.id === "ALPH" || part.id === "VP8 " || part.id === "VP8L",
          `unexpected ANMF payload chunk ${part.id}`,
        );
      }
      return {
        x: readU24(payload, 0),
        y: readU24(payload, 3),
        width: readU24(payload, 6) + 1,
        height: readU24(payload, 9) + 1,
        durationMs: readU24(payload, 12),
        flags: payload[15],
        parts: bitstream.map((part) => part.id),
        sha256: createHash("sha256").update(payload.subarray(16)).digest("hex"),
      };
    });
  return {
    flags,
    animated: Boolean(flags & 0x02),
    alpha: Boolean(flags & 0x10),
    width: readU24(vp8x.payload, 4) + 1,
    height: readU24(vp8x.payload, 7) + 1,
    loop: anim.payload.readUInt16LE(4),
    background: readU24(anim.payload, 0),
    frames,
    totalMs: frames.reduce((sum, frame) => sum + frame.durationMs, 0),
    otherChunks: chunks
      .map((entry) => entry.id)
      .filter((id) => id !== "ANMF"),
  };
}



/** Parsed fields the capture check asserts, one row per format. */
export function containerMetrics(format, buffer) {
  if (format === "gif") return parseGif(buffer);
  if (format === "webp") return parseWebp(buffer);
  if (format === "webm") return parseWebm(buffer);
  if (format === "mp4") return parseMp4(buffer);
  throw Error(`no container parser for ${format}`);
}
