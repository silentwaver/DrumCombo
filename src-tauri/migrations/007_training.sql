-- training plans and the training calendar
CREATE TABLE IF NOT EXISTS training_plans (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'custom',   -- technique | song | mixed | custom
  status      TEXT NOT NULL DEFAULT 'active',   -- active | paused | done | archived
  start_date  TEXT,                             -- optional, NULL = 长期计划
  end_date    TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- a plan references scores; training params live here, never on the score body
CREATE TABLE IF NOT EXISTS training_plan_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id    INTEGER NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
  score_id   INTEGER NOT NULL REFERENCES scores(id) ON DELETE CASCADE,
  sort       INTEGER NOT NULL DEFAULT 0,
  target_bpm INTEGER,
  start_bpm  INTEGER,
  minutes    REAL,
  repeats    INTEGER,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- calendar entries: a snapshot of the params at scheduling time
CREATE TABLE IF NOT EXISTS training_tasks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  date         TEXT NOT NULL,                   -- YYYY-MM-DD
  sort         INTEGER NOT NULL DEFAULT 0,
  plan_id      INTEGER REFERENCES training_plans(id) ON DELETE SET NULL,
  plan_item_id INTEGER REFERENCES training_plan_items(id) ON DELETE SET NULL,
  score_id     INTEGER NOT NULL REFERENCES scores(id) ON DELETE CASCADE,
  target_bpm   INTEGER,
  start_bpm    INTEGER,
  minutes      REAL,
  repeats      INTEGER,
  note         TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | doing | done | partial | skipped
  achieved_bpm INTEGER,
  done_at      TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_training_tasks_date ON training_tasks(date);
CREATE INDEX IF NOT EXISTS idx_training_plan_items_plan ON training_plan_items(plan_id);
