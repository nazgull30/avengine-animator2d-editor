#!/usr/bin/env node
// One-command animator startup.
//
//   npm run animator
//   node animator/launcher/start.mjs --no-open --port 4310
//
// Builds the missing or stale artifacts (guarded, sequential, external target),
// starts the shared launcher server from `./server.mjs`, prints the loopback
// URL and opens the default browser unless `--no-open` is given. Ctrl+C, a
// start failure or a fatal error closes the server and the MCP bridge process.
//
// The launcher serves built editor output only. Static or manual hosting stays
// supported: point any static server at `animator/editor/dist` and open it
// without the launcher meta tag.

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  ANIMATOR_DIR,
  REPO_ROOT,
  defaultFsio,
  ensureBuilds,
  resolvePaths,
} from "./build.mjs";

const LAUNCHER_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_MODULE = path.join(LAUNCHER_DIR, "server.mjs");
const MIN_NODE = { major: 22, minor: 12 };

export const USAGE = `Usage: npm run animator [-- options] [-- <browser args>]

Build the animator artifacts that are missing or stale, serve the built editor
on loopback and open it in the default browser.

Options:
  --port <n>        loopback port; 0 (default) picks an ephemeral port
  --dist <dir>      editor build directory (default animator/editor/dist)
  --mcp-bin <path>  locked MCP binary (default $CARGO_TARGET_DIR/debug/avengine-animator-mcp)
  --no-open         print the URL only, do not open a browser
  --no-build        skip the guarded build step (serve existing artifacts)
  -h, --help        show this help

Environment:
  CARGO_TARGET_DIR            assigned external Cargo target (default runs/animator/target)
  AVENGINE_BUILD_SLOTS        shared build-slot directory (default runs/build-slots)
  AVENGINE_ANIMATOR_DIST_DIR  editor build directory override
  AVENGINE_ANIMATOR_MCP_BIN   MCP binary override
  AVENGINE_ANIMATOR_BROWSER   browser launcher command override
  AVENGINE_ANIMATOR_NO_OPEN=1 equivalent of --no-open
  RUSTUP_TOOLCHAIN            override the Rust toolchain pinned by rust-toolchain.toml

The launcher refuses to read a worktree-local target/, never enables CORS and
never puts the bridge secret in a URL, storage or a log. One browser tab owns
auto-connect through navigator.locks; closing the launcher, pressing Disconnect
or losing that tab ends the session.
`;

/** Parse launcher arguments; throws on an unknown flag or an invalid port. */
export function parseArgs(argv = [], env = process.env) {
  const options = {
    port: 0,
    distDir: env.AVENGINE_ANIMATOR_DIST_DIR || null,
    mcpBin: env.AVENGINE_ANIMATOR_MCP_BIN || null,
    noOpen: env.AVENGINE_ANIMATOR_NO_OPEN === "1",
    noBuild: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[index];
    };
    switch (arg) {
      case "--port": {
        const raw = next();
        const port = Number(raw);
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          throw new Error(`--port must be an integer in 0..65535, got ${raw}`);
        }
        options.port = port;
        break;
      }
      case "--dist":
        options.distDir = path.resolve(next());
        break;
      case "--mcp-bin":
        options.mcpBin = path.resolve(next());
        break;
      case "--no-open":
        options.noOpen = true;
        break;
      case "--no-build":
        options.noBuild = true;
        break;
      case "-h":
      case "--help":
        options.help = true;
        break;
      default:
        if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
        throw new Error(`unexpected argument ${arg}`);
    }
  }
  return options;
}

export function assertNodeVersion(version = process.versions.node) {
  const [major, minor] = version.split(".").map((part) => Number.parseInt(part, 10));
  if (major > MIN_NODE.major) return;
  if (major === MIN_NODE.major && minor >= MIN_NODE.minor) return;
  throw new Error(`the launcher needs Node >= ${MIN_NODE.major}.${MIN_NODE.minor}, found ${version}`);
}

/**
 * Resolve the browser launcher for this platform. An explicit
 * AVENGINE_ANIMATOR_BROWSER command wins; no shell is involved.
 */
export function browserCommand({ url, platform = process.platform, env = process.env }) {
  const configured = env.AVENGINE_ANIMATOR_BROWSER;
  if (configured) return { command: configured, args: [url] };
  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "win32") return { command: "cmd", args: ["/c", "start", "", url] };
  return { command: "xdg-open", args: [url] };
}

export function openBrowser({
  url,
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  log = console.log,
  warn = console.error,
}) {
  const { command, args } = browserCommand({ url, platform, env });
  try {
    const child = spawnImpl(command, args, { detached: true, stdio: "ignore" });
    if (typeof child.unref === "function") child.unref();
    child.on("error", (error) => {
      warn(`[animator] could not open a browser through ${command}: ${error.message}`);
      warn(`[animator] open ${url} manually`);
    });
    return true;
  } catch (error) {
    warn(`[animator] could not open a browser through ${command}: ${error.message}`);
    warn(`[animator] open ${url} manually`);
    return false;
  }
}

/** Load the shared server module, turning a missing file into a clear error. */
export async function loadStartAnimator({
  serverModule = SERVER_MODULE,
  importer = (url) => import(url),
} = {}) {
  let module;
  try {
    module = await importer(pathToFileURL(serverModule).href);
  } catch (error) {
    if (error && error.code === "ERR_MODULE_NOT_FOUND") {
      throw new Error(
        `the shared launcher server module is missing at ${serverModule}; it owns startAnimator({distDir,mcpBin,port})`,
      );
    }
    throw error;
  }
  if (typeof module.startAnimator !== "function") {
    throw new Error(`${serverModule} does not export async startAnimator({distDir,mcpBin,port})`);
  }
  return module.startAnimator;
}

function defaultWaitForShutdown() {
  return new Promise((resolve) => {
    const signals = ["SIGINT", "SIGTERM"];
    const done = (reason) => {
      for (const signal of signals) process.off(signal, handlers[signal]);
      if (process.stdin.isTTY) process.stdin.pause();
      resolve(reason);
    };
    const handlers = Object.fromEntries(signals.map((signal) => [signal, () => done(signal)]));
    for (const signal of signals) process.on(signal, handlers[signal]);
  });
}

/**
 * Run the launcher. Dependencies are injectable so the unit tests stay
 * lightweight: no build, no browser and no socket is opened by the tests.
 */
export async function main(argv = process.argv.slice(2), deps = {}) {
  const {
    env = process.env,
    root = REPO_ROOT,
    stdout = process.stdout,
    stderr = process.stderr,
    paths: pathsOverride,
    ensureBuildsFn = ensureBuilds,
    fsio = defaultFsio,
    loadStartAnimatorFn = loadStartAnimator,
    startAnimatorFn = null,
    openBrowserFn = openBrowser,
    waitForShutdown = defaultWaitForShutdown,
    assertNodeVersionFn = assertNodeVersion,
  } = deps;

  let options;
  try {
    options = parseArgs(argv, env);
  } catch (error) {
    stderr.write(`[animator] ${error.message}\n`);
    return 1;
  }
  if (options.help) {
    stdout.write(USAGE);
    return 0;
  }

  try {
    assertNodeVersionFn();
  } catch (error) {
    stderr.write(`[animator] ${error.message}\n`);
    return 1;
  }

  const paths = pathsOverride || resolvePaths({ root, env });
  const distDir = options.distDir || paths.editorDist;
  const mcpBin = options.mcpBin || paths.mcpBin;

  let handle = null;
  const shutdown = async () => {
    if (!handle) return;
    const closing = handle;
    handle = null;
    try {
      await closing.close();
    } catch (error) {
      stderr.write(`[animator] shutdown error: ${error?.message ?? error}\n`);
    }
  };

  try {
    if (!options.noBuild) {
      await ensureBuildsFn({
        paths,
        fsio,
        log: (line) => stdout.write(`${line}\n`),
      });
    }

    const indexPath = path.join(distDir, "index.html");
    if ((await fsio.mtime(indexPath)) === null) {
      throw new Error(
        `no editor build at ${indexPath}; run without --no-build so the launcher builds the editor`,
      );
    }
    if ((await fsio.mtime(mcpBin)) === null) {
      throw new Error(
        `no MCP binary at ${mcpBin}; set CARGO_TARGET_DIR or run without --no-build so the launcher builds it`,
      );
    }

    const startAnimator = startAnimatorFn || (await loadStartAnimatorFn());
    handle = await startAnimator({ distDir, mcpBin, port: options.port });
    const url = handle?.url;
    if (typeof url !== "string" || !url.startsWith("http://127.0.0.1:")) {
      throw new Error(`startAnimator returned no loopback url (${String(url)})`);
    }

    stdout.write(`[animator] editor   ${url}\n`);
    stdout.write(`[animator] agent    npm run animator:call -- animator_inspect '{}'\n`);
    stdout.write("[animator] stop     Ctrl+C\n");

    if (!options.noOpen) {
      openBrowserFn({ url, env, log: (line) => stdout.write(`${line}\n`), warn: (line) => stderr.write(`${line}\n`) });
    }

    const reason = await waitForShutdown();
    await shutdown();
    stdout.write(`[animator] stopped (${reason})\n`);
    return 0;
  } catch (error) {
    await shutdown();
    stderr.write(`[animator] ${error?.message ?? error}\n`);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().then((code) => {
    process.exitCode = code;
  });
}

export { SERVER_MODULE, LAUNCHER_DIR, ANIMATOR_DIR };
