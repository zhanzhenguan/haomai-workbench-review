export const makeJobsMigration = {version:23,name:'producer_jobs_and_leases',sql:`
CREATE TABLE make_workers(
 id TEXT PRIMARY KEY,name TEXT NOT NULL,key_hash TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL,
 revoked_at INTEGER,heartbeat_at INTEGER,version TEXT NOT NULL DEFAULT '',active_jobs INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE make_jobs(
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),group_id TEXT NOT NULL REFERENCES groups(id),demo INTEGER NOT NULL,
 request_id TEXT NOT NULL,payload_hash TEXT NOT NULL,batch_id TEXT NOT NULL,variant INTEGER NOT NULL,count INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('clone','write')),mode TEXT CHECK(mode IN ('remake','rewrite')),
 source_type TEXT NOT NULL,source_id TEXT,source_group_id TEXT,source_key TEXT,
 parent_job_id TEXT REFERENCES make_jobs(id),reused_from_job_id TEXT REFERENCES make_jobs(id),
 product TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),talent TEXT NOT NULL DEFAULT '',
 content_type TEXT NOT NULL,instruction TEXT NOT NULL DEFAULT '',input_json TEXT NOT NULL CHECK(json_valid(input_json)),
 status TEXT NOT NULL CHECK(status IN ('queued','running','awaiting_confirmation','completed','failed','cancelled')),
 phase TEXT NOT NULL CHECK(phase IN ('plan','render','full')),needs_confirmation INTEGER NOT NULL,
 confirmed_lines_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(confirmed_lines_json)),script_confirmed_by TEXT REFERENCES users(id),script_confirmed_at INTEGER,
 progress_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(progress_json)),progress_version INTEGER NOT NULL DEFAULT 0,
 estimated_points REAL,elapsed_ms INTEGER NOT NULL DEFAULT 0,result_json TEXT,
 failure_code TEXT,failure_reason TEXT,blocked_reason TEXT,assets_ready INTEGER NOT NULL DEFAULT 0,
 worker_id TEXT REFERENCES make_workers(id),lease_token TEXT,lease_expires_at INTEGER,claim_request_id TEXT,
 reclaim_count INTEGER NOT NULL DEFAULT 0,confirmed_by TEXT REFERENCES users(id),confirmed_at INTEGER,
 created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,started_at INTEGER,completed_at INTEGER,
 UNIQUE(user_id,request_id,variant),CHECK((kind='write' AND mode IS NULL) OR (kind='clone' AND mode IS NOT NULL))
);
CREATE INDEX make_jobs_queue ON make_jobs(status,assets_ready,blocked_reason,created_at);
CREATE INDEX make_jobs_group ON make_jobs(group_id,created_at DESC);
CREATE INDEX make_jobs_source ON make_jobs(source_key,status);
CREATE UNIQUE INDEX make_jobs_claim ON make_jobs(worker_id,claim_request_id) WHERE claim_request_id IS NOT NULL;
CREATE TABLE make_uploads(
 id TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES make_jobs(id),kind TEXT NOT NULL,relative_path TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE,mime TEXT NOT NULL,bytes INTEGER NOT NULL,created_at INTEGER NOT NULL,uploaded_at INTEGER,
 UNIQUE(job_id,kind,relative_path)
);
`};
