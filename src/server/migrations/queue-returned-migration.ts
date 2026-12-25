export const queueReturnedMigration = {version:44,name:'editing_queue_returned_readers',sql:`
CREATE TABLE editing_queue_snapshots_next (
 video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
 task_id TEXT, batch_id TEXT,
 state TEXT NOT NULL CHECK(state IN ('queued','running','awaiting_import','returned','failed','cancelled','missing','unknown')),
 reason TEXT NOT NULL DEFAULT '', observed_at INTEGER NOT NULL, received_at INTEGER NOT NULL,
 making_since INTEGER NOT NULL
);
INSERT INTO editing_queue_snapshots_next SELECT * FROM editing_queue_snapshots;
DROP TABLE editing_queue_snapshots;
ALTER TABLE editing_queue_snapshots_next RENAME TO editing_queue_snapshots;
CREATE TRIGGER workspace_revision_editing_queue_snapshots_insert AFTER INSERT ON editing_queue_snapshots BEGIN UPDATE workspace_input_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER workspace_revision_editing_queue_snapshots_update AFTER UPDATE ON editing_queue_snapshots BEGIN UPDATE workspace_input_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER workspace_revision_editing_queue_snapshots_delete AFTER DELETE ON editing_queue_snapshots BEGIN UPDATE workspace_input_revision SET revision=revision+1 WHERE id=1; END;
CREATE INDEX editing_queue_observed_boundary ON editing_queue_snapshots(observed_at);
CREATE INDEX editing_queue_received_boundary ON editing_queue_snapshots(received_at);
CREATE TABLE editing_queue_readers (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
 created_by TEXT NOT NULL REFERENCES users(id), demo INTEGER NOT NULL CHECK(demo IN (0,1)),
 created_at INTEGER NOT NULL, revoked_at INTEGER, reported_at INTEGER
);
`};
