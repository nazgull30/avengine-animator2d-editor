import { createServer } from "vite";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = process.argv[2];
if (!out) throw Error("usage: node tests/assets.mjs <capture-dir>");
await mkdir(out, { recursive: true });
const server = await createServer({
  server: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(msg.text());
  });
  await page.route("**/assets-test.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      // Size containment needs a definite block size outside the editor layout.
      body: `<!doctype html><aside class="inspector" style="--right:264px;height:100vh"></aside>
      <script type="module" src="/tests/assets.browser.jsx"></script>`,
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "assets-test.html");
  const panel = page.locator("aside");
  const capture = async (name) => {
    assert(await panel.evaluate((el) => el.scrollWidth === el.clientWidth));
    await panel.screenshot({ path: join(out, `${name}.png`) });
  };
  await page.getByText(/No image attachments/).waitFor();
  assert.equal(await panel.locator("button,select,input").count(), 0);
  await capture("empty");
  assert.deepEqual(
    await page.evaluate(() => {
      fixture.render(fixture.ids);
      return fixture.ids;
    }),
    ["kite.body", "kite.tail"],
  );
  const select = page.getByRole("combobox");
  await select.selectOption("kite.tail");
  await page.getByRole("status").getByText("Missing").waitFor();
  await capture("missing");

  const button = panel.getByRole("button");
  async function pick(path) {
    const chooser = page.waitForEvent("filechooser");
    await button.click();
    await (await chooser).setFiles(path);
  }
  for (const ext of ["png", "webp"]) {
    const data = await page.evaluate((ext) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 8;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = ext === "png" ? "coral" : "teal";
      ctx.fillRect(0, 0, 8, 8);
      return canvas.toDataURL(`image/${ext}`);
    }, ext);
    assert(data.startsWith(`data:image/${ext};`));
    await writeFile(
      join(out, `tail.${ext}`),
      Buffer.from(data.split(",")[1], "base64"),
    );
  }
  await pick(join(out, "tail.png"));
  await panel.getByText("tail.png").waitFor();
  await capture("picked");
  const full = await page.evaluate(() => {
    const view = fixture.images.view("kite.tail");
    return typeof view === "string"
      ? view
      : { width: view.width, height: view.height, region: view.region };
  });
  assert.deepEqual(full, {
    width: 8,
    height: 8,
    region: { x: 0, y: 0, width: 8, height: 8 },
  });
  const regionView = await page.evaluate(() => {
    const view = fixture.images.view("kite.tail", [2, 3, 4, 2]);
    return typeof view === "string"
      ? view
      : {
          width: view.width,
          height: view.height,
          region: view.region,
          bitmap: view.bitmap === fixture.images.decoded("kite.tail").bitmap,
          cached: view === fixture.images.view("kite.tail", [2, 3, 4, 2]),
        };
  });
  assert.deepEqual(regionView, {
    width: 4,
    height: 2,
    region: { x: 2, y: 3, width: 4, height: 2 },
    bitmap: true,
    cached: true,
  });
  assert.equal(
    await page.evaluate(() => fixture.images.view("kite.tail", [6, 7, 4, 2])),
    "kite.tail: invalid image region",
  );
  assert.equal(
    await page.evaluate(() => fixture.images.view("kite.missing")),
    "kite.missing: missing image",
  );
  const source = await page.evaluateHandle(() => {
    const input = document.createElement("input");
    input.type = "file";
    document.body.append(input);
    return input;
  });
  await source.setInputFiles(join(out, "tail.webp"));
  const dataTransfer = await source.evaluateHandle((input) => {
    const transfer = new DataTransfer();
    transfer.items.add(input.files[0]);
    return transfer;
  });
  await button.dispatchEvent("dragover", { dataTransfer });
  await button.dispatchEvent("drop", { dataTransfer });
  await panel.getByText("tail.webp").waitFor();
  await capture("replaced");
  const previous = await page.evaluateHandle(() =>
    fixture.images.view("kite.tail"),
  );
  const invalid = join(out, "broken.png");
  await writeFile(invalid, "not an image");
  await pick(invalid);
  await page
    .getByRole("alert")
    .filter({ hasText: /Previous image kept/ })
    .waitFor();
  assert(
    await page.evaluate(
      (view) =>
        fixture.images.view("kite.tail") === view &&
        fixture.images.file("kite.tail").name === "tail.webp",
      previous,
    ),
  );
  await capture("preserved");
  await select.selectOption("kite.body");
  await pick(invalid);
  await panel.getByRole("alert").waitFor();
  await capture("invalid");
  await pick(join(out, "tail.png"));
  await panel.getByText("2 / 2 bound").waitFor();
  assert.equal(await panel.getByRole("alert").count(), 0);
  await page.evaluate(() => fixture.close());
  assert.deepEqual(errors, []);
  console.log(
    "PASS empty, unique IDs, missing, PNG picker, WebP drop, neutral region views, preserved decode, initial failure and recovery",
  );
} finally {
  await browser?.close();
  await server.close();
}
