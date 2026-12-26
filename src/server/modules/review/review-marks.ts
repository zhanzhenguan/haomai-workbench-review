import {z} from 'zod';
import {REVIEW_MARK_BATCH_SIZE,REVIEW_MARK_ID_LIMIT,type ReviewMarksSnapshot} from '../../../shared/core/review-marks.js';
import {ApiError,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {reviewMarkEligible} from '../../migrations/review-marks-migration.js';

const input = z.object({
  userId: z.string(),
  changes: z.array(z.object({
    id: z.string().min(1).max(REVIEW_MARK_ID_LIMIT),
    marked: z.boolean(),
    restoreAt: z.number().int().nonnegative().optional(),
  }).strict()).min(1).max(REVIEW_MARK_BATCH_SIZE),
}).strict();

export function readReviewMarks(db: LedgerDatabase,userId: string): ReviewMarksSnapshot {
  const revision = db.prepare("SELECT revision FROM workspace_scope_revisions WHERE scope='review-marks' AND id=?")
    .pluck().get(userId) as number | undefined;
  const rows = db.prepare('SELECT video_id,marked_at FROM workspace_review_marks WHERE user_id=? ORDER BY video_id')
    .all(userId) as {video_id:string; marked_at:number}[];
  return {revision:revision ?? 0,ids:rows.map(row=>row.video_id),
    markedAt:Object.fromEntries(rows.map(row=>[row.video_id,row.marked_at]))};
}

export function saveReviewMarks(db: LedgerDatabase,user: UserRow,body: unknown,at: number) {
  const {userId,changes} = input.parse(body);
  if (userId !== user.id) throw new ApiError(403,'REVIEW_MARK_USER','登录账号已变，请切回原账号再补交已审');
  const latest = new Map(changes.map(change=>[change.id,change]));
  const marked: {id:string; at:number}[] = [], removed: string[] = [];
  for (const {id,marked:enabled,restoreAt} of latest.values()) {
    if (enabled) marked.push({id,at:Math.min(restoreAt??at,at)});
    else removed.push(id);
  }
  return db.transaction(() => {
    if (removed.length) db.prepare(`DELETE FROM workspace_review_marks
      WHERE user_id=? AND video_id IN (SELECT value FROM json_each(?))`).run(user.id,JSON.stringify(removed));
    if (marked.length) db.prepare(`INSERT INTO workspace_review_marks(user_id,video_id,marked_at)
      SELECT v.user_id,v.id,json_extract(ids.value,'$.at')
      FROM json_each(?) ids JOIN videos v ON v.id=json_extract(ids.value,'$.id')
      WHERE v.user_id=? AND v.demo=? AND ${reviewMarkEligible}
      ON CONFLICT(user_id,video_id) DO NOTHING`).run(JSON.stringify(marked),user.id,user.demo);
    return readReviewMarks(db,user.id);
  }).immediate();
}

export function pruneReviewMarks(db: LedgerDatabase) {
  return db.prepare(`DELETE FROM workspace_review_marks WHERE NOT EXISTS(
    SELECT 1 FROM videos v WHERE v.id=workspace_review_marks.video_id
      AND v.user_id=workspace_review_marks.user_id AND ${reviewMarkEligible}
  )`).run().changes;
}
