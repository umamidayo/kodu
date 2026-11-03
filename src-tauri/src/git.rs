use serde::Serialize;
use std::time::Duration;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[allow(unused_imports)]
use std::os::windows::process::CommandExt;

fn command(program: &str) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.kill_on_drop(true);
    cmd
}

/// Runs git with the given args; returns stdout, or stderr as the error.
#[tauri::command]
pub async fn git(cwd: String, args: Vec<String>) -> Result<String, String> {
    let out = command("git")
        .args(&args)
        .current_dir(&cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .await
        .map_err(|e| format!("Failed to run git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { String::from_utf8_lossy(&out.stdout).into_owned() } else { err })
    }
}

#[derive(Serialize)]
pub struct ShellOutput {
    code: Option<i32>,
    stdout: String,
    stderr: String,
    timed_out: bool,
}

/// Runs a PowerShell command for the AI agent, capturing output.
/// On timeout the collected output is returned and the process is *left running*
/// (dev servers keep serving); use `shell_kill` to stop it.
#[tauri::command]
pub async fn run_shell(cwd: String, command_line: String, timeout_secs: Option<u64>) -> Result<ShellOutput, String> {
    let mut child = command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &command_line])
        .current_dir(&cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdout = child.stdout.take().ok_or("no stdout")?;
    let mut stderr = child.stderr.take().ok_or("no stderr")?;
    let timeout = Duration::from_secs(timeout_secs.unwrap_or(120));
    let wait = async {
        let (mut so, mut se) = (String::new(), String::new());
        let read_out = tokio::io::AsyncReadExt::read_to_string(&mut stdout, &mut so);
        let read_err = tokio::io::AsyncReadExt::read_to_string(&mut stderr, &mut se);
        let (r1, r2, status) = futures_util::future::join3(read_out, read_err, child.wait()).await;
        r1.ok(); r2.ok();
        (so, se, status)
    };
    match tokio::time::timeout(timeout, wait).await {
        Ok((so, se, status)) => Ok(ShellOutput {
            code: status.ok().and_then(|s| s.code()),
            stdout: so,
            stderr: se,
            timed_out: false,
        }),
        // Timed out: keep what streamed in and detach the child so it keeps running.
        Err(_) => {
            let mut so = Vec::new();
            let mut se = Vec::new();
            let _ = tokio::io::AsyncReadExt::read(&mut stdout, &mut so).await;
            let _ = tokio::io::AsyncReadExt::read(&mut stderr, &mut se).await;
            std::mem::forget(child); // don't run kill_on_drop
            Ok(ShellOutput {
                code: None,
                stdout: String::from_utf8_lossy(&so).into_owned(),
                stderr: String::from_utf8_lossy(&se).into_owned(),
                timed_out: true,
            })
        }
    }
}

/// Stops a detached (timed-out) process tree by the command line that started it.
#[tauri::command]
pub async fn shell_kill(command_line: String, cwd: String) -> Result<(), String> {
    // Match the exact command text in the process list and kill the whole tree.
    let needle = command_line.trim().to_lowercase();
    let mut cmd = command("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command",
            "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | ForEach-Object { $p = $_; if ($p.CommandLine -and $p.CommandLine.ToLower().Contains($env:KODU_NEEDLE)) { & taskkill /PID $p.ProcessId /T /F 2>$null } }"])
        .env("KODU_NEEDLE", &needle)
        .current_dir(&cwd);
    let out = cmd
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}
