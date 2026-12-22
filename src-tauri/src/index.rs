//! Codebase index: chunk text files, embed them via the AI Gateway, and store
//! the vectors in a sidecar file for brute-force cosine search.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, State};

const CHUNK_LINES: usize = 60;
const CHUNK_OVERLAP: usize = 10;
const BATCH: usize = 64;
const MAX_FILE: u64 = 200 * 1024;
const MAX_CHUNKS: usize = 30_000;

#[derive(Clone, Serialize)]
struct IndexProgress {
    root: String,
    done: usize,
    total: usize,
    finished: bool,
    error: Option<String>,
}

#[derive(Default)]
pub struct IndexState {
    running: AtomicBool,
    cancelled: AtomicBool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Chunk {
    pub path: String, // relative, forward slashes
    pub start: usize, // 1-based line
    pub end: usize,   // inclusive
}

#[derive(Serialize)]
pub struct IndexStatus {
    pub chunks: usize,
    pub files: usize,
    pub model: String,
    pub building: bool,
}

#[derive(Serialize, Deserialize)]
struct Store {
    model: String,
    dims: usize,
    chunks: Vec<Chunk>,
    /// Flat f32 values (quantized to i8 with ±1 scale) — dims per chunk.
    vectors: Vec<i8>,
    manifest: HashMap<String, (u64, u64)>, // rel path → (mtime secs, size)
}

fn index_file(root: &str) -> Option<PathBuf> {
    let hash: u64 = root.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ (b as u64)).wrapping_mul(0x100000001b3));
    dirs::config_dir().map(|d| d.join("Kodu").join("index").join(format!("{hash:x}.json")))
}

fn is_binary(path: &Path) -> bool {
    match std::fs::read(path) {
        Ok(bytes) => bytes.contains(&0) || std::str::from_utf8(&bytes[..bytes.len().min(1024)]).is_err(),
        Err(_) => true,
    }
}

fn skipable(rel: &str, path: &Path) -> bool {
    const SKIP_FILES: &[&str] = &["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "cargo.lock", "composer.lock", "poetry.lock", "gemfile.lock"];
    const SKIP_EXT: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "pdf", "zip", "gz", "7z", "exe", "dll", "so", "dylib", "woff", "woff2", "ttf", "otf", "mp4", "mp3", "wav", "bin", "pdb", "obj", "class", "jar", "map", "min.js"];
    const SKIP_DIRS: &[&str] = &["node_modules", ".git", "target", "dist", "build", ".next", ".kodu", "vendor"];
    if SKIP_FILES.iter().any(|s| rel.eq_ignore_ascii_case(s)) {
        return true;
    }
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        if SKIP_EXT.contains(&ext.to_ascii_lowercase().as_str()) {
            return true;
        }
    }
    rel.split('/').any(|seg| SKIP_DIRS.contains(&seg))
}

fn collect_files(root: &Path) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    for entry in ignore::WalkBuilder::new(root).hidden(false).build().flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        if path.components().any(|c| c.as_os_str() == ".git") {
            continue;
        }
        let Ok(md) = entry.metadata() else { continue };
        if md.len() > MAX_FILE {
            continue;
        }
        let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        if skipable(&rel, path) {
            continue;
        }
        out.push((path.to_path_buf(), rel));
    }
    out.sort();
    out
}

fn chunk_lines(text: &str, rel: &str) -> Vec<(Chunk, String)> {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::new();
    let step = CHUNK_LINES.saturating_sub(CHUNK_OVERLAP).max(1);
    let mut start = 0;
    while start < lines.len() {
        let end = (start + CHUNK_LINES).min(lines.len());
        let body = lines[start..end].join("\n");
        if !body.trim().is_empty() {
            out.push((Chunk { path: rel.to_string(), start: start + 1, end }, body));
        }
        if end >= lines.len() {
            break;
        }
        start += step;
    }
    out
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let (mut dot, mut na, mut nb) = (0.0f32, 0.0f32, 0.0f32);
    for i in 0..a.len().min(b.len()) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na.sqrt() * nb.sqrt())
    }
}

/// Builds (or incrementally updates) the index for `root`. Emits `index-progress`.
#[tauri::command]
pub async fn index_start(app: AppHandle, state: State<'_, IndexState>, root: String, model: String) -> Result<(), String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Err("An index build is already running.".into());
    }
    state.cancelled.store(false, Ordering::SeqCst);
    let res = build_async(&app, &state, &root, &model).await;
    state.running.store(false, Ordering::SeqCst);
    match res {
        Ok(stats) => {
            let _ = app.emit("index-progress", IndexProgress { root, done: stats.0, total: stats.0, finished: true, error: None });
            Ok(())
        }
        Err(e) => {
            let _ = app.emit("index-progress", IndexProgress { root, done: 0, total: 0, finished: true, error: Some(e.clone()) });
            Err(e)
        }
    }
}

async fn build_async(app: &AppHandle, state: &State<'_, IndexState>, root: &str, model: &str) -> Result<(usize, usize), String> {
    let root_path = PathBuf::from(root);
    let files = collect_files(&root_path);
    let file = index_file(root).ok_or("no config dir")?;
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut store: Store = std::fs::read(&file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Store>(&bytes).ok())
        .filter(|store| store.model == model)
        .unwrap_or(Store { model: model.to_string(), dims: 0, chunks: Vec::new(), vectors: Vec::new(), manifest: HashMap::new() });

    // Classify files: unchanged (keep old chunks), changed, or removed.
    let mut manifest: HashMap<String, (u64, u64)> = HashMap::new();
    let mut changed: Vec<(String, PathBuf)> = Vec::new();
    for (abs, rel) in &files {
        let Ok(md) = std::fs::metadata(abs) else { continue };
        let key = (md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0), md.len());
        manifest.insert(rel.clone(), key);
        if store.manifest.get(rel) != Some(&key) || store.model != model {
            changed.push((rel.clone(), abs.clone()));
        }
    }
    let old_paths: HashSet<String> = store.manifest.keys().cloned().collect();
    let new_paths: HashSet<String> = manifest.keys().cloned().collect();

    let keep_idx: Vec<usize> = store
        .chunks
        .iter()
        .enumerate()
        .filter(|(_, c)| !changed.iter().any(|(r, _)| r == &c.path) && new_paths.contains(&c.path))
        .map(|(i, _)| i)
        .collect();

    let mut chunks: Vec<Chunk> = Vec::with_capacity(keep_idx.len());
    let mut vectors: Vec<i8> = Vec::new();
    for &i in &keep_idx {
        chunks.push(store.chunks[i].clone());
        vectors.extend_from_slice(&store.vectors[i * store.dims..(i + 1) * store.dims]);
    }

    // Chunk the changed files.
    let mut pending: Vec<(Chunk, String)> = Vec::new();
    for (rel, abs) in &changed {
        if is_binary(abs) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(abs) else { continue };
        for (c, body) in chunk_lines(&text, rel) {
            pending.push((c, body));
            if pending.len() > MAX_CHUNKS {
                break;
            }
        }
        if pending.len() > MAX_CHUNKS {
            pending.truncate(MAX_CHUNKS);
            break;
        }
    }

    let total = pending.len();
    let mut done = 0usize;
    for batch in pending.chunks(BATCH) {
        if state.cancelled.load(Ordering::SeqCst) {
            return Err("Cancelled".into());
        }
        let inputs: Vec<String> = batch.iter().map(|(_, text)| text.clone()).collect();
        let (vecs, _) = crate::ai::embed_direct(model, inputs).await?;
        let dims = vecs.first().map(|v| v.len()).unwrap_or(0);
        if dims == 0 || vecs.len() != batch.len() || vecs.iter().any(|v| v.len() != dims) {
            return Err("Missing or inconsistent embedding vectors.".into());
        }
        if store.dims == 0 {
            store.dims = dims;
        }
        if store.dims != dims {
            return Err(format!("Embedding dimension changed ({} → {}). Clear the index and rebuild.", store.dims, dims));
        }
        for ((c, _), v) in batch.iter().zip(vecs) {
            chunks.push(c.clone());
            vectors.extend(v.iter().map(|x| ((*x).clamp(-1.0, 1.0) * 127.0).round() as i8));
        }
        done += batch.len();
        let _ = app.emit("index-progress", IndexProgress { root: root.to_owned(), done, total, finished: false, error: None });
    }

    store.chunks = chunks;
    store.vectors = vectors;
    store.manifest = manifest;
    store.model = model.to_string();
    std::fs::write(&file, serde_json::to_vec(&store).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let _ = old_paths; // removed files are dropped implicitly by the keep filter
    Ok((done, store.chunks.len()))
}

#[derive(Serialize)]
pub struct IndexHit {
    pub path: String,
    pub start: usize,
    pub end: usize,
    pub score: f32,
    pub text: String,
}

#[tauri::command]
pub async fn index_search(root: String, query: String, k: Option<usize>, path: Option<String>) -> Result<Vec<IndexHit>, String> {
    search(&root, &query, k.unwrap_or(8), path.as_deref()).await
}

/// Top-`k` chunks for `query` (also used by the `--mcp-index` server for Claude Code).
pub async fn search(root: &str, query: &str, k: usize, path: Option<&str>) -> Result<Vec<IndexHit>, String> {
    let scope = crate::search::SearchScope::new(Path::new(root), path)
        .map_err(|e| format!("Invalid search scope: {e}"))?;
    let file = index_file(root).ok_or("no config dir")?;
    let bytes = std::fs::read(&file).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "Index not built. Use search_files instead.".to_string(),
        _ => format!("Cannot read index: {e}"),
    })?;
    let store: Store = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if store.dims == 0 || store.chunks.is_empty() {
        return Err("Index not built. Use search_files instead.".to_string());
    }
    // Don't spend an embedding request if this file or directory isn't indexed.
    if !store.chunks.iter().any(|c| scope.contains(Path::new(&c.path))) {
        return Ok(Vec::new());
    }
    let (qvecs, _) = crate::ai::embed_direct(&store.model, vec![query.to_string()]).await?;
    let q = qvecs.first().filter(|v| v.len() == store.dims)
        .ok_or("Embedding dimensions changed. Rebuild the index.")?;
    ranked_hits(&store, &scope, q, k)
}

fn ranked_hits(store: &Store, scope: &crate::search::SearchScope, q: &[f32], k: usize) -> Result<Vec<IndexHit>, String> {
    let dims = store.dims;
    let mut scored: Vec<(f32, usize)> = Vec::with_capacity(store.chunks.len());
    for (i, chunk) in store.chunks.iter().enumerate() {
        if !scope.contains(Path::new(&chunk.path)) {
            continue;
        }
        let from = i * dims;
        let to = from + dims;
        if to > store.vectors.len() {
            break;
        }
        let v: Vec<f32> = store.vectors[from..to].iter().map(|b| *b as f32 / 127.0).collect();
        scored.push((cosine(q, &v), i));
    }
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let k = k.min(scored.len());
    let mut out = Vec::with_capacity(k);
    for (score, i) in scored.into_iter().take(k) {
        let c = &store.chunks[i];
        let p = scope.indexed_file(&c.path)?;
        let text = std::fs::read_to_string(&p)
            .map_err(|e| format!("Cannot read indexed file {}: {e}", c.path))?
            .lines()
            .skip(c.start.saturating_sub(1))
            .take(c.end - c.start + 1)
            .collect::<Vec<_>>()
            .join("\n");
        out.push(IndexHit { path: c.path.clone(), start: c.start, end: c.end, score, text });
    }
    Ok(out)
}

// The status bar needs counts only. Skip the vector data and chunk bodies,
// including for indexes written by previous versions.
fn status_from_bytes(bytes: &[u8]) -> Result<IndexStatus, String> {
    #[derive(Deserialize)]
    struct Counts {
        model: String,
        chunks: Vec<serde::de::IgnoredAny>,
        manifest: HashMap<String, serde::de::IgnoredAny>,
    }
    let store: Counts = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    Ok(IndexStatus { chunks: store.chunks.len(), files: store.manifest.len(), model: store.model, building: false })
}

#[tauri::command]
pub async fn index_status(root: String) -> Result<IndexStatus, String> {
    let file = index_file(&root).ok_or("no config dir")?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(file).map_err(|_| "Index not built.".to_string())?;
        status_from_bytes(&bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn index_clear(root: String) -> Result<(), String> {
    let file = index_file(&root).ok_or("no config dir")?;
    match std::fs::remove_file(file) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn index_cancel(state: State<'_, IndexState>) {
    state.cancelled.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod search_tests {
    use super::*;
    use crate::search::SearchScope;

    #[test]
    fn reads_counts_from_existing_index_format() {
        let bytes = br#"{
            "model": "ollama/test", "dims": 2,
            "chunks": [{"path":"a","start":1,"end":60},{"path":"a","start":51,"end":61}],
            "vectors": [-7,15,2,23], "manifest": {"a":[101,3000]}
        }"#;
        let status = status_from_bytes(bytes).unwrap();
        assert_eq!((status.chunks, status.files), (2, 1));
        assert_eq!(status.model, "ollama/test");
        assert!(status_from_bytes(b"{}").is_err());
    }

    #[test]
    fn scopes_before_ranking_and_never_returns_unrelated_hits() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let paths = ["src-other/unrelated.rs", "src/index.rs", "src/search.rs"];
        let store = Store {
            model: String::new(),
            dims: 2,
            chunks: paths.map(|path| Chunk { path: path.into(), start: 1, end: 1 }).to_vec(),
            vectors: vec![127, 0, 127, 60, 0, 127],
            manifest: HashMap::new(),
        };
        let find = |path| {
            let scope = SearchScope::new(root, Some(path)).unwrap();
            ranked_hits(&store, &scope, &[1.0, 0.0], 1).unwrap()
        };
        assert_eq!(find("src")[0].path, "src/index.rs");
        assert_eq!(find(r"src\search.rs")[0].path, "src/search.rs");
        assert!(find("Cargo.toml").is_empty());
    }
}
