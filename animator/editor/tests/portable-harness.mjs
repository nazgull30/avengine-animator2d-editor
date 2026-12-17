// Shared harness for the portable IO tests.
//
// The TypeScript modules under `src/portable` are transpiled to plain ESM in a
// temporary directory outside the checkout and imported from there. Nothing is
// written into `src`, `dist` or any shared Vite output, and no browser is
// started: every assertion reads structured values in Node.

import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

export const editorRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const MODULES = ["errors", "path", "directory", "zip", "io"];

const fflateEsm = pathToFileURL(join(editorRoot, "node_modules/fflate/esm/index.mjs")).href;

function transpile(source, fileName) {
  const out = ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  return out.outputText
    .replace(/from "\.\/([a-z]+)"/g, 'from "./$1.mjs"')
    .replace(/from "fflate"/g, `from "${fflateEsm}"`);
}

/** Load the compiled `src/portable/io.ts` module plus its sibling modules. */
export async function loadPortable() {
  const outDir = await mkdtemp(join(tmpdir(), "portable-io-"));
  process.once("exit", () => rmSync(outDir, { recursive: true, force: true }));
  await mkdir(outDir, { recursive: true });
  for (const name of MODULES) {
    const source = await readFile(join(editorRoot, "src/portable", `${name}.ts`), "utf8");
    await writeFile(join(outDir, `${name}.mjs`), transpile(source, `${name}.ts`), "utf8");
  }
  const io = await import(pathToFileURL(join(outDir, "io.mjs")).href);
  const zip = await import(pathToFileURL(join(outDir, "zip.mjs")).href);
  const path = await import(pathToFileURL(join(outDir, "path.mjs")).href);
  return { io, zip, path, outDir };
}

/** Small deterministic PNG/WebP payloads: real magic bytes, synthetic content. */
export const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
  0x44, 0x52, 0xde, 0xad, 0xbe, 0xef,
]);

export const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
  0x38, 0x4c, 0xca, 0xfe, 0xba, 0xbe,
]);

export function notAnImage(length = 32) {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = index & 0xff;
  return bytes;
}

function segmentOf(key) {
  const slash = key.lastIndexOf("/");
  return slash < 0 ? key : key.slice(slash + 1);
}

/**
 * A `FileSystemDirectoryHandle` mock. It holds a flat `path -> node` table,
 * exposes only the structural subset the IO layer uses, records every read and
 * write, and can be told to fail a specific write or to cut one off partway
 * through, leaving the truncated bytes a real dropped process would leave.
 */
export function mockDirectory(rootName = "project") {
  const nodes = new Map();
  const reads = [];
  const writes = [];
  let failing = new Set();
  // segment -> bytes committed before a simulated interruption
  let interrupted = new Map();
  let permission = "granted";

  function makeDirectory(key) {
    const handle = {
      kind: "directory",
      name: segmentOf(key),
      __key: key,
      async getDirectoryHandle(name, options = {}) {
        const childKey = `${key}/${name}`;
        const existing = nodes.get(childKey);
        if (existing) {
          if (existing.kind !== "directory") throw new Error(`not a directory: ${name}`);
          return existing;
        }
        if (!options.create) {
          const error = new Error(`not found: ${name}`);
          error.name = "NotFoundError";
          throw error;
        }
        const created = makeDirectory(childKey);
        nodes.set(childKey, created);
        return created;
      },
      async getFileHandle(name, options = {}) {
        const childKey = `${key}/${name}`;
        const existing = nodes.get(childKey);
        if (existing) {
          if (existing.kind !== "file") throw new Error(`not a file: ${name}`);
          return existing;
        }
        if (!options.create) {
          const error = new Error(`not found: ${name}`);
          error.name = "NotFoundError";
          throw error;
        }
        const created = makeFile(childKey, new Uint8Array(0));
        nodes.set(childKey, created);
        return created;
      },
      async *values() {
        for (const [key2, node] of nodes) {
          if (key2 === key) continue;
          if (key2.slice(0, key.length + 1) !== `${key}/`) continue;
          if (key2.slice(key.length + 1).includes("/")) continue;
          yield node;
        }
      },
      async queryPermission() {
        return permission;
      },
      async requestPermission() {
        return permission;
      },
    };
    return handle;
  }

  function makeFile(key, initialBytes) {
    const handle = {
      kind: "file",
      name: segmentOf(key),
      __key: key,
      bytes: initialBytes,
      async getFile() {
        reads.push(key);
        return new File([handle.bytes], segmentOf(key));
      },
      async createWritable() {
        const staged = [];
        const name = segmentOf(key);
        const committed = interrupted.get(name);
        return {
          async write(data) {
            staged.push(new Uint8Array(data));
            if (committed === undefined) return;
            // A real stream truncates the file when it opens and keeps whatever
            // it already wrote, so a dropped process leaves that prefix on disk.
            handle.bytes = concat(staged).subarray(0, committed);
            throw new Error(`write interrupted after ${committed} bytes of ${key}`);
          },
          async close() {
            if (failing.has(name)) throw new Error(`refusing to write ${key}`);
            const bytes = concat(staged);
            handle.bytes = bytes;
            writes.push({ path: key, bytes });
          },
          async abort() {},
        };
      },
    };
    return handle;
  }

  const root = makeDirectory(rootName);
  nodes.set(rootName, root);

  root.addFile = (path, bytes) => {
    const parts = path.split("/");
    const fileName = parts.pop();
    let parentKey = rootName;
    for (const segment of parts) {
      parentKey = `${parentKey}/${segment}`;
      const existing = nodes.get(parentKey);
      if (!existing) nodes.set(parentKey, makeDirectory(parentKey));
    }
    nodes.set(`${parentKey}/${fileName}`, makeFile(`${parentKey}/${fileName}`, bytes));
  };
  root.setPermission = (state) => {
    permission = state;
  };
  root.failWritesFor = (segments) => {
    failing = new Set(segments);
  };
  root.interruptWritesFor = (segments, bytesCommitted) => {
    interrupted = new Map(segments.map((segment) => [segment, bytesCommitted]));
  };
  root.reads = reads;
  root.writes = writes;
  root.nodes = nodes;
  return root;
}

export function concat(chunks) {
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Build a ZIP by hand so a test can encode one invalid property at a time. */
export function craftZip(entries, overrides = {}) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const payload = entry.payload ?? new Uint8Array(0);
    const crc = entry.crc ?? 0;
    const method = entry.method ?? 0;
    const flags = entry.flags ?? 0;
    const csize = entry.csize ?? payload.length;
    const usize = entry.usize ?? payload.length;
    const local = new Uint8Array(30 + name.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, entry.version ?? 20, true);
    localView.setUint16(6, flags, true);
    localView.setUint16(8, method, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, csize, true);
    localView.setUint32(22, usize, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, entry.version ?? 20, true);
    centralView.setUint16(6, entry.version ?? 20, true);
    centralView.setUint16(8, flags, true);
    centralView.setUint16(10, method, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, csize, true);
    centralView.setUint32(24, usize, true);
    centralView.setUint16(28, name.length, true);
    centralView.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local, payload);
    centrals.push(central);
    offset += local.length + payload.length;
  }
  const centralSize = centrals.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, overrides.eocdEntryCount ?? entries.length, true);
  eocdView.setUint16(10, overrides.eocdEntryCount ?? entries.length, true);
  eocdView.setUint32(12, overrides.eocdCentralSize ?? centralSize, true);
  eocdView.setUint32(16, overrides.eocdCentralOffset ?? offset, true);
  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of [...locals, ...centrals, eocd]) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

export function crc32Of(bytes) {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export const V1_DOCUMENT = `(
  schema_version: 1,
  name: "v1 project",
  units: (pixels_per_unit: 1.0),
  skeleton: (nodes: []),
  slots: [],
  skins: [],
  default_skin: "default",
)
`;

export const V2_DOCUMENT = `(
  schema_version: 2,
  name: "v2 project",
  units: (pixels_per_unit: 1.0),
  skeleton: (nodes: []),
  slots: [],
  skins: [],
  default_skin: "default",
  textures: { "body": "parts/body.png" },
)
`;

export function bytesOf(text) {
  return new TextEncoder().encode(text);
}
