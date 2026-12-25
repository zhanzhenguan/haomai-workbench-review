import {mark} from './workspace-scopes-migration.js';

export const publishRepeatMigration = {
  version: 89,
  name: 'workspace_publish_repeats',
  sql: `
CREATE TABLE workspace_publish_repeats (
  id TEXT PRIMARY KEY,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  draft_json TEXT NOT NULL DEFAULT '{}',
  removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1))
);
CREATE INDEX workspace_publish_repeats_owner ON workspace_publish_repeats(user_id,removed,video_id);
ALTER TABLE publish_items ADD COLUMN repeat_id TEXT REFERENCES workspace_publish_repeats(id) ON DELETE SET NULL;
CREATE INDEX publish_items_repeat ON publish_items(repeat_id) WHERE repeat_id IS NOT NULL;
CREATE INDEX publish_items_slot ON publish_items(video_id,account_id,scheduled_at);

CREATE TRIGGER workspace_publish_repeat_insert AFTER INSERT ON workspace_publish_repeats
BEGIN
  ${mark('person','NEW.user_id')}
END;
CREATE TRIGGER workspace_publish_repeat_update AFTER UPDATE ON workspace_publish_repeats
WHEN OLD.metadata_json IS NOT NEW.metadata_json OR OLD.draft_json IS NOT NEW.draft_json OR OLD.removed IS NOT NEW.removed
BEGIN
  ${mark('person','NEW.user_id')}
END;

DROP TRIGGER workspace_publish_draft_result;
DROP TRIGGER workspace_publish_draft_result_insert;
CREATE TRIGGER workspace_publish_draft_result AFTER UPDATE OF result ON publish_items
WHEN NEW.repeat_id IS NULL AND OLD.result IS NOT NEW.result AND NEW.result IN ('published','scheduled')
BEGIN
  DELETE FROM workspace_publish_drafts WHERE video_id=NEW.video_id;
END;
CREATE TRIGGER workspace_publish_draft_result_insert AFTER INSERT ON publish_items
WHEN NEW.repeat_id IS NULL AND NEW.result IN ('published','scheduled')
BEGIN
  DELETE FROM workspace_publish_drafts WHERE video_id=NEW.video_id;
END;
`,
};
