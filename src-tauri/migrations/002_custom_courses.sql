-- user-managed course tree
CREATE TABLE IF NOT EXISTS course_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS course_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES course_categories(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  score_id    INTEGER NOT NULL REFERENCES scores(id) ON DELETE CASCADE,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
