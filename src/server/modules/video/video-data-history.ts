import type {LedgerDatabase} from '../../db.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {workspaceScopeVersions} from '../workspace/workspace-revisions.js';
import {videoRepository} from './video-repository.js';
import type {VideoReadRow} from './video-repository.js';
const DAY=86400000;
export type VideoDaily=[capturedAt:number,plays:number,shares:number,yesterdayPlays:number|null,publishedAt:number,reportedAt:number|null];
export type VideoObservation={value:number;capturedAt:number;estimated:boolean;reportedAt:number|null};
export function videoDayObservation(rows:Map<number,VideoDaily>,hasRead:boolean,day:number):VideoObservation|null{
  const current=hasRead?rows.get(day):undefined;
  if(!current)return null;
  if(current[3]!==null)return {value:current[3],capturedAt:current[0],estimated:false,reportedAt:current[5]};
  const prior=rows.get(day-DAY);
  return prior?{value:current[1]-prior[1],capturedAt:current[0],estimated:true,reportedAt:null}:null;
}
export function preferVideoObservation(a:VideoObservation|null,b:VideoObservation|null){
  if(!a||!b)return a??b;
  if(a.estimated!==b.estimated)return a.estimated?b:a;
  if(a.reportedAt!==b.reportedAt)return (b.reportedAt??-Infinity)>(a.reportedAt??-Infinity)?b:a;
  return b.capturedAt>a.capturedAt?b:a;
}
export type VideoRead=VideoReadRow;
export function videoReads(db:LedgerDatabase,ids:string[],now:number,first?:number):VideoRead[]{
  if(!ids.length)return [];
  return videoRepository(db).history.reads(ids,now,first);
}
export function completeVideoBatch(read:VideoRead,numericWorks:number,batchSize:()=>number,hasWorks:()=>boolean){
  return read.works===0?!(read.source==='publish'&&!numericWorks&&hasWorks()):numericWorks>=read.works&&batchSize()>=read.works;
}
export function videoBatchSize(db:LedgerDatabase){
  const size=videoRepository(db).history.batchSizer();
  return (read:VideoRead)=>size(read.account_id,read.captured_at);
}
type History=Map<string,Map<number,VideoDaily>>;
type Cache={start:number;day:number;at:number;dataVersion:number;nextCapture:number;accounts:Map<string,History>;loaded:Set<string>;revisions:Map<string,number>};
const caches=new WeakMap<LedgerDatabase,Cache>(),initialized=new WeakSet<LedgerDatabase>();
export const videoWorkKey=(accountId:string,externalId:string)=>accountId+'\0'+externalId;
export function defaultVideoReadDay(now:number){
  const d=new Date(now+28800000),month=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)-28800000;
  return Math.min(beijingDay(now)-6*DAY,month+DAY);
}

/** Derived day index, never a second source of truth or an API response cache.
 * TEMP triggers track changed work/days in this connection and roll back with
 * source writes. data_version detects other connections. TEMP is not backed up.
 */
export function primeVideoHistory(db:LedgerDatabase,now:number,accountIds?:string[],firstReadDay?:number){
  const repository=videoRepository(db);
  if(!db.readonly&&!initialized.has(db)&&!db.inTransaction){
    repository.history.ensureDirtyTracking();
    initialized.add(db);
  }
  const day=beijingDay(now),start=(firstReadDay??defaultVideoReadDay(now))-DAY,dataVersion=db.readonly?0:db.pragma('data_version',{simple:true}) as number;
  let cache=caches.get(db);
  const reset=!db.readonly&&db.inTransaction||!cache||now<cache.at||cache.start!==start||cache.day!==day||cache.dataVersion!==dataVersion||now>=cache.nextCapture;
  if(reset)cache={start,day,at:now,dataVersion,nextCapture:Infinity,accounts:new Map(),loaded:new Set(),revisions:new Map()};
  const requested=accountIds??repository.history.accountIds().map(r=>r.account_id);
  if(db.readonly){
    const versions=workspaceScopeVersions(db,'data',requested);
    for(const [i,id] of requested.entries())if(cache!.revisions.get(id)!==versions[i]){
      cache!.accounts.delete(id);cache!.loaded.delete(id);cache!.revisions.set(id,versions[i]);
    }
  }
  const missing=[...new Set(requested)].filter(id=>!cache!.loaded.has(id));
  if(!reset&&!missing.length&&(db.readonly||!repository.history.hasDirty()))return cache!.accounts;
  if(!db.readonly&&!reset){
    // Refresh only changed work/days. A full morning read must not reload all
    // 40 days of history on the first page request after ingest.
    const rows=repository.history.dirtyRows(now,start,day);
    for(const row of rows){
      if(!cache!.loaded.has(row.account_id))continue;
      const key=videoWorkKey(row.account_id,row.external_id);
      let account=cache!.accounts.get(row.account_id),days=account?.get(key);
      if(row.captured_at===null){
        days?.delete(row.day);if(days&&!days.size)account!.delete(key);if(account&&!account.size)cache!.accounts.delete(row.account_id);
      }else{
        if(!account){account=new Map();cache!.accounts.set(row.account_id,account);}
        if(!days){days=new Map();account.set(key,days);}
        days.set(row.day,[row.captured_at,row.plays,row.shares,row.yesterday_plays,row.published_at,row.reported_at]);
      }
    }
  }
  if(missing.length){
    // Most days read straight from the projection. A future head may conceal
    // the last capture visible at the caller's clock, so seek only those days.
    const rows=repository.history.dayRows({accounts:JSON.stringify(missing),firstDay:beijingDay(start),day,start,now});
    for(const row of rows){
      let account=cache!.accounts.get(row.account_id);if(!account){account=new Map();cache!.accounts.set(row.account_id,account);}
      const key=videoWorkKey(row.account_id,row.external_id);let days=account.get(key);if(!days){days=new Map();account.set(key,days);}
      // The original cold reducer used -1 as its empty-day sentinel.
      if(row.captured_at>-1)days.set(row.day,[row.captured_at,row.plays,row.shares,row.yesterday_plays,row.published_at,row.reported_at]);
    }
    for(const id of missing)cache!.loaded.add(id);
  }
  cache!.nextCapture=repository.history.nextCapture(now)??Infinity;
  cache!.at=now;
  if(db.readonly)caches.set(db,cache!);
  else if(!db.inTransaction){repository.history.clearDirty();caches.set(db,cache!);}
  return cache!.accounts;
}