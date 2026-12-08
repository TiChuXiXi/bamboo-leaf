// Show one workbench caption on Windows, using native DWM hit testing where supported.
use std::{ffi::c_void, mem::size_of, ptr::null_mut, sync::OnceLock};
use tauri::WebviewWindow;
use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Dwm::{
        DWMWA_CAPTION_BUTTON_BOUNDS, DwmDefWindowProc, DwmExtendFrameIntoClientArea,
        DwmGetWindowAttribute,
    },
    System::SystemInformation::OSVERSIONINFOW,
    UI::{
        Controls::MARGINS,
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GWL_STYLE, GetPropW, GetWindowLongW, GetWindowRect, HTCLIENT, HTCLOSE, HTMAXBUTTON,
            HTMINBUTTON, HTTOP, HTTOPLEFT, HTTOPRIGHT, IsZoomed, NCCALCSIZE_PARAMS, RemovePropW,
            SM_CXPADDEDBORDER, SM_CYSIZEFRAME, STYLESTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE,
            SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetPropW, SetWindowLongW, SetWindowPos,
            WM_DPICHANGED, WM_DWMCOMPOSITIONCHANGED, WM_NCCALCSIZE, WM_NCDESTROY, WM_NCHITTEST,
            WM_STYLECHANGING, WS_CAPTION, WVR_REDRAW,
        },
    },
};

const FRAME_ID: usize = 1;
// The property is visible to the window-scoped query even when invoked off the UI thread.
const FRAME_PROPERTY: &[u16] = &[66, 76, 70, 114, 97, 109, 101, 0];

/// Returns whether to keep Win32 decoration styles for the integrated DWM caption.
/// Reads and caches the host build for the lifetime of this process.
pub(crate) fn uses_native_caption() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        let mut version = OSVERSIONINFOW {
            dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32,
            ..OSVERSIONINFOW::default()
        };
        // SAFETY: The structure is initialized with its ABI size and is writable for the call.
        let status = unsafe { RtlGetVersion(&mut version) };
        // Windows 10 and 11 both report 10.0. The first Windows 11 build is 22000.
        status >= 0 && version.dwBuildNumber >= 22_000
    })
}

/// Installs the appropriate frame on the supplied window's owning thread. Returns nothing.
/// The window is still hidden, so recalculating its frame cannot flash a stock caption.
pub(crate) fn install(window: &WebviewWindow) {
    let Ok(handle) = window.hwnd() else { return };
    let hwnd = handle.0;
    let native_caption = uses_native_caption();
    // SAFETY: Tauri owns this HWND. The caller is on its UI thread and the subclass is
    // removed on destruction. The reference data and property are Boolean sentinels.
    unsafe {
        if !GetPropW(hwnd, FRAME_PROPERTY.as_ptr()).is_null()
            || SetWindowSubclass(hwnd, Some(frame), FRAME_ID, usize::from(native_caption)) == 0
        {
            return;
        }
        if !native_caption {
            // Tao keeps WS_CAPTION in the top-level HWND style even when decorations are off.
            // Remove it explicitly so DWM cannot draw another set of caption buttons.
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            SetWindowLongW(hwnd, GWL_STYLE, (style & !WS_CAPTION) as i32);
            recalculate(hwnd);
        } else if extend(hwnd)
            && SetPropW(hwnd, FRAME_PROPERTY.as_ptr(), 1usize as *mut c_void) != 0
        {
            recalculate(hwnd);
        } else {
            RemoveWindowSubclass(hwnd, Some(frame), FRAME_ID);
            DwmExtendFrameIntoClientArea(hwnd, &MARGINS::default());
        }
    }
}

/// Recalculates the live HWND's frame without moving, resizing or activating it. Returns nothing.
unsafe fn recalculate(hwnd: HWND) {
    // SAFETY: The caller owns the window thread and the HWND remains live through the call.
    unsafe {
        SetWindowPos(
            hwnd,
            null_mut(),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
    }
}

/// Reports whether the supplied window should show the workbench's own caption controls.
/// Reads its decoration state or native frame property without changing the window.
#[tauri::command]
pub fn workbench_frame(window: WebviewWindow) -> bool {
    if !uses_native_caption() {
        return window.is_decorated().is_ok_and(|decorated| !decorated);
    }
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

/// Routes the supplied HWND message through the subclass chain and returns its Win32 result.
/// Client captions suppress the stock style, and integrated captions retain their DWM hit tests.
unsafe extern "system" fn frame(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    native_caption: usize,
) -> LRESULT {
    // SAFETY: Windows defines the pointers for the handled messages. Their storage belongs
    // to the current dispatch and does not escape this procedure.
    unsafe {
        if message == WM_NCDESTROY {
            RemovePropW(hwnd, FRAME_PROPERTY.as_ptr());
            RemoveWindowSubclass(hwnd, Some(frame), id);
            return DefSubclassProc(hwnd, message, wparam, lparam);
        }
        if native_caption == 0 {
            let result = DefSubclassProc(hwnd, message, wparam, lparam);
            if message == WM_STYLECHANGING && wparam as i32 == GWL_STYLE && lparam != 0 {
                // Showing, maximizing or restoring the window can make Tao reapply its styles.
                (*(lparam as *mut STYLESTRUCT)).styleNew &= !WS_CAPTION;
            }
            return result;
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
