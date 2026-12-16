# avengine-animator-cli

Standalone local batch CLI over the animator schema v1 contract, the shared
`DocumentStore` and the runtime sampler. It performs no network access, edits
no input document and adds no second validation, command or sampling path.

## Build and invocation

Build the workspace crate from the project root, then invoke the binary. Without
`CARGO_TARGET_DIR` the Cargo target lives at `animator/target`, because
`animator/Cargo.toml` is the workspace root.

```sh
cargo build --manifest-path animator/Cargo.toml -p avengine-animator-cli
"${CARGO_TARGET_DIR:-animator/target}/debug/avengine-animator-cli" <command> [options]
```

## Commands

- `validate <path>...` — parse and validate every path, reporting one result
  per file even when another file fails. Exit status is 1 if any file fails.
- `inspect <path>` — compact metadata: schema version, name, units, default
  skin, counts and node/clip ids.
- `sample <path> --skin <id> --time <seconds> [--clip <id>] [--pose <id>]` —
  evaluate the runtime sampler at an explicit skin and time (optional clip and
  named pose) and print the sample as JSON.
- `convert <path> [--to ron|json] [--output <path>] [--force]` — convert between
  RON and JSON (default JSON). `--format` is accepted as an alias for `--to`.
- `apply <path> --commands <json-path|-> [--base-revision <n>]
  [--format ron|json] [--output <path>] [--force]` — apply one atomic
  `Command::Batch` through `DocumentStore`, then print or write the validated
  resulting document.

Inputs are RON or JSON, detected by the first non-whitespace character (`{`
selects JSON, otherwise RON) after an optional leading UTF-8 byte order mark,
which is ignored before detection and parsing. Every input is parsed and
validated with `AnimDocument::from_ron`/`from_json`. The input file is never
written.

`--commands -` reads the command JSON from stdin; command files accept an
optional leading UTF-8 byte order mark too. The file is a JSON array of
canonical `Command` objects, or an envelope
`{"commands": [...], "base_revision": N}`. The CLI applies it as one atomic
batch at `--base-revision` (CLI flag, else envelope value, else 0). Any
stale-revision, parse, unknown-id or validation failure rolls the batch back
and leaves the input and any output path untouched.

## Outputs, overwrite safety and diagnostics

Document text (`convert`, `apply`) and JSON result envelopes (`validate`,
`inspect`, `sample`) go to stdout by default. `--output <path>` writes only
after a successful operation; an existing path is refused with
`error.code = "output_exists"` unless `--force` is passed. Even with `--force`,
`convert` and `apply` refuse an output path that resolves to the input
document or (for `apply`) the `--commands` file through a normalized path,
symlink or same-file alias; they report `error.code = "output_protected"` and
leave the protected file unchanged. Forced writes to an unrelated existing
path use a temporary file in the same directory followed by rename. No output
file is created on failure. `validate` and `inspect` require no output options.

Failures print one machine-readable JSON diagnostic to stdout
(`{"ok":false,"error":{"code":...}}`, or `{"ok":false,"results":[...]}` for
`validate`) and exit nonzero: 1 for operational failures and 2 for invalid
usage. Stable error codes include `invalid_argument`, `io_error`,
`parse_error`, `invalid_document`, `unsupported_schema_version`,
`output_exists`, `output_protected`, `stale_revision`, `unknown_id` and
`sample_error`.
Document serialization targets follow the schema contract (pretty RON or
pretty JSON) and end with a newline.

## Guarded build and checks

Run the workspace tests from the project root:

```sh
cargo test --manifest-path animator/Cargo.toml -p avengine-animator-cli
```

To serialise and bound the run instead, keep the Cargo target outside the
checkout and use the optional guard:

```sh
scripts/with-build-slot.sh --slots "$PWD/runs/build-slots" \
  --target-dir "$PWD/runs/animator/target" -- \
  cargo test --manifest-path animator/Cargo.toml -p avengine-animator-cli
```

The workspace tests include `crates/cli/tests/cli.rs`, which spawn the real
binary and cover Orbit validation/inspection/sampling, the IK fixture,
successful output writing, forced-output protection for input and commands-file
aliases, a failed atomic batch with unchanged input and no output file, invalid
document diagnostics, UTF-8 byte order mark detection for JSON documents and
command files, and JSON/RON conversion roundtrips.
