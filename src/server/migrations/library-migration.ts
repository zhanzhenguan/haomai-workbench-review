import {makeJobsMigration} from './make-jobs-migration.js';

// Rebuild only the nullable account column. Keep every pre-25 column and index.
const jobColumns=`id,user_id,group_id,demo,request_id,payload_hash,batch_id,variant,count,kind,mode,source_type,source_id,source_group_id,source_key,parent_job_id,reused_from_job_id,product,account_id,talent,content_type,instruction,input_json,status,phase,needs_confirmation,confirmed_lines_json,script_confirmed_by,script_confirmed_at,progress_json,progress_version,estimated_points,elapsed_ms,result_json,failure_code,failure_reason,blocked_reason,assets_ready,worker_id,lease_token,lease_expires_at,claim_request_id,reclaim_count,confirmed_by,confirmed_at,created_at,updated_at,started_at,completed_at`;
const jobs=makeJobsMigration.sql.slice(makeJobsMigration.sql.indexOf('CREATE TABLE make_jobs('),makeJobsMigration.sql.indexOf('CREATE TABLE make_uploads('));
export const libraryMigration={version:25,name:'company_product_and_talent_library',foreignKeysOff:true,sql:`
CREATE TABLE library_products(
 id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,
 created_by TEXT REFERENCES users(id),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted_at INTEGER,demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE library_product_aliases(product_id TEXT NOT NULL REFERENCES library_products(id),alias TEXT PRIMARY KEY);
CREATE TABLE library_product_images(
 id TEXT PRIMARY KEY,product_id TEXT NOT NULL REFERENCES library_products(id),kind TEXT NOT NULL CHECK(kind IN ('front','back','detail')),
 object_key TEXT NOT NULL UNIQUE,thumb_key TEXT NOT NULL,bytes INTEGER NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,
 uploaded_by TEXT REFERENCES users(id),created_at INTEGER NOT NULL,uploaded_at INTEGER
);
CREATE UNIQUE INDEX library_image_kind ON library_product_images(product_id,kind) WHERE uploaded_at IS NOT NULL;
CREATE TABLE library_talents(
 id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,voice_key TEXT,voice_seconds REAL,default_outfit_id TEXT REFERENCES library_outfits(id),
 created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted_at INTEGER,demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE library_outfits(
 id TEXT PRIMARY KEY,talent_id TEXT NOT NULL REFERENCES library_talents(id),name TEXT NOT NULL,image_key TEXT,thumb_key TEXT,
 sort INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,deleted_at INTEGER,UNIQUE(talent_id,name)
);
CREATE TABLE library_uploads(
 id TEXT PRIMARY KEY,target_type TEXT NOT NULL CHECK(target_type IN ('product_image','outfit','voice')),target_id TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE,mime TEXT NOT NULL,bytes INTEGER NOT NULL,width INTEGER,height INTEGER,seconds REAL,
 uploaded_by TEXT NOT NULL REFERENCES users(id),created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,completed_at INTEGER
);
CREATE INDEX library_upload_target ON library_uploads(target_type,target_id,created_at);
ALTER TABLE accounts ADD COLUMN talent_id TEXT REFERENCES library_talents(id);
ALTER TABLE accounts ADD COLUMN outfit_id TEXT REFERENCES library_outfits(id);
${jobs.slice(0,jobs.indexOf('CREATE INDEX')).replace('CREATE TABLE make_jobs(','CREATE TABLE make_jobs_library_upgrade(').replace('account_id TEXT NOT NULL REFERENCES accounts(id)','account_id TEXT REFERENCES accounts(id)').replace('content_type TEXT NOT NULL,','product_id TEXT REFERENCES library_products(id),talent_id TEXT REFERENCES library_talents(id),outfit_id TEXT REFERENCES library_outfits(id),source_range_json TEXT CHECK(source_range_json IS NULL OR json_valid(source_range_json)),\n content_type TEXT NOT NULL,')}
INSERT INTO make_jobs_library_upgrade(${jobColumns}) SELECT ${jobColumns} FROM make_jobs;
DROP TABLE make_jobs;
ALTER TABLE make_jobs_library_upgrade RENAME TO make_jobs;
${jobs.slice(jobs.indexOf('CREATE INDEX'))}
CREATE INDEX library_recent_talent ON make_jobs(user_id,kind,created_at DESC);
-- Legacy aliases stay untouched. Products are created only by import or a manager.
`};
