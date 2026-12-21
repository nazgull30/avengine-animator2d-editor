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
