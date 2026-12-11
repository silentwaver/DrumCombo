//! Export / import for the three data-repo libraries: score library, custom course
//! tree and saved tempo tasks.
//!
//! Bundle format "drumcombo.repo" v1 replaces local autoincrement ids with stable
//! keys so the same package can be replayed on another machine or another user's DB.

use crate::commands::AppError;
use crate::db::Db;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

const FORMAT: &str = "drumcombo.repo";
const SCHEMA_VERSION: i64 = 1;

const SCOPES: [&str; 8] = [
    "all",
    "library",
    "library_folder",
    "score",
    "courses",
    "course_category",
    "tempo",
    "task",
];

fn bad(code: &str, message: impl Into<String>) -> AppError {
    AppError { code: code.into(), message: message.into() }
}

fn arr<'a>(bundle: &'a Value, key: &str) -> &'a [Value] {
    bundle.get(key).and_then(|v| v.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
}

fn str_of(v: &Value, key: &str) -> String {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn opt_str(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string())
}

fn int_of(v: &Value, key: &str, fallback: i64) -> i64 {
    v.get(key).and_then(|x| x.as_i64()).unwrap_or(fallback)
}

// ---------------- rows ----------------

struct Node {
    id: i64,
    parent_id: Option<i64>,
    name: String,
    sort: i64,
}

struct Ref {
    score_id: i64,
    title: String,
    sort: i64,
}

struct TaskRow {
    name: String,
    program: String,
    created_at: String,
    updated_at: String,
}

fn load_nodes(conn: &rusqlite::Connection, table: &str) -> CmdResult<Vec<Node>> {
    let sql = format!("SELECT id, parent_id, name, sort FROM {table} ORDER BY sort, id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(Node { id: r.get(0)?, parent_id: r.get(1)?, name: r.get(2)?, sort: r.get(3)? })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

/// ids of `root` plus every descendant, parents before children
fn subtree_ids(nodes: &[Node], root: i64) -> CmdResult<Vec<i64>> {
    if !nodes.iter().any(|n| n.id == root) {
        return Err(bad("not_found", format!("节点 {root} 不存在")));
    }
    let mut out = vec![root];
    let mut i = 0;
    while i < out.len() {
        let cur = out[i];
        i += 1;
        for n in nodes {
            if n.parent_id == Some(cur) && !out.contains(&n.id) {
                out.push(n.id);
            }
        }
    }
    Ok(out)
}

fn keep_subtree(nodes: Vec<Node>, ids: &[i64]) -> Vec<Node> {
    let set: HashSet<i64> = ids.iter().copied().collect();
    nodes.into_iter().filter(|n| set.contains(&n.id)).collect()
}

fn load_items(conn: &rusqlite::Connection) -> CmdResult<Vec<(Option<i64>, Ref)>> {
    let mut stmt = conn.prepare(
        "SELECT folder_id, score_id, title, sort FROM library_items ORDER BY folder_id, sort, id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, Option<i64>>(0)?,
            Ref { score_id: r.get(1)?, title: r.get(2)?, sort: r.get(3)? },
        ))
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn load_course_items(conn: &rusqlite::Connection) -> CmdResult<Vec<(i64, Ref)>> {
    let mut stmt = conn.prepare(
        "SELECT category_id, score_id, title, sort FROM course_items ORDER BY category_id, sort, id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, i64>(0)?, Ref { score_id: r.get(1)?, title: r.get(2)?, sort: r.get(3)? }))
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn load_tasks(conn: &rusqlite::Connection) -> CmdResult<Vec<TaskRow>> {
    let mut stmt =
        conn.prepare("SELECT name, program, created_at, updated_at FROM tempo_tasks ORDER BY id")?;
    let rows = stmt.query_map([], |r| {
        Ok(TaskRow { name: r.get(0)?, program: r.get(1)?, created_at: r.get(2)?, updated_at: r.get(3)? })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

// ---------------- export ----------------

fn build_bundle(
    conn: &rusqlite::Connection,
    scope: &str,
    folder_id: Option<i64>,
    category_id: Option<i64>,
    score_id: Option<i64>,
    task_id: Option<i64>,
) -> CmdResult<Value> {
    if !SCOPES.contains(&scope) {
        return Err(bad("bad_scope", format!("未知导出范围：{scope}")));
    }

    let lib_nodes = load_nodes(conn, "library_folders")?;
    let cat_nodes = load_nodes(conn, "course_categories")?;
    let all_items = load_items(conn)?;
    let all_course_items = load_course_items(conn)?;

    let mut score_ids: Vec<i64> = Vec::new();
    fn push(v: &mut Vec<i64>, id: i64) {
        if !v.contains(&id) {
            v.push(id);
        }
    }

    let lib_nodes = match scope {
        "all" | "library" => {
            let mut stmt = conn.prepare("SELECT id FROM scores ORDER BY id")?;
            let rows = stmt.query_map([], |r| r.get::<_, i64>(0))?;
            for r in rows {
                push(&mut score_ids, r?);
            }
            lib_nodes
        }
        "library_folder" => {
            let root = folder_id.ok_or_else(|| bad("bad_scope", "缺少 folderId"))?;
            let ids = subtree_ids(&lib_nodes, root)?;
            keep_subtree(lib_nodes, &ids)
        }
        _ => Vec::new(),
    };

    let lib_set: HashSet<i64> = lib_nodes.iter().map(|n| n.id).collect();
    let lib_items: Vec<(Option<i64>, Ref)> =
        all_items.into_iter().filter(|(f, _)| matches!(f, Some(id) if lib_set.contains(id))).collect();
    for (_, r) in &lib_items {
        push(&mut score_ids, r.score_id);
    }

    let cat_nodes = match scope {
        "all" | "courses" => cat_nodes,
        "course_category" => {
            let root = category_id.ok_or_else(|| bad("bad_scope", "缺少 categoryId"))?;
            let ids = subtree_ids(&cat_nodes, root)?;
            keep_subtree(cat_nodes, &ids)
        }
        _ => Vec::new(),
    };
    let cat_set: HashSet<i64> = cat_nodes.iter().map(|n| n.id).collect();
    let course_items: Vec<(i64, Ref)> =
        all_course_items.into_iter().filter(|(c, _)| cat_set.contains(c)).collect();
    for (_, r) in &course_items {
        push(&mut score_ids, r.score_id);
    }

    if scope == "score" {
        let id = score_id.ok_or_else(|| bad("bad_scope", "缺少 scoreId"))?;
        push(&mut score_ids, id);
    }

    let tasks: Vec<TaskRow> = match scope {
        "all" | "tempo" => load_tasks(conn)?,
        "task" => {
            let id = task_id.ok_or_else(|| bad("bad_scope", "缺少 taskId"))?;
            let mut stmt = conn.prepare(
                "SELECT name, program, created_at, updated_at FROM tempo_tasks WHERE id=?1",
            )?;
            let rows = stmt.query_map([id], |r| {
                Ok(TaskRow {
                    name: r.get(0)?,
                    program: r.get(1)?,
                    created_at: r.get(2)?,
                    updated_at: r.get(3)?,
                })
            })?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            if out.is_empty() {
                return Err(bad("not_found", format!("变速任务 {id} 不存在")));
            }
            out
        }
        _ => Vec::new(),
    };

    let mut score_key: HashMap<i64, String> = HashMap::new();
    for (i, id) in score_ids.iter().enumerate() {
        score_key.insert(*id, format!("s{}", i + 1));
    }
    let mut folder_key: HashMap<i64, String> = HashMap::new();
    for (i, n) in lib_nodes.iter().enumerate() {
        folder_key.insert(n.id, format!("f{}", i + 1));
    }
    let mut cat_key: HashMap<i64, String> = HashMap::new();
    for (i, n) in cat_nodes.iter().enumerate() {
        cat_key.insert(n.id, format!("c{}", i + 1));
    }

    let mut scores: Vec<Value> = Vec::new();
    for id in &score_ids {
        let row: Option<(String, String, String, String, Option<String>, String, String)> = conn
            .query_row(
                "SELECT title, data, meta, source, course_ref, created_at, updated_at
                 FROM scores WHERE id=?1",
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
                    ))
                },
            )
            .optional()?;
        let Some((title, data, meta, source, course_ref, created_at, updated_at)) = row else {
            continue;
        };
        let data_value: Value = serde_json::from_str(&data)
            .map_err(|e| bad("score_corrupt", format!("鼓谱「{title}」数据损坏：{e}")))?;
        let meta_value: Value = serde_json::from_str(&meta).unwrap_or(json!({}));
        scores.push(json!({
            "key": score_key[id],
            "title": title,
            "data": data_value,
            "meta": meta_value,
            "source": source,
            "courseRef": course_ref,
            "createdAt": created_at,
            "updatedAt": updated_at,
        }));
    }

    let folders: Vec<Value> = lib_nodes
        .iter()
        .map(|n| {
            json!({
                "key": folder_key[&n.id],
                "parentKey": n.parent_id.and_then(|p| folder_key.get(&p)),
                "name": n.name,
                "sort": n.sort,
            })
        })
        .collect();

    let items: Vec<Value> = lib_items
        .iter()
        .filter_map(|(folder_id, r)| {
            Some(json!({
                "folderKey": folder_key.get(folder_id.as_ref()?)?,
                "scoreKey": score_key.get(&r.score_id)?,
                "title": r.title,
                "sort": r.sort,
            }))
        })
        .collect();

    let categories: Vec<Value> = cat_nodes
        .iter()
        .map(|n| {
            json!({
                "key": cat_key[&n.id],
                "parentKey": n.parent_id.and_then(|p| cat_key.get(&p)),
                "name": n.name,
                "sort": n.sort,
            })
        })
        .collect();

    let course_item_values: Vec<Value> = course_items
        .iter()
        .filter_map(|(cat_id, r)| {
            Some(json!({
                "categoryKey": cat_key.get(cat_id)?,
                "scoreKey": score_key.get(&r.score_id)?,
                "title": r.title,
                "sort": r.sort,
            }))
        })
        .collect();

    let task_values: Vec<Value> = tasks
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "program": serde_json::from_str::<Value>(&t.program).unwrap_or(json!({})),
                "createdAt": t.created_at,
                "updatedAt": t.updated_at,
            })
        })
        .collect();

    Ok(json!({
        "format": FORMAT,
        "schemaVersion": SCHEMA_VERSION,
        "appVersion": env!("CARGO_PKG_VERSION"),
        "exportedAt": chrono::Local::now().to_rfc3339(),
        "scope": scope,
        "scores": scores,
        "libraryFolders": folders,
        "libraryItems": items,
        "courseCategories": categories,
        "courseItems": course_item_values,
        "tempoTasks": task_values,
    }))
}

/// Write an export package to `path`. Returns per-array counts.
#[tauri::command]
pub fn repo_export(
    db: State<'_, Db>,
    path: String,
    scope: String,
    folder_id: Option<i64>,
    category_id: Option<i64>,
    score_id: Option<i64>,
    task_id: Option<i64>,
) -> CmdResult<Value> {
    let conn = db.0.lock().unwrap();
    let bundle = build_bundle(&conn, &scope, folder_id, category_id, score_id, task_id)?;
    let text = serde_json::to_string_pretty(&bundle).map_err(|e| bad("serialize", e.to_string()))?;
    let p = std::path::PathBuf::from(&path);
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| bad("io", format!("{}: {e}", parent.display())))?;
        }
    }
    std::fs::write(&p, text).map_err(|e| bad("io", format!("{}: {e}", p.display())))?;
    log::info!("repo exported: scope={scope} -> {}", p.display());
    Ok(json!({
        "path": p.to_string_lossy(),
        "scope": scope,
        "scores": arr(&bundle, "scores").len(),
        "libraryFolders": arr(&bundle, "libraryFolders").len(),
        "libraryItems": arr(&bundle, "libraryItems").len(),
        "courseCategories": arr(&bundle, "courseCategories").len(),
        "courseItems": arr(&bundle, "courseItems").len(),
        "tempoTasks": arr(&bundle, "tempoTasks").len(),
    }))
}

// ---------------- import ----------------

enum Decision {
    New,
    Same(i64),
    Conflict(i64),
}

/// same title + same score content = already in sync; same title with other content = conflict
fn score_decision(conn: &rusqlite::Connection, title: &str, data: &Value) -> CmdResult<Decision> {
    let row: Option<(i64, String)> = conn
        .query_row(
            "SELECT id, data FROM scores WHERE title = ?1 ORDER BY id LIMIT 1",
            [title],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((id, stored)) = row else { return Ok(Decision::New) };
    match serde_json::from_str::<Value>(&stored) {
        Ok(v) if v == *data => Ok(Decision::Same(id)),
        _ => Ok(Decision::Conflict(id)),
    }
}

fn task_decision(conn: &rusqlite::Connection, name: &str, program: &Value) -> CmdResult<Decision> {
    let row: Option<(i64, String)> = conn
        .query_row("SELECT id, program FROM tempo_tasks WHERE name = ?1", [name], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?;
    let Some((id, stored)) = row else { return Ok(Decision::New) };
    match serde_json::from_str::<Value>(&stored) {
        Ok(v) if v == *program => Ok(Decision::Same(id)),
        _ => Ok(Decision::Conflict(id)),
    }
}

fn unique_name(conn: &rusqlite::Connection, table: &str, col: &str, base: &str) -> CmdResult<String> {
    let sql = format!("SELECT COUNT(*) FROM {table} WHERE {col} = ?1");
    for n in 1..2000i64 {
        let candidate = if n == 1 { format!("{base} 副本") } else { format!("{base} 副本{n}") };
        let count: i64 = conn.query_row(&sql, [&candidate], |r| r.get(0))?;
        if count == 0 {
            return Ok(candidate);
        }
    }
    Err(bad("name_taken", "无法生成不重名的名称"))
}

/// Resolve folder / category keys to local ids, reusing same-name nodes under the
/// same parent. Handles entries in any order; reports dangling parents.
fn resolve_tree(
    conn: &rusqlite::Connection,
    table: &str,
    entries: &[Value],
    now: &str,
    added: &mut i64,
    reused: &mut i64,
) -> CmdResult<HashMap<String, i64>> {
    let mut map: HashMap<String, i64> = HashMap::new();
    let mut pending: Vec<&Value> = entries.iter().collect();
    while !pending.is_empty() {
        let mut rest: Vec<&Value> = Vec::new();
        let mut progressed = false;
        for e in pending.iter().copied() {
            let key = str_of(e, "key");
            let name = str_of(e, "name");
            if key.is_empty() || map.contains_key(&key) || name.trim().is_empty() {
                progressed = true;
                continue;
            }
            let parent_id: Option<i64> = match opt_str(e, "parentKey") {
                Some(pk) => match map.get(&pk) {
                    Some(id) => Some(*id),
                    None => {
                        rest.push(e);
                        continue;
                    }
                },
                None => None,
            };
            let found: Option<i64> = conn
                .query_row(
                    &format!("SELECT id FROM {table} WHERE parent_id IS ?1 AND name = ?2 ORDER BY id LIMIT 1"),
                    rusqlite::params![parent_id, name],
                    |r| r.get(0),
                )
                .optional()?;
            let id = match found {
                Some(id) => {
                    *reused += 1;
                    id
                }
                None => {
                    conn.execute(
                        &format!("INSERT INTO {table}(parent_id, name, sort, created_at) VALUES(?1,?2,?3,?4)"),
                        rusqlite::params![parent_id, name, int_of(e, "sort", 0), now],
                    )?;
                    *added += 1;
                    conn.last_insert_rowid()
                }
            };
            map.insert(key, id);
            progressed = true;
        }
        if rest.is_empty() {
            break;
        }
        if !progressed {
            return Err(bad("bad_bundle", "导出包的层级引用缺失（父节点不在包内）"));
        }
        pending = rest;
    }
    Ok(map)
}

fn load_bundle(path: &str) -> CmdResult<Value> {
    let text = std::fs::read_to_string(path).map_err(|e| bad("io", format!("{path}: {e}")))?;
    let bundle: Value =
        serde_json::from_str(&text).map_err(|e| bad("bad_bundle", format!("不是有效的 JSON：{e}")))?;
    if bundle.get("format").and_then(|v| v.as_str()) != Some(FORMAT) {
        return Err(bad("bad_bundle", "不是鼓动连打数据仓库导出包"));
    }
    let version = bundle.get("schemaVersion").and_then(|v| v.as_i64()).unwrap_or(-1);
    if version < 1 {
        return Err(bad("bad_bundle", "导出包缺少 schemaVersion"));
    }
    if version > SCHEMA_VERSION {
        return Err(bad(
            "bad_bundle",
            format!("导出包 schemaVersion={version} 高于当前支持的 {SCHEMA_VERSION}，请先升级应用"),
        ));
    }
    Ok(bundle)
}

/// Names in the package that collide with local rows holding different content.
fn conflict_names(
    conn: &rusqlite::Connection,
    bundle: &Value,
) -> CmdResult<(Vec<String>, Vec<String>)> {
    let mut score_conflicts: Vec<String> = Vec::new();
    for s in arr(bundle, "scores") {
        let title = str_of(s, "title");
        let data = s.get("data").cloned().unwrap_or(Value::Null);
        if matches!(score_decision(conn, &title, &data)?, Decision::Conflict(_)) {
            score_conflicts.push(title);
        }
    }
    let mut task_conflicts: Vec<String> = Vec::new();
    for t in arr(bundle, "tempoTasks") {
        let name = str_of(t, "name");
        let program = t.get("program").cloned().unwrap_or(Value::Null);
        if matches!(task_decision(conn, &name, &program)?, Decision::Conflict(_)) {
            task_conflicts.push(name);
        }
    }
    Ok((score_conflicts, task_conflicts))
}

/// Dry run: package contents plus names that would collide with local rows.
#[tauri::command]
pub fn repo_import_scan(db: State<'_, Db>, path: String) -> CmdResult<Value> {
    let bundle = load_bundle(&path)?;
    let conn = db.0.lock().unwrap();
    let (score_conflicts, task_conflicts) = conflict_names(&conn, &bundle)?;
    Ok(json!({
        "scope": bundle.get("scope").and_then(|v| v.as_str()).unwrap_or(""),
        "exportedAt": bundle.get("exportedAt").and_then(|v| v.as_str()).unwrap_or(""),
        "appVersion": bundle.get("appVersion").and_then(|v| v.as_str()).unwrap_or(""),
        "counts": {
            "scores": arr(&bundle, "scores").len(),
            "libraryFolders": arr(&bundle, "libraryFolders").len(),
            "libraryItems": arr(&bundle, "libraryItems").len(),
            "courseCategories": arr(&bundle, "courseCategories").len(),
            "courseItems": arr(&bundle, "courseItems").len(),
            "tempoTasks": arr(&bundle, "tempoTasks").len(),
        },
        "conflicts": { "scores": score_conflicts, "tempoTasks": task_conflicts },
    }))
}

/// Apply a package inside one transaction. `mode` decides same-name handling:
/// skip | overwrite | keep_both.
#[tauri::command]
pub fn repo_import(db: State<'_, Db>, path: String, mode: String) -> CmdResult<Value> {
    if !matches!(mode.as_str(), "skip" | "overwrite" | "keep_both") {
        return Err(bad("bad_mode", "冲突处理必须是 skip / overwrite / keep_both"));
    }
    let bundle = load_bundle(&path)?;
    let conn = db.0.lock().unwrap();
    let tx = conn.unchecked_transaction()?;
    let summary = apply_bundle(&tx, &bundle, &mode)?;
    tx.commit()?;
    log::info!("repo imported: {summary}");
    Ok(summary)
}

fn apply_bundle(tx: &rusqlite::Connection, bundle: &Value, mode: &str) -> CmdResult<Value> {
    let now = chrono::Local::now().to_rfc3339();

    let mut score_map: HashMap<String, i64> = HashMap::new();
    let (mut s_new, mut s_upd, mut s_skip, mut s_same) = (0i64, 0i64, 0i64, 0i64);
    for s in arr(&bundle, "scores") {
        let key = str_of(s, "key");
        let title = str_of(s, "title");
        if key.is_empty() || title.trim().is_empty() {
            s_skip += 1;
            continue;
        }
        let data = s.get("data").cloned().unwrap_or(Value::Null);
        let meta = s.get("meta").cloned().unwrap_or(json!({}));
        let data_text = serde_json::to_string(&data).map_err(|e| bad("serialize", e.to_string()))?;
        let meta_text = serde_json::to_string(&meta).map_err(|e| bad("serialize", e.to_string()))?;
        let source = opt_str(s, "source").unwrap_or_else(|| "user".to_string());
        let course_ref = opt_str(s, "courseRef");
        let created_at = opt_str(s, "createdAt").unwrap_or_else(|| now.clone());
        let updated_at = opt_str(s, "updatedAt").unwrap_or_else(|| now.clone());
        match score_decision(&tx, &title, &data)? {
            Decision::New => {
                tx.execute(
                    "INSERT INTO scores(title, data, source, course_ref, created_at, updated_at, meta)
                     VALUES(?1,?2,?3,?4,?5,?6,?7)",
                    rusqlite::params![title, data_text, source, course_ref, created_at, updated_at, meta_text],
                )?;
                score_map.insert(key, tx.last_insert_rowid());
                s_new += 1;
            }
            Decision::Same(id) => {
                score_map.insert(key, id);
                s_same += 1;
            }
            Decision::Conflict(id) => match mode {
                "skip" => s_skip += 1,
                "overwrite" => {
                    tx.execute(
                        "UPDATE scores SET data=?2, meta=?3, updated_at=?4 WHERE id=?1",
                        rusqlite::params![id, data_text, meta_text, now],
                    )?;
                    score_map.insert(key, id);
                    s_upd += 1;
                }
                _ => {
                    let fresh = unique_name(&tx, "scores", "title", &title)?;
                    tx.execute(
                        "INSERT INTO scores(title, data, source, course_ref, created_at, updated_at, meta)
                         VALUES(?1,?2,?3,?4,?5,?6,?7)",
                        rusqlite::params![fresh, data_text, source, course_ref, created_at, updated_at, meta_text],
                    )?;
                    score_map.insert(key, tx.last_insert_rowid());
                    s_new += 1;
                }
            },
        }
    }

    let (mut f_new, mut f_reuse) = (0i64, 0i64);
    let folder_map =
        resolve_tree(&tx, "library_folders", arr(&bundle, "libraryFolders"), &now, &mut f_new, &mut f_reuse)?;
    let (mut c_new, mut c_reuse) = (0i64, 0i64);
    let cat_map =
        resolve_tree(&tx, "course_categories", arr(&bundle, "courseCategories"), &now, &mut c_new, &mut c_reuse)?;

    let (mut i_new, mut i_skip) = (0i64, 0i64);
    for it in arr(&bundle, "libraryItems") {
        let folder_id = match opt_str(it, "folderKey").and_then(|k| folder_map.get(&k)) {
            Some(id) => *id,
            None => {
                i_skip += 1;
                continue;
            }
        };
        let sid = match opt_str(it, "scoreKey").and_then(|k| score_map.get(&k)) {
            Some(id) => *id,
            None => {
                i_skip += 1;
                continue;
            }
        };
        let dup: i64 = tx.query_row(
            "SELECT COUNT(*) FROM library_items WHERE folder_id=?1 AND score_id=?2",
            rusqlite::params![folder_id, sid],
            |r| r.get(0),
        )?;
        if dup > 0 {
            i_skip += 1;
            continue;
        }
        // folder titles stay unique: never file a second same-title score into one folder
        let title: String = tx.query_row("SELECT title FROM scores WHERE id=?1", [sid], |r| r.get(0))?;
        let clash: i64 = tx.query_row(
            "SELECT COUNT(*) FROM library_items i JOIN scores s ON s.id=i.score_id
             WHERE i.folder_id=?1 AND s.title=?2",
            rusqlite::params![folder_id, title],
            |r| r.get(0),
        )?;
        if clash > 0 {
            i_skip += 1;
            continue;
        }
        tx.execute(
            "INSERT INTO library_items(folder_id, title, score_id, sort, created_at) VALUES(?1,?2,?3,?4,?5)",
            rusqlite::params![folder_id, title, sid, int_of(it, "sort", 0), now],
        )?;
        i_new += 1;
    }

    let (mut ci_new, mut ci_skip) = (0i64, 0i64);
    for it in arr(&bundle, "courseItems") {
        let cat_id = match opt_str(it, "categoryKey").and_then(|k| cat_map.get(&k)) {
            Some(id) => *id,
            None => {
                ci_skip += 1;
                continue;
            }
        };
        let sid = match opt_str(it, "scoreKey").and_then(|k| score_map.get(&k)) {
            Some(id) => *id,
            None => {
                ci_skip += 1;
                continue;
            }
        };
        let dup: i64 = tx.query_row(
            "SELECT COUNT(*) FROM course_items WHERE category_id=?1 AND score_id=?2",
            rusqlite::params![cat_id, sid],
            |r| r.get(0),
        )?;
        if dup > 0 {
            ci_skip += 1;
            continue;
        }
        tx.execute(
            "INSERT INTO course_items(category_id, title, score_id, sort, created_at) VALUES(?1,?2,?3,?4,?5)",
            rusqlite::params![cat_id, str_of(it, "title"), sid, int_of(it, "sort", 0), now],
        )?;
        ci_new += 1;
    }

    let (mut t_new, mut t_upd, mut t_skip, mut t_same) = (0i64, 0i64, 0i64, 0i64);
    for t in arr(&bundle, "tempoTasks") {
        let name = str_of(t, "name").trim().to_string();
        if name.is_empty() {
            t_skip += 1;
            continue;
        }
        let program = t.get("program").cloned().unwrap_or(json!({}));
        let prog_text = serde_json::to_string(&program).map_err(|e| bad("serialize", e.to_string()))?;
        let created_at = opt_str(t, "createdAt").unwrap_or_else(|| now.clone());
        let updated_at = opt_str(t, "updatedAt").unwrap_or_else(|| now.clone());
        match task_decision(&tx, &name, &program)? {
            Decision::New => {
                tx.execute(
                    "INSERT INTO tempo_tasks(name, program, created_at, updated_at) VALUES(?1,?2,?3,?4)",
                    rusqlite::params![name, prog_text, created_at, updated_at],
                )?;
                t_new += 1;
            }
            Decision::Same(_) => t_same += 1,
            Decision::Conflict(id) => match mode {
                "skip" => t_skip += 1,
                "overwrite" => {
                    tx.execute(
                        "UPDATE tempo_tasks SET program=?2, updated_at=?3 WHERE id=?1",
                        rusqlite::params![id, prog_text, now],
                    )?;
                    t_upd += 1;
                }
                _ => {
                    let fresh = unique_name(&tx, "tempo_tasks", "name", &name)?;
                    tx.execute(
                        "INSERT INTO tempo_tasks(name, program, created_at, updated_at) VALUES(?1,?2,?3,?4)",
                        rusqlite::params![fresh, prog_text, created_at, updated_at],
                    )?;
                    t_new += 1;
                }
            },
        }
    }

    Ok(json!({
        "scores": { "added": s_new, "updated": s_upd, "unchanged": s_same, "skipped": s_skip },
        "libraryFolders": { "added": f_new, "reused": f_reuse },
        "libraryItems": { "added": i_new, "skipped": i_skip },
        "courseCategories": { "added": c_new, "reused": c_reuse },
        "courseItems": { "added": ci_new, "skipped": ci_skip },
        "tempoTasks": { "added": t_new, "updated": t_upd, "unchanged": t_same, "skipped": t_skip },
    }))
}

#[cfg(test)]
mod check {
    use super::*;

    fn conn_with_tree() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE library_folders (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
             CREATE TABLE library_items (id INTEGER PRIMARY KEY AUTOINCREMENT, folder_id INTEGER, title TEXT NOT NULL, score_id INTEGER NOT NULL, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
             CREATE TABLE scores (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, data TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'user', course_ref TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}');
             CREATE TABLE tempo_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, program TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
        )
        .unwrap();
        conn
    }

    fn node(id: i64, parent_id: Option<i64>) -> Node {
        Node { id, parent_id, name: format!("n{id}"), sort: 0 }
    }

    #[test]
    fn subtree_lists_parents_before_children() {
        let nodes = vec![node(1, None), node(2, Some(1)), node(3, Some(2)), node(4, Some(1))];
        assert_eq!(subtree_ids(&nodes, 1).unwrap(), vec![1, 2, 4, 3]);
        assert_eq!(subtree_ids(&nodes, 3).unwrap(), vec![3]);
        assert!(subtree_ids(&nodes, 9).is_err());
    }

    #[test]
    fn same_score_is_detected_as_in_sync() {
        let conn = conn_with_tree();
        conn.execute(
            "INSERT INTO scores(id, title, data, created_at, updated_at) VALUES(7, 'A', '{\"b\":1,\"a\":2}', 't', 't')",
            [],
        )
        .unwrap();
        let data: Value = serde_json::from_str("{\"a\":2,\"b\":1}").unwrap();
        assert!(matches!(score_decision(&conn, "A", &data).unwrap(), Decision::Same(7)));
        assert!(matches!(score_decision(&conn, "A", &json!({"a": 3})).unwrap(), Decision::Conflict(7)));
        assert!(matches!(score_decision(&conn, "B", &data).unwrap(), Decision::New));
    }

    #[test]
    fn copy_suffix_avoids_taken_names() {
        let conn = conn_with_tree();
        conn.execute("INSERT INTO tempo_tasks(name, program, created_at, updated_at) VALUES('X 副本','{}','t','t')", []).unwrap();
        assert_eq!(unique_name(&conn, "tempo_tasks", "name", "X").unwrap(), "X 副本2");
    }

    #[test]
    fn tree_keys_resolve_in_any_order_and_reuse_same_name() {
        let conn = conn_with_tree();
        conn.execute(
            "INSERT INTO library_folders(id, parent_id, name, sort, created_at) VALUES(5, NULL, 'root', 0, 't')",
            [],
        )
        .unwrap();
        let entries = vec![
            json!({"key": "f2", "parentKey": "f1", "name": "kid", "sort": 1}),
            json!({"key": "f1", "parentKey": null, "name": "root", "sort": 0}),
        ];
        let (mut added, mut reused) = (0i64, 0i64);
        let map = resolve_tree(&conn, "library_folders", &entries, "t", &mut added, &mut reused).unwrap();
        assert_eq!(map["f1"], 5);
        assert_eq!(reused, 1);
        assert_eq!(added, 1);
        let kid = map["f2"];
        let child_parent: Option<i64> = conn
            .query_row("SELECT parent_id FROM library_folders WHERE id=?1", [kid], |r| r.get(0))
            .unwrap();
        assert_eq!(child_parent, Some(5));

        let dangling = vec![json!({"key": "f9", "parentKey": "f404", "name": "orphan", "sort": 0})];
        let (mut a2, mut r2) = (0i64, 0i64);
        assert!(resolve_tree(&conn, "library_folders", &dangling, "t", &mut a2, &mut r2).is_err());
    }

    fn full_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        for sql in [
            include_str!("../migrations/001_init.sql"),
            include_str!("../migrations/002_custom_courses.sql"),
            include_str!("../migrations/003_library.sql"),
            include_str!("../migrations/004_category_nesting.sql"),
            include_str!("../migrations/006_tempo_tasks.sql"),
        ] {
            conn.execute_batch(sql).unwrap();
        }
        conn
    }

    #[test]
    fn all_scope_roundtrip_keeps_structure_and_is_idempotent() {
        let src = full_db();
        src.execute(
            "INSERT INTO scores(id, title, data, source, created_at, updated_at, meta)
             VALUES(11, '基础节奏', '{\"resolution\":4}', 'user', 'a', 'b', '{\"tags\":\"x\"}')",
            [],
        )
        .unwrap();
        src.execute(
            "INSERT INTO scores(id, title, data, created_at, updated_at) VALUES(12, '双踩', '{\"resolution\":8}', 'a', 'b')",
            [],
        )
        .unwrap();
        src.execute("INSERT INTO library_folders(id, parent_id, name, sort, created_at) VALUES(21, NULL, '基本功', 0, 't')", []).unwrap();
        src.execute("INSERT INTO library_folders(id, parent_id, name, sort, created_at) VALUES(22, 21, '进阶', 0, 't')", []).unwrap();
        src.execute("INSERT INTO library_items(folder_id, title, score_id, sort, created_at) VALUES(21, '基础节奏', 11, 0, 't')", []).unwrap();
        src.execute("INSERT INTO library_items(folder_id, title, score_id, sort, created_at) VALUES(22, '双踩', 12, 0, 't')", []).unwrap();
        src.execute("INSERT INTO course_categories(id, parent_id, name, sort, created_at) VALUES(31, NULL, '我的课程', 0, 't')", []).unwrap();
        src.execute("INSERT INTO course_items(category_id, title, score_id, sort, created_at) VALUES(31, '第一课', 11, 0, 't')", []).unwrap();
        src.execute("INSERT INTO tempo_tasks(name, program, created_at, updated_at) VALUES('提速', '{\"steps\":[]}', 't', 't')", []).unwrap();

        let bundle = build_bundle(&src, "all", None, None, None, None).unwrap();
        assert_eq!(arr(&bundle, "scores").len(), 2);
        assert_eq!(arr(&bundle, "libraryFolders").len(), 2);
        assert_eq!(arr(&bundle, "libraryItems").len(), 2);
        assert_eq!(arr(&bundle, "courseItems").len(), 1);
        assert_eq!(arr(&bundle, "tempoTasks").len(), 1);

        let dst = full_db();
        let r1 = apply_bundle(&dst, &bundle, "skip").unwrap();
        assert_eq!(r1["scores"]["added"], 2);
        assert_eq!(r1["libraryFolders"]["added"], 2);
        assert_eq!(r1["libraryItems"]["added"], 2);
        assert_eq!(r1["courseCategories"]["added"], 1);
        assert_eq!(r1["courseItems"]["added"], 1);
        assert_eq!(r1["tempoTasks"]["added"], 1);

        // nesting and score references survive the id remap
        let parent_id: i64 = dst
            .query_row("SELECT id FROM library_folders WHERE name='基本功'", [], |r| r.get(0))
            .unwrap();
        let child_parent: i64 = dst
            .query_row("SELECT parent_id FROM library_folders WHERE name='进阶'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(child_parent, parent_id);
        let filed: i64 = dst
            .query_row(
                "SELECT COUNT(*) FROM library_items i JOIN scores s ON s.id=i.score_id WHERE s.title='双踩'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(filed, 1);
        let meta_kept: String = dst
            .query_row("SELECT meta FROM scores WHERE title='基础节奏'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(meta_kept, "{\"tags\":\"x\"}");

        // replaying the same package changes nothing
        let r2 = apply_bundle(&dst, &bundle, "skip").unwrap();
        assert_eq!(r2["scores"]["added"], 0);
        assert_eq!(r2["scores"]["unchanged"], 2);
        assert_eq!(r2["libraryFolders"]["added"], 0);
        assert_eq!(r2["libraryFolders"]["reused"], 2);
        assert_eq!(r2["libraryItems"]["added"], 0);
        assert_eq!(r2["courseItems"]["added"], 0);
        assert_eq!(r2["tempoTasks"]["unchanged"], 1);
        let total: i64 = dst.query_row("SELECT COUNT(*) FROM scores", [], |r| r.get(0)).unwrap();
        assert_eq!(total, 2);
    }

    #[test]
    fn conflict_modes_skip_keep_both_and_overwrite() {
        let src = full_db();
        src.execute("INSERT INTO scores(title, data, created_at, updated_at) VALUES('共用', '{\"v\":2}', 't', 't')", []).unwrap();
        src.execute("INSERT INTO tempo_tasks(name, program, created_at, updated_at) VALUES('共用任务', '{\"v\":2}', 't', 't')", []).unwrap();
        let bundle = build_bundle(&src, "all", None, None, None, None).unwrap();

        let dst = full_db();
        dst.execute("INSERT INTO scores(title, data, created_at, updated_at) VALUES('共用', '{\"v\":1}', 't', 't')", []).unwrap();
        dst.execute("INSERT INTO tempo_tasks(name, program, created_at, updated_at) VALUES('共用任务', '{\"v\":1}', 't', 't')", []).unwrap();

        let (sc, tc) = conflict_names(&dst, &bundle).unwrap();
        assert_eq!(sc, vec!["共用".to_string()]);
        assert_eq!(tc, vec!["共用任务".to_string()]);

        let skip = apply_bundle(&dst, &bundle, "skip").unwrap();
        assert_eq!(skip["scores"]["skipped"], 1);
        assert_eq!(skip["tempoTasks"]["skipped"], 1);
        let kept: String = dst.query_row("SELECT data FROM scores WHERE title='共用'", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, "{\"v\":1}");

        let both = apply_bundle(&dst, &bundle, "keep_both").unwrap();
        assert_eq!(both["scores"]["added"], 1);
        assert_eq!(both["tempoTasks"]["added"], 1);
        let twins: i64 = dst
            .query_row("SELECT COUNT(*) FROM scores WHERE title LIKE '共用%'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(twins, 2);

        let over = apply_bundle(&dst, &bundle, "overwrite").unwrap();
        assert_eq!(over["scores"]["updated"], 1);
        assert_eq!(over["tempoTasks"]["updated"], 1);
        let stored: String = dst.query_row("SELECT data FROM scores WHERE title='共用'", [], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&stored).unwrap(), json!({"v": 2}));
    }

    #[test]
    fn subtree_scopes_only_take_their_own_scores() {
        let src = full_db();
        src.execute("INSERT INTO scores(id, title, data, created_at, updated_at) VALUES(1, '内', '{}', 't', 't')", []).unwrap();
        src.execute("INSERT INTO scores(id, title, data, created_at, updated_at) VALUES(2, '外', '{}', 't', 't')", []).unwrap();
        src.execute("INSERT INTO library_folders(id, parent_id, name, sort, created_at) VALUES(1, NULL, '夹', 0, 't')", []).unwrap();
        src.execute("INSERT INTO library_items(folder_id, title, score_id, sort, created_at) VALUES(1, '内', 1, 0, 't')", []).unwrap();

        let sub = build_bundle(&src, "library_folder", Some(1), None, None, None).unwrap();
        assert_eq!(arr(&sub, "scores").len(), 1);
        assert_eq!(str_of(&arr(&sub, "scores")[0], "title"), "内");
        assert_eq!(arr(&sub, "libraryItems").len(), 1);

        let one = build_bundle(&src, "score", None, None, Some(2), None).unwrap();
        assert_eq!(arr(&one, "scores").len(), 1);
        assert_eq!(arr(&one, "libraryFolders").len(), 0);

        assert!(build_bundle(&src, "library_folder", Some(99), None, None, None).is_err());
        assert!(build_bundle(&src, "nope", None, None, None, None).is_err());
    }
}
