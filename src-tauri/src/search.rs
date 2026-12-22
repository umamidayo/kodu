use serde::Serialize;
use std::path::{Component, Path, PathBuf};

/// Resolve the same file or directory for both search tools. Keep paths relative
/// to the workspace so result paths and ignore rules are independent of scope.
pub(crate) struct SearchScope {
    root: PathBuf,
    relative: PathBuf,
    file: bool,
}

impl SearchScope {
    pub(crate) fn new(root: &Path, path: Option<&str>) -> Result<Self, String> {
        let rel = path.unwrap_or(".").replace('\\', "/");
        let input = Path::new(&rel);
        if rel.contains(':')
            || !input
                .components()
                .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
        {
            return Err("Search path must be a workspace-relative file or directory.".into());
        }
        let target = root
            .join(input)
            .canonicalize()
            .map_err(|e| format!("Cannot open search path '{rel}': {e}"))?;
        let root = root
            .canonicalize()
            .map_err(|e| format!("Cannot open workspace: {e}"))?;
        let relative = target
            .strip_prefix(&root)
            .map_err(|_| "Search path escapes the workspace.")?
            .to_path_buf();
        if relative
            .components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
        {
            return Err("The .git directory is excluded from search.".into());
        }
        Ok(Self {
            root,
            relative,
            file: target.is_file(),
        })
    }

    pub(crate) fn contains(&self, path: &Path) -> bool {
        if self.file {
            path == self.relative
        } else {
            path.starts_with(&self.relative)
        }
    }

    /// Index paths are persisted and could now point at a symlink or a moved file.
    pub(crate) fn indexed_file(&self, rel: &str) -> Result<PathBuf, String> {
        if rel.contains(':') {
            return Err("Invalid indexed path. Rebuild the index.".into());
        }
        let mut path = self.root.clone();
        for part in Path::new(rel).components() {
            if !matches!(part, Component::Normal(_))
                || part.as_os_str().eq_ignore_ascii_case(".git")
            {
                return Err("Invalid indexed path. Rebuild the index.".into());
            }
            path.push(part);
        }
        if path.canonicalize().as_deref().ok() != Some(path.as_path()) {
            return Err(format!("Indexed path changed: {rel}. Rebuild the index."));
        }
        Ok(path)
    }
}

#[derive(Debug, Serialize)]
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
    path: Option<String>,
) -> Result<Vec<Match>, String> {
    let max = max_results.unwrap_or(2000);
    let pattern = if regex { query } else { regex::escape(&query) };
    let re = regex::RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        search_text(Path::new(&root), path.as_deref(), &re, max)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn search_text(
    root: &Path,
    path: Option<&str>,
    re: &regex::Regex,
    max: usize,
) -> Result<Vec<Match>, String> {
    let scope = SearchScope::new(root, path)?;
    let mut out = Vec::new();
    let mut walk = ignore::WalkBuilder::new(root);
    // Walk from the root so a directly requested file cannot bypass .gitignore.
    // Prune unrelated subtrees before reading contents or counting matches.
    let target = root.join(&scope.relative);
    let whole_workspace = scope.relative.as_os_str().is_empty();
    walk.hidden(false).filter_entry(move |e| {
        !e.file_name().eq_ignore_ascii_case(".git")
            && (whole_workspace || target.starts_with(e.path()) || e.path().starts_with(&target))
    });
    let mut visited = false;
    for entry in walk.build().flatten() {
        if !visited && entry.path().strip_prefix(root).ok() == Some(scope.relative.as_path()) {
            visited = true;
        }
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        match entry.metadata() {
            Ok(m) if m.len() <= 2 * 1024 * 1024 => {}
            Ok(_) if scope.file => return Err("File exceeds the 2 MiB text search limit.".into()),
            Err(e) if scope.file => return Err(format!("Cannot read file metadata: {e}")),
            _ => continue,
        }
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(e) if scope.file => return Err(format!("Cannot read file as UTF-8: {e}")),
            Err(_) => continue,
        };
        let rel = path
            .strip_prefix(root)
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
                    return Ok(out);
                }
            }
        }
    }
    if !visited {
        return Err("Search path is excluded by ignore rules or inaccessible.".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn scopes_before_limiting_and_respects_workspace_rules() {
        let root = std::env::temp_dir().join(format!("kodu-search-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join(".gitignore"), "ignored.rs\n").unwrap();
        fs::create_dir(root.join("src")).unwrap();
        fs::create_dir(root.join("src2")).unwrap();
        fs::write(root.join("src/capture.rs"), "fn capture_frame() {}\n").unwrap();
        fs::write(root.join("src/ignored.rs"), "capture_frame\n").unwrap();
        fs::write(root.join("src2/other.rs"), "capture_frame\n".repeat(510)).unwrap();
        let regex = regex::Regex::new("capture_frame").unwrap();
        let find = |scope, max| search_text(&root, scope, &regex, max);
        assert_eq!(find(None, 1000).unwrap().len(), 511);
        assert_eq!(find(Some("."), 1000).unwrap().len(), 511);
        #[cfg(windows)]
        assert_eq!(
            find(Some("SRC/CAPTURE.RS"), 1).unwrap()[0].path,
            "src/capture.rs"
        );
        for path in ["src", "./src/", "src/capture.rs", r".\src\capture.rs"] {
            let hits = find(Some(path), 500).unwrap();
            assert_eq!(hits.len(), 1, "{path}");
            assert_eq!(hits[0].path, "src/capture.rs");
            assert_eq!(hits[0].line, 1);
        }
        assert_eq!(find(Some("src2"), 500).unwrap().len(), 500);
        assert!(find(Some(".gitignore"), 500).unwrap().is_empty());
        for path in [
            "src/ignored.rs",
            "missing",
            ".git",
            "../",
            r"..\src",
            "/src",
            r"C:\workspace",
            r"\\server\share",
        ] {
            assert!(find(Some(path), 500).is_err(), "{path}");
        }
        fs::write(root.join("src/binary"), [0xff]).unwrap();
        assert!(find(Some("src/binary"), 1).unwrap_err().contains("UTF-8"));
        fs::File::create(root.join("src/large"))
            .unwrap()
            .set_len(2 * 1024 * 1024 + 1)
            .unwrap();
        assert!(find(Some("src/large"), 1).unwrap_err().contains("2 MiB"));
        fs::remove_dir_all(root).unwrap();
    }
}
