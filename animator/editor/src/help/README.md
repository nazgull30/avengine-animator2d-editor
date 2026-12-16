# Animator Help

F1 opens Help. English is the default. Choose **Русский** for Russian explanations with English editor control names. Switching preserves the chapter and search; both editions are searched, and only matches in the displayed text are highlighted. Enter jumps to the first matching section of the current result.

`topics/*.json` defines chapter order and image filenames. Add translated chapter arrays to `ru/*.json` with matching IDs and section order. Missing chapters, sections and captions fall back to English.

The selector sets `document.documentElement.dataset.helpLanguage` (`en` or `ru`), persists `avengine.animator.help.language` when storage is available and emits `animator-help-language` on `window` with the language in `detail` on changes.

From `animator/editor`, with the web package and Playwright Chromium available, run `npm run build`, `node tests/help-language.mjs <capture-dir>` and `node tests/help.mjs <capture-dir>`.
