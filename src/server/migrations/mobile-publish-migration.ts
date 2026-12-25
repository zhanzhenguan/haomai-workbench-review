// Mobile plans never become executable jobs. Historical account IDs survive
// registration removal/merges and are resolved against live accounts before use.
export const mobilePublishMigration = {
  version: 111,
  name: "mobile_publish_sheets",
  sql: `
 CREATE TABLE mobile_publish_sheets(
   id TEXT PRIMARY KEY,
   user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
   demo INTEGER NOT NULL CHECK(demo IN(0,1)),
   status TEXT NOT NULL CHECK(status IN('draft','pending','cancelled')),
   version INTEGER NOT NULL CHECK(version>0),
   created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, confirmed_at INTEGER,
   UNIQUE(id,demo)
 );
 CREATE UNIQUE INDEX mobile_active_draft ON mobile_publish_sheets(demo,user_id,group_id) WHERE status='draft';
 CREATE INDEX mobile_history ON mobile_publish_sheets(demo,user_id,group_id,status,confirmed_at);
 CREATE TABLE mobile_publish_sheet_items(
   sheet_id TEXT NOT NULL, demo INTEGER NOT NULL, position INTEGER NOT NULL,
   review_id TEXT NOT NULL, account_id TEXT, scheduled_at INTEGER,
   fields_json TEXT NOT NULL, invalidated_at INTEGER,
   PRIMARY KEY(sheet_id,review_id), UNIQUE(sheet_id,position),
   FOREIGN KEY(sheet_id,demo) REFERENCES mobile_publish_sheets(id,demo) ON DELETE CASCADE
 );
 CREATE INDEX mobile_slots ON mobile_publish_sheet_items(demo,account_id,scheduled_at) WHERE invalidated_at IS NULL;
 CREATE INDEX mobile_versions ON mobile_publish_sheet_items(demo,review_id);
 -- A later re-approval must never silently bring an old reservation back.
 CREATE TRIGGER mobile_invalidate_review AFTER UPDATE OF status,superseded_at,final_key ON workflow_cloud_reviews
 WHEN NEW.status<>'approved' OR NEW.superseded_at IS NOT NULL OR NEW.final_key IS NOT OLD.final_key
 BEGIN
   UPDATE mobile_publish_sheet_items SET invalidated_at=NEW.updated_at
   WHERE demo=OLD.demo AND review_id=OLD.id AND invalidated_at IS NULL;
 END;
 `,
};
