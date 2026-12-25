export const qihaoMigration = {version:75,name:'qihao',sql:`
CREATE TABLE qihao_settings (
 group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
 fan_gate INTEGER NOT NULL DEFAULT 10000 CHECK(fan_gate>0),
 cooldown_days INTEGER NOT NULL DEFAULT 3 CHECK(cooldown_days>=0),
 sample_days INTEGER NOT NULL DEFAULT 3 CHECK(sample_days BETWEEN 1 AND 14),
 top_fraction REAL NOT NULL DEFAULT 0.3 CHECK(top_fraction>0 AND top_fraction<=0.5),
 bottom_fraction REAL NOT NULL DEFAULT 0.3 CHECK(bottom_fraction>0 AND bottom_fraction<=0.5),
 bottom_accounts INTEGER NOT NULL DEFAULT 2 CHECK(bottom_accounts>0),
 stuck_min INTEGER NOT NULL DEFAULT 30 CHECK(stuck_min>=0),
 stuck_rate REAL NOT NULL DEFAULT 0.012 CHECK(stuck_rate>=0),
 violation_days INTEGER NOT NULL DEFAULT 3 CHECK(violation_days BETWEEN 0 AND 30),
 morning TEXT NOT NULL DEFAULT '09:00',
 evening TEXT NOT NULL DEFAULT '19:00',
 schedule_at TEXT NOT NULL DEFAULT '06:30',
 made_daily_limit INTEGER NOT NULL DEFAULT 0 CHECK(made_daily_limit>=0)
);
INSERT INTO qihao_settings(group_id) SELECT id FROM groups;
CREATE TRIGGER qihao_new_group AFTER INSERT ON groups BEGIN
 INSERT INTO qihao_settings(group_id) VALUES(NEW.id);
END;
CREATE TABLE qihao_talents (
 group_id TEXT NOT NULL REFERENCES groups(id),
 talent_id TEXT NOT NULL REFERENCES library_talents(id),
 main_account TEXT NOT NULL DEFAULT '',
 author TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(group_id,talent_id)
);
CREATE TABLE qihao_accounts (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
 group_id TEXT NOT NULL REFERENCES groups(id),
 talent_id TEXT NOT NULL REFERENCES library_talents(id),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
CREATE TABLE qihao_made (
 video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
 group_id TEXT NOT NULL REFERENCES groups(id),
 talent_id TEXT NOT NULL REFERENCES library_talents(id),
 user_id TEXT NOT NULL REFERENCES users(id),
 created_at INTEGER NOT NULL
);
CREATE INDEX qihao_made_talent ON qihao_made(group_id,talent_id);
CREATE TABLE qihao_source_flags (
 group_id TEXT NOT NULL REFERENCES groups(id),
 talent_id TEXT NOT NULL REFERENCES library_talents(id),
 source_id TEXT NOT NULL,
 source_key TEXT NOT NULL DEFAULT '',
 excluded INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(group_id,talent_id,source_id)
);
CREATE TABLE qihao_slots (
 id TEXT PRIMARY KEY,
 group_id TEXT NOT NULL REFERENCES groups(id),
 talent_id TEXT NOT NULL REFERENCES library_talents(id),
 account_id TEXT NOT NULL,
 source_id TEXT NOT NULL,
 source_key TEXT NOT NULL DEFAULT '',
 day INTEGER NOT NULL,
 period INTEGER NOT NULL CHECK(period IN (0,1)),
 scheduled_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','missed','published')),
 published_at INTEGER,
 external_id TEXT,
 UNIQUE(account_id,day,period),
 UNIQUE(day,source_id)
);
CREATE INDEX qihao_slot_source_history ON qihao_slots(source_id,published_at,account_id) WHERE status='published';
CREATE UNIQUE INDEX qihao_slot_work_day ON qihao_slots(day,source_key) WHERE source_key<>'';
CREATE INDEX qihao_slot_work_history ON qihao_slots(source_key,published_at) WHERE status='published' AND source_key<>'';
CREATE INDEX qihao_slot_day ON qihao_slots(day,account_id);
CREATE INDEX qihao_registered_slot ON source_files(user_id,json_extract(CASE WHEN json_valid(source_json) THEN source_json END,'$.qihao.slotId'))
 WHERE json_extract(CASE WHEN json_valid(source_json) THEN source_json END,'$.qihao.slotId') IS NOT NULL;
CREATE INDEX qihao_slot_film ON qihao_slots(group_id,published_at) WHERE status='published';
CREATE TABLE qihao_ranks (
 group_id TEXT NOT NULL REFERENCES groups(id),
 source_id TEXT NOT NULL,
 account_id TEXT NOT NULL,
 good INTEGER NOT NULL,
 bad INTEGER NOT NULL,
 PRIMARY KEY(group_id,source_id,account_id)
);
ALTER TABLE publish_items ADD COLUMN qihao_slot_id TEXT REFERENCES qihao_slots(id);
CREATE INDEX qihao_publish_item ON publish_items(qihao_slot_id) WHERE qihao_slot_id IS NOT NULL;
CREATE TRIGGER qihao_publication_confirmed AFTER UPDATE OF result,external_id,published_at ON publish_items
 WHEN NEW.qihao_slot_id IS NOT NULL AND NEW.result='published' AND NEW.external_id IS NOT NULL AND NEW.published_at IS NOT NULL
 BEGIN
  UPDATE qihao_slots SET status='published',published_at=NEW.published_at,external_id=NEW.external_id WHERE id=NEW.qihao_slot_id;
 END;
CREATE INDEX qihao_benchmark_author ON benchmarks(demo,author) WHERE deleted_at IS NULL;
CREATE INDEX qihao_account_talent ON accounts(demo,group_id,talent_id) WHERE retired_at IS NULL;
`};
