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

  function finiteNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function cloneTransform(transform) {
    var source = transform && typeof transform === "object" ? transform : {};
    var translation = source.translation && typeof source.translation === "object" ? source.translation : { x: 0, y: 0 };
    var scale = source.scale && typeof source.scale === "object" ? source.scale : { x: 1, y: 1 };
    var shear = source.shear && typeof source.shear === "object" ? source.shear : { x: 0, y: 0 };
    return {
      translation: { x: finiteNumber(translation.x) ? translation.x : 0, y: finiteNumber(translation.y) ? translation.y : 0 },
      rotation_rad: finiteNumber(source.rotation_rad) ? source.rotation_rad : 0,
      scale: { x: finiteNumber(scale.x) ? scale.x : 1, y: finiteNumber(scale.y) ? scale.y : 1 },
      shear: { x: finiteNumber(shear.x) ? shear.x : 0, y: finiteNumber(shear.y) ? shear.y : 0 },
    };
  }

  function collectIkConstraints(document) {
    var constraints = document && Array.isArray(document.constraints) ? document.constraints : [];
    var result = [];
    for (var index = 0; index < constraints.length; index += 1) {
      var constraint = constraints[index];
      if (!constraint || typeof constraint !== "object" || constraint.enabled === false) continue;
      var kind = constraint.kind;
      if (!kind || typeof kind !== "object") continue;
      if (kind.kind !== "ik" && kind.kind !== "two_bone_ik") continue;
      if (typeof kind.target !== "string" || !kind.target) continue;
      var chain = [];
      if (kind.kind === "ik" && Array.isArray(kind.chain)) {
        for (var chainIndex = 0; chainIndex < kind.chain.length; chainIndex += 1) {
          if (typeof kind.chain[chainIndex] === "string" && kind.chain[chainIndex]) chain.push(kind.chain[chainIndex]);
        }
      } else if (kind.kind === "two_bone_ik") {
        var names = [kind.root, kind.mid, kind.tip];
        for (var nameIndex = 0; nameIndex < names.length; nameIndex += 1) {
          if (typeof names[nameIndex] === "string" && names[nameIndex]) chain.push(names[nameIndex]);
        }
      }
      result.push({
        constraintId: typeof constraint.id === "string" ? constraint.id : "",
        label: typeof constraint.name === "string" && constraint.name ? constraint.name : (typeof constraint.id === "string" && constraint.id ? constraint.id : kind.target),
        target: kind.target,
        chain: chain,
        kind: kind.kind,
      });
    }
    return result;
  }

  function documentHasMeshAttachments(document) {
    var skins = document && Array.isArray(document.skins) ? document.skins : [];
    for (var skinIndex = 0; skinIndex < skins.length; skinIndex += 1) {
      var slots = skins[skinIndex] && Array.isArray(skins[skinIndex].slots) ? skins[skinIndex].slots : [];
      for (var slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
        var attachments = slots[slotIndex] && Array.isArray(slots[slotIndex].attachments) ? slots[slotIndex].attachments : [];
        for (var attachmentIndex = 0; attachmentIndex < attachments.length; attachmentIndex += 1) {
          var kind = attachments[attachmentIndex] && attachments[attachmentIndex].kind;
          if (kind && typeof kind === "object" && (kind.kind === "mesh" || kind.kind === "linked_mesh")) return true;
        }
      }
    }
    return false;
  }
  function collectVisualBoneIds(document) {
    var ids = new Set();
    var slots = document && Array.isArray(document.slots) ? document.slots : [];
    for (var slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
      var slot = slots[slotIndex];
      if (slot && typeof slot.bone === "string" && slot.bone) ids.add(slot.bone);
    }
    var skins = document && Array.isArray(document.skins) ? document.skins : [];
    for (var skinIndex = 0; skinIndex < skins.length; skinIndex += 1) {
      var skinSlots = skins[skinIndex] && Array.isArray(skins[skinIndex].slots) ? skins[skinIndex].slots : [];
      for (var skinSlotIndex = 0; skinSlotIndex < skinSlots.length; skinSlotIndex += 1) {
        var attachments = skinSlots[skinSlotIndex] && Array.isArray(skinSlots[skinSlotIndex].attachments) ? skinSlots[skinSlotIndex].attachments : [];
        for (var attachmentIndex = 0; attachmentIndex < attachments.length; attachmentIndex += 1) {
          var kind = attachments[attachmentIndex] && attachments[attachmentIndex].kind;
          var influences = kind && typeof kind === "object" ? kind.bone_influences : null;
          if (!Array.isArray(influences)) continue;
          for (var influenceIndex = 0; influenceIndex < influences.length; influenceIndex += 1) {
            var influence = influences[influenceIndex];
            if (influence && typeof influence.bone === "string" && influence.bone) ids.add(influence.bone);
          }
        }
      }
    }
    return ids;
  }

  function localTranslationForWorld(node, parentWorld, world) {
    var a = 1;
    var b = 0;
    var c = 0;
    var d = 1;
    var tx = 0;
    var ty = 0;
    if (parentWorld && typeof parentWorld === "object") {
      tx = finiteNumber(parentWorld.tx) ? parentWorld.tx : 0;
      ty = finiteNumber(parentWorld.ty) ? parentWorld.ty : 0;
      a = finiteNumber(parentWorld.m11) ? parentWorld.m11 : 1;
      b = finiteNumber(parentWorld.m12) ? parentWorld.m12 : 0;
      c = finiteNumber(parentWorld.m21) ? parentWorld.m21 : 0;
      d = finiteNumber(parentWorld.m22) ? parentWorld.m22 : 1;
    }
    var inheritRotation = !(node && node.inherit_rotation === false);
    var inheritScale = !(node && node.inherit_scale === false);
    if (!inheritRotation || !inheritScale) {
      var sx = Math.hypot(a, c);
      var sy = sx ? (a * d - b * c) / sx : Math.hypot(b, d);
      var rotate = inheritRotation && sx > 0;
      var cos = rotate ? a / sx : 1;
      var sin = rotate ? c / sx : 0;
      var x = inheritScale ? sx : 1;
      var y = inheritScale ? sy : 1;
      a = cos * x;
      b = -sin * y;
      c = sin * x;
      d = cos * y;
    }
    var det = a * d - b * c;
    if (!Number.isFinite(det) || Math.abs(det) <= Number.EPSILON * Math.max(1, a * a + b * b + c * c + d * d)) {
      return null;
    }
    var px = world.x - tx;
    var py = world.y - ty;
    return { x: (d * px - b * py) / det, y: (a * py - c * px) / det };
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
      // Match the editor's browser decode (createImageBitmap with premultiplyAlpha: "none"),
      // which stores transparent WebP texels as clear black. The Rust decoder keeps their
      // straight RGB, and linear filtering would otherwise bleed that colour into edges.
      for (var pixel = 0; pixel + 3 < rgba.length; pixel += 4) {
        if (rgba[pixel + 3] === 0) {
          rgba[pixel] = 0;
          rgba[pixel + 1] = 0;
          rgba[pixel + 2] = 0;
        }
      }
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
    var AnimatorCtor = null;
    var scratch = null;
    var documentSnapshot = null;
    var baselineDocumentJson = null;
    var ppu = 1;
    var skeletonLengths = new Map();
    var skeletonParents = new Map();
    var skeletonLengthMissing = new Set();
    var skeletonVisual = new Set();
    var skeletonAuxiliary = new Set();
    var ikConstraints = [];
    var hasMeshAttachments = false;
    var overlayFlags = { bones: false, meshes: false, ik: true };
    var overlayCanvas = null;
    var overlayContext = null;
    var overlayCanvasCreated = false;
    var overlayData = null;
    var activePointer = null;
    var overrideActive = false;

    function teardownOverlay() {
      if (overlayContext) {
        try {
          overlayContext.setTransform(1, 0, 0, 1, 0, 0);
          overlayContext.clearRect(0, 0, overlayCanvas ? overlayCanvas.width : 0, overlayCanvas ? overlayCanvas.height : 0);
        } catch (_error) {
          // A detached canvas may reject clearing.
        }
        overlayContext = null;
      }
      if (overlayCanvas && overlayCanvasCreated) {
        try {
          if (overlayCanvas.parentNode) overlayCanvas.parentNode.removeChild(overlayCanvas);
        } catch (_error) {
          // Removal is best effort.
        }
      }
      overlayCanvas = null;
      overlayCanvasCreated = false;
    }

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
      if (scratch) {
        freeHandle(scratch);
        scratch = null;
      }
      if (animator) {
        freeHandle(animator);
        animator = null;
      }
      teardownOverlay();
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
      AnimatorCtor = adapterModule.Animator;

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
      documentSnapshot = document;
      baselineDocumentJson = JSON.stringify(document);
      if (document.units && validNumber(document.units.pixels_per_unit) && document.units.pixels_per_unit > 0) {
        ppu = document.units.pixels_per_unit;
      }
      skeletonLengths.clear();
      skeletonParents.clear();
      skeletonLengthMissing.clear();
      skeletonVisual = collectVisualBoneIds(document);
      skeletonAuxiliary = new Set();
      var skeletonNodeById = new Map();
      var skeletonNodes = document.skeleton && Array.isArray(document.skeleton.nodes) ? document.skeleton.nodes : [];
      for (var nodeIndex = 0; nodeIndex < skeletonNodes.length; nodeIndex += 1) {
        var skeletonNode = skeletonNodes[nodeIndex];
        if (!skeletonNode || typeof skeletonNode.id !== "string" || !skeletonNode.id) continue;
        skeletonNodeById.set(skeletonNode.id, skeletonNode);
        var authoredLength = validNumber(skeletonNode.length) ? skeletonNode.length : null;
        if (authoredLength === null) skeletonLengthMissing.add(skeletonNode.id);
        skeletonLengths.set(skeletonNode.id, authoredLength !== null && authoredLength > 0 ? authoredLength : 0);
        skeletonParents.set(skeletonNode.id, typeof skeletonNode.parent === "string" && skeletonNode.parent ? skeletonNode.parent : null);
      }
      var allConstraints = document.constraints && Array.isArray(document.constraints) ? document.constraints : [];
      for (var auxIndex = 0; auxIndex < allConstraints.length; auxIndex += 1) {
        var auxKind = allConstraints[auxIndex] && allConstraints[auxIndex].kind;
        if (auxKind && typeof auxKind === "object" && (auxKind.kind === "ik" || auxKind.kind === "two_bone_ik") && typeof auxKind.target === "string" && auxKind.target) {
          skeletonAuxiliary.add(auxKind.target);
        }
      }
      var skeletonIds = [];
      skeletonNodeById.forEach(function (_node, id) { skeletonIds.push(id); });
      for (var labelIndex = 0; labelIndex < skeletonIds.length; labelIndex += 1) {
        var labelNode = skeletonNodeById.get(skeletonIds[labelIndex]);
        var labelText = ((labelNode && typeof labelNode.name === "string" ? labelNode.name : "") + " " + skeletonIds[labelIndex]).toLowerCase();
        if (labelText.indexOf("shadow") >= 0) skeletonAuxiliary.add(skeletonIds[labelIndex]);
      }
      ikConstraints = collectIkConstraints(document);
      hasMeshAttachments = documentHasMeshAttachments(document);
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
        // clip.camera.originPx[1] is top-origin capture pixels (screenY = originY - worldY * scale),
        // while each renderer presentation offset is applied before the single Y flip
        // (deviceY = height - (worldY * scale + offsetY)). Convert the origin once here so the
        // renderer, sampled overlay, pointer hit testing, zoom and pan share one asymmetric mapping.
        var topOriginY = height / 2 + (captureCamera.originPx[1] - fitHeight / 2) * scaleToCanvas;
        baseOriginY = height - topOriginY;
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
        try {
          ensureOverlayCanvas();
          refreshOverlayAt(sampleMs);
          paintOverlay();
        } catch (_overlayError) {
          overlayData = null;
          try {
            clearOverlayCanvas();
          } catch (_clearError) {
            /* Overlay failures never break the live frame. */
          }
        }
        return snapshot;
      }

      // Load-only buffers are no longer needed once the GPU objects own their state.
      adapterBytes = null;
      rendererBytes = null;
      adapterModule = null;
      rendererModule = null;
      recomputeBase();

      ensureOverlayCanvas();

      function ensureOverlayCanvas() {
        if (disposed) return;
        if (!overlayCanvas) {
          var provided = options && options.overlayCanvas;
          if (provided && typeof provided === "object" && typeof provided.getContext === "function") {
            overlayCanvas = provided;
            overlayCanvasCreated = false;
          } else {
            var doc = typeof globalThis !== "undefined" && globalThis.document ? globalThis.document : null;
            if (!doc || typeof doc.createElement !== "function") return;
            var created = doc.createElement("canvas");
            created.className = "review-overlay-canvas";
            created.setAttribute("aria-hidden", "true");
            if (created.dataset) created.dataset.reviewOverlayCanvas = "true";
            created.style.position = "absolute";
            created.style.left = "0";
            created.style.top = "0";
            created.style.width = "100%";
            created.style.height = "100%";
            created.style.pointerEvents = "none";
            created.style.touchAction = "none";
            var parent = canvas.parentNode;
            if (parent) {
              if (canvas.nextSibling) parent.insertBefore(created, canvas.nextSibling);
              else parent.appendChild(created);
            }
            overlayCanvas = created;
            overlayCanvasCreated = true;
          }
        }
        if (!overlayCanvas) return;
        if (overlayCanvas.width !== width) overlayCanvas.width = width;
        if (overlayCanvas.height !== height) overlayCanvas.height = height;
        if (!overlayContext) {
          try {
            overlayContext = overlayCanvas.getContext("2d", { alpha: true });
          } catch (_contextError) {
            try {
              overlayContext = overlayCanvas.getContext("2d");
            } catch (_fallbackError) {
              overlayContext = null;
            }
          }
        }
      }

      function clearOverlayCanvas() {
        if (!overlayContext || !overlayCanvas) return;
        overlayContext.setTransform(1, 0, 0, 1, 0, 0);
        overlayContext.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
      }

      function syncOverlayCanvasSize() {
        if (!overlayCanvas) return;
        if (overlayCanvas.width !== width) overlayCanvas.width = width;
        if (overlayCanvas.height !== height) overlayCanvas.height = height;
      }

      function cssToDevicePoint(xCss, yCss) {
        var rect = typeof canvas.getBoundingClientRect === "function" ? canvas.getBoundingClientRect() : null;
        var cssWidth = rect && rect.width > 0 ? rect.width : (canvas.clientWidth > 0 ? canvas.clientWidth : width);
        var cssHeight = rect && rect.height > 0 ? rect.height : (canvas.clientHeight > 0 ? canvas.clientHeight : height);
        return {
          x: xCss * (width / Math.max(1, cssWidth)),
          y: yCss * (height / Math.max(1, cssHeight)),
        };
      }

      function deviceScaleFactor() {
        var rect = typeof canvas.getBoundingClientRect === "function" ? canvas.getBoundingClientRect() : null;
        if (rect && rect.width > 0) return width / rect.width;
        if (canvas.clientWidth > 0) return width / canvas.clientWidth;
        return 1;
      }

      function deviceToWorld(deviceX, deviceY) {
        var presentation = currentPresentation();
        var factor = ppu * presentation.scale;
        if (!validNumber(factor) || factor <= 0) return null;
        return {
          x: (deviceX - presentation.offsetX) / factor,
          y: ((height - deviceY) - presentation.offsetY) / factor,
        };
      }

      function worldToDeviceWith(point, presentation) {
        var factor = ppu * presentation.scale;
        return {
          x: point.x * factor + presentation.offsetX,
          y: height - (point.y * factor + presentation.offsetY),
        };
      }

      function sampleFromAdapter(adapterInstance, timeMs, includeMeshes) {
        if (!adapterInstance) return null;
        var timeS = Math.max(0, validNumber(timeMs) ? timeMs : 0) / 1000;
        var request = JSON.stringify({ clip: clip.id, pose: null, skin: skin, time_s: timeS });
        var sampleEnvelope = parseEnvelope(adapterInstance.sample_json(request), "overlay sample");
        if (!sampleEnvelope.sample || !Array.isArray(sampleEnvelope.sample.nodes)) return null;
        var meshes = [];
        if (includeMeshes && hasMeshAttachments) {
          try {
            var meshEnvelope = parseEnvelope(adapterInstance.mesh_json(request), "overlay mesh sample");
            if (Array.isArray(meshEnvelope.meshes)) meshes = meshEnvelope.meshes;
          } catch (_meshError) {
            meshes = [];
          }
        }
        return { sample: sampleEnvelope.sample, meshes: meshes };
      }

      function targetsForSamples(sampleData, baselineData) {
        var nodes = new Map();
        var baseNodes = new Map();
        var sampleNodes = sampleData && sampleData.sample && Array.isArray(sampleData.sample.nodes) ? sampleData.sample.nodes : [];
        var baseSampleNodes = baselineData && baselineData.sample && Array.isArray(baselineData.sample.nodes) ? baselineData.sample.nodes : sampleNodes;
        for (var nodeIndex = 0; nodeIndex < sampleNodes.length; nodeIndex += 1) {
          if (sampleNodes[nodeIndex] && typeof sampleNodes[nodeIndex].id === "string") nodes.set(sampleNodes[nodeIndex].id, sampleNodes[nodeIndex]);
        }
        for (var baseIndex = 0; baseIndex < baseSampleNodes.length; baseIndex += 1) {
          if (baseSampleNodes[baseIndex] && typeof baseSampleNodes[baseIndex].id === "string") baseNodes.set(baseSampleNodes[baseIndex].id, baseSampleNodes[baseIndex]);
        }
        var targets = [];
        var seen = new Set();
        for (var constraintIndex = 0; constraintIndex < ikConstraints.length; constraintIndex += 1) {
          var constraint = ikConstraints[constraintIndex];
          if (seen.has(constraint.target)) continue;
          var node = nodes.get(constraint.target);
          if (!node || !node.world || !validNumber(node.world.tx) || !validNumber(node.world.ty)) continue;
          var original = baseNodes.get(constraint.target) || node;
          seen.add(constraint.target);
          var chainWorlds = [];
          for (var chainIndex = 0; chainIndex < constraint.chain.length; chainIndex += 1) {
            var chainNode = nodes.get(constraint.chain[chainIndex]);
            if (chainNode && chainNode.world && validNumber(chainNode.world.tx) && validNumber(chainNode.world.ty)) {
              chainWorlds.push({ x: chainNode.world.tx, y: chainNode.world.ty });
            }
          }
          targets.push({
            nodeId: constraint.target,
            label: constraint.label,
            constraintId: constraint.constraintId,
            kind: constraint.kind,
            chain: constraint.chain.slice(),
            world: { x: node.world.tx, y: node.world.ty },
            originalWorld: { x: original.world.tx, y: original.world.ty },
            chainWorlds: chainWorlds,
          });
        }
        return targets;
      }

      function refreshOverlayAt(timeMs) {
        if (ikConstraints.length === 0 && !overlayFlags.bones && !overlayFlags.meshes && !overlayFlags.ik) {
          overlayData = null;
          return;
        }
        var active = overrideActive && scratch ? scratch : animator;
        var timeSMs = Math.max(0, validNumber(timeMs) ? timeMs : 0);
        var current = sampleFromAdapter(active, timeSMs, Boolean(overlayFlags.meshes));
        if (!current) {
          overlayData = null;
          return;
        }
        var baseline = current;
        if (overrideActive && ikConstraints.length > 0) {
          try {
            var mainSample = sampleFromAdapter(animator, timeSMs, false);
            if (mainSample) baseline = mainSample;
          } catch (_baselineError) {
            baseline = current;
          }
        }
        overlayData = {
          timeMs: timeSMs,
          nodes: current.sample.nodes,
          meshes: current.meshes,
          targets: targetsForSamples(current, baseline),
        };
      }

      function paintOverlay() {
        if (!overlayContext || !overlayCanvas) return;
        syncOverlayCanvasSize();
        var ctx = overlayContext;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
        if (!overlayData || disposed) return;
        var presentation = currentPresentation();
        var ds = deviceScaleFactor();
        if (!validNumber(ds) || ds <= 0) ds = 1;
        function point(world) {
          return worldToDeviceWith(world, presentation);
        }
        function strokeSegment(from, to, color, lineWidth, dash) {
          if (!Number.isFinite(from.x) || !Number.isFinite(from.y) || !Number.isFinite(to.x) || !Number.isFinite(to.y)) return;
          ctx.beginPath();
          if (dash) ctx.setLineDash(dash);
          else ctx.setLineDash([]);
          ctx.strokeStyle = color;
          ctx.lineWidth = lineWidth;
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        if (overlayFlags.meshes && Array.isArray(overlayData.meshes)) {
          for (var meshIndex = 0; meshIndex < overlayData.meshes.length; meshIndex += 1) {
            var mesh = overlayData.meshes[meshIndex];
            if (!mesh || !Array.isArray(mesh.positions) || !Array.isArray(mesh.indices)) continue;
            var projected = [];
            for (var vertexIndex = 0; vertexIndex < mesh.positions.length; vertexIndex += 1) {
              var vertex = mesh.positions[vertexIndex];
              if (!vertex || !validNumber(vertex.x) || !validNumber(vertex.y)) {
                projected.push(null);
              } else {
                projected.push(point(vertex));
              }
            }
            for (var index = 0; index + 2 < mesh.indices.length; index += 3) {
              var a = projected[Number(mesh.indices[index])];
              var b = projected[Number(mesh.indices[index + 1])];
              var c = projected[Number(mesh.indices[index + 2])];
              if (!a || !b || !c) continue;
              ctx.beginPath();
              ctx.moveTo(a.x, a.y);
              ctx.lineTo(b.x, b.y);
              ctx.lineTo(c.x, c.y);
              ctx.closePath();
              ctx.fillStyle = "rgba(101, 255, 207, 0.14)";
              ctx.fill();
              ctx.strokeStyle = "rgba(101, 255, 207, 0.9)";
              ctx.lineWidth = 1.2 * ds;
              ctx.stroke();
            }
          }
        }
        if (overlayFlags.bones && Array.isArray(overlayData.nodes)) {
          ctx.globalAlpha = 1;
          var nodeWorlds = new Map();
          for (var worldIndex = 0; worldIndex < overlayData.nodes.length; worldIndex += 1) {
            var worldNode = overlayData.nodes[worldIndex];
            if (worldNode && typeof worldNode.id === "string" && worldNode.world && validNumber(worldNode.world.tx) && validNumber(worldNode.world.ty)) {
              nodeWorlds.set(worldNode.id, worldNode.world);
            }
          }
          var hasVisualSet = skeletonVisual.size > 0;
          function isVisualNode(id) {
            return !hasVisualSet || skeletonVisual.has(id);
          }
          function isAuxiliaryNode(id) {
            return skeletonAuxiliary.has(id);
          }
          var drawnSegments = new Set();
          var jointPoints = new Map();
          function addJointWorld(worldX, worldY) {
            if (!validNumber(worldX) || !validNumber(worldY)) return;
            var projected = point({ x: worldX, y: worldY });
            if (!validNumber(projected.x) || !validNumber(projected.y)) return;
            var jointKey = Math.round(projected.x * 100) + ":" + Math.round(projected.y * 100);
            if (!jointPoints.has(jointKey)) jointPoints.set(jointKey, projected);
          }
          function drawBoneSegment(fromWorld, toWorld) {
            if (!fromWorld || !toWorld) return;
            if (!validNumber(fromWorld.x) || !validNumber(fromWorld.y) || !validNumber(toWorld.x) || !validNumber(toWorld.y)) return;
            var from = point(fromWorld);
            var to = point(toWorld);
            if (!validNumber(from.x) || !validNumber(from.y) || !validNumber(to.x) || !validNumber(to.y)) return;
            var dx = to.x - from.x;
            var dy = to.y - from.y;
            var lengthPx = Math.hypot(dx, dy);
            if (!Number.isFinite(lengthPx) || lengthPx <= 1e-6) return;
            var segmentKey = [Math.round(from.x * 10), Math.round(from.y * 10), Math.round(to.x * 10), Math.round(to.y * 10)].join(",");
            if (drawnSegments.has(segmentKey)) return;
            drawnSegments.add(segmentKey);
            var ux = dx / lengthPx;
            var uy = dy / lengthPx;
            var nx = -uy;
            var ny = ux;
            var lengthCss = lengthPx / ds;
            var halfWidth = Math.min(4.5, Math.max(1.25, lengthCss / 8)) * ds;
            var shoulder = Math.min(lengthPx * 0.55, halfWidth * 2);
            var sx = from.x + ux * shoulder;
            var sy = from.y + uy * shoulder;
            ctx.beginPath();
            ctx.moveTo(from.x, from.y);
            ctx.lineTo(sx + nx * halfWidth, sy + ny * halfWidth);
            ctx.lineTo(to.x, to.y);
            ctx.lineTo(sx - nx * halfWidth, sy - ny * halfWidth);
            ctx.closePath();
            ctx.fillStyle = "#b0cfe6";
            ctx.globalAlpha = 0.32;
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.lineJoin = "round";
            ctx.lineCap = "round";
            ctx.strokeStyle = "#18202d";
            ctx.lineWidth = 1.5 * ds;
            ctx.stroke();
            ctx.strokeStyle = "#b0cfe6";
            ctx.lineWidth = 0.75 * ds;
            ctx.stroke();
          }
          for (var boneIndex = 0; boneIndex < overlayData.nodes.length; boneIndex += 1) {
            var node = overlayData.nodes[boneIndex];
            if (!node || typeof node.id !== "string" || !node.world || !validNumber(node.world.tx) || !validNumber(node.world.ty)) continue;
            var length = skeletonLengths.get(node.id) || 0;
            if (length > 0) {
              var axis = Math.hypot(node.world.m11, node.world.m21);
              if (axis > 0 && Number.isFinite(axis)) {
                drawBoneSegment(
                  { x: node.world.tx, y: node.world.ty },
                  { x: node.world.tx + (node.world.m11 / axis) * length, y: node.world.ty + (node.world.m21 / axis) * length }
                );
              }
            } else if (skeletonLengthMissing.has(node.id) && !isAuxiliaryNode(node.id) && isVisualNode(node.id)) {
              var parentId = skeletonParents.get(node.id);
              var parentWorld = parentId ? nodeWorlds.get(parentId) : null;
              if (parentWorld && !isAuxiliaryNode(parentId) && (parentId === "root" || isVisualNode(parentId))) {
                drawBoneSegment({ x: parentWorld.tx, y: parentWorld.ty }, { x: node.world.tx, y: node.world.ty });
                addJointWorld(parentWorld.tx, parentWorld.ty);
              }
            }
            if (length > 0 || (isVisualNode(node.id) && !isAuxiliaryNode(node.id))) {
              addJointWorld(node.world.tx, node.world.ty);
            }
          }
          jointPoints.forEach(function (jointPoint) {
            ctx.globalAlpha = 1;
            ctx.beginPath();
            ctx.arc(jointPoint.x, jointPoint.y, 2.5 * ds, 0, Math.PI * 2);
            ctx.fillStyle = "#b0cfe6";
            ctx.fill();
            ctx.strokeStyle = "#18202d";
            ctx.lineWidth = ds;
            ctx.stroke();
          });
          ctx.lineCap = "round";
        }
        if (overlayFlags.ik && Array.isArray(overlayData.targets)) {
          for (var targetIndex = 0; targetIndex < overlayData.targets.length; targetIndex += 1) {
            var target = overlayData.targets[targetIndex];
            if (!target || !target.world) continue;
            if (Array.isArray(target.chainWorlds) && target.chainWorlds.length > 0) {
              for (var chainIndex = 1; chainIndex < target.chainWorlds.length; chainIndex += 1) {
                strokeSegment(point(target.chainWorlds[chainIndex - 1]), point(target.chainWorlds[chainIndex]), "rgba(255, 159, 67, 0.85)", 1.8 * ds);
              }
              var tipPoint = point(target.chainWorlds[target.chainWorlds.length - 1]);
              var targetPoint = point(target.world);
              strokeSegment(tipPoint, targetPoint, "rgba(255, 159, 67, 0.75)", 1.4 * ds, [5 * ds, 4 * ds]);
            }
            if (target.originalWorld && Math.abs(target.originalWorld.x - target.world.x) + Math.abs(target.originalWorld.y - target.world.y) > 0.000001) {
              var originalPoint = point(target.originalWorld);
              ctx.beginPath();
              ctx.rect(originalPoint.x - 4 * ds, originalPoint.y - 4 * ds, 8 * ds, 8 * ds);
              ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
              ctx.lineWidth = 1.2 * ds;
              ctx.stroke();
            }
            var handle = point(target.world);
            var active = Boolean(activePointer && activePointer.nodeId === target.nodeId);
            ctx.beginPath();
            ctx.arc(handle.x, handle.y, 9 * ds, 0, Math.PI * 2);
            ctx.fillStyle = active ? "rgba(255, 159, 67, 0.35)" : "rgba(255, 159, 67, 0.12)";
            ctx.fill();
            ctx.strokeStyle = "rgba(10, 16, 24, 0.78)";
            ctx.lineWidth = 4 * ds;
            ctx.stroke();
            ctx.strokeStyle = active ? "#ffe0b2" : "#ff9f43";
            ctx.lineWidth = 2 * ds;
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(handle.x - 13 * ds, handle.y);
            ctx.lineTo(handle.x - 5 * ds, handle.y);
            ctx.moveTo(handle.x + 5 * ds, handle.y);
            ctx.lineTo(handle.x + 13 * ds, handle.y);
            ctx.moveTo(handle.x, handle.y - 13 * ds);
            ctx.lineTo(handle.x, handle.y - 5 * ds);
            ctx.moveTo(handle.x, handle.y + 5 * ds);
            ctx.lineTo(handle.x, handle.y + 13 * ds);
            ctx.strokeStyle = active ? "#ffe0b2" : "#ff9f43";
            ctx.lineWidth = 2 * ds;
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      function applyTargetOverride(nodeId, world) {
        if (!documentSnapshot || !AnimatorCtor) return false;
        var skeleton = documentSnapshot.skeleton && Array.isArray(documentSnapshot.skeleton.nodes) ? documentSnapshot.skeleton.nodes : [];
        var nodeDef = null;
        var parentId = null;
        for (var index = 0; index < skeleton.length; index += 1) {
          if (skeleton[index] && skeleton[index].id === nodeId) {
            nodeDef = skeleton[index];
            parentId = skeleton[index].parent || null;
            break;
          }
        }
        if (!nodeDef) return false;
        var parentWorld = null;
        try {
          var mainData = sampleFromAdapter(animator, lastTimeMs, false);
          if (mainData && Array.isArray(mainData.sample.nodes) && parentId) {
            for (var parentIndex = 0; parentIndex < mainData.sample.nodes.length; parentIndex += 1) {
              if (mainData.sample.nodes[parentIndex] && mainData.sample.nodes[parentIndex].id === parentId) {
                parentWorld = mainData.sample.nodes[parentIndex].world;
                break;
              }
            }
          }
        } catch (_sampleError) {
          return false;
        }
        var local = localTranslationForWorld(nodeDef, parentWorld, world);
        if (!local) return false;
        var nextLocal = cloneTransform(nodeDef.local);
        nextLocal.translation = { x: local.x, y: local.y };
        var commands = [];
        try {
          var clips = Array.isArray(documentSnapshot.clips) ? documentSnapshot.clips : [];
          var clipDef = null;
          for (var clipIndex = 0; clipIndex < clips.length; clipIndex += 1) {
            if (clips[clipIndex] && clips[clipIndex].id === clip.id) { clipDef = clips[clipIndex]; break; }
          }
          if (clipDef && Array.isArray(clipDef.transform_tracks)) {
            for (var trackIndex = 0; trackIndex < clipDef.transform_tracks.length; trackIndex += 1) {
              var track = clipDef.transform_tracks[trackIndex];
              if (!track || track.node !== nodeId || !Array.isArray(track.translation)) continue;
              for (var keyIndex = 0; keyIndex < track.translation.length; keyIndex += 1) {
                var key = track.translation[keyIndex];
                if (key && validNumber(key.time_s)) {
                  commands.push({ type: "remove_keyframe", clip: clip.id, node: nodeId, channel: "translation", time_s: key.time_s });
                }
              }
            }
          }
        } catch (_keyError) {
          return false;
        }
        commands.push({ type: "set_node_pose", node: nodeId, local: nextLocal });
        var command = commands.length > 1 ? { type: "batch", commands: commands } : commands[0];
        try {
          if (!scratch) scratch = new AnimatorCtor();
          if (!scratch) return false;
          var loaded = parseEnvelope(scratch.load_json(baselineDocumentJson), "scratch document load");
          var baseRevision = validNumber(loaded.revision) ? loaded.revision : (typeof scratch.revision === "function" ? scratch.revision() : 0);
          parseEnvelope(scratch.apply_command_json(JSON.stringify({ base_revision: baseRevision, command: command })), "scratch target edit");
          var exported = parseEnvelope(scratch.export_ron(), "scratch RON export");
          if (typeof exported.document !== "string") return false;
          renderer.preview_ron(exported.document);
          overrideActive = true;
          return true;
        } catch (_applyError) {
          return false;
        }
      }

      function clearTargetOverride() {
        activePointer = null;
        if (overrideActive) {
          overrideActive = false;
          try {
            renderer.clear_preview();
          } catch (_clearError) {
            /* A lost renderer cannot preview anyway. */
          }
        }
        if (hasDrawn) {
          renderFrame(lastTimeMs);
        } else {
          try {
            ensureOverlayCanvas();
            refreshOverlayAt(lastTimeMs);
            paintOverlay();
          } catch (_overlayError) {
            overlayData = null;
          }
        }
      }

      function setOverlayFlags(flags) {
        if (disposed) throw modeError("disposed", "the live player has been disposed");
        if (!flags || typeof flags !== "object") {
          throw modeError("invalid_arguments", "setOverlayFlags requires an object");
        }
        var changed = false;
        if (typeof flags.bones === "boolean" && flags.bones !== overlayFlags.bones) { overlayFlags.bones = flags.bones; changed = true; }
        if (typeof flags.meshes === "boolean" && flags.meshes !== overlayFlags.meshes) { overlayFlags.meshes = flags.meshes; changed = true; }
        if (typeof flags.ik === "boolean" && flags.ik !== overlayFlags.ik) { overlayFlags.ik = flags.ik; changed = true; }
        ensureOverlayCanvas();
        if (changed || !overlayData) {
          try {
            refreshOverlayAt(lastTimeMs);
          } catch (_refreshError) {
            overlayData = null;
          }
        }
        paintOverlay();
        return { bones: overlayFlags.bones, meshes: overlayFlags.meshes, ik: overlayFlags.ik };
      }

      function listIkTargets() {
        if (disposed) return [];
        ensureOverlayCanvas();
        if (!overlayData) {
          try {
            refreshOverlayAt(lastTimeMs);
          } catch (_refreshError) {
            overlayData = null;
          }
        }
        if (!overlayData || !Array.isArray(overlayData.targets)) return [];
        var result = [];
        for (var index = 0; index < overlayData.targets.length; index += 1) {
          var target = overlayData.targets[index];
          result.push({
            nodeId: target.nodeId,
            label: target.label,
            world: [target.world.x, target.world.y],
            originalWorld: [target.originalWorld.x, target.originalWorld.y],
          });
        }
        return result;
      }

      function resetInteractiveTargets() {
        if (disposed) return;
        clearTargetOverride();
      }

      function sampleAt(timeMs) {
        if (disposed) throw modeError("disposed", "the live player has been disposed");
        if (!validNumber(timeMs)) throw modeError("invalid_arguments", "sampleAt(timeMs) requires a finite number");
        var sampleMs = Math.max(0, timeMs);
        var active = overrideActive && scratch ? scratch : animator;
        var current = sampleFromAdapter(active, sampleMs, true);
        if (!current) throw modeError("wasm_load_failed", "the live pose could not be sampled");
        var baseline = current;
        if (overrideActive && ikConstraints.length > 0) {
          try {
            var mainSample = sampleFromAdapter(animator, sampleMs, false);
            if (mainSample) baseline = mainSample;
          } catch (_baselineError) {
            baseline = current;
          }
        }
        var targets = targetsForSamples(current, baseline);
        var ikTargets = [];
        for (var index = 0; index < targets.length; index += 1) {
          var target = targets[index];
          var chainWorlds = [];
          for (var chainIndex = 0; chainIndex < target.chainWorlds.length; chainIndex += 1) {
            chainWorlds.push([target.chainWorlds[chainIndex].x, target.chainWorlds[chainIndex].y]);
          }
          ikTargets.push({
            nodeId: target.nodeId,
            label: target.label,
            world: [target.world.x, target.world.y],
            originalWorld: [target.originalWorld.x, target.originalWorld.y],
            chainWorlds: chainWorlds,
          });
        }
        var nodes = [];
        for (var nodeIndex = 0; nodeIndex < current.sample.nodes.length; nodeIndex += 1) {
          var node = current.sample.nodes[nodeIndex];
          nodes.push({ id: node.id, parent: node.parent, local: node.local, world: node.world });
        }
        return { timeMs: sampleMs, nodes: nodes, meshes: current.meshes, ikTargets: ikTargets };
      }

      function setInteractiveTarget(nodeId, world) {
        if (disposed) return false;
        if (typeof nodeId !== "string" || !nodeId) return false;
        if (!world || typeof world !== "object" || !validNumber(world.x) || !validNumber(world.y)) return false;
        var exposed = false;
        for (var index = 0; index < ikConstraints.length; index += 1) {
          if (ikConstraints[index].target === nodeId) { exposed = true; break; }
        }
        if (!exposed) return false;
        if (!applyTargetOverride(nodeId, { x: world.x, y: world.y })) return false;
        if (hasDrawn) {
          renderFrame(lastTimeMs);
        } else {
          ensureOverlayCanvas();
          refreshOverlayAt(lastTimeMs);
          paintOverlay();
        }
        return true;
      }

      function pointerDown(xCss, yCss, pointerId) {
        if (disposed) return false;
        if (!validNumber(xCss) || !validNumber(yCss)) return false;
        if (!overlayFlags.ik) return false;
        ensureOverlayCanvas();
        if (!overlayData) {
          try {
            refreshOverlayAt(lastTimeMs);
          } catch (_refreshError) {
            return false;
          }
        }
        if (!overlayData || !Array.isArray(overlayData.targets) || overlayData.targets.length === 0) return false;
        var presentation = currentPresentation();
        var ds = deviceScaleFactor();
        if (!validNumber(ds) || ds <= 0) ds = 1;
        var pointDevice = cssToDevicePoint(xCss, yCss);
        var best = null;
        var bestDistance = 18 * ds;
        for (var index = 0; index < overlayData.targets.length; index += 1) {
          var target = overlayData.targets[index];
          var targetDevice = worldToDeviceWith(target.world, presentation);
          var distance = Math.hypot(targetDevice.x - pointDevice.x, targetDevice.y - pointDevice.y);
          if (distance <= bestDistance) {
            bestDistance = distance;
            best = target;
          }
        }
        if (!best) return false;
        var pointerWorld = deviceToWorld(pointDevice.x, pointDevice.y);
        if (!pointerWorld) return false;
        activePointer = {
          pointerId: pointerId,
          nodeId: best.nodeId,
          offsetX: best.world.x - pointerWorld.x,
          offsetY: best.world.y - pointerWorld.y,
        };
        paintOverlay();
        return true;
      }

      function updatePointerTarget(xCss, yCss) {
        if (!activePointer) return false;
        if (!validNumber(xCss) || !validNumber(yCss)) return false;
        var pointDevice = cssToDevicePoint(xCss, yCss);
        var pointerWorld = deviceToWorld(pointDevice.x, pointDevice.y);
        if (!pointerWorld) return false;
        var wanted = { x: pointerWorld.x + activePointer.offsetX, y: pointerWorld.y + activePointer.offsetY };
        if (!applyTargetOverride(activePointer.nodeId, wanted)) return false;
        if (hasDrawn) {
          renderFrame(lastTimeMs);
        } else {
          ensureOverlayCanvas();
          refreshOverlayAt(lastTimeMs);
          paintOverlay();
        }
        return true;
      }

      function pointerMove(xCss, yCss, pointerId) {
        if (disposed || !activePointer || pointerId !== activePointer.pointerId) return false;
        try {
          return updatePointerTarget(xCss, yCss);
        } catch (_moveError) {
          return false;
        }
      }

      function pointerUp(xCss, yCss, pointerId) {
        if (disposed || !activePointer || pointerId !== activePointer.pointerId) return false;
        try {
          if (validNumber(xCss) && validNumber(yCss)) updatePointerTarget(xCss, yCss);
        } catch (_upError) {
          /* Keep the last accepted live target. */
        }
        activePointer = null;
        try {
          paintOverlay();
        } catch (_paintError) {
          /* Overlay cleanup is best effort. */
        }
        return true;
      }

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
        overlayCapabilities: {
          bones: skeletonLengths.size > 0,
          meshes: hasMeshAttachments,
          ik: ikConstraints.length > 0,
        },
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
        setOverlayFlags: setOverlayFlags,
        listIkTargets: listIkTargets,
        resetInteractiveTargets: resetInteractiveTargets,
        setInteractiveTarget: setInteractiveTarget,
        sampleAt: sampleAt,
        pointerDown: pointerDown,
        pointerMove: pointerMove,
        pointerUp: pointerUp,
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
