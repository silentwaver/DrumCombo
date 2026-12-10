use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub struct AssetRoot(pub PathBuf);

/// Dev: <repo>/assets next to src-tauri (CARGO_MANIFEST_DIR/..).
/// Prod: $RESOURCE/assets (bundled via tauri.conf.json bundle.resources).
pub fn resolve_root(app: &AppHandle) -> PathBuf {
    if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("assets")
    } else {
        app.path()
            .resource_dir()
            .expect("resource dir")
            .join("assets")
    }
}
