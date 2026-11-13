// Discord Rich Presence over Discord's local IPC. Silent when Discord isn't running.
//
// The crate's IPC is blocking: each SET_ACTIVITY waits for Discord to reply. So one
// dedicated thread owns the connection and does all the waiting. The Tauri commands
// only queue the latest request and return at once, so the app never waits on Discord.
use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, OnceLock};

/// Art asset keys (uploaded under the Discord application) and their hover text.
#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Images {
    large_image: String,
    large_text: String,
    small_image: String,
    small_text: String,
}

enum Msg {
    Set { client_id: String, details: String, state: String, images: Images },
    Clear,
}

static TX: OnceLock<Mutex<Sender<Msg>>> = OnceLock::new();

fn sender() -> Result<Sender<Msg>, String> {
    let tx = TX.get_or_init(|| {
        let (tx, rx) = channel();
        std::thread::Builder::new()
            .name("discord-presence".into())
            .spawn(move || worker(rx))
            .expect("spawn presence thread");
        Mutex::new(tx)
    });
    Ok(tx.lock().map_err(|e| e.to_string())?.clone())
}

/// Owns the Discord connection. Blocks on IPC here, never on a command.
fn worker(rx: Receiver<Msg>) {
    let mut conn: Option<(String, DiscordIpcClient)> = None;
    for msg in rx {
        match msg {
            Msg::Clear => {
                if let Some((_, mut client)) = conn.take() {
                    let _ = client.clear_activity();
                    let _ = client.close();
                }
            }
            Msg::Set { client_id, details, state, images } => {
                if conn.as_ref().map_or(true, |(id, _)| *id != client_id) {
                    if let Some((_, mut old)) = conn.take() {
                        let _ = old.close();
                    }
                    let mut client = DiscordIpcClient::new(&client_id);
                    if client.connect().is_err() {
                        continue; // Discord isn't running; try again on the next update
                    }
                    conn = Some((client_id, client));
                }
                let mut assets = activity::Assets::new();
                if !images.large_image.is_empty() {
                    assets = assets.large_image(&images.large_image).large_text(&images.large_text);
                }
                if !images.small_image.is_empty() {
                    assets = assets.small_image(&images.small_image).small_text(&images.small_text);
                }
                let payload = activity::Activity::new().details(&details).state(&state).assets(assets);
                if let Some((_, client)) = conn.as_mut() {
                    if client.set_activity(payload).is_err() {
                        conn = None; // dropped connection; reconnect on the next update
                    }
                }
            }
        }
    }
}

/// Queues a presence update and returns immediately.
#[tauri::command]
pub fn presence_set(client_id: String, details: String, state: String, images: Option<Images>) -> Result<(), String> {
    let client_id = client_id.trim().to_string();
    if client_id.is_empty() {
        return Err("No Discord client ID set".into());
    }
    sender()?
        .send(Msg::Set { client_id, details, state, images: images.unwrap_or_default() })
        .map_err(|e| e.to_string())
}

/// Queues removal of the activity and closes the connection; returns immediately.
#[tauri::command]
pub fn presence_clear() -> Result<(), String> {
    sender()?.send(Msg::Clear).map_err(|e| e.to_string())
}
