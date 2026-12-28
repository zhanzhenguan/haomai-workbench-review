import {createHash,randomUUID} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import sharp from 'sharp';
import {accountOverlaps,accountUsedBy,isAccountUser,isActiveAccount,resolveAccountId,withAccountUsers} from '../../auth/account-identity.js';
import {ApiError,audit,DAY,getUser,type UserRow} from '../../auth/auth.js';
import {permissionFlags} from '../../auth/permission-flags.js';
import {isTalentBoardFilm,isTalentBoardVideo,talentBoardFilmLookup} from '../../auth/talent-board-access.js';
import {isTeamLead,isTeamMember} from '../../auth/team-access.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config,VideoStorage} from '../../infra/config.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {canonicalExternalWork,exportKey,type AdMetrics,type AdToday} from '../../../shared/ad.js';
import type {AccountReading,AccountStats} from '../../../shared/workspace/ingest.js';
import {compareVideoPlays,rankVideoRows} from '../../../shared/video-data-ranking.js';
import {videoName} from '../../../shared/video-name.js';
import {latestAccountStats} from '../account/account-stats-cache.js';
import {adFilmLookup,filmAd} from '../ads/ads-ad-data.js';
import {companyAccountDetails,companyRead,companyTalentPartition} from '../hot/hot-company-read-cache.js';
import {groupHotRanking,hotRanking} from '../hot/hot-ranking.js';
import {assertManageAccount,assertManageViewer,managePeriod} from '../library/library-manage.js';
import {putVerified,stagingKey,uploadedBytes,validMp4} from '../media/media-verified-upload.js';
import {productDescriptionResolver} from '../product/product-names.js';
import {personalStatsAccounts,requireStatsAccount} from '../publish/publish-service.js';
import {videoRepository} from './video-repository.js';
import type {AccountRow,StatRow} from './video-repository.js';
import {
  previewTicket,
  riseSettingsBody,
  type PreviewSubject,
  type PreviewWork,
  type RiseSettings,
} from './video-schema.js';
import {completeVideoBatch,preferVideoObservation,primeVideoHistory,videoBatchSize,videoDayObservation,videoReads,videoWorkKey,type VideoDaily,type VideoObservation,type VideoRead} from './video-data-history.js';
import {videoDataTransport} from './video-data-transport.js';
import {namedVideos,videoNamingInput} from './video-names.js';
import {newVideoPreviewKey,signCos,signPreviewTicket,signVideoPlay,validPreviewTicket,videoPreviewLookup} from './video-preview-storage.js';

export type {PreviewSubject,PreviewWork,RiseSettings} from './video-schema.js';
export {beijingDay} from '../../utils/video-data-time.js';

const monthStart=(t:number)=>{const d=new Date(t+8*3600000);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)-8*3600000;};
const RISE_KEY='video-rise-v1';

/* ---------- 起量标准 ---------- */
export function riseSettings(db:LedgerDatabase):RiseSettings {
  const row=videoRepository(db).settings.value(RISE_KEY);
  try{if(row){const parsed=riseSettingsBody.safeParse(JSON.parse(row.value_json));if(parsed.success)return parsed.data;}}catch{}
  return {plays:500,times:3};
}
/** 起量标准的写入：解析、落库与审计都由领域层承担。 */
export function saveRiseSettings(db:LedgerDatabase,now:()=>number,actor:UserRow,body:unknown):RiseSettings {
  const value=riseSettingsBody.parse(body);
  db.transaction(()=>{videoRepository(db).settings.save(RISE_KEY,JSON.stringify(value),now());audit(db,actor,'rise_settings',RISE_KEY,value,now());})();
  return value;
}

/* ---------- 可见性 ---------- */
// Read visibility is deliberately separate from publication / mutation scope.
export function canReadVideoAccount(actor:UserRow,owner:UserRow|undefined,shared=false){
  return !!owner&&owner.demo===actor.demo&&(shared||actor.id===owner.id||actor.role==='admin'||actor.role==='leader'&&actor.group_id===owner.group_id||isTeamMember(actor,owner));
}
export function assertVideoAccountRead(db:LedgerDatabase,actor:UserRow,accountId:string){
  accountId=resolveAccountId(db,accountId);
  const row=videoRepository(db).data.accountOwner(accountId);
  if(!canReadVideoAccount(actor,row,isAccountUser(db,accountId,actor.id))&&!teamUsesAccount(db,actor,accountId))throw new ApiError(403,'FORBIDDEN','不能看这个视频号的数据');
}
// 小组长的“我带的组”按号的当前使用人（负责人或共用人）算片子；封面和看片用同一口径，只读。
function teamUsesAccount(db:LedgerDatabase,actor:UserRow,accountId:string){
  if(!isTeamLead(actor))return false;
  const users=videoRepository(db).data.accountReaders(accountId);
  return users.some(u=>isTeamMember(actor,u));
}
function personalVideoCoverLookup(db:LedgerDatabase,actor:UserRow,now:number,personalAccounts?:readonly {id:string}[]){
  if(actor.role!=='member')return () => false;
  const accounts=new Set((personalAccounts??personalStatsAccounts(db,actor,true)).map(a=>a.id));
  if(!accounts.size)return () => false;
  return (videoId:string,coverPath:string)=>{
    const linked=videoRepository(db).data.linkedCoverReads(videoId,actor.demo,coverPath,now,now-30*DAY,now);
    return linked.some(s=>accounts.has(s.account_id));
  };
}
export function canReadPersonalVideoCover(db:LedgerDatabase,actor:UserRow,videoId:string,coverPath:string,now:number){
  return personalVideoCoverLookup(db,actor,now)(videoId,coverPath);
}

/* ---------- 数据页读模型 ---------- */
export type VideoScope='me'|'team'|'group'|'all';
export function videoDataUsers(db:LedgerDatabase,actor:UserRow,input:{scope?:VideoScope;groupId?:string;userId?:string}){
  const scope=input.scope||(actor.role==='admin'?'all':actor.role==='leader'?'group':'me');
  const users=videoRepository(db).data.demoUsers(actor.demo);
  if(input.groupId&&actor.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员可以指定组');
  if(scope==='all'&&actor.role!=='admin'||scope==='group'&&actor.role==='member'||scope==='team'&&!isTeamLead(actor))throw new ApiError(403,'FORBIDDEN','不能看这个范围的数据');
  const groupId=input.groupId||(actor.role==='leader'?actor.group_id:undefined);
  if(input.groupId&&!videoRepository(db).data.groupExists(input.groupId,actor.demo))throw new ApiError(404,'NOT_FOUND','组没找到');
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
type Stat=StatRow;
type Account=AccountRow;
type Read=VideoRead;
const parseExtra=(s:string)=>{try{return JSON.parse(s) as Record<string,any>;}catch{return {};}};
const median=(v:number[])=>{v.sort((a,b)=>a-b);return v.length<3?null:v.length%2?v[v.length>>1]:(v[v.length/2-1]+v[v.length/2])/2;};
const talentAccounts=(db:LedgerDatabase,demo:number,talentId?:string)=>talentId?videoRepository(db).data.talentAccounts(demo,talentId):videoRepository(db).data.demoAccounts(demo);

/** One calculation for the data page, dashboard rows, and team rows. */
export function calculateVideoData(db:LedgerDatabase,users:UserRow[],now:number,includeDetails=true,latestRows?:Stat[],personalAccounts?:Account[],byTalent=false,rankingOnly=false,extraWorks?:ReadonlySet<string>,summaryOnly=false){
  const repository=videoRepository(db);
  const today=beijingDay(now),month=monthStart(now),displaySince=now-30*DAY;
  const firstReadDay=includeDetails?Math.min(today-6*DAY,month+DAY):today-DAY,settings=riseSettings(db);
  const details=includeDetails&&!rankingOnly&&!summaryOnly;
  const preserveOldDetails=!!extraWorks?.size;
  const hasDisplayDetails=(s:Stat)=>s.published_at>=displaySince||preserveOldDetails;
  const ids=users.map(u=>u.id);
  const selectedUsers=new Set(ids);
  const accounts=withAccountUsers(db,personalAccounts??(ids.length?repository.data.allAccounts():[])).filter(a=>personalAccounts||a.userIds.some(id=>selectedUsers.has(id)));
  const accountIds=accounts.map(a=>a.id);
  // Only the latest row carries copy/extra/cover metadata. History transfers
  // compact numeric rows, one per work/day, instead of repeating long text.
  let latest=latestRows??[];
  if(!latestRows&&accountIds.length){
    if(rankingOnly||summaryOnly){
      latest=latestAccountStats(db,now,accountIds).map(s=>({...s,id:'',description:'',duration:0,likes:0,comments:0,extra_json:'{}',copy:null,video_product:null,cover_path:null,video_owner:null}));
    }else if(details){
      const readDetails=repository.data.statRowReader({details,displaySince,preserveOldDetails,now});
      latest=preserveOldDetails?accountIds.flatMap(readDetails):companyAccountDetails(db,now,accountIds,readDetails);
    }else latest=repository.data.latestRows(accountIds,now);
  }
  const flagsForProvidedRows=details&&latestRows?(accountId:string,externalId:string)=>repository.data.workFlag(accountId,externalId,now):undefined;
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
    const rows=repository.data.readUploads(accountIds,now);
    for(const {account_id,capturedAt,state} of rows)
      if(capturedAt>(lastOk.get(account_id)??-Infinity))uploads.set(account_id,{capturedAt,state});
  }
  const key=videoWorkKey,byAccount=new Map<string,Stat[]>();
  for(const s of latest){if(!byAccount.has(s.account_id))byAccount.set(s.account_id,[]);byAccount.get(s.account_id)!.push(s);}
  const baselines=new Map<string,number|null>(),baselineCandidates=accounts.flatMap(a=>(byAccount.get(a.id)||[]).filter(w=>w.published_at<today-DAY).sort((a,b)=>b.published_at-a.published_at||a.external_id.localeCompare(b.external_id)).slice(0,10)),baselineValues=new Map<string,number[]>();
  // The baseline uses the final first-day capture, even if it is after now.
  for(let offset=0;offset<baselineCandidates.length;offset+=300){
    const batch=baselineCandidates.slice(offset,offset+300);
    const rows=repository.data.baselineRows(batch.map(w=>({account:w.account_id,external:w.external_id,day:beijingDay(w.published_at)+DAY})));
    for(const row of rows)if(row.yesterday_plays!==null){let values=baselineValues.get(row.account_id);if(!values){values=[];baselineValues.set(row.account_id,values);}values.push(row.yesterday_plays);}
  }
  for(const a of accounts)baselines.set(a.id,median(baselineValues.get(a.id)||[]));
  const covers=new Map(details&&accountIds.length?repository.data.statCovers(accountIds).map(c=>[key(c.account_id,c.external_id),c.filename]):[]);
  const owners=new Map(users.map(u=>[u.id,u])),accountMap=new Map(accounts.map(a=>[a.id,a])),resolvers=new Map<string,(description:string)=>string>();
  const colleagueIds=[...new Set(accounts.map(a=>a.user_id).filter(id=>!owners.has(id)))];
  if(colleagueIds.length){
    const colleagues=repository.data.usersByIds(colleagueIds);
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
    const flags=flagsForProvidedRows?flagsForProvidedRows(last.account_id,last.external_id) as string|undefined:last.work_flags;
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
    const display=repository.data.rankingDisplay(chosen);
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

type VideoDataQuery={scope?:VideoScope;groupId?:string;userId?:string;talentId?:string;period?:'day'|'week'|'month'};
export function readVideoData(db:LedgerDatabase,actor:UserRow,now:number,input:VideoDataQuery,photo:(key:string|null)=>string|null){
  const repository=videoRepository(db);
  // 11-10 达人 drill-down: one 达人's accounts company-wide, open to every role like the 达人跑量 list.
  const talent=input.talentId?repository.data.talentRow(input.talentId,actor.demo):undefined;
  if(input.talentId&&!talent)throw new ApiError(404,'NOT_FOUND','这个达人没找到');
  const selection=talent?{users:repository.data.demoUsers(actor.demo),scope:'all' as VideoScope,groupId:undefined as string|undefined}:videoDataUsers(db,actor,input),period=input.period||'day';
  const isMine=!talent&&selection.scope==='me'&&!input.userId,isCompany=!talent&&selection.scope==='all'&&!selection.groupId&&!input.userId;
  const personalAccounts=talent?talentAccounts(db,actor.demo,talent.id):actor.role==='member'&&isMine?personalStatsAccounts(db,actor,true):undefined;
  const calculate=()=>calculateVideoData(db,selection.users,now,true,undefined,personalAccounts);
  const cacheKey=JSON.stringify(['detail',selection.users.map(u=>u.id),personalAccounts?.map(a=>a.id)]);
  // Actor grants are fresh. Copy the arrays sorted below and the films whose
  // grants change; the HTTP transport only reads the remaining numeric input.
  const scopeIds=()=>{
    if(personalAccounts)return personalAccounts.map(a=>a.id);
    const ids=JSON.stringify(selection.users.map(u=>u.id));
    return repository.data.scopeAccountIds(ids);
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
        const ownerId=repository.data.videoOwner(f.videoId);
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
export function workbenchReadSummary(db:LedgerDatabase,actor:UserRow,now:number) {
  const {users}=videoDataUsers(db,actor,{scope:'me'});
  const personal=actor.role==='member'?personalStatsAccounts(db,actor,true):undefined;
  const {summary:{yesterdayPlays,riseCount,readAt,readCount}}=calculateVideoData(db,users,now,true,undefined,personal,false,false,undefined,true);
  return {yesterdayPlays,riseCount,readAt,readCount};
}
export type WorkbenchReadSummary=ReturnType<typeof workbenchReadSummary>;
// Concrete source grants: a work on an account in my data view, or an explicit assignment.
export function videoDataRewriteSource(db:LedgerDatabase,actor:UserRow,now:number,videoId:string){
  const repository=videoRepository(db);
  const assigned=repository.data.assignmentExists(videoId,actor.id);
  const board=isTalentBoardVideo(db,actor,now,videoId);
  const accountIds=!assigned&&!board&&actor.role==='member'?personalStatsAccounts(db,actor,true).map(a=>a.id):undefined;
  if(accountIds&&!accountIds.length)return undefined;
  const row=repository.data.rewriteSource({videoId,demo:actor.demo,assigned,board,accountIds,memberUserId:actor.id,now});
  if(!row)return undefined;
  const name=namedVideos(db,[row])[0].title;
  return {title:name,displayName:name,dur:row.duration,shares:row.shares,id:row.id,ownerId:row.user_id,product:row.product,text:row.copy,img:row.cover_path||'',account:row.account,person:row.person,groupId:row.group_id,group:row.group_name,videoData:true};
}
/** 达人跑量, company-wide and the same for every role (11-10: members want to see which 达人 runs too). */
export function talentRanking(db:LedgerDatabase,demo:number,now:number,photo:(key:string|null)=>string|null=()=>null){
  const repository=videoRepository(db);
  const result=companyRead(db,'talents:'+demo,now,()=>{
  const users=repository.data.demoUsers(demo);
  const byTalent=new Map<string|null,Account[]>();
  for(const a of talentAccounts(db,demo)){const key=a.talent_id||null;if(!byTalent.has(key))byTalent.set(key,[]);byTalent.get(key)!.push(a);}
  const rows=[...byTalent].flatMap(([talentId,accounts])=>companyTalentPartition(db,JSON.stringify([demo,talentId]),now,
    ()=>calculateVideoData(db,users,now,true,undefined,accounts,true,true).talents||[],accounts.map(a=>a.id)));
  const known=new Map(repository.data.talentsOfDemo(demo).map(t=>[t.id,t]));
  // An account bound to a 达人 since deleted counts as having none.
  const stats=({talentId:_,...r}:typeof rows[number])=>r;
  const named=rows.filter(r=>r.talentId&&known.has(r.talentId)),loose=rows.filter(r=>!r.talentId||!known.has(r.talentId));
  const looseAccounts=loose.reduce((n,r)=>n+r.accountCount,0);
  return {talents:named.map(r=>({row:r,talent:known.get(r.talentId!)!,stats:stats(r)})),unassignedAccounts:looseAccounts};
  });
  return {now,talents:result.talents.map(({talent:t,stats})=>({id:t.id,name:t.name,avatarUrl:photo(t.avatar_key||t.thumb_key),avatarCropped:!!t.avatar_key,...structuredClone(stats)})),unassignedAccounts:result.unassignedAccounts};
}

/* ---------- 补传候选 ---------- */
/** Use the same yesterday value and tie-break as the talent board. Selecting
 * each account's top three also includes every talent's company-wide best. */
export function mediaBackfillCandidates(db:LedgerDatabase,actor:UserRow,accountId:string,now:number){
  const repository=videoRepository(db);
  const account=repository.backfill.account(accountId);
  const owner=account&&getUser(db,account.user_id);
  if(!account||!owner||owner.demo!==actor.demo)return [];
  const data=calculateVideoData(db,[owner],now,true,undefined,[account]),films=data.films;
  // Before today's first read (or for an old film beyond its first 100), today's
  // yesterday metric is unknown. Use the last known day to find it, rather than
  // silently dropping the very old best film we need to page back to collect.
  // Indexed lookups avoid rewinding the shared day-history cache for each
  // account (which would reload the entire company's snapshots twice).
  const scores=new Map(films.map(f=>[f.externalId,f.yesterdayPlays??repository.backfill.previousPlays(accountId,f.externalId,beijingDay(now))?.yesterday_plays??0]));
  const score=(f:typeof films[number])=>scores.get(f.externalId)??0;
  const usual=data.accounts[0]?.usual??null;
  const rising=(f:typeof films[number])=>f.label==='up'||f.yesterdayPlays===null&&
    (score(f)>=data.settings.plays||usual!==null&&score(f)>=100&&score(f)>=usual*data.settings.times);
  const top=new Set([...films].filter(f=>score(f)>0)
    .sort((a,b)=>score(b)-score(a)||b.plays-a.plays||a.id.localeCompare(b.id))
    .slice(0,3).map(f=>f.externalId));
  // Collect evidence once per account. The old OR lookup scanned publish_items
  // for every film, blocking all groups while a large account was reconciled.
  const demand=new Map(repository.backfill.previewDemand(accountId).map(r=>[r.external_id,r.at]));
  const published=repository.backfill.publishedItems(accountId);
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
  const repository=videoRepository(db);
  const attempt=repository.backfill.attemptState(accountId,externalId,kind);
  if(attempt?.state==='source_missing')return '这次作品列表没有提供可下载的片子，等这个号下次拿数据再试';
  if(attempt?.state==='failed')return kind==='preview'?'这次预览上传没成功，请号主在好麦上再拿一次数据补传':'这次分享链接没取成功，等这个号下次拿数据再试';
  if(attempt?.state==='queued')return kind==='preview'?'预览正在好麦上压缩上传，完成后重新点开即可':'分享链接正在好麦上取，完成后重新点开即可';
  const read=repository.backfill.lastReadResult(accountId);
  if(!read)return '这个号还没在任何好麦上拿过数据，请号主拿一次数据来补齐预览和链接';
  if(read.result==='scan_required')return '这个号最近拿数据需要扫码，请号主在好麦完成后再拿一次数据';
  if(read.result==='not_logged_here')return '这个号还没在拿数据的那台好麦上登录，请用已登录的好麦拿数据';
  if(read.result==='failed')return '这个号最近一次拿数据失败，请号主在好麦上再拿一次';
  return kind==='preview'?'预览已排队补齐，等这个号在支持补齐的好麦上再拿一次数据':'分享链接下次拿数据时带回来';
}

/* ---------- 预览 ---------- */
export {videoPreviewLookup} from './video-preview-storage.js';
export type VideoPreviews=ReturnType<typeof createVideoPreviews>;
// 预览的读写能力：读数定位、上传授权、以及数据页/管理页共用的读取结果，路由只做 HTTP 边界。
export function createVideoPreviews(db:LedgerDatabase,storage:VideoStorage|undefined,ownedVideo:(actor:UserRow,id:string)=>{user_id:string;demo:number}){
  const repository=videoRepository(db);
  const lookup=videoPreviewLookup(db);
  const share={get:(accountId:string,externalId:string)=>repository.preview.shareLink(accountId,externalId)};
  const stats=(actor:UserRow,input:PreviewWork,at:number)=>{
    input={...input,accountId:resolveAccountId(db,input.accountId)};
    const row=repository.preview.lastStat(input.accountId,input.externalId,actor.demo,at);
    return row&&row.published_at>=at-30*DAY&&row.published_at<=at?row:undefined;
  };
  const authorize=(actor:UserRow,input:PreviewSubject,at:number)=>{
    if('videoId' in input){
      const video=ownedVideo(actor,input.videoId);
      if(video.demo!==actor.demo)throw new ApiError(403,'FORBIDDEN','不能上传这条片子的预览');
      if(!repository.preview.publication(input.videoId))return {state:'pending'} as const;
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
      const key=exportKey(input.externalId),account=repository.preview.adAccountGroup(input.accountId,actor.demo);
      if(key&&account&&(actor.role==='admin'||account.group_id===actor.group_id)&&repository.preview.adDayExists(key,actor.demo)){
        const old=repository.preview.lastStat(input.accountId,input.externalId,actor.demo,at);
        if(old&&old.published_at<=at)row=old;
      }
    }
    if(!row)throw new ApiError(404,'NOT_FOUND','数据页没有这条片子');
    const key=lookup(row.video_id,input.accountId,input.externalId);
    const link=share.get(input.accountId,input.externalId);
    if(!key||!link)repository.preview.requestPreview(input.accountId,input.externalId,beijingDay(at),actor.id,at);
    const shared=link?{shareUrl:link.share_url}:{};
    return {...(key?{state:'ready',url:signVideoPlay(storage!,key,at)}:{state:'missing',message:missingMediaMessage(db,input.accountId,input.externalId,'preview')}),...shared,
      ...(!link?{shareMessage:missingMediaMessage(db,input.accountId,input.externalId,'share')}:{})};
  };

  return {lookup,share,stats,authorize,read};
}

/** 补传清单：顺序与前端的 rank 语义一致，最多 10 条。 */
export function previewTargetsView(db:LedgerDatabase,actor:UserRow,at:number,input:{accountId:string},previews:VideoPreviews){
  input={...input,accountId:resolveAccountId(db,input.accountId)};
  requireStatsAccount(db,actor,input.accountId);
  return {externalIds:mediaBackfillCandidates(db,actor,input.accountId,at).filter(f=>f.rank<4&&
    (!previews.lookup(f.videoId,f.accountId,f.externalId)||!previews.share.get(f.accountId,f.externalId))).slice(0,10).map(f=>f.externalId)};
}

/** 读回任务要补的预览：只挑这次读数里被接受的片子，按 rank 与请求时间排队。 */
export function previewWantedView(db:LedgerDatabase,actor:UserRow,at:number,
  input:{capabilities?:{mediaBackfill:1};reads:{accountId:string;capturedAt:number;externalIds:string[]}[]},previews:VideoPreviews){
  const candidates:{accountId:string;externalId:string;rank:number;requestAt:number|null}[]=[],aliases=new Map<string,string>();
  for(const read of input.reads){
    const requestedId=read.accountId;read.accountId=resolveAccountId(db,read.accountId);aliases.set(read.accountId,requestedId);
    const account=requireStatsAccount(db,actor,read.accountId);
    if(account.demo!==actor.demo||!videoRepository(db).preview.receipt(read.accountId,read.capturedAt,actor.id,actor.demo))continue;
    const accepted=new Set(read.externalIds);
    for(const film of mediaBackfillCandidates(db,actor,read.accountId,at)){
      if(!accepted.has(film.externalId)||previews.lookup(film.videoId,film.accountId,film.externalId))continue;
      if(film.rank<4)candidates.push({accountId:film.accountId,externalId:film.externalId,rank:film.rank,requestAt:film.requested});
    }
  }
  candidates.sort((a,b)=>a.rank-b.rank||(a.requestAt??Infinity)-(b.requestAt??Infinity));
  const counts=new Map<string,number>();
  const selected=new Set<string>();
  const wanted=candidates.flatMap(({accountId,externalId})=>{
    const count=counts.get(accountId)??0,key=accountId+':'+externalId;
    if(count>=(input.capabilities?10:3)||selected.size>=(input.capabilities?40:10)||selected.has(key))return [];
    selected.add(key);counts.set(accountId,count+1);
    return [{accountId,externalId}];
  });
  return {state:'enabled',wanted:wanted.map(w=>({...w,accountId:aliases.get(w.accountId)||w.accountId}))};
}

/** 设备回报的预览/分享状态：只接受固定词表，绝不上传厂商地址或异常文本。 */
export function previewStatusView(db:LedgerDatabase,actor:UserRow,at:number,
  input:{subject:PreviewSubject;kind:'preview'|'share';state:'queued'|'source_missing'|'failed';capturedAt?:number},previews:VideoPreviews){
  const grant=previews.authorize(actor,input.subject,at);
  if('state' in grant)return grant;
  const repository=videoRepository(db);
  const targets=('accountId' in input.subject)?[input.subject as PreviewWork]:repository.preview.targetsOfVideo(input.subject.videoId);
  for(const target of targets){
    const row=previews.stats(actor,target,at);
    if(input.kind==='preview'&&previews.lookup(row?.video_id??null,target.accountId,target.externalId)||input.kind==='share'&&previews.share.get(target.accountId,target.externalId))continue;
    // A delayed report must not overwrite a newer attempt.
    repository.preview.attempt(target.accountId,target.externalId,input.kind,input.state,Math.min(at,input.capturedAt??at));
  }
  return {accepted:true};
}

export function preparePreviewUpload(config:Config,storage:VideoStorage,actor:UserRow,at:number,
  input:{subject:PreviewSubject;bytes:number},previews:VideoPreviews){
  const grant=previews.authorize(actor,input.subject,at);
  if('state' in grant)return grant;
  if(grant.existing)return {state:'complete'};
  const key=newVideoPreviewKey(grant.group,at);
  const body=Buffer.from(JSON.stringify({...input,actor:actor.id,key,expires:at+600000})).toString('base64url');
  return {state:'upload',key,...signCos(storage,'PUT',permissionFlags.freezeUploads?stagingKey(key):key,at,input.bytes),ticket:body+'.'+signPreviewTicket(config.sessionSecret,body)};
}

export async function finishPreviewUpload(db:LedgerDatabase,config:Config,storage:VideoStorage,actor:UserRow,now:()=>number,
  input:{ticket:string},previews:VideoPreviews){
  const [body,signature,...rest]=input.ticket.split('.');
  if(!body||!signature||rest.length||!validPreviewTicket(config.sessionSecret,body,signature))throw new ApiError(400,'PREVIEW_TICKET','上传凭证无效');
  const decoded=previewTicket.parse(JSON.parse(Buffer.from(body,'base64url').toString('utf8')));
  const at=now();
  if(decoded.actor!==actor.id)throw new ApiError(403,'FORBIDDEN','这不是你的上传凭证');
  const grant=previews.authorize(actor,decoded.subject,at);
  if('state' in grant)return grant;
  if(grant.existing)return {state:'complete'};
  if(decoded.expires<=at)throw new ApiError(409,'PREVIEW_TICKET_EXPIRED','请重新取上传凭证');
  let finalKey=decoded.key;
  if(permissionFlags.freezeUploads){
    const data=await uploadedBytes(storage,stagingKey(decoded.key),decoded.bytes,'video/mp4',at);
    if(!validMp4(data))throw new ApiError(409,'PREVIEW_OBJECT','上传的片子不是完整的 MP4');
    finalKey=newVideoPreviewKey(grant.group,now());
    await putVerified(storage,finalKey,data,data.length,'video/mp4',now());
  }else{
    const {url}=signCos(storage,'HEAD',decoded.key,at);
    const object=await fetch(url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(10000)}).catch(()=>null);
    if(!object||!object.ok||object.headers.get('content-type')!=='video/mp4'||
      Number(object.headers.get('content-length'))!==decoded.bytes)
      throw new ApiError(409,'PREVIEW_OBJECT','上传的片子大小或类型不符合要求');
  }
  const target=decoded.subject;
  const current=previews.authorize(actor,target,now());
  if('state' in current)return current;
  if(!current.existing)videoRepository(db).preview.insertPreview('videoId' in target?target.videoId:null,'accountId' in target?target.accountId:null,'externalId' in target?target.externalId:null,finalKey,decoded.bytes,actor.id,now());
  if('accountId' in target)videoRepository(db).preview.deleteAttempt(target.accountId,target.externalId,'preview');
  else videoRepository(db).preview.deleteVideoAttempt(target.videoId);
  return {state:'complete'};
}

/** 管理页预览：先按管理口径核权限（预览关闭时也要先报 403），再读预览。 */
export function assertManagedPreview(db:LedgerDatabase,actor:UserRow,now:()=>number,input:{accountId:string;externalId:string;period?:'day'|'week'|'month'|'today';day?:string}){
  assertManageViewer(actor);
  assertManageAccount(db,actor,now(),resolveAccountId(db,input.accountId),managePeriod(input));
}

/* ---------- 分享链接 ---------- */
export function receipt(db:LedgerDatabase,actor:UserRow,accountId:string,capturedAt:number){
  return videoRepository(db).share.receipt(accountId,capturedAt,actor.id,actor.demo);
}
export function wantedVideoShares(db:LedgerDatabase,actor:UserRow,accountId:string,capturedAt:number,now:number){
  accountId=resolveAccountId(db,accountId);
  if(!receipt(db,actor,accountId,capturedAt))return [];
  const account=videoRepository(db).backfill.account(accountId);
  const owner=account&&getUser(db,account.user_id);
  if(!owner)return [];
  const candidates=new Map(videoRepository(db).share.candidates(accountId,capturedAt,actor.demo,now-30*DAY,now)
    .map(row=>[row.external_id,row.requested]));
  if(!candidates.size)return [];
  return mediaBackfillCandidates(db,actor,accountId,now).filter(film=>candidates.has(film.externalId))
    .slice(0,10).map(film=>film.externalId);
}
/** 读回任务回传分享链接：读数与归属校验由领域层承担。 */
export function acceptVideoShare(db:LedgerDatabase,actor:UserRow,now:()=>number,
  input:{accountId:string;externalId:string;capturedAt:number;shareUrl:string}){
  const at=now();
  input.accountId=resolveAccountId(db,input.accountId);
  requireStatsAccount(db,actor,input.accountId);
  const repository=videoRepository(db);
  if(!receipt(db,actor,input.accountId,input.capturedAt)||!repository.share.workRead(input.accountId,input.externalId,input.capturedAt,actor.demo,at-30*DAY,at))
    throw new ApiError(409,'READ_MISMATCH','读数没有这条片子');
  repository.share.save(input.accountId,input.externalId,input.shareUrl,at);
  repository.preview.deleteAttempt(input.accountId,input.externalId,'share');
  return {accepted:true};
}

/* ---------- 读数封面 ---------- */
export function statsCoverUploadStart(db:LedgerDatabase,actor:UserRow,input:{accountId:string;externalId:string},statsAccount:(actor:UserRow,id:string)=>void){
  const requestedId=input.accountId,accountId=resolveAccountId(db,input.accountId);
  statsAccount(actor,accountId);
  const url='/api/stats-covers/'+requestedId+'?externalId='+encodeURIComponent(input.externalId);
  return {accountId,externalId:input.externalId,url,existing:!!videoRepository(db).covers.row(accountId,input.externalId)};
}
type UploadPart={mimetype:string;file:{truncated:boolean};toBuffer():Promise<Buffer>};
export async function saveStatsCover(db:LedgerDatabase,config:Config,now:()=>number,actor:UserRow,
  target:{accountId:string;externalId:string;url:string},statsAccount:(actor:UserRow,id:string)=>void,readUpload:()=>Promise<UploadPart|undefined>){
  const part=await readUpload();
  if(!part||part.mimetype!=='image/jpeg')throw new ApiError(400,'COVER_IMAGE','封面只收 JPEG 小图');
  let buffer:Buffer;
  try{buffer=await part.toBuffer();}catch{throw new ApiError(413,'COVER_LIMIT','封面小图最多 20KB');}
  if(part.file.truncated||buffer.length>20*1024)throw new ApiError(413,'COVER_LIMIT','封面小图最多 20KB');
  try{const m=await sharp(buffer,{limitInputPixels:160*4096,failOn:'error'}).metadata();if(m.format!=='jpeg'||!m.width||m.width>160||m.pages&&m.pages>1)throw Error();await sharp(buffer,{limitInputPixels:160*4096,failOn:'error'}).raw().toBuffer();}
  catch{throw new ApiError(400,'COVER_IMAGE','封面要是宽度不超过 160 的 JPEG');}
  statsAccount(actor,target.accountId);
  const dir=resolve(config.dataDir,'media');mkdirSync(dir,{recursive:true});if(lstatSync(dir).isSymbolicLink())throw new ApiError(503,'MEDIA_PATH','媒体目录暂时不可用，请找管理员');
  if(videoRepository(db).covers.row(target.accountId,target.externalId))return {accepted:false,alreadyUploaded:true,url:target.url};
  const filename=randomUUID()+'.jpg',file=resolve(dir,filename);writeFileSync(file,buffer,{flag:'wx'});
  try{videoRepository(db).covers.insert(target.accountId,target.externalId,filename,buffer.length,now());}
  catch(e){unlinkSync(file);throw e;}
  return {accepted:true,alreadyUploaded:false,url:target.url};
}
export function statsCoverFile(db:LedgerDatabase,config:Config,actor:UserRow,now:number,
  input:{accountId:string;externalId:string;v?:string;period?:'day'|'week'|'month'|'today';day?:string},management:boolean,missing:()=>void){
  const accountId=resolveAccountId(db,input.accountId),externalId=input.externalId;
  if(management)assertManageAccount(db,actor,now,accountId,managePeriod(input));
  else if(!isTalentBoardFilm(db,actor,now,accountId,externalId))assertVideoAccountRead(db,actor,accountId);
  const row=videoRepository(db).covers.row(accountId,externalId);
  const absent=():never=>{missing();throw new ApiError(404,'NOT_FOUND','封面没找到');};
  if(!row||!/^[a-f0-9-]{36}\.jpg$/.test(row.filename)||input.v&&input.v!==row.filename)return absent();
  const file=resolve(config.dataDir,'media',row.filename);if(!existsSync(file)||lstatSync(file).isSymbolicLink()||!lstatSync(file).isFile())return absent();
  return {file,cache:input.v?undefined:'private, no-cache'};
}

/* ---------- 读数分批上传 ---------- */
type Batch={sha256:string;items_json:string|null};
const conflict=(message:string)=>new ApiError(409,'READ_UPLOAD_CONFLICT',message);
export function requireLegacyRead(db:LedgerDatabase,id:string,at:number){
  if(videoRepository(db).readUpload.row(id,at))throw conflict('这次读数正在按批次上传');
}
export function stageReadReceipt(db:LedgerDatabase,id:string,userId:string,reading:AccountReading){
  const {accountId:_accountId,uploadFailed:_uploadFailed,...receipt}=reading;
  const key=[id,reading.capturedAt] as const;
  const repository=videoRepository(db);
  const json=JSON.stringify(receipt), old=repository.readUpload.row(...key);
  if(reading.uploadFailed){
    // Ingest has checked current membership. A shared reader can only fail their own pending upload.
    if(old?.user_id===userId&&old.receipt_json===json&&old.state==='pending'){
      repository.readUpload.fail(...key);
      return true;
    }
    return false;
  }
  if(old){
    if(old.user_id!==userId||old.receipt_json!==json)throw conflict('同一次读数的批次清单不能更改');
    return false;
  }
  repository.readUpload.create(...key,userId,json);
  return true;
}
export function stageReadBatch<T>(db:LedgerDatabase,id:string,userId:string,input:AccountStats,index:number,
  publish:(input:AccountStats,reading:AccountReading)=>T){
  const key=[id,input.capturedAt] as const;
  const repository=videoRepository(db);
  const upload=repository.readUpload.row(...key);
  if(!upload||upload.user_id!==userId||upload.state==='failed')throw conflict('找不到这次待上传的读数');
  const reading={...JSON.parse(upload.receipt_json),accountId:id} as AccountReading;
  if(index>=reading.batchCount!||input.observations||input.items.length!==Math.min(30,reading.works-30*index))
    throw conflict('作品批次和读数清单不一致');
  const json=JSON.stringify(input.items), sha=createHash('sha256').update(json).digest('hex');
  const previous=repository.readUpload.batch(...key,index) as Batch|undefined;
  if(previous){
    if(previous.sha256!==sha)throw conflict('已收到的作品批次不能更改');
    return {duplicate:true,complete:upload.state==='complete'};
  }
  if(upload.state==='complete')throw conflict('这次读数已经传齐');
  repository.readUpload.insertBatch(...key,index,sha,json);
  const rows=repository.readUpload.batches(...key);
  if(rows.length!==reading.batchCount)return {duplicate:false,complete:false};
  const items=rows.flatMap(row=>JSON.parse(row.items_json!) as AccountStats['items']);
  if(new Set(items.map(item=>item.externalId)).size!==reading.works)throw conflict('读数批次有重复作品');
  const published=publish({...input,items},reading);
  repository.readUpload.complete(...key);
  return {duplicate:false,complete:true,published};
}

/* ---------- 数据页响应 ---------- */
export function videoDataResponse(db:LedgerDatabase,actor:UserRow,at:number,
  input:{scope?:VideoScope;groupId?:string;userId?:string;talentId?:string;period:'day'|'week'|'month'},
  options:{previews:(actor:UserRow)=>boolean;photo:(key:string|null)=>string|null}){
  const data=readVideoData(db,actor,at,input,options.photo);
  const ads=adFilmLookup(db,actor,at,input.period),preview=options.previews(actor)?videoPreviewLookup(db):undefined;
  const boardFilm=input.talentId?talentBoardFilmLookup(db,actor,at,data.films):undefined;
  const talent=!!input.talentId;
  if(!ads&&!preview&&!talent)return videoDataTransport(data);
  const shareLink=preview||talent?videoRepository(db).preview.shareUrl:undefined;
  return videoDataTransport({...data,films:data.films.map(film=>{
    if(!talent){const share=shareLink?.(film.accountId,film.externalId);
      return {...film,...filmAd(ads,film,actor),...(preview?{previewAvailable:!!preview(film.videoId,film.accountId,film.externalId),shareUrl:share??null}:{})};}
    let readable=boardFilm!(film.accountId,film.externalId);
    if(!readable)try{assertVideoAccountRead(db,actor,film.accountId);readable=true;}catch(error){if(!(error instanceof ApiError)||error.status!==403)throw error;}
    const share=readable?shareLink?.(film.accountId,film.externalId):undefined;
    return {...film,...filmAd(ads,film,actor),...(talent?{shareUrl:share??null}:{}),...(preview?{previewAvailable:readable&&!!preview(film.videoId,film.accountId,film.externalId)}:{})};
  })});
}