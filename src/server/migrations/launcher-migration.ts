// A separate worker identity and ledger; no dolphin reader/session keys are reused.
export const launcherMigration={version:46,name:'launcher_brake',sql:`
CREATE TABLE launcher_machines(
 id TEXT PRIMARY KEY,group_id TEXT NOT NULL REFERENCES groups(id),name TEXT NOT NULL,
 key_hash TEXT UNIQUE,code_hash TEXT UNIQUE,code_expires_at INTEGER,paired_at INTEGER,revoked_at INTEGER,
 hostname TEXT NOT NULL DEFAULT '',last_seen_at INTEGER,state TEXT NOT NULL DEFAULT 'idle',
 version TEXT NOT NULL DEFAULT '',running_talents_json TEXT NOT NULL DEFAULT '[]',message TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL
);
CREATE INDEX launcher_machines_group ON launcher_machines(group_id,revoked_at);
CREATE TABLE launcher_controls(
 group_id TEXT PRIMARY KEY REFERENCES groups(id),paused INTEGER NOT NULL CHECK(paused IN (0,1)),
 paused_by TEXT,paused_at INTEGER
);
CREATE TABLE launcher_limits(
 group_id TEXT NOT NULL REFERENCES groups(id),talent_id TEXT NOT NULL REFERENCES library_talents(id),
 limit_fen INTEGER NOT NULL CHECK(limit_fen>=0),PRIMARY KEY(group_id,talent_id)
);
CREATE TABLE launcher_leases(
 talent_id TEXT PRIMARY KEY REFERENCES library_talents(id),machine_id TEXT NOT NULL REFERENCES launcher_machines(id),
 lease_id TEXT NOT NULL,expires_at INTEGER NOT NULL,lease_size INTEGER NOT NULL
);
CREATE INDEX launcher_leases_machine ON launcher_leases(machine_id,lease_id);
CREATE TABLE launcher_plans(
 event_id TEXT PRIMARY KEY,machine_id TEXT NOT NULL REFERENCES launcher_machines(id),
 group_id TEXT NOT NULL REFERENCES groups(id),talent_id TEXT NOT NULL REFERENCES library_talents(id),
 day TEXT NOT NULL,budget_fen INTEGER NOT NULL CHECK(budget_fen>0),plan_type TEXT NOT NULL,scheduled_at INTEGER,
 state TEXT NOT NULL CHECK(state IN ('reserved','confirmed','not_submitted','unknown')),
 created_at INTEGER NOT NULL,result_at INTEGER,response_json TEXT NOT NULL
);
CREATE INDEX launcher_plans_day ON launcher_plans(group_id,day,talent_id,state);
CREATE INDEX launcher_plans_pending ON launcher_plans(created_at) WHERE state='reserved';
`};
