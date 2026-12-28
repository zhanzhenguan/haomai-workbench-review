import type {LedgerDatabase} from '../../db.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {adTables} from '../ads/ads-ad-tables.js';
const DAY=86400000;
type Entry={value:unknown;accounts?:Set<string>;inputs?:Set<string>};
type State={revision:number;version:number;at:number;next:number;through:number;detailNext:number;
 values:Map<string,Entry>;ranking:Map<string,Entry>;details:Map<string,unknown>};
const states=new WeakMap<LedgerDatabase,State>(),initialized=new WeakSet<LedgerDatabase>();
// All inputs of calculateVideoData / talentRanking, including naming and covers.
// TEMP state is connection-local, excluded from backups and rolled back with writes.
const tables=['account_stats','account_reads','account_work_flags','accounts','account_users','groups',
 'library_talents','library_outfits','videos','source_files','stats_covers','settings','product_aliases',
 'account_sales','publications','publish_jobs','publish_items','channel_notifications',adTables.days,adTables.log,'video_read_uploads',
 'account_merges','video_events','ad_product_params'];
const scopedTables=new Set(['account_stats','account_reads','account_work_flags','stats_covers','account_sales','publications','publish_items','channel_notifications','video_read_uploads']);
function initialize(db:LedgerDatabase){
 if(initialized.has(db))return;
 db.exec(`CREATE TEMP TABLE company_read_revision(value INTEGER NOT NULL); INSERT INTO company_read_revision VALUES(0);
  CREATE TEMP TABLE company_read_inputs(name TEXT PRIMARY KEY) WITHOUT ROWID;
  CREATE TEMP TABLE company_read_accounts(account_id TEXT,input_table TEXT,PRIMARY KEY(account_id,input_table)) WITHOUT ROWID`);
 // Cascaded writes can override a trigger's OR IGNORE policy. Avoid producing
 // a duplicate row at all; the primary key makes each existence check a seek.
 const mark=(id:string,input:string)=>`INSERT INTO company_read_accounts SELECT ${id},'${input}'
  WHERE NOT EXISTS(SELECT 1 FROM company_read_accounts WHERE account_id=${id} AND input_table='${input}');`;
 const linked=(table:string,condition:string,input:string)=>`INSERT INTO company_read_accounts SELECT DISTINCT src.account_id,'${input}' FROM main.${table} src
  WHERE ${condition} AND NOT EXISTS(SELECT 1 FROM company_read_accounts d WHERE d.account_id=src.account_id AND d.input_table='${input}');`;
 const all=(input:string,condition?:string)=>`UPDATE company_read_revision SET value=value+1${condition?' WHERE '+condition:''};
  INSERT INTO company_read_inputs SELECT '${input}' WHERE changes()>0
  AND NOT EXISTS(SELECT 1 FROM company_read_inputs WHERE name='${input}');`;
 for(const table of [...tables,'users'])for(const operation of ['INSERT','UPDATE','DELETE']){
  const update=operation==='UPDATE',rows=operation==='INSERT'?['NEW']:operation==='DELETE'?['OLD']:['OLD','NEW'];
  const columns=update?({
    users:'id,created_at,name,group_id,role,status,demo,team_lead,team_lead_id',
    videos:'id,product,copy,cover_path,user_id,account_id,demo',
    source_files:'video_id,filename,source_json,product_confirmed',
  } as Record<string,string>)[table]:undefined;
  let body=all(table);
  const when=table==='video_events'?rows.map(r=>`(${r}.type='scan_required' OR (${r}.type='publication_result'
    AND json_extract(${r}.payload_json,'$.data.result')='failed' AND json_extract(${r}.payload_json,'$.data.message')='要扫码'))`).join(' OR '):undefined;
  if(scopedTables.has(table))body=rows.map(r=>mark(r+'.account_id',table)).join('');
  if(table==='publish_jobs')body=rows.map(r=>linked('publish_items','src.job_id='+r+'.id',table)).join('');
  if(table==='source_files')body=rows.map(r=>linked('account_stats','src.video_id='+r+'.video_id',table)+
   linked('publish_items','src.video_id='+r+'.video_id',table)).join('');
  if(table==='videos')body=rows.map(r=>linked('account_stats','src.video_id='+r+'.id',table)+
   all(table,`${update?'(OLD.product IS NOT NEW.product OR OLD.user_id IS NOT NEW.user_id) AND ':''}
    ${r}.product<>'' AND EXISTS(SELECT 1 FROM users owner WHERE owner.id=${r}.user_id AND NOT EXISTS(
      SELECT 1 FROM users u CROSS JOIN videos v ON v.user_id=u.id WHERE u.group_id=owner.group_id
      AND u.demo=owner.demo AND v.product=${r}.product AND v.id<>${r}.id))`)).join('');
  if(table==='videos'&&update)body+=all(table,'OLD.account_id IS NOT NEW.account_id OR OLD.demo IS NOT NEW.demo');
  if(table==='videos'&&!update)body+=rows.map(r=>all(table,`EXISTS(SELECT 1 FROM main.video_events e
    WHERE json_extract(e.payload_json,'$.video_id')=${r}.id AND e.video_id IS NULL AND e.demo=${r}.demo AND e.type='scan_required')`)).join('');
  if(table==='accounts'&&update)body=all(table,`OLD.id IS NOT NEW.id OR OLD.user_id IS NOT NEW.user_id
   OR OLD.group_id IS NOT NEW.group_id OR OLD.demo IS NOT NEW.demo OR OLD.retired_at IS NOT NEW.retired_at
   OR OLD.talent_id IS NOT NEW.talent_id OR OLD.registered_at IS NOT NEW.registered_at`)+mark('NEW.id',table);
  db.exec(`CREATE TEMP TRIGGER company_read_${table}_${operation} AFTER ${operation}${columns?' OF '+columns:''} ON main.${table}${when?' WHEN '+when:''}
    BEGIN ${body} END`);
 }
 for(const table of ['account_stats','account_reads'])db.exec(`CREATE TEMP TRIGGER company_read_${table}_replace BEFORE INSERT ON main.${table}
   BEGIN INSERT INTO company_read_accounts SELECT previous.account_id,'${table}' FROM main.${table} previous
   WHERE previous.id=NEW.id AND NOT EXISTS(SELECT 1 FROM company_read_accounts dirty WHERE dirty.account_id=previous.account_id AND dirty.input_table='${table}'); END`);
 initialized.add(db);
}
function boundary(db:LedgerDatabase,now:number){
 // The 30-day publication window is inclusive, even for fractional injected
 // clocks; source records enter at their exact timestamp. Day/month ranges
 // change at Beijing midnight.
 const capture=(db.prepare('SELECT MIN(captured_at) at FROM account_stats WHERE captured_at>?').get(now) as {at:number|null}).at;
 const read=(db.prepare('SELECT MIN(captured_at) at FROM account_reads WHERE captured_at>?').get(now) as {at:number|null}).at;
 const upload=(db.prepare("SELECT MIN(captured_at) at FROM video_read_uploads WHERE captured_at>? AND state<>'complete'").get(now) as {at:number|null}).at;
 const flag=(db.prepare('SELECT MIN(captured_at) at FROM account_work_flags WHERE captured_at>?').get(now) as {at:number|null}).at;
 const publish=(db.prepare('SELECT MIN(published_at) at FROM account_stats WHERE published_at>?').get(now) as {at:number|null}).at;
 // Add only after the index has selected the first source timestamp, preserving
 // the old arithmetic (including fractional/negative source timestamps).
 const through=(db.prepare(`SELECT published_at+${30*DAY} at FROM account_stats WHERE published_at>=? ORDER BY published_at LIMIT 1`).get(now-30*DAY) as {at:number}|undefined)?.at;
 const detailNext=Math.min(capture??Infinity,flag??Infinity);
 return {next:Math.min(beijingDay(now)+DAY,detailNext,read??Infinity,upload??Infinity,publish??Infinity),through:through??Infinity,detailNext};
}
function stateFor(db:LedgerDatabase,now:number){
 if(db.inTransaction)return undefined;
 initialize(db);
 const revision=(db.prepare('SELECT value FROM company_read_revision').get() as {value:number}).value;
 const version=db.pragma('data_version',{simple:true}) as number;
 let state=states.get(db);
 if(!state||state.revision!==revision||state.version!==version||now<state.at){
  const values=new Map<string,Entry>();
  if(state&&state.revision!==revision){
   const changed=(db.prepare('SELECT name FROM company_read_inputs').all() as {name:string}[]).map(row=>row.name);
   if(state.version===version&&now>=state.at&&now<state.next&&now<=state.through){
    for(const [key,entry] of state.values)if(entry.inputs&&!changed.some(input=>entry.inputs!.has(input)))values.set(key,entry);
   }
   db.exec('DELETE FROM company_read_inputs');
  }
  state={revision,version,at:now,...boundary(db,now),values,ranking:new Map(),details:new Map()};states.set(db,state);
 }else if(now>=state.next||now>state.through){
  state.values.clear();
  state.ranking.clear();
  if(now>=state.detailNext)state.details.clear();
  Object.assign(state,boundary(db,now));
 }
 const dirty=db.prepare('SELECT account_id,input_table FROM company_read_accounts').all() as {account_id:string;input_table:string}[];
 if(dirty.length){
  for(const entries of [state.values,state.ranking])for(const [name,entry]of entries)
   if(dirty.some(row=>(!entry.inputs||entry.inputs.has(row.input_table))&&(!entry.accounts||entry.accounts.has(row.account_id))))entries.delete(name);
  for(const row of dirty)state.details.delete(row.account_id);
  Object.assign(state,boundary(db,now));db.exec('DELETE FROM company_read_accounts');
 }
 state.at=now;
 return state;
}

function cachedEntry<T>(entries:Map<string,Entry>,limit:number,key:string,now:number,calculate:()=>T,accountIds?:readonly string[],validUntil?:(value:T)=>number,inputs?:readonly string[]):T{
 const entry=entries.get(key);
 if(entry){const value=entry.value as T;if(!validUntil||now<validUntil(value))return value;entries.delete(key);}
 const value=calculate();
 if(entries.size>=limit)entries.delete(entries.keys().next().value!);
 entries.set(key,{value,...(accountIds?{accounts:new Set(accountIds)}:{}),...(inputs?{inputs:new Set(inputs)}:{})});
 return value;
}

/** Cache derived company data, with permissions and signed URLs applied by callers.
 * Cross-connection commits are detected by SQLite data_version.
 * Transaction reads bypass the cache so rollback cannot publish uncommitted data.
 */
export function companyRead<T>(db:LedgerDatabase,key:string,now:number,calculate:()=>T,accountIds?:readonly string[],validUntil?:(value:T)=>number,inputs?:readonly string[]):T{
 const state=stateFor(db,now);
 return state?cachedEntry(state.values,32,key,now,calculate,accountIds,validUntil,inputs):calculate();
}

// One short summary per talent. Full page entries have a much smaller limit;
// sharing it would evict the remaining summaries while reading a large roster.
export function companyTalentPartition<T>(db:LedgerDatabase,key:string,now:number,calculate:()=>T,accountIds:readonly string[]):T{
 const state=stateFor(db,now);
 return state?cachedEntry(state.ranking,256,key,now,calculate,accountIds):calculate();
}

// Detail inputs are shared across scopes and independent of the 30-day display
// window. Refresh the changed account and reuse the rest on the next calculation.
export function companyAccountDetails<T>(db:LedgerDatabase,now:number,ids:readonly string[],read:(id:string)=>T[]):T[]{
 const state=stateFor(db,now),rows:T[]=[];
 for(const id of ids){
  let value=state?.details.get(id) as T[]|undefined;
  if(!value){
   value=read(id);
   if(state){
    if(state.details.size>=256)state.details.delete(state.details.keys().next().value!);
    state.details.set(id,value);
   }
  }
  for(const row of value)rows.push(row);
 }
 return rows;
}
