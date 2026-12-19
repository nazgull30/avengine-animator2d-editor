# Local animator server

`startAnimator` in [`server.mjs`](server.mjs) serves a built editor distribution
on a loopback HTTP origin. It owns no document store, no agent transport and no
session material: automation uses the separate standalone MCP stdio server in
[`animator/mcp`](../mcp/README.md), which needs no browser and no running
launcher.

## Start

```sh
npm run animator                       # build missing artifacts, then serve
node animator/launcher/start.mjs --no-open --port 4310 --no-build
```

The launcher prints the URL and opens the default browser unless `--no-open` is
given. Ctrl+C stops it. Options are `--port <n>`, `--dist <dir>`, `--no-open`,
`--no-build` and `--help`; `AVENGINE_ANIMATOR_DIST_DIR`,
`AVENGINE_ANIMATOR_BROWSER` and `AVENGINE_ANIMATOR_NO_OPEN` mirror them.

The launcher binds `127.0.0.1` only and refuses any other host. It serves the
build at the resolved `distDir`, which must exist and must not be a GitHub Pages
bundle: such a build writes `.nojekyll` and uses a relative base, so every asset
URL would resolve differently under the launcher origin.

## Static serving

Only `GET` and `HEAD` are answered. Every response carries `Cache-Control:
no-cache` and `X-Content-Type-Options: nosniff` and never a CORS header. A
request with a different `Host` gets `421`; a request with a foreign `Origin`
gets `403`; any other method gets `405`.

The requested path is decoded, rejected if it contains a null byte, a
backslash or a doubled slash, then split into segments. `.` and `..` segments
are refused, every dotfile is `404`, and a directory request redirects once to
its trailing-slash form. The resolved real path must stay inside the build root
and be a regular file; an extension outside the known type map is `404`.

`index.html` answers a directory request. HTML responses get the launcher meta
tag (`<meta name="avengine-animator-launcher" content="1">`) injected in memory,
so the file on disk stays byte-identical; the injection is idempotent and falls
back to after `<head>` or to the document start when there is no closing head.
The lazy `webgpu/` and `webgl2/` renderer packages are served like any other
file under the root.

## Build plan

[`build.mjs`](build.mjs) resolves the paths and plans the install and bundle
steps the launcher needs: an optional `animator/mcp` dependency install, an
editor `npm ci`, and the editor bundle. `--no-build` skips the plan for a
portable folder that already carries `dist` and `node_modules`. The plan never
runs Cargo; the committed WebAssembly package ships prebuilt.

## Portable folder

[`scripts/portable-layout.mjs`](../../scripts/portable-layout.mjs) ships
`start.mjs`, `server.mjs`, `build.mjs`, the standalone `animator/mcp` modules,
the editor bundle and the WebAssembly package. The generated shim always passes
`--no-build`, so an extracted folder needs no install, no Rust toolchain and no
network access.

## Tests

```sh
node --test animator/launcher/start.test.mjs   # flags, build plan, banner, main flow
node --test animator/launcher/server.test.mjs  # static serving, traversal, marker, Pages refusal
node --test scripts/portable.test.mjs          # portable manifest and extraction
```
