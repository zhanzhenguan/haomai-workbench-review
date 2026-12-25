export const editingDistMigration = {
  version: 58,
  name: 'editing_distribution',
  sql: `
CREATE TABLE editing_dist_configs (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, json TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE editing_dist_controls (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  paused INTEGER NOT NULL CHECK(paused IN (0,1)), reason TEXT, by_name TEXT NOT NULL, at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE editing_dist_packs (
  demo INTEGER NOT NULL, name TEXT NOT NULL, version TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
  manifest_json TEXT NOT NULL, published_at INTEGER NOT NULL, published_by TEXT NOT NULL,
  PRIMARY KEY(demo,name,version)
) WITHOUT ROWID;
CREATE TABLE editing_dist_targets (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  demo INTEGER NOT NULL, name TEXT NOT NULL, version TEXT NOT NULL,
  PRIMARY KEY(group_id,name),
  FOREIGN KEY(demo,name,version) REFERENCES editing_dist_packs(demo,name,version)
) WITHOUT ROWID;
CREATE TABLE editing_dist_target_history (
  id INTEGER PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  before_json TEXT NOT NULL, after_json TEXT NOT NULL, by_name TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX editing_dist_history_group ON editing_dist_target_history(group_id,id DESC);
CREATE TABLE editing_dist_rule_releases (
  demo INTEGER NOT NULL, version INTEGER NOT NULL,
  group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,
  published_at INTEGER NOT NULL, published_by TEXT NOT NULL,
  PRIMARY KEY(demo,version)
) WITHOUT ROWID;
CREATE INDEX editing_dist_rule_scope ON editing_dist_rule_releases(demo,group_id,version DESC);
CREATE TABLE editing_dist_rules (
  demo INTEGER NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
  PRIMARY KEY(demo,version,path),
  FOREIGN KEY(demo,version) REFERENCES editing_dist_rule_releases(demo,version) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE editing_dist_event_ids (
  demo INTEGER NOT NULL, event_id TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, received_at INTEGER NOT NULL,
  PRIMARY KEY(demo,event_id)
) WITHOUT ROWID;
CREATE INDEX editing_dist_event_ids_age ON editing_dist_event_ids(received_at);
CREATE TABLE editing_dist_issues (
  id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  error_code TEXT NOT NULL, stage TEXT NOT NULL, fingerprint TEXT NOT NULL, first_line TEXT NOT NULL,
  first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, count INTEGER NOT NULL,
  closed_at INTEGER, closed_by TEXT
);
CREATE UNIQUE INDEX editing_dist_issue_open_key
  ON editing_dist_issues(group_id,error_code,stage,fingerprint) WHERE closed_at IS NULL;
CREATE INDEX editing_dist_issue_group_dates ON editing_dist_issues(group_id,closed_at,last_at DESC);
CREATE TABLE editing_dist_events (
  demo INTEGER NOT NULL, event_id TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, event TEXT NOT NULL, window TEXT NOT NULL, task_id TEXT, stage TEXT,
  error_code TEXT, issue_id TEXT REFERENCES editing_dist_issues(id) ON DELETE SET NULL, json TEXT NOT NULL,
  PRIMARY KEY(demo,event_id),
  FOREIGN KEY(demo,event_id) REFERENCES editing_dist_event_ids(demo,event_id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX editing_dist_event_daily ON editing_dist_events(group_id,event,at,task_id);
CREATE INDEX editing_dist_event_task ON editing_dist_events(group_id,stage,task_id,at DESC)
  WHERE event='stage_fail';
CREATE INDEX editing_dist_event_success ON editing_dist_events(group_id,stage,at)
  WHERE event='stage_end';
CREATE TABLE editing_dist_issue_samples (
  issue_id TEXT NOT NULL REFERENCES editing_dist_issues(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL, at INTEGER NOT NULL, task_id TEXT,
  PRIMARY KEY(issue_id,event_id)
) WITHOUT ROWID;
CREATE INDEX editing_dist_issue_sample_order ON editing_dist_issue_samples(issue_id,at DESC,event_id DESC);
CREATE TABLE editing_dist_windows (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, window_key TEXT NOT NULL,
  name TEXT NOT NULL, worker TEXT, seen_at INTEGER NOT NULL, heartbeat_at INTEGER,
  busy INTEGER NOT NULL, busy_since INTEGER, paused INTEGER NOT NULL, task_id TEXT, stage TEXT,
  activity_at INTEGER, state_at INTEGER NOT NULL, versions_json TEXT NOT NULL,
  PRIMARY KEY(group_id,window_key)
) WITHOUT ROWID;
CREATE TABLE editing_dist_quota (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  percent REAL NOT NULL, at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE editing_dist_uploads (
  id TEXT PRIMARY KEY, demo INTEGER NOT NULL, owner TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('pack','rules','log')),
  input_json TEXT NOT NULL, expires_at INTEGER NOT NULL, result_json TEXT
) WITHOUT ROWID;
CREATE INDEX editing_dist_upload_age ON editing_dist_uploads(expires_at);
CREATE TABLE editing_dist_logs (
  id TEXT PRIMARY KEY, demo INTEGER NOT NULL, event_id TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, completed_at INTEGER NOT NULL,
  UNIQUE(demo,group_id,event_id)
) WITHOUT ROWID;
`,
};
