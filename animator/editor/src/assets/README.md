# Setup image bindings

Render inside the editor inspector with the shell stylesheet loaded:

```tsx
import { ImageBindings, requiredImageIds } from "./assets/ImageBindings";

<ImageBindings images={images} requiredIds={requiredImageIds(document)} />
```

- `images: ImageAssets` is the caller-owned registry shared with the sampled Stage. Keep it stable for the document lifetime and dispose it on teardown, not on a mode switch. The panel subscribes while mounted. It never writes to the document or persists files.
- `requiredIds: readonly AssetId[]` supplies the selectable keys in display order. `requiredImageIds` walks a validated document’s `skins[].slots[].attachments[]` across all skins, taking `attachment.kind.asset` for both `image` and `mesh` attachments. These are asset IDs, **not** attachment IDs or filenames. Multiple regions of the same image share one binding; duplicates collapse in first-use order.

Click the button or drop one local PNG/WebP, or an SVG, on it. The registry checks bytes and decodes before replacing the current texture. A failed replacement leaves the prior filename and texture bound. A bound file does not guarantee every attachment region fits; Stage diagnoses regions separately.

An SVG is imported by [`svgImport.ts`](../svgImport.ts), which rasterizes it once and hands the registry PNG bytes named after the source (`mark.svg` becomes `mark.png`). The viewport is the declared `width`/`height` in absolute pixels; a missing length follows the viewBox ratio, and with neither the viewBox is the viewport. The viewBox maps onto exactly those bounds and unpainted pixels stay transparent, so imports align with attachment regions. The source is untrusted markup: it is parsed in an inert document, kept to SVG drawing elements (no scripts, foreign content, animation, event handlers, or any reference outside a same-document `#fragment`), and rendered as an isolated image that cannot issue a request. SVG text is capped at 1 MiB, and the rasterized PNG obeys the same dimension and pixel limits as any other texture. Projects therefore keep storing PNG or WebP, and a save writes the rasterized bytes on a generated `.png` path with no document or format change.

From `animator/editor`, run `node tests/assets.mjs <capture-dir>` with Playwright available (`NODE_PATH` and `CHROMIUM_PATH` as in the [editor checks](../../README.md)). The harness generates its own files and captures the isolated inspector at 264 CSS pixels.

Run `node tests/svg-import.mjs <capture-dir>` the same way to check the SVG path: viewBox and viewport bounds, transparency, sanitized markup, the saved PNG and its reopen, and that the synthetic fixture's remote references issue no request. `page.on("request")` must record only the loopback test origin.
