import type {LedgerDatabase} from '../../db.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {statCaptureDay,statDayAtRowid} from '../../utils/account-stat-days.js';
import {workspaceScopeVersions} from '../workspace/workspace-revisions.js';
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
export type VideoRead={account_id:string;captured_at:number;result:'ok'|'scan_required'|'not_logged_here'|'failed';works:number;fans:number|null;source:string};
export function videoReads(db:LedgerDatabase,ids:string[],now:number,first?:number):VideoRead[]{
  if(!ids.length)return [];
  return db.prepare(`SELECT account_id,captured_at,result,works,fans,source FROM account_reads
    WHERE account_id IN (SELECT value FROM json_each(?)) AND captured_at<=?${first===undefined?'':' AND captured_at>=?'} ORDER BY captured_at,id`)
    .all(JSON.stringify(ids),now,...(first===undefined?[]:[first])) as VideoRead[];
}
export function completeVideoBatch(read:VideoRead,numericWorks:number,batchSize:()=>number,hasWorks:()=>boolean){
  return read.works===0?!(read.source==='publish'&&!numericWorks&&hasWorks()):numericWorks>=read.works&&batchSize()>=read.works;
}
export function videoBatchSize(db:LedgerDatabase){
  const query=db.prepare('SELECT COUNT(*) FROM account_stats WHERE account_id=? AND captured_at=?').pluck();
  return (read:VideoRead)=>Number(query.get(read.account_id,read.captured_at));
}
type History=Map<string,Map<number,VideoDaily>>;
type Cache={start:number;day:number;at:number;dataVersion:number;nextCapture:number;accounts:Map<string,History>;loaded:Set<string>;revisions:Map<string,number>};
type DirtyDay={account_id:string;external_id:string;day:number};
type DailyRow=DirtyDay&{captured_at:number;plays:number;shares:number;yesterday_plays:number|null;published_at:number;reported_at:number|null};
// A carry uses the preceding explicit value on this Beijing day. Its upload
// time cannot decide which registration observed the work more recently.
const withReportTime=(latest:string)=>`WITH latest AS (${latest}) SELECT latest.*,
  CASE WHEN yesterday_plays_origin='carried' THEN (
    SELECT MAX(s.captured_at) FROM account_stats s
    WHERE s.account_id=latest.account_id AND s.external_id=latest.external_id
      AND s.captured_at>=latest.day AND s.captured_at<=latest.captured_at
      AND s.yesterday_plays_origin='explicit' AND s.yesterday_plays=latest.yesterday_plays
  ) ELSE captured_at END reported_at FROM latest`;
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
  if(!db.readonly&&!initialized.has(db)&&!db.inTransaction){
    const oldDay=statCaptureDay('OLD.captured_at'),newDay=statCaptureDay('NEW.captured_at');
    db.exec(`CREATE TEMP TABLE video_history_dirty(account_id TEXT,external_id TEXT,day INTEGER,PRIMARY KEY(account_id,external_id,day)) WITHOUT ROWID;
      CREATE TEMP TRIGGER video_history_replace BEFORE INSERT ON main.account_stats BEGIN INSERT INTO video_history_dirty
        SELECT account_id,external_id,${statCaptureDay('captured_at')} FROM account_stats WHERE id=NEW.id ON CONFLICT DO NOTHING; END;
      CREATE TEMP TRIGGER video_history_insert AFTER INSERT ON main.account_stats BEGIN INSERT INTO video_history_dirty VALUES(NEW.account_id,NEW.external_id,${newDay}) ON CONFLICT DO NOTHING; END;
      CREATE TEMP TRIGGER video_history_delete AFTER DELETE ON main.account_stats BEGIN INSERT INTO video_history_dirty VALUES(OLD.account_id,OLD.external_id,${oldDay}) ON CONFLICT DO NOTHING; END;
      CREATE TEMP TRIGGER video_history_update AFTER UPDATE ON main.account_stats BEGIN INSERT INTO video_history_dirty VALUES(OLD.account_id,OLD.external_id,${oldDay}) ON CONFLICT DO NOTHING; INSERT INTO video_history_dirty VALUES(NEW.account_id,NEW.external_id,${newDay}) ON CONFLICT DO NOTHING; END;`);
    initialized.add(db);
  }
  const day=beijingDay(now),start=(firstReadDay??defaultVideoReadDay(now))-DAY,dataVersion=db.readonly?0:db.pragma('data_version',{simple:true}) as number;
  let cache=caches.get(db);
  const reset=!db.readonly&&db.inTransaction||!cache||now<cache.at||cache.start!==start||cache.day!==day||cache.dataVersion!==dataVersion||now>=cache.nextCapture;
  if(reset)cache={start,day,at:now,dataVersion,nextCapture:Infinity,accounts:new Map(),loaded:new Set(),revisions:new Map()};
  const requested=accountIds??(db.prepare('SELECT DISTINCT account_id FROM account_stats').all() as {account_id:string}[]).map(r=>r.account_id);
  if(db.readonly){
    const versions=workspaceScopeVersions(db,'data',requested);
    for(const [i,id] of requested.entries())if(cache!.revisions.get(id)!==versions[i]){
      cache!.accounts.delete(id);cache!.loaded.delete(id);cache!.revisions.set(id,versions[i]);
    }
  }
  const missing=[...new Set(requested)].filter(id=>!cache!.loaded.has(id));
  if(!reset&&!missing.length&&(db.readonly||!(db.prepare('SELECT 1 FROM video_history_dirty LIMIT 1').get())))return cache!.accounts;
  if(!db.readonly&&!reset){
    // Refresh only changed work/days. A full morning read must not reload all
    // 40 days of history on the first page request after ingest.
    const rows=db.prepare(withReportTime(`SELECT d.account_id,d.external_id,d.day,s.captured_at,s.plays,s.shares,s.yesterday_plays,s.published_at,s.yesterday_plays_origin
      FROM video_history_dirty d LEFT JOIN account_stats s ON s.rowid=(
        SELECT rowid FROM account_stats WHERE account_id=d.account_id AND external_id=d.external_id
          AND captured_at>=d.day AND captured_at<d.day+86400000 AND captured_at<=? ORDER BY captured_at DESC LIMIT 1)
      WHERE d.day>=? AND d.day<=?`)).all(now,start,day) as (Omit<DailyRow,'captured_at'>&{captured_at:number|null})[];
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
    const values=['captured_at','plays','shares','yesterday_plays','published_at','yesterday_plays_origin'].map(column=>
      `CASE WHEN d.captured_at<=@now THEN d.${column} ELSE s.${column} END ${column}`).join(',');
    const rows=db.prepare(withReportTime(`SELECT d.account_id,d.external_id,d.day,${values}
      FROM account_stat_days d LEFT JOIN account_stats s
        ON s.rowid=CASE WHEN d.captured_at>@now THEN (${statDayAtRowid('d','@start','@now')}) END
      WHERE d.account_id IN (SELECT value FROM json_each(@accounts))
        AND d.day>=@firstDay AND d.day<=@day AND d.captured_at>=@start
        AND (d.captured_at<=@now OR s.rowid IS NOT NULL)
      ORDER BY d.account_id,d.day,d.external_id`))
      .all({accounts:JSON.stringify(missing),firstDay:beijingDay(start),day,start,now}) as DailyRow[];
    for(const row of rows){
      let account=cache!.accounts.get(row.account_id);if(!account){account=new Map();cache!.accounts.set(row.account_id,account);}
      const key=videoWorkKey(row.account_id,row.external_id);let days=account.get(key);if(!days){days=new Map();account.set(key,days);}
      // The original cold reducer used -1 as its empty-day sentinel.
      if(row.captured_at>-1)days.set(row.day,[row.captured_at,row.plays,row.shares,row.yesterday_plays,row.published_at,row.reported_at]);
    }
    for(const id of missing)cache!.loaded.add(id);
  }
  cache!.nextCapture=(db.prepare('SELECT MIN(captured_at) at FROM account_stats WHERE captured_at>?').get(now) as {at:number|null}).at??Infinity;
  cache!.at=now;
  if(db.readonly)caches.set(db,cache!);
  else if(!db.inTransaction){db.exec('DELETE FROM video_history_dirty');caches.set(db,cache!);}
  return cache!.accounts;
}
