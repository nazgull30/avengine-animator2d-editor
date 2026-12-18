// NODE_PATH supplies Playwright and esbuild; CHROMIUM_PATH selects the granted
// executable. The panel is bundled in memory, so no editor build is needed.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });

const bundle = await build({
  stdin: {
    loader: "tsx",
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    contents: `
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {Stack} from './modifiers/Stack';
      const root = createRoot(document.querySelector('main'));
      window.intents = [];
      let props = {constraints: [], nodes: [], clips: [], activeClipId: null,
        playhead: 0.5, selectedNodeId: 'body', onIntent: intent => window.intents.push(intent)};
      window.show = patch => {
        props = {...props, ...patch};
        flushSync(() => root.render(<Stack {...props}/>));
      };
      window.show({});
    `,
  },
  jsx: "automatic",
  bundle: true,
  write: false,
  outdir: "out",
});

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 260, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent('<style>body{margin:0;background:#151c25}</style><main></main>');
  for (const file of bundle.outputFiles) {
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  }

  const show = (patch) => page.evaluate((p) => window.show(p), patch);
  const next = async () => {
    const intents = await page.evaluate(() => window.intents.splice(0));
    assert.equal(intents.length, 1, JSON.stringify(intents));
    return intents[0];
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });

  const clip = {
    id: "travel",
    name: "Travel",
    duration_s: 2,
    influence_tracks: [],
    path_tracks: [],
  };
  const path = {
    kind: "bone_path",
    chain: ["body", "arm", "forearm"],
    path: { start: { x: 0, y: 0 }, segments: [{ kind: "line", to: { x: 6, y: 0 } }], closed: false },
    spacing: 1,
    start: 0,
    mode: "tangent",
  };
  const entry = { id: "path_pin", name: "Path Pin", enabled: true, blend: 1, kind: path };

  // The path panel only appears for a path constraint in an active clip.
  await show({ clips: [clip], activeClipId: "travel", constraints: [entry] });
  await button("Path Pin").click();
  assert.ok(await page.getByText("Path keys · Travel", { exact: true }).isVisible());
  assert.ok(await page.getByText("No keys. Uses 0 u.", { exact: true }).isVisible());
  assert.ok(await page.getByText("No keys. Uses 1 u.", { exact: true }).isVisible());

  await field("Path position (u)").fill("2.5");
  await button("Add path position key · 0.5 s").press("Enter");
  assert.deepEqual(await next(), {
    type: "setPathKey",
    id: "path_pin",
    clipId: "travel",
    channel: "start",
    key: { time_s: 0.5, value: 2.5, interpolation: { mode: "linear" } },
  });

  await field("Path position (u)").fill("0");
  await button("Add path position key · 0.5 s").press("Enter");
  assert.equal((await next()).channel, "start");

  for (const mode of ["stepped", "cubic_bezier"]) {
    await field("Spacing (u)").fill("0.75");
    await page
      .locator("form")
      .filter({ hasText: "Spacing (u)" })
      .getByLabel("Interpolation")
      .selectOption(mode);
    await button("Add spacing key · 0.5 s").press("Enter");
    const intent = await next();
    assert.equal(intent.channel, "spacing");
    assert.deepEqual(
      intent.key.interpolation,
      mode === "cubic_bezier"
        ? { mode, control1: { x: 0.42, y: 0 }, control2: { x: 0.58, y: 1 } }
        : { mode: "stepped" },
    );
    assert.equal(intent.key.value, 0.75);
  }

  // A spacing key at or below zero is refused by the form's own lower bound, so
  // the browser blocks the submit and no intent reaches the document store.
  await field("Spacing (u)").fill("0");
  assert.equal(await field("Spacing (u)").evaluate((input) => input.validity.valid), false);
  await button("Add spacing key · 0.5 s").press("Enter");
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.intents.length), 0);

  // Existing keys list, seek and remove, and an unkeyed channel keeps its
  // authored constant.
  await show({
    clips: [
      {
        ...clip,
        path_tracks: [
          {
            constraint: "path_pin",
            start: [{ time_s: 0, value: 1, interpolation: { mode: "linear" } }],
            spacing: [],
          },
        ],
      },
    ],
  });
  assert.ok(await page.getByText("No keys. Uses 1 u.", { exact: true }).isVisible());
  await button("Path position key at 0 s · 1 u").press("Enter");
  assert.deepEqual(await next(), { type: "seek", clipId: "travel", time_s: 0 });
  await button("Remove Path position key at 0 s").press("Enter");
  assert.deepEqual(await next(), {
    type: "removePathKey",
    id: "path_pin",
    clipId: "travel",
    channel: "start",
    time_s: 0,
  });

  // At a keyed time the same form updates the existing key in place.
  await show({
    clips: [
      {
        ...clip,
        path_tracks: [
          {
            constraint: "path_pin",
            start: [],
            spacing: [{ time_s: 0.5, value: 2, interpolation: { mode: "stepped" } }],
          },
        ],
      },
    ],
  });
  assert.equal(await field("Spacing (u)").inputValue(), "2");
  await field("Spacing (u)").fill("3");
  await button("Update spacing key · 0.5 s").press("Enter");
  assert.deepEqual((await next()).key, {
    time_s: 0.5,
    value: 3,
    interpolation: { mode: "stepped" },
  });

  // A clip without the active selection hides the panel entirely.
  await show({ activeClipId: null });
  assert.equal(await page.getByText("Path keys · Travel", { exact: true }).count(), 0);

  // A non-path constraint never renders the path controls.
  await show({
    clips: [clip],
    activeClipId: "travel",
    constraints: [
      {
        id: "limit",
        name: "Limit",
        enabled: true,
        blend: 1,
        kind: { kind: "rotation_limit", node: "arm", min_rad: -1, max_rad: 1 },
      },
    ],
  });
  await button("Limit").click();
  assert.equal(await page.getByText("Path keys · Travel", { exact: true }).count(), 0);

  if (output) await page.screenshot({ path: `${output}/path-keys.png`, fullPage: true });
  assert.deepEqual(errors, []);
  console.log("PASS: path keys panel, both channels, seek, remove, interpolation, bounds");
} finally {
  await browser.close();
}
