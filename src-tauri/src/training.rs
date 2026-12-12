//! Training plans and the training calendar.
//!
//! Plans reference scores from the existing library. Every training parameter
//! (target/start BPM, minutes, repeats, note) lives on the plan item or on the
//! calendar task, never on the score body, so the same DrumScore can be used by
//! any number of plans with different goals. Calendar tasks are snapshots: they
//! keep plan_id / plan_item_id only as provenance, therefore editing a plan
//! never rewrites an already scheduled day and editing a task never touches the
//! plan it came from.

use crate::commands::AppError;
use crate::db::Db;
use chrono::NaiveDate;
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

pub const PLAN_KINDS: [&str; 4] = ["technique", "song", "mixed", "custom"];
pub const PLAN_STATUSES: [&str; 4] = ["active", "paused", "done", "archived"];
pub const TASK_STATUSES: [&str; 5] = ["pending", "doing", "done", "partial", "skipped"];

fn bad(code: &str, message: impl Into<String>) -> AppError {
    AppError { code: code.into(), message: message.into() }
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

fn parse_date(s: &str) -> CmdResult<NaiveDate> {
    // strict YYYY-MM-DD: chrono also accepts "2026-1-1", but dates are compared
    // as strings in range queries, so a non-padded form would sort wrong
    if s.len() != 10 || s.as_bytes()[4] != b'-' || s.as_bytes()[7] != b'-' {
        return Err(bad("bad_date", format!("日期格式必须是 YYYY-MM-DD：{s}")));
    }
    NaiveDate::parse_from_str(s, "%Y-%m-%d")
        .map_err(|_| bad("bad_date", format!("日期格式必须是 YYYY-MM-DD：{s}")))
}

fn check_dates(start: &Option<String>, end: &Option<String>) -> CmdResult<()> {
    if let Some(s) = start {
        parse_date(s)?;
    }
    if let Some(e) = end {
        parse_date(e)?;
    }
    if let (Some(s), Some(e)) = (start, end) {
        if e < s {
            return Err(bad("bad_range", "结束日期不能早于开始日期"));
        }
    }
    Ok(())
}

fn check_bpm(v: Option<i64>, label: &str) -> CmdResult<()> {
    if let Some(n) = v {
        if !(20..=400).contains(&n) {
            return Err(bad("bad_input", format!("{label}需在 20–400 之间")));
        }
    }
    Ok(())
}

fn check_minutes(v: Option<f64>) -> CmdResult<()> {
    if let Some(m) = v {
        if !(0.0..=600.0).contains(&m) {
            return Err(bad("bad_input", "训练时长需在 0–600 分钟之间"));
        }
    }
    Ok(())
}

fn check_repeats(v: Option<i64>) -> CmdResult<()> {
    if let Some(n) = v {
        if !(0..=9999).contains(&n) {
            return Err(bad("bad_input", "重复次数需在 0–9999 之间"));
        }
    }
    Ok(())
}

fn check_params(
    target_bpm: Option<i64>,
    start_bpm: Option<i64>,
    minutes: Option<f64>,
    repeats: Option<i64>,
) -> CmdResult<()> {
    check_bpm(target_bpm, "目标 BPM ")?;
    check_bpm(start_bpm, "起始 BPM ")?;
    check_minutes(minutes)?;
    check_repeats(repeats)?;
    Ok(())
}

fn opt_i64(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(|x| x.as_i64())
}

fn opt_f64(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(|x| x.as_f64())
}

fn opt_string(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).map(|s| s.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanMeta {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub status: String,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub score_count: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    pub id: i64,
    pub plan_id: i64,
    pub score_id: i64,
    pub sort: i64,
    pub title: String,
    pub score_updated_at: String,
    pub target_bpm: Option<i64>,
    pub start_bpm: Option<i64>,
    pub minutes: Option<f64>,
    pub repeats: Option<i64>,
    pub note: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanDetail {
    #[serde(flatten)]
    pub plan: PlanMeta,
    pub items: Vec<PlanItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: i64,
    pub date: String,
    pub sort: i64,
    pub plan_id: Option<i64>,
    pub plan_name: Option<String>,
    pub plan_item_id: Option<i64>,
    pub score_id: i64,
    pub title: String,
    pub target_bpm: Option<i64>,
    pub start_bpm: Option<i64>,
    pub minutes: Option<f64>,
    pub repeats: Option<i64>,
    pub note: String,
    pub status: String,
    pub achieved_bpm: Option<i64>,
    pub done_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

const PLAN_SELECT: &str = "SELECT p.id, p.name, p.description, p.kind, p.status, p.start_date, p.end_date,
        p.created_at, p.updated_at,
        (SELECT COUNT(*) FROM training_plan_items i WHERE i.plan_id = p.id)
   FROM training_plans p";

fn map_plan(r: &rusqlite::Row) -> rusqlite::Result<PlanMeta> {
    Ok(PlanMeta {
        id: r.get(0)?,
        name: r.get(1)?,
        description: r.get(2)?,
        kind: r.get(3)?,
        status: r.get(4)?,
        start_date: r.get(5)?,
        end_date: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        score_count: r.get(9)?,
    })
}

fn plan_row(conn: &Connection, id: i64) -> CmdResult<PlanMeta> {
    conn.query_row(&format!("{PLAN_SELECT} WHERE p.id = ?1"), [id], map_plan)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => bad("not_found", format!("训练计划不存在：{id}")),
            other => bad("db", other.to_string()),
        })
}

fn plan_items(conn: &Connection, plan_id: i64) -> CmdResult<Vec<PlanItem>> {
    let mut stmt = conn
        .prepare(
            "SELECT i.id, i.plan_id, i.score_id, i.sort, s.title, s.updated_at,
                    i.target_bpm, i.start_bpm, i.minutes, i.repeats, i.note
               FROM training_plan_items i JOIN scores s ON s.id = i.score_id
              WHERE i.plan_id = ?1 ORDER BY i.sort, i.id",
        )
        .map_err(|e| bad("db", e.to_string()))?;
    let rows = stmt
        .query_map([plan_id], |r| {
            Ok(PlanItem {
                id: r.get(0)?,
                plan_id: r.get(1)?,
                score_id: r.get(2)?,
                sort: r.get(3)?,
                title: r.get(4)?,
                score_updated_at: r.get(5)?,
                target_bpm: r.get(6)?,
                start_bpm: r.get(7)?,
                minutes: r.get(8)?,
                repeats: r.get(9)?,
                note: r.get(10)?,
            })
        })
        .map_err(|e| bad("db", e.to_string()))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| bad("db", e.to_string()))?);
    }
    Ok(out)
}

fn unique_plan_name(conn: &Connection, base: &str) -> CmdResult<String> {
    let taken = |n: &str| -> CmdResult<bool> {
        let c: i64 = conn
            .query_row("SELECT COUNT(*) FROM training_plans WHERE name = ?1", [n], |r| r.get(0))
            .map_err(|e| bad("db", e.to_string()))?;
        Ok(c > 0)
    };
    if !taken(base)? {
        return Ok(base.to_string());
    }
    for i in 0..2000 {
        let candidate = if i == 0 { format!("{base} 副本") } else { format!("{base} 副本{}", i + 1) };
        if !taken(&candidate)? {
            return Ok(candidate);
        }
    }
    Err(bad("name_taken", format!("无法为「{base}」生成不重复的名称")))
}

fn score_exists(conn: &Connection, score_id: i64) -> CmdResult<()> {
    let n: i64 = conn
        .query_row("SELECT COUNT(*) FROM scores WHERE id = ?1", [score_id], |r| r.get(0))
        .map_err(|e| bad("db", e.to_string()))?;
    if n == 0 {
        return Err(bad("not_found", format!("鼓谱不存在：{score_id}")));
    }
    Ok(())
}

fn touch_plan(conn: &Connection, plan_id: i64) -> CmdResult<()> {
    conn.execute("UPDATE training_plans SET updated_at = ?2 WHERE id = ?1", params![plan_id, now()])
        .map_err(|e| bad("db", e.to_string()))?;
    Ok(())
}

fn next_sort(conn: &Connection, sql: &str, key: &str) -> CmdResult<i64> {
    let n: i64 = conn
        .query_row(sql, [key], |r| r.get(0))
        .map_err(|e| bad("db", e.to_string()))?;
    Ok(n)
}

// ---------------------------------------------------------------- plans

fn plan_list_inner(conn: &Connection) -> CmdResult<Vec<PlanMeta>> {
    let mut stmt = conn
        .prepare(&format!("{PLAN_SELECT} ORDER BY p.updated_at DESC, p.id DESC"))
        .map_err(|e| bad("db", e.to_string()))?;
    let rows = stmt.query_map([], map_plan).map_err(|e| bad("db", e.to_string()))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| bad("db", e.to_string()))?);
    }
    Ok(out)
}

#[tauri::command]
pub fn plan_list(db: State<'_, Db>) -> CmdResult<Vec<PlanMeta>> {
    let conn = db.0.lock().unwrap();
    plan_list_inner(&conn)
}

fn plan_get_inner(conn: &Connection, id: i64) -> CmdResult<PlanDetail> {
    let plan = plan_row(conn, id)?;
    let items = plan_items(conn, id)?;
    Ok(PlanDetail { plan, items })
}

#[tauri::command]
pub fn plan_get(db: State<'_, Db>, id: i64) -> CmdResult<PlanDetail> {
    let conn = db.0.lock().unwrap();
    plan_get_inner(&conn, id)
}

#[allow(clippy::too_many_arguments)]
fn plan_save_inner(
    conn: &Connection,
    id: Option<i64>,
    name: String,
    description: Option<String>,
    kind: Option<String>,
    status: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
) -> CmdResult<i64> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(bad("bad_input", "计划名称不能为空"));
    }
    if let Some(k) = &kind {
        if !PLAN_KINDS.contains(&k.as_str()) {
            return Err(bad("bad_kind", format!("计划类型必须是 {}", PLAN_KINDS.join(" / "))));
        }
    }
    if let Some(s) = &status {
        if !PLAN_STATUSES.contains(&s.as_str()) {
            return Err(bad("bad_status", format!("计划状态必须是 {}", PLAN_STATUSES.join(" / "))));
        }
    }
    check_dates(&start_date, &end_date)?;
    let dup: i64 = match id {
        Some(pid) => conn
            .query_row("SELECT COUNT(*) FROM training_plans WHERE name = ?1 AND id != ?2", params![name, pid], |r| r.get(0))
            .map_err(|e| bad("db", e.to_string()))?,
        None => conn
            .query_row("SELECT COUNT(*) FROM training_plans WHERE name = ?1", params![name], |r| r.get(0))
            .map_err(|e| bad("db", e.to_string()))?,
    };
    if dup > 0 {
        return Err(bad("name_exists", format!("同名训练计划已存在：{name}")));
    }
    let ts = now();
    let desc = description.unwrap_or_default();
    if let Some(pid) = id {
        conn.execute(
            "UPDATE training_plans SET name=?2, description=?3, kind=COALESCE(?4,kind),
                    status=COALESCE(?5,status), start_date=?6, end_date=?7, updated_at=?8
              WHERE id=?1",
            params![pid, name, desc, kind, status, start_date, end_date, ts],
        )
        .map_err(|e| bad("db", e.to_string()))?;
        if conn.changes() == 0 {
            return Err(bad("not_found", format!("训练计划不存在：{pid}")));
        }
        Ok(pid)
    } else {
        conn.execute(
            "INSERT INTO training_plans(name, description, kind, status, start_date, end_date, created_at, updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?7)",
            params![
                name,
                desc,
                kind.unwrap_or_else(|| "custom".into()),
                status.unwrap_or_else(|| "active".into()),
                start_date,
                end_date,
                ts
            ],
        )
        .map_err(|e| bad("db", e.to_string()))?;
        Ok(conn.last_insert_rowid())
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn plan_save(
    db: State<'_, Db>,
    id: Option<i64>,
    name: String,
    description: Option<String>,
    kind: Option<String>,
    status: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    plan_save_inner(&conn, id, name, description, kind, status, start_date, end_date)
}

fn plan_duplicate_inner(conn: &Connection, id: i64, name: Option<String>) -> CmdResult<i64> {
    let src = plan_row(conn, id)?;
    let base = name
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| src.name.clone());
    let name = unique_plan_name(conn, &base)?;
    let ts = now();
    // a copy starts fresh: status is reset, dates and params are kept
    conn.execute(
        "INSERT INTO training_plans(name, description, kind, status, start_date, end_date, created_at, updated_at)
         VALUES(?1,?2,?3,'active',?4,?5,?6,?6)",
        params![name, src.description, src.kind, src.start_date, src.end_date, ts],
    )
    .map_err(|e| bad("db", e.to_string()))?;
    let new_id = conn.last_insert_rowid();
    for it in plan_items(conn, id)? {
        conn.execute(
            "INSERT INTO training_plan_items(plan_id, score_id, sort, target_bpm, start_bpm, minutes, repeats, note, created_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![new_id, it.score_id, it.sort, it.target_bpm, it.start_bpm, it.minutes, it.repeats, it.note, ts],
        )
        .map_err(|e| bad("db", e.to_string()))?;
    }
    Ok(new_id)
}

#[tauri::command]
pub fn plan_duplicate(db: State<'_, Db>, id: i64, name: Option<String>) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    plan_duplicate_inner(&conn, id, name)
}

fn plan_delete_inner(conn: &Connection, id: i64) -> CmdResult<()> {
    let n = conn
        .execute("DELETE FROM training_plans WHERE id = ?1", [id])
        .map_err(|e| bad("db", e.to_string()))?;
    if n == 0 {
        return Err(bad("not_found", format!("训练计划不存在：{id}")));
    }
    Ok(())
}

#[tauri::command]
pub fn plan_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    plan_delete_inner(&conn, id)
}

fn plan_set_status_inner(conn: &Connection, id: i64, status: String) -> CmdResult<()> {
    if !PLAN_STATUSES.contains(&status.as_str()) {
        return Err(bad("bad_status", format!("计划状态必须是 {}", PLAN_STATUSES.join(" / "))));
    }
    plan_row(conn, id)?;
    conn.execute("UPDATE training_plans SET status = ?2, updated_at = ?3 WHERE id = ?1", params![id, status, now()])
        .map_err(|e| bad("db", e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub fn plan_set_status(db: State<'_, Db>, id: i64, status: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    plan_set_status_inner(&conn, id, status)
}

#[allow(clippy::too_many_arguments)]
fn plan_item_add_inner(
    conn: &Connection,
    plan_id: i64,
    score_ids: Vec<i64>,
    target_bpm: Option<i64>,
    start_bpm: Option<i64>,
    minutes: Option<f64>,
    repeats: Option<i64>,
    note: Option<String>,
) -> CmdResult<Vec<i64>> {
    plan_row(conn, plan_id)?;
    if score_ids.is_empty() {
        return Err(bad("bad_input", "请先选择鼓谱"));
    }
    check_params(target_bpm, start_bpm, minutes, repeats)?;
    for sid in &score_ids {
        score_exists(conn, *sid)?;
    }
    let ts = now();
    let mut sort = next_sort(
        conn,
        "SELECT COALESCE(MAX(sort), -1) + 1 FROM training_plan_items WHERE plan_id = ?1",
        &plan_id.to_string(),
    )?;
    let mut ids = Vec::new();
    for sid in score_ids {
        conn.execute(
            "INSERT INTO training_plan_items(plan_id, score_id, sort, target_bpm, start_bpm, minutes, repeats, note, created_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![plan_id, sid, sort, target_bpm, start_bpm, minutes, repeats, note.clone().unwrap_or_default(), ts],
        )
        .map_err(|e| bad("db", e.to_string()))?;
        ids.push(conn.last_insert_rowid());
        sort += 1;
    }
    touch_plan(conn, plan_id)?;
    Ok(ids)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn plan_item_add(
    db: State<'_, Db>,
    plan_id: i64,
    score_ids: Vec<i64>,
    target_bpm: Option<i64>,
    start_bpm: Option<i64>,
    minutes: Option<f64>,
    repeats: Option<i64>,
    note: Option<String>,
) -> CmdResult<Vec<i64>> {
    let conn = db.0.lock().unwrap();
    plan_item_add_inner(&conn, plan_id, score_ids, target_bpm, start_bpm, minutes, repeats, note)
}

fn plan_item_update_inner(
    conn: &Connection,
    id: i64,
    target_bpm: Option<i64>,
    start_bpm: Option<i64>,
    minutes: Option<f64>,
    repeats: Option<i64>,
    note: Option<String>,
) -> CmdResult<()> {
    check_params(target_bpm, start_bpm, minutes, repeats)?;
    let plan_id: i64 = conn
        .query_row("SELECT plan_id FROM training_plan_items WHERE id = ?1", [id], |r| r.get(0))
        .map_err(|_| bad("not_found", format!("计划条目不存在：{id}")))?;
    // params are written verbatim: an empty field means "not set" for this plan only
    conn.execute(
        "UPDATE training_plan_items SET target_bpm=?2, start_bpm=?3, minutes=?4, repeats=?5, note=?6 WHERE id=?1",
        params![id, target_bpm, start_bpm, minutes, repeats, note.unwrap_or_default()],
    )
    .map_err(|e| bad("db", e.to_string()))?;
    touch_plan(conn, plan_id)
}

#[tauri::command]
pub fn plan_item_update(
    db: State<'_, Db>,
    id: i64,
    target_bpm: Option<i64>,
    start_bpm: Option<i64>,
    minutes: Option<f64>,
    repeats: Option<i64>,
    note: Option<String>,
) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    plan_item_update_inner(&conn, id, target_bpm, start_bpm, minutes, repeats, note)
}

fn plan_item_remove_inner(conn: &Connection, id: i64) -> CmdResult<()> {
    let plan_id: i64 = conn
        .query_row("SELECT plan_id FROM training_plan_items WHERE id = ?1", [id], |r| r.get(0))
        .map_err(|_| bad("not_found", format!("计划条目不存在：{id}")))?;
    conn.execute("DELETE FROM training_plan_items WHERE id = ?1", [id])
        .map_err(|e| bad("db", e.to_string()))?;
    touch_plan(conn, plan_id)
}

#[tauri::command]
pub fn plan_item_remove(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    plan_item_remove_inner(&conn, id)
}

fn plan_item_reorder_inner(conn: &Connection, ids: Vec<i64>) -> CmdResult<()> {
    let mut touched: Vec<i64> = Vec::new();
    for (i, id) in ids.iter().enumerate() {
        let plan_id: i64 = conn
            .query_row("SELECT plan_id FROM training_plan_items WHERE id = ?1", [id], |r| r.get(0))
            .map_err(|_| bad("not_found", format!("计划条目不存在：{id}")))?;
        conn.execute("UPDATE training_plan_items SET sort = ?2 WHERE id = ?1", params![id, i as i64])
            .map_err(|e| bad("db", e.to_string()))?;
        if !touched.contains(&plan_id) {
            touched.push(plan_id);
        }
    }
    for p in touched {
        touch_plan(conn, p)?;
    }
    Ok(())
}

#[tauri::command]
pub fn plan_item_reorder(db: State<'_, Db>, ids: Vec<i64>) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    plan_item_reorder_inner(&conn, ids)
}

// ---------------------------------------------------------------- calendar

const TASK_SELECT: &str = "SELECT t.id, t.date, t.sort, t.plan_id, p.name, t.plan_item_id, t.score_id, s.title,
        t.target_bpm, t.start_bpm, t.minutes, t.repeats, t.note, t.status, t.achieved_bpm, t.done_at,
        t.created_at, t.updated_at
   FROM training_tasks t
   JOIN scores s ON s.id = t.score_id
   LEFT JOIN training_plans p ON p.id = t.plan_id";

fn map_task(r: &rusqlite::Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: r.get(0)?,
        date: r.get(1)?,
        sort: r.get(2)?,
        plan_id: r.get(3)?,
        plan_name: r.get(4)?,
        plan_item_id: r.get(5)?,
        score_id: r.get(6)?,
        title: r.get(7)?,
        target_bpm: r.get(8)?,
        start_bpm: r.get(9)?,
        minutes: r.get(10)?,
        repeats: r.get(11)?,
        note: r.get(12)?,
        status: r.get(13)?,
        achieved_bpm: r.get(14)?,
        done_at: r.get(15)?,
        created_at: r.get(16)?,
        updated_at: r.get(17)?,
    })
}

fn task_list_inner(conn: &Connection, from: &str, to: &str) -> CmdResult<Vec<Task>> {
    parse_date(from)?;
    parse_date(to)?;
    if to < from {
        return Err(bad("bad_range", "结束日期不能早于开始日期"));
    }
    let mut stmt = conn
        .prepare(&format!("{TASK_SELECT} WHERE t.date >= ?1 AND t.date <= ?2 ORDER BY t.date, t.sort, t.id"))
        .map_err(|e| bad("db", e.to_string()))?;
    let rows = stmt
        .query_map(params![from, to], map_task)
        .map_err(|e| bad("db", e.to_string()))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| bad("db", e.to_string()))?);
    }
    Ok(out)
}

#[tauri::command]
pub fn task_list(db: State<'_, Db>, from: String, to: String) -> CmdResult<Vec<Task>> {
    let conn = db.0.lock().unwrap();
    task_list_inner(&conn, &from, &to)
}

#[allow(clippy::too_many_arguments)]
fn insert_task(
    conn: &Connection,
    date: &str,
    sort: i64,
    plan_id: Option<i64>,
    plan_item_id: Option<i64>,
    score_id: i64,
    target_bpm: Option<i64>,
    start_bpm: Option<i64>,
    minutes: Option<f64>,
    repeats: Option<i64>,
    note: &str,
) -> CmdResult<i64> {
    let ts = now();
    conn.execute(
        "INSERT INTO training_tasks(date, sort, plan_id, plan_item_id, score_id, target_bpm, start_bpm,
                minutes, repeats, note, status, created_at, updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'pending',?11,?11)",
        params![date, sort, plan_id, plan_item_id, score_id, target_bpm, start_bpm, minutes, repeats, note, ts],
    )
    .map_err(|e| bad("db", e.to_string()))?;
    Ok(conn.last_insert_rowid())
}

fn task_add_inner(conn: &Connection, date: String, entries: Vec<Value>) -> CmdResult<Vec<i64>> {
    parse_date(&date)?;
    if entries.is_empty() {
        return Err(bad("bad_input", "没有要添加的训练任务"));
    }
    let mut parsed = Vec::new();
    for e in &entries {
        let Some(score_id) = opt_i64(e, "scoreId") else {
            return Err(bad("bad_input", "训练任务缺少 scoreId"));
        };
        score_exists(conn, score_id)?;
        let target_bpm = opt_i64(e, "targetBpm");
        let start_bpm = opt_i64(e, "startBpm");
        let minutes = opt_f64(e, "minutes");
        let repeats = opt_i64(e, "repeats");
        check_params(target_bpm, start_bpm, minutes, repeats)?;
        parsed.push((
            score_id,
            opt_i64(e, "planId"),
            opt_i64(e, "planItemId"),
            target_bpm,
            start_bpm,
            minutes,
            repeats,
            opt_string(e, "note").unwrap_or_default(),
        ));
    }
    let mut sort = next_sort(
        conn,
        "SELECT COALESCE(MAX(sort), -1) + 1 FROM training_tasks WHERE date = ?1",
        &date,
    )?;
    let mut ids = Vec::new();
    for (score_id, plan_id, plan_item_id, target_bpm, start_bpm, minutes, repeats, note) in parsed {
        ids.push(insert_task(
            conn, &date, sort, plan_id, plan_item_id, score_id, target_bpm, start_bpm, minutes, repeats, &note,
        )?);
        sort += 1;
    }
    Ok(ids)
}

#[tauri::command]
pub fn task_add(db: State<'_, Db>, date: String, entries: Vec<Value>) -> CmdResult<Vec<i64>> {
    let conn = db.0.lock().unwrap();
    task_add_inner(&conn, date, entries)
}

fn task_update_inner(
    conn: &Connection,
    id: i64,
    target_bpm: Option<i64>,
    start_bpm: Option<i64>,
    minutes: Option<f64>,
    repeats: Option<i64>,
    note: Option<String>,
) -> CmdResult<()> {
    check_params(target_bpm, start_bpm, minutes, repeats)?;
    let n = conn
        .execute(
            "UPDATE training_tasks SET target_bpm=?2, start_bpm=?3, minutes=?4, repeats=?5, note=?6, updated_at=?7
              WHERE id=?1",
            params![id, target_bpm, start_bpm, minutes, repeats, note.unwrap_or_default(), now()],
        )
        .map_err(|e| bad("db", e.to_string()))?;
    if n == 0 {
        return Err(bad("not_found", format!("训练任务不存在：{id}")));
    }
    Ok(())
}

#[tauri::command]
pub fn task_update(
    db: State<'_, Db>,
    id: i64,
    target_bpm: Option<i64>,
    start_bpm: Option<i64>,
    minutes: Option<f64>,
    repeats: Option<i64>,
    note: Option<String>,
) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    task_update_inner(&conn, id, target_bpm, start_bpm, minutes, repeats, note)
}

fn task_set_status_inner(conn: &Connection, id: i64, status: String) -> CmdResult<()> {
    if !TASK_STATUSES.contains(&status.as_str()) {
        return Err(bad("bad_status", format!("任务状态必须是 {}", TASK_STATUSES.join(" / "))));
    }
    let done_at = if status == "done" || status == "partial" { Some(now()) } else { None };
    let n = conn
        .execute(
            "UPDATE training_tasks SET status=?2, done_at=?3, updated_at=?4 WHERE id=?1",
            params![id, status, done_at, now()],
        )
        .map_err(|e| bad("db", e.to_string()))?;
    if n == 0 {
        return Err(bad("not_found", format!("训练任务不存在：{id}")));
    }
    Ok(())
}

#[tauri::command]
pub fn task_set_status(db: State<'_, Db>, id: i64, status: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    task_set_status_inner(&conn, id, status)
}

fn task_move_inner(conn: &Connection, id: i64, date: String) -> CmdResult<()> {
    parse_date(&date)?;
    let n: i64 = conn
        .query_row("SELECT COUNT(*) FROM training_tasks WHERE id = ?1", [id], |r| r.get(0))
        .map_err(|e| bad("db", e.to_string()))?;
    if n == 0 {
        return Err(bad("not_found", format!("训练任务不存在：{id}")));
    }
    // moved tasks land at the end of the target day
    let sort = next_sort(
        conn,
        "SELECT COALESCE(MAX(sort), -1) + 1 FROM training_tasks WHERE date = ?1",
        &date,
    )?;
    conn.execute("UPDATE training_tasks SET date=?2, sort=?3, updated_at=?4 WHERE id=?1", params![id, date, sort, now()])
        .map_err(|e| bad("db", e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub fn task_move(db: State<'_, Db>, id: i64, date: String) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    task_move_inner(&conn, id, date)
}

fn task_duplicate_inner(conn: &Connection, id: i64, date: Option<String>) -> CmdResult<i64> {
    let row: (String, Option<i64>, Option<i64>, i64, Option<i64>, Option<i64>, Option<f64>, Option<i64>, String) = conn
        .query_row(
            "SELECT date, plan_id, plan_item_id, score_id, target_bpm, start_bpm, minutes, repeats, note
               FROM training_tasks WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            },
        )
        .map_err(|_| bad("not_found", format!("训练任务不存在：{id}")))?;
    let date = date.unwrap_or(row.0);
    parse_date(&date)?;
    let sort = next_sort(
        conn,
        "SELECT COALESCE(MAX(sort), -1) + 1 FROM training_tasks WHERE date = ?1",
        &date,
    )?;
    // the copy is a fresh task: status and achieved values are reset
    insert_task(conn, &date, sort, row.1, row.2, row.3, row.4, row.5, row.6, row.7, &row.8)
}

#[tauri::command]
pub fn task_duplicate(db: State<'_, Db>, id: i64, date: Option<String>) -> CmdResult<i64> {
    let conn = db.0.lock().unwrap();
    task_duplicate_inner(&conn, id, date)
}

fn task_delete_inner(conn: &Connection, id: i64) -> CmdResult<()> {
    let n = conn
        .execute("DELETE FROM training_tasks WHERE id = ?1", [id])
        .map_err(|e| bad("db", e.to_string()))?;
    if n == 0 {
        return Err(bad("not_found", format!("训练任务不存在：{id}")));
    }
    Ok(())
}

#[tauri::command]
pub fn task_delete(db: State<'_, Db>, id: i64) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    task_delete_inner(&conn, id)
}

fn task_reorder_inner(conn: &Connection, ids: Vec<i64>) -> CmdResult<()> {
    let ts = now();
    for (i, id) in ids.iter().enumerate() {
        let n = conn
            .execute("UPDATE training_tasks SET sort=?2, updated_at=?3 WHERE id=?1", params![id, i as i64, ts])
            .map_err(|e| bad("db", e.to_string()))?;
        if n == 0 {
            return Err(bad("not_found", format!("训练任务不存在：{id}")));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn task_reorder(db: State<'_, Db>, ids: Vec<i64>) -> CmdResult<()> {
    let conn = db.0.lock().unwrap();
    task_reorder_inner(&conn, ids)
}

/// Settle a finished practice session onto its calendar task.
///
/// Completion is judged per session: the best BPM seen so far must reach the
/// task target and the session must cover at least 80% of the planned minutes.
/// This is deliberately separate from score mastery (course_progress), which a
/// single finished task says nothing about.
fn task_report_inner(conn: &Connection, id: i64, achieved_bpm: Option<i64>, minutes: f64) -> CmdResult<Value> {
    check_bpm(achieved_bpm, "达成 BPM ")?;
    if !(0.0..=600.0).contains(&minutes) {
        return Err(bad("bad_input", "训练时长需在 0–600 分钟之间"));
    }
    let row: (Option<i64>, Option<f64>, Option<i64>) = conn
        .query_row(
            "SELECT target_bpm, minutes, achieved_bpm FROM training_tasks WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| bad("not_found", format!("训练任务不存在：{id}")))?;
    let (target, planned, prev_best) = row;
    let best = match (prev_best, achieved_bpm) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    };
    let bpm_reached = match (target, best) {
        (None, _) => true,
        (Some(t), Some(b)) => b >= t,
        (Some(_), None) => false,
    };
    let time_reached = match planned {
        Some(p) if p > 0.0 => minutes >= p * 0.8,
        _ => true,
    };
    let status = if bpm_reached && time_reached { "done" } else { "partial" };
    let ts = now();
    conn.execute(
        "UPDATE training_tasks SET status=?2, achieved_bpm=?3, done_at=?4, updated_at=?4 WHERE id=?1",
        params![id, status, best, ts],
    )
    .map_err(|e| bad("db", e.to_string()))?;
    log::info!("task {id} reported: status={status} bpm={best:?}/{target:?} minutes={minutes}");
    Ok(json!({
        "id": id,
        "status": status,
        "achievedBpm": best,
        "bpmReached": bpm_reached,
        "timeReached": time_reached,
    }))
}

#[tauri::command]
pub fn task_report(db: State<'_, Db>, id: i64, achieved_bpm: Option<i64>, minutes: f64) -> CmdResult<Value> {
    let conn = db.0.lock().unwrap();
    task_report_inner(&conn, id, achieved_bpm, minutes)
}

#[cfg(test)]
mod check {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for sql in [
            include_str!("../migrations/001_init.sql"),
            include_str!("../migrations/002_custom_courses.sql"),
            include_str!("../migrations/003_library.sql"),
            include_str!("../migrations/004_category_nesting.sql"),
            include_str!("../migrations/005_ai_chats.sql"),
            include_str!("../migrations/006_tempo_tasks.sql"),
            include_str!("../migrations/007_training.sql"),
        ] {
            conn.execute_batch(sql).unwrap();
        }
        conn
    }

    fn add_score(conn: &Connection, title: &str) -> i64 {
        let ts = now();
        conn.execute(
            "INSERT INTO scores(title, data, source, created_at, updated_at, meta) VALUES(?1,'{}','user',?2,?2,'{}')",
            params![title, ts],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn plan_save_rejects_empty_name_bad_dates_and_duplicates() {
        let conn = db();
        let e = plan_save_inner(&conn, None, "   ".into(), None, None, None, None, None).unwrap_err();
        assert_eq!(e.code, "bad_input");
        let e = plan_save_inner(&conn, None, "计划".into(), None, None, None, Some("2026-12-01".into()), Some("2026-11-01".into()))
            .unwrap_err();
        assert_eq!(e.code, "bad_range");
        let e = plan_save_inner(&conn, None, "计划".into(), None, None, None, Some("nope".into()), None).unwrap_err();
        assert_eq!(e.code, "bad_date");
        let e = plan_save_inner(&conn, None, "计划".into(), None, Some("jazz".into()), None, None, None).unwrap_err();
        assert_eq!(e.code, "bad_kind");
        let id = plan_save_inner(&conn, None, "计划".into(), None, None, None, None, None).unwrap();
        let e = plan_save_inner(&conn, None, "计划".into(), None, None, None, None, None).unwrap_err();
        assert_eq!(e.code, "name_exists");
        // renaming to its own name is fine
        assert_eq!(plan_save_inner(&conn, Some(id), "计划".into(), None, None, None, None, None).unwrap(), id);
        // optional dates may stay NULL for a long-running plan
        let p = plan_row(&conn, id).unwrap();
        assert!(p.start_date.is_none() && p.end_date.is_none() && p.status == "active");
    }

    #[test]
    fn duplicate_plan_copies_items_and_avoids_the_same_name() {
        let conn = db();
        let s1 = add_score(&conn, "基础节拍");
        let s2 = add_score(&conn, "十六分音符");
        let id = plan_save_inner(&conn, None, "技术".into(), Some("说明".into()), Some("technique".into()), None, None, None).unwrap();
        plan_item_add_inner(&conn, id, vec![s1, s2], Some(120), Some(80), Some(10.0), Some(5), Some("慢起".into())).unwrap();
        let copy = plan_duplicate_inner(&conn, id, None).unwrap();
        let c = plan_get_inner(&conn, copy).unwrap();
        assert_eq!(c.plan.name, "技术 副本");
        assert_eq!(c.plan.kind, "technique");
        assert_eq!(c.plan.status, "active");
        assert_eq!(c.items.len(), 2);
        assert_eq!(c.items[0].title, "基础节拍");
        assert_eq!(c.items[0].target_bpm, Some(120));
        assert_eq!(c.items[0].start_bpm, Some(80));
        assert_eq!(c.items[0].minutes, Some(10.0));
        assert_eq!(c.items[0].repeats, Some(5));
        assert_eq!(c.items[0].note, "慢起");
        assert_eq!(c.items[1].sort, 1);
        // a second copy gets 副本2, and the source plan is untouched
        let copy2 = plan_duplicate_inner(&conn, id, None).unwrap();
        assert_eq!(plan_row(&conn, copy2).unwrap().name, "技术 副本2");
        assert_eq!(plan_get_inner(&conn, id).unwrap().items.len(), 2);
    }

    #[test]
    fn plan_item_updates_stay_inside_their_own_plan() {
        let conn = db();
        let s = add_score(&conn, "同一份鼓谱");
        let a = plan_save_inner(&conn, None, "计划A".into(), None, None, None, None, None).unwrap();
        let b = plan_save_inner(&conn, None, "计划B".into(), None, None, None, None, None).unwrap();
        let ia = plan_item_add_inner(&conn, a, vec![s], Some(100), None, None, None, None).unwrap()[0];
        plan_item_add_inner(&conn, b, vec![s], Some(160), None, None, None, None).unwrap();
        plan_item_update_inner(&conn, ia, Some(110), Some(70), Some(8.0), None, Some("改A".into())).unwrap();
        let a_items = plan_items(&conn, a).unwrap();
        let b_items = plan_items(&conn, b).unwrap();
        assert_eq!(a_items[0].target_bpm, Some(110));
        assert_eq!(a_items[0].note, "改A");
        assert_eq!(b_items[0].target_bpm, Some(160));
        assert_eq!(b_items[0].note, "");
        // the score body itself is never touched by training params
        let data: String = conn.query_row("SELECT data FROM scores WHERE id=?1", [s], |r| r.get(0)).unwrap();
        assert_eq!(data, "{}");
        // reorder
        let c = plan_save_inner(&conn, None, "计划C".into(), None, None, None, None, None).unwrap();
        let ids = plan_item_add_inner(&conn, c, vec![s, s, s], None, None, None, None, None).unwrap();
        plan_item_reorder_inner(&conn, vec![ids[2], ids[0], ids[1]]).unwrap();
        let order: Vec<i64> = plan_items(&conn, c).unwrap().iter().map(|i| i.id).collect();
        assert_eq!(order, vec![ids[2], ids[0], ids[1]]);
    }

    #[test]
    fn task_list_covers_the_range_with_titles_and_plan_names() {
        let conn = db();
        let s = add_score(&conn, "歌曲鼓谱");
        let plan = plan_save_inner(&conn, None, "综合".into(), None, Some("mixed".into()), None, None, None).unwrap();
        let item = plan_item_add_inner(&conn, plan, vec![s], Some(140), Some(90), Some(15.0), None, None).unwrap()[0];
        let ids = task_add_inner(
            &conn,
            "2026-12-11".into(),
            vec![json!({ "scoreId": s, "planId": plan, "planItemId": item, "targetBpm": 140, "startBpm": 90, "minutes": 15.0 })],
        )
        .unwrap();
        task_add_inner(&conn, "2026-12-20".into(), vec![json!({ "scoreId": s, "note": "独立任务" })]).unwrap();
        task_add_inner(&conn, "2027-01-05".into(), vec![json!({ "scoreId": s })]).unwrap();
        assert_eq!(ids.len(), 1);

        let month = task_list_inner(&conn, "2026-12-01", "2026-12-31").unwrap();
        assert_eq!(month.len(), 2);
        assert_eq!(month[0].date, "2026-12-11");
        assert_eq!(month[0].title, "歌曲鼓谱");
        assert_eq!(month[0].plan_name.as_deref(), Some("综合"));
        assert_eq!(month[0].status, "pending");
        assert_eq!(month[1].plan_id, None);
        assert_eq!(month[1].note, "独立任务");
        assert_eq!(task_list_inner(&conn, "2026-12-11", "2026-12-11").unwrap().len(), 1);
        assert_eq!(task_list_inner(&conn, "2026-01-01", "2027-12-31").unwrap().len(), 3);
        assert!(task_list_inner(&conn, "2026-12-31", "2026-12-01").is_err());
        assert!(task_list_inner(&conn, "2026-1-1", "2026-12-01").is_err());
        // a task must point at a real score
        let e = task_add_inner(&conn, "2026-12-11".into(), vec![json!({ "scoreId": 999 })]).unwrap_err();
        assert_eq!(e.code, "not_found");
    }

    #[test]
    fn task_report_needs_both_bpm_and_time() {
        let conn = db();
        let s = add_score(&conn, "练习曲");
        let ids = task_add_inner(
            &conn,
            "2026-12-11".into(),
            vec![json!({ "scoreId": s, "targetBpm": 120, "minutes": 10.0 })],
        )
        .unwrap();
        let id = ids[0];
        // 9 minutes of 10 planned and only 110 BPM -> partial
        let r = task_report_inner(&conn, id, Some(110), 9.0).unwrap();
        assert_eq!(r["status"], "partial");
        assert_eq!(r["bpmReached"], false);
        assert_eq!(r["timeReached"], true);
        // enough time but the same BPM -> still partial, best BPM is kept
        let r = task_report_inner(&conn, id, Some(100), 10.0).unwrap();
        assert_eq!(r["status"], "partial");
        assert_eq!(r["achievedBpm"], 110);
        // reaching the target BPM with enough time -> done
        let r = task_report_inner(&conn, id, Some(124), 8.5).unwrap();
        assert_eq!(r["status"], "done");
        assert_eq!(r["achievedBpm"], 124);
        let t = &task_list_inner(&conn, "2026-12-11", "2026-12-11").unwrap()[0];
        assert_eq!(t.status, "done");
        assert!(t.done_at.is_some());
        // manual override still works
        task_set_status_inner(&conn, id, "skipped".into()).unwrap();
        let t = &task_list_inner(&conn, "2026-12-11", "2026-12-11").unwrap()[0];
        assert_eq!(t.status, "skipped");
        assert!(t.done_at.is_none());
        assert!(task_set_status_inner(&conn, id, "finished".into()).is_err());
        // no target and no plan -> any session completes the task
        let plain = task_add_inner(&conn, "2026-12-12".into(), vec![json!({ "scoreId": s })]).unwrap()[0];
        assert_eq!(task_report_inner(&conn, plain, None, 0.2).unwrap()["status"], "done");
    }

    #[test]
    fn task_move_and_duplicate_land_at_the_end_of_the_day() {
        let conn = db();
        let s = add_score(&conn, "移动测试");
        let a = task_add_inner(&conn, "2026-12-11".into(), vec![json!({ "scoreId": s, "note": "A" })]).unwrap()[0];
        let b = task_add_inner(&conn, "2026-12-11".into(), vec![json!({ "scoreId": s, "note": "B" })]).unwrap()[0];
        task_set_status_inner(&conn, a, "done".into()).unwrap();
        task_move_inner(&conn, a, "2026-12-12".into()).unwrap();
        let day11 = task_list_inner(&conn, "2026-12-11", "2026-12-11").unwrap();
        assert_eq!(day11.len(), 1);
        assert_eq!(day11[0].note, "B");
        let day12 = task_list_inner(&conn, "2026-12-12", "2026-12-12").unwrap();
        assert_eq!(day12[0].note, "A");
        // duplicating resets the outcome of the copy
        let copy = task_duplicate_inner(&conn, a, None).unwrap();
        let c = task_list_inner(&conn, "2026-12-12", "2026-12-12").unwrap();
        assert_eq!(c.len(), 2);
        let copied = c.iter().find(|t| t.id == copy).unwrap();
        assert_eq!(copied.status, "pending");
        assert!(copied.done_at.is_none());
        assert_eq!(copied.note, "A");
        // reorder within a day
        let ids: Vec<i64> = c.iter().map(|t| t.id).collect();
        task_reorder_inner(&conn, vec![ids[1], ids[0]]).unwrap();
        let after: Vec<i64> = task_list_inner(&conn, "2026-12-12", "2026-12-12").unwrap().iter().map(|t| t.id).collect();
        assert_eq!(after, vec![ids[1], ids[0]]);
        assert!(task_move_inner(&conn, b, "2026-13-40".into()).is_err());
    }

    #[test]
    fn deleting_a_score_cascades_but_deleting_a_plan_keeps_tasks() {
        let conn = db();
        let s1 = add_score(&conn, "会被删掉");
        let s2 = add_score(&conn, "留下来");
        let plan = plan_save_inner(&conn, None, "级联".into(), None, None, None, None, None).unwrap();
        let items = plan_item_add_inner(&conn, plan, vec![s1, s2], None, None, None, None, None).unwrap();
        task_add_inner(
            &conn,
            "2026-12-11".into(),
            vec![
                json!({ "scoreId": s1, "planId": plan, "planItemId": items[0] }),
                json!({ "scoreId": s2, "planId": plan, "planItemId": items[1] }),
            ],
        )
        .unwrap();
        assert_eq!(task_list_inner(&conn, "2026-12-01", "2026-12-31").unwrap().len(), 2);

        // deleting the score removes its plan item and its calendar tasks
        conn.execute("DELETE FROM scores WHERE id=?1", [s1]).unwrap();
        assert_eq!(plan_items(&conn, plan).unwrap().len(), 1);
        let left = task_list_inner(&conn, "2026-12-01", "2026-12-31").unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].title, "留下来");

        // deleting the plan keeps the scheduled task, only the provenance goes
        plan_delete_inner(&conn, plan).unwrap();
        let left = task_list_inner(&conn, "2026-12-01", "2026-12-31").unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].plan_id, None);
        assert!(left[0].plan_name.is_none());
        assert!(plan_list_inner(&conn).unwrap().is_empty());
    }
}
