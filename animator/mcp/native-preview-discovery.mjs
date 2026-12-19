// Native preview sidecar discovery, explicit override and capability probes.
//
// The standalone preview, storyboard and comparison tools all render through
// one prebuilt Rust sidecar. A host can either name it explicitly or let this
// module find the build output of the checkout the server was installed from.
// Discovery is deliberately narrow: it only ever considers host configuration,
// the install's own build directories and `PATH`. It never reads a tool
// argument, the current directory or a user project, so a project cannot make
// the server execute a binary it shipped.
//
// Every answer is one explicit envelope. When nothing usable exists the caller
// gets `native_preview_unavailable` with the exact paths that were searched,
// not a silent fallback to a browser or a different renderer.
//
// Diagnostics are the same contract as data:
//
//   node animator/mcp/native-preview-discovery.mjs [--no-probe]
//
// The command prints one JSON object and exits 0 when a sidecar answered, 1
// when none was found or the probe failed. It never renders a frame and never
// reads a project.

import { constants as fsConstants, realpathSync } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Binary name discovery looks for. */
export const SIDECAR_BIN_NAME = "avengine-animator-native-preview";

/** Probe protocol revision this module understands. */
export const SIDECAR_PROTOCOL = 1;

/** Explicit, absolute sidecar override. */
export const NATIVE_PREVIEW_BIN_ENV = "AVENGINE_ANIMATOR_NATIVE_PREVIEW";
/** Absolute allowed project root. */
export const NATIVE_PREVIEW_ROOT_ENV = "AVENGINE_ANIMATOR_NATIVE_PREVIEW_ROOT";
/** Optional render timeout in milliseconds. */
export const NATIVE_PREVIEW_TIMEOUT_ENV = "AVENGINE_ANIMATOR_NATIVE_PREVIEW_TIMEOUT_MS";
/** Backend family the sidecar host selects. */
export const NATIVE_PREVIEW_BACKEND_ENV = "AVENGINE_ANIMATOR_NATIVE_PREVIEW_BACKEND";

/** Default render timeout in milliseconds. */
export const DEFAULT_NATIVE_PREVIEW_TIMEOUT_MS = 20_000;
/** Upper bound a host configuration may raise the timeout to. */
export const MAX_NATIVE_PREVIEW_TIMEOUT_MS = 120_000;

/** Where this module keeps its own protocol bound. */
const PROBE_TIMEOUT_MS = 15_000;
/** Largest accepted capability response. */
const MAX_PROBE_BYTES = 64 * 1024;

/** Build directories, nearest checkout layout first. */
const BUILD_DIRECTORIES = [
  "runs/target/debug",
  "runs/target/release",
  "target/debug",
  "target/release",
  "consumers/native-preview/target/debug",
  "consumers/native-preview/target/release",
];

/** Backend families the sidecar host accepts. */
const BACKEND_NAMES = new Set(["metal", "primary", "vulkan", "dx12", "gl"]);

/**
 * The install roots discovery may read build output from.
 *
 * The default is the repository or portable install that contains this module,
 * resolved from the module URL rather than the current directory: a server
 * started inside a user project must not pick up that project's files.
 *
 * @param {string} [moduleUrl] Module URL of this file or an equivalent module.
 * @returns {string[]} Absolute roots, nearest first.
 */
export function discoveryRoots(moduleUrl = import.meta.url) {
  return [path.resolve(path.dirname(fileURLToPath(moduleUrl)), "../..")];
}

/**
 * Ordered build-output candidates under the given install roots.
 *
 * @param {string[]} roots Absolute install roots.
 * @returns {string[]} Absolute candidate binary paths.
 */
export function buildCandidates(roots) {
  const candidates = [];
  const seen = new Set();
  for (const root of roots) {
    for (const directory of BUILD_DIRECTORIES) {
      const candidate = path.join(root, directory, SIDECAR_BIN_NAME);
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      candidates.push(candidate);
    }
  }
  return candidates;
}

/**
 * Ordered `PATH` candidates for the bare binary name.
 *
 * @param {string|undefined} pathValue The host `PATH`.
 * @returns {string[]} Absolute candidate binary paths.
 */
export function pathCandidates(pathValue) {
  if (typeof pathValue !== "string" || pathValue.length === 0) return [];
  const candidates = [];
  for (const directory of pathValue.split(path.delimiter)) {
    if (directory.length === 0) continue;
    const candidate = path.join(directory, SIDECAR_BIN_NAME);
    if (!candidates.includes(candidate)) candidates.push(candidate);
  }
  return candidates;
}

/**
 * Canonical path of one executable sidecar, or `null`.
 *
 * @param {string} candidate Absolute candidate path.
 * @returns {Promise<string|null>} The resolved path when it is an executable file.
 */
async function executableFile(candidate) {
  try {
    const canonical = await realpath(candidate);
    if (!(await stat(canonical)).isFile()) return null;
    await access(canonical, fsConstants.X_OK);
    return canonical;
  } catch {
    return null;
  }
}

/** Whether a host set the override, including as an empty string. */
function hasOverride(env) {
  return Object.prototype.hasOwnProperty.call(env, NATIVE_PREVIEW_BIN_ENV);
}

/**
 * Resolve the trusted native preview sidecar.
 *
 * An explicit `AVENGINE_ANIMATOR_NATIVE_PREVIEW` always decides: when the host
 * defines it, its value is used or the call fails, and discovery never runs.
 * That keeps an empty value an explicit "no native preview" rather than a
 * request to look around. Without the variable the install's build outputs are
 * tried, then `PATH`.
 *
 * @param {object} [options] Discovery inputs, all injectable for tests.
 * @param {Record<string, string|undefined>} [options.env] Host environment.
 * @param {string[]} [options.roots] Install roots to search.
 * @returns {Promise<
 *   {ok: true, binary: string, source: 'override'|'build'|'path', searched: string[]} |
 *   {ok: false, code: string, message: string, searched: string[]}
 * >} The resolved sidecar or one explicit failure.
 */
export async function resolveSidecar({ env = process.env, roots = discoveryRoots() } = {}) {
  const searched = [];
  if (hasOverride(env)) {
    const raw = env[NATIVE_PREVIEW_BIN_ENV];
    if (typeof raw !== "string" || raw.length === 0 || !path.isAbsolute(raw)) {
      return {
        ok: false,
        code: "native_preview_unavailable",
        message:
          `${NATIVE_PREVIEW_BIN_ENV} must name an absolute prebuilt sidecar path; ` +
          "unset it to discover this install's build output",
        searched,
      };
    }
    searched.push(raw);
    const binary = await executableFile(raw);
    if (binary === null) {
      return {
        ok: false,
        code: "native_preview_unavailable",
        message: `${NATIVE_PREVIEW_BIN_ENV} does not name an executable file: ${raw}`,
        searched,
      };
    }
    return { ok: true, binary, source: "override", searched };
  }
  for (const candidate of buildCandidates(roots)) {
    searched.push(candidate);
    const binary = await executableFile(candidate);
    if (binary !== null) return { ok: true, binary, source: "build", searched };
  }
  for (const candidate of pathCandidates(env.PATH)) {
    searched.push(candidate);
    const binary = await executableFile(candidate);
    if (binary !== null) return { ok: true, binary, source: "path", searched };
  }
  return {
    ok: false,
    code: "native_preview_unavailable",
    message:
      `native preview sidecar not found: set ${NATIVE_PREVIEW_BIN_ENV} to an absolute ` +
      `binary path or build ${SIDECAR_BIN_NAME} (${searched.length} paths searched)`,
    searched,
  };
}

/**
 * Normalize one host backend choice, mirroring the sidecar's own parsing.
 *
 * @param {Record<string, string|undefined>} env Host environment.
 * @returns {'metal'|'primary'|'vulkan'|'dx12'|'gl'} The selected family.
 */
export function configuredBackend(env) {
  const raw = typeof env[NATIVE_PREVIEW_BACKEND_ENV] === "string"
    ? env[NATIVE_PREVIEW_BACKEND_ENV].trim().toLowerCase()
    : "";
  return raw === "gles" ? "gl" : BACKEND_NAMES.has(raw) ? raw : "metal";
}

/**
 * Read the configured render timeout without spawning anything.
 *
 * @param {Record<string, string|undefined>} env Host environment.
 * @returns {{timeout_ms: number, error: string|null}} The bound or why it is invalid.
 */
export function configuredTimeout(env) {
  const raw = env[NATIVE_PREVIEW_TIMEOUT_ENV];
  if (raw === undefined || raw === "") {
    return { timeout_ms: DEFAULT_NATIVE_PREVIEW_TIMEOUT_MS, error: null };
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_NATIVE_PREVIEW_TIMEOUT_MS) {
    return {
      timeout_ms: DEFAULT_NATIVE_PREVIEW_TIMEOUT_MS,
      error: `${NATIVE_PREVIEW_TIMEOUT_ENV} must be an integer 1..${MAX_NATIVE_PREVIEW_TIMEOUT_MS}`,
    };
  }
  return { timeout_ms: parsed, error: null };
}

/**
 * Ask one sidecar for its capability report without rendering.
 *
 * The sidecar reads `{"capabilities": true}` from stdin, enumerates adapters
 * without creating a device and prints one JSON object, so this probe is
 * bounded in both directions and never touches a project.
 *
 * @param {{binary: string, timeout_ms?: number}} sidecar Resolved sidecar.
 * @param {Record<string, string|undefined>} [env] Host environment for the child.
 * @returns {Promise<
 *   {ok: true, capabilities: object} |
 *   {ok: false, error: {code: string, message: string}}
 * >} The probe answer.
 */
export function probeSidecar({ binary, timeout_ms = PROBE_TIMEOUT_MS }, env = process.env) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(binary, [], {
        stdio: ["pipe", "pipe", "pipe"],
        env,
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      resolve({
        ok: false,
        error: {
          code: "native_preview_unavailable",
          message: `native preview sidecar could not start: ${error.message}`,
        },
      });
      return;
    }
    const stdout = [];
    let stdoutBytes = 0;
    const stderr = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        ok: false,
        error: {
          code: "native_preview_failed",
          message: `capability probe exceeded ${timeout_ms} ms`,
        },
      });
    }, timeout_ms);
    child.on("error", (error) => {
      finish({
        ok: false,
        error: {
          code: "native_preview_unavailable",
          message: `native preview sidecar could not start: ${error.message}`,
        },
      });
    });
    child.stdout.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_PROBE_BYTES) {
        child.kill("SIGKILL");
        finish({
          ok: false,
          error: {
            code: "native_preview_failed",
            message: `capability probe exceeded ${MAX_PROBE_BYTES} bytes`,
          },
        });
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 16) stderr.push(chunk);
    });
    child.on("close", (code, signal) => {
      const text = Buffer.concat(stdout).toString("utf8").trim();
      if (code !== 0) {
        let message = `capability probe exited with ${signal ?? code}`;
        try {
          const parsed = JSON.parse(text);
          if (typeof parsed?.error?.message === "string") message = parsed.error.message;
        } catch {
          const detail = Buffer.concat(stderr).toString("utf8").trim() || text;
          if (detail.length > 0) message = `${message}: ${detail.slice(0, 400)}`;
        }
        finish({ ok: false, error: { code: "native_preview_failed", message } });
        return;
      }
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        finish({
          ok: false,
          error: { code: "native_preview_failed", message: "capability probe returned invalid JSON" },
        });
        return;
      }
      if (body?.ok !== true || typeof body?.capabilities !== "object" || body.capabilities === null) {
        finish({
          ok: false,
          error: { code: "native_preview_failed", message: "capability probe returned no capabilities" },
        });
        return;
      }
      if (body.capabilities.protocol !== SIDECAR_PROTOCOL) {
        finish({
          ok: false,
          error: {
            code: "native_preview_failed",
            message:
              `capability probe answered protocol ${String(body.capabilities.protocol)}, ` +
              `expected ${SIDECAR_PROTOCOL}`,
          },
        });
        return;
      }
      finish({ ok: true, capabilities: body.capabilities });
    });
    child.stdin.on("error", () => {
      // A sidecar that exits before reading reports through `close`.
    });
    child.stdin.end(JSON.stringify({ capabilities: true }));
  });
}

/**
 * Describe the native preview capability of this host in one object.
 *
 * `ok` is true only when a sidecar was found and, unless `probe` is false, its
 * capability report was read. Every other field explains the host's own
 * configuration, including the root and the timeout that a render would use.
 *
 * @param {object} [options] Diagnostic inputs, all injectable for tests.
 * @param {Record<string, string|undefined>} [options.env] Host environment.
 * @param {string[]} [options.roots] Install roots to search.
 * @param {boolean} [options.probe] Whether to spawn the sidecar for capabilities.
 * @returns {Promise<object>} The diagnostics object.
 */
export async function describeNativePreview({ env = process.env, roots = discoveryRoots(), probe = true } = {}) {
  const found = await resolveSidecar({ env, roots });
  const timeout = configuredTimeout(env);
  const rootValue = env[NATIVE_PREVIEW_ROOT_ENV];
  const root = typeof rootValue === "string" && rootValue.length > 0 ? rootValue : null;
  let rootUsable = false;
  if (root !== null && path.isAbsolute(root)) {
    try {
      rootUsable = (await stat(await realpath(root))).isDirectory();
    } catch {
      rootUsable = false;
    }
  }
  const diagnostics = {
    ok: false,
    sidecar: {
      binary: found.ok ? found.binary : null,
      source: found.ok ? found.source : null,
      searched: found.searched,
    },
    configuration: {
      override: hasOverride(env),
      root,
      root_usable: rootUsable,
      timeout_ms: timeout.timeout_ms,
      timeout_error: timeout.error,
      backend: configuredBackend(env),
    },
    capabilities: null,
    error: null,
  };
  if (!found.ok) {
    diagnostics.error = { code: found.code, message: found.message };
    return diagnostics;
  }
  if (!probe) {
    diagnostics.ok = true;
    return diagnostics;
  }
  const answered = await probeSidecar(found, env);
  if (!answered.ok) {
    diagnostics.error = answered.error;
    return diagnostics;
  }
  diagnostics.ok = true;
  diagnostics.capabilities = answered.capabilities;
  return diagnostics;
}

/**
 * Print one diagnostics object, as the module's command-line entry point.
 *
 * @param {object} [options] CLI inputs, all injectable for tests.
 * @param {Record<string, string|undefined>} [options.env] Host environment.
 * @param {string[]} [options.args] Arguments after the script name.
 * @param {object} [options.stdout] Sink for the JSON report.
 * @param {object} [options.stderr] Sink for usage errors.
 * @returns {Promise<number>} Process exit code.
 */
export async function nativePreviewDiagnosticsCli({
  env = process.env,
  args = process.argv.slice(2),
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let probe = true;
  for (const argument of args) {
    if (argument === "--no-probe") {
      probe = false;
      continue;
    }
    stderr.write(
      `native-preview-discovery: unknown argument ${argument}\n` +
        "usage: node animator/mcp/native-preview-discovery.mjs [--no-probe]\n",
    );
    return 2;
  }
  const diagnostics = await describeNativePreview({ env, probe });
  stdout.write(`${JSON.stringify(diagnostics, null, 2)}\n`);
  return diagnostics.ok ? 0 : 1;
}

/** Whether this module is the process entry point, as in the MCP server. */
function isDirectInvocation(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (typeof argv1 !== "string" || argv1.length === 0) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  process.exitCode = await nativePreviewDiagnosticsCli();
}
