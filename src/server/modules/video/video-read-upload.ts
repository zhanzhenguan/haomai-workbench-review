/**
 * 读数分批上传的建表迁移。读写能力已分层到 service.ts / repository.ts；
 * 这里只保留被 infra/migrate.ts 直接引用的迁移定义。
 */
export const videoReadUploadMigration={
  version:71,name:'video_read_uploads',sql:`
CREATE TABLE video_read_uploads(
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  captured_at INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receipt_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','failed','complete')),
  PRIMARY KEY(account_id,captured_at)
) WITHOUT ROWID;
CREATE INDEX video_read_upload_time ON video_read_uploads(captured_at);
CREATE INDEX video_read_upload_visible ON video_read_uploads(account_id,captured_at) WHERE state<>'complete';
CREATE TABLE video_read_upload_batches(
  account_id TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  batch_index INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  items_json TEXT,
  PRIMARY KEY(account_id,captured_at,batch_index),
  FOREIGN KEY(account_id,captured_at) REFERENCES video_read_uploads(account_id,captured_at)
    ON UPDATE CASCADE ON DELETE CASCADE
) WITHOUT ROWID;`,
};