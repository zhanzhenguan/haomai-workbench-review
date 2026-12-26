import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import type {LedgerDatabase} from '../../db.js';
import {ApiError,DAY,type UserRow} from '../../auth/auth.js';
import {isTeamLead,isTeamMember} from '../../auth/team-access.js';
import {latestStatsFrom} from '../../utils/latest-stats.js';
import {companyRead} from '../hot/company-read-cache.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {adDate,adPeriodDays,adMatches,adMetrics,adFreshness,adSourceStatus,adHourly,assertAdViewer} from '../ads/ad-data.js';
import {adWorkCoverage,adWorkDays} from '../ads/ad-coverage.js';
import {canonicalExternalWork,combineAdCoverage,type AdCoverage} from '../../../shared/ad.js';
import {accountOverlaps,isActiveAccount} from '../../auth/account-identity.js';
import {calculateVideoData} from '../video/video-data.js';
import {defaultVideoReadDay,primeVideoHistory,videoDayObservation,preferVideoObservation,videoReads,videoBatchSize,completeVideoBatch,type VideoRead,type VideoObservation} from '../video/video-data-history.js';
import {videoName} from '../../../shared/video-name.js';
import {videoNamingInput} from '../video/video-names.js';
import {compareManageSales,manageTotals,type ManageData,type ManageAccount,type ManageFilmRanking,type OverviewSecondary,type OverviewFilm} from '../../../shared/core/manage.js';
import {manageIssues,matchIssueFilms} from './manage-issues.js';
import {manageLogin,unknownManageLogin} from './manage-login.js';
import {publishedSeatsByAccount,publishSeats} from '../publish/publish-day.js';
import {adTables} from '../ads/ad-tables.js';
import {isolatedParams,isolatedSql,permissionFlags} from '../../auth/permission-flags.js';

/** The page's selected period. Account sub-requests (cover, preview, issues) carry it so the same rows are authorized. */
export const managePeriodFields={period:z.enum(['day','week','month','today']).default('day'),day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()};
const query=z.object(managePeriodFields).strict();
type Input=z.infer<typeof query>;
export const managePeriod=(input:{period?:Input['period'];day?:string})=>({period:input.period??'day',...(input.day?{day:input.day}:{})}) as Input;
const periodSearch=(input:Input)=>'period='+input.period+(input.day?'&day='+input.day:'');
// 只有读数封面要换到管理页的地址、带上页面时段去核权限；好麦片子的封面 /api/media/<编号> 有自己的权限检查，原样返回。
// （11-30 审查：以前给所有封面都拼 &period=…，/api/media/<编号> 没有问号，拼完整个被当成编号去查，好麦片子的封面全空白。）
const manageCoverUrl=(url:string|null|undefined,input:Input)=>{
  if(!url)return null;
  if(!url.startsWith('/api/stats-covers/'))return url;
  const managed=url.replace('/api/stats-covers/','/api/manage/stats-covers/');
  return managed+(managed.includes('?')?'&':'?')+periodSearch(input);
};
type Account={id:string;name:string;user_id:string;group_id:string;talent_id:string|null;avatar_filename:string|null;avatar_at:number|null;demo:number;registered_at:number|null;retired_at:number|null};
type Talent={id:string;name:string;avatar_key:string|null;thumb_key:string|null};
const dayStart=(day:string)=>Date.parse(day+'T00:00:00+08:00');
type Item={account_id:string;video_id:string;external_id:string|null;user_id:string;result:string;scheduled_at:number|null;published_at:number|null;updated_at:number;created_at:number;product_link:string|null;filename:string|null;product:string;copy:string;source_json:string|null;product_confirmed:number|null};
const cartTime=(p:Item)=>p.result==='scheduled'?p.updated_at:p.published_at??p.created_at;
export function assertManageViewer(actor:UserRow){if(actor.status!=='active'||actor.role!=='admin'&&actor.role!=='leader'&&!isTeamLead(actor))throw new ApiError(403,'FORBIDDEN','只有管理员、组长和小组长能看管理');}
function dates(now:number,input:Input){
 if(input.period==='today'){
  if(input.day)throw new ApiError(400,'MANAGE_DAY','今天不能同时指定历史日期');
  const today=adDate(now);return {first:today,last:today,today};
 }
 if(input.day){const at=Date.parse(input.day+'T00:00:00+08:00');if(!Number.isFinite(at)||adDate(at)!==input.day||at>=beijingDay(now)||at<beijingDay(now)-14*DAY)throw new ApiError(400,'MANAGE_DAY','请选择最近 14 天');return {first:input.day,last:input.day,today:adDate(now)};}
 return adPeriodDays(now,input.period);
}
const filename=(name:string)=>name.replace(/^.*[\\/]/,'').replace(/\.[^.]+$/,'').normalize('NFKC').replace(/[‐‑‒–—﹘﹣－]/g,'-');
/** No inferred binding is persisted. Unknown titles remain in the denominator. */
export function inferredTalent(titles:string[],talents:Talent[]){
 if(titles.length<3)return null;const counts=new Map<string,number>();
 for(const title of titles){const parts=filename(title).split('-');if(parts.length<3)continue;const talent=talents.find(t=>t.name===parts[0]);if(talent)counts.set(talent.id,(counts.get(talent.id)||0)+1);}
 return [...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).find(([,n])=>n/titles.length>=.8)?.[0]||null;
}
// All management date selectors use the same Beijing read days and batch rules.
function periodVideoPlays(db:LedgerDatabase,accounts:Account[],now:number,range:{first:string;last:string},includeWorks=false){
 const totals=new Map<string,{plays:number|null;read:number;expected:number;works:Map<string,number>}>();
 const first=dayStart(range.first)+DAY,last=dayStart(range.last)+DAY;
 if(!accounts.length||first>last||first>beijingDay(now))return totals;
 const ids=accounts.map(a=>a.id),history=primeVideoHistory(db,now,ids,Math.min(first,defaultVideoReadDay(now)));
 const reads=new Map<string,Map<number,VideoRead>>();
 for(const read of videoReads(db,ids,Math.min(now,last+DAY-1),first))if(read.result==='ok'&&beijingDay(read.captured_at)<=last){
  if(!reads.has(read.account_id))reads.set(read.account_id,new Map());
  reads.get(read.account_id)!.set(beijingDay(read.captured_at),read);
 }
 const batchSize=videoBatchSize(db);
 const hasWork=db.prepare('SELECT 1 FROM account_stats WHERE account_id=? AND captured_at<=? LIMIT 1');
 for(const account of accounts){
  const works=new Map<string,number>();
  let plays:number|null=null,read=0,expected=0;
  const historyWorks=history.get(account.id);
  for(let day=first;day<=last;day+=DAY){
   if(!accountOverlaps(account,day-DAY,day))continue;
   expected++;
   const batch=reads.get(account.id)?.get(day);
   if(!batch)continue;
   const observations=new Map<string,VideoObservation|null>();
   let numeric=0,older=0;
   for(const [key,days] of historyWorks??[]){
    const current=days.get(day);
    if(!current)continue;
    const value=videoDayObservation(days,true,day);
    if(value!==null||current[4]>=day)numeric++;
    if(current[4]<day)older++;
    if(value!==null){
     const external=canonicalExternalWork(key.slice(account.id.length+1));
     observations.set(external,preferVideoObservation(observations.get(external)??null,value));
    }
   }
   for(const [external,value] of observations)if(value){
    plays=(plays??0)+value.value;
    if(includeWorks)works.set(external,(works.get(external)??0)+value.value);
   }
   if(completeVideoBatch(batch,numeric,()=>batchSize(batch),()=>!!hasWork.get(account.id,now))){
    read++;
    if(!observations.size&&(batch.works===0||older===0))plays??=0;
   }
  }
  totals.set(account.id,{plays,read,expected,works});
 }
 return totals;
}
function calculateCompany(db:LedgerDatabase,demo:number,now:number,input:Input){
 const range=dates(now,input),today=beijingDay(now),users=db.prepare('SELECT u.*,g.name group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id WHERE u.demo=? ORDER BY u.id').all(demo) as UserRow[],byUser=new Map(users.map(u=>[u.id,u]));
 const first=dayStart(range.first),last=dayStart(range.last),isToday=input.period==='today';
 const talents=db.prepare('SELECT t.id,t.name,o.avatar_key,o.thumb_key FROM library_talents t LEFT JOIN library_outfits o ON o.id=t.default_outfit_id AND o.deleted_at IS NULL WHERE t.demo=? AND t.deleted_at IS NULL ORDER BY t.id').all(demo) as Talent[],byTalent=new Map(talents.map(t=>[t.id,t]));
 const accounts=db.prepare(`SELECT a.* FROM accounts a WHERE a.demo=? AND (a.retired_at IS NULL OR a.retired_at>?)
  AND NOT EXISTS(SELECT 1 FROM account_merges m WHERE m.old_id=a.id) ORDER BY a.id`).all(demo,first) as Account[],ids=accounts.map(a=>a.id),marks=ids.map(()=>'?').join(',');
 // Keep the 30-day owner history and the selected period's full cart lookback.
 const cartFrom=first-7*DAY,itemFrom=Math.min(now-30*DAY,cartFrom);
 const items=ids.length?db.prepare(`SELECT p.account_id,p.video_id,p.external_id,p.result,p.scheduled_at,p.published_at,p.updated_at,p.product_link,j.user_id,j.created_at,n.filename,'' product,'' copy,NULL source_json,NULL product_confirmed FROM publish_items p JOIN publish_jobs j ON j.id=p.job_id LEFT JOIN source_files n ON n.video_id=p.video_id
  WHERE p.account_id IN (${marks}) AND p.demo=? AND j.demo=? AND (p.updated_at>=? OR p.published_at>=? OR p.scheduled_at>=?) ORDER BY p.account_id,p.id`).all(...ids,demo,demo,itemFrom,itemFrom,today) as Item[]:[];
 const byAccount=new Map<string,Item[]>();for(const p of items){if(!byAccount.has(p.account_id))byAccount.set(p.account_id,[]);byAccount.get(p.account_id)!.push(p);}
 let nextAt=today+DAY;
 for(const p of items)for(const [at,window] of [[p.published_at??p.created_at,30*DAY],[cartTime(p),7*DAY]] as const){if(at>now)nextAt=Math.min(nextAt,at);else if(at+window>=now)nextAt=Math.min(nextAt,at+window+1);}
 // The ingest clock allows a short forward skew. Such rows enter the view at
 // their source time even when no later write occurs to invalidate the cache.
 for(const table of ['account_sales','channel_notifications']){const future=db.prepare(`SELECT MIN(captured_at) at FROM ${table} WHERE demo=? AND captured_at>?`).get(demo,now) as {at:number|null};if(future.at!==null)nextAt=Math.min(nextAt,future.at);}
 const sales=db.prepare('SELECT account_id,day,amount_fen,captured_at FROM account_sales WHERE demo=? AND day BETWEEN ? AND ? AND captured_at<=?').all(demo,range.first,range.last,now) as {account_id:string;day:string;amount_fen:number;captured_at:number}[];
 const byId=new Map(accounts.map(a=>[a.id,a])),salesBy=new Map<string,{amount:number;read:number;at:number}>();
 for(const sale of sales){
  const a=byId.get(sale.account_id),day=dayStart(sale.day);
  if(!a||!accountOverlaps(a,day,day+DAY))continue;
  const n=salesBy.get(a.id)??{amount:0,read:0,at:0};
  n.amount+=sale.amount_fen;n.read++;n.at=Math.max(n.at,sale.captured_at);salesBy.set(a.id,n);
 }
 const eligible:{account:Account;published:Item[];owner:UserRow;current:boolean;historical:boolean}[]=[];
 const cartWork=db.prepare(`SELECT s.captured_at FROM account_stats s WHERE s.account_id=? AND s.captured_at BETWEEN ? AND ? AND json_extract(s.extra_json,'$.product.id') IS NOT NULL AND s.demo=? AND s.published_at<=?
  AND s.rowid=(SELECT rowid FROM account_stats WHERE account_id=s.account_id AND external_id=s.external_id AND captured_at<=? ORDER BY captured_at DESC LIMIT 1) ORDER BY s.captured_at DESC LIMIT 1`);
 for(const a of accounts){
  const ps=byAccount.get(a.id)||[];
  const retiredBefore=(a.retired_at??Infinity)-1;
  const cartAt=(from:number,at:number,historical=false)=>{
   if(ps.some(p=>{const t=cartTime(p);return !!p.product_link?.trim()&&['published','scheduled'].includes(p.result)&&t>=from&&t<=at;}))return true;
   // A business day's works are read the next day. Exclude works first published after the selected period.
   const followingDay=historical&&!isToday;
   const readFrom=followingDay?from+DAY:from,readThrough=historical?Math.min(now,at+(followingDay?DAY:0),retiredBefore):at;
   const work=cartWork.get(a.id,readFrom,readThrough,demo,historical?at:Infinity,readThrough) as {captured_at:number}|undefined;
   if(work&&!historical)nextAt=Math.min(nextAt,work.captured_at+7*DAY+1);
   return !!work;
  };
  const current=isActiveAccount(a)&&cartAt(now-7*DAY,now);
  const historical=first<=last&&accountOverlaps(a,first,last+DAY)&&
   (salesBy.has(a.id)||isToday&&current||cartAt(cartFrom,Math.min(last+DAY-1,retiredBefore,isToday?now:Infinity),true));
   if(!current&&!historical)continue;
  const published=ps.filter(p=>p.result==='published'&&(p.published_at??p.created_at)>=now-30*DAY&&(p.published_at??p.created_at)<=now);
  const counts=new Map<string,number>();for(const p of published)if(byUser.has(p.user_id))counts.set(p.user_id,(counts.get(p.user_id)||0)+1);
  const owner=byUser.get([...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0]?.[0]||a.user_id);if(!owner)continue;
   eligible.push({account:a,published,owner,current,historical});
 }
 // Only these accounts can use capture descriptions to infer a talent.
 const unbound=eligible.filter(({account})=>!account.talent_id).map(({account})=>account.id);
 const recentStats=unbound.length?db.prepare(`SELECT s.account_id,s.external_id,s.description,s.published_at,s.captured_at ${latestStatsFrom(unbound.length)} WHERE s.demo=? AND s.published_at BETWEEN ? AND ?`).all(...unbound,now,demo,now-30*DAY,now) as {account_id:string;external_id:string;description:string;published_at:number;captured_at:number}[]:[];
 const statsBy=new Map<string,typeof recentStats>();
 for(const s of recentStats){
  if(!statsBy.has(s.account_id))statsBy.set(s.account_id,[]);
  statsBy.get(s.account_id)!.push(s);
  for(const [at,window]of [[s.published_at,30*DAY],[s.captured_at,7*DAY]] as const)if(at<=now&&at+window>=now)nextAt=Math.min(nextAt,at+window+1);
 }
  const selected=eligible.flatMap(({account,owner,published,current,historical})=>{
  let talent=byTalent.get(account.talent_id||'');
  if(!account.talent_id){
   const titles=new Map<string,string>();for(const p of published)titles.set(p.external_id||p.video_id,p.filename||videoName(videoNamingInput(p)));
   for(const s of statsBy.get(account.id)||[])if(!titles.has(s.external_id))titles.set(s.external_id,s.description);
   talent=byTalent.get(inferredTalent([...titles.values()],talents)||'');
  }
   return talent?[{account,talent,owner,current,historical}]:[];
 });
 const roster=selected.map(s=>s.account),rosterIds=roster.map(a=>a.id);
 const issues=manageIssues(db,demo,rosterIds,now);nextAt=Math.min(nextAt,issues.nextAt);
 const login=manageLogin(db,demo,rosterIds,now);nextAt=Math.min(nextAt,login.nextAt);
  const historicalRoster=selected.filter(s=>s.historical).map(s=>s.account);
  const playsBy=periodVideoPlays(db,historicalRoster,now,range);
  const rosterById=new Map(historicalRoster.map(a=>[a.id,a]));
 const adRows=adWorkDays(db,range.first,range.last,demo).filter(r=>{
  if(!isToday||r.read_at<=now)return true;
  nextAt=Math.min(nextAt,r.read_at);return false;
 }),matches=adMatches(db,[...new Set(adRows.map(r=>r.export_key))],now,demo);
 const ads=adRows.filter(r=>{const a=rosterById.get(matches.get(r.export_key)?.account_id??'');const day=dayStart(r.day);return !!a&&accountOverlaps(a,day,day+DAY);});
 const workCoverage=adWorkCoverage(db,range.first,range.last,now,demo,ads),adsBy=new Map<string,{cost:number|null;amount:number|null;orders:number|null;commission:number;missingCommission:boolean;coverage:AdCoverage[];sources:Set<string>}>();
 const params=ads.length?db.prepare('SELECT product,commission,refund FROM ad_product_params WHERE demo=? AND product IS NOT NULL').all(demo) as {product:string;commission:number;refund:number}[]:[];
 const rates=new Map(params.map(p=>[p.product.trim(),p.commission*(1-p.refund)]));
 const adAccount=(key:string)=>{const id=matches.get(key)!.account_id;if(!adsBy.has(id))adsBy.set(id,{cost:null,amount:null,orders:null,commission:0,missingCommission:false,coverage:[],sources:new Set()});return adsBy.get(id)!;};
 for(const ad of ads){
  const inPeriod=ad.day>=range.first&&ad.day<=range.last;
  // Today's readers can report a pause or expired login before they write any rows for today.
  if(!inPeriod&&!isToday)continue;
  const n=adAccount(ad.export_key);
  n.sources.add(ad.source);
  if(!inPeriod)continue;
  n.cost=(n.cost??0)+ad.cost_fen;n.amount=(n.amount??0)+ad.amount_fen;n.orders=(n.orders??0)+ad.orders;
  const rate=rates.get(ad.product_name.trim())??rates.get(matches.get(ad.export_key)?.product?.trim()??'');
  if(rate===undefined&&ad.amount_fen!==0)n.missingCommission=true;
  else n.commission+=ad.amount_fen*(rate??0);
 }
 for(const [key,coverage] of workCoverage)adAccount(key).coverage.push(coverage);
 const publishedByAccount=publishedSeatsByAccount(db,rosterIds,today,now);
 const nextPublication=db.prepare(`SELECT MIN(published_at) at FROM publications
   WHERE result='published' AND published_at>? AND published_at<? AND account_id IN (SELECT value FROM json_each(?))`)
   .get(now,today+DAY,JSON.stringify(rosterIds)) as {at:number|null};
 nextAt=Math.min(nextAt,nextPublication.at??Infinity);
  const rows:ManageAccount[]=selected.map(({account:a,talent:t,owner,current:active})=>{
   const lead=owner.team_lead?owner:byUser.get(owner.team_lead_id||''),ad=adsBy.get(a.id),ps=byAccount.get(a.id)||[],sales=salesBy.get(a.id);
  // Preserve older job records while deduplicating against the publication ledger.
  const {planned,published}=active?publishSeats([...ps,...(publishedByAccount.get(a.id)??[])],today,now):{planned:0,published:0};
  const playback=playsBy.get(a.id),expected=playback?.expected??0;
  return {id:a.id,name:a.name,talentId:t.id,groupId:a.group_id,owner:{id:owner.id,name:owner.name,leadId:lead?.id||null,leadName:lead?.name||''},
   avatarUrl:a.avatar_filename?'/api/account-avatars/'+a.id+'?v='+a.avatar_at:null,avatarKey:t.avatar_key||t.thumb_key,
   login:login.byAccount.get(a.id)??unknownManageLogin,
   violation:issues.flags.get(a.id)!.violations>0,issues:issues.flags.get(a.id)!,salesFen:sales?.amount??null,salesReadAt:sales?.at??null,
   salesCoverage:{read:sales?.read??0,expected:isToday?Number(accountOverlaps(a,first,first+DAY)):expected},
   adCoverage:combineAdCoverage(ad?.coverage??[]),adNeedLogin:false,costFen:ad?.cost??null,returnFen:ad?.amount??null,roi:ad?.cost&&ad.amount!==null?ad.amount/ad.cost:null,
   orders:ad?.orders??null,commissionFen:ad?.cost!=null&&!ad.missingCommission?Math.round(ad.commission):null,
   plays:playback?.plays??null,playCoverage:{read:playback?.read??0,expected},count:Number(active),capacity:active?5:0,planned,published};
 });
 return {range,users,rows,talents,nextAt,ads,matches,adSources:new Map([...adsBy].map(([id,ad])=>[id,ad.sources]))};
}
const company=(db:LedgerDatabase,demo:number,now:number,input:Input)=>companyRead(db,'manage:'+JSON.stringify([demo,input]),now,()=>calculateCompany(db,demo,now,input),undefined,value=>value.nextAt);
function allowed(actor:UserRow,row:ManageAccount,users:UserRow[]){return actor.role==='admin'||actor.role==='leader'&&actor.group_id===row.groupId||isTeamLead(actor)&&row.groupId===actor.group_id&&(row.owner.id===actor.id||isTeamMember(actor,users.find(u=>u.id===row.owner.id)));}
export function assertManageAccount(db:LedgerDatabase,actor:UserRow,now:number,id:string,input:Input={period:'day'}){assertManageViewer(actor);const all=company(db,actor.demo,now,input),row=all.rows.find(a=>a.id===id);if(!row||!allowed(actor,row,all.users))throw new ApiError(403,'FORBIDDEN','不能看这个号的管理数据');return row;}
export function getManage(db:LedgerDatabase,actor:UserRow,now:number,input:Input,photo:(key:string|null)=>string|null=()=>null):ManageData{
 assertManageViewer(actor);const all=company(db,actor.demo,now,input),visible=all.rows.filter(r=>allowed(actor,r,all.users));
 const groups=db.prepare('SELECT id,name FROM groups WHERE demo=? ORDER BY created_at,id').all(actor.demo) as {id:string;name:string}[];
 // Reader heartbeats and login expiry can change while the company totals are cached.
 const sources=new Set(visible.flatMap(r=>[...(all.adSources.get(r.id)??[])]));
 const status=sources.size&&(input.period==='today'||all.range.last===adDate(now-DAY))?adSourceStatus(db,sources,actor.demo):undefined;
 const rows=visible.map(r=>{
  const avatarUrl=r.avatarUrl||photo(r.avatarKey),accountSources=all.adSources.get(r.id);
  const current=status?.owners.size&&accountSources?adFreshness(status,now,accountSources):null;
  const adNeedLogin=!!current?.needLogin,adPaused=current?.state==='paused';
  const enriched=avatarUrl===r.avatarUrl&&!adNeedLogin&&!adPaused?r:{...r,avatarUrl,adNeedLogin,adPaused};
  if(actor.role!=='member')return enriched;
  const {commissionFen,...rest}=enriched;
  return rest;
 });
 const total=manageTotals(rows),coverage=total.adCoverage;
 return {...all.range,observedAt:now,period:input.period,salesLabel:'卖了',adFreshness:{lastSuccessAt:coverage.through,needLogin:!!total.adNeedLogin,coverage},total,people:[...new Map(rows.map(r=>[r.owner.id,r.owner])).values()],groups:groups.filter(g=>actor.role==='admin'||g.id===actor.group_id).map(g=>{
  const own=rows.filter(r=>r.groupId===g.id),users=all.users.filter(u=>u.group_id===g.id);
  return {...g,leader:users.find(u=>u.role==='leader')?.name||'未定',members:users.filter(u=>u.role==='member'&&u.status==='active').length,...manageTotals(own),talents:all.talents.flatMap(t=>{
   const accounts=own.filter(a=>a.talentId===t.id).sort((a,b)=>compareManageSales(a,b)||a.id.localeCompare(b.id));if(!accounts.length)return [];
   return [{id:t.id,name:t.name,avatarUrl:accounts[0].avatarUrl,avatarKey:t.avatar_key||t.thumb_key,accounts,...manageTotals(accounts)}];
  }).sort((a,b)=>compareManageSales(a,b)||a.id.localeCompare(b.id))};
 })};
}
export function registerManage(app:FastifyInstance,db:LedgerDatabase,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>,photo:(key:string|null)=>string|null){
 app.get('/api/manage',{preHandler:auth},async req=>getManage(db,req.auth!.user,now(),query.parse(req.query),photo));
 app.get('/api/manage/overview',{preHandler:auth},async req=>{
  const {group,...input}=query.extend({group:z.string().max(128).optional()}).parse(req.query);
  return overviewSecondary(db,req.auth!.user,now(),input,group);
 });
 app.get('/api/manage/accounts/:accountId/issues',{preHandler:auth},async req=>{
  const at=now(),actor=req.auth!.user,id=z.string().uuid().parse((req.params as {accountId:string}).accountId),input=query.parse(req.query);
  assertManageAccount(db,actor,at,id,input);
  const all=company(db,actor.demo,at,input),issues=manageIssues(db,actor.demo,all.rows.map(a=>a.id),at).byAccount.get(id)!;
  return {items:matchIssueFilms(db,actor.demo,id,issues.items,at),throttle:issues.throttle};
 });
 app.get('/api/manage/accounts/:accountId',{preHandler:auth},async req=>{
  const input=query.parse(req.query),at=now(),actor=req.auth!.user,id=z.string().uuid().parse((req.params as {accountId:string}).accountId);
  const account=assertManageAccount(db,actor,at,id,input),all=company(db,actor.demo,at,input),a=db.prepare('SELECT * FROM accounts WHERE id=?').get(id) as Account;
  const range=all.range;
  const ads=adWorkDays(db,range.first,range.last,actor.demo).filter(r=>{
   const day=dayStart(r.day);
   return r.day>=range.first&&r.day<=range.last&&(input.period!=='today'||r.read_at<=at)&&accountOverlaps(a,day,day+DAY);
  });
  const matches=adMatches(db,[...new Set(ads.map(r=>r.export_key))],at,actor.demo);
  const byWork=new Map<string,{cost_fen:number;amount_fen:number;orders:number}>();
  for(const ad of ads){
   const match=matches.get(ad.export_key);
   if(match?.account_id!==id)continue;
   const external=canonicalExternalWork(match.external_id),value=byWork.get(external)??{cost_fen:0,amount_fen:0,orders:0};
   value.cost_fen+=ad.cost_fen;value.amount_fen+=ad.amount_fen;value.orders+=ad.orders;
   byWork.set(external,value);
  }
  const plays=periodVideoPlays(db,[a],at,range,true).get(id)?.works??new Map<string,number>();
  const qualifying=new Set([...byWork.keys(),...plays.keys()]);
  const data=calculateVideoData(db,all.users,at,true,undefined,[a],false,false,qualifying);
  const ranking:ManageFilmRanking=byWork.size?'ad':'plays';
  const score=(f:{externalId:string;periodPlays:number|null})=>ranking==='ad'?byWork.get(canonicalExternalWork(f.externalId))?.amount_fen??0:f.periodPlays??0;
  const films=data.films.map(f=>{
   const external=canonicalExternalWork(f.externalId),ad=byWork.get(external);
   return {...f,canRewrite:false,coverUrl:manageCoverUrl(f.coverUrl,input),ad:ad?adMetrics(ad):undefined,periodPlays:plays.get(external)??null,gold:false};
  })
   .sort((a,b)=>score(b)-score(a)||b.publishedAt-a.publishedAt||a.externalId.localeCompare(b.externalId));
  if(films.length&&score(films[0])>0)films[0].gold=true;
  // The existing account endpoint keeps its previous response fields.
  const {commissionFen,orders,salesReadAt,...plainAccount}=account;
  return {account:plainAccount,ranking,films,today:range.today};
 });
}

function overviewSecondary(db:LedgerDatabase,actor:UserRow,now:number,input:Input,group?:string):OverviewSecondary{
 assertManageViewer(actor);
 assertAdViewer(actor);
 const data=company(db,actor.demo,now,input);
 const inScope=(row:ManageAccount)=>allowed(actor,row,data.users)&&(!group||row.groupId===group);
 const rows=data.rows.filter(inScope),accounts=new Map(rows.map(a=>[a.id,a]));
 const ids=[...accounts.keys()];
 const salesLastReadAt=ids.length?(db.prepare("SELECT MAX(captured_at) AS at FROM account_sales WHERE demo=? AND account_id IN (SELECT value FROM json_each(?)) AND captured_at<=?")
  .get(actor.demo,JSON.stringify(ids),now) as {at:number|null}).at:null;
 const {first,last,today}=data.range;
 const adSources=new Set(rows.flatMap(r=>[...(data.adSources.get(r.id)??[])]));
 const statusFor=(sources:Set<string>)=>{
  // Legacy ad tables have no demo column. Do not disclose unassigned reader state to demo users.
  const unrestricted=actor.role==='admin'&&!group&&(permissionFlags.isolateDemo||actor.demo===0);
  return adFreshness(adSourceStatus(db,unrestricted?undefined:sources,actor.demo),now);
 };
 const matchHours=(day:string)=>{
  const sourceKeys=db.prepare('SELECT DISTINCT source,export_key FROM '+adTables.snapshots+' WHERE '+isolatedSql('demo=? AND ')+'day=? AND read_at<=?')
   .all(...isolatedParams(actor.demo),day,now) as {source:string;export_key:string}[];
  const matches=adMatches(db,[...new Set(sourceKeys.map(s=>s.export_key))],now,actor.demo);
  const start=dayStart(day);
  const scoped=sourceKeys.filter(s=>{
   const match=matches.get(s.export_key);
   return match&&accounts.has(match.account_id)&&accountOverlaps(match,start,start+DAY);
  });
  if(!scoped.length)return [];
  const keys=new Set(scoped.map(s=>s.export_key));
  for(const source of scoped)adSources.add(source.source);
  return adHourly(db,now,s=>keys.has(s.export_key),undefined,actor.demo,day);
 };
 let hours=ids.length&&first===last?matchHours(first):[];
 let status=statusFor(adSources),previous:OverviewSecondary['previous'];
 if(ids.length&&first===last&&(!hours.some(h=>h.read)||input.period==='today'&&(status.state==='paused'||status.needLogin))){
  const oldest=adDate(dayStart(first)-14*DAY);
  const days=db.prepare('SELECT DISTINCT day FROM '+adTables.snapshots+' WHERE '+isolatedSql('demo=? AND ')+'day>=? AND day<? AND read_at<=? ORDER BY day DESC')
   .iterate(...isolatedParams(actor.demo),oldest,first,now) as Iterable<{day:string}>;
  for(const {day} of days){
   const history=matchHours(day);
   if(history.some(h=>h.read)){previous={day,hours:history};break;}
  }
  status=statusFor(adSources);
 }
 const adPaused=status.state==='paused',adNeedLogin=status.needLogin;
 const unavailable=input.period==='today'&&(adPaused||adNeedLogin);
 const midnight=input.period==='today'&&now-beijingDay(now)<3600000;
 const products=new Map<string,OverviewSecondary['products'][number]>();
 const filmAds=new Map<string,OverviewFilm & {costFen:number}>();
 const readCover=(accountId:string,externalId:string,filename:string|null,path:string|null,ownerGroup:string|null)=>
  path&&(actor.role==='admin'||ownerGroup===actor.group_id)?path:filename?
   manageCoverUrl('/api/stats-covers/'+accountId+'?externalId='+encodeURIComponent(externalId)+'&v='+encodeURIComponent(filename),input):null;
 if(!unavailable)for(const ad of data.ads){
  if(ad.day<first||ad.day>last)continue;
  const m=data.matches.get(ad.export_key)!;
  const account=accounts.get(m.account_id);
  if(!account)continue;
  const coverUrl=readCover(account.id,m.external_id,m.cover_filename,m.cover_path,m.cover_owner_group);
  const product=ad.product_name.trim()||m.product;
  if(product){
   const p=products.get(product)??{name:product,costFen:0,returnFen:0,coverUrl};
   p.coverUrl??=coverUrl;p.costFen+=ad.cost_fen;p.returnFen+=ad.amount_fen;
   products.set(product,p);
  }
  const key=account.id+'|'+canonicalExternalWork(m.external_id);
  const f=filmAds.get(key)??{accountId:account.id,account:account.name,externalId:m.external_id,
   title:(m.video_id?videoName(videoNamingInput(m)):null)||m.description||'未提供文案',
   coverUrl,plays:m.plays,likes:m.likes,costFen:0,returnFen:0,roi:null};
  f.costFen+=ad.cost_fen;f.returnFen=(f.returnFen??0)+ad.amount_fen;
  filmAds.set(key,f);
 }
 const films:OverviewFilm[]=midnight&&[...filmAds.values()].every(f=>!f.returnFen)?[]:[...filmAds.values()].map(({costFen,...film})=>({...film,roi:costFen&&film.returnFen!==null?film.returnFen/costFen:null}));
 if(!films.length&&ids.length){
  const latest=db.prepare('WITH ranked AS (SELECT s.account_id,s.external_id,s.description,s.plays,s.likes,s.video_id,s.demo,s.published_at '
   +latestStatsFrom(ids.length)+' WHERE s.demo=? AND s.published_at BETWEEN ? AND ?'
   +' ORDER BY (s.published_at>=?) DESC,s.plays DESC,s.external_id LIMIT 20)'
   +' SELECT s.account_id,s.external_id,s.description,s.plays,s.likes,c.filename AS cover_filename,'
   +'v.id AS video_id,v.product,v.copy,v.cover_path,u.group_id AS cover_group,n.filename,n.source_json,n.product_confirmed '
   +'FROM ranked s LEFT JOIN stats_covers c ON c.account_id=s.account_id AND c.external_id=s.external_id'
   +' LEFT JOIN videos v ON v.id=s.video_id AND v.demo=s.demo LEFT JOIN users u ON u.id=v.user_id AND u.demo=s.demo'
   +' LEFT JOIN source_files n ON n.video_id=v.id AND n.demo=v.demo'
   +' ORDER BY (s.published_at>=?) DESC,s.plays DESC,s.external_id')
   .all(...ids,now,actor.demo,dayStart(first)-(input.period==='today'?7*DAY:0),Math.min(now,dayStart(last)+DAY-1),dayStart(first),dayStart(first)) as
    {account_id:string;external_id:string;description:string;plays:number;likes:number;cover_filename:string|null;cover_path:string|null;cover_group:string|null;
     video_id:string|null;product:string|null;copy:string|null;filename:string|null;source_json:string|null;product_confirmed:number|null}[];
  for(const f of latest)films.push({accountId:f.account_id,account:accounts.get(f.account_id)!.name,externalId:f.external_id,
   title:(f.video_id?videoName(videoNamingInput(f)):null)||f.description||'未提供文案',
   coverUrl:readCover(f.account_id,f.external_id,f.cover_filename,f.cover_path,f.cover_group),
   plays:f.plays,likes:f.likes,returnFen:null,roi:null});
 }
 let yesterdayTop:OverviewSecondary['yesterdayTop'];
 if(midnight){
  const yesterday=company(db,actor.demo,now,{period:'day'});
  const totals=new Map<string,{name:string;fen:number}>();
  const names=new Map(yesterday.talents.map(t=>[t.id,t.name]));
  for(const a of yesterday.rows){
   if(!inScope(a)||a.salesFen===null)continue;
   const talent=totals.get(a.talentId)??{name:names.get(a.talentId)??a.name,fen:0};
   talent.fen+=a.salesFen;
   totals.set(a.talentId,talent);
  }
  yesterdayTop=[...totals.values()].sort((a,b)=>b.fen-a.fen)[0];
 }
 const scopedReadAt=Math.max(0,...rows.map(r=>r.adCoverage.through??0),...[...hours,...(previous?.hours??[])].map(h=>h.readAt??0));
 const lastRead=scopedReadAt||(adPaused||actor.role==='admin'&&!group?status.lastSuccessAt:null);
 if(unavailable)hours=[];
 return {films:films.sort((a,b)=>(b.returnFen??-1)-(a.returnFen??-1)||b.plays-a.plays).slice(0,20),
  products:[...products.values()].sort((a,b)=>b.returnFen-a.returnFen).slice(0,20),hours,previous,
  salesLastReadAt,lastRead,adPaused,adNeedLogin,yesterdayTop};
}
