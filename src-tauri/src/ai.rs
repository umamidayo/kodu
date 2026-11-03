//! Proxy to the Vercel AI Gateway (OpenAI-compatible API). The API key never reaches the webview.
use futures_util::StreamExt;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

const GATEWAY: &str = "https://ai-gateway.vercel.sh/v1";

#[derive(Default)]
pub struct AiState {
    cancelled: Mutex<HashSet<String>>,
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

fn api_key() -> Result<String, String> {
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
    api_key().is_ok()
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
        if state.cancelled.lock().unwrap().remove(&id) {
            emit(None, None, true);
            return Ok(());
        }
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
    state.cancelled.lock().unwrap().remove(&id);
    emit(None, None, true);
    Ok(())
}

#[tauri::command]
pub fn ai_cancel(state: State<AiState>, id: String) {
    state.cancelled.lock().unwrap().insert(id);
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

/// Internal helper for the codebase index (not a command).
pub async fn embed_direct(model: &str, inputs: Vec<String>) -> Result<(Vec<Vec<f32>>, Option<Value>), String> {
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
