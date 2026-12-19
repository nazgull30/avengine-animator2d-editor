// Tokenize what the three-archetype MCP acceptance run actually serialized.
//
//   node --test animator/mcp/tests/acceptance-rigs.mjs
//   node animator/mcp/tests/acceptance-tokens.mjs [--transcript <dir>]
//        [--evidence <dir>] [--commit <path>]
//
// `acceptance-rigs.mjs` writes one JSONL transcript per archetype under
// `runs/acceptance/rigs/transcript/`, one record per tool call with the exact
// JSON-RPC request line and the reply line with base64 image data replaced by a
// placeholder. This script counts those strings with tiktoken's `o200k_base`
// encoding in a temporary environment, adds the counts to the MCP receipt and
// writes its own `tokens.json` and `tokens.md`.
//
// The numbers are a reproducible proxy for text volume, not provider billing:
// no model or paid API ran, so no billed token count exists to compare against.
// Calls, wire bytes and binary payload bytes are reported beside the token
// counts rather than folded into them.

import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createTokenCounter, PROXY_NOTE } from "../../../reference/acceptance/tokenizer.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]) : fallback;
}

const transcriptDir = arg("transcript", join(repo, "runs/acceptance/rigs/transcript"));
const evidenceDir = arg("evidence", join(repo, "runs/acceptance/rigs"));
const commitPath = arg("commit", null);

const sum = (values) => values.reduce((total, value) => total + value, 0);

const files = (await readdir(transcriptDir)).filter((name) => name.endsWith(".jsonl")).sort();
assert.ok(files.length > 0, `no transcripts in ${transcriptDir}; run acceptance-rigs.mjs first`);

const archetypes = {};
const timing = [];
const counter = await createTokenCounter();
try {
  for (const file of files) {
    const archetype = file.replace(/\.jsonl$/, "");
    const records = (await readFile(join(transcriptDir, file), "utf8"))
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
    assert.ok(records.length > 0, `${file} carries calls`);
    const scenes = {};
    const requests = records.map((record) => record.request);
    const responses = records.map((record) => record.response);
    const requestTokens = await counter.count(requests);
    const responseTokens = await counter.count(responses);
    for (const [at, record] of records.entries()) {
      assert.ok(
        Buffer.byteLength(record.request, "utf8") <= record.request_bytes,
        `${record.scene}/${record.tool} request bytes cover the counted text`,
      );
      assert.ok(
        record.response_bytes >= Buffer.byteLength(record.response, "utf8"),
        `${record.scene}/${record.tool} reply bytes are at least the counted text`,
      );
      const scene = (scenes[record.scene] ??= {
        calls: 0,
        request_bytes: 0,
        response_bytes: 0,
        binary_bytes: 0,
        request_tokens: 0,
        response_tokens: 0,
        tools: [],
      });
      scene.calls += 1;
      scene.request_bytes += record.request_bytes;
      scene.response_bytes += record.response_bytes;
      scene.binary_bytes += record.binary_bytes;
      scene.request_tokens += requestTokens[at];
      scene.response_tokens += responseTokens[at];
      scene.tools.push(record.tool);
    }
    const rows = Object.values(scenes);
    archetypes[archetype] = {
      calls: rows.length === 0 ? 0 : sum(rows.map((row) => row.calls)),
      request_bytes: sum(rows.map((row) => row.request_bytes)),
      response_bytes: sum(rows.map((row) => row.response_bytes)),
      binary_bytes: sum(rows.map((row) => row.binary_bytes)),
      request_tokens: sum(rows.map((row) => row.request_tokens)),
      response_tokens: sum(rows.map((row) => row.response_tokens)),
      scenes,
    };
    timing.push(archetype);
  }
} finally {
  await counter.close();
}

for (const archetype of Object.values(archetypes)) {
  archetype.total_tokens = archetype.request_tokens + archetype.response_tokens;
}

const totals = {
  calls: sum(Object.values(archetypes).map((row) => row.calls)),
  request_bytes: sum(Object.values(archetypes).map((row) => row.request_bytes)),
  response_bytes: sum(Object.values(archetypes).map((row) => row.response_bytes)),
  binary_bytes: sum(Object.values(archetypes).map((row) => row.binary_bytes)),
  request_tokens: sum(Object.values(archetypes).map((row) => row.request_tokens)),
  response_tokens: sum(Object.values(archetypes).map((row) => row.response_tokens)),
};
totals.total_tokens = totals.request_tokens + totals.response_tokens;

const result = {
  scope:
    "three-archetype authoring acceptance over the standalone MCP stdio server: " +
    "serialized JSON-RPC request and response text",
  generated_by: "node animator/mcp/tests/acceptance-tokens.mjs",
  encoder: counter.encoder,
  tokenizer: counter.tokenizer,
  method: PROXY_NOTE,
  binary_policy: "base64 image data is replaced with a placeholder before counting and reported as binary bytes",
  path_policy: "the per-session temporary project folder is replaced with <project> before counting so repeated runs tokenize identically",
  archetypes,
  total: totals,
};

await mkdir(evidenceDir, { recursive: true });
await writeFile(join(evidenceDir, "tokens.json"), `${JSON.stringify(result, null, 2)}\n`);

const sceneRows = timing.flatMap((archetype) =>
  Object.entries(archetypes[archetype].scenes).map(([scene, row]) =>
    [
      `| ${archetype} | ${scene.replace(`${archetype}/`, "")} | ${row.calls} |`,
      `${row.request_bytes} | ${row.response_bytes} | ${row.binary_bytes} |`,
      `${row.request_tokens} | ${row.response_tokens} | ${row.request_tokens + row.response_tokens} |`,
    ].join(" "),
  ),
);

const receipt = `# Token proxy for the three-archetype authoring pair

Generated by \`node animator/mcp/tests/acceptance-tokens.mjs\` from the JSONL
transcript \`acceptance-rigs.mjs\` wrote beside its MCP receipt. The counts are
${PROXY_NOTE}.

| Archetype | Scene | Calls | Request bytes | Response bytes | Binary bytes | Request tokens | Response tokens | Total tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${sceneRows.join("\n")}
| **total** | | **${totals.calls}** | **${totals.request_bytes}** | **${totals.response_bytes}** | **${totals.binary_bytes}** | **${totals.request_tokens}** | **${totals.response_tokens}** | **${totals.total_tokens}** |

Encoder \`${counter.encoder}\` from \`${counter.tokenizer}\`. Request bytes are the
JSON-RPC lines written to the server's stdin, response bytes the matched stdout
lines, binary bytes the decoded image payloads inside those lines (none in this
run), and the token columns the encoder's reading of the same text with any
base64 data removed. Provider billing is not claimed or estimated.
`;

await writeFile(join(evidenceDir, "tokens.md"), receipt);

const mcpPath = join(evidenceDir, "mcp.json");
const machine = JSON.parse(await readFile(mcpPath, "utf8"));
for (const [archetype, row] of Object.entries(archetypes)) {
  assert.ok(machine[archetype], `${mcpPath} lists ${archetype}`);
  machine[archetype].measured = {
    ...machine[archetype].measured,
    request_bytes: row.request_bytes,
    response_bytes: row.response_bytes,
    binary_bytes: row.binary_bytes,
    billed_tokens: null,
    token_proxy: {
      encoder: counter.encoder,
      tokenizer: counter.tokenizer,
      method: PROXY_NOTE,
      request_tokens: row.request_tokens,
      response_tokens: row.response_tokens,
      total_tokens: row.total_tokens,
    },
    token_method:
      "no provider is observable in a tool-only run; token_proxy is a reproducible " +
      "tiktoken o200k_base reading of the serialized request and response text, not billing",
  };
}
machine.token_proxy = {
  encoder: counter.encoder,
  tokenizer: counter.tokenizer,
  method: PROXY_NOTE,
  ...totals,
};
await writeFile(mcpPath, `${JSON.stringify(machine, null, 2)}\n`);

if (commitPath) {
  await mkdir(dirname(commitPath), { recursive: true });
  await writeFile(commitPath, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`committed: ${commitPath}`);
}
console.log(`receipt: ${join(evidenceDir, "tokens.md")}`);
console.log(
  `${totals.calls} calls, ${totals.request_bytes + totals.response_bytes} wire bytes, ` +
    `${totals.binary_bytes} binary bytes, ${totals.total_tokens} ${counter.encoder} tokens`,
);
