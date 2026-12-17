// Checks for the shared release checksum file.
//
//   node --test scripts/release-sums.test.mjs

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { SUMS_NAME, checksumText, main, releaseArtifacts } from "./release-sums.mjs";

const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const VERSION = "0.2.0";

async function fixture() {
  const dir = await mkdtemp(path.join(TMP_ROOT, "release-sums-"));
  const [portable, web] = releaseArtifacts(VERSION);
  await writeFile(path.join(dir, portable), "portable bytes\n");
  await writeFile(path.join(dir, web), "web bytes\n");
  return { dir, portable, web };
}

test("lists both versioned archives in one SHA256SUMS", async () => {
  const { dir, portable, web } = await fixture();
  try {
    const text = await checksumText(dir, VERSION);
    const lines = text.trim().split("\n");
    assert.equal(lines.length, 2);
    for (const [line, name, body] of [
      [lines[0], portable, "portable bytes\n"],
      [lines[1], web, "web bytes\n"],
    ]) {
      assert.equal(line, `${createHash("sha256").update(body).digest("hex")}  ${name}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("writes once, verifies, and refuses to overwrite silently", async () => {
  const { dir } = await fixture();
  const output = [];
  const deps = { stdout: { write: (chunk) => output.push(chunk) }, stderr: { write: (chunk) => output.push(chunk) } };
  try {
    assert.equal(await main(["--dir", dir, "--version", `v${VERSION}`], deps), 0);
    const sums = await readFile(path.join(dir, SUMS_NAME), "utf8");
    assert.equal(sums, await checksumText(dir, VERSION));
    const before = output.length;
    assert.equal(await main(["--dir", dir, "--version", VERSION], deps), 1);
    assert.match(output.slice(before).join(""), /already exists/);
    assert.equal(await main(["--dir", dir, "--version", VERSION, "--check"], deps), 0);
    await writeFile(path.join(dir, releaseArtifacts(VERSION)[1]), "changed bytes\n");
    assert.equal(await main(["--dir", dir, "--version", VERSION, "--check"], deps), 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fails when one archive is missing", async () => {
  const { dir, web } = await fixture();
  try {
    await rm(path.join(dir, web));
    await assert.rejects(() => checksumText(dir, VERSION), /missing release artifact/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
