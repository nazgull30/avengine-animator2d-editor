// ZIP container codec for portable projects.
//
// Only `deflateSync`/`inflateSync` are taken from `fflate`. Headers, CRC32 and
// every bound check live here, so an archive is never inflated before its
// declared sizes and offsets have been validated and no entry is decompressed
// until it is actually requested. Extraction to disk never happens.

import { deflateSync, inflateSync } from "fflate";
import { fail, type PortableIoLimits } from "./errors";

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const EOCD_MIN_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_UTF8 = 0x0800;

const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;

export type ZipEntry = {
  readonly name: string;
  readonly method: number;
  readonly flags: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  /** Offset of the first payload byte in the archive. */
  readonly dataOffset: number;
};

export type ZipIndex = {
  readonly entries: readonly ZipEntry[];
  readonly totalUncompressed: number;
  readonly archiveSize: number;
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

/** CRC32 of a byte range, the same polynomial a ZIP header records. */
export function crc32(bytes: Uint8Array): number {
  let crc = U32_MAX;
  for (let index = 0; index < bytes.length; index += 1)
    crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ U32_MAX) >>> 0;
}

function view(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function readU16(data: Uint8Array, offset: number): number {
  return view(data).getUint16(offset, true);
}

function readU32(data: Uint8Array, offset: number): number {
  return view(data).getUint32(offset, true);
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const latin1 = new TextDecoder("latin1");

/** ZIP names are UTF-8 when the UTF-8 flag is set, ASCII-or-Latin-1 otherwise. */
function decodeName(data: Uint8Array, flags: number, path: string): string {
  let ascii = true;
  for (let index = 0; index < data.length; index += 1)
    if (data[index] > 0x7f) {
      ascii = false;
      break;
    }
  if (ascii) return latin1.decode(data);
  if ((flags & FLAG_UTF8) !== 0) {
    try {
      return strictUtf8.decode(data);
    } catch {
      fail("zip_corrupt", `archive entry name is not valid UTF-8`, { path });
    }
  }
  return latin1.decode(data);
}

/**
 * Parse the central directory and validate every entry's declared sizes and
 * payload offset. No payload byte is read or inflated here.
 */
export function readZipIndex(data: Uint8Array, limits: PortableIoLimits): ZipIndex {
  if (data.length < EOCD_MIN_BYTES)
    fail("zip_corrupt", "archive is too small to be a ZIP file");
  if (data.length > limits.maxArchiveBytes)
    fail(
      "limit_exceeded",
      `archive exceeds the ${limits.maxArchiveBytes}-byte limit`,
      { detail: "archive" },
    );
  if (data.length > U32_MAX) fail("zip_unsupported", "archive exceeds 4 GiB");

  let eocd = -1;
  const lowest = Math.max(0, data.length - EOCD_MIN_BYTES - MAX_COMMENT_BYTES);
  for (let offset = data.length - EOCD_MIN_BYTES; offset >= lowest; offset -= 1) {
    if (readU32(data, offset) !== EOCD_SIGNATURE) continue;
    const commentLength = readU16(data, offset + 20);
    if (offset + EOCD_MIN_BYTES + commentLength === data.length) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) fail("zip_corrupt", "archive has no end-of-central-directory record");

  const diskNumber = readU16(data, eocd + 4);
  const centralDisk = readU16(data, eocd + 6);
  const entriesOnDisk = readU16(data, eocd + 8);
  const entryCount = readU16(data, eocd + 10);
  const centralSize = readU32(data, eocd + 12);
  const centralOffset = readU32(data, eocd + 16);

  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount)
    fail("zip_unsupported", "multi-volume archives are not supported");
  if (entryCount === U16_MAX || centralSize === U32_MAX || centralOffset === U32_MAX)
    fail("zip_unsupported", "ZIP64 archives are not supported");
  if (entryCount > limits.maxEntries)
    fail(
      "limit_exceeded",
      `archive declares ${entryCount} entries, over the ${limits.maxEntries} limit`,
      { detail: "entries" },
    );
  if (centralOffset + centralSize > eocd)
    fail("zip_corrupt", "central directory lies outside the archive");

  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  const caseNames = new Map<string, string>();
  let totalUncompressed = 0;
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > eocd) fail("zip_corrupt", "central directory entry is truncated");
    if (readU32(data, cursor) !== CENTRAL_SIGNATURE)
      fail("zip_corrupt", `central directory entry ${index} has a bad signature`);

    const versionNeeded = readU16(data, cursor + 6);
    const flags = readU16(data, cursor + 8);
    const method = readU16(data, cursor + 10);
    const entryCrc = readU32(data, cursor + 16);
    const compressedSize = readU32(data, cursor + 20);
    const uncompressedSize = readU32(data, cursor + 24);
    const nameLength = readU16(data, cursor + 28);
    const extraLength = readU16(data, cursor + 30);
    const commentLength = readU16(data, cursor + 32);
    const diskStart = readU16(data, cursor + 34);
    const localOffset = readU32(data, cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (nameLength === 0 || next > eocd)
      fail("zip_corrupt", `central directory entry ${index} is malformed`);

    const rawName = data.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = decodeName(rawName, flags, `<entry ${index}>`);

    if (versionNeeded >= 45 || uncompressedSize === U32_MAX || compressedSize === U32_MAX || localOffset === U32_MAX)
      fail("zip_unsupported", "ZIP64 entries are not supported", { path: name });
    if ((flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) !== 0)
      fail("zip_unsupported", "encrypted archives are not supported", { path: name });
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE)
      fail(
        "zip_unsupported",
        `compression method ${method} is not supported (store or deflate only)`,
        { path: name },
      );
    if (diskStart !== 0)
      fail("zip_unsupported", "multi-volume archives are not supported", { path: name });
    if ((flags & FLAG_DATA_DESCRIPTOR) !== 0 && compressedSize === 0 && uncompressedSize !== 0)
      fail("zip_unsupported", "streamed entries without sizes are not supported", {
        path: name,
      });
    const singleEntryCap = Math.max(limits.maxTextureBytes, limits.maxDocumentBytes);
    if (compressedSize > limits.maxArchiveBytes || uncompressedSize > singleEntryCap)
      fail("limit_exceeded", "archive entry declares too many bytes", { path: name });

    if (localOffset + 30 > centralOffset)
      fail("zip_corrupt", "archive entry starts outside the archive", { path: name });
    if (readU32(data, localOffset) !== LOCAL_SIGNATURE)
      fail("zip_corrupt", "archive entry has a bad local header signature", { path: name });
    const localNameLength = readU16(data, localOffset + 26);
    const localExtraLength = readU16(data, localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    if (dataOffset + compressedSize > centralOffset)
      fail("zip_corrupt", "archive entry payload is truncated", { path: name });

    if (!name.endsWith("/")) {
      if (names.has(name))
        fail("path_duplicate", `archive contains "${name}" twice`, { path: name });
      names.add(name);
      const lower = name.toLowerCase();
      const previous = caseNames.get(lower);
      if (previous !== undefined && previous !== name)
        fail(
          "path_case_collision",
          `archive paths "${previous}" and "${name}" differ only by case`,
          { path: name },
        );
      if (previous === undefined) caseNames.set(lower, name);
      totalUncompressed += uncompressedSize;
      if (totalUncompressed > limits.maxTotalBytes)
        fail("limit_exceeded", "archive declares more bytes than the total limit", {
          detail: "total",
        });
    }

    entries.push({
      name,
      method,
      flags,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      dataOffset,
    });
    cursor = next;
  }
  if (entries.length !== entryCount)
    fail("zip_corrupt", "central directory entry count does not match");

  return { entries, totalUncompressed, archiveSize: data.length };
}

/** Inflate one entry, verifying the declared length and CRC32. */
export function readZipEntry(
  data: Uint8Array,
  entry: ZipEntry,
  limits: PortableIoLimits,
): Uint8Array {
  const end = entry.dataOffset + entry.compressedSize;
  if (end > data.length)
    fail("zip_corrupt", "archive entry payload is truncated", { path: entry.name });
  const compressed = data.subarray(entry.dataOffset, end);

  let payload: Uint8Array;
  if (entry.method === METHOD_STORE) {
    if (entry.compressedSize !== entry.uncompressedSize)
      fail("zip_corrupt", "stored entry has mismatched sizes", { path: entry.name });
    payload = compressed;
  } else {
    // One byte of slack: fflate fills the buffer and truncates silently, so a
    // payload that inflates past its declared size is detected, never accepted.
    if (entry.uncompressedSize + 1 > limits.maxTotalBytes)
      fail("limit_exceeded", "archive entry declares too many bytes", {
        path: entry.name,
      });
    const out = new Uint8Array(entry.uncompressedSize + 1);
    try {
      const inflated = inflateSync(compressed, { out });
      payload = inflated.length === out.length ? inflated : inflated.slice();
    } catch (error) {
      fail("zip_corrupt", "archive entry does not inflate", {
        path: entry.name,
        cause: error,
      });
    }
    if (payload.length !== entry.uncompressedSize)
      fail("zip_corrupt", "archive entry inflates past its declared size", {
        path: entry.name,
      });
  }
  if (payload.length !== entry.uncompressedSize)
    fail("zip_corrupt", "archive entry has a mismatched size", { path: entry.name });
  if (crc32(payload) !== entry.crc32)
    fail("zip_corrupt", "archive entry fails its CRC32 check", { path: entry.name });
  return payload.length === 0 ? new Uint8Array(0) : new Uint8Array(payload);
}

export type ZipWriteFile = { readonly path: string; readonly bytes: Uint8Array };

export type ZipWriteOptions = {
  /** `deflate` compresses when it is smaller; `store` never compresses. */
  readonly compression?: "deflate" | "store";
  /** Deflate level 1-9; ignored when compressing does not help. */
  readonly level?: number;
  /** Timestamp stamped into both headers; fixed by default for reproducibility. */
  readonly date?: Date;
};

const DEFAULT_DATE = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getUTCFullYear(), 1980), 2107);
  return {
    time:
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      (Math.floor(date.getUTCSeconds() / 2) & 0x1f),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

/** Build a ZIP archive whose payload bytes equal the given bytes exactly. */
export function buildZip(
  files: readonly ZipWriteFile[],
  options: ZipWriteOptions = {},
): Uint8Array {
  const compression = options.compression ?? "deflate";
  const level = Math.min(9, Math.max(0, Math.trunc(options.level ?? 6))) as
    | 0
    | 1
    | 2
    | 3
    | 4
    | 5
    | 6
    | 7
    | 8
    | 9;
  const { time, date } = dosDateTime(options.date ?? DEFAULT_DATE);
  if (files.length > U16_MAX) fail("zip_unsupported", "too many files for one archive");

  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = new TextEncoder().encode(file.path);
    const crc = crc32(file.bytes);
    let method = METHOD_STORE;
    let payload = file.bytes;
    if (compression === "deflate" && file.bytes.length > 0) {
      const deflated = deflateSync(file.bytes, { level });
      if (deflated.length < file.bytes.length) {
        method = METHOD_DEFLATE;
        payload = deflated;
      }
    }
    const flags = FLAG_UTF8;
    const local = new Uint8Array(30 + name.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, LOCAL_SIGNATURE, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, flags, true);
    localView.setUint16(8, method, true);
    localView.setUint16(10, time, true);
    localView.setUint16(12, date, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, payload.length, true);
    localView.setUint32(22, file.bytes.length, true);
    localView.setUint16(26, name.length, true);
    localView.setUint16(28, 0, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, CENTRAL_SIGNATURE, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, flags, true);
    centralView.setUint16(10, method, true);
    centralView.setUint16(12, time, true);
    centralView.setUint16(14, date, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, payload.length, true);
    centralView.setUint32(24, file.bytes.length, true);
    centralView.setUint16(28, name.length, true);
    centralView.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local, payload);
    centrals.push(central);
    offset += local.length + payload.length;
    if (offset > U32_MAX) fail("zip_unsupported", "archive exceeds 4 GiB");
  }

  const centralSize = centrals.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(EOCD_MIN_BYTES);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, EOCD_SIGNATURE, true);
  eocdView.setUint16(8, files.length, true);
  eocdView.setUint16(10, files.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);

  const total =
    locals.reduce((sum, chunk) => sum + chunk.length, 0) + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of [...locals, ...centrals, eocd]) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}
