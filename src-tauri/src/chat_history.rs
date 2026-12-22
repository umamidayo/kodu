//! Workspace chat storage. User data stays outside both the project and the installer.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
pub struct Record {
    workspace: String,
    revision: String,
    chat: Value,
}

#[derive(Serialize)]
pub struct History {
    records: Vec<Record>,
    unreadable: usize,
}

fn directory(workspace: &str) -> Result<PathBuf, String> {
    let base = dirs::data_local_dir().ok_or("No local data directory")?;
    // Stable folder name. The full workspace key inside every record guards collisions.
    let hash = workspace.bytes().fold(0xcbf29ce484222325_u64, |h, b| {
        (h ^ b as u64).wrapping_mul(0x100000001b3)
    });
    // Match the production app identifier and the isolated development profile in lib.rs.
    // The NSIS current-user installer owns %LOCALAPPDATA%\Kodu.
    let profile = if cfg!(debug_assertions) {
        "dev.kodu.editor.dev"
    } else {
        "dev.kodu.editor"
    };
    Ok(base
        .join(profile)
        .join("chats")
        .join(format!("{hash:016x}")))
}

fn filename(chat: &Value) -> Result<String, String> {
    let id = chat["id"].as_str().ok_or("Missing chat ID")?;
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        || !chat["messages"].is_array()
    {
        return Err("Invalid chat record".into());
    }
    Ok(format!("chat-{id}.json"))
}

fn read(path: &Path, workspace: &str) -> Result<Record, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let record: Record = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if record.workspace != workspace
        || path.file_name() != Some(std::ffi::OsStr::new(&filename(&record.chat)?))
    {
        return Err("Chat record belongs to a different conversation or project".into());
    }
    Ok(record)
}

fn load(dir: &Path, workspace: &str) -> Result<History, String> {
    let mut history = History {
        records: vec![],
        unreadable: 0,
    };
    if !dir.try_exists().map_err(|e| e.to_string())? {
        return Ok(history);
    }
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        match read(&path, workspace) {
            Ok(record) => history.records.push(record),
            Err(_) => history.unreadable += 1,
        }
    }
    Ok(history)
}

fn change(
    dir: &Path,
    record: Record,
    expected: Option<String>,
    importing: bool,
) -> Result<(), String> {
    let path = dir.join(filename(&record.chat)?);
    let io = |e: std::io::Error| e.to_string();
    fs::create_dir_all(dir).map_err(io)?;
    // Editors in separate windows share the directory. Reject stale saves under the same lock.
    let lock = File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(dir.join("write.lock"))
        .map_err(io)?;
    lock.lock().map_err(io)?;
    let exists = path.try_exists().map_err(io)?;
    if exists {
        let current = read(&path, &record.workspace)?;
        if importing {
            return Ok(());
        } // Resume an interrupted migration without reverting newer data.
        if expected.as_ref() != Some(&current.revision) {
            return Err("This chat was also saved in another window. Copy your changes before reopening it.".into());
        }
    } else if expected.is_some() {
        return Err("Chat was removed in another window".into());
    }
    if record.chat["messages"]
        .as_array()
        .is_some_and(Vec::is_empty)
    {
        if exists {
            fs::remove_file(path).map_err(io)?;
        }
        return Ok(());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(io)?;
    let bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
    tmp.write_all(&bytes).map_err(io)?;
    tmp.as_file().sync_all().map_err(io)?;
    tmp.persist(path).map_err(|e| e.error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn history_load(workspace: String) -> Result<History, String> {
    tauri::async_runtime::spawn_blocking(move || load(&directory(&workspace)?, &workspace))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn history_save(
    record: Record,
    expected: Option<String>,
    importing: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        change(&directory(&record.workspace)?, record, expected, importing)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn record(id: &str, revision: &str) -> Record {
        Record {
            workspace: "demo".into(),
            revision: revision.into(),
            chat: json!({"id":id,"messages":[{"role":"user","content":"Hello"}]}),
        }
    }

    #[test]
    fn migration_survives_retries_and_rejects_stale_writers() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        change(dir, record("a", "1"), None, true).unwrap();
        change(dir, record("a", "2"), Some("1".into()), false).unwrap();
        change(dir, record("a", "old"), None, true).unwrap();
        assert!(change(dir, record("a", "3"), Some("1".into()), false).is_err());
        assert_eq!(load(dir, "demo").unwrap().records[0].revision, "2");
        let mut empty = record("a", "4");
        empty.chat["messages"] = json!([]);
        change(dir, empty, Some("2".into()), false).unwrap();
        assert!(load(dir, "demo").unwrap().records.is_empty());
    }

    #[test]
    fn preserves_unreadable_files_and_isolates_projects() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        assert!(change(dir, record("../escape", "0"), None, false).is_err());
        change(dir, record("a", "1"), None, false).unwrap();
        fs::write(dir.join("chat-b.json"), "damaged").unwrap();
        assert!(change(dir, record("b", "2"), None, true).is_err());
        assert_eq!(
            fs::read_to_string(dir.join("chat-b.json")).unwrap(),
            "damaged"
        );
        let history = load(dir, "demo").unwrap();
        assert_eq!((history.records.len(), history.unreadable), (1, 1));
        assert!(load(dir, "other").unwrap().records.is_empty());
    }
}
