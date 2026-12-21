// Portable product-folder layout for the Animator 2D studio.
//
// One command turns a built checkout into a single folder that runs offline
// from any working directory with Node 22.12 and nothing else: the built editor
// bundle, the launcher, the CLI client, the MCP server and the prebuilt
// WebAssembly package. No install step, no Rust toolchain, no registry access.
//
// The file set is an **explicit allowlist**, never a directory copy:
//
//   package.json                 generated, launch entry points only
//   start.mjs                    generated, portable launcher shim
//   README.md                    generated, short English instructions
//   THIRD_PARTY_NOTICES.md       copied verbatim from the checkout
//   examples/<pack>/license.txt   exact upstream terms of a licensed pack
//   PORTABLE-MANIFEST.json       generated, path/size/SHA-256 of everything
//   animator/launcher/*.mjs      the three launcher modules listed below
//   animator/mcp/*               the stdio modules and tools.json
//   animator/mcp/node_modules/   only the dependencies animator/mcp declares
//   animator/review/**           the shared live-WASM review core, builder and player assets
//   animator/editor/dist/**      the production bundle
//   animator/editor/dist/webgpu/**  the WebGPU renderer: manifest, glue, module
//   animator/editor/dist/webgl2/**  its WebGL2 fallback, built from the same crate
//   animator/crates/wasm/pkg/**  the prebuilt WebAssembly package, its ESM glue
//                                and the package.json that marks it as ESM
//
// Everything else stays out: no source tree, no Cargo workspace, no tests or
// fixtures, no docs tree, no caches, no `runs/`, no symbolic links, no Pages
// bundle, no `.git`, no credentials, and no example pack beyond the upstream
// `examples/<pack>/license.txt` the notices link to.
//
// `collectPortable()` is the only place that decides what ships. It validates
// as it collects and throws with the offending path instead of emitting an
// archive that silently grew or shrank.

import { readdir, readFile, lstat, realpath } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { createHash } from "node:crypto";
import os from "node:os";

import { writeZip, readZip, DEFAULT_MODE } from "./portable-zip.mjs";
import { assertGpuPackages } from "./gpu-packages.mjs";

/** Format version of PORTABLE-MANIFEST.json. */
export const PORTABLE_FORMAT = 1;

/** Single top-level folder a user gets after extracting the archive. */
export const PORTABLE_FOLDER = "avengine-animator-portable";

/** Minimum Node line the launcher enforces (`animator/launcher/start.mjs`). */
export const MIN_NODE = ">=22.12";

/**
 * Launcher modules the portable folder needs. `start.mjs` is the entry point,
 * `server.mjs` owns the loopback origin, and `build.mjs` supplies the paths
 * and the dependency plan (unused at runtime because the shim passes
 * `--no-build`). The launcher starts no agent transport.
 */
export const LAUNCHER_FILES = [
  "start.mjs",
  "server.mjs",
  "build.mjs",
];

/**
 * MCP modules. `server.mjs` speaks JSON-RPC on stdio, `protocol.mjs` and
 * `protocol-stdio.mjs` frame it, `tools.json` is the advertised tool list, and
 * `standalone.mjs` holds the document store, and `scope.mjs` bounds the
 * clip-note read and authorizes the layer-scoped selected edit, while `reach.mjs`
 * and `preview.mjs` hold the composed IK reach and preview helpers,
 * `native-preview.mjs` owns the standalone native sidecar call,
 * `native-preview-discovery.mjs` finds that sidecar and probes it,
 * `motion-library.mjs` is the standalone file-backed snapshot store over one
 * host-named project root, `project.mjs` owns the opt-in filesystem project
 * root and its atomic save, that `assets.mjs` binds project images through with
 * `image-alpha.mjs`, `parametric-motion.mjs` resolves rig roles and builds the
 * standalone parametric motion and pose-preset payloads, and `storyboard.mjs`
 * with `storyboard-detail.mjs` plans and details one bounded contact sheet over
 * `frame-selection.mjs`, `image-labels.mjs` and the `comparison.mjs` report.
 * `psd.mjs` decodes a layered PSD without a browser and replaces the document
 * as one revision. `atlas.mjs` reads, links, previews and authors atlas
 * records, and `atlas-segmentation.mjs` is the shared deterministic alpha
 * segmentation it proposes regions with. The evaluation-only
 * `atlas-region-eval.mjs` is listed and shipped too, even though no server
 * module imports it: it compares a blind suggestion against an authored
 * rectangle list from a receipt script, and the packer refuses every `.mjs`
 * below `animator/mcp` that the allowlist omits, so leaving it out would
 * mean either a hole in that guard or an archive that cannot be packed.
 * Every `.mjs` a shipped module imports statically must be listed below: the
 * packer reads this list and refuses a folder that is missing one.
 */
export const MCP_FILES = [
  "server.mjs",
  "protocol.mjs",
  "protocol-stdio.mjs",
  "standalone.mjs",
  "targets.mjs",
  "scope.mjs",
  "reach.mjs",
  "preview.mjs",
  "native-preview.mjs",
  "native-preview-discovery.mjs",
  "motion-library.mjs",
  "project.mjs",
  "assets.mjs",
  "psd.mjs",
  "atlas.mjs",
  "atlas-segmentation.mjs",
  "atlas-region-eval.mjs",
  "image-alpha.mjs",
  "parametric-motion.mjs",
  "storyboard.mjs",
  "storyboard-detail.mjs",
  "frame-selection.mjs",
  "image-labels.mjs",
  "comparison.mjs",
  "generate-feedback.mjs",
  "review-export.mjs",
  "review-jobs.mjs",
  "tools.json",
];

/**
 * Prebuilt WebAssembly package: the ESM glue (`avengine_animator_wasm.js`),
 * its type-declaration metadata and the module itself. The editor bundle
 * embeds its own copy, but `animator/mcp/standalone.mjs` reads these files from
 * disk, so the package ships as-is.
 */
export const WASM_FILES = [
  "avengine_animator_wasm.js",
  "avengine_animator_wasm.d.ts",
  "avengine_animator_wasm_bg.wasm",
  "avengine_animator_wasm_bg.wasm.d.ts",
  // Marks the glue as ESM and names the package entry point; without it Node
  // reparses the glue and warns on every start.
  "package.json",
];

/**
 * Shared Review Player runtime modules and browser assets, relative to
 * `animator/review/`. The standalone MCP HTML export loader reads these files
 * from the portable folder at the same repository-relative paths the editor
 * build uses, so only the live Rust WASM paths ship: no GIF codec, no sidecar
 * and no test tree. `assets.node.mjs` reads the committed JSON adapter under
 * `animator/crates/wasm/pkg/` and the WebGL2 renderer under
 * `animator/editor/dist/webgl2/`; both are shipped by their own allowlists.
 */
export const REVIEW_FILES = [
  "core/base64.mjs",
  "core/errors.mjs",
  "core/format.mjs",
  "core/limits.mjs",
  "core/safe-json.mjs",
  "core/sha256.mjs",
  "core/timeline.mjs",
  "builder/assemble-html.mjs",
  "builder/assets.mjs",
  "builder/assets.node.mjs",
  "builder/camera.mjs",
  "builder/camera.node.mjs",
  "builder/collect.mjs",
  "builder/manifest.mjs",
  "builder/wasm-inline.mjs",
  "assets/shell.html",
  "assets/deck.css",
  "assets/player/state.js",
  "assets/player/wasm-mode.js",
  "assets/player/ui.js",
  "assets/player/bootstrap.js",
];

/** The production bundle emits the WebAssembly module as one hashed asset. */
export const DIST_WASM_ASSET = /^animator\/editor\/dist\/assets\/avengine_animator_wasm_bg[^/]*\.wasm$/;

/** Build state that must not travel: a freshness stamp and source maps. */
export const DIST_EXCLUDED = [".animator-external-inputs.json"];
export const DIST_EXCLUDED_EXTENSIONS = [".map"];

/** A GitHub Pages bundle cannot be served by the launcher, so it is refused. */
export const PAGES_MARKER = ".nojekyll";

/** Directory names that never enter the archive, whatever their location. */
export const DENIED_DIRS = new Set([
  ".git",
  ".github",
  ".agents",
  ".vite",
  "target",
  "runs",
  "builds",
  "dist-tests",
  "coverage",
  "__pycache__",
  ".cache",
  "test",
  "tests",
  "fixtures",
  "__fixtures__",
  "docs",
]);

/** File names that never enter the archive. */
export const DENIED_FILES = new Set([
  ".DS_Store",
  "Thumbs.db",
  ".env",
  ".gitignore",
  ".gitattributes",
  ".nojekyll",
  "id_rsa",
  "id_ed25519",
]);

/** File extensions that never enter the archive (credentials and dev artifacts). */
export const DENIED_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".crt", ".log", ".tmp", ".node"];

/** Prefixes every emitted path must match. Anything else is a packer bug. */
export const ALLOWED_PREFIXES = [
  "package.json",
  "start.mjs",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "PORTABLE-MANIFEST.json",
  "examples/",
  "animator/launcher/",
  "animator/mcp/",
  "animator/review/",
  "animator/editor/dist/",
  "animator/crates/wasm/pkg/",
];

/** Extensions scanned for private absolute paths and secret material. */
const TEXT_EXTENSIONS = new Set([
  ".md",
  ".json",
  ".mjs",
  ".js",
  ".html",
  ".css",
  ".txt",
  ".svg",
  ".ts",
  ".webmanifest",
  ".yml",
  ".yaml",
]);

const MANIFEST_NAME = "PORTABLE-MANIFEST.json";
const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_ENTRIES = 65534;

/** Short English instructions shipped as the folder's README.md. */
export const PORTABLE_README = `# Avengine Animator 2D studio

Offline, prebuilt portable folder. It needs **Node.js ${MIN_NODE}** and nothing
else: no \`npm install\`, no Rust toolchain, no network access. The launcher, the
built editor, the WebAssembly package, the CLI client and the MCP server are all
inside this folder.

## Start the editor

\`\`\`sh
node start.mjs
\`\`\`

The launcher prints a loopback URL and opens your browser. Useful options:

\`\`\`sh
node start.mjs --no-open                 # print the URL only
node start.mjs --no-open --port 4310     # fixed port
npm run animator -- --no-open            # same entry point through npm
\`\`\`

\`start.mjs\` runs from any working directory and always passes \`--no-build\`,
because this folder already carries the built editor bundle. The equivalent
direct command is:

\`\`\`sh
node animator/launcher/start.mjs --no-build --no-open --port 4310
\`\`\`

Press Ctrl+C in the terminal to stop the launcher. The server listens on
127.0.0.1 only.

## MCP server

The studio can be driven over MCP without a browser:

\`\`\`sh
node animator/mcp/server.mjs
\`\`\`

It speaks JSON-RPC 2.0 on stdin/stdout; diagnostics go to stderr. There is no
browser bridge and no live editor session: document, project, asset, library,
storyboard, comparison, native preview and \`animator_export_html\` interactive
live-WASM Review Player export all run against the private store or files below
a configured project root.

## Layout

| Path | Contents |
| --- | --- |
| \`start.mjs\` | portable entry point |
| \`animator/launcher/\` | loopback server |
| \`animator/mcp/\` | MCP server, protocol and tool list |
| \`animator/review/\` | shared live-WASM Review Player core, builder and browser assets |
| \`animator/editor/dist/\` | built editor bundle, with \`webgpu/\` and \`webgl2/\` beside it |
| \`animator/crates/wasm/pkg/\` | prebuilt WebAssembly package and its glue |
| \`PORTABLE-MANIFEST.json\` | path, size and SHA-256 of every shipped file |

Write access is only needed for projects you save. Replace this folder as a
whole when updating it; do not mix files from two builds.

Third-party components and their licenses: \`THIRD_PARTY_NOTICES.md\`.
`;

/** Portable launcher shim shipped as the folder's start.mjs. */
export const PORTABLE_START = `#!/usr/bin/env node
// Portable entry point: serve the bundled editor build with no install, build,
// Cargo or registry step, from any working directory.
//
//   node start.mjs --no-open --port 4310
//
// Every option of animator/launcher/start.mjs is accepted here; --no-build is
// always added, because this folder ships alreadedy-built editor output and
// installed dependencies.

import path from "node:path";
import { pathToFileURL } from "node:url";

const launcherPath = path.join(import.meta.dirname, "animator", "launcher", "start.mjs");
const argv = process.argv.slice(2);
if (!argv.includes("--no-build")) argv.push("--no-build");

const { main } = await import(pathToFileURL(launcherPath).href);
process.exitCode = await main(argv);
`;

export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function portableError(message) {
  const error = new Error(message);
  error.code = "portable_layout";
  return error;
}

function isTextual(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".d.ts")) return true;
  return TEXT_EXTENSIONS.has(path.extname(lower));
}

function assertEmittedPath(relativePath) {
  if (!ALLOWED_PREFIXES.some((prefix) => relativePath === prefix || relativePath.startsWith(prefix))) {
    throw portableError(`refusing to ship ${relativePath}: it matches no portable allowlist prefix`);
  }
}

async function lstatOrNull(absPath) {
  try {
    return await lstat(absPath);
  } catch {
    return null;
  }
}

async function requireRegularFile(root, relativePath, why) {
  const absPath = path.join(root, relativePath);
  const info = await lstatOrNull(absPath);
  if (info === null) {
    throw portableError(`missing required portable file ${relativePath}: ${why}`);
  }
  if (!info.isFile()) {
    throw portableError(`${relativePath} must be a regular file (${why}); a symbolic link or directory is not portable`);
  }
  return absPath;
}

/**
 * Read one file into the archive set after the shared validation.
 *
 * @param {{root: string, warnings: string[]}} context Collection context.
 * @param {string} relativePath Forward-slash path inside the portable folder.
 * @param {string} why Why the file is shipped; used in error messages.
 * @returns {Promise<{path: string, data: Buffer, mode: number, sha256: string}>}
 */
async function readShippedFile(context, relativePath, why) {
  assertEmittedPath(relativePath);
  const absPath = await requireRegularFile(context.root, relativePath, why);
  const data = await readFile(absPath);
  validateShippedBytes(context, relativePath, data);
  return { path: relativePath, data, mode: DEFAULT_MODE, sha256: sha256(data) };
}

/**
 * Every licensed example pack, discovered from the checkout instead of a fixed
 * list. The upstream `license.txt` travels byte for byte, exactly as the web
 * packer ships it; the pack art, project and every other example file stay out.
 *
 * @param {{root: string, warnings: string[]}} context Collection context.
 * @returns {Promise<Array<{path: string, data: Buffer, mode: number, sha256: string}>>}
 */
export async function collectExampleLicenses(context) {
  const examplesDir = path.join(context.root, "examples");
  const info = await lstatOrNull(examplesDir);
  if (info === null) return [];
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw portableError("examples must be a real directory");
  }
  const collected = [];
  for (const entry of (await readdir(examplesDir)).sort()) {
    const packDir = path.join(examplesDir, entry);
    const packInfo = await lstatOrNull(packDir);
    if (packInfo === null || !packInfo.isDirectory() || packInfo.isSymbolicLink()) continue;
    if ((await lstatOrNull(path.join(packDir, "license.txt"))) === null) continue;
    const file = await readShippedFile(
      context,
      `examples/${entry}/license.txt`,
      "the exact upstream terms of a licensed example pack",
    );
    if (file.data.length === 0) {
      throw portableError(`${file.path} is empty`);
    }
    collected.push(file);
  }
  return collected;
}

/** Reject denied names, private absolute paths and private key material. */
export function validateShippedBytes(context, relativePath, data) {
  const base = path.basename(relativePath);
  if (DENIED_FILES.has(base)) {
    throw portableError(`refusing to ship ${relativePath}: denied file name`);
  }
  const extension = path.extname(base).toLowerCase();
  if (DENIED_EXTENSIONS.includes(extension)) {
    throw portableError(`refusing to ship ${relativePath}: denied extension ${extension}`);
  }
  if (!isTextual(relativePath) || data.length > 8 * 1024 * 1024) return;
  const text = data.toString("utf8");
  for (const privatePath of context.privatePaths) {
    if (privatePath.length > 3 && text.includes(privatePath)) {
      throw portableError(`refusing to ship ${relativePath}: it contains the private path ${privatePath}`);
    }
  }
  if (text.includes("-----BEGIN ") && text.includes("PRIVATE KEY-----")) {
    throw portableError(`refusing to ship ${relativePath}: it contains private key material`);
  }
}

/**
 * Walk a shipped directory tree, rejecting symbolic links, denied directories
 * and denied files. Every emitted path is allowlisted by the caller's prefix.
 */
async function readTree(context, relativeDir, why) {
  const collected = [];
  const stack = [relativeDir];
  while (stack.length > 0) {
    const current = stack.pop();
    assertEmittedPath(current.endsWith("/") ? current : `${current}/`);
    const absDir = path.join(context.root, current);
    const info = await lstatOrNull(absDir);
    if (info === null) throw portableError(`missing required portable directory ${current}: ${why}`);
    if (info.isSymbolicLink()) {
      throw portableError(`${current} is a symbolic link; portable folders ship real files only`);
    }
    if (!info.isDirectory()) throw portableError(`${current} must be a directory (${why})`);
    const names = (await readdir(absDir)).sort();
    for (const name of names) {
      const childRel = `${current}/${name}`;
      const childAbs = path.join(absDir, name);
      const childInfo = await lstatOrNull(childAbs);
      if (childInfo === null) continue;
      if (childInfo.isSymbolicLink()) {
        throw portableError(`${childRel} is a symbolic link; portable folders ship real files only`);
      }
      if (childInfo.isDirectory()) {
        if (DENIED_DIRS.has(name)) {
          throw portableError(`refusing to ship ${childRel}: denied directory ${name}`);
        }
        stack.push(childRel);
        continue;
      }
      if (!childInfo.isFile()) {
        throw portableError(`${childRel} is not a regular file; portable folders ship files only`);
      }
      if (DENIED_FILES.has(name)) {
        throw portableError(`refusing to ship ${childRel}: denied file name`);
      }
      const extension = path.extname(name).toLowerCase();
      if (DENIED_EXTENSIONS.includes(extension)) {
        throw portableError(`refusing to ship ${childRel}: denied extension ${extension}`);
      }
      if (DIST_EXCLUDED_EXTENSIONS.includes(extension)) {
        throw portableError(`refusing to ship ${childRel}: build maps are development artifacts`);
      }
      const data = await readFile(childAbs);
      validateShippedBytes(context, childRel, data);
      collected.push({ path: childRel, data, mode: DEFAULT_MODE, sha256: sha256(data) });
    }
  }
  return collected;
}

/**
 * Modules present at the top level of a shipped directory but absent from the
 * allowlist mean the allowlist drifted from the code. Tests are ignored, so the
 * check reports exactly the module a packer update must account for.
 */
/**
 * Result of a syntax check per content hash, so repacking the same modules in one
 * process spawns no extra Node.
 */
const moduleSyntaxCache = new Map();

/**
 * A portable folder that ships a module Node cannot parse starts and fails in
 * the user's hands instead of here. Every shipped `.mjs` and the WebAssembly
 * glue are therefore parsed with the same Node that will run them, using
 * `process.execPath --check` (no shell, explicit arguments) and caching the
 * answer by content hash.
 */
function assertModuleParses(absPath, shipped, sha256) {
  const cached = moduleSyntaxCache.get(sha256);
  if (cached !== undefined) {
    if (cached !== null) throw portableError(`${shipped} does not parse: ${cached}`);
    return;
  }
  const result = spawnSync(process.execPath, ["--check", absPath], { encoding: "utf8" });
  if (result.error) {
    throw portableError(`could not syntax-check ${shipped}: ${result.error.message}`);
  }
  const failure = result.status === 0 ? null : (result.stderr || "node --check failed").trim();
  moduleSyntaxCache.set(sha256, failure);
  if (failure !== null) {
    throw portableError(`refusing to ship ${shipped}: it does not parse. ${failure.split("\n").slice(0, 4).join(" ")}`);
  }
}

async function assertNoUnlistedModules(root, relativeDir, allowlist) {
  const absDir = path.join(root, relativeDir);
  const info = await lstatOrNull(absDir);
  if (info === null || !info.isDirectory()) return;
  const listed = new Set(allowlist);
  for (const name of await readdir(absDir)) {
    if (!name.endsWith(".mjs") || name.endsWith(".test.mjs")) continue;
    const relativePath = `${relativeDir}/${name}`;
    if (!listed.has(relativePath)) {
      throw portableError(
        `unlisted module ${relativePath}: add it to the portable allowlist in scripts/portable-layout.mjs or confirm it is not needed at runtime`,
      );
    }
  }
}

async function assertNoUnlistedReviewAssets(root, allowlist) {
  const listed = new Set(allowlist);
  const stack = ["animator/review/assets"];
  while (stack.length > 0) {
    const current = stack.pop();
    const absDir = path.join(root, current);
    const info = await lstatOrNull(absDir);
    if (info === null || !info.isDirectory()) return;
    for (const name of await readdir(absDir)) {
      const relativePath = `${current}/${name}`;
      const childInfo = await lstatOrNull(path.join(absDir, name));
      if (childInfo === null) continue;
      if (childInfo.isDirectory()) {
        stack.push(relativePath);
        continue;
      }
      if (!listed.has(relativePath)) {
        throw portableError(
          `unlisted review asset ${relativePath}: add it to REVIEW_FILES in scripts/portable-layout.mjs or confirm it is not needed at runtime`,
        );
      }
    }
  }
}

/**
 * Collect the runtime dependencies of `animator/mcp/package.json`.
 *
 * The MCP server is expected to use Node builtins only; when the package
 * declares a dependency, the installed subtree must be shipped or the server
 * would fail at runtime. Native add-ons are refused, because a portable folder
 * ships no per-platform binaries.
 * ships no per-platform binaries.
 */
/**
 * The editor bundle carries its own copy of the WebAssembly module, emitted by
 * the build as a hashed asset. The portable folder ships the module twice: once
 * as the `pkg` the standalone MCP server reads, and once inside the bundle the
 * browser loads. A bundle built before the current `pkg` was in place would
 * serve one binary and hand the agent another, so the two must be identical.
 *
 * A Pages bundle is refused earlier; this check covers the remaining way the
 * two halves of a portable folder can disagree.
 */
function assertDistWasmMatchesBundle({ files, wasmBinary }) {
  const assets = files.filter((file) => DIST_WASM_ASSET.test(file.path));
  if (assets.length === 0) {
    throw portableError(
      "the editor build at animator/editor/dist carries no WebAssembly asset; it was not built against animator/crates/wasm/pkg. Rebuild it with npm --prefix animator/editor run build",
    );
  }
  if (assets.length > 1) {
    throw portableError(
      `animator/editor/dist carries ${assets.length} WebAssembly assets (${assets.map((file) => file.path).join(", ")}); a production build emits exactly one, so remove the stale bundle and rebuild with npm --prefix animator/editor run build`,
    );
  }
  const asset = assets[0];
  if (asset.sha256 !== wasmBinary.sha256) {
    throw portableError(
      `the editor build is stale: ${asset.path} has sha256 ${asset.sha256} but animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm has ${wasmBinary.sha256}. Rebuild the bundle with npm --prefix animator/editor run build so the browser and the MCP server load the same module`,
    );
  }
}

async function collectMcpDependencies(context) {
  const manifestPath = path.join(context.root, "animator", "mcp", "package.json");
  const info = await lstatOrNull(manifestPath);
  if (info === null) {
    context.warnings.push("no animator/mcp/package.json: the MCP server ships with Node builtins only");
    return [];
  }
  const manifestData = await readFile(manifestPath);
  validateShippedBytes(context, "animator/mcp/package.json", manifestData);
  const collected = [
    { path: "animator/mcp/package.json", data: manifestData, mode: DEFAULT_MODE, sha256: sha256(manifestData) },
  ];
  let manifest;
  try {
    manifest = JSON.parse(manifestData.toString("utf8"));
  } catch (error) {
    throw portableError(`animator/mcp/package.json is not valid JSON: ${error.message}`);
  }
  const dependencies = Object.keys(manifest.dependencies ?? {});
  if (dependencies.length === 0) {
    context.warnings.push("animator/mcp declares no dependencies: only Node builtins are shipped");
    return collected;
  }
  const nodeModules = path.join(context.root, "animator", "mcp", "node_modules");
  if ((await lstatOrNull(nodeModules)) === null) {
    throw portableError(
      `animator/mcp declares dependencies (${dependencies.join(", ")}) but animator/mcp/node_modules is missing; run npm ci --prefix animator/mcp before packing`,
    );
  }
  const visited = new Set();
  const queue = dependencies.map((name) => ({ name, base: nodeModules }));
  while (queue.length > 0) {
    const { name, base } = queue.shift();
    if (visited.has(name)) continue;
    visited.add(name);
    const packageDir = path.join(base, name);
    if ((await lstatOrNull(packageDir)) === null) {
      throw portableError(`declared dependency ${name} is not installed at ${packageDir}`);
    }
    // Native add-ons are refused by the shared walker (.node is a denied
    // extension), so a dependency subtree is either JavaScript or an error.
    const files = await readTree(context, `animator/mcp/node_modules/${name}`, `dependency ${name} of animator/mcp`);
    collected.push(...files);
    const nested = path.join(packageDir, "package.json");
    if ((await lstatOrNull(nested)) !== null) {
      try {
        const nestedManifest = JSON.parse(await readFile(nested, "utf8"));
        for (const dependency of Object.keys(nestedManifest.dependencies ?? {})) {
          queue.push({ name: dependency, base: nodeModules });
        }
      } catch {
        // A malformed dependency manifest cannot add dependencies; the shipped
        // package still works with what npm hoisted.
      }
    }
  }
  context.warnings.push(`animator/mcp dependencies shipped: ${[...visited].sort().join(", ")}`);
  return collected;
}

/** Generated launch manifest: no dev scripts, no dependency resolution. */
export function portablePackageJson(rootManifest = {}) {
  const version = typeof rootManifest.version === "string" ? rootManifest.version : "0.0.0";
  return `${JSON.stringify(
    {
      name: "avengine-animator-portable",
      version,
      private: true,
      type: "module",
      description: "Offline portable build of the Avengine Animator 2D studio with its MCP server.",
      engines: { node: MIN_NODE },
      scripts: {
        animator: "node start.mjs",
        mcp: "node animator/mcp/server.mjs",
      },
    },
    null,
    2,
  )}\n`;
}

export function bufferFile(relativePath, text) {
  const data = Buffer.from(text, "utf8");
  return { path: relativePath, data, mode: DEFAULT_MODE, sha256: sha256(data) };
}

/**
 * Every spelling of a private directory the packer must refuse to ship.
 *
 * Each candidate is kept both as given and as the filesystem resolves it, so a
 * build artifact that recorded a symlinked path is caught on the platform that
 * resolves it differently. Non-absolute and trivially short values are dropped.
 *
 * @param {Array<string | undefined | null>} candidates Directories to protect.
 * @returns {Promise<string[]>} Deduplicated absolute paths.
 */
export async function candidatePrivatePaths(candidates) {
  const paths = new Set();
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || candidate.length <= 3 || !path.isAbsolute(candidate)) continue;
    paths.add(candidate);
    const resolved = await realpath(candidate).catch(() => null);
    if (resolved !== null) paths.add(resolved);
  }
  return [...paths];
}

/**
 * Collect and validate the portable file set for one checkout.
 *
 * @param {{root: string, now?: () => Date}} options Source checkout root.
 * @returns {Promise<{files: Array<{path: string, data: Buffer, mode: number, sha256: string}>, warnings: string[]}>}
 */
export async function collectPortable({ root }) {
  const resolvedRoot = await realpath(root).catch(() => path.resolve(root));
  // A leak can spell the checkout or the home directory either as the caller
  // wrote it or as the filesystem resolves it: on macOS a temporary directory
  // is reached through /var but stored under /private/var, so a build that
  // recorded its own working directory would not match the resolved form.
  const privatePaths = await candidatePrivatePaths([root, path.resolve(root), resolvedRoot, os.homedir()]);
  const context = {
    root: resolvedRoot,
    warnings: [],
    privatePaths,
  };

  const files = [];
  let rootManifest = {};
  const rootManifestPath = path.join(resolvedRoot, "package.json");
  if ((await lstatOrNull(rootManifestPath)) !== null) {
    try {
      rootManifest = JSON.parse(await readFile(rootManifestPath, "utf8"));
    } catch {
      rootManifest = {};
    }
  }

  for (const name of LAUNCHER_FILES) {
    files.push(await readShippedFile(context, `animator/launcher/${name}`, "the launcher serves the built editor"));
  }
  for (const name of MCP_FILES) {
    files.push(await readShippedFile(context, `animator/mcp/${name}`, "the MCP server owns the document store and the stdio protocol"));
  }
  for (const name of REVIEW_FILES) {
    files.push(await readShippedFile(context, `animator/review/${name}`, "the shared live-WASM Review Player runtime and HTML export assets"));
  }
  for (const name of WASM_FILES) {
    files.push(await readShippedFile(context, `animator/crates/wasm/pkg/${name}`, "the prebuilt WebAssembly package the standalone MCP server reads"));
  }

  const wasmBinary = files.find((file) => file.path.endsWith("avengine_animator_wasm_bg.wasm"));
  if (!wasmBinary.data.subarray(0, 4).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d]))) {
    throw portableError(
      `animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm is not a WebAssembly module; restore the tracked package with git checkout -- animator/crates/wasm/pkg`,
    );
  }
  // Parse every shipped module with the Node that will run it. A syntax error
  // here would otherwise reach the user as a launcher that exits instantly.
  for (const file of files) {
    if (
      file.path.endsWith(".mjs") ||
      file.path === "animator/crates/wasm/pkg/avengine_animator_wasm.js" ||
      file.path.startsWith("animator/review/assets/player/")
    ) {
      assertModuleParses(path.join(resolvedRoot, file.path), file.path, file.sha256);
    }
  }

  const distDir = path.join(resolvedRoot, "animator", "editor", "dist");
  const distInfo = await lstatOrNull(distDir);
  if (distInfo === null) {
    throw portableError(
      "no editor production build at animator/editor/dist; run npm --prefix animator/editor run build first (the packer never builds or installs)",
    );
  }
  if ((await lstatOrNull(path.join(distDir, PAGES_MARKER))) !== null) {
    throw portableError(
      "animator/editor/dist is a GitHub Pages bundle (it carries .nojekyll) and the launcher refuses to serve it; rebuild it with npm --prefix animator/editor run build",
    );
  }
  if ((await lstatOrNull(path.join(distDir, "index.html"))) === null) {
    throw portableError("animator/editor/dist has no index.html; rebuild it with npm --prefix animator/editor run build");
  }
  files.push(...(await readTree(context, "animator/editor/dist", "the editor production build")));
  for (const relativePath of DIST_EXCLUDED.map((name) => `animator/editor/dist/${name}`)) {
    const index = files.findIndex((file) => file.path === relativePath);
    if (index >= 0) files.splice(index, 1);
  }
  assertDistWasmMatchesBundle({ files, wasmBinary });
  // The portable folder serves the same editor bundle a browser opens, so it
  // needs both lazy renderer packages and the bytes this checkout built. The
  // static web packer runs the same check on its own bundle.
  await assertGpuPackages({
    root: resolvedRoot,
    files,
    basePath: "animator/editor/dist/",
    label: "the portable editor build",
    rebuild: "npm --prefix animator/editor run build",
    error: portableError,
  });

  files.push(...(await collectMcpDependencies(context)));

  await assertNoUnlistedModules(resolvedRoot, "animator/launcher", LAUNCHER_FILES.map((name) => `animator/launcher/${name}`));
  await assertNoUnlistedModules(resolvedRoot, "animator/mcp", MCP_FILES.map((name) => `animator/mcp/${name}`));
  const runtimeReviewFiles = REVIEW_FILES.map((name) => `animator/review/${name}`);
  await assertNoUnlistedModules(resolvedRoot, "animator/review/core", runtimeReviewFiles);
  await assertNoUnlistedModules(resolvedRoot, "animator/review/builder", runtimeReviewFiles);
  await assertNoUnlistedReviewAssets(resolvedRoot, runtimeReviewFiles);

  files.push(await readShippedFile(context, "THIRD_PARTY_NOTICES.md", "licenses of the components in this build"));
  files.push(...(await collectExampleLicenses(context)));
  files.push(bufferFile("package.json", portablePackageJson(rootManifest)));
  files.push(bufferFile("start.mjs", PORTABLE_START));
  files.push(bufferFile("README.md", PORTABLE_README));

  for (const file of files) assertEmittedPath(file.path);
  const duplicates = files.map((file) => file.path).filter((value, index, all) => all.indexOf(value) !== index);
  if (duplicates.length > 0) {
    throw portableError(`portable file set contains duplicates: ${[...new Set(duplicates)].join(", ")}`);
  }
  if (files.length > MAX_ENTRIES) {
    throw portableError(`portable folder has ${files.length} files, above the ${MAX_ENTRIES} limit`);
  }
  const totalBytes = files.reduce((total, file) => total + file.data.length, 0);
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw portableError(`portable folder is ${totalBytes} bytes, above the 4 GiB limit`);
  }

  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return { files, warnings: context.warnings, root: resolvedRoot };
}

/**
 * The manifest is the archive's own inventory. It lists every other file with
 * its size and SHA-256 so an installed folder can be verified without a
 * checkout, and it deliberately omits itself.
 */
export function buildManifest(files) {
  return {
    format: PORTABLE_FORMAT,
    generator: "scripts/pack-editor.mjs",
    folder: PORTABLE_FOLDER,
    engines: { node: MIN_NODE },
    files: files
      .filter((file) => file.path !== MANIFEST_NAME)
      .map((file) => ({ path: file.path, bytes: file.data.length, sha256: file.sha256 })),
  };
}

/**
 * Build the archive bytes for one checkout: collect, add the manifest, write the
 * ZIP with the folder prefix and read it back to prove the result.
 *
 * @param {{root: string, level?: number}} options Pack options.
 * @returns {Promise<{buffer: Buffer, files: Array<object>, manifest: object, warnings: string[]}>}
 */
export async function buildPortableArchive({ root, level = 9 }) {
  const { files, warnings, root: resolvedRoot } = await collectPortable({ root });
  const manifestFile = bufferFile(MANIFEST_NAME, `${JSON.stringify(buildManifest(files), null, 2)}\n`);
  const all = [...files, manifestFile].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  const buffer = writeZip(
    all.map((file) => ({ name: `${PORTABLE_FOLDER}/${file.path}`, data: file.data, mode: file.mode })),
    { level },
  );
  const verified = verifyArchive(buffer, all);
  if (verified.length !== all.length) {
    throw portableError("archive verification listed a different number of files than were shipped");
  }
  return { buffer, files: all, manifest: buildManifest(files), warnings, root: resolvedRoot };
}

/**
 * Read an archive back and compare every entry with the expected file set:
 * path, length, SHA-256 and Unix mode. Throws on the first difference instead
 * of reporting a partially correct archive.
 */
export function verifyArchive(buffer, expectedFiles, folder = PORTABLE_FOLDER) {
  const entries = readZip(buffer);
  const expected = new Map(
    expectedFiles.map((file) => [`${folder}/${file.path}`, file]),
  );
  for (const entry of entries) {
    const file = expected.get(entry.name);
    if (file === undefined) throw portableError(`archive contains unexpected entry ${entry.name}`);
    if (entry.data.length !== file.data.length) {
      throw portableError(`archive entry ${entry.name} is ${entry.data.length} bytes, expected ${file.data.length}`);
    }
    if (sha256(entry.data) !== file.sha256) {
      throw portableError(`archive entry ${entry.name} does not match its source bytes`);
    }
    if (entry.mode !== file.mode) {
      throw portableError(`archive entry ${entry.name} has mode ${entry.mode.toString(8)}, expected ${file.mode.toString(8)}`);
    }
  }
  const names = new Set(entries.map((entry) => entry.name));
  const missing = [...expected.keys()].filter((name) => !names.has(name));
  if (missing.length > 0) {
    throw portableError(`archive is missing ${missing.join(", ")}`);
  }
  return entries;
}
