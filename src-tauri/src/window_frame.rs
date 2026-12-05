// Put the workbench toolbar into the Win32 frame while keeping DWM caption buttons.
use std::{ffi::c_void, mem::size_of, ptr::null_mut};
use tauri::WebviewWindow;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Dwm::{
        DWMWA_CAPTION_BUTTON_BOUNDS, DwmDefWindowProc, DwmExtendFrameIntoClientArea,
        DwmGetWindowAttribute,
    },
    UI::{
        Controls::MARGINS,
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GetPropW, GetWindowRect, HTCLIENT, HTCLOSE, HTMAXBUTTON, HTMINBUTTON, HTTOP, HTTOPLEFT,
            HTTOPRIGHT, IsZoomed, NCCALCSIZE_PARAMS, RemovePropW, SM_CXPADDEDBORDER,
            SM_CYSIZEFRAME, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
            SetPropW, SetWindowPos, WM_DPICHANGED, WM_DWMCOMPOSITIONCHANGED, WM_NCCALCSIZE,
            WM_NCDESTROY, WM_NCHITTEST, WVR_REDRAW,
        },
    },
};

const FRAME_ID: usize = 1;
// The property is visible to the window-scoped query even when invoked off the UI thread.
const FRAME_PROPERTY: &[u16] = &[66, 76, 70, 114, 97, 109, 101, 0];

/// Installs the frame on the thread that owns this window. Native decorations remain usable if
/// composition or subclass installation fails. The function only affects this window.
pub(crate) fn install(window: &WebviewWindow) {
    let Ok(handle) = window.hwnd() else { return };
    let hwnd = handle.0;
    // SAFETY: Tauri owns this HWND. The caller runs on the window's UI thread and the
    // subclass is removed on final destruction. The property is only a Boolean sentinel.
    unsafe {
        if GetPropW(hwnd, FRAME_PROPERTY.as_ptr()).is_null()
            && SetWindowSubclass(hwnd, Some(frame), FRAME_ID, 0) != 0
        {
            if extend(hwnd) && SetPropW(hwnd, FRAME_PROPERTY.as_ptr(), 1usize as *mut c_void) != 0 {
                SetWindowPos(
                    hwnd,
                    null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            } else {
                RemoveWindowSubclass(hwnd, Some(frame), FRAME_ID);
                DwmExtendFrameIntoClientArea(hwnd, &MARGINS::default());
            }
        }
    }
}

/// Reports whether the current window uses the integrated frame. Reads one HWND property.
#[tauri::command]
pub fn workbench_frame(window: WebviewWindow) -> bool {
    window.hwnd().is_ok_and(|handle| {
        // SAFETY: The handle is provided by Tauri and the property is a null-terminated key.
        unsafe { !GetPropW(handle.0, FRAME_PROPERTY.as_ptr()).is_null() }
    })
}

/// Extends the top glass margin to one toolbar row at the HWND's current DPI. Returns DWM success.
unsafe fn extend(hwnd: HWND) -> bool {
    // SAFETY: The HWND is live and the stack-owned margin is passed only for this synchronous call.
    unsafe {
        let dpi = GetDpiForWindow(hwnd).max(96);
        let margins = MARGINS {
            cyTopHeight: ((42 * dpi + 95) / 96) as i32,
            ..MARGINS::default()
        };
        DwmExtendFrameIntoClientArea(hwnd, &margins) >= 0
    }
}

/// Preserves the OS frame, resize borders and message routing while reclaiming the stock caption
/// height for WebView content. All message pointers are borrowed only for the current dispatch.
unsafe extern "system" fn frame(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    // SAFETY: Windows specifies the lparam shape for WM_NCCALCSIZE. Other messages are either
    // handled by DWM or forwarded intact to the Tauri window procedure.
    unsafe {
        if message == WM_NCDESTROY {
            RemovePropW(hwnd, FRAME_PROPERTY.as_ptr());
            RemoveWindowSubclass(hwnd, Some(frame), id);
            return DefSubclassProc(hwnd, message, wparam, lparam);
        }
        let mut result = 0;
        let dwm_handled = DwmDefWindowProc(hwnd, message, wparam, lparam, &mut result) != 0;
        if dwm_handled && (message != WM_NCHITTEST || result != HTCLIENT as LRESULT) {
            return result;
        }

        if message == WM_NCCALCSIZE && lparam != 0 {
            let rect = if wparam == 0 {
                lparam as *mut RECT
            } else {
                (*(lparam as *mut NCCALCSIZE_PARAMS)).rgrc.as_mut_ptr()
            };
            let top = (*rect).top;
            DefSubclassProc(hwnd, message, wparam, lparam);
            let dpi = GetDpiForWindow(hwnd).max(96);
            let border = GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi)
                + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
            // The invisible maximized border lies outside the monitor's work area.
            // In restored mode leave a thin visible frame and handle resizing below.
            (*rect).top = top + if IsZoomed(hwnd) != 0 { border } else { 1 };
            // The toolbar follows the changing right edge. Redraw it in the new client rectangle
            // instead of preserving the previous pixels at their old horizontal position.
            return if wparam != 0 {
                WVR_REDRAW as LRESULT
            } else {
                0
            };
        }

        if message == WM_NCHITTEST {
            let result = if dwm_handled {
                result
            } else {
                DefSubclassProc(hwnd, message, wparam, lparam)
            };
            if result == HTCLIENT as LRESULT {
                // Some WebView2/DWM combinations report HTCLIENT for extended caption bounds.
                // Recover the OS's own button rectangles so Windows still owns the system actions.
                if let Some(button) = caption_hit(hwnd, lparam) {
                    return button as LRESULT;
                }
            }
            if result == HTCLIENT as LRESULT && IsZoomed(hwnd) == 0 {
                let mut bounds = RECT::default();
                let dpi = GetDpiForWindow(hwnd).max(96);
                let border = GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi)
                    + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
                // Message coordinates are signed physical pixels, including monitors left of zero.
                let x = lparam as i16 as i32;
                let y = (lparam >> 16) as i16 as i32;
                if GetWindowRect(hwnd, &mut bounds) != 0 && y < bounds.top + border {
                    return if x < bounds.left + border {
                        HTTOPLEFT
                    } else if x >= bounds.right - border {
                        HTTOPRIGHT
                    } else {
                        HTTOP
                    } as LRESULT;
                }
            }
            return result;
        }

        if message == WM_DPICHANGED || message == WM_DWMCOMPOSITIONCHANGED {
            let result = DefSubclassProc(hwnd, message, wparam, lparam);
            let _ = extend(hwnd);
            return result;
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }
}

/// Maps a physical screen point to a Win32 caption button using DWM's current native bounds.
/// Returns no hit outside the three system buttons. It only reads this window's geometry.
unsafe fn caption_hit(hwnd: HWND, position: LPARAM) -> Option<u32> {
    let mut window = RECT::default();
    let mut buttons = RECT::default();
    // SAFETY: Both outputs are writable RECTs and the HWND belongs to this subclass.
    unsafe {
        if GetWindowRect(hwnd, &mut window) == 0
            || DwmGetWindowAttribute(
                hwnd,
                DWMWA_CAPTION_BUTTON_BOUNDS as u32,
                (&mut buttons as *mut RECT).cast(),
                size_of::<RECT>() as u32,
            ) < 0
        {
            return None;
        }
    }
    let x = position as i16 as i32 - window.left;
    let y = (position >> 16) as i16 as i32 - window.top;
    let width = buttons.right - buttons.left;
    if width <= 0
        || x < buttons.left
        || x >= buttons.right
        || y < buttons.top
        || y >= buttons.bottom
    {
        return None;
    }
    Some(match (x - buttons.left) * 3 / width {
        0 => HTMINBUTTON,
        1 => HTMAXBUTTON,
        _ => HTCLOSE,
    })
}
