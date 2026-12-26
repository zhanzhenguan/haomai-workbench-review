import {permissionFlags} from '../../auth/permission-flags.js';
import {accountMembershipSql,accountUserSql,withAccountUsers,accountUsedBy,accountOverlaps,isActiveAccount,isAccountUser,resolveAccountId} from '../../auth/account-identity.js';
import {isTalentBoardVideo,talentBoardFilmLookup} from '../../auth/talent-board-access.js';
import {latestStatsFrom} from '../../utils/latest-stats.js';
import {selectCurrentAccountStatReadHeads} from '../../utils/account-stat-read-heads.js';
import {latestAccountStats} from '../account/account-stats-cache.js';
import {videoPreviewLookup} from './video-preview-storage.js';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError, audit, DAY, getUser, type UserRow} from '../../auth/auth.js';
import {hotRanking,groupHotRanking} from '../hot/hot-ranking.js';
import type {LedgerDatabase} from '../../db.js';
import {isTeamLead, isTeamMember} from '../../auth/team-access.js';
import {productDescriptionResolver} from '../product/product-names.js';
import {primeVideoHistory,videoWorkKey,videoDayObservation,preferVideoObservation,videoReads,completeVideoBatch,videoBatchSize,type VideoDaily,type VideoObservation,type VideoRead} from './video-data-history.js';
import {namedVideos,videoNamingInput} from './video-names.js';
import {videoName} from '../../../shared/video-name.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {companyAccountDetails,companyRead,companyTalentPartition} from '../hot/company-read-cache.js';
import {videoDataTransport} from './video-data-transport.js';
import {personalStatsAccounts} from '../publish/publish-accounts.js';
import {rankVideoRows,compareVideoPlays} from '../../../shared/video-data-ranking.js';
import {adFilmLookup,filmAd} from '../ads/ad-data.js';
import {canonicalExternalWork,type AdMetrics,type AdToday} from '../../../shared/ad.js';
export {beijingDay} from '../../utils/video-data-time.js';

const monthStart=(t:number)=>{const d=new Date(t+8*3600000);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)-8*3600000;};
const riseSchema=z.object({plays:z.number().int().min(50).max(100000),times:z.number().min(1.5).max(20)}).strict();
export type RiseSettings=z.infer<typeof riseSchema>;
const RISE_KEY='video-rise-v1';
export function riseSettings(db:LedgerDatabase):RiseSettings {
  const row=db.prepare('SELECT value_json FROM settings WHERE key=?').get(RISE_KEY) as {value_json:string}|undefined;
  try{if(row){const parsed=riseSchema.safeParse(JSON.parse(row.value_json));if(parsed.success)return parsed.data;}}catch{}
  return {plays:500,times:3};
}
export function registerRiseSettings(app:FastifyInstance,db:LedgerDatabase,now:()=>number,admin:(req:FastifyRequest)=>Promise<void>){
  app.get('/api/admin/rise-settings',{preHandler:admin},async()=>riseSettings(db));
  app.put('/api/admin/rise-settings',{preHandler:admin},async req=>{
    if(req.auth!.user.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员可以改起量标准');
    const value=riseSchema.parse(req.body);
    db.transaction(()=>{db.prepare('INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at').run(RISE_KEY,JSON.stringify(value),now());audit(db,req.auth!.user,'rise_settings',RISE_KEY,value,now());})();
    return value;
  });
}

// Read visibility is deliberately separate from publication / mutation scope.
export function canReadVideoAccount(actor:UserRow,owner:UserRow|undefined,shared=false){
  return !!owner&&owner.demo===actor.demo&&(shared||actor.id===owner.id||actor.role==='admin'||actor.role==='leader'&&actor.group_id===owner.group_id||isTeamMember(actor,owner));
}
export function assertVideoAccountRead(db:LedgerDatabase,actor:UserRow,accountId:string){
  accountId=resolveAccountId(db,accountId);
  const row=db.prepare('SELECT u.* FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.id=?').get(accountId) as UserRow|undefined;
  if(!canReadVideoAccount(actor,row,isAccountUser(db,accountId,actor.id))&&!teamUsesAccount(db,actor,accountId))throw new ApiError(403,'FORBIDDEN','不能看这个视频号的数据');
}
// 小组长的“我带的组”按号的当前使用人（负责人或共用人）算片子；封面和看片用同一口径，只读。
function teamUsesAccount(db:LedgerDatabase,actor:UserRow,accountId:string){
  if(!isTeamLead(actor))return false;
  const users=db.prepare(`SELECT u.* FROM users u WHERE u.id IN (
    SELECT a.user_id FROM accounts a WHERE a.id=? AND a.retired_at IS NULL
    UNION SELECT au.user_id FROM account_users au JOIN accounts a ON a.id=au.account_id WHERE a.id=? AND a.retired_at IS NULL)`).all(accountId,accountId) as UserRow[];
  return users.some(u=>isTeamMember(actor,u));
}
function personalVideoCoverLookup(db:LedgerDatabase,actor:UserRow,now:number,personalAccounts?:readonly {id:string}[]){
  if(actor.role!=='member')return () => false;
  const accounts=new Set((personalAccounts??personalStatsAccounts(db,actor,true)).map(a=>a.id));
  if(!accounts.size)return () => false;
  const readLinks=db.prepare(`SELECT DISTINCT s.account_id FROM account_stats s JOIN videos v ON v.id=s.video_id
    WHERE s.video_id=? AND v.demo=? AND v.cover_path=? AND s.captured_at<=? AND s.published_at BETWEEN ? AND ?`);
  return (videoId:string,coverPath:string)=>{
    const linked=readLinks.all(videoId,actor.demo,coverPath,now,now-30*DAY,now) as {account_id:string}[];
    return linked.some(s=>accounts.has(s.account_id));
  };
}
export function canReadPersonalVideoCover(db:LedgerDatabase,actor:UserRow,videoId:string,coverPath:string,now:number){
  return personalVideoCoverLookup(db,actor,now)(videoId,coverPath);
}
export type VideoScope='me'|'team'|'group'|'all';
export function videoDataUsers(db:LedgerDatabase,actor:UserRow,input:{scope?:VideoScope;groupId?:string;userId?:string}){
  const scope=input.scope||(actor.role==='admin'?'all':actor.role==='leader'?'group':'me');
  const users=db.prepare('SELECT u.*,g.name group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id WHERE u.demo=? ORDER BY u.created_at,u.id').all(actor.demo) as UserRow[];
  if(input.groupId&&actor.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员可以指定组');
  if(scope==='all'&&actor.role!=='admin'||scope==='group'&&actor.role==='member'||scope==='team'&&!isTeamLead(actor))throw new ApiError(403,'FORBIDDEN','不能看这个范围的数据');
  const groupId=input.groupId||(actor.role==='leader'?actor.group_id:undefined);
  if(input.groupId&&!db.prepare('SELECT 1 FROM groups WHERE id=? AND demo=?').get(input.groupId,actor.demo))throw new ApiError(404,'NOT_FOUND','组没找到');
  let visible=users.filter(u=>canReadVideoAccount(actor,u));
  if(scope==='me')visible=visible.filter(u=>u.id===actor.id);
  if(scope==='team')visible=visible.filter(u=>u.id===actor.id||isTeamMember(actor,u));
  if(scope==='group'&&!groupId)throw new ApiError(400,'GROUP_REQUIRED','请选择一个组');
  if(groupId)visible=visible.filter(u=>u.group_id===groupId);
  if(input.userId){
    const owner=users.find(u=>u.id===input.userId);
    // A member's own view is selected by scope=me, not a person drill-down.
    if(actor.role==='member'&&!isTeamLead(actor)||!owner||!visible.some(u=>u.id===owner.id))throw new ApiError(403,'FORBIDDEN','不能看这位同事的片子');
    visible=[owner];
  }
  return {scope,groupId:groupId??null,users:visible};
}
export type VideoLabel='up'|'mid'|'low'|'new'|null;
export function videoLabel(yesterday:number|null,usual:number|null,publishedAt:number,capturedAt:number,extra:Record<string,any>,duration:number|null,settings:RiseSettings){
  const age=Math.max(0,capturedAt-publishedAt),seconds=(n:number)=>Number(n.toFixed(1)),percent=(n:number)=>Math.round(n*100)+'%';
  if(yesterday===null)return {label:null as VideoLabel,tag:'',why:'',reason:null as 'opening'|'dragging'|null};
  if(yesterday>=settings.plays||usual!==null&&yesterday>=100&&yesterday>=usual*settings.times)return {
    label:'up' as VideoLabel,tag:'起量了',why:age>3*DAY?'发了 '+Math.floor(age/DAY)+' 天还在涨':typeof extra.fullPlayRate==='number'?'看完的人 '+percent(extra.fullPlayRate):'',reason:null,
  };
  if(age<12*3600000)return {label:'new' as VideoLabel,tag:'刚发',why:'',reason:null};
  if(yesterday>=50)return {label:'mid' as VideoLabel,tag:'还在涨',why:typeof extra.avgPlayTimeSec==='number'&&duration?'平均看 '+seconds(extra.avgPlayTimeSec)+' 秒，片子 '+seconds(duration)+' 秒':'',reason:null};
  if(age>7*DAY)return {label:null as VideoLabel,tag:'',why:'',reason:null};
  if(typeof extra.fastFlipRate==='number'&&extra.fastFlipRate>0.5)return {label:'low' as VideoLabel,tag:'没跑起来',why:'开头留不住人：'+percent(extra.fastFlipRate)+' 不到 3 秒就划走',reason:'opening' as const};
  if(typeof extra.avgPlayTimeSec==='number'&&duration&&extra.avgPlayTimeSec<duration/5)return {label:'low' as VideoLabel,tag:'没跑起来',why:'后面拖了：平均看 '+seconds(extra.avgPlayTimeSec)+' 秒，片子 '+seconds(duration)+' 秒',reason:'dragging' as const};
  return {label:'low' as VideoLabel,tag:'没跑起来',why:'',reason:null};
}
type Stat={id:string;account_id:string;external_id:string;video_id:string|null;description:string;duration:number|null;published_at:number;plays:number;likes:number;shares:number;comments:number;captured_at:number;yesterday_plays:number|null;extra_json:string;copy:string|null;video_product:string|null;cover_path:string|null;video_owner:string|null;filename?:string;source_json?:string;product_confirmed?:number;work_flags?:string|null;};
type Account={id:string;name:string;user_id:string;group_id:string;userIds?:string[];talent_id?:string|null;retired_at?:number|null;registered_at?:number|null};
// Both board and drill-down use the binding roster, independently of who owns
// or shares the registration. Retired accounts retain their historical films.
const talentAccounts=(db:LedgerDatabase,demo:number,talentId?:string)=>db.prepare('SELECT * FROM accounts WHERE demo=?'+(talentId?' AND talent_id=?':'')+' ORDER BY id').all(demo,...(talentId?[talentId]:[])) as Account[];
type Read=VideoRead;
const parseExtra=(s:string)=>{try{return JSON.parse(s) as Record<string,any>;}catch{return {};}};
const median=(v:number[])=>{v.sort((a,b)=>a-b);return v.length<3?null:v.length%2?v[v.length>>1]:(v[v.length/2-1]+v[v.length/2])/2;};
const latestWorkFlag=(account:string,work:string)=>`SELECT raw_flags_json FROM account_work_flags
  WHERE account_id=${account} AND external_id=${work} AND captured_at<=? ORDER BY captured_at DESC LIMIT 1`;

/** One calculation for the data page, dashboard rows, and team rows. */
export function calculateVideoData(db:LedgerDatabase,users:UserRow[],now:number,includeDetails=true,latestRows?:Stat[],personalAccounts?:Account[],byTalent=false,rankingOnly=false,extraWorks?:ReadonlySet<string>,summaryOnly=false){
  const today=beijingDay(now),month=monthStart(now),displaySince=now-30*DAY;
  const firstReadDay=includeDetails?Math.min(today-6*DAY,month+DAY):today-DAY,settings=riseSettings(db);
  const details=includeDetails&&!rankingOnly&&!summaryOnly;
  const preserveOldDetails=!!extraWorks?.size;
  const hasDisplayDetails=(s:Stat)=>s.published_at>=displaySince||preserveOldDetails;
  const ids=users.map(u=>u.id),marks=ids.map(()=>'?').join(',');
  const selectedUsers=new Set(ids);
  const accounts=withAccountUsers(db,personalAccounts??(ids.length?(db.prepare('SELECT * FROM accounts ORDER BY id').all() as Account[]):[])).filter(a=>personalAccounts||a.userIds.some(id=>selectedUsers.has(id)));
  const accountIds=accounts.map(a=>a.id),amarks=accountIds.map(()=>'?').join(',');
  // Only the latest row carries copy/extra/cover metadata. History transfers
  // compact numeric rows, one per work/day, instead of repeating long text.
  let latest=latestRows??[];
  if(!latestRows&&accountIds.length){
    if(rankingOnly||summaryOnly){
      latest=latestAccountStats(db,now,accountIds).map(s=>({...s,id:'',description:'',duration:0,likes:0,comments:0,extra_json:'{}',copy:null,video_product:null,cover_path:null,video_owner:null}));
    }else{
      // One indexed seek for each displayed work, instead of grouping every
      // flag capture for the selected accounts and then looking up its body.
      const fields=details?`s.id,s.account_id,s.external_id,s.video_id,
        CASE WHEN s.published_at>=@displaySince THEN s.description ELSE '' END description,
        s.duration,s.published_at,s.plays,s.likes,s.shares,s.comments,s.captured_at,s.yesterday_plays,
        CASE WHEN s.published_at>=@displaySince THEN s.extra_json ELSE '{}' END extra_json,
        v.copy,v.product video_product,v.cover_path,v.user_id video_owner,n.filename,n.source_json,n.product_confirmed,
        CASE WHEN s.published_at>=@displaySince THEN (${latestWorkFlag('s.account_id','s.external_id')}) END work_flags`
        :"s.id,s.account_id,s.external_id,s.published_at,s.captured_at,s.plays,s.yesterday_plays,s.shares,s.video_id,'' description,0 duration,0 likes,0 comments,'{}' extra_json,NULL copy,NULL video_product,NULL cover_path,NULL video_owner";
      const joins=' LEFT JOIN videos v ON s.published_at>=@displaySince AND v.id=s.video_id'
        +' LEFT JOIN source_files n ON s.published_at>=@displaySince AND n.video_id=s.video_id';
      if(details){
        let readCurrent:ReturnType<LedgerDatabase['prepare']>|undefined;
        let readHistory:ReturnType<LedgerDatabase['prepare']>|undefined;
        let future:ReturnType<typeof db.prepare<[string,number]>>|undefined;
        // A cached account may include a few extra details as the 30-day cutoff
        // advances. The cache drops them on a backward clock or source edit.
        const readDetails=(id:string)=>{
          const cutoff={displaySince:preserveOldDetails?Number.MIN_SAFE_INTEGER:displaySince};
          future??=db.prepare<[string,number]>('SELECT 1 FROM account_stat_heads WHERE account_id=? AND captured_at>? LIMIT 1');
          if(future.get(id,now))
            return (readHistory??=db.prepare('SELECT '+fields+' '+latestStatsFrom(1)+joins+' ORDER BY l.external_id')).all(cutoff,now,id,now) as Stat[];
          return (readCurrent??=db.prepare(selectCurrentAccountStatReadHeads(fields,joins))).all(cutoff,now,id) as Stat[];
        };
        latest=preserveOldDetails?accountIds.flatMap(readDetails):companyAccountDetails(db,now,accountIds,readDetails);
      }else latest=db.prepare('SELECT '+fields+' '+latestStatsFrom(accountIds.length)).all(...accountIds,now) as Stat[];
    }
  }
  const flagsForProvidedRows=details&&latestRows?db.prepare(latestWorkFlag('?','?')).pluck():undefined;
  type Daily=VideoDaily;
  const historyIndex=primeVideoHistory(db,now,accountIds,db.readonly?firstReadDay:undefined);
  const reads=videoReads(db,accountIds,now);
  const readDays=new Map<string,Set<number>>(),latestRead=new Map<string,Read>(),lastFans=new Map<string,number>(),lastOk=new Map<string,number>();
  const readBatches=new Map<string,Map<number,Read>>();
  for(const r of reads){latestRead.set(r.account_id,r);if(r.result==='ok'){
    if(!readDays.has(r.account_id))readDays.set(r.account_id,new Set());
    const day=beijingDay(r.captured_at);
    readDays.get(r.account_id)!.add(day);lastOk.set(r.account_id,r.captured_at);if(r.fans!==null)lastFans.set(r.account_id,r.fans);
    if(day>=firstReadDay){if(!readBatches.has(r.account_id))readBatches.set(r.account_id,new Map());readBatches.get(r.account_id)!.set(day,r);}
  }}
  const uploads=new Map<string,{capturedAt:number;state:'pending'|'failed'}>();
  if(accountIds.length&&!summaryOnly){
    const rows=db.prepare(`SELECT r.account_id,r.captured_at capturedAt,r.state FROM video_read_uploads r JOIN accounts a ON a.id=r.account_id
      WHERE r.account_id IN (${amarks}) AND r.captured_at<=? AND r.state<>'complete'
        AND ${accountUserSql('a','r.user_id')} ORDER BY r.captured_at`)
      .all(...accountIds,now) as {account_id:string;capturedAt:number;state:'pending'|'failed'}[];
    for(const {account_id,capturedAt,state} of rows)
      if(capturedAt>(lastOk.get(account_id)??-Infinity))uploads.set(account_id,{capturedAt,state});
  }
  const key=videoWorkKey,byAccount=new Map<string,Stat[]>();
  for(const s of latest){if(!byAccount.has(s.account_id))byAccount.set(s.account_id,[]);byAccount.get(s.account_id)!.push(s);}
  const baselines=new Map<string,number|null>(),baselineCandidates=accounts.flatMap(a=>(byAccount.get(a.id)||[]).filter(w=>w.published_at<today-DAY).sort((a,b)=>b.published_at-a.published_at||a.external_id.localeCompare(b.external_id)).slice(0,10)),baselineValues=new Map<string,number[]>();
  // The baseline uses the final first-day capture, even if it is after now.
  for(let offset=0;offset<baselineCandidates.length;offset+=300){
    const batch=baselineCandidates.slice(offset,offset+300);
    const rows=db.prepare(`WITH candidates(account_id,external_id,day) AS (VALUES ${batch.map(()=>'(?,?,?)').join(',')})
      SELECT c.account_id,d.yesterday_plays FROM candidates c CROSS JOIN account_stat_days d
        ON d.account_id=c.account_id AND d.day=c.day AND d.external_id=c.external_id`)
      .all(...batch.flatMap(w=>[w.account_id,w.external_id,beijingDay(w.published_at)+DAY])) as {account_id:string;yesterday_plays:number|null}[];
    for(const row of rows)if(row.yesterday_plays!==null){let values=baselineValues.get(row.account_id);if(!values){values=[];baselineValues.set(row.account_id,values);}values.push(row.yesterday_plays);}
  }
  for(const a of accounts)baselines.set(a.id,median(baselineValues.get(a.id)||[]));
  const covers=new Map(details&&accountIds.length?(db.prepare('SELECT account_id,external_id,filename FROM stats_covers WHERE account_id IN ('+amarks+')').all(...accountIds) as {account_id:string;external_id:string;filename:string}[]).map(c=>[key(c.account_id,c.external_id),c.filename]):[]);
  const owners=new Map(users.map(u=>[u.id,u])),accountMap=new Map(accounts.map(a=>[a.id,a])),resolvers=new Map<string,(description:string)=>string>();
  const colleagueIds=[...new Set(accounts.map(a=>a.user_id).filter(id=>!owners.has(id)))];
  if(colleagueIds.length){
    const colleagues=db.prepare('SELECT u.*,g.name group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id WHERE u.id IN ('+colleagueIds.map(()=>'?').join(',')+')').all(...colleagueIds) as UserRow[];
    for(const u of colleagues)owners.set(u.id,u);
  }
  const dayCount=(today-firstReadDay)/DAY+1;
  const chartDates=Array.from({length:7},(_,i)=>new Date(today-(7-i)*DAY+8*3600000).toISOString().slice(0,10));
  // Names and parsed metadata repeat across account snapshots. Reuse them only
  // within this calculation, so source edits are visible on the very next read.
  const titles=new Map<string,string>(),names=new Map<string,string>(),extras=new Map<string,Record<string,any>>();
  if(details)for(const s of latest){if(!hasDisplayDetails(s)||!s.video_id||titles.has(s.video_id))continue;const key=JSON.stringify([s.video_product,s.filename,s.source_json,s.product_confirmed,s.copy]);let title=names.get(key);if(title===undefined){title=videoName(videoNamingInput({product:s.video_product,filename:s.filename,source_json:s.source_json,product_confirmed:s.product_confirmed,copy:s.copy}))||s.video_product||'';names.set(key,title);}titles.set(s.video_id,title);}
  const extraFor=(text:string)=>{if(!details)return {};let value=extras.get(text);if(!value){value=parseExtra(text);extras.set(text,value);}return value;};
  const filmGrowths=new Map<string,(VideoObservation|null)[]>();
  const numericBatches=new Map<string,Map<number,number>>();
  const films=latest.map(last=>{
    const a=accountMap.get(last.account_id)!,owner=owners.get(a.user_id)!,extra=extraFor(last.extra_json),rows=historyIndex.get(a.id)?.get(key(a.id,last.external_id))||new Map<number,Daily>(),growths:(VideoObservation|null)[]=[];
    growths.length=dayCount;growths.fill(null);for(const day of rows.keys()){
      if(day<firstReadDay||day>today||!accountOverlaps(a,day-DAY,day))continue;
      const n=videoDayObservation(rows,!!readDays.get(a.id)?.has(day),day),i=(day-firstReadDay)/DAY;growths[i]=n;
      if(n!==null||last.published_at>=day){if(!numericBatches.has(a.id))numericBatches.set(a.id,new Map());const values=numericBatches.get(a.id)!;values.set(day,(values.get(day)??0)+1);}
    }
    filmGrowths.set(a.id+':'+last.external_id,growths);
    const yesterday=growths[dayCount-1]?.value??null,previous=growths[dayCount-2]?.value??null;
    const history=details&&last.published_at>=displaySince?Array.from({length:7},(_,i)=>{const day=today-(6-i)*DAY;return {date:chartDates[i],plays:growths[(day-firstReadDay)/DAY]?.value??null};}):[];
    let product=last.video_product||'';if(details&&hasDisplayDetails(last)&&!last.video_id){const k=owner.demo+':'+owner.group_id;if(!resolvers.has(k))resolvers.set(k,productDescriptionResolver(db,owner));product=resolvers.get(k)!(last.description);}
    const cur=rows.get(today),prev=rows.get(today-DAY);
    const flags=flagsForProvidedRows?flagsForProvidedRows.get(last.account_id,last.external_id,now) as string|undefined:last.work_flags;
    return {id:a.id+':'+last.external_id,accountId:a.id,externalId:last.external_id,videoId:last.video_id,ownerId:owner.id,person:owner.name,groupId:owner.group_id,groupName:owner.group_name,account:a.name,
      ...(details&&flags!=null?{commentSelectionOpen:(Number(extraFor(flags).flag)&4)!==0}:{}),
      title:details?((last.video_id?titles.get(last.video_id):null)||last.description.split(/[。！!?？\n]/)[0]||'未提供文案'):'',description:last.description,copy:last.video_id?last.copy:null,product,
      coverUrl:last.video_id&&last.cover_path?last.cover_path:covers.has(key(a.id,last.external_id))?'/api/stats-covers/'+a.id+'?externalId='+encodeURIComponent(last.external_id)+'&v='+encodeURIComponent(covers.get(key(a.id,last.external_id))!):null,
      publishedAt:last.published_at,capturedAt:last.captured_at,duration:last.duration,yesterdayPlays:yesterday,yesterdayPlaysEstimated:growths[dayCount-1]?.estimated??false,previousPlays:previous,delta:yesterday!==null&&previous!==null?yesterday-previous:null,
      plays:last.plays,shares:last.shares,likes:last.likes,comments:last.comments,extra,usual:baselines.get(a.id)??null,...videoLabel(yesterday,baselines.get(a.id)??null,last.published_at,last.captured_at,extra,last.duration,settings),
      sharesYesterday:cur&&prev&&readDays.get(a.id)?.has(today)?cur[2]-prev[2]:null,history,canRewrite:!!last.video_id&&!!last.copy,noCopyMessage:last.video_id?'':'这条不是从好麦发的，没有文案'};
  });
  const filmsByAccount=new Map<string,typeof films>();for(const f of films){if(!filmsByAccount.has(f.accountId))filmsByAccount.set(f.accountId,[]);filmsByAccount.get(f.accountId)!.push(f);}
  const completeDays=new Map<string,Set<number>>();
  const batchSize=readBatches.size?videoBatchSize(db):undefined;
  for(const [id,batches] of readBatches)for(const [day,read] of batches){
    const known=numericBatches.get(id)?.get(day)??0;
    if(!completeVideoBatch(read,known,()=>batchSize!(read),()=>!!filmsByAccount.get(id)?.length))continue;
    if(!completeDays.has(id))completeDays.set(id,new Set());completeDays.get(id)!.add(day);
  }
  const selections=new Map<string,{films:typeof films;daily:(number|null)[]}>();
  const choose=(selected:Account[])=>{
    const cacheKey=selected.map(a=>a.id).sort().join(',');let cached=selections.get(cacheKey);if(cached)return cached;
    const grouped=new Map<string,typeof films>();
    for(const a of selected)for(const f of filmsByAccount.get(a.id)||[]){
      const id=canonicalExternalWork(f.externalId)||f.id;
      const copies=grouped.get(id);
      if(copies)copies.push(f);else grouped.set(id,[f]);
    }
    const values:typeof films=[],daily:(number|null)[]=Array(dayCount).fill(null);
    for(const copies of grouped.values()){
      const [first,...others]=copies;
      let display=first,observations=filmGrowths.get(first.id)!;
      if(others.length){
        observations=[...observations];
        for(const f of others){
          if(Number(!!f.videoId)>Number(!!display.videoId)||!!f.videoId===!!display.videoId&&
              (f.capturedAt>display.capturedAt||f.capturedAt===display.capturedAt&&f.accountId<display.accountId))display=f;
          const other=filmGrowths.get(f.id)!;
          for(let i=0;i<dayCount;i++)observations[i]=preferVideoObservation(observations[i],other[i]);
        }
        const yesterday=observations[dayCount-1],previous=observations[dayCount-2];
        const y=yesterday?.value??null,p=previous?.value??null;
        display={...display,yesterdayPlays:y,yesterdayPlaysEstimated:yesterday?.estimated??false,previousPlays:p,delta:y!==null&&p!==null?y-p:null,
          history:display.history.map((entry,i)=>({...entry,plays:observations[(today-(6-i)*DAY-firstReadDay)/DAY]?.value??null})),
          ...videoLabel(y,display.usual,display.publishedAt,yesterday?.capturedAt??display.capturedAt,display.extra,display.duration,settings)};
      }
      values.push(display);
      for(let i=0;i<dayCount;i++)if(observations[i])daily[i]=(daily[i]??0)+observations[i]!.value;
    }
    for(let i=0;i<dayCount;i++)if(daily[i]===null&&selected.some(a=>{
      const day=firstReadDay+i*DAY;
      return accountOverlaps(a,day-DAY,day)&&completeDays.get(a.id)?.has(day)&&
        (readBatches.get(a.id)?.get(day)?.works===0||(filmsByAccount.get(a.id)||[]).every(f=>f.publishedAt>=day));
    }))daily[i]=0;
    cached={films:values,daily};selections.set(cacheKey,cached);return cached;
  };
  const dailyValue=(selected:Account[],day:number)=>choose(selected).daily[(day-firstReadDay)/DAY]??null;
  const calculateSummary=(selected:Account[])=>{
    const fs=choose(selected).films;
    const managed=selected.filter(isActiveAccount);
    const dayValue=(day:number)=>dailyValue(selected,day);
    const roster=(day:number)=>selected.filter(a=>accountOverlaps(a,day-DAY,day));
    const dayCoverage=(day:number,accounts=roster(day))=>({read:accounts.filter(a=>completeDays.get(a.id)?.has(day)).length,expected:accounts.length,hasValues:dayValue(day)!==null});
    const range=(first:number)=>{
      let plays=0,missingDays=0,missingAccountDays=0,read=0,expected=0,hasValues=false;
      for(let day=first;day<=today;day+=DAY){
        const coverage=dayCoverage(day);if(coverage.read<coverage.expected)missingDays++;
        missingAccountDays+=coverage.expected-coverage.read;read+=coverage.read;expected+=coverage.expected;
        hasValues||=coverage.hasValues;plays+=dayValue(day)??0;
      }
      return {plays,missingDays,missingAccountDays,coverage:{read,expected,hasValues}};
    };
    const yesterdayPlays=dayValue(today),previousPlays=dayValue(today-DAY),readCount=managed.filter(a=>readDays.get(a.id)?.has(today)).length,lastReadAt=Math.max(0,...managed.map(a=>lastOk.get(a.id)||0))||null;
    const current=roster(today),prior=roster(today-DAY),coverage=dayCoverage(today,current),previousCoverage=dayCoverage(today-DAY,prior);
    const comparable=coverage.read===coverage.expected&&previousCoverage.read===previousCoverage.expected&&current.length===prior.length&&current.every((a,i)=>a.id===prior[i].id);
    let total30=0,riseCount=0,sharesYesterday:number|null=null;
    for(const f of fs){
      if(f.publishedAt>=displaySince){
        if(f.publishedAt<=now)total30+=f.plays;
        if(f.label==='up')riseCount++;
      }
      if(f.sharesYesterday!==null)sharesYesterday=(sharesYesterday??0)+f.sharesYesterday;
    }
    return {yesterdayPlays,previousPlays,coverage,previousCoverage,comparable,delta:comparable&&yesterdayPlays!==null&&previousPlays!==null?yesterdayPlays-previousPlays:null,week:range(today-6*DAY),month:range(month+DAY),total30,riseCount,sharesYesterday,readCount,accountCount:managed.length,readAt:lastReadAt!==null&&lastReadAt>=today?lastReadAt:null,lastReadAt,missingAccountIds:managed.filter(a=>!readDays.get(a.id)?.has(today)).map(a=>a.id)};
  };
  const workCounts=(fs:typeof films)=>{
    let works=0,day=0,week=0,inMonth=0;
    for(const {publishedAt} of fs){
      if(publishedAt>=displaySince)works++;
      if(publishedAt>=today-7*DAY&&publishedAt<today){
        week++;
        if(publishedAt>=today-DAY)day++;
      }
      if(publishedAt>=month&&publishedAt<=now)inMonth++;
    }
    return {works,worksByPeriod:{day,week,month:inMonth}};
  };
  // A talent drill-down supplies the same roster to each person row. Reuse
  // its arithmetic within this call, while preserving independent DTO objects.
  const summaries=new Map<string,ReturnType<typeof calculateSummary>>();
  const summarize=(selected:Account[])=>{
    const key=JSON.stringify(selected.map(a=>a.id));let value=summaries.get(key);
    if(!value){value=calculateSummary(selected);summaries.set(key,value);}
    return {...value,week:{...value.week},month:{...value.month},missingAccountIds:[...value.missingAccountIds]};
  };
  const summaryFor=(selected:Account[])=>({...summarize(selected),dailyPlays:Array.from({length:7},(_,i)=>dailyValue(selected,today-(6-i)*DAY))});
  if(summaryOnly)return {now,settings,summary:summaryFor(accounts),films:[],accounts:[],people:[],groups:[],teams:[]};
  const accountData=accounts.map(a=>({...a,person:owners.get(a.user_id)!.name,...summarize([a]),usual:baselines.get(a.id)??null,latestRead:latestRead.get(a.id)??null,fans:lastFans.get(a.id)??null,upload:uploads.get(a.id)??null}));
  const people=rankingOnly?[]:users.filter(u=>u.role==='member'||accounts.some(a=>accountUsedBy(a,u.id))).map(u=>{const own=personalAccounts?accounts:accounts.filter(a=>accountUsedBy(a,u.id)),fs=choose(own).films;return {id:u.id,name:u.name,groupId:u.group_id,groupName:u.group_name,teamLead:!!u.team_lead,teamLeadId:u.team_lead_id,sharedAccounts:own.filter(a=>isActiveAccount(a)&&a.userIds.length>1).map(a=>a.name),...summarize(own),...workCounts(fs)};});
  const groups=rankingOnly?[]:[...new Set(users.map(u=>u.group_id).filter(Boolean))].map(id=>({id:id!,name:users.find(u=>u.group_id===id)!.group_name!,members:users.filter(u=>u.group_id===id&&u.role==='member').length,...summarize(accounts.filter(a=>a.group_id===id))}));
  const leads=people.filter(p=>p.teamLead),leadIds=new Set(leads.map(p=>p.id));
  const teamFor=(p:typeof people[number])=>p.teamLead?p.id:p.teamLeadId&&leadIds.has(p.teamLeadId)?p.teamLeadId:'unassigned';
  const teams=!leads.length?[]:[...leads.map(p=>p.id),'unassigned'].flatMap(id=>{
    const memberIds=new Set(people.filter(p=>teamFor(p)===id).map(p=>p.id));
    if(!memberIds.size)return [];
    const own=accounts.filter(a=>a.userIds.some(userId=>memberIds.has(userId)));
    return [{id,...summarize(own),worksByPeriod:workCounts(choose(own).films).worksByPeriod}];
  });
  // 11-10: a leader asked which 达人 runs volume. An account's 达人 never changes (the 角色库 binding), so the
  // accounts bound to one 达人 are summed like a person's; accounts with none come back under null.
  const rankingFilms:{film:typeof films[number];best:{film:string|null;coverUrl:string|null}}[]=[];
  const talents=byTalent?[...accounts.reduce((m,a)=>{const k=a.talent_id||null;if(!m.has(k))m.set(k,[]);m.get(k)!.push(a);return m;},new Map<string|null,Account[]>())].map(([talentId,own])=>{const fs=choose(own).films;
   // Select before company-wide external-id deduplication: these are exactly
   // the films returned by calculateVideoData with this talent's accounts.
   const ownIds=new Set(own.map(a=>a.id)),candidates=accountData.filter(a=>ownIds.has(a.id));
   const account=[...candidates].sort((a,b)=>compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays)||b.week.plays-a.week.plays||a.name.localeCompare(b.name,'zh-CN')||a.id.localeCompare(b.id))[0];
   const compareFilm=(a:typeof films[number],b:typeof films[number])=>compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays)||b.plays-a.plays||a.account.localeCompare(b.account,'zh-CN')||a.id.localeCompare(b.id);
   let film:typeof films[number]|undefined;
   for(const f of fs)if(f.publishedAt>=displaySince&&f.publishedAt<=now&&(f.yesterdayPlays??0)>0&&(!film||compareFilm(f,film)<0))film=f;
   const best=account?{account:film?.account??account.name,film:film?(film.product||film.title):null,filmPlays:film?.yesterdayPlays??null,filmId:film?.id??null,externalId:film?.externalId??null,accountId:film?.accountId??account.id,coverUrl:film?.coverUrl??null}:null;
   if(rankingOnly&&film&&best)rankingFilms.push({film,best});
   return {talentId,best,...summarize(own),...workCounts(fs)};}):undefined;
  if(rankingOnly&&rankingFilms.length){
    // The board consumes only the winning film's display metadata per talent.
    // Decide winners with the same numeric rows/deduplication, then hydrate them
    // in one batch instead of naming/parsing every film and building unused DTOs.
    const chosen=[...new Map(rankingFilms.map(({film})=>[key(film.accountId,film.externalId),film])).values()];
    const display=db.prepare(`WITH chosen(account_id,external_id,captured_at) AS (VALUES ${chosen.map(()=>'(?,?,?)').join(',')})
      SELECT s.account_id,s.external_id,s.video_id,s.description,v.copy,v.product video_product,v.cover_path,n.filename,n.source_json,n.product_confirmed,c.filename stats_cover
      FROM chosen c0 JOIN account_stats s USING(account_id,external_id,captured_at)
      LEFT JOIN videos v ON v.id=s.video_id LEFT JOIN source_files n ON n.video_id=s.video_id
      LEFT JOIN stats_covers c USING(account_id,external_id)`)
      .all(...chosen.flatMap(f=>[f.accountId,f.externalId,f.capturedAt])) as (Stat&{stats_cover:string|null})[];
    const metadata=new Map(display.map(row=>[key(row.account_id,row.external_id),row]));
    for(const {film,best}of rankingFilms){
      const row=metadata.get(key(film.accountId,film.externalId))!,owner=owners.get(accountMap.get(film.accountId)!.user_id)!;
      let product=row.video_product||'';
      if(!row.video_id){const k=owner.demo+':'+owner.group_id;if(!resolvers.has(k))resolvers.set(k,productDescriptionResolver(db,owner));product=resolvers.get(k)!(row.description);}
      const title=(row.video_id?(videoName(videoNamingInput({product:row.video_product,filename:row.filename,source_json:row.source_json,product_confirmed:row.product_confirmed,copy:row.copy}))||row.video_product||''):null)||row.description.split(/[。！!?？\n]/)[0]||'未提供文案';
      best.film=product||title;
      best.coverUrl=row.video_id&&row.cover_path?row.cover_path:row.stats_cover!==null?'/api/stats-covers/'+row.account_id+'?externalId='+encodeURIComponent(row.external_id)+'&v='+encodeURIComponent(row.stats_cover):null;
    }
  }
  const publicFilms=rankingOnly?[]:choose(accounts).films.filter(f=>(f.publishedAt>=now-30*DAY||extraWorks?.has(canonicalExternalWork(f.externalId)))&&f.publishedAt<=now).sort((a,b)=>compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays)||a.id.localeCompare(b.id));
  return {now,settings,summary:summaryFor(rankingOnly?[]:accounts),films:publicFilms,accounts:accountData,people,groups,teams,...(talents?{talents}:{})};
}
export type CalculatedVideoData=ReturnType<typeof calculateVideoData>;
export function videoMemberMetrics(data:CalculatedVideoData,id:string){const p=data.people.find(p=>p.id===id);return {yesterdayPlays:p?.yesterdayPlays??null,riseCount:p?.riseCount??0,dataReadAt:p?.readAt??null};}

const talentRow=(db:LedgerDatabase,id:string,demo:number)=>db.prepare('SELECT t.id,t.name,o.thumb_key,o.avatar_key FROM library_talents t LEFT JOIN library_outfits o ON o.id=t.default_outfit_id AND o.deleted_at IS NULL WHERE t.id=? AND t.demo=? AND t.deleted_at IS NULL').get(id,demo) as {id:string;name:string;thumb_key:string|null;avatar_key:string|null}|undefined;
type VideoDataQuery={scope?:VideoScope;groupId?:string;userId?:string;talentId?:string;period?:'day'|'week'|'month'};
function readVideoData(db:LedgerDatabase,actor:UserRow,now:number,input:VideoDataQuery,photo:(key:string|null)=>string|null){
  // 11-10 达人 drill-down: one 达人's accounts company-wide, open to every role like the 达人跑量 list.
  const talent=input.talentId?talentRow(db,input.talentId,actor.demo):undefined;
  if(input.talentId&&!talent)throw new ApiError(404,'NOT_FOUND','这个达人没找到');
  const selection=talent?{users:db.prepare('SELECT u.*,g.name group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id WHERE u.demo=? ORDER BY u.created_at,u.id').all(actor.demo) as UserRow[],scope:'all' as VideoScope,groupId:undefined as string|undefined}:videoDataUsers(db,actor,input),period=input.period||'day';
  const isMine=!talent&&selection.scope==='me'&&!input.userId,isCompany=!talent&&selection.scope==='all'&&!selection.groupId&&!input.userId;
  const personalAccounts=talent?talentAccounts(db,actor.demo,talent.id):actor.role==='member'&&isMine?personalStatsAccounts(db,actor,true):undefined;
  const calculate=()=>calculateVideoData(db,selection.users,now,true,undefined,personalAccounts);
  const cacheKey=JSON.stringify(['detail',selection.users.map(u=>u.id),personalAccounts?.map(a=>a.id)]);
  // Actor grants are fresh. Copy the arrays sorted below and the films whose
  // grants change; the HTTP transport only reads the remaining numeric input.
  const scopeIds=()=>{
    if(personalAccounts)return personalAccounts.map(a=>a.id);
    const ids=JSON.stringify(selection.users.map(u=>u.id));
    return db.prepare(`SELECT a.id FROM accounts a WHERE a.user_id IN (SELECT value FROM json_each(?))
      OR EXISTS(SELECT 1 FROM account_users au WHERE au.account_id=a.id AND au.user_id IN (SELECT value FROM json_each(?)))`).pluck().all(ids,ids) as string[];
  };
  const calculated=isMine?calculate():companyRead(db,cacheKey,now,calculate,scopeIds());
  // Account rows are the current roster. Films/aggregates above retain history,
  // including talent ranking's internal per-account comparison.
  const data={...calculated,now,accounts:calculated.accounts.filter(isActiveAccount),
    people:rankVideoRows(calculated.people,period),groups:rankVideoRows(calculated.groups,period),teams:rankVideoRows(calculated.teams,period)};
  const boardFilm=talent?talentBoardFilmLookup(db,actor,now,data.films):undefined;
  data.accounts.sort((a,b)=>compareVideoPlays(a.yesterdayPlays,b.yesterdayPlays)||a.id.localeCompare(b.id));
  const readOnly=!!input.userId||actor.role==='admin'&&!!selection.groupId;
  // A data view may include shared accounts or linked videos owned outside its
  // scope. Do not advertise a URL that the unchanged media guards will reject.
  const coverScope=new Map<string,boolean>();
  // All films in this synchronous calculation see the same account permissions.
  // A new request builds a new map, so roster/team changes take effect immediately.
  const coverAccountScope=new Map<string,boolean>();
  const coverOwners=new Map<string,UserRow|undefined>();
  let readVideoOwner:ReturnType<LedgerDatabase['prepare']>|undefined;
  const readableCoverAccount=(accountId:string)=>{
    if(!coverAccountScope.has(accountId)){
      let allowed=false;
      try{assertVideoAccountRead(db,actor,accountId);allowed=true;}catch(error){if(!(error instanceof ApiError)||error.status!==403)throw error;}
      coverAccountScope.set(accountId,allowed);
    }
    return coverAccountScope.get(accountId)!;
  };
  let visibleIds:Set<string>|undefined;
  const visibleHot=(videoId:string)=>{if(permissionFlags.isolateDemo&&actor.demo)return false;visibleIds??=new Set([...groupHotRanking(db,actor,now),...hotRanking(db,now)].map(v=>v.id));return visibleIds.has(videoId);};
  // The roster can change between requests. Within one response every cover
  // uses the same member roster and the same prepared link check.
  let personalCover:ReturnType<typeof personalVideoCoverLookup>|undefined;
  const readablePersonalCover=(videoId:string,path:string)=>
    (personalCover??=personalVideoCoverLookup(db,actor,now,isMine?personalAccounts:undefined))(videoId,path);
  const readableCover=(f:typeof data.films[number])=>{
    if(!f.coverUrl?.startsWith('/api/'))return f.coverUrl;
    if(!coverScope.has(f.coverUrl)){
      let allowed=false;
      if(f.coverUrl.startsWith('/api/stats-covers/')){
        allowed=!!boardFilm?.(f.accountId,f.externalId);
        // Already granted by the board: skip the account check, which rebuilds the actor's account list per film.
        if(!allowed)allowed=readableCoverAccount(f.accountId);
      }else if(f.coverUrl.startsWith('/api/media/')&&f.videoId){
        allowed=!!talent&&isTalentBoardVideo(db,actor,now,f.videoId,f.coverUrl);
        const ownerId=(readVideoOwner??=db.prepare('SELECT user_id FROM videos WHERE id=?').pluck()).get(f.videoId) as string|undefined;
        if(ownerId&&!coverOwners.has(ownerId))coverOwners.set(ownerId,getUser(db,ownerId));
        const owner=ownerId?coverOwners.get(ownerId):undefined;
        allowed=allowed||!!owner&&(actor.role==='admin'||actor.id===owner.id||actor.role==='leader'&&actor.group_id===owner.group_id||isTeamMember(actor,owner)||readablePersonalCover(f.videoId,f.coverUrl)||actor.role==='member'&&visibleHot(f.videoId));
      }
      coverScope.set(f.coverUrl,allowed);
    }
    return coverScope.get(f.coverUrl)?f.coverUrl:null;
  };
  // Board films have a database-derived source grant; other films keep the existing account rules.
  const ownAccounts=talent&&actor.role==='member'?new Set(personalStatsAccounts(db,actor,true).map(a=>a.id)):undefined;
  const rewritable=(f:typeof data.films[number])=>talent?boardFilm!(f.accountId,f.externalId)||actor.role==='leader'&&f.groupId===actor.group_id||!!ownAccounts?.has(f.accountId):actor.role==='leader'||actor.role==='member'&&isMine;
  data.films=data.films.map(f=>{
    const coverUrl=readableCover(f),canRewrite=f.canRewrite&&!readOnly&&rewritable(f);
    return coverUrl===f.coverUrl&&canRewrite===f.canRewrite?f:{...f,coverUrl,canRewrite};
  });
  const todos:{kind:string;title:string;sub:string;action:'rewrite'|'filter-low'|'copy'|'assign'|'group'|null;videoId?:string;filmId?:string;groupId?:string;text?:string}[]=[];
  if(isMine){
    const rise=data.films.find(f=>f.label==='up');if(rise)todos.push({kind:'rise',title:'“'+(rise.product||rise.title)+'”起量了',sub:rise.account+' · 昨天 +'+rise.yesterdayPlays?.toLocaleString('en-US')+' 播放，趁热再做一条',action:rise.canRewrite?'rewrite':null,videoId:rise.videoId??undefined,filmId:rise.id});
    const opening=data.films.filter(f=>f.reason==='opening'),dragging=data.films.filter(f=>f.reason==='dragging');if(opening.length||dragging.length)todos.push({kind:'low',title:opening.length?opening.length+' 条开头留不住人':dragging.length+' 条后面拖了',sub:opening.length?'一半以上的人不到 3 秒就划走，下次开头换个说法':'下次后面说快一点',action:'filter-low'});
    if(!todos.length)todos.push({kind:'normal',title:'昨天没有起量的片子，照常发就行',sub:'',action:null});
  }else if(talent){
    const hit=data.films.find(f=>f.label==='up');
    todos.push(hit?{kind:'rise',title:'“'+(hit.product||hit.title)+'”起量了',sub:hit.account+' · '+hit.person+' · 昨天 +'+hit.yesterdayPlays?.toLocaleString('en-US')+' 播放',action:hit.canRewrite?'rewrite':null,videoId:hit.videoId??undefined,filmId:hit.id}:{kind:'normal',title:'昨天这个达人没有起量的片子',sub:'',action:null});
  }else if(isCompany){
    for(const g of data.groups.filter(g=>g.accountCount&&g.readCount<g.accountCount/2))todos.push({kind:'missing',title:g.name+'今天拿到数据的号不到一半',sub:g.readCount+' / '+g.accountCount+' 个号 · '+g.name+'的人可能早上没开好麦',action:'group',groupId:g.id});
  }else{
    const missing=data.accounts.filter(a=>a.missingAccountIds.length);
    if(missing.length){const counts=new Map<string,number>();for(const a of missing)counts.set(a.person,(counts.get(a.person)||0)+1);todos.push({kind:'missing',title:missing.length+' 个号今天还没拿数据',sub:[...counts].map(([name,n])=>name+' 的 '+n+' 个号').join('、')+' · 这几个号的数还是昨天的',action:'copy',text:[...counts.keys()].join('、')+'，早上开一下好麦，拿一下昨晚的数据'});}
    const hit=data.films.find(f=>f.label==='up'||f.label==='mid');if(hit){const team=isTeamLead(actor);todos.push({kind:'rise',title:'“'+(hit.product||hit.title)+'”'+(hit.label==='up'?'起量了':'还在涨'),sub:hit.person+' · 昨天 +'+hit.yesterdayPlays?.toLocaleString('en-US')+' 播放',action:team?'copy':actor.role==='leader'&&hit.canRewrite?'assign':null,videoId:hit.videoId??undefined,filmId:hit.id,text:'你那条'+(hit.product||hit.title)+'起量了，趁热再做一条'});}
  }
  return {...data,scope:selection.scope,groupId:selection.groupId,userId:input.userId??null,period,isMine,isCompany,readOnly,todos:todos.slice(0,isMine||isTeamLead(actor)?2:3),canAssign:actor.role==='leader'&&!readOnly,
    ...(talent?{talent:{id:talent.id,name:talent.name,avatarUrl:photo(talent.avatar_key||talent.thumb_key),avatarCropped:!!talent.avatar_key}}:{})};
}
export function getVideoData(db:LedgerDatabase,actor:UserRow,now:number,input:VideoDataQuery,photo:(key:string|null)=>string|null=()=>null){
  return structuredClone(readVideoData(db,actor,now,input,photo));
}
type VideoDataResult=ReturnType<typeof readVideoData>;
export type FullVideoData=Omit<VideoDataResult,'films'>&{films:(VideoDataResult['films'][number]&{previewAvailable?:boolean;shareUrl?:string|null;ad?:AdMetrics;adToday?:AdToday})[]};
export type VideoData=ReturnType<typeof videoDataTransport>;
function workbenchReadSummary(db:LedgerDatabase,actor:UserRow,now:number) {
  const {users}=videoDataUsers(db,actor,{scope:'me'});
  const personal=actor.role==='member'?personalStatsAccounts(db,actor,true):undefined;
  const {summary:{yesterdayPlays,riseCount,readAt,readCount}}=calculateVideoData(db,users,now,true,undefined,personal,false,false,undefined,true);
  return {yesterdayPlays,riseCount,readAt,readCount};
}
export type WorkbenchReadSummary=ReturnType<typeof workbenchReadSummary>;
// Concrete source grants: a work on an account in my data view, or an explicit assignment.
export function videoDataRewriteSource(db:LedgerDatabase,actor:UserRow,now:number,videoId:string){
  const assigned=!!db.prepare('SELECT 1 FROM assignments WHERE video_id=? AND assignee_id=? LIMIT 1').get(videoId,actor.id);
  const board=isTalentBoardVideo(db,actor,now,videoId);
  const accountIds=!assigned&&!board&&actor.role==='member'?personalStatsAccounts(db,actor,true).map(a=>a.id):undefined;
  if(accountIds&&!accountIds.length)return undefined;
  const accountFilter=board?'1=1':accountIds?'a.id IN ('+accountIds.map(()=>'?').join(',')+')':accountMembershipSql();
  const row=db.prepare(`SELECT v.id,v.user_id,v.copy,v.product,v.cover_path,v.duration,s.shares,a.name account,u.name person,u.group_id,g.name group_name
    FROM videos v JOIN users u ON u.id=v.user_id JOIN account_stats s ON s.video_id=v.id JOIN accounts a ON a.id=s.account_id JOIN groups g ON g.id=u.group_id
    WHERE v.id=? AND v.demo=? AND v.copy<>'' ${assigned?'':'AND '+accountFilter+' AND s.published_at>=? AND s.published_at<=?'} ORDER BY s.captured_at DESC,s.id DESC LIMIT 1`).get(videoId,actor.demo,...(assigned?[]:[...(board?[]:accountIds??[actor.id,actor.id]),now-30*DAY,now])) as any;
  if(!row)return undefined;
  const name=namedVideos(db,[row])[0].title;
  return {title:name,displayName:name,dur:row.duration,shares:row.shares,id:row.id,ownerId:row.user_id,product:row.product,text:row.copy,img:row.cover_path||'',account:row.account,person:row.person,groupId:row.group_id,group:row.group_name,videoData:true};
}
/** 达人跑量, company-wide and the same for every role (11-10: members want to see which 达人 runs too). */
export function talentRanking(db:LedgerDatabase,demo:number,now:number,photo:(key:string|null)=>string|null=()=>null){
  const result=companyRead(db,'talents:'+demo,now,()=>{
  const users=db.prepare('SELECT u.*,g.name group_name FROM users u LEFT JOIN groups g ON g.id=u.group_id WHERE u.demo=? ORDER BY u.created_at,u.id').all(demo) as UserRow[];
  const byTalent=new Map<string|null,Account[]>();
  for(const a of talentAccounts(db,demo)){const key=a.talent_id||null;if(!byTalent.has(key))byTalent.set(key,[]);byTalent.get(key)!.push(a);}
  const rows=[...byTalent].flatMap(([talentId,accounts])=>companyTalentPartition(db,JSON.stringify([demo,talentId]),now,
    ()=>calculateVideoData(db,users,now,true,undefined,accounts,true,true).talents||[],accounts.map(a=>a.id)));
  const known=new Map((db.prepare('SELECT t.id,t.name,o.thumb_key,o.avatar_key FROM library_talents t LEFT JOIN library_outfits o ON o.id=t.default_outfit_id AND o.deleted_at IS NULL WHERE t.demo=? AND t.deleted_at IS NULL').all(demo) as {id:string;name:string;thumb_key:string|null;avatar_key:string|null}[]).map(t=>[t.id,t]));
  // An account bound to a 达人 since deleted counts as having none.
  const stats=({talentId:_,...r}:typeof rows[number])=>r;
  const named=rows.filter(r=>r.talentId&&known.has(r.talentId)),loose=rows.filter(r=>!r.talentId||!known.has(r.talentId));
  const looseAccounts=loose.reduce((n,r)=>n+r.accountCount,0);
  return {talents:named.map(r=>({row:r,talent:known.get(r.talentId!)!,stats:stats(r)})),unassignedAccounts:looseAccounts};
  });
  return {now,talents:result.talents.map(({talent:t,stats})=>({id:t.id,name:t.name,avatarUrl:photo(t.avatar_key||t.thumb_key),avatarCropped:!!t.avatar_key,...structuredClone(stats)})),unassignedAccounts:result.unassignedAccounts};
}
export function registerVideoData(app:FastifyInstance,db:LedgerDatabase,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>,previews:(actor:UserRow)=>boolean=()=>false,talentPhoto:(key:string|null)=>string|null=()=>null){
  app.get('/api/video-data/read-summary',{preHandler:auth},async req=>workbenchReadSummary(db,req.auth!.user,now()));
  app.get('/api/video-data/talents',{preHandler:auth},async req=>{
    // Revision triggers and exact source/window boundaries govern shared results.
    return talentRanking(db,req.auth!.user.demo,now(),talentPhoto);
  });
  app.get('/api/video-data',{preHandler:auth},async req=>{
    const {talent,...input}=z.object({scope:z.enum(['me','team','group','all']).optional(),groupId:z.string().min(1).max(100).optional(),userId:z.string().uuid().optional(),talent:z.string().uuid().optional(),period:z.enum(['day','week','month']).default('day')}).strict().parse(req.query);
    const at=now(),data=readVideoData(db,req.auth!.user,at,{...input,talentId:talent},talentPhoto);
    const actor=req.auth!.user,ads=adFilmLookup(db,actor,at,input.period),preview=previews(actor)?videoPreviewLookup(db):undefined;
    const boardFilm=talent?talentBoardFilmLookup(db,actor,at,data.films):undefined;
    if(!ads&&!preview&&!talent)return videoDataTransport(data);
    const shareLink=preview||talent?db.prepare('SELECT share_url FROM video_share_links WHERE account_id=? AND external_id=?').pluck():undefined;
    return videoDataTransport({...data,films:data.films.map(film=>{
      if(!talent){const share=shareLink?.get(film.accountId,film.externalId) as string|undefined;
        return {...film,...filmAd(ads,film,actor),...(preview?{previewAvailable:!!preview(film.videoId,film.accountId,film.externalId),shareUrl:share??null}:{})};}
      let readable=boardFilm!(film.accountId,film.externalId);
      if(!readable)try{assertVideoAccountRead(db,actor,film.accountId);readable=true;}catch(error){if(!(error instanceof ApiError)||error.status!==403)throw error;}
      const share=readable?shareLink?.get(film.accountId,film.externalId) as string|undefined:undefined;
      return {...film,...filmAd(ads,film,actor),...(talent?{shareUrl:share??null}:{}),...(preview?{previewAvailable:readable&&!!preview(film.videoId,film.accountId,film.externalId)}:{})};
    })});
  });
}
