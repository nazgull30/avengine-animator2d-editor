// Reproducible tokenizer proxy for the acceptance receipts.
//
// The acceptance pair records what it actually serialized: stdio JSON-RPC lines
// in the MCP half and same-origin HTTP request and response text in the browser
// half. Neither half starts a model or a paid API, so no provider token count is
// observable. This module counts those serialized strings with a named, public
// tokenizer (`tiktoken`, `o200k_base` encoding) and nothing else, so the number
// is a reproducible proxy for text volume, not billing.
//
// The tokenizer runs from a temporary environment: an existing interpreter that
// already has `tiktoken` is reused through `AVENGINE_TIKTOKEN_PYTHON`, and
// otherwise a throwaway virtual environment is created under the OS temp folder,
// the encoding data is cached inside it, and both are removed by `close()`.
// Only the tokenizer's own vocabulary file is downloaded; no measured payload
// leaves the machine and no secret is read.

import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ENCODER = "o200k_base";

/** Sentence that every receipt repeats beside a token count. */
export const PROXY_NOTE =
  "tiktoken o200k_base over the serialized text with binary payloads and " +
  "per-session temporary paths replaced by placeholders; a reproducible proxy " +
  "for text volume, not provider billing";

const PROBE = [
  "import tiktoken",
  "encoding = tiktoken.get_encoding('o200k_base')",
  "print(tiktoken.__version__)",
].join("\n");

const COUNT = [
  "import json, sys",
  "import tiktoken",
  "encoding = tiktoken.get_encoding('o200k_base')",
  "for line in sys.stdin:",
  "    line = line.strip()",
  "    if not line:",
  "        continue",
  "    print(len(encoding.encode(json.loads(line), disallowed_special=())))",
].join("\n");

/** Run one short probe and return its stdout, or null when it cannot. */
function probe(python, env) {
  const run = spawnSync(python, ["-c", PROBE], { encoding: "utf8", env });
  if (run.status !== 0) return null;
  return (run.stdout ?? "").trim() || "unknown";
}

function pythonEnv(root) {
  return { ...process.env, TIKTOKEN_CACHE_DIR: join(root, "tiktoken-cache") };
}

/**
 * Resolve an interpreter with `tiktoken`, provisioning a temporary one when the
 * machine only has a plain `python3`.
 */
async function resolvePython() {
  const requested = process.env.AVENGINE_TIKTOKEN_PYTHON;
  if (requested) {
    const version = probe(requested, process.env);
    if (!version) {
      throw new Error(`${requested} cannot import tiktoken; install it or unset AVENGINE_TIKTOKEN_PYTHON`);
    }
    return { python: requested, version, root: null, temporary: false };
  }
  const system = process.env.PYTHON ?? "python3";
  const systemVersion = probe(system, process.env);
  if (systemVersion) {
    return { python: system, version: systemVersion, root: null, temporary: false };
  }
  const root = await mkdtemp(join(tmpdir(), "animator-token-proxy-"));
  const env = pythonEnv(root);
  const venv = join(root, "venv");
  const made = spawnSync(system, ["-m", "venv", venv], { encoding: "utf8", env });
  if (made.status !== 0) {
    await rm(root, { recursive: true, force: true });
    throw new Error(`cannot create a temporary virtual environment: ${made.stderr}`);
  }
  const python = join(venv, "bin", "python");
  const installed = spawnSync(python, ["-m", "pip", "install", "--quiet", "tiktoken"], {
    encoding: "utf8",
    env,
  });
  if (installed.status !== 0) {
    await rm(root, { recursive: true, force: true });
    throw new Error(`cannot install tiktoken in the temporary environment: ${installed.stderr}`);
  }
  const version = probe(python, env);
  if (!version) {
    await rm(root, { recursive: true, force: true });
    throw new Error("the temporary environment cannot import tiktoken after installing it");
  }
  return { python, version, root, temporary: true };
}

/**
 * Open one reusable counter.
 *
 * `count(texts)` accepts an array of strings and returns their token counts in
 * the same order. `close()` removes a provisioned temporary environment.
 */
export async function createTokenCounter() {
  const resolved = await resolvePython();
  const env = resolved.root ? pythonEnv(resolved.root) : process.env;
  const count = (texts) =>
    new Promise((resolveCount, rejectCount) => {
      if (texts.length === 0) return resolveCount([]);
      const child = spawn(resolved.python, ["-c", COUNT], { env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        out += chunk;
      });
      child.stderr.on("data", (chunk) => {
        err += chunk;
      });
      child.on("error", rejectCount);
      child.on("exit", (code) => {
        if (code !== 0) {
          rejectCount(new Error(`tiktoken counter exited ${code}: ${err}`));
          return;
        }
        resolveCount(out.split("\n").filter((line) => line.trim()).map(Number));
      });
      for (const text of texts) child.stdin.write(`${JSON.stringify(text)}\n`);
      child.stdin.end();
    });
  return {
    encoder: ENCODER,
    tokenizer: `tiktoken ${resolved.version}`,
    method: PROXY_NOTE,
    temporary: resolved.temporary,
    count,
    async close() {
      if (resolved.root) await rm(resolved.root, { recursive: true, force: true });
    },
  };
}
