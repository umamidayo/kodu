//! Agent process tools: a persistent PowerShell session (state carries over between calls)
//! and background jobs (long-running commands whose output can be read later).
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const JOB_OUTPUT_MAX: usize = 1_000_000;
const JOB_OUTPUT_KEEP: usize = 500_000;
const JOB_TAIL: usize = 60_000;

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn powershell(cwd: &str) -> Command {
    let mut cmd = Command::new("powershell.exe");
    hidden(&mut cmd).args(["-NoProfile", "-NoLogo", "-NonInteractive"]).current_dir(cwd);
    cmd
}

#[derive(Serialize)]
pub struct ShellOutput {
    code: Option<i32>,
    stdout: String,
    stderr: String,
    timed_out: bool,
}

struct ShellSession {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
    /// Workspace the session was started for; a different workspace gets a fresh session.
    root: String,
}

static SHELL: LazyLock<Mutex<Option<ShellSession>>> = LazyLock::new(|| Mutex::new(None));

/// Forwards each output line to a channel. Lines are decoded lossily: a strict UTF-8
/// reader stops at the first invalid byte, which would silently kill the session.
pub(crate) fn line_reader<R: Read + Send + 'static>(reader: R) -> Receiver<String> {
    let (tx, lines) = channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']).to_string();
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            }
        }
    });
    lines
}

/// Kills a process and everything it started (dev servers spawned by a command, etc.).
fn kill_tree(child: &mut Child) {
    let pid = child.id().to_string();
    let mut kill = Command::new("taskkill");
    let _ = hidden(&mut kill).args(["/PID", &pid, "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
    let _ = child.kill();
    let _ = child.wait();
}

fn start_shell(cwd: &str) -> Result<ShellSession, String> {
    let mut child = powershell(cwd)
        .args(["-Command", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let lines = line_reader(stdout);
    let safe_cwd = cwd.replace('\'', "''");
    // UTF-8 (no BOM) so non-ASCII text (paths, compiler messages) survives; the default is the OEM code page.
    let init = format!(
        "function global:prompt {{ '' }}\n$__kodu_utf8 = New-Object System.Text.UTF8Encoding $false\n[Console]::OutputEncoding = $__kodu_utf8\n$OutputEncoding = $__kodu_utf8\nSet-Location -LiteralPath '{safe_cwd}'\n"
    );
    stdin.write_all(init.as_bytes()).map_err(|e| e.to_string())?;
    stdin.flush().map_err(|e| e.to_string())?;
    Ok(ShellSession { child, stdin, lines, root: cwd.to_string() })
}

fn shell_exec_blocking(cwd: String, command_line: String, timeout: Duration) -> Result<ShellOutput, String> {
    let mut guard = SHELL.lock().unwrap_or_else(|e| e.into_inner());
    let alive = guard.as_mut().is_some_and(|s| matches!(s.child.try_wait(), Ok(None)));
    let mut sess = match guard.take() {
        Some(s) if alive && s.root.eq_ignore_ascii_case(&cwd) => s,
        Some(mut stale) => {
            // Dead, or started for another workspace (the user opened a different folder).
            kill_tree(&mut stale.child);
            start_shell(&cwd)?
        }
        None => start_shell(&cwd)?,
    };

    let token = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let marker = format!("__KODU_DONE_{token}__");
    // The command goes in its own file, so unbalanced quotes or braces in it cannot break the
    // wrapper. A parse error then fails only this command, and the done-marker still prints.
    let script_path = std::env::temp_dir().join(format!("kodu-cmd-{token}.ps1"));
    std::fs::write(&script_path, command_line.as_bytes()).map_err(|e| e.to_string())?;
    let path = script_path.to_string_lossy().replace('\'', "''");
    // $LASTEXITCODE is only set by native programs; cmdlets leave it null, so fall back to whether
    // the command recorded any error. ($? would only reflect the trailing Out-String.)
    let script = format!(
        "$global:LASTEXITCODE = $null\n$Error.Clear()\ntry {{ Invoke-Expression ([IO.File]::ReadAllText('{path}')) *>&1 | Out-String -Stream; $__kodu_ok = $Error.Count -eq 0 }} catch {{ $_ | Out-String -Stream; $__kodu_ok = $false }}\n$__kodu_code = if ($null -ne $global:LASTEXITCODE) {{ $global:LASTEXITCODE }} elseif ($__kodu_ok) {{ 0 }} else {{ 1 }}\nRemove-Item -LiteralPath '{path}' -ErrorAction SilentlyContinue\nWrite-Output \"{marker}:$__kodu_code\"\n"
    );
    if sess.stdin.write_all(script.as_bytes()).and_then(|_| sess.stdin.flush()).is_err() {
        let _ = sess.child.kill();
        let _ = std::fs::remove_file(&script_path);
        return Err("The shell session died. Try the command again.".into());
    }

    let deadline = Instant::now() + timeout;
    let mut out = String::new();
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match sess.lines.recv_timeout(remaining) {
            Ok(line) => {
                if let Some(rest) = line.strip_prefix(&marker) {
                    let code = rest.trim_start_matches(':').trim().parse::<i32>().ok();
                    *guard = Some(sess);
                    return Ok(ShellOutput { code, stdout: out, stderr: String::new(), timed_out: false });
                }
                out.push_str(&line);
                out.push('\n');
            }
            Err(RecvTimeoutError::Timeout) => {
                // A hung command would block every later call, so the session is restarted
                // (with its whole process tree, so a server it launched doesn't linger orphaned).
                kill_tree(&mut sess.child);
                return Ok(ShellOutput { code: None, stdout: out, stderr: String::new(), timed_out: true });
            }
            Err(RecvTimeoutError::Disconnected) => {
                let _ = sess.child.kill();
                return Err("The shell session closed unexpectedly. Try the command again.".into());
            }
        }
    }
}

/// Runs a command in a persistent PowerShell session: `cd`, variables and modules carry over.
/// On timeout the session is restarted and the partial output is returned.
#[tauri::command]
pub async fn shell_exec(cwd: String, command_line: String, timeout_secs: Option<u64>) -> Result<ShellOutput, String> {
    let timeout = Duration::from_secs(timeout_secs.unwrap_or(120).clamp(1, 900));
    tauri::async_runtime::spawn_blocking(move || shell_exec_blocking(cwd, command_line, timeout))
        .await
        .map_err(|e| e.to_string())?
}

/// Restarts the persistent shell session, discarding its state.
#[tauri::command]
pub fn shell_reset() {
    if let Some(mut s) = SHELL.lock().unwrap_or_else(|e| e.into_inner()).take() {
        kill_tree(&mut s.child);
    }
}

struct Job {
    command_line: String,
    output: Arc<Mutex<String>>,
    child: Arc<Mutex<Child>>,
    code: Arc<Mutex<Option<Option<i32>>>>,
    stdin: Mutex<Option<ChildStdin>>,
}

static JOBS: LazyLock<Mutex<HashMap<u32, Job>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_JOB: AtomicU32 = AtomicU32::new(1);

fn append(output: &Mutex<String>, chunk: &str) {
    let mut out = output.lock().unwrap_or_else(|e| e.into_inner());
    out.push_str(chunk);
    if out.len() > JOB_OUTPUT_MAX {
        let mut cut = out.len() - JOB_OUTPUT_KEEP;
        while !out.is_char_boundary(cut) {
            cut += 1;
        }
        out.drain(..cut);
    }
}

fn pump<R: Read + Send + 'static>(mut reader: R, output: Arc<Mutex<String>>) {
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => append(&output, &String::from_utf8_lossy(&buf[..n])),
            }
        }
    });
}

#[tauri::command]
pub async fn job_start(app: tauri::AppHandle, cwd: String, command_line: String) -> Result<u32, String> {
    use tauri::Emitter;
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = powershell(&cwd)
            .args(["-Command", &command_line])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let stdin = child.stdin.take();
        let output = Arc::new(Mutex::new(String::new()));
        if let Some(out) = child.stdout.take() {
            pump(out, output.clone());
        }
        if let Some(err) = child.stderr.take() {
            pump(err, output.clone());
        }
        let child = Arc::new(Mutex::new(child));
        let code = Arc::new(Mutex::new(None));
        let (waiter_child, waiter_code) = (child.clone(), code.clone());
        let id = NEXT_JOB.fetch_add(1, Ordering::SeqCst);
        std::thread::spawn(move || loop {
            let status = waiter_child.lock().unwrap_or_else(|e| e.into_inner()).try_wait();
            match status {
                Ok(Some(s)) => {
                    *waiter_code.lock().unwrap_or_else(|e| e.into_inner()) = Some(s.code());
                    let _ = app.emit("job-finished", (id, s.code()));
                    break;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(200)),
                Err(_) => {
                    *waiter_code.lock().unwrap_or_else(|e| e.into_inner()) = Some(None);
                    let _ = app.emit("job-finished", (id, None::<i32>));
                    break;
                }
            }
        });
        JOBS.lock().unwrap_or_else(|e| e.into_inner()).insert(id, Job { command_line, output, child, code, stdin: Mutex::new(stdin) });
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct JobInfo {
    id: u32,
    command_line: String,
    running: bool,
    code: Option<i32>,
    output: String,
}

fn info(id: u32, job: &Job) -> JobInfo {
    let finished = *job.code.lock().unwrap_or_else(|e| e.into_inner());
    let full = job.output.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let output = if full.len() > JOB_TAIL {
        let mut cut = full.len() - JOB_TAIL;
        while !full.is_char_boundary(cut) {
            cut += 1;
        }
        format!("… (earlier output omitted)\n{}", &full[cut..])
    } else {
        full
    };
    JobInfo {
        id,
        command_line: job.command_line.clone(),
        running: finished.is_none(),
        code: finished.flatten(),
        output,
    }
}

/// Status and recent output of one job.
#[tauri::command]
pub fn job_read(id: u32) -> Result<JobInfo, String> {
    let jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    let job = jobs.get(&id).ok_or_else(|| format!("No background job {id}."))?;
    Ok(info(id, job))
}

/// Status of every job started in this app session (output is omitted to keep it short).
#[tauri::command]
pub fn job_list() -> Vec<JobInfo> {
    let jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    let mut list: Vec<JobInfo> = jobs.iter().map(|(id, j)| {
        let mut i = info(*id, j);
        i.output = String::new();
        i
    }).collect();
    list.sort_by_key(|j| j.id);
    list
}

/// Writes a line to a background job's stdin (for programs that prompt for input).
#[tauri::command]
pub fn job_write(id: u32, input: String) -> Result<(), String> {
    let jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    let job = jobs.get(&id).ok_or_else(|| format!("No background job {id}."))?;
    let mut stdin = job.stdin.lock().unwrap_or_else(|e| e.into_inner());
    let pipe = stdin.as_mut().ok_or("This job's input is closed.")?;
    pipe.write_all(format!("{input}\n").as_bytes()).and_then(|_| pipe.flush()).map_err(|e| e.to_string())
}

/// Stops every background job and the shell session. Called when the app exits.
pub fn shutdown() {
    if let Some(mut s) = SHELL.lock().unwrap_or_else(|e| e.into_inner()).take() {
        kill_tree(&mut s.child);
    }
    let ids: Vec<u32> = JOBS.lock().unwrap_or_else(|e| e.into_inner()).keys().copied().collect();
    for id in ids {
        let _ = job_stop(id);
    }
}

/// Stops a background job and its child processes.
#[tauri::command]
pub fn job_stop(id: u32) -> Result<(), String> {
    let (child, code) = {
        let jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        let job = jobs.get(&id).ok_or_else(|| format!("No background job {id}."))?;
        (job.child.clone(), job.code.clone())
    };
    let pid = child.lock().unwrap_or_else(|e| e.into_inner()).id().to_string();
    let mut kill = Command::new("taskkill");
    let _ = hidden(&mut kill).args(["/PID", &pid, "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
    let _ = child.lock().unwrap_or_else(|e| e.into_inner()).kill();
    // Wait for the exit so the next listing already shows the job as stopped.
    let deadline = Instant::now() + Duration::from_secs(5);
    while code.lock().unwrap_or_else(|e| e.into_inner()).is_none() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(cwd: &str, cmd: &str, secs: u64) -> ShellOutput {
        shell_exec_blocking(cwd.into(), cmd.into(), Duration::from_secs(secs)).unwrap()
    }

    #[test]
    fn persistent_shell() {
        let dir = std::env::temp_dir();
        let cwd = dir.to_string_lossy().to_string();
        // State carries over between calls.
        run(&cwd, "$kodu_x = 41", 30);
        let out = run(&cwd, "Write-Output ($kodu_x + 1)", 30);
        assert_eq!(out.stdout.trim(), "42");
        assert_eq!(out.code, Some(0));
        // Native exit codes and failing cmdlets.
        assert_eq!(run(&cwd, "cmd /c exit 3", 30).code, Some(3));
        assert_eq!(run(&cwd, "Get-Item C:/definitely/not/here", 30).code, Some(1));
        // Non-ASCII output must not kill the session.
        let out = run(&cwd, "Write-Output 'héllo – 世界'", 30);
        assert!(out.stdout.contains("héllo – 世界"), "got {:?}", out.stdout);
        assert_eq!(run(&cwd, "Write-Output ok", 30).stdout.trim(), "ok");
        // A timeout restarts the session, and the next call works again.
        assert!(run(&cwd, "Start-Sleep 10", 2).timed_out);
        assert_eq!(run(&cwd, "Write-Output back", 30).stdout.trim(), "back");
        shell_reset();
    }
}
