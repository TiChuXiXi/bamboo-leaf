// Generate application permissions and package metadata for the Windows desktop binary.
fn main() {
    // The explicit command list makes every renderer command require a capability grant.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "pick_workspace",
            "workspace_snapshot",
            "read_document",
        ]),
    ))
    .expect("failed to generate Tauri build metadata");
}
