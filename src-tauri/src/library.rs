//! Score library: nested folders + items; recent-opened list; score metadata.

use crate::commands::AppError;
use crate::db::Db;
use serde::Serialize;
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibFolder {
    pub id: i64,
    pub parent_id: Option<i64>,
    pub name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibItem {
    pub id: i64,
    pub folder_id: Option<i64>,
    pub title: String,
    pub score_id: i64,
    pub meta: String,
}

/// same-folder folder-name uniqueness
fn assert_name_free(
    conn: &rusqlite::Connection,
    parent_id: Option<i64>,
    name: &str,
    exclude_id: Option<i64>,
) -> CmdResult<()> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM library_folders WHERE parent_id IS ?1 AND name = ?2 AND id IS NOT ?3",
        rusqlite::params![parent_id, name, exclude_id],
        |r| r.get(0),
    )?;
    if n > 0 {
        return Err(AppError { code: "name_exists".into(), message: format!("same-name folder already exists: {name}") });
    }
    Ok(())
}

/// same-folder score-title uniqueness (also blocks adding the same score twice)
fn assert_item_name_free(
    conn: &rusqlite::Connection,
    folder_id: Option<i64>,
    title: &str,
    score_id: i64,
    exclude_item_id: Option<i64>,
) -> CmdResult<()> {
    let dup_score: i64 = conn.query_row(
        "SELECT COUNT(*) FROM library_items WHERE folder_id IS ?1 AND score_id = ?2 AND id IS NOT ?3",
        rusqlite::params![folder_id, score_id, exclude_item_id],
        |r| r.get(0),
    )?;
    if dup_score > 0 {
        return Err(AppError { code: "name_exists".into(), message: "this score already exists in the target folder".into() });
    }
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM library_items i JOIN scores s ON s.id=i.score_id
         WHERE i.folder_id IS ?1 AND s.title = ?2 AND i.id IS NOT ?3",
        rusqlite::params![folder_id, title, exclude_item_id],
        |r| r.get(0),
    )?;
    if n > 0 {
        return Err(AppError { code: "name_exists".into(), message: format!("same-name score already exists in the target folder: {title}") });
    }
    Ok(())
}

#[tauri::command]
pub fn lib_folder_list(db: State<'_, Db>) -> CmdResult<Vec<LibFolder>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn.prepare("SELECT id, parent_id, name FROM library_folders ORDER BY sort, id")?;
    let rows = stmt.query_map([], |r| Ok(LibFolder { id: r.get(0)?, parent_id: r.get(1)?, name: r.get(2)? }))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

#[tauri::command]
pub fn lib_folder_create(db: State<'_, Db>, parent_id: Option<i64>, name: String) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    assert_name_free(&conn, parent_id, &name, None)?;
    let now = chrono::Local::now().to_rfc3339();
    let sort: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort),0)+1 FROM library_folders WHERE parent_id IS ?1",
            [parent_id],
            |r| r.get(0),
        )
        .unwrap_or(1);
    conn.execute(
        "INSERT INTO library_folders(parent_id, name, sort, created_at) VALUES(?1, ?2, ?3, ?4)",
        rusqlite::params![parent_id, name, sort, now],
    )?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn lib_folder_rename(db: State<'_, Db>, id: i64, name: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    let parent: Option<i64> = conn.query_row("SELECT parent_id FROM library_folders WHERE id=?1", [id], |r| r.get(0))?;
    assert_name_free(&conn, parent, &name, Some(id))?;
    conn.execute("UPDATE library_folders SET name=?2 WHERE id=?1", rusqlite::params![id, name])?;
    Ok(())
}

#[tauri::command]
pub fn lib_folder_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM library_folders WHERE id=?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn lib_item_list(db: State<'_, Db>) -> CmdResult<Vec<LibItem>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn.prepare(
        "SELECT i.id, i.folder_id, s.title, i.score_id, COALESCE(s.meta,'{}')
         FROM library_items i JOIN scores s ON s.id = i.score_id
         ORDER BY i.folder_id, i.sort, i.id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(LibItem { id: r.get(0)?, folder_id: r.get(1)?, title: r.get(2)?, score_id: r.get(3)?, meta: r.get(4)? })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

#[tauri::command]
pub fn lib_item_add(db: State<'_, Db>, folder_id: Option<i64>, title: String, score_id: i64) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    assert_item_name_free(&conn, folder_id, &title, score_id, None)?;
    let now = chrono::Local::now().to_rfc3339();
    let sort: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort),0)+1 FROM library_items WHERE folder_id IS ?1",
            [folder_id],
            |r| r.get(0),
        )
        .unwrap_or(1);
    conn.execute(
        "INSERT INTO library_items(folder_id, title, score_id, sort, created_at) VALUES(?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![folder_id, title, score_id, sort, now],
    )?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn lib_item_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM library_items WHERE id=?1", [id])?;
    Ok(())
}

/// Move a library item into another folder (None = remove from folders; the score
/// itself always remains visible at library root).
#[tauri::command]
pub fn lib_item_move(db: State<'_, Db>, id: i64, folder_id: Option<i64>) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    let (score_id, title): (i64, String) = conn.query_row(
        "SELECT i.score_id, s.title FROM library_items i JOIN scores s ON s.id=i.score_id WHERE i.id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    assert_item_name_free(&conn, folder_id, &title, score_id, Some(id))?;
    conn.execute("UPDATE library_items SET folder_id=?2 WHERE id=?1", rusqlite::params![id, folder_id])?;
    Ok(())
}

// ---- recent opened (cap 10) ----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentScore {
    pub id: i64,
    pub kind: String,
    pub score_id: Option<i64>,
    pub course_ref: Option<String>,
    pub title: String,
    pub query: Option<String>,
    pub opened_at: String,
}

#[tauri::command]
pub fn recent_score_add(
    db: State<'_, Db>,
    kind: String,
    score_id: Option<i64>,
    course_ref: Option<String>,
    title: String,
    query: Option<String>,
) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    let now = chrono::Local::now().to_rfc3339();
    // dedupe: same score/course replaces old row
    match (kind.as_str(), score_id, course_ref.as_deref()) {
        ("score", Some(sid), _) => conn.execute("DELETE FROM recent_scores WHERE kind='score' AND score_id=?1", [sid])?,
        ("course", _, Some(cr)) => conn.execute("DELETE FROM recent_scores WHERE kind='course' AND course_ref=?1", [cr])?,
        _ => 0,
    };
    conn.execute(
        "INSERT INTO recent_scores(kind, score_id, course_ref, title, query, opened_at) VALUES(?1,?2,?3,?4,?5,?6)",
        rusqlite::params![kind, score_id, course_ref, title, query, now],
    )?;
    conn.execute(
        "DELETE FROM recent_scores WHERE id NOT IN (SELECT id FROM recent_scores ORDER BY opened_at DESC LIMIT 10)",
        [],
    )?;
    Ok(())
}

#[tauri::command]
pub fn recent_score_list(db: State<'_, Db>) -> CmdResult<Vec<RecentScore>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn.prepare(
        "SELECT id, kind, score_id, course_ref, title, query, opened_at FROM recent_scores ORDER BY opened_at DESC LIMIT 10",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(RecentScore {
            id: r.get(0)?,
            kind: r.get(1)?,
            score_id: r.get(2)?,
            course_ref: r.get(3)?,
            title: r.get(4)?,
            query: r.get(5)?,
            opened_at: r.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

// ---- score metadata ----

#[tauri::command]
pub fn score_set_meta(db: State<'_, Db>, id: i64, meta: String) -> CmdResult<()> {
    // validate JSON
    serde_json::from_str::<serde_json::Value>(&meta).map_err(|e| AppError {
        code: "bad_meta".into(),
        message: e.to_string(),
    })?;
    let conn = db.0.lock().unwrap();
    conn.execute("UPDATE scores SET meta=?2 WHERE id=?1", rusqlite::params![id, meta])?;
    Ok(())
}

#[tauri::command]
pub fn recent_score_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM recent_scores WHERE id=?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn recent_file_delete(db: State<'_, Db>, path: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM recent_files WHERE path=?1", rusqlite::params![path])?;
    Ok(())
}

#[tauri::command]
pub fn file_exists(path: String) -> CmdResult<bool> {
    Ok(std::path::Path::new(&path).exists())
}
