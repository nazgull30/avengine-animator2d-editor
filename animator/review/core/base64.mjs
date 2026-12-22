import { reviewError } from "./errors.mjs";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i += 1) LOOKUP[ALPHABET.charCodeAt(i)] = i;

export function bytesToBase64(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw reviewError("invalid_argument", "bytesToBase64 expects Uint8Array");
  }
  const chunks = [];
  const codes = new Uint8Array(3 * 8192);
  let codePos = 0;
  const length = bytes.length;
  let i = 0;
  for (; i + 2 < length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    codes[codePos++] = ALPHABET.charCodeAt((n >>> 18) & 63);
    codes[codePos++] = ALPHABET.charCodeAt((n >>> 12) & 63);
    codes[codePos++] = ALPHABET.charCodeAt((n >>> 6) & 63);
    codes[codePos++] = ALPHABET.charCodeAt(n & 63);
    if (codePos === codes.length) {
      chunks.push(String.fromCharCode.apply(null, codes));
      codePos = 0;
    }
  }
  const remaining = length - i;
  if (remaining === 1) {
    const n = bytes[i] << 16;
    codes[codePos++] = ALPHABET.charCodeAt((n >>> 18) & 63);
    codes[codePos++] = ALPHABET.charCodeAt((n >>> 12) & 63);
    codes[codePos++] = 61;
    codes[codePos++] = 61;
  } else if (remaining === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    codes[codePos++] = ALPHABET.charCodeAt((n >>> 18) & 63);
    codes[codePos++] = ALPHABET.charCodeAt((n >>> 12) & 63);
    codes[codePos++] = ALPHABET.charCodeAt((n >>> 6) & 63);
    codes[codePos++] = 61;
  }
  if (codePos > 0) {
    chunks.push(String.fromCharCode.apply(null, codes.subarray(0, codePos)));
  }
  return chunks.join("");
}


/**
 * Base64-encode bytes asynchronously in bounded slices. The output matches
 * `bytesToBase64` byte for byte; large payloads and long documents keep the
 * browser event loop responsive between slices.
 */
export async function bytesToBase64Async(bytes, options = {}) {
  if (!(bytes instanceof Uint8Array)) {
    throw reviewError("invalid_argument", "bytesToBase64 expects Uint8Array");
  }
  const signal = options.signal;
  const yieldToTask = typeof options.yieldToTask === "function" ? options.yieldToTask : null;
  const yieldEveryMs = Number.isFinite(options.yieldEveryMs) && options.yieldEveryMs >= 0 ? options.yieldEveryMs : 8;
  const now = typeof options.now === "function" ? options.now : () => (globalThis.performance?.now?.() ?? Date.now());
  let lastYield = now();
  const requestedSlice = Number.isSafeInteger(options.sliceBytes) && options.sliceBytes > 0 ? options.sliceBytes : 3 * 16384;
  const sliceBytes = Math.max(3, Math.floor(requestedSlice / 3) * 3);
  const abort = () => {
    if (!signal?.aborted) return;
    const error = new Error("Review export aborted");
    error.name = "AbortError";
    throw error;
  };
  const chunks = [];
  const ALPHABET_CODES = new Uint8Array(64);
  for (let index = 0; index < 64; index += 1) ALPHABET_CODES[index] = ALPHABET.charCodeAt(index);
  const codes = new Uint8Array(3 * 8192);
  const length = bytes.length;
  let position = 0;
  while (position < length) {
    abort();
    const end = Math.min(length, position + sliceBytes);
    const finalSlice = end === length;
    let codePos = 0;
    let i = position;
    for (; i + 2 < end; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      codes[codePos++] = ALPHABET_CODES[(n >>> 18) & 63];
      codes[codePos++] = ALPHABET_CODES[(n >>> 12) & 63];
      codes[codePos++] = ALPHABET_CODES[(n >>> 6) & 63];
      codes[codePos++] = ALPHABET_CODES[n & 63];
      if (codePos === codes.length) {
        chunks.push(String.fromCharCode.apply(null, codes));
        codePos = 0;
      }
    }
    if (finalSlice) {
      const remaining = end - i;
      if (remaining === 1) {
        const n = bytes[i] << 16;
        codes[codePos++] = ALPHABET_CODES[(n >>> 18) & 63];
        codes[codePos++] = ALPHABET_CODES[(n >>> 12) & 63];
        codes[codePos++] = 61;
        codes[codePos++] = 61;
      } else if (remaining === 2) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
        codes[codePos++] = ALPHABET_CODES[(n >>> 18) & 63];
        codes[codePos++] = ALPHABET_CODES[(n >>> 12) & 63];
        codes[codePos++] = ALPHABET_CODES[(n >>> 6) & 63];
        codes[codePos++] = 61;
      }
    }
    if (codePos > 0) {
      chunks.push(String.fromCharCode.apply(null, codes.subarray(0, codePos)));
    }
    position = end;
    if (position < length && yieldToTask && now() - lastYield >= yieldEveryMs) {
      await yieldToTask();
      lastYield = now();
    }
  }
  return chunks.join("");
}

export function base64ToBytes(text) {
  if (typeof text !== "string") {
    throw reviewError("invalid_argument", "base64ToBytes expects a string");
  }
  let cleaned = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    cleaned += text[i];
  }
  if (cleaned.length % 4 !== 0) {
    throw reviewError("decode_error", "Invalid base64 length");
  }
  if (cleaned.length === 0) return new Uint8Array(0);
  let padding = 0;
  if (cleaned.endsWith("==")) padding = 2;
  else if (cleaned.endsWith("=")) padding = 1;
  const outLength = (cleaned.length / 4) * 3 - padding;
  const out = new Uint8Array(outLength);
  let outPos = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);
    const isLast = i + 4 === cleaned.length;
    const v0 = c0 < 128 ? LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? LOOKUP[c1] : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? LOOKUP[c2] : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? LOOKUP[c3] : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw reviewError("decode_error", "Invalid base64 character");
    }
    if ((c2 === 61 || c3 === 61) && !isLast) {
      throw reviewError("decode_error", "Unexpected base64 padding");
    }
    if (c2 === 61 && c3 !== 61) {
      throw reviewError("decode_error", "Invalid base64 padding");
    }
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outPos++] = (n >>> 16) & 255;
    if (outPos < outLength) out[outPos++] = (n >>> 8) & 255;
    if (outPos < outLength) out[outPos++] = n & 255;
  }
  return out;
}
