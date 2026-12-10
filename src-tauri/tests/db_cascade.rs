//! Deleting a score body must cascade-remove all references (course items,
//! library items) per FK ON DELETE CASCADE + foreign_keys pragma.

use daci_studio_lib::db::open_and_migrate;

#[test]
fn score_delete_cascades_to_all_references() {
    let path = std::env::temp_dir().join(format!("daci_cascade_{}.db", std::process::id()));
    let _ = std::fs::remove_file(&path);
    let conn = open_and_migrate(&path).expect("migrate");

    conn.execute(
        "INSERT INTO scores(id, title, data, source, created_at, updated_at) VALUES(1,'t','{}','user','x','x')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO course_categories(id, name, sort, created_at) VALUES(1,'cat',1,'x')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO course_items(id, category_id, title, score_id, sort, created_at) VALUES(1,1,'t',1,1,'x')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO library_folders(id, name, sort, created_at) VALUES(1,'f',1,'x')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO library_items(id, folder_id, title, score_id, sort, created_at) VALUES(1,1,'t',1,1,'x')",
        [],
    )
    .unwrap();

    conn.execute("DELETE FROM scores WHERE id=1", []).unwrap();

    let course_refs: i64 = conn
        .query_row("SELECT COUNT(*) FROM course_items", [], |r| r.get(0))
        .unwrap();
    let lib_refs: i64 = conn
        .query_row("SELECT COUNT(*) FROM library_items", [], |r| r.get(0))
        .unwrap();
    assert_eq!(course_refs, 0, "course references must cascade-delete");
    assert_eq!(lib_refs, 0, "library references must cascade-delete");

    drop(conn);
    let _ = std::fs::remove_file(&path);
}
