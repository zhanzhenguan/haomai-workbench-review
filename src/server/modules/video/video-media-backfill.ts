import type {LedgerDatabase} from '../../db.js';
import {getUser,type UserRow} from '../../auth/auth.js';
import {calculateVideoData} from './video-data.js';
import {beijingDay} from '../../utils/video-data-time.js';

/** Use the same yesterday value and tie-break as the talent board. Selecting
 * each account's top three also includes every talent's company-wide best. */
export function mediaBackfillCandidates(db:LedgerDatabase,actor:UserRow,accountId:string,now:number){
  const account=db.prepare('SELECT id,name,user_id,group_id FROM accounts WHERE id=?').get(accountId) as
    {id:string;name:string;user_id:string;group_id:string}|undefined;
  const owner=account&&getUser(db,account.user_id);
  if(!account||!owner||owner.demo!==actor.demo)return [];
  const data=calculateVideoData(db,[owner],now,true,undefined,[account]),films=data.films;
  // Before today's first read (or for an old film beyond its first 100), today's
  // yesterday metric is unknown. Use the last known day to find it, rather than
  // silently dropping the very old best film we need to page back to collect.
  // Indexed lookups avoid rewinding the shared day-history cache for each
  // account (which would reload the entire company's snapshots twice).
  const previous=db.prepare('SELECT yesterday_plays FROM account_stats WHERE account_id=? AND external_id=? AND captured_at<? AND yesterday_plays IS NOT NULL ORDER BY captured_at DESC LIMIT 1');
  const scores=new Map(films.map(f=>[f.externalId,f.yesterdayPlays??(previous.get(accountId,f.externalId,beijingDay(now)) as {yesterday_plays:number}|undefined)?.yesterday_plays??0]));
  const score=(f:typeof films[number])=>scores.get(f.externalId)??0;
  const usual=data.accounts[0]?.usual??null;
  const rising=(f:typeof films[number])=>f.label==='up'||f.yesterdayPlays===null&&
    (score(f)>=data.settings.plays||usual!==null&&score(f)>=100&&score(f)>=usual*data.settings.times);
  const top=new Set([...films].filter(f=>score(f)>0)
    .sort((a,b)=>score(b)-score(a)||b.plays-a.plays||a.id.localeCompare(b.id))
    .slice(0,3).map(f=>f.externalId));
  // Collect evidence once per account. The old OR lookup scanned publish_items
  // for every film, blocking all groups while a large account was reconciled.
  const demand=new Map((db.prepare('SELECT external_id,MIN(requested_at) at FROM video_preview_requests WHERE account_id=? GROUP BY external_id')
    .all(accountId) as {external_id:string;at:number}[]).map(r=>[r.external_id,r.at]));
  const published=db.prepare("SELECT external_id,video_id FROM publish_items WHERE account_id=? AND result IN ('published','scheduled')")
    .all(accountId) as {external_id:string|null;video_id:string}[];
  const publishedExternalIds=new Set(published.flatMap(p=>p.external_id===null?[]:[p.external_id]));
  const publishedVideoIds=new Set(published.map(p=>p.video_id));
  return films.map(film=>{
    const requested=demand.get(film.externalId)??null;
    const rank=requested!==null?0:top.has(film.externalId)?1:rising(film)?2:
      publishedExternalIds.has(film.externalId)||film.videoId!==null&&publishedVideoIds.has(film.videoId)?3:4;
    return {...film,rank,requested};
  }).sort((a,b)=>a.rank-b.rank||(a.requested??Infinity)-(b.requested??Infinity)||
    (a.rank===1?score(b)-score(a)||b.plays-a.plays:0)||
    b.publishedAt-a.publishedAt||a.externalId.localeCompare(b.externalId));
}

export const mediaBackfillCapabilities={mediaBackfill:1,mediaStatus:1} as const;

export function missingMediaMessage(db:LedgerDatabase,accountId:string,externalId:string,kind:'preview'|'share'){
  const attempt=db.prepare('SELECT state FROM video_media_attempts WHERE account_id=? AND external_id=? AND kind=?')
    .get(accountId,externalId,kind) as {state:string}|undefined;
  if(attempt?.state==='source_missing')return '这次作品列表没有提供可下载的片子，等这个号下次拿数据再试';
  if(attempt?.state==='failed')return kind==='preview'?'这次预览上传没成功，请号主在好麦上再拿一次数据补传':'这次分享链接没取成功，等这个号下次拿数据再试';
  if(attempt?.state==='queued')return kind==='preview'?'预览正在好麦上压缩上传，完成后重新点开即可':'分享链接正在好麦上取，完成后重新点开即可';
  const read=db.prepare("SELECT result FROM account_reads WHERE account_id=? AND source IN ('morning','manual') ORDER BY captured_at DESC LIMIT 1")
    .get(accountId) as {result:string}|undefined;
  if(!read)return '这个号还没在任何好麦上拿过数据，请号主拿一次数据来补齐预览和链接';
  if(read.result==='scan_required')return '这个号最近拿数据需要扫码，请号主在好麦完成后再拿一次数据';
  if(read.result==='not_logged_here')return '这个号还没在拿数据的那台好麦上登录，请号主用已登录的好麦拿数据';
  if(read.result==='failed')return '这个号最近一次拿数据失败，请号主在好麦上再拿一次';
  return kind==='preview'?'预览已排队补齐，等这个号在支持补齐的好麦上再拿一次数据':'分享链接下次拿数据时带回来';
}
