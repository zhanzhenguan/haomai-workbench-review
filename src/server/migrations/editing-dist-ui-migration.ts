import {editingDistSecuritySql} from './editing-dist-security-migration.js';

export const editingDistUiMigration={version:59,name:'editing_distribution_ui',sql:`
ALTER TABLE editing_dist_windows ADD COLUMN title TEXT;
ALTER TABLE editing_dist_windows ADD COLUMN step INTEGER;
ALTER TABLE editing_dist_windows ADD COLUMN step_name TEXT;
ALTER TABLE editing_dist_windows ADD COLUMN step_at INTEGER;
ALTER TABLE editing_dist_issue_samples ADD COLUMN window TEXT;
ALTER TABLE editing_dist_issue_samples ADD COLUMN title TEXT;
ALTER TABLE editing_dist_issues ADD COLUMN step_name TEXT;
ALTER TABLE editing_dist_issues ADD COLUMN closed_window TEXT;
ALTER TABLE editing_dist_issues ADD COLUMN closed_title TEXT;
CREATE TABLE editing_dist_machines(
 group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, device_id TEXT NOT NULL,
 checked_at INTEGER NOT NULL, received_at INTEGER NOT NULL, json TEXT NOT NULL,
 PRIMARY KEY(group_id,device_id)
) WITHOUT ROWID;
CREATE INDEX editing_dist_machine_latest ON editing_dist_machines(group_id,checked_at DESC,received_at DESC);
CREATE TABLE editing_dist_stalls(
 group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, window_key TEXT NOT NULL,
 started_at INTEGER NOT NULL, issue_id TEXT NOT NULL REFERENCES editing_dist_issues(id) ON DELETE CASCADE,
 step INTEGER, PRIMARY KEY(group_id,window_key)
) WITHOUT ROWID;
CREATE TABLE editing_dist_rollbacks(
 group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE, from_version TEXT NOT NULL, to_version TEXT NOT NULL,
 requested_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE editing_dist_applied(
 group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE, version TEXT NOT NULL, at INTEGER NOT NULL
) WITHOUT ROWID;
${editingDistSecuritySql}`};
