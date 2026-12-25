export const adPlanMigration = { version: 87, name: 'ad_plan_analysis', sql: `
CREATE TABLE ad_plan_batches (
 id INTEGER PRIMARY KEY, demo INTEGER NOT NULL CHECK(demo IN (0,1)),
 reader_id TEXT NOT NULL, batch_key TEXT NOT NULL, payload_hash TEXT NOT NULL,
 group_id TEXT NOT NULL, read_at INTEGER NOT NULL,
 UNIQUE(demo,reader_id,batch_key)
);
CREATE INDEX ad_plan_latest ON ad_plan_batches(demo,group_id,read_at DESC,id DESC);

CREATE TABLE ad_plan_packages (
 id INTEGER PRIMARY KEY, demo INTEGER NOT NULL CHECK(demo IN (0,1)),
 batch_id INTEGER NOT NULL REFERENCES ad_plan_batches(id), group_id TEXT NOT NULL, read_at INTEGER NOT NULL,
 reader_id TEXT NOT NULL, account_id TEXT REFERENCES accounts(id), talent_id TEXT, account_kind TEXT NOT NULL,
 product TEXT NOT NULL, name TEXT NOT NULL, prefix TEXT, bid REAL, roi REAL, hours REAL, clock TEXT,
 budget REAL, suffix TEXT, parse_error TEXT, mode TEXT, created_at INTEGER,
 cost_fen INTEGER NOT NULL, amount_fen INTEGER, orders INTEGER, status TEXT, raw TEXT NOT NULL
 CHECK(json_valid(raw) AND length(CAST(raw AS BLOB))<=4096)
);
CREATE INDEX ad_plan_batch_rows ON ad_plan_packages(batch_id,id);
CREATE INDEX ad_plan_product_group ON ad_plan_packages(demo,product,group_id);
CREATE INDEX ad_plan_prefix_group ON ad_plan_packages(demo,prefix,group_id);
CREATE INDEX ad_plan_account ON ad_plan_packages(account_id);

CREATE TABLE ad_read_requests (
 id INTEGER PRIMARY KEY, demo INTEGER NOT NULL CHECK(demo IN (0,1)), group_id TEXT NOT NULL,
 account_id TEXT REFERENCES accounts(id), talent_id TEXT, requested_by TEXT NOT NULL, requested_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','reading','done','failed')), queue_order INTEGER NOT NULL,
 reader_id TEXT, attempt INTEGER NOT NULL DEFAULT 0, started_at INTEGER, ended_at INTEGER, failure TEXT
);
CREATE UNIQUE INDEX ad_read_active_group ON ad_read_requests(demo,group_id) WHERE state IN ('queued','reading');
CREATE INDEX ad_read_fifo ON ad_read_requests(demo,state,queue_order);
CREATE INDEX ad_read_ended ON ad_read_requests(demo,ended_at DESC);
CREATE INDEX ad_read_account ON ad_read_requests(account_id);

CREATE TABLE ad_product_params (
 id TEXT NOT NULL, demo INTEGER NOT NULL CHECK(demo IN (0,1)), product TEXT, prefix TEXT,
 commission REAL NOT NULL, refund REAL NOT NULL DEFAULT 0.15, refund_source TEXT NOT NULL,
 min_profit REAL, max_profit REAL NOT NULL DEFAULT 0.30, step REAL NOT NULL DEFAULT 0.10,
 daily_limit INTEGER NOT NULL DEFAULT 3, bid_cap REAL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL,
 PRIMARY KEY(demo,id), UNIQUE(demo,product), UNIQUE(demo,prefix), CHECK(product IS NOT NULL OR prefix IS NOT NULL)
);

CREATE TABLE ad_suggestions (
 id INTEGER PRIMARY KEY, demo INTEGER NOT NULL CHECK(demo IN (0,1)), group_id TEXT NOT NULL,
 batch_id INTEGER NOT NULL REFERENCES ad_plan_batches(id), package_id INTEGER NOT NULL REFERENCES ad_plan_packages(id),
 prefix TEXT NOT NULL, limit_key TEXT NOT NULL, product TEXT NOT NULL, account_id TEXT REFERENCES accounts(id), talent_id TEXT,
 bid REAL, roi REAL, next_bid REAL, next_roi REAL, reason TEXT NOT NULL, created_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','confirmed','rejected','expired','executed')),
 decided_by TEXT, decided_at INTEGER, executed_at INTEGER, execution_result TEXT, UNIQUE(batch_id,limit_key)
);
CREATE INDEX ad_suggestion_scope ON ad_suggestions(demo,group_id,id DESC);
CREATE INDEX ad_suggestion_daily ON ad_suggestions(demo,limit_key,created_at);
CREATE INDEX ad_suggestion_cooldown ON ad_suggestions(demo,limit_key,decided_at);
CREATE INDEX ad_suggestion_expiry ON ad_suggestions(demo,created_at) WHERE state='pending';
CREATE INDEX ad_suggestion_account ON ad_suggestions(account_id);

CREATE TABLE ad_change_log (
 id INTEGER PRIMARY KEY, demo INTEGER NOT NULL CHECK(demo IN (0,1)), group_id TEXT,
 param_groups TEXT, suggestion_id INTEGER REFERENCES ad_suggestions(id), actor TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('suggest','confirm','reject','expire','params','execute','settings')),
 at INTEGER NOT NULL, before_json TEXT, after_json TEXT
);
CREATE INDEX ad_change_scope ON ad_change_log(demo,group_id,at DESC,id DESC);
CREATE INDEX ad_change_time ON ad_change_log(demo,at DESC,id DESC);

-- Cover the login evidence queries added to the management overview.
CREATE INDEX manage_login_reads ON account_reads(demo,account_id,result,captured_at) WHERE result IN ('ok','scan_required');
CREATE INDEX manage_login_publications ON publications(demo,account_id,COALESCE(published_at,event_at,created_at)) WHERE result='published';
CREATE INDEX manage_login_scan_items ON publish_items(demo,account_id) WHERE result='failed' AND message='要扫码';
CREATE INDEX manage_login_scan_events ON video_events(demo,video_id,occurred_at) WHERE type='scan_required';
CREATE INDEX manage_login_scan_results ON video_events(demo,json_extract(payload_json,'$.data.accountId'),occurred_at)
 WHERE type='publication_result' AND json_extract(payload_json,'$.data.result')='failed' AND json_extract(payload_json,'$.data.message')='要扫码';
` };
