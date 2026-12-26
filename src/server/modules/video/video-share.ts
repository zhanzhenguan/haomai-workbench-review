import {resolveAccountId} from '../../auth/account-identity.js';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError,DAY,getUser,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {requireStatsAccount} from '../publish/publish-accounts.js';
import {mediaBackfillCandidates} from './video-media-backfill.js';
import {videoPreviewEnabled,type Config} from '../../infra/config.js';

const shareUrl=z.string().regex(/^https:\/\/weixin\.qq\.com\/sph\/[A-Za-z0-9_-]{1,64}$/).refine(url=>url===url.trim());
const receipt=(db:LedgerDatabase,actor:UserRow,accountId:string,capturedAt:number)=>db.prepare(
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

export function registerVideoShares(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,tokenOnly:(req:FastifyRequest)=>Promise<void>){
  app.post('/api/ingest/video-share',{preHandler:tokenOnly},async req=>{
    if(!videoPreviewEnabled(config,req.auth!.user.phone))return {state:'disabled'};
    const input=z.object({accountId:z.string().uuid(),externalId:z.string().min(1).max(200),
      capturedAt:z.number().int().positive(),shareUrl}).strict().parse(req.body);
    const actor=req.auth!.user,at=now();
    input.accountId=resolveAccountId(db,input.accountId);
    requireStatsAccount(db,actor,input.accountId);
    if(!receipt(db,actor,input.accountId,input.capturedAt)||!db.prepare(`SELECT 1 FROM account_stats
      WHERE account_id=? AND external_id=? AND captured_at=? AND demo=? AND published_at BETWEEN ? AND ?`)
      .get(input.accountId,input.externalId,input.capturedAt,actor.demo,at-30*DAY,at))
      throw new ApiError(409,'READ_MISMATCH','读数没有这条片子');
    db.prepare(`INSERT INTO video_share_links(account_id,external_id,share_url,fetched_at)
      VALUES(?,?,?,?) ON CONFLICT(account_id,external_id) DO NOTHING`)
      .run(input.accountId,input.externalId,input.shareUrl,at);
    db.prepare("DELETE FROM video_media_attempts WHERE account_id=? AND external_id=? AND kind='share'").run(input.accountId,input.externalId);
    return {accepted:true};
  });
}
