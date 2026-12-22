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
    // Windows anchors the 16px overlay to the bottom right. Leave the top and
    // left transparent so the badge clears the ghost's face at taskbar size.
    // Centerline strokes in the 32px overlay. Round caps keep the small numbers
    // distinct after Windows reduces them to taskbar size.
    let strokes: &[&[(i8, i8)]] = if decision {
        &[&[(0, -5), (0, 1)], &[(0, 5), (0, 5)]]
    } else {
        match count {
            1 => &[&[(-2, -3), (1, -5), (1, 5)]],
            2 => &[&[
                (-3, -3),
                (-2, -5),
                (2, -5),
                (3, -3),
                (3, -1),
                (-3, 5),
                (3, 5),
            ]],
            3 => &[&[
                (-3, -5),
                (3, -5),
                (-1, 0),
                (2, 0),
                (3, 2),
                (3, 4),
                (1, 5),
                (-3, 5),
            ]],
            4 => &[&[(2, 5), (2, -5), (-4, 2), (4, 2)]],
            5 => &[&[
                (3, -5),
                (-3, -5),
                (-3, 0),
                (1, 0),
                (3, 1),
                (3, 4),
                (1, 5),
                (-3, 5),
            ]],
            6 => &[&[
                (2, -5),
                (-1, -4),
                (-3, -1),
                (-3, 3),
                (-1, 5),
                (2, 5),
                (3, 3),
                (3, 1),
                (1, 0),
                (-3, 0),
            ]],
            7 => &[&[(-3, -5), (3, -5), (-1, 5)]],
            8 => &[&[
                (-2, 0),
                (-3, -2),
                (-3, -4),
                (-1, -5),
                (1, -5),
                (3, -4),
                (3, -2),
                (2, 0),
                (-2, 0),
                (-3, 2),
                (-3, 4),
                (-1, 5),
                (1, 5),
                (3, 4),
                (3, 2),
                (2, 0),
            ]],
            9 => &[&[
                (-2, 5),
                (1, 4),
                (3, 1),
                (3, -3),
                (1, -5),
                (-2, -5),
                (-3, -3),
                (-3, -1),
                (-1, 0),
                (3, 0),
            ]],
            _ => &[&[(0, -4), (0, 4)], &[(-4, 0), (4, 0)]],
        }
    };
    let fill = if decision {
        [192, 77, 16]
    } else {
        [224, 41, 86]
    };
    let mut pixels = vec![0; 32 * 32 * 4];
    for (i, pixel) in pixels.chunks_exact_mut(4).enumerate() {
        let (x, y) = (i % 32, i / 32);
        let (x, y) = (x as f32 - 20.5, y as f32 - 20.5);
        let d = x.hypot(y);
        if d >= 11.5 {
            continue;
        }
        let mut ink = 0.0f32;
        for line in strokes {
            for edge in line.windows(2) {
                let (ax, ay) = edge[0];
                let (dx, dy) = ((edge[1].0 - ax) as f32, (edge[1].1 - ay) as f32);
                let (u, v) = (x - ax as f32, y - ay as f32);
                let t = ((u * dx + v * dy) / (dx * dx + dy * dy).max(1.0)).clamp(0.0, 1.0);
                let distance = (u - t * dx).hypot(v - t * dy);
                ink = ink.max((2.0 - distance).min(1.0));
            }
        }
        let rim = [29u8, 22, 37];
        let mix = (9.5 - d).clamp(0.0, 1.0);
        for c in 0..3 {
            let base = rim[c] as f32 * (1.0 - mix) + fill[c] as f32 * mix;
            pixel[c] = (base * (1.0 - ink) + 255.0 * ink).round() as u8;
        }
        pixel[3] = (255.0 * (11.5 - d).min(1.0)).round() as u8;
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
        let pixels = badge(1, true).unwrap();
        assert_eq!(pixels.len(), 32 * 32 * 4);
        for (i, pixel) in pixels.chunks_exact(4).enumerate() {
            if i % 32 < 8 || i / 32 < 8 {
                assert_eq!(pixel[3], 0);
            }
        }
        assert!(pixels.chunks_exact(4).any(|p| (1..255).contains(&p[3])));
    }
}
