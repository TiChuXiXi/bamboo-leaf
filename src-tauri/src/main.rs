// Start the local desktop application and release session mappings when windows close.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod advanced_git;
mod appearance;
mod drafts;
mod encoding;
mod files;
mod git;
mod git_resolution;
mod history;
mod local_tools;
mod preview;
mod review;
mod search;
mod settings;
mod watch;
mod workspace;

use tauri::{Manager, WindowEvent};
use workspace::*;

/// Starts the desktop event loop. Takes no arguments and blocks until all windows close.
fn main() {
    let argument = std::env::args_os().nth(1).map(std::path::PathBuf::from);
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Sessions::default())
        .manage(settings::Settings::default())
        .manage(appearance::AppearanceStore::default())
        .manage(review::ReviewStore::default())
        .setup(move |app| {
            if let Some(path) = argument.as_deref() {
                open_startup(app.handle(), path);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pick_workspace,
            workspace_snapshot,
            read_document,
            list_directory,
            save_document,
            change_entry,
            watch_workspace,
            search_workspace,
            cancel_search,
            recent_workspaces,
            use_recent,
            workspace_layout,
            save_layout,
            close_workspace,
            recover_drafts,
            save_drafts,
            git_repositories,
            git_snapshot,
            git_refs,
            git_diff,
            git_advanced_read,
            git_history,
            git_history_cancel,
            git_action,
            git_cancel,
            git_track,
            appearance_state,
            appearance_update,
            appearance_pick_image,
            appearance_image,
            appearance_import,
            appearance_export,
            preview_raster,
            preview_markdown,
            git_review,
            workbench_diagnostics,
            workbench_cancel
        ])
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                window.state::<Sessions>().remove(window.label());
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to run Code Workspace");
}
