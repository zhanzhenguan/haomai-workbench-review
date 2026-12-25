export const backlogMigration = {
  version: 28,
  name: 'statistics_backlog',
  sql: `
ALTER TABLE videos ADD COLUMN merged_into_video_id TEXT REFERENCES videos(id);
CREATE INDEX videos_merged_into ON videos(merged_into_video_id);
CREATE TABLE video_publish_restores (
 video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
 restored_at INTEGER NOT NULL, actor_id TEXT REFERENCES users(id)
);
CREATE TABLE editing_queue_snapshots (
 video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
 task_id TEXT, batch_id TEXT, state TEXT NOT NULL CHECK(state IN ('queued','running','awaiting_import','failed','cancelled','missing','unknown')),
 reason TEXT NOT NULL DEFAULT '', observed_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
 making_since INTEGER NOT NULL
);
CREATE TABLE folder_original_merges (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL,
 folder_video_id TEXT NOT NULL REFERENCES videos(id), original_video_id TEXT NOT NULL REFERENCES videos(id),
 before_json TEXT NOT NULL, after_json TEXT NOT NULL, applied_at INTEGER NOT NULL, undone_at INTEGER
);
CREATE UNIQUE INDEX folder_merge_active ON folder_original_merges(folder_video_id) WHERE undone_at IS NULL;
CREATE UNIQUE INDEX folder_merge_original_active ON folder_original_merges(original_video_id) WHERE undone_at IS NULL;
`,
};
