// Ordered PNG batch binding in real loopback Chromium.
//
// The panel is the real ImageBindings component. Files are synthetic canvases
// with different sizes and alpha, selected in a deliberate order. The save and
// reopen step uses the editor's own portable ZIP writer and reader, so names,
// order and texture bytes are checked through the production path.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const specs = [
  { name: "hero.png", width: 6, height: 4, alpha: [[0, 0, 255], [1, 1, 128]] },
  { name: "cape.png", width: 10, height: 3, alpha: [[0, 0, 255], [9, 2, 0]] },
  { name: "clear.png", width: 2, height: 7, alpha: [[1, 6, 255], [0, 0, 0]] },
];
const ids = ["hero", "cape", "clear"];

const server = await createServer({
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
});
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !/WebSocket|\[vite\]/.test(message.text())
    )
      errors.push(message.text());
  });
  await page.route("**/import-png-batches-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><aside class="inspector" style="--right:264px;height:100vh"></aside>
      <script type="module" src="/tests/import-png-batches.browser.jsx"></script>`,
    }),
  );
  await page.goto(origin + "import-png-batches-test.html");
  await page.waitForFunction(() => window.fixture);

  const encoded = await page.evaluate((specs) =>
    specs.map(({ name, width, height, alpha }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, width, height);
      for (const [x, y, value] of alpha) {
        context.fillStyle =
          value === 0
            ? "rgba(0, 0, 0, 0)"
            : value === 255
              ? "rgb(40, 160, 90)"
              : "rgba(40, 160, 90, 0.5)";
        context.clearRect(x, y, 1, 1);
        if (value !== 0) context.fillRect(x, y, 1, 1);
      }
      return {
        name,
        mimeType: "image/png",
        base64: canvas.toDataURL("image/png").split(",")[1],
      };
    }),
    specs,
  );
  const payloads = encoded.map(({ name, mimeType, base64 }) => ({
    name,
    mimeType,
    buffer: Buffer.from(base64, "base64"),
  }));
  const input = page.locator('input[type="file"]');

  await page.evaluate((ids) => window.fixture.render(ids), ids);
  await input.setInputFiles(payloads);
  await page.waitForFunction(
    (ids) => ids.every((id) => window.fixture.images.file(id)),
    ids,
  );
  await page.getByText("3 / 3 bound").waitFor();

  const bound = await page.evaluate(async ({ ids, points }) => ({
    order: [...document.querySelectorAll("select option")].map(
      (option) => option.value,
    ),
    files: ids.map((id) => window.fixture.images.file(id)?.name),
    dimensions: ids.map((id) => {
      const texture = window.fixture.images.resolve(id);
      return [texture.width, texture.height];
    }),
    alpha: await Promise.all(
      ids.map((id, index) =>
        window.fixture.alphaAt(window.fixture.images.file(id), points[index]),
      ),
    ),
    status: document.querySelector('[role="status"] bdi')?.textContent,
  }), { ids, points: specs.map((spec) => spec.alpha.map(([x, y]) => [x, y])) });
  assert.deepEqual(bound.order, ids);
  assert.deepEqual(bound.files, specs.map((spec) => spec.name));
  assert.deepEqual(bound.dimensions, specs.map((spec) => [spec.width, spec.height]));
  assert.deepEqual(
    bound.alpha,
    specs.map((spec) => spec.alpha.map(([, , value]) => value)),
  );
  assert.equal(bound.status, "hero.png");

  const overflow = payloads.concat({
    name: "extra.png",
    mimeType: "image/png",
    buffer: payloads[0].buffer,
  });
  await input.setInputFiles(overflow);
  await page.waitForFunction(() =>
    document.querySelector(".ib-batch")?.textContent?.includes("extra file"),
  );
  assert.match(
    await page.locator(".ib-batch").textContent(),
    /1 extra file ignored/,
  );

  await page.evaluate((ids) => window.fixture.render(ids), ids);
  await page.evaluate((ids) => {
    for (const id of ids) window.fixture.images.clear(id);
  }, ids);
  await input.setInputFiles([
    payloads[0],
    { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not an image") },
    payloads[2],
  ]);
  await page.waitForFunction(() =>
    window.fixture.images.file("hero") &&
    typeof window.fixture.images.resolve("cape") === "string" &&
    window.fixture.images.file("clear"),
  );
  const invalid = await page.evaluate(async (ids) => ({
    files: ids.map((id) => window.fixture.images.file(id)?.name),
    error: window.fixture.images.resolve("cape"),
    notice: document.querySelector(".ib-batch")?.textContent,
  }), ids);
  assert.deepEqual(invalid.files, ["hero.png", undefined, "clear.png"]);
  assert.match(String(invalid.error), /cape: invalid PNG\/WebP/);
  assert.match(String(invalid.notice), /cape: invalid PNG\/WebP/);

  // A batch may mix formats: an SVG is sanitized and rasterized per file, so
  // the slot it lands in keeps ordered PNG/WebP binding and gets PNG bytes.
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="5" viewBox="0 0 8 5">',
    '<script>fetch("https://example.com/batch")</script>',
    '<rect width="4" height="5" fill="#ff0000"/>',
    "</svg>",
  ].join("");
  await input.setInputFiles([
    payloads[0],
    { name: "vector.svg", mimeType: "image/svg+xml", buffer: Buffer.from(svg) },
    payloads[2],
  ]);
  await page.waitForFunction((ids) =>
    ids.every((id) => window.fixture.images.file(id)), ids);
  const mixed = await page.evaluate(async (ids) => ({
    files: ids.map((id) => window.fixture.images.file(id)?.name),
    dimensions: ids.map((id) => {
      const texture = window.fixture.images.resolve(id);
      return [texture.width, texture.height];
    }),
    alpha: await Promise.all([
      window.fixture.alphaAt(window.fixture.images.file("cape"), [[0, 0], [7, 0]]),
    ]),
  }), ids);
  assert.deepEqual(mixed.files, ["hero.png", "vector.png", "clear.png"]);
  assert.deepEqual(mixed.dimensions[1], [8, 5]);
  assert.deepEqual(mixed.alpha[0], [255, 0]);

  await page.evaluate((ids) => window.fixture.render(ids), ids);
  await input.setInputFiles(payloads);
  await page.waitForFunction(
    (ids) => ids.every((id) => window.fixture.images.file(id)),
    ids,
  );

  const roundTrip = await page.evaluate(async ({ ids, points }) => {
    const fixture = window.fixture;
    const before = await Promise.all(
      ids.map((id) =>
        fixture.digest(fixture.images.file(id)),
      ),
    );
    const session = await fixture.createAnimatorSession();
    try {
      const rig = fixture.newRig();
      rig.textures = {
        hero: "hero.png",
        cape: "cape.png",
        clear: "clear.png",
      };
      session.loadJson(JSON.stringify(rig));
      const plan = await fixture.prepareWrite(session, fixture.images);
      const zip = fixture.buildProjectZip(plan);
      const source = await fixture.openProjectZip(zip);
      const reopened = await fixture.readImages(source, rig.textures);
      const after = await Promise.all(
        ids.map((id) => fixture.digest(reopened.file(id))),
      );
      const files = ids.map((id) => reopened.file(id)?.name);
      const dimensions = ids.map((id) => {
        const texture = reopened.resolve(id);
        return [texture.width, texture.height];
      });
      const alpha = await Promise.all(
        ids.map((id, index) =>
          fixture.alphaAt(reopened.file(id), points[index]),
        ),
      );
      fixture.render(ids, reopened);
      await new Promise((resolve) => setTimeout(resolve, 0));
      return {
        textures: plan.textures,
        before,
        after,
        files,
        dimensions,
        alpha,
        order: [...document.querySelectorAll("select option")].map(
          (option) => option.value,
        ),
        status: document.querySelector('[role="status"] bdi')?.textContent,
      };
    } finally {
      session.dispose();
    }
  }, { ids, points: specs.map((spec) => spec.alpha.map(([x, y]) => [x, y])) });
  assert.deepEqual(roundTrip.before, roundTrip.after);
  assert.deepEqual(roundTrip.textures, {
    hero: "hero.png",
    cape: "cape.png",
    clear: "clear.png",
  });
  assert.deepEqual(roundTrip.files, specs.map((spec) => spec.name));
  assert.deepEqual(roundTrip.dimensions, specs.map((spec) => [spec.width, spec.height]));
  assert.deepEqual(
    roundTrip.alpha,
    specs.map((spec) => spec.alpha.map(([, , value]) => value)),
  );
  assert.deepEqual(roundTrip.order, ids);
  await page.waitForFunction(() =>
    document.querySelector('[role="status"] bdi')?.textContent === "hero.png",
  );

  await page.evaluate(() => window.fixture.close());
  assert.deepEqual(errors, []);
  console.log(
    "PASS ordered PNG batch binding, names, dimensions, alpha, extra files, invalid entry, mixed SVG slot and save/reopen",
  );
} finally {
  await browser?.close();
  await server.close();
}
