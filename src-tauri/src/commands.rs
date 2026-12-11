use crate::assets::AssetRoot;
use crate::db::Db;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

#[derive(Debug, Serialize)]
pub struct AppError {
    pub code: String,
    pub message: String,
}

impl From<anyhow::Error> for AppError {
    fn from(e: anyhow::Error) -> Self {
        AppError { code: "error".into(), message: format!("{e:#}").into() }
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        AppError { code: "db".into(), message: e.to_string() }
    }
}

type CmdResult<T> = Result<T, AppError>;

#[tauri::command]
pub fn get_setting(db: State<'_, Db>, key: String) -> CmdResult<Option<String>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
    let mut rows = stmt.query([&key])?;
    Ok(rows.next()?.map(|r| r.get(0)).transpose()?)
}

#[tauri::command]
pub fn set_setting(db: State<'_, Db>, key: String, value: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute(
        "INSERT INTO settings(key, value) VALUES(?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params![key, value],
    )?;
    Ok(())
}

#[tauri::command]
pub fn load_course_catalog(assets: State<'_, AssetRoot>) -> CmdResult<Value> {
    let path = assets.0.join("courses").join("course_catalog_v1.json");
    if !path.exists() {
        // distribution build ships without bundled courses
        return Ok(serde_json::json!({ "schemaVersion": 1, "sets": [] }));
    }
    let text = std::fs::read_to_string(&path).map_err(|e| AppError {
        code: "catalog_read".into(),
        message: format!("{}: {e}", path.display()),
    })?;
    serde_json::from_str(&text).map_err(anyhow::Error::from).map_err(AppError::from)
}

/// Absolute filesystem path for a bundled asset, for use with convertFileSrc().
#[tauri::command]
pub fn asset_path(assets: State<'_, AssetRoot>, rel: String) -> CmdResult<String> {
    if rel.contains("..") {
        return Err(AppError { code: "bad_path".into(), message: "invalid asset path".into() });
    }
    let p = assets.0.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
    if !p.exists() {
        return Err(AppError { code: "not_found".into(), message: p.display().to_string() });
    }
    Ok(p.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn app_info() -> CmdResult<Value> {
    Ok(serde_json::json!({
        "name": "DrumCombo",
        "version": env!("CARGO_PKG_VERSION"),
        "phase": "Phase 6",
    }))
}

/// Read a user-chosen file (via native dialog) as raw bytes. Limit 200 MB.
#[tauri::command]
pub fn fs_read_file(path: String) -> CmdResult<Vec<u8>> {
    let p = std::path::PathBuf::from(&path);
    let meta = std::fs::metadata(&p).map_err(|e| AppError {
        code: "file".into(),
        message: format!("{}: {e}", path),
    })?;
    if meta.len() > 200 * 1024 * 1024 {
        return Err(AppError { code: "file_too_large".into(), message: "文件超过 200MB 限制".into() });
    }
    std::fs::read(&p).map_err(|e| AppError { code: "file".into(), message: format!("{}: {e}", path) })
}

/// Default separation export dir: <appdata>/exports
#[tauri::command]
pub fn default_separation_export_dir(app: tauri::AppHandle) -> CmdResult<String> {
    use tauri::Manager;
    Ok(app.path().app_data_dir().expect("data dir").join("exports").display().to_string())
}

/// Copy a local file (separated stem "save as…").
#[tauri::command]
pub fn fs_copy_file(from: String, to: String) -> CmdResult<()> {
    std::fs::copy(&from, &to).map_err(|e| AppError { code: "io".into(), message: format!("{from} -> {to}: {e}") })?;
    Ok(())
}

/// Delete a generated file or work dir (clear buttons). Never used for user originals.
#[tauri::command]
pub fn fs_delete_path(path: String) -> CmdResult<()> {
    let p = std::path::PathBuf::from(&path);
    let r = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
    r.map_err(|e| AppError { code: "io".into(), message: format!("{path}: {e}") })
}

#[tauri::command]
pub fn recent_add(db: State<'_, Db>, path: String, kind: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute(
        "INSERT INTO recent_files(path, kind, opened_at) VALUES(?1, ?2, ?3)
         ON CONFLICT(path) DO UPDATE SET opened_at = excluded.opened_at",
        rusqlite::params![path, kind, chrono::Local::now().to_rfc3339()],
    )?;
    // keep last 30
    conn.execute(
        "DELETE FROM recent_files WHERE path NOT IN (SELECT path FROM recent_files ORDER BY opened_at DESC LIMIT 30)",
        [],
    )?;
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    pub path: String,
    pub kind: String,
    pub opened_at: String,
}

#[tauri::command]
pub fn recent_list(db: State<'_, Db>, kind: Option<String>) -> CmdResult<Vec<RecentFile>> {
    let conn = db.0.lock().unwrap();
    let sql = match &kind {
        Some(_) => "SELECT path, kind, opened_at FROM recent_files WHERE kind=?1 ORDER BY opened_at DESC LIMIT 30",
        None => "SELECT path, kind, opened_at FROM recent_files ORDER BY opened_at DESC LIMIT 30",
    };
    let mut stmt = conn.prepare(sql)?;
    let rows = match &kind {
        Some(k) => stmt.query_map([k.as_str()], map_recent)?,
        None => stmt.query_map([], map_recent)?,
    };
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn map_recent(r: &rusqlite::Row) -> rusqlite::Result<RecentFile> {
    Ok(RecentFile { path: r.get(0)?, kind: r.get(1)?, opened_at: r.get(2)? })
}
