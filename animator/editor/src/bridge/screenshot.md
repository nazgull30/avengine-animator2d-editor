# animator_screenshot (connected editor only)

Call with `{}`, `{bones:true}`, `{overlays:[...]}` or `{node}` ([input schema](screenshot.schema.json)). Each valid request requires a fresh browser confirmation before rendering or reading pixels. The client receives a JSON text block `{ok:true,revision,mode:"stage",width,height}` followed by one base64 `image/png` block. Cancellation, unavailable stage, invalid arguments, an unsupported overlay and encoding errors return text only with `isError: true`.

With the Rust renderer selected the image is the frame the request names: the shared offscreen pass samples the current document text (including unsaved edits) at the requested playhead and the current clip, skin and stage camera, so a seek or an edit reaches the very next call without waiting for a presented canvas. The background is the shared Rust clear colour keyed transparent.

## Requested overlays

An empty object is the clean capture: artwork, camera and no diagnostic overlay. `bones` draws the skeletal bones and joints, and `overlays` names one to four of `bones`, `motion_path`, `speed_path` and `speed`; each name is a separate layer and `bones` matches the boolean. `node` names the document node a motion path follows and defaults to the selected joint; a motion path needs a selected clip and a node the document has.

The overlays are the editor's renderer-independent Canvas2D descriptions, projected with a device-pixel camera derived from the capture target, and painted over the pixels the Rust pass read back. Nothing is read from the PixiJS canvas and the overlays are drawn after the capture's own seek, so the requested bones sit on the frame in the image rather than on the last presented stage. The balance and silhouette markers have no such description yet, so they are rejected (`parse_error` for an unknown name) instead of returning a different picture.

## Clean request

This is not a full editor or desktop screenshot. It includes visible project textures, the camera transform and only the requested overlays. The reference backdrop, CSS grid, DOM gizmos, panels and dialogs are not part of the captured artwork and are never copied. There are no external requests, desktop permissions or window selectors. PNG dimensions preserve the camera and device pixel ratio up to rounding, at most 1024 px per side without upscaling. Base64 is capped at 6 MiB below the 8 MiB bridge frame limit.

Only a single visible, registered stage can be shared. Detached canvases cannot be selected. Do not retry denied or timed-out requests automatically. With the PixiJS renderer selected the same tool copies that canvas, which already carries whatever overlays are turned on in the editor; a request that asks for specific overlays is refused there with `unsupported` because the canvas cannot be asked for a different layer set.

## Checks

From `animator/editor`, run `node tests/capture-bridge.mjs` with Playwright available. It drives the real MCP stdio server in bridge mode against Vite in dev and reads decoded PNG metrics: a clean capture, a bones capture, a motion-guide capture, an unsupported overlay refusal, and the unchanged canvas preview route. `AVENGINE_CAPTURE_BACKEND=webgl2` runs the same checks on the WebGL2 package and `AVENGINE_CAPTURE_DPR=2` runs them at device ratio 2, so a request cannot pass by dropping to the canvas route or to the CSS pixel grid. `node --experimental-strip-types --test tests/capture-overlay.mjs` checks the overlay camera against the capture target without a browser.
