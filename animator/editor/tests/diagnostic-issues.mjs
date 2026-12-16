import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = process.argv[2];
assert(dir, "Usage: node tests/diagnostic-issues.mjs <capture-dir>");
await mkdir(dir, { recursive: true });
const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
    loader: "tsx",
    contents: `
      import "./style.css";
      import { createRoot } from "react-dom/client";
      import { Issues } from "./diagnostics/Issues";
      const root = createRoot(document.querySelector(".motionResults"));
      window.seeks = [];
      window.show = props => root.render(<Issues fps={24} {...props}
        onSeek={(...args) => window.seeks.push(args)} />);
    `,
  },
  jsx: "automatic", bundle: true, write: false, outdir: dir,
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 680, height: 340 } });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent(`<body style="margin:0;background:#22252d"><div class="motionBody"
    style="display:block;height:auto"><div class="motionResults"></div></div></body>`);
  const content = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text;
  await page.addStyleTag({ content: content(".css") });
  await page.addScriptTag({ content: content(".js") });
  const show = (props) => page.evaluate((p) => window.show(p), props);
  await show({});
  await page.getByText("Run analysis to check for issues.").waitFor();
  await show({ issues: [] });
  await page.getByText("No issues found.").waitFor();
  await show({ issues: [], truncated: true });
  await page.getByText("Partial results").waitFor();
  assert.equal(await page.getByText("No issues found.").count(), 0);

  const kinds = ["foot_slide", "rotation_spike", "loop_velocity", "ground_penetration",
    "speed_spike", "joint_break", "loop_gap"];
  const nodes = ["foot.L", "forearm.R", "hips", "toe.R", "root", "arm.L", "spine"];
  const issues = kinds.map((kind, i) => ({
    kind, node: nodes[i], time_s: 0.123456 + i / 10, severity: i === 1 ? "error" : "warning",
    value: i === 1 ? Math.PI : 2.75, threshold: i === 1 ? Math.PI / 2 : 1.5,
  }));
  await show({ issues: [...issues, ...Array(10000).fill({ ...issues[0], node: "long_".repeat(60) })], truncated: true });
  const rows = page.locator(".issueJump");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 4);
  const capture = async (name) => {
    assert(await page.locator(".motionResults").evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.locator(".motionResults").screenshot({ path: `${dir}/${name}.png` });
  };
  await capture("issues");
  await page.getByRole("button", { name: /warning Foot slide foot.L F3 0.123 s/ }).click();
  await page.getByRole("button", { name: "Next issues" }).click();
  assert.match(await rows.first().innerText(), /Speed spike/);
  await page.setViewportSize({ width: 380, height: 400 });
  await capture("compact");
  await page.getByRole("button", { name: "Previous issues" }).click();
  const filter = page.getByRole("combobox", { name: "Filter by issue type" });
  for (const kind of kinds.slice(1)) {
    await filter.selectOption(kind);
    assert.equal(await rows.count(), 1);
    const expected = kind === "rotation_spike" ? "180 / 90 °/s" :
      ["speed_spike", "loop_velocity"].includes(kind) ? "2.75 / 1.5 u/s" : "2.75 / 1.5 u";
    assert((await rows.innerText()).includes(expected));
    if (kind === "rotation_spike") {
      await page.getByRole("button", { name: /error Rotation spike/ }).press("Enter");
      await capture("filtered");
    }
  }
  assert.deepEqual(await page.evaluate(() => window.seeks), issues.slice(0, 2).map(i => [i.time_s, i.node]));
  assert.deepEqual(errors, []);
  console.log("PASS: isolated Issues states, pagination, all seven kinds, units, click and Enter seeks");
} finally {
  await browser.close();
}
