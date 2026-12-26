import {z} from 'zod';
import {ApiError, type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {publishingAccount} from './publish-accounts.js';
import {resolveAccountId} from '../../auth/account-identity.js';

const uuid = z.string().uuid();
const repeatMetadata = z.object({
  accountId:uuid.nullable().optional(),
  product:z.string().max(200).optional(),
  publishDescription:z.string().max(2000).optional(),
  traffic:z.boolean().optional(),
}).strict();
export const repeatCreation = z.object({
  rows:z.array(z.object({id:uuid,videoId:uuid,pasteFrom:uuid.optional(),metadata:repeatMetadata.omit({accountId:true}).optional()}).strict()).min(1).max(2000),
}).strict();

type RepeatRow = {
  id:string; video_id:string; user_id:string; removed:number;
  draft_json:string; metadata_json:string; result:string|null; not_started:number|null; job_id:string|null;
};

const lastItem = 'SELECT rowid FROM publish_items WHERE repeat_id=r.id ORDER BY rowid DESC LIMIT 1';
const migrated = new WeakSet<LedgerDatabase>();

export function hasPublishRepeats(db:LedgerDatabase) {
  if (migrated.has(db)) return true;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_publish_repeats'").get()) return false;
  migrated.add(db);
  return true;
}

export function ownedRepeat(db:LedgerDatabase, user:UserRow, id:string, allowRemoved=false) {
  const row = db.prepare(`
    SELECT r.*,p.result,p.not_started,p.job_id FROM workspace_publish_repeats r
    JOIN videos v ON v.id=r.video_id AND v.user_id=r.user_id
    LEFT JOIN publish_items p ON p.rowid=(${lastItem})
    WHERE r.id=? AND r.user_id=? AND v.merged_into_video_id IS NULL AND v.status IN ('ready','published')
  `).get(id,user.id) as RepeatRow|undefined;
  if (!row || row.removed&&!allowRemoved) throw new ApiError(404,'NOT_FOUND','这条发布安排没找到');
  return row;
}

export function repeatPublishLock(row:RepeatRow) {
  if (row.result==='failed') return row.not_started===1 ? null : 'uncertain';
  return row.result;
}

export function editableRepeat(db:LedgerDatabase, user:UserRow, id:string, allowRemoved=false) {
  const row=ownedRepeat(db,user,id,allowRemoved);
  if (repeatPublishLock(row)) {
    throw new ApiError(409,'PUBLISH_ROW_LOCKED','这条发布安排已锁定，无法修改',{publishLock:repeatPublishLock(row)});
  }
  return row;
}

export function updateRepeatMetadata(db:LedgerDatabase, user:UserRow, id:string, input:unknown) {
  const changes = repeatMetadata.parse(input);
  db.transaction(()=>{
    const row = editableRepeat(db,user,id);
    if (changes.accountId) {
      changes.accountId=resolveAccountId(db,changes.accountId);
      publishingAccount(db,user,changes.accountId);
    }
    const next = {...JSON.parse(row.metadata_json),...changes};
    db.prepare('UPDATE workspace_publish_repeats SET metadata_json=? WHERE id=?').run(JSON.stringify(next),id);
  }).immediate();
  return {ok:true};
}

export function workspaceRepeats(db:LedgerDatabase, user:UserRow, dayStart:number) {
  return db.prepare(`
    SELECT r.*, p.account_id, a.name account, p.result, p.not_started, p.message, p.scheduled_at, p.published_at,
      p.description, p.publication_id, p.external_id, p.job_id,
      s.plays,s.likes
    FROM workspace_publish_repeats r JOIN videos v ON v.id=r.video_id AND v.user_id=r.user_id
    LEFT JOIN publish_items p ON p.rowid=(${lastItem})
    LEFT JOIN accounts a ON a.id=p.account_id
    LEFT JOIN account_stats s ON s.rowid=(SELECT s.rowid FROM account_stats s
      WHERE s.account_id=p.account_id AND s.external_id=p.external_id AND s.demo=v.demo ORDER BY s.captured_at DESC LIMIT 1)
    WHERE r.user_id=? AND (r.removed=0 OR p.result IN ('scheduled','published'))
      AND v.merged_into_video_id IS NULL AND v.status IN ('ready','published')
      AND (p.result IS NOT 'published' OR p.published_at>=?)
    ORDER BY r.rowid
  `).all(user.id,dayStart) as (RepeatRow&{
    account_id:string|null; account:string|null; message:string|null; scheduled_at:number|null; published_at:number|null;
    description:string|null; publication_id:string|null; external_id:string|null; job_id:string|null; plays:number|null; likes:number|null;
  })[];
}
