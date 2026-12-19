# Editor button hints

`installTooltips` runs once at the editor root. Add English action labels and paired English/Russian explanations in `content.ts`. Match user-authored names by context before looking up fixed labels. A hint describes a button; it never replaces its accessible name or binds the shortcut it advertises. A button whose label is translated by its own panel, such as the Russian skeleton editing panel, carries `data-hint` with the fixed English label so the hint resolves from that key while the hint text still follows the hint language. Unmapped buttons keep their native behavior.

The initial language comes from `document.documentElement.dataset.helpLanguage`, then `avengine.animator.help.language` in local storage, then English. The `animator-help-language` window event updates an open hint too. Only Help writes the preference.

Hover or tab to a button. Escape dismisses a visible hint first, without closing its dialog. Hints use a manual popover inside the active dialog or document body; they never receive focus. Native titles are suppressed only during mouse hover.

A hover hint follows real pointer movement: only `pointermove` starts one. A browser also re-targets hover when the page changes under a still pointer — closing a modal dialog makes whatever it covered the hovered element and fires `pointerover` there — and a hint raised by that is noise for the person and paint over the stage frame a browser check captures. Tab focus still starts a hint directly, so keyboard use is unchanged.

From `animator/editor` with the packaged module and dependencies available, build with `npm run build`, then run `node tests/tooltips.mjs <capture-dir>`, `node tests/live.mjs <capture-dir>` and `node tests/help.mjs <capture-dir>` with `CHROMIUM_PATH` set if needed. The tooltip test switches English → Russian → English through the actual Help selector.
