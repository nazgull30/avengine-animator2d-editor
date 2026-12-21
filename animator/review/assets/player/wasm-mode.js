// Live playback for the offline Review Player: inline Rust WASM renderer.
//
// This file is a plain IIFE loaded after the shared state and before the UI.
// It registers `ReviewPlayer.openMode` for interactive/wasm decks. The deck
// embeds a JSON adapter package and a WebGL2 wasm-render package as explicit
// payloads; `wasm-inline.mjs` registers their classic-script factories under
// `globalThis.ReviewPlayerRuntime.factories`. No fetch, module import, eval,
// worker or sibling file is used, so playback works from `file://` offline
// under the player's CSP.
//
// The mode owns one renderer generation and one JSON adapter instance for the
// selected project/clip. Every draw samples the real Rust runtime at an exact
// clip-local time (`timeMs / 1000`) and presents one frame to the caller's
// canvas. Zoom/pan are transient presentation numbers around the recorded
// clip camera; `resetView()` restores that camera.

(function () {
  "use strict";

  var ReviewPlayer = (globalThis.ReviewPlayer = globalThis.ReviewPlayer || {});
  var RUNTIME_GLOBAL = "ReviewPlayerRuntime";
  var DEFAULT_MIN_ZOOM = 0.05;
  var DEFAULT_MAX_ZOOM = 32;

  function modeError(code, message, cause) {
    var error = new Error(message);
    error.code = code;
    if (cause !== undefined) error.cause = cause;
    return error;
  }

  function errorMessage(error) {
    if (error && typeof error === "object" && typeof error.message === "string") return error.message;
    return String(error);
  }

  function isAbort(error) {
    return Boolean(error && typeof error === "object" && error.name === "AbortError");
  }

  function abortError(signal) {
    if (signal && signal.reason && isAbort(signal.reason)) return signal.reason;
    if (typeof DOMException === "function") {
      try {
        return new DOMException("The live player was cancelled", "AbortError");
      } catch (_error) {
        // Fall through to the plain Error below when DOMException is unusual.
      }
    }
    var error = new Error("The live player was cancelled");
    error.name = "AbortError";
    error.code = "cancelled";
    return error;
  }

  function checkAbort(signal) {
    if (signal && signal.aborted) throw abortError(signal);
  }

  function raceAbort(promise, signal) {
    if (!signal) return Promise.resolve(promise);
    if (signal.aborted) return Promise.reject(abortError(signal));
    return new Promise(function (resolve, reject) {
      var settled = false;
      var onAbort = function () {
        if (settled) return;
        settled = true;
        reject(abortError(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(promise).then(
        function (value) {
          signal.removeEventListener("abort", onAbort);
          if (settled) return;
          settled = true;
          resolve(value);
        },
        function (error) {
          signal.removeEventListener("abort", onAbort);
          if (settled) return;
          settled = true;
          reject(error);
        },
      );
    });
  }

  function parseJson(text, label) {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw modeError("wasm_load_failed", label + " returned malformed JSON: " + errorMessage(error), error);
    }
  }

  function parseEnvelope(text, label) {
    var value = parseJson(text, label);
    if (!value || typeof value !== "object") {
      throw modeError("wasm_load_failed", label + " returned an unexpected envelope");
    }
    if (value.ok !== true) {
      var detail = value.error && typeof value.error === "object" ? value.error.message : undefined;
      throw modeError(
        "wasm_load_failed",
        label + " failed" + (typeof detail === "string" && detail ? ": " + detail : ""),
      );
    }
    return value;
  }

  function decodeUtf8(bytes, label) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      throw modeError("decode_error", label + " is not valid UTF-8", error);
    }
  }

  function payloadBytes(payload, id, label) {
    if (typeof payload !== "function") {
      throw modeError("invalid_arguments", "openMode requires a payload(id) callback");
    }
    if (typeof id !== "string" || id.length === 0) {
      throw modeError("missing_payload", label + " has no payload id");
    }
    var value;
    try {
      value = payload(id);
    } catch (error) {
      throw modeError("missing_payload", label + " payload " + id + " could not be read", error);
    }
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    throw modeError("missing_payload", label + " payload " + id + " is missing");
  }

  function freeHandle(handle) {
    if (!handle) return;
    try {
      if (typeof handle.free === "function") handle.free();
      else if (typeof handle[Symbol.dispose] === "function") handle[Symbol.dispose]();
    } catch (_error) {
      // Disposal must stay best-effort and idempotent.
    }
  }

  function runtimeFactories() {
    var runtime = globalThis[RUNTIME_GLOBAL];
    return runtime && runtime.factories ? runtime.factories : null;
  }

  function resolveFactory(role, pkg) {
    var table = runtimeFactories();
    if (!table) {
      throw modeError(
        "wasm_load_failed",
        "the inline runtime glue did not register globalThis." + RUNTIME_GLOBAL + ".factories",
      );
    }
    var candidates = [];
    if (pkg) {
      var fields = ["factory", "factoryKey", "glueKey", "id", "role"];
      for (var index = 0; index < fields.length; index += 1) {
        if (typeof pkg[fields[index]] === "string" && pkg[fields[index]]) candidates.push(pkg[fields[index]]);
      }
    }
    if (role) candidates.push(role);
    for (var position = 0; position < candidates.length; position += 1) {
      var candidate = candidates[position];
      if (Object.prototype.hasOwnProperty.call(table, candidate) && typeof table[candidate] === "function") {
        return table[candidate];
      }
    }
    var keys = Object.keys(table).filter(function (key) {
      return typeof table[key] === "function";
    });
    var pattern;
    if (role === "adapter") pattern = /json|adapter/i;
    else if (role === "renderer") pattern = /webgl2|render/i;
    else pattern = null;
    if (pattern) {
      for (var keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
        if (pattern.test(keys[keyIndex])) return table[keys[keyIndex]];
      }
    }
    throw modeError(
      "wasm_load_failed",
      "the inline runtime has no " + role + " factory (registered: " + (keys.join(", ") || "none") + ")",
    );
  }

  function payloadMetadata(deck) {
    var map = new Map();
    var list = deck && Array.isArray(deck.payloads) ? deck.payloads : [];
    for (var index = 0; index < list.length; index += 1) {
      var entry = list[index];
      if (entry && typeof entry.id === "string") map.set(entry.id, entry);
    }
    return map;
  }

  function packageLabel(pkg) {
    if (!pkg) return "";
    var fields = ["id", "role", "name", "backend"];
    var parts = [];
    for (var index = 0; index < fields.length; index += 1) {
      if (typeof pkg[fields[index]] === "string" && pkg[fields[index]]) parts.push(pkg[fields[index]]);
    }
    return parts.join(" ").toLowerCase();
  }

  function isWasmPayload(metadata, id) {
    var info = metadata.get(id);
    if (!info) return false;
    if (info.kind === "wasm") return true;
    if (typeof info.mime === "string" && /wasm/i.test(info.mime)) return true;
    return /wasm/i.test(id);
  }

  function findPayloadByPattern(metadata, patterns, exclude) {
    var ids = Array.from(metadata.keys());
    for (var patternIndex = 0; patternIndex < patterns.length; patternIndex += 1) {
      for (var index = 0; index < ids.length; index += 1) {
        var id = ids[index];
        if (!isWasmPayload(metadata, id)) continue;
        if (exclude && exclude.test(id)) continue;
        if (patterns[patternIndex].test(id)) return id;
      }
    }
    return "";
  }

  function resolvePackage(deck, role) {
    var metadata = payloadMetadata(deck);
    var runtime = deck && deck.runtime && typeof deck.runtime === "object" ? deck.runtime : {};
    var packages = Array.isArray(runtime.packages) ? runtime.packages : [];
    var isAdapter = role === "adapter";
    var matches = [];
    for (var index = 0; index < packages.length; index += 1) {
      var pkg = packages[index];
      if (!pkg || typeof pkg !== "object") continue;
      var label = packageLabel(pkg);
      var rendererLike = /webgl|webgpu|render/.test(label);
      var adapterLike = /json|adapter/.test(label);
      if (isAdapter ? rendererLike : adapterLike) continue;
      var payloadId = pkg.payload || pkg.payloadId || pkg.wasm || pkg.wasmPayload;
      if (typeof payloadId !== "string" || !payloadId) {
        // A package without an explicit payload id still works when the deck
        // names a wasm payload canonically.
        payloadId = isAdapter
          ? findPayloadByPattern(metadata, [/json/i, /adapter/i], /webgl|render|webgpu/i)
          : findPayloadByPattern(metadata, [/webgl2/i, /render/i, /webgpu/i], null);
      }
      if (typeof payloadId === "string" && payloadId) {
        var priority = isAdapter
          ? adapterLike ? 0 : 2
          : /webgl2/.test(label) ? 0 : rendererLike ? 1 : 2;
        matches.push({ pkg: pkg, payloadId: payloadId, label: label, priority: priority });
      }
    }
    if (matches.length === 0) {
      // Fall back to the payload table when packages omit an entry.
      if (isAdapter) {
        var adapterId = findPayloadByPattern(metadata, [/json/i, /adapter/i], /webgl|render|webgpu/i);
        if (!adapterId) adapterId = findPayloadByPattern(metadata, [/wasm/i], /webgl|render|webgpu/i);
        if (adapterId) matches.push({ pkg: { id: "adapter" }, payloadId: adapterId, label: adapterId.toLowerCase(), priority: 0 });
      } else {
        var rendererId = findPayloadByPattern(metadata, [/webgl2/i, /render/i, /webgpu/i, /webgl/i], /json|adapter/i);
        if (rendererId) matches.push({ pkg: { id: "renderer" }, payloadId: rendererId, label: rendererId.toLowerCase(), priority: 0 });
      }
    }
    if (matches.length === 0) {
      throw modeError(
        "wasm_load_failed",
        "the deck runtime has no " + (isAdapter ? "JSON adapter" : "WebGL2 renderer") + " payload",
      );
    }
    matches.sort(function (left, right) {
      return left.priority - right.priority;
    });
    return matches[0];
  }

  function validNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function resolveCamera(clip, deck, captureWidth, captureHeight) {
    var camera = clip && clip.camera;
    if (camera && validNumber(camera.scale) && camera.scale > 0 && Array.isArray(camera.originPx) && camera.originPx.length === 2 && validNumber(camera.originPx[0]) && validNumber(camera.originPx[1])) {
      return { scale: camera.scale, originPx: [camera.originPx[0], camera.originPx[1]] };
    }
    var requestCamera = deck && deck.capture && deck.capture.camera;
    if (requestCamera && requestCamera.fit === "explicit" && requestCamera.explicit) {
      var explicit = requestCamera.explicit;
      if (validNumber(explicit.scale) && explicit.scale > 0 && Array.isArray(explicit.originPx) && explicit.originPx.length === 2 && validNumber(explicit.originPx[0]) && validNumber(explicit.originPx[1])) {
        return { scale: explicit.scale, originPx: [explicit.originPx[0], explicit.originPx[1]] };
      }
    }
    return { scale: 1, originPx: [captureWidth / 2, captureHeight / 2] };
  }

  function normalizeBackingSize(width, height, label) {
    if (!validNumber(width) || !validNumber(height)) {
      throw modeError("invalid_arguments", label + " needs finite dimensions");
    }
    var roundedWidth = Math.round(width);
    var roundedHeight = Math.round(height);
    if (roundedWidth < 1 || roundedHeight < 1) {
      throw modeError("invalid_arguments", label + " needs positive dimensions");
    }
    if (roundedWidth > 32768 || roundedHeight > 32768) {
      throw modeError("invalid_arguments", label + " exceeds the 32768 px canvas limit");
    }
    return [roundedWidth, roundedHeight];
  }

  function createTextureCanvas(width, height) {
    if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(width, height);
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      var canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas;
    }
    throw new Error("no 2D canvas implementation is available to decode a texture");
  }

  async function decodeRgba(bytes, mime, adapterModule) {
    var type = typeof mime === "string" && mime ? mime.toLowerCase() : "image/png";
    if (type === "image/webp" && adapterModule && typeof adapterModule.decode_webp === "function") {
      var webp = adapterModule.decode_webp(bytes);
      if (!webp || !validNumber(webp.width) || !validNumber(webp.height)) {
        throw new Error("the embedded WebP decoder returned no dimensions");
      }
      var rgba = webp.rgba instanceof Uint8Array ? webp.rgba : new Uint8Array(webp.rgba);
      return { width: Math.round(webp.width), height: Math.round(webp.height), data: rgba };
    }
    if (typeof createImageBitmap !== "function" || typeof Blob !== "function") {
      throw new Error("this browser cannot decode project images (createImageBitmap unavailable)");
    }
    var blob = new Blob([bytes], { type: type });
    var bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
    try {
      var width = bitmap.width;
      var height = bitmap.height;
      var canvas = createTextureCanvas(width, height);
      var context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("no 2D context is available to decode a texture");
      context.drawImage(bitmap, 0, 0);
      var image = context.getImageData(0, 0, width, height);
      return {
        width: width,
        height: height,
        data: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength),
      };
    } finally {
      try {
        bitmap.close();
      } catch (_error) {
        // Closing an already released bitmap is harmless.
      }
    }
  }

  async function openMode(options) {
    if (!options || typeof options !== "object") {
      throw modeError("invalid_arguments", "openMode requires an options object");
    }
    var deck = options.deck;
    var canvas = options.canvas;
    var project = options.project;
    var clip = options.clip;
    var signal = options.signal;
    var payload = options.payload;

    if (!deck || typeof deck !== "object") throw modeError("invalid_arguments", "openMode requires a deck");
    if (deck.format !== undefined && deck.format !== "avengine.animator.review") {
      throw modeError("invalid_arguments", "unsupported deck format " + JSON.stringify(deck.format));
    }
    if (deck.version !== undefined && deck.version !== 1) {
      throw modeError("invalid_arguments", "unsupported deck version " + JSON.stringify(deck.version));
    }
    if (deck.mode !== undefined && deck.mode !== "interactive" && deck.mode !== "wasm") {
      throw modeError("unsupported_mode", "live mode requires an interactive/wasm deck");
    }
    if (!project || typeof project !== "object") throw modeError("invalid_arguments", "openMode requires a project");
    if (!clip || typeof clip !== "object" || typeof clip.id !== "string" || !clip.id) {
      throw modeError("invalid_arguments", "openMode requires a clip with an id");
    }
    if (!canvas || typeof canvas !== "object" || typeof canvas.getContext !== "function" || typeof canvas.width !== "number" || typeof canvas.height !== "number") {
      throw modeError("invalid_arguments", "openMode requires a canvas element");
    }
    if (typeof payload !== "function") {
      throw modeError("invalid_arguments", "openMode requires a payload(id) callback");
    }
    if (signal && typeof signal.addEventListener !== "function") {
      throw modeError("invalid_arguments", "openMode signal must be an AbortSignal");
    }
    checkAbort(signal);

    var capture = deck.capture && typeof deck.capture === "object" ? deck.capture : {};
    var captureWidth = validNumber(capture.width) && capture.width > 0 ? Math.round(capture.width) : 0;
    var captureHeight = validNumber(capture.height) && capture.height > 0 ? Math.round(capture.height) : 0;

    // Resolve payload ids and factories before allocating wasm memory.
    var adapterPackage = resolvePackage(deck, "adapter");
    var rendererPackage = resolvePackage(deck, "renderer");
    var adapterFactory = resolveFactory("adapter", adapterPackage.pkg);
    var rendererFactory = resolveFactory("renderer", rendererPackage.pkg);
    var adapterBytes = payloadBytes(payload, adapterPackage.payloadId, "JSON adapter");
    var rendererBytes = payloadBytes(payload, rendererPackage.payloadId, "WebGL2 renderer");
    checkAbort(signal);

    var adapterModule = null;
    var rendererModule = null;
    var animator = null;
    var renderer = null;
    var disposed = false;
    var lost = false;
    var abortListener = null;

    function cleanup() {
      if (renderer) {
        try {
          renderer.clear_frames();
        } catch (_error) {
          // A lost device may throw while clearing.
        }
        freeHandle(renderer);
        renderer = null;
      }
      if (animator) {
        freeHandle(animator);
        animator = null;
      }
      if (abortListener && signal) {
        signal.removeEventListener("abort", abortListener);
        abortListener = null;
      }
    }

    try {
      // Compile both modules in parallel; compilation yields to the event loop
      // and races the load signal so cancel stays responsive.
      var modules;
      try {
        modules = await raceAbort(Promise.all([adapterFactory(adapterBytes), rendererFactory(rendererBytes)]), signal);
      } catch (error) {
        if (isAbort(error)) throw error;
        throw modeError("wasm_load_failed", "the embedded wasm modules could not be compiled: " + errorMessage(error), error);
      }
      adapterModule = modules[0];
      rendererModule = modules[1];
      checkAbort(signal);
      if (!adapterModule || typeof adapterModule.Animator !== "function") {
        throw modeError("wasm_load_failed", "the JSON adapter package exports no Animator class");
      }
      if (!rendererModule || !rendererModule.BrowserRenderer || typeof rendererModule.BrowserRenderer.create_webgl2_for_canvas !== "function") {
        throw modeError("unsupported", "the embedded renderer package has no WebGL2 canvas presenter");
      }
      if (typeof rendererModule.webgl2_available === "function" && !rendererModule.webgl2_available()) {
        throw modeError("unsupported", "this browser offers no WebGL2 context for live playback");
      }

      animator = new adapterModule.Animator();
      var documentFormat = project.document && project.document.format;
      if (documentFormat === undefined) documentFormat = "ron";
      if (documentFormat !== "ron" && documentFormat !== "json") {
        throw modeError("invalid_arguments", "unsupported document format " + JSON.stringify(documentFormat));
      }
      var documentBytes = payloadBytes(payload, project.document && project.document.payload, "document");
      var documentText = decodeUtf8(documentBytes, "embedded document");
      var loaded = parseEnvelope(
        documentFormat === "json" ? animator.load_json(documentText) : animator.load_ron(documentText),
        "embedded " + documentFormat + " document",
      );
      var snapshot = parseEnvelope(animator.snapshot_json(), "document snapshot");
      var document = snapshot.document;
      if (!document || typeof document !== "object") {
        throw modeError("wasm_load_failed", "the embedded document snapshot has no document");
      }
      var skin = typeof document.default_skin === "string" && document.default_skin ? document.default_skin : null;
      if (!skin && Array.isArray(document.skins) && document.skins[0] && typeof document.skins[0].id === "string") {
        skin = document.skins[0].id;
      }
      if (!skin) throw modeError("wasm_load_failed", "the embedded document has no skin to render");
      var ronText = documentText;
      if (documentFormat === "json") {
        var exported = parseEnvelope(animator.export_ron(), "RON export");
        if (typeof exported.document !== "string") {
          throw modeError("wasm_load_failed", "the JSON adapter exported no RON document text");
        }
        ronText = exported.document;
      }
      checkAbort(signal);

      var initialWidth = canvas.width;
      var initialHeight = canvas.height;
      if (!(validNumber(initialWidth) && initialWidth > 0 && validNumber(initialHeight) && initialHeight > 0)) {
        if (!(captureWidth > 0 && captureHeight > 0)) {
          throw modeError("invalid_arguments", "the canvas has no backing size and the deck names no capture size");
        }
        initialWidth = captureWidth;
        initialHeight = captureHeight;
        canvas.width = initialWidth;
        canvas.height = initialHeight;
      }
      var backing = normalizeBackingSize(initialWidth, initialHeight, "canvas backing size");
      var width = backing[0];
      var height = backing[1];
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      try {
        renderer = await rendererModule.BrowserRenderer.create_webgl2_for_canvas(canvas, width, height);
      } catch (error) {
        throw modeError("unsupported", "the WebGL2 renderer could not be created: " + errorMessage(error), error);
      }
      if (!renderer) throw modeError("unsupported", "the WebGL2 renderer returned no host");
      if (signal && signal.aborted) throw abortError(signal);
      var maxSide = validNumber(renderer.max_texture_dimension) && renderer.max_texture_dimension > 0 ? renderer.max_texture_dimension : 0;
      if (maxSide > 0 && (width > maxSide || height > maxSide)) {
        throw modeError("invalid_arguments", "canvas " + width + "x" + height + " exceeds the " + maxSide + " px WebGL2 limit");
      }

      try {
        renderer.load_ron(ronText);
      } catch (error) {
        throw modeError("wasm_load_failed", "the renderer rejected the embedded document: " + errorMessage(error), error);
      }

      var textures = Array.isArray(project.textures) ? project.textures : [];
      for (var textureIndex = 0; textureIndex < textures.length; textureIndex += 1) {
        checkAbort(signal);
        var texture = textures[textureIndex];
        if (!texture || typeof texture !== "object" || typeof texture.asset !== "string" || !texture.asset) {
          throw modeError("invalid_arguments", "texture entry " + textureIndex + " has no asset id");
        }
        var textureBytes;
        try {
          textureBytes = payloadBytes(payload, texture.payload, "texture " + texture.asset);
        } catch (error) {
          if (error && error.code === "missing_payload") {
            throw modeError("missing_texture", "texture " + texture.asset + " payload is missing", error);
          }
          throw error;
        }
        var decoded;
        try {
          decoded = await decodeRgba(textureBytes, texture.mime, adapterModule);
        } catch (error) {
          if (isAbort(error)) throw error;
          throw modeError("texture_decode_failed", "texture " + texture.asset + " could not be decoded: " + errorMessage(error), error);
        }
        checkAbort(signal);
        if (maxSide > 0 && (decoded.width > maxSide || decoded.height > maxSide)) {
          throw modeError("texture_decode_failed", "texture " + texture.asset + " exceeds the " + maxSide + " px WebGL2 limit");
        }
        try {
          renderer.upload_texture(texture.asset, decoded.width, decoded.height, decoded.data);
        } catch (error) {
          throw modeError("texture_decode_failed", "texture " + texture.asset + " was rejected by the renderer: " + errorMessage(error), error);
        }
        decoded = null;
      }
      checkAbort(signal);

      try {
        renderer.set_plan(
          JSON.stringify({ skin: skin, pose: null, clip: clip.id, layers: [], crossfade: null }),
        );
      } catch (error) {
        throw modeError("invalid_arguments", "clip " + clip.id + " could not be evaluated: " + errorMessage(error), error);
      }

      var captureCamera = resolveCamera(
        clip,
        deck,
        captureWidth > 0 ? captureWidth : width,
        captureHeight > 0 ? captureHeight : height,
      );
      var fitWidth = captureWidth > 0 ? captureWidth : width;
      var fitHeight = captureHeight > 0 ? captureHeight : height;
      var baseScale = 1;
      var baseOriginX = width / 2;
      var baseOriginY = height / 2;
      var view = { zoom: 1, panX: 0, panY: 0 };
      var presentationDirty = true;
      var lastTimeMs = 0;
      var hasDrawn = false;
      var lastReceipt = null;
      var missingTextures = 0;

      function recomputeBase() {
        var scaleToCanvas = Math.min(width / fitWidth, height / fitHeight);
        if (!(scaleToCanvas > 0) || !Number.isFinite(scaleToCanvas)) scaleToCanvas = 1;
        baseScale = captureCamera.scale * scaleToCanvas;
        baseOriginX = width / 2 + (captureCamera.originPx[0] - fitWidth / 2) * scaleToCanvas;
        baseOriginY = height / 2 + (captureCamera.originPx[1] - fitHeight / 2) * scaleToCanvas;
        if (!Number.isFinite(baseScale) || baseScale <= 0) baseScale = 1;
        if (!Number.isFinite(baseOriginX)) baseOriginX = width / 2;
        if (!Number.isFinite(baseOriginY)) baseOriginY = height / 2;
      }

      function cssRatio() {
        var cssWidth = canvas.clientWidth;
        if (validNumber(cssWidth) && cssWidth > 0) return width / cssWidth;
        return 1;
      }

      function currentPresentation() {
        var zoom = Math.min(DEFAULT_MAX_ZOOM, Math.max(DEFAULT_MIN_ZOOM, view.zoom));
        var ratio = cssRatio();
        var cx = width / 2;
        var cy = height / 2;
        return {
          zoom: zoom,
          panX: view.panX,
          panY: view.panY,
          scale: baseScale * zoom,
          offsetX: cx * (1 - zoom) + zoom * baseOriginX + view.panX * ratio,
          offsetY: cy * (1 - zoom) + zoom * baseOriginY - view.panY * ratio,
        };
      }

      function applyPresentation() {
        var presentation = currentPresentation();
        try {
          renderer.set_presentation(
            presentation.scale,
            presentation.offsetX,
            presentation.offsetY,
            height,
            false,
            false,
          );
        } catch (error) {
          throw modeError("invalid_arguments", "the presentation could not be applied: " + errorMessage(error), error);
        }
        presentationDirty = false;
        return presentation;
      }

      function renderFrame(timeMs) {
        if (disposed) throw modeError("disposed", "the live player has been disposed");
        if (signal && signal.aborted) throw abortError(signal);
        if (lost || renderer.device_is_lost) {
          lost = true;
          throw modeError("renderer_lost", "the WebGL2 device is lost; reopen the player");
        }
        if (renderer.context_lost) {
          lost = true;
          throw modeError("renderer_lost", "the WebGL2 context is lost; reopen the player");
        }
        if (!validNumber(timeMs)) throw modeError("invalid_arguments", "draw(timeMs) requires a finite number");
        var sampleMs = Math.max(0, timeMs);
        var timeS = sampleMs / 1000;
        var presentation = presentationDirty ? applyPresentation() : currentPresentation();
        var receipt = null;
        var code = 0;
        try {
          renderer.clear_frames();
          receipt = renderer.encode_plan_frame(
            timeS,
            presentation.scale,
            presentation.offsetX,
            presentation.offsetY,
          );
          code = renderer.draw();
          if (code === 1 || code === 2 || code === 3) {
            // A lost/outdated/timeout surface costs one reconfigure, not a
            // device: prepare the frame again after recovering the surface.
            freeHandle(receipt);
            receipt = null;
            var recovered = false;
            try {
              recovered = renderer.recover_surface();
            } catch (recoveryError) {
              throw modeError("renderer_lost", "the WebGL2 surface could not be recovered: " + errorMessage(recoveryError), recoveryError);
            }
            if (!recovered) throw modeError("renderer_lost", "the WebGL2 surface is not recoverable (code " + code + ")");
            presentationDirty = true;
            presentation = applyPresentation();
            renderer.clear_frames();
            receipt = renderer.encode_plan_frame(
              timeS,
              presentation.scale,
              presentation.offsetX,
              presentation.offsetY,
            );
            code = renderer.draw();
          }
          if (code === 4 || code === 5) {
            lost = true;
            var detail = renderer.device_is_lost && renderer.device_lost_message ? ": " + renderer.device_lost_message : "";
            throw modeError("renderer_lost", "the WebGL2 " + (code === 4 ? "device" : "context") + " was lost" + detail);
          }
          if (code !== 0) {
            throw modeError("render_failed", "the frame could not be presented (code " + code + ")");
          }
        } catch (error) {
          freeHandle(receipt);
          if (error && typeof error === "object" && typeof error.code === "string") throw error;
          if (renderer && (renderer.device_is_lost || renderer.context_lost)) {
            lost = true;
            throw modeError("renderer_lost", "the WebGL2 device was lost while drawing", error);
          }
          throw modeError("render_failed", "frame preparation failed: " + errorMessage(error), error);
        }

        var snapshot = {
          time_s: 0,
          items: 0,
          quads: 0,
          meshes: 0,
          mesh_vertices: 0,
          mesh_indices: 0,
          planned_draws: 0,
          backend: "webgl2",
          missing_textures: 0,
        };
        if (receipt) {
          try {
            snapshot.time_s = validNumber(receipt.time_s) ? receipt.time_s : timeS;
            snapshot.items = receipt.items || 0;
            snapshot.quads = receipt.quads || 0;
            snapshot.meshes = receipt.meshes || 0;
            snapshot.mesh_vertices = receipt.mesh_vertices || 0;
            snapshot.mesh_indices = receipt.mesh_indices || 0;
            snapshot.planned_draws = receipt.planned_draws || 0;
          } finally {
            freeHandle(receipt);
          }
        }
        missingTextures = Math.max(missingTextures, renderer.missing_texture_batches || 0);
        snapshot.missing_textures = missingTextures;
        lastTimeMs = sampleMs;
        lastReceipt = snapshot;
        hasDrawn = true;
        return snapshot;
      }

      // Load-only buffers are no longer needed once the GPU objects own their state.
      adapterBytes = null;
      rendererBytes = null;
      adapterModule = null;
      rendererModule = null;
      recomputeBase();

      function draw(timeMs) {
        return renderFrame(timeMs);
      }

      function getView() {
        var presentation = currentPresentation();
        return {
          zoom: presentation.zoom,
          panX: view.panX,
          panY: view.panY,
          scale: presentation.scale,
          offsetX: presentation.offsetX,
          offsetY: presentation.offsetY,
        };
      }

      function setView(next) {
        if (disposed) throw modeError("disposed", "the live player has been disposed");
        if (!next || typeof next !== "object") throw modeError("invalid_arguments", "setView requires an object");
        var changed = false;
        if (next.zoom !== undefined) {
          if (!validNumber(next.zoom) || next.zoom <= 0) {
            throw modeError("invalid_arguments", "zoom must be a positive finite number");
          }
          var zoom = Math.min(DEFAULT_MAX_ZOOM, Math.max(DEFAULT_MIN_ZOOM, next.zoom));
          if (zoom !== view.zoom) {
            view.zoom = zoom;
            changed = true;
          }
        }
        if (next.panX !== undefined) {
          if (!validNumber(next.panX)) throw modeError("invalid_arguments", "panX must be a finite number");
          if (next.panX !== view.panX) {
            view.panX = next.panX;
            changed = true;
          }
        }
        if (next.panY !== undefined) {
          if (!validNumber(next.panY)) throw modeError("invalid_arguments", "panY must be a finite number");
          if (next.panY !== view.panY) {
            view.panY = next.panY;
            changed = true;
          }
        }
        if (!changed) return;
        presentationDirty = true;
        if (hasDrawn) renderFrame(lastTimeMs);
      }

      function resetView() {
        if (disposed) throw modeError("disposed", "the live player has been disposed");
        if (view.zoom === 1 && view.panX === 0 && view.panY === 0) {
          presentationDirty = true;
          return;
        }
        view.zoom = 1;
        view.panX = 0;
        view.panY = 0;
        presentationDirty = true;
        if (hasDrawn) renderFrame(lastTimeMs);
      }

      function resize(nextWidth, nextHeight) {
        if (disposed) throw modeError("disposed", "the live player has been disposed");
        if (lost || renderer.device_is_lost || renderer.context_lost) {
          throw modeError("renderer_lost", "the WebGL2 renderer is lost; reopen the player");
        }
        var next = normalizeBackingSize(nextWidth, nextHeight, "resize");
        if (next[0] === width && next[1] === height) return;
        if (maxSide > 0 && (next[0] > maxSide || next[1] > maxSide)) {
          throw modeError("invalid_arguments", "resize " + next[0] + "x" + next[1] + " exceeds the " + maxSide + " px WebGL2 limit");
        }
        try {
          renderer.resize(next[0], next[1]);
        } catch (error) {
          throw modeError("render_failed", "the canvas could not be resized: " + errorMessage(error), error);
        }
        width = next[0];
        height = next[1];
        recomputeBase();
        presentationDirty = true;
        if (hasDrawn) renderFrame(lastTimeMs);
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        cleanup();
      }

      // Abort after open tears the renderer down; dispose is idempotent.
      if (signal) {
        abortListener = function () {
          dispose();
        };
        signal.addEventListener("abort", abortListener, { once: true });
        if (signal.aborted) throw abortError(signal);
      }

      var adapterLabel = "";
      try {
        adapterLabel = String(renderer.adapter_name || "") + (renderer.adapter_backend ? " (" + renderer.adapter_backend + ")" : "");
      } catch (_error) {
        adapterLabel = "WebGL2";
      }

      var mode = {
        backend: "webgl2",
        adapter: adapterLabel,
        get width() {
          return width;
        },
        get height() {
          return height;
        },
        get disposed() {
          return disposed;
        },
        get lastReceipt() {
          return lastReceipt;
        },
        draw: draw,
        dispose: dispose,
        getView: getView,
        setView: setView,
        resetView: resetView,
        resize: resize,
      };
      return mode;
    } catch (error) {
      var abort = isAbort(error) ? error : signal && signal.aborted ? abortError(signal) : null;
      cleanup();
      if (abort) throw abort;
      if (error && typeof error === "object" && typeof error.code === "string") throw error;
      throw modeError("wasm_load_failed", "the live player could not open: " + errorMessage(error), error);
    }
  }

  ReviewPlayer.openMode = openMode;
  ReviewPlayer.liveMode = {
    version: 1,
    backend: "webgl2",
  };
})();
