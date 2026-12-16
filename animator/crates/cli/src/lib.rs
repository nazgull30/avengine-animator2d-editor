//! Standalone local batch CLI for animator schema v1.
//!
//! Every command reads a validated RON or JSON document (format detected by
//! content after any leading UTF-8 byte order mark), uses the shared
//! [`avengine_animator_document::DocumentStore`] and
//! [`avengine_animator_runtime::sample`] implementations, writes converted or
//! transformed document text to stdout by default, and reports failures as
//! machine-readable JSON diagnostics with a nonzero exit code.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use avengine_animator_document::{Command, CommandError, DocumentStore, ErrorCode};
use avengine_animator_runtime::{SampleError, SampleRequest, sample};
use avengine_animator_schema::{AnimDocument, ContractError, ValidationError};
use serde::Deserialize;
use serde_json::{Value, json};

/// CLI version reported by `--version`.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Usage text reported by `--help`.
pub const USAGE: &str = "\
avengine-animator-cli — local batch tool for animator schema v1

USAGE:
  avengine-animator-cli validate <path>...
  avengine-animator-cli inspect <path>
  avengine-animator-cli sample <path> --skin <id> --time <seconds> [--clip <id>] [--pose <id>]
  avengine-animator-cli convert <path> [--to ron|json] [--output <path>] [--force]
  avengine-animator-cli apply <path> --commands <json-path|-> [--base-revision <n>]
                               [--format ron|json] [--output <path>] [--force]
  avengine-animator-cli --help | --version

INPUT:
  Documents are RON or JSON, detected by the first non-whitespace character
  (`{` means JSON, otherwise RON) after an optional leading UTF-8 byte order
  mark. Every input is parsed and validated before use. The input file is
  never modified.

OUTPUT:
  Document text (convert, apply) and command results default to stdout.
  `--output <path>` writes only after success and refuses an existing path
  unless `--force` is passed; forced writes replace the file atomically.
  Diagnostics are JSON objects with `ok: false` and `error.code` on stdout.
  Exit status is 0 on success, 1 on an operational failure and 2 on invalid
  command-line usage.

APPLY:
  `--commands` is a JSON array of canonical DocumentStore commands, or
  `{\"commands\": [...], \"base_revision\": N}`. The list is applied as one
  atomic `batch` command at `--base-revision` (default 0, or the envelope
  value). Any failure leaves the input and any output path unchanged.
";

const EXIT_OK: i32 = 0;
const EXIT_FAILURE: i32 = 1;
const EXIT_USAGE: i32 = 2;

/// A machine-readable diagnostic and its process exit code.
#[derive(Debug)]
struct CliFailure {
    error: Value,
    exit_code: i32,
    envelope: Option<Value>,
}

impl CliFailure {
    fn usage(message: impl Into<String>) -> Self {
        Self {
            error: json!({
                "code": "invalid_argument",
                "message": message.into(),
            }),
            exit_code: EXIT_USAGE,
            envelope: None,
        }
    }

    fn operation(error: Value) -> Self {
        Self {
            error,
            exit_code: EXIT_FAILURE,
            envelope: None,
        }
    }

    fn envelope(envelope: Value) -> Self {
        Self {
            error: Value::Null,
            exit_code: EXIT_FAILURE,
            envelope: Some(envelope),
        }
    }

    fn io_error(message: impl Into<String>) -> Self {
        Self::operation(json!({
            "code": "io_error",
            "message": message.into(),
        }))
    }

    fn parse_error(message: impl Into<String>) -> Self {
        Self::operation(json!({
            "code": "parse_error",
            "message": message.into(),
        }))
    }

    fn command(error: CommandError) -> Self {
        Self::operation(serde_json::to_value(error).expect("command error serializes"))
    }

    fn sample(error: &SampleError) -> Self {
        let mut body = serde_json::to_value(error).expect("sample error serializes");
        if let Some(object) = body.as_object_mut() {
            object.insert("code".into(), Value::String("sample_error".into()));
            object.insert("message".into(), Value::String(error.to_string()));
        }
        Self::operation(body)
    }

    fn contract(error: ContractError) -> Self {
        match error {
            ContractError::RonParse(_) | ContractError::JsonParse(_) => {
                Self::parse_error(error.to_string())
            }
            ContractError::Validation(validation) => {
                Self::operation(validation_diagnostic(&validation))
            }
            ContractError::RonSerialize(_) | ContractError::JsonSerialize(_) => {
                Self::operation(json!({
                    "code": "invalid_document",
                    "message": error.to_string(),
                    "variant": "Serialization",
                }))
            }
        }
    }

    fn as_json(&self) -> Value {
        self.envelope.clone().unwrap_or_else(|| {
            json!({
                "ok": false,
                "error": self.error,
            })
        })
    }
}

fn validation_variant(error: &ValidationError) -> &'static str {
    match error {
        ValidationError::UnsupportedVersion { .. } => "UnsupportedVersion",
        ValidationError::InvalidId { .. } => "InvalidId",
        ValidationError::DuplicateId { .. } => "DuplicateId",
        ValidationError::InvalidNumber { .. } => "InvalidNumber",
        ValidationError::InvalidValue { .. } => "InvalidValue",
        ValidationError::UnknownReference { .. } => "UnknownReference",
        ValidationError::DuplicateReference { .. } => "DuplicateReference",
        ValidationError::EmptySkeleton => "EmptySkeleton",
        ValidationError::MultipleRoots { .. } => "MultipleRoots",
        ValidationError::SelfParent { .. } => "SelfParent",
        ValidationError::HierarchyCycle { .. } => "HierarchyCycle",
        ValidationError::EmptyCollection { .. } => "EmptyCollection",
        ValidationError::InvalidKeys { .. } => "InvalidKeys",
        ValidationError::VersionRestricted { .. } => "VersionRestricted",
    }
}

fn validation_to_command(error: ValidationError) -> CommandError {
    let variant = validation_variant(&error).to_owned();
    let code = if matches!(error, ValidationError::UnsupportedVersion { .. }) {
        ErrorCode::UnsupportedSchemaVersion
    } else {
        ErrorCode::InvalidDocument
    };
    CommandError {
        code,
        message: format!("{variant}: {error}"),
        expected: None,
        actual: None,
        variant: Some(variant),
    }
}

fn validation_diagnostic(error: &ValidationError) -> Value {
    serde_json::to_value(validation_to_command(error.clone()))
        .expect("validation diagnostic serializes")
}

/// Run the CLI with arguments excluding the program name, returning stdout
/// text and the process exit code.
#[must_use]
pub fn execute(args: &[String]) -> (String, i32) {
    match run(args) {
        Ok(stdout) => (stdout, EXIT_OK),
        Err(failure) => (format!("{}\n", failure.as_json()), failure.exit_code),
    }
}

fn run(args: &[String]) -> Result<String, CliFailure> {
    if args.is_empty() {
        return Err(CliFailure::usage("a command is required; run --help"));
    }
    if args
        .iter()
        .any(|arg| arg == "--help" || arg == "-h" || arg == "help")
    {
        return Ok(USAGE.to_owned());
    }
    if args.iter().any(|arg| arg == "--version" || arg == "-V") {
        return Ok(format!("avengine-animator-cli {VERSION}\n"));
    }

    let command = args[0].as_str();
    let rest = &args[1..];
    match command {
        "validate" => cmd_validate(rest),
        "inspect" => cmd_inspect(rest),
        "sample" => cmd_sample(rest),
        "convert" => cmd_convert(rest),
        "apply" => cmd_apply(rest),
        other => Err(CliFailure::usage(format!("unknown command `{other}`"))),
    }
}

struct ParsedArgs {
    positionals: Vec<String>,
    values: BTreeMap<String, String>,
    flags: BTreeSet<String>,
}

fn parse_args(
    args: &[String],
    value_flags: &[&str],
    bool_flags: &[&str],
) -> Result<ParsedArgs, CliFailure> {
    let mut parsed = ParsedArgs {
        positionals: Vec::new(),
        values: BTreeMap::new(),
        flags: BTreeSet::new(),
    };
    let mut index = 0;
    let mut positional_only = false;
    while index < args.len() {
        let arg = &args[index];
        if positional_only {
            parsed.positionals.push(arg.clone());
            index += 1;
            continue;
        }
        if arg == "--" {
            positional_only = true;
            index += 1;
            continue;
        }
        let Some(body) = arg.strip_prefix("--") else {
            parsed.positionals.push(arg.clone());
            index += 1;
            continue;
        };
        let (name, inline) = match body.split_once('=') {
            Some((name, value)) => (name, Some(value.to_owned())),
            None => (body, None),
        };
        if bool_flags.contains(&name) {
            if inline.is_some() {
                return Err(CliFailure::usage(format!(
                    "`--{name}` does not take a value"
                )));
            }
            if !parsed.flags.insert(name.to_owned()) {
                return Err(CliFailure::usage(format!("`--{name}` was given twice")));
            }
            index += 1;
            continue;
        }
        if !value_flags.contains(&name) {
            return Err(CliFailure::usage(format!("unknown option `--{name}`")));
        }
        if parsed.values.contains_key(name) {
            return Err(CliFailure::usage(format!("`--{name}` was given twice")));
        }
        let value = match inline {
            Some(value) => {
                index += 1;
                value
            }
            None => {
                let Some(value) = args.get(index + 1) else {
                    return Err(CliFailure::usage(format!("`--{name}` requires a value")));
                };
                index += 2;
                value.clone()
            }
        };
        parsed.values.insert(name.to_owned(), value);
    }
    Ok(parsed)
}

fn require_positionals<'a>(
    parsed: &'a ParsedArgs,
    command: &str,
    count: usize,
) -> Result<&'a [String], CliFailure> {
    if parsed.positionals.len() != count {
        return Err(CliFailure::usage(format!(
            "`{command}` expects exactly {count} path argument(s), got {}",
            parsed.positionals.len()
        )));
    }
    Ok(&parsed.positionals)
}

fn read_text(path: &str) -> Result<String, CliFailure> {
    fs::read_to_string(path)
        .map_err(|error| CliFailure::io_error(format!("cannot read `{path}`: {error}")))
}

fn read_commands_text(path: &str) -> Result<String, CliFailure> {
    if path == "-" {
        let mut text = String::new();
        std::io::stdin()
            .read_to_string(&mut text)
            .map_err(|error| CliFailure::io_error(format!("cannot read stdin: {error}")))?;
        Ok(text)
    } else {
        read_text(path)
    }
}

fn strip_utf8_bom(input: &str) -> &str {
    input.strip_prefix('\u{feff}').unwrap_or(input)
}

fn parse_document(input: &str) -> Result<(AnimDocument, &'static str), CliFailure> {
    let content = strip_utf8_bom(input);
    let trimmed = content.trim_start();
    if trimmed.is_empty() {
        return Err(CliFailure::parse_error("document content is empty"));
    }
    if trimmed.starts_with('{') {
        AnimDocument::from_json(content)
            .map(|document| (document, "json"))
            .map_err(CliFailure::contract)
    } else {
        AnimDocument::from_ron(content)
            .map(|document| (document, "ron"))
            .map_err(CliFailure::contract)
    }
}

fn load_document(path: &str) -> Result<(AnimDocument, &'static str), CliFailure> {
    let text = read_text(path)?;
    parse_document(&text)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum OutputFormat {
    Ron,
    Json,
}

impl OutputFormat {
    fn parse(value: &str, flag: &str) -> Result<Self, CliFailure> {
        match value {
            "ron" => Ok(Self::Ron),
            "json" => Ok(Self::Json),
            other => Err(CliFailure::usage(format!(
                "`--{flag}` must be `ron` or `json`, got `{other}`"
            ))),
        }
    }

    fn render(self, document: &AnimDocument) -> Result<String, CliFailure> {
        match self {
            Self::Ron => document.to_ron().map_err(CliFailure::contract),
            Self::Json => document.to_json().map_err(CliFailure::contract),
        }
    }
}

fn with_newline(mut text: String) -> String {
    if !text.ends_with('\n') {
        text.push('\n');
    }
    text
}

fn emit_document(
    output: Option<&str>,
    force: bool,
    document_text: String,
    protected_paths: &[PathBuf],
) -> Result<String, CliFailure> {
    let text = with_newline(document_text);
    if let Some(path) = output {
        write_output_file(path, &text, force, protected_paths)?;
        Ok(String::new())
    } else {
        Ok(text)
    }
}

fn paths_refer_to_same_file(left: &Path, right: &Path) -> bool {
    if let (Ok(left_canonical), Ok(right_canonical)) =
        (fs::canonicalize(left), fs::canonicalize(right))
    {
        if left_canonical == right_canonical {
            return true;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(left_metadata), Ok(right_metadata)) = (fs::metadata(left), fs::metadata(right)) {
            if left_metadata.dev() == right_metadata.dev()
                && left_metadata.ino() == right_metadata.ino()
            {
                return true;
            }
        }
    }
    false
}

fn write_output_file(
    path: &str,
    text: &str,
    force: bool,
    protected_paths: &[PathBuf],
) -> Result<(), CliFailure> {
    let target = PathBuf::from(path);
    if target.exists() && !force {
        return Err(CliFailure::operation(json!({
            "code": "output_exists",
            "message": format!("output `{path}` already exists; pass --force to replace it"),
        })));
    }
    for protected in protected_paths {
        if paths_refer_to_same_file(&target, protected) {
            return Err(CliFailure::operation(json!({
                "code": "output_protected",
                "message": format!(
                    "output `{path}` refers to protected path `{}`; refusing to overwrite an input document or commands file",
                    protected.display()
                ),
            })));
        }
    }
    if !force {
        let mut file = match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err(CliFailure::operation(json!({
                    "code": "output_exists",
                    "message": format!("output `{path}` already exists; pass --force to replace it"),
                })));
            }
            Err(error) => {
                return Err(CliFailure::io_error(format!(
                    "cannot create `{path}`: {error}"
                )));
            }
        };
        if let Err(error) = file
            .write_all(text.as_bytes())
            .and_then(|()| file.sync_all())
        {
            let _ = fs::remove_file(&target);
            return Err(CliFailure::io_error(format!(
                "cannot write `{path}`: {error}"
            )));
        }
        return Ok(());
    }

    let parent = target.parent().unwrap_or_else(|| Path::new(""));
    let file_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("document");
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos());
    let temp_path = parent.join(format!(".{file_name}.tmp-{}-{unique}", std::process::id()));
    let result = (|| -> Result<(), std::io::Error> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp_path, &target)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp_path);
        return Err(CliFailure::io_error(format!(
            "cannot write `{path}`: {error}"
        )));
    }
    Ok(())
}

fn summarize(document: &AnimDocument) -> Value {
    json!({
        "schema_version": document.schema_version,
        "name": document.name,
        "pixels_per_unit": document.units.pixels_per_unit,
        "default_skin": document.default_skin.to_string(),
        "node_count": document.skeleton.nodes.len(),
        "slot_count": document.slots.len(),
        "skin_count": document.skins.len(),
        "clip_count": document.clips.len(),
        "pose_count": document.poses.len(),
        "layer_count": document.layers.len(),
        "mask_count": document.masks.len(),
        "constraint_count": document.constraints.len(),
        "node_ids": document
            .skeleton
            .nodes
            .iter()
            .map(|node| node.id.to_string())
            .collect::<Vec<_>>(),
        "clip_ids": document
            .clips
            .iter()
            .map(|clip| clip.id.to_string())
            .collect::<Vec<_>>(),
    })
}

fn cmd_validate(args: &[String]) -> Result<String, CliFailure> {
    let parsed = parse_args(args, &[], &[])?;
    if parsed.positionals.is_empty() {
        return Err(CliFailure::usage(
            "`validate` expects at least one path argument",
        ));
    }
    let mut results = Vec::with_capacity(parsed.positionals.len());
    let mut all_ok = true;
    for path in &parsed.positionals {
        let entry = match load_document(path) {
            Ok((document, format)) => json!({
                "path": path,
                "ok": true,
                "format": format,
                "schema_version": document.schema_version,
                "name": document.name,
            }),
            Err(failure) => {
                all_ok = false;
                json!({
                    "path": path,
                    "ok": false,
                    "error": failure.error,
                })
            }
        };
        results.push(entry);
    }
    let envelope = json!({
        "ok": all_ok,
        "results": results,
    });
    if all_ok {
        Ok(format!(
            "{}\n",
            serde_json::to_string(&envelope).expect("validate envelope serializes")
        ))
    } else {
        Err(CliFailure::envelope(envelope))
    }
}

fn cmd_inspect(args: &[String]) -> Result<String, CliFailure> {
    let parsed = parse_args(args, &[], &[])?;
    let paths = require_positionals(&parsed, "inspect", 1)?;
    let (document, format) = load_document(&paths[0])?;
    let envelope = json!({
        "ok": true,
        "format": format,
        "revision": 0,
        "summary": summarize(&document),
    });
    Ok(format!(
        "{}\n",
        serde_json::to_string(&envelope).expect("inspect envelope serializes")
    ))
}

fn cmd_sample(args: &[String]) -> Result<String, CliFailure> {
    let parsed = parse_args(args, &["skin", "time", "clip", "pose"], &[])?;
    let paths = require_positionals(&parsed, "sample", 1)?;
    let skin = parsed
        .values
        .get("skin")
        .ok_or_else(|| CliFailure::usage("`sample` requires `--skin <id>`"))?;
    let time_text = parsed
        .values
        .get("time")
        .ok_or_else(|| CliFailure::usage("`sample` requires `--time <seconds>`"))?;
    let time_s = time_text
        .parse::<f64>()
        .map_err(|error| CliFailure::usage(format!("`--time` must be a number: {error}")))?;
    let (document, format) = load_document(&paths[0])?;
    let request = SampleRequest {
        clip: parsed.values.get("clip").map(|clip| clip.as_str().into()),
        pose: parsed.values.get("pose").map(|pose| pose.as_str().into()),
        skin: skin.as_str().into(),
        time_s,
    };
    let result = sample(&document, &request).map_err(|error| CliFailure::sample(&error))?;
    let envelope = json!({
        "ok": true,
        "format": format,
        "revision": 0,
        "sample": result,
    });
    Ok(format!(
        "{}\n",
        serde_json::to_string(&envelope).expect("sample envelope serializes")
    ))
}

fn cmd_convert(args: &[String]) -> Result<String, CliFailure> {
    let parsed = parse_args(args, &["to", "format", "output"], &["force"])?;
    let paths = require_positionals(&parsed, "convert", 1)?;
    if parsed.values.contains_key("to") && parsed.values.contains_key("format") {
        return Err(CliFailure::usage(
            "pass either `--to` or `--format`, not both",
        ));
    }
    let target_text = parsed
        .values
        .get("to")
        .or_else(|| parsed.values.get("format"));
    let format = match target_text {
        Some(value) => OutputFormat::parse(value, "to")?,
        None => OutputFormat::Json,
    };
    let (document, _input_format) = load_document(&paths[0])?;
    let rendered = format.render(&document)?;
    let protected_paths = [PathBuf::from(&paths[0])];
    emit_document(
        parsed.values.get("output").map(String::as_str),
        parsed.flags.contains("force"),
        rendered,
        &protected_paths,
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CommandEnvelope {
    commands: Vec<Command>,
    #[serde(default)]
    base_revision: Option<u64>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum CommandFile {
    List(Vec<Command>),
    Envelope(CommandEnvelope),
}

fn cmd_apply(args: &[String]) -> Result<String, CliFailure> {
    let parsed = parse_args(
        args,
        &["commands", "base-revision", "format", "to", "output"],
        &["force"],
    )?;
    let paths = require_positionals(&parsed, "apply", 1)?;
    let commands_path = parsed
        .values
        .get("commands")
        .ok_or_else(|| CliFailure::usage("`apply` requires `--commands <json-path|->`"))?;
    if parsed.values.contains_key("format") && parsed.values.contains_key("to") {
        return Err(CliFailure::usage(
            "pass either `--format` or `--to`, not both",
        ));
    }
    let target_text = parsed
        .values
        .get("format")
        .or_else(|| parsed.values.get("to"));
    let format = match target_text {
        Some(value) => OutputFormat::parse(value, "format")?,
        None => OutputFormat::Json,
    };
    let cli_base_revision = match parsed.values.get("base-revision") {
        Some(text) => Some(text.parse::<u64>().map_err(|error| {
            CliFailure::usage(format!(
                "`--base-revision` must be a non-negative integer: {error}"
            ))
        })?),
        None => None,
    };

    let commands_text = read_commands_text(commands_path)?;
    let command_file: CommandFile =
        serde_json::from_str(strip_utf8_bom(&commands_text)).map_err(|error| {
            CliFailure::parse_error(format!("parse command list `{commands_path}`: {error}"))
        })?;
    let (commands, envelope_base_revision) = match command_file {
        CommandFile::List(commands) => (commands, None),
        CommandFile::Envelope(envelope) => (envelope.commands, envelope.base_revision),
    };
    let base_revision = cli_base_revision.or(envelope_base_revision).unwrap_or(0);

    let (document, _input_format) = load_document(&paths[0])?;
    let mut store = DocumentStore::new(document)
        .map_err(|error| CliFailure::command(validation_to_command(error)))?;
    store
        .apply(base_revision, Command::Batch { commands })
        .map_err(CliFailure::command)?;
    let rendered = format.render(store.document())?;
    let mut protected_paths = vec![PathBuf::from(&paths[0])];
    if commands_path != "-" {
        protected_paths.push(PathBuf::from(commands_path));
    }
    emit_document(
        parsed.values.get("output").map(String::as_str),
        parsed.flags.contains("force"),
        rendered,
        &protected_paths,
    )
}
