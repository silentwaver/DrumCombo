use super::{parse_score_query, to_score_query, DrumScore};
use crate::commands::AppError;
use crate::db::Db;
use serde::Serialize;
use serde_json::Value;
use tauri::{Manager, State};

type CmdResult<T> = Result<T, AppError>;

#[tauri::command]
pub fn score_parse(query: String) -> CmdResult<Value> {
    let score = parse_score_query(&query).map_err(|e| AppError {
        code: "score_parse".into(),
        message: e.to_string(),
    })?;
    serde_json::to_value(score).map_err(|e| AppError { code: "serialize".into(), message: e.to_string() })
}

#[tauri::command]
pub fn score_to_query(score: Value) -> CmdResult<String> {
    let s: DrumScore = serde_json::from_value(score).map_err(|e| AppError {
        code: "score_bad".into(),
        message: e.to_string(),
    })?;
    Ok(to_score_query(&s))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreMeta {
    pub id: i64,
    pub title: String,
    pub source: String,
    pub course_ref: Option<String>,
    pub updated_at: String,
}

#[tauri::command]
pub fn score_save(
    db: State<'_, Db>,
    id: Option<i64>,
    title: String,
    score: Value,
    course_ref: Option<String>,
) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    let now = chrono::Local::now().to_rfc3339();
    let data = score.to_string();
    let meta = score
        .get("meta")
        .map(|m| m.to_string())
        .unwrap_or_else(|| "{}".to_string());
    if let Some(id) = id {
        conn.execute(
            "UPDATE scores SET title=?2, data=?3, updated_at=?4, meta=?5 WHERE id=?1",
            rusqlite::params![id, title, data, now, meta],
        )?;
        Ok(id)
    } else {
        conn.execute(
            "INSERT INTO scores(title, data, source, course_ref, created_at, updated_at, meta)
             VALUES(?1, ?2, 'user', ?3, ?4, ?4, ?5)",
            rusqlite::params![title, data, course_ref, now, meta],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

#[tauri::command]
pub fn score_list(db: State<'_, Db>) -> CmdResult<Vec<ScoreMeta>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn.prepare(
        "SELECT id, title, source, course_ref, updated_at FROM scores ORDER BY updated_at DESC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(ScoreMeta {
            id: r.get(0)?,
            title: r.get(1)?,
            source: r.get(2)?,
            course_ref: r.get(3)?,
            updated_at: r.get(4)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

#[tauri::command]
pub fn score_load(db: State<'_, Db>, id: i64) -> CmdResult<Value> {
    let conn = db.0.lock().unwrap();
    let (title, data, meta): (String, String, String) = conn.query_row(
        "SELECT title, data, meta FROM scores WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let mut score: Value = serde_json::from_str(&data).map_err(|e| AppError {
        code: "score_corrupt".into(),
        message: e.to_string(),
    })?;
    score["id"] = serde_json::json!(id);
    score["title"] = serde_json::json!(title);
    score["meta"] = serde_json::from_str(&meta).unwrap_or_else(|_| serde_json::json!({}));
    Ok(score)
}

/// Export a DrumScore (by DB id or inline JSON) as Standard MIDI File bytes.
#[tauri::command]
pub fn score_export_midi(db: State<'_, Db>, id: Option<i64>, score: Option<Value>) -> CmdResult<Vec<u8>> {
    let parsed: super::DrumScore = match (id, score) {
        (Some(id), _) => {
            let conn = db.0.lock().unwrap();
            let data: String = conn
                .query_row("SELECT data FROM scores WHERE id=?1", [id], |r| r.get(0))
                .map_err(|e| AppError { code: "db".into(), message: e.to_string() })?;
            serde_json::from_str(&data).map_err(|e| AppError { code: "score_corrupt".into(), message: e.to_string() })?
        }
        (_, Some(v)) => serde_json::from_value(v).map_err(|e| AppError { code: "score_bad".into(), message: e.to_string() })?,
        _ => return Err(AppError { code: "bad_input".into(), message: "id or score required".into() }),
    };
    Ok(super::midi_export::to_midi(&parsed))
}

#[tauri::command]
pub fn score_rename(db: State<'_, Db>, id: i64, title: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    // uniqueness: at root (unfiled scores) and inside every folder holding this score
    let folders: Vec<Option<i64>> = {
        let mut stmt = conn
            .prepare("SELECT folder_id FROM library_items WHERE score_id=?1")
            .map_err(|e| AppError { code: "db".into(), message: e.to_string() })?;
        let rows = stmt
            .query_map([id], |r| r.get(0))
            .map_err(|e| AppError { code: "db".into(), message: e.to_string() })?;
        rows.filter_map(|r| r.ok()).collect()
    };
    let mut scopes: Vec<Option<i64>> = folders;
    if scopes.is_empty() {
        scopes.push(None); // root scope
    }
    for scope in scopes {
        let n: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM scores s
                 WHERE s.title = ?1 AND s.id != ?2
                   AND (?3 IS NULL
                        AND NOT EXISTS (SELECT 1 FROM library_items li WHERE li.score_id = s.id)
                        OR EXISTS (SELECT 1 FROM library_items li WHERE li.score_id = s.id AND li.folder_id IS ?3))",
                rusqlite::params![title, id, scope],
                |r| r.get(0),
            )
            .map_err(|e| AppError { code: "db".into(), message: e.to_string() })?;
        if n > 0 {
            return Err(AppError {
                code: "name_exists".into(),
                message: format!("同名鼓谱已存在：{title}"),
            });
        }
    }
    let now = chrono::Local::now().to_rfc3339();
    conn.execute("UPDATE scores SET title=?2, updated_at=?3 WHERE id=?1", rusqlite::params![id, title, now])?;
    Ok(())
}

/// Write MIDI export into a directory (created if missing). Returns the file path.
#[tauri::command]
pub fn score_export_midi_to_file(db: State<'_, Db>, id: i64, dir: String) -> CmdResult<String> {
    let bytes = score_export_midi(db.clone(), Some(id), None)?;
    let title: String = {
        let conn = db.0.lock().unwrap();
        conn.query_row("SELECT title FROM scores WHERE id=?1", [id], |r| r.get(0))
            .map_err(|e| AppError { code: "db".into(), message: e.to_string() })?
    };
    let safe: String = title
        .chars()
        .map(|c| if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    let dir = std::path::PathBuf::from(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| AppError { code: "io".into(), message: format!("{}: {e}", dir.display()) })?;
    let path = dir.join(format!("{safe}.mid"));
    std::fs::write(&path, &bytes)
        .map_err(|e| AppError { code: "io".into(), message: format!("{}: {e}", path.display()) })?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn default_midi_export_dir(app: tauri::AppHandle) -> CmdResult<String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError { code: "path".into(), message: e.to_string() })?
        .join("drumsheet")
        .join("midi");
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn score_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM scores WHERE id=?1", [id])?;
    Ok(())
}

/// Import a Standard MIDI File (MuseScore/DAW export) as DrumScore.
#[tauri::command]
pub fn score_import_midi(path: String, resolution: Option<u32>) -> CmdResult<Value> {
    let score = super::midi_import::parse_midi_file(
        std::path::Path::new(&path),
        resolution.unwrap_or(4).clamp(1, 32),
    )
    .map_err(|e| AppError { code: "midi_import".into(), message: format!("{e:#}") })?;
    serde_json::to_value(score).map_err(|e| AppError { code: "serialize".into(), message: e.to_string() })
}
