//! Resolve interactive AI tools without running a shell or searching the project.
use std::path::{Path, PathBuf};

#[derive(serde::Serialize, Debug)]
pub struct Launch {
    path: PathBuf,
    args: Vec<PathBuf>,
}

fn native(path: PathBuf) -> Option<Launch> {
    (path.is_absolute() && path.is_file()).then_some(Launch { path, args: vec![] })
}

fn locate(provider: &str, dirs: &[PathBuf], local: Option<&Path>) -> Option<Launch> {
    let (names, script) = match provider {
        "codex" => (
            &["codex.exe"][..],
            r"node_modules\@openai\codex\bin\codex.js",
        ),
        "gemini" => (
            &["agy.exe", "gemini.exe"][..],
            r"node_modules\@google\gemini-cli\dist\index.js",
        ),
        _ => return None,
    };
    for name in names {
        if let Some(cli) = dirs.iter().find_map(|dir| native(dir.join(name))) {
            return Some(cli);
        }
    }
    // The Codex desktop app puts its executable in a versioned directory
    // that may only be on PATH in processes started by the app itself.
    if provider == "codex" {
        if let Some(bin) = local.map(|p| p.join(r"OpenAI\Codex\bin")) {
            let latest = std::fs::read_dir(bin)
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|d| native(d.path().join("codex.exe")))
                .max_by_key(|cli| cli.path.metadata().and_then(|m| m.modified()).ok());
            if latest.is_some() {
                return latest;
            }
        }
    }
    // Run npm packages through node directly, avoiding .cmd quoting and shell expansion.
    let entry = dirs.iter().map(|d| d.join(script)).find(|p| p.is_file())?;
    let mut cli = dirs.iter().find_map(|dir| native(dir.join("node.exe")))?;
    cli.args.push(entry);
    Some(cli)
}

#[tauri::command]
pub async fn agent_cli(provider: String, custom: String) -> Option<Launch> {
    let custom = custom.trim().trim_matches('"');
    if !custom.is_empty() {
        return native(PathBuf::from(custom));
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = std::env::split_paths(&path)
        .filter(|d| d.is_absolute())
        .collect();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(r".local\bin"));
        dirs.push(home.join(r".antigravity\bin"));
    }
    if let Some(data) = dirs::data_dir() {
        dirs.push(data.join("npm"));
    }
    locate(&provider, &dirs, dirs::data_local_dir().as_deref())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn resolves_each_provider_without_crossing_sessions() {
        let root = std::env::temp_dir().join(format!("kodu cli test {}", std::process::id()));
        let dirs = std::slice::from_ref(&root);
        let codex = root.join(r"OpenAI\Codex\bin\version\codex.exe");
        let gemini = root.join(r"node_modules\@google\gemini-cli\dist\index.js");
        let node = root.join("node.exe");
        let agy = root.join("agy.exe");
        fs::create_dir(&root).unwrap();
        for path in [&codex, &gemini, &node] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, []).unwrap();
        }
        assert!(locate("unknown", dirs, Some(&root)).is_none());
        assert!(locate("codex", dirs, None).is_none());
        assert_eq!(locate("codex", dirs, Some(&root)).unwrap().path, codex);
        let cli = locate("gemini", dirs, None).unwrap();
        assert_eq!(cli.path, node);
        assert_eq!(cli.args, vec![gemini]);
        fs::write(&agy, []).unwrap();
        assert_eq!(locate("gemini", dirs, None).unwrap().path, agy);
        fs::remove_dir_all(root).unwrap();
    }
}
