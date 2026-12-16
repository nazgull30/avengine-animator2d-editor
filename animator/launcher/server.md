# animator launcher

Local launcher for the animator editor: one loopback HTTP origin that serves the
built editor distribution and owns one private Rust stdio MCP bridge process.
The browser tab that wins the exclusive `avengine-animator-mcp` Web Lock gets an
auto-connect session; the agent CLI reaches the same bridge through a private
per-checkout Unix socket.

Everything here is Node builtins only (ESM, no dependencies, no bundler):

| File | Role |
| --- | --- |
| `server.mjs` | `startAnimator`, static serving, session endpoint, bridge child and JSON-RPC plumbing |
| `ipc.mjs` | private Unix socket: checkout scoping, permissions, framing, client |
| `call.mjs` | agent CLI (`node animator/launcher/call.mjs <tool> <json>`) |
| `build.mjs` | build planning, the optional external-source manifest and the guarded sequential build |
| `start.mjs` | one-command startup: plan, build, serve, open the browser |
| `server.test.mjs` | `node --test` coverage with a fake dist and the real bridge binary |
| `start.test.mjs` | `node --test` coverage of arguments, planning, the external-source manifest and startup |

There is no second control path and no network MCP endpoint: the browser speaks
WebSocket directly to the bridge child on `127.0.0.1`, the agent speaks the Unix
socket, and neither is reachable from another host.

## Launcher API

```js
import { startAnimator } from "./server.mjs";

const launcher = await startAnimator({
  distDir: "animator/editor/dist",
  mcpBin: "/path/to/avengine-animator-mcp",
  port: 0, // 0 picks an ephemeral port
});
launcher.url;         // "http://127.0.0.1:<port>/"
launcher.ipcSocket;   // private socket path, or null when ipc: false
await launcher.close(); // async: stops the bridge, the socket and the server
```

Options: `distDir` and `mcpBin` are required; `port` defaults to `0`; `host` is
`127.0.0.1` and any other value is rejected; `checkoutRoot` scopes the IPC
socket (defaults to the enclosing checkout of the working directory); `ipc`
defaults to `true`; `startupTimeoutMs` (15 s) and `toolTimeoutMs` (45 s) bound
the bridge handshake and one `tools/call`. `close()` is idempotent.

## Static serving

- Only files under the real `distDir` are served. Paths are percent-decoded once,
  then rejected for NUL, backslash, empty segments and any `.`/`..` segment; the
  resolved file is `realpath`-checked against `distDir`, so a symlink cannot
  escape the build output.
- Only known web extensions are served from a fixed table; dotfiles, source
  maps outside that table, `notes.bin`-style files and unknown extensions answer
  `404`, so a stray `.env` in the build tree is never exposed.
- `GET`/`HEAD` only. A directory without a trailing slash redirects to the
  slashed form and serves its `index.html`.
- Every served HTML document gets `<meta name="avengine-animator-launcher"
  content="1">` injected in memory, at the end of `head`. The file on disk is
  never rewritten, and the tag is the only marker the launcher adds.
- `Host` must be exactly `127.0.0.1:<bound port>` (`421` otherwise); a present
  `Origin` must be the launcher origin. Responses carry `X-Content-Type-Options:
  nosniff`, `Referrer-Policy: no-referrer` and `Cache-Control: no-cache`.
- There are no `Access-Control-Allow-*` headers anywhere. CORS is never enabled.

## Session endpoint

`POST /__animator/session` returns a fresh bridge session as JSON:

```json
{ "port": 52520, "secret": "<64 hex characters>" }
```

The request must satisfy all of the following, otherwise it fails without
starting anything:

| Check | Failure |
| --- | --- |
| method is `POST` | `405` with `Allow: POST` |
| `Host` is exactly `127.0.0.1:<port>` | `421` |
| `Origin` is exactly the launcher origin (`null`/absent/other rejected) | `403` |
| `X-Animator-Session: 1` | `403` |
| `Sec-Fetch-Site` absent, `same-origin` or `none` | `403` |
| no body (`Content-Length: 0` or absent, no `Transfer-Encoding`) | `400` |

The reply is `application/json` with `Cache-Control: no-store`, `Pragma:
no-cache` and no CORS headers. It contains exactly `port` and `secret`; the
secret is never echoed in a URL, a cookie, web storage or a log line.

Each accepted POST starts a **fresh** Rust bridge child in bridge mode with an
exact local `Origin`, a newly generated 32-byte secret and an ephemeral port.
The previous child is terminated first; every pending call on it is failed and
never replayed. Consequently an old `{port, secret}` pair stops working as soon
as a new session is requested, and stale sessions are not accepted by a restarted
child. Session starts are serialized, so two racing tabs cannot spawn two
children. The Rust side accepts exactly one browser peer per child, so a "retry
connection" is a new POST, not a reconnect.

Session failures answer `500` with `{"error":{"code":"..."}}` and never leak a
secret. `GET` on the endpoint is `405`.

## Browser ownership

The browser side (implemented by the editor UI, not here) must use the
exclusive Web Lock to decide which tab owns auto-connect:

```js
await navigator.locks.request(
  "avengine-animator-mcp",
  { ifAvailable: true },
  async (lock) => {
    if (!lock) return; // another tab owns auto-connect; do not POST
    const response = await fetch("__animator/session", {
      method: "POST",
      credentials: "omit",
      headers: { "X-Animator-Session": "1", "Content-Length": "0" },
    });
    const { port, secret } = await response.json();
    // connect ws://127.0.0.1:<port>/mcp and authenticate with `secret`
  },
);
```

`ifAvailable: true` (with an `AbortSignal` where supported) is the exclusive
grant: only the winner may auto-connect, and the lock is released after the
handshake, not held for the whole session. The secret lives in memory for the
auth frame only. A user-initiated **Disconnect** sets a per-tab flag that stops
all automatic retries until the user connects again; no reconnect loop runs in
the background.

## Private IPC and the CLI

One Unix socket per checkout:

```
<tmp>/avanim-launcher-<uid>-<first 12 hex of sha256(canonical checkout root)>/l.sock
```

The directory is `0700`, the socket `0600`, and a closed launcher removes both.
`AVENGINE_ANIMATOR_LAUNCHER_SOCKET` overrides the path; otherwise the checkout
root is the nearest ancestor containing `.git` (a directory or a worktree
`.git` file). Starting a launcher while another one answers on that socket fails
with `launcher_active` instead of unlinking it; only a socket with no live owner
is replaced.

Messages are newline-delimited JSON with a 1 MiB frame bound:

- `{"op":"ping"}` → `{"ok":true,"result":{"pid","url","bridge"}}`
- `{"op":"call","tool":"animator_inspect","arguments":{}}` →
  `{"ok":true,"result":{"result":<raw MCP tools/call result>}}` or
  `{"ok":false,"error":{"code","message"}}`

No secret or session port is ever sent over IPC.

The agent CLI resolves the socket itself and prints the canonical MCP text
envelope:

```sh
node animator/launcher/call.mjs animator_inspect '{}'
echo '{"mode":"snapshot"}' | node animator/launcher/call.mjs animator_inspect -
# animator_open takes the document text as the `content` member
jq -Rs '{content: .}' < rig.ron > open.json
node animator/launcher/call.mjs animator_open "$(cat open.json)"
# ids come from the loaded document; animator_analyze needs clip, skin and
# sample_count, and the bundled geometric fixture provides clip "idle" and
# skin "default"
node animator/launcher/call.mjs animator_analyze '{"clip":"idle","skin":"default","sample_count":32}'
```

Every tool argument is a JSON object; a bare document file is rejected while
parsing, and an unknown id is a tool-level failure (`1`) that names the id.

Exit codes: `0` success, `1` tool-level failure (`isError` / `"ok": false`),
`2` usage or transport error. `--socket <path>` and `--timeout <ms>` are
supported. The CLI is read-only towards the checkout: it never starts or stops a
launcher and never writes files.

## Bridge child

The child is the existing standalone Rust binary started with:

```
AVENGINE_ANIMATOR_MCP_BRIDGE=1
AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN=http://127.0.0.1:<launcher port>
AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET=<32 random bytes, hex>
AVENGINE_ANIMATOR_MCP_BRIDGE_PORT=0
```

The launcher waits for the single stderr discovery line
`avengine-animator-mcp: bridge listening on ws://127.0.0.1:<port>/mcp`, then
performs the MCP handshake on stdio (`initialize` with protocol version
`2025-06-18`, then `notifications/initialized`). Startup failure, a non-zero
exit before discovery or a handshake timeout fails the session with
`bridge_start_failed`, and the child is stopped.

- Requests are matched by monotonic string ids and are serialized: the bridge
  transports one pending browser request, so at most one `tools/call` is in
  flight at a time. Multiple IPC clients queue behind each other.
- stdout is read with a bounded newline framer of 8 MiB + 64 KiB per complete
  JSON-RPC frame, which covers the 8 MiB image-bearing `animator_preview`
  result. An oversized or non-JSON frame fails every pending call and stops the
  child; memory never grows past the bound.
- Each request is bound to the epoch it was issued in. Replacing or losing the
  child fails the pending calls (`bridge_closed`, `bridge_timeout`,
  `frame_too_large`) and a late reply from an old child can never satisfy a new
  call.
- Without a browser peer, `tools/call` returns the Rust bridge error
  (`-32603 bridge unavailable: no browser peer connected`); the launcher
  surfaces it as `mcp_-32603` and never falls back to a private store.
- `close()` closes stdin, waits for a clean exit, then escalates to `SIGTERM`
  and `SIGKILL`. A pending call never survives a shutdown, and the launcher
  leaves no socket or bridge process behind.

## Bundled examples and freshness

`build.mjs` plans the MCP binary, the WASM package and the editor bundle
sequentially and skips any artifact newer than its sources. The editor bundle is
the only artifact whose sources reach outside `animator/`: `EXTERNAL_EDITOR_INPUTS`
narrows the scan to `examples`, so every example project the studio can open
straight from its own UI — `examples/orbit/animator.ron` is the canonical one —
is watched, while unrelated files elsewhere in the project are not.

That root is **optional**. A checkout or install without `examples/` plans and
builds the editor bundle with an empty external section; nothing throws, and the
build log says which roots were absent instead of failing the launch:

```text
[animator] no bundled examples at examples; building the editor bundle without them
```

Freshness is recorded, not guessed. After a successful editor build the launcher
writes `editor/dist/.animator-external-inputs.json`
(`EDITOR_INPUTS_STAMP_VERSION` 1) listing `[relative path, size, mtimeMs]` for
every file under `examples`, sorted by path. A later plan compares the current
scan with that recorded set, so a source that is **added, removed, changed,
replaced at the same size or removed together with its whole project** marks an
existing bundle stale and rebuilds it once; the next plan is warm again. An
absent set is an empty list, never a reason to rebuild in a loop, and files
outside `examples/` never enter the manifest.

Limits and deliberate policies:

- The scan is bounded by `MANIFEST_FILE_BUDGET` (20000 files). Exceeding it is a
  clear error rather than a silently truncated manifest the launcher cannot
  account for.
- Entries are `lstat`ed and only real directories are descended into, so a
  symbolic link is recorded as the single leaf it is. A link back to an ancestor
  cannot walk in a cycle and a link out of the example tree cannot silently widen
  the watched set.
- `absentInputs(root, roots)` reports which optional roots are missing. It only
  explains the plan; it never changes which steps run or whether the launch
  succeeds, and it is the only place that distinguishes an absent project from an
  empty one.
- A recorded stamp that is unreadable, of another version or absent with a
  non-empty scan costs exactly one rebuild; an unwritable stamp file only costs
  the next run one rebuild and never fails a build that already succeeded.

The focused suites build these states on temporary fixtures: a tree without the
optional sources builds once and stays warm, an example project added to such a
tree rebuilds only the editor once, a second example is watched too, and removing
the project leaves no stale embedded sources in the served bundle.

## Rust toolchain and Cargo environment

Two settings are deliberately **not** hardcoded here:

- The toolchain is pinned once, in `rust-toolchain.toml` at the project root
  (`channel = "1.99.1"`, `targets = ["wasm32-unknown-unknown"]`). Both Cargo
  steps inherit it from the working directory, which is the project root, so the
  launcher passes no `RUSTUP_TOOLCHAIN` of its own. An operator can still
  override it with the usual rustup environment variable.
- The crate registry is left alone. No step forces `CARGO_NET_OFFLINE`, so a
  clean checkout with an empty registry builds normally; set the variable in the
  environment if a machine must build offline.

The steps also never wrap Cargo in an output filter or proxy: the slot script
runs `cargo` directly, so a missing tool cannot turn a build into a mystery.

## Tests

```sh
AVENGINE_ANIMATOR_MCP_BIN=/path/to/avengine-animator-mcp \
  node --test animator/launcher/server.test.mjs
```

Without that variable the suite uses the launcher's documented default
(`$CARGO_TARGET_DIR/debug/avengine-animator-mcp`, or
`runs/animator/target/debug/...` when `CARGO_TARGET_DIR` is unset), so a normal
run in a checkout with a built target exercises every test; the tracked file
carries no machine-specific path. Only when that file is genuinely absent are
the four bridge-session tests skipped, with a message naming the path it looked
for, and static-serving, IPC, framing, CLI and permission tests still run. The
tests use a temporary fake `dist`, ephemeral ports and a temporary checkout,
and close every launcher, so they leave no process, socket or directory behind.
They cover the injected marker and unchanged `dist` file, traversal/dotfile/
unknown-extension/Host guards, all session request checks, secret and port
rotation with the old child gone, serialized concurrent IPC callers, the
`launcher_active` refusal, socket and directory permissions, cleanup, and the
CLI's exit codes. They do not start a browser peer, so tool execution through
the Rust bridge is covered by `animator/crates/mcp` bridge tests, not here.

The build-planning suite needs no Cargo, browser, socket or network:

```sh
node --test animator/launcher/start.test.mjs   # npm run animator:test
```

Every build and server dependency is injected there, so a failure is a launcher
logic failure rather than a slow machine build; the external-source cases create
temporary trees with real files and real stamps, and no Cargo build, npm install
or browser runs.
