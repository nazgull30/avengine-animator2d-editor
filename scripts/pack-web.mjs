#!/usr/bin/env node
// Pack the static Pages build into one versioned web ZIP for a nested HTTP path.
//
//   node scripts/pack-web.mjs runs/release/avengine-animator-web-v0.1.0.zip
//   node scripts/pack-web.mjs --list
//
// The archive is reproducible: entries are sorted, every entry carries the fixed
// 1980-01-01 timestamp and `scripts/portable-zip.mjs` writes the stream, so the
// same input tree yields byte-identical bytes on the same Node/zlib build.
//
// Nothing here installs, builds, compiles or fetches. Build the Pages bundle
// first with `npm run build:pages`; the packer refuses a launcher build, a
// root-absolute entry point and any source file. The shipped set and its
// validation live in `scripts/web-layout.mjs`.

import { mkdir, writeFile, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

import { buildStaticWebArchive, buildWebManifest, WEB_FOLDER, WEB_MANIFEST } from "./web-layout.mjs";
import { parseArgs } from "./pack-editor.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, "..");

export const USAGE = `Usage: node scripts/pack-web.mjs [absolute-output.zip] [options]

Pack the static Pages build into one versioned folder tree inside a ZIP. The
archive contains ${WEB_FOLDER}/ and is meant to be mounted at a nested HTTP path
such as /releases/v0.1.0/. Its index.html uses relative URLs only.

Options:
  --root <dir>     checkout to pack (default: the directory above this script)
  --list           print the shipped file list and sizes; write no archive
  --manifest       print the generated ${WEB_MANIFEST}; write no archive
  --force          overwrite an existing output file
  --level <0-9>    DEFLATE level (default 9; 0 stores without compression)
  -h, --help       show this help

Without an output path the archive is written to
<root>/runs/release/avengine-animator-web-v<version>.zip. An explicit name must
carry the same version.

The packer never builds or installs. Build the Pages bundle first:

  npm run build:pages
`;

function failTo(stderr, message) {
  stderr.write(`[pack-web] ${message}\n`);
  return 1;
}

async function exists(absPath) {
  try {
    await stat(absPath);
    return true;
  } catch {
    return false;
  }
}

function versionedName(version) {
  return `avengine-animator-web-v${version}.zip`;
}

/**
 * Run the web packer.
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
    stderr.write(`[pack-web] ${error.message}\n`);
    return 1;
  }
  if (options.help) {
    stdout.write(USAGE);
    return 0;
  }
  if (options.output !== null && !path.isAbsolute(options.output)) {
    return fail(`the output path must be absolute: ${options.output}`);
  }
  if (options.output !== null && !options.output.toLowerCase().endsWith(".zip")) {
    return fail(`the output path must end with .zip: ${options.output}`);
  }

  let archive;
  try {
    archive = await buildStaticWebArchive({ root: options.root, level: options.level });
  } catch (error) {
    return fail(error?.message ?? String(error));
  }

  for (const warning of archive.warnings) stderr.write(`[pack-web] ${warning}\n`);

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
    stdout.write(`${JSON.stringify(buildWebManifest(archive.files, archive.version), null, 2)}\n`);
    return 0;
  }

  const output = options.output ?? path.join(options.root, "runs", "release", versionedName(archive.version));
  if (!path.isAbsolute(output)) return fail(`the output path must be absolute: ${output}`);
  const expectedName = versionedName(archive.version);
  if (path.basename(output) !== expectedName) {
    return fail(`the output file name must be ${expectedName} to match the packed version: ${output}`);
  }
  if (await exists(output)) {
    if (!options.force) return fail(`${output} already exists; pass --force to overwrite it`);
    if ((await stat(output)).isDirectory()) return fail(`${output} is a directory`);
  }

  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, archive.buffer);
  const written = await readFile(output);
  if (!written.equals(archive.buffer)) {
    return fail(`${output} does not match the verified archive bytes after writing`);
  }
  const digest = createHash("sha256").update(written).digest("hex");
  stdout.write(
    `[pack-web] ${output}\n` +
      `[pack-web] v${archive.version}, ${archive.files.length} files, ${written.length} bytes, sha256 ${digest}\n` +
      `[pack-web] serve ${WEB_FOLDER}/ from a nested path, for example /releases/v${archive.version}/\n`,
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
