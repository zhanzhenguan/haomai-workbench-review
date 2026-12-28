import {adTables} from '../ads/ad-tables.js';
import {isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {resolveAccountId} from '../../auth/account-identity.js';
import {isTalentBoardFilm} from '../../auth/talent-board-access.js';
import {exportKey} from '../../../shared/ad.js';
import {z} from 'zod';
import {ApiError,DAY,getUser,type UserRow} from '../../auth/auth.js';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {requireStatsAccount} from '../publish/publish-accounts.js';
import {assertVideoAccountRead,beijingDay} from './video-data.js';
import {signVideoPlay,videoPreviewLookup} from './video-preview-storage.js';
import {missingMediaMessage} from './video-media-backfill.js';

export const previewAccountId=z.string().uuid(),previewExternalId=z.string().min(1).max(200),previewVideoId=z.string().uuid();
export const previewWork=z.object({accountId:previewAccountId,externalId:previewExternalId}).strict();
export const previewSubject=z.union([z.object({videoId:previewVideoId}).strict(),previewWork]);
export type PreviewWork=z.infer<typeof previewWork>;
export type PreviewSubject=z.infer<typeof previewSubject>;
export const previewDisabled={state:'disabled'} as const;

// 预览的读写能力：读数定位、上传授权、以及数据页/管理页共用的读取结果，路由只做 HTTP 边界。
export function createVideoPreviews(db:LedgerDatabase,storage:VideoStorage|undefined,ownedVideo:(actor:UserRow,id:string)=>{user_id:string;demo:number}){
  const lookup=videoPreviewLookup(db);
  const lastStat=db.prepare('SELECT video_id,published_at FROM account_stats WHERE account_id=? AND external_id=? AND demo=? AND captured_at<=? ORDER BY captured_at DESC LIMIT 1');
  const share=db.prepare('SELECT share_url FROM video_share_links WHERE account_id=? AND external_id=?');
  const stats=(actor:UserRow,input:PreviewWork,at:number)=>{
    input={...input,accountId:resolveAccountId(db,input.accountId)};
    const row=lastStat.get(input.accountId,input.externalId,actor.demo,at) as {video_id:string|null;published_at:number}|undefined;
    return row&&row.published_at>=at-30*DAY&&row.published_at<=at?row:undefined;
  };
  const publication=db.prepare("SELECT 1 FROM publish_items WHERE video_id=? AND result IN ('published','scheduled') LIMIT 1");
  const authorize=(actor:UserRow,input:PreviewSubject,at:number)=>{
    if('videoId' in input){
      const video=ownedVideo(actor,input.videoId);
      if(video.demo!==actor.demo)throw new ApiError(403,'FORBIDDEN','不能上传这条片子的预览');
      if(!publication.get(input.videoId))return {state:'pending'} as const;
      const group=getUser(db,video.user_id)?.group_id;
      if(!group)throw new ApiError(403,'FORBIDDEN','这条片子没有所属组');
      return {group,existing:!!lookup(input.videoId,'','')};
    }
    input.accountId=resolveAccountId(db,input.accountId);
    const account=requireStatsAccount(db,actor,input.accountId);
    const stat=stats(actor,input,at);
    if(!stat||account.demo!==actor.demo)throw new ApiError(404,'NOT_FOUND','读数没有这条片子');
    return {group:account.group_id,existing:!!lookup(stat.video_id,input.accountId,input.externalId)};
  };

  const read=(actor:UserRow,input:PreviewWork,at:number,management:boolean)=>{
    input={...input,accountId:resolveAccountId(db,input.accountId)};
    if(!management&&!isTalentBoardFilm(db,actor,at,input.accountId,input.externalId))assertVideoAccountRead(db,actor,input.accountId);
    let row=stats(actor,input,at);
    // Paid films can keep spending after leaving the natural-data 30-day list.
    // This exception grants playback only; upload/reader rules above stay bounded.
    if(!row&&(actor.role==='admin'||actor.role==='leader')){
      const key=exportKey(input.externalId),account=db.prepare('SELECT u.group_id FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id=?'+isolatedSql(' AND a.demo=? AND u.demo=a.demo')).get(input.accountId,...isolatedParams(actor.demo)) as {group_id:string}|undefined;
      if(key&&account&&(actor.role==='admin'||account.group_id===actor.group_id)&&db.prepare(`SELECT 1 FROM ${adTables.days} WHERE export_key=?${isolatedSql(" AND demo=?")} LIMIT 1`).get(key,...isolatedParams(actor.demo))){
        const old=lastStat.get(input.accountId,input.externalId,actor.demo,at) as {video_id:string|null;published_at:number}|undefined;
        if(old&&old.published_at<=at)row=old;
      }
    }
    if(!row)throw new ApiError(404,'NOT_FOUND','数据页没有这条片子');
    const key=lookup(row.video_id,input.accountId,input.externalId);
    const link=share.get(input.accountId,input.externalId) as {share_url:string}|undefined;
    if(!key||!link)db.prepare('INSERT INTO video_preview_requests(account_id,external_id,day,requested_by,requested_at) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING')
      .run(input.accountId,input.externalId,beijingDay(at),actor.id,at);
    const shared=link?{shareUrl:link.share_url}:{};
    return {...(key?{state:'ready',url:signVideoPlay(storage!,key,at)}:{state:'missing',message:missingMediaMessage(db,input.accountId,input.externalId,'preview')}),...shared,
      ...(!link?{shareMessage:missingMediaMessage(db,input.accountId,input.externalId,'share')}:{})};
  };

  return {lookup,share,stats,authorize,read};
}