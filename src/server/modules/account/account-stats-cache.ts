import type {LedgerDatabase} from '../../db.js';
import {selectAccountStatReadHeads} from '../../utils/account-stat-read-heads.js';
import {workspaceScopeVersions} from '../workspace/workspace-revisions.js';

type NumericStat={id:string;account_id:string;external_id:string;video_id:string|null;published_at:number;captured_at:number;plays:number;yesterday_plays:number|null;shares:number;likes:number};
type State={version:number;at:number;next?:number;refreshNext:boolean;latest:Map<string,NumericStat[]>;counts:Map<string,Map<number,number>>};
const states=new WeakMap<LedgerDatabase,State>(),initialized=new WeakSet<LedgerDatabase>();
type ReaderState={at:number;next:number;latest:Map<string,{revision:number;rows:NumericStat[]}>};
const readers=new WeakMap<LedgerDatabase,ReaderState>();
const selectLatest=selectAccountStatReadHeads(['id','account_id','external_id','video_id','published_at','captured_at','plays','yesterday_plays','shares','likes']);
const numericReaders=new WeakMap<LedgerDatabase,ReturnType<LedgerDatabase['prepare']>>();
function readNumeric(db:LedgerDatabase,account:string,now:number){
  let reader=numericReaders.get(db);
  if(!reader){reader=db.prepare(selectLatest);numericReaders.set(db,reader);}
  return reader.all({account,now}) as NumericStat[];
}
const nextCapture=(db:LedgerDatabase,now:number)=>
  (db.prepare('SELECT MIN(captured_at) at FROM account_stats WHERE captured_at>?').get(now) as {at:number|null}).at??Infinity;
function stateFor(db:LedgerDatabase){
  // An uncommitted value must never survive a rollback (including revision reuse).
  if(db.inTransaction)return undefined;
  if(!initialized.has(db)){
    // Do not rely on OR IGNORE inside foreign-key cascade programs.
    const mark=(row:string)=>`INSERT INTO account_stats_dirty SELECT ${row}.account_id WHERE NOT EXISTS(SELECT 1 FROM account_stats_dirty WHERE account_id=${row}.account_id);`;
    db.exec(`CREATE TEMP TABLE account_stats_dirty(account_id TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TEMP TRIGGER account_stats_dirty_replace BEFORE INSERT ON main.account_stats BEGIN INSERT INTO account_stats_dirty SELECT previous.account_id FROM main.account_stats previous WHERE previous.id=NEW.id AND NOT EXISTS(SELECT 1 FROM account_stats_dirty dirty WHERE dirty.account_id=previous.account_id); END;
      CREATE TEMP TRIGGER account_stats_dirty_insert AFTER INSERT ON main.account_stats BEGIN ${mark('NEW')} END;
      CREATE TEMP TRIGGER account_stats_dirty_delete AFTER DELETE ON main.account_stats BEGIN ${mark('OLD')} END;
      CREATE TEMP TRIGGER account_stats_dirty_update AFTER UPDATE ON main.account_stats BEGIN ${mark('OLD')}${mark('NEW')} END;`);
    initialized.add(db);
  }
  const version=db.pragma('data_version',{simple:true}) as number;
  let state=states.get(db);
  if(!state||state.version!==version){state={version,at:-Infinity,refreshNext:true,latest:new Map(),counts:new Map()};states.set(db,state);}
  const dirty=db.prepare('SELECT account_id FROM account_stats_dirty').all() as {account_id:string}[];
  if(dirty.length){for(const row of dirty){state.latest.delete(row.account_id);state.counts.delete(row.account_id);}state.refreshNext=true;db.exec('DELETE FROM account_stats_dirty');}
  return state;
}
/** Numeric inputs only; ownership, names, media and actor grants stay in their callers.
 * Same-connection writes invalidate affected accounts. Other connections invalidate
 * all inputs via data_version. Future captures and clock rollback are exact fences.
 */
export function latestAccountStats(db:LedgerDatabase,now:number,accountIds:readonly string[]):NumericStat[]{
  // SQLite's BINARY TEXT order is UTF-8 byte order, including non-BMP IDs.
  const ordered=[...new Set(accountIds)].sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
  if(db.readonly){
    let reader=readers.get(db);
    if(!reader||now<reader.at||now>=reader.next){
      reader={at:now,next:Infinity,latest:new Map()};
      readers.set(db,reader);
    }
    reader.at=now;
    reader.next=nextCapture(db,now);
    const versions=workspaceScopeVersions(db,'data',ordered);
    const rows:NumericStat[]=[];
    for(const [i,id] of ordered.entries()){
      const cached=reader.latest.get(id);
      const value=cached&&cached.revision===versions[i]?cached.rows:
        readNumeric(db,id,now);
      if(value!==cached?.rows){
        if(reader.latest.size>=512)reader.latest.delete(reader.latest.keys().next().value!);
        reader.latest.set(id,{revision:versions[i],rows:value});
      }
      for(const row of value)rows.push(row);
    }
    return rows;
  }
  const state=stateFor(db);
  if(state){
    if(now<state.at||state.next!==undefined&&now>=state.next){state.latest.clear();state.next=undefined;}
    if(state.next===undefined||state.refreshNext){state.next=nextCapture(db,now);state.refreshNext=false;}
    state.at=now;
  }
  const rows:NumericStat[]=[];
  for(const id of ordered){
    let value=state?.latest.get(id);
    if(!value){value=readNumeric(db,id,now);state?.latest.set(id,value);}
    for(const row of value)rows.push(row);
  }
  return rows;
}
export function accountWorkCounts(db:LedgerDatabase){
  const state=stateFor(db);
  return (accountId:string,demo:number)=>{
    let counts=state?.counts.get(accountId),value=counts?.get(demo);
    if(value===undefined){
      value=(db.prepare('SELECT COUNT(DISTINCT external_id) n FROM account_stats WHERE account_id=? AND demo=?').get(accountId,demo) as {n:number}).n;
      if(state){if(!counts){counts=new Map();state.counts.set(accountId,counts);}counts.set(demo,value);}
    }
    return value;
  };
}
