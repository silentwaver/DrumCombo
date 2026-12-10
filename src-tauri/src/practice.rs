use crate::commands::AppError;
use crate::db::Db;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

#[tauri::command]
pub fn practice_log(
    db: State<'_, Db>,
    kind: String,
    detail: Option<String>,
    bpm: Option<i64>,
    minutes: f64,
) -> CmdResult<i64> {
    if !(0.0..=600.0).contains(&minutes) {
        return Err(AppError { code: "bad_input".into(), message: "minutes out of range".into() });
    }
    let conn = db.0.lock().unwrap();
    let now = chrono::Local::now().to_rfc3339();
    conn.execute(
        "INSERT INTO practice_sessions(kind, detail, bpm, minutes, started_at, ended_at)
         VALUES(?1, ?2, ?3, ?4, ?5, ?5)",
        rusqlite::params![kind, detail, bpm, minutes, now],
    )?;
    Ok(conn.last_insert_rowid())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeEntry {
    pub id: i64,
    pub kind: String,
    pub detail: Option<String>,
    pub bpm: Option<i64>,
    pub minutes: f64,
    pub started_at: String,
}

#[tauri::command]
pub fn practice_list(db: State<'_, Db>, limit: Option<i64>) -> CmdResult<Vec<PracticeEntry>> {
    let conn = db.0.lock().unwrap();
    let limit = limit.unwrap_or(200).clamp(1, 2000);
    let mut stmt = conn.prepare(
        "SELECT id, kind, detail, bpm, minutes, started_at FROM practice_sessions
         ORDER BY id DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |r| {
        Ok(PracticeEntry {
            id: r.get(0)?,
            kind: r.get(1)?,
            detail: r.get(2)?,
            bpm: r.get(3)?,
            minutes: r.get(4)?,
            started_at: r.get(5)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyStat {
    pub date: String,
    pub minutes: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KindStat {
    pub kind: String,
    pub minutes: f64,
    pub sessions: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeStats {
    pub total_minutes: f64,
    pub total_sessions: i64,
    pub by_kind: Vec<KindStat>,
    pub daily_last_30: Vec<DailyStat>,
}

#[tauri::command]
pub fn practice_stats(db: State<'_, Db>) -> CmdResult<PracticeStats> {
    let conn = db.0.lock().unwrap();
    let (total_minutes, total_sessions): (f64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(minutes),0), COUNT(*) FROM practice_sessions",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut stmt = conn.prepare(
        "SELECT kind, COALESCE(SUM(minutes),0), COUNT(*) FROM practice_sessions GROUP BY kind ORDER BY 2 DESC",
    )?;
    let by_kind: Vec<KindStat> = stmt
        .query_map([], |r| Ok(KindStat { kind: r.get(0)?, minutes: r.get(1)?, sessions: r.get(2)? }))?
        .filter_map(|r| r.ok())
        .collect();
    let mut stmt = conn.prepare(
        "SELECT substr(started_at,1,10) d, COALESCE(SUM(minutes),0) FROM practice_sessions
         GROUP BY d ORDER BY d DESC LIMIT 30",
    )?;
    let mut daily: Vec<DailyStat> = stmt
        .query_map([], |r| Ok(DailyStat { date: r.get(0)?, minutes: r.get(1)? }))?
        .filter_map(|r| r.ok())
        .collect();
    daily.reverse();
    Ok(PracticeStats { total_minutes, total_sessions, by_kind, daily_last_30: daily })
}

#[tauri::command]
pub fn practice_clear(db: State<'_, Db>) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM practice_sessions", [])?;
    Ok(())
}

#[tauri::command]
pub fn practice_update(
    db: State<'_, Db>,
    id: i64,
    kind: Option<String>,
    detail: Option<String>,
    bpm: Option<i64>,
    minutes: Option<f64>,
) -> CmdResult<()> {
    if let Some(m) = minutes {
        if !(0.0..=600.0).contains(&m) {
            return Err(AppError { code: "bad_input".into(), message: "minutes out of range".into() });
        }
    }
    let conn = db.0.lock().unwrap();
    conn.execute(
        "UPDATE practice_sessions SET
           kind = COALESCE(?2, kind),
           detail = COALESCE(?3, detail),
           bpm = COALESCE(?4, bpm),
           minutes = COALESCE(?5, minutes)
         WHERE id = ?1",
        rusqlite::params![id, kind, detail, bpm, minutes],
    )?;
    Ok(())
}

#[tauri::command]
pub fn practice_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    conn.execute("DELETE FROM practice_sessions WHERE id = ?1", [id])?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionProgress {
    pub section_id: String,
    pub status: String,
    pub best_bpm: Option<i64>,
    pub plays: i64,
}

#[tauri::command]
pub fn progress_set(
    db: State<'_, Db>,
    section_id: String,
    status: String,
    best_bpm: Option<i64>,
) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    let now = chrono::Local::now().to_rfc3339();
    conn.execute(
        "INSERT INTO course_progress(section_id, status, best_bpm, plays, updated_at)
         VALUES(?1, ?2, ?3, 1, ?4)
         ON CONFLICT(section_id) DO UPDATE SET
           status = excluded.status,
           best_bpm = MAX(COALESCE(course_progress.best_bpm, 0), COALESCE(excluded.best_bpm, 0)),
           plays = course_progress.plays + 1,
           updated_at = excluded.updated_at",
        rusqlite::params![section_id, status, best_bpm, now],
    )?;
    Ok(())
}

#[tauri::command]
pub fn progress_list(db: State<'_, Db>) -> CmdResult<Vec<SectionProgress>> {
    let conn = db.0.lock().unwrap();
    let mut stmt =
        conn.prepare("SELECT section_id, status, best_bpm, plays FROM course_progress")?;
    let rows = stmt.query_map([], |r| {
        Ok(SectionProgress { section_id: r.get(0)?, status: r.get(1)?, best_bpm: r.get(2)?, plays: r.get(3)? })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

#[tauri::command]
pub fn backup_export(db: State<'_, Db>) -> CmdResult<Value> {
    let conn = db.0.lock().unwrap();
    let tables = [
        "settings",
        "scores",
        "practice_sessions",
        "course_progress",
        "favorites",
        "recent_files",
        "audio_analyses",
        "metronome_presets",
    ];
    let mut bundle = serde_json::Map::new();
    bundle.insert("schemaVersion".into(), json!(1));
    bundle.insert("appVersion".into(), json!(env!("CARGO_PKG_VERSION")));
    bundle.insert("exportedAt".into(), json!(chrono::Local::now().to_rfc3339()));
    for t in tables {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {t}"))?;
        let col_count = stmt.column_count();
        let names: Vec<String> = (0..col_count).map(|i| stmt.column_name(i).unwrap_or("?").to_string()).collect();
        let rows = stmt.query_map([], |row| {
            let mut m = serde_json::Map::new();
            for i in 0..col_count {
                let v: rusqlite::types::Value = row.get(i)?;
                let jv = match v {
                    rusqlite::types::Value::Null => Value::Null,
                    rusqlite::types::Value::Integer(n) => json!(n),
                    rusqlite::types::Value::Real(x) => json!(x),
                    rusqlite::types::Value::Text(s) => json!(s),
                    rusqlite::types::Value::Blob(b) => json!(b.iter().map(|x| *x).collect::<Vec<_>>()),
                };
                m.insert(names[i].clone(), jv);
            }
            Ok(Value::Object(m))
        })?;
        let mut arr = Vec::new();
        for r in rows {
            arr.push(r?);
        }
        bundle.insert(t.into(), Value::Array(arr));
    }
    Ok(Value::Object(bundle))
}

#[tauri::command]
pub fn backup_import(db: State<'_, Db>, bundle: Value) -> CmdResult<Value> {
    let version = bundle.get("schemaVersion").and_then(|v| v.as_i64()).unwrap_or(-1);
    if version > 1 {
        return Err(AppError {
            code: "bad_backup".into(),
            message: format!("备份 schemaVersion={version} 高于当前应用支持的版本 1，请先升级应用"),
        });
    }
    if version < 1 {
        return Err(AppError {
            code: "bad_backup".into(),
            message: format!("不支持的备份 schemaVersion: {version}"),
        });
    }
    // v1 -> v1: no transform needed; future versions add migration arms here
    let conn = db.0.lock().unwrap();
    let tables = [
        "settings",
        "scores",
        "practice_sessions",
        "course_progress",
        "favorites",
        "recent_files",
        "audio_analyses",
        "metronome_presets",
    ];
    let mut imported = serde_json::Map::new();
    let tx = conn.unchecked_transaction()?;
    for t in tables {
        let Some(rows) = bundle.get(t).and_then(|v| v.as_array()) else { continue };
        tx.execute(&format!("DELETE FROM {t}"), [])?;
        let mut count = 0i64;
        for row in rows {
            let Some(obj) = row.as_object() else { continue };
            let cols: Vec<&String> = obj.keys().collect();
            let sql = format!(
                "INSERT INTO {t}({}) VALUES({})",
                cols.iter().map(|c| c.as_str()).collect::<Vec<_>>().join(","),
                cols.iter().map(|_| "?").collect::<Vec<_>>().join(",")
            );
            let params: Vec<Value> = cols.iter().map(|c| obj.get(*c).cloned().unwrap_or(Value::Null)).collect();
            let refs: Vec<rusqlite::types::Value> = params
                .iter()
                .map(|v| match v {
                    Value::Null => rusqlite::types::Value::Null,
                    Value::Number(n) => {
                        if let Some(i) = n.as_i64() {
                            rusqlite::types::Value::Integer(i)
                        } else {
                            rusqlite::types::Value::Real(n.as_f64().unwrap_or(0.0))
                        }
                    }
                    Value::String(s) => rusqlite::types::Value::Text(s.clone()),
                    Value::Array(a) => rusqlite::types::Value::Blob(
                        a.iter().filter_map(|x| x.as_u64()).map(|x| x as u8).collect(),
                    ),
                    _ => rusqlite::types::Value::Text(v.to_string()),
                })
                .collect();
            let refs_borrow: Vec<&dyn rusqlite::types::ToSql> =
                refs.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
            tx.execute(&sql, refs_borrow.as_slice())?;
            count += 1;
        }
        imported.insert(t.into(), json!(count));
    }
    tx.commit()?;
    log::info!("backup imported: {imported:?}");
    Ok(Value::Object(imported))
}
