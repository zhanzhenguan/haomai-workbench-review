import type {LedgerDatabase} from '../../db.js';
import {DAY} from '../../auth/auth.js';
import {companyRead} from '../hot/hot-company-read-cache.js';
import {parseLegacyManageNotification,parseManageNotifications,throttleMetrics,isThrottled,type ManageIssue,type ManageAccountIssues,type ManageIssueFlags} from '../../../shared/core/manage-issues.js';

// MAX(captured_at) selects the accompanying plays/publication from that same
// snapshot. The existing unique account/work/capture key prevents ties.
export function throttleSamplesSql(count:number){return `SELECT account_id,external_id,published_at,plays,MAX(captured_at) captured_at FROM account_stats INDEXED BY manage_stats_age_work
 WHERE account_id IN (${Array(count).fill('?').join(',')}) AND demo=? AND published_at BETWEEN ? AND ? AND captured_at<=?
 AND captured_at BETWEEN published_at+${DAY} AND published_at+${3*DAY} GROUP BY account_id,external_id`;}
type Sample={account_id:string;external_id:string;published_at:number;plays:number;captured_at:number};
function calculateThrottle(db:LedgerDatabase,demo:number,ids:readonly string[],now:number){
 let nextAt=Infinity;
 const plays=new Map<string,{recent:number[];usual:number[]}>();
 const samples=db.prepare(throttleSamplesSql(ids.length)).all(...ids,demo,now-18*DAY,now-DAY,now) as Sample[];
 for(const s of samples){if(!plays.has(s.account_id))plays.set(s.account_id,{recent:[],usual:[]});const p=plays.get(s.account_id)!;
  (s.published_at>=now-4*DAY?p.recent:p.usual).push(s.plays);
  for(const days of [4,18])if(s.published_at+days*DAY>=now)nextAt=Math.min(nextAt,s.published_at+days*DAY+1);
 }
 return {byAccount:new Map([...plays].map(([id,p])=>[id,throttleMetrics(p.recent,p.usual)])),nextAt};
}
function calculateIssues(db:LedgerDatabase,demo:number,ids:readonly string[],now:number){
 let nextAt=Infinity;
 const byAccount=new Map<string,ManageAccountIssues>(),flags=new Map<string,ManageIssueFlags>(),lastViolationAt=new Map<string,number>();
 if(!ids.length)return {byAccount,flags,lastViolationAt,nextAt};
 const marks=ids.map(()=>'?').join(',');
 const future=db.prepare(`SELECT MIN(captured_at) at FROM channel_notifications WHERE account_id IN (${marks}) AND demo=? AND captured_at>?`).get(...ids,demo,now) as {at:number|null};
 if(future.at!==null)nextAt=future.at;
 const notifications=db.prepare(`SELECT account_id,captured_at,raw_text FROM channel_notifications WHERE account_id IN (${marks}) AND demo=? AND captured_at BETWEEN ? AND ? ORDER BY captured_at DESC,id DESC`).all(...ids,demo,now-30*DAY,now) as {account_id:string;captured_at:number;raw_text:string}[];
 const raws=new Map<string,string[]>(),legacy=new Map<string,ManageIssue>(),legacyCaptured=new Map<string,number>();
 for(const r of notifications){
  nextAt=Math.min(nextAt,r.captured_at+30*DAY+1);
  if(!raws.has(r.account_id))raws.set(r.account_id,[]);
  raws.get(r.account_id)!.push(r.raw_text);
  if(r.captured_at>=now-7*DAY&&!legacy.has(r.account_id)){
   const item=parseLegacyManageNotification(r.raw_text);
   if(item){legacy.set(r.account_id,item);legacyCaptured.set(r.account_id,r.captured_at);nextAt=Math.min(nextAt,r.captured_at+7*DAY+1);}
  }
 }
 const throttles=companyRead(db,'manage-throttle:'+JSON.stringify([demo,ids]),now,()=>calculateThrottle(db,demo,ids,now),ids,value=>value.nextAt,['account_stats','accounts']);nextAt=Math.min(nextAt,throttles.nextAt);
 // Read the numeric covering index first. LIMIT prevents flattening the
 // candidate scan into a full-row scan; demo checks touch only matching rows.
 const resolved=db.prepare(`SELECT 1 FROM (SELECT rowid FROM account_stats INDEXED BY stats_latest_numbers
  WHERE account_id=? AND published_at>? AND published_at<=? AND captured_at<=? LIMIT -1) candidate
  JOIN account_stats s ON s.rowid=candidate.rowid WHERE s.demo=? LIMIT 1`);
 const resolutionAt=db.prepare(`SELECT MIN(MAX(candidate.published_at,candidate.captured_at)) at FROM
  (SELECT rowid,published_at,captured_at FROM account_stats INDEXED BY stats_latest_numbers WHERE account_id=? AND published_at>? LIMIT -1) candidate
  JOIN account_stats s ON s.rowid=candidate.rowid WHERE s.demo=?`);
 for(const id of ids){
  const items:ManageIssue[]=[];
  for(const item of parseManageNotifications(raws.get(id)||[])){
   if(item.at>now){nextAt=Math.min(nextAt,item.at);continue;}if(item.at<now-30*DAY)continue;
   nextAt=Math.min(nextAt,item.at+30*DAY+1);
   if(item.kind==='realname'){
    if(resolved.get(id,item.at,now,now,demo))continue;
    const done=resolutionAt.get(id,item.at,demo) as {at:number|null};if(done.at!==null)nextAt=Math.min(nextAt,done.at);
   }
   items.push(item);
  }
  const legacyItem=legacy.get(id);
  if(legacyItem&&!items.some(item=>item.kind==='fix'))items.push(legacyItem);
  for(const item of items)if(item.kind==='fix'||item.kind==='limited'||item.kind==='other'){
   const at=item.at??legacyCaptured.get(id);
   if(at!==undefined)lastViolationAt.set(id,Math.max(lastViolationAt.get(id)??0,at));
  }
  const throttle=throttles.byAccount.get(id)??null;
  byAccount.set(id,{items,throttle});flags.set(id,{realname:items.some(i=>i.kind==='realname'),violations:items.filter(i=>i.kind==='fix'||i.kind==='limited'||i.kind==='other').length,throttled:isThrottled(throttle)});
 }
 return {byAccount,flags,lastViolationAt,nextAt};
}
export const manageIssues=(db:LedgerDatabase,demo:number,ids:readonly string[],now:number)=>companyRead(db,'manage-issues:'+JSON.stringify([demo,ids]),now,()=>calculateIssues(db,demo,ids,now),ids,value=>value.nextAt);

/** Require a unique title-prefix AND exact publication second; ambiguity is not a match. */
export function matchIssueFilms(db:LedgerDatabase,demo:number,id:string,items:readonly ManageIssue[],now:number):ManageIssue[]{
 const work=db.prepare('SELECT DISTINCT external_id,description FROM account_stats WHERE account_id=? AND demo=? AND published_at>=? AND published_at<? AND captured_at<=?');
 return items.map(item=>{
  if(!item.videoTitle||item.videoPublishedAt===null)return {...item};
  const prefix=item.videoTitle.replace(/(?:\.{3}|…)+$/u,'').trim();if(!prefix)return {...item};
  const matches=new Set((work.all(id,demo,item.videoPublishedAt,item.videoPublishedAt+1000,now) as {external_id:string;description:string}[]).filter(s=>s.description.trim().startsWith(prefix)).map(s=>s.external_id));
  return {...item,...(matches.size===1?{filmExternalId:[...matches][0]}:{})};
 });
}
