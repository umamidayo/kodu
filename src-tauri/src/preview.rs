//! Local web preview: a static file server for plain sites and a reverse proxy for dev servers
//! (Vite, Next, ...). Both listen on 127.0.0.1 only and inject a small script into HTML pages that
//! reports console output and errors to the Kodu window (via postMessage) for the preview console
//! and the AI agent.
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

const INJECT: &str = concat!(r#"<script data-kodu-preview>(function(){if(window.__koduPreview)return;window.__koduPreview=1;
var post=function(m){try{m.__kodu=1;m.url=location.href;top.postMessage(m,"*")}catch(e){}};
var fmt=function(a){try{if(a instanceof Error)return a.stack||String(a);if(typeof a==="object"&&a!==null)return JSON.stringify(a);return String(a)}catch(e){return String(a)}};
["log","info","warn","error","debug"].forEach(function(l){var o=console[l];console[l]=function(){post({type:"log",level:l,text:Array.prototype.map.call(arguments,fmt).join(" ")});return o.apply(console,arguments)}});
addEventListener("error",function(e){if(e.message)post({type:"log",level:"error",text:e.message+(e.filename?" ("+e.filename+":"+e.lineno+":"+e.colno+")":"")});else if(e.target&&e.target!==window){post({type:"log",level:"error",text:"Failed to load "+(e.target.src||e.target.href||e.target.tagName)})}},true);
addEventListener("unhandledrejection",function(e){var r=e.reason;post({type:"log",level:"error",text:"Unhandled promise rejection: "+(r&&r.stack||r)})});
var nav=function(){post({type:"nav",title:document.title})};
["pushState","replaceState"].forEach(function(k){var o=history[k];history[k]=function(){var r=o.apply(this,arguments);nav();return r}});
addEventListener("popstate",nav);addEventListener("hashchange",nav);addEventListener("load",nav);nav();
addEventListener("message",function(e){var d=e.data;if(!d||!d.__koduCmd)return;if(d.__koduCmd==="back")history.back();if(d.__koduCmd==="forward")history.forward()});
"#, include_str!("preview-check.js"), "})();</script>");

#[derive(Default)]
pub struct PreviewState {
    servers: Mutex<HashMap<String, u16>>,
}

// The UI briefly presents the local iframe in the top layer at (0, 0).
// Never expose an arbitrary protocol method, expression, URL or desktop capture.
#[tauri::command]
pub async fn preview_capture(
    window: tauri::WebviewWindow,
    state: State<'_, PreviewState>,
    port: u16,
    width: u32,
    height: u32,
) -> Result<String, String> {
    if window.label() != "main"
        || !(1..=1600).contains(&width)
        || !(1..=1200).contains(&height)
        || !state.servers.lock().unwrap().values().any(|&p| p == port)
    {
        return Err("Invalid preview capture".into());
    }
    #[cfg(not(windows))]
    return Err("Preview capture requires Windows WebView2".into());

    #[cfg(windows)]
    {
        use webview2_com::{CallDevToolsProtocolMethodCompletedHandler as Callback, CoTaskMemPWSTR};
        let params = serde_json::json!({
            "format": "jpeg", "quality": 82, "captureBeyondViewport": false,
            "clip": {"x": 0, "y": 0, "width": width, "height": height, "scale": 1}
        }).to_string();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        // Tauri runs this closure on the WebView2 UI thread. The callback must
        // complete asynchronously so the same thread can process browser events.
        window.with_webview(move |view| unsafe {
            let method = CoTaskMemPWSTR::from("Page.captureScreenshot");
            let args = CoTaskMemPWSTR::from(params.as_str());
            let done = tx.clone();
            let handler = Callback::create(Box::new(move |result, json| {
                let _ = done.send(result.map(|_| json).map_err(|e| e.to_string()));
                Ok(())
            }));
            let called = view.controller().CoreWebView2().and_then(|webview| {
                webview.CallDevToolsProtocolMethod(
                    *method.as_ref().as_pcwstr(), *args.as_ref().as_pcwstr(), &handler,
                )
            });
            if let Err(err) = called { let _ = tx.send(Err(err.to_string())); }
        }).map_err(|e| e.to_string())?;
        let response = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv())
            .await.map_err(|_| "Preview capture timed out")?.ok_or("Preview capture unavailable")??;
        if response.len() > 2_000_000 { return Err("Capture too large. Try a narrower viewport.".into()); }
        #[derive(serde::Deserialize)]
        struct Capture { data: String }
        let capture: Capture = serde_json::from_str(&response).map_err(|_| "No screenshot available")?;
        Ok(capture.data)
    }
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// Reads an HTTP head; returns it (including the blank line) plus any body bytes read past it.
fn read_head(stream: &mut TcpStream) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 8192];
    loop {
        let n = stream.read(&mut tmp)?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = find(&buf, b"\r\n\r\n") {
            let rest = buf.split_off(pos + 4);
            return Ok((buf, rest));
        }
        if buf.len() > 256 * 1024 {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
}

fn header<'a>(headers: &'a [String], name: &str) -> Option<&'a str> {
    headers.iter().find_map(|h| {
        let (k, v) = h.split_once(':')?;
        k.trim().eq_ignore_ascii_case(name).then(|| v.trim())
    })
}

/// Inserts the reporting script right after <head> (or <html>, or at the start).
fn inject(body: &[u8]) -> Vec<u8> {
    let lower = String::from_utf8_lossy(body).to_ascii_lowercase();
    let at = ["<head", "<html"]
        .iter()
        .find_map(|tag| lower.find(tag).and_then(|i| lower[i..].find('>').map(|j| i + j + 1)))
        .unwrap_or(0);
    let mut out = Vec::with_capacity(body.len() + INJECT.len());
    out.extend_from_slice(&body[..at]);
    out.extend_from_slice(INJECT.as_bytes());
    out.extend_from_slice(&body[at..]);
    out
}

fn respond(s: &mut TcpStream, status: &str, content_type: &str, extra: &str, body: &[u8], head_only: bool) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n{extra}\r\n",
        body.len()
    );
    let _ = s.write_all(head.as_bytes());
    if !head_only {
        let _ = s.write_all(body);
    }
}

fn error_page(title: &str, detail: &str) -> Vec<u8> {
    let page = format!(
        "<!doctype html><html><head><meta charset=utf-8><title>{title}</title></head><body style=\"font:14px system-ui;padding:32px;color:#444\"><h2>{title}</h2><p>{detail}</p></body></html>"
    );
    inject(page.as_bytes())
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn content_type(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "wasm" => "application/wasm",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn serve_static(mut s: TcpStream, root: PathBuf) {
    let Ok((head, _)) = read_head(&mut s) else { return };
    let head = String::from_utf8_lossy(&head);
    let mut parts = head.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let target = parts.next().unwrap_or("/");
    let head_only = method == "HEAD";
    let raw_path = target.split(['?', '#']).next().unwrap_or("/");
    let path = percent_decode(raw_path);

    let mut file = root.clone();
    for seg in path.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains('\\') || seg.contains(':') {
            return respond(&mut s, "403 Forbidden", "text/html; charset=utf-8", "", &error_page("Forbidden", "That path is outside the previewed folder."), head_only);
        }
        file.push(seg);
    }
    if file.is_dir() {
        if !path.ends_with('/') {
            // Redirect so relative links inside index.html resolve against the folder.
            return respond(&mut s, "301 Moved Permanently", "text/plain", &format!("Location: {raw_path}/\r\n"), b"", head_only);
        }
        file.push("index.html");
    }
    if !file.exists() && file.extension().is_none() {
        file.set_extension("html");
    }
    match std::fs::read(&file) {
        Ok(body) => {
            let ct = content_type(&file);
            let body = if ct.starts_with("text/html") { inject(&body) } else { body };
            respond(&mut s, "200 OK", ct, "", &body, head_only);
        }
        Err(_) => respond(&mut s, "404 Not Found", "text/html; charset=utf-8", "", &error_page("404 — Not found", &format!("No file at <code>{}</code> in the previewed folder.", path.replace('<', "&lt;"))), head_only),
    }
}

/// Copies bytes both ways until either side closes (used for WebSockets).
fn pipe(a: TcpStream, b: TcpStream) {
    let (Ok(mut a2), Ok(mut b2)) = (a.try_clone(), b.try_clone()) else { return };
    let (mut a, mut b) = (a, b);
    std::thread::spawn(move || {
        let _ = io::copy(&mut a, &mut b2);
        let _ = b2.shutdown(std::net::Shutdown::Write);
    });
    let _ = io::copy(&mut b, &mut a2);
    let _ = a2.shutdown(std::net::Shutdown::Write);
}

/// Decodes a chunked body (best effort).
fn dechunk(mut data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(eol) = find(data, b"\r\n") {
        let size_str = String::from_utf8_lossy(&data[..eol]);
        let Ok(size) = usize::from_str_radix(size_str.split(';').next().unwrap_or("").trim(), 16) else { break };
        if size == 0 || data.len() < eol + 2 + size {
            break;
        }
        out.extend_from_slice(&data[eol + 2..eol + 2 + size]);
        data = &data[(eol + 4 + size).min(data.len())..];
    }
    out
}

struct Upstream {
    addr: String,   // host:port
    origin: String, // http://host:port
    /// The address that last connected. "localhost" resolves to both ::1 and 127.0.0.1, and a dev
    /// server usually listens on only one; trying the wrong one first costs ~2s per request on Windows.
    working: Mutex<Option<std::net::SocketAddr>>,
}

impl Upstream {
    fn connect(&self) -> io::Result<TcpStream> {
        use std::net::ToSocketAddrs;
        let timeout = std::time::Duration::from_millis(400);
        let known = *self.working.lock().unwrap();
        if let Some(addr) = known {
            if let Ok(s) = TcpStream::connect_timeout(&addr, timeout) {
                return Ok(s);
            }
        }
        let mut last_err = io::Error::new(io::ErrorKind::NotFound, "no address");
        for addr in self.addr.to_socket_addrs()?.filter(|a| Some(*a) != known) {
            match TcpStream::connect_timeout(&addr, timeout) {
                Ok(s) => {
                    *self.working.lock().unwrap() = Some(addr);
                    return Ok(s);
                }
                Err(e) => last_err = e,
            }
        }
        Err(last_err)
    }
}

fn proxy_conn(mut client: TcpStream, up: &Upstream, proxy_origin: &str) {
    let Ok((head, rest)) = read_head(&mut client) else { return };
    let head = String::from_utf8_lossy(&head).into_owned();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("").to_string();
    let headers: Vec<String> = lines.filter(|l| !l.is_empty()).map(String::from).collect();
    let mut rl = request_line.split(' ');
    let (method, target) = (rl.next().unwrap_or("GET").to_string(), rl.next().unwrap_or("/").to_string());

    let Ok(mut server) = up.connect() else {
        let page = error_page("Dev server not reachable", &format!("Couldn't connect to <code>{}</code>. Is the dev server running?", up.origin));
        return respond(&mut client, "502 Bad Gateway", "text/html; charset=utf-8", "", &page, method == "HEAD");
    };
    let rewrite = |v: &str| v.replace(proxy_origin, &up.origin);
    let is_upgrade = header(&headers, "upgrade").is_some();

    // Forward the request. Plain requests are sent as HTTP/1.0 without compression so the
    // response is close-delimited and HTML can be rewritten; upgrades (WebSockets) pass through.
    let mut out = format!("{method} {target} {}\r\n", if is_upgrade { "HTTP/1.1" } else { "HTTP/1.0" });
    for h in &headers {
        let name = h.split(':').next().unwrap_or("").trim().to_ascii_lowercase();
        match name.as_str() {
            "host" => out.push_str(&format!("Host: {}\r\n", up.addr)),
            "origin" | "referer" => out.push_str(&rewrite(h)),
            "connection" | "keep-alive" | "proxy-connection" | "accept-encoding" if !is_upgrade => continue,
            _ => out.push_str(h),
        }
        if !matches!(name.as_str(), "host") {
            out.push_str("\r\n");
        }
    }
    if !is_upgrade {
        out.push_str("Connection: close\r\n");
    }
    out.push_str("\r\n");
    if server.write_all(out.as_bytes()).is_err() || server.write_all(&rest).is_err() {
        return;
    }
    if is_upgrade {
        return pipe(client, server);
    }
    if let Some(len) = header(&headers, "content-length").and_then(|v| v.parse::<u64>().ok()) {
        let remaining = len.saturating_sub(rest.len() as u64);
        if remaining > 0 {
            let _ = io::copy(&mut (&client).take(remaining), &mut server);
        }
    }

    let Ok((rhead, body_start)) = read_head(&mut server) else { return };
    let rhead = String::from_utf8_lossy(&rhead).into_owned();
    let mut rlines = rhead.split("\r\n");
    let status_line = rlines.next().unwrap_or("HTTP/1.1 200 OK").to_string();
    let rheaders: Vec<String> = rlines.filter(|l| !l.is_empty()).map(String::from).collect();
    let is_html = header(&rheaders, "content-type").map(|c| c.contains("text/html")).unwrap_or(false);
    let chunked = header(&rheaders, "transfer-encoding").map(|v| v.contains("chunked")).unwrap_or(false);

    let mut head_out = format!("{status_line}\r\n");
    for h in &rheaders {
        let name = h.split(':').next().unwrap_or("").trim().to_ascii_lowercase();
        if name == "connection" || name == "keep-alive" || (is_html && (name == "content-length" || name == "transfer-encoding" || name == "content-security-policy")) {
            continue;
        }
        head_out.push_str(&if name == "location" { h.replace(&up.origin, proxy_origin) } else { h.clone() });
        head_out.push_str("\r\n");
    }
    head_out.push_str("Connection: close\r\n");

    if is_html && method != "HEAD" {
        let mut body = body_start;
        let _ = server.read_to_end(&mut body);
        if chunked {
            body = dechunk(&body);
        }
        let body = inject(&body);
        head_out.push_str(&format!("Content-Length: {}\r\n\r\n", body.len()));
        let _ = client.write_all(head_out.as_bytes());
        let _ = client.write_all(&body);
    } else {
        head_out.push_str("\r\n");
        let _ = client.write_all(head_out.as_bytes());
        let _ = client.write_all(&body_start);
        let _ = io::copy(&mut server, &mut client);
    }
}

fn listen<F>(handler: F) -> Result<u16, String>
where
    F: Fn(TcpStream, u16) + Send + Sync + Clone + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let h = handler.clone();
            std::thread::spawn(move || h(stream, port));
        }
    });
    Ok(port)
}

/// Serves `root` as a static site; returns the port (reused per folder).
#[tauri::command]
pub fn preview_serve(state: State<PreviewState>, root: String) -> Result<u16, String> {
    let key = format!("dir:{}", root.to_lowercase());
    if let Some(p) = state.servers.lock().unwrap().get(&key) {
        return Ok(*p);
    }
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err(format!("{root} is not a folder"));
    }
    let port = listen(move |s, _| serve_static(s, root_path.clone()))?;
    state.servers.lock().unwrap().insert(key, port);
    Ok(port)
}

/// Proxies an http:// dev server (e.g. http://localhost:5173); returns the port (reused per origin).
#[tauri::command]
pub fn preview_proxy(state: State<PreviewState>, target: String) -> Result<u16, String> {
    let rest = target
        .strip_prefix("http://")
        .ok_or("Only http:// dev servers can be proxied")?;
    let host_port = rest.split(['/', '?', '#']).next().unwrap_or("").replace("0.0.0.0", "localhost");
    if host_port.is_empty() {
        return Err("Invalid URL".into());
    }
    let addr = if host_port.contains(':') && !host_port.ends_with(']') { host_port.clone() } else { format!("{host_port}:80") };
    let key = format!("proxy:{}", addr.to_lowercase());
    if let Some(p) = state.servers.lock().unwrap().get(&key) {
        return Ok(*p);
    }
    let up = std::sync::Arc::new(Upstream { origin: format!("http://{host_port}"), addr, working: Mutex::new(None) });
    let port = listen(move |s, port| proxy_conn(s, &up, &format!("http://127.0.0.1:{port}")))?;
    state.servers.lock().unwrap().insert(key, port);
    Ok(port)
}
