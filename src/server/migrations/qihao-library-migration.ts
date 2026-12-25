export const qihaoLibraryMigration={version:84,name:'qihao_source_library_and_auto_publish',sql:`
ALTER TABLE qihao_settings ADD COLUMN repeat_days INTEGER NOT NULL DEFAULT 7 CHECK(repeat_days>=0);
UPDATE qihao_settings SET made_daily_limit=0 WHERE made_daily_limit<>0;
ALTER TABLE qihao_slots ADD COLUMN is_repeat INTEGER NOT NULL DEFAULT 0 CHECK(is_repeat IN (0,1));
ALTER TABLE qihao_accounts ADD COLUMN auto_publish INTEGER NOT NULL DEFAULT 0 CHECK(auto_publish IN (0,1));
ALTER TABLE publish_items ADD COLUMN qihao_auto INTEGER NOT NULL DEFAULT 0 CHECK(qihao_auto IN (0,1));
CREATE TABLE qihao_auto_login_notices (
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 day INTEGER NOT NULL,
 PRIMARY KEY(account_id,day)
);
CREATE TABLE qihao_sources (
 id TEXT PRIMARY KEY,
 group_id TEXT NOT NULL REFERENCES groups(id),
 talent_id TEXT NOT NULL REFERENCES library_talents(id),
 demo INTEGER NOT NULL,
 platform TEXT NOT NULL CHECK(platform IN ('douyin','wechat','file')),
 original_url TEXT NOT NULL,
 dedup_key TEXT,
 title TEXT NOT NULL,
 caption TEXT NOT NULL DEFAULT '',
 likes INTEGER,
 cover_key TEXT,
 object_key TEXT,
 width INTEGER,
 height INTEGER,
 video_kbps INTEGER,
 duration REAL,
 added_by TEXT NOT NULL REFERENCES users(id),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'downloading' CHECK(status IN ('downloading','ready','failed')),
 reason TEXT NOT NULL DEFAULT '',
 video_bytes INTEGER,
 cover_bytes INTEGER
);
CREATE UNIQUE INDEX qihao_source_work ON qihao_sources(group_id,talent_id,demo,platform,dedup_key) WHERE dedup_key IS NOT NULL;
CREATE INDEX qihao_source_talent ON qihao_sources(group_id,talent_id,demo,created_at);
`};
