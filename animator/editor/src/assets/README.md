# Setup image bindings

Render inside the editor inspector with the shell stylesheet loaded:

```tsx
import { ImageBindings, requiredImageIds } from "./assets/ImageBindings";

<ImageBindings images={images} requiredIds={requiredImageIds(document)} />
```

- `images: ImageAssets` is the caller-owned registry shared with the sampled Stage. Keep it stable for the document lifetime and dispose it on teardown, not on a mode switch. The panel subscribes while mounted. It never writes to the document or persists files.
- `requiredIds: readonly AssetId[]` supplies the selectable keys in display order. `requiredImageIds` walks a validated document’s `skins[].slots[].attachments[]` across all skins, taking `attachment.kind.asset` for both `image` and `mesh` attachments. These are asset IDs, **not** attachment IDs or filenames. Multiple regions of the same image share one binding; duplicates collapse in first-use order.

Click the button or drop local PNG/WebP files. One file replaces the selected binding; several bind the selected asset and the following asset IDs in selection order, and extra files are reported instead of shifting the rest. The registry checks bytes and decodes before replacing each current texture. A failed entry leaves that binding as it was and keeps the other results. A bound file does not guarantee every attachment region fits; Stage diagnoses regions separately.

From `animator/editor`, run `node tests/assets.mjs <capture-dir>` with Playwright available (`NODE_PATH` and `CHROMIUM_PATH` as in the [editor checks](../../README.md)). The harness generates its own files and captures the isolated inspector at 264 CSS pixels. `node tests/import-png-batches.mjs` covers ordered batch binding, alpha, invalid entries and a save/reopen round trip in loopback Chromium.
