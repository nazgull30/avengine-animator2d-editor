//! Opt-in loopback WebSocket bridge to one browser peer.
//!
//! The browser owns the sole authoritative animator document store. This
//! module only authenticates the single browser peer, forwards MCP `tools/call`
//! requests as correlated `tool_request`/`tool_result` messages and reports
//! transport failures. It never writes a private local document.

use std::collections::HashMap;
use std::fmt;
use std::io::{self, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

/// Wire protocol identifier exchanged by authentication and auth acknowledgement.
pub const BRIDGE_PROTOCOL: &str = "avengine-animator-mcp-bridge-v1";
/// Maximum WebSocket message, HTTP header block and request frame payload size.
pub const MAX_BRIDGE_MESSAGE_BYTES: usize = 8 * 1024 * 1024;
/// Maximum HTTP upgrade header block size.
pub const MAX_BRIDGE_HANDSHAKE_BYTES: usize = 8 * 1024;
/// Time allowed for the HTTP upgrade request.
pub const BRIDGE_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
/// Time allowed for the first authenticated WebSocket message.
pub const BRIDGE_AUTH_TIMEOUT: Duration = Duration::from_secs(5);
/// Time allowed for a correlated browser `tool_result`.
pub const BRIDGE_TOOL_TIMEOUT: Duration = Duration::from_secs(30);
/// Time allowed for one outbound WebSocket write.
pub const BRIDGE_WRITE_TIMEOUT: Duration = Duration::from_secs(5);

const WEBSOCKET_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MIN_SECRET_BYTES: usize = 16;

/// Maximum raw bytes carried by one `animator_export_video` chunk payload.
pub const MAX_VIDEO_CHUNK_BYTES: usize = 393_216;
/// Hard upper bound on one exported video file.
pub const MAX_VIDEO_EXPORT_BYTES: u64 = 67_108_864;
/// Maximum exported-video transfers tracked by one bridge connection.
const MAX_VIDEO_TRANSFERS: usize = 8;

/// Parsed opt-in bridge configuration.
#[derive(Clone)]
pub struct BridgeConfig {
    /// Exact local browser `Origin` header value accepted on upgrade.
    pub origin: String,
    /// Per-session random secret expected in the first browser message.
    pub secret: String,
    /// Loopback port; `0` selects an ephemeral port.
    pub port: u16,
}

impl fmt::Debug for BridgeConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BridgeConfig")
            .field("origin", &self.origin)
            .field("secret", &"<redacted>")
            .field("port", &self.port)
            .finish()
    }
}

impl BridgeConfig {
    /// Read bridge configuration from the process environment.
    ///
    /// `AVENGINE_ANIMATOR_MCP_BRIDGE` must be `1` to enable bridge mode; unset,
    /// empty or `0` keeps the standalone offline stdio server. An explicit
    /// non-empty invalid value, missing origin/secret or invalid local origin
    /// fails startup instead of silently falling back.
    pub fn from_env() -> Result<Option<Self>, String> {
        let enabled = match std::env::var("AVENGINE_ANIMATOR_MCP_BRIDGE") {
            Ok(value) if value == "1" => true,
            Ok(value) if value.is_empty() || value == "0" => false,
            Ok(_) => {
                return Err(
                    "AVENGINE_ANIMATOR_MCP_BRIDGE must be 1 to enable WebSocket bridge mode"
                        .to_owned(),
                );
            }
            Err(std::env::VarError::NotPresent) => false,
            Err(std::env::VarError::NotUnicode(_)) => {
                return Err("AVENGINE_ANIMATOR_MCP_BRIDGE is not valid UTF-8".to_owned());
            }
        };
        if !enabled {
            return Ok(None);
        }

        let origin = std::env::var("AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN")
            .map_err(|_| "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN is required".to_owned())?;
        validate_local_origin(&origin)?;

        let secret = std::env::var("AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET")
            .map_err(|_| "AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET is required".to_owned())?;
        if secret.len() < MIN_SECRET_BYTES {
            return Err(format!(
                "AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET must be at least {MIN_SECRET_BYTES} bytes"
            ));
        }
        if secret.chars().any(char::is_control) {
            return Err(
                "AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET contains control characters".to_owned(),
            );
        }

        let port = match std::env::var("AVENGINE_ANIMATOR_MCP_BRIDGE_PORT") {
            Ok(value) => value
                .parse::<u16>()
                .map_err(|_| "AVENGINE_ANIMATOR_MCP_BRIDGE_PORT must be 0..=65535".to_owned())?,
            Err(std::env::VarError::NotPresent) => 0,
            Err(std::env::VarError::NotUnicode(_)) => {
                return Err("AVENGINE_ANIMATOR_MCP_BRIDGE_PORT is not valid UTF-8".to_owned());
            }
        };
        Ok(Some(Self {
            origin,
            secret,
            port,
        }))
    }
}

/// Bridge transport failure surfaced as an MCP JSON-RPC internal error.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BridgeError {
    /// No authenticated browser peer has connected yet.
    Unavailable,
    /// The authenticated peer disconnected; no local store fallback exists.
    Disconnected,
    /// A correlated tool result did not arrive within [`BRIDGE_TOOL_TIMEOUT`].
    Timeout,
    /// The outbound tool request exceeded [`MAX_BRIDGE_MESSAGE_BYTES`].
    MessageTooLarge,
    /// The bridge runtime is shutting down.
    Shutdown,
    /// The browser peer violated the wire contract.
    Protocol(String),
}

impl fmt::Display for BridgeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => {
                write!(formatter, "bridge unavailable: no browser peer connected")
            }
            Self::Disconnected => {
                write!(formatter, "bridge unavailable: browser peer disconnected")
            }
            Self::Timeout => write!(
                formatter,
                "bridge timeout: no tool result within {}s",
                BRIDGE_TOOL_TIMEOUT.as_secs()
            ),
            Self::MessageTooLarge => write!(
                formatter,
                "bridge error: message exceeds {MAX_BRIDGE_MESSAGE_BYTES} bytes"
            ),
            Self::Shutdown => write!(formatter, "bridge unavailable: server is shutting down"),
            Self::Protocol(message) => write!(formatter, "bridge protocol error: {message}"),
        }
    }
}

impl std::error::Error for BridgeError {}

/// Cloneable client handle used by the MCP session to proxy `tools/call`.
#[derive(Clone)]
pub struct BridgeClient {
    shared: Arc<BridgeShared>,
}

impl BridgeClient {
    /// Send one correlated `tool_request` and wait for its `tool_result`.
    pub fn request(&self, name: &str, arguments: &Value) -> Result<Value, BridgeError> {
        if self.shared.stop.load(Ordering::SeqCst) {
            return Err(BridgeError::Shutdown);
        }
        let id = self
            .shared
            .next_id
            .fetch_add(1, Ordering::SeqCst)
            .to_string();
        let kind = if name == crate::PREVIEW_TOOL_NAME {
            PendingKind::Preview {
                times_s: preview_times_if_valid(arguments),
            }
        } else if name == crate::EXPORT_VIDEO_TOOL_NAME {
            PendingKind::VideoExport {
                call: video_export_call_if_valid(arguments),
            }
        } else {
            PendingKind::Generic
        };
        let (tx, rx) = mpsc::channel();
        {
            let mut state = self
                .shared
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match &mut *state {
                BridgeState::Waiting => return Err(BridgeError::Unavailable),
                BridgeState::Disconnected { .. } => return Err(BridgeError::Disconnected),
                BridgeState::Shutdown => return Err(BridgeError::Shutdown),
                BridgeState::Ready { pending } => {
                    if pending.is_some() {
                        return Err(BridgeError::Protocol(
                            "only one tool request may be pending".to_owned(),
                        ));
                    }
                    *pending = Some(Pending {
                        id: id.clone(),
                        tx,
                        kind,
                    });
                }
            }
        }

        let message = json!({
            "type": "tool_request",
            "id": id,
            "name": name,
            "arguments": arguments
        });
        let text = message.to_string();
        if text.len() > MAX_BRIDGE_MESSAGE_BYTES {
            self.clear_pending(&id);
            return Err(BridgeError::MessageTooLarge);
        }
        if let Err(error) = self.shared.write_text(&text) {
            let _ = error;
            self.shared.mark_disconnected(BridgeError::Disconnected);
            return Err(BridgeError::Disconnected);
        }

        match rx.recv_timeout(BRIDGE_TOOL_TIMEOUT) {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(error)) => Err(error),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.clear_pending(&id);
                Err(BridgeError::Timeout)
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(BridgeError::Disconnected),
        }
    }

    fn clear_pending(&self, id: &str) {
        let mut state = self
            .shared
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let BridgeState::Ready { pending } = &mut *state {
            if pending.as_ref().is_some_and(|pending| pending.id == id) {
                *pending = None;
            }
        }
    }
}

/// Running bridge listener and its accept/reader threads.
pub struct BridgeRuntime {
    client: BridgeClient,
    local_addr: SocketAddr,
    accept_thread: Option<JoinHandle<()>>,
}

impl BridgeRuntime {
    /// Bind `127.0.0.1:<port>` and start waiting for one browser peer.
    pub fn start(config: BridgeConfig) -> io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", config.port))?;
        let local_addr = listener.local_addr()?;
        listener.set_nonblocking(true)?;
        let shared = Arc::new(BridgeShared {
            config,
            state: Mutex::new(BridgeState::Waiting),
            writer: Mutex::new(None),
            reader: Mutex::new(None),
            stop: AtomicBool::new(false),
            next_id: AtomicU64::new(1),
            video: Mutex::new(Vec::new()),
        });
        let thread_shared = Arc::clone(&shared);
        let accept_thread = thread::spawn(move || accept_loop(listener, thread_shared));
        Ok(Self {
            client: BridgeClient { shared },
            local_addr,
            accept_thread: Some(accept_thread),
        })
    }

    /// Bound loopback address, including the selected ephemeral port.
    #[must_use]
    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    /// Cloneable proxy client for [`crate::McpSession::new_bridge`].
    #[must_use]
    pub fn client(&self) -> BridgeClient {
        self.client.clone()
    }

    /// Close the peer, stop threads and join them. Safe to call once after the
    /// MCP input loop reaches EOF or fails.
    pub fn shutdown(mut self) {
        self.client.shared.shutdown();
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
    }
}

struct BridgeShared {
    config: BridgeConfig,
    state: Mutex<BridgeState>,
    writer: Mutex<Option<TcpStream>>,
    reader: Mutex<Option<JoinHandle<()>>>,
    stop: AtomicBool,
    next_id: AtomicU64,
    /// Bounded exported-video transfers: `(id, size)`, where `size` is known
    /// only after the browser reports `state: "ready"`.
    video: Mutex<Vec<(String, Option<u64>)>>,
}

enum BridgeState {
    Waiting,
    Ready { pending: Option<Pending> },
    Disconnected,
    Shutdown,
}

struct Pending {
    id: String,
    tx: mpsc::Sender<Result<Value, BridgeError>>,
    kind: PendingKind,
}

enum PendingKind {
    Generic,
    Preview { times_s: Option<Vec<f64>> },
    VideoExport { call: Option<VideoExportCall> },
}

/// One validated `animator_export_video` request.
enum VideoExportCall {
    Begin,
    Status { id: String },
    Chunk { id: String, offset: u64 },
    End { id: String },
}

impl BridgeShared {
    fn write_text(&self, text: &str) -> Result<(), ()> {
        self.write_frame(0x1, text.as_bytes())
    }

    fn write_frame(&self, opcode: u8, payload: &[u8]) -> Result<(), ()> {
        let mut writer = self
            .writer
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(stream) = writer.as_mut() else {
            return Err(());
        };
        write_ws_frame(stream, opcode, payload).map_err(|_| ())
    }

    fn write_close(&self, code: u16, reason: &str) {
        let mut writer = self
            .writer
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(stream) = writer.as_mut() {
            let _ = write_ws_close(stream, code, reason);
        }
    }

    fn video_transfers(&self) -> std::sync::MutexGuard<'_, Vec<(String, Option<u64>)>> {
        self.video
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn begin_video_transfer(&self, id: &str) {
        let mut transfers = self.video_transfers();
        if transfers.iter().any(|(current, _)| current == id) {
            return;
        }
        if transfers.len() == MAX_VIDEO_TRANSFERS {
            transfers.remove(0);
        }
        transfers.push((id.to_owned(), None));
    }

    fn ready_video_transfer(&self, id: &str, size: u64) {
        self.begin_video_transfer(id);
        let mut transfers = self.video_transfers();
        for (current, current_size) in transfers.iter_mut() {
            if current == id {
                *current_size = Some(size);
                return;
            }
        }
    }

    fn video_transfer_size(&self, id: &str) -> Option<Option<u64>> {
        self.video_transfers()
            .iter()
            .find(|(current, _)| current == id)
            .map(|(_, size)| *size)
    }

    fn end_video_transfer(&self, id: &str) -> bool {
        let mut transfers = self.video_transfers();
        match transfers.iter().position(|(current, _)| current == id) {
            Some(index) => {
                transfers.remove(index);
                true
            }
            None => false,
        }
    }

    fn clear_video_transfers(&self) {
        self.video_transfers().clear();
    }

    fn mark_disconnected(&self, reason: BridgeError) {
        let pending = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match &mut *state {
                BridgeState::Ready { pending } => {
                    let pending = pending.take();
                    *state = BridgeState::Disconnected;
                    pending
                }
                BridgeState::Waiting => {
                    *state = BridgeState::Disconnected;
                    None
                }
                BridgeState::Disconnected | BridgeState::Shutdown => None,
            }
        };
        {
            let mut writer = self
                .writer
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(stream) = writer.take() {
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
        if let Some(pending) = pending {
            let _ = pending.tx.send(Err(reason));
        }
        self.clear_video_transfers();
    }

    fn shutdown(&self) {
        self.stop.store(true, Ordering::SeqCst);
        let pending = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let old = std::mem::replace(&mut *state, BridgeState::Shutdown);
            match old {
                BridgeState::Ready { pending } => pending,
                _ => None,
            }
        };
        {
            let mut writer = self
                .writer
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(mut stream) = writer.take() {
                let _ = write_ws_close(&mut stream, 1000, "shutdown");
                let _ = stream.shutdown(Shutdown::Both);
            }
        }
        if let Some(pending) = pending {
            let _ = pending.tx.send(Err(BridgeError::Shutdown));
        }
        self.clear_video_transfers();
        let handle = self
            .reader
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }
}

fn accept_loop(listener: TcpListener, shared: Arc<BridgeShared>) {
    while !shared.stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_nodelay(true);
                let Some(stream) = handshake_and_auth(stream, &shared) else {
                    continue;
                };
                let reader_stream = match stream.try_clone() {
                    Ok(stream) => stream,
                    Err(_) => continue,
                };
                {
                    let mut writer = shared
                        .writer
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    *writer = Some(stream);
                }
                {
                    let mut state = shared
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    if !matches!(*state, BridgeState::Waiting) {
                        continue;
                    }
                    *state = BridgeState::Ready { pending: None };
                }
                let reader_shared = Arc::clone(&shared);
                let handle = thread::spawn(move || reader_loop(reader_stream, reader_shared));
                let mut reader = shared
                    .reader
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                *reader = Some(handle);
                return;
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(5));
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => {
                if shared.stop.load(Ordering::SeqCst) {
                    return;
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

fn handshake_and_auth(mut stream: TcpStream, shared: &BridgeShared) -> Option<TcpStream> {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(100)));
    let _ = stream.set_write_timeout(Some(BRIDGE_WRITE_TIMEOUT));
    let deadline = Instant::now() + BRIDGE_HANDSHAKE_TIMEOUT;
    let head = match read_http_head(&mut stream, Some(&shared.stop), deadline) {
        Ok(head) => head,
        Err(error) => {
            let _ = send_http_error(&mut stream, error.status_code());
            return None;
        }
    };
    let Ok(text) = std::str::from_utf8(&head) else {
        let _ = send_http_error(&mut stream, 400);
        return None;
    };
    let key = match validate_handshake(text, &shared.config.origin) {
        Ok(key) => key,
        Err(status) => {
            let _ = send_http_error(&mut stream, status);
            return None;
        }
    };
    let accept = websocket_accept(&key);
    let response = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    if stream.write_all(response.as_bytes()).is_err() || stream.flush().is_err() {
        return None;
    }

    let auth_deadline = Instant::now() + BRIDGE_AUTH_TIMEOUT;
    let mut fragments = Vec::new();
    let mut in_fragment = false;
    let text = loop {
        if shared.stop.load(Ordering::SeqCst) {
            return None;
        }
        match read_ws_message(
            &mut stream,
            Some(&shared.stop),
            Some(auth_deadline),
            &mut fragments,
            &mut in_fragment,
        ) {
            Ok(WsMessage::Text(payload)) => break payload,
            Ok(WsMessage::Ping(payload)) => {
                let _ = write_ws_frame(&mut stream, 0xA, &payload);
            }
            Ok(WsMessage::Pong) => {}
            Ok(WsMessage::Close) => return None,
            Err(ReadFail::UnsupportedBinary) => {
                let _ = write_ws_close(&mut stream, 1003, "text required");
                return None;
            }
            Err(ReadFail::TooLarge) => {
                let _ = write_ws_close(&mut stream, 1009, "message too large");
                return None;
            }
            Err(_) => return None,
        }
    };
    let auth = match serde_json::from_slice::<AuthMessage>(&text) {
        Ok(auth) => auth,
        Err(_) => {
            let _ = write_ws_close(&mut stream, 1008, "unauthorized");
            return None;
        }
    };
    let authorized = auth.kind == "bridge_auth"
        && auth.protocol == BRIDGE_PROTOCOL
        && constant_time_eq(auth.secret.as_bytes(), shared.config.secret.as_bytes());
    if !authorized {
        let _ = write_ws_close(&mut stream, 1008, "unauthorized");
        return None;
    }
    let acknowledged = json!({
        "type": "bridge_auth_ok",
        "protocol": BRIDGE_PROTOCOL
    })
    .to_string();
    if write_ws_frame(&mut stream, 0x1, acknowledged.as_bytes()).is_err() {
        return None;
    }
    Some(stream)
}

fn reader_loop(mut stream: TcpStream, shared: Arc<BridgeShared>) {
    let mut fragments = Vec::new();
    let mut in_fragment = false;
    let mut fatal = None;
    loop {
        if shared.stop.load(Ordering::SeqCst) {
            break;
        }
        match read_ws_message(
            &mut stream,
            Some(&shared.stop),
            None,
            &mut fragments,
            &mut in_fragment,
        ) {
            Ok(WsMessage::Text(payload)) => {
                let Ok(text) = std::str::from_utf8(&payload) else {
                    fatal = Some((1002, "invalid utf-8"));
                    break;
                };
                let Ok(message) = serde_json::from_str::<ToolResultMessage>(text) else {
                    fatal = Some((1002, "invalid tool result message"));
                    break;
                };
                if message.kind != "tool_result" {
                    fatal = Some((1002, "invalid tool result message"));
                    break;
                }
                let outcome = {
                    let mut state = shared
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    match &mut *state {
                        BridgeState::Ready { pending } => {
                            if pending
                                .as_ref()
                                .is_some_and(|current| current.id == message.id)
                            {
                                let valid = pending.as_ref().is_some_and(|current| {
                                    valid_tool_result_for(&shared, &current.kind, &message.result)
                                });
                                if valid {
                                    let pending = pending.take().expect("pending checked above");
                                    let _ = pending.tx.send(Ok(message.result));
                                    Ok(())
                                } else {
                                    Err((1002, "invalid tool result"))
                                }
                            } else {
                                Err((1002, "unexpected tool result id"))
                            }
                        }
                        _ => Err((1002, "unexpected tool result id")),
                    }
                };
                if let Err((code, reason)) = outcome {
                    fatal = Some((code, reason));
                    break;
                }
            }
            Ok(WsMessage::Ping(payload)) => {
                let _ = shared.write_frame(0xA, &payload);
            }
            Ok(WsMessage::Pong) => {}
            Ok(WsMessage::Close) => {
                shared.write_close(1000, "bye");
                break;
            }
            Err(ReadFail::UnsupportedBinary) => {
                shared.write_close(1003, "text required");
                break;
            }
            Err(ReadFail::TooLarge) => {
                shared.write_close(1009, "message too large");
                break;
            }
            Err(ReadFail::Protocol) => {
                shared.write_close(1002, "protocol error");
                break;
            }
            Err(ReadFail::Stopped | ReadFail::Closed | ReadFail::Timeout | ReadFail::Io) => {
                if !matches!(fatal, Some(_)) {
                    // Transport close without a protocol error.
                }
                break;
            }
        }
    }
    if let Some((code, reason)) = fatal {
        shared.write_close(code, reason);
    }
    if !shared.stop.load(Ordering::SeqCst) {
        let error = match fatal {
            Some((_, reason)) => BridgeError::Protocol(reason.to_owned()),
            None => BridgeError::Disconnected,
        };
        shared.mark_disconnected(error);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AuthMessage {
    #[serde(rename = "type")]
    kind: String,
    protocol: String,
    secret: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ToolResultMessage {
    #[serde(rename = "type")]
    kind: String,
    id: String,
    result: Value,
}

fn valid_tool_result(result: &Value) -> bool {
    let Some(object) = result.as_object() else {
        return false;
    };
    let Some(content) = object.get("content").and_then(Value::as_array) else {
        return false;
    };
    let Some(is_error) = object.get("isError").and_then(Value::as_bool) else {
        return false;
    };
    let _ = is_error;
    content.iter().all(|item| {
        item.as_object().is_some_and(|item| {
            item.get("type").and_then(Value::as_str).is_some()
                && item.get("text").and_then(Value::as_str).is_some()
        })
    })
}

fn valid_tool_result_for(shared: &BridgeShared, kind: &PendingKind, result: &Value) -> bool {
    match kind {
        PendingKind::Generic => valid_tool_result(result),
        PendingKind::Preview { times_s } => {
            valid_preview_tool_result(times_s.as_deref(), result)
        }
        PendingKind::VideoExport { call } => valid_video_export_tool_result(shared, call, result),
    }
}

fn preview_times_if_valid(arguments: &Value) -> Option<Vec<f64>> {
    let object = arguments.as_object()?;
    for key in object.keys() {
        if !matches!(
            key.as_str(),
            "clip" | "skin" | "times_s" | "cell_width" | "cell_height" | "columns" | "bones"
        ) {
            return None;
        }
    }
    if object.get("clip").is_some_and(|value| !value.is_string()) {
        return None;
    }
    if object.get("skin").is_some_and(|value| !value.is_string()) {
        return None;
    }
    let times = object.get("times_s")?.as_array()?;
    if times.is_empty() || times.len() > 12 {
        return None;
    }
    let mut parsed = Vec::with_capacity(times.len());
    for value in times {
        let time = value.as_f64()?;
        if !time.is_finite() || time < 0.0 {
            return None;
        }
        parsed.push(time);
    }
    for key in ["cell_width", "cell_height"] {
        if let Some(value) = object.get(key) {
            let size = value.as_i64()?;
            if !(64..=512).contains(&size) {
                return None;
            }
        }
    }
    if let Some(value) = object.get("columns") {
        let columns = value.as_i64()?;
        if !(1..=6).contains(&columns) {
            return None;
        }
    }
    if object.get("bones").is_some_and(|value| !value.is_boolean()) {
        return None;
    }
    Some(parsed)
}

fn preview_text_item(item: &Value) -> Option<&str> {
    let object = item.as_object()?;
    if object.len() != 2 || object.get("type").and_then(Value::as_str) != Some("text") {
        return None;
    }
    object.get("text").and_then(Value::as_str)
}

fn valid_preview_image_item(item: &Value) -> bool {
    let Some(object) = item.as_object() else {
        return false;
    };
    if object.len() != 3
        || object.get("type").and_then(Value::as_str) != Some("image")
        || object.get("mimeType").and_then(Value::as_str) != Some("image/png")
    {
        return false;
    }
    object
        .get("data")
        .and_then(Value::as_str)
        .is_some_and(valid_png_base64)
}

fn valid_png_base64(data: &str) -> bool {
    if data.len() < 12 || !data.starts_with("iVBORw0KGg") {
        return false;
    }
    let bytes = data.as_bytes();
    if bytes.len() % 4 != 0 {
        return false;
    }
    let last = bytes.len() - 1;
    let mut padding = 0;
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == b'=' {
            padding += 1;
            if index < last - 1 {
                return false;
            }
            if index == last - 1 && bytes[last] != b'=' {
                return false;
            }
        } else {
            if padding > 0 {
                return false;
            }
            if !(byte.is_ascii_alphanumeric() || *byte == b'+' || *byte == b'/') {
                return false;
            }
        }
    }
    padding <= 2
}

fn valid_preview_success_text(text: &str, expected: Option<&[f64]>) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    let Some(object) = value.as_object() else {
        return false;
    };
    if object.len() != 3
        || !object.contains_key("ok")
        || !object.contains_key("revision")
        || !object.contains_key("times_s")
    {
        return false;
    }
    if object.get("ok").and_then(Value::as_bool) != Some(true)
        || object.get("revision").and_then(Value::as_u64).is_none()
    {
        return false;
    }
    let Some(times) = object.get("times_s").and_then(Value::as_array) else {
        return false;
    };
    if times.is_empty() || times.len() > 12 {
        return false;
    }
    let mut parsed = Vec::with_capacity(times.len());
    for value in times {
        let Some(time) = value.as_f64() else {
            return false;
        };
        if !time.is_finite() || time < 0.0 {
            return false;
        }
        parsed.push(time);
    }
    expected.is_some_and(|expected| parsed == expected)
}

fn valid_preview_failure_text(text: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    let Some(object) = value.as_object() else {
        return false;
    };
    if object.len() != 3
        || !object.contains_key("ok")
        || !object.contains_key("revision")
        || !object.contains_key("error")
    {
        return false;
    }
    if object.get("ok").and_then(Value::as_bool) != Some(false)
        || object.get("revision").and_then(Value::as_u64).is_none()
    {
        return false;
    }
    let Some(error) = object.get("error").and_then(Value::as_object) else {
        return false;
    };
    error
        .get("code")
        .and_then(Value::as_str)
        .is_some_and(|code| !code.is_empty())
        && error.get("message").and_then(Value::as_str).is_some()
}

fn valid_preview_tool_result(expected: Option<&[f64]>, result: &Value) -> bool {
    let Some(object) = result.as_object() else {
        return false;
    };
    if object.len() != 2
        || !object.contains_key("content")
        || !object.contains_key("isError")
    {
        return false;
    }
    let Some(content) = object.get("content").and_then(Value::as_array) else {
        return false;
    };
    let Some(is_error) = object.get("isError").and_then(Value::as_bool) else {
        return false;
    };
    if is_error {
        if content.len() != 1 {
            return false;
        }
        return preview_text_item(&content[0]).is_some_and(valid_preview_failure_text);
    }
    if content.len() != 2 {
        return false;
    }
    let mut text: Option<&str> = None;
    let mut image: Option<&Value> = None;
    for item in content {
        let Some(item_object) = item.as_object() else {
            return false;
        };
        match item_object.get("type").and_then(Value::as_str) {
            Some("text") => {
                if text.is_some() {
                    return false;
                }
                let Some(value) = preview_text_item(item) else {
                    return false;
                };
                text = Some(value);
            }
            Some("image") => {
                if image.is_some() {
                    return false;
                }
                image = Some(item);
            }
            _ => return false,
        }
    }
    let (Some(text), Some(image)) = (text, image) else {
        return false;
    };
    valid_preview_success_text(text, expected) && valid_preview_image_item(image)
}

fn valid_video_export_tool_result(
    shared: &BridgeShared,
    call: &Option<VideoExportCall>,
    result: &Value,
) -> bool {
    let Some(object) = result.as_object() else {
        return false;
    };
    if object.len() != 2 || !object.contains_key("content") || !object.contains_key("isError") {
        return false;
    }
    let Some(content) = object.get("content").and_then(Value::as_array) else {
        return false;
    };
    let Some(is_error) = object.get("isError").and_then(Value::as_bool) else {
        return false;
    };
    if content.len() != 1 {
        return false;
    }
    let Some(text) = preview_text_item(&content[0]) else {
        return false;
    };
    if is_error {
        return valid_video_failure_text(text);
    }
    // Invalid arguments are reported by the browser as an error result; a
    // success result is only accepted for a fully validated request.
    let Some(call) = call.as_ref() else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    match call {
        VideoExportCall::Begin => {
            let Some(id) = valid_video_running_text(&value, None) else {
                return false;
            };
            shared.begin_video_transfer(&id);
            true
        }
        VideoExportCall::Status { id } => {
            if valid_video_running_text(&value, Some(id)).is_some() {
                return true;
            }
            let Some(size) = valid_video_ready_text(&value, id) else {
                return false;
            };
            shared.ready_video_transfer(id, size);
            true
        }
        VideoExportCall::Chunk { id, offset } => {
            let Some(Some(size)) = shared.video_transfer_size(id) else {
                return false;
            };
            if *offset >= size {
                return false;
            }
            valid_video_chunk_text(&value, id, *offset, size)
        }
        VideoExportCall::End { id } => {
            if !valid_video_ended_text(&value, id) {
                return false;
            }
            shared.end_video_transfer(id)
        }
    }
}

fn video_export_call_if_valid(arguments: &Value) -> Option<VideoExportCall> {
    let object = arguments.as_object()?;
    let action = object.get("action")?.as_str()?;
    match action {
        "begin" => {
            if object.len() != 2 {
                return None;
            }
            video_options_if_valid(object.get("options")?)?;
            Some(VideoExportCall::Begin)
        }
        "status" => {
            if object.len() != 2 {
                return None;
            }
            let id = video_id(object.get("id")?)?;
            Some(VideoExportCall::Status { id: id.to_owned() })
        }
        "chunk" => {
            if object.len() != 3 {
                return None;
            }
            let id = video_id(object.get("id")?)?;
            let offset = object.get("offset")?.as_u64()?;
            if offset >= MAX_VIDEO_EXPORT_BYTES {
                return None;
            }
            Some(VideoExportCall::Chunk {
                id: id.to_owned(),
                offset,
            })
        }
        "end" => {
            if object.len() != 2 {
                return None;
            }
            let id = video_id(object.get("id")?)?;
            Some(VideoExportCall::End { id: id.to_owned() })
        }
        _ => None,
    }
}

/// Validates one explicit `VideoOptions` object. Every option except the
/// optional `maxBytes` must be present; no other field is accepted.
fn video_options_if_valid(options: &Value) -> Option<()> {
    let object = options.as_object()?;
    for key in object.keys() {
        if !matches!(
            key.as_str(),
            "clip" | "skin" | "format" | "preset" | "background" | "repeats" | "maxBytes"
        ) {
            return None;
        }
    }
    for key in ["clip", "skin"] {
        let value = object.get(key)?;
        if value.is_null() {
            continue;
        }
        if value.as_str()?.is_empty() {
            return None;
        }
    }
    let format = object.get("format")?.as_str()?;
    if !matches!(format, "mp4" | "webm" | "gif") {
        return None;
    }
    let preset = object.get("preset")?.as_str()?;
    if !matches!(preset, "compact" | "standard" | "high") {
        return None;
    }
    let background = object.get("background")?.as_str()?;
    if background == "transparent" {
        if format == "mp4" {
            return None;
        }
    } else if !video_hex_color_if_valid(background) {
        return None;
    }
    let repeats = object.get("repeats")?.as_i64()?;
    if !(1..=10).contains(&repeats) {
        return None;
    }
    if let Some(value) = object.get("maxBytes") {
        let max_bytes = value.as_i64()?;
        if max_bytes < 1 || max_bytes > MAX_VIDEO_EXPORT_BYTES as i64 {
            return None;
        }
    }
    Some(())
}

fn video_hex_color_if_valid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7
        && bytes[0] == b'#'
        && bytes[1..].iter().all(u8::is_ascii_hexdigit)
}

fn video_id(value: &Value) -> Option<&str> {
    let id = value.as_str()?;
    if id.len() != 32 {
        return None;
    }
    if !id
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return None;
    }
    Some(id)
}

fn valid_video_running_text(value: &Value, expected_id: Option<&str>) -> Option<String> {
    let object = value.as_object()?;
    if object.len() != 3
        || !object.contains_key("id")
        || !object.contains_key("state")
        || !object.contains_key("progress")
    {
        return None;
    }
    let id = video_id(object.get("id")?)?;
    if expected_id.is_some_and(|expected| expected != id) {
        return None;
    }
    if object.get("state")?.as_str() != Some("running") {
        return None;
    }
    let progress = object.get("progress")?.as_f64()?;
    if !progress.is_finite() || !(0.0..=1.0).contains(&progress) {
        return None;
    }
    Some(id.to_owned())
}

fn valid_video_ready_text(value: &Value, expected_id: &str) -> Option<u64> {
    let object = value.as_object()?;
    if object.len() != 5
        || !object.contains_key("id")
        || !object.contains_key("state")
        || !object.contains_key("size")
        || !object.contains_key("sha256")
        || !object.contains_key("mime")
    {
        return None;
    }
    if video_id(object.get("id")?)? != expected_id {
        return None;
    }
    if object.get("state")?.as_str() != Some("ready") {
        return None;
    }
    let size = object.get("size")?.as_u64()?;
    if size == 0 || size > MAX_VIDEO_EXPORT_BYTES {
        return None;
    }
    let sha256 = object.get("sha256")?.as_str()?;
    if sha256.len() != 64
        || !sha256
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return None;
    }
    let mime = object.get("mime")?.as_str()?;
    if !matches!(mime, "video/mp4" | "video/webm" | "image/gif") {
        return None;
    }
    Some(size)
}

fn valid_video_chunk_text(value: &Value, expected_id: &str, offset: u64, size: u64) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    if object.len() != 4
        || !object.contains_key("id")
        || !object.contains_key("state")
        || !object.contains_key("offset")
        || !object.contains_key("data")
    {
        return false;
    }
    let Some(id) = object.get("id").and_then(video_id) else {
        return false;
    };
    if id != expected_id {
        return false;
    }
    if object.get("state").and_then(Value::as_str) != Some("chunk") {
        return false;
    }
    if object.get("offset").and_then(Value::as_u64) != Some(offset) {
        return false;
    }
    let Some(data) = object.get("data").and_then(Value::as_str) else {
        return false;
    };
    let Some(raw) = standard_base64_len(data) else {
        return false;
    };
    let expected = (size - offset).min(MAX_VIDEO_CHUNK_BYTES as u64);
    raw == expected as usize
}

fn valid_video_ended_text(value: &Value, expected_id: &str) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    object.len() == 2
        && object.get("state").and_then(Value::as_str) == Some("ended")
        && object.get("id").and_then(video_id) == Some(expected_id)
}

fn valid_video_failure_text(text: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    let Some(object) = value.as_object() else {
        return false;
    };
    if object.len() != 2 || !object.contains_key("ok") || !object.contains_key("error") {
        return false;
    }
    if object.get("ok").and_then(Value::as_bool) != Some(false) {
        return false;
    }
    let Some(error) = object.get("error").and_then(Value::as_object) else {
        return false;
    };
    let Some(code) = error.get("code").and_then(Value::as_str) else {
        return false;
    };
    if code.is_empty()
        || code.len() > 64
        || !code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
    {
        return false;
    }
    error
        .get("message")
        .and_then(Value::as_str)
        .is_some_and(|message| !message.is_empty())
}

/// Decoded byte length of a standard (padded, canonical-alphabet) base64
/// string, without decoding it.
fn standard_base64_len(data: &str) -> Option<usize> {
    let bytes = data.as_bytes();
    if bytes.is_empty() || bytes.len() % 4 != 0 {
        return None;
    }
    let last = bytes.len() - 1;
    let mut padding = 0;
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == b'=' {
            padding += 1;
            if padding > 2 || index < last - 1 {
                return None;
            }
            if index == last - 1 && bytes[last] != b'=' {
                return None;
            }
        } else {
            if padding > 0 {
                return None;
            }
            if !(byte.is_ascii_alphanumeric() || *byte == b'+' || *byte == b'/') {
                return None;
            }
        }
    }
    Some(bytes.len() / 4 * 3 - padding)
}

fn read_http_head(
    stream: &mut TcpStream,
    stop: Option<&AtomicBool>,
    deadline: Instant,
) -> Result<Vec<u8>, ReadFail> {
    let mut buffer = Vec::with_capacity(256);
    let mut byte = [0_u8; 1];
    while buffer.len() < MAX_BRIDGE_HANDSHAKE_BYTES {
        read_exact_stream(stream, &mut byte, stop, Some(deadline))?;
        buffer.push(byte[0]);
        if buffer.ends_with(b"\r\n\r\n") {
            return Ok(buffer);
        }
    }
    Err(ReadFail::TooLarge)
}

fn validate_handshake(head: &str, allowed_origin: &str) -> Result<String, u16> {
    let mut lines = head.split("\r\n");
    let request = lines.next().ok_or(400_u16)?;
    let mut request_parts = request.split(' ');
    if request_parts.next() != Some("GET")
        || request_parts.next() != Some("/mcp")
        || request_parts.next() != Some("HTTP/1.1")
        || request_parts.next().is_some()
    {
        return Err(400);
    }
    let mut headers: HashMap<String, String> = HashMap::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(400);
        };
        let name = name.trim().to_ascii_lowercase();
        let value = value.trim();
        if name.is_empty() || headers.insert(name, value.to_owned()).is_some() {
            return Err(400);
        }
    }
    let origin = headers.get("origin").ok_or(403_u16)?;
    if origin != allowed_origin {
        return Err(403);
    }
    if !headers
        .get("upgrade")
        .is_some_and(|value| value.eq_ignore_ascii_case("websocket"))
    {
        return Err(400);
    }
    let connection_ok = headers.get("connection").is_some_and(|value| {
        value
            .split(',')
            .any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
    });
    if !connection_ok {
        return Err(400);
    }
    if headers.get("sec-websocket-version").map(String::as_str) != Some("13") {
        return Err(400);
    }
    let key = headers.get("sec-websocket-key").ok_or(400_u16)?.trim();
    if key.is_empty() || key.len() > 128 || key.chars().any(char::is_whitespace) {
        return Err(400);
    }
    Ok(key.to_owned())
}

fn send_http_error(stream: &mut TcpStream, status: u16) -> io::Result<()> {
    let reason = match status {
        403 => "Forbidden",
        404 => "Not Found",
        426 => "Upgrade Required",
        _ => "Bad Request",
    };
    let response =
        format!("HTTP/1.1 {status} {reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    stream.write_all(response.as_bytes())?;
    stream.flush()
}

enum WsMessage {
    Text(Vec<u8>),
    Ping(Vec<u8>),
    Pong,
    Close,
}

enum ReadFail {
    Stopped,
    Closed,
    Timeout,
    Io,
    TooLarge,
    UnsupportedBinary,
    Protocol,
}

impl ReadFail {
    fn status_code(&self) -> u16 {
        match self {
            Self::TooLarge => 431,
            _ => 400,
        }
    }
}

fn read_ws_message(
    stream: &mut TcpStream,
    stop: Option<&AtomicBool>,
    deadline: Option<Instant>,
    fragments: &mut Vec<u8>,
    in_fragment: &mut bool,
) -> Result<WsMessage, ReadFail> {
    loop {
        let frame = read_ws_frame(stream, stop, deadline)?;
        match frame.opcode {
            0x9 => return Ok(WsMessage::Ping(frame.payload)),
            0xA => return Ok(WsMessage::Pong),
            0x8 => {
                if frame.payload.len() == 1 {
                    return Err(ReadFail::Protocol);
                }
                let code = if frame.payload.len() >= 2 {
                    Some(u16::from_be_bytes([frame.payload[0], frame.payload[1]]))
                } else {
                    None
                };
                let _ = code;
                return Ok(WsMessage::Close);
            }
            0x2 => return Err(ReadFail::UnsupportedBinary),
            0x1 => {
                if *in_fragment {
                    return Err(ReadFail::Protocol);
                }
                if frame.fin {
                    return Ok(WsMessage::Text(frame.payload));
                }
                *in_fragment = true;
                *fragments = frame.payload;
            }
            0x0 => {
                if !*in_fragment {
                    return Err(ReadFail::Protocol);
                }
                if fragments.len() + frame.payload.len() > MAX_BRIDGE_MESSAGE_BYTES {
                    return Err(ReadFail::TooLarge);
                }
                fragments.extend_from_slice(&frame.payload);
                if frame.fin {
                    *in_fragment = false;
                    return Ok(WsMessage::Text(std::mem::take(fragments)));
                }
            }
            _ => return Err(ReadFail::Protocol),
        }
    }
}

struct WsFrame {
    fin: bool,
    opcode: u8,
    payload: Vec<u8>,
}

fn read_ws_frame(
    stream: &mut TcpStream,
    stop: Option<&AtomicBool>,
    deadline: Option<Instant>,
) -> Result<WsFrame, ReadFail> {
    let mut header = [0_u8; 2];
    read_exact_stream(stream, &mut header, stop, deadline)?;
    if header[0] & 0x70 != 0 {
        return Err(ReadFail::Protocol);
    }
    let fin = header[0] & 0x80 != 0;
    let opcode = header[0] & 0x0F;
    let masked = header[1] & 0x80 != 0;
    if !masked {
        return Err(ReadFail::Protocol);
    }
    let length_code = header[1] & 0x7F;
    let length = match length_code {
        0..=125 => u64::from(length_code),
        126 => {
            let mut bytes = [0_u8; 2];
            read_exact_stream(stream, &mut bytes, stop, deadline)?;
            u64::from(u16::from_be_bytes(bytes))
        }
        127 => {
            let mut bytes = [0_u8; 8];
            read_exact_stream(stream, &mut bytes, stop, deadline)?;
            let length = u64::from_be_bytes(bytes);
            if length & (1_u64 << 63) != 0 {
                return Err(ReadFail::Protocol);
            }
            length
        }
        _ => unreachable!("7-bit length code"),
    };
    let is_control = opcode & 0x08 != 0;
    if is_control && (!fin || length > 125) {
        return Err(ReadFail::Protocol);
    }
    if length > MAX_BRIDGE_MESSAGE_BYTES as u64 {
        return Err(ReadFail::TooLarge);
    }
    let mut mask = [0_u8; 4];
    read_exact_stream(stream, &mut mask, stop, deadline)?;
    let mut payload = vec![0_u8; length as usize];
    read_exact_stream(stream, &mut payload, stop, deadline)?;
    for (index, byte) in payload.iter_mut().enumerate() {
        *byte ^= mask[index % 4];
    }
    Ok(WsFrame {
        fin,
        opcode,
        payload,
    })
}

fn read_exact_stream(
    stream: &mut TcpStream,
    buffer: &mut [u8],
    stop: Option<&AtomicBool>,
    deadline: Option<Instant>,
) -> Result<(), ReadFail> {
    let mut filled = 0;
    while filled < buffer.len() {
        if stop.is_some_and(|stop| stop.load(Ordering::SeqCst)) {
            return Err(ReadFail::Stopped);
        }
        if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            return Err(ReadFail::Timeout);
        }
        match stream.read(&mut buffer[filled..]) {
            Ok(0) => return Err(ReadFail::Closed),
            Ok(count) => filled += count,
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) => {}
            Err(_) => return Err(ReadFail::Io),
        }
    }
    Ok(())
}

fn write_ws_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> io::Result<()> {
    if payload.len() > MAX_BRIDGE_MESSAGE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "websocket payload too large",
        ));
    }
    let mut header = Vec::with_capacity(10);
    header.push(0x80 | (opcode & 0x0F));
    match payload.len() {
        0..=125 => header.push(payload.len() as u8),
        126..=65_535 => {
            header.push(126);
            header.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        }
        _ => {
            header.push(127);
            header.extend_from_slice(&(payload.len() as u64).to_be_bytes());
        }
    }
    stream.write_all(&header)?;
    if !payload.is_empty() {
        stream.write_all(payload)?;
    }
    stream.flush()
}

fn write_ws_close(stream: &mut TcpStream, code: u16, reason: &str) -> io::Result<()> {
    let mut payload = Vec::with_capacity(2 + reason.len());
    payload.extend_from_slice(&code.to_be_bytes());
    let reason_bytes = reason.as_bytes();
    let take = reason_bytes.len().min(123);
    payload.extend_from_slice(&reason_bytes[..take]);
    write_ws_frame(stream, 0x8, &payload)
}

fn websocket_accept(key: &str) -> String {
    let mut input = Vec::with_capacity(key.len() + WEBSOCKET_GUID.len());
    input.extend_from_slice(key.as_bytes());
    input.extend_from_slice(WEBSOCKET_GUID.as_bytes());
    base64_encode(&sha1(&input))
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut difference = 0_u8;
    for (left, right) in left.iter().zip(right) {
        difference |= left ^ right;
    }
    difference == 0
}

fn validate_local_origin(origin: &str) -> Result<(), String> {
    if origin.is_empty()
        || origin
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(
            "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN must be one exact local origin such as http://127.0.0.1:5173"
                .to_owned(),
        );
    }
    let rest = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
        .ok_or_else(|| {
            "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN must start with http:// or https://".to_owned()
        })?;
    if rest.contains(['/', '?', '#', '@']) {
        return Err(
            "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN must not contain a path, query, fragment or user info"
                .to_owned(),
        );
    }
    let (host, port) = if let Some(after_bracket) = rest.strip_prefix('[') {
        let end = after_bracket
            .find(']')
            .ok_or_else(|| "invalid IPv6 origin host".to_owned())?;
        let host = &after_bracket[..end];
        let tail = &after_bracket[end + 1..];
        let port = if tail.is_empty() {
            None
        } else {
            Some(
                tail.strip_prefix(':')
                    .ok_or_else(|| "invalid origin port".to_owned())?,
            )
        };
        (host, port)
    } else {
        match rest.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (rest, None),
        }
    };
    if let Some(port) = port {
        if port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err("AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN has an invalid port".to_owned());
        }
    }
    let local = host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1";
    if !local {
        return Err(
            "AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN host must be localhost, 127.0.0.1 or [::1]"
                .to_owned(),
        );
    }
    Ok(())
}

fn sha1(input: &[u8]) -> [u8; 20] {
    let mut state: [u32; 5] = [
        0x6745_2301,
        0xEFCD_AB89,
        0x98BA_DCFE,
        0x1032_5476,
        0xC3D2_E1F0,
    ];
    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut data = input.to_vec();
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in data.chunks_exact(64) {
        let mut words = [0_u32; 80];
        for (index, word) in words.iter_mut().take(16).enumerate() {
            let start = index * 4;
            *word = u32::from_be_bytes([
                chunk[start],
                chunk[start + 1],
                chunk[start + 2],
                chunk[start + 3],
            ]);
        }
        for index in 16..80 {
            words[index] =
                (words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16])
                    .rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = state;
        for (index, word) in words.iter().enumerate() {
            let (function, constant) = match index {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(function)
                .wrapping_add(e)
                .wrapping_add(constant)
                .wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
    }
    let mut output = [0_u8; 20];
    for (index, word) in state.iter().enumerate() {
        output[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    output
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied().unwrap_or(0);
        let third = chunk.get(2).copied().unwrap_or(0);
        output.push(TABLE[(first >> 2) as usize] as char);
        output.push(TABLE[(((first & 0x03) << 4) | (second >> 4)) as usize] as char);
        if chunk.len() > 1 {
            output.push(TABLE[(((second & 0x0F) << 2) | (third >> 6)) as usize] as char);
        } else {
            output.push('=');
        }
        if chunk.len() > 2 {
            output.push(TABLE[(third & 0x3F) as usize] as char);
        } else {
            output.push('=');
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn websocket_accept_matches_rfc_example() {
        assert_eq!(
            websocket_accept("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn local_origin_validation_is_exact_and_loopback_only() {
        for origin in [
            "http://localhost:5173",
            "http://127.0.0.1:4173",
            "https://[::1]:8443",
            "http://localhost",
        ] {
            assert!(validate_local_origin(origin).is_ok(), "{origin}");
        }
        for origin in [
            "http://example.com",
            "http://localhost:5173/path",
            "ws://localhost:5173",
            "http://user@localhost:5173",
            "http://localhost:bad",
            "",
        ] {
            assert!(validate_local_origin(origin).is_err(), "{origin}");
        }
    }
}
