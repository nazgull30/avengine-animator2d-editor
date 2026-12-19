// Private local IPC between a running animator launcher and the agent CLI.
//
// The launcher owns one endpoint per install: a checkout root or an extracted
// portable folder. On macOS and Linux that endpoint is a Unix domain socket in
// a user-only directory (mode 0700, socket 0600), so only processes running as
// the same user can reach it. On Windows it is a named pipe in the
// `\\.\pipe\` namespace, keyed by the same install key plus a hash of the
// current user profile: Windows has no `getuid`, and two Windows users share
// one machine-wide pipe namespace, so the user key is what keeps their
// launchers apart. Nothing secret is ever sent over this channel (the browser
// bridge secret stays inside the launcher and the browser tab).
//
// The identity is the nearest ancestor with a `.git` entry or a trusted
// `PORTABLE-MANIFEST.json`, resolved from the module's own directory by the
// server and by the CLI, never from the working directory, so both ends agree
// on one endpoint whatever directory they were started from.

import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * Payload budget of one request frame from the CLI.
 *
 * This is the raw argument budget, not the whole frame: the frame around it is
 * bounded separately by {@link IPC_MAX_REQUEST_BYTES}.
 */
export const IPC_MAX_MESSAGE_BYTES = 1024 * 1024;

/**
 * Envelope allowance on top of the request payload budget.
 *
 * `animator_assets` `write` carries 768 KiB of raw bytes as exactly 1 MiB of
 * base64 (`animator/editor/src/bridge/assets.md`), so the payload alone fills
 * the 1 MiB budget and the `op`/`tool`/`arguments` framing around it would be
 * dropped. A request frame is therefore the payload budget plus this allowance:
 * a full chunk plus its envelope fits, one byte more is refused.
 */
export const IPC_REQUEST_OVERHEAD_BYTES = 64 * 1024;

/** Complete request frame bound: one full payload chunk plus its envelope. */
export const IPC_MAX_REQUEST_BYTES =
  IPC_MAX_MESSAGE_BYTES + IPC_REQUEST_OVERHEAD_BYTES;

/**
 * One reply frame, which may carry an image-bearing MCP result.
 *
 * `animator_preview`, `animator_screenshot` and `animator_storyboard` answer
 * with a base64 PNG next to their text envelope, bounded by the bridge at
 * 8 MiB + 64 KiB per complete frame. The launcher passes that raw result through unchanged, so a reply needs
 * the same bound.
 */
export const IPC_MAX_REPLY_BYTES = 8 * 1024 * 1024 + 64 * 1024;
export const IPC_SOCKET_NAME = "l.sock";

const DIR_PREFIX = "avanim-launcher";
// A Unix socket path must fit in sun_path (104 bytes on macOS, 107 on Linux).
const SOCKET_PATH_LIMIT = 100;

/** Windows named-pipe namespace root. */
export const WINDOWS_PIPE_ROOT = "\\\\.\\pipe\\";

// `\\.\pipe\<name>` and the `\\?\pipe\<name>` spelling both name a pipe; the
// length limit is 256 characters for the whole string.
const PIPE_PATH = /^\\\\[.?]\\pipe\\/i;
const PIPE_PATH_LIMIT = 256;

/** Codes that mean "no launcher is listening on that endpoint". */
const UNAVAILABLE_CODES = new Set([
  "ENOENT",
  "ECONNREFUSED",
  "EBUSY",
  "ENOTSOCK",
]);

/** Manifest that marks an extracted portable install folder. */
export const PORTABLE_MANIFEST_NAME = "PORTABLE-MANIFEST.json";

/** Format version `scripts/pack-editor.mjs` writes into that manifest. */
export const PORTABLE_MANIFEST_FORMAT = 1;

/**
 * Files a portable install must carry before its folder counts as a launcher
 * identity. With the manifest inventory they prove the folder is one shipped
 * build of this studio and not an unrelated directory that happens to sit
 * above the working directory.
 */
export const PORTABLE_IDENTITY_FILES = [
  "start.mjs",
  "animator/launcher/start.mjs",
  "animator/launcher/server.mjs",
  "animator/launcher/call.mjs",
  "animator/launcher/ipc.mjs",
  "animator/mcp/server.mjs",
];

const MANIFEST_BYTES_LIMIT = 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * Canonical absolute form of a directory, even when the last components do
 * not exist yet.
 *
 * `fs.realpathSync` resolves symlinked ancestors but refuses a path whose tail
 * is missing, and a caller may name a directory that has not been created. The
 * nearest existing ancestor is therefore canonicalized and the missing tail
 * re-appended, so `/var/…/new` under the macOS `/var` → `/private/var` link
 * canonicalizes exactly like an existing directory would. Only `ENOENT` means
 * "not there": a permission failure or any other error is reported instead of
 * being hidden behind an unresolved path.
 */
function canonicalDir(dir) {
  const absolute = path.resolve(dir);
  const missing = [];
  let existing = absolute;
  for (;;) {
    try {
      return path.join(fs.realpathSync(existing), ...missing);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    const parent = path.dirname(existing);
    if (parent === existing) return absolute;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
}

/**
 * Locate the checkout root that owns the launcher socket. A worktree root has
 * either a `.git` directory or a `.git` file.
 *
 * @param {string} [startDir]
 * @returns {string | null}
 */
export function checkoutRoot(startDir = process.cwd()) {
  const dir = canonicalDir(startDir);
  return walkUp(dir, (candidate) =>
    fs.existsSync(path.join(candidate, ".git")),
  );
}

function walkUp(startDir, matches) {
  let dir = startDir;
  for (;;) {
    if (matches(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function checkoutKey(checkoutRootPath) {
  return createHash("sha256")
    .update(canonicalDir(checkoutRootPath))
    .digest("hex")
    .slice(0, 12);
}

/**
 * Per-user identity string for Windows, where `process.getuid()` is undefined
 * and every account shares one pipe namespace. Built from the account and
 * profile Windows itself reports, never from the working directory.
 *
 * @param {{ env?: Record<string, string | undefined>, userInfo?: () => { username?: string, homedir?: string } }} [options]
 * @returns {string}
 */
export function windowsUserIdentity(options = {}) {
  const env = options.env ?? process.env;
  const userInfo = options.userInfo ?? os.userInfo;
  let info = null;
  try {
    info = userInfo();
  } catch {
    info = null;
  }
  const domain = env.USERDOMAIN ?? "";
  const name = env.USERNAME || info?.username || "";
  const profile = env.USERPROFILE || info?.homedir || "";
  return `${domain}\\${name}\u0000${profile}`;
}

/**
 * Stable 12-hex key for the Windows user. It is not a secret; it keeps two
 * accounts on one machine from ever sharing a launcher endpoint by accident.
 *
 * @param {{ env?: object, userInfo?: () => object, user?: string }} [options]
 * @returns {string}
 */
export function windowsUserKey(options = {}) {
  const identity =
    options.user ?? windowsUserIdentity({ env: options.env, userInfo: options.userInfo });
  return createHash("sha256")
    .update(`win32\u0000${String(identity)}`)
    .digest("hex")
    .slice(0, 12);
}

/**
 * Absolute endpoint for a checkout root or portable install folder, plus what
 * kind of endpoint it is. Unix builds a private directory and socket; Windows
 * builds a named-pipe name and has no directory at all.
 *
 * @param {string} rootPath
 * @param {{
 *   platform?: string,
 *   tmpDir?: string,
 *   uid?: number,
 *   user?: string,
 *   env?: object,
 *   userInfo?: () => object,
 * }} [options]
 * @returns {{ kind: "unix" | "pipe", path: string, dir: string | null }}
 */
export function ipcEndpoint(rootPath, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    return {
      kind: "pipe",
      path: windowsPipePath(rootPath, options),
      dir: null,
    };
  }
  const dir = ipcDir(rootPath, options);
  return { kind: "unix", path: path.join(dir, IPC_SOCKET_NAME), dir };
}

/**
 * Named pipe for one install and one user. The name carries only two hashes and
 * a fixed prefix, so it never leaks a path or an account name and always fits
 * the 256-character pipe limit.
 *
 * @param {string} rootPath
 * @param {{ user?: string, env?: object, userInfo?: () => object }} [options]
 * @returns {string}
 */
export function windowsPipePath(rootPath, options = {}) {
  const name = `${DIR_PREFIX}-${windowsUserKey(options)}-${checkoutKey(rootPath)}`;
  const pipe = `${WINDOWS_PIPE_ROOT}${name}`;
  if (pipe.length > PIPE_PATH_LIMIT) {
    throw launcherError(
      "ipc_endpoint_too_long",
      `the launcher pipe name is ${pipe.length} characters, over the ${PIPE_PATH_LIMIT}-character Windows limit`,
    );
  }
  return pipe;
}

/** True when an endpoint value names a Windows named pipe. */
export function isPipePath(endpointPath) {
  return typeof endpointPath === "string" && PIPE_PATH.test(endpointPath);
}

/**
 * What `listenIpc` has to create and clean up for one endpoint, decided from
 * the path shape alone so it is testable without a Windows host.
 *
 * @param {string} endpointPath
 * @returns {{ kind: "unix" | "pipe", path: string, dir: string | null }}
 */
export function ipcEndpointPlan(endpointPath) {
  if (isPipePath(endpointPath)) return { kind: "pipe", path: endpointPath, dir: null };
  return { kind: "unix", path: endpointPath, dir: path.dirname(endpointPath) };
}

/** True when an IPC error code means the endpoint has no live launcher. */
export function isUnavailableCode(code) {
  return typeof code === "string" && UNAVAILABLE_CODES.has(code);
}

/**
 * Private per-install directory that holds the Unix socket. Not used on
 * Windows, where the endpoint is a named pipe and no directory exists.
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
 * Absolute endpoint for a checkout root or portable install folder: a Unix
 * socket on macOS and Linux, a named pipe on Windows.
 *
 * @param {string} rootPath
 * @param {object} [options] see `ipcEndpoint`
 * @returns {string}
 */
export function ipcSocketPath(rootPath, options = {}) {
  return ipcEndpoint(rootPath, options).path;
}

/**
 * Inspect one directory for a portable install marker.
 *
 * Returns `null` when the directory carries no `PORTABLE-MANIFEST.json`, and
 * otherwise whether that marker makes the folder a trusted launcher identity:
 * a readable JSON object of the expected format whose inventory lists every
 * `PORTABLE_IDENTITY_FILES` entry with a SHA-256, and those files are present.
 * Content hashes are not re-verified: the check proves the folder is one
 * shipped build, and a full verify would refuse a session after any edit.
 *
 * @param {string} dir
 * @returns {{ ok: true } | { ok: false, reason: string } | null}
 */
export function inspectPortableRoot(dir) {
  const manifestPath = path.join(dir, PORTABLE_MANIFEST_NAME);
  let info;
  try {
    info = fs.lstatSync(manifestPath);
  } catch {
    return null;
  }
  if (info.isSymbolicLink()) {
    return { ok: false, reason: "is a symbolic link" };
  }
  if (!info.isFile()) {
    return { ok: false, reason: "is not a regular file" };
  }
  if (info.size > MANIFEST_BYTES_LIMIT) {
    return { ok: false, reason: `is larger than ${MANIFEST_BYTES_LIMIT} bytes` };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    return { ok: false, reason: `is not valid JSON: ${error?.message ?? error}` };
  }
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { ok: false, reason: "is not a JSON object" };
  }
  if (manifest.format !== PORTABLE_MANIFEST_FORMAT) {
    return {
      ok: false,
      reason: `has format ${String(manifest.format)}, expected ${PORTABLE_MANIFEST_FORMAT}`,
    };
  }
  if (!Array.isArray(manifest.files)) {
    return { ok: false, reason: "carries no files inventory" };
  }
  const inventory = new Map();
  for (const entry of manifest.files) {
    if (entry && typeof entry === "object" && typeof entry.path === "string") {
      inventory.set(entry.path, entry);
    }
  }
  for (const relativePath of PORTABLE_IDENTITY_FILES) {
    const entry = inventory.get(relativePath);
    if (!entry) {
      return { ok: false, reason: `does not list ${relativePath}` };
    }
    if (typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256)) {
      return { ok: false, reason: `has no SHA-256 for ${relativePath}` };
    }
    let fileInfo;
    try {
      fileInfo = fs.lstatSync(path.join(dir, relativePath));
    } catch {
      return { ok: false, reason: `lists ${relativePath}, which is missing` };
    }
    if (!fileInfo.isFile()) {
      return { ok: false, reason: `lists ${relativePath}, which is not a regular file` };
    }
  }
  return { ok: true };
}

/**
 * Resolve the launcher identity above a directory: the nearest ancestor that
 * is a checkout root (`.git` directory or worktree file) or a portable install
 * folder (`PORTABLE-MANIFEST.json` with the shipped launcher files). The
 * nearest marker wins, so a portable folder extracted inside a checkout keeps
 * its own identity.
 *
 * Never returns `null`: a caller checks `root`. `kind` is `"checkout"`,
 * `"portable"` or `null`, and `rejected` lists manifest markers that were seen
 * but not trusted, so a caller can explain why a folder was refused.
 *
 * @param {string} [startDir]
 * @returns {{
 *   root: string | null,
 *   kind: "checkout" | "portable" | null,
 *   rejected: Array<{ dir: string, reason: string }>,
 * }}
 */
export function launcherIdentity(startDir = process.cwd()) {
  const rejected = [];
  let dir = canonicalDir(startDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) {
      return { root: dir, kind: "checkout", rejected };
    }
    const portable = inspectPortableRoot(dir);
    if (portable?.ok) {
      return { root: dir, kind: "portable", rejected };
    }
    if (portable) {
      rejected.push({
        dir,
        reason: `${PORTABLE_MANIFEST_NAME} ${portable.reason}`,
      });
    }
    const parent = path.dirname(dir);
    if (parent === dir) return { root: null, kind: null, rejected };
    dir = parent;
  }
}

/**
 * Explain a failed identity lookup without naming a CLI flag: the launcher
 * server has no `--socket` option, the CLI adds its own hint.
 */
export function describeIdentityFailure(identity, startDir) {
  const nearest = identity?.rejected?.[0];
  const where = startDir ? ` above ${startDir}` : "";
  if (nearest) {
    return `no animator checkout or portable install found${where}: ${nearest.reason} in ${nearest.dir}`;
  }
  return `no animator checkout or portable install found${where}: expected a .git entry or a ${PORTABLE_MANIFEST_NAME} with the shipped launcher files`;
}

/**
 * The private socket path for a launcher identity: an explicit root wins, else
 * the identity resolved from `startDir`. `process.cwd()` is never used
 * implicitly, so the server and the CLI (which live in the same directory)
 * agree on exactly one socket whatever directory they are started from.
 *
 * @param {{
 *   root?: string | null,
 *   startDir?: string | null,
 *   tmpDir?: string,
 *   uid?: number,
 * }} [options]
 * @returns {string}
 */
export function launcherSocketPath(options = {}) {
  const { root = null, startDir = null, ...endpointOptions } = options;
  if (root) return ipcSocketPath(root, endpointOptions);
  if (!startDir) {
    throw launcherError(
      "launcher_identity_unknown",
      "no launcher identity root or start directory was given",
    );
  }
  const identity = launcherIdentity(startDir);
  if (identity.root) return ipcSocketPath(identity.root, endpointOptions);
  throw launcherError(
    "launcher_identity_unknown",
    describeIdentityFailure(identity, startDir),
  );
}

function writeJson(socket, value) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > IPC_MAX_REPLY_BYTES) {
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
  const endpoint = ipcEndpointPlan(socketPath);
  if (endpoint.kind === "unix") {
    await fsp.mkdir(endpoint.dir, { recursive: true, mode: 0o700 });
    await fsp.chmod(endpoint.dir, 0o700);

    await fsp.rm(path.join(endpoint.dir, "l.lock"), { force: true });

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
  } else if (await probeIpc(socketPath).catch(() => null)) {
    // A named pipe exists only while a listener owns it, so an answer here is
    // a live launcher on this per-user, per-install name. Never take it over.
    throw launcherError(
      "launcher_active",
      `an animator launcher is already listening on ${socketPath}`,
    );
  }

  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    let chain = Promise.resolve();
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > IPC_MAX_REQUEST_BYTES) {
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
  // POSIX permissions are the Unix isolation: the owning user only. Windows
  // has no mode on a named pipe, so the per-user name is the isolation there.
  if (endpoint.kind === "unix") await fsp.chmod(socketPath, 0o600);

  return {
    path: socketPath,
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
      if (endpoint.kind === "pipe") return;
      await fsp.rm(socketPath, { force: true });
      // The per-checkout directory carries nothing else; remove it when empty
      // so a closed launcher leaves no private state behind.
      await fsp.rmdir(endpoint.dir).catch(() => {});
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
  // Serialize once, so the bound below and the bytes on the wire are the same
  // text. A request over the frame bound is refused here with an actionable
  // code instead of being written and then dropped by the launcher.
  const text = JSON.stringify(payload);
  const frameBytes = Buffer.byteLength(text) + 1;
  if (frameBytes > IPC_MAX_REQUEST_BYTES) {
    return Promise.reject(
      launcherError(
        "request_too_large",
        `the request is ${frameBytes} bytes; one IPC request frame is bounded at ` +
          `${IPC_MAX_REQUEST_BYTES} bytes (${IPC_MAX_MESSAGE_BYTES} of payload plus a ` +
          `${IPC_REQUEST_OVERHEAD_BYTES}-byte envelope)`,
      ),
    );
  }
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
      socket.write(`${text}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > IPC_MAX_REPLY_BYTES) {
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
          isUnavailableCode(error?.code) ? "launcher_unavailable" : "ipc_error",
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
