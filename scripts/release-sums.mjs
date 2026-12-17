#!/usr/bin/env node
// Write the one SHA256SUMS file shared by both release archives.
//
//   node scripts/release-sums.mjs --dir runs/release --version 0.1.0
//   node scripts/release-sums.mjs --dir runs/release --version 0.1.0 --check
//
// The portable ZIP and the static web ZIP carry the same version and are
// published together, so they share one checksum file. Names are fixed here
// instead of globbed, so a missing artifact fails the run rather than silently
// publishing a partial set. Output is the `sha256sum` format, sorted by name.

import { createHash } from "node:crypto";
import { readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SUMS_NAME = "SHA256SUMS";

/** The two artifacts every release publishes. */
export function releaseArtifacts(version) {
  return [`avengine-animator-portable-v${version}.zip`, `avengine-animator-web-v${version}.zip`];
}

/** Parse `--flag value` pairs used by this script. */
export function parseArgs(argv) {
  const options = { dir: null, version: null, check: false, force: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[index];
    };
    switch (arg) {
      case "--dir":
        options.dir = path.resolve(next());
        break;
      case "--version":
        options.version = next().replace(/^v/, "");
        break;
      case "--check":
        options.check = true;
        break;
      case "--force":
        options.force = true;
        break;
      case "-h":
      case "--help":
        options.help = true;
        break;
      default:
        throw new Error(`unknown option ${arg}`);
    }
  }
  return options;
}

async function sha256File(absPath) {
  return createHash("sha256").update(await readFile(absPath)).digest("hex");
}

/** The exact SHA256SUMS text for one directory and version. */
export async function checksumText(dir, version) {
  const lines = [];
  for (const name of releaseArtifacts(version)) {
    const absPath = path.join(dir, name);
    const info = await stat(absPath).catch(() => null);
    if (info === null || !info.isFile()) {
      throw new Error(`missing release artifact ${absPath}; pack both ZIPs before writing ${SUMS_NAME}`);
    }
    lines.push(`${await sha256File(absPath)}  ${name}`);
  }
  return `${lines.sort().join("\n")}\n`;
}

export const USAGE = `Usage: node scripts/release-sums.mjs --dir <release-dir> --version <x.y.z> [--check] [--force]

Writes SHA256SUMS with the two versioned archives every release publishes:
  avengine-animator-portable-v<version>.zip
  avengine-animator-web-v<version>.zip

Options:
  --dir <dir>       directory holding both ZIPs
  --version <x.y.z> release version, with or without a leading v
  --check           compare the existing SHA256SUMS instead of writing it
  --force           overwrite an existing SHA256SUMS
  -h, --help        show this help
`;

export async function main(argv = process.argv.slice(2), deps = {}) {
  const { stdout = process.stdout, stderr = process.stderr } = deps;
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    stderr.write(`[release-sums] ${error.message}\n`);
    return 1;
  }
  if (options.help) {
    stdout.write(USAGE);
    return 0;
  }
  if (options.dir === null || options.version === null) {
    stderr.write(USAGE);
    return 1;
  }
  const target = path.join(options.dir, SUMS_NAME);
  let expected;
  try {
    expected = await checksumText(options.dir, options.version);
  } catch (error) {
    stderr.write(`[release-sums] ${error.message}\n`);
    return 1;
  }
  if (options.check) {
    const actual = await readFile(target, "utf8").catch(() => null);
    if (actual !== expected) {
      stderr.write(`[release-sums] ${target} does not match the artifacts\n`);
      return 1;
    }
    stdout.write(`[release-sums] ${SUMS_NAME} verified for v${options.version}\n`);
    return 0;
  }
  if (!options.force && (await stat(target).catch(() => null)) !== null) {
    stderr.write(`[release-sums] ${target} already exists; pass --force to overwrite it\n`);
    return 1;
  }
  await writeFile(target, expected);
  stdout.write(`[release-sums] ${target}\n${expected}`);
  return 0;
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then((code) => {
    process.exitCode = code;
  });
}
