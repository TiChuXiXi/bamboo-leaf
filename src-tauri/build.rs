// Generate application permissions and package metadata for the Windows desktop binary.
fn main() {
    // The explicit command list makes every renderer command require a capability grant.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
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
            "git_advanced_read",
            "git_history",
            "git_history_cancel",
            "git_action",
            "git_cancel",
            "git_track",
        ]),
    ))
    .expect("failed to generate Tauri build metadata");
}
