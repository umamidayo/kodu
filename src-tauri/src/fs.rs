use serde::Serialize;
use std::path::{Path, PathBuf};

const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

#[tauri::command]
pub fn read_dir(path: String) -> Result<Vec<Entry>, String> {
    let mut entries: Vec<Entry> = std::fs::read_dir(&path)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name() != ".git")
        .map(|e| {
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            Entry {
                name: e.file_name().to_string_lossy().into_owned(),
                path: e.path().to_string_lossy().into_owned(),
                is_dir,
            }
        })
        .collect();
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command]
pub fn read_file(path: String) -> Result<String, String> {
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!("File is too large to open ({} MB)", meta.len() / 1024 / 1024));
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("Binary file".into());
    }
    let text = String::from_utf8_lossy(&bytes);
    Ok(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
}

/// A checkpoint can target a missing file, but must never treat a failed read
/// as a deletion, follow a junction outside the workspace, or remove a folder.
#[tauri::command]
pub fn read_checkpoint_file(root: String, path: String) -> Result<Option<String>, String> {
    use std::io::ErrorKind;
    use std::path::Component;
    let target = Path::new(&path);
    let workspace = Path::new(&root);
    let outside = "Checkpoint path is outside this workspace";
    if !workspace.is_absolute()
        || !target.starts_with(workspace)
        || target.components().any(|c| c == Component::ParentDir)
    {
        return Err(outside.into());
    }
    let base = workspace.canonicalize().map_err(|e| e.to_string())?;
    // A deleted directory can mean the parent of the file is also gone.
    for ancestor in target.ancestors() {
        match std::fs::symlink_metadata(ancestor) {
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
            Ok(meta) => {
                if !ancestor.canonicalize().map_err(|e| e.to_string())?.starts_with(&base) {
                    return Err(outside.into());
                }
                if ancestor != target {
                    return Ok(None);
                }
                if !meta.is_file() {
                    return Err("Checkpoint target must be a regular file".into());
                }
                return read_file(path.clone()).map(Some);
            }
        }
    }
    Err(outside.into())
}

#[cfg(test)]
mod checkpoint_tests {
    use super::read_checkpoint_file;

    #[test]
    fn project_image_previews_stay_in_the_workspace() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("icons");
        let read = |name: &str| {
            super::read_file_base64(
                root.join(name).to_string_lossy().into_owned(),
                Some(root.to_string_lossy().into_owned()),
            )
        };
        assert!(read("32x32.png").unwrap().starts_with("iVBOR"));
        assert!(read("../Cargo.toml").is_err());
        assert!(read(".").is_err());
    }

    #[test]
    fn checkpoint_reads_distinguish_missing_files_from_unsafe_or_unreadable_targets() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let read = |name: &str| {
            read_checkpoint_file(
                root.to_string_lossy().into_owned(),
                root.join(name).to_string_lossy().into_owned(),
            )
        };
        assert!(read("Cargo.toml").unwrap().unwrap().contains("[package]"));
        assert_eq!(read("nonexistent-kodu-dir/absent.txt").unwrap(), None);
        assert!(read("../package.json").is_err());
        assert!(read("src").is_err());
        assert!(read("icons/icon.ico").is_err());
        assert!(read_checkpoint_file(root.to_string_lossy().into_owned(), "relative".into()).is_err());
    }
}

/// Reads any file as base64 (used for images attached to the AI chat).
#[tauri::command]
pub fn read_file_base64(path: String, root: Option<String>) -> Result<String, String> {
    const MAX: u64 = 15 * 1024 * 1024;
    // Assistant-authored image references must stay inside the project, even
    // through directory junctions. Explicit user attachments can be external.
    let path = if let Some(root) = root {
        let base = Path::new(&root).canonicalize().map_err(|e| e.to_string())?;
        let target = Path::new(&path).canonicalize().map_err(|e| e.to_string())?;
        if !target.starts_with(base) || !target.is_file() {
            return Err("Image must be a workspace file".into());
        }
        target
    } else {
        path.into()
    };
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > MAX {
        return Err(format!("File is too large ({} MB)", meta.len() / 1024 / 1024));
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    Ok(out)
}

/// Size in bytes and whether the path is a folder.
#[tauri::command]
pub fn stat_path(path: String) -> Result<(u64, bool), String> {
    let m = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    Ok((m.len(), m.is_dir()))
}

#[tauri::command]
pub fn write_file(path: String, content: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

/// Binary copies chosen in the artifact's Save dialog. Never treat them as editor text.
#[tauri::command]
pub async fn write_export(path: String, content: String) -> Result<(), String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let ext = Path::new(&path).extension().and_then(|s| s.to_str()).unwrap_or_default();
    let signature: &[u8] = match ext.to_ascii_lowercase().as_str() {
        "pdf" => b"%PDF-",
        "docx" => b"PK\x03\x04",
        "png" => b"\x89PNG\r\n\x1a\n",
        _ => return Err("Choose a PDF, DOCX or PNG file extension.".into()),
    };
    if content.len() > 24 * 1024 * 1024 { return Err("Export exceeds 18 MiB.".into()); }
    let bytes = STANDARD.decode(content).map_err(|e| e.to_string())?;
    if !bytes.starts_with(signature) { return Err("Export format does not match the filename.".into()); }
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

#[test]
fn export_preserves_destination_when_format_is_invalid() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("copy.pdf");
    let write = |data: &str| {
        tauri::async_runtime::block_on(write_export(path.to_string_lossy().into_owned(), data.into()))
    };
    write("JVBERi0xLjQK").unwrap();
    assert!(write("UEsDBA==").is_err());
    assert!(write("invalid base64").is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"%PDF-1.4\n");
}

/// Copies a file or folder (recursively) to `to`; returns the path actually used (" copy" is added on name clashes).
#[tauri::command]
pub fn copy_path(from: String, to: String) -> Result<String, String> {
    fn copy_rec(from: &Path, to: &Path) -> std::io::Result<()> {
        if from.is_dir() {
            std::fs::create_dir_all(to)?;
            for entry in std::fs::read_dir(from)? {
                let entry = entry?;
                copy_rec(&entry.path(), &to.join(entry.file_name()))?;
            }
            Ok(())
        } else {
            std::fs::copy(from, to).map(|_| ())
        }
    }
    let src = PathBuf::from(&from);
    let mut dest = PathBuf::from(&to);
    let stem = dest.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = dest.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut n = 1;
    while dest.exists() {
        let suffix = if n == 1 { " copy".to_string() } else { format!(" copy {n}") };
        dest.set_file_name(format!("{stem}{suffix}{ext}"));
        n += 1;
    }
    // Checked after picking a free name: duplicating in place starts with dest == src.
    if src.is_dir() && dest.starts_with(&src) {
        return Err("Can't copy a folder into itself".into());
    }
    copy_rec(&src, &dest).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn create_dir(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rename_path(from: String, to: String) -> Result<(), String> {
    if Path::new(&to).exists() {
        return Err(format!("{to} already exists"));
    }
    std::fs::rename(&from, &to).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_path(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| e.to_string())
    } else {
        std::fs::remove_file(p).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// All non-ignored files under `root`, as paths relative to it (forward slashes).
#[tauri::command]
pub async fn list_files(root: String, limit: Option<usize>) -> Result<Vec<String>, String> {
    let limit = limit.unwrap_or(100_000);
    tauri::async_runtime::spawn_blocking(move || {
        let root_path = PathBuf::from(&root);
        let mut out = Vec::new();
        for entry in ignore::WalkBuilder::new(&root_path).hidden(false).build().flatten() {
            if out.len() >= limit {
                break;
            }
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            if let Ok(rel) = entry.path().strip_prefix(&root_path) {
                let rel = rel.to_string_lossy().replace('\\', "/");
                if !rel.starts_with(".git/") {
                    out.push(rel);
                }
            }
        }
        out
    })
    .await
    .map_err(|e| e.to_string())
}

/// Folder passed on the command line (`kodu <folder>`), if any.
#[tauri::command]
pub fn launch_path() -> Option<String> {
    let arg = std::env::args().skip(1).find(|a| !a.starts_with('-'))?;
    let p = std::fs::canonicalize(arg).ok()?;
    if !p.is_dir() {
        return None;
    }
    let s = p.to_string_lossy().into_owned();
    // canonicalize returns a \\?\ verbatim path on Windows; strip it.
    Some(s.strip_prefix(r"\\?\").unwrap_or(&s).to_string())
}

/// Opens the OS file explorer at `path`: a folder is opened, a file is opened with its folder and file selected.
#[tauri::command]
pub fn show_in_explorer(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err("Path does not exist".into());
    }
    let mut cmd = std::process::Command::new("explorer.exe");
    if p.is_dir() {
        cmd.arg(&path);
    } else {
        cmd.arg(format!("/select,{}", path));
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// True when this window was opened with File > New Window (start empty, don't reopen the last folder).
#[tauri::command]
pub fn is_new_window() -> bool {
    std::env::args().any(|a| a == "--new-window")
}

/// Starts another Kodu instance, optionally opening `folder`.
#[tauri::command]
pub fn new_window(folder: Option<String>) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new(exe);
    match folder {
        Some(f) => cmd.arg(f),
        None => cmd.arg("--new-window"),
    };
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn config_dir() -> Result<String, String> {
    let dir = dirs::config_dir().ok_or("No config directory")?.join("Kodu");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}
