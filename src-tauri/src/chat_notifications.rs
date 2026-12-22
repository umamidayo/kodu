// Keep Windows notifications free of prompts, command lines, filenames and model output.
#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Notice {
    Decision,
    Finished,
    Error,
}

#[cfg(windows)]
fn show(window: tauri::WebviewWindow, token: String, kind: Notice) -> windows::core::Result<()> {
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use tauri::{Emitter, Manager};
    use windows::{
        core::{IInspectable, HSTRING},
        Data::Xml::Dom::XmlDocument,
        Foundation::TypedEventHandler,
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };

    let (heading, body) = match kind {
        Notice::Decision => (
            "AI Chat needs your input",
            "Open Kodu to review a decision.",
        ),
        Notice::Finished => ("AI Chat finished", "Open Kodu to see the response."),
        Notice::Error => (
            "AI Chat stopped with an error",
            "Open Kodu to review what happened.",
        ),
    };
    let xml = XmlDocument::new()?;
    xml.LoadXml(&HSTRING::from(format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>{heading}</text><text>{body}</text></binding></visual></toast>"#
    )))?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
        window.config().identifier.as_str(),
    ))?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    let click = toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
        move |_, _| {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.emit("chat-notice-open", &token);
            Ok(())
        },
    ))?;
    notifier.Show(&toast)?;
    // Keep the activation handlers alive while Kodu is running, with bounded history.
    static RECENT: Mutex<VecDeque<(ToastNotification, i64)>> = Mutex::new(VecDeque::new());
    let mut recent = RECENT.lock().unwrap_or_else(|e| e.into_inner());
    recent.push_back((toast, click));
    if recent.len() > 24 {
        if let Some((old, handler)) = recent.pop_front() {
            let _ = old.RemoveActivated(handler);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn chat_notify(
    window: tauri::WebviewWindow,
    token: String,
    kind: Notice,
) -> Result<(), String> {
    #[cfg(windows)]
    return show(window, token, kind).map_err(|e| e.to_string());
    #[cfg(not(windows))]
    {
        let _ = (window, token, kind);
        Ok(())
    }
}

// Tauri's numeric badge API does not target Windows. Use a high contrast taskbar
// overlay, rasterized at 2x to keep the glyph legible on high DPI displays.
#[cfg(any(windows, test))]
fn badge(count: u32, decision: bool) -> Option<Vec<u8>> {
    if count == 0 {
        return None;
    }
    const DIGITS: [[u8; 5]; 10] = [
        [2, 6, 2, 2, 7],
        [7, 1, 7, 4, 7],
        [7, 1, 7, 1, 7],
        [5, 5, 7, 1, 1],
        [7, 4, 7, 1, 7],
        [7, 4, 7, 5, 7],
        [7, 1, 2, 2, 2],
        [7, 5, 7, 5, 7],
        [7, 5, 7, 1, 7],
        [0, 2, 7, 2, 0],
    ];
    let glyph = if decision {
        [2, 2, 2, 0, 2]
    } else {
        DIGITS[count.min(10) as usize - 1]
    };
    let mut pixels = vec![0; 32 * 32 * 4];
    for (i, pixel) in pixels.chunks_exact_mut(4).enumerate() {
        let (x, y) = ((i % 32) as i32, (i / 32) as i32);
        let r2 = (2 * x - 31).pow(2) + (2 * y - 31).pow(2);
        if r2 > 31 * 31 {
            continue;
        }
        let mark = (10..22).contains(&x)
            && (6..26).contains(&y)
            && glyph[((y - 6) / 4) as usize] & (4 >> ((x - 10) / 4)) != 0;
        let color = if mark {
            [255; 4]
        } else if r2 > 29 * 29 {
            [52, 17, 34, 255]
        } else if decision {
            [187, 54, 5, 255]
        } else {
            [213, 32, 63, 255]
        };
        pixel.copy_from_slice(&color);
    }
    Some(pixels)
}

#[tauri::command]
pub fn chat_badge(window: tauri::WebviewWindow, count: u32, decision: bool) -> Result<(), String> {
    #[cfg(windows)]
    return window
        .set_overlay_icon(
            badge(count, decision).map(|rgba| tauri::image::Image::new_owned(rgba, 32, 32)),
        )
        .map_err(|e| e.to_string());
    #[cfg(not(windows))]
    {
        let _ = (window, count, decision);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::badge;
    #[test]
    fn taskbar_clears_and_prioritizes_decisions() {
        assert_eq!(badge(0, true), None);
        assert_ne!(badge(1, false), badge(2, false));
        assert_eq!(badge(42, false), badge(10, false));
        assert_eq!(badge(1, true), badge(3, true));
        assert_ne!(badge(1, true), badge(1, false));
        assert_eq!(badge(1, true).unwrap().len(), 32 * 32 * 4);
    }
}
