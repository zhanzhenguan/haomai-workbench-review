import {mark} from './workspace-scopes-migration.js';

export const publishDraftMigration={
  version:88,
  name:'workspace_publish_drafts',
  sql:`
CREATE TABLE workspace_publish_drafts (
  video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  draft_json TEXT NOT NULL
) WITHOUT ROWID;
CREATE TRIGGER workspace_publish_draft_insert AFTER INSERT ON workspace_publish_drafts
BEGIN
  ${mark('person','NEW.user_id')}
END;
CREATE TRIGGER workspace_publish_draft_update AFTER UPDATE OF draft_json ON workspace_publish_drafts
WHEN OLD.draft_json IS NOT NEW.draft_json
BEGIN
  ${mark('person','NEW.user_id')}
END;
CREATE TRIGGER workspace_publish_draft_delete AFTER DELETE ON workspace_publish_drafts
BEGIN
  ${mark('person','OLD.user_id')}
END;
CREATE TRIGGER workspace_publish_draft_video_state AFTER UPDATE OF status,user_id,merged_into_video_id ON videos
WHEN (OLD.status='ready' AND NEW.status<>'ready') OR OLD.user_id IS NOT NEW.user_id
  OR (OLD.merged_into_video_id IS NULL AND NEW.merged_into_video_id IS NOT NULL)
BEGIN
  DELETE FROM workspace_publish_drafts WHERE video_id=NEW.id;
END;
CREATE TRIGGER workspace_publish_draft_result AFTER UPDATE OF result ON publish_items
WHEN OLD.result IS NOT NEW.result AND NEW.result IN ('published','scheduled')
BEGIN
  DELETE FROM workspace_publish_drafts WHERE video_id=NEW.video_id;
END;
CREATE TRIGGER workspace_publish_draft_result_insert AFTER INSERT ON publish_items
WHEN NEW.result IN ('published','scheduled')
BEGIN
  DELETE FROM workspace_publish_drafts WHERE video_id=NEW.video_id;
END;
`,
};
