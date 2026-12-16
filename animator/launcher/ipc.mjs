// Private local IPC between a running animator launcher and the agent CLI.
//
// The launcher owns one Unix domain socket per checkout. The socket lives in a
// user-only directory (mode 0700) and the socket file itself is mode 0600, so
// only processes running as the same user can reach it. Messages are newline
// delimited JSON with a bounded frame size; nothing secret is ever sent over
// this channel (the browser bridge secret stays inside the launcher and the
// browser tab).

import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const IPC_MAX_MESSAGE_BYTES = 1024 * 1024;
export const IPC_SOCKET_NAME = "l.sock";

const DIR_PREFIX = "avanim-launcher";
// A Unix socket path must fit in sun_path (104 bytes on macOS, 107 on Linux).
const SOCKET_PATH_LIMIT = 100;

/**
 * Locate the checkout root that owns the launcher socket. A worktree root has
 * either a `.git` directory or a `.git` file.
 *
 * @param {string} [startDir]
 * @returns {string | null}
 */
export function checkoutRoot(startDir = process.cwd()) {
  let dir;
  try {
    dir = fs.realpathSync(startDir);
  } catch {
    dir = path.resolve(startDir);
  }
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function checkoutKey(checkoutRootPath) {
  const canonical = (() => {
    try {
      return fs.realpathSync(checkoutRootPath);
    } catch {
      return path.resolve(checkoutRootPath);
    }
  })();
  return createHash("sha256").update(canonical).digest("hex").slice(0, 12);
}

/**
 * Private per-checkout directory that holds the launcher socket.
 *
 * @param {string} checkoutRootPath
 * @param {{ tmpDir?: string, uid?: number }} [options]
 * @returns {string}
 */
export function ipcDir(checkoutRootPath, options = {}) {
  const uid = options.uid ?? process.getuid?.() ?? 0;
  const name = `${DIR_PREFIX}-${uid}-${checkoutKey(checkoutRootPath)}`;
  const tmpDir = options.tmpDir ?? os.tmpdir();
  const preferred = path.join(tmpDir, name);
  const fallback = path.join("/tmp", name);
  const fits = (dir) =>
    Buffer.byteLength(path.join(dir, IPC_SOCKET_NAME)) <= SOCKET_PATH_LIMIT;
  return fits(preferred) ? preferred : fallback;
}

/**
 * Absolute socket path for a checkout.
 *
 * @param {string} checkoutRootPath
 * @param {{ tmpDir?: string, uid?: number }} [options]
 * @returns {string}
 */
export function ipcSocketPath(checkoutRootPath, options = {}) {
  return path.join(ipcDir(checkoutRootPath, options), IPC_SOCKET_NAME);
}

function writeJson(socket, value) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > IPC_MAX_MESSAGE_BYTES) {
    socket.end();
    return;
  }
  socket.write(`${text}\n`);
}

/**
 * Start the launcher IPC endpoint. Refuses to take over a live launcher: if
 * the socket has a live owner the call fails with code `launcher_active`
 * instead of unlinking it.
 *
 * @param {{
 *   socketPath: string,
 *   handler: (message: unknown) => Promise<unknown> | unknown,
 *   onError?: (error: Error) => void,
 * }} options
 * @returns {Promise<{ path: string, close: () => Promise<void> }>}
 */
export async function listenIpc({ socketPath, handler, onError }) {
  const dir = path.dirname(socketPath);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  await fsp.chmod(dir, 0o700);

  await fsp.rm(path.join(dir, "l.lock"), { force: true });

  if (await pathExists(socketPath)) {
    const live = await probeIpc(socketPath).catch(() => null);
    if (live) {
      throw launcherError(
        "launcher_active",
        `an animator launcher is already listening on ${socketPath}`,
      );
    }
    await fsp.rm(socketPath, { force: true });
  }

  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    let chain = Promise.resolve();
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > IPC_MAX_MESSAGE_BYTES) {
        socket.destroy();
        return;
      }
      let index = buffer.indexOf("\n");
      while (index !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (!line.trim()) continue;
        chain = chain.then(async () => {
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            writeJson(socket, {
              ok: false,
              error: { code: "bad_request", message: "message is not JSON" },
            });
            return;
          }
          try {
            writeJson(socket, { ok: true, result: await handler(message) });
          } catch (error) {
            onError?.(error);
            writeJson(socket, {
              ok: false,
              error: {
                code: error?.code ?? "launcher_error",
                message: String(error?.message ?? error),
              },
            });
          }
        });
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {});
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  await fsp.chmod(socketPath, 0o600);

  return {
    path: socketPath,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
      await fsp.rm(socketPath, { force: true });
      // The per-checkout directory carries nothing else; remove it when empty
      // so a closed launcher leaves no private state behind.
      await fsp.rmdir(path.dirname(socketPath)).catch(() => {});
    },
  };
}

/**
 * Ask a running launcher whether it is alive.
 *
 * @param {string} socketPath
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ pid?: number, url?: string } | null>}
 */
export async function probeIpc(socketPath, options = {}) {
  const response = await requestIpc(socketPath, { op: "ping" }, options).catch(
    () => null,
  );
  if (!response?.ok) return null;
  return response.result ?? {};
}

/**
 * Send one request to a running launcher and return its parsed reply.
 *
 * @param {string} socketPath
 * @param {unknown} payload
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<any>}
 */
export function requestIpc(socketPath, payload, options = {}) {
  const timeoutMs = options.timeoutMs ?? 60_000;
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let settled = false;
    let buffer = "";
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      finish(
        launcherError(
          "ipc_timeout",
          `launcher IPC did not answer within ${timeoutMs} ms`,
        ),
      );
    }, timeoutMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > IPC_MAX_MESSAGE_BYTES) {
        finish(launcherError("ipc_too_large", "launcher IPC reply too large"));
        return;
      }
      const index = buffer.indexOf("\n");
      if (index === -1) return;
      const line = buffer.slice(0, index);
      try {
        finish(null, JSON.parse(line));
      } catch {
        finish(launcherError("ipc_bad_reply", "launcher IPC reply is not JSON"));
      }
    });
    socket.on("error", (error) => {
      finish(
        launcherError(
          error?.code === "ENOENT"
            ? "launcher_unavailable"
            : "ipc_error",
          `cannot reach the animator launcher: ${error?.message ?? error}`,
        ),
      );
    });
    socket.on("close", () => {
      if (!settled) {
        finish(
          launcherError(
            "launcher_unavailable",
            "the animator launcher closed the IPC connection",
          ),
        );
      }
    });
  });
}

function launcherError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function pathExists(target) {
  try {
    await fsp.lstat(target);
    return true;
  } catch {
    return false;
  }
}
