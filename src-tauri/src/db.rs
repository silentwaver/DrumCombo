use anyhow::{Context, Result};
use rusqlite::Connection;
use std::path::Path;

pub struct Db(pub std::sync::Mutex<Connection>);

const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001_init.sql"),
    include_str!("../migrations/002_custom_courses.sql"),
    include_str!("../migrations/003_library.sql"),
    include_str!("../migrations/004_category_nesting.sql"),
    include_str!("../migrations/005_ai_chats.sql"),
    include_str!("../migrations/006_tempo_tasks.sql"),
    include_str!("../migrations/007_training.sql"),
];

pub fn open_and_migrate(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path).with_context(|| format!("open db {}", path.display()))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;

    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap_or(0);
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let target = (i + 1) as i64;
        if version < target {
            conn.execute_batch(sql)
                .with_context(|| format!("migration {target} failed"))?;
            conn.pragma_update(None, "user_version", target)?;
            log::info!("db migrated to v{target}");
        }
    }
    Ok(conn)
}
