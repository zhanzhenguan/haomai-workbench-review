export const editingDistSecuritySql = `
ALTER TABLE editing_dist_events RENAME TO editing_dist_events_old;
ALTER TABLE editing_dist_event_ids RENAME TO editing_dist_event_ids_old;
CREATE TABLE editing_dist_event_ids (
  demo INTEGER NOT NULL, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL, received_at INTEGER NOT NULL, reporter TEXT,
  PRIMARY KEY(demo,group_id,event_id)
) WITHOUT ROWID;
CREATE TABLE editing_dist_events (
  demo INTEGER NOT NULL, event_id TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, event TEXT NOT NULL, window TEXT NOT NULL, task_id TEXT, stage TEXT,
  error_code TEXT, issue_id TEXT REFERENCES editing_dist_issues(id) ON DELETE SET NULL, json TEXT NOT NULL,
  PRIMARY KEY(demo,group_id,event_id),
  FOREIGN KEY(demo,group_id,event_id) REFERENCES editing_dist_event_ids(demo,group_id,event_id) ON DELETE CASCADE
) WITHOUT ROWID;
INSERT INTO editing_dist_event_ids(demo,group_id,event_id,received_at)
  SELECT demo,group_id,lower(event_id),max(received_at) FROM editing_dist_event_ids_old GROUP BY demo,group_id,lower(event_id);
INSERT OR IGNORE INTO editing_dist_events
  SELECT demo,lower(event_id),group_id,at,event,window,task_id,stage,error_code,issue_id,json FROM editing_dist_events_old;
DROP TABLE editing_dist_events_old;
DROP TABLE editing_dist_event_ids_old;
CREATE INDEX editing_dist_event_ids_age ON editing_dist_event_ids(received_at);
CREATE INDEX editing_dist_event_daily ON editing_dist_events(group_id,event,at,task_id);
CREATE INDEX editing_dist_event_task ON editing_dist_events(group_id,stage,task_id,at DESC) WHERE event='stage_fail';
CREATE INDEX editing_dist_event_success ON editing_dist_events(group_id,stage,at) WHERE event='stage_end';
CREATE TABLE editing_dist_budgets (
  scope TEXT NOT NULL, bucket INTEGER NOT NULL, count INTEGER NOT NULL, bytes INTEGER NOT NULL,
  PRIMARY KEY(scope,bucket)
) WITHOUT ROWID;
CREATE INDEX editing_dist_logs_age ON editing_dist_logs(completed_at);
ALTER TABLE editing_dist_uploads ADD COLUMN target TEXT;
CREATE INDEX editing_dist_upload_target ON editing_dist_uploads(demo,owner,kind,target,expires_at);
CREATE TABLE editing_dist_upload_garbage (
  object_key TEXT PRIMARY KEY, created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX editing_dist_upload_garbage_age ON editing_dist_upload_garbage(created_at);
`;
