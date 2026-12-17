import { createServer } from "vite";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = process.argv[2];
if (!out) throw Error("usage: node tests/svg-import.mjs <capture-dir>");
await mkdir(out, { recursive: true });

// Synthetic fixtures. The red rect covers the left half of the viewBox and
// leaves the right half transparent; every active or remote feature must not
// survive sanitization or produce a request.
const active = `<?xml version="1.0"?>
<?xml-stylesheet href="https://example.com/evil.css"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
     width="64" height="48" viewBox="10 20 32 24" onload="fetch('https://example.com/load')">
  <script>fetch("https://example.com/script")</script>
  <foreignObject x="0" y="0" width="64" height="48">
    <div xmlns="http://www.w3.org/1999/xhtml"><img src="https://example.com/foreign.png"/></div>
  </foreignObject>
  <image xlink:href="https://example.com/image.png" x="0" y="0" width="8" height="8"/>
  <style>@import url("https://example.com/import.css"); .a { fill: red }</style>
  <style>.b { fill: blue; }</style>
  <a href="javascript:alert(1)">
    <rect class="a" x="10" y="20" width="16" height="24" fill="#ff0000"/>
  </a>
  <use href="https://example.com/use.svg#shape"/>
  <set attributeName="href" to="https://example.com/set.png"/>
</svg>`;
const aspect = `<svg xmlns="http://www.w3.org/2000/svg" width="40" viewBox="0 0 20 10">
  <rect x="0" y="0" width="20" height="10" fill="#00ff00"/>
</svg>`;
const boxOnly = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 8">
  <circle cx="6" cy="4" r="4" fill="#0000ff"/>
</svg>`;
const oversized = `<svg xmlns="http://www.w3.org/2000/svg" width="20000" height="10">
  <rect width="1" height="1" fill="#000000"/>
</svg>`;
for (const [name, body] of Object.entries({ active, aspect, boxOnly, oversized }))
  await writeFile(join(out, `${name}.svg`), body);

const server = await createServer({
  server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
});
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  const requests = [];
  const external = [];
  page.on("pageerror", (error) => {
    console.error(error);
    errors.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  page.on("request", (request) => {
    const url = request.url();
    requests.push(url);
    if (!url.startsWith(origin) && !url.startsWith("data:") && !url.startsWith("blob:"))
      external.push(url);
  });
  await page.route("**/svg-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><aside class="inspector" style="--right:264px;height:100vh"></aside>
      <script type="module" src="/tests/svg-import.browser.jsx"></script>`,
    }),
  );
  await page.goto(origin + "svg-test.html");
  const panel = page.locator("aside");
  const capture = async (name) => {
    assert(await panel.evaluate((element) => element.scrollWidth === element.clientWidth));
    await panel.screenshot({ path: join(out, `${name}.png`) });
  };
  await page.getByRole("status").getByText("Missing").first().waitFor();
  const button = panel.getByRole("button");
  const select = page.getByRole("combobox");
  await select.selectOption("kite.tail");
  async function pick(path) {
    const chooser = page.waitForEvent("filechooser");
    await button.click();
    await (await chooser).setFiles(path);
  }

  // Sanitizer and viewport parsing, without touching the registry.
  const parsed = await page.evaluate((text) => window.fixture.inspect(text), active);
  assert.deepEqual(
    { width: parsed.width, height: parsed.height, viewBox: parsed.viewBox },
    { width: 64, height: 48, viewBox: { x: 10, y: 20, width: 32, height: 24 } },
  );
  assert.equal(parsed.sniffed, true);
  for (const forbidden of [
    "<script",
    "foreignObject",
    "onload",
    "example.com",
    "@import",
    "javascript:",
    "<image",
    "xml-stylesheet",
  ])
    assert(!parsed.markup.includes(forbidden), `sanitized markup kept ${forbidden}`);
  assert.match(parsed.markup, /<rect[^>]*fill="#ff0000"/);
  assert.match(parsed.markup, /\.b \{ fill: blue; \}/);
  // A surviving <use> may only point inside the document.
  assert.equal((parsed.markup.match(/href="(?!\#)/g) ?? []).length, 0);
  assert.match(parsed.markup, /<use/);
  assert.doesNotMatch(parsed.markup, /<set/);

  const viewports = await page.evaluate(
    ([aspectText, boxText]) =>
      Promise.all([
        window.fixture.inspect(aspectText),
        window.fixture.inspect(boxText),
      ]),
    [aspect, boxOnly],
  );
  // A single absolute width follows the viewBox ratio; no lengths at all use
  // the viewBox as the viewport.
  assert.deepEqual(
    [viewports[0].width, viewports[0].height],
    [40, 20],
  );
  assert.deepEqual(
    [viewports[1].width, viewports[1].height],
    [12, 8],
  );

  // Import through the inspector: 64x48 PNG bytes, correct bounds and alpha.
  await pick(join(out, "active.svg"));
  await panel.getByText("active.png").waitFor();
  assert.equal(await panel.getByRole("alert").count(), 0);
  const bound = await page.evaluate(async () => ({
    name: window.fixture.images.file("kite.tail").name,
    type: window.fixture.images.file("kite.tail").type,
  }));
  assert.equal(bound.name, "active.png");
  assert.equal(bound.type, "image/png");
  const rendered = await page.evaluate(() => window.fixture.render());
  assert.deepEqual([rendered.width, rendered.height], [64, 48]);
  assert.deepEqual(rendered.left, [255, 0, 0, 255]);
  assert.equal(rendered.right[3], 0);
  assert.equal(rendered.opaque, 32 * 48);
  assert.equal(rendered.clear, 32 * 48);
  await capture("imported");

  // Save and reopen: the plan writes PNG bytes on a generated `.png` path.
  const saved = await page.evaluate(() => window.fixture.save("kite.tail"));
  assert.match(saved.path, /^textures\/kite\.tail\.png$/);
  assert.equal(saved.name, "active.png");
  assert.equal(saved.type, "image/png");
  assert.deepEqual([saved.dims.width, saved.dims.height], [64, 48]);
  assert.deepEqual(
    [saved.reopenedDims.width, saved.reopenedDims.height],
    [64, 48],
  );
  assert.equal(saved.reopenedDims.right[3], 0);
  assert.equal(saved.reopenedDims.opaque, 32 * 48);

  // An oversized viewport is rejected and the previous texture is kept.
  await pick(join(out, "oversized.svg"));
  await page.getByRole("alert").waitFor();
  assert.match(await panel.getByRole("alert").innerText(), /Invalid SVG image/);
  assert.equal(
    await page.evaluate(
      () => window.fixture.images.file("kite.tail").name,
    ),
    "active.png",
  );
  await capture("rejected");

  // Viewport-only and ratio-only files import at their declared bounds.
  for (const [name, width, height] of [
    ["aspect.svg", 40, 20],
    ["boxOnly.svg", 12, 8],
  ]) {
    await pick(join(out, name));
    await panel.getByText(name.replace(/\.svg$/, ".png")).waitFor();
    const metrics = await page.evaluate(() => window.fixture.render());
    assert.deepEqual([metrics.width, metrics.height], [width, height]);
  }
  await capture("viewbox");

  assert.deepEqual(external, []);
  assert.equal(
    requests.filter((url) => /evil|example\.com|external/.test(url)).length,
    0,
  );
  await page.evaluate(() => window.fixture.close());
  assert.deepEqual(errors, []);
  console.log(
    "PASS sanitized SVG, viewBox and viewport bounds, transparency, PNG save/reopen, zero external requests",
  );
} finally {
  await browser?.close();
  await server.close();
}
