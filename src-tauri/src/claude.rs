//! Claude Code backend: runs the `claude` CLI headless (stream-json), relays its
//! PreToolUse hooks to the UI for approval, serves the codebase index to it over MCP,
//! and manages an optional Headroom compression proxy.
//!
//! Kodu's own executable doubles as two tiny helpers Claude Code launches:
//! - `kodu --claude-hook <port> <token>`: forwards a hook's JSON (stdin) to the running
//!   Kodu over a loopback socket and prints the UI's decision.
//! - `kodu --mcp-index <root>`: a stdio MCP server exposing `codebase_search`.
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, Sender};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn kill_tree(child: &mut Child) {
    let pid = child.id().to_string();
    let _ = hidden(&mut Command::new("taskkill")).args(["/PID", &pid, "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
    let _ = child.kill();
    let _ = child.wait();
}

// ---------------- Locating the CLI ----------------

/// Finds the real `claude` executable. The npm shim (`claude.cmd`) would route every argument
/// through cmd.exe, so it is resolved to the package's own `bin/claude.exe` instead.
pub(crate) fn find_claude(custom: &str) -> Option<PathBuf> {
    if !custom.trim().is_empty() {
        let p = PathBuf::from(custom.trim());
        return p.is_file().then_some(p);
    }
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let exe = dir.join("claude.exe");
        if exe.is_file() {
            return Some(exe);
        }
        if dir.join("claude.cmd").is_file() {
            let real = dir.join(r"node_modules\@anthropic-ai\claude-code\bin\claude.exe");
            if real.is_file() {
                return Some(real);
            }
        }
    }
    let local = dirs::home_dir()?.join(r".local\bin\claude.exe");
    local.is_file().then_some(local)
}

#[derive(Serialize)]
pub struct ClaudeStatus {
    path: Option<String>,
    version: Option<String>,
}

#[tauri::command]
pub async fn claude_status(custom: String) -> ClaudeStatus {
    let Some(path) = find_claude(&custom) else { return ClaudeStatus { path: None, version: None } };
    let version = hidden(&mut Command::new(&path))
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    ClaudeStatus { path: Some(path.to_string_lossy().into_owned()), version }
}

/// Runs a short CLI command (e.g. `plugin install …`) and returns its combined output.
#[tauri::command]
pub async fn claude_cli(custom: String, args: Vec<String>) -> Result<String, String> {
    let path = find_claude(&custom).ok_or("Claude Code is not installed.")?;
    let out = tauri::async_runtime::spawn_blocking(move || hidden(&mut Command::new(path)).args(args).stdin(Stdio::null()).output())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() { Ok(text) } else { Err(text) }
}

/// Kodu's own executable, which Claude Code launches as the hook relay and MCP server.
#[tauri::command]
pub fn claude_exe() -> Result<String, String> {
    std::env::current_exe().map(|p| p.to_string_lossy().replace('\\', "/")).map_err(|e| e.to_string())
}

/// Per-session markers a parent Claude Code puts in its children's environment (when Kodu itself was
/// started from a Claude Code terminal). Inherited, they turn off transcript saving and leak the
/// parent's session, effort and IPC socket into Kodu's sessions.
pub const INHERITED_SESSION_VARS: &[&str] = &[
    "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_CHILD_NOTES_DIR", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_EXECPATH",
];

#[tauri::command]
pub fn claude_inherited_vars() -> Vec<String> {
    INHERITED_SESSION_VARS.iter().map(|s| s.to_string()).collect()
}

// ---------------- Runs ----------------

static RUNS: LazyLock<Mutex<HashMap<String, Child>>> = LazyLock::new(Default::default);

#[derive(Clone, Serialize)]
struct LineEvent {
    id: String,
    line: String,
}

#[derive(Clone, Serialize)]
struct ExitEvent {
    id: String,
    code: Option<i32>,
    stderr: String,
}

/// Starts one headless turn: writes `input` (stream-json user message) to stdin, closes it,
/// and emits every stdout line as `claude-line`, then `claude-exit`.
#[tauri::command]
pub fn claude_run(app: AppHandle, id: String, custom: String, cwd: String, args: Vec<String>, input: String, env: HashMap<String, String>) -> Result<(), String> {
    let path = find_claude(&custom).ok_or("Claude Code is not installed. Install it from https://claude.com/claude-code (or set its path in Settings → AI).")?;
    let mut cmd = Command::new(path);
    hidden(&mut cmd).args(&args).current_dir(&cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for k in INHERITED_SESSION_VARS {
        cmd.env_remove(k);
    }
    for (k, v) in env {
        cmd.env(k, v);
    }
    run_cli(app, id, cmd, input)
}

/// Shared transport for one CLI request. Keep prompts off the process command line.
pub(crate) fn run_cli(app: AppHandle, id: String, mut cmd: Command, input: String) -> Result<(), String> {
    hidden(&mut cmd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Couldn't start AI provider: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let mut stderr = child.stderr.take().ok_or("no stderr")?;
    RUNS.lock().unwrap().insert(id.clone(), child);
    std::thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
        let _ = stdin.write_all(b"\n");
    }); // stdin drops here: EOF ends the turn after this message
    let err_buf = std::sync::Arc::new(Mutex::new(String::new()));
    let err_out = err_buf.clone();
    let err_thread = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s);
        *err_out.lock().unwrap() = s;
    });
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if !line.trim().is_empty() {
                let _ = app.emit("claude-line", LineEvent { id: id.clone(), line });
            }
        }
        let _ = err_thread.join();
        let child = RUNS.lock().unwrap().remove(&id);
        let code = child.and_then(|mut c| c.wait().ok()).and_then(|s| s.code());
        let mut stderr = err_buf.lock().unwrap().clone();
        if stderr.len() > 4000 {
            stderr = stderr[stderr.ceil_char_boundary(stderr.len() - 4000)..].to_string();
        }
        let _ = app.emit("claude-exit", ExitEvent { id, code, stderr });
    });
    Ok(())
}

#[tauri::command]
pub fn claude_cancel(id: String) {
    if let Some(mut child) = RUNS.lock().unwrap().remove(&id) {
        kill_tree(&mut child);
    }
}

// ---------------- Hook bridge ----------------

struct Bridge {
    port: u16,
    token: String,
}

static BRIDGE: Mutex<Option<Bridge>> = Mutex::new(None);
static PENDING: LazyLock<Mutex<HashMap<u64, Sender<String>>>> = LazyLock::new(Default::default);

#[derive(Clone, Serialize)]
struct HookEvent {
    req: u64,
    payload: Value,
}

/// Starts the loopback listener hooks report to (once) and returns its port and token.
#[tauri::command]
pub fn claude_bridge(app: AppHandle) -> Result<(u16, String), String> {
    let mut guard = BRIDGE.lock().unwrap();
    if let Some(b) = guard.as_ref() {
        return Ok((b.port, b.token.clone()));
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = format!("{:016x}{:016x}", rand_u64(), rand_u64());
    let expected = token.clone();
    std::thread::spawn(move || {
        let mut next: u64 = 1;
        for stream in listener.incoming().flatten() {
            let req = next;
            next += 1;
            let app = app.clone();
            let expected = expected.clone();
            std::thread::spawn(move || handle_hook(app, stream, req, &expected));
        }
    });
    *guard = Some(Bridge { port, token: token.clone() });
    Ok((port, token))
}

fn rand_u64() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    h.finish()
}

fn handle_hook(app: AppHandle, stream: TcpStream, req: u64, expected: &str) {
    let mut reader = BufReader::new(match stream.try_clone() { Ok(s) => s, Err(_) => return });
    let mut line = String::new();
    if reader.read_line(&mut line).is_err() {
        return;
    }
    let Ok(msg) = serde_json::from_str::<Value>(&line) else { return };
    if msg["token"].as_str() != Some(expected) {
        return;
    }
    let (tx, rx) = channel();
    PENDING.lock().unwrap().insert(req, tx);
    let _ = app.emit("claude-hook", HookEvent { req, payload: msg["payload"].clone() });
    // The UI answers via claude_hook_reply; approvals can take a while.
    let reply = rx.recv_timeout(Duration::from_secs(3600)).unwrap_or_default();
    PENDING.lock().unwrap().remove(&req);
    let mut stream = stream;
    let _ = stream.write_all(reply.as_bytes());
    let _ = stream.write_all(b"\n");
}

#[tauri::command]
pub fn claude_hook_reply(req: u64, reply: Value) {
    if let Some(tx) = PENDING.lock().unwrap().remove(&req) {
        let _ = tx.send(reply.to_string());
    }
}

/// `kodu --claude-hook <port> <token>`: relay one hook invocation (runs inside Claude Code).
pub fn hook_relay(port: &str, token: &str) -> i32 {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let payload: Value = serde_json::from_str(&input).unwrap_or(Value::Null);
    let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port.parse::<u16>().unwrap_or(0))) else {
        // Kodu isn't listening (closed mid-run): fall back to Claude Code's own permission rules.
        return 0;
    };
    let msg = json!({ "token": token, "payload": payload });
    if stream.write_all(format!("{msg}\n").as_bytes()).is_err() {
        return 0;
    }
    let mut reply = String::new();
    let _ = BufReader::new(stream).read_line(&mut reply);
    let reply = reply.trim();
    if !reply.is_empty() && reply != "null" {
        println!("{reply}");
    }
    0
}

// ---------------- MCP server (codebase index) ----------------

/// `kodu --mcp-index <root>`: newline-delimited JSON-RPC over stdio.
pub fn mcp_index_server(root: &str) -> i32 {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = msg.get("id").cloned() else { continue }; // notification
        let result = match msg["method"].as_str().unwrap_or("") {
            "initialize" => Ok(json!({
                "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "kodu", "version": env!("CARGO_PKG_VERSION") },
            })),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": [{
                "name": "codebase_search",
                "description": "Semantic search over Kodu's embedded index of this workspace. Use FIRST for conceptual questions (\"where do we handle retries?\", \"how is auth wired?\") instead of many Grep/Read calls; it returns the most relevant code chunks with paths and line ranges. For exact strings use Grep.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "What to look for, in natural language" },
                        "k": { "type": "integer", "description": "Max results (default 8, max 20)" },
                        "path": { "type": "string", "description": "Optional sub-folder to limit results to" }
                    },
                    "required": ["query"]
                }
            }] })),
            "tools/call" => {
                let args = &msg["params"]["arguments"];
                let query = args["query"].as_str().unwrap_or("").to_string();
                let k = args["k"].as_u64().unwrap_or(8).clamp(1, 20) as usize;
                let prefix = args["path"].as_str().unwrap_or("").trim_matches(['/', '.']).replace('\\', "/");
                let res = tauri::async_runtime::block_on(crate::index::search(root, &query, if prefix.is_empty() { k } else { k * 4 }));
                Ok(match res {
                    Ok(hits) => {
                        let text = hits
                            .iter()
                            .filter(|h| prefix.is_empty() || h.path.starts_with(&prefix))
                            .take(k)
                            .map(|h| format!("{}:{}-{} (score {:.2})\n```\n{}\n```", h.path, h.start, h.end, h.score, h.text))
                            .collect::<Vec<_>>()
                            .join("\n\n");
                        json!({ "content": [{ "type": "text", "text": if text.is_empty() { "No results.".into() } else { text } }] })
                    }
                    Err(e) => json!({ "content": [{ "type": "text", "text": e.replace("search_files", "Grep") }], "isError": true }),
                })
            }
            m => Err(json!({ "code": -32601, "message": format!("Method not found: {m}") })),
        };
        let resp = match result {
            Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e }),
        };
        if writeln!(out, "{resp}").and_then(|_| out.flush()).is_err() {
            break;
        }
    }
    0
}

// ---------------- Headroom proxy ----------------

static HEADROOM: Mutex<Option<Child>> = Mutex::new(None);

/// Finds `headroom.exe`: PATH first, then where pip / uv / pipx put scripts on Windows
/// (those folders are often not on PATH).
fn find_headroom() -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".local").join("bin")); // uv tool / pipx
    }
    // pip --user: %APPDATA%\Python\Python3xx\Scripts; per-user installs: %LOCALAPPDATA%\Programs\Python\Python3xx\Scripts
    for base in [dirs::data_dir().map(|d| d.join("Python")), dirs::data_local_dir().map(|d| d.join(r"Programs\Python"))].into_iter().flatten() {
        let mut found: Vec<PathBuf> = std::fs::read_dir(&base).into_iter().flatten().flatten().map(|e| e.path().join("Scripts")).collect();
        found.sort();
        found.reverse(); // newest Python first
        dirs.extend(found);
    }
    dirs.into_iter().map(|d| d.join("headroom.exe")).find(|p| p.is_file())
}

async fn headroom_healthy(port: u16) -> bool {
    let client = reqwest::Client::builder().timeout(Duration::from_secs(2)).build().unwrap_or_default();
    client.get(format!("http://127.0.0.1:{port}/health")).send().await.map(|r| r.status().is_success()).unwrap_or(false)
}

/// Makes sure a Headroom proxy is listening on `port`, starting `headroom proxy` if needed.
#[tauri::command]
pub async fn headroom_ensure(port: u16) -> Result<bool, String> {
    if headroom_healthy(port).await {
        return Ok(false);
    }
    {
        let mut guard = HEADROOM.lock().unwrap();
        if let Some(mut old) = guard.take() {
            kill_tree(&mut old);
        }
        let exe = find_headroom().ok_or_else(|| "Headroom isn't installed. Install it with: pip install \"headroom-ai[proxy]\" (or uv tool install \"headroom-ai[all]\"), then try again.".to_string())?;
        let child = hidden(&mut Command::new(exe))
            .args(["proxy", "--port", &port.to_string()])
            .env("HEADROOM_TELEMETRY", "off")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Headroom isn't installed. Install it with: pip install \"headroom-ai[proxy]\" (or uv tool install \"headroom-ai[all]\"), then try again.".to_string())?;
        *guard = Some(child);
    }
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if headroom_healthy(port).await {
            return Ok(true);
        }
        let exited = HEADROOM.lock().unwrap().as_mut().map(|c| matches!(c.try_wait(), Ok(Some(_)))).unwrap_or(true);
        if exited {
            return Err("Headroom exited right after starting. Run `headroom proxy` in a terminal to see why.".into());
        }
    }
    Err(format!("Headroom didn't answer on port {port} within 20 seconds."))
}

#[tauri::command]
pub async fn headroom_status(port: u16) -> bool {
    headroom_healthy(port).await
}

pub fn shutdown() {
    for (_, mut c) in RUNS.lock().unwrap().drain() {
        kill_tree(&mut c);
    }
    if let Some(mut c) = HEADROOM.lock().unwrap().take() {
        kill_tree(&mut c);
    }
}
