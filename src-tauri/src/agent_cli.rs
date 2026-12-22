//! Resolve interactive AI tools without running a shell or searching the project.
use std::path::{Path, PathBuf};
use std::process::Command;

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

async fn executable(provider: &str, custom: String) -> Result<Launch, String> {
    if provider == "claude" {
        crate::claude::find_claude(&custom).and_then(native)
    } else {
        agent_cli(provider.to_owned(), custom).await
    }
    .ok_or_else(|| format!("Couldn't find {provider}. Check the executable in Settings → AI."))
}

fn probe(cli: &Launch) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(&cli.path);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.args(&cli.args).kill_on_drop(true).env("NO_COLOR", "1");
    cmd
}

// Check with the CLI itself. Never read its stored tokens or return account
// identifiers, arbitrary environment values or raw auth output to the webview.
#[tauri::command]
pub async fn provider_login(provider: String, custom: String) -> Result<String, String> {
    let cli = executable(&provider, custom).await?;
    let (args, keys): (&[&str], &[&str]) = match provider.as_str() {
        "codex" => (
            &["login", "status"],
            &["CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL"],
        ),
        "claude" => (
            &["auth", "status", "--json"],
            &[
                "ANTHROPIC_API_KEY",
                "ANTHROPIC_AUTH_TOKEN",
                "ANTHROPIC_BASE_URL",
                "CLAUDE_CODE_USE_VERTEX",
                "CLAUDE_CODE_USE_BEDROCK",
                "CLAUDE_CODE_USE_FOUNDRY",
            ],
        ),
        _ => return Err("This CLI does not report a verifiable subscription login.".into()),
    };
    if keys
        .iter()
        .any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty()))
    {
        return Err(
            "An API key or endpoint override is configured. Check the CLI environment.".into(),
        );
    }
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(12),
        probe(&cli).args(args).output(),
    )
    .await
    .map_err(|_| "Login check timed out")?
    .map_err(|e| e.to_string())?;
    if output.status.success() {
        if provider == "codex" {
            if [&output.stdout, &output.stderr].iter().any(|s| {
                String::from_utf8_lossy(s)
                    .lines()
                    .any(|l| l.trim().starts_with("Logged in using ChatGPT"))
            }) {
                return Ok("ChatGPT login".into());
            }
        } else if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
            if v["loggedIn"] == true
                && v["authMethod"] == "claude.ai"
                && v["apiKeySource"].is_null()
            {
                return Ok("Claude account login".into());
            }
        }
    }
    Err(format!(
        "Could not verify a plan login for {provider}. Check sign-in in the CLI."
    ))
}

/// List model IDs from the installed CLI without refreshing over the network.
/// The bundled catalog is a suggestion list, not an account access check.
#[tauri::command]
pub async fn codex_models(custom: String) -> Result<Vec<String>, String> {
    let cli = executable("codex", custom).await?;
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        probe(&cli).args(["debug", "models", "--bundled"]).output(),
    )
    .await
    .map_err(|_| "Model list timed out".to_string())?
    .map_err(|e| e.to_string())?;
    let catalog: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|_| "This CLI did not return a model list".to_string())?;
    Ok(catalog["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["visibility"] == "list")
        .filter_map(|m| m["slug"].as_str().map(str::to_owned))
        .collect())
}

// Only expose structured plan windows. Raw stream messages can contain session
// metadata, account details and arbitrary text from an older CLI.
fn claude_usage_report(stdout: &[u8]) -> Option<serde_json::Value> {
    use serde_json::{json, Value};
    for line in stdout.split(|b| *b == b'\n') {
        let Ok(event) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        if event["type"] != "assistant" || !event["parent_tool_use_id"].is_null() {
            continue;
        }
        let Some(rows) = event["usage_report"]["rate_limits"]["limits"].as_array() else {
            continue;
        };
        let limits: Vec<_> = rows.iter().filter_map(|row| {
            let percent = row["percent"].as_f64()?;
            if !(0.0..=100.0).contains(&percent) { return None; }
            Some(json!({
                "kind": row["kind"].as_str()?,
                "group": row["group"].as_str(),
                "percent": percent,
                "is_active": row["is_active"].as_bool(),
                "resets_at": row["resets_at"].as_str(),
                "scope": {
                    "model": {"display_name": row["scope"]["model"]["display_name"].as_str()},
                    "surface": {"display_name": row["scope"]["surface"]["display_name"].as_str()}
                }
            }))
        }).collect();
        if !limits.is_empty() {
            return Some(json!({ "limits": limits }));
        }
    }
    None
}

/// Read usage on demand. Claude's built-in /usage command is explicitly user-triggered.
#[tauri::command]
pub async fn provider_limits(
    provider: String,
    custom: String,
) -> Result<serde_json::Value, String> {
    use serde_json::{json, Value};
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let cli = executable(&provider, custom.clone()).await?;
    let query = async {
        if provider == "claude" {
            // Never run a print-mode probe under an API key or a custom endpoint.
            provider_login(provider.clone(), custom).await?;
            let mut command = probe(&cli);
            for key in crate::claude::INHERITED_SESSION_VARS {
                command.env_remove(key);
            }
            let output = command
                .current_dir(std::env::temp_dir())
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .args([
                    "--safe-mode",
                    "--strict-mcp-config",
                    "--tools",
                    "",
                    "--no-session-persistence",
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "-p",
                    "/usage",
                ])
                .output()
                .await
                .map_err(|e| e.to_string())?;
            if output.status.success() {
                if let Some(report) = claude_usage_report(&output.stdout) {
                    return Ok(report);
                }
            }
            return Err("Claude Code did not report plan limits. Update the CLI or run /usage in a Claude Code tab.".into());
        }
        if provider == "gemini"
            && cli
                .path
                .file_stem()
                .is_some_and(|n| n.eq_ignore_ascii_case("agy"))
        {
            let output = probe(&cli)
                .arg("usage")
                .output()
                .await
                .map_err(|e| e.to_string())?;
            if output.status.success() {
                return Ok(json!({"text":String::from_utf8_lossy(&output.stdout).trim()}));
            }
            return Err("Sign in or update Antigravity CLI to check usage.".to_string());
        }
        if provider != "codex" {
            return Err("Use /usage in the provider tab.".to_string());
        }
        let mut child = probe(&cli)
            .arg("app-server")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut input = child.stdin.take().ok_or("No CLI input")?;
        let mut lines = BufReader::new(child.stdout.take().ok_or("No CLI output")?).lines();
        let init = json!({"id":1,"method":"initialize","params":{"clientInfo":{
            "name":"kodu","title":"Kodu","version":env!("CARGO_PKG_VERSION")}}});
        input
            .write_all(format!("{init}\n").as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if msg["id"] == 1 && msg.get("result").is_some() {
                let ready = json!({"method":"initialized"});
                let limits = json!({"id":2,"method":"account/rateLimits/read","params":null});
                input
                    .write_all(format!("{ready}\n{limits}\n").as_bytes())
                    .await
                    .map_err(|e| e.to_string())?;
            } else if msg["id"] == 2 {
                let limits = &msg["result"]["rateLimits"];
                if limits.is_object() {
                    return Ok(
                        json!({"primary":limits["primary"], "secondary":limits["secondary"]}),
                    );
                }
                break;
            }
        }
        Err("Usage unavailable. Check your Codex sign-in.".into())
    };
    tokio::time::timeout(std::time::Duration::from_secs(15), query)
        .await
        .map_err(|_| "Usage check timed out".to_string())?
}

// Use one private directory per image-bearing request. No user paths, prompt
// data or image bytes are used in process arguments. Dropping the directory
// removes even partially-written files on validation or process-start errors.
fn codex_images(cmd: &mut Command, images: &[String]) -> Result<tempfile::TempDir, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let mut builder = tempfile::Builder::new();
    builder.prefix("kodu-codex-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    if images.len() > 32 || images.iter().map(String::len).sum::<usize>() > 64 * 1024 * 1024 {
        return Err(
            "Too many images for one Codex request. Attach fewer or smaller images.".into(),
        );
    }
    let dir = builder.tempdir().map_err(|e| e.to_string())?;
    cmd.current_dir(dir.path());
    for (i, image) in images.iter().enumerate() {
        let (mime, encoded) = image
            .split_once(";base64,")
            .ok_or("Invalid image attachment")?;
        let bytes = STANDARD
            .decode(encoded)
            .map_err(|_| "Invalid image encoding")?;
        let ext = match mime {
            "data:image/png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
            "data:image/jpeg" | "data:image/jpg" if bytes.starts_with(b"\xff\xd8\xff") => "jpg",
            "data:image/webp"
                if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") =>
            {
                "webp"
            }
            "data:image/gif" if bytes.starts_with(b"GIF89a") || bytes.starts_with(b"GIF87a") => {
                "gif"
            }
            _ => {
                return Err("Invalid image. Attach PNG, JPEG, WebP or GIF images for Codex.".into())
            }
        };
        let name = format!("image-{i}.{ext}");
        std::fs::write(dir.path().join(&name), bytes).map_err(|e| e.to_string())?;
        cmd.arg("--image").arg(name);
    }
    Ok(dir)
}

// CLI requests run outside the workspace. Kodu handles the tools,
// approvals and file checkpoints for agent turns through its normal loop.
#[tauri::command]
pub async fn provider_run(
    app: tauri::AppHandle,
    id: String,
    provider: String,
    custom: String,
    model: String,
    prompt: String,
    images: Option<Vec<String>>,
) -> Result<(), String> {
    let cli = executable(&provider, custom).await?;
    let dir = dirs::cache_dir()
        .ok_or("No cache directory")?
        .join("Kodu")
        .join("provider");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&cli.path);
    cmd.args(&cli.args).current_dir(&dir).env("NO_COLOR", "1");
    let images = images.unwrap_or_default();
    if provider != "codex" && !images.is_empty() {
        return Err("Unexpected images for this provider".into());
    }
    let mut attachments = None;
    let agy = cli
        .path
        .file_stem()
        .is_some_and(|n| n.eq_ignore_ascii_case("agy"));
    let input = match provider.as_str() {
        "codex" => {
            cmd.arg("exec");
            if !images.is_empty() {
                attachments = Some(codex_images(&mut cmd, &images)?);
            }
            cmd.args([
                "--json",
                "--ephemeral",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--ignore-user-config",
                "--no-subagents",
                "-c",
                "web_search=\"disabled\"",
                "-c",
                "features.shell_tool=false",
            ]);
            prompt
        }
        "claude" => {
            cmd.args([
                "-p",
                "--output-format",
                "json",
                "--no-session-persistence",
                "--strict-mcp-config",
                "--tools",
                "",
                "--disable-slash-commands",
            ]);
            for key in crate::claude::INHERITED_SESSION_VARS {
                cmd.env_remove(key);
            }
            prompt
        }
        "gemini" if agy => {
            cmd.args([
                "--mode",
                "plan",
                "--disable-slash-commands",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
            ]);
            serde_json::json!({"event":"user","message":{"content":prompt}}).to_string()
        }
        "gemini" => {
            cmd.args([
                "--approval-mode",
                "plan",
                "--output-format",
                "json",
                "-p",
                "Answer the request supplied on standard input.",
            ]);
            prompt
        }
        _ => return Err("Unsupported provider".into()),
    };
    if !model.is_empty() && model != "default" {
        if model.starts_with('-') || model.contains(['\r', '\n']) {
            return Err("Invalid CLI model name".into());
        }
        cmd.arg("--model").arg(model);
    }
    if provider == "codex" {
        cmd.arg("-");
    }
    crate::claude::run_cli(app, id, cmd, input, attachments)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn codex_uses_request_scoped_image_files() {
        let png = "data:image/png;base64,iVBORw0KGgo=".to_string();
        let jpg = "data:image/jpeg;base64,/9j/".to_string();
        let mut cmd = Command::new("codex");
        let temp = codex_images(&mut cmd, &[png.clone(), jpg]).unwrap();
        let path = temp.path().to_owned();
        assert_eq!(cmd.get_current_dir(), Some(path.as_path()));
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            ["--image", "image-0.png", "--image", "image-1.jpg"]
        );
        assert_eq!(fs::read(path.join("image-1.jpg")).unwrap(), [255, 216, 255]);
        drop(temp);
        assert!(!path.exists());
        assert!(codex_images(&mut cmd, &[png, "data:image/png;base64,/9j/".into()]).is_err());
        assert!(!cmd.get_current_dir().unwrap().exists());
        assert!(codex_images(&mut cmd, &["file:///private.png".into()]).is_err());
    }

    #[test]
    fn claude_usage_accepts_only_structured_plan_windows() {
        let stream = br#"{"type":"system","session_id":"private"}
{"type":"assistant","usage_report":{"rate_limits":{"limits":[{"kind":"session","percent":20,"is_active":true,"resets_at":"2030-01-01T01:00:00Z","secret":"private"},{"kind":"weekly_all","percent":-1}]}},"message":{"content":"private"}}
{"type":"result","result":"private"}"#;
        let report = super::claude_usage_report(stream).unwrap();
        assert_eq!(report["limits"].as_array().unwrap().len(), 1);
        assert_eq!(report["limits"][0]["percent"], 20.0);
        assert_eq!(report["limits"][0]["is_active"], true);
        assert!(!report.to_string().contains("private"));
        assert!(super::claude_usage_report(
            br#"{"type":"assistant","message":{"content":"90% used"}}"#
        )
        .is_none());
    }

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
