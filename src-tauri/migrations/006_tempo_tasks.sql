-- saved tempo programs shared by metronome & workbench
CREATE TABLE IF NOT EXISTS tempo_tasks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  program    TEXT NOT NULL,          -- TempoProgram JSON
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
