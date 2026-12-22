//! Proxy to the Vercel AI Gateway (OpenAI-compatible API). The API key never reaches the webview.
use futures_util::{future::{AbortHandle, Abortable}, StreamExt};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

const GATEWAY: &str = "https://ai-gateway.vercel.sh/v1";

#[derive(Default)]
pub struct AiState {
    active: Mutex<HashMap<String, AbortHandle>>,
    client: reqwest::Client,
}

#[derive(Clone, serde::Serialize)]
struct AiEvent {
    id: String,
    data: Option<String>,
    error: Option<String>,
    done: bool,
}

fn key_file() -> Option<std::path::PathBuf> {
    dirs::config_dir().map(|d| d.join("Kodu").join("gateway.key"))
}

// Also used by the separate index MCP process. Fail closed on missing/invalid settings.
fn settings() -> Value {
    dirs::config_dir().and_then(|d| std::fs::read_to_string(d.join("Kodu/settings.json")).ok())
        .and_then(|raw| serde_json::from_str(&raw.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n")).ok())
        .unwrap_or(Value::Null)
}

fn api_key() -> Result<String, String> {
    let settings = settings();
    if settings["ai.gatewayEnabled"] != true || settings["ai.planOnly"] == true {
        return Err("Vercel AI Gateway is off. Choose another provider in Settings → AI.".into());
    }
    stored_key()
}

fn stored_key() -> Result<String, String> {
    if let Some(k) = key_file().and_then(|f| std::fs::read_to_string(f).ok()) {
        if !k.trim().is_empty() {
            return Ok(k.trim().to_string());
        }
    }
    if let Ok(k) = std::env::var("AI_GATEWAY_API_KEY") {
        if !k.trim().is_empty() {
            return Ok(k.trim().to_string());
        }
    }
    // The user env var may have been set after our parent process started; read the registry directly.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if let Ok(out) = std::process::Command::new("reg")
            .args(["query", "HKCU\\Environment", "/v", "AI_GATEWAY_API_KEY"])
            .creation_flags(0x0800_0000)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(k) = text
                .lines()
                .find(|l| l.contains("AI_GATEWAY_API_KEY"))
                .and_then(|l| l.split_whitespace().last())
            {
                if k != "AI_GATEWAY_API_KEY" {
                    return Ok(k.to_string());
                }
            }
        }
    }
    Err("No AI Gateway API key. Run \"AI: Set API Key\" from the command palette (Ctrl+Shift+P).".into())
}

async fn error_text(resp: reqwest::Response) -> String {
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|v| v["error"]["message"].as_str().map(String::from))
        .unwrap_or(body);
    format!("{status}: {msg}")
}

#[tauri::command]
pub fn ai_key_status() -> bool {
    stored_key().is_ok()
}

#[tauri::command]
pub fn ai_set_key(key: String) -> Result<(), String> {
    let f = key_file().ok_or("No config directory")?;
    std::fs::create_dir_all(f.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(f, key.trim()).map_err(|e| e.to_string())
}

/// GET helper for /models and /credits.
#[tauri::command]
pub async fn ai_get(state: State<'_, AiState>, path: String) -> Result<Value, String> {
    let resp = state
        .client
        .get(format!("{GATEWAY}{path}"))
        .bearer_auth(api_key()?)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(error_text(resp).await);
    }
    resp.json().await.map_err(|e| e.to_string())
}

/// Non-streaming chat completion (autocomplete, commit messages, inline edits).
#[tauri::command]
pub async fn ai_complete(state: State<'_, AiState>, body: Value) -> Result<Value, String> {
    let resp = state
        .client
        .post(format!("{GATEWAY}/chat/completions"))
        .bearer_auth(api_key()?)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(error_text(resp).await);
    }
    resp.json().await.map_err(|e| e.to_string())
}

/// Streaming chat completion. Emits `ai-event` with each SSE `data:` payload, then `done`.
#[tauri::command]
pub async fn ai_stream(app: AppHandle, state: State<'_, AiState>, id: String, body: Value) -> Result<(), String> {
    let (handle, registration) = AbortHandle::new_pair();
    state.active.lock().unwrap().insert(id.clone(), handle);
    let stream = stream_gateway(app, &state, id.clone(), body);
    let result = Abortable::new(stream, registration).await;
    state.active.lock().unwrap().remove(&id);
    result.unwrap_or(Ok(()))
}

async fn stream_gateway(app: AppHandle, state: &AiState, id: String, body: Value) -> Result<(), String> {
    let emit = |data: Option<String>, error: Option<String>, done: bool| {
        let _ = app.emit("ai-event", AiEvent { id: id.clone(), data, error, done });
    };
    let key = match api_key() {
        Ok(k) => k,
        Err(e) => {
            emit(None, Some(e), true);
            return Ok(());
        }
    };
    let resp = match state
        .client
        .post(format!("{GATEWAY}/chat/completions"))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            emit(None, Some(e.to_string()), true);
            return Ok(());
        }
    };
    if !resp.status().is_success() {
        emit(None, Some(error_text(resp).await), true);
        return Ok(());
    }

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => buf.extend_from_slice(&bytes),
            Err(e) => {
                emit(None, Some(e.to_string()), true);
                return Ok(());
            }
        }
        while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line);
            if let Some(data) = line.trim().strip_prefix("data:") {
                let data = data.trim();
                if data != "[DONE]" {
                    emit(Some(data.to_string()), None, false);
                }
            }
        }
    }
    emit(None, None, true);
    Ok(())
}

#[tauri::command]
pub fn ai_cancel(state: State<AiState>, id: String) {
    if let Some(handle) = state.active.lock().unwrap().remove(&id) {
        handle.abort();
    }
}

/// Embeddings endpoint (used by the codebase index).
#[tauri::command]
pub async fn ai_embed(state: State<'_, AiState>, model: String, inputs: Vec<String>) -> Result<(Vec<Vec<f32>>, Option<Value>), String> {
    let resp = state
        .client
        .post(format!("{GATEWAY}/embeddings"))
        .bearer_auth(api_key()?)
        .json(&serde_json::json!({ "model": model, "input": inputs }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(error_text(resp).await);
    }
    let v: Value = resp.json().await.map_err(|e| e.to_string())?;
    let vectors: Vec<Vec<f32>> = v["data"]
        .as_array()
        .ok_or("unexpected embeddings response")?
        .iter()
        .map(|d| {
            d["embedding"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_f64().map(|f| f as f32)).collect())
                .unwrap_or_default()
        })
        .collect();
    Ok((vectors, v.get("usage").cloned()))
}

async fn ollama(endpoint: &str, body: Value) -> Result<Value, String> {
    let model = body["model"].as_str().unwrap_or_default();
    if model.is_empty() || model.ends_with(":cloud") || model.ends_with("-cloud") {
        return Err("Choose an installed local Ollama model.".into());
    }
    let res = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(180)).build().map_err(|e| e.to_string())?
        .post(format!("http://127.0.0.1:11434/api/{endpoint}")).json(&body)
        .send().await.map_err(|e| format!("Cannot reach local Ollama. Is it running? {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Ollama: {}", error_text(res).await));
    }
    res.json().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ollama_chat(state: State<'_, AiState>, id: Option<String>, model: String, messages: Value, limit: Option<u32>) -> Result<Value, String> {
    let mut body = serde_json::json!({"model":model,"messages":messages,"stream":false});
    if let Some(n) = limit {
        body["options"] = serde_json::json!({"num_predict":n});
    }
    let Some(id) = id else { return ollama("chat", body).await };
    let (handle, registration) = AbortHandle::new_pair();
    state.active.lock().unwrap().insert(id.clone(), handle);
    let result = Abortable::new(ollama("chat", body), registration).await;
    state.active.lock().unwrap().remove(&id);
    result.map_err(|_| "Cancelled".to_string())?
}

/// Internal helper for the codebase index (also called by Claude's MCP bridge).
pub async fn embed_direct(model: &str, inputs: Vec<String>) -> Result<(Vec<Vec<f32>>, Option<Value>), String> {
    if settings()["ai.indexModel"] != model {
        return Err("Embedding provider changed. Rebuild the codebase index before searching.".into());
    }
    if let Some(local) = model.strip_prefix("ollama/") {
        let mut v = ollama("embed", serde_json::json!({"model":local,"input":inputs})).await?;
        let vectors = serde_json::from_value(v["embeddings"].take()).map_err(|e| e.to_string())?;
        return Ok((vectors, None));
    }
    let client = reqwest::Client::new();
    let resp = client
        .post(format!("{GATEWAY}/embeddings"))
        .bearer_auth(api_key()?)
        .json(&serde_json::json!({ "model": model, "input": inputs }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(error_text(resp).await);
    }
    let v: Value = resp.json().await.map_err(|e| e.to_string())?;
    let vectors: Vec<Vec<f32>> = v["data"]
        .as_array()
        .ok_or("unexpected embeddings response")?
        .iter()
        .map(|d| {
            d["embedding"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_f64().map(|f| f as f32)).collect())
                .unwrap_or_default()
        })
        .collect();
    Ok((vectors, v.get("usage").cloned()))
}
