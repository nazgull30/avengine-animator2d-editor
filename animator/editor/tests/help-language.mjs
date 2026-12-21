import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { preview } from "vite";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const engineName = process.env.BROWSER === "webkit" ? "webkit" : "chromium";
const engine = engineName === "webkit" ? webkit : chromium;
const dir = process.argv[2];
assert(dir, "Usage: node tests/help-language.mjs <capture-dir> [dist-dir]");
await mkdir(dir, { recursive: true });
async function chapters(folder) {
  const path = `src/help/${folder}`;
  const files = (await readdir(path)).filter((f) => f.endsWith(".json")).sort();
  return (
    await Promise.all(
      files.map(async (f) =>
        JSON.parse(await readFile(`${path}/${f}`, "utf8")),
      ),
    )
  ).flat();
}
const english = await chapters("topics");
const translations = new Map((await chapters("ru")).map((c) => [c.id, c]));
const index = english.findIndex((c) => c.id === "interface-overview");
const source = english[index];
const translated = translations.get(source.id);
assert.match(translated.title, /[а-я]/i);
const key = "avengine.animator.help.language";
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
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const guide = page.getByRole("dialog", { name: "Animator Help" });
  const search = guide.getByLabel("Search Help");
  const article = guide.getByRole("article");
  const list = guide.getByRole("navigation", { name: "Chapters" });
  const title = () => article.locator("h1").innerText();
  const footer = () => page.locator("footer").textContent();
  const capture = async (label) => {
    assert(
      await guide.evaluate((dialog) =>
        [
          dialog,
          ...dialog.querySelectorAll(".helpBar, .helpList, article, button"),
        ].every((e) => e.scrollWidth <= e.clientWidth + 1),
      ),
      `Horizontal overflow: ${label}`,
    );
    await page.screenshot({ path: `${dir}/1280x720-${label}.png` });
  };
  const open = async (language) => {
    await button("Help").waitFor();
    await page.keyboard.press("F1");
    await guide.waitFor();
    assert.equal(
      await button(language === "en" ? "English" : "Русский").getAttribute(
        "aria-pressed",
      ),
      "true",
    );
    assert.equal(
      await page.locator("html").getAttribute("data-help-language"),
      language,
    );
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.evaluate(() => {
    window.languageEvents = [];
    window.addEventListener("animator-help-language", ({ detail }) =>
      window.languageEvents.push([
        detail,
        document.documentElement.dataset.helpLanguage,
      ]),
    );
  });
  await button("Animate").click();
  const rotation = page.getByRole("spinbutton", { name: "Rotation" });
  await rotation.fill("35");
  await rotation.press("Enter");
  const dirty = await footer();
  assert.match(dirty, /Unsaved changes/);
  await open("en");
  await list.getByRole("button").nth(index).click();
  assert.equal(await title(), source.title);
  await capture("english");
  await search.fill(source.sections[1].title);
  await search.press("Enter");
  await article.locator("h2:focus").waitFor();
  await button("Русский").click();
  assert.equal(await title(), translated.title);
  assert.equal(await search.inputValue(), source.sections[1].title);
  const heading = article.locator("h2").nth(1);
  assert.equal(await heading.innerText(), translated.sections[1].title);
  assert(
    await heading.evaluate((h) => {
      const area = h.closest("article").getBoundingClientRect();
      const rect = h.getBoundingClientRect();
      return rect.top >= area.top && rect.bottom <= area.bottom;
    }),
  );
  await search.fill(translated.sections[1].title.toUpperCase());
  await search.press("Enter");
  await article.locator("h2:focus mark").waitFor();
  await capture("russian-search");
  await button("English").click();
  assert.equal(await title(), source.title);
  await button("Clear Help search").click();
  await button("Русский").click();
  await capture("russian");
  assert.deepEqual(await page.evaluate(() => window.languageEvents), [
    ["ru", "ru"],
    ["en", "en"],
    ["ru", "ru"],
  ]);
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), key), "ru");
  for (const [i, chapter] of english.entries()) {
    await list.getByRole("button").nth(i).click();
    const localized = translations.get(chapter.id);
    assert.ok(localized, `Missing translation: ${chapter.id}`);
    assert.equal(await title(), localized.title);
    assert(
      await article.evaluate((el) => el.scrollWidth <= el.clientWidth),
      chapter.id,
    );
    for (const [j, section] of chapter.sections.entries()) {
      if (!section.image) continue;
      const figure = article.locator("section").nth(j).locator("figure");
      assert(
        (await figure.locator("img").getAttribute("src")).endsWith(
          `/help/${section.image}`,
        ),
      );
      const caption = localized.sections[j]?.caption ?? section.caption;
      if (caption)
        assert.equal(
          await figure.locator("figcaption").innerText(),
          caption.replace(/\*\*|`/g, ""),
        );
    }
  }
  const reviewChapterIndex = english.findIndex((c) => c.id === "project-files");
  const reviewEnglish = english[reviewChapterIndex];
  const reviewRussian = translations.get("project-files");
  const reviewSectionIndex = reviewEnglish.sections.findIndex(
    (section) => section.title === "Export a Review Player",
  );
  assert.ok(reviewSectionIndex >= 0, "Missing English Review Player section");
  assert.ok(reviewRussian, "Missing Russian project-files chapter");
  assert.match(reviewRussian.sections[reviewSectionIndex].title, /[а-я]/i);
  await list.getByRole("button").nth(reviewChapterIndex).click();
  assert.equal(
    await article.locator("h2").nth(reviewSectionIndex).innerText(),
    reviewRussian.sections[reviewSectionIndex].title,
  );
  assert.match(
    await article.locator("section").nth(reviewSectionIndex).innerText(),
    /извлечь персонажа/,
  );
  await search.fill("временную позу");
  await search.press("Enter");
  await article.locator("h2:focus").waitFor();
  assert.equal(
    await article.locator("h2:focus").innerText(),
    reviewRussian.sections[reviewSectionIndex].title,
  );
  assert.equal(
    await article
      .locator("section")
      .nth(reviewSectionIndex)
      .locator("p mark")
      .first()
      .innerText(),
    "временную позу",
  );
  await button("English").click();
  assert.equal(
    await article.locator("h2").nth(reviewSectionIndex).innerText(),
    reviewEnglish.sections[reviewSectionIndex].title,
  );
  assert.match(
    await article.locator("section").nth(reviewSectionIndex).innerText(),
    /extract the character/,
  );
  await search.fill("temporary pose");
  await search.press("Enter");
  await article.locator("h2:focus").waitFor();
  assert.equal(
    await article.locator("h2:focus").innerText(),
    reviewEnglish.sections[reviewSectionIndex].title,
  );
  assert.equal(
    await article
      .locator("section")
      .nth(reviewSectionIndex)
      .locator("p mark")
      .first()
      .innerText(),
    "temporary pose",
  );
  await button("Clear Help search").click();
  await page.keyboard.press("Escape");
  await guide.waitFor({ state: "hidden" });
  assert.match(await footer(), /Unsaved changes.*12 joints.*r1/);
  await button("Undo").click();
  assert.match(await footer(), /In memory/);
  await page.reload();
  await open("en");
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    }),
  );
  await page.reload();
  await open("en");
  await button("Русский").click();
  assert.equal(await guide.getAttribute("lang"), "ru");
  assert.deepEqual(errors, []);
  console.log(
    `PASS ${english.length} chapters, ${translations.size} translations, toggle, search, section, events, images, persistence, blocked storage, F1, Escape, dirty undo, overflow`,
  );
} finally {
  await browser?.close();
  await server.close();
}
