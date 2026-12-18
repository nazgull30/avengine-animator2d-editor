// Transpile the editor's TypeScript modules for a Node or browser check.
//
// The checks import the real source instead of a copy. Each requested module is
// transpiled with the editor's own TypeScript and written under a temporary
// directory that mirrors `src/`, with relative specifiers extended to `.mjs` so
// Node and the browser resolve them the same way a bundler would. Nothing is
// written inside the checkout.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const typescript = require("typescript");

const RELATIVE = /(\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"']+)["']/g;

function publicSpecifier(specifier) {
  if (specifier.endsWith(".mjs")) return specifier;
  return `${specifier.replace(/\.tsx?$/, "")}.mjs`;
}

/**
 * Transpile `files` (paths relative to `editor`) into `outDir/src/...`.
 *
 * Returns the map from source path to its written module path.
 */
export async function compileModules(editor, outDir, files) {
  const written = new Map();
  for (const file of files) {
    const source = await readFile(join(editor, file), "utf8");
    const output = typescript.transpileModule(source, {
      fileName: file,
      compilerOptions: {
        target: typescript.ScriptTarget.ES2022,
        module: typescript.ModuleKind.ESNext,
      },
    }).outputText;
    const rewritten = output.replace(
      RELATIVE,
      (_match, lead, specifier) => `${lead}"${publicSpecifier(specifier)}"`,
    );
    const target = join(outDir, file.replace(/\.tsx?$/, ".mjs"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, rewritten);
    written.set(file, target);
  }
  return written;
}
