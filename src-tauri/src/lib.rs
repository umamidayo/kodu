mod ai;
mod fs;
mod git;
mod index;
mod preview;
mod pty;
mod search;
mod watch;
mod web;
mod window;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Remembers size, position and maximized state between launches.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        // The Kodu window must never navigate away from the app (e.g. when a file is dropped on it):
        // that would replace the UI, including its title bar and close button.
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("nav-guard")
                .on_navigation(|_webview, url| {
                    let host = url.host_str().unwrap_or("");
                    let allowed = url.scheme() == "tauri"
                        || host == "tauri.localhost"
                        || (cfg!(debug_assertions) && host == "localhost" && url.port() == Some(1420));
                    if !allowed {
                        eprintln!("blocked navigation to {url}");
                    }
                    allowed
                })
                .build(),
        )
        // Escape hatch: the page normally decides whether to close (unsaved-changes prompt). If a second
        // close request (X button or Alt+F4) comes within 4 seconds, close regardless of the page's state.
        .on_window_event(|window, event| {
            use std::sync::Mutex;
            use std::time::{Duration, Instant};
            static LAST_CLOSE: Mutex<Option<Instant>> = Mutex::new(None);
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let mut last = LAST_CLOSE.lock().unwrap();
                if last.is_some_and(|t| t.elapsed() < Duration::from_secs(4)) {
                    let _ = window.destroy();
                } else {
                    *last = Some(Instant::now());
                }
            }
        })
        .manage(pty::PtyState::default())
        .manage(watch::WatchState::default())
        .manage(ai::AiState::default())
        .manage(index::IndexState::default())
        .manage(preview::PreviewState::default())
        .invoke_handler(tauri::generate_handler![
            fs::read_dir,
            fs::read_file,
            fs::read_file_base64,
            fs::stat_path,
            fs::write_file,
            fs::create_dir,
            fs::copy_path,
            fs::rename_path,
            fs::delete_path,
            fs::path_exists,
            fs::list_files,
            fs::config_dir,
            fs::launch_path,
            fs::is_new_window,
            fs::new_window,
            search::search,
            pty::pty_spawn,
            pty::pty_kill_all,
            pty::list_shells,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            git::git,
            git::run_shell,
            git::shell_kill,
            ai::ai_stream,
            ai::ai_cancel,
            ai::ai_complete,
            ai::ai_get,
            ai::ai_key_status,
            ai::ai_set_key,
            watch::watch_root,
            index::index_start,
            index::index_search,
            index::index_status,
            index::index_clear,
            index::index_cancel,
            ai::ai_embed,
            window::set_window_effect,
            preview::preview_serve,
            preview::preview_proxy,
            web::fetch_url,
            web::web_search,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kodu");
}
