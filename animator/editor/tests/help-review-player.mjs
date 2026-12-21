import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const allowedImages = /^[\w.-]+\.(png|webp|jpe?g)$/i;

async function loadChapters(folder) {
  const path = resolve(root, "src/help", folder);
  const files = (await readdir(path)).filter((file) => file.endsWith(".json")).sort();
  return (
    await Promise.all(
      files.map(async (file) => JSON.parse(await readFile(resolve(path, file), "utf8"))),
    )
  ).flat();
}

function collectText(section) {
  return [
    section.title,
    ...(section.paragraphs ?? []),
    ...(section.steps ?? []),
    ...(section.tips ?? []),
    section.caption ?? "",
  ].join("\n");
}

const english = await loadChapters("topics");
const russian = await loadChapters("ru");

for (const [label, chapters] of [
  ["English", english],
  ["Russian", russian],
]) {
  const ids = new Set();
  for (const chapter of chapters) {
    assert.match(chapter.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${label} chapter id`);
    assert(!ids.has(chapter.id), `Duplicate ${label} chapter id: ${chapter.id}`);
    ids.add(chapter.id);
    assert.ok(chapter.title && chapter.summary, `${label} chapter metadata: ${chapter.id}`);
    for (const section of chapter.sections) {
      assert.ok(section.title, `${label} section title: ${chapter.id}`);
    }
  }
}

const russianById = new Map(russian.map((chapter) => [chapter.id, chapter]));
assert.equal(russian.length, english.length, "English and Russian chapter counts");
assert.deepEqual(
  [...russianById.keys()].sort(),
  english.map((chapter) => chapter.id).sort(),
  "English and Russian chapter ids",
);

for (const chapter of english) {
  const translated = russianById.get(chapter.id);
  assert.ok(translated, `Missing Russian chapter: ${chapter.id}`);
  assert.equal(
    translated.sections.length,
    chapter.sections.length,
    `Section count mismatch: ${chapter.id}`,
  );
}

const images = new Set();
for (const chapter of [...english, ...russian]) {
  for (const section of chapter.sections) {
    if (!section.image) continue;
    assert.match(section.image, allowedImages, `Invalid Help image: ${section.image}`);
    images.add(section.image);
  }
}
for (const image of images) {
  await access(resolve(root, "public/help", image));
}

const projectChapter = english.find((chapter) => chapter.id === "project-files");
const projectRussian = russianById.get("project-files");
assert.ok(projectChapter && projectRussian, "project-files chapter exists in both languages");

const sectionIndex = projectChapter.sections.findIndex(
  (section) => section.title === "Export a Review Player",
);
assert.ok(sectionIndex >= 0, "English Review Player section exists");
const englishSection = projectChapter.sections[sectionIndex];
const russianSection = projectRussian.sections[sectionIndex];
assert.equal(russianSection.title, "Экспорт плеера обзора");
assert.match(projectChapter.summary, /review player/i);
assert.match(projectRussian.summary, /плеер[а-я]* обзора/i);

const sharedTerms = [
  "Review Player (.html)",
  "Title",
  "Player language",
  "Background",
  "Stepping FPS",
  "Margin (px)",
  "Fixed camera scope",
  "Each clip",
  "Whole character",
  "Fixed camera fit",
  "Artwork",
  "Document",
  "Clips",
  "Clear",
  "Hold (ms)",
  "Export Review Player",
  "Download HTML",
  "Cancel export",
  "animator_export_html",
  "standalone MCP",
  "WebGL2",
  "Rust WASM",
  "Zoom in",
  "Zoom out",
  "Reset view",
  "Overlays",
  "Bones",
  "Meshes",
  "IK targets",
  "Reset IK",
  "Export Video",
];
const englishText = collectText(englishSection);
const russianText = collectText(russianSection);

for (const term of sharedTerms) {
  assert.ok(englishText.includes(term), `English Review Player Help missing: ${term}`);
  assert.ok(russianText.includes(term), `Russian Review Player Help missing: ${term}`);
}

for (const phrase of [
  "only the current character",
  "one, many or all",
  "offline",
  "network requests",
  "no GIF mode",
  "extract the character",
  "temporary pose",
  "not saved into the file",
]) {
  assert.ok(englishText.includes(phrase), `English Review Player Help missing: ${phrase}`);
}

for (const phrase of [
  "только текущего персонажа",
  "одним, несколькими или всеми",
  "офлайн",
  "сетевых запросов",
  "нет режима GIF",
  "извлечь персонажа",
  "временную позу",
  "не сохраняются в файл",
]) {
  assert.ok(russianText.includes(phrase), `Russian Review Player Help missing: ${phrase}`);
}

assert.match(russianText, /[а-я]/i);
assert.ok(!/TODO|FIXME/i.test(englishText), "English Review Player Help has no placeholders");
assert.ok(!/TODO|FIXME/i.test(russianText), "Russian Review Player Help has no placeholders");

console.log(
  `PASS help topics: ${english.length} English and ${russian.length} Russian chapters, Review Player section, shared labels, ${images.size} image assets`,
);
