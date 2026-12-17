# Persisted animation layer stack

Editor-owned state for the **Preview** clip mixer's ordered layer stack: which
clips are blended over the primary timeline, in which order, at what weight and
offset, with which mask, and whether each layer is visible.

```ts
import { browserMixStorage, loadMix, pruneMix, saveMix } from "./mixer/store";

const storage = browserMixStorage();          // localStorage, or null
const mix = loadMix(storage, project.filename, doc);   // validated, pruned
saveMix(storage, project.filename, mix);      // best effort, never throws
```

Nothing here is document data. The mixer is a preview instrument, so persisted
state lives in the editor's own `localStorage` under
`avengine.animator.mix.<project file name>` and never enters the document,
history, export or the project file. The editor saves on every change and loads
once per opened project.

## Shape

```ts
type MixLayerState = {
  clip: string;                                  // existing clip id
  mode: "crossfade" | "override" | "additive";   // crossfade needs one layer
  weight: number;                                // 0..=1
  offset: number;                                // seconds added to the primary
  mask: string;                                  // existing mask id or ""
  enabled: boolean;                              // eye toggle (visibility)
};
type MixState = { layers: MixLayerState[] };     // order is the stack order
```

The layer list order is the mixing order, matching the runtime's ordered
`MixLayer` list. `enabled` is editor visibility: a hidden layer stays in the
stack with its authored weight and is left out of the request, which samples
exactly like the runtime's `enabled: false` — the pose underneath returns and
showing it again restores the same composite.

## Compatibility and failure behavior

- A payload written by the earlier single-second-clip mixer
  (`{ second, mode, weight, offset, mask }`) opens as one layer.
- An unreadable, non-object or entirely invalid entry falls back to the empty
  stack instead of throwing; invalid per-layer fields are clamped or replaced
  (`weight` into `0..=1`, non-finite `offset` to `0`, unknown `mode` to
  `override`, missing `enabled` to `true`).
- A layer whose clip no longer exists is dropped, and a mask that no longer
  exists is cleared, so the runtime is never asked for an unknown id. Pruning
  returns the same object when nothing changes, which keeps React state stable.
- No storage (private mode, a blocked policy) and a full quota both degrade to
  in-memory mixing for the session; persistence is never a hard requirement.

## Checks

`node --test tests/mix-store.mjs` covers migration, field clamping, order,
pruning, key derivation, round trip and storage failures as data, with no
browser. After building, `node tests/mixer-layers.mjs <capture-dir>` drives the
production editor: layer order, unit weights, per-layer masks, visibility
restore, document undo, save and reopen, legacy migration and pruning.
