# animator_screenshot (connected editor only)

Call with `{}` ([input schema](screenshot.schema.json)). Each valid request requires a fresh browser confirmation before rendering or reading pixels. The client receives a JSON text block `{ok:true,revision,mode:"stage",width,height}` followed by one base64 `image/png` block. Cancellation, unavailable stage, invalid arguments and encoding errors return text only with `isError: true`.

This is the current **Pixi stage**, not a full editor or desktop screenshot. It includes visible project textures, the camera transform, bones and any motion overlays rendered into that canvas. The background is transparent. The reference backdrop, CSS grid, DOM gizmos, connection form, panels and dialogs are not canvas content and are never copied. There are no external requests, desktop permissions or window selectors. PNG dimensions preserve aspect ratio up to rounding, at most 1024 px per side without upscaling. Base64 is capped at 6 MiB below the 8 MiB bridge frame limit.

Only a single visible, registered stage can be shared. Detached canvases cannot be selected. Do not retry denied or timed-out requests automatically.

From `animator/editor`, run `node tests/screenshot-bridge.mjs` with Playwright available and `CHROMIUM_PATH` set if needed. The test uses production stage registration and exposes the helper and session only in a temporary Vite build. It checks canvas isolation, zoom and history. For the authenticated browser client, run `node tests/media-live.mjs`.
