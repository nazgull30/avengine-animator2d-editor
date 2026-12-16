#!/usr/bin/env node
// Agent CLI for the local animator launcher.
//
//   node animator/launcher/call.mjs animator_inspect '{}'
//   echo '{ "mode": "snapshot" }' | node animator/launcher/call.mjs animator_inspect -
//   node animator/launcher/call.mjs animator_export_video '<options>' --out clip.mp4
//
// The CLI talks to the launcher over the private per-install IPC endpoint (a
// Unix socket on macOS and Linux, a named pipe on Windows), so it can only reach
// a launcher started from this checkout or portable folder by the same user. The default socket is the identity of this install (the nearest
// ancestor with `.git` or a trusted `PORTABLE-MANIFEST.json`), resolved from
// this module's own directory first, so a portable folder with no Git works
// without a flag. `--socket` and `AVENGINE_ANIMATOR_LAUNCHER_SOCKET` still win.
// It prints the canonical MCP text envelope and carries no secret. Video exports
// are the one bounded exception: with --out the bytes go straight to a file and
// stdout carries only a compact receipt, never base64.

import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  EXPORT_TOOL,
  exportVideoToFile,
  isExportTool,
  parseVideoOptions,
} from "./export.mjs";
import {
  describeIdentityFailure,
  ipcSocketPath,
  launcherIdentity,
  requestIpc,
} from "./ipc.mjs";

/** Directory this CLI lives in: the install identity both ends share. */
const CLI_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Export failures that exit 1; destination and transport problems exit 2. */
const EXPORT_FAILURE_CODES = new Set([
  "protocol_error",
  "checksum_mismatch",
  "export_timeout",
  "export_failed",
]);

const USAGE = `usage: node animator/launcher/call.mjs <tool> [json-args | -] [options]

  <tool>          MCP tool name, for example animator_inspect
  [json-args]     JSON object of tool arguments, or - to read stdin
  --socket <p>    explicit launcher IPC endpoint (Unix socket path or Windows
                  named-pipe name)
  --timeout <ms>  IPC timeout in milliseconds (default 60000)
  --out <path>    write an ${EXPORT_TOOL} export to this file
  --force         with --out, replace an existing file
  --help          print this help

The default endpoint belongs to the install this CLI ships in: the nearest
checkout root (.git) or extracted portable folder (PORTABLE-MANIFEST.json)
above the CLI, then above the working directory. A launcher started from the
same folder listens there. --socket and AVENGINE_ANIMATOR_LAUNCHER_SOCKET
override the lookup; anywhere unrelated is refused instead of guessed.

${EXPORT_TOOL} needs --out and takes the video options object, not an MCP
action: {clip, skin, format, preset, background, repeats, maxBytes?}. It prints
only a receipt {ok, path, bytes, sha256, mime, format, preset} on stdout.

exit codes: 0 ok, 1 tool error or failed export, 2 usage or output error`;

/** MCP text content of a tools/call result, or the whole result as JSON. */
export function renderToolResult(result) {
  const item = Array.isArray(result?.content) ? result.content[0] : null;
  if (item && item.type === "text" && typeof item.text === "string") {
    return item.text;
  }
  return JSON.stringify(result, null, 2);
}

/** True when the MCP result reports a tool-level failure. */
export function toolResultFailed(result) {
  if (result?.isError === true) return true;
  const text = renderToolResult(result);
  try {
    const envelope = JSON.parse(text);
    return envelope?.ok === false;
  } catch {
    return false;
  }
}

function parseArguments(argv) {
  const positional = [];
  let socket = null;
  let timeoutMs = 60_000;
  let out = null;
  let force = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--socket") {
      socket = argv[++index];
      if (!socket) throw usageError("--socket needs a path");
      continue;
    }
    if (arg === "--timeout") {
      const value = Number(argv[++index]);
      if (!Number.isInteger(value) || value <= 0) {
        throw usageError("--timeout needs a positive integer");
      }
      timeoutMs = value;
      continue;
    }
    if (arg === "--out") {
      out = argv[++index];
      if (!out) throw usageError("--out needs a path");
      continue;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    positional.push(arg);
  }
  if (positional.length === 0) throw usageError("a tool name is required");
  if (positional.length > 2) throw usageError("too many arguments");
  return {
    tool: positional[0],
    rawArgs: positional[1] ?? null,
    socket,
    timeoutMs,
    out,
    force,
  };
}

function usageError(message) {
  const error = new Error(message);
  error.code = "usage";
  return error;
}

/**
 * One export tool call against the launcher socket, reduced to its JSON text.
 * Tool-level failures become errors tagged for exit code 1; the message is
 * bounded so a malformed reply can never dump payload bytes into a terminal.
 */
function exportCall(socketPath, timeoutMs) {
  return async (args) => {
    const reply = await requestIpc(
      socketPath,
      { op: "call", tool: EXPORT_TOOL, arguments: args },
      { timeoutMs },
    );
    if (!reply?.ok) {
      const error = new Error(
        reply?.error?.message ?? "the launcher rejected the export call",
      );
      error.code = reply?.error?.code ?? "launcher_error";
      throw error;
    }
    const result = reply.result?.result;
    const text = renderToolResult(result);
    if (result?.isError === true) {
      const error = new Error(boundedMessage(text));
      error.code = "export_failed";
      error.exitCode = 1;
      throw error;
    }
    return text;
  };
}

function boundedMessage(text) {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length > 400 ? `${flat.slice(0, 400)}...` : flat;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

/**
 * Default socket candidates, nearest install first: this CLI's own folder,
 * then the working directory. Both ends of the channel resolve from a module
 * directory, so the server and the CLI never disagree about the identity.
 */
function defaultSocketPath() {
  const startDirs = [CLI_DIR, process.cwd()].filter(
    (dir, index, all) => all.indexOf(dir) === index,
  );
  let failure = null;
  for (const startDir of startDirs) {
    const identity = launcherIdentity(startDir);
    if (identity.root) return ipcSocketPath(identity.root);
    failure ??= describeIdentityFailure(identity, startDir);
  }
  throw usageError(
    `${failure}\npass --socket <path> or set AVENGINE_ANIMATOR_LAUNCHER_SOCKET to name the socket of a running launcher`,
  );
}

async function main(argv) {
  const parsed = parseArguments(argv);
  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(parsed.tool)) {
    throw usageError(`invalid tool name: ${parsed.tool}`);
  }

  let rawArgs = parsed.rawArgs;
  if (rawArgs === null || rawArgs === "-") {
    rawArgs = await readStdin();
  }
  const args = rawArgs === "" ? {} : JSON.parse(rawArgs);
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw usageError("tool arguments must be a JSON object");
  }

  const socketPath =
    parsed.socket ??
    (process.env.AVENGINE_ANIMATOR_LAUNCHER_SOCKET || null) ??
    defaultSocketPath();

  if (isExportTool(parsed.tool)) {
    if (!parsed.out) {
      throw usageError(
        `${EXPORT_TOOL} writes a file: pass --out <path> (stdout never carries video bytes)`,
      );
    }
    const options = parseVideoOptions(args);
    let receipt;
    try {
      receipt = await exportVideoToFile({
        call: exportCall(socketPath, parsed.timeoutMs),
        options,
        outPath: parsed.out,
        force: parsed.force,
      });
    } catch (error) {
      error.exitCode ??= EXPORT_FAILURE_CODES.has(error.code) ? 1 : 2;
      throw error;
    }
    process.stdout.write(
      `${JSON.stringify({ ok: true, ...receipt })}\n`,
    );
    return 0;
  }
  if (parsed.out || parsed.force) {
    throw usageError("--out and --force only apply to " + EXPORT_TOOL);
  }

  const reply = await requestIpc(
    socketPath,
    { op: "call", tool: parsed.tool, arguments: args },
    { timeoutMs: parsed.timeoutMs },
  );
  if (!reply?.ok) {
    const error = new Error(
      reply?.error?.message ?? "the launcher rejected the call",
    );
    error.code = reply?.error?.code ?? "launcher_error";
    throw error;
  }
  const result = reply.result?.result;
  process.stdout.write(`${renderToolResult(result)}\n`);
  return toolResultFailed(result) ? 1 : 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`animator launcher: ${error.message}\n`);
    if (error.code === "usage") process.stderr.write(`${USAGE}\n`);
    process.exitCode = error?.exitCode ?? 2;
  });
