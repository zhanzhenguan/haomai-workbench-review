import Database from 'better-sqlite3';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {diagnosticBatch,diagnosticDay,diagnosticLimits, type DeviceHealth,type Diagnostic} from '../../../shared/core/device-diagnostics.js';
import {deviceDiagnosticsMigration} from '../../migrations/device-diagnostics-migration.js';

export const deviceLimits={...diagnosticLimits,days:14,rows:50_000,bytes:32*1024*1024,pageCap:128*1024*1024};
const DAY=86400000;
export type HealthSample={id:string;at:number;health:DeviceHealth};
export type DeviceSignal={id:string;at?:number;health?:DeviceHealth;failures:number;consecutive:boolean};
export type DiagnosticJob=
  |{type:'upload';clientId:string;deviceId:string;at:number;wire:Uint8Array}
  |{type:'health';sample:HealthSample}
  |{type:'signals';ids:string[];at:number}
  |{type:'timeline';id:string;at:number;kind?:Diagnostic['kind'];before?:number;eventId?:string}
  |{type:'clean';at:number};
type Rejected={status:400|429;code:string};
export type UploadResult={ids:string[]}|Rejected;
export type DiagnosticResult={upload:UploadResult;health:void;signals:DeviceSignal[];timeline:{records:Diagnostic[];more:boolean};clean:void};

export function openDiagnosticDatabase(file:string){
  if(file!==':memory:')mkdirSync(dirname(file),{recursive:true});
  const db=new Database(file,{timeout:1000});
  try{
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('wal_autocheckpoint = 128');
    db.pragma('journal_size_limit = 1048576');
    db.pragma('max_page_count = '+Math.floor(deviceLimits.pageCap/(db.pragma('page_size',{simple:true}) as number)));
    const version=db.pragma('user_version',{simple:true});
    if(version===0)db.transaction(()=>{
      db.exec(deviceDiagnosticsMigration.sql);
      db.pragma('user_version = '+deviceDiagnosticsMigration.version);
    })();
    else if(version!==deviceDiagnosticsMigration.version)throw Error('诊断库版本不匹配');
    return db;
  }catch(error){db.close();throw error;}
}

export function maintainDiagnostics(db:Database.Database,at:number,limits=deviceLimits){
  const day=diagnosticDay(at);
  const {cleaned_day}=db.prepare('SELECT cleaned_day FROM device_diagnostic_usage WHERE id=1').get() as {cleaned_day:number};
  if(cleaned_day<day){
    const cutoff=at-limits.days*DAY;
    db.prepare('DELETE FROM device_diagnostics WHERE occurred_at<?').run(cutoff);
    db.prepare('DELETE FROM device_health WHERE observed_at<?').run(cutoff);
    db.prepare('DELETE FROM device_diagnostic_budget WHERE day<?').run(day-1);
    db.prepare('UPDATE device_diagnostic_usage SET cleaned_day=? WHERE id=1').run(day);
  }
  const size=db.prepare('SELECT rows,bytes FROM device_diagnostic_usage WHERE id=1');
  const oldest=db.prepare('DELETE FROM device_diagnostics WHERE rowid IN (SELECT rowid FROM device_diagnostics ORDER BY occurred_at,rowid LIMIT ?)');
  for(;;){
    const {rows,bytes}=size.get() as {rows:number;bytes:number};
    if(rows<=limits.rows&&bytes<=limits.bytes)return;
    oldest.run(Math.max(1,rows-limits.rows,bytes>limits.bytes?Math.min(rows,128):0));
  }
}

function report(db:Database.Database,job:Extract<DiagnosticJob,{type:'upload'}>):UploadResult{
  let raw:Buffer;
  try{raw=gunzipSync(job.wire,{maxOutputLength:deviceLimits.plain});}
  catch(error){return (error as NodeJS.ErrnoException).code==='ERR_BUFFER_TOO_LARGE'?{status:429,code:'DIAGNOSTIC_SIZE'}:{status:400,code:'DIAGNOSTIC_FORMAT'};}
  let value:unknown;
  try{value=JSON.parse(raw.toString('utf8'));}catch{return {status:400,code:'DIAGNOSTIC_FORMAT'};}
  const parsed=diagnosticBatch.safeParse(value);
  if(!parsed.success)return {status:400,code:'DIAGNOSTIC_FORMAT'};
  const {records}=parsed.data,day=diagnosticDay(job.at);
  if(records.some(r=>(r.lastAt??r.at)>job.at+300000))return {status:400,code:'DIAGNOSTIC_TIME'};
  return db.transaction(()=>{
    const quota=db.prepare('SELECT day,bytes FROM device_diagnostic_budget WHERE device_id=?').get(job.deviceId) as {day:number;bytes:number}|undefined;
    if(quota&&quota.day>day||((quota?.day===day?quota.bytes:0)+raw.length>deviceLimits.daily))return {status:429,code:'DIAGNOSTIC_DAILY'} as const;
    db.prepare(`INSERT INTO device_diagnostic_budget VALUES(?,?,?) ON CONFLICT(device_id) DO UPDATE SET
      bytes=CASE WHEN day=excluded.day THEN bytes+excluded.bytes ELSE excluded.bytes END,day=excluded.day`).run(job.deviceId,day,raw.length);
    const insert=db.prepare('INSERT INTO device_diagnostics VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(client_id,event_id) DO NOTHING');
    for(const r of records){
      if((r.lastAt??r.at)<job.at-deviceLimits.days*DAY)continue;
      const failures=r.failureCount??(r.outcome==='failure'?(r.occurrences??1):0);
      insert.run(job.clientId,r.id,r.lastAt??r.at,r.kind,r.outcome,r.occurrences??1,failures,JSON.stringify(r));
    }
    maintainDiagnostics(db,job.at);
    return {ids:records.map(r=>r.id)};
  })();
}

export function diagnosticSignals(db:Database.Database,ids:string[],at:number):DeviceSignal[]{
  const health=db.prepare('SELECT observed_at,health_json FROM device_health WHERE client_id=? AND observed_at>=?');
  const count=db.prepare("SELECT coalesce(sum(failure_count),0) FROM device_diagnostics WHERE client_id=? AND kind='a2e' AND occurred_at>=?").pluck();
  const latest=db.prepare(`SELECT outcome,failure_count FROM device_diagnostics WHERE client_id=? AND kind='a2e'
    AND outcome IN ('failure','success') AND occurred_at>=? ORDER BY occurred_at DESC,rowid DESC LIMIT 2`);
  return ids.map(id=>{
    const h=health.get(id,at-deviceLimits.days*DAY) as {observed_at:number;health_json:string}|undefined;
    const failures=Number(count.get(id,at-DAY));
    const [first,second]=failures>=2?latest.all(id,at-DAY) as {outcome:string;failure_count:number}[]:[];
    return {id,at:h?.observed_at,health:h?JSON.parse(h.health_json) as DeviceHealth:undefined,failures,
      consecutive:first?.outcome==='failure'&&(first.failure_count>=2||second?.outcome==='failure')};
  });
}

export function runDiagnosticJob(db:Database.Database,job:DiagnosticJob){
  switch(job.type){
    case 'upload': return report(db,job);
    case 'health': {
      const {id,at,health}=job.sample;
      db.prepare(`INSERT INTO device_health VALUES(?,?,?) ON CONFLICT(client_id) DO UPDATE SET
        observed_at=excluded.observed_at,health_json=excluded.health_json WHERE excluded.observed_at>=device_health.observed_at`).run(id,at,JSON.stringify(health));
      return;
    }
    case 'signals': return diagnosticSignals(db,job.ids,job.at);
    case 'timeline': {
      const {id,at,kind,before,eventId}=job;
      const rows=db.prepare('SELECT record_json FROM device_diagnostics WHERE client_id=? AND occurred_at>=?'+
        (kind?' AND kind=?':'')+(before!==undefined?' AND (occurred_at,event_id)<(?,?)':'')+' ORDER BY occurred_at DESC,event_id DESC LIMIT 81')
        .pluck().all(id,at-deviceLimits.days*DAY,...(kind?[kind]:[]),...(before===undefined?[]:[before,eventId??''])) as string[];
      return {records:rows.slice(0,80).map(s=>JSON.parse(s) as Diagnostic),more:rows.length>80};
    }
    case 'clean': db.transaction(()=>maintainDiagnostics(db,job.at))();return;
  }
}
