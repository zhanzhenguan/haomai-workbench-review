import {permissionFlags,isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {adTables} from './ads-ad-tables.js';
import type {LedgerDatabase} from '../../db.js';
import {ApiError,DAY,type UserRow} from '../../auth/auth.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {adSettings,exportKey,combineAdCoverage,type AdMetrics,type AdPeriod,type AdFilm,type AdHour} from '../../../shared/ad.js';
import {adWorkCoverage,adWorkDays} from './ads-ad-coverage.js';
import {videoName} from '../../../shared/video-name.js';
import {videoNamingInput} from '../video/video-names.js';
import {accountOverlaps} from '../../auth/account-identity.js';
import {primeVideoHistory,videoReads,videoWorkKey,videoDayObservation,preferVideoObservation,type VideoObservation} from '../video/video-data-history.js';

type Numbers={cost_fen:number;amount_fen:number;orders:number;read_at:number};
type Match={export_key:string;account_id:string;external_id:string;video_id:string|null;captured_at:number;description:string;published_at:number;account:string;owner_id:string;person:string;group_id:string|null;group_name:string|null;product:string|null;copy:string|null;cover_path:string|null;cover_filename:string|null;filename:string|null;source_json:string|null;product_confirmed:number|null;cover_owner_group:string|null;registered_at:number|null;retired_at:number|null;yesterday_plays:number|null;plays:number;likes:number;shares:number;duration:number|null};
export const adDate=(at:number)=>new Date(at+8*3600000).toISOString().slice(0,10);
/** Page day indexes describe yesterday's plays. Translate their inclusive range to actual ad dates. */
export function adPeriodDays(now:number,period:AdPeriod){
  const today=beijingDay(now),d=new Date(today+8*3600000),month=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)-8*3600000;
  return {first:adDate(period==='day'?today-DAY:period==='week'?today-7*DAY:month),last:adDate(today-DAY),today:adDate(today)};
}
export function adMetrics(n:Pick<Numbers,'cost_fen'|'amount_fen'|'orders'>):AdMetrics{
  return {cost:n.cost_fen/100,amount:n.amount_fen/100,orders:n.orders,roi:n.cost_fen===0?null:n.amount_fen/n.cost_fen};
}
const zero=():Numbers=>({cost_fen:0,amount_fen:0,orders:0,read_at:0});
const add=(a:Numbers,b:Numbers)=>{a.cost_fen+=b.cost_fen;a.amount_fen+=b.amount_fen;a.orders+=b.orders;a.read_at=Math.max(a.read_at,b.read_at);return a;};
export function assertAdViewer(actor:UserRow){if(actor.role!=='admin'&&actor.role!=='leader')throw new ApiError(403,'FORBIDDEN','只有管理员和组长能看投流数据');}

/** One indexed batch lookup, including archived works. Never scan account_stats per film. */
export function adMatches(db:LedgerDatabase,keys:string[],now:number,demo=0,candidates?:Map<string,Match[]>){
  const result=new Map<string,Match>();if(!keys.length)return result;
  const rows=db.prepare(`WITH works AS (
    SELECT DISTINCT s.account_id,s.external_id FROM json_each(?) k JOIN account_stats s ON substr(s.external_id,8,26)=k.value
    WHERE substr(s.external_id,1,7)='export/' AND length(s.external_id)>=33
  ) SELECT substr(s.external_id,8,26) export_key,s.account_id,s.external_id,s.video_id,s.captured_at,s.description,s.published_at,s.yesterday_plays,s.plays,s.likes,s.shares,s.duration,
    a.name account,a.registered_at,a.retired_at,u.id owner_id,u.name person,u.group_id,g.name group_name,v.product,v.copy,v.cover_path,
    c.filename cover_filename,n.filename,n.source_json,n.product_confirmed,vu.group_id cover_owner_group
    FROM works w JOIN account_stats s ON s.rowid=(SELECT rowid FROM account_stats WHERE account_id=w.account_id AND external_id=w.external_id AND captured_at<=? ORDER BY captured_at DESC LIMIT 1)
    JOIN accounts a ON a.id=s.account_id JOIN users u ON u.id=a.user_id LEFT JOIN groups g ON g.id=u.group_id ${isolatedSql("AND g.demo=u.demo")}
    LEFT JOIN videos v ON v.id=s.video_id ${isolatedSql("AND v.demo=s.demo")} LEFT JOIN users vu ON vu.id=v.user_id ${isolatedSql("AND vu.demo=v.demo")}
    LEFT JOIN source_files n ON n.video_id=v.id LEFT JOIN stats_covers c ON c.account_id=s.account_id AND c.external_id=s.external_id
    WHERE u.demo=? ${isolatedSql("AND s.demo=u.demo AND a.demo=u.demo")} ORDER BY a.id,s.external_id`).all(JSON.stringify(keys),now,demo) as Match[];
  for(const r of rows){const old=result.get(r.export_key);
    if(candidates){if(!candidates.has(r.export_key))candidates.set(r.export_key,[]);candidates.get(r.export_key)!.push(r);}
    // Same preference as video-data.choose: linked video, newest capture, then account id.
    if(!old||Number(!!r.video_id)>Number(!!old.video_id)||!!r.video_id===!!old.video_id&&(r.captured_at>old.captured_at||r.captured_at===old.captured_at&&r.account_id<old.account_id))result.set(r.export_key,r);
  }
  return result;
}
const visible=(actor:UserRow,match:Match|undefined,groupId?:string)=>match?(!groupId||match.group_id===groupId)&&(actor.role==='admin'||!!actor.group_id&&match.group_id===actor.group_id):actor.role==='admin'&&(permissionFlags.isolateDemo||actor.demo===0)&&!groupId;
export function adData(db:LedgerDatabase,actor:UserRow,now:number,period:AdPeriod,groupId?:string,filter=true){
  const dates=adPeriodDays(now,period),rows=adWorkDays(db,dates.first,dates.today,actor.demo);
  const candidates=new Map<string,Match[]>();
  const matches=filter?adMatches(db,[...new Set(rows.map(r=>r.export_key))],now,actor.demo,candidates):new Map<string,Match>(),selected=new Map<string,Numbers>(),today=new Map<string,Numbers>(),metadata=new Map<string,typeof rows[number]>(),pending=new Map<string,{planNum:number;quota:number}>();
  const sources=new Set<string>(),periodSources=new Set<string>(),todaySources=new Set<string>();
  const scoped=filter?rows.filter(r=>visible(actor,matches.get(r.export_key),groupId)):rows;
  const periodCoverage=adWorkCoverage(db,dates.first,dates.last,now,actor.demo,scoped),todayCoverage=adWorkCoverage(db,dates.today,dates.today,now,actor.demo,scoped);
  for(const r of scoped){if(r.day<dates.first||r.day>dates.today)continue;sources.add(r.source);
    if(!metadata.has(r.export_key)||r.read_at>metadata.get(r.export_key)!.read_at)metadata.set(r.export_key,r);
    const current=r.day===dates.today,target=current?today:selected;
    (current?todaySources:periodSources).add(r.source);
    target.set(r.export_key,add(target.get(r.export_key)||zero(),r));
    if(r.day===dates.today&&r.plan_num>0&&r.cost_fen===0){const p=pending.get(r.export_key)||{planNum:0,quota:0};p.planNum+=r.plan_num;p.quota+=r.quota_fen/100;pending.set(r.export_key,p);}
  }
  return {dates,matches,candidates,selected,today,metadata,sources,periodSources,todaySources,pending,periodCoverage,todayCoverage};
}
export function adFilmLookup(db:LedgerDatabase,actor:UserRow,now:number,period:AdPeriod){
  if(actor.role!=='admin'&&actor.role!=='leader')return undefined;
  if(!db.prepare(`SELECT 1 FROM ${adTables.days}${isolatedSql(" WHERE demo=?")} LIMIT 1`).get(...isolatedParams(actor.demo)))return undefined;
  return adData(db,actor,now,period,undefined,false);
}
export function filmAd(data:ReturnType<typeof adFilmLookup>,film:{id:string;externalId:string;groupId:string|null},actor:UserRow){
  if(!data||actor.role!=='admin'&&actor.role!=='leader')return {};
  const key=exportKey(film.externalId);if(!key)return {};
  if(actor.role==='leader'&&film.groupId!==actor.group_id)return {};
  const period=data.selected.get(key),today=data.today.get(key);
  return {...(period?{ad:adMetrics(period)}:{}),...(today?{adToday:{...adMetrics(today),readAt:today.read_at}}:{})};
}

type Reader={id:string;name:string;revoked_at:number|null;heartbeat_at:number|null;state:string;state_at:number|null;token_expires_at:number|null};
export function adSourceStatus(db:LedgerDatabase,sourceIds?:Set<string>,demo=0){
  const sources=db.prepare(`SELECT s.source,MAX(CASE WHEN l.state='ok' THEN l.finished_at END) lastSuccessAt
    FROM (SELECT source FROM ${adTables.log}${isolatedSql(" WHERE demo=@demo")} UNION SELECT source FROM ${adTables.days}${isolatedSql(" WHERE demo=@demo")} UNION SELECT source FROM ${adTables.accounts}${isolatedSql(" WHERE demo=@demo")}) s
    LEFT JOIN ${adTables.log} l ON l.source=s.source ${isolatedSql("AND l.demo=@demo")} GROUP BY s.source ORDER BY s.source`).all(...(permissionFlags.isolateDemo?[{demo}]:[])) as {source:string;lastSuccessAt:number|null}[];
  const readers=db.prepare('SELECT id,name,revoked_at,heartbeat_at,state,state_at,token_expires_at FROM ad_readers'+isolatedSql(' WHERE demo=?')).all(...isolatedParams(demo)) as Reader[];
  const byId=new Map(readers.map(r=>[r.id,r]));
  const last=db.prepare(`SELECT s.source,(SELECT reader_id FROM ${adTables.log} WHERE ${isolatedSql("demo=@demo AND ")}source=s.source ORDER BY finished_at DESC,id DESC LIMIT 1) reader_id
    FROM (SELECT DISTINCT source FROM ${adTables.log}${isolatedSql(" WHERE demo=@demo")}) s`).all(...(permissionFlags.isolateDemo?[{demo}]:[])) as {source:string;reader_id:string}[];
  const owners=new Map<string,Reader>();for(const r of last)if(!owners.has(r.source)&&byId.has(r.reader_id))owners.set(r.source,byId.get(r.reader_id)!);
  const scoped=sources.filter(s=>!sourceIds||sourceIds.has(s.source));
  return {sources:scoped.map(s=>({...s,description:'海豚 · '+(owners.get(s.source)?.name||s.source.slice(7))})),owners};
}
export function adFreshness(status:ReturnType<typeof adSourceStatus>,now:number,sourceIds?:Set<string>){
  const sources=status.sources.filter(s=>!sourceIds||sourceIds.has(s.source));
  const readers=[...new Set(sources.flatMap(s=>status.owners.get(s.source)??[]))];
  const latest=readers.reduce<Reader|undefined>((a,b)=>!a||(b.state_at||0)>(a.state_at||0)?b:a,undefined);
  const expires=readers.map(r=>r.token_expires_at).filter((n):n is number=>n!==null);
  return {lastSuccessAt:Math.max(0,...sources.map(s=>s.lastSuccessAt||0))||null,
    state:latest?(latest.revoked_at!==null?'paused':latest.state):null,
    needLogin:readers.some(r=>r.state==='need_login'||r.token_expires_at!==null&&r.token_expires_at<=now),
    tokenExpiresAt:expires.length?Math.min(...expires):null};
}
export function adOverview(db:LedgerDatabase,actor:UserRow,now:number,period:AdPeriod,inputGroup?:string){
  assertAdViewer(actor);const groupId=actor.role==='leader'?actor.group_id||'__no_group__':inputGroup;
  if(actor.role==='admin'&&groupId&&!db.prepare('SELECT 1 FROM groups WHERE id=?'+isolatedSql(' AND demo=?')).get(groupId,...isolatedParams(actor.demo)))throw new ApiError(404,'NOT_FOUND','组没找到');
  const data=adData(db,actor,now,period,groupId),{matches,selected,today,metadata}=data;
  const readDay=beijingDay(now),visibleCandidates=new Map([...data.candidates].filter(([key])=>visible(actor,matches.get(key),groupId))
    .map(([key,rows])=>[key,rows.filter(row=>visible(actor,row,groupId)&&accountOverlaps(row,readDay-DAY,readDay))]));
  const accountIds=[...new Set([...visibleCandidates.values()].flat().map(row=>row.account_id))];
  const readIds=new Set(videoReads(db,accountIds,now,readDay).filter(read=>read.result==='ok').map(read=>read.account_id));
  const history=readIds.size?primeVideoHistory(db,now,[...readIds]):undefined;
  const yesterdayByKey=new Map<string,VideoObservation>();
  if(history)for(const [key,rows] of visibleCandidates){
    let best:VideoObservation|null=null;
    for(const row of rows){
      const days=history.get(row.account_id)?.get(videoWorkKey(row.account_id,row.external_id));
      if(days)best=preferVideoObservation(best,videoDayObservation(days,readIds.has(row.account_id),readDay));
    }
    if(best)yesterdayByKey.set(key,best);
  }
  const makeFilm=(key:string,n:Numbers):AdFilm=>{
    const m=matches.get(key),r=metadata.get(key)!,t=today.get(key),ad=adMetrics(n),adToday=t?{...adMetrics(t),readAt:t.read_at}:null;
    const common={exportKey:key,externalId:m?.external_id||r.export_id,account:r.nickname,product:r.product_name,publishedAt:r.published_at,planNum:r.plan_num,quota:r.quota_fen/100,ad,adToday,coverage:data.periodCoverage.get(key),todayCoverage:data.todayCoverage.get(key)};
    if(!m)return {...common,matched:false};
    const cover=m.video_id&&m.cover_path?actor.role==='admin'||m.cover_owner_group===actor.group_id?m.cover_path:null:m.cover_filename?'/api/stats-covers/'+m.account_id+'?externalId='+encodeURIComponent(m.external_id)+'&v='+encodeURIComponent(m.cover_filename):null;
    const yesterday=yesterdayByKey.get(key);
    return {...common,filmId:m.account_id+':'+m.external_id,accountId:m.account_id,videoId:m.video_id,account:m.account,ownerId:m.owner_id,person:m.person,groupId:m.group_id,groupName:m.group_name,
      product:m.product||r.product_name,title:(m.video_id?videoName(videoNamingInput(m)):null)||m.description.split(/[。！!?？\n]/)[0]||'未提供文案',description:m.copy||m.description,coverUrl:cover,publishedAt:m.published_at,
      yesterdayPlays:yesterday?.value??null,yesterdayPlaysEstimated:yesterday?.estimated??false,plays:m.plays,likes:m.likes,shares:m.shares,duration:m.duration,matched:true};
  };
  const sort=(a:AdFilm,b:AdFilm)=>Number(b.matched)-Number(a.matched)||b.ad.amount-a.ad.amount||b.ad.cost-a.ad.cost||a.exportKey.localeCompare(b.exportKey);
  const films=[...selected].filter(([,n])=>n.cost_fen>0||n.amount_fen>0).map(([key,n])=>makeFilm(key,n)).sort(sort);
  const todayFilms=[...today].filter(([,n])=>n.cost_fen>0||n.amount_fen>0).map(([key])=>makeFilm(key,selected.get(key)||zero())).sort((a,b)=>Number(b.matched)-Number(a.matched)||(b.adToday?.amount||0)-(a.adToday?.amount||0)||(b.adToday?.cost||0)-(a.adToday?.cost||0));
  const pendingFilms=[...data.pending].filter(([key])=>matches.has(key)&&(today.get(key)?.cost_fen||0)===0).map(([key,p])=>({...makeFilm(key,selected.get(key)||zero()),...p}));
  const hourly=adHourly(db,now,s=>visible(actor,matches.get(s.export_key),groupId),undefined,actor.demo);
  // Include account-only sources for admins, without exposing balances to leaders.
  if(actor.role==='admin'&&(permissionFlags.isolateDemo||actor.demo===0)&&!groupId)for(const r of db.prepare(`SELECT DISTINCT source FROM ${adTables.accounts}${isolatedSql(" WHERE demo=?")}`).all(...isolatedParams(actor.demo)) as {source:string}[])data.sources.add(r.source);
  const status=adSourceStatus(db,actor.role==='admin'&&!groupId?undefined:data.sources,actor.demo);
  const total=[...selected.values()].reduce(add,zero()),current=[...today.values()].reduce(add,zero());
  const accounts=actor.role==='admin'&&(permissionFlags.isolateDemo||actor.demo===0)?(db.prepare(`SELECT * FROM ${adTables.accounts}${isolatedSql(" WHERE demo=?")} ORDER BY source,nickname,finder_username`).all(...isolatedParams(actor.demo)) as {source:string;finder_username:string;nickname:string;cash_fen:number;online:number;auth_at:number|null;expires_at:number|null;department:string;read_at:number}[]).map(a=>({source:a.source,finderUsername:a.finder_username,nickname:a.nickname,cash:a.cash_fen/100,online:a.online,authAt:a.auth_at,expiresAt:a.expires_at,hoursRemaining:a.expires_at===null?null:Math.ceil(Math.max(0,(a.expires_at-now)/3600000)),department:a.department,readAt:a.read_at})):undefined;
  const coverage=combineAdCoverage([...data.periodCoverage.values()]),currentCoverage=combineAdCoverage([...data.todayCoverage.values()]);
  const freshness=(c:typeof coverage,sources:Set<string>)=>({...adFreshness(status,now,sources.size?sources:undefined),lastSuccessAt:c.through,coverage:c});
  return {source:status.sources,freshness:freshness(coverage,data.periodSources),todayFreshness:freshness(currentCoverage,data.todaySources),
    breakEvenRoi:adBreakEvenRoi(db,actor.demo),totals:{period:adMetrics(total),today:{...adMetrics(current),readAt:current.read_at||null}},hourly,films,todayFilms,pendingFilms,unmatchedCount:films.filter(f=>!f.matched).length,...(accounts?{accounts}:{})};
}

export const adSettingsKey=(demo:number)=>permissionFlags.isolateDemo&&demo?'ad_break_even_roi_demo':'ad_break_even_roi';
export function adBreakEvenRoi(db:LedgerDatabase,demo=0){
  const r=db.prepare("SELECT value_json FROM settings WHERE key=?").get(adSettingsKey(demo)) as {value_json:string}|undefined;
  try{if(r){const parsed=adSettings.safeParse(JSON.parse(r.value_json));if(parsed.success)return parsed.data.breakEvenRoi;}}catch{}
  return 1;
}
type Snap=Numbers&{source:string;export_key:string};
export function adHourly(db:LedgerDatabase,now:number,allowed:(snap:Snap)=>boolean,key?:string,demo=0,day=adDate(now)):AdHour[]{
  const hours=Array.from({length:24},(_,hour)=>({hour,...zero(),read:false,includesEarlier:false})),prior=new Map<string,Numbers>();
  const snaps=db.prepare(`SELECT * FROM ${adTables.snapshots} WHERE ${isolatedSql("demo=? AND ")}day=?`+(key?' AND export_key=?':'')+' ORDER BY read_at,source,export_key').all(...isolatedParams(demo),day,...(key?[key]:[])) as Snap[];
  const start=Date.parse(day+'T00:00:00+08:00');
  for(const s of snaps){if(s.read_at>now||!allowed(s))continue;const hour=Math.floor((s.read_at-start)/3600000);if(hour<0||hour>23)continue;
    const k=JSON.stringify([s.source,s.export_key]),old=prior.get(k)||zero(),h=hours[hour];
    h.read=true;h.includesEarlier||=!prior.has(k)&&hour>0;
    add(h,{cost_fen:s.cost_fen-old.cost_fen,amount_fen:s.amount_fen-old.amount_fen,orders:s.orders-old.orders,read_at:s.read_at});prior.set(k,s);
  }
  const cumulative=zero();return hours.map(h=>{add(cumulative,h);return {hour:h.hour,...adMetrics(h),read:h.read,includesEarlier:h.includesEarlier,readAt:h.read_at||null,cumulative:adMetrics(cumulative)};});
}
export function adFilmDetail(db:LedgerDatabase,actor:UserRow,now:number,key:string){
  assertAdViewer(actor);const match=adMatches(db,[key],now,actor.demo).get(key);
  if(!visible(actor,match))throw new ApiError(403,'FORBIDDEN','不能看这个组的投流数据');
  const dates=Array.from({length:30},(_,i)=>adDate(beijingDay(now)-(29-i)*DAY));
  const rows=adWorkDays(db,dates[0],dates[29],actor.demo,key),days=new Map<string,Numbers>();
  for(const r of rows)if(r.day>=dates[0]&&r.day<=dates[29])days.set(r.day,add(days.get(r.day)||zero(),r));
  if(!days.size)throw new ApiError(404,'NOT_FOUND','没有这条片子的投流读数');
  const coverage=adWorkCoverage(db,dates[0],dates[29],now,actor.demo,rows,r=>r.day);
  return {key,breakEvenRoi:adBreakEvenRoi(db,actor.demo),hourly:adHourly(db,now,()=>true,key,actor.demo),daily:dates.map(day=>{const n=days.get(day);return {day,...adMetrics(n||zero()),read:!!n,readAt:n?.read_at||null,coverage:coverage.get(day)};})};
}
