import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError,DAY} from '../../auth/auth.js';
import {resolveAccountId} from '../../auth/account-identity.js';
import type {LedgerDatabase} from '../../db.js';
import {videoPreviewEnabled,type Config} from '../../infra/config.js';
import {requireStatsAccount} from '../publish/publish-accounts.js';
import {receipt,shareUrl} from './video-share.js';

/** 读回任务回传分享链接：只做 HTTP 边界，读数与归属校验由同域能力文件承担。 */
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