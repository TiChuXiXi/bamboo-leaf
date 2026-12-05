// Generate application permissions and package metadata for the Windows desktop binary.
/// Generates Tauri resources and reruns when the bundled artwork changes. Takes no arguments.
fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/window-icon.png");
    // The explicit command list makes every renderer command require a capability grant.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "workbench_frame",
            "pick_workspace",
            "workspace_snapshot",
            "read_document",
            "list_directory",
            "save_document",
            "change_entry",
            "watch_workspace",
            "search_workspace",
            "cancel_search",
            "recent_workspaces",
            "recent_project_info",
            "set_recent_pin",
            "relocate_recent",
            "use_recent",
            "workspace_layout",
            "save_layout",
            "close_workspace",
            "recover_drafts",
            "save_drafts",
            "git_repositories",
            "git_snapshot",
            "git_refs",
            "git_diff",
            // Only the window-scoped Git service can prepare a candidate tree.
            "git_selection_preview",
            "git_advanced_read",
            "git_history",
            "git_history_cancel",
            "git_action",
            "git_cancel",
            "git_track",
            "appearance_state",
            "appearance_update",
            "appearance_pick_image",
            "appearance_image",
            "appearance_import",
            "appearance_export",
            "preview_raster",
            "preview_markdown",
            "git_review",
            "workbench_diagnostics",
            "workbench_cancel",
        ]),
    ))
    .expect("failed to generate Tauri build metadata");
}
