// The retarget import in the bridge library accepts every schema version the
// editor can hold, including v5 clip time maps, v7 tint tracks, v8 path keys
// and v9 animated slot masks, and refuses any other version before a revision
// is written.
import { strict as assert } from "node:assert";
import test from "node:test";

import { supportedSchemaVersion } from "../src/bridge/schemaVersions.ts";

test("bridge retarget accepts every supported schema version and refuses unknown ones", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(version => supportedSchemaVersion(version)),
    [false, true, true, true, true, true, true, true, true, true, false],
  );
});
