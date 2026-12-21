/* global globalThis */
(function (global) {
  'use strict';

  var RP = (global.ReviewPlayer = global.ReviewPlayer || {});

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function finiteNumber(value, fallback) {
    return typeof value === 'number' && isFinite(value) ? value : fallback;
  }

  function normalizeMode(mode) {
    return mode === 'wasm' ? 'interactive' : mode;
  }

  function errorCode(error) {
    var code = error && (error.code || error.name);
    if (!code) code = 'render_error';
    code = String(code).slice(0, 80);
    return code;
  }

  function createPlaybackState(options) {
    options = options || {};
    var deck = options.deck || {};
    var projects = Array.isArray(deck.projects) ? deck.projects : [];
    var player = deck.player || {};
    var capture = deck.capture || {};
    var mode = normalizeMode(options.mode || deck.mode);
    if (mode !== 'interactive') mode = 'interactive';

    var stepMs = finiteNumber(capture.stepMs, finiteNumber(1000 / finiteNumber(capture.fps, 50), 20));
    if (!(stepMs > 0)) stepMs = 20;

    var speeds = [];
    var sourceSpeeds = Array.isArray(player.speeds) ? player.speeds : [0.25, 0.5, 1, 2];
    for (var si = 0; si < sourceSpeeds.length; si += 1) {
      var speedValue = Number(sourceSpeeds[si]);
      if (isFinite(speedValue) && speedValue > 0 && speeds.indexOf(speedValue) === -1) {
        speeds.push(speedValue);
      }
    }
    if (speeds.indexOf(1) === -1) speeds.push(1);
    speeds.sort(function (a, b) { return a - b; });

    var now = typeof options.now === 'function'
      ? options.now
      : function () { return typeof global.performance !== 'undefined' && typeof global.performance.now === 'function' ? global.performance.now() : Date.now(); };
    var raf = typeof options.raf === 'function'
      ? options.raf
      : (typeof global.requestAnimationFrame === 'function'
        ? function (callback) { return global.requestAnimationFrame(callback); }
        : function (callback) { return global.setTimeout(function () { callback(now()); }, 16); });
    var cancelRaf = typeof options.cancelRaf === 'function'
      ? options.cancelRaf
      : (typeof global.cancelAnimationFrame === 'function'
        ? function (id) { global.cancelAnimationFrame(id); }
        : function (id) { global.clearTimeout(id); });

    function findProject(id) {
      for (var i = 0; i < projects.length; i += 1) {
        if (projects[i] && projects[i].id === id) return projects[i];
      }
      return null;
    }

    function findClip(project, id) {
      if (!project || !Array.isArray(project.clips)) return null;
      for (var i = 0; i < project.clips.length; i += 1) {
        if (project.clips[i] && project.clips[i].id === id) return project.clips[i];
      }
      return null;
    }

    function chooseInitialProjectId() {
      if (options.projectId && findProject(options.projectId)) return options.projectId;
      if (player.defaultProject && findProject(player.defaultProject)) return player.defaultProject;
      return projects.length && projects[0] ? projects[0].id : null;
    }

    function chooseInitialClipId(project) {
      if (options.clipId && findClip(project, options.clipId)) return options.clipId;
      if (player.defaultClip && findClip(project, player.defaultClip)) return player.defaultClip;
      return project && project.clips && project.clips.length ? project.clips[0].id : null;
    }

    var currentProjectId = chooseInitialProjectId();
    var currentProject = findProject(currentProjectId);
    var currentClipId = chooseInitialClipId(currentProject);
    var currentClip = findClip(currentProject, currentClipId);

    var listeners = [];
    var disposed = false;
    var generation = 1;
    var view = null;
    var scheduled = false;
    var rafId = null;
    var lastTimestamp = null;
    var elapsedMs = 0;
    var timeMs = 0;
    var poseTimeMs = 0;
    var progress = 0;
    var playing = false;
    var loading = true;
    var error = null;
    var speed = speeds.indexOf(1) !== -1 ? 1 : speeds[0];
    var loop = typeof player.loopDefault === 'boolean'
      ? player.loopDefault
      : !(currentClip && currentClip.looping === false);
    var viewZoom = 1;
    var viewPanX = 0;
    var viewPanY = 0;

    function isStatic(clip) {
      if (!clip) return true;
      return typeof clip.still === 'boolean' ? clip.still : !(finiteNumber(clip.durationMs, 0) > 0);
    }

    function durationOf(clip) {
      return clip ? Math.max(0, finiteNumber(clip.durationMs, 0)) : 0;
    }

    function holdOf(clip) {
      return clip ? Math.max(0, finiteNumber(clip.holdMs, 0)) : 0;
    }

    function cycleMs() {
      var duration = durationOf(currentClip);
      if (isStatic(currentClip)) return 0;
      return duration + (loop ? holdOf(currentClip) : 0);
    }

    function syncTime() {
      var duration = durationOf(currentClip);
      if (isStatic(currentClip)) {
        elapsedMs = 0;
        timeMs = 0;
        poseTimeMs = 0;
        progress = 0;
        return;
      }
      if (loop) {
        var cycle = duration + holdOf(currentClip);
        if (cycle > 0) {
          if (elapsedMs >= cycle) elapsedMs = elapsedMs % cycle;
          if (elapsedMs < 0) elapsedMs = 0;
        }
      } else if (elapsedMs > duration) {
        elapsedMs = duration;
      }
      if (elapsedMs < 0) elapsedMs = 0;
      timeMs = Math.min(elapsedMs, duration);
      progress = duration > 0 ? clamp(timeMs / duration, 0, 1) : 0;
      if (duration > 0 && timeMs >= duration) {
        poseTimeMs = Math.max(0, duration - 0.001);
      } else {
        poseTimeMs = Math.max(0, timeMs);
      }
    }

    function snapshot() {
      var duration = durationOf(currentClip);
      var still = isStatic(currentClip);
      var frameCount = still ? 1 : Math.max(1, Math.ceil(duration / stepMs - 1e-9) + 1);
      var frameIndex = still ? 0 : Math.min(frameCount - 1, Math.max(0, Math.round(timeMs / stepMs)));
      return {
        mode: mode,
        project: currentProject,
        clip: currentClip,
        projectId: currentProjectId,
        clipId: currentClipId,
        playing: playing,
        loading: loading,
        error: error,
        timeMs: timeMs,
        poseTimeMs: poseTimeMs,
        elapsedMs: elapsedMs,
        durationMs: duration,
        holdMs: holdOf(currentClip),
        cycleMs: cycleMs(),
        progress: progress,
        speed: speed,
        speeds: speeds.slice(),
        loop: loop,
        stepMs: stepMs,
        frameIndex: frameIndex,
        frameCount: frameCount,
        still: still,
        generation: generation,
        view: { zoom: viewZoom, panX: viewPanX, panY: viewPanY },
        backend: view && typeof view.backend === 'string' ? view.backend : null,
        adapter: view && typeof view.adapter === 'string' ? view.adapter : null
      };
    }

    function emit(reason) {
      var listenersCopy = listeners.slice();
      for (var i = 0; i < listenersCopy.length; i += 1) {
        try {
          listenersCopy[i](snapshot(), reason);
        } catch (ignored) {
          /* listener failures must not break playback */
        }
      }
    }

    function cancelScheduled() {
      if (scheduled && rafId !== null) {
        try { cancelRaf(rafId); } catch (ignored) { /* ignore */ }
      }
      scheduled = false;
      rafId = null;
    }

    function schedule() {
      if (disposed || scheduled || !playing || loading || !view || error) return;
      if (lastTimestamp === null) lastTimestamp = now();
      scheduled = true;
      rafId = raf(tick);
    }

    function handleDrawError(err) {
      if (disposed || !err) return;
      if (err.name === 'AbortError' || err.code === 'disposed') return;
      if (error) return;
      error = { code: errorCode(err) };
      playing = false;
      cancelScheduled();
      lastTimestamp = null;
      emit('error');
    }

    function drawCurrent() {
      if (disposed || !view || loading) return;
      try {
        var result = view.draw(poseTimeMs);
        if (result && typeof result.then === 'function') {
          result.then(undefined, handleDrawError);
        }
      } catch (err) {
        handleDrawError(err);
      }
    }

    function advance(dt) {
      if (isStatic(currentClip)) {
        elapsedMs = 0;
        playing = false;
        syncTime();
        return;
      }
      var duration = durationOf(currentClip);
      var hold = loop ? holdOf(currentClip) : 0;
      var cycle = duration + hold;
      elapsedMs += dt * speed;
      if (loop) {
        if (cycle > 0 && elapsedMs >= cycle) elapsedMs = elapsedMs % cycle;
      } else if (elapsedMs >= duration) {
        elapsedMs = duration;
        playing = false;
      }
      syncTime();
    }

    function tick(timestamp) {
      scheduled = false;
      rafId = null;
      if (disposed || !playing || loading || !view || error) return;
      var current = typeof timestamp === 'number' && isFinite(timestamp) ? timestamp : now();
      var dt = lastTimestamp === null ? 0 : Math.max(0, current - lastTimestamp);
      lastTimestamp = current;
      if (dt > 1000) dt = 1000;
      advance(dt);
      drawCurrent();
      emit('tick');
      if (playing && view && !loading && !error) schedule();
    }

    function disposeView() {
      if (!view) return;
      var previous = view;
      view = null;
      try {
        if (typeof previous.dispose === 'function') previous.dispose();
      } catch (ignored) {
        /* dispose must not block switching */
      }
    }

    function syncViewFromView() {
      if (!view || typeof view.getView !== 'function') return;
      try {
        var current = view.getView();
        if (current && typeof current === 'object') {
          var zoom = Number(current.zoom);
          var panX = Number(current.panX);
          var panY = Number(current.panY);
          if (isFinite(zoom) && zoom > 0) viewZoom = zoom;
          if (isFinite(panX)) viewPanX = panX;
          if (isFinite(panY)) viewPanY = panY;
        }
      } catch (ignored) {
        /* optional view state */
      }
    }

    function applySelection(nextProjectId, nextClipId) {
      var nextProject = findProject(nextProjectId);
      if (!nextProject) return false;
      if (nextProjectId === currentProjectId && nextClipId === currentClipId && loading) return false;
      if (nextProjectId === currentProjectId && nextClipId === currentClipId && view && !error) return false;
      var nextClip = findClip(nextProject, nextClipId);
      if (!nextClip) {
        nextClipId = player.defaultClip && findClip(nextProject, player.defaultClip)
          ? player.defaultClip
          : (nextProject.clips && nextProject.clips.length ? nextProject.clips[0].id : null);
        nextClip = findClip(nextProject, nextClipId);
      }
      if (!nextClip || nextClip === currentClip) {
        if (nextProjectId === currentProjectId && nextClipId === currentClipId && loading) return false;
      }
      currentProjectId = nextProjectId;
      currentProject = nextProject;
      currentClipId = nextClipId;
      currentClip = nextClip;
      generation += 1;
      cancelScheduled();
      lastTimestamp = null;
      elapsedMs = 0;
      timeMs = 0;
      poseTimeMs = 0;
      progress = 0;
      viewZoom = 1;
      viewPanX = 0;
      viewPanY = 0;
      disposeView();
      error = null;
      loading = true;
      if (isStatic(currentClip)) playing = false;
      syncTime();
      emit('selection');
      return true;
    }

    if (isStatic(currentClip)) playing = false;
    else playing = options.autoPlay !== false;
    syncTime();

    var api = {
      subscribe: function (listener) {
        if (typeof listener !== 'function') return function () {};
        listeners.push(listener);
        return function () {
          var index = listeners.indexOf(listener);
          if (index !== -1) listeners.splice(index, 1);
        };
      },
      snapshot: snapshot,
      getSnapshot: snapshot,
      getView: function () { return view; },
      play: function () {
        if (disposed || isStatic(currentClip)) return;
        if (!loop && elapsedMs >= durationOf(currentClip)) {
          elapsedMs = 0;
          syncTime();
        }
        playing = true;
        error = null;
        lastTimestamp = null;
        drawCurrent();
        emit('play');
        schedule();
      },
      pause: function () {
        if (disposed) return;
        if (!playing && !scheduled) return;
        playing = false;
        cancelScheduled();
        lastTimestamp = null;
        emit('pause');
      },
      toggle: function () {
        if (playing) api.pause();
        else api.play();
      },
      restart: function () {
        if (disposed || isStatic(currentClip)) return;
        cancelScheduled();
        elapsedMs = 0;
        lastTimestamp = null;
        syncTime();
        playing = !error;
        drawCurrent();
        emit('restart');
        schedule();
      },
      seekMs: function (ms) {
        if (disposed || isStatic(currentClip)) return;
        var value = Number(ms);
        if (!isFinite(value)) return;
        cancelScheduled();
        playing = false;
        lastTimestamp = null;
        elapsedMs = clamp(value, 0, durationOf(currentClip));
        syncTime();
        drawCurrent();
        emit('seek');
      },
      step: function (delta) {
        if (disposed || isStatic(currentClip)) return;
        var amount = Number(delta);
        if (!isFinite(amount) || amount === 0) return;
        cancelScheduled();
        playing = false;
        lastTimestamp = null;
        var target = timeMs + amount * stepMs;
        elapsedMs = clamp(target, 0, durationOf(currentClip));
        syncTime();
        drawCurrent();
        emit('step');
      },
      setSpeed: function (value) {
        var next = Number(value);
        if (!isFinite(next) || next <= 0) return;
        speed = next;
        emit('speed');
      },
      setLoop: function (enabled) {
        var next = Boolean(enabled);
        if (next === loop) return;
        loop = next;
        if (!loop && elapsedMs >= durationOf(currentClip) && !isStatic(currentClip)) {
          elapsedMs = durationOf(currentClip);
          if (playing && timeMs >= durationOf(currentClip)) playing = false;
        }
        syncTime();
        if (playing) schedule();
        drawCurrent();
        emit('loop');
      },
      selectProject: function (id) {
        var project = findProject(id);
        if (!project) return false;
        if (id === currentProjectId) return false;
        var clipId = findClip(project, currentClipId)
          ? currentClipId
          : (player.defaultClip && findClip(project, player.defaultClip)
            ? player.defaultClip
            : (project.clips && project.clips.length ? project.clips[0].id : null));
        return applySelection(id, clipId);
      },
      selectClip: function (id) {
        if (!currentProject || !findClip(currentProject, id)) return false;
        return applySelection(currentProjectId, id);
      },
      setLoading: function (value) {
        var next = Boolean(value);
        if (next === loading) return;
        loading = next;
        lastTimestamp = null;
        if (loading) cancelScheduled();
        else {
          syncTime();
          drawCurrent();
          schedule();
        }
        emit('loading');
      },
      attachView: function (newView, viewGeneration) {
        if (disposed || !newView) {
          if (newView && typeof newView.dispose === 'function') {
            try { newView.dispose(); } catch (ignored) { /* ignore */ }
          }
          return false;
        }
        if (viewGeneration !== undefined && viewGeneration !== null && viewGeneration !== generation) {
          if (typeof newView.dispose === 'function') {
            try { newView.dispose(); } catch (ignored) { /* ignore */ }
          }
          return false;
        }
        if (view && view !== newView) disposeView();
        view = newView;
        loading = false;
        error = null;
        lastTimestamp = null;
        syncViewFromView();
        drawCurrent();
        emit('view');
        schedule();
        return true;
      },
      setViewError: function (err) {
        if (disposed) return;
        loading = false;
        playing = false;
        cancelScheduled();
        lastTimestamp = null;
        error = { code: errorCode(err) };
        emit('error');
      },
      redraw: function () {
        drawCurrent();
      },
      setViewCamera: function (camera) {
        if (disposed || !camera || typeof camera !== 'object') return;
        var nextZoom = finiteNumber(Number(camera.zoom), viewZoom);
        var nextPanX = finiteNumber(Number(camera.panX), viewPanX);
        var nextPanY = finiteNumber(Number(camera.panY), viewPanY);
        viewZoom = clamp(nextZoom, 0.25, 8);
        viewPanX = nextPanX;
        viewPanY = nextPanY;
        var handled = false;
        if (view && typeof view.setView === 'function') {
          try {
            view.setView({ zoom: viewZoom, panX: viewPanX, panY: viewPanY });
            handled = true;
          } catch (ignored) {
            /* optional view controls */
          }
        }
        syncViewFromView();
        if (!handled) drawCurrent();
        emit('camera');
      },
      resetViewCamera: function () {
        if (disposed) return;
        viewZoom = 1;
        viewPanX = 0;
        viewPanY = 0;
        var handled = false;
        if (view && typeof view.resetView === 'function') {
          try { view.resetView(); handled = true; } catch (ignored) { /* optional view controls */ }
        } else if (view && typeof view.setView === 'function') {
          try { view.setView({ zoom: 1, panX: 0, panY: 0 }); handled = true; } catch (ignored) { /* optional */ }
        }
        syncViewFromView();
        if (!handled) drawCurrent();
        emit('camera');
      },
      dispose: function () {
        if (disposed) return;
        disposed = true;
        cancelScheduled();
        disposeView();
        listeners.length = 0;
      }
    };

    api.setView = api.setViewCamera;
    api.resetView = api.resetViewCamera;
    api.getState = snapshot;

    return api;
  }

  RP.createPlaybackState = createPlaybackState;
})(typeof globalThis !== 'undefined' ? globalThis : this);
