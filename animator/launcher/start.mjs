#!/usr/bin/env node
// One-command animator startup.
//
//   npm run animator
//   node animator/launcher/start.mjs --no-open --port 4310
//
// Installs the missing or stale Node dependencies, builds a stale editor
// bundle, starts the shared launcher server from `./server.mjs`, prints the
// loopback URL and opens the default browser unless `--no-open` is given.
// Ctrl+C, a start failure or a fatal error closes the server and the MCP bridge
// process.
//
// The whole launch path is Node-only: the bridge is the bundled ESM server at
// `animator/mcp/server.mjs`, started with `process.execPath`, and the
// WebAssembly package ships prebuilt. No Cargo step runs. `--mcp-bin` and
// `AVENGINE_ANIMATOR_MCP_BIN` remain the external custom-bridge override.
//
// The launcher serves built editor output only. Static or manual hosting stays
// supported: point any static server at `animator/editor/dist` and open it
// without the launcher meta tag. A GitHub Pages bundle is refused, because its
// relative base does not resolve under the launcher origin.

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

Install the Node dependencies an existing install is missing, build a stale
editor bundle, serve the built editor on loopback and open it in the default
browser.

Options:
  --port <n>        loopback port; 0 (default) picks an ephemeral port
  --dist <dir>      editor build directory (default animator/editor/dist)
  --mcp-bin <path>  external custom MCP bridge binary; the default is the bundled
                    Node bridge at animator/mcp/server.mjs, started with node
  --no-open         print the URL only, do not open a browser
  --no-build        skip the dependency/editor plan (serve existing artifacts)
  -h, --help        show this help

Environment:
  AVENGINE_ANIMATOR_DIST_DIR  editor build directory override
  AVENGINE_ANIMATOR_MCP_BIN   external custom MCP bridge binary override
  AVENGINE_ANIMATOR_BROWSER   browser launcher command override
  AVENGINE_ANIMATOR_NO_OPEN=1 equivalent of --no-open

An unpacked portable ZIP is laid out exactly like a checkout (same
animator/... paths, a prebuilt animator/editor/dist and installed
node_modules); start it with --no-build so no install or bundle step runs.

The private CLI endpoint is keyed to the install folder this launcher runs from
(the checkout root or the extracted portable folder), never to the working
directory, so animator/launcher/call.mjs finds the same launcher from anywhere.
It is a Unix socket on macOS and Linux and a named pipe on Windows; the banner
prints it.

The launcher refuses to serve a GitHub Pages bundle, never enables CORS and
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
 * AVENGINE_ANIMATOR_BROWSER command wins; no shell is involved anywhere.
 *
 * Windows has no `open`, and `cmd /c start` would put the URL through the
 * command interpreter, so the shell-free `rundll32 url.dll,FileProtocolHandler`
 * handler is used instead and the URL is checked to be a plain loopback URL
 * first.
 */
export function browserCommand({ url, platform = process.platform, env = process.env }) {
  const configured = env.AVENGINE_ANIMATOR_BROWSER;
  if (configured) return { command: configured, args: [url] };
  if (platform === "darwin") return { command: "open", args: [url] };
  if (platform === "win32") {
    if (!isLoopbackUrl(url)) {
      throw new Error(`refusing to hand a non-loopback URL to the browser: ${String(url)}`);
    }
    return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] };
  }
  return { command: "xdg-open", args: [url] };
}

/**
 * True for the loopback URLs this launcher serves: no whitespace, quotes or
 * command-interpreter metacharacters, whatever process opens them.
 */
export function isLoopbackUrl(url) {
  return (
    typeof url === "string" &&
    /^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/[A-Za-z0-9._~%!$&'()*+,;=:@/-]*)?(?:\?[A-Za-z0-9._~%!$&'()*+,;=:@/?-]*)?$/.test(
      url,
    )
  );
}

/**
 * The banner's copy-paste CLI line. Windows shells quote with double quotes,
 * POSIX shells with single quotes, and a path with spaces is quoted on both so
 * the hint always runs as printed.
 */
export function cliInvocation({ root, platform = process.platform }) {
  const join = platform === "win32" ? path.win32.join : path.join;
  const cliPath = join(root, "animator", "launcher", "call.mjs");
  const shown =
    platform === "win32" || /[\s"'&()^]/.test(cliPath) ? `"${cliPath}"` : cliPath;
  const emptyArgs = platform === "win32" ? '"{}"' : "'{}'";
  return `node ${shown} animator_inspect ${emptyArgs}`;
}

export function openBrowser({
  url,
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  log = console.log,
  warn = console.error,
}) {
  let command = null;
  try {
    const resolved = browserCommand({ url, platform, env });
    command = resolved.command;
    const child = spawnImpl(resolved.command, resolved.args, {
      detached: true,
      stdio: "ignore",
    });
    if (typeof child.unref === "function") child.unref();
    child.on("error", (error) => {
      warn(`[animator] could not open a browser through ${resolved.command}: ${error.message}`);
      warn(`[animator] open ${url} manually`);
    });
    return true;
  } catch (error) {
    warn(`[animator] could not open a browser through ${command ?? "the default handler"}: ${error.message}`);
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
        `the shared launcher server module is missing at ${serverModule}; it owns startAnimator({distDir,mcpServer,mcpBin,port})`,
      );
    }
    throw error;
  }
  if (typeof module.startAnimator !== "function") {
    throw new Error(`${serverModule} does not export async startAnimator({distDir,mcpServer,mcpBin,port})`);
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
    platform = process.platform,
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
  // An external custom bridge binary wins; otherwise the bundled Node bridge
  // entry point is what `server.mjs` starts with `process.execPath`.
  const mcpBin = options.mcpBin;
  const mcpServer = paths.mcpServer;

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
    if (mcpBin) {
      if ((await fsio.mtime(mcpBin)) === null) {
        throw new Error(
          `no MCP bridge binary at ${mcpBin}; unset --mcp-bin/AVENGINE_ANIMATOR_MCP_BIN to use the bundled Node bridge at ${mcpServer}`,
        );
      }
    } else if ((await fsio.mtime(mcpServer)) === null) {
      throw new Error(
        `no MCP bridge server at ${mcpServer}; the Node bridge must ship there (npm run mcp) or a custom bridge must be passed with --mcp-bin`,
      );
    }

    const startAnimator = startAnimatorFn || (await loadStartAnimatorFn());
    handle = await startAnimator({
      distDir,
      mcpServer,
      mcpBin,
      port: options.port,
      identityRoot: root,
    });
    const url = handle?.url;
    if (typeof url !== "string" || !url.startsWith("http://127.0.0.1:")) {
      throw new Error(`startAnimator returned no loopback url (${String(url)})`);
    }

    stdout.write(`[animator] editor   ${url}\n`);
    stdout.write(
      `[animator] agent    ${cliInvocation({ root, platform })}\n`,
    );
    if (typeof handle?.ipcSocket === "string" && handle.ipcSocket !== "") {
      stdout.write(`[animator] socket   ${handle.ipcSocket}\n`);
    }
    stdout.write("[animator] stop     Ctrl+C\n");

    if (!options.noOpen) {
      openBrowserFn({ url, platform, env, log: (line) => stdout.write(`${line}\n`), warn: (line) => stderr.write(`[animator] ${line}\n`) });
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
