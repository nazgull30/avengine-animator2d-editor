// Static web bundle layout for the Animator 2D studio.
//
// One command turns the GitHub Pages build at `animator/editor/dist` into a ZIP
// that a plain static host can serve from any nested HTTP path, for example
// `/releases/v0.1.0/`. The entry point uses relative URLs only, so the archive
// is not tied to the site root.
//
// The shipped set is an explicit allowlist over the built bundle, never the
// source tree:
//
//   index.html                 the relative-URL Pages entry point
//   .nojekyll                  keeps GitHub Pages from filtering asset folders
//   assets/**                  the built JavaScript, CSS, images and WebAssembly
//   webgpu/**                  the WebGPU renderer: manifest, glue and module
//   webgl2/**                  its WebGL2 fallback, built from the same crate
//   help/**                    the in-app Help figures
//   THIRD_PARTY_NOTICES.md     copied verbatim from the checkout
//   examples/<pack>/license.txt  exact upstream terms of every licensed pack
//   README.md                  generated serving instructions
//   WEB-MANIFEST.json          generated path/size/SHA-256, version and tag
//
// Everything else stays out: no editor source, no Rust workspace, no tests or
// fixtures, no docs tree, no `.map`, no `.env`, no `runs/` and no `.git`.
// Licensed example art is already embedded in the built bundle, so its upstream
// `license.txt` ships beside the manifest, byte for byte.
// The studio presents with the Rust renderer only, so both lazy GPU packages are
// required, not optional: each must be complete, match the manifest emitted beside
// it, and equal the package this checkout built (`crates/wasm-render/pkg` and
// `pkg-webgl`). A build that never refreshed one, or refreshed it after packing, is
// refused with the command that fixes it instead of shipping a stage that cannot
// start or a module older than the source it was packed with.

import { readdir, readFile, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { writeZip, DEFAULT_MODE } from "./portable-zip.mjs";
import {
  candidatePrivatePaths,
  bufferFile,
  sha256,
  validateShippedBytes,
  verifyArchive,
} from "./portable-layout.mjs";

/** Format version of WEB-MANIFEST.json. */
export const WEB_FORMAT = 1;

/** Single top-level folder a user gets after extracting the archive. */
export const WEB_FOLDER = "avengine-animator-web";

/** Generated manifest name; also the record of the version and tag. */
export const WEB_MANIFEST = "WEB-MANIFEST.json";

/** The Pages build marker the packer requires. */
export const PAGES_MARKER = ".nojekyll";

/** Directory names that never enter the archive, whatever their location. */
const DENIED_DIRS = new Set([
  ".git",
  ".github",
  ".agents",
  ".vite",
  "target",
  "runs",
  "builds",
  "coverage",
  "__pycache__",
  ".cache",
  "test",
  "tests",
  "fixtures",
  "__fixtures__",
  "docs",
]);

/** File names the built bundle must not carry. `.nojekyll` is the exception. */
const DENIED_FILES = new Set([
  ".DS_Store",
  "Thumbs.db",
  ".env",
  ".gitignore",
  ".gitattributes",
  "id_rsa",
  "id_ed25519",
]);

/** Credentials, development artifacts and source files never ship. */
const DENIED_EXTENSIONS = new Set([
  ".map",
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".crt",
  ".log",
  ".tmp",
  ".node",
  ".ts",
  ".tsx",
  ".rs",
  ".ron",
  ".toml",
  ".lock",
  ".yml",
  ".yaml",
]);

/** The only top-level bundle files a static host needs. */
const ROOT_FILES = new Set(["index.html", PAGES_MARKER, "favicon.svg"]);

/** A nested-path build may not point at the HTTP root. */
const ROOT_ABSOLUTE_URL = /(?:src|href|action)\s*=\s*["']\/(?!\/)/i;

const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_ENTRIES = 65534;

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/** Short English instructions shipped as the bundle's README.md. */
export const WEB_README = `# Avengine Animator 2D — static web bundle

Prebuilt static site. Serve this folder with any HTTP server from a nested path
such as \`/releases/v0.1.0/\`; no build, \`npm install\`, Rust toolchain or
application server is needed. The bundle uses relative URLs only, so copying
the folder under another subpath keeps working.

## Serve it

\`\`\`sh
python3 -m http.server 8080
# open http://127.0.0.1:8080/
\`\`\`

Behind a reverse proxy or a static host, mount the folder at a path that ends
with \`/\`, for example \`/avengine-animator/v0.1.0/\`. Keep \`.nojekyll\` when
publishing with GitHub Pages.

The bundle has no MCP bridge: every MCP tool needs the local launcher from the
portable ZIP. Open the bundled examples from the **Examples** menu; Vine and
Tank ship third-party art under a noncommercial licence.

## Contents

| Path | Contents |
| --- | --- |
| \`index.html\` | entry point with relative asset URLs |
| \`assets/\` | built JavaScript, CSS, images and WebAssembly |
| \`help/\` | in-app Help figures |
| \`examples/<pack>/license.txt\` | exact upstream terms of a licensed pack |
| \`THIRD_PARTY_NOTICES.md\` | licenses of every distributed component |
| \`WEB-MANIFEST.json\` | version, tag, path, size and SHA-256 of each file |

Third-party components and their licenses: \`THIRD_PARTY_NOTICES.md\`.
`;

function webError(message) {
  const error = new Error(message);
  error.code = "web_layout";
  return error;
}

async function lstatOrNull(absPath) {
  try {
    return await lstat(absPath);
  } catch {
    return null;
  }
}

/**
 * The built bundle may only contain root files, the emitted asset and Help trees,
 * and the two required lazy GPU renderer packages.
 *
 * `webgpu/` holds the WebGPU host and `webgl2/` the fallback built from the
 * same crate. The studio presents with them by default and fetches only the one
 * it can run, and the ZIP must carry both beside the bundle: a nested Pages path
 * resolves them relatively, and a build without either of them fails the packer
 * because a published stage that cannot start is not a release.
 */
function assertBundlePath(relativePath) {
  if (ROOT_FILES.has(relativePath)) return;
  if (relativePath.startsWith("assets/") || relativePath.startsWith("help/")) return;
  for (const [prefix, files] of GPU_PACKAGES) {
    if (!relativePath.startsWith(prefix)) continue;
    if (!files.has(relativePath)) {
      throw webError(
        `refusing to ship ${relativePath}: ${prefix} ships only its manifest, glue, wasm module and package marker`,
      );
    }
    return;
  }
  throw webError(`refusing to ship ${relativePath}: it is outside the static web allowlist`);
}

/** Top-level directory the lazy WebGPU host ships in. */
const WEBGPU_DIR_PREFIX = "webgpu/";

/** Top-level directory the lazy WebGL2 fallback ships in. */
const WEBGL2_DIR_PREFIX = "webgl2/";

/** The exact files `prefix` may contain; no typings, maps or extra files. */
function gpuPackageFiles(prefix) {
  return new Set([
    `${prefix}manifest.json`,
    `${prefix}avengine_animator_wasm_render.js`,
    `${prefix}avengine_animator_wasm_render_bg.wasm`,
    `${prefix}package.json`,
  ]);
}

/** Both lazy packages, keyed by the directory they are served from. */
const GPU_PACKAGES = [
  [WEBGPU_DIR_PREFIX, gpuPackageFiles(WEBGPU_DIR_PREFIX)],
  [WEBGL2_DIR_PREFIX, gpuPackageFiles(WEBGL2_DIR_PREFIX)],
];

/** Prebuilt package each served directory is emitted from, in the checkout. */
const GPU_PACKAGE_SOURCES = [
  [WEBGPU_DIR_PREFIX, "animator/crates/wasm-render/pkg"],
  [WEBGL2_DIR_PREFIX, "animator/crates/wasm-render/pkg-webgl"],
];

/** Build command that refreshes one prebuilt package. */
const GPU_PACKAGE_BUILD = new Map([
  [WEBGPU_DIR_PREFIX, "animator/crates/wasm-render/build.sh"],
  [WEBGL2_DIR_PREFIX, "animator/crates/wasm-render/build-webgl.sh"],
]);

/** Runtime files of one package: the glue and the module it instantiates. */
const GPU_PACKAGE_RUNTIME = [
  "avengine_animator_wasm_render.js",
  "avengine_animator_wasm_render_bg.wasm",
];

/**
 * Require both lazy GPU packages in a shipped bundle to be the ones this
 * checkout built.
 *
 * The studio presents with the Rust renderer only, so a release that carries
 * neither package is a site whose stage can never start, and one that carries
 * an older wasm module is a site measured against source it does not ship. The
 * build emits a package only when its prebuilt directory exists, and nothing in
 * the bundle records where those bytes came from, so both mistakes are silent.
 * The packer therefore refuses them: `webgpu/` and `webgl2/` must be complete,
 * the emitted manifest must hash the files it ships beside, and those bytes
 * must equal the package the same checkout built.
 */
async function verifyGpuPackages(context, files) {
  const shipped = new Map(files.map((file) => [file.path, file]));
  for (const [prefix, sourceRel] of GPU_PACKAGE_SOURCES) {
    const build = GPU_PACKAGE_BUILD.get(prefix);
    for (const name of gpuPackageFiles(prefix)) {
      if (!shipped.has(name)) {
        throw webError(
          `static web bundle has no ${name}: build ${sourceRel} with ${build}, then rerun npm run build:pages`,
        );
      }
    }
    let manifest;
    try {
      manifest = JSON.parse(shipped.get(`${prefix}manifest.json`).data.toString("utf8"));
    } catch (error) {
      throw webError(`${prefix}manifest.json is not valid JSON: ${error.message}`);
    }
    if (manifest?.format !== 1) {
      throw webError(`${prefix}manifest.json carries format ${manifest?.format}, not the supported 1`);
    }
    if (!GPU_PACKAGE_RUNTIME.includes(manifest.entry) || !GPU_PACKAGE_RUNTIME.includes(manifest.wasm)) {
      throw webError(`${prefix}manifest.json does not name the shared glue and wasm module`);
    }
    for (const entry of Array.isArray(manifest.files) ? manifest.files : []) {
      const file = shipped.get(`${prefix}${entry?.name}`);
      if (file === undefined) {
        throw webError(`${prefix}manifest.json lists ${entry?.name}, which the bundle does not ship`);
      }
      if (entry.sha256 !== file.sha256 || entry.bytes !== file.data.length) {
        throw webError(`${prefix}${entry.name} changed after its manifest was written; rerun npm run build:pages`);
      }
    }
    const sourceDir = path.join(context.root, sourceRel);
    const sourceInfo = await lstatOrNull(sourceDir);
    if (sourceInfo === null || !sourceInfo.isDirectory()) {
      throw webError(
        `static web bundle carries ${prefix} but ${sourceRel} is absent: build it with ${build} before packing so the release ships its own renderer`,
      );
    }
    for (const name of GPU_PACKAGE_RUNTIME) {
      const prebuilt = await readFile(path.join(sourceDir, name));
      if (!prebuilt.equals(shipped.get(`${prefix}${name}`).data)) {
        throw webError(
          `${prefix}${name} is not the package ${sourceRel} built: rebuild it with ${build} and rerun npm run build:pages`,
        );
      }
    }
  }
}

/**
 * The entry point must work under a nested path. A root-absolute asset URL
 * breaks the moment the archive is mounted below `/`, so it is refused instead
 * of shipping a bundle that only works at the site root.
 */
export function assertNestedEntry(html) {
  if (ROOT_ABSOLUTE_URL.test(html)) {
    throw webError(
      "index.html contains a root-absolute URL; build the static bundle with npm run build:pages so nested HTTP paths resolve",
    );
  }
  if (!/(?:src|href)\s*=\s*["']\.\//i.test(html)) {
    throw webError("index.html carries no relative ./ asset URL; it was not built with npm run build:pages");
  }
}

async function readVersion(root, relativePath) {
  const absPath = path.join(root, relativePath);
  if ((await lstatOrNull(absPath)) === null) {
    throw webError(`missing ${relativePath}: the release version must be readable`);
  }
  let manifest;
  try {
    manifest = JSON.parse(await readFile(absPath, "utf8"));
  } catch (error) {
    throw webError(`${relativePath} is not valid JSON: ${error.message}`);
  }
  if (typeof manifest.version !== "string" || !VERSION_PATTERN.test(manifest.version)) {
    throw webError(`${relativePath} carries no release version`);
  }
  return manifest.version;
}

/**
 * The static bundle is versioned and tagged. The root and editor manifests share
 * one version by repository rule, so a release that bumped only one is refused
 * here instead of producing a ZIP whose name and manifest disagree.
 */
export async function webVersion(root) {
  const rootVersion = await readVersion(root, "package.json");
  const editorVersion = await readVersion(root, "animator/editor/package.json");
  if (rootVersion !== editorVersion) {
    throw webError(
      `package.json has ${rootVersion} but animator/editor/package.json has ${editorVersion}; bump every manifest before packing a release`,
    );
  }
  return rootVersion;
}

/**
 * Walk one built directory, rejecting symbolic links, denied names, source
 * files, source maps and private material. Every path stays inside the bundle.
 */
async function readBundleTree(context) {
  const distDir = path.join(context.root, "animator", "editor", "dist");
  const collected = [];
  const stack = [""];
  while (stack.length > 0) {
    const current = stack.pop();
    const absDir = current === "" ? distDir : path.join(distDir, current);
    const info = await lstatOrNull(absDir);
    if (info === null) throw webError(`missing static web directory ${current || "."}`);
    if (info.isSymbolicLink()) {
      throw webError(`${current || "."} is a symbolic link; static bundles ship real files only`);
    }
    if (!info.isDirectory()) throw webError(`${current || "."} must be a directory`);
    for (const name of (await readdir(absDir)).sort()) {
      const childRel = current === "" ? name : `${current}/${name}`;
      const childAbs = path.join(absDir, name);
      const childInfo = await lstatOrNull(childAbs);
      if (childInfo === null) continue;
      if (childInfo.isSymbolicLink()) {
        throw webError(`${childRel} is a symbolic link; static bundles ship real files only`);
      }
      if (childInfo.isDirectory()) {
        if (DENIED_DIRS.has(name)) throw webError(`refusing to ship ${childRel}: denied directory ${name}`);
        stack.push(childRel);
        continue;
      }
      if (!childInfo.isFile()) throw webError(`${childRel} is not a regular file`);
      if (DENIED_FILES.has(name)) throw webError(`refusing to ship ${childRel}: denied file name`);
      const extension = path.extname(name).toLowerCase();
      if (DENIED_EXTENSIONS.has(extension)) {
        throw webError(`refusing to ship ${childRel}: source and development files are excluded`);
      }
      assertBundlePath(childRel);
      const data = await readFile(childAbs);
      // `.nojekyll` is a deliberate empty Pages marker that the shared guard
      // denies for the portable folder, so only the marker itself is skipped.
      if (childRel !== PAGES_MARKER) validateShippedBytes(context, childRel, data);
      collected.push({ path: childRel, data, mode: DEFAULT_MODE, sha256: sha256(data) });
    }
  }
  return collected;
}

/**
 * Every licensed example pack, discovered from the checkout instead of a fixed
 * list. The upstream `license.txt` travels with the bytes it arrived with.
 */
export async function collectPackLicenses(context) {
  const examplesDir = path.join(context.root, "examples");
  const info = await lstatOrNull(examplesDir);
  if (info === null) return [];
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw webError("examples must be a real directory");
  }
  const collected = [];
  for (const entry of (await readdir(examplesDir)).sort()) {
    const packDir = path.join(examplesDir, entry);
    const packInfo = await lstatOrNull(packDir);
    if (packInfo === null || !packInfo.isDirectory() || packInfo.isSymbolicLink()) continue;
    const licensePath = path.join(packDir, "license.txt");
    const licenseInfo = await lstatOrNull(licensePath);
    if (licenseInfo === null) continue;
    if (!licenseInfo.isFile() || licenseInfo.isSymbolicLink()) {
      throw webError(`examples/${entry}/license.txt is not a regular file`);
    }
    const relativePath = `examples/${entry}/license.txt`;
    const data = await readFile(licensePath);
    if (data.length === 0) throw webError(`${relativePath} is empty`);
    validateShippedBytes(context, relativePath, data);
    collected.push({ path: relativePath, data, mode: DEFAULT_MODE, sha256: sha256(data) });
  }
  return collected;
}

/**
 * Collect and validate the static web file set for one built checkout.
 *
 * @param {{root: string}} options Source checkout root.
 * @returns {Promise<{files: Array<{path: string, data: Buffer, mode: number, sha256: string}>, version: string, warnings: string[], root: string}>}
 */
export async function collectStaticWeb({ root }) {
  const resolvedRoot = await realpath(root).catch(() => path.resolve(root));
  const privatePaths = await candidatePrivatePaths([root, path.resolve(root), resolvedRoot, os.homedir()]);
  const context = { root: resolvedRoot, privatePaths };

  const distDir = path.join(resolvedRoot, "animator", "editor", "dist");
  const distInfo = await lstatOrNull(distDir);
  if (distInfo === null) {
    throw webError(
      "no editor build at animator/editor/dist; run npm run build:pages first (the packer never builds or installs)",
    );
  }
  if ((await lstatOrNull(path.join(distDir, PAGES_MARKER))) === null) {
    throw webError(
      "animator/editor/dist is not a static Pages bundle (no .nojekyll); build it with npm run build:pages",
    );
  }
  const indexPath = path.join(distDir, "index.html");
  const indexInfo = await lstatOrNull(indexPath);
  if (indexInfo === null || !indexInfo.isFile()) {
    throw webError("animator/editor/dist has no index.html; run npm run build:pages");
  }
  assertNestedEntry(await readFile(indexPath, "utf8"));

  const version = await webVersion(resolvedRoot);
  const files = await readBundleTree(context);
  for (const file of files) assertBundlePath(file.path);
  await verifyGpuPackages(context, files);

  files.push(await readFileGuarded(context, "THIRD_PARTY_NOTICES.md", "licenses of every distributed component"));
  files.push(...(await collectPackLicenses(context)));
  files.push(bufferFile("README.md", WEB_README));

  const duplicates = files.map((file) => file.path).filter((value, index, all) => all.indexOf(value) !== index);
  if (duplicates.length > 0) {
    throw webError(`static web file set contains duplicates: ${[...new Set(duplicates)].join(", ")}`);
  }
  if (files.length > MAX_ENTRIES) {
    throw webError(`static web bundle has ${files.length} files, above the ${MAX_ENTRIES} limit`);
  }
  const totalBytes = files.reduce((total, file) => total + file.data.length, 0);
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw webError(`static web bundle is ${totalBytes} bytes, above the 4 GiB limit`);
  }
  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return { files, version, warnings: [], root: resolvedRoot };
}

async function readFileGuarded(context, relativePath, why) {
  const absPath = path.join(context.root, relativePath);
  const info = await lstatOrNull(absPath);
  if (info === null) throw webError(`missing required file ${relativePath}: ${why}`);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw webError(`${relativePath} must be a regular file (${why})`);
  }
  const data = await readFile(absPath);
  validateShippedBytes(context, relativePath, data);
  return { path: relativePath, data, mode: DEFAULT_MODE, sha256: sha256(data) };
}

/** Generated inventory: version, tag and the SHA-256 of every other file. */
export function buildWebManifest(files, version) {
  return {
    format: WEB_FORMAT,
    generator: "scripts/pack-web.mjs",
    folder: WEB_FOLDER,
    version,
    tag: `v${version}`,
    serving: { base: "relative", nested: true, entry: "index.html" },
    files: files
      .filter((file) => file.path !== WEB_MANIFEST)
      .map((file) => ({ path: file.path, bytes: file.data.length, sha256: file.sha256 })),
  };
}

/**
 * Build the archive bytes for one built checkout: collect, add the manifest,
 * write the ZIP with the folder prefix and read it back to prove the result.
 */
export async function buildStaticWebArchive({ root, level = 9 }) {
  const { files, version, root: resolvedRoot } = await collectStaticWeb({ root });
  const manifestFile = bufferFile(WEB_MANIFEST, `${JSON.stringify(buildWebManifest(files, version), null, 2)}\n`);
  const all = [...files, manifestFile].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  const buffer = writeZip(
    all.map((file) => ({ name: `${WEB_FOLDER}/${file.path}`, data: file.data, mode: file.mode })),
    { level },
  );
  const verified = verifyArchive(buffer, all, WEB_FOLDER);
  if (verified.length !== all.length) {
    throw webError("archive verification listed a different number of files than were shipped");
  }
  return { buffer, files: all, manifest: buildWebManifest(files, version), version, warnings: [], root: resolvedRoot };
}
