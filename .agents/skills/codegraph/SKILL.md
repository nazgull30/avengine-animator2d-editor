---
name: codegraph
description: Navigate this repository's Rust, TypeScript and Node source with the optional CodeGraph CLI from the @colbymchenry/codegraph npm package. Use it for architecture, symbol ownership, call-chain and impact questions. Use ordinary reads for documentation, manifests, logs and data.
---

# CodeGraph in the Animator editor repository

CodeGraph is an optional, developer-only symbol index of tracked source, installed as
the npm package `@colbymchenry/codegraph` with the `codegraph` CLI
(https://github.com/colbymchenry/codegraph). It is not part of the editor, not required
to build, run or package the studio, and unrelated to the editor's own MCP tools. It
reads source text, never a running launcher or a user project.

Use it when the CLI is available and the question is about architecture, ownership or
impact. Read files directly for documentation, manifests, lockfiles, `*.md`, RON/JSON
data, `examples/` project data, test output and logs, which the index does not model.

## Check availability once per session

```sh
command -v codegraph && codegraph --version
```

Verified here with 1.6.7. Options change between versions, so re-check
`codegraph <command> --help` before relying on a flag.

If the CLI is missing, do not install it, wire MCP servers or fetch tooling as a side
effect of a question. Answer with normal file reads and say the index was unavailable.

## Lookup order that avoids duplicate work

1. A known symbol goes straight to `codegraph node <symbol>`. One call returns the
   path, signature, body and both trails (`Calls →`, `Called by ←`), so a preceding
   `query` and a follow-up `callers` repeat what it already printed.
2. `callers`, `callees` and `implementations` cover a relationship the printed trail
   left out. Use `impact` when the question is what a change would disturb, and
   `affected` only when test impact matters.
3. `status` is a freshness probe rather than a first step. Run it when a lookup returns
   nothing or the index may predate the checkout. `explore` and `context` are for a
   genuinely unknown area, never for a symbol you can already name.

A verified example from this repository:

```sh
codegraph node openProjectZip
```

resolves to the portable import reader in `animator/editor/src/portable/io.ts` with its
body, its callees (`readZipIndex`, `readZipEntry`, `resolveLimits`, …) and its callers
(`stageProject` in `animator/editor/src/bridge/assetsMedia.ts`, `readLibrary` in
`animator/editor/src/motionLibrary/projectLibrary.ts`, `ProjectFiles`). `codegraph
impact openProjectZip` then lists the affected symbols across the bridge, the motion
library and the project UI. The same shape answers a Rust question, with `-f` when a
name repeats across crates:

```sh
codegraph node sample -f animator/crates/runtime/src/lib.rs
```

That resolves to the runtime `sample` function.

## Gaps are normal

- **Fields and properties are not first-class nodes.** A field name may return nothing
  or a same-named method. Name the gap and read the owning file instead of retrying the
  field as a symbol.
- **Non-source files are not indexed.** Configs, docs, RON/JSON documents, `examples/`
  project data and fixtures written as data have to be read directly. Gitignored trees
  such as `node_modules/`, `runs/`, `target/` and `dist/` are never indexed.
- **The index can lag the checkout.** A missing, partial or stale result does not prove
  a symbol absent or a call set complete. Verify what you rely on against the working
  tree before reporting it.

Bounded fallback for either gap, without abandoning the index:

```sh
codegraph node -f animator/editor/src/portable/io.ts --symbols-only
codegraph node -f animator/editor/src/portable/io.ts --offset <line> --limit 40
```

The first prints the file's symbol map with line numbers and the second prints one
numbered range, so a large file is read in pieces rather than whole.

## Index lifecycle

`.codegraph/` is local machine state and already gitignored. Never commit the SQLite
database, WAL/SHM files, logs or daemon state. Never point the index at untracked build
output, generated bundles, portable packages or user project data.

- **Initialize once for a fresh checkout**, and only when your task authorizes it.
  Create it at the repository root with `codegraph init` so paths match the committed
  layout. Do not re-initialize or rebuild an index that already works.
- **Sync after source edits** in the checkout you edited with `codegraph sync`, so the
  next lookup sees the change. A docs-only or data-only change is usually a no-op and
  needs no refresh.
- **Prefer one-shot commands over a background service.** Prefix work with
  `CODEGRAPH_NO_DAEMON=1` and let each command exit. Do not start a daemon, watcher or
  MCP server, and do not leave one running after a check. If a stale lock blocks a
  command, report it rather than killing processes you did not start.

These commands stay developer actions. They are outside the repository's documented
build and test checks, and running them changes no tracked file.
