import { fileURLToPath } from "node:url";
import { searchForWorkspaceRoot } from "vite";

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

export default {
  server: {
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), examples, mcp],
    },
  },
};
