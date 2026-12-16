// Deterministic ZIP writer and reader used by `scripts/pack-editor.mjs`.
//
// The packer must not shell out to a system `zip` or depend on an installed
// npm package: it runs from a bare Node 22.12 checkout before any dependency
// install. `node:zlib` supplies the DEFLATE stream, so this module is the only
// archive implementation on the packaging path.
//
// Output is reproducible: entries are sorted by name, every entry carries the
// same fixed DOS timestamp (1980-01-01 00:00, the ZIP epoch), a fixed Unix mode
// and the UTF-8 name flag. Repacking unchanged input therefore yields
// byte-identical archives on a given Node/zlib build; the compressed stream
// itself is only stable for a fixed zlib version, which the manifest records.
//
// Only the subset a portable product folder needs is implemented: no ZIP64, no
// encryption, no archive comment, no directory entries (extractors create the
// parents of the file entries).

import { deflateRawSync, inflateRawSync } from "node:zlib";

/** DOS timestamp for 1980-01-01 00:00:00, the earliest representable date. */
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const VERSION_NEEDED = 20;
const VERSION_MADE_BY_UNIX = (3 << 8) | VERSION_NEEDED;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;

/** Default file mode in a portable folder: regular, world-readable, not executable. */
export const DEFAULT_MODE = 0o644;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value;
  }
  return table;
})();

/** CRC-32 of a buffer, as the ZIP format requires it. */
export function crc32(data) {
  let crc = -1;
  for (let index = 0; index < data.length; index += 1) {
    crc = CRC_TABLE[(crc ^ data[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

/** Reject a name that would not round-trip through a POSIX extractor. */
export function assertArchiveName(name) {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("zip entry name must be a non-empty string");
  }
  if (name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name)) {
    throw new Error(`zip entry name must be a forward-slash relative path: ${name}`);
  }
  if (name.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`zip entry name has an empty or relative component: ${name}`);
  }
  if (Buffer.byteLength(name, "utf8") > U16_MAX) {
    throw new Error(`zip entry name is longer than 65535 bytes: ${name}`);
  }
  return name;
}

function u16(buffer, value, offset) {
  buffer.writeUInt16LE(value, offset);
}

function u32(buffer, value, offset) {
  buffer.writeUInt32LE(value >>> 0, offset);
}

/**
 * Build a ZIP archive from `entries`.
 *
 * @param {Array<{name: string, data: Buffer, mode?: number}>} entries Files to archive.
 * @param {{level?: number, compression?: 'deflate'|'store'}} [options] Compression settings.
 * @returns {Buffer} The complete archive.
 */
export function writeZip(entries, { level = 9, compression = "deflate" } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("writeZip needs at least one entry");
  }
  if (entries.length > U16_MAX) {
    throw new Error(`zip supports at most ${U16_MAX} entries, got ${entries.length}`);
  }
  const method = compression === "store" ? METHOD_STORE : METHOD_DEFLATE;
  if (compression !== "deflate" && compression !== "store") {
    throw new Error(`unsupported compression ${compression}`);
  }
  const seen = new Set();
  const prepared = entries
    .map((entry) => {
      const name = assertArchiveName(entry.name);
      if (seen.has(name)) throw new Error(`duplicate zip entry ${name}`);
      seen.add(name);
      const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
      const mode = entry.mode === undefined ? DEFAULT_MODE : entry.mode;
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
        throw new Error(`invalid Unix mode for ${name}: ${String(entry.mode)}`);
      }
      const stored = method === METHOD_STORE ? data : deflateRawSync(data, { level });
      return { name, nameBytes: Buffer.from(name, "utf8"), data, stored, mode, crc: crc32(data) };
    })
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

  const localSize = prepared.reduce((total, entry) => total + 30 + entry.nameBytes.length + entry.stored.length, 0);
  const centralSize = prepared.reduce((total, entry) => total + 46 + entry.nameBytes.length, 0);
  if (localSize + centralSize + 22 > U32_MAX) {
    throw new Error("portable archive would exceed 4 GiB; this writer does not emit ZIP64");
  }

  const out = Buffer.alloc(localSize + centralSize + 22);
  let offset = 0;
  const central = [];
  for (const entry of prepared) {
    const header = offset;
    u32(out, SIG_LOCAL, offset);
    u16(out, VERSION_NEEDED, offset + 4);
    u16(out, FLAG_UTF8, offset + 6);
    u16(out, method, offset + 8);
    u16(out, DOS_TIME, offset + 10);
    u16(out, DOS_DATE, offset + 12);
    u32(out, entry.crc, offset + 14);
    u32(out, entry.stored.length, offset + 18);
    u32(out, entry.data.length, offset + 22);
    u16(out, entry.nameBytes.length, offset + 26);
    u16(out, 0, offset + 28);
    offset += 30;
    entry.nameBytes.copy(out, offset);
    offset += entry.nameBytes.length;
    entry.stored.copy(out, offset);
    offset += entry.stored.length;
    central.push({ entry, header, compressedSize: entry.stored.length });
  }

  const centralStart = offset;
  for (const { entry, header, compressedSize } of central) {
    u32(out, SIG_CENTRAL, offset);
    u16(out, VERSION_MADE_BY_UNIX, offset + 4);
    u16(out, VERSION_NEEDED, offset + 6);
    u16(out, FLAG_UTF8, offset + 8);
    u16(out, method, offset + 10);
    u16(out, DOS_TIME, offset + 12);
    u16(out, DOS_DATE, offset + 14);
    u32(out, entry.crc, offset + 16);
    u32(out, compressedSize, offset + 20);
    u32(out, entry.data.length, offset + 24);
    u16(out, entry.nameBytes.length, offset + 28);
    u16(out, 0, offset + 30);
    u16(out, 0, offset + 32);
    u16(out, 0, offset + 34);
    u16(out, 0, offset + 36);
    u32(out, (entry.mode << 16) >>> 0, offset + 38);
    u32(out, header, offset + 42);
    offset += 46;
    entry.nameBytes.copy(out, offset);
    offset += entry.nameBytes.length;
  }

  u32(out, SIG_EOCD, offset);
  u16(out, 0, offset + 4);
  u16(out, 0, offset + 6);
  u16(out, prepared.length, offset + 8);
  u16(out, prepared.length, offset + 10);
  u32(out, offset - centralStart, offset + 12);
  u32(out, centralStart, offset + 16);
  u16(out, 0, offset + 20);
  return out;
}

function findEndOfCentralDirectory(buffer) {
  if (buffer.length < 22) throw new Error("not a ZIP archive: too short for an end record");
  const earliest = Math.max(0, buffer.length - 22 - U16_MAX);
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === SIG_EOCD) return offset;
  }
  throw new Error("not a ZIP archive: no end-of-central-directory record");
}

/**
 * Read and verify a ZIP archive written by `writeZip` (or any equivalent
 * non-ZIP64, unencrypted archive). Every entry's CRC and size is checked, so a
 * truncated or corrupted archive fails instead of yielding plausible bytes.
 *
 * @param {Buffer} buffer Archive bytes.
 * @returns {Array<{name: string, data: Buffer, mode: number, method: number, crc: number}>} Entries sorted by name.
 */
export function readZip(buffer) {
  const eocd = findEndOfCentralDirectory(buffer);
  const disk = buffer.readUInt16LE(eocd + 4);
  const centralDisk = buffer.readUInt16LE(eocd + 6);
  const onDisk = buffer.readUInt16LE(eocd + 8);
  const total = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (disk !== 0 || centralDisk !== 0 || onDisk !== total) {
    throw new Error("multi-disk ZIP archives are not supported");
  }
  if (total === U16_MAX || centralOffset === U32_MAX) {
    throw new Error("ZIP64 archives are not supported");
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new Error("corrupt ZIP: central directory is outside the file");
  }

  const entries = [];
  let offset = centralOffset;
  for (let index = 0; index < total; index += 1) {
    if (buffer.readUInt32LE(offset) !== SIG_CENTRAL) {
      throw new Error(`corrupt ZIP: bad central directory entry ${index}`);
    }
    const madeBy = buffer.readUInt16LE(offset + 4) >>> 8;
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const external = buffer.readUInt32LE(offset + 38);
    const headerOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (flags & 0x0001) throw new Error(`encrypted ZIP entry is not supported: ${name}`);
    if (name.endsWith("/")) {
      offset += 46 + nameLength + extraLength + commentLength;
      continue;
    }
    if (buffer.readUInt32LE(headerOffset) !== SIG_LOCAL) {
      throw new Error(`corrupt ZIP: bad local header for ${name}`);
    }
    const localNameLength = buffer.readUInt16LE(headerOffset + 26);
    const localExtraLength = buffer.readUInt16LE(headerOffset + 28);
    const dataStart = headerOffset + 30 + localNameLength + localExtraLength;
    const stored = buffer.subarray(dataStart, dataStart + compressedSize);
    if (stored.length !== compressedSize) throw new Error(`corrupt ZIP: truncated data for ${name}`);
    let data;
    if (method === METHOD_STORE) data = Buffer.from(stored);
    else if (method === METHOD_DEFLATE) data = inflateRawSync(stored);
    else throw new Error(`unsupported compression method ${method} for ${name}`);
    if (data.length !== size) throw new Error(`corrupt ZIP: ${name} size mismatch`);
    if (crc32(data) !== crc) throw new Error(`corrupt ZIP: ${name} CRC mismatch`);
    const mode = madeBy === 3 ? (external >>> 16) & 0o777 : DEFAULT_MODE;
    entries.push({ name, data, mode, method, crc });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}
