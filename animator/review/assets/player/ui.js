/* global globalThis */
(function (global) {
  'use strict';

  var RP = (global.ReviewPlayer = global.ReviewPlayer || {});
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var STRINGS = {
    en: {
      brand: 'Animator Review',
      kicker: 'Animation review',
      projects: 'Characters',
      clips: 'Animations',
      live: 'Live',
      loading: 'Loading animation…',
      loadError: 'Playback is unavailable for this clip.',
      openError: 'This review file could not be opened.',
      unsupported: 'This review file uses an unsupported mode or format.',
      noClips: 'This review file contains no animation clips.',
      notice: 'Interactive mode embeds rig data and textures that can be extracted from this file.',
      duration: 'Duration',
      hold: 'Hold before repeat',
      still: 'Static pose',
      frame: 'Frame {index} / {total}',
      play: 'Play',
      pause: 'Pause',
      restart: 'Restart',
      prevFrame: 'Previous frame (Shift + ←)',
      nextFrame: 'Next frame (Shift + →)',
      speed: 'Playback speed',
      loop: 'Repeat',
      scrub: 'Playback position',
      transport: 'Playback controls',
      camera: 'View controls',
      zoomIn: 'Zoom in',
      zoomOut: 'Zoom out',
      resetView: 'Reset view',
      overlays: 'Overlays',
      bones: 'Bones',
      meshes: 'Meshes',
      ikTargets: 'IK targets',
      resetIk: 'Reset IK',
      warnings: 'Warnings ({count})',
      hintPlay: 'Play / pause',
      hintSwitch: 'Character / animation',
      hintStep: 'Step frame',
      timeUnit: 's'
    },
    ru: {
      brand: 'Просмотр анимаций',
      kicker: 'Просмотр анимаций',
      projects: 'Персонажи',
      clips: 'Анимации',
      live: 'В реальном времени',
      loading: 'Загрузка анимации…',
      loadError: 'Воспроизведение этого клипа недоступно.',
      openError: 'Не удалось открыть файл просмотра.',
      unsupported: 'Файл просмотра использует неподдерживаемый режим или формат.',
      noClips: 'В файле просмотра нет клипов анимации.',
      notice: 'Интерактивный режим содержит данные рига и текстуры, которые можно извлечь из файла.',
      duration: 'Длительность',
      hold: 'Пауза перед повтором',
      still: 'Статичная поза',
      frame: 'Кадр {index} / {total}',
      play: 'Воспроизвести',
      pause: 'Пауза',
      restart: 'Сначала',
      prevFrame: 'Предыдущий кадр (Shift + ←)',
      nextFrame: 'Следующий кадр (Shift + →)',
      speed: 'Скорость воспроизведения',
      loop: 'Повтор',
      scrub: 'Позиция воспроизведения',
      transport: 'Управление воспроизведением',
      camera: 'Управление видом',
      zoomIn: 'Приблизить',
      zoomOut: 'Отдалить',
      resetView: 'Сбросить вид',
      overlays: 'Наложения',
      bones: 'Кости',
      meshes: 'Меши',
      ikTargets: 'Цели IK',
      resetIk: 'Сбросить IK',
      warnings: 'Предупреждения ({count})',
      hintPlay: 'Пауза / продолжить',
      hintSwitch: 'Персонаж / анимация',
      hintStep: 'Шаг по кадрам',
      timeUnit: 'с'
    }
  };

  function normalizeLang(language) {
    return /^ru(?:[-_]|$)/i.test(String(language || '')) ? 'ru' : 'en';
  }

  function makeTranslator(language) {
    var lang = normalizeLang(language);
    var dict = STRINGS[lang];
    var fallback = STRINGS.en;
    return function t(key, params) {
      var text = dict[key] !== undefined ? dict[key] : (fallback[key] !== undefined ? fallback[key] : key);
      if (params) {
        text = text.replace(/\{(\w+)\}/g, function (match, name) {
          return params[name] !== undefined ? String(params[name]) : match;
        });
      }
      return text;
    };
  }

  function safeColor(value, fallback) {
    return /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(String(value || '')) ? String(value) : fallback;
  }

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function createElement(doc, tag, className, attrs) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (attrs) {
      Object.keys(attrs).forEach(function (name) {
        if (name === 'text') {
          node.textContent = attrs[name];
        } else if (name === 'dataset') {
          Object.keys(attrs.dataset).forEach(function (key) {
            node.dataset[key] = String(attrs.dataset[key]);
          });
        } else if (attrs[name] === true) {
          node.setAttribute(name, '');
        } else if (attrs[name] !== false && attrs[name] !== null && attrs[name] !== undefined) {
          node.setAttribute(name, String(attrs[name]));
        }
      });
    }
    return node;
  }

  function createIcon(doc, name) {
    var svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    function addPath(d, attrs) {
      var path = doc.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      if (attrs) Object.keys(attrs).forEach(function (key) { path.setAttribute(key, attrs[key]); });
      svg.appendChild(path);
    }
    if (name === 'play') {
      addPath('M8 5v14l11-7Z', { fill: 'currentColor', stroke: 'none' });
    } else if (name === 'pause') {
      addPath('M7 5h3v14H7zM14 5h3v14h-3z', { fill: 'currentColor', stroke: 'none' });
    } else if (name === 'prev') {
      addPath('M6 5v14', { fill: 'none' });
      addPath('M18 5 8 12l10 7Z', { fill: 'currentColor', stroke: 'none' });
    } else if (name === 'next') {
      addPath('M18 5v14', { fill: 'none' });
      addPath('M6 5l10 7-10 7Z', { fill: 'currentColor', stroke: 'none' });
    } else if (name === 'restart') {
      addPath('M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5', { fill: 'none' });
    } else if (name === 'zoom-in') {
      addPath('M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 20 20M10.5 8v5M8 10.5h5', { fill: 'none' });
    } else if (name === 'zoom-out') {
      addPath('M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 20 20M8 10.5h5', { fill: 'none' });
    } else if (name === 'reset-view') {
      addPath('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z', { fill: 'none' });
    } else if (name === 'brand') {
      svg.setAttribute('viewBox', '0 0 40 46');
      addPath('M3 9 20 2l17 7v14q0 11-17 20Q3 34 3 23Z', { fill: 'none', 'stroke-width': '2' });
      addPath('m9 13 11 19 11-19-11 8Z', { fill: 'currentColor', stroke: 'none' });
    }
    return svg;
  }

  function monogram(name, lang) {
    var text = String(name || '').trim();
    if (!text) return '?';
    var chars = Array.from(text);
    var first = chars.length ? chars[0] : '?';
    try {
      return first.toLocaleUpperCase(lang === 'ru' ? 'ru-RU' : 'en-US');
    } catch (ignored) {
      return first.toUpperCase();
    }
  }

  function hashString(value) {
    var hash = 0;
    var text = String(value || '');
    for (var i = 0; i < text.length; i += 1) {
      hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
  }

  function formatNumber(ms, lang) {
    var value = Number(ms) / 1000;
    if (!isFinite(value)) value = 0;
    try {
      return value.toLocaleString(lang === 'ru' ? 'ru-RU' : 'en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
    } catch (ignored) {
      return value.toFixed(2);
    }
  }

  function formatSeconds(ms, lang, t) {
    return formatNumber(ms, lang) + ' ' + t('timeUnit');
  }

  function formatSpeed(value, lang) {
    var number = Number(value);
    var text;
    try {
      text = number.toLocaleString(lang === 'ru' ? 'ru-RU' : 'en-US', { maximumFractionDigits: 2 });
    } catch (ignored) {
      text = String(number);
    }
    return text + '×';
  }

  function formatBackend(backend) {
    var value = String(backend || '').toLowerCase();
    if (value === 'webgl2') return 'WebGL2';
    if (value === 'webgpu') return 'WebGPU';
    return backend ? String(backend) : '';
  }

  function isFormControl(target) {
    if (!target || !target.tagName) return false;
    var tag = target.tagName.toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return true;
    if (target.isContentEditable) return true;
    if (typeof target.getAttribute === 'function' && target.getAttribute('role') === 'slider') return true;
    return false;
  }

  function isSpaceTarget(target) {
    if (isFormControl(target)) return true;
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(target.closest('button, a, summary, [contenteditable]'));
  }

  function findProjectIndex(projects, id) {
    for (var i = 0; i < projects.length; i += 1) {
      if (projects[i].id === id) return i;
    }
    return -1;
  }

  function findClipIndex(project, id) {
    if (!project || !Array.isArray(project.clips)) return -1;
    for (var i = 0; i < project.clips.length; i += 1) {
      if (project.clips[i].id === id) return i;
    }
    return -1;
  }

  function renderFatal(doc, root, title, detail) {
    root.replaceChildren();
    var panel = createElement(doc, 'div', 'review-fatal');
    panel.setAttribute('role', 'alert');
    panel.appendChild(createElement(doc, 'h1', null, { text: title }));
    if (detail) panel.appendChild(createElement(doc, 'p', null, { text: detail }));
    root.appendChild(panel);
  }

  function mountReviewPlayer(options) {
    var deck = options.deck;
    var root = options.root;
    var payload = options.payload;
    var doc = root.ownerDocument || document;
    var lang = normalizeLang(deck.language);
    var t = makeTranslator(lang);
    var projects = Array.isArray(deck.projects) ? deck.projects : [];
    var capture = deck.capture || {};
    var captureWidth = Number(capture.width) > 0 ? Number(capture.width) : 1280;
    var captureHeight = Number(capture.height) > 0 ? Number(capture.height) : 960;
    var aspectRatio = captureWidth / captureHeight;

    doc.documentElement.lang = lang;
    doc.title = deck.title ? String(deck.title) : t('brand');
    var background = safeColor(deck.background, '#F1EEE6');
    doc.documentElement.style.setProperty('--rv-paper', background);
    doc.body.style.background = background;

    if (!projects.length) {
      renderFatal(doc, root, t('openError'), t('noClips'));
      return null;
    }
    var initialProject = projects[0];
    if (deck.player && deck.player.defaultProject) {
      for (var pi = 0; pi < projects.length; pi += 1) {
        if (projects[pi].id === deck.player.defaultProject) { initialProject = projects[pi]; break; }
      }
    }
    if (!initialProject || !Array.isArray(initialProject.clips) || !initialProject.clips.length) {
      renderFatal(doc, root, t('openError'), t('noClips'));
      return null;
    }

    var state = RP.createPlaybackState({ deck: deck, mode: deck.mode });
    var disposed = false;
    var loadSequence = 0;
    var abortController = null;
    var pendingLoad = Promise.resolve();
    var activeView = null;
    var viewSupportsZoom = false;
    var overlayFlags = { bones: false, meshes: false, ik: true };
    var lastProjectId = null;
    var lastClipId = null;
    var lastStatusKey = null;
    var errorText = '';

    root.replaceChildren();
    var app = createElement(doc, 'div', 'review-app');
    root.appendChild(app);

    /* Sidebar */
    var aside = createElement(doc, 'aside', 'review-sidebar');
    var brand = createElement(doc, 'div', 'review-brand');
    brand.appendChild(createIcon(doc, 'brand'));
    brand.appendChild(createElement(doc, 'span', null, { text: t('brand') }));
    aside.appendChild(brand);
    var sideSection = createElement(doc, 'div', 'review-sidebar-section');
    sideSection.appendChild(createElement(doc, 'p', 'review-kicker', { text: t('projects') }));
    var projectNav = createElement(doc, 'nav', 'review-projects', {
      'aria-label': t('projects'),
      dataset: { reviewProjects: 'true' }
    });
    var thumbPalette = ['#efe2c8', '#dfe9e2', '#f2dcd3', '#e6e0ef', '#dbe7f0', '#eee6c9'];
    projects.forEach(function (project) {
      var name = project.name ? String(project.name) : String(project.id);
      var button = createElement(doc, 'button', 'review-project', {
        type: 'button',
        title: name,
        dataset: { projectId: project.id }
      });
      var thumb = createElement(doc, 'span', 'review-thumb', { 'aria-hidden': 'true', text: monogram(name, lang) });
      thumb.style.background = thumbPalette[hashString(project.id + name) % thumbPalette.length];
      button.appendChild(thumb);
      button.appendChild(createElement(doc, 'span', 'review-project-name', { text: name }));
      button.addEventListener('click', function () { state.selectProject(project.id); });
      projectNav.appendChild(button);
    });
    sideSection.appendChild(projectNav);
    aside.appendChild(sideSection);
    var sidebarFoot = createElement(doc, 'div', 'review-sidebar-foot');
    function addHint(keys, text) {
      var line = createElement(doc, 'p');
      keys.forEach(function (key, index) {
        if (index) line.appendChild(doc.createTextNode(' '));
        line.appendChild(createElement(doc, 'kbd', null, { text: key }));
      });
      line.appendChild(doc.createTextNode(' ' + text));
      sidebarFoot.appendChild(line);
    }
    addHint(['Space'], t('hintPlay'));
    addHint(['←', '→', '↑', '↓'], t('hintSwitch'));
    addHint(['Shift', '←', '→'], t('hintStep'));
    aside.appendChild(sidebarFoot);
    app.appendChild(aside);

    /* Main */
    var main = createElement(doc, 'main', 'review-main');
    var header = createElement(doc, 'header', 'review-header');
    var heading = createElement(doc, 'div', 'review-heading');
    heading.appendChild(createElement(doc, 'p', 'review-kicker', { text: t('kicker') }));
    var projectTitle = createElement(doc, 'h1', 'review-project-title', { dataset: { reviewProjectTitle: 'true' } });
    heading.appendChild(projectTitle);
    header.appendChild(heading);
    var badges = createElement(doc, 'div', 'review-badges');
    var liveBadge = createElement(doc, 'span', 'review-badge review-badge-live', {
      dataset: { reviewBackend: 'true' },
      text: t('live')
    });
    badges.appendChild(liveBadge);
    header.appendChild(badges);
    main.appendChild(header);

    var clipbar = createElement(doc, 'div', 'review-clipbar');
    var clipsGroup = createElement(doc, 'div', 'review-clips', {
      role: 'group',
      'aria-label': t('clips'),
      dataset: { reviewClips: 'true' }
    });
    clipbar.appendChild(clipsGroup);
    main.appendChild(clipbar);

    var stage = createElement(doc, 'section', 'review-stage');
    var viewport = createElement(doc, 'div', 'review-stage-viewport', {
      dataset: { reviewStage: 'true' }
    });
    var frame = createElement(doc, 'div', 'review-stage-frame', {
      dataset: { reviewFrame: 'true' }
    });
    var canvas = createElement(doc, 'canvas', 'review-canvas', {
      role: 'img',
      dataset: { reviewCanvas: 'true' }
    });
    canvas.width = captureWidth;
    canvas.height = captureHeight;
    frame.appendChild(canvas);
    var loadingOverlay = createElement(doc, 'div', 'review-stage-overlay review-stage-loading', {
      role: 'status',
      dataset: { reviewLoading: 'true' },
      hidden: true
    });
    loadingOverlay.appendChild(createElement(doc, 'div', 'review-spinner', { 'aria-hidden': 'true' }));
    var loadingText = createElement(doc, 'p', null, { text: t('loading') });
    loadingOverlay.appendChild(loadingText);
    frame.appendChild(loadingOverlay);
    var errorOverlay = createElement(doc, 'div', 'review-stage-overlay review-stage-error', {
      role: 'alert',
      dataset: { reviewError: 'true' },
      hidden: true
    });
    var errorTextNode = createElement(doc, 'p');
    errorOverlay.appendChild(errorTextNode);
    frame.appendChild(errorOverlay);
    viewport.appendChild(frame);

    var zoomControls = createElement(doc, 'div', 'review-zoom-controls', {
      role: 'group',
      'aria-label': t('camera')
    });
    function zoomButton(action, iconName, label) {
      var button = createElement(doc, 'button', null, {
        type: 'button',
        title: label,
        'aria-label': label,
        dataset: { action: action }
      });
      button.appendChild(createIcon(doc, iconName));
      button.addEventListener('click', function () {
        if (action === 'zoom-in') applyZoom(1.25, null, null, canvas);
        else if (action === 'zoom-out') applyZoom(0.8, null, null, canvas);
        else state.resetViewCamera();
      });
      zoomControls.appendChild(button);
      return button;
    }
    var zoomOutButton = zoomButton('zoom-out', 'zoom-out', t('zoomOut'));
    var zoomReadout = createElement(doc, 'span', 'review-zoom-readout', {
      dataset: { reviewZoom: 'true' },
      text: '100%'
    });
    zoomControls.appendChild(zoomReadout);
    var zoomInButton = zoomButton('zoom-in', 'zoom-in', t('zoomIn'));
    var resetViewButton = zoomButton('reset-view', 'reset-view', t('resetView'));
    viewport.appendChild(zoomControls);
    stage.appendChild(viewport);
    main.appendChild(stage);

    var notice = createElement(doc, 'div', 'review-notice', {
      role: 'note',
      dataset: { reviewNotice: 'true' },
      text: t('notice')
    });
    main.appendChild(notice);

    var meta = createElement(doc, 'div', 'review-meta');
    var metaGroup = createElement(doc, 'div', 'review-meta-group');
    var clipIdNode = createElement(doc, 'code', 'review-clip-id', { dataset: { reviewClipId: 'true' } });
    metaGroup.appendChild(clipIdNode);
    metaGroup.appendChild(createElement(doc, 'span', 'review-meta-label', { text: t('duration') }));
    var durationValue = createElement(doc, 'strong', 'review-meta-value', { dataset: { reviewDuration: 'true' } });
    metaGroup.appendChild(durationValue);
    var holdLabel = createElement(doc, 'span', 'review-meta-label', { text: t('hold') });
    var holdValue = createElement(doc, 'strong', 'review-meta-value', { dataset: { reviewHold: 'true' } });
    metaGroup.appendChild(holdLabel);
    metaGroup.appendChild(holdValue);
    var stillBadge = createElement(doc, 'span', 'review-badge', {
      dataset: { reviewStill: 'true' },
      text: t('still'),
      hidden: true
    });
    metaGroup.appendChild(stillBadge);
    meta.appendChild(metaGroup);
    var frameInfo = createElement(doc, 'span', 'review-frame-info', {
      dataset: { reviewFrameInfo: 'true' }
    });
    meta.appendChild(frameInfo);
    main.appendChild(meta);

    var controls = createElement(doc, 'div', 'review-controls');
    var transport = createElement(doc, 'div', 'review-transport', {
      role: 'group',
      'aria-label': t('transport')
    });
    function transportButton(action, iconName, label) {
      var button = createElement(doc, 'button', action === 'play' ? 'review-play' : null, {
        type: 'button',
        title: label,
        'aria-label': label,
        dataset: { action: action }
      });
      button.appendChild(createIcon(doc, iconName));
      transport.appendChild(button);
      return button;
    }
    var prevButton = transportButton('prev', 'prev', t('prevFrame'));
    var playButton = transportButton('play', 'play', t('play'));
    var nextButton = transportButton('next', 'next', t('nextFrame'));
    var restartButton = transportButton('restart', 'restart', t('restart'));
    controls.appendChild(transport);
    var scrubWrap = createElement(doc, 'div', 'review-scrub-wrap');
    var scrub = createElement(doc, 'input', 'review-scrub', {
      type: 'range',
      min: '0',
      max: '1',
      step: '1',
      value: '0',
      'aria-label': t('scrub'),
      dataset: { reviewScrub: 'true' }
    });
    scrubWrap.appendChild(scrub);
    controls.appendChild(scrubWrap);
    var timeOutput = createElement(doc, 'output', 'review-time', {
      dataset: { reviewTime: 'true' },
      text: '0.00 / 0.00'
    });
    controls.appendChild(timeOutput);
    var speedSelect = createElement(doc, 'select', 'review-speed', {
      'aria-label': t('speed'),
      title: t('speed'),
      dataset: { reviewSpeed: 'true' }
    });
    controls.appendChild(speedSelect);

    var loopLabel = createElement(doc, 'label', 'review-loop');
    var loopInput = createElement(doc, 'input', null, {
      type: 'checkbox',
      dataset: { reviewLoop: 'true' }
    });
    loopLabel.appendChild(loopInput);
    loopLabel.appendChild(createElement(doc, 'span', null, { text: t('loop') }));
    controls.appendChild(loopLabel);
    main.appendChild(controls);

    var liveTools = createElement(doc, 'div', 'review-live-tools', {
      dataset: { reviewLiveTools: 'true' },
      hidden: true
    });
    var overlayFieldset = createElement(doc, 'fieldset', null, { dataset: { reviewOverlays: 'true' } });
    overlayFieldset.appendChild(createElement(doc, 'legend', null, { text: t('overlays') }));
    function overlayToggle(name, labelText) {
      var label = createElement(doc, 'label', 'review-toggle', { dataset: { reviewOverlayLabel: name } });
      var input = createElement(doc, 'input', null, {
        type: 'checkbox',
        dataset: { reviewOverlay: name }
      });
      input.checked = Boolean(overlayFlags[name]);
      input.addEventListener('change', function () {
        overlayFlags[name] = input.checked;
        applyOverlayFlags();
        state.redraw();
      });
      label.appendChild(input);
      label.appendChild(createElement(doc, 'span', null, { text: labelText }));
      overlayFieldset.appendChild(label);
      return { label: label, input: input };
    }
    var bonesToggle = overlayToggle('bones', t('bones'));
    var meshesToggle = overlayToggle('meshes', t('meshes'));
    var ikToggle = overlayToggle('ik', t('ikTargets'));
    liveTools.appendChild(overlayFieldset);
    var resetIkButton = createElement(doc, 'button', 'review-reset-ik', {
      type: 'button',
      dataset: { action: 'reset-ik' },
      text: t('resetIk'),
      hidden: true
    });
    liveTools.appendChild(resetIkButton);
    main.appendChild(liveTools);

    var warnings = null;
    if (Array.isArray(deck.warnings) && deck.warnings.length) {
      warnings = createElement(doc, 'details', 'review-warnings', { dataset: { reviewWarnings: 'true' } });
      warnings.appendChild(createElement(doc, 'summary', null, {
        text: t('warnings', { count: deck.warnings.length })
      }));
      var warningList = createElement(doc, 'ul');
      deck.warnings.forEach(function (warning) {
        var message = warning && (warning.message || warning.code) ? String(warning.message || warning.code) : '';
        if (message) warningList.appendChild(createElement(doc, 'li', null, { text: message }));
      });
      warnings.appendChild(warningList);
      main.appendChild(warnings);
    }

    var statusLine = createElement(doc, 'div', 'review-status', {
      role: 'status',
      'aria-live': 'polite',
      dataset: { reviewStatus: 'true' }
    });
    main.appendChild(statusLine);
    app.appendChild(main);

    /* Controls and live interactions */
    playButton.addEventListener('click', function () { state.toggle(); });
    prevButton.addEventListener('click', function () { state.step(-1); });
    nextButton.addEventListener('click', function () { state.step(1); });
    restartButton.addEventListener('click', function () { state.restart(); });
    scrub.addEventListener('input', function () {
      state.seekMs(Number(scrub.value));
    });
    speedSelect.addEventListener('change', function () {
      state.setSpeed(Number(speedSelect.value));
    });
    loopInput.addEventListener('change', function () {
      state.setLoop(loopInput.checked);
    });
    resetIkButton.addEventListener('click', function () {
      var view = state.getView();
      if (view && typeof view.resetInteractiveTargets === 'function') {
        try { view.resetInteractiveTargets(); } catch (ignored) { /* optional */ }
        state.redraw();
        refreshIkControls();
      }
    });

    function applyOverlayFlags(overrideView) {
      var view = overrideView || state.getView();
      if (!view || typeof view.setOverlayFlags !== 'function') return;
      var ikAvailable = !ikToggle.label.hidden;
      try {
        view.setOverlayFlags({
          bones: Boolean(overlayFlags.bones) && !bonesToggle.label.hidden,
          meshes: Boolean(overlayFlags.meshes) && !meshesToggle.label.hidden,
          ik: Boolean(overlayFlags.ik) && ikAvailable
        });
      } catch (ignored) {
        /* optional overlays */
      }
    }

    function refreshIkControls(overrideView) {
      var view = overrideView || state.getView();
      if (!view || typeof view.listIkTargets !== 'function') {
        ikToggle.label.hidden = true;
        resetIkButton.hidden = true;
        return;
      }
      var targets = [];
      try { targets = view.listIkTargets() || []; } catch (ignored) { targets = []; }
      var hasTargets = Array.isArray(targets) && targets.length > 0;
      ikToggle.label.hidden = !hasTargets;
      resetIkButton.hidden = !(hasTargets && typeof view.resetInteractiveTargets === 'function');
    }

    function configureLiveControls(view) {
      activeView = view || null;
      var hasOverlay = Boolean(view && typeof view.setOverlayFlags === 'function');
      var capabilities = view && view.overlayCapabilities && typeof view.overlayCapabilities === 'object' ? view.overlayCapabilities : null;
      var bonesAvailable = hasOverlay && !(capabilities && capabilities.bones === false);
      var meshesAvailable = hasOverlay && !(capabilities && capabilities.meshes === false);
      bonesToggle.label.hidden = !bonesAvailable;
      meshesToggle.label.hidden = !meshesAvailable;
      ikToggle.label.hidden = true;
      resetIkButton.hidden = true;
      if (hasOverlay) {
        bonesToggle.input.checked = Boolean(overlayFlags.bones) && bonesAvailable;
        meshesToggle.input.checked = Boolean(overlayFlags.meshes) && meshesAvailable;
        ikToggle.input.checked = overlayFlags.ik !== false;
        refreshIkControls(view);
        if (!ikToggle.label.hidden) ikToggle.input.checked = overlayFlags.ik !== false;
        applyOverlayFlags(view);
      }
      overlayFieldset.hidden = !(hasOverlay && (!bonesToggle.label.hidden || !meshesToggle.label.hidden || !ikToggle.label.hidden));
      liveTools.hidden = overlayFieldset.hidden && resetIkButton.hidden;
      viewSupportsZoom = Boolean(view && (typeof view.setView === 'function' || typeof view.resetView === 'function'));
    }

    function resetLiveControls() {
      activeView = null;
      viewSupportsZoom = false;
      bonesToggle.label.hidden = true;
      meshesToggle.label.hidden = true;
      ikToggle.label.hidden = true;
      resetIkButton.hidden = true;
      overlayFieldset.hidden = true;
      liveTools.hidden = true;
    }

    /* Camera controls */
    function canvasCenterCss() {
      var rect = canvas.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, rect: rect };
    }

    function applyZoom(factor, clientX, clientY, anchorCanvas) {
      if (!viewSupportsZoom) return;
      var snap = state.snapshot();
      var center = canvasCenterCss();
      var px = clientX === null || clientX === undefined ? 0 : clientX - center.x;
      var py = clientY === null || clientY === undefined ? 0 : clientY - center.y;
      var oldZoom = snap.view.zoom > 0 ? snap.view.zoom : 1;
      var newZoom = clamp(oldZoom * factor, 0.25, 8);
      if (Math.abs(newZoom - oldZoom) < 1e-6) return;
      var ratio = newZoom / oldZoom;
      var newPanX = px - (px - snap.view.panX) * ratio;
      var newPanY = py - (py - snap.view.panY) * ratio;
      state.setViewCamera({ zoom: newZoom, panX: newPanX, panY: newPanY });
    }

    var pointerMap = new Map();
    var panLast = null;
    var pinchLast = null;
    var viewPointerId = null;

    function pointerPosition(event) {
      var rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    function isZoomControlTarget(target) {
      return Boolean(target && typeof target.closest === 'function' && target.closest('.review-zoom-controls'));
    }

    function onPointerDown(event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (isZoomControlTarget(event.target)) return;
      var snap = state.snapshot();
      if (snap.loading || snap.error) return;
      var view = state.getView();
      if (!view) return;
      if (typeof view.pointerDown === 'function') {
        var point = pointerPosition(event);
        var handled = false;
        try { handled = view.pointerDown(point.x, point.y, event.pointerId); } catch (ignored) { handled = false; }
        if (handled === true) {
          viewPointerId = event.pointerId;
          try { viewport.setPointerCapture(event.pointerId); } catch (ignored) { /* ignore */ }
          event.preventDefault();
          return;
        }
      }
      if (!viewSupportsZoom) return;
      pointerMap.set(event.pointerId, { x: event.clientX, y: event.clientY });
      try { viewport.setPointerCapture(event.pointerId); } catch (ignored) { /* ignore */ }
      if (pointerMap.size === 1) {
        panLast = { x: event.clientX, y: event.clientY };
        pinchLast = null;
      } else if (pointerMap.size === 2) {
        var points = Array.from(pointerMap.values());
        pinchLast = {
          distance: Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y),
          midX: (points[0].x + points[1].x) / 2,
          midY: (points[0].y + points[1].y) / 2
        };
        panLast = null;
      }
      event.preventDefault();
    }

    function onPointerMove(event) {
      if (viewPointerId === event.pointerId) {
        var view = state.getView();
        if (view && typeof view.pointerMove === 'function') {
          var point = pointerPosition(event);
          try { view.pointerMove(point.x, point.y, event.pointerId); } catch (ignored) { /* optional */ }
        }
        event.preventDefault();
        return;
      }
      if (!pointerMap.has(event.pointerId)) return;
      pointerMap.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (!viewSupportsZoom) return;
      var snap = state.snapshot();
      if (pointerMap.size === 1 && panLast) {
        var dx = event.clientX - panLast.x;
        var dy = event.clientY - panLast.y;
        panLast = { x: event.clientX, y: event.clientY };
        if (dx || dy) {
          state.setViewCamera({
            zoom: snap.view.zoom,
            panX: snap.view.panX + dx,
            panY: snap.view.panY + dy
          });
        }
      } else if (pointerMap.size >= 2) {
        var points = Array.from(pointerMap.values());
        var distance = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
        var midX = (points[0].x + points[1].x) / 2;
        var midY = (points[0].y + points[1].y) / 2;
        if (pinchLast && pinchLast.distance > 0 && distance > 0) {
          var factor = distance / pinchLast.distance;
          var center = canvasCenterCss();
          var px = midX - center.x;
          var py = midY - center.y;
          var oldZoom = snap.view.zoom > 0 ? snap.view.zoom : 1;
          var newZoom = clamp(oldZoom * factor, 0.25, 8);
          var ratio = newZoom / oldZoom;
          var newPanX = px - (px - snap.view.panX) * ratio + (midX - pinchLast.midX);
          var newPanY = py - (py - snap.view.panY) * ratio + (midY - pinchLast.midY);
          state.setViewCamera({ zoom: newZoom, panX: newPanX, panY: newPanY });
        }
        pinchLast = { distance: distance, midX: midX, midY: midY };
      }
      event.preventDefault();
    }

    function finishPointer(event, cancelled) {
      if (viewPointerId === event.pointerId) {
        var view = state.getView();
        if (view && typeof view.pointerUp === 'function') {
          var point = pointerPosition(event);
          try { view.pointerUp(point.x, point.y, event.pointerId); } catch (ignored) { /* optional */ }
        }
        viewPointerId = null;
        refreshIkControls();
        if (liveTools.hidden === false) {
          overlayFieldset.hidden = bonesToggle.label.hidden && meshesToggle.label.hidden && ikToggle.label.hidden;
          liveTools.hidden = overlayFieldset.hidden && resetIkButton.hidden;
        }
      }
      if (pointerMap.has(event.pointerId)) {
        pointerMap.delete(event.pointerId);
        if (pointerMap.size === 0) {
          panLast = null;
          pinchLast = null;
        } else if (pointerMap.size === 1) {
          var remaining = Array.from(pointerMap.values())[0];
          panLast = { x: remaining.x, y: remaining.y };
          pinchLast = null;
        }
      }
      try {
        if (viewport.hasPointerCapture && viewport.hasPointerCapture(event.pointerId)) {
          viewport.releasePointerCapture(event.pointerId);
        }
      } catch (ignored) { /* ignore */ }
      if (cancelled) event.preventDefault();
    }

    viewport.addEventListener('pointerdown', onPointerDown);
    viewport.addEventListener('pointermove', onPointerMove);
    viewport.addEventListener('pointerup', function (event) { finishPointer(event, false); });
    viewport.addEventListener('pointercancel', function (event) { finishPointer(event, true); });
    viewport.addEventListener('wheel', function (event) {
      if (!viewSupportsZoom) return;
      var snap = state.snapshot();
      if (snap.loading || snap.error) return;
      var delta = Number(event.deltaY) || 0;
      if (event.deltaMode === 1) delta *= 16;
      else if (event.deltaMode === 2) delta *= Math.max(1, viewport.clientHeight);
      delta = clamp(delta, -240, 240);
      event.preventDefault();
      var factor = Math.exp(-delta * 0.0015);
      applyZoom(factor, event.clientX, event.clientY);
    }, { passive: false });

    /* Keyboard shortcuts */
    function onKeyDown(event) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.code === 'Space' || event.key === ' ') {
        if (isSpaceTarget(event.target)) return;
        event.preventDefault();
        if (event.repeat) return;
        var snap = state.snapshot();
        if (snap.still || snap.error) return;
        state.toggle();
        return;
      }
      if (isFormControl(event.target)) return;
      var key = event.key;
      var direction = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : (key === 'ArrowRight' || key === 'ArrowDown' ? 1 : 0);
      if (!direction) return;
      if (event.shiftKey) {
        var snapStep = state.snapshot();
        if (snapStep.still) return;
        event.preventDefault();
        state.step(direction);
        return;
      }
      var snapNav = state.snapshot();
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        var projectIndex = findProjectIndex(projects, snapNav.projectId);
        var nextProject = clamp(projectIndex + direction, 0, projects.length - 1);
        if (nextProject !== projectIndex) {
          event.preventDefault();
          state.selectProject(projects[nextProject].id);
        }
      } else {
        var currentProject = snapNav.project;
        if (!currentProject || !Array.isArray(currentProject.clips)) return;
        var clipIndex = findClipIndex(currentProject, snapNav.clipId);
        var nextClip = clamp(clipIndex + direction, 0, currentProject.clips.length - 1);
        if (nextClip !== clipIndex) {
          event.preventDefault();
          state.selectClip(currentProject.clips[nextClip].id);
        }
      }
    }
    doc.addEventListener('keydown', onKeyDown);

    /* Canvas fit */
    function fitFrame() {
      var width = viewport.clientWidth;
      var height = viewport.clientHeight;
      if (!(width > 0) || !(height > 0)) return;
      var frameWidth = width;
      var frameHeight = width / aspectRatio;
      if (frameHeight > height) {
        frameHeight = height;
        frameWidth = height * aspectRatio;
      }
      frame.style.width = Math.max(1, Math.floor(frameWidth)) + 'px';
      frame.style.height = Math.max(1, Math.floor(frameHeight)) + 'px';
    }
    fitFrame();
    var resizeObserver = null;
    if (typeof global.ResizeObserver === 'function') {
      resizeObserver = new global.ResizeObserver(function () { fitFrame(); });
      resizeObserver.observe(viewport);
    }
    global.addEventListener('resize', fitFrame);
    global.addEventListener('orientationchange', fitFrame);

    /* Rendering */
    function renderProjectAndClipButtons(snap) {
      var projectButtons = projectNav.children;
      for (var i = 0; i < projectButtons.length; i += 1) {
        var button = projectButtons[i];
        button.setAttribute('aria-pressed', String(button.dataset.projectId === snap.projectId));
      }
      if (lastProjectId !== snap.projectId || clipsGroup.children.length === 0) {
        clipsGroup.replaceChildren();
        var clips = snap.project && Array.isArray(snap.project.clips) ? snap.project.clips : [];
        clips.forEach(function (clip) {
          var clipButton = createElement(doc, 'button', 'review-clip', {
            type: 'button',
            text: clip.label ? String(clip.label) : String(clip.id),
            title: clip.label ? String(clip.label) : String(clip.id),
            dataset: { clipId: clip.id }
          });
          clipButton.addEventListener('click', function () { state.selectClip(clip.id); });
          clipsGroup.appendChild(clipButton);
        });
      }
      var clipButtons = clipsGroup.children;
      for (var j = 0; j < clipButtons.length; j += 1) {
        clipButtons[j].setAttribute('aria-pressed', String(clipButtons[j].dataset.clipId === snap.clipId));
      }
    }

    function render(snap, reason) {
      renderProjectAndClipButtons(snap);
      var projectName = snap.project && snap.project.name ? String(snap.project.name) : '';
      var clipLabel = snap.clip ? String(snap.clip.label || snap.clip.id) : '';
      projectTitle.textContent = projectName;
      clipIdNode.textContent = snap.clip ? String(snap.clip.id) : '';
      durationValue.textContent = formatSeconds(snap.durationMs, lang, t);
      durationValue.title = Math.round(snap.durationMs) + ' ms';
      var hasHold = snap.holdMs > 0 && !snap.still;
      holdLabel.hidden = !hasHold;
      holdValue.hidden = !hasHold;
      holdValue.textContent = hasHold ? '+' + formatSeconds(snap.holdMs, lang, t) : '';
      stillBadge.hidden = !snap.still;
      frameInfo.textContent = t('frame', {
        index: snap.frameIndex + 1,
        total: snap.frameCount
      });

      var disabledPlayback = snap.still || Boolean(snap.error);
      var disabledTransport = disabledPlayback || snap.loading;
      var playLabel = t(snap.playing ? 'pause' : 'play');
      playButton.disabled = disabledPlayback;
      playButton.title = playLabel;
      playButton.setAttribute('aria-label', playLabel);
      var desiredIcon = snap.playing ? 'pause' : 'play';
      if (playButton.dataset.icon !== desiredIcon) {
        playButton.dataset.icon = desiredIcon;
        playButton.replaceChildren(createIcon(doc, desiredIcon));
      }
      prevButton.disabled = disabledTransport;
      nextButton.disabled = disabledTransport;
      restartButton.disabled = disabledPlayback;

      scrub.disabled = disabledTransport;
      var maxValue = snap.durationMs > 0 ? snap.durationMs : 1;
      scrub.min = '0';
      scrub.max = String(maxValue);
      scrub.step = String(snap.stepMs > 0 ? snap.stepMs : 1);
      var scrubValue = snap.durationMs > 0 ? clamp(snap.timeMs, 0, snap.durationMs) : 0;
      scrub.value = String(scrubValue);
      scrub.style.setProperty('--rv-pct', (snap.progress * 100).toFixed(2) + '%');
      timeOutput.textContent = formatSeconds(snap.timeMs, lang, t) + ' / ' + formatSeconds(snap.durationMs, lang, t);
      timeOutput.title = Math.round(snap.timeMs) + ' / ' + Math.round(snap.durationMs) + ' ms';

      var speedOptions = snap.speeds.slice();
      if (speedOptions.indexOf(snap.speed) === -1) speedOptions.push(snap.speed);
      var speedSignature = speedOptions.join(',');
      if (speedSelect.dataset.signature !== speedSignature) {
        speedSelect.dataset.signature = speedSignature;
        speedSelect.replaceChildren();
        speedOptions.forEach(function (value) {
          var option = createElement(doc, 'option', null, {
            value: String(value),
            text: formatSpeed(value, lang)
          });
          speedSelect.appendChild(option);
        });
      }
      speedSelect.value = String(snap.speed);
      speedSelect.disabled = snap.still;
      loopInput.checked = Boolean(snap.loop);
      loopInput.disabled = snap.still;

      loadingOverlay.hidden = !snap.loading;
      errorOverlay.hidden = !snap.error;
      if (snap.error) {
        var code = snap.error.code ? ' (' + snap.error.code + ')' : '';
        errorText = t('loadError') + code;
        errorTextNode.textContent = errorText;
      }

      liveBadge.textContent = t('live') + (snap.backend ? ' · ' + formatBackend(snap.backend) : '');

      var supportsZoom = viewSupportsZoom && !snap.loading && !snap.error;
      zoomInButton.disabled = !supportsZoom;
      zoomOutButton.disabled = !supportsZoom;
      resetViewButton.disabled = !supportsZoom;
      zoomReadout.textContent = Math.round((snap.view.zoom || 1) * 100) + '%';

      canvas.setAttribute('aria-label', projectName + (clipLabel ? ' — ' + clipLabel : ''));
      frame.dataset.reviewAspect = String(aspectRatio);

      var statusKey = snap.projectId + '|' + snap.clipId + '|' + (snap.loading ? 'loading' : snap.error ? 'error:' + snap.error.code : 'ready');
      if (statusKey !== lastStatusKey) {
        lastStatusKey = statusKey;
        if (snap.loading) statusLine.textContent = projectName + ' — ' + clipLabel;
        else if (snap.error) statusLine.textContent = errorText || t('loadError');
        else statusLine.textContent = projectName + ' — ' + clipLabel;
      }
      if (lastProjectId !== snap.projectId || lastClipId !== snap.clipId) {
        lastProjectId = snap.projectId;
        lastClipId = snap.clipId;
        statusLine.textContent = projectName + ' — ' + clipLabel;
      }

      var stateName = snap.error ? 'error' : snap.loading ? 'loading' : 'ready';
      if (root.dataset.reviewState !== stateName) root.dataset.reviewState = stateName;
      root.dataset.reviewProject = snap.projectId || '';
      root.dataset.reviewClip = snap.clipId || '';
    }

    function disposeUnattachedView(view) {
      if (view && typeof view.dispose === 'function') {
        try { view.dispose(); } catch (ignored) { /* ignore */ }
      }
    }

    function loadCurrent() {
      var snap = state.snapshot();
      var generation = snap.generation;
      var seq = ++loadSequence;
      if (abortController) {
        try { abortController.abort(); } catch (ignored) { /* ignore */ }
      }
      abortController = typeof global.AbortController === 'function' ? new global.AbortController() : null;
      var signal = abortController ? abortController.signal : undefined;
      resetLiveControls();
      root.dataset.reviewState = 'loading';

      var previous = pendingLoad;
      var task = previous.then(function () {
        if (disposed || seq !== loadSequence || state.snapshot().generation !== generation) return undefined;
        var openPromise;
        try {
          if (typeof RP.openMode !== 'function') {
            var unsupportedError = new Error('unsupported_mode');
            unsupportedError.code = 'unsupported_mode';
            throw unsupportedError;
          }
          openPromise = Promise.resolve(RP.openMode({
            deck: deck,
            canvas: canvas,
            project: snap.project,
            clip: snap.clip,
            signal: signal,
            payload: payload
          }));
        } catch (err) {
          openPromise = Promise.reject(err);
        }
        return openPromise.then(function (view) {
          if (disposed || seq !== loadSequence || state.snapshot().generation !== generation || (signal && signal.aborted)) {
            disposeUnattachedView(view);
            return;
          }
          if (!view || typeof view.draw !== 'function') {
            disposeUnattachedView(view);
            state.setViewError({ code: 'invalid_view' });
            return;
          }
          if (typeof view.resize === 'function') {
            var viewWidth = Number(view.width);
            var viewHeight = Number(view.height);
            if (viewWidth !== captureWidth || viewHeight !== captureHeight) {
              try { view.resize(captureWidth, captureHeight); } catch (ignored) { /* ignore */ }
            }
          }
          configureLiveControls(view);
          state.attachView(view, generation);
        }, function (err) {
          if (disposed || seq !== loadSequence || state.snapshot().generation !== generation) return;
          if (err && err.name === 'AbortError') return;
          if (signal && signal.aborted) return;
          state.setViewError(err);
        });
      });
      pendingLoad = task.then(undefined, function () { /* keep the serial queue alive */ });
    }

    var unsubscribe = state.subscribe(function (snap, reason) {
      if (reason === 'selection') {
        loadCurrent();
      }
      render(snap, reason);
    });
    render(state.snapshot(), 'init');
    loadCurrent();

    RP.getState = function () { return state.snapshot(); };
    RP.mountDispose = function () {
      if (disposed) return;
      disposed = true;
      if (abortController) {
        try { abortController.abort(); } catch (ignored) { /* ignore */ }
      }
      unsubscribe();
      if (resizeObserver) resizeObserver.disconnect();
      global.removeEventListener('resize', fitFrame);
      global.removeEventListener('orientationchange', fitFrame);
      doc.removeEventListener('keydown', onKeyDown);
      state.dispose();
    };
    doc.documentElement.dataset.reviewReady = 'true';
    return state;
  }

  RP.mountReviewPlayer = mountReviewPlayer;
  RP.normalizeReviewLanguage = normalizeLang;
  RP.renderFatalReview = renderFatal;
  RP.ReviewStrings = STRINGS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
