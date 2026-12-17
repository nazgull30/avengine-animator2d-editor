// Local SVG binding for the image inspector.
//
// A project stores PNG or WebP textures, so an SVG the user picks is rendered
// once into PNG bytes at its own viewport size before `ImageAssets` sees it.
// The declared width/height, or the viewBox when a length is missing, decides
// that size, so the artwork lands in attachment coordinates without guessing.
//
// The source is untrusted markup. It is parsed in an inert document, reduced to
// SVG drawing elements, stripped of scripts, foreign content, animation,
// event handlers and every reference that is not a same-document `#fragment`,
// then rendered as an isolated image. The browser never executes that markup
// and never fetches anything it names. The PNG then passes the same header and
// pixel bounds as any other imported texture.

import { MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS } from "./imageHeader";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const FAILURE = "Invalid SVG image";

/** Largest SVG source accepted before parsing, in bytes. */
export const MAX_SVG_BYTES = 1024 * 1024;

/** Elements that can execute, fetch, embed or animate something. */
const DROPPED_ELEMENTS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "frame",
  "frameset",
  "base",
  "link",
  "meta",
  "handler",
  "listener",
  "audio",
  "video",
  "canvas",
  "image",
  "animate",
  "animatemotion",
  "animatetransform",
  "set",
  "discard",
  "annotation-xml",
]);

const REFERENCE_ATTRIBUTES = new Set([
  "href",
  "src",
  "data",
  "poster",
  "action",
  "formaction",
  "background",
]);

export type SvgViewBox = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

export type ParsedSvg = Readonly<{
  /** Sanitized serialization, safe to hand to an image decoder. */
  markup: string;
  /** Rendered viewport width in pixels. */
  width: number;
  /** Rendered viewport height in pixels. */
  height: number;
  /** User-space bounds that map onto the viewport. */
  viewBox: SvgViewBox;
}>;

function failure(cause?: unknown): Error {
  return cause === undefined ? Error(FAILURE) : Error(FAILURE, { cause });
}

/** Absolute pixel lengths only; percentages and other units are not resolved. */
function length(value: string | null): number | null {
  if (value === null) return null;
  const match = /^\s*\+?(\d+(?:\.\d+)?|\.\d+)(?:px)?\s*$/.exec(value);
  if (!match) return null;
  const size = Number(match[1]);
  return Number.isFinite(size) && size > 0 ? size : null;
}

function parseViewBox(value: string | null): SvgViewBox | null {
  if (value === null) return null;
  const parts = value.trim().split(/[\s,]+/);
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => Number(part));
  if (!numbers.every((number) => Number.isFinite(number))) return null;
  const [x, y, width, height] = numbers;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function viewport(root: Element): { width: number; height: number; viewBox: SvgViewBox } {
  const bounds = parseViewBox(root.getAttribute("viewBox"));
  const declaredWidth = length(root.getAttribute("width"));
  const declaredHeight = length(root.getAttribute("height"));
  const boxWidth = bounds ? Math.max(1, Math.round(bounds.width)) : null;
  const boxHeight = bounds ? Math.max(1, Math.round(bounds.height)) : null;
  let width = declaredWidth ?? boxWidth ?? 300;
  let height = declaredHeight ?? boxHeight ?? 150;
  // One missing length follows the viewBox aspect ratio, as a replaced
  // element with an intrinsic ratio would.
  if (declaredWidth !== null && declaredHeight === null && bounds)
    height = Math.max(1, Math.round((width * bounds.height) / bounds.width));
  if (declaredHeight !== null && declaredWidth === null && bounds)
    width = Math.max(1, Math.round((height * bounds.width) / bounds.height));
  width = Math.max(1, Math.round(width));
  height = Math.max(1, Math.round(height));
  const viewBox = bounds ?? { x: 0, y: 0, width, height };
  if (
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  )
    throw failure();
  return { width, height, viewBox };
}

/** Same-document references only. Anything that could name a URL is dropped. */
function safeReference(value: string): boolean {
  const target = value.trim();
  return target.startsWith("#") && !/[\s"'<>]/.test(target.slice(1));
}

/** CSS without imports or any `url(...)` that leaves the document. */
function safeCss(css: string): boolean {
  if (/@import/i.test(css) || /javascript:/i.test(css)) return false;
  for (const match of css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi))
    if (!safeReference(match[2])) return false;
  return true;
}

function safeAttribute(attribute: Attr): boolean {
  const name = attribute.name.toLowerCase();
  const local = attribute.localName.toLowerCase();
  if (name.startsWith("on") || local.startsWith("on")) return false;
  if (local === "xml:base" || name === "xml:base") return false;
  if (REFERENCE_ATTRIBUTES.has(local) && !safeReference(attribute.value))
    return false;
  if (/url\(/i.test(attribute.value) && !safeCss(attribute.value))
    return false;
  if (/javascript:/i.test(attribute.value)) return false;
  if (local === "style") return safeCss(attribute.value);
  return true;
}

function scrub(element: Element) {
  for (const attribute of [...element.attributes])
    if (!safeAttribute(attribute)) element.removeAttributeNode(attribute);
  for (const child of [...element.children]) {
    const tag = child.localName.toLowerCase();
    if (child.namespaceURI !== SVG_NAMESPACE || DROPPED_ELEMENTS.has(tag)) {
      child.remove();
      continue;
    }
    if (tag === "style" && !safeCss(child.textContent ?? "")) {
      child.remove();
      continue;
    }
    scrub(child);
  }
}

/**
 * Parse and sanitize one SVG source.
 *
 * Throws the stable `Invalid SVG image` error for anything that is not a
 * single safe SVG root inside the image bounds, so callers show one message.
 */
export function parseSvgSource(text: string): ParsedSvg {
  if (text.length > MAX_SVG_BYTES || /<!(?:DOCTYPE|ENTITY)/i.test(text))
    throw failure();
  let document: Document;
  try {
    document = new DOMParser().parseFromString(text, "image/svg+xml");
  } catch (error) {
    throw failure(error);
  }
  if (document.getElementsByTagName("parsererror").length) throw failure();
  const root = document.documentElement;
  if (
    !root ||
    root.namespaceURI !== SVG_NAMESPACE ||
    root.localName.toLowerCase() !== "svg"
  )
    throw failure();
  const dimensions = viewport(root);
  scrub(root);
  // Comments and processing instructions are not drawing content, and an
  // `xml-stylesheet` instruction could still name a URL.
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION,
  );
  const removable: Node[] = [];
  while (walker.nextNode()) removable.push(walker.currentNode);
  for (const node of removable) node.parentNode?.removeChild(node);
  return {
    ...dimensions,
    markup: new XMLSerializer().serializeToString(root),
  };
}

/** Read one local SVG file as text, bounded before any parse. */
export async function readSvgText(file: File): Promise<string> {
  if (file.size > MAX_SVG_BYTES) throw failure();
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw failure(error);
  }
}

/** Conservative content sniff, because a file name or MIME label is not one. */
export function looksLikeSvg(head: Uint8Array): boolean {
  // A bitmap signature wins over text that happens to contain `<svg`.
  if (head[0] === 0x89 && head[1] === 0x50) return false;
  if (head[0] === 0x52 && head[1] === 0x49) return false;
  const text = new TextDecoder("utf-8").decode(head).replace(/^\uFEFF/, "");
  return /<svg[\s>/]/i.test(text) || /^\s*(?:<\?xml|<!doctype\s+svg)/i.test(text);
}

function pngName(name: string): string {
  return /\.svg$/i.test(name) ? name.slice(0, -4) + ".png" : `${name}.png`;
}

/** Decode sanitized markup through an image element; SVG is not a bitmap source. */
async function rasterize(markup: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(
    new Blob([markup], { type: "image/svg+xml" }),
  );
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(failure());
      image.src = url;
    });
    return image;
  } catch (error) {
    throw failure(error);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Render one sanitized local SVG into PNG bytes at its declared viewport. */
export async function svgFile(file: File): Promise<File> {
  const { markup, width, height } = parseSvgSource(await readSvgText(file));
  const image = await rasterize(markup);
  try {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw failure();
    // The canvas starts transparent, so untouched areas stay see-through and
    // the viewBox maps onto exactly the declared bounds.
    context.drawImage(image, 0, 0, width, height);
    const png = await canvas.convertToBlob({ type: "image/png" });
    return new File([png], pngName(file.name), { type: "image/png" });
  } catch (error) {
    throw error instanceof Error && error.message === FAILURE
      ? error
      : failure(error);
  }
}

/** Texture bytes for one picked local file: SVG is rasterized, others pass through. */
export async function importImageFile(file: File): Promise<File> {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  return looksLikeSvg(head) ? svgFile(file) : file;
}
