import { fileURLToPath } from "node:url";
import { searchForWorkspaceRoot } from "vite";

// The studio reads exactly one thing from outside its own package root: the
// bundled example projects under `examples/`. Vite expands those imports in dev
// to `/@fs/` module URLs, and its dev server denies `/@fs/` reads outside the
// workspace root. This package has its own lockfile, so that root is the editor
// directory itself and every example document and part would be denied
// (`403 Restricted`): the examples would report "not available in this build" in
// dev while the production build was fine. Allow precisely that one directory,
// plus the normal workspace roots, and nothing else — no broad or global
// file-system permission.
const examples = fileURLToPath(new URL("../../examples", import.meta.url));

export default {
  server: {
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), examples],
    },
  },
};
