//! Wipe ALL local user/test data from the app-data DB before packaging.
//! Targets both the current and legacy identifier directories.
//! Personal-build convention: clean everything (scores, library, courses custom,
//! ai chats, settings, recents, analyses, practice sessions & progress).

use rusqlite::Connection;

fn main() {
    let base = std::env::var("APPDATA").expect("APPDATA env");
    let mut touched = false;
    for dir in ["com.drumcombo.app", "com.daci.studio"] {
        let db = std::path::Path::new(&base).join(dir).join("daci.db");
        if !db.exists() {
            continue;
        }
        touched = true;
        let conn = Connection::open(&db).expect("open db");
        for t in [
            "scores",
            "library_items",
            "library_folders",
            "course_items",
            "course_categories",
            "ai_chats",
            "settings",
            "recent_scores",
            "recent_files",
            "audio_analyses",
            "metronome_presets",
            "favorites",
            "practice_sessions",
            "course_progress",
        ] {
            let n = conn.execute(&format!("DELETE FROM {t}"), []).unwrap_or(0);
            if n > 0 {
                println!("{dir}/{t}: -{n} rows");
            }
        }
        let _ = conn.execute_batch("VACUUM;");
        println!("{dir}: cleaned");
    }
    if !touched {
        println!("no local data dirs found; nothing to clean");
    }
}
