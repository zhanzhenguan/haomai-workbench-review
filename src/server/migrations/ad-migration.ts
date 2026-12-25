export const adMigration={version:26,name:'ad_haitun',sql:`
CREATE TABLE ad_readers(
 id TEXT PRIMARY KEY,name TEXT NOT NULL,key_hash TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL,
 revoked_at INTEGER,heartbeat_at INTEGER,version TEXT NOT NULL DEFAULT '',
 state TEXT NOT NULL DEFAULT 'paused' CHECK(state IN ('ok','need_login','abnormal','paused')),
 state_at INTEGER,token_expires_at INTEGER
);
CREATE TABLE ad_video_days(
 source TEXT NOT NULL,export_key TEXT NOT NULL,day TEXT NOT NULL,export_id TEXT NOT NULL,
 nickname TEXT NOT NULL,finder_username TEXT NOT NULL,product_id TEXT NOT NULL,product_name TEXT NOT NULL,
 published_at INTEGER NOT NULL,plan_num INTEGER NOT NULL,quota_fen INTEGER NOT NULL,cost_fen INTEGER NOT NULL,
 amount_fen INTEGER NOT NULL,orders INTEGER NOT NULL,net_amount_fen INTEGER NOT NULL,net_orders INTEGER NOT NULL,read_at INTEGER NOT NULL,
 PRIMARY KEY(source,export_key,day)
);
CREATE INDEX ad_video_days_day ON ad_video_days(day,export_key);
CREATE TABLE ad_video_snaps(
 source TEXT NOT NULL,export_key TEXT NOT NULL,day TEXT NOT NULL,read_at INTEGER NOT NULL,
 cost_fen INTEGER NOT NULL,amount_fen INTEGER NOT NULL,orders INTEGER NOT NULL,
 PRIMARY KEY(source,export_key,day,read_at)
);
CREATE INDEX ad_video_snaps_day ON ad_video_snaps(day,read_at);
CREATE TABLE ad_accounts(
 source TEXT NOT NULL,finder_username TEXT NOT NULL,nickname TEXT NOT NULL,cash_fen INTEGER NOT NULL,
 online INTEGER NOT NULL CHECK(online IN (0,1)),auth_at INTEGER,expires_at INTEGER,department TEXT NOT NULL,read_at INTEGER NOT NULL,
 PRIMARY KEY(source,finder_username)
);
CREATE TABLE ad_read_log(
 id INTEGER PRIMARY KEY,reader_id TEXT NOT NULL REFERENCES ad_readers(id),source TEXT NOT NULL,
 kind TEXT CHECK(kind IN ('today','final','backfill','accounts')),day TEXT,started_at INTEGER NOT NULL,finished_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('ok','need_login','abnormal','paused')),code TEXT,message TEXT NOT NULL,rows INTEGER NOT NULL
);
CREATE INDEX ad_read_log_source ON ad_read_log(source,finished_at DESC);
CREATE INDEX ad_read_log_finished ON ad_read_log(finished_at DESC);
CREATE INDEX account_stats_export_key ON account_stats(substr(external_id,8,26),account_id,external_id,captured_at DESC)
 WHERE substr(external_id,1,7)='export/' AND length(external_id)>=33;
`};
