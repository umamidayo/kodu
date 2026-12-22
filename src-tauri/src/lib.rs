mod ai;
mod agent_cli;
mod chat_notifications;
mod chat_history;
mod claude;
mod fs;
mod git;
mod index;
mod jobs;
mod development;
mod mcp;
mod preview;
mod presence;
mod pty;
mod search;
mod watch;
mod web;
mod window;

/// Dev builds get their own WebView2 profile. Without this, `tauri dev` uses the same
/// profile as the installed Kodu (same identifier), so when the installed app is running the
/// dev window attaches to *its* browser process, ignores its own browser flags, and has been
/// freezing with runaway renderer memory. A separate profile also lets the dev build expose
/// a DevTools port (chrome://inspect → localhost:9222) for diagnosing hangs.
#[cfg(all(debug_assertions, windows))]
fn isolate_dev_webview() {
    let Some(local) = dirs::data_local_dir() else { return };
    let dev = local.join("dev.kodu.editor.dev");
    // One-time carry-over of the dev origin's localStorage (session, chats) from the shared profile.
    let src = local.join(r"dev.kodu.editor\EBWebView\Default\Local Storage\leveldb");
    let dst = dev.join(r"EBWebView\Default\Local Storage\leveldb");
    if !dst.exists() && src.is_dir() {
        if std::fs::create_dir_all(&dst).is_ok() {
            for entry in std::fs::read_dir(&src).into_iter().flatten().flatten() {
                if entry.file_name() != "LOCK" {
                    let _ = std::fs::copy(entry.path(), dst.join(entry.file_name()));
                }
            }
        }
    }
    // WebView2 reads these when the environment is created; they override Tauri's defaults.
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &dev);
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--remote-debugging-port=9222");
    }
}

pub fn run() {
    // Helper modes Claude Code launches (see claude.rs); they never open a window.
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("--claude-hook") => std::process::exit(claude::hook_relay(args.get(2).map_or("", |s| s), args.get(3).map_or("", |s| s))),
        Some("--mcp-index") => std::process::exit(claude::mcp_index_server(args.get(2).map_or("", |s| s))),
        _ => {}
    }
    #[cfg(all(debug_assertions, windows))]
    isolate_dev_webview();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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
        .setup(|app| {
            #[cfg(windows)]
            if let Some(w) = tauri::Manager::get_webview_window(app, "main") {
                window::set_taskbar_icon(&w);
            }
            #[cfg(not(windows))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            chat_notifications::chat_badge,
            chat_history::history_load,
            chat_history::history_save,
            chat_notifications::chat_notify,
            fs::read_dir,
            fs::read_file,
            fs::read_checkpoint_file,
            fs::read_file_base64,
            fs::stat_path,
            fs::write_file,
            fs::write_export,
            fs::create_dir,
            fs::copy_path,
            fs::rename_path,
            fs::delete_path,
            fs::path_exists,
            fs::list_files,
            fs::config_dir,
            fs::launch_path,
            fs::show_in_explorer,
            presence::presence_set,
            presence::presence_clear,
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
            jobs::shell_exec,
            jobs::shell_reset,
            jobs::job_start,
            jobs::job_read,
            jobs::job_list,
            jobs::job_stop,
            jobs::job_write,
            development::development_action,
            development::stop_development_action,
            mcp::mcp_connect,
            mcp::mcp_call,
            mcp::mcp_disconnect,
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
            preview::preview_capture,
            web::fetch_url,
            web::web_search,
            claude::claude_status,
            agent_cli::agent_cli,
            agent_cli::provider_run,
            agent_cli::provider_login,
            agent_cli::codex_models,
            agent_cli::provider_limits,
            ai::ollama_chat,
            claude::claude_exe,
            claude::claude_inherited_vars,
            claude::claude_cli,
            claude::claude_run,
            claude::claude_cancel,
            claude::claude_bridge,
            claude::claude_hook_reply,
            claude::headroom_ensure,
            claude::headroom_status,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Kodu")
        .run(|_app, event| {
            // Background jobs and the shell session are child processes; stop them with the app.
            if let tauri::RunEvent::Exit = event {
                jobs::shutdown();
                mcp::shutdown();
                claude::shutdown();
            }
        });
}
