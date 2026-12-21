import { reviewError } from "./errors.mjs";
import { base64ToBytes } from "./base64.mjs";

export function scriptSafeJson(value) {
  const json = JSON.stringify(value);
  if (json === undefined) {
    throw reviewError("invalid_argument", "Value is not JSON serializable");
  }
  return json
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function parseScriptJson(text) {
  if (typeof text !== "string") {
    throw reviewError("invalid_deck", "Embedded JSON must be a string");
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw reviewError("invalid_deck", `Embedded JSON is malformed: ${error.message}`);
  }
}

function findSingleTag(html, pattern, label) {
  const matches = [...html.matchAll(pattern)];
  if (matches.length !== 1) {
    throw reviewError("invalid_deck", `Expected exactly one ${label} block, found ${matches.length}`);
  }
  return matches[0];
}

export function extractEmbeddedPayloads(html) {
  if (typeof html !== "string") {
    throw reviewError("invalid_deck", "HTML must be a string");
  }
  const payloads = new Map();
  const pattern = /<script\b[^>]*\btype="application\/octet-stream"[^>]*\bdata-payload="([^"]+)"[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    const id = match[1];
    if (payloads.has(id)) {
      throw reviewError("invalid_deck", `Duplicate embedded payload id: ${id}`);
    }
    payloads.set(id, base64ToBytes(match[2]));
  }
  return payloads;
}

export function parseEmbeddedDeck(html) {
  if (typeof html !== "string") {
    throw reviewError("invalid_deck", "HTML must be a string");
  }
  const deckMatch = findSingleTag(
    html,
    /<script\b[^>]*\btype="application\/json"[^>]*\bid="review-deck"[^>]*>([\s\S]*?)<\/script>/gi,
    "review-deck JSON",
  );
  const deck = parseScriptJson(deckMatch[1]);
  const payloads = extractEmbeddedPayloads(html);
  return { deck, payloads };
}
