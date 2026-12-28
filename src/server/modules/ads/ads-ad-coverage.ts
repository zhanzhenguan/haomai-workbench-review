import type {LedgerDatabase} from '../../db.js';
import {combineAdCoverage,type AdCoverage} from '../../../shared/ad.js';
import {adTables} from './ads-ad-tables.js';
import {isolatedParams,isolatedSql} from '../../auth/permission-flags.js';

const DAY=86400000;
const HOUR=3600000;
const dayStart=(day:string)=>Date.parse(day+'T00:00:00+08:00');
const date=(at:number)=>new Date(at+8*HOUR).toISOString().slice(0,10);
const sourceDay=(source:string,day:string)=>source+'\0'+day;
type WorkDay={source:string;export_key:string;day:string;read_at:number};
type Batch={source:string;day:string;finished_at:number;complete:number};

export function adWorkDays(db:LedgerDatabase,first:string,last:string,demo:number,key?:string){
  if(first>last)return [];
  return db.prepare(`SELECT * FROM ${adTables.days} WHERE ${isolatedSql('demo=? AND ')}day BETWEEN ? AND ?${key?' AND export_key=?':''}
    ORDER BY day,read_at,source,export_key`).all(...isolatedParams(demo),date(dayStart(first)-DAY),date(dayStart(last)+DAY),...(key?[key]:[])) as
    (WorkDay&{export_id:string;nickname:string;product_name:string;published_at:number;plan_num:number;quota_fen:number;cost_fen:number;amount_fen:number;orders:number})[];
}

/** A balance or status-only success cannot confirm a work-day. Each known row
 * must belong to the latest complete upload for its source and business date.
 * A gap between observations on the two neighboring days is also tracked. */
export function adWorkCoverage(db:LedgerDatabase,first:string,last:string,now:number,demo:number,rows:WorkDay[],group=(r:WorkDay)=>r.export_key){
  const byWork=new Map<string,AdCoverage[]>();
  if(first>last)return new Map<string,AdCoverage>();
  const uploads=db.prepare(`SELECT source,day,finished_at,state='ok' complete FROM ${adTables.log}
    WHERE ${isolatedSql('demo=? AND ')}day BETWEEN ? AND ? AND kind IN ('today','final','backfill')
    AND code IN ('INGEST_COMPLETE','INCOMPLETE') ORDER BY finished_at,state='ok',id`).all(...isolatedParams(demo),first,last) as Batch[];
  const latest=new Map(uploads.map(b=>[sourceDay(b.source,b.day),b]));
  const keys=new Set(rows.map(r=>sourceDay(r.source,r.day)+'\0'+r.export_key));
  const recent=date(now-DAY),today=date(now);
  const add=(key:string,coverage:AdCoverage)=>{
    if(!byWork.has(key))byWork.set(key,[]);
    byWork.get(key)!.push(coverage);
  };
  for(const r of rows){
    const start=dayStart(r.day),next=date(start+DAY);
    if(r.day>=first&&r.day<=last){
      const batch=latest.get(sourceDay(r.source,r.day));
      const complete=batch?.complete===1&&batch.finished_at===r.read_at&&(r.day===today||r.read_at>=start+DAY);
      add(group(r),{read:1,expected:1,incomplete:complete?0:1,through:r.read_at,staleAt:r.day>=recent?r.read_at+2*HOUR:null});
    }
    if(next>=first&&next<=last&&!keys.has(sourceDay(r.source,next)+'\0'+r.export_key)
      &&keys.has(sourceDay(r.source,date(start+2*DAY))+'\0'+r.export_key))
      add(group({...r,day:next}),{read:0,expected:1,incomplete:1,through:null,staleAt:null});
  }
  return new Map([...byWork].map(([key,coverage])=>[key,combineAdCoverage(coverage)]));
}
