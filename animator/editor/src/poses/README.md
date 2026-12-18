# Pose library document operations

Pure typed operations over the schema v1 `AnimDocument.poses` array and the
clip-local transform keys that realise a pose. There is no UI, session, bridge,
storage or solver state here. Each successful operation returns a **new
document**; the caller applies it as exactly one revisioned edit:

```ts
import { poseDocumentCommand, stampPose } from "./poses";

const snapshot = session.snapshot(); // { revision, document }
const next = stampPose(snapshot.document, {
  pose: "aim",
  clip: "idle",
  time_s: 18 / 24,
});
session.apply(snapshot.revision, poseDocumentCommand(next)); // one undo step
```

`session.revision` is also a read-only accessor, but the apply must use the
revision paired with the snapshot document the operation was derived from.

A failed operation throws `PoseOpsError` before returning anything. The original
document and session are untouched, so the UI can report the error without
rollback. `error.code` is one of `PoseOpsErrorCode`; `error.details` carries
`pose`, `clip`, `node`, `nodes`, `channel`, `time_s`, `name` and/or
`constraints` for a useful field message.

## Capture

```ts
capturePose(document, {
  name: "Wave · frame 18",
  id: "wave_18",            // optional; derived from the name when omitted
  nodes: ["forearm.R"],      // omit or null for the whole rig
  sample,                    // session.sample({ clip, pose, skin, time_s })
});
```

The pose keeps explicit local transforms for the selected nodes. Whole-rig
capture follows skeleton order; explicit capture follows the caller's order.
Node ids must exist in the rig and appear once. The name is trimmed and must be
non-empty; a derived id is slugified and made unique. An explicit id must be
unused and match the v1 id grammar.

A sampled `node.local` may already include solved constraints, so stamping it
back would solve them again. Capture therefore **rejects enabled constraints**
(`active_constraints`) unless `preSolveLocals` supplies every captured node.
That argument is for authored, pre-solve locals only; do not pass a solved
sample. With no enabled constraints, `sample` is required.

## Rename and delete

```ts
renamePose(document, { pose: "wave_18", name: "Wave 18" });
deletePose(document, { pose: "wave_18" });
```

Rename keeps the id and entries, rejects unknown poses and blank names, and
rejects a name already used by another pose. Renaming a pose to its current name
is a no-op returning the same document. Delete preserves the order of the
remaining poses and rejects unknown ids; the caller is responsible for any
editor selection/history consequence.

## Stamp

```ts
stampPose(document, {
  pose: "aim",
  clip: "idle",
  time_s: 0.4,                 // exact playhead, 0 <= time_s <= duration_s
  nodes: ["arm"],              // optional subset of pose entries
  interpolation: { mode: "linear" }, // inserted keys; defaults to stepped
  collision: "reject",         // or "replace"
  maskedNodes: "reject",       // or "skip"
});
```

The operation writes translation, rotation, scale and shear keys for every
selected node at exactly `time_s`, using the pose's local values. Existing
tracks keep their position; a missing node track is appended. Existing keys at
other times and all interpolation objects are preserved. New keys are inserted
in strictly increasing time order. Identity shear stays `{0, 0}` when the pose
omits it.

A per-key or per-track authoring lock is still enforced when the stamped
document is applied: a stamp that would change a locked shear key or track is
refused as one revision, so the saved document and its lock lists stay intact.

An existing key at exactly `time_s` is a **collision**. The default
`collision: "reject"` leaves the document untouched and reports the node,
channel and time; `"replace"` updates only that key's value and keeps its
interpolation. This makes repeated stamping explicit rather than silently
overwriting authored curves.

The clip mask is honoured. Nodes excluded by `clip.mask` are reported as
`masked_node` by default; `maskedNodes: "skip"` stamps only the unmasked nodes.
Layer masks affect slot visibility, not transform tracks, so they do not filter
node keys. Time and interpolation are checked before any track is touched, so a
bad stamp cannot leave a partially updated clip.

## Transaction shape

All operations return `AnimDocument`. `poseDocumentCommand(next)` builds the
canonical `{ type: "replace_document", document: next }` command for the current
`base_revision`; no operation batches several commands or performs its own undo.
Pose ids are stable across rename; deleting a pose never rewrites clip keys.

## Checks

`node tests/poseops.mjs` uses the real generated WASM session and
the committed `animator/crates/wasm/pkg` build. It covers whole-rig and subset
capture, active-constraint guards with and without pre-solve locals, id/name
collisions, rename/delete guards, mask handling, exact fractional-time stamping,
collision reject/replace, interpolation preservation, atomic failures,
undo/redo and RON reopen. It needs the same external Playwright/Chromium setup
as `tests/session.mjs`.
