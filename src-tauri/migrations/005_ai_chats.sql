-- AI coach conversation sessions
CREATE TABLE IF NOT EXISTS ai_chats (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  messages   TEXT NOT NULL,           -- JSON array [{role,content}]
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
