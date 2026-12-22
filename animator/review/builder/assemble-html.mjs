import { reviewError } from "../core/errors.mjs";
import { DEFAULT_REVIEW_LIMITS } from "../core/limits.mjs";
import { validateDeck } from "../core/format.mjs";
import { scriptSafeJson } from "../core/safe-json.mjs";
import { bytesToBase64, bytesToBase64Async } from "../core/base64.mjs";
import { sha256Hex, sha256HexAsync } from "../core/sha256.mjs";

const STYLE_MARKER = "<!--REVIEW_STYLE-->";
const DATA_MARKER = "<!--REVIEW_DATA-->";
const SCRIPT_MARKER = "<!--REVIEW_SCRIPT-->";

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function bad(message, details = {}) {
  throw reviewError("invalid_argument", message, details);
}

function countOccurrences(text, needle) {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(needle, index);
    if (found === -1) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

function replaceMarker(html, marker, content, name) {
  const count = countOccurrences(html, marker);
  if (count !== 1) {
    throw reviewError("invalid_deck", `Shell must contain exactly one ${name} marker (${marker}), found ${count}`, {
      marker,
      count,
    });
  }
  return html.replace(marker, () => content);
}

function requireSource(value, path, forbiddenTag) {
  if (typeof value !== "string" || value.trim() === "") bad(`${path} must be a non-empty script source string`, { path });
  if (forbiddenTag && new RegExp(`</${forbiddenTag}`, "i").test(value)) {
    bad(`${path} must not contain a closing </${forbiddenTag}> sequence`, { path });
  }
  return value;
}

export function assembleReviewHtml({ deck, payloads, assets, limits = DEFAULT_REVIEW_LIMITS, progress } = {}) {
  const validated = validateDeck(deck, { limits });

  if (!Array.isArray(payloads)) bad("payloads must be an array");
  if (payloads.length !== validated.payloads.length) {
    bad("payloads must match deck.payloads exactly", {
      expected: validated.payloads.length,
      actual: payloads.length,
    });
  }
  const payloadById = new Map();
  for (let index = 0; index < payloads.length; index += 1) {
    const record = payloads[index];
    if (!isPlainObject(record)) bad(`payloads[${index}] must be an object`, { path: `payloads[${index}]` });
    if (typeof record.id !== "string") bad(`payloads[${index}].id must be a string`, { path: `payloads[${index}].id` });
    if (payloadById.has(record.id)) bad(`Duplicate payload record: ${record.id}`, { id: record.id });
    if (!(record.bytes instanceof Uint8Array)) bad(`payloads[${index}].bytes must be a Uint8Array`, { path: `payloads[${index}].bytes` });
    payloadById.set(record.id, record);
  }
  const orderedPayloads = [];
  const documentProjects = new Map();
  for (const project of validated.projects) {
    documentProjects.set(project.document.payload, project);
  }
  for (const meta of validated.payloads) {
    const record = payloadById.get(meta.id);
    if (!record) bad(`Payload "${meta.id}" is missing from payloads`, { id: meta.id });
    if (record.kind !== undefined && record.kind !== meta.kind) {
      bad(`Payload "${meta.id}" kind mismatch`, { id: meta.id, expected: meta.kind, actual: record.kind });
    }
    if (record.mime !== undefined && record.mime !== meta.mime) {
      bad(`Payload "${meta.id}" mime mismatch`, { id: meta.id, expected: meta.mime, actual: record.mime });
    }
    if (record.bytes.length !== meta.byteLength) {
      bad(`Payload "${meta.id}" byte length mismatch`, { id: meta.id, expected: meta.byteLength, actual: record.bytes.length });
    }
    const digest = sha256Hex(record.bytes);
    if (digest !== meta.sha256) {
      bad(`Payload "${meta.id}" SHA-256 mismatch`, { id: meta.id, expected: meta.sha256, actual: digest });
    }
    const documentProject = documentProjects.get(meta.id);
    if (documentProject && documentProject.source.documentSha256 !== digest) {
      bad(`Document payload "${meta.id}" does not match source SHA-256 for project "${documentProject.id}"`, {
        id: meta.id,
        projectId: documentProject.id,
      });
    }
    orderedPayloads.push({ meta, bytes: record.bytes });
  }
  if (payloadById.size !== orderedPayloads.length) {
    const known = new Set(validated.payloads.map((entry) => entry.id));
    const extra = [...payloadById.keys()].filter((id) => !known.has(id));
    bad("payloads contains entries not referenced by the deck", { extra });
  }

  if (!isPlainObject(assets)) bad("assets must be an object");
  const shell = assets.shell;
  if (typeof shell !== "string" || shell.length === 0) bad("assets.shell must be a non-empty string", { path: "assets.shell" });
  const style = assets.style;
  if (typeof style !== "string" || style.trim() === "") bad("assets.style must be a non-empty string", { path: "assets.style" });
  if (/<\/style/i.test(style)) bad("assets.style must not contain a closing </style> sequence", { path: "assets.style" });

  if (!isPlainObject(assets.scripts)) bad("assets.scripts must be an object");
  if (assets.scripts.gifMode !== undefined) bad("GIF player assets are not supported", { path: "assets.scripts.gifMode" });
  if (assets.encoder !== undefined) bad("GIF encoder assets are not supported", { path: "assets.encoder" });
  const stateScript = requireSource(assets.scripts.state, "assets.scripts.state", "script");
  const wasmScript = requireSource(assets.scripts.wasmMode, "assets.scripts.wasmMode", "script");
  const uiScript = requireSource(assets.scripts.ui, "assets.scripts.ui", "script");
  const bootstrapScript = requireSource(assets.scripts.bootstrap, "assets.scripts.bootstrap", "script");
  if (typeof assets.runtimeGlue !== "string" || assets.runtimeGlue.trim() === "") {
    bad("assets.runtimeGlue must be a non-empty script source string", { path: "assets.runtimeGlue" });
  }
  const runtimeGlueRaw = assets.runtimeGlue.trim();
  let runtimeMarkup = null;
  let scriptBody;
  if (/^<script\b/i.test(runtimeGlueRaw) && /<\/script>\s*$/i.test(runtimeGlueRaw)) {
    const stripped = runtimeGlueRaw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").trim();
    if (stripped !== "") bad("assets.runtimeGlue must contain only complete <script> blocks when it uses script tags", { path: "assets.runtimeGlue" });
    runtimeMarkup = runtimeGlueRaw;
    scriptBody = [stateScript, wasmScript, uiScript, bootstrapScript].join("\n;\n");
  } else {
    if (/<\/script/i.test(runtimeGlueRaw)) bad("assets.runtimeGlue must not contain a closing </script> sequence", { path: "assets.runtimeGlue" });
    scriptBody = [runtimeGlueRaw, stateScript, wasmScript, uiScript, bootstrapScript].join("\n;\n");
  }
  if (/<\/script/i.test(scriptBody)) bad("Combined script must not contain a closing </script> sequence");

  const deckJson = scriptSafeJson(validated);
  const dataParts = [`<script type="application/json" id="review-deck">${deckJson}</script>`];
  const report = typeof progress === "function" ? progress : null;
  let completedPayloads = 0;
  for (const { meta, bytes } of orderedPayloads) {
    dataParts.push(
      `<script type="application/octet-stream" data-payload="${meta.id}" data-kind="${meta.kind}" data-sha256="${meta.sha256}">${bytesToBase64(bytes)}</script>`,
    );
    completedPayloads += 1;
    report?.({
      completed: completedPayloads,
      total: orderedPayloads.length,
      id: meta.id,
      kind: meta.kind,
    });
  }

  let html = shell;
  html = replaceMarker(html, STYLE_MARKER, `<style>${style}</style>`, "style");
  html = replaceMarker(html, DATA_MARKER, dataParts.join("\n"), "data");
  const scriptTag = runtimeMarkup ? `${runtimeMarkup}\n<script>${scriptBody}</script>` : `<script>${scriptBody}</script>`;
  html = replaceMarker(html, SCRIPT_MARKER, scriptTag, "script");

  if (html.includes(STYLE_MARKER) || html.includes(DATA_MARKER) || html.includes(SCRIPT_MARKER)) {
    bad("Shell markers remain after assembly");
  }

  const bytes = new TextEncoder().encode(html);
  if (bytes.length > limits.maxHtmlBytes) {
    throw reviewError("budget_exceeded", "Assembled HTML exceeds the byte budget", {
      byteLength: bytes.length,
      maxHtmlBytes: limits.maxHtmlBytes,
    });
  }
  return {
    html,
    bytes,
    byteLength: bytes.length,
    sha256: sha256Hex(bytes),
    mime: "text/html",
  };
}


function abortError() {
  const error = new Error("Review export aborted");
  error.name = "AbortError";
  return error;
}

function abortCheck(signal) {
  if (signal?.aborted) throw abortError();
}

async function payloadDigestAsync(bytes, digestCache) {
  if (!digestCache) return sha256HexAsync(bytes);
  let pending = digestCache.get(bytes);
  if (pending === undefined) {
    pending = sha256HexAsync(bytes);
    digestCache.set(bytes, pending);
    pending = pending.catch((error) => {
      digestCache.delete(bytes);
      throw error;
    });
    digestCache.set(bytes, pending);
  }
  return await pending;
}

/**
 * Async twin of `assembleReviewHtml` for browser exports. It verifies payloads
 * with WebCrypto when available, reuses digests from `digestCache`, encodes each
 * payload in bounded base64 slices with optional cooperative yields, and checks
 * `signal` between steps. The returned HTML bytes and metadata are identical.
 */
export async function assembleReviewHtmlAsync({
  deck,
  payloads,
  assets,
  limits = DEFAULT_REVIEW_LIMITS,
  progress,
  signal,
  yieldToTask,
  digestCache,
} = {}) {
  abortCheck(signal);
  const validated = validateDeck(deck, { limits });

  if (!Array.isArray(payloads)) bad("payloads must be an array");
  if (payloads.length !== validated.payloads.length) {
    bad("payloads must match deck.payloads exactly", {
      expected: validated.payloads.length,
      actual: payloads.length,
    });
  }
  const payloadById = new Map();
  for (let index = 0; index < payloads.length; index += 1) {
    const record = payloads[index];
    if (!isPlainObject(record)) bad(`payloads[${index}] must be an object`, { path: `payloads[${index}]` });
    if (typeof record.id !== "string") bad(`payloads[${index}].id must be a string`, { path: `payloads[${index}].id` });
    if (payloadById.has(record.id)) bad(`Duplicate payload record: ${record.id}`, { id: record.id });
    if (!(record.bytes instanceof Uint8Array)) bad(`payloads[${index}].bytes must be a Uint8Array`, { path: `payloads[${index}].bytes` });
    payloadById.set(record.id, record);
  }
  const orderedPayloads = [];
  const documentProjects = new Map();
  for (const project of validated.projects) {
    documentProjects.set(project.document.payload, project);
  }
  for (const meta of validated.payloads) {
    abortCheck(signal);
    const record = payloadById.get(meta.id);
    if (!record) bad(`Payload "${meta.id}" is missing from payloads`, { id: meta.id });
    if (record.kind !== undefined && record.kind !== meta.kind) {
      bad(`Payload "${meta.id}" kind mismatch`, { id: meta.id, expected: meta.kind, actual: record.kind });
    }
    if (record.mime !== undefined && record.mime !== meta.mime) {
      bad(`Payload "${meta.id}" mime mismatch`, { id: meta.id, expected: meta.mime, actual: record.mime });
    }
    if (record.bytes.length !== meta.byteLength) {
      bad(`Payload "${meta.id}" byte length mismatch`, { id: meta.id, expected: meta.byteLength, actual: record.bytes.length });
    }
    const digest = await payloadDigestAsync(record.bytes, digestCache);
    abortCheck(signal);
    if (digest !== meta.sha256) {
      bad(`Payload "${meta.id}" SHA-256 mismatch`, { id: meta.id, expected: meta.sha256, actual: digest });
    }
    const documentProject = documentProjects.get(meta.id);
    if (documentProject && documentProject.source.documentSha256 !== digest) {
      bad(`Document payload "${meta.id}" does not match source SHA-256 for project "${documentProject.id}"`, {
        id: meta.id,
        projectId: documentProject.id,
      });
    }
    orderedPayloads.push({ meta, bytes: record.bytes });
  }
  if (payloadById.size !== orderedPayloads.length) {
    const known = new Set(validated.payloads.map((entry) => entry.id));
    const extra = [...payloadById.keys()].filter((id) => !known.has(id));
    bad("payloads contains entries not referenced by the deck", { extra });
  }

  if (!isPlainObject(assets)) bad("assets must be an object");
  const shell = assets.shell;
  if (typeof shell !== "string" || shell.length === 0) bad("assets.shell must be a non-empty string", { path: "assets.shell" });
  const style = assets.style;
  if (typeof style !== "string" || style.trim() === "") bad("assets.style must be a non-empty string", { path: "assets.style" });
  if (/<\/style/i.test(style)) bad("assets.style must not contain a closing </style> sequence", { path: "assets.style" });

  if (!isPlainObject(assets.scripts)) bad("assets.scripts must be an object");
  if (assets.scripts.gifMode !== undefined) bad("GIF player assets are not supported", { path: "assets.scripts.gifMode" });
  if (assets.encoder !== undefined) bad("GIF encoder assets are not supported", { path: "assets.encoder" });
  const stateScript = requireSource(assets.scripts.state, "assets.scripts.state", "script");
  const wasmScript = requireSource(assets.scripts.wasmMode, "assets.scripts.wasmMode", "script");
  const uiScript = requireSource(assets.scripts.ui, "assets.scripts.ui", "script");
  const bootstrapScript = requireSource(assets.scripts.bootstrap, "assets.scripts.bootstrap", "script");
  if (typeof assets.runtimeGlue !== "string" || assets.runtimeGlue.trim() === "") {
    bad("assets.runtimeGlue must be a non-empty script source string", { path: "assets.runtimeGlue" });
  }
  const runtimeGlueRaw = assets.runtimeGlue.trim();
  let runtimeMarkup = null;
  let scriptBody;
  if (/^<script\b/i.test(runtimeGlueRaw) && /<\/script>\s*$/i.test(runtimeGlueRaw)) {
    const stripped = runtimeGlueRaw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").trim();
    if (stripped !== "") bad("assets.runtimeGlue must contain only complete <script> blocks when it uses script tags", { path: "assets.runtimeGlue" });
    runtimeMarkup = runtimeGlueRaw;
    scriptBody = [stateScript, wasmScript, uiScript, bootstrapScript].join("\n;\n");
  } else {
    if (/<\/script/i.test(runtimeGlueRaw)) bad("assets.runtimeGlue must not contain a closing </script> sequence", { path: "assets.runtimeGlue" });
    scriptBody = [runtimeGlueRaw, stateScript, wasmScript, uiScript, bootstrapScript].join("\n;\n");
  }
  if (/<\/script/i.test(scriptBody)) bad("Combined script must not contain a closing </script> sequence");

  const deckJson = scriptSafeJson(validated);
  const dataParts = [`<script type="application/json" id="review-deck">${deckJson}</script>`];
  const report = typeof progress === "function" ? progress : null;
  let completedPayloads = 0;
  for (const { meta, bytes } of orderedPayloads) {
    abortCheck(signal);
    const encoded = await bytesToBase64Async(bytes, { signal, yieldToTask });
    dataParts.push(
      `<script type="application/octet-stream" data-payload="${meta.id}" data-kind="${meta.kind}" data-sha256="${meta.sha256}">${encoded}</script>`,
    );
    completedPayloads += 1;
    await report?.({
      completed: completedPayloads,
      total: orderedPayloads.length,
      id: meta.id,
      kind: meta.kind,
    });
    abortCheck(signal);
  }

  if (typeof yieldToTask === "function") {
    await yieldToTask();
    abortCheck(signal);
  }
  let html = shell;
  html = replaceMarker(html, STYLE_MARKER, `<style>${style}</style>`, "style");
  html = replaceMarker(html, DATA_MARKER, dataParts.join("\n"), "data");
  const scriptTag = runtimeMarkup ? `${runtimeMarkup}\n<script>${scriptBody}</script>` : `<script>${scriptBody}</script>`;
  html = replaceMarker(html, SCRIPT_MARKER, scriptTag, "script");

  if (html.includes(STYLE_MARKER) || html.includes(DATA_MARKER) || html.includes(SCRIPT_MARKER)) {
    bad("Shell markers remain after assembly");
  }

  if (typeof yieldToTask === "function") {
    await yieldToTask();
    abortCheck(signal);
  }
  const bytes = new TextEncoder().encode(html);
  if (bytes.length > limits.maxHtmlBytes) {
    throw reviewError("budget_exceeded", "Assembled HTML exceeds the byte budget", {
      byteLength: bytes.length,
      maxHtmlBytes: limits.maxHtmlBytes,
    });
  }
  const sha256 = await sha256HexAsync(bytes);
  abortCheck(signal);
  return {
    html,
    bytes,
    byteLength: bytes.length,
    sha256,
    mime: "text/html",
  };
}
