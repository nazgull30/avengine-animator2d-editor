// The retarget import in the bridge library accepts every schema version the
// editor can hold, including v5 clip time maps, and refuses any other version
// before a revision is written.
import { strict as assert } from "node:assert";
import test from "node:test";

import { supportedSchemaVersion } from "../src/bridge/schemaVersions.ts";

test("bridge retarget accepts schema v5 and refuses unknown versions", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6].map(version => supportedSchemaVersion(version)),
    [false, true, true, true, true, true, false],
  );
});
