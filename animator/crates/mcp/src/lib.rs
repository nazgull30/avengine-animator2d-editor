//! Standalone local stdio MCP server over the animator document store and
//! runtime sampler.
//!
//! The server speaks JSON-RPC 2.0 newline-delimited MCP on stdin/stdout. It
//! owns exactly one optional [`DocumentStore`] per process, performs no
//! network, filesystem or shell access, and returns canonical
//! `{ ok, revision, ... }` envelopes on every tool call.

mod bridge;

pub use bridge::{
    BRIDGE_AUTH_TIMEOUT, BRIDGE_HANDSHAKE_TIMEOUT, BRIDGE_PROTOCOL, BRIDGE_TOOL_TIMEOUT,
    BRIDGE_WRITE_TIMEOUT, BridgeClient, BridgeConfig, BridgeError, BridgeRuntime,
    MAX_BRIDGE_HANDSHAKE_BYTES, MAX_BRIDGE_MESSAGE_BYTES, MAX_VIDEO_CHUNK_BYTES,
    MAX_VIDEO_EXPORT_BYTES,
};

use std::collections::HashSet;
use std::io::{BufRead, Write};

use avengine_animator_document::{
    Command, CommandError, DocumentStore, ErrorCode, FailureResponse, SuccessResponse,
};
use avengine_animator_runtime::{
    BreathingRequest, ContactWindow, IssueSeverity, JointAngleLimit, MotionDiagnosticsError,
    MotionDiagnosticsReport, MotionDiagnosticsRequest, MotionIssueThresholds, ProceduralError,
    SampleError, SampleRequest, WalkCycleRequest, diagnose_motion, generate_breathing_clip,
    generate_walk_cycle_clip, sample,
};
use avengine_animator_schema::{
    AnimDocument, Clip, ClipId, ContractError, NodeId, PoseId, SkinId, ValidationError,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Server name reported by the MCP `initialize` handshake.
pub const SERVER_NAME: &str = "avengine-animator-mcp";
/// Server version reported by the MCP `initialize` handshake.
pub const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
/// Latest MCP protocol revision understood by this server.
pub const LATEST_PROTOCOL_VERSION: &str = "2025-06-18";
/// Protocol revisions this server can negotiate.
pub const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

const TOOL_NAMES: &[&str] = &[
    "animator_open",
    "animator_inspect",
    "animator_apply",
    "animator_undo",
    "animator_redo",
    "animator_sample",
    "animator_analyze",
    "animator_export",
    "animator_generate",
];

/// Bridge-only preview tool name. Standalone stdio mode never advertises or
/// accepts it.
pub(crate) const PREVIEW_TOOL_NAME: &str = "animator_preview";

/// Bridge-only video export tool name. Standalone stdio mode never advertises
/// or accepts it.
pub(crate) const EXPORT_VIDEO_TOOL_NAME: &str = "animator_export_video";

struct RpcError {
    code: i64,
    message: String,
}

fn rpc_error(code: i64, message: impl Into<String>) -> RpcError {
    RpcError {
        code,
        message: message.into(),
    }
}

struct ToolResult {
    text: String,
    is_error: bool,
}

/// One MCP stdio session holding at most one validated document store, or a
/// browser bridge proxy with no private local store.
#[derive(Default)]
pub struct McpSession {
    store: Option<DocumentStore>,
    bridge: Option<BridgeClient>,
    initialized: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenArgs {
    content: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "snake_case")]
enum InspectMode {
    #[default]
    Summary,
    Snapshot,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InspectArgs {
    #[serde(default)]
    mode: InspectMode,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApplyArgs {
    base_revision: u64,
    #[serde(default)]
    command: Option<Command>,
    #[serde(default)]
    commands: Option<Vec<Command>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionArgs {
    base_revision: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SampleArgs {
    #[serde(default)]
    clip: Option<ClipId>,
    #[serde(default)]
    pose: Option<PoseId>,
    skin: SkinId,
    time_s: f64,
    #[serde(default)]
    nodes: Option<Vec<NodeId>>,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum AnalyzeMode {
    #[default]
    Summary,
    Full,
}

/// Optional runtime motion issue thresholds. The members are exactly the
/// runtime [`MotionIssueThresholds`] names; every limit is opt-in and an
/// absent `thresholds` object keeps the pre-existing measurement-only report.
/// Unknown members are rejected so a misspelled limit cannot be silently
/// ignored.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct MotionThresholdArgs {
    #[serde(default)]
    joint_break_units: Option<f64>,
    #[serde(default)]
    loop_gap_units: Option<f64>,
    #[serde(default)]
    loop_velocity_units_per_s: Option<f64>,
    #[serde(default)]
    speed_units_per_s: Option<f64>,
    #[serde(default)]
    rotation_rad_per_s: Option<f64>,
    #[serde(default)]
    ground_y_units: Option<f64>,
    #[serde(default)]
    ground_nodes: Vec<NodeId>,
}

impl From<MotionThresholdArgs> for MotionIssueThresholds {
    fn from(args: MotionThresholdArgs) -> Self {
        Self {
            joint_break_units: args.joint_break_units,
            loop_gap_units: args.loop_gap_units,
            loop_velocity_units_per_s: args.loop_velocity_units_per_s,
            speed_units_per_s: args.speed_units_per_s,
            rotation_rad_per_s: args.rotation_rad_per_s,
            ground_y_units: args.ground_y_units,
            ground_nodes: args.ground_nodes,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnalyzeArgs {
    clip: ClipId,
    #[serde(default)]
    pose: Option<PoseId>,
    skin: SkinId,
    sample_count: u32,
    #[serde(default)]
    contact_windows: Vec<ContactWindow>,
    #[serde(default)]
    joint_limits: Vec<JointAngleLimit>,
    #[serde(default)]
    thresholds: MotionThresholdArgs,
    #[serde(default)]
    base_revision: Option<f64>,
    #[serde(default)]
    mode: AnalyzeMode,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum ExportFormat {
    Ron,
    #[default]
    Json,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExportArgs {
    #[serde(default)]
    format: ExportFormat,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum GenerateKind {
    Breathing,
    WalkCycle,
}

impl GenerateKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Breathing => "breathing",
            Self::WalkCycle => "walk_cycle",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GenerateArgs {
    base_revision: u64,
    kind: GenerateKind,
    request: Value,
}

#[derive(Serialize)]
struct DocumentSummary {
    schema_version: u32,
    name: String,
    pixels_per_unit: f64,
    default_skin: String,
    node_count: usize,
    slot_count: usize,
    skin_count: usize,
    clip_count: usize,
    pose_count: usize,
    layer_count: usize,
    mask_count: usize,
    constraint_count: usize,
    node_ids: Vec<String>,
    clip_ids: Vec<String>,
}

fn summarize(document: &AnimDocument) -> DocumentSummary {
    DocumentSummary {
        schema_version: document.schema_version,
        name: document.name.clone(),
        pixels_per_unit: document.units.pixels_per_unit,
        default_skin: document.default_skin.to_string(),
        node_count: document.skeleton.nodes.len(),
        slot_count: document.slots.len(),
        skin_count: document.skins.len(),
        clip_count: document.clips.len(),
        pose_count: document.poses.len(),
        layer_count: document.layers.len(),
        mask_count: document.masks.len(),
        constraint_count: document.constraints.len(),
        node_ids: document
            .skeleton
            .nodes
            .iter()
            .map(|node| node.id.to_string())
            .collect(),
        clip_ids: document
            .clips
            .iter()
            .map(|clip| clip.id.to_string())
            .collect(),
    }
}

impl McpSession {
    /// Create an empty session with no loaded document.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Create a bridge-backed session whose `tools/call` requests are proxied
    /// to the sole browser peer. It never creates a private local store.
    #[must_use]
    pub fn new_bridge(client: BridgeClient) -> Self {
        Self {
            store: None,
            bridge: Some(client),
            initialized: false,
        }
    }

    /// Whether this session proxies tool calls to the browser bridge.
    #[must_use]
    pub fn is_bridge(&self) -> bool {
        self.bridge.is_some()
    }

    /// Whether a validated document is currently loaded.
    #[must_use]
    pub fn is_loaded(&self) -> bool {
        self.store.is_some()
    }

    /// Current authoritative revision, or `0` while unloaded.
    #[must_use]
    pub fn revision(&self) -> u64 {
        self.store.as_ref().map_or(0, DocumentStore::revision)
    }

    /// Whether `initialize` and `notifications/initialized` have been seen.
    #[must_use]
    pub fn is_initialized(&self) -> bool {
        self.initialized
    }

    fn current_revision(&self) -> u64 {
        self.revision()
    }

    /// Process one newline-delimited JSON-RPC message and return one compact
    /// JSON response line, or `None` for notifications and blank lines.
    pub fn handle_line(&mut self, line: &str) -> Option<String> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return None;
        }
        let value: Value = match serde_json::from_str(trimmed) {
            Ok(value) => value,
            Err(error) => {
                return Some(error_response(
                    Value::Null,
                    -32700,
                    format!("Parse error: {error}"),
                ));
            }
        };
        let Some(object) = value.as_object() else {
            return Some(error_response(
                Value::Null,
                -32600,
                "Invalid Request: expected a JSON object",
            ));
        };

        let id = object.get("id").cloned();
        if let Some(id_value) = &id {
            if !(id_value.is_string() || id_value.is_number() || id_value.is_null()) {
                return Some(error_response(
                    Value::Null,
                    -32600,
                    "Invalid Request: id must be a string, number or null",
                ));
            }
        }
        let is_notification = id.is_none();
        if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return if is_notification {
                None
            } else {
                Some(error_response(
                    id.unwrap_or(Value::Null),
                    -32600,
                    "Invalid Request: jsonrpc must be \"2.0\"",
                ))
            };
        }
        let Some(method) = object.get("method").and_then(Value::as_str) else {
            return if is_notification {
                None
            } else {
                Some(error_response(
                    id.unwrap_or(Value::Null),
                    -32600,
                    "Invalid Request: method must be a string",
                ))
            };
        };

        if is_notification {
            if method == "notifications/initialized" || method == "initialized" {
                self.initialized = true;
            }
            return None;
        }

        let id_value = id.unwrap_or(Value::Null);
        let params = object.get("params").cloned().unwrap_or(Value::Null);
        match self.dispatch(method, params) {
            Ok(result) => Some(success_response(id_value, result)),
            Err(error) => Some(error_response(id_value, error.code, error.message)),
        }
    }

    fn dispatch(&mut self, method: &str, params: Value) -> Result<Value, RpcError> {
        match method {
            "initialize" => self.initialize(params),
            "ping" => Ok(json!({})),
            "tools/list" => {
                let tools = if self.is_bridge() {
                    bridge_tool_definitions()
                } else {
                    tool_definitions()
                };
                Ok(json!({ "tools": tools }))
            }
            "tools/call" => self.tools_call(params),
            _ => Err(rpc_error(-32601, format!("Method not found: {method}"))),
        }
    }

    fn initialize(&mut self, params: Value) -> Result<Value, RpcError> {
        let object = match params {
            Value::Null => None,
            Value::Object(map) => Some(map),
            _ => {
                return Err(rpc_error(
                    -32602,
                    "Invalid params: initialize params must be an object",
                ));
            }
        };
        let requested = object
            .as_ref()
            .and_then(|map| map.get("protocolVersion"))
            .and_then(Value::as_str);
        let version = requested
            .filter(|requested| SUPPORTED_PROTOCOL_VERSIONS.contains(requested))
            .unwrap_or(LATEST_PROTOCOL_VERSION);
        self.initialized = true;
        Ok(json!({
            "protocolVersion": version,
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": SERVER_NAME, "version": SERVER_VERSION }
        }))
    }

    fn tools_call(&mut self, params: Value) -> Result<Value, RpcError> {
        let Value::Object(object) = params else {
            return Err(rpc_error(
                -32602,
                "Invalid params: tools/call params must be an object",
            ));
        };
        let Some(name) = object.get("name").and_then(Value::as_str) else {
            return Err(rpc_error(
                -32602,
                "Invalid params: tool name is required",
            ));
        };
        let is_known = TOOL_NAMES.contains(&name)
            || (self.is_bridge()
                && (name == PREVIEW_TOOL_NAME || name == EXPORT_VIDEO_TOOL_NAME));
        if !is_known {
            return Err(rpc_error(-32602, format!("Unknown tool: {name}")));
        }
        let arguments = match object.get("arguments").cloned() {
            None | Some(Value::Null) => json!({}),
            Some(value @ Value::Object(_)) => value,
            Some(_) => {
                return Err(rpc_error(
                    -32602,
                    "Invalid params: arguments must be an object",
                ));
            }
        };
        if let Some(bridge) = self.bridge.clone() {
            return bridge
                .request(name, &arguments)
                .map_err(|error| rpc_error(-32603, error.to_string()));
        }
        let outcome = self.call_tool(name, &arguments);
        Ok(json!({
            "content": [ { "type": "text", "text": outcome.text } ],
            "isError": outcome.is_error
        }))
    }

    fn call_tool(&mut self, name: &str, args: &Value) -> ToolResult {
        match name {
            "animator_open" => self.tool_open(args),
            "animator_inspect" => self.tool_inspect(args),
            "animator_apply" => self.tool_apply(args),
            "animator_undo" => self.tool_undo(args),
            "animator_redo" => self.tool_redo(args),
            "animator_sample" => self.tool_sample(args),
            "animator_analyze" => self.tool_analyze(args),
            "animator_export" => self.tool_export(args),
            "animator_generate" => self.tool_generate(args),
            _ => unreachable!("tool name validated before dispatch"),
        }
    }

    fn tool_open(&mut self, args: &Value) -> ToolResult {
        let revision = self.current_revision();
        let args: OpenArgs = match parse_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        match parse_document_by_content(&args.content) {
            Ok((document, format)) => match DocumentStore::new(document) {
                Ok(store) => {
                    let summary = summarize(store.document());
                    self.store = Some(store);
                    ToolResult {
                        text: json!({
                            "ok": true,
                            "revision": 0,
                            "format": format,
                            "summary": summary
                        })
                        .to_string(),
                        is_error: false,
                    }
                }
                Err(error) => command_failure(revision, validation_to_command(error)),
            },
            Err(error) => command_failure(revision, contract_to_command(error)),
        }
    }

    fn tool_inspect(&mut self, args: &Value) -> ToolResult {
        if self.store.is_none() {
            return not_loaded();
        }
        let revision = self.current_revision();
        let args: InspectArgs = match parse_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        let store = self.store.as_ref().expect("loaded store checked above");
        let value = match args.mode {
            InspectMode::Summary => json!({
                "ok": true,
                "revision": store.revision(),
                "summary": summarize(store.document())
            }),
            InspectMode::Snapshot => json!({
                "ok": true,
                "revision": store.revision(),
                "document": store.document()
            }),
        };
        ToolResult {
            text: value.to_string(),
            is_error: false,
        }
    }

    fn tool_apply(&mut self, args: &Value) -> ToolResult {
        if self.store.is_none() {
            return not_loaded();
        }
        let revision = self.current_revision();
        let args: ApplyArgs = match parse_apply_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        let command = match (args.command, args.commands) {
            (Some(command), None) => command,
            (None, Some(commands)) => Command::Batch { commands },
            (Some(_), Some(_)) => {
                return command_failure(
                    revision,
                    simple_error(
                        ErrorCode::InvalidArgument,
                        "provide either command or commands, not both",
                    ),
                );
            }
            (None, None) => {
                return command_failure(
                    revision,
                    simple_error(
                        ErrorCode::InvalidArgument,
                        "command or commands is required",
                    ),
                );
            }
        };
        let store = self.store.as_mut().expect("loaded store checked above");
        let outcome = store.apply(args.base_revision, command);
        match outcome {
            Ok(revision) => command_success(revision),
            Err(error) => command_failure(store.revision(), error),
        }
    }

    fn tool_undo(&mut self, args: &Value) -> ToolResult {
        if self.store.is_none() {
            return not_loaded();
        }
        let revision = self.current_revision();
        let args: RevisionArgs = match parse_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        let store = self.store.as_mut().expect("loaded store checked above");
        let outcome = store.undo(args.base_revision);
        match outcome {
            Ok(revision) => command_success(revision),
            Err(error) => command_failure(store.revision(), error),
        }
    }

    fn tool_redo(&mut self, args: &Value) -> ToolResult {
        if self.store.is_none() {
            return not_loaded();
        }
        let revision = self.current_revision();
        let args: RevisionArgs = match parse_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        let store = self.store.as_mut().expect("loaded store checked above");
        let outcome = store.redo(args.base_revision);
        match outcome {
            Ok(revision) => command_success(revision),
            Err(error) => command_failure(store.revision(), error),
        }
    }

    fn tool_sample(&mut self, args: &Value) -> ToolResult {
        if self.store.is_none() {
            return not_loaded();
        }
        let revision = self.current_revision();
        let args: SampleArgs = match parse_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        let store = self.store.as_ref().expect("loaded store checked above");
        let request = SampleRequest {
            clip: args.clip,
            pose: args.pose,
            skin: args.skin,
            time_s: args.time_s,
        };
        match sample(store.document(), &request) {
            Ok(mut result) => {
                if let Some(filter) = args.nodes.as_ref() {
                    {
                        let available: HashSet<&str> = result
                            .nodes
                            .iter()
                            .map(|node| node.id.as_str())
                            .collect();
                        for node in filter {
                            if !available.contains(node.as_str()) {
                                return command_failure(
                                    revision,
                                    CommandError {
                                        code: ErrorCode::UnknownId,
                                        message: format!("unknown node {node}"),
                                        expected: None,
                                        actual: None,
                                        variant: None,
                                    },
                                );
                            }
                        }
                    }
                    let selected: HashSet<&str> =
                        filter.iter().map(NodeId::as_str).collect();
                    result
                        .nodes
                        .retain(|node| selected.contains(node.id.as_str()));
                }
                ToolResult {
                    text: json!({
                        "ok": true,
                        "revision": revision,
                        "sample": result
                    })
                    .to_string(),
                    is_error: false,
                }
            }
            Err(error) => sample_failure(revision, &error),
        }
    }

    fn tool_analyze(&mut self, args: &Value) -> ToolResult {
        if self.store.is_none() {
            return not_loaded();
        }
        let revision = self.current_revision();
        let args: AnalyzeArgs = match parse_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        if let Some(base_revision) = args.base_revision {
            if let Err(result) = check_read_base_revision(base_revision, revision) {
                return result;
            }
        }
        let store = self.store.as_ref().expect("loaded store checked above");
        let request = MotionDiagnosticsRequest {
            clip: args.clip,
            pose: args.pose,
            skin: args.skin,
            sample_count: args.sample_count,
            contact_windows: args.contact_windows,
            joint_limits: args.joint_limits,
            thresholds: args.thresholds.into(),
        };
        match diagnose_motion(store.document(), &request) {
            Ok(report) => {
                let value = match args.mode {
                    AnalyzeMode::Summary => json!({
                        "ok": true,
                        "revision": revision,
                        "summary": analyze_summary(&report)
                    }),
                    AnalyzeMode::Full => json!({
                        "ok": true,
                        "revision": revision,
                        "report": report
                    }),
                };
                ToolResult {
                    text: value.to_string(),
                    is_error: false,
                }
            }
            Err(error) => motion_failure(revision, &error),
        }
    }

    fn tool_export(&mut self, args: &Value) -> ToolResult {
        if self.store.is_none() {
            return not_loaded();
        }
        let revision = self.current_revision();
        let args: ExportArgs = match parse_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        let store = self.store.as_ref().expect("loaded store checked above");
        let exported = match args.format {
            ExportFormat::Ron => store.document().to_ron().map(|text| ("ron", text)),
            ExportFormat::Json => store.document().to_json().map(|text| ("json", text)),
        };
        match exported {
            Ok((format, document)) => ToolResult {
                text: json!({
                    "ok": true,
                    "revision": store.revision(),
                    "format": format,
                    "document": document
                })
                .to_string(),
                is_error: false,
            },
            Err(error) => command_failure(store.revision(), contract_to_command(error)),
        }
    }

    fn tool_generate(&mut self, args: &Value) -> ToolResult {
        if self.store.is_none() {
            return not_loaded();
        }
        let revision = self.current_revision();
        let args: GenerateArgs = match parse_args(args, revision) {
            Ok(args) => args,
            Err(result) => return result,
        };
        if args.base_revision != revision {
            return command_failure(
                revision,
                CommandError {
                    code: ErrorCode::StaleRevision,
                    message: format!(
                        "base_revision {} does not match current revision {revision}",
                        args.base_revision
                    ),
                    expected: Some(args.base_revision),
                    actual: Some(revision),
                    variant: None,
                },
            );
        }
        let store = self.store.as_mut().expect("loaded store checked above");
        let clip = match args.kind {
            GenerateKind::Breathing => {
                match parse_generate_request::<BreathingRequest>(args.kind, &args.request, revision)
                {
                    Ok(request) => generate_breathing_clip(store.document(), &request),
                    Err(result) => return result,
                }
            }
            GenerateKind::WalkCycle => {
                match parse_generate_request::<WalkCycleRequest>(args.kind, &args.request, revision)
                {
                    Ok(request) => generate_walk_cycle_clip(store.document(), &request),
                    Err(result) => return result,
                }
            }
        };
        let clip = match clip {
            Ok(clip) => clip,
            Err(error) => return procedural_failure(revision, &error),
        };
        let mut next = store.document().clone();
        next.clips.push(clip.clone());
        match store.apply(
            args.base_revision,
            Command::ReplaceDocument { document: next },
        ) {
            Ok(revision) => ToolResult {
                text: generate_summary(args.kind, &clip, revision).to_string(),
                is_error: false,
            },
            Err(error) => command_failure(store.revision(), error),
        }
    }
}

fn parse_generate_request<T: for<'de> Deserialize<'de>>(
    kind: GenerateKind,
    request: &Value,
    revision: u64,
) -> Result<T, ToolResult> {
    serde_json::from_value(request.clone()).map_err(|error| {
        command_failure(
            revision,
            simple_error(
                ErrorCode::ParseError,
                format!("parse {} request: {error}", kind.as_str()),
            ),
        )
    })
}

fn procedural_failure(revision: u64, error: &ProceduralError) -> ToolResult {
    let mut body = serde_json::to_value(error).expect("procedural error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), Value::String("procedural_error".into()));
        object.insert("message".into(), Value::String(error.to_string()));
    }
    ToolResult {
        text: json!({ "ok": false, "revision": revision, "error": body }).to_string(),
        is_error: true,
    }
}

fn generate_summary(kind: GenerateKind, clip: &Clip, revision: u64) -> Value {
    let node_ids = clip
        .transform_tracks
        .iter()
        .map(|track| track.node.to_string())
        .collect::<Vec<_>>();
    let track_count = clip.transform_tracks.len();
    let key_count = clip
        .transform_tracks
        .iter()
        .map(|track| track.translation.len() + track.rotation.len() + track.scale.len())
        .sum::<usize>();
    json!({
        "ok": true,
        "revision": revision,
        "clip": clip.id.to_string(),
        "kind": kind.as_str(),
        "name": clip.name,
        "duration_s": clip.duration_s,
        "looping": clip.looping,
        "node_ids": node_ids,
        "track_count": track_count,
        "key_count": key_count
    })
}

fn parse_document_by_content(input: &str) -> Result<(AnimDocument, &'static str), ContractError> {
    let trimmed = input.trim_start();
    if trimmed.is_empty() {
        return Err(ContractError::JsonParse(
            "document content is empty".to_owned(),
        ));
    }
    if trimmed.starts_with('{') {
        AnimDocument::from_json(input).map(|document| (document, "json"))
    } else {
        AnimDocument::from_ron(input).map(|document| (document, "ron"))
    }
}

fn parse_args<T: for<'de> Deserialize<'de>>(args: &Value, revision: u64) -> Result<T, ToolResult> {
    serde_json::from_value(args.clone()).map_err(|error| {
        command_failure(
            revision,
            simple_error(ErrorCode::ParseError, format!("parse arguments: {error}")),
        )
    })
}

/// Deserialize `animator_apply` arguments, naming the failing command when the
/// declared `type`/`kind` tags can be read. Serde alone reports only the inner
/// field (`missing field `source``), which is not actionable for an agent that
/// sent several commands. Only the declared tags are echoed, bounded in length,
/// and a long tag is redacted from the serde text too, so no payload is
/// repeated back.
fn parse_apply_args(args: &Value, revision: u64) -> Result<ApplyArgs, ToolResult> {
    serde_json::from_value::<ApplyArgs>(args.clone()).map_err(|error| {
        let (context, redactions) = apply_command_context(args);
        let mut detail = error.to_string();
        for raw in &redactions {
            detail = detail.replace(raw, &format!("{}...", short_tag(raw)));
        }
        command_failure(
            revision,
            simple_error(
                ErrorCode::ParseError,
                bounded_message(format!("parse arguments: {context}{detail}")),
            ),
        )
    })
}

/// `commands[1] type `add_constraint` kind `copy_transform`: ` for the first
/// command entry that does not deserialize, plus the raw tags that must be
/// redacted from the serde text. Reuses the command serde shape instead of a
/// second validator.
fn apply_command_context(args: &Value) -> (String, Vec<String>) {
    let entry = match args.get("commands") {
        Some(Value::Array(commands)) => commands
            .iter()
            .enumerate()
            .map(|(index, command)| (format!("commands[{index}]"), command))
            .find(|(_, command)| serde_json::from_value::<Command>((*command).clone()).is_err()),
        _ => args
            .get("command")
            .map(|command| ("command".to_owned(), command))
            .filter(|(_, command)| serde_json::from_value::<Command>((*command).clone()).is_err()),
    };
    let Some((label, command)) = entry else {
        return (String::new(), Vec::new());
    };
    let mut context = label;
    let mut redactions = Vec::new();
    for (field, tag) in [
        ("type", command.get("type").and_then(Value::as_str)),
        (
            "kind",
            command
                .get("kind")
                .and_then(|kind| kind.get("kind"))
                .and_then(Value::as_str),
        ),
    ] {
        let Some(tag) = tag else { continue };
        context.push_str(&format!(" {field} `{}`", short_tag(tag)));
        if tag.chars().count() > SHORT_TAG_CHARS {
            redactions.push(tag.to_owned());
        }
    }
    context.push_str(": ");
    (context, redactions)
}

const SHORT_TAG_CHARS: usize = 32;

/// Bound a declared tag echoed in an error message so a hostile value cannot
/// smuggle a payload into the response.
fn short_tag(tag: &str) -> String {
    let mut text: String = tag.chars().take(SHORT_TAG_CHARS).collect();
    if tag.chars().count() > SHORT_TAG_CHARS {
        text.push_str("...");
    }
    text
}

/// Keep a diagnostic readable and bounded; parse errors never carry a payload.
fn bounded_message(message: String) -> String {
    const MAX: usize = 512;
    if message.chars().count() <= MAX {
        return message;
    }
    let mut text: String = message.chars().take(MAX).collect();
    text.push_str("...");
    text
}

fn simple_error(code: ErrorCode, message: impl Into<String>) -> CommandError {
    CommandError {
        code,
        message: message.into(),
        expected: None,
        actual: None,
        variant: None,
    }
}

fn not_loaded() -> ToolResult {
    command_failure(
        0,
        simple_error(ErrorCode::NotLoaded, "no document is loaded"),
    )
}

fn command_success(revision: u64) -> ToolResult {
    let envelope = SuccessResponse {
        ok: true,
        revision,
    };
    ToolResult {
        text: serde_json::to_string(&envelope).expect("success envelope serializes"),
        is_error: false,
    }
}

fn command_failure(revision: u64, error: CommandError) -> ToolResult {
    let envelope = FailureResponse {
        ok: false,
        revision,
        error,
    };
    ToolResult {
        text: serde_json::to_string(&envelope).expect("failure envelope serializes"),
        is_error: true,
    }
}

fn sample_failure(revision: u64, error: &SampleError) -> ToolResult {
    let mut body = serde_json::to_value(error).expect("sample error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), Value::String("sample_error".into()));
        object.insert("message".into(), Value::String(error.to_string()));
    }
    ToolResult {
        text: json!({
            "ok": false,
            "revision": revision,
            "error": body
        })
        .to_string(),
        is_error: true,
    }
}

const MAX_JS_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

fn check_read_base_revision(base_revision: f64, revision: u64) -> Result<(), ToolResult> {
    if !base_revision.is_finite()
        || base_revision < 0.0
        || base_revision.fract() != 0.0
        || base_revision > MAX_JS_SAFE_INTEGER
    {
        return Err(command_failure(
            revision,
            simple_error(
                ErrorCode::InvalidArgument,
                "base_revision must be a non-negative safe integer",
            ),
        ));
    }
    let expected = base_revision as u64;
    if expected == revision {
        return Ok(());
    }
    Err(command_failure(
        revision,
        CommandError {
            code: ErrorCode::StaleRevision,
            message: format!(
                "base_revision {expected} does not match current revision {revision}"
            ),
            expected: Some(expected),
            actual: Some(revision),
            variant: None,
        },
    ))
}

fn motion_failure(revision: u64, error: &MotionDiagnosticsError) -> ToolResult {
    let mut body = serde_json::to_value(error).expect("motion error serializes");
    if let Some(object) = body.as_object_mut() {
        object.insert("code".into(), Value::String("motion_error".into()));
        object.insert("message".into(), Value::String(error.to_string()));
    }
    ToolResult {
        text: json!({
            "ok": false,
            "revision": revision,
            "error": body
        })
        .to_string(),
        is_error: true,
    }
}

fn analyze_summary(report: &MotionDiagnosticsReport) -> Value {
    let mut velocity_peak = None;
    let mut acceleration_peak = None;
    let mut max_loop_gap = None;
    for node in &report.nodes {
        if velocity_peak.map_or(true, |best: &avengine_animator_runtime::NodeMotionDiagnostic| {
            node.velocity_peak_units_per_s > best.velocity_peak_units_per_s
        }) {
            velocity_peak = Some(node);
        }
        if acceleration_peak.map_or(true, |best: &avengine_animator_runtime::NodeMotionDiagnostic| {
            node.acceleration_peak_units_per_s2 > best.acceleration_peak_units_per_s2
        }) {
            acceleration_peak = Some(node);
        }
        if let Some(gap) = node.loop_gap.as_ref() {
            if max_loop_gap.map_or(true, |best: (&avengine_animator_runtime::NodeMotionDiagnostic, &avengine_animator_runtime::LoopPoseGap)| {
                gap.world_translation_units > best.1.world_translation_units
            }) {
                max_loop_gap = Some((node, gap));
            }
        }
    }
    let mut max_contact_slide = None;
    for contact in &report.contacts {
        if max_contact_slide.map_or(true, |best: &avengine_animator_runtime::ContactSlidingDiagnostic| {
            contact.max_slide_units > best.max_slide_units
        }) {
            max_contact_slide = Some(contact);
        }
    }
    let mut max_joint_deviation = None;
    for limit in &report.joint_limits {
        if max_joint_deviation.map_or(true, |best: &avengine_animator_runtime::JointLimitDiagnostic| {
            limit.max_deviation_rad > best.max_deviation_rad
        }) {
            max_joint_deviation = Some(limit);
        }
    }
    let loop_gap_count = report
        .nodes
        .iter()
        .filter(|node| node.loop_gap.is_some())
        .count();
    let contact_exceeded_count = report
        .contacts
        .iter()
        .filter(|contact| contact.exceeds_tolerance == Some(true))
        .count();
    let joint_limit_violated_count = report
        .joint_limits
        .iter()
        .filter(|limit| limit.violated)
        .count();
    let issue_error_count = report
        .issues
        .iter()
        .filter(|issue| issue.severity == IssueSeverity::Error)
        .count();
    let issue_warning_count = report.issues.len() - issue_error_count;
    json!({
        "clip": report.clip.to_string(),
        "looping": report.looping,
        "duration_s": report.duration_s,
        "sample_count": report.sample_count,
        "sample_dt_s": report.sample_dt_s,
        "samples_evaluated": report.samples_evaluated,
        "node_count": report.nodes.len(),
        "velocity_peak": velocity_peak.map(|node| json!({
            "node": node.node.to_string(),
            "units_per_s": node.velocity_peak_units_per_s,
            "time_s": node.velocity_peak_time_s
        })),
        "acceleration_peak": acceleration_peak.map(|node| json!({
            "node": node.node.to_string(),
            "units_per_s2": node.acceleration_peak_units_per_s2,
            "time_s": node.acceleration_peak_time_s
        })),
        "loop_gap_count": loop_gap_count,
        "max_loop_gap": max_loop_gap.map(|(node, gap)| json!({
            "node": node.node.to_string(),
            "world_translation_units": gap.world_translation_units,
            "world_rotation_rad": gap.world_rotation_rad,
            "world_scale": gap.world_scale
        })),
        "contact_count": report.contacts.len(),
        "contact_exceeded_count": contact_exceeded_count,
        "max_contact_slide": max_contact_slide.map(|contact| json!({
            "node": contact.node.to_string(),
            "window_index": contact.window_index,
            "max_slide_units": contact.max_slide_units,
            "exceeds_tolerance": contact.exceeds_tolerance
        })),
        "joint_limit_count": report.joint_limits.len(),
        "joint_limit_violated_count": joint_limit_violated_count,
        "max_joint_deviation": max_joint_deviation.map(|limit| json!({
            "node": limit.node.to_string(),
            "max_deviation_rad": limit.max_deviation_rad,
            "violated": limit.violated
        })),
        "issue_count": report.issues.len(),
        "issue_error_count": issue_error_count,
        "issue_warning_count": issue_warning_count,
        "issues_truncated": report.truncated
    })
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

fn contract_to_command(error: ContractError) -> CommandError {
    match error {
        ContractError::RonParse(_) | ContractError::JsonParse(_) => simple_error(
            ErrorCode::ParseError,
            error.to_string(),
        ),
        ContractError::Validation(validation) => validation_to_command(validation),
        ContractError::RonSerialize(_) | ContractError::JsonSerialize(_) => CommandError {
            code: ErrorCode::InvalidDocument,
            message: error.to_string(),
            expected: None,
            actual: None,
            variant: Some("Serialization".to_owned()),
        },
    }
}

fn vec2_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "x": { "type": "number" },
            "y": { "type": "number" }
        },
        "required": ["x", "y"],
        "additionalProperties": false
    })
}

/// Shared `$defs` for `animator_apply`, so `command`, the nested `batch`
/// commands and the eight constraint `kind` payloads are advertised once and
/// referenced by `$ref` instead of being duplicated per variant.
///
/// The shapes mirror the document/schema serde types: declared field names,
/// required/optional fields with their defaults, and the value limits the
/// document crate actually enforces. `replace_document` keeps an opaque
/// object because the complete document schema is far larger than an agent
/// description is worth.
fn apply_definitions() -> Value {
    let vec2 = json!({ "$ref": "#/$defs/vec2" });
    let node = json!({ "type": "string" });
    let nullable_vec2 = json!({ "oneOf": [ { "$ref": "#/$defs/vec2" }, { "type": "null" } ] });
    let interpolation = json!({ "$ref": "#/$defs/interpolation" });
    let constraint_kind = json!({ "$ref": "#/$defs/constraint_kind" });
    let channel = json!({ "enum": ["translation", "rotation", "scale"] });

    let k_ik = json!({
        "type": "object",
        "description": "Inverse kinematics over chain, root to tip.",
        "properties": {
            "kind": { "const": "ik" },
            "chain": { "type": "array", "minItems": 1, "items": node },
            "target": node,
            "iterations": { "type": "integer", "minimum": 1, "maximum": 1024 },
            "tolerance": { "type": "number", "exclusiveMinimum": 0 },
            "pole": nullable_vec2
        },
        "required": ["kind", "chain", "target", "iterations", "tolerance", "pole"],
        "additionalProperties": false
    });
    let k_transform = json!({
        "type": "object",
        "properties": {
            "kind": { "const": "transform" },
            "node": node,
            "target": node,
            "translation": { "type": "boolean" },
            "rotation": { "type": "boolean" },
            "scale": { "type": "boolean" },
            "offset": { "$ref": "#/$defs/transform2d" }
        },
        "required": ["kind", "node", "target", "translation", "rotation", "scale", "offset"],
        "additionalProperties": false
    });
    let k_look_at = json!({
        "type": "object",
        "properties": {
            "kind": { "const": "look_at" },
            "node": node,
            "target": vec2,
            "offset_rad": { "type": "number", "default": 0 },
            "max_angle_rad": { "oneOf": [ { "type": "number", "exclusiveMinimum": 0 }, { "type": "null" } ] }
        },
        "required": ["kind", "node", "target", "max_angle_rad"],
        "additionalProperties": false
    });
    let k_rotation_limit = json!({
        "type": "object",
        "properties": {
            "kind": { "const": "rotation_limit" },
            "node": node,
            "min_rad": { "type": "number" },
            "max_rad": { "type": "number" }
        },
        "required": ["kind", "node", "min_rad", "max_rad"],
        "additionalProperties": false
    });
    let k_spring_bone = json!({
        "type": "object",
        "properties": {
            "kind": { "const": "spring_bone" },
            "node": node,
            "stiffness": { "type": "number", "minimum": 0 },
            "damping": { "type": "number", "minimum": 0, "maximum": 1 },
            "gravity": vec2,
            "max_offset": { "type": "number", "exclusiveMinimum": 0 },
            "history": {
                "type": "object",
                "properties": {
                    "capacity": { "type": "integer", "minimum": 1, "maximum": 256 },
                    "samples": { "type": "array", "items": { "type": "object" } }
                },
                "required": ["capacity"],
                "additionalProperties": false
            }
        },
        "required": ["kind", "node", "stiffness", "damping", "gravity", "max_offset", "history"],
        "additionalProperties": false
    });
    let k_foot_lock = json!({
        "type": "object",
        "properties": {
            "kind": { "const": "foot_lock" },
            "node": node,
            "anchor": vec2,
            "windows": {
                "type": "array",
                "minItems": 1,
                "items": {
                    "type": "object",
                    "properties": {
                        "start_s": { "type": "number" },
                        "end_s": { "type": "number" }
                    },
                    "required": ["start_s", "end_s"],
                    "additionalProperties": false
                }
            }
        },
        "required": ["kind", "node", "anchor", "windows"],
        "additionalProperties": false
    });
    let k_two_bone_ik = json!({
        "type": "object",
        "properties": {
            "kind": { "const": "two_bone_ik" },
            "root": node,
            "mid": node,
            "tip": node,
            "target": node,
            "pole": nullable_vec2
        },
        "required": ["kind", "root", "mid", "tip", "target", "pole"],
        "additionalProperties": false
    });
    let k_copy_transform = json!({
        "type": "object",
        "description": "Copy source channels onto target, each scaled by a 0..=1 coefficient.",
        "properties": {
            "kind": { "const": "copy_transform" },
            "source": node,
            "target": node,
            "coefficients": {
                "type": "object",
                "properties": {
                    "translation_x": { "type": "number", "minimum": 0, "maximum": 1, "default": 1 },
                    "translation_y": { "type": "number", "minimum": 0, "maximum": 1, "default": 1 },
                    "rotation": { "type": "number", "minimum": 0, "maximum": 1, "default": 1 },
                    "scale_x": { "type": "number", "minimum": 0, "maximum": 1, "default": 1 },
                    "scale_y": { "type": "number", "minimum": 0, "maximum": 1, "default": 1 }
                },
                "additionalProperties": false
            }
        },
        "required": ["kind", "source", "target"],
        "additionalProperties": false
    });

    let replace_document = json!({
        "type": "object",
        "properties": {
            "type": { "const": "replace_document" },
            "document": { "type": "object", "description": "Complete validated document object; see the document README for its schema." }
        },
        "required": ["type", "document"],
        "additionalProperties": false
    });
    let set_keyframe = json!({
        "type": "object",
        "properties": {
            "type": { "const": "set_keyframe" },
            "clip": node,
            "node": node,
            "channel": channel,
            "time_s": { "type": "number" },
            "value": { "oneOf": [ { "type": "number" }, { "$ref": "#/$defs/vec2" } ] },
            "interpolation": interpolation
        },
        "required": ["type", "clip", "node", "channel", "time_s", "value"],
        "additionalProperties": false
    });
    let move_keyframe = json!({
        "type": "object",
        "properties": {
            "type": { "const": "move_keyframe" },
            "clip": node,
            "node": node,
            "channel": channel,
            "from_time_s": { "type": "number" },
            "to_time_s": { "type": "number" }
        },
        "required": ["type", "clip", "node", "channel", "from_time_s", "to_time_s"],
        "additionalProperties": false
    });
    let remove_keyframe = json!({
        "type": "object",
        "properties": {
            "type": { "const": "remove_keyframe" },
            "clip": node,
            "node": node,
            "channel": channel,
            "time_s": { "type": "number" }
        },
        "required": ["type", "clip", "node", "channel", "time_s"],
        "additionalProperties": false
    });
    let add_constraint = json!({
        "type": "object",
        "properties": {
            "type": { "const": "add_constraint" },
            "id": node,
            "name": { "type": "string", "default": "" },
            "enabled": { "type": "boolean" },
            "blend": { "type": "number", "minimum": 0, "maximum": 1, "default": 1 },
            "kind": constraint_kind
        },
        "required": ["type", "id", "enabled", "kind"],
        "additionalProperties": false
    });
    let update_constraint = json!({
        "type": "object",
        "properties": {
            "type": { "const": "update_constraint" },
            "id": node,
            "name": { "type": "string" },
            "enabled": { "type": "boolean" },
            "blend": { "type": "number", "minimum": 0, "maximum": 1 },
            "kind": constraint_kind
        },
        "required": ["type", "id"],
        "additionalProperties": false
    });
    let move_constraint = json!({
        "type": "object",
        "properties": {
            "type": { "const": "move_constraint" },
            "id": node,
            "direction": { "enum": [-1, 1] }
        },
        "required": ["type", "id", "direction"],
        "additionalProperties": false
    });
    let delete_constraint = json!({
        "type": "object",
        "properties": {
            "type": { "const": "delete_constraint" },
            "id": node
        },
        "required": ["type", "id"],
        "additionalProperties": false
    });
    let set_influence_key = json!({
        "type": "object",
        "properties": {
            "type": { "const": "set_influence_key" },
            "clip": node,
            "constraint": node,
            "time_s": { "type": "number" },
            "value": { "type": "number", "minimum": 0, "maximum": 1 },
            "interpolation": interpolation
        },
        "required": ["type", "clip", "constraint", "time_s", "value"],
        "additionalProperties": false
    });
    let remove_influence_key = json!({
        "type": "object",
        "properties": {
            "type": { "const": "remove_influence_key" },
            "clip": node,
            "constraint": node,
            "time_s": { "type": "number" }
        },
        "required": ["type", "clip", "constraint", "time_s"],
        "additionalProperties": false
    });
    let bake_modifiers = json!({
        "type": "object",
        "properties": {
            "type": { "const": "bake_modifiers" },
            "clip": node,
            "fps": { "type": "integer", "minimum": 1, "maximum": 120 }
        },
        "required": ["type", "clip", "fps"],
        "additionalProperties": false
    });
    let batch = json!({
        "type": "object",
        "description": "Apply commands in order as one atomic revision.",
        "properties": {
            "type": { "const": "batch" },
            "commands": { "type": "array", "items": { "$ref": "#/$defs/command" } }
        },
        "required": ["type", "commands"],
        "additionalProperties": false
    });

    json!({
        "vec2": {
            "type": "object",
            "properties": {
                "x": { "type": "number" },
                "y": { "type": "number" }
            },
            "required": ["x", "y"],
            "additionalProperties": false
        },
        "transform2d": {
            "type": "object",
            "properties": {
                "translation": vec2,
                "rotation_rad": { "type": "number" },
                "scale": vec2
            },
            "required": ["translation", "rotation_rad", "scale"],
            "additionalProperties": false
        },
        "interpolation": {
            "description": "Key segment interpolation; the object defaults to linear when omitted.",
            "oneOf": [
                { "type": "object", "properties": { "mode": { "const": "linear" } }, "required": ["mode"], "additionalProperties": false },
                { "type": "object", "properties": { "mode": { "const": "stepped" } }, "required": ["mode"], "additionalProperties": false },
                {
                    "type": "object",
                    "properties": {
                        "mode": { "const": "cubic_bezier" },
                        "control1": { "$ref": "#/$defs/vec2" },
                        "control2": { "$ref": "#/$defs/vec2" }
                    },
                    "required": ["mode", "control1", "control2"],
                    "additionalProperties": false
                }
            ]
        },
        "constraint_kind": {
            "oneOf": [
                k_ik, k_transform, k_look_at, k_rotation_limit,
                k_spring_bone, k_foot_lock, k_two_bone_ik, k_copy_transform
            ]
        },
        "command": {
            "description": "Canonical command object tagged by type.",
            "oneOf": [
                replace_document, set_keyframe, move_keyframe, remove_keyframe,
                add_constraint, update_constraint, move_constraint, delete_constraint,
                set_influence_key, remove_influence_key, bake_modifiers, batch
            ]
        }
    })
}

fn cubic_easing_schema() -> Value {
    let control = vec2_schema();
    json!({
        "type": "object",
        "description": "Runtime CubicEasing: normalized cubic Bezier control points applied to every authored segment. x must be in 0..=1; y must be finite.",
        "properties": {
            "control1": control.clone(),
            "control2": control
        },
        "required": ["control1", "control2"],
        "additionalProperties": false
    })
}

fn tool_definitions() -> Value {
    let easing = cubic_easing_schema();
    let vec2 = vec2_schema();
    json!([
        {
            "name": "animator_open",
            "description": "Parse and validate animator schema v1 document text (RON or JSON, detected by content), replacing this session's store on success. Returns a compact summary envelope; failures leave the current store untouched.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "content": { "type": "string", "description": "Complete RON or JSON animator document text." }
                },
                "required": ["content"],
                "additionalProperties": false
            }
        },
        {
            "name": "animator_inspect",
            "description": "Inspect the loaded document. mode=summary returns compact counts and ids; mode=snapshot returns the complete revisioned document.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "mode": { "type": "string", "enum": ["summary", "snapshot"], "default": "summary" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "animator_apply",
            "description": "Apply one revisioned command or an atomic batch of commands through DocumentStore. Returns {ok:true,revision} or the canonical {ok:false,revision,error} envelope; a failed batch rolls back completely.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "base_revision": { "type": "integer", "minimum": 0 },
                    "command": { "$ref": "#/$defs/command" },
                    "commands": {
                        "type": "array",
                        "items": { "$ref": "#/$defs/command" },
                        "description": "Shorthand for a single atomic batch command."
                    }
                },
                "required": ["base_revision"],
                "anyOf": [
                    { "required": ["command"] },
                    { "required": ["commands"] }
                ],
                "additionalProperties": false,
                "$defs": apply_definitions()
            }
        },
        {
            "name": "animator_undo",
            "description": "Undo the last accepted mutation when base_revision matches the current revision.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "base_revision": { "type": "integer", "minimum": 0 }
                },
                "required": ["base_revision"],
                "additionalProperties": false
            }
        },
        {
            "name": "animator_redo",
            "description": "Redo the last undone mutation when base_revision matches the current revision.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "base_revision": { "type": "integer", "minimum": 0 }
                },
                "required": ["base_revision"],
                "additionalProperties": false
            }
        },
        {
            "name": "animator_sample",
            "description": "Sample the loaded document at time_s. Optional nodes filters the returned per-node samples while keeping document order.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip": { "type": ["string", "null"] },
                    "pose": { "type": ["string", "null"] },
                    "skin": { "type": "string" },
                    "time_s": { "type": "number" },
                    "nodes": {
                        "type": ["array", "null"],
                        "items": { "type": "string" },
                        "description": "Optional node id filter."
                    }
                },
                "required": ["skin", "time_s"],
                "additionalProperties": false
            }
        },
        {
            "name": "animator_analyze",
            "description": "Run read-only runtime motion diagnostics for a clip. Returns a compact {ok,revision,summary} envelope by default; mode=\"full\" returns the complete runtime report, including the bounded issues list and its truncated flag. The summary carries issue_count, issue_error_count, issue_warning_count and issues_truncated instead of the findings themselves. Every issue limit is opt-in through optional thresholds; without them the report is measurement-only and lists a finding only for an explicit contact tolerance that is exceeded. Optional base_revision guards the store revision; document, revision and history are never changed.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip": { "type": "string" },
                    "pose": { "type": ["string", "null"] },
                    "skin": { "type": "string" },
                    "sample_count": { "type": "integer", "minimum": 3, "maximum": 4096 },
                    "contact_windows": {
                        "type": "array",
                        "items": { "type": "object" },
                        "description": "Explicit world-space contact windows."
                    },
                    "joint_limits": {
                        "type": "array",
                        "items": { "type": "object" },
                        "description": "Optional local joint angle limits."
                    },
                    "thresholds": {
                        "type": "object",
                        "description": "Optional runtime motion issue thresholds; every limit is opt-in and unknown members are rejected. Every limit except ground_y_units must be non-negative; ground_y_units is a signed world Y floor. Omit the object to keep the measurement-only report.",
                        "properties": {
                            "joint_break_units": { "type": ["number", "null"] },
                            "loop_gap_units": { "type": ["number", "null"] },
                            "loop_velocity_units_per_s": { "type": ["number", "null"] },
                            "speed_units_per_s": { "type": ["number", "null"] },
                            "rotation_rad_per_s": { "type": ["number", "null"] },
                            "ground_y_units": {
                                "type": ["number", "null"],
                                "description": "Any finite signed world Y floor in rig units. Y is up, so a floor below the origin is negative; a finite non-negative value keeps the original meaning."
                            },
                            "ground_nodes": {
                                "type": "array",
                                "items": { "type": "string" },
                                "description": "Node ids tested against ground_y_units; requires ground_y_units."
                            }
                        },
                        "additionalProperties": false
                    },
                    "base_revision": { "type": "integer", "minimum": 0 },
                    "mode": { "type": "string", "enum": ["summary", "full"], "default": "summary" }
                },
                "required": ["clip", "skin", "sample_count"],
                "additionalProperties": false
            }
        },
        {
            "name": "animator_export",
            "description": "Export the loaded document as RON or pretty-printed JSON content text inside a revisioned envelope; no file is written.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "format": { "type": "string", "enum": ["ron", "json"], "default": "json" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "animator_generate",
            "description": "Generate an editable looping breathing or walk-cycle clip from an explicit runtime procedural request and insert it as one undoable replace_document revision. Returns a compact {ok,revision,clip,kind,name,duration_s,looping,node_ids,track_count,key_count} envelope; the document body is never returned. A stale base_revision or any invalid, colliding or unsupported request leaves the document, revision and history untouched.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "base_revision": { "type": "integer", "minimum": 0 },
                    "kind": { "type": "string", "enum": ["breathing", "walk_cycle"] },
                    "request": {
                        "oneOf": [
                            {
                                "type": "object",
                                "description": "Runtime BreathingRequest.",
                                "properties": {
                                    "clip": { "type": "string" },
                                    "name": { "type": "string", "default": "" },
                                    "torso": { "type": "string" },
                                    "duration_s": { "type": "number" },
                                    "torso_translation_units": vec2.clone(),
                                    "torso_rotation_rad": { "type": "number" },
                                    "easing": easing.clone()
                                },
                                "required": ["clip", "torso", "duration_s", "torso_translation_units", "torso_rotation_rad", "easing"],
                                "additionalProperties": false
                            },
                            {
                                "type": "object",
                                "description": "Runtime WalkCycleRequest.",
                                "properties": {
                                    "clip": { "type": "string" },
                                    "name": { "type": "string", "default": "" },
                                    "bindings": {
                                        "type": "object",
                                        "properties": {
                                            "left_leg": { "type": "string" },
                                            "right_leg": { "type": "string" },
                                            "left_arm": { "type": "string" },
                                            "right_arm": { "type": "string" },
                                            "torso": { "type": ["string", "null"] }
                                        },
                                        "required": ["left_leg", "right_leg", "left_arm", "right_arm"],
                                        "additionalProperties": false
                                    },
                                    "duration_s": { "type": "number" },
                                    "leg_swing_rad": { "type": "number" },
                                    "arm_swing_rad": { "type": "number" },
                                    "torso_bob_units": vec2.clone(),
                                    "phases": {
                                        "type": "object",
                                        "properties": {
                                            "leg_phase_offset_cycles": { "type": "number" },
                                            "arm_phase_offset_cycles": { "type": "number" },
                                            "torso_phase_offset_cycles": { "type": "number" }
                                        },
                                        "required": ["leg_phase_offset_cycles", "arm_phase_offset_cycles", "torso_phase_offset_cycles"],
                                        "additionalProperties": false
                                    },
                                    "easing": easing.clone()
                                },
                                "required": ["clip", "bindings", "duration_s", "leg_swing_rad", "arm_swing_rad", "torso_bob_units", "phases", "easing"],
                                "additionalProperties": false
                            }
                        ]
                    }
                },
                "required": ["base_revision", "kind", "request"],
                "additionalProperties": false
            }
        }
    ])
}

fn preview_tool_definition() -> Value {
    json!({
        "name": PREVIEW_TOOL_NAME,
        "description": "Bridge-only preview render. The connected browser renders the current document at the requested times and returns compact revision/times text plus a standard MCP PNG image content item. Available only in bridge mode.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "clip": { "type": "string", "description": "Optional clip id." },
                "skin": { "type": "string", "description": "Optional skin id." },
                "times_s": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 12,
                    "items": { "type": "number", "minimum": 0 },
                    "description": "One to twelve finite nonnegative sample times in seconds."
                },
                "cell_width": { "type": "integer", "minimum": 64, "maximum": 512, "default": 256 },
                "cell_height": { "type": "integer", "minimum": 64, "maximum": 512, "default": 256 },
                "columns": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 6,
                    "description": "Grid columns; defaults to min(4, times_s.length)."
                },
                "bones": { "type": "boolean", "default": false }
            },
            "required": ["times_s"],
            "additionalProperties": false
        }
    })
}

fn bridge_tool_definitions() -> Value {
    let mut tools = tool_definitions();
    {
        let array = tools
            .as_array_mut()
            .expect("tool definitions are an array");
        array.push(preview_tool_definition());
        array.push(export_video_tool_definition());
    }
    tools
}

fn export_video_tool_definition() -> Value {
    let video_id = json!({
        "type": "string",
        "pattern": "^[0-9a-f]{32}$",
        "description": "Transfer id reported by the begin result."
    });
    json!({
        "name": EXPORT_VIDEO_TOOL_NAME,
        "description": "Bridge-only bounded video export. One action-discriminated tool drives one browser-side encoding job: begin starts it from an explicit VideoOptions object, status polls progress or reports the ready size/sha256/mime, chunk returns one bounded standard-base64 slice, and end frees the browser buffer. Content is a single text item holding compact JSON. Available only in bridge mode.",
        "inputSchema": {
            "type": "object",
            "oneOf": [
                {
                    "type": "object",
                    "properties": {
                        "action": { "type": "string", "const": "begin" },
                        "options": {
                            "type": "object",
                            "properties": {
                                "clip": {
                                    "type": ["string", "null"],
                                    "description": "Clip id, or null for all clips as one reel in document order."
                                },
                                "skin": {
                                    "type": ["string", "null"],
                                    "description": "Skin id, or null for the document default skin."
                                },
                                "format": { "type": "string", "enum": ["mp4", "webm", "gif"] },
                                "preset": { "type": "string", "enum": ["compact", "standard", "high"] },
                                "background": {
                                    "type": "string",
                                    "description": "#RRGGBB fill, or transparent (rejected for mp4)."
                                },
                                "repeats": { "type": "integer", "minimum": 1, "maximum": 10 },
                                "maxBytes": { "type": "integer", "minimum": 1, "maximum": 67108864 }
                            },
                            "required": ["clip", "skin", "format", "preset", "background", "repeats"],
                            "additionalProperties": false
                        }
                    },
                    "required": ["action", "options"],
                    "additionalProperties": false
                },
                {
                    "type": "object",
                    "properties": {
                        "action": { "type": "string", "const": "status" },
                        "id": video_id.clone()
                    },
                    "required": ["action", "id"],
                    "additionalProperties": false
                },
                {
                    "type": "object",
                    "properties": {
                        "action": { "type": "string", "const": "chunk" },
                        "id": video_id.clone(),
                        "offset": {
                            "type": "integer",
                            "minimum": 0,
                            "maximum": 67108863,
                            "description": "Raw byte offset in 0..size."
                        }
                    },
                    "required": ["action", "id", "offset"],
                    "additionalProperties": false
                },
                {
                    "type": "object",
                    "properties": {
                        "action": { "type": "string", "const": "end" },
                        "id": video_id
                    },
                    "required": ["action", "id"],
                    "additionalProperties": false
                }
            ]
        }
    })
}

fn success_response(id: Value, result: Value) -> String {
    serde_json::to_string(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    }))
    .expect("JSON-RPC success response serializes")
}

fn error_response(id: Value, code: i64, message: impl Into<String>) -> String {
    serde_json::to_string(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message.into() }
    }))
    .expect("JSON-RPC error response serializes")
}

/// Run the newline-delimited MCP loop on the process stdin/stdout until EOF.
pub fn run_stdio() -> std::io::Result<()> {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    run_with_io(stdin.lock(), stdout.lock())
}

/// Run standalone stdio unless bridge mode is explicitly enabled by the
/// environment. Configuration errors fail startup instead of falling back.
pub fn run_default() -> Result<(), String> {
    match BridgeConfig::from_env()? {
        None => run_stdio().map_err(|error| error.to_string()),
        Some(config) => run_bridge_stdio(&config).map_err(|error| error.to_string()),
    }
}

/// Run the newline-delimited MCP loop with an opt-in loopback browser bridge.
/// The bound port is reported on stderr without the secret or origin. EOF on
/// MCP stdin performs a clean WebSocket close and joins bridge threads.
pub fn run_bridge_stdio(config: &BridgeConfig) -> std::io::Result<()> {
    let runtime = BridgeRuntime::start(config.clone())?;
    let port = runtime.local_addr().port();
    eprintln!("avengine-animator-mcp: bridge listening on ws://127.0.0.1:{port}/mcp");
    let session = McpSession::new_bridge(runtime.client());
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let result = run_with_session(session, stdin.lock(), stdout.lock());
    runtime.shutdown();
    result
}

/// Run the protocol loop against any buffered reader and writer. Returns
/// cleanly at EOF and flushes every response line.
pub fn run_with_io<R: BufRead, W: Write>(input: R, output: W) -> std::io::Result<()> {
    run_with_session(McpSession::new(), input, output)
}

fn run_with_session<R: BufRead, W: Write>(
    mut session: McpSession,
    mut input: R,
    mut output: W,
) -> std::io::Result<()> {
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        let read = input.read_until(b'\n', &mut buffer)?;
        if read == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&buffer);
        if let Some(response) = session.handle_line(&line) {
            output.write_all(response.as_bytes())?;
            output.write_all(b"\n")?;
            output.flush()?;
        }
    }
    Ok(())
}
