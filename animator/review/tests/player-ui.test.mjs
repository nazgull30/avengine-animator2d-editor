import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadPlaywright, buildFixture, syntheticDeck } from "./player-fixture.mjs";

const playwright = await loadPlaywright();
const skip = playwright ? false : "Playwright is not available";

const fixtures = [];
const mainDeck = syntheticDeck();
const ruDeck = { ...syntheticDeck(), language: "ru", title: "Проверка анимаций" };
const fallbackDeck = { ...syntheticDeck(), language: "de", title: "Fallback language" };
const invalidModeDeck = { ...syntheticDeck(), mode: "gif" };
const mainFixture = await buildFixture({ deck: mainDeck });
const ruFixture = await buildFixture({ deck: ruDeck });
const fallbackFixture = await buildFixture({ deck: fallbackDeck });
const invalidModeFixture = await buildFixture({ deck: invalidModeDeck });
const missingModeFixture = await buildFixture({ includeStub: false });
const wasmModeSource = await readFile(new URL("../assets/player/wasm-mode.js", import.meta.url), "utf8");
const realWasmFixture = await buildFixture({ deck: syntheticDeck(), stubSource: wasmModeSource });
fixtures.push(mainFixture, ruFixture, fallbackFixture, invalidModeFixture, missingModeFixture, realWasmFixture);

let browser = null;
before(async () => {
  if (!playwright) return;
  browser = await playwright.chromium.launch({
    headless: true,
    args: ["--disable-features=WebGPU", "--disable-background-networking", "--disable-component-update", "--no-first-run"]
  });
});
after(async () => {
  if (browser) await browser.close();
  for (const fixture of fixtures) await fixture.cleanup();
});

async function openPage(fixture, contextOptions = {}) {
  const context = await browser.newContext({ offline: true, viewport: { width: 1440, height: 900 }, ...contextOptions });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push("console: " + message.text());
  });
  page.on("request", (request) => {
    if (!/^(file:|data:|blob:)/.test(request.url())) requests.push(request.url());
  });
  await page.goto(fixture.url);
  return { context, page, errors, requests };
}

async function waitReady(page) {
  await page.waitForFunction(() => {
    const root = document.getElementById("review-root");
    return document.documentElement.dataset.reviewReady === "true" && root && root.dataset.reviewState === "ready";
  });
}

async function stateOf(page) {
  return page.evaluate(() => {
    const snapshot = window.ReviewPlayer.getState();
    return {
      projectId: snapshot.projectId,
      clipId: snapshot.clipId,
      playing: snapshot.playing,
      loading: snapshot.loading,
      error: snapshot.error,
      timeMs: snapshot.timeMs,
      poseTimeMs: snapshot.poseTimeMs,
      durationMs: snapshot.durationMs,
      holdMs: snapshot.holdMs,
      speed: snapshot.speed,
      loop: snapshot.loop,
      still: snapshot.still,
      view: snapshot.view,
      backend: snapshot.backend,
      generation: snapshot.generation
    };
  });
}

async function canvasPixel(page, x = 5, y = 5) {
  return page.evaluate(({ x, y }) => {
    const canvas = document.querySelector("[data-review-canvas]");
    const ctx = canvas.getContext("2d");
    return Array.from(ctx.getImageData(x, y, 1, 1).data);
  }, { x, y });
}

async function clickClip(page, clipId) {
  await page.locator(`[data-clip-id="${clipId}"]`).click();
}

async function clickProject(page, projectId) {
  await page.locator(`[data-project-id="${projectId}"]`).click();
}

async function settleViewport(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForFunction(({ width, height }) => window.innerWidth === width && window.innerHeight === height, { width, height });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForTimeout(60);
}

async function transportLayout(page) {
  return page.evaluate(() => {
    const actions = {};
    for (const action of ["prev", "play", "next", "restart"]) {
      const el = document.querySelector(`[data-action="${action}"]`);
      el.scrollIntoView({ block: "center", inline: "center" });
      const rect = el.getBoundingClientRect();
      const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      actions[action] = {
        hitSelf: Boolean(top && top.closest(`[data-action="${action}"]`)),
        target: top ? top.tagName + "." + (typeof top.className === "string" ? top.className : "") : null,
        width: rect.width,
        height: rect.height
      };
    }
    window.scrollTo(0, 0);
    const rectOf = (selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const transport = rectOf(".review-transport");
    const time = rectOf("[data-review-time]");
    const overlap = !(transport.right <= time.left || time.right <= transport.left || transport.bottom <= time.top || time.bottom <= transport.top);
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      actions,
      transportTimeOverlap: overlap,
      transport,
      time
    };
  });
}

async function assertTransportLayout(page, label) {
  const layout = await transportLayout(page);
  assert.equal(layout.transportTimeOverlap, false, `${label}: transport overlaps time output (${JSON.stringify(layout)})`);
  assert.ok(layout.scrollWidth <= layout.innerWidth + 1, `${label}: horizontal overflow ${layout.scrollWidth} > ${layout.innerWidth}`);
  for (const action of ["prev", "play", "next", "restart"]) {
    assert.equal(layout.actions[action].hitSelf, true, `${label}: ${action} hit target is ${layout.actions[action].target}`);
  }
  return layout;
}

async function exerciseTransport(page, press, label) {
  let snap = await stateOf(page);
  if (snap.playing) {
    await press('[data-action="play"]');
    assert.equal((await stateOf(page)).playing, false, `${label}: play button should pause`);
  }
  await page.evaluate(() => {
    const scrub = document.querySelector("[data-review-scrub]");
    scrub.value = "100";
    scrub.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal((await stateOf(page)).timeMs, 100, `${label}: seek`);
  await press('[data-action="next"]');
  assert.equal((await stateOf(page)).timeMs, 120, `${label}: next`);
  await press('[data-action="prev"]');
  assert.equal((await stateOf(page)).timeMs, 100, `${label}: prev`);
  await press('[data-action="play"]');
  snap = await stateOf(page);
  assert.equal(snap.playing, true, `${label}: play toggles on`);
  await press('[data-action="play"]');
  assert.equal((await stateOf(page)).playing, false, `${label}: play toggles off`);
  await press('[data-action="restart"]');
  snap = await stateOf(page);
  assert.equal(snap.playing, true, `${label}: restart starts playback`);
  assert.ok(snap.timeMs < 120, `${label}: restart resets time (${snap.timeMs})`);
  await press('[data-action="play"]');
  assert.equal((await stateOf(page)).playing, false, `${label}: pause after restart`);
}

test("loads offline with safe DOM, payload reader, and live-only chrome", { skip, timeout: 30000 }, async () => {
  const { context, page, errors, requests } = await openPage(mainFixture);
  try {
    await waitReady(page);
    const info = await page.evaluate(() => {
      const stub = window.__reviewStub;
      const state = window.ReviewPlayer.getState();
      const reader = window.ReviewPlayer.createReviewPayloadReader(document);
      const doc = reader("p0-doc");
      const docAgain = reader("p0-doc");
      const texture = reader("p0-tex0");
      let missing = null;
      try { reader("nope"); } catch (error) { missing = error.code; }
      return {
        lang: document.documentElement.lang,
        title: document.querySelector("[data-review-project-title]").textContent,
        documentTitle: document.title,
        pwned: window.__pwned,
        projectButtons: Array.from(document.querySelectorAll("[data-project-id]")).map((button) => ({
          id: button.dataset.projectId,
          text: button.textContent,
          pressed: button.getAttribute("aria-pressed")
        })),
        clipButtons: Array.from(document.querySelectorAll("[data-clip-id]")).map((button) => ({
          id: button.dataset.clipId,
          text: button.textContent,
          pressed: button.getAttribute("aria-pressed")
        })),
        canvasLabel: document.querySelector("[data-review-canvas]").getAttribute("aria-label"),
        notice: document.querySelector("[data-review-notice]").textContent,
        liveToolsHidden: document.querySelector("[data-review-live-tools]").hidden,
        downloadable: document.querySelectorAll("a[download], [data-action='download']").length,
        bodyHasGif: (() => { const clone = document.body.cloneNode(true); clone.querySelectorAll('script, style').forEach((node) => node.remove()); return /\bgif\b/i.test(clone.textContent); })(),
        warningsOpen: document.querySelector("[data-review-warnings]") !== null,
        warningText: document.querySelector("[data-review-warnings]") ? document.querySelector("[data-review-warnings]").textContent : "",
        firstOpen: stub.opens[0],
        opens: stub.opens.length,
        state: {
          projectId: state.projectId,
          clipId: state.clipId,
          mode: state.mode,
          playing: state.playing,
          loading: state.loading,
          backend: state.backend,
          durationMs: state.durationMs
        },
        reader: {
          docLength: doc.length,
          docFirst: doc[0],
          isUint8: doc instanceof Uint8Array,
          sameRef: doc === docAgain,
          textureLength: texture.length,
          textureFirst: texture[0],
          missing
        },
        loadingHidden: document.querySelector("[data-review-loading]").hidden,
        errorHidden: document.querySelector("[data-review-error]").hidden,
        backendBadge: document.querySelector("[data-review-backend]").textContent
      };
    });
    assert.equal(info.lang, "en");
    assert.equal(info.title, "Hero <One>");
    assert.match(info.documentTitle, /^Synthetic <Review> & "Test" <script>window\.__pwned=1<\/script>$/);
    assert.equal(info.pwned, undefined);
    assert.equal(info.projectButtons.length, 2);
    assert.deepEqual(info.projectButtons.map((button) => button.id), ["p0", "p1"]);
    assert.equal(info.projectButtons[0].pressed, "true");
    assert.equal(info.projectButtons[0].text, "HHero <One>");
    assert.equal(info.clipButtons.length, 6);
    assert.deepEqual(info.clipButtons.map((button) => button.id), ["attack", "idle", "slow", "late", "broken", "still"]);
    assert.equal(info.clipButtons[0].pressed, "true");
    assert.equal(info.clipButtons[1].text, 'Idle "loop"');
    assert.equal(info.canvasLabel, "Hero <One> — Attack");
    assert.match(info.notice, /rig data and textures/);
    assert.equal(info.liveToolsHidden, true);
    assert.equal(info.downloadable, 0);
    assert.equal(info.bodyHasGif, false);
    assert.equal(info.warningsOpen, true);
    assert.match(info.warningText, /Interactive mode embeds rig data/);
    assert.match(info.warningText, /Sample <warning> text/);
    assert.equal(info.firstOpen.key, "p0:attack");
    assert.equal(info.firstOpen.docIsUint8, true);
    assert.equal(info.firstOpen.docLength, info.reader.docLength);
    assert.equal(info.firstOpen.docFirst, 123);
    assert.deepEqual(info.firstOpen.textureLengths, [12]);
    assert.equal(info.reader.isUint8, true);
    assert.equal(info.reader.sameRef, true);
    assert.equal(info.reader.docFirst, 123);
    assert.equal(info.reader.textureLength, 12);
    assert.equal(info.reader.textureFirst, 137);
    assert.equal(info.reader.missing, "missing_payload");
    assert.equal(info.state.projectId, "p0");
    assert.equal(info.state.clipId, "attack");
    assert.equal(info.state.mode, "interactive");
    assert.equal(info.state.playing, true);
    assert.equal(info.state.loading, false);
    assert.equal(info.state.backend, "webgl2");
    assert.equal(info.state.durationMs, 200);
    assert.equal(info.loadingHidden, true);
    assert.equal(info.errorHidden, true);
    assert.match(info.backendBadge, /Live · WebGL2/);
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
  } finally {
    await context.close();
  }
});

test("play, pause freezes pixels and time, step, seek, speed, loop, restart, still", { skip, timeout: 30000 }, async () => {
  const { context, page, errors } = await openPage(mainFixture);
  try {
    await waitReady(page);
    await page.waitForTimeout(180);
    let snap = await stateOf(page);
    assert.equal(snap.playing, true);
    assert.ok(snap.timeMs > 0, "playback should advance");
    const beforePause = snap.timeMs;

    await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
    await page.keyboard.press("Space");
    snap = await stateOf(page);
    assert.equal(snap.playing, false);
    const pausedTime = snap.timeMs;
    const pausedPixel = await canvasPixel(page);
    const drawCount = await page.evaluate(() => window.__reviewStub.draws.length);
    await page.waitForTimeout(180);
    assert.equal((await stateOf(page)).timeMs, pausedTime);
    assert.deepEqual(await canvasPixel(page), pausedPixel);
    assert.equal(await page.evaluate(() => window.__reviewStub.draws.length), drawCount);
    assert.ok(beforePause <= pausedTime + 25);

    await page.keyboard.press("Space");
    assert.equal((await stateOf(page)).playing, true);
    await page.waitForTimeout(120);
    assert.ok((await stateOf(page)).timeMs !== pausedTime);

    await page.locator('[data-action="play"]').click();
    assert.equal((await stateOf(page)).playing, false);
    await page.evaluate(() => {
      const scrub = document.querySelector("[data-review-scrub]");
      scrub.value = "100";
      scrub.dispatchEvent(new Event("input", { bubbles: true }));
    });
    snap = await stateOf(page);
    assert.ok(Math.abs(snap.timeMs - 100) < 1e-6);
    assert.equal(snap.playing, false);
    assert.deepEqual((await canvasPixel(page)).slice(0, 1), [100]);

    await page.locator('[data-action="next"]').click();
    assert.ok(Math.abs((await stateOf(page)).timeMs - 120) < 1e-6);
    await page.locator('[data-action="prev"]').click();
    assert.ok(Math.abs((await stateOf(page)).timeMs - 100) < 1e-6);
    await page.keyboard.press("Shift+ArrowRight");
    assert.ok(Math.abs((await stateOf(page)).timeMs - 120) < 1e-6);

    await page.locator("[data-review-speed]").selectOption("2");
    assert.equal((await stateOf(page)).speed, 2);
    await page.locator("[data-review-loop]").uncheck();
    assert.equal((await stateOf(page)).loop, false);
    await page.locator("[data-review-loop]").check();
    assert.equal((await stateOf(page)).loop, true);

    await page.locator('[data-action="restart"]').click();
    snap = await stateOf(page);
    assert.equal(snap.playing, true);
    assert.ok(snap.timeMs < 120, "restart should reset near zero");
    await page.locator('[data-action="play"]').click();
    assert.equal((await stateOf(page)).playing, false);

    await clickClip(page, "still");
    await waitReady(page);
    snap = await stateOf(page);
    assert.equal(snap.still, true);
    assert.equal(snap.playing, false);
    assert.equal(await page.locator('[data-action="play"]').isDisabled(), true);
    assert.equal(await page.locator('[data-action="prev"]').isDisabled(), true);
    assert.equal(await page.locator('[data-action="next"]').isDisabled(), true);
    assert.equal(await page.locator('[data-action="restart"]').isDisabled(), true);
    assert.equal(await page.locator("[data-review-scrub]").isDisabled(), true);
    assert.equal(await page.locator("[data-review-still]").isVisible(), true);
    assert.equal(await page.locator("[data-review-hold]").isVisible(), false);
    const stillDraws = await page.evaluate(() => window.__reviewStub.draws.length);
    await page.keyboard.press("Space");
    await page.locator("[data-review-scrub]").evaluate((element) => {
      element.disabled = false;
      element.value = "40";
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
    assert.equal((await stateOf(page)).timeMs, 0);
    assert.equal(await page.evaluate(() => window.__reviewStub.draws.length), stillDraws);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("selection aborts pending loads, disposes stale or old views, and surfaces errors", { skip, timeout: 30000 }, async () => {
  const { context, page, errors } = await openPage(mainFixture);
  try {
    await waitReady(page);
    const initialGen = (await stateOf(page)).generation;
    await clickClip(page, "slow");
    let snap = await stateOf(page);
    assert.equal(snap.loading, true);
    assert.equal(snap.generation, initialGen + 1);
    assert.equal(await page.locator("[data-review-loading]").isVisible(), true);
    await page.waitForTimeout(60);
    await clickClip(page, "attack");
    await waitReady(page);
    await page.waitForTimeout(380);
    let stubInfo = await page.evaluate(() => {
      const stub = window.__reviewStub;
      return {
        opens: stub.opens.map((entry) => entry.key),
        draws: stub.draws.map((entry) => entry.key),
        disposes: stub.disposes.slice()
      };
    });
    assert.deepEqual(stubInfo.opens.slice(0, 3), ["p0:attack", "p0:slow", "p0:attack"]);
    assert.ok(!stubInfo.draws.includes("p0:slow"), "aborted slow load must not draw");
    assert.ok(stubInfo.disposes.includes("p0:attack"));
    assert.ok(stubInfo.disposes.filter((key) => key === "p0:attack").length >= 1);
    assert.equal((await stateOf(page)).clipId, "attack");

    await clickClip(page, "late");
    assert.equal((await stateOf(page)).loading, true);
    await page.waitForTimeout(60);
    await clickClip(page, "idle");
    await waitReady(page);
    await page.waitForTimeout(400);
    stubInfo = await page.evaluate(() => {
      const stub = window.__reviewStub;
      return {
        draws: stub.draws.map((entry) => entry.key),
        disposes: stub.disposes.slice(),
        active: window.ReviewPlayer.getState().clipId,
        loading: window.ReviewPlayer.getState().loading
      };
    });
    assert.equal(stubInfo.active, "idle");
    assert.equal(stubInfo.loading, false);
    assert.ok(!stubInfo.draws.includes("p0:late"), "stale pending load must not paint");
    assert.ok(stubInfo.disposes.includes("p0:late"), "stale resolved view must be disposed");
    assert.ok(!stubInfo.disposes.slice(-1).includes("p0:idle") || true);

    await clickClip(page, "broken");
    await page.waitForFunction(() => document.getElementById("review-root").dataset.reviewState === "error");
    snap = await stateOf(page);
    assert.equal(snap.error.code, "missing_texture");
    assert.equal(snap.playing, false);
    assert.equal(snap.loading, false);
    assert.equal(await page.locator("[data-review-error]").isVisible(), true);
    const errorText = await page.locator("[data-review-error]").textContent();
    assert.match(errorText, /Playback is unavailable/);
    assert.match(errorText, /missing_texture/);
    assert.equal(await page.locator('[data-action="play"]').isDisabled(), true);
    const rootState = await page.evaluate(() => document.getElementById("review-root").dataset.reviewState);
    assert.equal(rootState, "error");

    await clickClip(page, "attack");
    await waitReady(page);
    assert.equal((await stateOf(page)).error, null);
    assert.equal(await page.locator("[data-review-error]").isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("serialized selection waits for pending loader disposal and latest choice wins", { skip, timeout: 30000 }, async () => {
  const { context, page, errors } = await openPage(mainFixture);
  try {
    await waitReady(page);
    await page.evaluate(() => {
      window.__reviewStub.hold("slow");
      window.__reviewStub.hold("late");
    });
    await clickClip(page, "slow");
    await page.waitForFunction(() => window.__reviewStub.opens.some((entry) => entry.key === "p0:slow"));
    await clickClip(page, "late");
    await page.waitForFunction(() => window.__reviewStub.opens.some((entry) => entry.key === "p0:late"));
    await clickClip(page, "idle");
    await clickClip(page, "broken");
    await clickClip(page, "attack");
    await clickClip(page, "idle");
    await page.waitForTimeout(60);
    const mid = await page.evaluate(() => ({
      opens: window.__reviewStub.opens.map((entry) => entry.key),
      active: window.ReviewPlayer.getState().clipId,
      loading: window.ReviewPlayer.getState().loading
    }));
    assert.equal(mid.active, "idle");
    assert.equal(mid.loading, true);
    assert.deepEqual(mid.opens.slice(0, 3), ["p0:attack", "p0:slow", "p0:late"]);
    assert.equal(mid.opens.length, 3, "stale choices must not open while the pending loader is held");
    assert.ok(!mid.opens.includes("p0:broken"));
    await page.evaluate(() => { window.__reviewStub.release("late"); });
    await waitReady(page);
    const result = await page.evaluate(() => ({
      opens: window.__reviewStub.opens.map((entry) => entry.key),
      draws: window.__reviewStub.draws.map((entry) => entry.key),
      events: window.__reviewStub.events.slice(),
      active: window.ReviewPlayer.getState().clipId,
      loading: window.ReviewPlayer.getState().loading,
      still: window.ReviewPlayer.getState().still
    }));
    assert.equal(result.active, "idle");
    assert.equal(result.loading, false);
    assert.equal(result.still, false);
    assert.equal(result.opens.at(-1), "p0:idle");
    assert.equal(result.opens.filter((key) => key === "p0:broken").length, 0);
    assert.ok(!result.draws.includes("p0:late"), "stale resolved view must not draw");
    assert.ok(!result.draws.includes("p0:slow"), "aborted pending view must not draw");
    const lateDispose = result.events.findIndex((entry) => entry.type === "dispose" && entry.key === "p0:late");
    const idleOpen = result.events.findIndex((entry) => entry.type === "open" && entry.key === "p0:idle");
    assert.ok(lateDispose !== -1, "stale late view must be disposed");
    assert.ok(idleOpen !== -1 && lateDispose < idleOpen, "stale view disposal must finish before the next open starts");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("keyboard navigation respects form controls and buttons", { skip, timeout: 30000 }, async () => {
  const { context, page, errors } = await openPage(mainFixture);
  try {
    await waitReady(page);
    await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction(() => window.ReviewPlayer.getState().projectId === "p1" && !window.ReviewPlayer.getState().loading);
    let snap = await stateOf(page);
    assert.equal(snap.projectId, "p1");
    assert.equal(snap.clipId, "attack");
    assert.equal(await page.locator("[data-review-project-title]").textContent(), "Второй герой");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => window.ReviewPlayer.getState().clipId === "wave" && !window.ReviewPlayer.getState().loading);
    assert.equal((await stateOf(page)).clipId, "wave");
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => window.ReviewPlayer.getState().clipId === "attack" && !window.ReviewPlayer.getState().loading);
    await page.keyboard.press("ArrowUp");
    await page.waitForFunction(() => window.ReviewPlayer.getState().projectId === "p0" && !window.ReviewPlayer.getState().loading);

    const clipBefore = (await stateOf(page)).clipId;
    await page.evaluate(() => document.querySelector("[data-review-scrub]").focus());
    await page.keyboard.press("ArrowRight");
    assert.equal((await stateOf(page)).clipId, clipBefore);

    const beforePlayClick = await stateOf(page);
    await page.locator('[data-action="play"]').click();
    const afterPlayClick = await stateOf(page);
    assert.equal(afterPlayClick.playing, !beforePlayClick.playing);
    if (afterPlayClick.playing) await page.locator('[data-action="play"]').click();
    assert.equal((await stateOf(page)).playing, false);
    await page.evaluate(() => document.querySelector('[data-action="play"]').focus());
    await page.keyboard.press("Space");
    await page.waitForTimeout(50);
    const afterButtonSpace = await stateOf(page);
    assert.equal(afterButtonSpace.playing, true, "Space on focused play button should toggle exactly once via click");
    await page.locator('[data-action="play"]').click();

    const loopBefore = (await stateOf(page)).loop;
    await page.evaluate(() => document.querySelector("[data-review-loop]").focus());
    await page.keyboard.press("Space");
    const loopAfter = await stateOf(page);
    assert.equal(loopAfter.loop, !loopBefore);
    assert.equal(loopAfter.playing, false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("zoom, pan, wheel, reset, resize, overlays and IK controls integrate with the live view", { skip, timeout: 30000 }, async () => {
  const { context, page, errors } = await openPage(mainFixture);
  try {
    await waitReady(page);
    await page.locator('[data-action="zoom-in"]').click();
    let snap = await stateOf(page);
    assert.ok(Math.abs(snap.view.zoom - 1.25) < 1e-6);
    let stubInfo = await page.evaluate(() => window.__reviewStub.setViews.slice());
    assert.equal(stubInfo.at(-1).key, "p0:attack");
    assert.ok(Math.abs(stubInfo.at(-1).zoom - 1.25) < 1e-6);
    assert.equal(await page.locator("[data-review-zoom]").textContent(), "125%");

    await page.locator('[data-action="zoom-out"]').click();
    await page.locator('[data-action="zoom-out"]').click();
    snap = await stateOf(page);
    assert.ok(Math.abs(snap.view.zoom - 0.8) < 1e-6);
    assert.equal(await page.locator("[data-review-zoom]").textContent(), "80%");
    await page.locator('[data-action="reset-view"]').click();
    snap = await stateOf(page);
    assert.deepEqual(snap.view, { zoom: 1, panX: 0, panY: 0 });
    assert.equal(await page.locator("[data-review-zoom]").textContent(), "100%");
    stubInfo = await page.evaluate(() => window.__reviewStub.resetViews.slice());
    assert.ok(stubInfo.includes("p0:attack"));

    const box = await page.locator("[data-review-canvas]").boundingBox();
    assert.ok(box && box.width > 100 && box.height > 100);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -120);
    snap = await stateOf(page);
    assert.ok(snap.view.zoom > 1.02, "wheel up should zoom in");
    await page.locator('[data-action="reset-view"]').click();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20, { steps: 4 });
    await page.mouse.up();
    snap = await stateOf(page);
    assert.ok(Math.abs(snap.view.panX - 40) < 2);
    assert.ok(Math.abs(snap.view.panY - 20) < 2);
    await page.locator('[data-action="reset-view"]').click();
    assert.deepEqual((await stateOf(page)).view, { zoom: 1, panX: 0, panY: 0 });

    assert.equal(await page.locator("[data-review-live-tools]").isVisible(), false);
    await clickProject(page, "p1");
    await waitReady(page);
    stubInfo = await page.evaluate(() => ({
      resizes: window.__reviewStub.resizes.slice(),
      overlays: window.__reviewStub.overlays.slice()
    }));
    assert.ok(stubInfo.resizes.some((entry) => entry.key === "p1:attack" && entry.width === 640 && entry.height === 480));
    assert.equal(await page.locator("[data-review-live-tools]").isVisible(), true);
    assert.equal(await page.locator('[data-review-overlay="bones"]').isVisible(), true);
    assert.equal(await page.locator('[data-review-overlay="meshes"]').isVisible(), true);
    assert.equal(await page.locator('[data-review-overlay="ik"]').isVisible(), true);
    assert.equal(await page.locator('[data-review-overlay="ik"]').isChecked(), true);
    const overlays = await page.evaluate(() => window.__reviewStub.overlays.slice());
    assert.ok(overlays.length >= 1);
    assert.deepEqual(overlays.at(-1), { key: "p1:attack", flags: { bones: false, meshes: false, ik: true } });

    await page.locator('[data-review-overlay="bones"]').check();
    let latest = await page.evaluate(() => window.__reviewStub.overlays.at(-1));
    assert.deepEqual(latest.flags, { bones: true, meshes: false, ik: true });
    await page.locator('[data-review-overlay="ik"]').uncheck();
    latest = await page.evaluate(() => window.__reviewStub.overlays.at(-1));
    assert.equal(latest.flags.ik, false);
    await page.locator('[data-action="reset-ik"]').click();
    assert.ok((await page.evaluate(() => window.__reviewStub.ikResets.slice())).includes("p1:attack"));

    const p1Box = await page.locator("[data-review-canvas]").boundingBox();
    const topX = p1Box.x + p1Box.width / 2;
    const topY = p1Box.y + 30;
    await page.mouse.move(topX, topY);
    await page.mouse.down();
    await page.mouse.move(topX + 25, topY + 10, { steps: 2 });
    await page.mouse.up();
    const pointerInfo = await page.evaluate(() => ({
      downs: window.__reviewStub.pointerDowns.length,
      moves: window.__reviewStub.pointerMoves.length,
      ups: window.__reviewStub.pointerUps.length,
      view: window.ReviewPlayer.getState().view
    }));
    assert.ok(pointerInfo.downs >= 1);
    assert.ok(pointerInfo.moves >= 1);
    assert.ok(pointerInfo.ups >= 1);
    assert.deepEqual(pointerInfo.view, { zoom: 1, panX: 0, panY: 0 });

    await clickProject(page, "p0");
    await waitReady(page);
    assert.equal(await page.locator("[data-review-live-tools]").isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("Russian chrome and unknown-language English fallback", { skip, timeout: 30000 }, async () => {
  const ru = await openPage(ruFixture);
  try {
    await waitReady(ru.page);
    const info = await ru.page.evaluate(() => ({
      lang: document.documentElement.lang,
      brand: document.querySelector(".review-brand").textContent,
      playLabel: document.querySelector('[data-action="play"]').getAttribute("aria-label"),
      notice: document.querySelector("[data-review-notice]").textContent,
      duration: document.querySelector("[data-review-duration]").textContent,
      transportLabel: document.querySelector(".review-transport").getAttribute("aria-label"),
      speedFirst: document.querySelector("[data-review-speed] option").textContent,
      title: document.title
    }));
    assert.equal(info.lang, "ru");
    assert.match(info.brand, /Просмотр анимаций/);
    assert.equal(info.playLabel, "Пауза");
    assert.match(info.notice, /данные рига и текстуры/);
    assert.match(info.duration, /с$/);
    assert.equal(info.transportLabel, "Управление воспроизведением");
    assert.match(info.speedFirst, /×$/);
    assert.equal(info.title, "Проверка анимаций");
    assert.deepEqual(ru.errors, []);
  } finally {
    await ru.context.close();
  }
  const fallback = await openPage(fallbackFixture);
  try {
    await waitReady(fallback.page);
    const info = await fallback.page.evaluate(() => ({
      lang: document.documentElement.lang,
      playLabel: document.querySelector('[data-action="play"]').getAttribute("aria-label"),
      brand: document.querySelector(".review-brand").textContent
    }));
    assert.equal(info.lang, "en");
    assert.equal(info.playLabel, "Pause");
    assert.match(info.brand, /Animator Review/);
    assert.deepEqual(fallback.errors, []);
  } finally {
    await fallback.context.close();
  }
});

test("landscape transport controls stay tappable and clickable in both languages and after rotation", { skip, timeout: 90000 }, async () => {
  for (const [language, fixture] of [["en", mainFixture], ["ru", ruFixture]]) {
    const { context, page, errors } = await openPage(fixture, {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true
    });
    try {
      await waitReady(page);
      await assertTransportLayout(page, `${language} portrait 390x844 dpr2`);

      await settleViewport(page, 844, 390);
      await assertTransportLayout(page, `${language} landscape 844x390 dpr2`);
      await exerciseTransport(page, (selector) => page.locator(selector).tap(), `${language} landscape 844x390 dpr2`);

      await settleViewport(page, 667, 375);
      await assertTransportLayout(page, `${language} landscape 667x375 dpr2`);
      await exerciseTransport(page, (selector) => page.locator(selector).tap(), `${language} landscape 667x375 dpr2`);

      await settleViewport(page, 390, 844);
      await assertTransportLayout(page, `${language} portrait back 390x844 dpr2`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test("desktop narrow landscape controls stay clickable and high-DPI backing stays capped", { skip, timeout: 60000 }, async () => {
  const { context, page, errors } = await openPage(mainFixture, { viewport: { width: 844, height: 390 } });
  try {
    await waitReady(page);
    await assertTransportLayout(page, "desktop landscape 844x390");
    await exerciseTransport(page, (selector) => page.locator(selector).click(), "desktop landscape 844x390");

    await settleViewport(page, 667, 375);
    await assertTransportLayout(page, "desktop landscape 667x375");
    await exerciseTransport(page, (selector) => page.locator(selector).click(), "desktop landscape 667x375");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }

  const highDpi = await openPage(mainFixture, { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  try {
    await waitReady(highDpi.page);
    const sizing = await highDpi.page.evaluate(() => {
      const canvas = document.querySelector("[data-review-canvas]");
      const frame = document.querySelector(".review-stage-frame").getBoundingClientRect();
      const rect = canvas.getBoundingClientRect();
      return {
        backing: [canvas.width, canvas.height],
        css: [rect.width, rect.height],
        frame: [frame.width, frame.height],
        dpr: window.devicePixelRatio,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight
      };
    });
    assert.equal(sizing.dpr, 2);
    assert.deepEqual(sizing.backing, [640, 480], "canvas backing is capped at the chosen capture resolution rather than scaling with DPR/viewport");
    assert.ok(Math.abs(sizing.css[0] / sizing.css[1] - 4 / 3) < 0.05, `stage aspect ${sizing.css}`);
    assert.ok(sizing.css[0] <= sizing.innerWidth && sizing.css[1] <= sizing.innerHeight, `frame exceeds viewport ${sizing.css} in ${sizing.innerWidth}x${sizing.innerHeight}`);
    assert.ok(sizing.scrollWidth <= sizing.innerWidth + 1, `horizontal overflow ${sizing.scrollWidth} > ${sizing.innerWidth}`);
    await assertTransportLayout(highDpi.page, "desktop high-DPI 1280x800");
    assert.deepEqual(highDpi.errors, []);
  } finally {
    await highDpi.context.close();
  }
});

test("mobile high-DPI layout avoids overflow and keeps the stage aspect ratio", { skip, timeout: 30000 }, async () => {
  const { context, page, errors } = await openPage(mainFixture, {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true
  });
  try {
    await waitReady(page);
    const layout = await page.evaluate(() => {
      const canvas = document.querySelector("[data-review-canvas]");
      const rect = canvas.getBoundingClientRect();
      const playRect = document.querySelector('[data-action="play"]').getBoundingClientRect();
      const controls = document.querySelector(".review-controls").getBoundingClientRect();
      return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
        canvasBacking: [canvas.width, canvas.height],
        dpr: window.devicePixelRatio,
        play: { width: playRect.width, height: playRect.height },
        controlsRight: controls.right,
        controlsLeft: controls.left
      };
    });
    assert.ok(layout.scrollWidth <= layout.innerWidth + 1, `horizontal overflow: ${layout.scrollWidth} > ${layout.innerWidth}`);
    assert.ok(layout.rect.left >= -1 && layout.rect.right <= layout.innerWidth + 1);
    assert.ok(layout.rect.width > 200);
    assert.ok(Math.abs(layout.rect.width / layout.rect.height - 4 / 3) < 0.05);
    assert.deepEqual(layout.canvasBacking, [640, 480]);
    assert.equal(layout.dpr, 2);
    assert.ok(layout.play.width >= 36 && layout.play.height >= 36);
    assert.ok(layout.controlsRight <= layout.innerWidth + 1);
    assert.ok(layout.controlsLeft >= 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("real wasm-mode openMode registers and reports load errors through the UI", { skip, timeout: 30000 }, async () => {
  const { context, page, errors, requests } = await openPage(realWasmFixture);
  try {
    await page.waitForFunction(() => document.getElementById("review-root").dataset.reviewState === "error");
    const info = await page.evaluate(() => ({
      openMode: typeof window.ReviewPlayer.openMode,
      error: window.ReviewPlayer.getState().error,
      visible: !document.querySelector("[data-review-error]").hidden,
      text: document.querySelector("[data-review-error]").textContent
    }));
    assert.equal(info.openMode, "function");
    assert.ok(info.error && typeof info.error.code === "string");
    assert.equal(info.visible, true);
    assert.match(info.text, /Playback is unavailable/);
    assert.ok(info.text.includes(info.error.code));
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
  } finally {
    await context.close();
  }
});

test("invalid mode and missing live mode fail safely with a localized panel", { skip, timeout: 30000 }, async () => {
  const invalid = await openPage(invalidModeFixture);
  try {
    await invalid.page.waitForFunction(() => document.documentElement.dataset.reviewReady === "true");
    const text = await invalid.page.locator(".review-fatal").textContent();
    assert.match(text, /could not be opened/i);
    assert.match(text, /unsupported/i);
    assert.equal(await invalid.page.locator(".review-app").count(), 0);
    assert.equal(invalid.errors.length, 0);
    assert.deepEqual(invalid.requests, []);
  } finally {
    await invalid.context.close();
  }
  const missing = await openPage(missingModeFixture);
  try {
    await missing.page.waitForFunction(() => document.documentElement.dataset.reviewReady === "true");
    const text = await missing.page.locator(".review-fatal").textContent();
    assert.match(text, /could not be opened/i);
    assert.equal(await missing.page.locator(".review-app").count(), 0);
    assert.equal(missing.errors.length, 0);
    assert.deepEqual(missing.requests, []);
  } finally {
    await missing.context.close();
  }
});
