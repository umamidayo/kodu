//! Fetches web pages for links attached to the AI chat (the webview itself can't, due to CORS).
use serde::Serialize;
use std::time::Duration;

#[derive(Serialize)]
pub struct FetchedPage {
    status: u16,
    content_type: String,
    final_url: String,
    body: String,
    truncated: bool,
}

const MAX_BYTES: usize = 3 * 1024 * 1024;

#[tauri::command]
pub async fn fetch_url(url: String) -> Result<FetchedPage, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Only http(s) links can be fetched".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Kodu/0.1")
        .build()
        .map_err(|e| e.to_string())?;
    let mut resp = client
        .get(&url)
        .header("Accept", "text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.5")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let textual = content_type.is_empty()
        || ["text/", "json", "xml", "javascript", "markdown"].iter().any(|t| content_type.contains(t));
    if !textual {
        return Ok(FetchedPage { status, content_type, final_url, body: String::new(), truncated: false });
    }
    let mut bytes: Vec<u8> = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_BYTES {
            bytes.truncate(MAX_BYTES);
            truncated = true;
            break;
        }
    }
    Ok(FetchedPage { status, content_type, final_url, body: String::from_utf8_lossy(&bytes).into_owned(), truncated })
}

#[derive(Serialize)]
pub struct WebResult {
    title: String,
    url: String,
    snippet: String,
}

/// Extracts the escaped-JSON blobs DuckDuckGo inlines in its results page.
fn ddg_results(body: &str, limit: usize) -> Vec<WebResult> {
    let mut out = Vec::new();
    let mut from = 0;
    while out.len() < limit {
        let Some(start) = body[from..].find("{\"t\":") else { break };
        let start = from + start;
        // Find the matching end by scanning for the closing "},"
        let Some(end_rel) = body[start..].find("},\"") else { break };
        let blob = &body[start..start + end_rel + 1];
        from = start + end_rel + 1;
        let Ok(v) = serde_json::from_str::<serde_json::Value>(blob) else { continue };
        let title = v["t"].as_str().unwrap_or("").to_string();
        let url = v["u"].as_str().unwrap_or("").to_string();
        let snippet = v["s"].as_str().unwrap_or("").to_string();
        if url.is_empty() || !url.starts_with("http") {
            continue;
        }
        out.push(WebResult { title, url, snippet });
    }
    out
}

/// Web search via DuckDuckGo's HTML endpoint (no API key). Used by the agent's web_search tool.
#[tauri::command]
pub async fn web_search(query: String, max_results: Option<usize>) -> Result<Vec<WebResult>, String> {
    let max = max_results.unwrap_or(8).min(15);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("https://html.duckduckgo.com/html/?q={}", urlencode_query(&query));
    let resp = client
        .get(url)
        .header("Accept", "text/html,application/xhtml+xml")
        .header("Accept-Language", "en-US,en;q=0.9")
        .header("Referer", "https://duckduckgo.com/")
        .header("Sec-Fetch-Mode", "navigate")
        .header("Sec-Fetch-Dest", "document")
        .send()
        .await
        .map_err(|e| format!("Search failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Search failed: HTTP {}", resp.status()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    let mut results: Vec<WebResult> = results_anchors(&body)
        .into_iter()
        .take(max)
        .map(|(title, url, snippet)| WebResult { title, url, snippet })
        .collect();
    if results.is_empty() {
        results = ddg_results(&body, max);
    }
    if results.is_empty() {
        return Err("No results (the search engine may be rate-limiting; try again shortly).".into());
    }
    Ok(results)
}

/// Fallback parser: (title, url, snippet) triples from `<a rel="nofollow" class="result__a" href="…">title</a>`.
fn results_anchors(body: &str) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    let mut rest = body;
    while let Some(pos) = rest.find("class=\"result__a\"") {
        rest = &rest[pos..];
        let Some(hstart) = rest.find("href=\"") else { break };
        let after = &rest[hstart + 6..];
        let Some(hend) = after.find('"') else { break };
        let href = after[..hend].to_string();
        // DuckDuckGo wraps URLs: //duckduckgo.com/l/?uddg=<encoded>&rut=…
        let url = if let Some(u) = href.find("uddg=") {
            let raw = &href[u + 5..];
            let raw = raw.split('&').next().unwrap_or(raw);
            urldecode(raw)
        } else {
            href.clone()
        };
        let after_href = &after[hend + 1..];
        let Some(tstart) = after_href.find('>') else { break };
        let after_tag = &after_href[tstart + 1..];
        let Some(tend) = after_tag.find("</a>") else { break };
        let title = strip_tags(&after_tag[..tend]);
        // Snippet: the next result__snippet block, if present.
        let tail = &after_tag[tend + 4..];
        let snippet = tail
            .find("class=\"result__snippet\"")
            .and_then(|sp| {
                let t2 = &tail[sp..];
                let gt = t2.find('>')?;
                let end = t2[gt + 1..].find("</a>").or_else(|| t2[gt + 1..].find("</td>"))?;
                Some(strip_tags(&t2[gt + 1..gt + 1 + end]))
            })
            .unwrap_or_default();
        if url.starts_with("http") && !title.is_empty() {
            out.push((title, url, snippet));
        }
        rest = tail;
        if out.len() >= 15 {
            break;
        }
    }
    out
}

fn strip_tags(s: &str) -> String {
    let mut out = String::new();
    let mut depth = 0usize;
    for c in s.chars() {
        match c {
            '<' => depth += 1,
            '>' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    html_entity(&out).split_whitespace().collect::<Vec<_>>().join(" ")
}

fn html_entity(s: &str) -> String {
    s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#x27;", "'").replace("&#39;", "'").replace("&nbsp;", " ")
}

/// Percent-encoding for a query-string value.
fn urlencode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn urldecode(s: &str) -> String {    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
