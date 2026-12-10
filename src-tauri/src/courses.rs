//! User-managed course tree: categories + items referencing saved scores.

use crate::commands::AppError;
use crate::db::Db;
use serde::Serialize;
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseCategory {
    pub id: i64,
    pub parent_id: Option<i64>,
    pub name: String,
    pub sort: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseItem {
    pub id: i64,
    pub category_id: i64,
    pub title: String,
    pub score_id: i64,
    pub score_title: String,
}

#[tauri::command]
pub fn course_cat_list(db: State<'_, Db>) -> CmdResult<Vec<CourseCategory>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn.prepare("SELECT id, parent_id, name, sort FROM course_categories ORDER BY sort, id")?;
    let rows = stmt.query_map([], |r| Ok(CourseCategory { id: r.get(0)?, parent_id: r.get(1)?, name: r.get(2)?, sort: r.get(3)? }))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

#[tauri::command]
pub fn course_cat_create(db: State<'_, Db>, parent_id: Option<i64>, name: String) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    let now = chrono::Local::now().to_rfc3339();
    let sort: i64 = conn
        .query_row("SELECT COALESCE(MAX(sort),0)+1 FROM course_categories WHERE parent_id IS ?1", [parent_id], |r| r.get(0))
        .unwrap_or(1);
    conn.execute(
        "INSERT INTO course_categories(parent_id, name, sort, created_at) VALUES(?1, ?2, ?3, ?4)",
        rusqlite::params![parent_id, name, sort, now],
    )?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn course_cat_rename(db: State<'_, Db>, id: i64, name: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("UPDATE course_categories SET name=?2 WHERE id=?1", rusqlite::params![id, name])?;
    Ok(())
}

#[tauri::command]
pub fn course_cat_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM course_categories WHERE id=?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn course_item_list(db: State<'_, Db>) -> CmdResult<Vec<CourseItem>> {
    let conn = db.0.lock().unwrap();
    let mut stmt =
        conn.prepare("SELECT i.id, i.category_id, i.title, i.score_id, s.title FROM course_items i JOIN scores s ON s.id = i.score_id ORDER BY i.category_id, i.sort, i.id")?;
    let rows = stmt.query_map([], |r| {
        Ok(CourseItem { id: r.get(0)?, category_id: r.get(1)?, title: r.get(2)?, score_id: r.get(3)?, score_title: r.get(4)? })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

#[tauri::command]
pub fn course_item_add(db: State<'_, Db>, category_id: i64, title: String, score_id: i64) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    let now = chrono::Local::now().to_rfc3339();
    let sort: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort),0)+1 FROM course_items WHERE category_id=?1",
            [category_id],
            |r| r.get(0),
        )
        .unwrap_or(1);
    conn.execute(
        "INSERT INTO course_items(category_id, title, score_id, sort, created_at) VALUES(?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![category_id, title, score_id, sort, now],
    )?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn course_item_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM course_items WHERE id=?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn course_item_rename(db: State<'_, Db>, id: i64, title: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("UPDATE course_items SET title=?2 WHERE id=?1", rusqlite::params![id, title])?;
    Ok(())
}

#[tauri::command]
pub fn course_item_move(db: State<'_, Db>, id: i64, category_id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("UPDATE course_items SET category_id=?2 WHERE id=?1", rusqlite::params![id, category_id])?;
    Ok(())
}
