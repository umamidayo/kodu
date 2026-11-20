//! Minimal MCP (Model Context Protocol) client over stdio: starts a server process,
//! lists its tools and calls them. Messages are newline-delimited JSON-RPC 2.0.
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const CALL_TIMEOUT: Duration = Duration::from_secs(120);

struct Server {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    next_id: u64,
    /// Last few KB the server wrote to stderr, quoted when it dies so the error says why.
    stderr: Arc<Mutex<String>>,
}

const STDERR_KEEP: usize = 4_000;

/// Drains a server's stderr (a full pipe would block it) and keeps the tail.
fn collect_stderr<R: std::io::Read + Send + 'static>(mut reader: R) -> Arc<Mutex<String>> {
    let buf = Arc::new(Mutex::new(String::new()));
    let out = buf.clone();
    std::thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        while let Ok(n) = reader.read(&mut chunk) {
            if n == 0 {
                break;
            }
            let mut b = out.lock().unwrap_or_else(|e| e.into_inner());
            b.push_str(&String::from_utf8_lossy(&chunk[..n]));
            if b.len() > STDERR_KEEP * 2 {
                let mut cut = b.len() - STDERR_KEEP;
                while !b.is_char_boundary(cut) {
                    cut += 1;
                }
                b.drain(..cut);
            }
        }
    });
    buf
}

/// Resolves a command that lives in the workspace (`tools/server.cmd`, or a bare `server`
/// next to the config) to an absolute path. Relative paths would otherwise resolve against
/// Kodu's own directory, and cmd.exe skips the current folder when
/// NoDefaultCurrentDirectoryInExePath is set. Anything else (npx, node, ...) is left to PATH.
fn resolve_command(command: &str, cwd: &str) -> String {
    let path = std::path::Path::new(command);
    if path.is_absolute() {
        return command.to_string();
    }
    let explicit = command.contains('/') || command.contains('\\');
    for ext in ["", ".exe", ".cmd", ".bat"] {
        // A bare name only matches a file with a runnable extension, never a same-named folder or script.
        if !explicit && ext.is_empty() {
            continue;
        }
        let candidate = std::path::Path::new(cwd).join(format!("{command}{ext}"));
        if candidate.is_file() {
            return candidate.to_string_lossy().to_string();
        }
    }
    command.to_string()
}

static SERVERS: LazyLock<Mutex<HashMap<String, Server>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

impl Server {
    fn request(&mut self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let msg = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        self.send(&msg)?;
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let line = match self.lines.recv_timeout(remaining) {
                Ok(l) => l,
                Err(RecvTimeoutError::Timeout) => return Err(format!("MCP request '{method}' timed out.")),
                Err(RecvTimeoutError::Disconnected) => {
                    // Give the stderr reader a moment to catch the last words.
                    std::thread::sleep(Duration::from_millis(150));
                    let tail = self.stderr.lock().unwrap_or_else(|e| e.into_inner()).trim().to_string();
                    return Err(if tail.is_empty() { "The MCP server exited.".into() } else { format!("The MCP server exited:\n{tail}") });
                }
            };
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            // Skip server notifications and requests; wait for our response id.
            if v.get("id").and_then(|x| x.as_u64()) != Some(id) {
                continue;
            }
            if let Some(err) = v.get("error") {
                return Err(err.get("message").and_then(|m| m.as_str()).unwrap_or("MCP error").to_string());
            }
            return Ok(v.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    fn send(&mut self, msg: &Value) -> Result<(), String> {
        let mut line = msg.to_string();
        line.push('\n');
        self.stdin.write_all(line.as_bytes()).and_then(|_| self.stdin.flush()).map_err(|e| e.to_string())
    }
}

#[derive(Serialize, Debug)]
pub struct McpTool {
    name: String,
    description: String,
    input_schema: Value,
}

/// Starts an MCP server (if not already running) and performs the initialize handshake.
/// Returns its tool list.
#[tauri::command]
pub async fn mcp_connect(name: String, command: String, args: Vec<String>, env: HashMap<String, String>, cwd: String) -> Result<Vec<McpTool>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut servers = SERVERS.lock().unwrap_or_else(|e| e.into_inner());
        // A server that crashed since the last connect is started again rather than reused.
        if servers.get_mut(&name).is_some_and(|s| !matches!(s.child.try_wait(), Ok(None))) {
            servers.remove(&name);
        }
        if !servers.contains_key(&name) {
            let command = resolve_command(&command, &cwd);
            let spawn = |program: &str, pre: &[&str]| {
                let mut cmd = Command::new(program);
                cmd.args(pre).args(&args).envs(&env).current_dir(&cwd)
                    .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
                #[cfg(windows)]
                cmd.creation_flags(CREATE_NO_WINDOW);
                cmd.spawn()
            };
            let mut child = match spawn(&command, &[]) {
                Ok(c) => c,
                // `npx`, `uvx`, `pnpm` etc. are .cmd shims on Windows, which only cmd.exe resolves.
                #[cfg(windows)]
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    spawn("cmd.exe", &["/d", "/s", "/c", &command]).map_err(|e| format!("Could not start {command}: {e}"))?
                }
                Err(e) => return Err(format!("Could not start {command}: {e}")),
            };
            let stdin = child.stdin.take().ok_or("no stdin")?;
            let stdout = child.stdout.take().ok_or("no stdout")?;
            let lines = crate::jobs::line_reader(stdout);
            let stderr = child.stderr.take().map(collect_stderr).unwrap_or_default();
            let mut server = Server { child, stdin, lines, next_id: 0, stderr };
            let handshake = server
                .request(
                    "initialize",
                    json!({ "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": { "name": "kodu", "version": "0.1.0" } }),
                    Duration::from_secs(30),
                )
                .and_then(|_| server.send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })));
            if let Err(e) = handshake {
                // A server that fails the handshake must not stay running in the background.
                let _ = server.child.kill();
                return Err(e);
            }
            servers.insert(name.clone(), server);
        }
        let server = servers.get_mut(&name).ok_or("MCP server missing")?;
        let res = server.request("tools/list", json!({}), Duration::from_secs(30))?;
        let tools = res.get("tools").and_then(|t| t.as_array()).cloned().unwrap_or_default();
        Ok(tools
            .into_iter()
            .map(|t| McpTool {
                name: t.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                description: t.get("description").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                input_schema: t.get("inputSchema").cloned().unwrap_or(json!({ "type": "object", "properties": {} })),
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Calls a tool on a connected MCP server. Returns the text content of the result.
#[tauri::command]
pub async fn mcp_call(name: String, tool: String, arguments: Value) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut servers = SERVERS.lock().unwrap_or_else(|e| e.into_inner());
        let server = servers.get_mut(&name).ok_or_else(|| format!("MCP server \"{name}\" is not connected."))?;
        let res = server.request("tools/call", json!({ "name": tool, "arguments": arguments }), CALL_TIMEOUT)?;
        let text = res
            .get("content")
            .and_then(|c| c.as_array())
            .map(|items| {
                items
                    .iter()
                    .map(|i| match i.get("type").and_then(|t| t.as_str()) {
                        Some("text") => i.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string(),
                        _ => format!("[{} content]", i.get("type").and_then(|t| t.as_str()).unwrap_or("unknown")),
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        if res.get("isError").and_then(|e| e.as_bool()).unwrap_or(false) {
            return Err(text);
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stops every connected MCP server. Called when the app exits.
pub fn shutdown() {
    for (_, mut s) in SERVERS.lock().unwrap_or_else(|e| e.into_inner()).drain() {
        let _ = s.child.kill();
    }
}

/// Stops a connected MCP server.
#[tauri::command]
pub fn mcp_disconnect(name: String) {
    if let Some(mut s) = SERVERS.lock().unwrap_or_else(|e| e.into_inner()).remove(&name) {
        let _ = s.child.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stdio MCP server started through a .cmd shim, like `npx` on Windows.
    #[test]
    fn connect_and_call_through_cmd_shim() {
        let dir = std::env::temp_dir().join(format!("kodu-mcp-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("server.js"), r#"
const rl = require("readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", description: "Echo – ünïcode", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] } });
  else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "echo: " + m.params.arguments.text }] } });
});
"#).unwrap();
        std::fs::write(dir.join("fakemcp.cmd"), "@node \"%~dp0server.js\" %*\r\n").unwrap();
        let cwd = dir.to_string_lossy().to_string();
        let command = dir.join("fakemcp").to_string_lossy().to_string(); // no extension: only cmd.exe resolves it
        let tools = tauri::async_runtime::block_on(mcp_connect("t".into(), command, vec![], HashMap::new(), cwd)).unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "echo");
        assert_eq!(tools[0].description, "Echo – ünïcode");
        let out = tauri::async_runtime::block_on(mcp_call("t".into(), "echo".into(), json!({ "text": "hi" }))).unwrap();
        assert_eq!(out, "echo: hi");
        mcp_disconnect("t".into());

        // A bare name for a shim in the workspace, as in `{ "command": "fakemcp" }` (cmd.exe alone
        // would not find it when NoDefaultCurrentDirectoryInExePath is set).
        let cwd2 = dir.to_string_lossy().to_string();
        let tools = tauri::async_runtime::block_on(mcp_connect("t2".into(), "fakemcp".into(), vec![], HashMap::new(), cwd2.clone())).unwrap();
        assert_eq!(tools.len(), 1);
        mcp_disconnect("t2".into());

        // A server that dies reports its stderr instead of a bare "exited".
        std::fs::write(dir.join("broken.cmd"), "@echo boom: missing config 1>&2\r\n@exit /b 1\r\n").unwrap();
        let err = tauri::async_runtime::block_on(mcp_connect("t3".into(), "broken".into(), vec![], HashMap::new(), cwd2)).unwrap_err();
        assert!(err.contains("boom: missing config"), "got {err:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

