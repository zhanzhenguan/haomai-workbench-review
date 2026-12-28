import {resolveAccountId} from '../../auth/account-identity.js';
import {z} from 'zod';
import {DAY,getUser,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {mediaBackfillCandidates} from './video-media-backfill.js';

export const shareUrl=z.string().regex(/^https:\/\/weixin\.qq\.com\/sph\/[A-Za-z0-9_-]{1,64}$/).refine(url=>url===url.trim());
export const receipt=(db:LedgerDatabase,actor:UserRow,accountId:string,capturedAt:number)=>db.prepare(
  "SELECT 1 FROM account_reads WHERE account_id=? AND captured_at=? AND user_id=? AND demo=? AND result='ok' AND source IN ('manual','morning')"
).get(accountId,capturedAt,actor.id,actor.demo);

export function wantedVideoShares(db:LedgerDatabase,actor:UserRow,accountId:string,capturedAt:number,now:number){
  accountId=resolveAccountId(db,accountId);
  if(!receipt(db,actor,accountId,capturedAt))return [];
  const account=db.prepare('SELECT id,name,user_id,group_id FROM accounts WHERE id=?').get(accountId) as
    {id:string;name:string;user_id:string;group_id:string};
  const owner=getUser(db,account.user_id);
  if(!owner)return [];
  const candidates=new Map((db.prepare(`SELECT s.external_id,
    EXISTS(SELECT 1 FROM video_preview_requests r WHERE r.account_id=s.account_id AND r.external_id=s.external_id) AS requested
    FROM account_stats s WHERE s.account_id=? AND s.captured_at=? AND s.demo=? AND s.published_at BETWEEN ? AND ?
    AND NOT EXISTS(SELECT 1 FROM video_share_links l WHERE l.account_id=s.account_id AND l.external_id=s.external_id)`)
    .all(accountId,capturedAt,actor.demo,now-30*DAY,now) as {external_id:string;requested:number}[])
    .map(row=>[row.external_id,row.requested]));
  if(!candidates.size)return [];
  return mediaBackfillCandidates(db,actor,accountId,now).filter(film=>candidates.has(film.externalId))
    .slice(0,10).map(film=>film.externalId);
}