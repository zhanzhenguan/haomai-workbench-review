const moveDemoGroup=(table:string,column='group_id',scope='demo=1')=>`
UPDATE ${table} SET ${column}='demo-'||${column}
 WHERE ${scope} AND ${column} IN (SELECT old_id FROM legacy_demo_groups);
`;
const splitDemoGroups=`
CREATE TEMP TABLE legacy_demo_groups(old_id TEXT PRIMARY KEY);
INSERT INTO legacy_demo_groups
 SELECT g.id FROM groups g WHERE g.demo=0 AND (
  EXISTS(SELECT 1 FROM users u WHERE u.demo=1 AND u.group_id=g.id)
  OR EXISTS(SELECT 1 FROM accounts a WHERE a.demo=1 AND a.group_id=g.id)
  OR EXISTS(SELECT 1 FROM style_samples s WHERE s.demo=1 AND s.group_id=g.id)
  OR EXISTS(SELECT 1 FROM make_jobs j WHERE j.demo=1 AND j.group_id=g.id)
  OR EXISTS(SELECT 1 FROM intros i WHERE i.demo=1 AND i.group_id=g.id)
  OR EXISTS(SELECT 1 FROM benchmarks b WHERE b.demo=1 AND b.first_group_id=g.id)
 );
INSERT INTO groups(id,name,demo,created_at)
 SELECT 'demo-'||g.id,g.name||'（演示）',1,g.created_at FROM groups g JOIN legacy_demo_groups m ON m.old_id=g.id
 WHERE NOT EXISTS(SELECT 1 FROM groups d WHERE d.id='demo-'||g.id AND d.demo=1);
${['users','accounts','product_aliases','intros','make_jobs','style_samples'].map(table=>moveDemoGroup(table)).join('')}
${moveDemoGroup('make_jobs','source_group_id')}
${moveDemoGroup('benchmarks','first_group_id')}
${moveDemoGroup('benchmark_collectors','group_id','benchmark_id IN (SELECT id FROM benchmarks WHERE demo=1)')}
${moveDemoGroup('style_layers','layer_id',"demo=1 AND layer='group'")}
${moveDemoGroup('style_activations','layer_id',"demo=1 AND layer='group'")}
UPDATE OR IGNORE style_layers SET layer_id=substr(layer_id,1,instr(layer_id,'/'))||'demo-'||substr(layer_id,instr(layer_id,'/')+1)
 WHERE demo=1 AND layer='talent' AND instr(layer_id,'/')>0
 AND substr(layer_id,instr(layer_id,'/')+1) IN (SELECT old_id FROM legacy_demo_groups);
DROP TABLE legacy_demo_groups;
`;

export const permissionMediaMigration = {version:69,name:'scoped_style_and_frozen_uploads',sql:`
DROP INDEX style_sample_one_active;
CREATE UNIQUE INDEX style_sample_one_active ON style_samples(demo,talent_id,group_id) WHERE status IN ('queued','running','ready');
CREATE INDEX style_sample_group ON style_samples(demo,talent_id,group_id,created_at DESC);
WITH draft_group AS (
 SELECT s.*,COALESCE(
  (SELECT j.group_id FROM style_samples j JOIN groups g ON g.id=j.group_id
   WHERE j.demo=s.demo AND j.talent_id=s.layer_id AND j.draft_version=s.draft_version AND j.status<>'cancelled'
   ORDER BY j.created_at DESC LIMIT 1),
  (SELECT MIN(a.group_id) FROM accounts a JOIN groups g ON g.id=a.group_id
   WHERE a.demo=s.demo AND a.talent_id=s.layer_id AND a.retired_at IS NULL HAVING COUNT(DISTINCT a.group_id)=1)
 ) group_id FROM style_layers s WHERE s.layer='talent' AND (s.draft_json IS NOT NULL OR s.retained_json<>'{}')
)
INSERT INTO style_layers(demo,layer,layer_id,draft_json,draft_at,draft_by,draft_version,retained_json)
 SELECT demo,layer,layer_id||'/'||group_id,draft_json,draft_at,draft_by,draft_version,retained_json FROM draft_group WHERE group_id IS NOT NULL;
ALTER TABLE make_uploads ADD COLUMN stored_key TEXT;
ALTER TABLE make_workers ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1,2));
ALTER TABLE ad_readers ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1,2));
CREATE INDEX make_upload_object ON make_uploads(object_key);
CREATE TABLE benchmark_preview_sources (
 benchmark_id TEXT PRIMARY KEY REFERENCES benchmarks(id) ON DELETE CASCADE,
 source TEXT NOT NULL, sha256 TEXT NOT NULL,
 verified_by TEXT NOT NULL REFERENCES users(id), verified_at INTEGER NOT NULL
);
`};

export const permissionEnvironmentMigration = {version:70,name:'ad_and_producer_environment',sql:`
${splitDemoGroups}
CREATE TABLE scoped_ad_read_log (
 id INTEGER PRIMARY KEY, reader_id TEXT NOT NULL REFERENCES ad_readers(id), source TEXT NOT NULL,
 kind TEXT CHECK(kind IN ('today','final','backfill','accounts')), day TEXT, started_at INTEGER NOT NULL,
 finished_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('ok','need_login','abnormal','paused')),
 code TEXT, message TEXT NOT NULL, rows INTEGER NOT NULL, demo INTEGER NOT NULL CHECK(demo IN (0,1,2))
);
CREATE INDEX scoped_ad_read_environment ON scoped_ad_read_log(demo,source,finished_at DESC);

-- Legacy service credentials were issued with an audit record. Preserve its environment,
-- and isolate any credential that has no issuance record to substantiate its scope.
UPDATE ad_readers SET
 demo=COALESCE((SELECT demo FROM audit_logs WHERE action='ad_reader_issue' AND target_id=ad_readers.id ORDER BY created_at DESC LIMIT 1),2);
UPDATE make_workers SET
 demo=COALESCE((SELECT demo FROM audit_logs WHERE action='make_worker_issue' AND target_id=make_workers.id ORDER BY created_at DESC LIMIT 1),2);
INSERT INTO scoped_ad_read_log SELECT l.*,r.demo FROM ad_read_log l JOIN ad_readers r ON r.id=l.reader_id;
-- A historical row contains no reader ID. Exact ingest logs recover provenance.
-- Scope 2 retains unresolvable rows from sources that had demo or unverified traffic, outside all user and service scopes.
CREATE TEMP TABLE legacy_ad_mixed_sources(source TEXT PRIMARY KEY);
INSERT INTO legacy_ad_mixed_sources SELECT DISTINCT source FROM scoped_ad_read_log WHERE demo<>0;
CREATE TEMP TABLE legacy_ad_provenance(
 source TEXT,day TEXT,read_at INTEGER,scope INTEGER,PRIMARY KEY(source,day,read_at)
);
INSERT INTO legacy_ad_provenance
 SELECT source,COALESCE(day,''),finished_at,CASE WHEN MIN(demo)=MAX(demo) THEN MIN(demo) ELSE 2 END
 FROM scoped_ad_read_log WHERE code IN ('INGEST_COMPLETE','INCOMPLETE') AND started_at=finished_at
  AND (kind='accounts' AND day IS NULL OR kind IN ('today','final','backfill') AND day IS NOT NULL)
 GROUP BY source,COALESCE(day,''),finished_at;

CREATE TABLE scoped_ad_video_days(
 source TEXT NOT NULL,export_key TEXT NOT NULL,day TEXT NOT NULL,export_id TEXT NOT NULL,
 nickname TEXT NOT NULL,finder_username TEXT NOT NULL,product_id TEXT NOT NULL,product_name TEXT NOT NULL,
 published_at INTEGER NOT NULL,plan_num INTEGER NOT NULL,quota_fen INTEGER NOT NULL,cost_fen INTEGER NOT NULL,
 amount_fen INTEGER NOT NULL,orders INTEGER NOT NULL,net_amount_fen INTEGER NOT NULL,net_orders INTEGER NOT NULL,read_at INTEGER NOT NULL,
 demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1,2)),PRIMARY KEY(demo,source,export_key,day)
);
INSERT INTO scoped_ad_video_days
 SELECT r.*,COALESCE(p.scope,CASE WHEN m.source IS NULL THEN 0 ELSE 2 END)
 FROM ad_video_days r LEFT JOIN legacy_ad_provenance p ON p.source=r.source AND p.day=r.day AND p.read_at=r.read_at
 LEFT JOIN legacy_ad_mixed_sources m ON m.source=r.source;
CREATE INDEX scoped_ad_video_days_day ON scoped_ad_video_days(demo,day,export_key);

CREATE TABLE scoped_ad_video_snaps(
 source TEXT NOT NULL,export_key TEXT NOT NULL,day TEXT NOT NULL,read_at INTEGER NOT NULL,
 cost_fen INTEGER NOT NULL,amount_fen INTEGER NOT NULL,orders INTEGER NOT NULL,
 demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1,2)),PRIMARY KEY(demo,source,export_key,day,read_at)
);
INSERT INTO scoped_ad_video_snaps
 SELECT r.*,COALESCE(p.scope,CASE WHEN m.source IS NULL THEN 0 ELSE 2 END)
 FROM ad_video_snaps r LEFT JOIN legacy_ad_provenance p ON p.source=r.source AND p.day=r.day AND p.read_at=r.read_at
 LEFT JOIN legacy_ad_mixed_sources m ON m.source=r.source;
CREATE INDEX scoped_ad_video_snaps_day ON scoped_ad_video_snaps(demo,day,read_at);

CREATE TABLE scoped_ad_accounts(
 source TEXT NOT NULL,finder_username TEXT NOT NULL,nickname TEXT NOT NULL,cash_fen INTEGER NOT NULL,
 online INTEGER NOT NULL CHECK(online IN (0,1)),auth_at INTEGER,expires_at INTEGER,department TEXT NOT NULL,read_at INTEGER NOT NULL,
 demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1,2)),PRIMARY KEY(demo,source,finder_username)
);
INSERT INTO scoped_ad_accounts
 SELECT r.*,COALESCE(p.scope,CASE WHEN m.source IS NULL THEN 0 ELSE 2 END)
 FROM ad_accounts r LEFT JOIN legacy_ad_provenance p ON p.source=r.source AND p.day='' AND p.read_at=r.read_at
 LEFT JOIN legacy_ad_mixed_sources m ON m.source=r.source;
DROP TABLE legacy_ad_provenance;
DROP TABLE legacy_ad_mixed_sources;
CREATE INDEX audit_environment_time ON audit_logs(demo,created_at DESC);
`};
