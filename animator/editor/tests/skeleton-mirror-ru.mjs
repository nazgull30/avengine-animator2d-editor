// Focused Chromium check for the Russian skeleton panel's mirror controls.
//
//   NODE_PATH=/tmp/pw166/node_modules node tests/skeleton-mirror-ru.mjs <capture-dir>
//
// The full skeleton acceptance reads back documents; this check reads back
// layout. It scrolls the inspector so the Mirror section sits centred in view,
// then measures the panel against itself:
//
//   1. every label, heading, hint and button draws its whole text inside its
//      own box, so nothing is cut by the narrow inspector column;
//   2. every select can show its widest option whole, padding and the native
//      arrow included, so a chosen value never ends in an ellipsis;
//   3. the Mirror heading, axis, scope, bind pose and the mirror button are all
//      inside the scrolled inspector, so a capture framed on them shows them.
//
// It serves the source through Vite, so the check never rebuilds `dist` and
// cannot disturb another browser run against the built package. One capture of
// the framed mirror controls stays in the capture directory.

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)("playwright");
const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.argv[2] ?? resolve(editor, "../../runs/skeleton-final");
await mkdir(dir, { recursive: true });

const server = await createServer({
  server: { host: "127.0.0.1", port: 0, open: false },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  // 1280x720 is the narrowest shipped stage size; an override exercises the
  // same measurements on a wider inspector.
  const width = Number(process.env.TEST_WIDTH ?? 1280);
  const height = Number(process.env.TEST_HEIGHT ?? 720);
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.locator(".skeletonEdit");
  const stage = page.locator(".stage canvas");
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

  const fixture = JSON.parse(await readFile(join(editor, "tests/fixtures/textured/rig.json"), "utf8"));
  await writeFile(join(dir, "rig.json"), JSON.stringify(fixture));

  await page.goto(server.resolvedUrls.local[0]);
  await stage.waitFor();
  const chooser = page.waitForEvent("filechooser");
  await button("Open").click();
  await (await chooser).setFiles(join(dir, "rig.json"));
  await stage.waitFor();
  await settle();
  await button("Setup").click();
  await page.locator(".tree button", { hasText: "Arm" }).first().click();
  await panel.waitFor();
  await panel.getByRole("group", { name: "Panel language" }).getByRole("button", { name: "RU" }).click();
  await panel.getByRole("heading", { name: "Зеркало", exact: true }).waitFor();
  await settle();

  // Frame the Mirror controls in the middle of the inspector, so the capture
  // shows the heading and its three selectors rather than the section edge.
  const centring = await panel.evaluate((root) => {
    const scroller = [...(function* walk(element) {
      for (let current = element; current; current = current.parentElement) yield current;
    })(root)].find((element) => {
      const overflow = getComputedStyle(element).overflowY;
      return overflow === "auto" || overflow === "scroll";
    });
    const section = [...root.querySelectorAll("section")].find(
      (entry) => entry.querySelector("h4")?.textContent === "Зеркало",
    );
    const box = section.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    scroller.scrollTop += box.top - view.top - (view.height - box.height) / 2;
    return { id: section.querySelector("h4").textContent };
  });
  assert.equal(centring.id, "Зеркало");
  await settle();

  /** Every drawn text and every selectable option fits its own control. */
  const clipped = () =>
    panel.evaluate((root) => {
      const edge = root.getBoundingClientRect();
      const canvas = document.createElement("canvas").getContext("2d");
      const textWidth = (text, style) => {
        canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        return canvas.measureText(text).width;
      };
      const out = [];
      for (const element of root.querySelectorAll("label, h4, small, button, select")) {
        const box = element.getBoundingClientRect();
        const name = element.getAttribute("name") ?? element.getAttribute("aria-label") ?? element.tagName;
        if (box.right > edge.right + 1 || box.left < edge.left - 1) {
          out.push(`${name}: leaves the panel`);
          continue;
        }
        if (element.tagName === "SELECT") {
          // A native select keeps a padding box and an arrow inside its width.
          const style = getComputedStyle(element);
          const chrome =
            Number.parseFloat(style.paddingLeft) +
            Number.parseFloat(style.paddingRight) +
            Number.parseFloat(style.borderLeftWidth) +
            Number.parseFloat(style.borderRightWidth) +
            16;
          for (const option of element.options) {
            const need = textWidth(option.textContent, style);
            if (need + chrome > element.clientWidth + 1) {
              out.push(`${name}: "${option.textContent}" needs ${need.toFixed(1)}+${chrome.toFixed(1)} in ${element.clientWidth}`);
            }
          }
          continue;
        }
        const own = [...element.childNodes].find(
          (node) => node.nodeType === 3 && node.textContent.trim(),
        );
        if (own) {
          const range = document.createRange();
          range.selectNodeContents(own);
          const drawn = range.getBoundingClientRect();
          if (drawn.width > box.width + 1 || drawn.right > edge.right + 1) {
            out.push(`${name}: "${own.textContent.trim()}" needs ${drawn.width.toFixed(1)} in ${box.width.toFixed(1)}`);
          }
        } else if (element.scrollWidth > element.clientWidth + 1) {
          out.push(`${name}: scrolls in ${element.clientWidth}`);
        }
      }
      return out;
    });

  assert.deepEqual(await clipped(), [], "no Russian skeleton control is clipped");

  // The three mirror selectors show their chosen value whole.
  const selected = await panel.evaluate((root) => {
    const section = [...root.querySelectorAll("section")].find(
      (entry) => entry.querySelector("h4")?.textContent === "Зеркало",
    );
    return [...section.querySelectorAll("select")].map((element) => ({
      label: element.getAttribute("aria-label"),
      value: element.options[element.selectedIndex].textContent,
      width: element.clientWidth,
    }));
  });
  assert.deepEqual(
    selected.map((entry) => entry.label),
    ["Ось", "Область", "Поза покоя"],
  );
  assert.deepEqual(
    selected.map((entry) => entry.value),
    ["X", "Выбранный сустав", "Сохранить позу покоя"],
  );
  assert.ok(selected.every((entry) => entry.width >= 180), JSON.stringify(selected));

  // The bind pose selector keeps both of its Russian choices readable, and the
  // longest one is the value a Russian operator picks second.
  await panel.getByRole("combobox", { name: "Поза покоя", exact: true }).selectOption("local");
  await settle();
  assert.equal(
    await panel.getByRole("combobox", { name: "Поза покоя", exact: true }).evaluate(
      (element) => element.options[element.selectedIndex].textContent,
    ),
    "Привязать зеркальную позу",
  );
  assert.deepEqual(await clipped(), [], "the longest Russian bind pose choice fits too");
  await panel.getByRole("combobox", { name: "Поза покоя", exact: true }).selectOption("keep");
  await settle();

  // The framed section sits inside the scrolled inspector, header included.
  const framed = await panel.evaluate((root) => {
    const scroller = [...(function* walk(element) {
      for (let current = element; current; current = current.parentElement) yield current;
    })(root)].find((element) => {
      const overflow = getComputedStyle(element).overflowY;
      return overflow === "auto" || overflow === "scroll";
    });
    const view = scroller.getBoundingClientRect();
    const section = [...root.querySelectorAll("section")].find(
      (entry) => entry.querySelector("h4")?.textContent === "Зеркало",
    );
    const inside = (element) => {
      const box = element.getBoundingClientRect();
      return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
    };
    return {
      heading: inside(section.querySelector("h4")),
      selects: [...section.querySelectorAll("select")].map(inside),
      mirror: inside([...section.querySelectorAll("button")].at(-1)),
    };
  });
  assert.deepEqual(framed, { heading: true, selects: [true, true, true], mirror: true });

  await page.screenshot({ path: join(dir, "mirror-ru.png") });
  assert.deepEqual(errors, []);
  console.log("skeleton mirror Russian layout passed", { capture: join(dir, "mirror-ru.png") });
} finally {
  await browser?.close();
  await server.close();
}
