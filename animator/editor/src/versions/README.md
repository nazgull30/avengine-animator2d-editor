# Version comparison

One preview-only dialog that answers "how does the animation I just edited
compare with the document I opened?".

The workspace owns a single session-local baseline for it. `captureVersion`
copies a document and its revision into plain JSON text, so a baseline is a
detached snapshot that can never alias the live store. The baseline is captured
once when the editor mounts — one project open — and is kept across edits. Only
**Replace baseline** captures a new one, and only a project switch (which
remounts the editor) discards it. There is no persisted snapshot store.

The dialog loads the live document and the baseline into two throwaway
`AnimatorSession`s and renders them with
[`renderComparisonPreview`](../preview/index.ts): one sheet, one shared scrub
time, and one common scale fitted from the union of both versions' bounds. That
union fit is why two rows with different bounds still share a scale, and it is
what **Swap A/B** must preserve. The live session is never sampled, applied to
or disposed here, so the document, revision, undo and redo stacks are untouched
and closing returns to the editor at the same view and playhead.

The launch button sits beside the Clip mixer's Transitions and Compare. It is
independent of the procedural generator controls, the mixer layer stack and the
motion library: it only reads two document texts.

`node tests/versions.mjs <capture-dir>` drives the built editor and measures the
sheet in the page through text metrics.
