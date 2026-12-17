// The retarget import in the bridge library accepts every schema version the
// editor can hold, including v4 slot range masks, and refuses any other version
// before a revision is written.
import { strict as assert } from "node:assert";
import test from "node:test";

import { supportedSchemaVersion } from "../src/bridge/schemaVersions.ts";

test("bridge retarget accepts schema v4 and refuses unknown versions", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6].map(version => supportedSchemaVersion(version)),
    [false, true, true, true, true, false, false],
  );
});
