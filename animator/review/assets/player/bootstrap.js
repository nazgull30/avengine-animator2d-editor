/* global globalThis */
(function (global) {
  'use strict';

  var RP = (global.ReviewPlayer = global.ReviewPlayer || {});
  var CACHE_LIMIT_BYTES = 64 * 1024 * 1024;

  var MESSAGES = {
    en: {
      openError: 'This review file could not be opened.',
      unsupported: 'This review file uses an unsupported mode or format.',
      invalid: 'The embedded review data is incomplete or invalid.'
    },
    ru: {
      openError: 'Не удалось открыть файл просмотра.',
      unsupported: 'Файл просмотра использует неподдерживаемый режим или формат.',
      invalid: 'Встроенные данные просмотра неполны или повреждены.'
    }
  };

  function languageOf(deck) {
    var language = deck && deck.language ? String(deck.language) : '';
    if (!language && typeof navigator !== 'undefined' && navigator.language) language = navigator.language;
    return /^ru(?:[-_]|$)/i.test(language) ? 'ru' : 'en';
  }

  function text(lang, key) {
    var dict = MESSAGES[lang] || MESSAGES.en;
    return dict[key] || MESSAGES.en[key];
  }

  function decodeBase64(encoded) {
    var raw = String(encoded || '').trim();
    if (/\s/.test(raw)) raw = raw.replace(/\s+/g, '');
    if (typeof Uint8Array.fromBase64 === 'function') {
      return Uint8Array.fromBase64(raw);
    }
    if (typeof global.atob !== 'function') {
      throw new Error('base64_unavailable');
    }
    var binary = global.atob(raw);
    var length = binary.length;
    var bytes = new Uint8Array(length);
    for (var i = 0; i < length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function createPayloadReader(doc) {
    var elements = new Map();
    var nodes = doc.querySelectorAll('script[data-payload]');
    for (var i = 0; i < nodes.length; i += 1) {
      var id = nodes[i].getAttribute('data-payload');
      if (id) elements.set(id, nodes[i]);
    }
    var cache = new Map();
    var cachedBytes = 0;

    function evict() {
      while (cachedBytes > CACHE_LIMIT_BYTES && cache.size > 0) {
        var oldestKey = cache.keys().next().value;
        var oldest = cache.get(oldestKey);
        cache.delete(oldestKey);
        cachedBytes -= oldest.length;
      }
    }

    return function payload(id) {
      if (typeof id !== 'string' || !id) {
        var missing = new Error('missing_payload');
        missing.code = 'missing_payload';
        throw missing;
      }
      if (cache.has(id)) {
        var cached = cache.get(id);
        cache.delete(id);
        cache.set(id, cached);
        return cached;
      }
      var element = elements.get(id);
      if (!element) {
        var absent = new Error('missing_payload');
        absent.code = 'missing_payload';
        throw absent;
      }
      var bytes;
      try {
        bytes = decodeBase64(element.textContent || '');
      } catch (error) {
        var decodeError = new Error('payload_decode_failed');
        decodeError.code = 'payload_decode_failed';
        throw decodeError;
      }
      if (bytes.length <= CACHE_LIMIT_BYTES) {
        cache.set(id, bytes);
        cachedBytes += bytes.length;
        evict();
      }
      return bytes;
    };
  }

  function parseDeck(doc) {
    var element = doc.getElementById('review-deck');
    if (!element) throw new Error('invalid_deck');
    var raw = element.textContent || '';
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error('invalid_deck');
    }
    if (!parsed || typeof parsed !== 'object') throw new Error('invalid_deck');
    if (parsed.format !== 'avengine.animator.review' || parsed.version !== 1) {
      var formatError = new Error('unsupported_format');
      formatError.code = 'unsupported_format';
      throw formatError;
    }
    var mode = parsed.mode === 'wasm' ? 'interactive' : parsed.mode;
    if (mode !== 'interactive') {
      var modeError = new Error('unsupported_mode');
      modeError.code = 'unsupported_mode';
      throw modeError;
    }
    if (!Array.isArray(parsed.projects) || parsed.projects.length === 0) {
      throw new Error('invalid_deck');
    }
    return parsed;
  }

  function peekLanguage(doc) {
    try {
      var element = doc.getElementById('review-deck');
      if (element) {
        var parsed = JSON.parse(element.textContent || 'null');
        if (parsed && typeof parsed === 'object') return languageOf(parsed);
      }
    } catch (ignored) {
      /* fall through to navigator language */
    }
    return languageOf(null);
  }

  function showFatal(doc, root, lang, title, detail) {
    if (typeof RP.renderFatalReview === 'function') {
      RP.renderFatalReview(doc, root, title, detail);
    } else {
      root.replaceChildren();
      var panel = doc.createElement('div');
      panel.className = 'review-fatal';
      panel.setAttribute('role', 'alert');
      var heading = doc.createElement('h1');
      heading.textContent = title;
      panel.appendChild(heading);
      if (detail) {
        var paragraph = doc.createElement('p');
        paragraph.textContent = detail;
        panel.appendChild(paragraph);
      }
      root.appendChild(panel);
    }
    doc.documentElement.lang = lang;
    doc.documentElement.dataset.reviewReady = 'true';
    doc.documentElement.dataset.reviewState = 'error';
  }

  function boot() {
    var doc = global.document;
    if (!doc) return;
    var root = doc.getElementById('review-root');
    if (!root) return;
    var deck = null;
    var lang = 'en';
    try {
      deck = parseDeck(doc);
      lang = languageOf(deck);
      doc.documentElement.lang = lang;
      if (deck.title) doc.title = String(deck.title);
    } catch (error) {
      var reason = error && (error.code === 'unsupported_mode' || error.code === 'unsupported_format')
        ? 'unsupported'
        : 'invalid';
      var fatalLang = peekLanguage(doc);
      showFatal(doc, root, fatalLang, text(fatalLang, 'openError'), text(fatalLang, reason === 'invalid' ? 'invalid' : 'unsupported'));
      return;
    }
    if (typeof RP.mountReviewPlayer !== 'function' || typeof RP.openMode !== 'function') {
      showFatal(doc, root, lang, text(lang, 'openError'), text(lang, 'unsupported'));
      return;
    }
    try {
      var payload = createPayloadReader(doc);
      RP.mountReviewPlayer({ deck: deck, root: root, payload: payload });
      doc.documentElement.dataset.reviewReady = 'true';
      doc.documentElement.dataset.reviewLang = lang;
    } catch (error) {
      showFatal(doc, root, lang, text(lang, 'openError'), text(lang, 'invalid'));
    }
  }

  RP.createReviewPayloadReader = createPayloadReader;

  if (global.document && (global.document.readyState === 'loading')) {
    global.document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else if (global.document) {
    boot();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
