use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct WatchState {
    current: Mutex<Option<Debouncer<RecommendedWatcher>>>,
}

#[derive(Clone, serde::Serialize)]
struct FsChanged {
    paths: Vec<String>,
    git: bool,
}

/// Watches the workspace; emits `fs-changed` (debounced). Replaces any previous watcher.
#[tauri::command]
pub fn watch_root(app: AppHandle, state: State<WatchState>, root: String) -> Result<(), String> {
    let mut debouncer = new_debouncer(Duration::from_millis(250), move |res: DebounceEventResult| {
        let Ok(events) = res else { return };
        let mut git = false;
        let mut paths = Vec::new();
        for ev in events {
            let p = ev.path.to_string_lossy().into_owned();
            if p.contains("\\.git\\") || p.ends_with("\\.git") {
                git = true;
            } else {
                paths.push(p);
            }
        }
        if !paths.is_empty() || git {
            let _ = app.emit("fs-changed", FsChanged { paths, git });
        }
    })
    .map_err(|e| e.to_string())?;
    debouncer
        .watcher()
        .watch(Path::new(&root), RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    *state.current.lock().unwrap() = Some(debouncer);
    Ok(())
}
