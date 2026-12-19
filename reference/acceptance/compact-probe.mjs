// Compare the three-archetype MCP acceptance run with a compact reading.
//
//   node animator/mcp/tests/acceptance-rigs.mjs
//   node reference/acceptance/compact-probe.mjs [--transcript <dir>]
//        [--fixtures <dir>] [--saved <dir>] [--evidence <dir>] [--commit <path>]
//
// `acceptance-rigs.mjs` writes one JSONL transcript per archetype with the exact
// request and response line of every tool call. This probe replays those calls
// through the real standalone server on private copies of the same fixtures and
// counts the replies under three readings:
//
//   full    - the transcript's own arguments, the exhaustive check;
//   summary - `animator_inspect` asks for `summary` instead of `snapshot`;
//   compact - the summary reading plus `animator_sample` filtered with
//             `nodes: [<moving bone>]` in the author scene only.
//
// The full column is a replay fidelity check: it must reproduce the committed
// `token-proxy.json` response total, so the denominators are verified against a
// reading the transcript already carries rather than trusted. The compact
// column is what an agent pays when it reads the bounded summary and the one
// node it edited instead of every node, and it is a text-volume proxy, not
// provider billing. Requests are counted separately so the response saving is
// not confused with the total including request text.

import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { openMcpServer } from "../../animator/mcp/tests/stdio-client.mjs";
import { createTokenCounter, PROXY_NOTE } from "./tokenizer.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]) : fallback;
}

const transcriptDir = arg("transcript", join(repo, "runs/acceptance/rigs/transcript"));
const fixturesDir = arg("fixtures", join(repo, "runs/acceptance/fixtures"));
const savedDir = arg("saved", join(repo, "runs/acceptance/rigs/saved"));
const evidenceDir = arg("evidence", join(repo, "runs/acceptance/rigs"));
const commitPath = arg("commit", join(here, "compact-probe.json"));
const archetypes = ["biped", "nonhuman", "mechanical"];
const sum = (values) => values.reduce((total, value) => total + value, 0);

/** The fixture copy each scene opens with; `reopen` reads the saved output. */
function sourceFor(scene, archetype) {
  const name = scene.split("/")[1];
  if (name === "reopen") return join(savedDir, archetype);
  if (name === "packed") return join(fixturesDir, `${archetype}-packed`);
  return join(fixturesDir, archetype);
}

/** The summary variant replaces one inspect mode and nothing else. */
function summaryArgs(tool, args) {
  return tool === "animator_inspect" && args.mode === "snapshot"
    ? { ...args, mode: "summary" }
    : args;
}

/** The compact variant also narrows the author scene's samples to one node. */
function compactArgs(tool, args, moving, scene) {
  const bounded = summaryArgs(tool, args);
  return scene.endsWith("/author") && tool === "animator_sample" && bounded.nodes == null
    ? { ...bounded, nodes: [moving] }
    : bounded;
}

const VARIANTS = {
  full: (tool, args) => args,
  summary: summaryArgs,
  compact: compactArgs,
};

/** Replay one scene group on a private copy and return its exact wire lines. */
async function replay(records, archetype, moving, transform) {
  const root = await mkdtemp(join(tmpdir(), "animator-compact-probe-"));
  await cp(sourceFor(records[0].scene, archetype), root, { recursive: true });
  const server = await openMcpServer({ env: { AVENGINE_ANIMATOR_MCP_PROJECT_ROOT: root } });
  const requests = [];
  const responses = [];
  try {
    for (const record of records) {
      const args = transform(
        record.tool,
        { ...JSON.parse(record.request).params.arguments },
        moving,
        record.scene,
      );
      const wire = await server.callWire(record.tool, args);
      requests.push(wire.request.split(root).join("<project>"));
      responses.push(
        wire.response
          .replace(/"data":"[A-Za-z0-9+/=]{32,}"/g, '"data":"<binary>"')
          .split(root)
          .join("<project>"),
      );
    }
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
  return { requests, responses };
}

const counter = await createTokenCounter();
const readings = {};
const scenes = {};
try {
  for (const archetype of archetypes) {
    const records = (await readFile(join(transcriptDir, `${archetype}.jsonl`), "utf8"))
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
    const groups = [];
    for (const record of records) {
      const last = groups.at(-1);
      if (last && last[0].scene === record.scene) last.push(record);
      else groups.push([record]);
    }
    const expected = JSON.parse(await readFile(join(fixturesDir, "expected.json"), "utf8"));
    const moving = expected[archetype].moving;
    for (const [variant, transform] of Object.entries(VARIANTS)) {
      const row = (readings[variant] ??= {
        calls: 0,
        request_bytes: 0,
        response_bytes: 0,
        binary_bytes: 0,
        request_tokens: 0,
        response_tokens: 0,
      });
      for (const group of groups) {
        const { requests, responses } = await replay(group, archetype, moving, transform);
        const requestTokens = await counter.count(requests);
        const responseTokens = await counter.count(responses);
        const scene = group[0].scene;
        row.calls += requests.length;
        row.request_bytes += sum(requests.map((line) => Buffer.byteLength(line, "utf8")));
        row.response_bytes += sum(responses.map((line) => Buffer.byteLength(line, "utf8")));
        row.request_tokens += sum(requestTokens);
        row.response_tokens += sum(responseTokens);
        (scenes[scene] ??= {})[variant] = sum(responseTokens);
      }
    }
  }
} finally {
  await counter.close();
}

for (const row of Object.values(readings)) row.total_tokens = row.request_tokens + row.response_tokens;

const full = readings.full;
const compact = readings.compact;
const summary = readings.summary;
// The transcript's committed proxy is the independent denominator for the
// full replay; a mismatch means the replay or the fixtures drifted.
const committed = JSON.parse(await readFile(join(here, "token-proxy.json"), "utf8"));
assert.equal(
  full.response_tokens,
  committed.total.response_tokens,
  "the full replay reproduces the committed response total",
);
assert.equal(full.calls, committed.total.calls, "the full replay issues the committed calls");
assert.equal(
  full.request_tokens,
  committed.total.request_tokens,
  "the full replay reproduces the committed request total",
);

const saved = {
  scope:
    "three-archetype authoring acceptance, 18 scenes, replayed under the full, " +
    "summary and compact readings over the standalone MCP stdio server",
  generated_by: "node reference/acceptance/compact-probe.mjs",
  encoder: counter.encoder,
  tokenizer: counter.tokenizer,
  method: PROXY_NOTE,
  byte_policy:
    "request and response bytes are UTF-8 lengths of the replayed lines after the " +
    "per-session project path and base64 image data are replaced by placeholders, so " +
    "they are stable across runs and may sit a few bytes under the raw wire lengths",
  replay:
    "every recorded tools/call is reissued in order on a private fixture copy; " +
    "the full reading must match token-proxy.json before the others are reported",
  variants: {
    full: "the transcript's own arguments, the exhaustive acceptance reading",
    summary: "animator_inspect summary instead of snapshot; every other call unchanged",
    compact:
      "summary reading plus animator_sample nodes: [<moving bone>] in the author scene only",
  },
  readings,
  scenes,
  savings: {
    response_tokens: full.response_tokens - compact.response_tokens,
    response_ratio: Number((1 - compact.response_tokens / full.response_tokens).toFixed(4)),
    total_tokens: full.total_tokens - compact.total_tokens,
    total_ratio: Number((1 - compact.total_tokens / full.total_tokens).toFixed(4)),
  },
  coverage:
    "summary drops per-node local/world matrices and attachment geometry, so hierarchy " +
    "and slot assertions still pass but pose, rest-pose and cross-bone checks do not; " +
    "single-node author samples drop the other nodes, so the edited channel is still " +
    "checked while whole-rig motion and constraint checks are not",
};

await writeFile(join(evidenceDir, "compact-probe.json"), `${JSON.stringify(saved, null, 2)}\n`);
await writeFile(commitPath, `${JSON.stringify(saved, null, 2)}\n`);
console.log(
  `${full.calls} calls; full ${full.response_tokens} response / ${full.total_tokens} total, ` +
    `summary ${summary.response_tokens}, compact ${compact.response_tokens} ` +
    `${counter.encoder} tokens`,
);
