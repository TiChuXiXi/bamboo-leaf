// Assign the packaged product icon to the Windows task switcher for each desktop window.
use std::ptr::null;
use tauri::{WebviewWindow, utils::platform::WINDOWS_APP_ICON_RESOURCE_ID};
use windows_sys::Win32::{
    System::LibraryLoader::GetModuleHandleW,
    UI::WindowsAndMessaging::{
        ICON_BIG, IMAGE_ICON, LR_DEFAULTSIZE, LR_SHARED, LoadImageW, SendMessageW, WM_SETICON,
    },
};

/// Sets the large icon of `window` using the resource embedded in this executable.
/// Returns no value and leaves the window usable if Windows cannot load the resource.
pub(crate) fn set_product_icon(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };

    // SAFETY: The live HWND comes from Tauri. Windows owns the LR_SHARED icon for the
    // lifetime of the executable module. The numeric resource ID uses MAKEINTRESOURCE's format.
    unsafe {
        let module = GetModuleHandleW(null());
        if module.is_null() {
            return;
        }
        let icon = LoadImageW(
            module,
            usize::from(WINDOWS_APP_ICON_RESOURCE_ID) as *const u16,
            IMAGE_ICON,
            0,
            0,
            LR_DEFAULTSIZE | LR_SHARED,
        );
        if !icon.is_null() {
            SendMessageW(hwnd.0, WM_SETICON, ICON_BIG as usize, icon as isize);
        }
    }
}
