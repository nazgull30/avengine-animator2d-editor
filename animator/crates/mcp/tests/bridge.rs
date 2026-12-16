use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

const RON_FIXTURE: &str = include_str!("../../schema/tests/fixtures/rig_v1.ron");

fn fresh_secret() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    format!("bridge-test-secret-{}-{nanos}", std::process::id())
}

struct Server {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    stderr: BufReader<ChildStderr>,
    port: u16,
    stderr_seen: String,
}

impl Server {
    fn spawn(origin: &str, secret: &str) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_avengine-animator-mcp"))
            .env("AVENGINE_ANIMATOR_MCP_BRIDGE", "1")
            .env("AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN", origin)
            .env("AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET", secret)
            .env_remove("AVENGINE_ANIMATOR_MCP_BRIDGE_PORT")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn animator MCP bridge server");
        let stdin = child.stdin.take().expect("piped stdin");
        let stdout = BufReader::new(child.stdout.take().expect("piped stdout"));
        let mut stderr = BufReader::new(child.stderr.take().expect("piped stderr"));
        let mut line = String::new();
        let read = stderr.read_line(&mut line).unwrap();
        if read == 0 {
            let status = child.wait().unwrap();
            panic!("bridge server exited before listening: {status}");
        }
        let prefix = "avengine-animator-mcp: bridge listening on ws://127.0.0.1:";
        let port = line
            .strip_prefix(prefix)
            .unwrap_or_else(|| panic!("unexpected stderr line: {line:?}"))
            .strip_suffix("/mcp\n")
            .unwrap_or_else(|| panic!("unexpected stderr line: {line:?}"))
            .parse::<u16>()
            .expect("bound port");
        Self {
            child,
            stdin: Some(stdin),
            stdout,
            stderr,
            port,
            stderr_seen: line,
        }
    }

    fn send_raw(&mut self, message: &Value) {
        let stdin = self.stdin.as_mut().expect("stdin still open");
        stdin
            .write_all(serde_json::to_string(message).unwrap().as_bytes())
            .unwrap();
        stdin.write_all(b"\n").unwrap();
        stdin.flush().unwrap();
    }

    fn recv(&mut self) -> Option<Value> {
        let mut line = String::new();
        if self.stdout.read_line(&mut line).unwrap() == 0 {
            return None;
        }
        Some(serde_json::from_str(&line).expect("server response is one JSON line"))
    }

    fn send(&mut self, message: &Value) -> Value {
        self.send_raw(message);
        self.recv().expect("server response before EOF")
    }

    fn initialize(&mut self) {
        let response = self.send(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": { "name": "bridge-test", "version": "1.0" }
            }
        }));
        assert_eq!(response["id"], json!(1));
        assert_eq!(response["result"]["protocolVersion"], json!("2025-06-18"));
        self.send_raw(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
            "params": {}
        }));
    }

    fn tools_list(&mut self, id: u64) -> Vec<String> {
        let response = self.send(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/list",
            "params": {}
        }));
        response["result"]["tools"]
            .as_array()
            .expect("tools array")
            .iter()
            .map(|tool| tool["name"].as_str().expect("tool name").to_owned())
            .collect()
    }

    fn finish(mut self) -> (ExitStatus, String, String) {
        self.stdin.take();
        let mut rest = String::new();
        self.stdout.read_to_string(&mut rest).unwrap();
        let status = self.child.wait().unwrap();
        let mut stderr = std::mem::take(&mut self.stderr_seen);
        self.stderr.read_to_string(&mut stderr).unwrap();
        (status, rest, stderr)
    }
}

#[derive(Debug)]
struct Peer {
    stream: TcpStream,
}

impl Peer {
    fn handshake(port: u16, origin: &str) -> Result<Self, String> {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect bridge");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let request = format!(
            "GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: {origin}\r\n\r\n"
        );
        stream.write_all(request.as_bytes()).unwrap();
        stream.flush().unwrap();
        let head = read_http_response(&mut stream);
        if !head.starts_with("HTTP/1.1 101 ") {
            return Err(head);
        }
        assert!(
            head.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="),
            "unexpected upgrade response: {head}"
        );
        Ok(Self { stream })
    }

    fn write_frame(&mut self, opcode: u8, payload: &[u8]) {
        let mask = [0x12_u8, 0x34, 0x56, 0x78];
        let mut frame = Vec::with_capacity(14 + payload.len());
        frame.push(0x80 | (opcode & 0x0F));
        match payload.len() {
            0..=125 => frame.push(0x80 | payload.len() as u8),
            126..=65_535 => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
            }
            _ => {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(payload.len() as u64).to_be_bytes());
            }
        }
        frame.extend_from_slice(&mask);
        for (index, byte) in payload.iter().enumerate() {
            frame.push(byte ^ mask[index % 4]);
        }
        self.stream.write_all(&frame).unwrap();
        self.stream.flush().unwrap();
    }

    fn send_text(&mut self, message: &Value) {
        self.write_frame(0x1, message.to_string().as_bytes());
    }

    fn read_frame(&mut self) -> (u8, Vec<u8>) {
        let mut header = [0_u8; 2];
        self.stream.read_exact(&mut header).unwrap();
        assert_eq!(header[0] & 0x80, 0x80, "server frame must be FIN");
        assert_eq!(header[1] & 0x80, 0, "server frame must not be masked");
        let opcode = header[0] & 0x0F;
        let length = match header[1] & 0x7F {
            code @ 0..=125 => u64::from(code),
            126 => {
                let mut bytes = [0_u8; 2];
                self.stream.read_exact(&mut bytes).unwrap();
                u64::from(u16::from_be_bytes(bytes))
            }
            127 => {
                let mut bytes = [0_u8; 8];
                self.stream.read_exact(&mut bytes).unwrap();
                u64::from_be_bytes(bytes)
            }
            _ => unreachable!(),
        };
        let mut payload = vec![0_u8; length as usize];
        self.stream.read_exact(&mut payload).unwrap();
        (opcode, payload)
    }

    fn send_oversized_frame_header(&mut self, length: u64) {
        let mut header = Vec::with_capacity(14);
        header.push(0x81);
        header.push(0x80 | 127);
        header.extend_from_slice(&length.to_be_bytes());
        header.extend_from_slice(&[0x12, 0x34, 0x56, 0x78]);
        self.stream.write_all(&header).unwrap();
        self.stream.flush().unwrap();
    }

    fn read_text(&mut self) -> Value {
        loop {
            let (opcode, payload) = self.read_frame();
            match opcode {
                0x1 => {
                    return serde_json::from_slice(&payload).expect("bridge text is JSON");
                }
                0x9 => self.write_frame(0xA, &payload),
                0x8 => panic!("unexpected close frame while waiting for text"),
                other => panic!("unexpected bridge opcode {other}"),
            }
        }
    }

    fn auth(&mut self, secret: &str) -> Value {
        self.send_text(&json!({
            "type": "bridge_auth",
            "protocol": "avengine-animator-mcp-bridge-v1",
            "secret": secret
        }));
        self.read_text()
    }

    fn expect_close(&mut self) -> Option<u16> {
        loop {
            let (opcode, payload) = self.read_frame();
            match opcode {
                0x8 => {
                    if payload.len() >= 2 {
                        return Some(u16::from_be_bytes([payload[0], payload[1]]));
                    }
                    return None;
                }
                0x9 => self.write_frame(0xA, &payload),
                other => panic!("unexpected opcode before close: {other}"),
            }
        }
    }
}

fn read_http_response(stream: &mut TcpStream) -> String {
    let mut response = Vec::new();
    let mut byte = [0_u8; 1];
    while response.len() < 8 * 1024 {
        stream.read_exact(&mut byte).unwrap();
        response.push(byte[0]);
        if response.ends_with(b"\r\n\r\n") {
            return String::from_utf8(response).unwrap();
        }
    }
    panic!("HTTP response did not terminate");
}

#[test]
fn bridge_proxies_correlated_tool_calls_and_shuts_down_cleanly() {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);

    // initialize and tools/list stay local even before any browser connects.
    server.initialize();
    let names = server.tools_list(2);
    assert_eq!(
        names,
        vec![
            "animator_open",
            "animator_inspect",
            "animator_apply",
            "animator_undo",
            "animator_redo",
            "animator_sample",
            "animator_analyze",
            "animator_export",
            "animator_generate",
            "animator_preview",
            "animator_export_video",
        ]
    );

    let mut peer = Peer::handshake(server.port, origin).expect("upgrade accepted");
    let ack = peer.auth(&secret);
    assert_eq!(
        ack,
        json!({
            "type": "bridge_auth_ok",
            "protocol": "avengine-animator-mcp-bridge-v1"
        })
    );

    let arguments = json!({ "content": RON_FIXTURE });
    server.send_raw(&json!({
        "jsonrpc": "2.0",
        "id": 10,
        "method": "tools/call",
        "params": { "name": "animator_open", "arguments": arguments }
    }));
    let request = peer.read_text();
    assert_eq!(request["type"], json!("tool_request"));
    assert_eq!(request["name"], json!("animator_open"));
    assert_eq!(request["arguments"], arguments);
    let request_id = request["id"]
        .as_str()
        .expect("string request id")
        .to_owned();
    let result = json!({
        "content": [ { "type": "text", "text": "{\"ok\":true,\"revision\":0,\"format\":\"ron\"}" } ],
        "isError": false
    });
    peer.send_text(&json!({
        "type": "tool_result",
        "id": request_id,
        "result": result
    }));
    let response = server.recv().expect("tool response");
    assert_eq!(response["id"], json!(10));
    assert_eq!(response["result"], result);

    // A failed tool envelope passes through as a normal tool result.
    server.send_raw(&json!({
        "jsonrpc": "2.0",
        "id": 11,
        "method": "tools/call",
        "params": { "name": "animator_inspect", "arguments": {} }
    }));
    let request = peer.read_text();
    let request_id = request["id"]
        .as_str()
        .expect("string request id")
        .to_owned();
    let failure = json!({
        "content": [ { "type": "text", "text": "{\"ok\":false,\"revision\":0,\"error\":{\"code\":\"not_loaded\",\"message\":\"no document is loaded\"}}" } ],
        "isError": true
    });
    peer.send_text(&json!({
        "type": "tool_result",
        "id": request_id,
        "result": failure
    }));
    let response = server.recv().expect("failure response");
    assert_eq!(response["id"], json!(11));
    assert_eq!(response["result"], failure);

    // animator_generate is forwarded verbatim with its kind/request arguments.
    let generate_arguments = json!({
        "base_revision": 0,
        "kind": "breathing",
        "request": {
            "clip": "breath_loop",
            "torso": "body",
            "duration_s": 2.4,
            "torso_translation_units": { "x": 0.0, "y": 0.5 },
            "torso_rotation_rad": 0.04,
            "easing": {
                "control1": { "x": 0.37, "y": 0.0 },
                "control2": { "x": 0.63, "y": 1.0 }
            }
        }
    });
    server.send_raw(&json!({
        "jsonrpc": "2.0",
        "id": 12,
        "method": "tools/call",
        "params": { "name": "animator_generate", "arguments": generate_arguments }
    }));
    let request = peer.read_text();
    assert_eq!(request["type"], json!("tool_request"));
    assert_eq!(request["name"], json!("animator_generate"));
    assert_eq!(request["arguments"], generate_arguments);
    let request_id = request["id"]
        .as_str()
        .expect("string request id")
        .to_owned();
    let generated = json!({
        "content": [ { "type": "text", "text": "{\"ok\":true,\"revision\":1,\"clip\":\"breath_loop\",\"kind\":\"breathing\"}" } ],
        "isError": false
    });
    peer.send_text(&json!({
        "type": "tool_result",
        "id": request_id,
        "result": generated
    }));
    let response = server.recv().expect("generate response");
    assert_eq!(response["id"], json!(12));
    assert_eq!(response["result"], generated);

    // EOF on MCP stdin closes the WebSocket cleanly and exits successfully.
    server.stdin.take();
    let close_code = peer.expect_close();
    assert_eq!(close_code, Some(1000));
    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout after EOF: {rest}");
    assert!(
        !stderr.contains(&secret),
        "secret leaked to stderr: {stderr}"
    );
}

#[test]
fn bridge_rejects_wrong_origin_and_wrong_token_without_consuming_the_peer() {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let wrong_secret = format!("{secret}-wrong");
    let server = Server::spawn(origin, &secret);

    let wrong_origin = Peer::handshake(server.port, "http://localhost:5173")
        .expect_err("wrong origin must be rejected");
    assert!(
        wrong_origin.starts_with("HTTP/1.1 403 Forbidden"),
        "unexpected wrong-origin response: {wrong_origin}"
    );

    let mut rejected = Peer::handshake(server.port, origin).expect("upgrade accepted");
    rejected.send_text(&json!({
        "type": "bridge_auth",
        "protocol": "avengine-animator-mcp-bridge-v1",
        "secret": wrong_secret
    }));
    assert_eq!(rejected.expect_close(), Some(1008));

    // Rejected attempts did not consume the single authenticated peer slot.
    let mut peer = Peer::handshake(server.port, origin).expect("upgrade accepted");
    let ack = peer.auth(&secret);
    assert_eq!(ack["type"], json!("bridge_auth_ok"));

    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(
        !stderr.contains(&secret),
        "secret leaked to stderr: {stderr}"
    );
    assert!(
        !stderr.contains(&wrong_secret),
        "wrong secret leaked: {stderr}"
    );
    assert!(
        !stderr.contains("unauthorized"),
        "auth detail leaked: {stderr}"
    );
}

#[test]
fn bridge_disconnect_fails_tool_calls_without_local_fallback() {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);
    server.initialize();

    let mut peer = Peer::handshake(server.port, origin).expect("upgrade accepted");
    peer.auth(&secret);
    peer.write_frame(0x8, &1000_u16.to_be_bytes());
    assert_eq!(peer.expect_close(), Some(1000));
    drop(peer);
    std::thread::sleep(Duration::from_millis(100));

    let response = server.send(&json!({
        "jsonrpc": "2.0",
        "id": 20,
        "method": "tools/call",
        "params": { "name": "animator_inspect", "arguments": {} }
    }));
    assert_eq!(response["id"], json!(20));
    assert!(
        response.get("result").is_none(),
        "must not fall back locally: {response}"
    );
    assert_eq!(response["error"]["code"], json!(-32603));
    let message = response["error"]["message"].as_str().unwrap();
    assert!(
        message.contains("bridge unavailable"),
        "unexpected bridge error: {message}"
    );

    // Subsequent calls remain unavailable and initialize/tools/list stay local.
    let response = server.send(&json!({
        "jsonrpc": "2.0",
        "id": 21,
        "method": "tools/call",
        "params": { "name": "animator_open", "arguments": { "content": RON_FIXTURE } }
    }));
    assert!(response.get("result").is_none());
    assert_eq!(response["error"]["code"], json!(-32603));
    let names = server.tools_list(22);
    assert_eq!(names.len(), 11);
    assert!(names.contains(&"animator_analyze".to_owned()));
    assert!(names.contains(&"animator_generate".to_owned()));

    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(
        !stderr.contains(&secret),
        "secret leaked to stderr: {stderr}"
    );
}

#[test]
fn bridge_rejects_tool_call_before_a_peer_connects() {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);
    server.initialize();

    let response = server.send(&json!({
        "jsonrpc": "2.0",
        "id": 30,
        "method": "tools/call",
        "params": { "name": "animator_inspect", "arguments": {} }
    }));
    assert!(response.get("result").is_none());
    assert_eq!(response["error"]["code"], json!(-32603));
    assert!(
        response["error"]["message"]
            .as_str()
            .unwrap()
            .contains("no browser peer connected")
    );

    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(!stderr.contains(&secret));
}

#[test]
fn bridge_proxies_preview_text_and_image_results() {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);
    server.initialize();
    let names = server.tools_list(2);
    assert!(names.contains(&"animator_preview".to_owned()));

    let mut peer = Peer::handshake(server.port, origin).expect("upgrade accepted");
    peer.auth(&secret);

    let arguments = json!({
        "clip": "wave",
        "skin": "orbit",
        "times_s": [0.0, 0.5, 1.0],
        "cell_width": 128,
        "cell_height": 64,
        "columns": 3,
        "bones": true
    });
    server.send_raw(&json!({
        "jsonrpc": "2.0",
        "id": 40,
        "method": "tools/call",
        "params": { "name": "animator_preview", "arguments": arguments }
    }));
    let request = peer.read_text();
    assert_eq!(request["type"], json!("tool_request"));
    assert_eq!(request["name"], json!("animator_preview"));
    assert_eq!(request["arguments"], arguments);
    let request_id = request["id"].as_str().expect("string request id").to_owned();
    let success = json!({
        "content": [
            { "type": "text", "text": "{\"ok\":true,\"revision\":4,\"times_s\":[0.0,0.5,1.0]}" },
            { "type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png" }
        ],
        "isError": false
    });
    peer.send_text(&json!({
        "type": "tool_result",
        "id": request_id,
        "result": success
    }));
    let response = server.recv().expect("preview response");
    assert_eq!(response["id"], json!(40));
    assert_eq!(response["result"], success);

    let failure_arguments = json!({ "times_s": [0.0] });
    server.send_raw(&json!({
        "jsonrpc": "2.0",
        "id": 41,
        "method": "tools/call",
        "params": { "name": "animator_preview", "arguments": failure_arguments }
    }));
    let request = peer.read_text();
    let request_id = request["id"].as_str().expect("string request id").to_owned();
    let failure = json!({
        "content": [{
            "type": "text",
            "text": "{\"ok\":false,\"revision\":4,\"error\":{\"code\":\"invalid_argument\",\"message\":\"preview rejected: no onPreview callback\"}}"
        }],
        "isError": true
    });
    peer.send_text(&json!({
        "type": "tool_result",
        "id": request_id,
        "result": failure
    }));
    let response = server.recv().expect("preview failure response");
    assert_eq!(response["id"], json!(41));
    assert_eq!(response["result"], failure);

    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(!stderr.contains(&secret));
}

fn preview_text_result(revision: u64, times_s: &[f64]) -> Value {
    json!({
        "type": "text",
        "text": json!({"ok": true, "revision": revision, "times_s": times_s}).to_string()
    })
}

fn assert_preview_result_rejected(result: Value) {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);
    server.initialize();
    let mut peer = Peer::handshake(server.port, origin).expect("upgrade accepted");
    peer.auth(&secret);

    server.send_raw(&json!({
        "jsonrpc": "2.0",
        "id": 50,
        "method": "tools/call",
        "params": { "name": "animator_preview", "arguments": { "times_s": [0.0] } }
    }));
    let request = peer.read_text();
    let request_id = request["id"].as_str().expect("string request id").to_owned();
    peer.send_text(&json!({
        "type": "tool_result",
        "id": request_id,
        "result": result
    }));
    assert_eq!(peer.expect_close(), Some(1002));
    let response = server.recv().expect("rejected preview response");
    assert_eq!(response["id"], json!(50));
    assert!(response.get("result").is_none(), "{response}");
    assert_eq!(response["error"]["code"], json!(-32603));
    assert!(
        response["error"]["message"]
            .as_str()
            .unwrap()
            .contains("bridge protocol error"),
        "unexpected error: {response}"
    );
    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(!stderr.contains(&secret));
}

#[test]
fn bridge_rejects_invalid_preview_results() {
    let valid_text = {
        let value: Value = preview_text_result(0, &[0.0]);
        value["text"].as_str().unwrap().to_owned()
    };
    let valid_image = json!({"type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png"});
    let cases = vec![
        json!({
            "content": [{ "type": "text", "text": valid_text }],
            "isError": false
        }),
        json!({
            "content": [
                { "type": "text", "text": valid_text },
                { "type": "image", "data": "aGVsbG8=", "mimeType": "image/png" }
            ],
            "isError": false
        }),
        json!({
            "content": [
                { "type": "text", "text": valid_text },
                { "type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/jpeg" }
            ],
            "isError": false
        }),
        json!({
            "content": [
                preview_text_result(0, &[1.0]),
                valid_image.clone()
            ],
            "isError": false
        }),
        json!({
            "content": [{ "type": "text", "text": "{\"ok\":true,\"revision\":0,\"times_s\":[0.0]}" }],
            "isError": true
        }),
        json!({
            "content": [{ "type": "text", "text": "not json" }],
            "isError": true
        }),
        json!({
            "content": [
                { "type": "text", "text": valid_text },
                valid_image
            ],
            "isError": false,
            "extra": true
        }),
    ];
    for result in cases {
        assert_preview_result_rejected(result);
    }
}

#[test]
fn bridge_rejects_oversized_preview_messages() {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);
    server.initialize();
    let mut peer = Peer::handshake(server.port, origin).expect("upgrade accepted");
    peer.auth(&secret);

    // Oversized outbound request fails locally instead of reaching the peer.
    let huge = "a".repeat(8 * 1024 * 1024);
    let response = server.send(&json!({
        "jsonrpc": "2.0",
        "id": 60,
        "method": "tools/call",
        "params": { "name": "animator_preview", "arguments": { "times_s": [0.0], "clip": huge } }
    }));
    assert_eq!(response["id"], json!(60));
    assert!(response.get("result").is_none(), "{response}");
    assert_eq!(response["error"]["code"], json!(-32603));
    assert!(
        response["error"]["message"]
            .as_str()
            .unwrap()
            .contains("exceeds"),
        "unexpected error: {response}"
    );

    // Oversized inbound frame is rejected with close 1009.
    peer.send_oversized_frame_header(8 * 1024 * 1024 + 1);
    assert_eq!(peer.expect_close(), Some(1009));
    drop(peer);
    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(!stderr.contains(&secret));
}

const VIDEO_ID: &str = "0123456789abcdef0123456789abcdef";
const VIDEO_SHA256: &str = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

fn export_video_text_result(text: &str, is_error: bool) -> Value {
    json!({ "content": [ { "type": "text", "text": text } ], "isError": is_error })
}

/// Standard base64 text of `raw` zero bytes.
fn video_chunk_data(raw: usize) -> String {
    let mut data = "A".repeat(raw / 3 * 4);
    match raw % 3 {
        0 => {}
        1 => data.push_str("AA=="),
        _ => data.push_str("AAA="),
    }
    data
}

fn export_video_begin() -> Value {
    json!({
        "action": "begin",
        "options": {
            "clip": null,
            "skin": null,
            "format": "webm",
            "preset": "compact",
            "background": "transparent",
            "repeats": 1
        }
    })
}

fn export_video_ready() -> Value {
    export_video_text_result(
        &json!({
            "id": VIDEO_ID,
            "state": "ready",
            "size": 400_000,
            "sha256": VIDEO_SHA256,
            "mime": "video/webm"
        })
        .to_string(),
        false,
    )
}

fn export_video_running(progress: f64) -> Value {
    export_video_text_result(
        &json!({ "id": VIDEO_ID, "state": "running", "progress": progress }).to_string(),
        false,
    )
}

fn export_video_chunk(offset: u64, raw: usize) -> Value {
    export_video_text_result(
        &json!({
            "id": VIDEO_ID,
            "state": "chunk",
            "offset": offset,
            "data": video_chunk_data(raw)
        })
        .to_string(),
        false,
    )
}

/// One accepted line/call round trip through the real subprocess bridge.
fn export_video_round_trip(
    server: &mut Server,
    peer: &mut Peer,
    id: u64,
    arguments: &Value,
    result: Value,
) -> Value {
    server.send_raw(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": "animator_export_video", "arguments": arguments }
    }));
    let request = peer.read_text();
    assert_eq!(request["type"], json!("tool_request"));
    assert_eq!(request["name"], json!("animator_export_video"));
    assert_eq!(request["arguments"], *arguments);
    let request_id = request["id"].as_str().expect("string request id").to_owned();
    peer.send_text(&json!({ "type": "tool_result", "id": request_id, "result": result }));
    server.recv().expect("export video response")
}

#[test]
fn bridge_advertises_export_video_schema_only_in_bridge_mode() {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);
    server.initialize();
    let response = server.send(&json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list",
        "params": {}
    }));
    let tools = response["result"]["tools"].as_array().expect("tools array");

    // Connected mode publishes the same `animator_analyze` threshold contract;
    // only the schema is local, arguments and results are forwarded verbatim.
    let analyze = tools
        .iter()
        .find(|tool| tool["name"] == json!("animator_analyze"))
        .expect("animator_analyze advertised in bridge mode");
    let analyze_schema = &analyze["inputSchema"];
    assert_eq!(
        analyze_schema["required"],
        json!(["clip", "skin", "sample_count"])
    );
    assert_eq!(analyze_schema["additionalProperties"], json!(false));
    assert_eq!(
        analyze_schema["properties"]["thresholds"]["type"],
        json!("object")
    );
    assert_eq!(
        analyze_schema["properties"]["thresholds"]["additionalProperties"],
        json!(false)
    );
    let mut threshold_members: Vec<&str> = analyze_schema["properties"]["thresholds"]["properties"]
        .as_object()
        .expect("threshold properties")
        .keys()
        .map(String::as_str)
        .collect();
    threshold_members.sort_unstable();
    assert_eq!(
        threshold_members,
        vec![
            "ground_nodes",
            "ground_y_units",
            "joint_break_units",
            "loop_gap_units",
            "loop_velocity_units_per_s",
            "rotation_rad_per_s",
            "speed_units_per_s",
        ]
    );

    let export = tools
        .iter()
        .find(|tool| tool["name"] == json!("animator_export_video"))
        .expect("animator_export_video advertised");
    let schema = &export["inputSchema"];
    let alternatives = schema["oneOf"].as_array().expect("action oneOf array");
    assert_eq!(alternatives.len(), 4);
    assert_eq!(alternatives[0]["properties"]["action"]["const"], json!("begin"));
    assert_eq!(
        alternatives[0]["required"],
        json!(["action", "options"])
    );
    let options = &alternatives[0]["properties"]["options"];
    assert_eq!(
        options["required"],
        json!(["clip", "skin", "format", "preset", "background", "repeats"])
    );
    assert_eq!(options["additionalProperties"], json!(false));
    assert_eq!(options["properties"]["format"]["enum"], json!(["mp4", "webm", "gif"]));
    assert_eq!(
        options["properties"]["preset"]["enum"],
        json!(["compact", "standard", "high"])
    );
    assert_eq!(options["properties"]["repeats"]["minimum"], json!(1));
    assert_eq!(options["properties"]["repeats"]["maximum"], json!(10));
    assert_eq!(options["properties"]["maxBytes"]["maximum"], json!(67108864));
    assert_eq!(alternatives[1]["properties"]["action"]["const"], json!("status"));
    assert_eq!(alternatives[1]["required"], json!(["action", "id"]));
    assert_eq!(alternatives[2]["properties"]["action"]["const"], json!("chunk"));
    assert_eq!(
        alternatives[2]["required"],
        json!(["action", "id", "offset"])
    );
    assert_eq!(alternatives[3]["properties"]["action"]["const"], json!("end"));
    assert_eq!(alternatives[3]["additionalProperties"], json!(false));
    for alternative in alternatives {
        assert_eq!(alternative["additionalProperties"], json!(false));
    }

    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(!stderr.contains(&secret));
}

#[test]
fn bridge_forwards_export_video_lifecycle_and_bounds_chunks() {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);
    server.initialize();
    assert!(
        server
            .tools_list(2)
            .contains(&"animator_export_video".to_owned())
    );
    let mut peer = Peer::handshake(server.port, origin).expect("upgrade accepted");
    peer.auth(&secret);

    // begin -> running, forwarded verbatim.
    let begin = export_video_begin();
    let running = export_video_running(0.0);
    let response = export_video_round_trip(&mut server, &mut peer, 70, &begin, running.clone());
    assert_eq!(response["id"], json!(70));
    assert_eq!(response["result"], running);

    // status -> running progress.
    let status = json!({ "action": "status", "id": VIDEO_ID });
    let progress = export_video_running(0.5);
    let response = export_video_round_trip(&mut server, &mut peer, 71, &status, progress.clone());
    assert_eq!(response["result"], progress);

    // status -> ready records the size for later chunk validation.
    let ready = export_video_ready();
    let response = export_video_round_trip(&mut server, &mut peer, 72, &status, ready.clone());
    assert_eq!(response["result"], ready);

    // Full-size chunk, then the bounded tail: min(393216, size - offset).
    let first = json!({ "action": "chunk", "id": VIDEO_ID, "offset": 0 });
    let chunk = export_video_chunk(0, 393_216);
    let response = export_video_round_trip(&mut server, &mut peer, 73, &first, chunk.clone());
    assert_eq!(response["result"], chunk);

    let tail_offset = 393_216_u64;
    let tail = json!({ "action": "chunk", "id": VIDEO_ID, "offset": tail_offset });
    let chunk = export_video_chunk(tail_offset, (400_000 - tail_offset) as usize);
    let response = export_video_round_trip(&mut server, &mut peer, 74, &tail, chunk.clone());
    assert_eq!(response["result"], chunk);

    // end -> ended and the transfer is forgotten.
    let end = json!({ "action": "end", "id": VIDEO_ID });
    let ended = export_video_text_result(
        &json!({ "id": VIDEO_ID, "state": "ended" }).to_string(),
        false,
    );
    let response = export_video_round_trip(&mut server, &mut peer, 75, &end, ended.clone());
    assert_eq!(response["result"], ended);

    // An error result passes through, including for a forgotten transfer.
    let failure = export_video_text_result(
        "{\"ok\":false,\"error\":{\"code\":\"unknown_transfer\",\"message\":\"no such transfer\"}}",
        true,
    );
    let response =
        export_video_round_trip(&mut server, &mut peer, 76, &first, failure.clone());
    assert_eq!(response["result"], failure);

    // An invalid argument set is reported by the browser as an error result.
    let invalid = json!({ "action": "chunk", "id": VIDEO_ID, "offset": -1 });
    let rejected_arguments = export_video_text_result(
        "{\"ok\":false,\"error\":{\"code\":\"invalid_argument\",\"message\":\"offset out of range\"}}",
        true,
    );
    let response = export_video_round_trip(
        &mut server,
        &mut peer,
        77,
        &invalid,
        rejected_arguments.clone(),
    );
    assert_eq!(response["result"], rejected_arguments);

    server.stdin.take();
    assert_eq!(peer.expect_close(), Some(1000));
    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(!stderr.contains(&secret));
}

fn assert_export_video_rejected(prelude: &[(Value, Value)], arguments: Value, result: Value) {
    let origin = "http://127.0.0.1:4173";
    let secret = fresh_secret();
    let mut server = Server::spawn(origin, &secret);
    server.initialize();
    let mut peer = Peer::handshake(server.port, origin).expect("upgrade accepted");
    peer.auth(&secret);

    let mut id = 80;
    for (prelude_arguments, prelude_result) in prelude {
        let response =
            export_video_round_trip(&mut server, &mut peer, id, prelude_arguments, prelude_result.clone());
        assert_eq!(response["result"], *prelude_result);
        id += 1;
    }

    server.send_raw(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": "animator_export_video", "arguments": arguments }
    }));
    let request = peer.read_text();
    let request_id = request["id"].as_str().expect("string request id").to_owned();
    peer.send_text(&json!({ "type": "tool_result", "id": request_id, "result": result }));
    assert_eq!(peer.expect_close(), Some(1002));
    let response = server.recv().expect("rejected export video response");
    assert_eq!(response["id"], json!(id));
    assert!(response.get("result").is_none(), "{response}");
    assert_eq!(response["error"]["code"], json!(-32603));
    assert!(
        response["error"]["message"]
            .as_str()
            .unwrap()
            .contains("bridge protocol error"),
        "unexpected error: {response}"
    );
    let (status, rest, stderr) = server.finish();
    assert!(status.success(), "server status: {status}");
    assert!(rest.is_empty(), "unexpected stdout: {rest}");
    assert!(!stderr.contains(&secret));
}

#[test]
fn bridge_rejects_invalid_export_video_results() {
    let begin = export_video_begin();
    let status = json!({ "action": "status", "id": VIDEO_ID });
    let first = json!({ "action": "chunk", "id": VIDEO_ID, "offset": 0 });
    let tail = json!({ "action": "chunk", "id": VIDEO_ID, "offset": 393_216 });
    let end = json!({ "action": "end", "id": VIDEO_ID });
    let ready = export_video_ready();
    let ready_prelude = [(status.clone(), ready.clone())];
    let cases: Vec<(&[(Value, Value)], Value, Value)> = vec![
        // begin: missing progress, out-of-range progress, wrong key set.
        (
            &[],
            begin.clone(),
            export_video_text_result("{\"id\":\"0123456789abcdef0123456789abcdef\",\"state\":\"running\"}", false),
        ),
        (
            &[],
            begin.clone(),
            export_video_running(1.5),
        ),
        (
            &[],
            begin.clone(),
            export_video_text_result(
                "{\"id\":\"0123456789abcdef0123456789abcdef\",\"state\":\"running\",\"progress\":0.1,\"extra\":1}",
                false,
            ),
        ),
        // begin: uppercase and short ids.
        (
            &[],
            begin.clone(),
            export_video_text_result(
                "{\"id\":\"0123456789ABCDEF0123456789abcdef\",\"state\":\"running\",\"progress\":0.1}",
                false,
            ),
        ),
        // status: wrong id echo and an unsupported mime type.
        (
            &[],
            status.clone(),
            export_video_text_result(
                "{\"id\":\"1123456789abcdef0123456789abcdef\",\"state\":\"running\",\"progress\":0.2}",
                false,
            ),
        ),
        (
            &[],
            status.clone(),
            export_video_text_result(
                "{\"id\":\"0123456789abcdef0123456789abcdef\",\"state\":\"ready\",\"size\":400000,\"sha256\":\"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08\",\"mime\":\"video/x-matroska\"}",
                false,
            ),
        ),
        // status: uppercase sha256, zero size, oversized size.
        (
            &[],
            status.clone(),
            export_video_text_result(
                "{\"id\":\"0123456789abcdef0123456789abcdef\",\"state\":\"ready\",\"size\":400000,\"sha256\":\"9F86D081884C7D659A2FEAA0C55AD015A3BF4F1B2B0B822CD15D6C15B0F00A08\",\"mime\":\"video/webm\"}",
                false,
            ),
        ),
        (
            &[],
            status.clone(),
            export_video_text_result(
                "{\"id\":\"0123456789abcdef0123456789abcdef\",\"state\":\"ready\",\"size\":0,\"sha256\":\"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08\",\"mime\":\"video/webm\"}",
                false,
            ),
        ),
        (
            &[],
            status.clone(),
            export_video_text_result(
                "{\"id\":\"0123456789abcdef0123456789abcdef\",\"state\":\"ready\",\"size\":67108865,\"sha256\":\"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08\",\"mime\":\"video/webm\"}",
                false,
            ),
        ),
        // chunk: before any ready size is known.
        (&[], first.clone(), export_video_chunk(0, 393_216)),
        // chunk: over-long, torn tail, wrong offset echo, invalid base64.
        (&ready_prelude, first.clone(), export_video_chunk(0, 393_217)),
        (&ready_prelude, tail.clone(), export_video_chunk(393_216, 393_216)),
        (&ready_prelude, tail.clone(), export_video_chunk(0, 6_784)),
        (
            &ready_prelude,
            first.clone(),
            export_video_text_result(
                "{\"id\":\"0123456789abcdef0123456789abcdef\",\"state\":\"chunk\",\"offset\":0,\"data\":\"!!!!\"}",
                false,
            ),
        ),
        // chunk: success text for invalid arguments is rejected.
        (
            &[],
            json!({ "action": "chunk", "id": VIDEO_ID, "offset": -1 }),
            export_video_chunk(0, 393_216),
        ),
        // begin: transparent mp4 is not a valid request.
        (
            &[],
            json!({
                "action": "begin",
                "options": {
                    "clip": null,
                    "skin": null,
                    "format": "mp4",
                    "preset": "compact",
                    "background": "transparent",
                    "repeats": 1
                }
            }),
            export_video_running(0.0),
        ),
        // begin: missing option, unknown option, bad colour, bad repeats.
        (
            &[],
            json!({
                "action": "begin",
                "options": {
                    "clip": null,
                    "skin": null,
                    "format": "gif",
                    "preset": "compact",
                    "repeats": 1
                }
            }),
            export_video_running(0.0),
        ),
        (
            &[],
            json!({
                "action": "begin",
                "options": {
                    "clip": null,
                    "skin": null,
                    "format": "gif",
                    "preset": "compact",
                    "background": "#20242c",
                    "repeats": 1,
                    "fps": 24
                }
            }),
            export_video_running(0.0),
        ),
        (
            &[],
            json!({
                "action": "begin",
                "options": {
                    "clip": null,
                    "skin": null,
                    "format": "gif",
                    "preset": "compact",
                    "background": "black",
                    "repeats": 1
                }
            }),
            export_video_running(0.0),
        ),
        (
            &[],
            json!({
                "action": "begin",
                "options": {
                    "clip": null,
                    "skin": null,
                    "format": "gif",
                    "preset": "compact",
                    "background": "#20242c",
                    "repeats": 11
                }
            }),
            export_video_running(0.0),
        ),
        (
            &[],
            json!({
                "action": "begin",
                "options": {
                    "clip": null,
                    "skin": null,
                    "format": "gif",
                    "preset": "compact",
                    "background": "#20242c",
                    "repeats": 1,
                    "maxBytes": 67108865
                }
            }),
            export_video_running(0.0),
        ),
        // end: no transfer was begun.
        (&[], end.clone(), export_video_text_result(
            "{\"id\":\"0123456789abcdef0123456789abcdef\",\"state\":\"ended\"}",
            false,
        )),
        // error result must use the compact {ok,error} envelope.
        (
            &[],
            begin.clone(),
            export_video_text_result(
                "{\"ok\":false,\"revision\":0,\"error\":{\"code\":\"encode_failed\",\"message\":\"failed\"}}",
                true,
            ),
        ),
        (
            &[],
            begin.clone(),
            export_video_text_result(
                "{\"ok\":true,\"error\":{\"code\":\"encode_failed\",\"message\":\"failed\"}}",
                true,
            ),
        ),
        // an error result must be the only content item.
        (
            &[],
            begin.clone(),
            json!({
                "content": [
                    { "type": "text", "text": "{\"ok\":false,\"error\":{\"code\":\"encode_failed\",\"message\":\"failed\"}}" },
                    { "type": "text", "text": "{}" }
                ],
                "isError": true
            }),
        ),
    ];
    for (prelude, arguments, result) in cases {
        assert_export_video_rejected(prelude, arguments, result);
    }
}
