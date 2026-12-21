#!/usr/bin/env node
// Pack the built Animator 2D studio into one portable, offline ZIP.
//
//   node scripts/pack-editor.mjs /absolute/path/animator-portable.zip
//   node scripts/pack-editor.mjs ./out.zip --root /path/to/built/checkout
//   node scripts/pack-editor.mjs ./out.zip --list
//
// The archive is reproducible: the same input tree yields byte-identical bytes
// on the same Node/zlib build, because entries are sorted, every entry carries
// the fixed 1980-01-01 timestamp and the compressed stream is produced by
// `node:zlib` at a fixed level.
//
// Nothing here installs, builds, compiles or fetches: the editor production
// bundle at `animator/editor/dist` and the prebuilt WebAssembly package at
// `animator/crates/wasm/pkg` must already exist, and their absence is a clear
// error with the command that produces them. No system `zip`, no shell and no
// npm package is used; `scripts/portable-zip.mjs` writes the archive.
//
// The shipped set is the explicit allowlist in `scripts/portable-layout.mjs`. It
// is assembled and validated before the archive is written, then read back and
// compared entry by entry, so a missing, extra or altered file fails the run
// instead of reaching the user.

import { mkdir, writeFile, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildPortableArchive, buildManifest, PORTABLE_FOLDER, MIN_NODE } from "./portable-layout.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, "..");

export const USAGE = `Usage: node scripts/pack-editor.mjs <absolute-output.zip> [options]

Pack the built studio into one portable, offline folder tree inside a ZIP. The
archive contains ${PORTABLE_FOLDER}/ with the built editor, the launcher, the
live-WASM review export runtime, the MCP server, the prebuilt WebAssembly
package and short English instructions. Extract it and run \`node start.mjs --no-open\` from any directory
with Node ${MIN_NODE.slice(2)}+.

Options:
  --root <dir>     checkout to pack (default: the directory above this script)
  --list           print the shipped file list and sizes; write no archive
  --manifest       print the generated PORTABLE-MANIFEST.json; write no archive
  --force          overwrite an existing output file
  --level <1-9>    DEFLATE level (default 9; 0 stores without compression)
  -h, --help       show this help

The packer never builds, installs or fetches anything. Build the editor bundle
first; the WebAssembly package at animator/crates/wasm/pkg is tracked already:

  npm --prefix animator/editor run build

A GitHub Pages bundle (dist/.nojekyll), a bundle that embeds no WebAssembly
module, and a bundle whose embedded module differs from the tracked package are
refused, because the launcher cannot serve the first and the other two would
load one module in the browser and another in the MCP server.
`;

function failTo(stderr, message) {
  stderr.write(`[pack-editor] ${message}\n`);
  return 1;
}

/** Parse the packer command line; throws on an unknown flag or bad value. */
export function parseArgs(argv = []) {
  const options = { output: null, root: DEFAULT_ROOT, list: false, manifest: false, force: false, level: 9, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[index];
    };
    switch (arg) {
      case "--root":
        options.root = path.resolve(next());
        break;
      case "--list":
        options.list = true;
        break;
      case "--manifest":
        options.manifest = true;
        break;
      case "--force":
        options.force = true;
        break;
      case "--level": {
        const raw = next();
        const level = Number(raw);
        if (!Number.isInteger(level) || level < 0 || level > 9) {
          throw new Error(`--level must be an integer in 0..9, got ${raw}`);
        }
        options.level = level;
        break;
      }
      case "-h":
      case "--help":
        options.help = true;
        break;
      default:
        if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
        if (options.output !== null) throw new Error(`unexpected argument ${arg}`);
        options.output = arg;
    }
  }
  return options;
}

async function exists(absPath) {
  try {
    await stat(absPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Run the packer.
 *
 * @param {string[]} [argv] Command line without `node` and the script path.
 * @param {object} [deps] Injectable streams for tests.
 * @returns {Promise<number>} Process exit code.
 */
export async function main(argv = process.argv.slice(2), deps = {}) {
  const { stdout = process.stdout, stderr = process.stderr } = deps;
  const fail = (message) => failTo(stderr, message);
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    stderr.write(`[pack-editor] ${error.message}\n`);
    return 1;
  }
  if (options.help) {
    stdout.write(USAGE);
    return 0;
  }
  if (options.output === null) {
    stderr.write(USAGE);
    return fail("an absolute output ZIP path is required");
  }
  if (!path.isAbsolute(options.output)) return fail(`the output path must be absolute: ${options.output}`);
  options.output = path.resolve(options.output);
  if (!options.output.toLowerCase().endsWith(".zip")) {
    return fail(`the output path must end with .zip: ${options.output}`);
  }
  if (!options.list && !options.manifest) {
    if (await exists(options.output)) {
      if (!options.force) return fail(`${options.output} already exists; pass --force to overwrite it`);
      if ((await stat(options.output)).isDirectory()) return fail(`${options.output} is a directory`);
    }
  }

  let archive;
  try {
    archive = await buildPortableArchive({ root: options.root, level: options.level });
  } catch (error) {
    return fail(error?.message ?? String(error));
  }

  for (const warning of archive.warnings) stderr.write(`[pack-editor] ${warning}\n`);

  if (options.list) {
    let total = 0;
    for (const file of archive.files) {
      total += file.data.length;
      stdout.write(`${String(file.data.length).padStart(10)}  ${file.path}\n`);
    }
    stdout.write(`${String(total).padStart(10)}  ${archive.files.length} files\n`);
    return 0;
  }
  if (options.manifest) {
    stdout.write(`${JSON.stringify(buildManifest(archive.files), null, 2)}\n`);
    return 0;
  }

  await mkdir(path.dirname(options.output), { recursive: true });
  await writeFile(options.output, archive.buffer);

  const written = await readFile(options.output);
  if (!written.equals(archive.buffer)) {
    return fail(`${options.output} does not match the verified archive bytes after writing`);
  }
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha256").update(written).digest("hex");
  const bytes = written.length;
  stdout.write(
    `[pack-editor] ${options.output}\n` +
      `[pack-editor] ${archive.files.length} files, ${bytes} bytes, sha256 ${digest}\n` +
      `[pack-editor] extract it, then run: node start.mjs --no-open\n`,
  );
  return 0;
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().then((code) => {
    process.exitCode = code;
  });
}

export { DEFAULT_ROOT };
