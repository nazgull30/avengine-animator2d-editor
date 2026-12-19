# animator launcher

Local launcher for the animator editor: one loopback HTTP origin that serves the
built editor distribution and owns one private stdio MCP bridge process. The
bridge is the bundled Node ESM server at `animator/mcp/server.mjs`, started with
`process.execPath`; no compiled binary is required. The browser tab that wins
the exclusive `avengine-animator-mcp` Web Lock gets an auto-connect session; the
agent CLI reaches the same bridge through a private per-install endpoint: one
checkout root or one extracted portable folder, as a Unix socket on macOS and
Linux and a named pipe on Windows.

Everything here is Node builtins only (ESM, no dependencies, no bundler):

| File | Role |
| --- | --- |
| `server.mjs` | `startAnimator`, static serving, the Pages-bundle guard, session endpoint, bridge child and JSON-RPC plumbing |
| `ipc.mjs` | private per-install IPC endpoint (Unix socket or Windows named pipe): install identity, isolation, framing, client |
| `call.mjs` | agent CLI (`node animator/launcher/call.mjs <tool> <json>`) |
| `build.mjs` | Node install and editor bundle planning, the optional external-source manifest, the WebAssembly package check |
| `start.mjs` | one-command startup: plan, install, build, serve, open the browser |
| `server.test.mjs` | `node --test` coverage with a fake dist and the bundled Node bridge |
| `start.test.mjs` | `node --test` coverage of arguments, planning, the external-source manifest and startup |

There is no second control path and no network MCP endpoint: the browser speaks
WebSocket directly to the bridge child on `127.0.0.1`, the agent speaks the
private IPC endpoint (a Unix socket, or a named pipe on Windows), and neither
is reachable from another host.

## Launcher API

```js
import { startAnimator } from "./server.mjs";

const launcher = await startAnimator({
  distDir: "animator/editor/dist",
  mcpServer: "animator/mcp/server.mjs", // bundled Node bridge, run with node
  port: 0, // 0 picks an ephemeral port
});
launcher.url;         // "http://127.0.0.1:<port>/"
launcher.ipcSocket;   // private endpoint (Unix socket or Windows pipe), or null when ipc: false
await launcher.close(); // async: stops the bridge, the socket and the server
```

Options: `distDir` is required, and exactly one bridge is: `mcpServer` (the
bundled Node entry point, spawned as `node <path>`, the default the launcher
CLI passes) or `mcpBin` (an external custom bridge binary, executed directly).
`port` defaults to `0`; `host` is `127.0.0.1` and any other value is rejected;
`checkoutRoot` scopes the IPC socket (defaults to this module's own install
identity, see [Private IPC and the CLI](#private-ipc-and-the-cli)); `identityRoot`
is the same explicit root under its own name, and `start.mjs` passes it so the
launcher socket never depends on the working directory; `ipc` defaults to
`true`; `startupTimeoutMs` (15 s) and
`toolTimeoutMs` (45 s) bound the bridge handshake and one `tools/call`.
`close()` is idempotent. `resolveMcpCommand({ mcpServer, mcpBin })` returns the
`{ command, args }` pair the launcher spawns, so a caller can inspect it without
starting anything.

`startAnimator` refuses two states before it serves anything: a `distDir` that
is not a directory, and a `distDir` holding `.nojekyll`, the marker
`npm run build:pages` writes. See [Pages bundles](#pages-bundles-are-refused).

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
- The optional GPU renderer packages are served from the bundle's own `webgpu/`
  and `webgl2/` directories with `application/wasm` for their module and JSON
  for their manifest, so the renderer choice works from an extracted portable
  folder. The studio requests either only after the user chooses a Rust
  renderer, and a browser without WebGPU asks for `webgl2/` instead.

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

Each accepted POST starts a **fresh** bridge child in bridge mode with an
exact local `Origin`, a newly generated 32-byte secret and an ephemeral port.
The previous child is terminated first; every pending call on it is failed and
never replayed. Consequently an old `{port, secret}` pair stops working as soon
as a new session is requested, and stale sessions are not accepted by a restarted
child. Session starts are serialized, so two racing tabs cannot spawn two
children. The bridge accepts exactly one browser peer per child, so a "retry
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

One endpoint per install, private to one user:

| Platform | Endpoint |
| --- | --- |
| macOS, Linux | `<tmp>/avanim-launcher-<uid>-<first 12 hex of sha256(canonical install root)>/l.sock` |
| Windows | `\\.\pipe\avanim-launcher-<12 hex user key>-<first 12 hex of sha256(canonical install root)>` |

The Unix directory is `0700`, the socket `0600`, and a closed launcher removes
both. Windows has no mode on a named pipe and no `process.getuid()`, so the user
segment is a hash of the account and profile Windows reports (`USERDOMAIN`,
`USERNAME`, `USERPROFILE`, falling back to `os.userInfo()`). Two accounts on one
host, and two installs run by one account, therefore never share a name by
accident; the name carries only those hashes, never a path or an account name,
and stays far below the 256-character pipe limit. A pipe exists only while a
listener owns it, so the launcher never unlinks one and never creates a
directory for it. Nothing falls back to TCP and no shared or global namespace is
used.

The install root is the nearest ancestor of the launcher module's own directory
that carries `.git` (a directory or a worktree `.git` file) or a trusted
`PORTABLE-MANIFEST.json`; the working directory is never used. So the same
launcher is reachable from any directory, and a checkout and an extracted
portable folder never share an endpoint. `start.mjs` passes its resolved install
root as `identityRoot`, which makes the server's identity explicit rather than
inferred.

A `PORTABLE-MANIFEST.json` counts only when it is a regular file of format `1`
whose inventory lists every shipped launcher entry with a SHA-256 and those
files exist: `start.mjs`, `animator/launcher/{start,server,call,ipc}.mjs` and
`animator/mcp/server.mjs`. Content hashes are not re-verified, so editing a
shipped file does not break its own folder. A symbolic link, an unknown format
or a missing entry is recorded and reported, and a location that is neither a
checkout nor such a folder has no identity at all: the launcher refuses to start
and the CLI exits `2` naming the searched directory instead of guessing.

`AVENGINE_ANIMATOR_LAUNCHER_SOCKET` overrides the endpoint for the CLI, and
`--socket <path>` overrides both; on Windows either value is the pipe name.
Starting a launcher while another one answers on that endpoint fails with
`launcher_active` instead of taking it over; on Unix only an endpoint with no
live owner is replaced. The banner prints the endpoint so an operator can name
it explicitly when needed.

Messages are newline-delimited JSON, with one bound per direction.

A request frame is bounded at 1 MiB + 64 KiB (1,114,112 bytes): 1 MiB of
tool-argument payload plus a 64 KiB allowance for the `op`/`tool`/`arguments`
envelope around it. The allowance exists because `animator_assets` `write`
carries 768 KiB of raw bytes as exactly 1 MiB of base64, so a full chunk fills
the payload budget and still has to fit in one frame. One byte more is refused:
the CLI rejects it locally with `request_too_large` and never writes the frame,
and a frame that still arrives oversized is dropped by the launcher without a
reply. The CLI also bounds stdin to the same figure, so an oversized argument
document read with `-` fails as a usage error instead of being buffered whole.

A reply frame is bounded at 8 MiB + 64 KiB, the same bound as one bridge frame,
because `animator_preview`, `animator_screenshot` and `animator_storyboard` answer
with a base64 PNG next to their text envelope and the launcher passes that raw result through
unchanged:

- `{"op":"ping"}` → `{"ok":true,"result":{"pid","url","bridge"}}`
- `{"op":"call","tool":"animator_inspect","arguments":{}}` →
  `{"ok":true,"result":{"result":<raw MCP tools/call result>}}` or
  `{"ok":false,"error":{"code","message"}}`

No secret or session port is ever sent over IPC.

The agent CLI resolves the endpoint itself and prints the canonical MCP text
envelope. It looks for the install identity above its own directory first, then
above the working directory, so it works from any directory — including a
portable folder that carries no Git:

```sh
node animator/launcher/call.mjs animator_inspect '{}'
node /path/to/avengine-animator-portable/animator/launcher/call.mjs animator_inspect '{}'
echo '{"mode":"snapshot"}' | node animator/launcher/call.mjs animator_inspect -
# animator_open takes the document text as the `content` member
jq -Rs '{content: .}' < rig.ron > open.json
node animator/launcher/call.mjs animator_open "$(cat open.json)"
# ids come from the loaded document; animator_analyze needs clip, skin and
# sample_count, and the bundled geometric fixture provides clip "idle" and
# skin "default"
node animator/launcher/call.mjs animator_analyze '{"clip":"idle","skin":"default","sample_count":32}'
```

On Windows the same line is printed with Windows quoting and separators, because
`cmd.exe` and PowerShell pass `'{}'` through literally:

```sh
node "C:\path\to\animator\animator\launcher\call.mjs" animator_inspect "{}"
```

Every tool argument is a JSON object; a bare document file is rejected while
parsing, and an unknown id is a tool-level failure (`1`) that names the id.

Exit codes: `0` success, `1` tool-level failure (`isError` / `"ok": false`),
`2` usage or transport error, including a directory with no launcher identity.
`--socket <path>` and `--timeout <ms>` are supported, and
`AVENGINE_ANIMATOR_LAUNCHER_SOCKET` names a socket without a flag. The CLI is
read-only towards the install: it never starts or stops a launcher, and it
writes a file only where `--out` names one.

`animator_export_video`, `animator_preview`, `animator_screenshot` and
`animator_storyboard` answer with bytes. Video requires `--out`; a capture takes
it optionally. Either way
the CLI keeps those bytes out of its own stdout, which is what an agent reads:

```sh
# video: the options object, not an MCP action
node animator/launcher/call.mjs animator_export_video \
  '{"clip":"orbit","skin":null,"format":"mp4","preset":"compact","background":"#101418","repeats":1}' \
  --out clip.mp4
# batch: one derived file per clip, every other setting reused
node animator/launcher/call.mjs animator_export_video \
  '{"clips":["orbit","wave"],"skin":null,"format":"webm","preset":"compact","background":"#101418","repeats":1}' \
  --out reel.webm
# one PNG capture of the connected stage
node animator/launcher/call.mjs animator_screenshot '{}' --out stage.png
node animator/launcher/call.mjs animator_storyboard '{"project":"orbit","clip":"idle"}' --out board.png
# one PNG contact sheet of several times
node animator/launcher/call.mjs animator_preview \
  '{"clip":"orbit","times_s":[0,0.5,1],"cell_width":128,"cell_height":128}' \
  --out sheet.png
```

Video prints `{ok, path, bytes, sha256, mime, format, preset}` and a capture
prints `{ok, tool, path, bytes, sha256, mime, revision, width?, height?}`;
a preview names its own dimensions and a storyboard names the fitted sheet
layout (`layout.width`/`layout.height`) instead, so both receipts describe the
file that was written. Neither receipt repeats image or video data. `--out` for
a capture must name a
`.png` file of at most 1024 characters, the destination directory must exist,
and an existing file is refused with `output_exists` unless `--force` is given.
The PNG is standard base64 `image/png` inside the bridge bound of 6 MiB of
base64 (at most 4,718,592 decoded bytes) and must start with the PNG file
signature; anything else is a `protocol_error` and writes nothing. A denied
capture, an unavailable stage or rejected capture arguments arrive as a
text-only `isError` result and fail with exit `1` carrying that bounded message
and no payload. Both media paths write a same-directory `wx` temp file, sync
it, verify the bytes read back, and only then link (`--out` without `--force`)
or rename (`--force`) into place, so a failed run cannot truncate an older
output and never deletes a file it did not create. Without `--out` a capture
invocation is unchanged: only the text envelope is printed and the image item
is dropped on purpose.
With `clips` instead of `clip` the same tool call runs once per clip id,
sequentially, on one shared settings object: `--out` is a base name and the
clip id goes before the extension (`--out reel.webm` writes `reel.orbit.webm`
and `reel.wave.webm`), so every output is a distinct file in that directory.
Clip ids that sanitize to the same file-name fragment keep their batch order
with a numeric suffix, an id can never introduce a path separator, and the
batch is bounded at 16 clips with no repeated id. All derived paths are checked
before the first transfer starts, so an existing file (`output_exists` without
`--force`) or a missing directory fails with exit `2` and nothing is written.
Each clip then runs the single-clip path unchanged, so the per-file size,
sha256, mime and `maxBytes` checks still apply and the bridge never sees more
than one transfer at a time. The same batch also exists as one MCP
`animator_export_video` call: `{"action":"begin","options":{"clips":[...],...}}`
starts one transfer per clip and answers in one text item with the started
clips (each with its own id) and a `failures` list, bounded by the bridge's 8
unfinished transfers instead of the 16 derived files here. Stdout carries one object
`{ok, clips:[{clip, path, bytes, sha256, mime, format, preset}], failures?}`,
where each failure is `{clip, code, message}` with a bounded message; the
remaining clips still run and the command exits `1` when any clip failed.
`--force` replaces every derived file. A batch never renders all clips as one
reel (that is `"clip": null`), never changes the shared settings per clip and
never retries a failed clip.

The asset and library tools send their bytes inside tool arguments instead, so
they need no `--out`; they need stdin for a payload that large and their
responses are compact envelopes (`{ok, revision, ...}`). One `write` chunk is
768 KiB raw, exactly 1 MiB of base64, which is the case the request bound above
covers:

```sh
node animator/launcher/call.mjs animator_assets - < chunk.json
```

`-` reads the argument object from stdin under the same 1,114,112-byte frame
bound; a longer document, or a request over the bound however it was produced,
fails with exit `2` and names the bound instead of reaching the launcher.

## Bridge child

The child is the bundled Node bridge, started with the running Node executable:

```
node animator/mcp/server.mjs

AVENGINE_ANIMATOR_MCP_BRIDGE=1
AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN=http://127.0.0.1:<launcher port>
AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET=<32 random bytes, hex>
AVENGINE_ANIMATOR_MCP_BRIDGE_PORT=0
```

`--mcp-bin <path>` or `AVENGINE_ANIMATOR_MCP_BIN` replaces that command with an
external custom bridge binary, which the launcher executes directly and must be
executable. Everything below is identical for both: the same environment, the
same stderr discovery line, the same stdio handshake. The bundled entry point
is also startable on its own with `npm run mcp` from the repository root.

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
- Without a browser peer, `tools/call` returns the bridge error
  (`-32603 bridge unavailable: no browser peer connected`); the launcher
  surfaces it as `mcp_-32603` and never falls back to a private store.
- `close()` closes stdin, waits for a clean exit, then escalates to `SIGTERM`
  and `SIGKILL`. A pending call never survives a shutdown, and the launcher
  leaves no socket or bridge process behind.

## Node-only builds and freshness

`build.mjs` plans three kinds of step and skips any artifact newer than its
sources. There is no Cargo step, no build-slot acquisition and no target
directory anywhere on the launch path:
1. `mcp-npm-ci` — `npm ci` in `animator/mcp`, planned only when that package
   declares dependencies and its installed stamp is missing or stale.
2. `npm-ci` — `npm ci` in `animator/editor`.
3. `editor` — `npm run build` in `animator/editor`.

The WebAssembly package is **supplied prebuilt** at
`animator/crates/wasm/pkg/avengine_animator_wasm_bg.wasm`, so the launcher never
rebuilds it. A planned editor bundle usually requires it: when it is missing,
the plan fails with the path it looked for, a statement that the launch path is
Node-only, and the two ways to restore it — unpack a release ZIP over the
repository root (the same `animator/...` layout), or, in a checkout that has the
Rust sources, rebuild it once with
`bash animator/crates/wasm/build.sh animator/crates/wasm/pkg`. A warm bundle
needs no WebAssembly package and plans no step.

The `animator/mcp/package.json` pair is optional. A bridge that declares no npm
dependency, and a portable install that already carries `node_modules`, plan no
`mcp-npm-ci` step; a missing or stale dependency stamp plans exactly one
install, in `animator/mcp`.

The editor bundle is the only artifact whose sources reach outside `animator/`:
`EXTERNAL_EDITOR_INPUTS` narrows the scan to `examples`, so every example
project the studio can open straight from its own UI —
`examples/orbit/animator.ron` is the canonical one — is watched, while unrelated
files elsewhere in the project are not.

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

## Rust toolchain and the portable layout

The launch path deliberately hardcodes no toolchain and touches no registry: it
runs `npm` and `node` only, so `rust-toolchain.toml` and `CARGO_TARGET_DIR` are
irrelevant to it. The prebuilt WebAssembly package and the bundled Node bridge
are the two artifacts that make that possible.

An unpacked release ZIP is a supported install. It keeps exactly the checkout
layout (`animator/editor/dist` built, `node_modules` installed, the WebAssembly
package present, `animator/mcp/server.mjs` present) and is started with
`--no-build`, which skips the whole plan:

```sh
npm run animator -- --no-build
node animator/launcher/start.mjs --no-build --no-open --port 4310
```

`--no-build` still requires a served bundle (`dist/index.html`) and a bridge
entry point, and it still refuses a Pages bundle. An install without `.git` is
scoped by its `PORTABLE-MANIFEST.json` instead, so the launcher and the CLI find
one socket whatever directory they are started from. A folder with neither
marker is not an install identity: the launcher refuses to start there.

## Pages bundles are refused

`npm run build:pages` produces a bundle with a relative base and writes
`.nojekyll` beside it. That bundle is for GitHub Pages, not for the launcher: a
relative base resolves every asset URL differently under the loopback origin.
`startAnimator` therefore refuses a `distDir` containing `.nojekyll` with the
`pages_bundle` error naming both the directory and the correct rebuild:

```sh
npm --prefix animator/editor run build   # server-root bundle for the launcher
npm run build:pages                      # relative-base bundle for Pages
```

## Tests

```sh
npm run test:launcher          # start, server and export suites (incl. identity)
node --test animator/launcher/server.test.mjs
node --test animator/launcher/start.test.mjs   # npm run animator:test
```

The server suite uses the bundled Node bridge at
`animator/mcp/server.mjs`: a normal run in a checkout that has it exercises every
bridge-session test. `AVENGINE_ANIMATOR_MCP_BIN=<path>` substitutes an external
custom bridge binary instead, which is the same override the launcher CLI
offers. Only a tree without either file skips the four bridge-session tests,
with a message naming the path it looked for; static-serving, IPC, framing, CLI
and permission tests still run. The suite also covers the Pages-bundle refusal
and the bridge command resolution. The tests use a temporary fake `dist`,
ephemeral ports and a temporary checkout, and close every launcher, so they
leave no process, socket or directory behind. They cover the injected marker and
unchanged `dist` file, traversal/dotfile/unknown-extension/Host guards, all
session request checks, secret and port rotation with the old child gone,
serialized concurrent IPC callers, the `launcher_active` refusal, socket and
directory permissions, cleanup, and the CLI's exit codes. The same suite
builds ephemeral checkout and portable fixtures (no Git repository, no Rust, a
path with spaces), and proves the CLI's default socket, the `--socket` and
environment overrides, the refusal outside an install, and that two installs
never share a session. Windows coverage is the pure endpoint logic only —
per-user and per-install pipe names, stability across tmpdir/uid, no directory
work for a pipe — because no Windows host runs this suite here; a real pipe
round trip and a real Windows browser launch are unverified on this machine.
The export suite drives the real CLI process against a real private IPC socket
with a synthetic launcher, so video transfers, PNG capture writes, the reply
frame bound, refusal without `--force`, denied-capture failures and temp-file
cleanup are exercised without a browser or an encoder. It also carries a
request-bound section: a full 768 KiB `animator_assets` chunk (1 MiB of base64)
travels from stdin through the real socket, a request exactly at the 1 MiB +
64 KiB frame bound is accepted while one byte more is refused as
`request_too_large` without reaching the launcher, a raw oversized frame is
still dropped by the launcher, and oversized stdin fails as a usage error.
They do not start a
browser peer, so tool execution through the bridge is covered by the bridge's
own suite, not here.

The build-planning suite needs no Cargo, browser, socket or network:

```sh
node --test animator/launcher/start.test.mjs   # npm run animator:test
```

Every build and server dependency is injected there, so a failure is a launcher
logic failure rather than a slow machine build; the external-source cases create
temporary trees with real files and real stamps, and no Cargo build, npm install
or browser runs.

Windows npm shims are covered as pure logic there too: `npm`, `npx`, `yarn` and
`pnpm` run through `cmd.exe /d /s /c` with validated literal arguments, while a
real executable is spawned directly, and an argument carrying a shell
metacharacter is refused before it reaches the shell. The Windows browser
handler is `rundll32.exe url.dll,FileProtocolHandler` with a loopback-only URL
check, never `cmd /c start`.
