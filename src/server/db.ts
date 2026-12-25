import {permissionFlags} from './permission-flags.js';
import Database from "better-sqlite3";
import {qihaoLibraryMigration} from './qihao-library-migration.js';
import {qihaoAdditionsMigration} from './qihao-additions-migration.js';
import {qihaoMigration} from './qihao-migration.js';
import {manageIssuesMigration} from './manage-issues-migration.js';
import {launcherMigration} from './launcher-migration.js';
import {manageMigration} from './manage-migration.js';
import {workspacePollMigration} from './workspace-poll-migration.js';
import {workspaceScopesMigration} from './workspace-scopes-migration.js';
import {reviewMarksMigration} from './review-marks-migration.js';
import {publishDraftMigration} from './publish-draft-migration.js';
import {publishRepeatMigration} from './publish-repeat-migration.js';
import {accountStatHeadsMigration} from './account-stat-heads-migration.js';
import {accountStatReadHeadsMigration} from './account-stat-read-heads.js';
import {dashboardInputsMigration} from './dashboard-inputs-migration.js';
import {permissionMediaMigration,permissionEnvironmentMigration} from './permission-migrations.js';
import {accountStatDaysMigration} from './account-stat-days.js';
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {benchmarkMigration} from './benchmark-migration.js';
import {makeJobsMigration} from './make-jobs-migration.js';
import {libraryMigration} from './library-migration.js';
import {adPlanMigration} from './ad-plan-migration.js';
import {adPlanIdleCostMigration} from './ad-plan-idle-cost-migration.js';
import {adMigration} from './ad-migration.js';
import {backlogMigration} from './backlog-migration.js';
import {queueReturnedMigration} from './queue-returned-migration.js';
import {legacyFailureMessageSql,noSendEvidenceSql} from './publish-failure-evidence.js';
import {yesterdayCarryMigration} from './yesterday-carry-migration.js';
import {workspacePreviewMigration} from './workspace-preview-migration.js';
import {talentStyleMigration} from './talent-style-migration.js';
import {introMigration,introTalentMigration,introTalentGuessMigration,introWorkspaceMigration,introIntegrityMigration} from './intro-migration.js';
import {videoReadUploadMigration} from './video-read-upload.js';
import {introUploadMigration} from './intro-upload-migration.js';
import {introProductMigration} from './intro-product-migration.js';
import {editingDistMigration} from './editing-dist-migration.js';
import {editingDistUiMigration} from './editing-dist-ui-migration.js';
import {editingDistSnapshotMigration} from './editing-dist-snapshot-migration.js';
import {deviceLogPullMigration} from './device-log-pull-migration.js';
import {editingDistDeliveryMigration} from './editing-dist-delivery-migration.js';
import {mobilePublishMigration} from './mobile-publish-migration.js';
import {workflowReplacementMigration,workflowReviewMigration} from './workflow-review-migration.js';

type Migration={version:number;name:string;sql:string;foreignKeysOff?:boolean;logChanges?:boolean;applyData?:(db:Database.Database)=>void};

// 已执行的迁移不可修改；后续通过新增编号迁移升级。
export const migrations:Migration[] = [
  {
    version: 1,
    name: "ledger_foundation",
    sql: `
CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1)), created_at INTEGER NOT NULL);
CREATE TABLE users (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE CHECK(length(phone)=11),
 group_id TEXT REFERENCES groups(id), role TEXT NOT NULL CHECK(role IN ('member','leader','admin')),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
 password_hash TEXT NOT NULL, must_change_password INTEGER NOT NULL DEFAULT 1 CHECK(must_change_password IN (0,1)),
 failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until INTEGER, password_changed_at INTEGER,
 demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 CHECK(role='admin' OR group_id IS NOT NULL)
);
CREATE INDEX users_group ON users(group_id, status);
CREATE TABLE sessions (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('web','token')), token_hash TEXT NOT NULL UNIQUE, csrf_hash TEXT,
 device_id TEXT, remember INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE INDEX sessions_user ON sessions(user_id, kind);
CREATE TABLE clients (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, device_id TEXT NOT NULL,
 name TEXT NOT NULL DEFAULT '', version TEXT, last_seen_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0,
 UNIQUE(user_id,device_id)
);
CREATE TABLE accounts (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES groups(id),
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, last_published_at INTEGER, demo INTEGER NOT NULL DEFAULT 0,
 UNIQUE(user_id,name)
);
CREATE INDEX accounts_scope ON accounts(group_id,user_id);
CREATE TABLE videos (
 id TEXT PRIMARY KEY, line TEXT NOT NULL CHECK(line IN ('autoedit','talk')), user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL, product TEXT NOT NULL, copy TEXT NOT NULL DEFAULT '', duration REAL,
 cover_path TEXT, preview_path TEXT, preview_requested_at INTEGER,
 status TEXT NOT NULL CHECK(status IN ('making','ready','in_jianying','published')), stuck_reason TEXT,
 submitted_at INTEGER NOT NULL, ready_at INTEGER, imported_at INTEGER, published_at INTEGER,
 demo INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
);
CREATE INDEX videos_scope ON videos(user_id,submitted_at,status);
CREATE TABLE video_events (
 id TEXT PRIMARY KEY, client_event_id TEXT NOT NULL UNIQUE, video_id TEXT REFERENCES videos(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
 type TEXT NOT NULL, occurred_at INTEGER NOT NULL, received_at INTEGER NOT NULL, payload_json TEXT NOT NULL,
 demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX events_video_time ON video_events(video_id,occurred_at);
CREATE TRIGGER events_append_only BEFORE UPDATE ON video_events BEGIN SELECT RAISE(ABORT,'events are append-only'); END;
CREATE TABLE publications (
 id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, scheduled_at INTEGER, published_at INTEGER,
 result TEXT NOT NULL CHECK(result IN ('published','failed','uncertain')), product_link TEXT, product_name TEXT,
 is_original INTEGER NOT NULL CHECK(is_original IN (0,1)), description TEXT NOT NULL DEFAULT '',
 short_title TEXT, ai_label TEXT, client_publication_id TEXT UNIQUE, demo INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE account_stats (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 video_id TEXT REFERENCES videos(id) ON DELETE SET NULL, external_id TEXT NOT NULL, description TEXT NOT NULL,
 duration REAL, published_at INTEGER NOT NULL, plays INTEGER NOT NULL DEFAULT 0, likes INTEGER NOT NULL DEFAULT 0,
 shares INTEGER NOT NULL DEFAULT 0, comments INTEGER NOT NULL DEFAULT 0, captured_at INTEGER NOT NULL,
 match_method TEXT NOT NULL CHECK(match_method IN ('publication','fuzzy','unmatched')), demo INTEGER NOT NULL DEFAULT 0,
 UNIQUE(account_id,external_id,captured_at)
);
CREATE TABLE product_links (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 product TEXT NOT NULL, url TEXT NOT NULL, product_name TEXT NOT NULL, last_success_at INTEGER,
 added_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0, UNIQUE(user_id,product,url)
);
CREATE TABLE account_habits (account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, is_original INTEGER NOT NULL CHECK(is_original IN (0,1)), updated_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0);
CREATE TABLE assignments (
 id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
 assignee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE nudges (id TEXT PRIMARY KEY, actor_id TEXT REFERENCES users(id) ON DELETE SET NULL, target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, text TEXT NOT NULL, created_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0);
CREATE TABLE resolutions (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, issue_key TEXT NOT NULL, fingerprint TEXT NOT NULL, resolved_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0, UNIQUE(actor_id,issue_key,fingerprint));
CREATE TABLE audit_logs (
 id TEXT PRIMARY KEY, actor_id TEXT REFERENCES users(id) ON DELETE SET NULL, actor_name TEXT NOT NULL, action TEXT NOT NULL,
 target_id TEXT, changes_json TEXT NOT NULL, created_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX audit_time ON audit_logs(created_at);
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
INSERT INTO groups(id,name,created_at) VALUES ('g1','爆发组',0),('g2','二组',0),('g3','三组',0),('g4','四组',0);
`,
  },
  {
    version: 2,
    name: "ingest_and_dashboard",
    sql: `
ALTER TABLE clients ADD COLUMN is_editor INTEGER NOT NULL DEFAULT 0 CHECK(is_editor IN (0,1));
ALTER TABLE clients ADD COLUMN heartbeat_at INTEGER;
ALTER TABLE publications ADD COLUMN event_at INTEGER;
ALTER TABLE publications ADD COLUMN event_key TEXT;
CREATE TABLE media_uploads (
 id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('cover','preview')), path TEXT NOT NULL UNIQUE, bytes INTEGER NOT NULL,
 created_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE hot_shares (id TEXT PRIMARY KEY, video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
 actor_id TEXT REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0);
CREATE INDEX events_owner_type ON video_events(user_id,type,occurred_at);
CREATE INDEX stats_latest ON account_stats(account_id,external_id,captured_at DESC);
`,
  },
  {
    version: 3,
    name: "legacy_video_event_baselines",
    sql: `
INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo)
SELECT 'legacy-state:'||v.id,'legacy-state:'||v.id,v.id,v.user_id,'legacy_snapshot',v.updated_at,v.updated_at,
 json_object('client_event_id','legacy-state:'||v.id,'video_id',v.id,'occurred_at',v.updated_at,'type','legacy_snapshot','data',json_object('status',v.status,'reason',v.stuck_reason,'readyAt',v.ready_at,'importedAt',v.imported_at,'publishedAt',v.published_at)),v.demo
FROM videos v WHERE NOT EXISTS(SELECT 1 FROM video_events e WHERE e.user_id=v.user_id AND json_extract(e.payload_json,'$.video_id')=v.id AND json_extract(e.payload_json,'$.type')='submitted');
INSERT INTO video_events(id,client_event_id,video_id,user_id,type,occurred_at,received_at,payload_json,demo)
SELECT 'legacy-submit:'||v.id,'legacy-submit:'||v.id,v.id,v.user_id,'submitted',v.submitted_at,v.updated_at,
 json_object('client_event_id','legacy-submit:'||v.id,'video_id',v.id,'occurred_at',v.submitted_at,'type','submitted','data',json_object('line',v.line,'accountId',v.account_id,'product',v.product,'copy',v.copy,'duration',v.duration)),v.demo
FROM videos v WHERE NOT EXISTS(SELECT 1 FROM video_events e WHERE e.user_id=v.user_id AND json_extract(e.payload_json,'$.video_id')=v.id AND json_extract(e.payload_json,'$.type')='submitted');
CREATE INDEX events_payload_video ON video_events(json_extract(payload_json,'$.video_id'),user_id,occurred_at);
`,
  },
  {
    version: 4,
    name: "workspace_and_editorial",
    sql: `
CREATE TABLE source_files (
 id TEXT PRIMARY KEY,video_id TEXT NOT NULL UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,file_key TEXT NOT NULL,filename TEXT NOT NULL,folder_ref TEXT NOT NULL,
 origin TEXT NOT NULL CHECK(origin IN ('submit','folder')),product_confirmed INTEGER NOT NULL DEFAULT 1,
 source_json TEXT NOT NULL,created_at INTEGER NOT NULL,demo INTEGER NOT NULL DEFAULT 0,UNIQUE(user_id,file_key)
);
CREATE TABLE product_aliases(group_id TEXT NOT NULL REFERENCES groups(id),alias TEXT NOT NULL,product TEXT NOT NULL,
 actor_id TEXT REFERENCES users(id),updated_at INTEGER NOT NULL,demo INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(group_id,alias));
CREATE TABLE product_descriptions(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,product TEXT NOT NULL,description TEXT NOT NULL,
 last_success_at INTEGER NOT NULL,demo INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,product));
CREATE TABLE product_shots(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,product TEXT NOT NULL,
 name TEXT NOT NULL,filename TEXT NOT NULL UNIQUE,mime TEXT NOT NULL,bytes INTEGER NOT NULL,created_at INTEGER NOT NULL,demo INTEGER NOT NULL DEFAULT 0);
CREATE INDEX shots_product ON product_shots(user_id,product,created_at);
CREATE TABLE conversations(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 source_key TEXT NOT NULL,source_video_id TEXT REFERENCES videos(id) ON DELETE SET NULL,source_product TEXT NOT NULL,source_text TEXT NOT NULL,source_img TEXT NOT NULL,
 product TEXT NOT NULL,state_json TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,demo INTEGER NOT NULL DEFAULT 0,
 UNIQUE(user_id,source_key,product));
CREATE TABLE publish_jobs(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 request_id TEXT NOT NULL,payload_hash TEXT NOT NULL,rename_after INTEGER NOT NULL,created_at INTEGER NOT NULL,demo INTEGER NOT NULL DEFAULT 0,UNIQUE(user_id,request_id));
CREATE TABLE publish_items(id TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES publish_jobs(id) ON DELETE CASCADE,
 video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,account_id TEXT NOT NULL REFERENCES accounts(id),publication_id TEXT NOT NULL UNIQUE,
 scheduled_at INTEGER,product_link TEXT,product_name TEXT NOT NULL,is_original INTEGER NOT NULL,description TEXT NOT NULL,
 short_title TEXT NOT NULL,ai_label TEXT NOT NULL,result TEXT NOT NULL DEFAULT 'pending' CHECK(result IN ('pending','scheduled','published','failed','uncertain')),
 result_event_key TEXT,updated_at INTEGER NOT NULL,demo INTEGER NOT NULL DEFAULT 0,UNIQUE(job_id,video_id,account_id));
CREATE INDEX publish_pair ON publish_items(video_id,account_id,result);
CREATE UNIQUE INDEX publish_result_event ON publish_items(result_event_key) WHERE result_event_key IS NOT NULL;
`,
  },
  {
    version: 5,
    name: "publish_result_message",
    sql: `ALTER TABLE publish_items ADD COLUMN message TEXT NOT NULL DEFAULT '' CHECK(length(message)<=200);`,
  },
  {
    version: 6,
    name: "optional_account_statistics",
    sql: `ALTER TABLE account_stats ADD COLUMN extra_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(extra_json));`,
  },
  {
    version: 7,
    name: "ai_settings_usage_and_product_facts",
    sql: `
CREATE TABLE ai_usage(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,action TEXT NOT NULL,model TEXT NOT NULL,started_at INTEGER NOT NULL,elapsed_ms INTEGER NOT NULL DEFAULT 0,success INTEGER NOT NULL DEFAULT 0,finished INTEGER NOT NULL DEFAULT 0);
CREATE INDEX ai_usage_person_day ON ai_usage(user_id,started_at);
CREATE TABLE sph_usage(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,started_at INTEGER NOT NULL,elapsed_ms INTEGER NOT NULL DEFAULT 0,success INTEGER NOT NULL DEFAULT 0);
CREATE TABLE product_facts(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,product TEXT NOT NULL,detected TEXT NOT NULL,facts_json TEXT NOT NULL DEFAULT '[]',updated_at INTEGER NOT NULL,PRIMARY KEY(user_id,product));
`,
  },
  {
    version:8,
    name:'private_hot_source_covers',
    sql:`CREATE TABLE hot_source_covers(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,filename TEXT NOT NULL UNIQUE,bytes INTEGER NOT NULL,created_at INTEGER NOT NULL);`,
  },
  {
    version:9,
    name:'native_ai_tasks_and_usage_receipts',
    sql:`
CREATE TABLE native_ai_operations(
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,device_id TEXT NOT NULL,
 kind TEXT NOT NULL,subject_id TEXT NOT NULL,context_hash TEXT NOT NULL,input_json TEXT NOT NULL,result_path TEXT NOT NULL,
 settings_revision TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
 completed_at INTEGER,result_json TEXT
);
CREATE INDEX native_ai_operations_owner ON native_ai_operations(user_id,device_id,expires_at);
CREATE TABLE native_ai_jobs(
 id TEXT PRIMARY KEY,operation_id TEXT NOT NULL REFERENCES native_ai_operations(id) ON DELETE CASCADE,
 step INTEGER NOT NULL,attempt INTEGER NOT NULL,action TEXT NOT NULL,model TEXT NOT NULL,
 request_hash TEXT NOT NULL,request_json TEXT NOT NULL,usage_id TEXT NOT NULL REFERENCES ai_usage(id) ON DELETE CASCADE,
 status TEXT NOT NULL CHECK(status IN ('pending','claimed','returned','parsed','failed','consumed')),
 raw_json TEXT,raw_hash TEXT,error_code TEXT NOT NULL DEFAULT '',
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,claimed_at INTEGER,finished_at INTEGER,
 UNIQUE(operation_id,step,attempt)
);
CREATE INDEX native_ai_jobs_expiry ON native_ai_jobs(expires_at,status);
CREATE TABLE native_ai_usage_receipts(
 id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,device_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('transcribe','sph','test-model','test-sph')),
 model TEXT NOT NULL,settings_revision TEXT NOT NULL,input_hash TEXT NOT NULL,duration REAL NOT NULL DEFAULT 0,bytes INTEGER NOT NULL DEFAULT 0,usage_id TEXT REFERENCES ai_usage(id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,completed_at INTEGER,receipt_hash TEXT,
 success INTEGER NOT NULL DEFAULT 0,elapsed_ms INTEGER NOT NULL DEFAULT 0,error_code TEXT NOT NULL DEFAULT ''
);
CREATE INDEX native_ai_usage_receipts_owner ON native_ai_usage_receipts(user_id,device_id,expires_at);
`,
  },
  {
    version: 10,
    name: "make_video_sources_and_preferences",
    foreignKeysOff: true,
    sql: `
CREATE TABLE videos_make_upgrade (
 id TEXT PRIMARY KEY, line TEXT NOT NULL CHECK(line IN ('autoedit','talk','remix','dedup')), user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL, product TEXT NOT NULL, copy TEXT NOT NULL DEFAULT '', duration REAL,
 cover_path TEXT, preview_path TEXT, preview_requested_at INTEGER,
 status TEXT NOT NULL CHECK(status IN ('making','ready','in_jianying','published','discarded')), stuck_reason TEXT,
 submitted_at INTEGER NOT NULL, ready_at INTEGER, imported_at INTEGER, published_at INTEGER,
 demo INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
 parent_video_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(parent_video_ids)),
 make_info TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(make_info))
);
INSERT INTO videos_make_upgrade(id,line,user_id,account_id,product,copy,duration,cover_path,preview_path,preview_requested_at,status,stuck_reason,submitted_at,ready_at,imported_at,published_at,demo,updated_at)
 SELECT id,line,user_id,account_id,product,copy,duration,cover_path,preview_path,preview_requested_at,status,stuck_reason,submitted_at,ready_at,imported_at,published_at,demo,updated_at FROM videos;
DROP TABLE videos;
ALTER TABLE videos_make_upgrade RENAME TO videos;
CREATE INDEX videos_scope ON videos(user_id,submitted_at,status);
CREATE TABLE make_preferences(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,prefs_json TEXT NOT NULL CHECK(json_valid(prefs_json)),updated_at INTEGER NOT NULL);
`,
  },
  {
    version: 11,
    name: 'remix_planning_receipts',
    sql: `CREATE TABLE remix_plan_requests (
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, request_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','done','failed')), result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
 error_code TEXT, error_message TEXT, usage_name TEXT NOT NULL DEFAULT '混剪排句', usage_count INTEGER NOT NULL DEFAULT 1 CHECK(usage_count=1),
 created_at INTEGER NOT NULL, completed_at INTEGER, PRIMARY KEY(user_id,request_id)
);`,
  },
  {
    version:12,
    name:'make_cleanup_and_platform_observations',
    sql:`ALTER TABLE account_stats ADD COLUMN raw_flags_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_flags_json));
CREATE TABLE account_work_flags(account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,external_id TEXT NOT NULL,captured_at INTEGER NOT NULL,raw_flags_json TEXT NOT NULL CHECK(json_valid(raw_flags_json)),demo INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account_id,external_id,captured_at));
CREATE TABLE channel_notifications(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,captured_at INTEGER NOT NULL,raw_text TEXT NOT NULL CHECK(json_valid(raw_text)),raw_sha256 TEXT NOT NULL,demo INTEGER NOT NULL DEFAULT 0,UNIQUE(account_id,captured_at,raw_sha256));
CREATE INDEX channel_notifications_time ON channel_notifications(captured_at DESC,id DESC);`,
  },
  {
    version: 13,
    name: 'team_leads',
    sql: `ALTER TABLE users ADD COLUMN team_lead INTEGER NOT NULL DEFAULT 0 CHECK(team_lead IN (0,1));
ALTER TABLE users ADD COLUMN team_lead_id TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX users_team_lead ON users(team_lead_id);`,
  },
  {
    version: 14,
    name: 'video_data',
    sql: `ALTER TABLE account_stats ADD COLUMN yesterday_plays INTEGER CHECK(yesterday_plays IS NULL OR yesterday_plays>=0);
CREATE INDEX stats_captured ON account_stats(captured_at);
CREATE TABLE account_reads(
 id TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
 captured_at INTEGER NOT NULL,
 result TEXT NOT NULL CHECK(result IN ('ok','scan_required','not_logged_here','failed')),
 works INTEGER NOT NULL DEFAULT 0,
 fans INTEGER CHECK(fans IS NULL OR fans>=0),
 source TEXT NOT NULL CHECK(source IN ('morning','publish','manual')),
 demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX account_reads_latest ON account_reads(account_id,captured_at DESC);
CREATE TABLE stats_covers(
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 external_id TEXT NOT NULL,
 filename TEXT NOT NULL UNIQUE,
 bytes INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,external_id)
);`,
  },
  benchmarkMigration,
  {
    version: 16,
    name: 'group_library_root',
    sql: `ALTER TABLE groups ADD COLUMN library_root TEXT NOT NULL DEFAULT '';`,
  },
  {
    // 1.2.21: when the 剪辑 finished cutting, from the last ready event: its data.completedAt (ISO, newer 好麦),
    // otherwise when the server received it. Old rows have no completedAt, so they take the received time.
    version: 17,
    name: 'video_completed_at',
    sql: `ALTER TABLE videos ADD COLUMN completed_at INTEGER;
UPDATE videos SET completed_at=(SELECT e.received_at FROM video_events e WHERE json_extract(e.payload_json,'$.video_id')=videos.id AND e.user_id=videos.user_id AND e.type='ready' ORDER BY e.occurred_at DESC,e.client_event_id DESC LIMIT 1);`,
  },
  {
    version: 18,
    name: 'video_previews',
    sql: `CREATE TABLE video_previews (
 video_id TEXT UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
 account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
 external_id TEXT,
 object_key TEXT NOT NULL UNIQUE,
 bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 20971520),
 uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 created_at INTEGER NOT NULL,
 CHECK((video_id IS NOT NULL AND account_id IS NULL AND external_id IS NULL)
    OR (video_id IS NULL AND account_id IS NOT NULL AND external_id IS NOT NULL)),
 UNIQUE(account_id,external_id)
);
CREATE TABLE video_preview_requests (
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 external_id TEXT NOT NULL,
 day TEXT NOT NULL,
 requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 requested_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,external_id,day)
);`,
  },
  {
    version: 19,
    name: 'video_share_links',
    sql: `CREATE TABLE video_share_links (
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 external_id TEXT NOT NULL,
 share_url TEXT NOT NULL,
 fetched_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,external_id)
);`,
  },
  {
    version: 20,
    name: 'publish_comment_selection',
    sql: `ALTER TABLE publish_items ADD COLUMN comment_selection INTEGER NOT NULL DEFAULT 0 CHECK(comment_selection IN (0,1));
ALTER TABLE account_habits ADD COLUMN comment_selection INTEGER NOT NULL DEFAULT 0 CHECK(comment_selection IN (0,1));`,
  },
  {
    version:21,
    name:'account_users_and_merges',
    sql:`ALTER TABLE accounts ADD COLUMN finder_id TEXT;
CREATE UNIQUE INDEX accounts_group_finder ON accounts(group_id,demo,finder_id) WHERE finder_id IS NOT NULL;
CREATE TABLE account_users(account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,added_at INTEGER NOT NULL,PRIMARY KEY(account_id,user_id));
CREATE INDEX account_users_user ON account_users(user_id);
CREATE TABLE account_merges(old_id TEXT PRIMARY KEY,new_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,merged_at INTEGER NOT NULL,note TEXT NOT NULL DEFAULT '',CHECK(old_id<>new_id));
CREATE INDEX account_merges_new ON account_merges(new_id);
CREATE TABLE account_finder_seen(account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,finder_id TEXT NOT NULL,first_seen_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,PRIMARY KEY(account_id,finder_id));
CREATE INDEX account_finder_seen_finder ON account_finder_seen(finder_id,account_id);`,
  },
  {version:22,name:'experience_records',sql:`CREATE TABLE perf_hours(hour INTEGER NOT NULL,user_id TEXT NOT NULL,device_id TEXT NOT NULL,client_version TEXT NOT NULL,web_version TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,page TEXT NOT NULL,stats_json TEXT NOT NULL,connection_json TEXT NOT NULL,PRIMARY KEY(hour,user_id,device_id,client_version,web_version,kind,name,page));
CREATE TABLE perf_days(day INTEGER NOT NULL,user_id TEXT NOT NULL,device_id TEXT NOT NULL,client_version TEXT NOT NULL,web_version TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,page TEXT NOT NULL,stats_json TEXT NOT NULL,PRIMARY KEY(day,user_id,device_id,client_version,web_version,kind,name,page));
CREATE TABLE perf_details(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,user_id TEXT NOT NULL,device_id TEXT NOT NULL,client_version TEXT NOT NULL,web_version TEXT NOT NULL,data_json TEXT NOT NULL);
CREATE INDEX perf_details_at ON perf_details(at);
CREATE TABLE perf_batches(id TEXT NOT NULL,user_id TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(id,user_id));`},
  makeJobsMigration,
  {
    version:24,
    name:'publication_capture_identity',
    sql:`ALTER TABLE publications ADD COLUMN external_id TEXT;
ALTER TABLE publish_items ADD COLUMN external_id TEXT;
ALTER TABLE publish_items ADD COLUMN published_at INTEGER;
ALTER TABLE publish_items ADD COLUMN not_started INTEGER NOT NULL DEFAULT 0 CHECK(not_started IN (0,1));
UPDATE publish_items SET not_started=1 WHERE result='failed' AND ${legacyFailureMessageSql('publish_items.message')} AND ${noSendEvidenceSql('publish_items','publish_items.updated_at')};
UPDATE publish_items SET message='已发',published_at=(SELECT published_at FROM publications WHERE client_publication_id=publish_items.publication_id) WHERE result='published';
CREATE INDEX publications_platform_work ON publications(account_id,external_id) WHERE external_id IS NOT NULL;
CREATE INDEX publication_review_audit ON audit_logs(target_id,action,created_at);`,
  },
  libraryMigration,
  adMigration,
  {version:27,name:'account_retirement',sql:'ALTER TABLE accounts ADD COLUMN retired_at INTEGER;'},
  backlogMigration,
  // 11-13: board permission checks look up a film's snapshots by video; without this each check scanned all 100k+ rows
  // (a 达人 drill-down took 10 s, every /api/media cover request about 70 ms of CPU).
  {version:29,name:'stats_video_index',sql:'CREATE INDEX IF NOT EXISTS stats_video ON account_stats(video_id) WHERE video_id IS NOT NULL;'},
  // Polling counts work keys without reading large snapshot payloads, and joins
  // publication history by video before filtering its result/time.
  {version:30,name:'workspace_poll_indexes',sql:`CREATE INDEX stats_account_demo_work ON account_stats(account_id,demo,external_id);
CREATE INDEX publications_video_result_time ON publications(video_id,result,published_at);`},
  {version:31,name:'video_media_attempts',sql:`CREATE TABLE video_media_attempts(
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 external_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('preview','share')),
 state TEXT NOT NULL CHECK(state IN ('queued','source_missing','failed')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,external_id,kind)
);`},
  {version:32,name:'hot_list_removals',sql:`CREATE TABLE hot_list_removals (
 video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
 scope TEXT NOT NULL CHECK(scope IN ('company','mine')), viewer_id TEXT NOT NULL,
 removed_by TEXT NOT NULL REFERENCES users(id), removed_at INTEGER NOT NULL,
 PRIMARY KEY(video_id,scope,viewer_id));`},
  {version:33,name:'benchmark_previews',sql:`CREATE TABLE benchmark_previews (
 benchmark_id TEXT PRIMARY KEY REFERENCES benchmarks(id),object_key TEXT NOT NULL UNIQUE,
 bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 20971520),uploaded_by TEXT REFERENCES users(id),created_at INTEGER NOT NULL);`},
  {version:34,name:'outfit_avatar',sql:'ALTER TABLE library_outfits ADD COLUMN avatar_key TEXT;'},
  {version:35,name:'benchmark_hot_capture_index',sql:`CREATE INDEX stats_hot_capture
    ON account_stats(shares,video_id,account_id,published_at,captured_at,demo)
    WHERE demo=0 AND video_id IS NOT NULL AND shares>0;`},
  workspacePollMigration,
  {version:37,name:'workspace_publication_boundary_index',sql:'CREATE INDEX stats_published_boundary ON account_stats(published_at);'},
  {version:38,name:'hot_ranking_window',sql:`CREATE INDEX stats_hot_window
    ON account_stats(published_at,shares,captured_at,account_id,external_id)
    WHERE demo=0 AND video_id IS NOT NULL AND shares>0;`},
  {version:39,name:'workspace_time_boundary_seeks',sql:`
CREATE INDEX events_received_boundary ON video_events(received_at) WHERE type IN ('queued','publishing','scan_required','publication_result');
CREATE INDEX events_publishing_boundary ON video_events(occurred_at) WHERE type='publishing';
CREATE INDEX videos_updated_boundary ON videos(updated_at);
CREATE INDEX videos_submitted_boundary ON videos(submitted_at);
CREATE INDEX publish_items_scheduled_boundary ON publish_items(scheduled_at);
CREATE INDEX publish_items_updated_boundary ON publish_items(updated_at);
CREATE INDEX account_reads_captured_boundary ON account_reads(captured_at);
CREATE INDEX publications_published_boundary ON publications(published_at);
CREATE INDEX publish_jobs_created_boundary ON publish_jobs(created_at);
CREATE INDEX conversations_created_boundary ON conversations(created_at) WHERE benchmark_id IS NOT NULL;
CREATE INDEX benchmark_assignments_created_boundary ON benchmark_assignments(created_at);`},
  {version:40,name:'publication_capture_seeks',sql:`
CREATE INDEX publish_items_account_capture ON publish_items(account_id,demo);
CREATE INDEX events_publication_result_capture ON video_events(CAST(json_extract(payload_json,'$.data.publicationId') AS TEXT),occurred_at) WHERE type='publication_result';
CREATE INDEX events_publishing_capture ON video_events(video_id,occurred_at) WHERE type='publishing';`},
  {version:41,name:'video_history_daily_covering',sql:`CREATE INDEX stats_history_daily ON account_stats(
account_id,(CAST((captured_at+28800000)/86400000.0 AS INTEGER)-((captured_at+28800000)/86400000.0<CAST((captured_at+28800000)/86400000.0 AS INTEGER)))*86400000-28800000,
external_id,captured_at,plays,shares,yesterday_plays);`},
  {version:42,name:'video_data_numeric_seeks',sql:`
CREATE INDEX stats_latest_numbers ON account_stats(account_id,external_id,captured_at,published_at,plays,yesterday_plays,shares,video_id);
CREATE INDEX work_flags_captured_boundary ON account_work_flags(captured_at);`},
  {version:43,name:'workspace_editing_queue_revision',sql:`
CREATE TRIGGER workspace_revision_editing_queue_snapshots_insert AFTER INSERT ON editing_queue_snapshots BEGIN UPDATE workspace_input_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER workspace_revision_editing_queue_snapshots_update AFTER UPDATE ON editing_queue_snapshots BEGIN UPDATE workspace_input_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER workspace_revision_editing_queue_snapshots_delete AFTER DELETE ON editing_queue_snapshots BEGIN UPDATE workspace_input_revision SET revision=revision+1 WHERE id=1; END;
CREATE INDEX editing_queue_observed_boundary ON editing_queue_snapshots(observed_at);
CREATE INDEX editing_queue_received_boundary ON editing_queue_snapshots(received_at);`},
  queueReturnedMigration,
  manageMigration,
  launcherMigration,
  yesterdayCarryMigration,
  workspacePreviewMigration,
  talentStyleMigration,
  introMigration,
  introUploadMigration,
  {version:52,name:'benchmark_attribution_lookup',sql:`
CREATE INDEX benchmark_videos_benchmark ON benchmark_videos(benchmark_id);
CREATE INDEX benchmark_videos_conversation ON benchmark_videos(conversation_id);`},
  workspaceScopesMigration,
  accountStatHeadsMigration,
  dashboardInputsMigration,
  introTalentMigration,
  introTalentGuessMigration,
  editingDistMigration,
  editingDistUiMigration,
  {version:60,name:'library_product_price',sql:`ALTER TABLE library_products ADD COLUMN price_cents INTEGER CHECK(price_cents IS NULL OR (price_cents>0 AND price_cents<=10000000));`},
  accountStatReadHeadsMigration,
  manageIssuesMigration,
  {version:63,name:'dashboard_and_workspace_event_seeks',sql:`
CREATE INDEX events_problem_video_time ON video_events(video_id,occurred_at DESC,client_event_id DESC)
  WHERE type='problem';
CREATE INDEX events_workspace_delivery ON video_events(user_id,type,
  json_extract(payload_json,'$.video_id'),occurred_at,client_event_id,
  json_extract(payload_json,'$.data.draft'),json_extract(payload_json,'$.data.line'))
  WHERE type IN ('ready','imported');
`},
  introWorkspaceMigration,
  {version:66,name:'producer_generation_receipts_and_submissions',sql:`
ALTER TABLE make_jobs ADD COLUMN generation_risk INTEGER NOT NULL DEFAULT 0;
ALTER TABLE make_jobs ADD COLUMN generation_recovery INTEGER NOT NULL DEFAULT 0;
ALTER TABLE make_jobs ADD COLUMN generation_protocol INTEGER NOT NULL DEFAULT 0;
-- Legacy workers cannot prove they never submitted a generation.
UPDATE make_jobs SET generation_risk=1
 WHERE started_at IS NOT NULL AND phase<>'plan';
UPDATE make_jobs SET generation_recovery=1,blocked_reason='生成结果不明，请核对原节点后接续'
 WHERE generation_risk=1 AND status='queued';
CREATE TABLE make_generation_receipts(
 job_id TEXT NOT NULL REFERENCES make_jobs(id) ON DELETE CASCADE, segment TEXT NOT NULL, attempt INTEGER NOT NULL,
 node_name TEXT NOT NULL, signature TEXT NOT NULL, reserved_points INTEGER NOT NULL, node_key TEXT,
 PRIMARY KEY(job_id,segment,attempt), UNIQUE(node_name)
);
CREATE TABLE make_submission_replacements(
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, request_id TEXT NOT NULL, replacement_id TEXT NOT NULL,
 PRIMARY KEY(user_id,request_id), UNIQUE(user_id,replacement_id)
);`},
  {version:67,name:'make_price_reviews',sql:`
CREATE TABLE make_price_reviews (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES library_products(id) ON DELETE CASCADE,
  price_cents INTEGER,
  created_at INTEGER NOT NULL,
  changed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,request_id)
);
CREATE INDEX make_price_reviews_created ON make_price_reviews(created_at);
CREATE INDEX make_price_reviews_product ON make_price_reviews(product_id) WHERE changed=0;
CREATE TRIGGER make_price_reviews_changed AFTER UPDATE OF price_cents ON library_products
WHEN OLD.price_cents IS NOT NEW.price_cents
BEGIN
  UPDATE make_price_reviews SET changed=1 WHERE product_id=NEW.id AND changed=0;
END;
`},
  {version:68,name:'number_observation_sources',sql:`
ALTER TABLE account_stats ADD COLUMN yesterday_plays_origin TEXT NOT NULL DEFAULT 'legacy'
  CHECK(yesterday_plays_origin IN ('legacy','explicit','carried','missing'));
ALTER TABLE accounts ADD COLUMN registered_at INTEGER;
CREATE INDEX stats_account_capture ON account_stats(account_id,captured_at);
CREATE INDEX ad_read_log_business_day ON ad_read_log(day,source,finished_at DESC)
  WHERE kind IN ('today','final','backfill');
`},
  permissionMediaMigration,
  ...(permissionFlags.isolateDemo ? [permissionEnvironmentMigration] : []),
  videoReadUploadMigration,
  editingDistSnapshotMigration,
  qihaoMigration,
  {version:76,name:'producer_delivery_registration',sql:`
CREATE TABLE make_registrations(
 job_id TEXT PRIMARY KEY REFERENCES make_jobs(id) ON DELETE CASCADE, video_id TEXT NOT NULL
);
INSERT OR IGNORE INTO make_registrations(job_id,video_id)
 SELECT j.id,s.video_id FROM source_files s JOIN make_jobs j
 ON j.id=CASE WHEN json_valid(s.source_json) THEN json_extract(s.source_json,'$.makeJobId') END
 AND j.user_id=s.user_id AND j.demo=s.demo
 ORDER BY s.created_at,s.rowid;`},
  introIntegrityMigration,
  qihaoAdditionsMigration,
  reviewMarksMigration,
  introProductMigration,
  qihaoLibraryMigration,
  {version:85,name:'editing_queue_delivery_evidence',sql:`
CREATE TABLE editing_queue_completions(
  video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL, batch_id TEXT NOT NULL, user_id TEXT NOT NULL, making_since INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('video','draft')), requested_at INTEGER NOT NULL, completed_at INTEGER NOT NULL,
  run_id TEXT NOT NULL, manifest_sha256 TEXT NOT NULL
);`},
  accountStatDaysMigration,
  adPlanMigration,
  publishDraftMigration,
  publishRepeatMigration,
  adPlanIdleCostMigration,
  {version:95,name:'editing_recuts',sql:`
CREATE TABLE editing_recuts (
  old_video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  new_video_id TEXT NOT NULL UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL UNIQUE,
  replaced_at INTEGER
);`},
  deviceLogPullMigration,
  editingDistDeliveryMigration,
  {version:99,name:'editing_distribution_task_outcome_lookups',sql:`
CREATE INDEX editing_dist_outcome_task ON editing_dist_events(group_id,task_id,at)
  WHERE event IN ('done','stage_fail','mp4_fallback') OR (event='stage_end' AND stage='publish');
CREATE INDEX editing_dist_outcome_issue ON editing_dist_events(issue_id,task_id) WHERE event='stage_fail';
CREATE INDEX editing_queue_completion_task ON editing_queue_completions(task_id,completed_at);
CREATE INDEX editing_queue_completion_owner ON editing_queue_completions(user_id,completed_at);
`},
  // 11-29：文案库每次重建都要对 6000 多条文案各查一次“最高播放”。stats_video 只有 video_id，
  // 每条都得回 26 万行的读数表取 plays，读数表不在内存里时要 2～6 秒（冷读 17 秒）。带上 demo、plays 后只读索引。
  {version:100,name:'stats_video_plays',sql:`
CREATE INDEX stats_video_plays ON account_stats(video_id,demo,plays) WHERE video_id IS NOT NULL;
`},
  {version:101,name:'editing_distribution_help',sql:`
CREATE TABLE editing_dist_help_closures (
  demo INTEGER NOT NULL, group_id TEXT NOT NULL, event_id TEXT NOT NULL, closed_at INTEGER NOT NULL, closed_by TEXT NOT NULL,
  PRIMARY KEY(demo,group_id,event_id),
  FOREIGN KEY(demo,group_id,event_id) REFERENCES editing_dist_events(demo,group_id,event_id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX editing_dist_help_group_at ON editing_dist_events(group_id,at DESC,event_id) WHERE event='question';
`},
  {version:102,name:'staff_activity_indexes',sql:`
CREATE INDEX IF NOT EXISTS account_reads_user_captured ON account_reads(user_id,captured_at);
CREATE INDEX IF NOT EXISTS nudges_target_created ON nudges(target_id,created_at);
`},
  {version:103,name:'editing_queue_reader_group_scope',sql:`
ALTER TABLE editing_queue_readers ADD COLUMN group_ids TEXT NOT NULL DEFAULT '["g1"]'
  CHECK(json_valid(group_ids) AND json_type(group_ids)='array');
UPDATE editing_queue_readers SET group_ids='["demo-g1"]'
  WHERE demo=1 AND EXISTS(SELECT 1 FROM groups WHERE id='demo-g1' AND demo=1);
-- Legacy readers observed only the two 爆发 queue roots.
DELETE FROM editing_queue_snapshots WHERE state='missing' AND video_id IN (
  SELECT v.id FROM videos v JOIN users u ON u.id=v.user_id
  WHERE u.group_id IS NOT NULL AND u.group_id <> CASE WHEN v.demo=1 AND EXISTS(SELECT 1 FROM groups WHERE id='demo-g1' AND demo=1)
    THEN 'demo-g1' ELSE 'g1' END
);
`},
  {version:104,name:'editing_help_closure_reason',sql:`
ALTER TABLE editing_dist_help_closures ADD COLUMN reason TEXT CHECK(length(reason)<=200);
`},
  {version:105,name:'editing_window_heartbeat_receipt',sql:`
ALTER TABLE editing_dist_windows ADD COLUMN heartbeat_received_at INTEGER;
ALTER TABLE editing_dist_windows ADD COLUMN heartbeat_watch_from INTEGER;
ALTER TABLE editing_dist_windows ADD COLUMN heartbeat_event_id TEXT;
-- Older servers kept the event time, but did not retain a per-window heartbeat receipt.
UPDATE editing_dist_windows SET heartbeat_watch_from=CAST(round(unixepoch('subsec')*1000) AS INTEGER) WHERE busy=1;
`},
  {version:106,name:'editing_hub_patrol_and_window_progress',sql:`
CREATE TABLE editing_dist_hub_patrols (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  received_at INTEGER NOT NULL, at INTEGER NOT NULL, extra TEXT NOT NULL
);
ALTER TABLE editing_dist_windows ADD COLUMN progress_at INTEGER;
UPDATE editing_dist_windows AS w SET progress_at=(
  SELECT max(e.at) FROM editing_dist_events e WHERE e.group_id=w.group_id
    AND e.event IN ('claim','stage_start','stage_end','stage_fail','done','return')
    AND (e.window IN (w.window_key,w.name) OR json_extract(e.json,'$.worker')=w.worker)
);
`},
  {version:107,name:'editing_agent_supervision',sql:`
CREATE TABLE editing_agent_keys (
  id TEXT PRIMARY KEY,
  demo INTEGER NOT NULL DEFAULT 0,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT,
  last_seen_at INTEGER
);
CREATE INDEX idx_editing_agent_keys_group ON editing_agent_keys(group_id, demo, revoked_at);

CREATE TABLE editing_agent_machines (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  machine_id TEXT NOT NULL,
  demo INTEGER NOT NULL DEFAULT 0,
  key_id TEXT NOT NULL REFERENCES editing_agent_keys(id) ON DELETE CASCADE,
  host_name TEXT NOT NULL,
  agent_version TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  reported_at INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  PRIMARY KEY (group_id, machine_id)
);
CREATE INDEX idx_editing_agent_machines_group ON editing_agent_machines(group_id, received_at DESC);

CREATE TABLE editing_agent_commands (
  id TEXT PRIMARY KEY,
  demo INTEGER NOT NULL DEFAULT 0,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  machine_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('fetch_diag','reply_hub','repair_codex_approval','clear_outbox_deadletter','unlock_upgrade')),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','delivered','done','failed','expired')),
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  delivered_at INTEGER,
  completed_at INTEGER,
  result_json TEXT,
  error_text TEXT
);
CREATE INDEX idx_editing_agent_commands_poll ON editing_agent_commands(group_id, status, created_at);
`},
  workflowReviewMigration,
  workflowReplacementMigration,
  mobilePublishMigration,
];

export function openDatabase(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)",
  );
  for (const migration of migrations) {
    const checksum = createHash("sha256").update(migration.sql).digest("hex");
    const existing = db
      .prepare("SELECT checksum FROM schema_migrations WHERE version=?")
      .get(migration.version) as { checksum: string } | undefined;
    if (existing) {
      if (existing.checksum !== checksum)
        throw new Error(`迁移 ${migration.version} 已执行，禁止修改历史迁移`);
      continue;
    }
    // Rebuilding videos must retain all rows referenced by ON DELETE CASCADE.
    // SQLite only permits changing foreign_keys outside a transaction.
    if('foreignKeysOff' in migration&&migration.foreignKeysOff)db.pragma('foreign_keys=OFF');
    let changedRows:number|undefined;
    try{db.transaction(() => {
      db.exec(migration.sql);
      migration.applyData?.(db);
      if('logChanges' in migration&&migration.logChanges)changedRows=(db.prepare('SELECT changes() n').get() as {n:number}).n;
      if('foreignKeysOff' in migration&&migration.foreignKeysOff&&(db.pragma('foreign_key_check') as unknown[]).length)throw new Error('做片迁移的原记录关联不完整，已回退');
      db.prepare("INSERT INTO schema_migrations VALUES (?,?,?,?)").run(
        migration.version,
        migration.name,
        checksum,
        Date.now(),
      );
    })();}finally{db.pragma('foreign_keys=ON');}
    if(changedRows!==undefined)console.info(`迁移 ${migration.version} ${migration.name}：补齐 ${changedRows} 行`);
  }
  return db;
}
export type LedgerDatabase = ReturnType<typeof openDatabase>;
