use tauri::WebviewWindow;

/// Applies a see-through backdrop to the window: "none", "blur", "acrylic" or "mica" (Windows 11).
#[tauri::command]
pub fn set_window_effect(window: WebviewWindow, effect: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use window_vibrancy::{apply_acrylic, apply_blur, apply_mica, clear_acrylic, clear_blur, clear_mica};
        let _ = clear_blur(&window);
        let _ = clear_acrylic(&window);
        let _ = clear_mica(&window);
        let result = match effect.as_str() {
            "blur" => apply_blur(&window, Some((18, 18, 18, 80))),
            "acrylic" => apply_acrylic(&window, Some((18, 18, 18, 80))),
            "mica" => apply_mica(&window, Some(true)),
            _ => Ok(()),
        };
        result.map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (window, effect);
        Ok(())
    }
}
