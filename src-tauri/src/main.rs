// Start the local desktop application and release session mappings when windows close.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod encoding;
mod local_tools;
mod workspace;

use tauri::{Manager, WindowEvent};
use workspace::{Sessions, pick_workspace, read_document, workspace_snapshot};

/// Starts the desktop event loop. Takes no arguments and blocks until all windows close.
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Sessions::default())
        .invoke_handler(tauri::generate_handler![
            pick_workspace,
            read_document,
            workspace_snapshot
        ])
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                window.state::<Sessions>().remove(window.label());
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to run Code Workspace");
}
