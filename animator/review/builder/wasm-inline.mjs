// Inline wasm-bindgen ("--target web") glue for the offline Review Player.
//
// The generated player runs as one classic inline script under a strict CSP
// (`script-src 'unsafe-inline' 'wasm-unsafe-eval'`, no `'unsafe-eval'`, no
// `connect-src`). ES modules cannot be imported from `file://` with inline
// glue, `new Function` is blocked and the default wasm-bindgen initializer
// fetches a sibling `.wasm` file. This module therefore turns each web glue
// module into a self-contained factory that is evaluated as ordinary inline
// script code, receives the explicit wasm bytes from a deck payload and
// instantiates them synchronously through `initSync` after an async
// `WebAssembly.compile`. No fetch, no workers and no external files are used.
//
// The transform is deliberately narrow and checks the result: only top-level
// `export` declarations and the final `export { ... }` list emitted by
// wasm-bindgen are rewritten. Anything else that still looks like module
// syntax is rejected instead of silently producing a broken factory.

export const RUNTIME_GLOBAL = "ReviewPlayerRuntime";
export const DEFAULT_BASE_URL = "file:///review-player/";

const IDENTIFIER = "[A-Za-z_$][\\w$]*";

/** Whether `source` looks like wasm-bindgen `--target web` glue. */
export function isWasmBindgenGlue(source) {
  return (
    typeof source === "string" &&
    /\binitSync\b/.test(source) &&
    new RegExp(`^export\\s+(?:class|function|const|let|var)\\s+${IDENTIFIER}`, "m").test(source)
  );
}

function normalizeKey(key, label) {
  if (typeof key !== "string" || key.length === 0) {
    throw new TypeError(`${label}: factory key must be a non-empty string`);
  }
  if (key.length > 200 || /[\u0000-\u001f]/.test(key)) {
    throw new TypeError(`${label}: factory key contains control characters`);
  }
  return key;
}

function escapeInlineScript(source) {
  // Keep the generated source safe inside one inline <script> element. In JS
  // strings and regular expressions `<\/script` is identical to `</script`;
  // the sequence has no other valid meaning in generated glue.
  return source.replace(/<\/script/gi, "<\\/script");
}

function rewriteExports(source) {
  const returned = [];
  const seen = new Set();
  const add = (alias, local) => {
    if (alias === "default") return;
    if (!new RegExp(`^${IDENTIFIER}$`).test(alias) || !new RegExp(`^${IDENTIFIER}$`).test(local)) {
      throw new TypeError(`wasm glue: unsupported export name ${JSON.stringify(alias)}`);
    }
    if (seen.has(alias)) return;
    seen.add(alias);
    returned.push([alias, local]);
  };

  let text = source;

  // Top-level declaration exports: `export class X`, `export function f`,
  // `export async function f`, `export const c = ...`.
  const declaration = new RegExp(
    `^export\\s+((?:async\\s+)?(?:class|function|const|let|var))\\s+(${IDENTIFIER})`,
    "gm",
  );
  text = text.replace(declaration, (_match, kind, name) => {
    add(name, name);
    return `${kind} ${name}`;
  });

  // Final binding list: `export { initSync, __wbg_init as default };`.
  text = text.replace(/^export\s*\{([^}]*)\}\s*;?/gm, (_match, list) => {
    for (const rawEntry of list.split(",")) {
      const entry = rawEntry.trim();
      if (!entry) continue;
      const parts = entry.split(/\s+as\s+/);
      const local = parts[0].trim();
      const alias = (parts[1] ?? parts[0]).trim();
      add(alias, local);
    }
    return "";
  });

  if (/^\s*(?:export|import)\b/m.test(text)) {
    const line = text.match(/^\s*(?:export|import)\b.*$/m)?.[0]?.trim() ?? "";
    throw new TypeError(`wasm glue: unsupported module syntax left after transform: ${line.slice(0, 120)}`);
  }

  // `initSync` is needed internally by the factory even if the glue's export
  // list did not expose it. Do not add it to the returned object unless the
  // glue itself exported it.
  return { text, returned };
}

function factoryBody(glueText, returned) {
  const entries = returned.map(([alias, local]) => `${JSON.stringify(alias)}: ${local}`).join(", ");
  return `async function (wasmBytes) {
"use strict";
${glueText}
let __reviewBytes;
if (wasmBytes instanceof Uint8Array) {
  __reviewBytes = wasmBytes;
} else if (wasmBytes instanceof ArrayBuffer) {
  __reviewBytes = new Uint8Array(wasmBytes);
} else if (ArrayBuffer.isView(wasmBytes)) {
  __reviewBytes = new Uint8Array(wasmBytes.buffer, wasmBytes.byteOffset, wasmBytes.byteLength);
} else {
  throw new TypeError("wasm bytes must be a Uint8Array or ArrayBuffer");
}
if (typeof WebAssembly !== "object" || typeof WebAssembly.compile !== "function") {
  throw new Error("WebAssembly.compile is unavailable");
}
const __reviewModule = await WebAssembly.compile(__reviewBytes);
initSync({ module: __reviewModule });
return { ${entries} };
}`;
}

function registrationSource({ key, alias, glueText, returned }) {
  const body = factoryBody(glueText, returned);
  const aliases = [];
  if (alias !== undefined && alias !== null) {
    if (Array.isArray(alias)) {
      for (const item of alias) aliases.push(normalizeKey(item, "wasm glue alias"));
    } else {
      aliases.push(normalizeKey(alias, "wasm glue alias"));
    }
  }
  const lines = [
    `(function (global) {`,
    `"use strict";`,
    `var runtime = global.${RUNTIME_GLOBAL} = global.${RUNTIME_GLOBAL} || {};`,
    `var factories = runtime.factories = runtime.factories || Object.create(null);`,
    `var factory = ${body};`,
    `factories[${JSON.stringify(key)}] = factory;`,
  ];
  for (const item of aliases) {
    if (item !== key) lines.push(`factories[${JSON.stringify(item)}] = factory;`);
  }
  lines.push(`})(typeof globalThis !== "undefined" ? globalThis : self);`);
  return escapeInlineScript(lines.join("\n"));
}

/**
 * Transform one wasm-bindgen web glue module into classic-script JS that
 * registers `globalThis.ReviewPlayerRuntime.factories[key]`.
 *
 * @param {string} glueSource
 * @param {{key?: string, alias?: string | string[], baseUrl?: string, label?: string}} [options]
 * @returns {string} classic JS source (no <script> tag)
 */
export function transformWasmGlue(glueSource, options = {}) {
  if (typeof glueSource !== "string" || glueSource.trim().length === 0) {
    throw new TypeError("wasm glue source must be a non-empty string");
  }
  const label = options.label ?? "wasm glue";
  if (!isWasmBindgenGlue(glueSource)) {
    throw new TypeError(`${label}: source does not look like wasm-bindgen --target web glue`);
  }
  const key = normalizeKey(options.key ?? "default", label);
  let alias = options.alias;
  if (alias !== undefined && alias !== null) {
    const list = Array.isArray(alias) ? alias : [alias];
    for (const item of list) normalizeKey(item, label);
    alias = list.length === 0 ? undefined : list;
  }
  const baseUrl =
    typeof options.baseUrl === "string" && options.baseUrl.length > 0
      ? options.baseUrl
      : DEFAULT_BASE_URL;

  let text = glueSource.replace(/\r\n?/g, "\n");
  text = text.replace(/import\.meta\.url/g, JSON.stringify(baseUrl));
  text = text.replace(/import\.meta/g, JSON.stringify({ url: baseUrl }));
  // The default fetch-based initializer is never called (the factory calls
  // initSync with explicit bytes), so no network request is ever issued.
  const { text: rewritten, returned } = rewriteExports(text);
  if (!/\bfunction\s+initSync\b/.test(rewritten)) {
    throw new TypeError(`${label}: glue has no initSync initializer`);
  }
  if (returned.length === 0) {
    throw new TypeError(`${label}: glue exports no symbols`);
  }
  return registrationSource({ key, alias, glueText: rewritten, returned });
}

function collectEntries(entries) {
  const list = [];
  const push = (entry, role) => {
    if (entry === undefined || entry === null) return;
    if (Array.isArray(entry)) {
      for (const item of entry) push(item, role);
      return;
    }
    if (typeof entry === "string") {
      if (!role) throw new TypeError("runtime glue string entries need a role");
      list.push({ key: role, alias: role, glueSource: entry, label: role });
      return;
    }
    if (typeof entry !== "object") throw new TypeError("runtime glue entry must be an object");
    const glueSource = entry.glueSource ?? entry.glue ?? entry.source;
    if (typeof glueSource !== "string") {
      throw new TypeError("runtime glue entry needs glueSource (glue source text)");
    }
    const entryRole = entry.role ?? role;
    let key = entry.key;
    if (key === undefined) {
      if (typeof entry.id === "string" && entry.id.length > 0) key = entry.id;
      else if (entryRole === "adapter" || entryRole === "renderer") key = entryRole;
      else key = "";
    }
    normalizeKey(key, "runtime glue entry");
    let alias = entry.alias;
    if (alias === undefined && (entryRole === "adapter" || entryRole === "renderer") && entryRole !== key) {
      alias = entryRole;
    }
    const label = entry.label ?? `${entryRole ?? "glue"}:${key}`;
    list.push({ key, alias, glueSource, baseUrl: entry.baseUrl, label });
  };

  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const role =
        entry && typeof entry === "object"
          ? entry.role === "adapter" || entry.role === "renderer"
            ? entry.role
            : undefined
          : undefined;
      push(entry, role);
    }
  } else if (entries && typeof entries === "object") {
    push(entries.adapter, "adapter");
    push(entries.renderer, "renderer");
    push(entries.packages, undefined);
  } else {
    throw new TypeError("runtime glue entries are required");
  }
  if (list.length === 0) throw new TypeError("runtime glue has no packages to inline");
  const seen = new Set();
  for (const item of list) {
    if (seen.has(item.key)) throw new TypeError(`duplicate runtime glue key ${JSON.stringify(item.key)}`);
    seen.add(item.key);
  }
  return list;
}

/**
 * Build the classic inline runtime source that registers every wasm-bindgen
 * glue factory needed by an interactive deck. Returns raw JS source (no
 * `<script>` tags), suitable for `assets.runtimeGlue` in the HTML assembler.
 */
export function buildRuntimeScript(entries) {
  const list = collectEntries(entries);
  const parts = list.map((entry) => transformWasmGlue(entry.glueSource, entry));
  return `${parts.join("\n")}\n`;
}

/**
 * Transform one package and expose the exact bytes the builder can place in
 * deck payloads. `script` is raw classic JS source (no `<script>` tag).
 */
export function inlineWasmPackage({ key, alias, glueSource, wasmBytes, baseUrl, label } = {}) {
  if (key === undefined) throw new TypeError("inlineWasmPackage: key is required");
  if (typeof glueSource !== "string") throw new TypeError("inlineWasmPackage: glueSource is required");
  if (!(wasmBytes instanceof Uint8Array)) throw new TypeError("inlineWasmPackage: wasmBytes must be a Uint8Array");
  const script = transformWasmGlue(glueSource, { key, alias, baseUrl, label });
  const glueBytes = new TextEncoder().encode(glueSource);
  return { script, glueBytes, wasmBytes };
}
