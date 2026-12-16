---
name: animator-mcp
description: Edit, inspect and diagnose an Avengine Animator 2D project through its local MCP tools or launcher CLI. Use when a request touches a rig, clip or keyframe in this editor, or when you need animator motion diagnostics, previews or exports.
---

# Animator MCP editing

This repository ships a local Animator 2D editor whose document store, sampler and MCP server share one document contract across the browser, the CLI and Node. Drive project edits through that contract instead of rewriting document text by hand.

## Pick the session

Both sessions expose the same document tools; pick by whether a browser project is open.

- **Private session** — the standalone stdio server owns an in-process document. It runs on Node with the prebuilt WebAssembly store, so no Rust build is needed: `node animator/mcp/server.mjs` or `npm run mcp`. Use it to inspect or edit a document you open yourself with `animator_open`. Nothing is shown in a browser tab and no user project is touched.
- **Live session** — the Bridge connects one browser tab to the launcher's bridge child. Tools act on the project the user has open, including their current revision and undo history. This is the only session that also offers preview images and in-tab video export.

Never assume a live session: an unconnected bridge answers tool calls with a `bridge unavailable:` error rather than falling back to a private store. Ask which project to work on when the request could mean either.

## Choose tools by discovery

Call `tools/list` or read `--help` for the CLI once per session, and drive edits from the schemas the server actually advertises. Tool sets and request shapes differ between private and bridged sessions, so do not hardcode a tool count or a remembered argument list.

The meaning of each tool, its arguments, its envelopes, its error codes and the bridge wire contract are in [the MCP guide](../../../animator/mcp/README.md). Documents, commands and revisions are specified in [the format contract](../../../animator/README.md) and the document store guide it links.

## Revision-safe edits

`animator_apply`, `animator_generate`, `animator_undo` and `animator_redo` carry `base_revision` and return the new revision. `animator_open` is the exception: it takes `content` only (RON or JSON text, format detected from the content) and replaces the store at revision `0` with fresh undo history.

1. Read the current revision with `animator_inspect` in its default summary mode. Use `mode: "snapshot"` only when you genuinely need the document body; a summary keeps the context small and still gives clip, node and skin ids.
2. Send one atomic request. Prefer `commands` for related edits so they commit as a single revision and one undo step; use `command` for a lone change.
3. Read the returned `revision` and use it as the next `base_revision`.

Because `animator_open` resets the revision and history, use it to load a document into a private session or when the request explicitly replaces the project. In a live session it discards the user's open project and its history — the editor asks them to confirm, so never send one to "reopen" or "refresh" a live project.

A `stale_revision` error carries `expected` and `actual` and leaves the store untouched. Re-read the revision, re-check that your intended edit still applies to the changed document, and resend with the current value. Never retry the same `base_revision` in a loop, and never "fix" staleness with `replace_document` of a whole snapshot — that discards work the user or another client committed in between.

## Do not undo other people's work

- Touch only the clips, nodes, constraints or keys the request names. A whole-document replacement is a last resort for an empty or explicitly replaced project.
- `animator_undo` and `animator_redo` move the user's shared history. Call them only when the user asks for that, or to revert your own immediately preceding edit after they reject the result.
- In a live session, remember the browser tab shares revision and history with you: a large batch can invalidate a half-finished selection or inspector draft. Keep batches narrow.
- Report what you changed, by clip and node id, so the user can judge it in the editor.

## Diagnose, then preview

Work from measurements before editing timing.

1. `animator_analyze` in default summary mode reports velocity and acceleration peaks, loop gaps, contact sliding and joint-limit findings for a clip. Add `thresholds` only for the checks you care about, and switch to `mode: "full"` for per-node detail.
2. `animator_sample` at specific `time_s` values shows exact node transforms, which is how you confirm a peak or a contact without guessing.
3. Make one narrow command batch, then sample and analyze again at the same times to compare before and after.
4. In a live session `animator_preview` renders a bounded grid of times as a PNG in the tool result, so you can compare poses without describing them. Use it before and after an edit at the same times.

Diagnostics are read-only: they never change the revision or history, so measure as often as the question needs.

## Export is not saving

- `animator_export` returns the document text in the tool result and writes nothing to disk. Reimporting that text with `animator_open` is the round trip; user-visible saving stays in the editor's project and package commands.
- `animator_export_video` renders in the browser tab and streams bounded chunks. Even with a CLI, the bytes only reach disk when you pass `--out`.
- Loose RON and JSON files store image references only, so a document you export and reopen can lose its art bindings. Say so instead of implying a portable project.

## CLI

The CLI talks to a running launcher over a private per-checkout socket and prints the canonical MCP text envelope. Run it from the repository root with Node 22.12+.

```sh
npm run animator:call -- animator_inspect '{}'
node animator/launcher/call.mjs animator_inspect '{"mode":"snapshot"}'
echo '{"mode":"snapshot"}' | node animator/launcher/call.mjs animator_inspect -
node animator/launcher/call.mjs animator_analyze '{"clip":"idle","skin":"default","sample_count":32}'
jq -Rs '{content: .}' rig.ron | node animator/launcher/call.mjs animator_open -
node animator/launcher/call.mjs animator_export_video '{"clip":"wave","skin":"default","format":"webm","preset":"compact","background":"#20242c","repeats":1}' --out clip.webm
```

Pipe a document into `animator_open -` as above. Do not pass a whole document as a command-line argument and do not write a temporary JSON file: stdin keeps large documents out of the argument list and leaves nothing behind.

- Arguments are one JSON object; `-` reads them from stdin. A bare document path is rejected.
- Exit codes: `0` success, `1` tool-level failure (`isError` or `"ok": false`), `2` usage or transport error.
- Options: `--socket <path>`, `--timeout <ms>`, and for video export `--out <path>` plus `--force` to replace a file.
- The CLI never starts or stops a launcher and never writes files except the requested video. It also needs a launcher with a connected browser peer; when it reports no session, start the launcher as documented with `npm run animator` if the task covers running it, otherwise ask the user to start or connect it.

The socket, framing and exit-code contract is in [the launcher guide](../../../animator/launcher/server.md); the user-facing setup is in [the README](../../../README.md).

## Keep the session private

A connected peer can read, change and export the open project. Keep loopback-only endpoints, never echo a bridge secret, and stop a server you started when the task ends.
