// 109：云端审片底座。只新增表和索引，不碰任何已有表；WORKFLOW_COS_ENABLED 没开时这三张表一直是空的。
export const workflowReviewMigration = {
  version: 109,
  name: 'workflow_cloud_reviews',
  sql: `
CREATE TABLE workflow_cloud_reviews (
  id TEXT PRIMARY KEY,
  demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1)),
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  video_id TEXT REFERENCES videos(id) ON DELETE SET NULL,
  submitter_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  talent TEXT NOT NULL,
  title TEXT NOT NULL,
  preview_key TEXT NOT NULL UNIQUE,
  final_key TEXT UNIQUE,
  raw_key TEXT,
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  bytes INTEGER NOT NULL CHECK(bytes>0),
  duration_sec REAL CHECK(duration_sec IS NULL OR duration_sec>0),
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK(status IN ('pending_review','approved','rejected')),
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_by_name TEXT,
  decided_at INTEGER,
  reject_reason TEXT,
  reject_at_sec REAL CHECK(reject_at_sec IS NULL OR reject_at_sec>=0),
  reject_note TEXT,
  superseded_at INTEGER,
  registered_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(demo,group_id,task_id,revision),
  CHECK((status='pending_review')=(decided_at IS NULL)),
  CHECK((status='rejected')=(reject_reason IS NOT NULL)),
  CHECK(status='rejected' OR (reject_at_sec IS NULL AND reject_note IS NULL))
);
CREATE INDEX workflow_cloud_reviews_list ON workflow_cloud_reviews(demo,group_id,status,registered_at);
CREATE INDEX workflow_cloud_reviews_submitter ON workflow_cloud_reviews(submitter_user_id,status,registered_at);
CREATE INDEX workflow_cloud_reviews_feedback ON workflow_cloud_reviews(demo,group_id,decided_at) WHERE status='rejected' AND superseded_at IS NULL;
CREATE INDEX workflow_cloud_reviews_video ON workflow_cloud_reviews(video_id) WHERE video_id IS NOT NULL;

CREATE TABLE workflow_cloud_assets (
  id TEXT PRIMARY KEY,
  demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1)),
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('raw','final','preview')),
  object_key TEXT NOT NULL UNIQUE CHECK(object_key LIKE kind||'/%'),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  bytes INTEGER NOT NULL CHECK(bytes>0),
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  verified_at INTEGER,
  review_id TEXT REFERENCES workflow_cloud_reviews(id) ON DELETE SET NULL
);
CREATE INDEX workflow_cloud_assets_review ON workflow_cloud_assets(review_id) WHERE review_id IS NOT NULL;
CREATE INDEX workflow_cloud_assets_unused ON workflow_cloud_assets(expires_at) WHERE review_id IS NULL;

CREATE TABLE workflow_cloud_review_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  review_id TEXT NOT NULL REFERENCES workflow_cloud_reviews(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('registered','approved','rejected','superseded')),
  actor_id TEXT,
  actor_name TEXT NOT NULL,
  reason TEXT,
  at_sec REAL,
  note TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX workflow_cloud_review_events_review ON workflow_cloud_review_events(review_id,id);
CREATE TRIGGER workflow_cloud_review_events_append_only BEFORE UPDATE ON workflow_cloud_review_events
BEGIN SELECT RAISE(ABORT,'审片记录只能追加'); END;
`,
} as const;

// 110：重剪的片子换了任务号时，记下它顶替哪个旧任务。109 已经随候选版验收过，一字不动，这里只加一张表。
// 两条 UNIQUE 是最后一道闸：一个旧任务只能被顶一次，一条新片也只能顶一个。
export const workflowReplacementMigration = {
  version: 110,
  name: 'workflow_cloud_replacements',
  sql: `
CREATE TABLE workflow_cloud_replacements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1)),
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  old_task_id TEXT NOT NULL,
  old_review_id TEXT NOT NULL UNIQUE REFERENCES workflow_cloud_reviews(id) ON DELETE CASCADE,
  new_task_id TEXT NOT NULL,
  new_review_id TEXT NOT NULL UNIQUE REFERENCES workflow_cloud_reviews(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  at INTEGER NOT NULL,
  UNIQUE(demo,group_id,old_task_id),
  UNIQUE(demo,group_id,new_task_id),
  CHECK(old_task_id<>new_task_id)
);
`,
} as const;
