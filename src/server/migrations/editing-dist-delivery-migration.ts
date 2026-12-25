export const editingDistDeliveryMigration = {
  version: 98,
  name: 'editing_dist_delivery',
  sql: `
CREATE TABLE editing_dist_delivery (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  default_mode TEXT NOT NULL DEFAULT 'draft' CHECK(default_mode IN ('draft','mp4')),
  revision INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
-- Configured groups keep the mode their pipeline used before delivery.json existed.
INSERT INTO editing_dist_delivery(group_id,default_mode)
  SELECT group_id,CASE WHEN json_extract(json,'$.features.renderMp4') IS 0 THEN 'draft' ELSE 'mp4' END
  FROM editing_dist_configs;
CREATE TABLE editing_dist_delivery_senders (
  group_id TEXT NOT NULL REFERENCES editing_dist_delivery(group_id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('draft','mp4')),
  PRIMARY KEY(group_id,sender_id)
) WITHOUT ROWID;
CREATE TRIGGER editing_delivery_sender_added AFTER INSERT ON editing_dist_delivery_senders
BEGIN UPDATE editing_dist_delivery SET revision=revision+1 WHERE group_id=NEW.group_id; END;
CREATE TRIGGER editing_delivery_sender_changed AFTER UPDATE OF mode ON editing_dist_delivery_senders
WHEN OLD.mode<>NEW.mode
BEGIN UPDATE editing_dist_delivery SET revision=revision+1 WHERE group_id=NEW.group_id; END;
CREATE TRIGGER editing_delivery_sender_removed AFTER DELETE ON editing_dist_delivery_senders
BEGIN UPDATE editing_dist_delivery SET revision=revision+1 WHERE group_id=OLD.group_id; END;
CREATE TRIGGER editing_delivery_sender_left AFTER UPDATE OF group_id,status,demo ON users
WHEN NEW.group_id IS NOT OLD.group_id OR NEW.demo<>OLD.demo OR NEW.status<>OLD.status AND NEW.status='disabled'
BEGIN DELETE FROM editing_dist_delivery_senders WHERE group_id=OLD.group_id AND sender_id=OLD.id; END;
CREATE INDEX editing_dist_mp4_fallback_task ON editing_dist_events(group_id,task_id)
  WHERE event='mp4_fallback';
CREATE INDEX editing_dist_mp4_issue_task ON editing_dist_events(group_id,task_id)
  WHERE event IN ('mp4_fallback','done') AND issue_id IS NOT NULL;
`,
};
