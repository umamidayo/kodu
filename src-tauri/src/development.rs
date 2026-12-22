//! Request-scoped helper. Never accepts script text or sends desktop-wide input.
use futures_util::future::{AbortHandle, Abortable};
use std::sync::Mutex;
use std::time::Duration;

static CURRENT: Mutex<Option<(String, AbortHandle)>> = Mutex::new(None);

#[tauri::command]
pub fn stop_development_action(id: String) {
    if let Some((active, handle)) = CURRENT.lock().unwrap().as_ref() {
        if *active == id {
            handle.abort();
        }
    }
}

fn build_path(root: &str, path: &str) -> Result<String, String> {
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let file = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !file.starts_with(&root)
        || !file.is_file()
        || !file
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        || std::env::current_exe()
            .and_then(std::fs::canonicalize)
            .is_ok_and(|p| p == file)
    {
        return Err("Select a development .exe inside this project, separate from Kodu.".into());
    }
    let path = file.to_string_lossy();
    Ok(path.trim_start_matches(r"\\?\").to_owned())
}

#[tauri::command]
pub async fn development_action(
    id: String,
    root: String,
    path: String,
    request: serde_json::Value,
) -> Result<String, String> {
    if !cfg!(windows) {
        return Err("This action requires Windows.".into());
    }
    let build = match request["action"].as_str() {
        Some("dictate") => String::new(),
        Some("list" | "inspect" | "invoke" | "screenshot") => build_path(&root, &path)?,
        _ => return Err("Unknown development action".into()),
    };
    let script = include_str!("development_window.ps1");
    let shell =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("Windows unavailable")?)
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut cmd = tokio::process::Command::new(shell);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("KODU_BUILD", build)
        .env("KODU_ACTION", request.to_string())
        .kill_on_drop(true);
    let (handle, registration) = AbortHandle::new_pair();
    {
        let mut current = CURRENT.lock().unwrap();
        if current.is_some() {
            return Err("Finish or stop the current Windows action first.".into());
        }
        *current = Some((id, handle));
    }
    let result = tokio::time::timeout(
        Duration::from_secs(20),
        Abortable::new(cmd.output(), registration),
    )
    .await;
    *CURRENT.lock().unwrap() = None;
    let output = result
        .map_err(|_| "Windows action timed out")?
        .map_err(|_| "Action stopped")?
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr)
            .chars()
            .take(500)
            .collect());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::build_path;
    #[test]
    fn development_action_requires_a_workspace_executable() {
        let root = env!("CARGO_MANIFEST_DIR");
        assert!(build_path(root, &format!("{root}/Cargo.toml")).is_err());
        assert!(build_path(root, std::env::current_exe().unwrap().to_str().unwrap()).is_err());
        assert!(build_path(root, &format!("{root}/../missing.exe")).is_err());
    }
}
