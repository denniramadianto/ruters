CREATE TABLE IF NOT EXISTS bots (
  username TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  credential_hash TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  bot_username TEXT NOT NULL,
  chat_id INTEGER NOT NULL,
  thread_id INTEGER,
  message_id INTEGER,
  authority TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'message',
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  lock_until INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_claim ON tasks(bot_username, status, created_at);
CREATE TABLE IF NOT EXISTS updates_seen (
  bot_username TEXT NOT NULL,
  update_id INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (bot_username, update_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  thread_id INTEGER,
  from_username TEXT,
  text TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS topics (
  task_id TEXT PRIMARY KEY,
  chat_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  file_id TEXT,
  file_name TEXT,
  size INTEGER,
  sha256 TEXT,
  recipient TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS skills_pending (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT,
  sha256 TEXT,
  sender TEXT,
  recipient TEXT NOT NULL,
  classification TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE TABLE IF NOT EXISTS heartbeats (
  bot_username TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  uptime_sec INTEGER,
  status_json TEXT
);
CREATE TABLE IF NOT EXISTS pairing (
  bot_username TEXT PRIMARY KEY,
  token_hash TEXT,
  expires_at INTEGER,
  paired_admin_id INTEGER
);
INSERT OR IGNORE INTO bots(username, role, created_at) VALUES
  ('muse1debot','koordinator',0),
  ('muse2debot','video-editor',0),
  ('muse3debot','helper',0),
  ('muse4debot','helper',0);
