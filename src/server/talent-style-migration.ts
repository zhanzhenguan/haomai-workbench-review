export const talentStyleMigration={version:49,name:'talent_style_layers_and_samples',sql:`
CREATE TABLE style_versions(demo INTEGER PRIMARY KEY CHECK(demo IN (0,1)),version INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL);
CREATE TABLE style_layers(
 demo INTEGER NOT NULL CHECK(demo IN (0,1)),layer TEXT NOT NULL CHECK(layer IN ('global','group','talent')),layer_id TEXT NOT NULL,
 active_json TEXT CHECK(active_json IS NULL OR json_valid(active_json)),draft_json TEXT CHECK(draft_json IS NULL OR json_valid(draft_json)),
 active_at INTEGER,active_by TEXT,draft_at INTEGER,draft_by TEXT,draft_version INTEGER NOT NULL DEFAULT 0,
 retained_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(retained_json)),
 PRIMARY KEY(demo,layer,layer_id),CHECK(layer<>'global' OR layer_id='')
);
CREATE TABLE style_activations(
 id TEXT PRIMARY KEY,demo INTEGER NOT NULL,layer TEXT NOT NULL,layer_id TEXT NOT NULL,
 content_json TEXT NOT NULL CHECK(json_valid(content_json)),activated_at INTEGER NOT NULL,activated_by TEXT NOT NULL,sample_id TEXT
);
CREATE INDEX style_activation_layer ON style_activations(demo,layer,layer_id,activated_at DESC);
CREATE TABLE style_samples(
 id TEXT PRIMARY KEY,demo INTEGER NOT NULL,talent_id TEXT NOT NULL REFERENCES library_talents(id),group_id TEXT NOT NULL REFERENCES groups(id),
 layers_json TEXT NOT NULL CHECK(json_valid(layers_json)),draft_version INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('queued','running','ready','failed','cancelled')),
 step INTEGER NOT NULL DEFAULT 1,percent INTEGER NOT NULL DEFAULT 0,elapsed_sec INTEGER NOT NULL DEFAULT 0,eta_sec INTEGER,
 source_json TEXT,frames_json TEXT NOT NULL DEFAULT '[]',before_key TEXT,after_key TEXT,diffs_json TEXT NOT NULL DEFAULT '[]',checks_json TEXT,
 failure_reason TEXT,worker TEXT,reader_id TEXT,lease_hash TEXT,lease_expires_at INTEGER,
 created_at INTEGER NOT NULL,created_by TEXT NOT NULL,updated_at INTEGER NOT NULL,completed_at INTEGER
);
CREATE UNIQUE INDEX style_sample_one_active ON style_samples(demo,talent_id) WHERE status IN ('queued','running','ready');
CREATE INDEX style_sample_claim ON style_samples(demo,status,created_at,id);
CREATE INDEX style_sample_talent ON style_samples(demo,talent_id,created_at DESC);
CREATE TABLE style_uploads(
 id TEXT PRIMARY KEY,demo INTEGER NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('intro','before','after')),
 talent_id TEXT REFERENCES library_talents(id),job_id TEXT REFERENCES style_samples(id),folder TEXT,file TEXT,
 object_key TEXT NOT NULL UNIQUE,bytes INTEGER NOT NULL,mime TEXT NOT NULL,sha256 TEXT NOT NULL,
 uploaded_by TEXT NOT NULL,lease_hash TEXT,imported INTEGER NOT NULL DEFAULT 0,seconds REAL,
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,completed_at INTEGER
);
CREATE INDEX style_upload_card ON style_uploads(demo,talent_id,kind,completed_at);
CREATE INDEX style_upload_job ON style_uploads(job_id,kind,completed_at);
`};
