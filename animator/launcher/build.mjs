#!/usr/bin/env node
// Sequentially build the three animator launch artifacts the launcher serves:
// the locked MCP binary, the WASM package and the editor production bundle.
//
// Every Cargo step goes through the existing guarded build entry points
// (scripts/with-build-slot.sh for the binary, crates/wasm/build.sh for the
// package), an assigned external CARGO_TARGET_DIR and a finite watchdog. The
// module never creates a worktree-local `target/` and never rebuilds an
// artifact that is already newer than its inputs. The editor bundle also
// embeds the example projects under `examples/`, so a recorded manifest of those
// sources, not their own mtimes, decides a rebuild.
//
// The Rust toolchain comes from the project-root `rust-toolchain.toml` and the
// crate registry is left to the caller's environment: no step here requires an
// offline cache, and no step here wraps Cargo in an output filter.
//
// This file is a library plus an optional CLI (`node animator/launcher/build.mjs`).

import { spawn } from "node:child_process";
import { lstat, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LAUNCHER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(LAUNCHER_DIR, "..", "..");
export const ANIMATOR_DIR = path.join(REPO_ROOT, "animator");

/** Finite watchdogs. The WASM step also carries its own 600 s Cargo alarm. */
export const TIMEOUTS_MS = {
  mcp: 600_000,
  wasm: 900_000,
  npmCi: 900_000,
  editor: 900_000,
};

const SLOT_ACQUIRE_TIMEOUT_S = 1200;

/** Source sets whose newest modification marks each artifact as stale. */
export const INPUTS = {
  mcp: [
    "Cargo.toml",
    "Cargo.lock",
    "crates/schema/Cargo.toml",
    "crates/schema/src",
    "crates/runtime/Cargo.toml",
    "crates/runtime/src",
    "crates/document/Cargo.toml",
    "crates/document/src",
    "crates/mcp/Cargo.toml",
    "crates/mcp/src",
  ],
  wasm: [
    "Cargo.toml",
    "Cargo.lock",
    "crates/schema/Cargo.toml",
    "crates/schema/src",
    "crates/runtime/Cargo.toml",
    "crates/runtime/src",
    "crates/document/Cargo.toml",
    "crates/document/src",
    "crates/wasm/Cargo.toml",
    "crates/wasm/src",
    "crates/wasm/build.sh",
  ],
  editor: [
    "editor/index.html",
    "editor/package.json",
    "editor/package-lock.json",
    "editor/tsconfig.json",
    "editor/src",
    "editor/public",
    "editor/demo",
  ],
};

/**
 * Data the editor bundle imports from outside `animator/editor`, resolved
 * against the project root: the example projects a user can open straight from
 * the studio. `examples/orbit/animator.ron` is the canonical example and an
 * edit to any example is exactly what must mark an existing bundle stale.
 *
 * The directory is optional. A checkout without `examples/` yields an empty
 * manifest section instead of a build error, and a project that is added,
 * changed or removed afterwards still marks an existing bundle stale rather than
 * leaving its embedded sources behind.
 */
export const EXTERNAL_EDITOR_INPUTS = ["examples"];

/**
 * File bound for the external-source manifest. Exceeding it is a clear error:
 * a freshness check that silently truncated the source list would serve a
 * bundle it cannot account for.
 */
export const MANIFEST_FILE_BUDGET = 20000;

/**
 * Stamp naming the external sources an existing bundle was built from. It sits
 * beside the build output so a changed, added or removed source is noticed
 * instead of a stale bundle being served.
 */
export const EDITOR_INPUTS_STAMP = ".animator-external-inputs.json";
export const EDITOR_INPUTS_STAMP_VERSION = 1;

const SCAN_SKIP_DIRS = new Set(["node_modules", "target", "dist", "pkg", ".git", "runs"]);

/**
 * Resolve every path the launcher uses. Defaults are project-relative and
 * external to any Cargo workspace target: `runs/animator/target` and
 * `runs/build-slots`, both gitignored, matching the documented shared
 * `AVENGINE_BUILD_SLOTS` default.
 */
export function resolvePaths({ root = REPO_ROOT, env = process.env } = {}) {
  const animatorDir = path.join(root, "animator");
  const targetDir = env.CARGO_TARGET_DIR || path.join(root, "runs", "animator", "target");
  return {
    root,
    animatorDir,
    targetDir,
    slotsDir: env.AVENGINE_BUILD_SLOTS || path.join(root, "runs", "build-slots"),
    wasmPkgDir: path.join(animatorDir, "crates", "wasm", "pkg"),
    wasmBuildScript: path.join(animatorDir, "crates", "wasm", "build.sh"),
    mcpBin: env.AVENGINE_ANIMATOR_MCP_BIN || path.join(targetDir, "debug", "avengine-animator-mcp"),
    editorDir: path.join(animatorDir, "editor"),
    editorDist: env.AVENGINE_ANIMATOR_DIST_DIR || path.join(animatorDir, "editor", "dist"),
    slotScript: path.join(root, "scripts", "with-build-slot.sh"),
  };
}

/**
 * Reject a Cargo target directory that would recreate a worktree-local
 * `target/`. External directories (including `runs/...`) stay allowed.
 */
export function assertExternalTargetDir(paths) {
  const forbidden = [
    path.join(paths.root, "target"),
    path.join(paths.animatorDir, "target"),
  ];
  for (const dir of forbidden) {
    if (path.resolve(paths.targetDir) === path.resolve(dir)) {
      throw new Error(
        `CARGO_TARGET_DIR must be an assigned external target, not the worktree-local ${dir}`,
      );
    }
  }
}

async function statOrNull(absPath) {
  try {
    return await stat(absPath);
  } catch {
    return null;
  }
}

async function mtimeOf(absPath) {
  const info = await statOrNull(absPath);
  return info ? info.mtimeMs : null;
}

/**
 * Newest modification time across the listed files and the files beneath the
 * listed directories. Missing entries are ignored; an all-missing set is null.
 */
async function newestMtimeIn(root, relPaths, budget = 20000) {
  let newest = null;
  let visited = 0;
  const stack = relPaths.map((rel) => path.join(root, rel));
  while (stack.length > 0) {
    const current = stack.pop();
    const info = await statOrNull(current);
    if (!info) continue;
    if (info.isDirectory()) {
      if (SCAN_SKIP_DIRS.has(path.basename(current))) continue;
      let names;
      try {
        names = await readdir(current);
      } catch {
        continue;
      }
      for (const name of names) stack.push(path.join(current, name));
      continue;
    }
    visited += 1;
    if (newest === null || info.mtimeMs > newest) newest = info.mtimeMs;
    if (visited >= budget) break;
  }
  return newest;
}

/**
 * Bounded manifest of the files beneath the given root-relative paths as
 * `[relativePath, size, mtimeMs]`, sorted by path. Missing entries contribute
 * nothing, so an absent tree is an empty manifest and never a build signal.
 *
 * Entries are tested with `lstat` and only real directories are descended into,
 * so a symbolic link is recorded as the single leaf it is instead of pulling in
 * whatever it points at: a link back to an ancestor cannot walk in a cycle, and
 * a link out of the example tree cannot silently widen the
 * watched set. Exceeding the file bound throws instead of returning a truncated
 * manifest.
 */
async function manifestIn(root, relPaths, budget = MANIFEST_FILE_BUDGET) {
  const entries = [];
  const stack = relPaths.map((rel) => path.join(root, rel));
  while (stack.length > 0) {
    const current = stack.pop();
    let info;
    try {
      info = await lstat(current);
    } catch {
      continue;
    }
    if (info.isDirectory()) {
      if (SCAN_SKIP_DIRS.has(path.basename(current))) continue;
      let names;
      try {
        names = await readdir(current);
      } catch {
        continue;
      }
      for (const name of names) stack.push(path.join(current, name));
      continue;
    }
    entries.push([
      path.relative(root, current).split(path.sep).join("/"),
      info.size,
      info.mtimeMs,
    ]);
    if (entries.length > budget) {
      throw new Error(
        `the external editor inputs under ${relPaths.join(", ")} hold more than ${budget} files; ` +
          "the launcher freshness manifest is bounded and refuses to serve a bundle it cannot account for",
      );
    }
  }
  entries.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return entries;
}

/** Read a previously recorded manifest; anything unreadable counts as absent. */
async function readStampFile(absPath) {
  try {
    const parsed = JSON.parse(await readFile(absPath, "utf8"));
    if (!parsed || parsed.version !== EDITOR_INPUTS_STAMP_VERSION) return null;
    if (!Array.isArray(parsed.inputs)) return null;
    return parsed.inputs;
  } catch {
    return null;
  }
}

async function writeStampFile(absPath, inputs) {
  await mkdir(path.dirname(absPath), { recursive: true });
  const body = JSON.stringify({ version: EDITOR_INPUTS_STAMP_VERSION, inputs });
  await writeFile(absPath, `${body}\n`, "utf8");
}

/**
 * Which of the given project-relative sources are missing on disk. The example
 * sources are optional: a checkout without `examples/` has none of them, and
 * that is a supported state, not an error. An absent source contributes no
 * manifest entry and no build signal, so this only explains the plan to a user;
 * it never changes the plan.
 */
export async function absentInputs(root, relPaths) {
  const absent = [];
  for (const rel of relPaths) {
    if ((await statOrNull(path.join(root, rel))) === null) absent.push(rel);
  }
  return absent;
}

export const defaultFsio = {
  newestMtime: newestMtimeIn,
  mtime: mtimeOf,
  manifest: manifestIn,
  absent: absentInputs,
  readStamp: readStampFile,
  writeStamp: writeStampFile,
};

function needsBuild({ inputMtime, artifactMtime }) {
  if (artifactMtime === null) return "missing";
  if (inputMtime === null) return null;
  return inputMtime > artifactMtime ? "stale" : null;
}

/**
 * Why an existing bundle no longer matches the external sources recorded when
 * it was built. An empty asset set with no recorded provenance is not a
 * signal, so a branch without such imports never rebuilds in a loop; a
 * recorded source that has since been changed or removed is.
 */
function externalReason({ manifest, stamp }) {
  if (stamp === null) return manifest.length === 0 ? null : "stale";
  return JSON.stringify(manifest) === JSON.stringify(stamp) ? null : "stale";
}

/**
 * Plan the sequential build. Returns the ordered steps that are actually
 * needed; an up-to-date set returns an empty plan.
 */
export async function planBuilds({ paths = resolvePaths(), fsio = defaultFsio } = {}) {
  assertExternalTargetDir(paths);
  const animatorDir = paths.animatorDir;
  const steps = [];

  const mcpArtifact = await fsio.mtime(paths.mcpBin);
  const mcpInput = await fsio.newestMtime(animatorDir, INPUTS.mcp);
  const mcpReason = needsBuild({ inputMtime: mcpInput, artifactMtime: mcpArtifact });
  if (mcpReason) {
    steps.push({
      id: "mcp",
      reason: mcpReason,
      timeoutMs: TIMEOUTS_MS.mcp,
      cwd: paths.root,
      command: "bash",
      args: [
        paths.slotScript,
        "--slots",
        paths.slotsDir,
        "--acquire-timeout",
        String(SLOT_ACQUIRE_TIMEOUT_S),
        "--target-dir",
        paths.targetDir,
        "--",
        "cargo",
        "build",
        "--manifest-path",
        path.join(animatorDir, "Cargo.toml"),
        "-p",
        "avengine-animator-mcp",
      ],
    });
  }

  const wasmArtifactPath = path.join(paths.wasmPkgDir, "avengine_animator_wasm_bg.wasm");
  const wasmArtifact = await fsio.mtime(wasmArtifactPath);
  const wasmInput = await fsio.newestMtime(animatorDir, INPUTS.wasm);
  const wasmReason = needsBuild({ inputMtime: wasmInput, artifactMtime: wasmArtifact });
  if (wasmReason) {
    steps.push({
      id: "wasm",
      reason: wasmReason,
      timeoutMs: TIMEOUTS_MS.wasm,
      cwd: paths.root,
      env: {
        CARGO_TARGET_DIR: paths.targetDir,
        AVENGINE_BUILD_SLOTS: paths.slotsDir,
        CARGO_INCREMENTAL: "0",
      },
      command: "bash",
      args: [paths.wasmBuildScript, paths.wasmPkgDir],
    });
  }

  const nodeModules = path.join(paths.editorDir, "node_modules");
  const nodeModulesStamp = await fsio.mtime(path.join(nodeModules, ".package-lock.json"));
  const nodeModulesReason = needsBuild({
    inputMtime: await fsio.newestMtime(paths.editorDir, ["package.json", "package-lock.json"]),
    artifactMtime: nodeModulesStamp,
  });
  if (nodeModulesReason) {
    steps.push({
      id: "npm-ci",
      reason: nodeModulesReason === "stale" ? "stale" : "missing",
      timeoutMs: TIMEOUTS_MS.npmCi,
      cwd: paths.editorDir,
      command: "npm",
      args: ["ci"],
    });
  }

  const editorArtifact = await fsio.mtime(path.join(paths.editorDist, "index.html"));
  // INPUTS.editor entries are animator-relative ("editor/src"), like the Cargo
  // sets, so they resolve against the animator directory and not against the
  // editor directory they already name.
  const editorInput = await fsio.newestMtime(paths.animatorDir, INPUTS.editor);
  const editorExternal = await fsio.manifest(paths.root, EXTERNAL_EDITOR_INPUTS);
  const editorExternalAbsent =
    typeof fsio.absent === "function" ? await fsio.absent(paths.root, EXTERNAL_EDITOR_INPUTS) : [];
  const editorStamp =
    editorArtifact === null
      ? null
      : await fsio.readStamp(path.join(paths.editorDist, EDITOR_INPUTS_STAMP));
  const editorReason =
    needsBuild({ inputMtime: editorInput, artifactMtime: editorArtifact }) ||
    externalReason({ manifest: editorExternal, stamp: editorStamp });
  if (editorReason) {
    steps.push({
      id: "editor",
      reason: editorReason,
      timeoutMs: TIMEOUTS_MS.editor,
      cwd: paths.editorDir,
      command: "npm",
      args: ["run", "build"],
      externalInputs: editorExternal,
      externalInputsAbsent: editorExternalAbsent,
    });
  }

  return steps;
}

/**
 * Default runner: spawn with inherited stdio, own process group, finite
 * watchdog. A timeout kills the whole group so the guarded build slot is
 * released by its trap instead of leaking the artifact owner.
 */
export function createRunner({ spawnImpl = spawn, log = console.log, graceMs = 10000 } = {}) {
  return function run(step) {
    return new Promise((resolve, reject) => {
      const env = { ...process.env, ...(step.env || {}) };
      const child = spawnImpl(step.command, step.args, {
        cwd: step.cwd,
        env,
        stdio: "inherit",
        detached: process.platform !== "win32",
      });
      let timedOut = false;
      let killTimer = null;
      const timer = step.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            log(`[animator] ${step.id}: watchdog ${Math.round(step.timeoutMs / 1000)} s reached, stopping`);
            killGroup(child, "SIGTERM");
            killTimer = setTimeout(() => killGroup(child, "SIGKILL"), graceMs);
          }, step.timeoutMs)
        : null;
      if (timer && typeof timer.unref === "function") timer.unref();

      child.on("error", (error) => {
        if (timer) clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        reject(new Error(`${step.id}: failed to start ${step.command}: ${error.message}`));
      });
      child.on("close", (code, signal) => {
        if (timer) clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        if (timedOut) {
          resolve(124);
          return;
        }
        resolve(typeof code === "number" ? code : signal ? 128 : 1);
      });
    });
  };
}

function killGroup(child, signal) {
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

/**
 * Run every planned step in order, failing fast. Returns the plan and the
 * completed step ids so the caller can report what it did.
 */
export async function ensureBuilds({
  paths = resolvePaths(),
  fsio = defaultFsio,
  run = createRunner(),
  log = console.log,
} = {}) {
  const steps = await planBuilds({ paths, fsio });
  const completed = [];
  if (steps.length === 0) {
    log("[animator] build artifacts are up to date");
    return { steps, completed };
  }
  for (const step of steps) {
    log(`[animator] building ${step.id} (${step.reason})`);
    if (step.id === "editor" && step.externalInputsAbsent?.length) {
      log(
        `[animator] no bundled examples at ${step.externalInputsAbsent.join(", ")}; ` +
          "building the editor bundle without them",
      );
    }
    const code = await run(step);
    if (code !== 0) {
      throw new Error(
        `${step.id} build failed with exit code ${code}; the launcher serves only built artifacts`,
      );
    }
    completed.push(step.id);
    if (step.id === "editor" && step.externalInputs) {
      await recordExternalInputs({ paths, fsio, log, inputs: step.externalInputs });
    }
  }
  return { steps, completed };
}

/**
 * Record the external sources the fresh bundle embeds. An injected fsio
 * without stamp support, or an unwritable build directory, only costs the next
 * run one rebuild; it never fails a build that already succeeded.
 */
async function recordExternalInputs({ paths, fsio, log = console.log, inputs }) {
  if (typeof fsio.writeStamp !== "function") return;
  try {
    await fsio.writeStamp(path.join(paths.editorDist, EDITOR_INPUTS_STAMP), inputs);
  } catch (error) {
    log(`[animator] could not record the editor input stamp: ${error?.message ?? error}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const paths = resolvePaths();
    const { steps, completed } = await ensureBuilds({ paths });
    if (process.argv.includes("--print-plan")) {
      process.stdout.write(`${JSON.stringify({ targetDir: paths.targetDir, mcpBin: paths.mcpBin, wasmPkgDir: paths.wasmPkgDir, editorDist: paths.editorDist, steps: steps.map((s) => s.id), completed }, null, 2)}\n`);
    }
  } catch (error) {
    process.stderr.write(`[animator] ${error.message}\n`);
    process.exitCode = 1;
  }
}
