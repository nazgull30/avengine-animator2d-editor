import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { searchForWorkspaceRoot } from "vite";
import { webgpuPackage } from "./vite.webgpu";
import { webgl2Package } from "./vite.webgl2";

// The studio reads from outside its own package root only the bundled example
// projects under `examples/` and the shared walk-cycle feedback rule under
// `mcp/`, which the bridge client applies so browser and standalone replies
// agree. Vite expands those imports in dev to `/@fs/` module URLs, and its dev
// server denies `/@fs/` reads outside the workspace root. This package has its
// own lockfile, so that root is the editor directory itself and every example
// document, part and shared module would be denied (`403 Restricted`): the
// examples would report "not available in this build" in dev while the
// production build was fine. Allow precisely those two directories, plus the
// normal workspace roots, and nothing else — no broad or global file-system
// permission.
const examples = fileURLToPath(new URL("../../examples", import.meta.url));
const mcp = fileURLToPath(new URL("../mcp", import.meta.url));
// The Review Player export imports the shared review builder/player sources and
// the committed JSON adapter package with Vite `?raw`/`?url` imports.
const review = fileURLToPath(new URL("../review", import.meta.url));
const wasmPackage = fileURLToPath(new URL("../crates/wasm/pkg", import.meta.url));

// The release version lives in the root package.json; the editor manifest
// carries the same number. Read it once at config time so the running studio
// never repeats the literal or asks the network for it.
const releaseVersion = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version as string;

export default {
  // The Rust GPU packages are emitted beside the bundle and served in dev from
  // the same directories: `webgpu/` for the WebGPU host and `webgl2/` for the
  // fallback built from the same crate. Without a prebuilt package nothing is
  // added for it and the studio reports the localized package sentence, so a
  // plain checkout ships no GPU code and the release packer refuses its bundle.
  plugins: [webgpuPackage(), webgl2Package()],
  define: { __APP_VERSION__: JSON.stringify(releaseVersion) },
  server: {
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        examples,
        mcp,
        review,
        wasmPackage,
      ],
    },
  },
};
