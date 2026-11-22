use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, State};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct PtyState {
    sessions: Mutex<HashMap<u32, Session>>,
    next_id: AtomicU32,
}

#[derive(Clone, Serialize)]
struct PtyData {
    id: u32,
    data: String,
}

#[derive(Clone, Serialize)]
pub struct ShellProfile {
    id: String,
    name: String,
    path: String,
    args: Vec<String>,
    icon: String,
}

/// Shells available on this machine, in menu order.
#[tauri::command]
pub fn list_shells() -> Vec<ShellProfile> {
    use std::path::Path;
    let profile = |id: &str, name: &str, path: String, args: &[&str], icon: &str| ShellProfile {
        id: id.into(),
        name: name.into(),
        path,
        args: args.iter().map(|s| s.to_string()).collect(),
        icon: icon.into(),
    };
    let sys = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let mut out = vec![profile("powershell", "Windows PowerShell", "powershell.exe".into(), &["-NoLogo"], "terminal-powershell")];

    let program_files = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
    let pwsh = Path::new(&program_files).join(r"PowerShell\7\pwsh.exe");
    if pwsh.exists() {
        out.push(profile("pwsh", "PowerShell 7", pwsh.to_string_lossy().into(), &["-NoLogo"], "terminal-powershell"));
    }

    out.push(profile("cmd", "Command Prompt", format!(r"{sys}\System32\cmd.exe"), &[], "terminal-cmd"));

    // Git Bash: standard install locations, or next to git.exe on PATH (…\Git\cmd\git.exe -> …\Git\bin\bash.exe).
    let mut bash_candidates = vec![
        Path::new(&program_files).join(r"Git\bin\bash.exe"),
        Path::new(r"C:\Program Files (x86)\Git\bin\bash.exe").to_path_buf(),
    ];
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        bash_candidates.push(Path::new(&local).join(r"Programs\Git\bin\bash.exe"));
    }
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            if dir.join("git.exe").exists() {
                if let Some(root) = dir.parent() {
                    bash_candidates.push(root.join(r"bin\bash.exe"));
                }
            }
        }
    }
    if let Some(bash) = bash_candidates.into_iter().find(|p| p.exists()) {
        out.push(profile("gitbash", "Git Bash", bash.to_string_lossy().into(), &["--login", "-i"], "terminal-bash"));
    }

    // WSL only counts if at least one distro is installed (`wsl -l -q` prints UTF-16 names).
    let wsl = format!(r"{sys}\System32\wsl.exe");
    if Path::new(&wsl).exists() {
        #[cfg(windows)]
        let output = {
            use std::os::windows::process::CommandExt;
            std::process::Command::new(&wsl).args(["-l", "-q"]).creation_flags(0x0800_0000).output()
        };
        #[cfg(not(windows))]
        let output = std::process::Command::new(&wsl).args(["-l", "-q"]).output();
        if let Ok(o) = output {
            let utf16: Vec<u16> = o.stdout.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            let text = String::from_utf16_lossy(&utf16);
            if o.status.success() && text.chars().any(|c| c.is_alphanumeric()) {
                out.push(profile("wsl", "WSL", wsl, &[], "terminal-linux"));
            }
        }
    }
    out
}

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<PtyState>,
    cwd: String,
    shell: Option<String>,
    args: Option<Vec<String>>,
    env: Option<HashMap<String, String>>,
    env_remove: Option<Vec<String>>,
    cols: u16,
    rows: u16,
) -> Result<u32, String> {
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(shell.unwrap_or_else(|| "powershell.exe".into()));
    cmd.args(args.unwrap_or_default());
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    // Keeps Git Bash's login shell in `cwd` instead of jumping to $HOME.
    cmd.env("CHERE_INVOKING", "1");
    for k in env_remove.unwrap_or_default() {
        cmd.env_remove(k);
    }
    for (k, v) in env.unwrap_or_default() {
        cmd.env(k, v);
    }
    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let killer = child.clone_killer();
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = state.next_id.fetch_add(1, Ordering::SeqCst) + 1;

    std::thread::spawn(move || {
        let _child = child;
        let mut buf = [0u8; 16384];
        let mut pending: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    // Only emit complete UTF-8 sequences; keep a split multibyte char for the next read.
                    let valid = match std::str::from_utf8(&pending) {
                        Ok(_) => pending.len(),
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        Err(_) => pending.len(),
                    };
                    let data = String::from_utf8_lossy(&pending[..valid]).into_owned();
                    pending.drain(..valid);
                    let _ = app.emit("pty-data", PtyData { id, data });
                }
            }
        }
        let _ = app.emit("pty-exit", id);
    });

    state.sessions.lock().unwrap().insert(id, Session { master: pair.master, writer, killer });
    Ok(id)
}

#[tauri::command]
pub fn pty_write(state: State<PtyState>, id: u32, data: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().unwrap();
    let s = sessions.get_mut(&id).ok_or("No such terminal")?;
    s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(state: State<PtyState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = state.sessions.lock().unwrap();
    let s = sessions.get(&id).ok_or("No such terminal")?;
    s.master
        .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())
}

/// Kills every terminal (used when the window reloads, so old shells don't linger).
#[tauri::command]
pub fn pty_kill_all(state: State<PtyState>) {
    for (_, mut s) in state.sessions.lock().unwrap().drain() {
        let _ = s.killer.kill();
    }
}

#[tauri::command]
pub fn pty_kill(state: State<PtyState>, id: u32) {
    if let Some(mut s) = state.sessions.lock().unwrap().remove(&id) {
        let _ = s.killer.kill();
    }
}
