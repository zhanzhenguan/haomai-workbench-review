export const deviceLogPullMigration={version:97,name:'device_log_pull',sql:`
ALTER TABLE clients ADD COLUMN log_pull INTEGER NOT NULL DEFAULT 0 CHECK(log_pull IN (0,1));
CREATE TABLE device_log_pulls (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('waiting','uploading','received','expired','failed')),
  claimed_at INTEGER,
  received_at INTEGER,
  bytes INTEGER,
  archive_key TEXT UNIQUE
);
CREATE UNIQUE INDEX device_log_pulls_active ON device_log_pulls(client_id) WHERE state IN ('waiting','uploading');
CREATE INDEX device_log_pulls_recent ON device_log_pulls(client_id,requested_at DESC);
CREATE INDEX device_log_pulls_received ON device_log_pulls(client_id,received_at DESC) WHERE state='received';
`};
