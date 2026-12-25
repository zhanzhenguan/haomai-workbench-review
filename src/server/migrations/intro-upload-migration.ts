// Migration 50 is already applied by integration; keep its contents immutable.
export const introUploadMigration={version:51,name:'intro_multipart_uploads',sql:`
CREATE TABLE intro_uploads (
 intro_id TEXT PRIMARY KEY REFERENCES intros(id) ON DELETE CASCADE,
 upload_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('uploading','completed','aborted')),
 parts_json TEXT NOT NULL DEFAULT '[]'
);
`};
