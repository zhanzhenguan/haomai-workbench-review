export const editingDistSnapshotMigration={version:74,name:'editing_distribution_queue_snapshots',sql:`
CREATE TABLE editing_dist_queue_snapshots (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  window_key TEXT NOT NULL, event_id TEXT NOT NULL, snapshot_at INTEGER NOT NULL, json TEXT NOT NULL,
  PRIMARY KEY(group_id,window_key)
) WITHOUT ROWID;
CREATE TABLE editing_dist_queue_daily (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  day TEXT NOT NULL, root TEXT NOT NULL, window_key TEXT NOT NULL,
  event_id TEXT NOT NULL, snapshot_at INTEGER NOT NULL, json TEXT NOT NULL,
  PRIMARY KEY(group_id,day,root)
) WITHOUT ROWID;
CREATE INDEX editing_dist_queue_daily_day ON editing_dist_queue_daily(day);
`};
