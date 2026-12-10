-- DaCi Studio schema v1
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scores (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  data       TEXT NOT NULL,           -- DrumScore JSON
  source     TEXT NOT NULL DEFAULT 'user', -- user | course
  course_ref TEXT,                     -- setId:courseId:sectionId when from course
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS practice_sessions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,           -- metronome | score | course | midi | free
  detail      TEXT,
  bpm         INTEGER,
  minutes     REAL NOT NULL DEFAULT 0,
  started_at  TEXT NOT NULL,
  ended_at    TEXT
);

CREATE TABLE IF NOT EXISTS course_progress (
  section_id  TEXT PRIMARY KEY,
  status      TEXT NOT NULL DEFAULT 'in_progress', -- in_progress | done
  best_bpm    INTEGER,
  plays       INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS favorites (
  ref_id   TEXT PRIMARY KEY,           -- score:<id> | course:<setId>:<courseId>
  ref_type TEXT NOT NULL,
  added_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recent_files (
  path       TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,            -- audio | pdf
  opened_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audio_analyses (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  file_path  TEXT NOT NULL,
  result     TEXT NOT NULL,            -- beats/downbeats JSON
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS metronome_presets (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  config     TEXT NOT NULL,
  created_at TEXT NOT NULL
);
