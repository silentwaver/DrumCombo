//! Saved tempo programs (shared by metronome & workbench).

use crate::commands::AppError;
use crate::db::Db;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TempoTask {
    pub id: i64,
    pub name: String,
    pub program: Value,
    pub updated_at: String,
}

#[tauri::command]
pub fn tempo_task_list(db: State<'_, Db>) -> CmdResult<Vec<TempoTask>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn.prepare(
        "SELECT id, name, program, updated_at FROM tempo_tasks ORDER BY updated_at DESC LIMIT 50",
    )?;
    let rows = stmt.query_map([], |r| {
        let prog: String = r.get(2)?;
        Ok(TempoTask {
            id: r.get(0)?,
            name: r.get(1)?,
            program: serde_json::from_str(&prog).unwrap_or(Value::Null),
            updated_at: r.get(3)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn assert_task_name_free(conn: &rusqlite::Connection, name: &str, exclude_id: Option<i64>) -> CmdResult<()> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tempo_tasks WHERE name = ?1 AND id IS NOT ?2",
        rusqlite::params![name, exclude_id],
        |r| r.get(0),
    )?;
    if n > 0 {
        return Err(AppError {
            code: "name_taken".into(),
            message: "同名变速任务已存在，请更换名称".into(),
        });
    }
    Ok(())
}

#[tauri::command]
pub fn tempo_task_save(db: State<'_, Db>, id: Option<i64>, name: String, program: Value) -> CmdResult<i64> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(AppError { code: "bad_name".into(), message: "名称不能为空".into() });
    }
    let conn = db.0.lock().unwrap();
    assert_task_name_free(&conn, &name, id)?;
    let now = chrono::Local::now().to_rfc3339();
    let data = program.to_string();
    if let Some(id) = id {
        conn.execute(
            "UPDATE tempo_tasks SET name=?2, program=?3, updated_at=?4 WHERE id=?1",
            rusqlite::params![id, name, data, now],
        )?;
        Ok(id)
    } else {
        conn.execute(
            "INSERT INTO tempo_tasks(name, program, created_at, updated_at) VALUES(?1, ?2, ?3, ?3)",
            rusqlite::params![name, data, now],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

#[tauri::command]
pub fn tempo_task_rename(db: State<'_, Db>, id: i64, name: String) -> CmdResult<()> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(AppError { code: "bad_name".into(), message: "名称不能为空".into() });
    }
    let conn = db.0.lock().unwrap();
    assert_task_name_free(&conn, &name, Some(id))?;
    conn.execute(
        "UPDATE tempo_tasks SET name=?2, updated_at=?3 WHERE id=?1",
        rusqlite::params![id, name, chrono::Local::now().to_rfc3339()],
    )?;
    Ok(())
}

#[tauri::command]
pub fn tempo_task_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM tempo_tasks WHERE id=?1", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn_with_table() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute(
            "CREATE TABLE tempo_tasks (id INTEGER PRIMARY KEY, name TEXT NOT NULL, program TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
            [],
        )
        .unwrap();
        conn
    }

    #[test]
    fn task_name_must_be_unique() {
        let conn = conn_with_table();
        conn
            .execute(
                "INSERT INTO tempo_tasks(name, program, created_at, updated_at) VALUES('a','{}','t','t')",
                [],
            )
            .unwrap();
        assert!(assert_task_name_free(&conn, "a", None).is_err());
        assert!(assert_task_name_free(&conn, "a", Some(1)).is_ok());
        assert!(assert_task_name_free(&conn, "b", None).is_ok());
    }
}
