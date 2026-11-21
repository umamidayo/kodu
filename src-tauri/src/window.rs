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

/// Gives the window its large icon (ICON_BIG) from the exe's own icon resource. Tauri only sets the
/// small one, so without this the taskbar falls back to Explorer's icon cache, which can keep showing
/// an old icon after an update.
#[cfg(windows)]
pub fn set_taskbar_icon(window: &WebviewWindow) {
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{LoadImageW, SendMessageW, ICON_BIG, IMAGE_ICON, LR_DEFAULTCOLOR, WM_SETICON};
    const APP_ICON: u16 = 32512; // the icon group tauri-build embeds
    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let dpi = GetDpiForWindow(hwnd).max(96) as i32;
        let size = 32 * dpi / 96;
        let module = GetModuleHandleW(std::ptr::null());
        let icon = LoadImageW(module, APP_ICON as usize as *const u16, IMAGE_ICON, size, size, LR_DEFAULTCOLOR);
        if !icon.is_null() {
            SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as isize);
        }
    }
}
