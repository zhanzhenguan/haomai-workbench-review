import {mark} from './workspace-scopes-migration.js';

// The workspace shows a scheduled video as 定时 even if another record for it
// is already published. Keep the mark until the last scheduled record leaves.
export const reviewMarkEligible = `v.merged_into_video_id IS NULL AND v.status <> 'discarded'
  AND (v.status <> 'published' OR EXISTS(
    SELECT 1 FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id
    WHERE p.video_id=v.id AND p.result='scheduled' AND j.user_id=v.user_id
  ))`;

const removeIneligible = (videoId: string) => `DELETE FROM workspace_review_marks
  WHERE video_id=${videoId} AND NOT EXISTS(
    SELECT 1 FROM videos v WHERE v.id=${videoId} AND v.user_id=workspace_review_marks.user_id
      AND ${reviewMarkEligible}
  );`;
const revisions = (user: string) => mark('person',user) + mark('review-marks',user);

export const reviewMarksMigration = {
  version: 80,
  name: 'workspace_review_marks',
  sql: `
CREATE TABLE workspace_review_marks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  marked_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,video_id)
) WITHOUT ROWID;
CREATE INDEX workspace_review_marks_video ON workspace_review_marks(video_id);
CREATE INDEX workspace_review_marks_expiry ON workspace_review_marks(marked_at);
CREATE TRIGGER workspace_review_marks_insert AFTER INSERT ON workspace_review_marks
BEGIN
  ${revisions('NEW.user_id')}
END;
CREATE TRIGGER workspace_review_marks_delete AFTER DELETE ON workspace_review_marks
BEGIN
  ${revisions('OLD.user_id')}
END;
CREATE TRIGGER workspace_review_marks_video_state AFTER UPDATE OF status,merged_into_video_id,user_id ON videos
WHEN OLD.status IS NOT NEW.status OR OLD.merged_into_video_id IS NOT NEW.merged_into_video_id OR OLD.user_id IS NOT NEW.user_id
BEGIN
  ${removeIneligible('NEW.id')}
END;
CREATE TRIGGER workspace_review_marks_schedule_state AFTER UPDATE OF result,job_id,video_id ON publish_items
WHEN OLD.result='scheduled' AND (NEW.result<>OLD.result OR NEW.job_id<>OLD.job_id OR NEW.video_id<>OLD.video_id)
BEGIN
  ${removeIneligible('OLD.video_id')}
END;
CREATE TRIGGER workspace_review_marks_schedule_delete AFTER DELETE ON publish_items
WHEN OLD.result='scheduled'
BEGIN
  ${removeIneligible('OLD.video_id')}
END;
`,
};
