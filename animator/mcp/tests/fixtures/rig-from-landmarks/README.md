# Landmark rig fixtures

Deterministic, hand-written acceptance data for turning landmark anchors into an
editable skeleton. The input side is the protocol that already ships: one
`build_skeleton` patch operation carrying `{ id, x, y }` anchors and
`{ parent, child }` links in rest space (see
[`../../README.md#skeleton-construction-from-anchors-and-links`](../../README.md#skeleton-construction-from-anchors-and-links)).
The expected side is plain data that names the editable result a caller needs —
hierarchy, pivots, lengths, slot bindings, optional inverse kinematics, partial
chains, and the state a locked manual correction must keep on a rerun. Nothing
here adds a tool, an option or a document field.

The fixtures are consumed by
[`../rig-landmarks.test.mjs`](../rig-landmarks.test.mjs), which checks the
geometry independently of the rig code and then replays the input through
`patchTargets`. Every landmark coordinate is an integer and every link is a
Pythagorean step, so lengths are exact integers, pivots are exact coordinates
and the fixtures read the same on every machine.

## Base document

All three fixtures reuse
[`rig_v2.json`](../../../crates/schema/tests/fixtures/rig_v2.json) as the base
document: it supplies the existing `root` node, the `base` layer and the
`body_slot`/`arm_slot` slots whose bindings the fixtures rebind. New anchors link
into its `root`, so the result still has exactly one root and stays a valid
schema v2 document. Anchor ids never collide with the base node ids (`root`,
`body`, `arm`, `forearm`, `ik_target`).

## Files

| File | What it pins |
| --- | --- |
| [`symmetric-humanoid.json`](symmetric-humanoid.json) | 15 anchors over a symmetric humanoid: parent-first hierarchy, pivots on the landmarks, exact link lengths, two slot bindings and one optional two-bone IK chain over a generated arm. |
| [`asymmetric-missing-limb.json`](asymmetric-missing-limb.json) | The same character with the right arm landmarks missing. The run must accept the partial chain, emit the left arm and both legs unchanged, bind the left arm slot and drop the right-arm IK request instead of failing. |
| [`locked-rerun.json`](locked-rerun.json) | A rerun of the symmetric annotation after an author nudged the `forearm_l` pivot and locked it. The locked node keeps its corrected transform and length, and the child is recomputed against the locked parent. |

`asymmetric-missing-limb.json` repeats the surviving expectations literally
instead of pointing at the symmetric fixture, so each file can be read and
edited on its own. `locked-rerun.json` does reference
`symmetric-humanoid.json` through `based_on`, because the rerun state is the
symmetric result plus one correction.

## Fixture format (`landmark-rig-fixture/1`)

```jsonc
{
  "schema": "landmark-rig-fixture/1",
  "name": "...",
  "notes": ["..."],                      // provenance and intent, no assertions
  "base": "animator/crates/schema/tests/fixtures/rig_v2.json",
  "anchors": [{ "id": "torso", "x": 0, "y": 40 }],
  "links": [{ "parent": "root", "child": "torso" }],
  "expected": {
    "create_order": ["torso"],           // parent before child, stable sibling order
    "parents": { "torso": "root" },
    "pivots": { "torso": { "x": 0, "y": 40 } },        // document space
    "lengths": { "torso": 40 },          // positive Euclidean link distance
    "slots": [{ "slot": "body_slot", "bone": "torso" }],
    "constraints": [                     // optional, schema-shaped
      {
        "id": "arm_l_ik",
        "enabled": true,
        "blend": 1.0,
        "kind": {
          "kind": "two_bone_ik",
          "root": "arm_l",
          "mid": "forearm_l",
          "tip": "hand_l",
          "target": "ik_target",
          "pole": null
        }
      }
    ],
    "absent": [],                        // landmark ids this run must not create
    "dropped_constraints": []            // IK requests a partial run must skip
  }
}
```

`lengths` is never `null` here: `build_skeleton` reports `null` only for roots and
for zero-distance links, and these fixtures contain neither. `pivots` names the
document-space origin each generated node must land on; the local rest
translation is the anchor minus its parent's pivot, which is what the test
compares against the compiled operations.

`locked-rerun.json` replaces `expected` with `corrections`, `rerun_anchor_edits`
and `expected` for the rerun state:

```jsonc
{
  "based_on": "symmetric-humanoid.json",
  "corrections": [{ "id": "forearm_l", "pivot": { "x": 42, "y": 32 },
                    "rest": { "translation": { "x": 26, "y": 0 },
                              "rotation_rad": 0.0, "scale": { "x": 1, "y": 1 } },
                    "length": 24, "locked": true }],
  "rerun_anchor_edits": { "hand_l": { "x": 56, "y": 32 } },
  "expected": {
    "unchanged": ["forearm_l"],
    "recomputed": { "hand_l": { "translation": { "x": 14, "y": 0 },
                                "rotation_rad": 0.0, "scale": { "x": 1, "y": 1 },
                                "length": 14 } }
  }
}
```

## Contracts needed

The fixtures pin outcomes, not API. The integration work these files were
prepared for still has to settle:

1. **Rerun identity.** There is no skeleton-node lock in the document: locks
   exist for mesh weights and for clip tracks. A rerun must therefore either read
   an agreed marker (a node annotation role such as `locked`, a tag, or a
   generation record) or be told which ids are locked. `locked-rerun.json` states
   the required outcome — locked `forearm_l` keeps its `(26, 0)` correction and
   `24` length while `hand_l` recomputes to `(14, 0)` and `14` — and leaves the
   marker to the integration. Until it exists, `build_skeleton` refuses a rerun
   with `duplicate_id`, which is why the fixture is expectation-only at that
   point.
2. **Rerun op shape.** Whether the second run writes `update` operations for
   recomputed nodes, skips them, or replaces the whole subtree is undecided. The
   fixture asserts only the resulting document state, so either shape passes.
3. **Bone orientation.** `build_skeleton` compiles every generated node with
   local rotation `0` and scale `1` and takes its length from the link distance.
   That means the bone stays on the parent's local +x axis while the child offset
   carries the direction. If pivots are later solved toward the child landmark,
   `expected.pivots` and `expected.lengths` stay valid but a new
   `expected.rotations` map is needed; nothing in these fixtures assumes the
   current `0` beyond what the shipped operation already does.
4. **Slot bindings.** Rebinding `body_slot` to `torso` and `arm_slot` to `arm_l`
   is data here because no rig-generation path sets `slot.bone` yet. If bindings
   are to be automated, the integration needs a decision on how artwork slots are
   matched to bones — an explicit list, slot annotations, or a name convention —
   and on whether the change rides in the same revision as the skeleton build.
5. **Optional and partial IK.** The fixtures accept an optional `two_bone_ik`
   over a fully generated chain, and require that a request naming an absent limb
   is dropped, not refused. Reporting a drop needs a shape: a warning entry in
   the patch result, a note, or silence. `dropped_constraints` names the requests
   the run must skip, not how they are reported.
6. **Landmark roles.** `build_skeleton` anchors are ids and coordinates without a
   role, so an asymmetric run is expressed by leaving landmarks out. If a
   generator should infer chains from roles (`hand_l`, `forearm_l`, ...), the role
   vocabulary belongs in the project, not the schema.
