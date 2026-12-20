import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const engineName = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const engine = engineName === "webkit" ? webkit : chromium;
const dir = process.argv[2];
assert(dir, "Usage: node tests/help.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });
const server = await preview({
  build: { outDir: process.argv[3] ?? "dist" },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  browser = await engine.launch(engineName === "chromium"
    ? {
        executablePath: process.env.CHROMIUM_PATH,
        args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      }
    : {});
  console.log(browser.version());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const press = (key) => page.keyboard.press(key);
  const capture = (name) =>
    page.screenshot({ path: `${dir}/1280x720-${name}.png` });
  const help = button("Help");
  const dialog = page.getByRole("dialog", { name: "Animator Help" });
  const search = dialog.getByLabel("Search Help");
  const article = dialog.getByRole("article");
  const footer = () => page.locator("footer").textContent();
  const frame = () =>
    page.locator('[role="slider"]').getAttribute("aria-valuenow");
  const focused = (locator) =>
    locator.evaluate((el) => el === document.activeElement);
  await page.goto(server.resolvedUrls.local[0]);
  await button("Animate").click();
  assert.match(await help.getAttribute("title"), /Help.*F1/);
  const icon = await help.locator("svg").boundingBox();
  assert(icon && icon.x + icon.width <= 1280 && icon.y < 54);
  assert(
    await page.locator("header").evaluate((header) => {
      const buttons = [...header.querySelectorAll("button")].filter(
        (b) => b.offsetWidth,
      );
      return buttons.every((button) => {
        const rect = button.getBoundingClientRect();
        return button.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        );
      });
    }),
  );
  await capture("toolbar");
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("35");
  await rotation.press("Enter");
  const dirty = await footer();
  assert.match(dirty, /Unsaved changes/);
  await button("Play").click();
  await button("Pause").waitFor();
  // WebKit does not focus a button on mouse click, so focus it explicitly;
  // closing the guide must still return focus to its launcher there.
  await help.focus();
  await help.click();
  await dialog.waitFor();
  assert(await focused(search));
  assert(
    await dialog.evaluate(
      (el) => el.matches(":modal") && el.scrollWidth <= el.clientWidth,
    ),
  );
  const paused = await frame();
  await capture("guide");
  const list = dialog.getByRole("navigation", { name: "Chapters" });
  const index = dialog.getByRole("navigation", { name: "In this chapter" });
  const other = list.getByRole("button").nth(1);
  const title = await article.locator("h1").innerText();
  await other.click();
  assert.notEqual(await article.locator("h1").innerText(), title);
  await index.getByRole("button").last().click();
  await article.locator("h2:focus").waitFor();
  await press("Control+z");
  await press("ArrowRight");
  await press("Space");
  await search.fill("[no-such-topic]*");
  await article.getByText("No matching chapters").waitFor();
  await button("Clear Help search").click();
  await list.getByRole("button").first().click();
  const step = await article.locator("li").first().innerText();
  const phrase = step.split(/\s+/).slice(0, 4).join(" ");
  await search.fill(phrase.toUpperCase());
  await search.press("Enter");
  await article.locator("h2:focus").waitFor();
  assert.equal(
    (await article.locator("li mark").first().innerText()).toLowerCase(),
    phrase.toLowerCase(),
  );
  await capture("search");
  await press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(await focused(help));
  assert.equal(await frame(), paused);
  assert.equal(await footer(), dirty);
  await button("Play").waitFor();
  await rotation.fill("57");
  await press("F1");
  await dialog.waitFor();
  await button("Close Help").click();
  assert(await focused(rotation));
  assert.equal(await footer(), dirty);
  await help.click();
  await dialog.waitFor();
  await press("Escape");
  assert(await focused(rotation));
  assert.equal(await footer(), dirty);
  await rotation.press("Escape");
  await button("Undo").click();
  assert.match(await footer(), /In memory/);
  assert.deepEqual(errors, []);
  console.log(
    "PASS toolbar, modal, chapters, sections, body search, Escape, F1, focus, paused frame, dirty revision, draft, undo",
  );
} finally {
  await browser?.close();
  await server.close();
}
