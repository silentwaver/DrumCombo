//! AI coach conversation sessions (local SQLite persistence).

use crate::commands::AppError;
use crate::db::Db;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMeta {
    pub id: i64,
    pub title: String,
    pub updated_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChat {
    pub id: i64,
    pub title: String,
    pub messages: Value,
    pub updated_at: String,
}

#[tauri::command]
pub fn ai_chat_list(db: State<'_, Db>) -> CmdResult<Vec<AiChatMeta>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn.prepare("SELECT id, title, updated_at FROM ai_chats ORDER BY updated_at DESC LIMIT 50")?;
    let rows = stmt.query_map([], |r| Ok(AiChatMeta { id: r.get(0)?, title: r.get(1)?, updated_at: r.get(2)? }))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

#[tauri::command]
pub fn ai_chat_load(db: State<'_, Db>, id: i64) -> CmdResult<AiChat> {
    let conn = db.0.lock().unwrap();
    let (title, messages, updated_at): (String, String, String) = conn.query_row(
        "SELECT title, messages, updated_at FROM ai_chats WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let messages: Value = serde_json::from_str(&messages).unwrap_or_else(|_| serde_json::json!([]));
    Ok(AiChat { id, title, messages, updated_at })
}

/// Create (id=None) or update a session. Returns the id.
#[tauri::command]
pub fn ai_chat_save(db: State<'_, Db>, id: Option<i64>, title: String, messages: Value) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    let now = chrono::Local::now().to_rfc3339();
    let data = messages.to_string();
    if let Some(id) = id {
        conn.execute(
            "UPDATE ai_chats SET title=?2, messages=?3, updated_at=?4 WHERE id=?1",
            rusqlite::params![id, title, data, now],
        )?;
        Ok(id)
    } else {
        conn.execute(
            "INSERT INTO ai_chats(title, messages, created_at, updated_at) VALUES(?1, ?2, ?3, ?3)",
            rusqlite::params![title, data, now],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

#[tauri::command]
pub fn ai_chat_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM ai_chats WHERE id=?1", [id])?;
    Ok(())
}
