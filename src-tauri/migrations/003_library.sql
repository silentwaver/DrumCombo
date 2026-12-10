-- score library with nested folders
CREATE TABLE IF NOT EXISTS library_folders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id  INTEGER REFERENCES library_folders(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS library_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id  INTEGER REFERENCES library_folders(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  score_id   INTEGER NOT NULL REFERENCES scores(id) ON DELETE CASCADE,
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- recently opened scores/courses in workbench (cap 10)
CREATE TABLE IF NOT EXISTS recent_scores (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,             -- 'score' | 'course'
  score_id   INTEGER,
  course_ref TEXT,
  title      TEXT NOT NULL,
  query      TEXT,
  opened_at  TEXT NOT NULL
);

-- user-editable metadata for scores
ALTER TABLE scores ADD COLUMN meta TEXT NOT NULL DEFAULT '{}';
