// Checks for the nested static server used by `scripts/verify-web.mjs`.
//
//   node --test scripts/verify-web.test.mjs
//
// The Chromium pass itself needs Playwright; this suite covers the HTTP part so
// a regression in the nested mount is caught without a browser.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { clockTicks, createNestedServer } from "./verify-web.mjs";

const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const PREFIX = "/releases/v0.1.0";

async function fixture() {
  const root = await mkdtemp(path.join(TMP_ROOT, "verify-web-"));
  await mkdir(path.join(root, "assets"), { recursive: true });
  await writeFile(path.join(root, "index.html"), "<!doctype html><title>bundle</title>\n");
  await writeFile(path.join(root, "assets/index.js"), "console.log('bundle');\n");
  return root;
}

function get(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: pathname, method: "GET" }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode,
          location: response.headers.location,
          type: response.headers["content-type"],
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

test("serves one bundle below a nested prefix and nowhere else", async () => {
  const root = await fixture();
  const server = createNestedServer(root, PREFIX);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const mount = `${PREFIX}/`;
    const index = await get(port, mount);
    assert.equal(index.status, 200);
    assert.match(index.type, /text\/html/);
    assert.match(index.body, /bundle/);

    const script = await get(port, `${mount}assets/index.js`);
    assert.equal(script.status, 200);
    assert.match(script.type, /javascript/);

    const redirect = await get(port, PREFIX);
    assert.equal(redirect.status, 301);
    assert.equal(redirect.location, mount);

    for (const pathname of ["/", "/index.html", `${PREFIX}/../secret`, `${mount}missing.js`]) {
      const response = await get(port, pathname);
      assert.ok([403, 404].includes(response.status), `${pathname} returned ${response.status}`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test("transport clock ticks advance only on a later frame", () => {
  assert.equal(clockTicks("00:00"), 0);
  assert.equal(clockTicks("00:01"), 1);
  assert.equal(clockTicks("01:00"), 10000);
  assert.ok(clockTicks("01:01") > clockTicks("00:59"));
  assert.throws(() => clockTicks("--"), /unexpected transport clock/);
});
