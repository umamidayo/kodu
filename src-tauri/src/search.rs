use serde::Serialize;
use std::path::PathBuf;

#[derive(Serialize)]
pub struct Match {
    path: String,
    line: usize,
    col: usize,
    len: usize,
    text: String,
}

/// Project-wide text search that respects .gitignore.
#[tauri::command]
pub async fn search(
    root: String,
    query: String,
    regex: bool,
    case_sensitive: bool,
    max_results: Option<usize>,
) -> Result<Vec<Match>, String> {
    let max = max_results.unwrap_or(2000);
    let pattern = if regex { query } else { regex::escape(&query) };
    let re = regex::RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        let root_path = PathBuf::from(&root);
        let mut out = Vec::new();
        for entry in ignore::WalkBuilder::new(&root_path).hidden(false).build().flatten() {
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            let path = entry.path();
            if path.components().any(|c| c.as_os_str() == ".git") {
                continue;
            }
            if entry.metadata().map(|m| m.len() > 2 * 1024 * 1024).unwrap_or(true) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(path) else { continue };
            let rel = path
                .strip_prefix(&root_path)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/");
            for (i, line) in text.lines().enumerate() {
                if let Some(m) = re.find(line) {
                    out.push(Match {
                        path: rel.clone(),
                        line: i + 1,
                        col: line[..m.start()].chars().count() + 1,
                        len: m.as_str().chars().count(),
                        text: line.chars().take(400).collect(),
                    });
                    if out.len() >= max {
                        return out;
                    }
                }
            }
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}
