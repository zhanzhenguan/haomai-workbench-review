import {randomUUID} from 'node:crypto';
import {ApiError,DAY,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {isTeamLead,isTeamMember} from '../../auth/team-access.js';
import {isAccountUser,mergedAccountIds} from '../../auth/account-identity.js';
import {manageIssues} from '../library/library-manage-issues.js';
import {qihaoBeijingDay,qihaoScheduleMode,type QihaoPageData,type QihaoPreparation,type QihaoPublication} from '../../../shared/core/qihao.js';

type Settings = {
  group_id:string;fan_gate:number;cooldown_days:number;repeat_days:number;sample_days:number;top_fraction:number;bottom_fraction:number;
  bottom_accounts:number;stuck_min:number;stuck_rate:number;violation_days:number;morning:string;evening:string;
  schedule_at:string;made_daily_limit:number;
};
type Account = {
  id:string;user_id:string;group_id:string;talent_id:string;demo:number;name:string;talent:string;
  avatar_key:string|null;auto_publish:number|null;enabled:number|null;fans:number|null;weekAgo:number|null;cart:number;
};
type Source = {
  id:string;workKey:string;title:string;description:string;coverUrl:string;likes:number|null;createdAt:number;insertionOrder:number;addedBy:string;
  madeBy:string|null;madeVideoId:string|null;fileSource:number;objectKey:string|null;status:'downloading'|'ready'|'failed';reason:string;excluded:boolean;good:boolean;bad:boolean;
  width:number|null;height:number|null;videoKbps:number|null;
};
export type QihaoMadeReport = {
  id:string;talentId:string;status:'made'|'skipped'|'failed';message:string;
  candidateId?:string;kind?:'benchmark'|'ours';videoId?:string;stop?:string;
};
type Slot = {
  id:string;group_id:string;talent_id:string;account_id:string;source_id:string;source_key:string;day:number;period:0|1;scheduled_at:number;
  status:'planned'|'missed'|'published';published_at:number|null;external_id:string|null;is_repeat:0|1;
};
const accountSql = `
SELECT a.id,a.user_id,a.group_id,a.talent_id,a.demo,a.name,t.name talent,COALESCE(o.avatar_key,o.thumb_key) avatar_key,
 qa.enabled,qa.auto_publish,
 (SELECT fans FROM account_reads WHERE account_id=a.id AND demo=a.demo AND result='ok' AND fans IS NOT NULL AND captured_at<=? ORDER BY captured_at DESC LIMIT 1) fans,
 (SELECT fans FROM account_reads WHERE account_id=a.id AND demo=a.demo AND result='ok' AND fans IS NOT NULL AND captured_at<=? ORDER BY captured_at DESC LIMIT 1) weekAgo,
 (EXISTS(SELECT 1 FROM publish_items p WHERE p.account_id=a.id AND p.demo=a.demo AND p.result IN ('published','scheduled') AND trim(p.product_link)<>'')
 OR EXISTS(SELECT 1 FROM account_stats s WHERE s.account_id=a.id AND s.demo=a.demo AND json_extract(s.extra_json,'$.product.id') IS NOT NULL)) cart
FROM accounts a JOIN library_talents t ON t.id=a.talent_id AND t.deleted_at IS NULL
 JOIN users u ON a.user_id=u.id AND u.status='active' AND u.demo=a.demo
 LEFT JOIN library_outfits o ON o.id=t.default_outfit_id AND o.deleted_at IS NULL
 LEFT JOIN qihao_accounts qa ON qa.account_id=a.id AND qa.group_id=a.group_id AND qa.talent_id=a.talent_id
WHERE a.retired_at IS NULL AND a.group_id IS NOT NULL`;
const key = (a:Pick<Account,'group_id'|'talent_id'>) => a.group_id+':'+a.talent_id;
function groupBy<T>(rows:T[],id:(row:T)=>string){
  const groups=new Map<string,T[]>();
  for(const row of rows){const k=id(row);const group=groups.get(k);if(group)group.push(row);else groups.set(k,[row]);}
  return groups;
}
function readAccounts(db:LedgerDatabase,now:number,group?:string,demo?:number){
  return db.prepare(accountSql+(group?' AND a.group_id=?':'')+(demo===undefined?'':' AND a.demo=?')+' ORDER BY t.name,a.id')
    .all(now,now-7*DAY,...(group?[group]:[]),...(demo===undefined?[]:[demo])) as Account[];
}
function settings(db:LedgerDatabase,group:string){
  return db.prepare('SELECT * FROM qihao_settings WHERE group_id=?').get(group) as Settings;
}
export function assertQihaoViewer(actor:UserRow){
  if(actor.status!=='active'||(actor.role!=='admin'&&actor.role!=='leader'&&!isTeamLead(actor)))throw new ApiError(403,'FORBIDDEN','只有管理员、组长和小组长能看起号');
}
function visible(db:LedgerDatabase,actor:UserRow,now:number){
  assertQihaoViewer(actor);
  const rows=readAccounts(db,now,actor.role==='admin'?undefined:actor.group_id||'',actor.demo);
  if(actor.role==='admin')return rows;
  if(actor.role==='leader')return rows.filter(a=>a.group_id===actor.group_id);
  const owners=new Map((db.prepare('SELECT * FROM users WHERE group_id=? AND demo=?').all(actor.group_id,actor.demo) as UserRow[]).map(u=>[u.id,u]));
  return rows.filter(a=>a.user_id===actor.id||isTeamMember(actor,owners.get(a.user_id)));
}
const growth = (a:Account) => a.fans===null||a.weekAgo===null?null:a.fans-a.weekAgo;
const stuck = (a:Account,c:Settings) => a.weekAgo!==null&&growth(a)!==null&&growth(a)!<Math.max(c.stuck_min,a.weekAgo*c.stuck_rate);
const graduated = (a:Account,c:Settings) => a.fans!==null&&a.fans>=c.fan_gate;
const enabled = (a:Account,c:Settings) => a.enabled===null?!a.cart&&a.fans!==null&&!graduated(a,c):a.enabled===1;
export const qihaoTime = (day:number,time:string) => {
  const [h,m]=time.split(':').map(Number);
  return day+(h*60+m)*60_000;
};
function violationUntil(db:LedgerDatabase,accounts:Account[],now:number){
  const result=new Map<string,number>();
  for(const [demo,rows] of groupBy(accounts,a=>String(a.demo))){
    const ids=rows.map(a=>a.id);
    const issues=manageIssues(db,Number(demo),ids,now);
    for(const [id,at] of issues.lastViolationAt)result.set(id,at);
  }
  return result;
}
const pauseDays = (a:Account,c:Settings,violations:Map<string,number>,now:number) =>
  Math.max(0,Math.ceil(((violations.get(a.id)??-Infinity)+c.violation_days*DAY-now)/DAY));
function sourceRows(db:LedgerDatabase,a:Account,c:Settings):Source[]{
  const rows=db.prepare(`
    SELECT id,platform||':'||COALESCE(dedup_key,id) workKey,title,caption description,
      CASE WHEN cover_key IS NULL THEN '' ELSE '/api/qihao/sources/'||id||'/cover' END coverUrl,likes,created_at createdAt,rowid insertionOrder,added_by addedBy,
      NULL madeBy,NULL madeVideoId,(platform='file' OR likes IS NULL) fileSource,object_key objectKey,status,reason,width,height,video_kbps videoKbps
    FROM qihao_sources WHERE demo=? AND group_id=? AND talent_id=?
    UNION ALL
    SELECT m.video_id,'made:'||m.video_id,COALESCE(NULLIF(substr(v.copy,1,100),''),'流量视频'),v.copy,COALESCE(v.cover_path,''),
      NULL,m.created_at,m.rowid,m.user_id,m.user_id,m.video_id,0,NULL,'ready','',NULL,NULL,NULL
    FROM qihao_made m JOIN videos v ON v.id=m.video_id
      JOIN users u ON u.id=m.user_id AND u.status='active' AND u.group_id=m.group_id
    WHERE m.group_id=? AND m.talent_id=? AND v.status IN ('ready','published') AND v.merged_into_video_id IS NULL
  `).all(a.demo,a.group_id,a.talent_id,a.group_id,a.talent_id) as Omit<Source,'excluded'|'good'|'bad'>[];
  const flags=new Set((db.prepare('SELECT source_id,source_key FROM qihao_source_flags WHERE group_id=? AND talent_id=? AND excluded=1')
    .all(a.group_id,a.talent_id) as {source_id:string;source_key:string}[]).flatMap(f=>[f.source_id,f.source_key]));
  const ranks=new Map((db.prepare('SELECT source_id,MAX(good) good,COUNT(DISTINCT CASE WHEN bad=1 THEN COALESCE(am.new_id,r.account_id) END) bad FROM qihao_ranks r LEFT JOIN account_merges am ON am.old_id=r.account_id WHERE group_id=? GROUP BY source_id')
    .all(a.group_id) as {source_id:string;good:number;bad:number}[]).map(r=>[r.source_id,r]));
  return rows.map(s=>({...s,excluded:flags.has(s.id)||flags.has(s.workKey),good:!!ranks.get(s.id)?.good,bad:(ranks.get(s.id)?.bad??0)>=c.bottom_accounts}));
}

const sourceOrder = (seen:Set<string>) => (x:Source,y:Source) =>
  Number(y.good)-Number(x.good)||Number(!!x.fileSource)-Number(!!y.fileSource)||
  Number(seen.has(x.workKey))-Number(seen.has(y.workKey))||(y.likes??-1)-(x.likes??-1)||x.createdAt-y.createdAt||x.insertionOrder-y.insertionOrder||x.id.localeCompare(y.id);
function publishedHistory(db:LedgerDatabase,sources:Source[],day:number,firstDay=day){
  const keys=new Map(sources.map(s=>[s.id,s.workKey]));
  if(!keys.size)return new Map<string,Slot[]>();
  const works=JSON.stringify([...new Set(keys.values())]),ids=JSON.stringify([...keys.keys()]);
  const rows=db.prepare(`
    SELECT * FROM qihao_slots WHERE status='published' AND source_key<>'' AND source_key IN (SELECT value FROM json_each(?))
    UNION ALL SELECT * FROM qihao_slots WHERE status='published' AND source_key='' AND source_id IN (SELECT value FROM json_each(?))
    UNION ALL SELECT * FROM qihao_slots WHERE day BETWEEN ? AND ? AND status='planned'
      AND (source_key IN (SELECT value FROM json_each(?)) OR (source_key='' AND source_id IN (SELECT value FROM json_each(?))))
    ORDER BY published_at DESC
  `).all(works,ids,firstDay,day,works,ids) as Slot[];
  return groupBy(rows,r=>r.source_key||keys.get(r.source_id)!);
}
function latestPublication(history:Slot[]){
  return history.find(r=>r.status==='published')?.published_at??null;
}
const openPublishItem = "p.result IN ('pending','scheduled','published','uncertain') OR (p.result='failed' AND p.not_started=0)";
function openQihaoAttempts(db:LedgerDatabase){
  return db.prepare(`SELECT s.* FROM qihao_slots s WHERE s.status<>'published'
    AND EXISTS(SELECT 1 FROM publish_items p WHERE p.qihao_slot_id=s.id AND (${openPublishItem}))`).all() as Slot[];
}
function addHistory(history:Map<string,Slot[]>,work:string,slot:Slot){
  const slots=history.get(work);
  if(slots)slots.push(slot);else history.set(work,[slot]);
}
export function reconcileQihao(db:LedgerDatabase,now:number){
  db.prepare(`
    UPDATE qihao_slots AS s SET (status,published_at,external_id)=(
      SELECT 'published',p.published_at,p.external_id FROM publish_items p WHERE p.qihao_slot_id=s.id
      AND p.result='published' AND p.external_id IS NOT NULL AND p.published_at<=? ORDER BY p.published_at LIMIT 1
    ) WHERE s.status<>'published' AND EXISTS(SELECT 1 FROM publish_items p WHERE p.qihao_slot_id=s.id
      AND p.result='published' AND p.external_id IS NOT NULL AND p.published_at<=?)`).run(now,now);
  db.prepare("UPDATE qihao_slots SET status='missed' WHERE status='planned' AND day<?").run(qihaoBeijingDay(now));
}
function qihaoPlaySample(age:string,useIndex:boolean){
  return `(SELECT a.plays FROM account_stats a ${useIndex?'INDEXED BY manage_stats_age_work':''}
    WHERE a.account_id=COALESCE(am.new_id,s.account_id) AND a.external_id=s.external_id
      AND a.demo=g.demo AND a.published_at=s.published_at
      ${useIndex?'AND a.captured_at BETWEEN a.published_at+86400000 AND a.published_at+259200000':''}
      AND a.captured_at BETWEEN s.published_at+MAX(0,${age}-${DAY}) AND s.published_at+${age}
      AND a.plays IS NOT NULL ORDER BY a.captured_at DESC LIMIT 1)`;
}
export function rankQihao(db:LedgerDatabase,c:Settings,now:number){
  const age=c.sample_days*DAY;
  const rows=db.prepare(`
    SELECT COALESCE(am.new_id,s.account_id) account_id,s.source_id,s.id,${qihaoPlaySample(String(age),c.sample_days===3)} plays
    FROM qihao_slots s JOIN groups g ON g.id=s.group_id LEFT JOIN account_merges am ON am.old_id=s.account_id
    WHERE s.group_id=? AND s.status='published' AND s.published_at BETWEEN ? AND ?
  `).all(c.group_id,now-14*DAY,now-age) as {account_id:string;source_id:string;id:string;plays:number|null}[];
  const upsert=db.prepare(`INSERT INTO qihao_ranks VALUES(?,?,?,?,?)
    ON CONFLICT(group_id,source_id,account_id) DO UPDATE SET good=MAX(good,excluded.good),bad=MAX(bad,excluded.bad)`);
  for(const [id,films] of groupBy(rows.filter(r=>r.plays!==null),r=>r.account_id)){
    films.sort((a,b)=>b.plays!-a.plays!||a.id.localeCompare(b.id));
    const top=Math.ceil(films.length*c.top_fraction),bottom=Math.min(films.length-top,Math.ceil(films.length*c.bottom_fraction));
    for(const [i,f] of films.entries())
      upsert.run(c.group_id,f.source_id,id,Number(i<top),Number(i>=films.length-bottom));
  }
}
function sourceUse(c:Settings,s:Source,history:Slot[],aliases:Set<string>,reserved:Set<string>,now:number,day:number){
  if(s.excluded||s.bad||s.status!=='ready'||(!s.madeBy&&!s.objectKey)||s.reason)return null;
  let repeat=false;
  for(const row of history){
    // A scheduled or uncertain attempt remains reserved until it can be reconciled.
    if(row.day===day||row.status==='planned'||reserved.has(row.id))return null;
    if(row.status!=='published')continue;
    const same=aliases.has(row.account_id),at=row.published_at;
    if(at===null){if(same)return null;continue;}
    if(qihaoBeijingDay(at)===day||at+(same?c.repeat_days:c.cooldown_days)*DAY>now)return null;
    repeat||=same;
  }
  return repeat?'repeat':'fresh';
}
function choosePeriod(db:LedgerDatabase,accounts:Account[],configs:Map<string,Settings>,sources:Map<string,Source[]>,
  history:Map<string,Slot[]>,aliases:Map<string,Set<string>>,reserved:Set<string>,now:number,day:number,allowRepeat:boolean){
  const candidates=new Map(accounts.map(a=>{
    const c=configs.get(a.group_id)!,fresh:Source[]=[],made:Source[]=[],repeat:Source[]=[];
    const preferMade=stuck(a,c),asOf=Math.max(day,now);
    for(const s of sources.get(key(a))!){
      const use=sourceUse(c,s,history.get(s.workKey)||[],aliases.get(a.id)!,reserved,asOf,day);
      if(!use||use==='repeat'&&!allowRepeat||s.madeBy&&!isAccountUser(db,a.id,s.madeBy))continue;
      if(use==='fresh')(s.madeBy&&preferMade?made:fresh).push(s);
      else repeat.push(s);
    }
    return [a.id,{fresh:[...made,...fresh],repeat}];
  }));
  const claimed=new Map<string,string>(),picked=new Map<string,{source:Source;repeat:boolean}>();
  function pick(accountId:string,source:Source,repeat=false){
    claimed.set(source.workKey,accountId);
    picked.set(accountId,{source,repeat});
  }
  function pickFresh(accountId:string,visited:Set<string>):boolean{
    const {fresh}=candidates.get(accountId)!;
    const free=fresh.find(s=>!claimed.has(s.workKey));
    if(free){pick(accountId,free);return true;}
    // Preserve the normal order unless moving an assignment lets another account take a fresh film.
    for(const s of fresh){
      const owner=claimed.get(s.workKey)!;
      if(owner===accountId||visited.has(s.workKey))continue;
      visited.add(s.workKey);
      if(pickFresh(owner,visited)){pick(accountId,s);return true;}
    }
    return false;
  }
  for(const a of accounts)pickFresh(a.id,new Set());
  for(const a of accounts){
    if(picked.has(a.id))continue;
    const source=candidates.get(a.id)!.repeat.find(s=>!claimed.has(s.workKey));
    if(source)pick(a.id,source,true);
  }
  return picked;
}
function newQihaoSlot(a:Account,s:Source,day:number,period:0|1,scheduledAt:number,repeat:boolean):Slot{
  return {id:randomUUID(),group_id:a.group_id,talent_id:a.talent_id,account_id:a.id,source_id:s.id,source_key:s.workKey,
    day,period,scheduled_at:scheduledAt,status:'planned',published_at:null,external_id:null,is_repeat:repeat?1:0};
}
function allocateQihao(db:LedgerDatabase,accounts:Account[],now:number,day:number,forecast?:Slot[]){
  const configs=new Map([...new Set(accounts.map(a=>a.group_id))].map(id=>[id,settings(db,id)]));
  const talents=groupBy(accounts,key);
  const sources=new Map([...talents].map(([id,rows])=>[id,sourceRows(db,rows[0],configs.get(rows[0].group_id)!)]));
  const allSources=[...sources.values()].flat(),keys=new Map(allSources.map(s=>[s.id,s.workKey]));
  const history=publishedHistory(db,allSources,day,qihaoBeijingDay(now));
  for(const slot of forecast||[]){const previous=history.get(slot.source_key)||[];previous.unshift(slot);history.set(slot.source_key,previous);}
  // Previous days with unresolved publishing may still turn into a publication.
  const unresolved=openQihaoAttempts(db),reserved=new Set(unresolved.map(r=>r.id));
  for(const r of unresolved){
    const work=r.source_key||keys.get(r.source_id);
    if(work&&!(history.get(work)||[]).some(slot=>slot.id===r.id))addHistory(history,work,r);
  }
  const seen=new Set([...history].filter(([,slots])=>latestPublication(slots)!==null).map(([id])=>id));
  const occupied=new Set((db.prepare('SELECT account_id,period FROM qihao_slots WHERE day=?').all(day) as Pick<Slot,'account_id'|'period'>[]).map(s=>s.account_id+':'+s.period));
  const violations=violationUntil(db,accounts,now);
  const insert=db.prepare('INSERT INTO qihao_slots(id,group_id,talent_id,account_id,source_id,source_key,day,period,scheduled_at,is_repeat) VALUES(?,?,?,?,?,?,?,?,?,?)');
  const deficits=new Map<string,number>();
  for(const list of sources.values())list.sort(sourceOrder(seen));
  const eligible=accounts.filter(a=>{
    const c=configs.get(a.group_id)!;
    return enabled(a,c)&&!graduated(a,c)&&pauseDays(a,c,violations,day>now?day:now)===0;
  });
  const aliases=new Map(eligible.map(a=>[a.id,new Set([a.id,...mergedAccountIds(db,a.id)])]));
  // Give each eligible account a morning slot before filling evening slots.
  for(const period of [0,1] as const){
    const available=eligible.filter(a=>!occupied.has(a.id+':'+period));
    const assignments=choosePeriod(db,available,configs,sources,history,aliases,reserved,now,day,!forecast);
    for(const a of available){
      const chosen=assignments.get(a.id);
      if(!chosen){deficits.set(key(a),(deficits.get(key(a))||0)+1);continue;}
      const c=configs.get(a.group_id)!,time=qihaoTime(day,period===0?c.morning:c.evening),{source:s,repeat}=chosen;
      const slot=newQihaoSlot(a,s,day,period,time,repeat);
      if(!forecast){
        insert.run(slot.id,a.group_id,a.talent_id,a.id,s.id,s.workKey,day,period,time,slot.is_repeat);
        if(a.enabled===null){chooseAccount(db,a,true);a.enabled=1;}
      }
      addHistory(history,s.workKey,slot);
      if(forecast)forecast.push({...slot,status:'published',published_at:time});
    }
  }
  return deficits;
}
export function planQihao(db:LedgerDatabase,now:number,groups?:Set<string>){
  invalidateQihaoStock(db,groups);
  db.transaction(()=>{
    reconcileQihao(db,now);
    removeUnusedSlots(db,now);
    const accounts=readAccounts(db,now).filter(a=>!groups||groups.has(a.group_id));
    for(const group of new Set(accounts.map(a=>a.group_id)))rankQihao(db,settings(db,group),now);
    const day=qihaoBeijingDay(now);
    const deficits=allocateQihao(db,accounts,now,day);
    // A new account or better source can claim today's slot after tomorrow was planned.
    db.prepare(`DELETE FROM qihao_slots AS later WHERE later.day=? AND later.status='planned'
      AND EXISTS(SELECT 1 FROM qihao_slots today WHERE today.day=? AND today.source_key=later.source_key AND today.source_key<>'')
      AND NOT EXISTS(SELECT 1 FROM publish_items WHERE qihao_slot_id=later.id)`).run(day+DAY,day);
    allocateQihao(db,accounts,now,day+DAY);
    return deficits;
  }).immediate();
}
export function scheduleQihao(db:LedgerDatabase,log:{error:(e:unknown,message:string)=>unknown}){
  let timer:ReturnType<typeof setTimeout>,closed=false;
  const planned=new Map<string,number>();
  function tick(){
    const now=Date.now(),day=qihaoBeijingDay(now);
    let next=day+DAY;
    try{
      const configs=db.prepare('SELECT * FROM qihao_settings').all() as Settings[];
      const due=new Set(configs.filter(c=>planned.get(c.group_id)!==day&&qihaoTime(day,c.schedule_at)<=now).map(c=>c.group_id));
      if(due.size){
        planQihao(db,now,due);
        for(const id of due)planned.set(id,day);
      }
      for(const c of configs){const at=qihaoTime(day,c.schedule_at);if(at>now)next=Math.min(next,at);}
    }catch(e){log.error(e,'起号排片失败');next=now+60_000;}
    if(!closed){timer=setTimeout(tick,Math.max(0,next-Date.now()));timer.unref();}
  }
  timer=setTimeout(tick,0);timer.unref();
  return ()=>{closed=true;clearTimeout(timer);};
}

type StockEstimate={freshDaysLeft:number;firstShortAccount:string|null};
type StockCache={day:number;talents:Map<string,{input:string;estimate:StockEstimate}>};
const stockCaches=new WeakMap<LedgerDatabase,Map<string,StockCache>>();
export function invalidateQihaoStock(db:LedgerDatabase,groups?:Set<string>){
  const cache=stockCaches.get(db);
  if(!groups){cache?.clear();return;}
  for(const group of groups)cache?.delete(group);
}

function freshDaysLeft(db:LedgerDatabase,accounts:Account[],sources:Source[],history:Map<string,Slot[]>,unresolved:Slot[],
  aliases:Map<string,Set<string>>,violations:Map<string,number>,c:Settings,now:number,day:number):StockEstimate{
  if(!accounts.length)return {freshDaysLeft:0,firstShortAccount:null};
  const ordered=sources.filter(s=>!s.excluded&&!s.bad&&s.status==='ready'&&(s.madeBy||s.objectKey)&&!s.reason);
  const bySource=new Map(ordered.map(source=>[source.id,source.workKey]));
  const works=new Set(bySource.values()),activeHistory=[...history].filter(([work])=>works.has(work));
  const reservedSlots=unresolved.flatMap(row=>{
    const work=bySource.get(row.source_id)||row.source_key;
    return works.has(work)?[{work,row}]:[];
  });
  let groups=stockCaches.get(db);
  if(!groups)stockCaches.set(db,groups=new Map());
  let cache=groups.get(c.group_id);
  if(cache?.day!==day)groups.set(c.group_id,cache={day,talents:new Map()});
  const talentId=accounts[0].talent_id;
  // Locally made films still depend on the account's live sharing permissions.
  const input=ordered.some(s=>s.madeBy)?null:JSON.stringify([
    [c.cooldown_days,c.repeat_days,c.violation_days,c.morning,c.evening],
    accounts.map(a=>[a.id,a.name,stuck(a,c),violations.get(a.id),[...aliases.get(a.id)!]]),
    ordered.map(s=>[s.id,s.workKey,s.good,s.fileSource,s.likes,s.createdAt,s.insertionOrder]),
    activeHistory.map(([work,slots])=>[work,slots.map(s=>[s.id,s.account_id,s.status,s.day,s.scheduled_at,s.published_at])]),
    reservedSlots.map(({row})=>row.id),
  ]);
  const cached=cache.talents.get(talentId);
  if(input!==null&&cached?.input===input)return cached.estimate;
  function record(estimate:StockEstimate){
    if(input!==null)cache!.talents.set(talentId,{input,estimate});
    return estimate;
  }
  const reserved=new Set(reservedSlots.map(({row})=>row.id));
  const projected=new Map(activeHistory.map(([work,rows])=>[work,rows.map(row=>
    row.status==='planned'&&!reserved.has(row.id)?{...row,status:'published' as const,published_at:Math.max(now,row.scheduled_at)}:row
  )]));
  for(const {row,work} of reservedSlots){
    if(!(projected.get(work)||[]).some(slot=>slot.id===row.id))addHistory(projected,work,row);
  }
  const seen=new Set([...projected].filter(([,rows])=>rows.some(row=>row.status==='published')).map(([work])=>work));
  const configs=new Map([[c.group_id,c]]),stock=new Map([[key(accounts[0]),ordered]]);
  let days=0;
  // Start tomorrow, assuming today's assigned slots go out. Only full days with unused films count.
  for(let date=day+DAY;date<=day+14*DAY;date+=DAY){
    const active=accounts.filter(a=>pauseDays(a,c,violations,date)===0);
    if(!active.length)continue;
    ordered.sort(sourceOrder(seen));
    for(const period of [0,1] as const){
      const assignments=choosePeriod(db,active,configs,stock,projected,aliases,reserved,now,date,false);
      const short=active.find(a=>!assignments.has(a.id));
      if(short)return record({freshDaysLeft:days,firstShortAccount:short.name});
      const time=qihaoTime(date,period===0?c.morning:c.evening);
      for(const a of active){
        const slot=newQihaoSlot(a,assignments.get(a.id)!.source,date,period,time,false);
        addHistory(projected,slot.source_key,{...slot,status:'published',published_at:time});
        seen.add(slot.source_key);
      }
    }
    days++;
  }
  return record({freshDaysLeft:days,firstShortAccount:null});
}

export function qihaoPage(db:LedgerDatabase,actor:UserRow,now:number,photo:(key:string|null)=>string|null):QihaoPageData{
  const rows=visible(db,actor,now),day=qihaoBeijingDay(now),violations=violationUntil(db,rows,now);
  const groups=groupBy(rows,a=>a.group_id),groupIds=JSON.stringify([...groups.keys()]);
  const weekStart=day-(new Date(day+8*3_600_000).getUTCDay()+6)%7*DAY;
  const slots=groupBy(db.prepare(`
    SELECT s.*,p.result,p.message,p.published_at actual_at,p.scheduled_at platform_at
    FROM qihao_slots s LEFT JOIN publish_items p ON p.rowid=(
      SELECT rowid FROM publish_items WHERE qihao_slot_id=s.id
      ORDER BY CASE result WHEN 'published' THEN 0 WHEN 'scheduled' THEN 1 WHEN 'uncertain' THEN 2 ELSE 3 END,rowid DESC LIMIT 1
    ) WHERE s.day=? AND s.status<>'missed' AND s.group_id IN (SELECT value FROM json_each(?))
  `).all(day,groupIds) as (Slot&{result:string|null;message:string|null;actual_at:number|null;platform_at:number|null})[],r=>r.account_id);
  const today=groupBy([...slots.values()].flat(),key);
  const samples=new Map((db.prepare(`
    SELECT s.id,CASE WHEN c.sample_days=3 THEN ${qihaoPlaySample(String(3*DAY),true)}
      ELSE ${qihaoPlaySample('c.sample_days*'+DAY,false)} END plays
    FROM qihao_slots s JOIN groups g ON g.id=s.group_id
      JOIN qihao_settings c ON c.group_id=s.group_id LEFT JOIN account_merges am ON am.old_id=s.account_id
    WHERE s.group_id IN (SELECT value FROM json_each(?)) AND s.status='published' AND s.published_at<=?-c.sample_days*${DAY}
  `).all(groupIds,now) as {id:string;plays:number|null}[]).map(row=>[row.id,row.plays]));
  const userNames=new Map((db.prepare('SELECT id,name FROM users WHERE demo=?').all(actor.demo) as {id:string;name:string}[]).map(u=>[u.id,u.name]));
  const unresolved=openQihaoAttempts(db);
  const plays=db.prepare(`
    SELECT ROUND(AVG(s.plays)) average,MAX(s.plays) maximum FROM account_stat_heads h
    JOIN account_stats s ON s.id=CASE WHEN h.captured_at<=? THEN h.stat_id ELSE (
      SELECT id FROM account_stats x WHERE x.account_id=h.account_id AND x.external_id=h.external_id
      AND x.captured_at<=? ORDER BY captured_at DESC LIMIT 1
    ) END WHERE h.account_id=? AND s.demo=? AND s.published_at BETWEEN ? AND ?
  `);
  return {day,now,groups:[...groups].map(([id,accounts])=>{
    const c=settings(db,id);
    const talents=[...groupBy(accounts,a=>a.talent_id)].map(([talentId,talentAccounts])=>{
      const a=talentAccounts[0],sources=sourceRows(db,a,c),bySource=new Map(sources.map(s=>[s.id,s]));
      const history=publishedHistory(db,sources,day);
      const aliases=new Map(talentAccounts.map(a=>[a.id,new Set([a.id,...mergedAccountIds(db,a.id)])]));
      const canonical=new Map([...aliases].flatMap(([accountId,ids])=>[...ids].map(id=>[id,accountId] as const)));
      const active=talentAccounts.filter(a=>enabled(a,c)&&!graduated(a,c));
      const activeById=new Map(active.map(a=>[a.id,a]));
      const attempts=new Map((today.get(key(a))??[]).map(s=>[s.id,s]));
      const seen=new Set([...history].filter(([,slots])=>latestPublication(slots)!==null).map(([id])=>id));
      const sourceCards=sources.filter(s=>!s.excluded&&!s.bad).sort(sourceOrder(seen)).map(s=>{
        const records=history.get(s.workKey)||[],last=latestPublication(records);
        const restUntil=last===null?null:last+c.cooldown_days*DAY;
        const sentIds=new Set<string>();
        const publications=records.flatMap((row):QihaoPublication[]=>{
          const accountId=canonical.get(row.account_id)||row.account_id;
          const account=activeById.get(accountId);
          const attempt=attempts.get(row.id);
          const publishedAt=row.published_at??(attempt?.result==='published'?attempt.actual_at:null);
          if(publishedAt!==null)sentIds.add(accountId);
          if(!account||row.group_id!==id||row.talent_id!==talentId)return [];
          if(publishedAt===null&&(row.day!==day||row.source_id!==s.id||pauseDays(account,c,violations,now)>0))return [];
          return [{accountId,accountName:account.name,day:publishedAt===null?day:qihaoBeijingDay(publishedAt),
            period:row.period,isRepeat:row.is_repeat===1,
            status:publishedAt!==null?'published':attempt?.result==='scheduled'?'scheduled':'unpublished',
            publishedAt,scheduledAt:attempt?.result==='scheduled'?(attempt.platform_at??row.scheduled_at):null,
            plays:samples.get(row.id)??null,reading:publishedAt!==null&&now-publishedAt<c.sample_days*DAY}];
        });
        publications.sort((left,right)=>left.day-right.day||left.period-right.period||(left.publishedAt??0)-(right.publishedAt??0));
        return {id:s.id,coverUrl:s.coverUrl,likes:s.likes,good:s.good,createdAt:s.createdAt,title:s.title,
          width:s.width,height:s.height,videoKbps:s.videoKbps,addedBy:{id:s.addedBy,name:userNames.get(s.addedBy)||''},
          restUntil:restUntil!==null&&restUntil>now?restUntil:null,publications,
          unusedAccounts:active.filter(a=>!sentIds.has(a.id)).map(a=>({id:a.id,name:a.name})),
          status:s.madeBy?undefined:s.status==='downloading'&&now-s.createdAt>DAY?'failed':s.status,reason:s.reason||(s.status==='downloading'&&now-s.createdAt>DAY?'下载已中断，请重新加片':''),
          today:publications.some(r=>r.day===day),
          restDays:restUntil===null?0:Math.max(0,Math.ceil((restUntil-now)/DAY)),
          sent:active.filter(a=>sentIds.has(a.id)).map(a=>a.name)};
      });
      const accountCards=talentAccounts.map(a=>{
          const metrics=plays.get(now,now,a.id,a.demo,now-7*DAY,now) as {average:number|null;maximum:number|null};
          const violationDays=pauseDays(a,c,violations,now);
          const cells=(slots.get(a.id)||[]).filter(r=>r.group_id===id&&r.talent_id===talentId);
          const stopped=a.auto_publish===1&&!qihaoAutoAllowed(db,a.id,day);
          const pair=([0,1] as const).map(period=>{
            const slot=cells.find(r=>r.period===period),source=slot&&bySource.get(slot.source_id);
            if(!slot||!source||(slot.status!=='published'&&(violationDays>0||source.excluded||source.bad)))return null;
            const reason=slot.message||(stopped?'这个号今天已自动发失败两次':'');
            const publishState=slot.result==='scheduled'?'scheduled':slot.result==='uncertain'?'uncertain':
              stopped?'failed':slot.result==='failed'?(reason==='要扫码'?'login':'failed'):undefined;
            return {id:slot.id,sourceId:source.id,scheduledAt:publishState==='scheduled'?(slot.platform_at??slot.scheduled_at):slot.scheduled_at,
              published:slot.status==='published'||slot.result==='published',publishedAt:slot.published_at??slot.actual_at,
              coverUrl:source.coverUrl,likes:source.likes,publishState,reason,repeat:slot.is_repeat===1};
          }) as QihaoPageData['groups'][number]['talents'][number]['accounts'][number]['slots'];
          return {id:a.id,name:a.name,autoPublish:a.auto_publish===1,fans:a.fans,weekAgo:a.weekAgo,growth:growth(a),enabled:enabled(a,c),cart:!!a.cart,
            graduated:graduated(a,c),stuck:stuck(a,c),violationDays,slots:pair,...metrics};
      });
      const ready=sourceCards.filter(s=>s.status===undefined||s.status==='ready');
      return {id:talentId,name:a.talent,avatarUrl:photo(a.avatar_key),
        ...freshDaysLeft(db,active,sources,history,unresolved,aliases,violations,c,now,day),
        repeating:accountCards.some(a=>a.enabled&&!a.graduated&&a.slots.some(slot=>slot?.repeat)),
        libraryCount:ready.length,newThisWeek:ready.filter(s=>s.createdAt>=weekStart&&s.createdAt<=now).length,
        sources:sourceCards,unused:sources.length-sourceCards.length,accounts:accountCards};
    });
    return {id,gate:c.fan_gate,cooldownDays:c.cooldown_days,repeatDays:c.repeat_days,talents,
      sourceCount:talents.reduce((sum,t)=>sum+t.libraryCount,0),
      autoPublishCount:accounts.filter(a=>a.auto_publish===1&&enabled(a,c)&&!graduated(a,c)).length};
  })};
}
export function scopedTalent(db:LedgerDatabase,actor:UserRow,at:number,group:string,talent:string){
  const accounts=visible(db,actor,at).filter(a=>a.group_id===group&&a.talent_id===talent);
  if(!accounts.length)throw new ApiError(403,'QIHAO_SCOPE','不能修改这个达人的起号设置');
  return accounts;
}
function chooseAccount(db:LedgerDatabase,a:Account,on:boolean,auto=on&&a.auto_publish===1){
  db.prepare(`INSERT INTO qihao_accounts(account_id,group_id,talent_id,enabled,auto_publish) VALUES(?,?,?,?,?) ON CONFLICT(account_id)
    DO UPDATE SET group_id=excluded.group_id,talent_id=excluded.talent_id,enabled=excluded.enabled,auto_publish=excluded.auto_publish`)
    .run(a.id,a.group_id,a.talent_id,Number(on),Number(on&&auto));
}
function removeUnusedSlots(db:LedgerDatabase,at:number){
  db.prepare(`
    DELETE FROM qihao_slots AS s WHERE s.day IN (?,?) AND s.status='planned'
    AND NOT EXISTS(SELECT 1 FROM publish_items WHERE qihao_slot_id=s.id)
    AND (NOT EXISTS(SELECT 1 FROM accounts a WHERE a.id=s.account_id AND a.retired_at IS NULL AND a.group_id=s.group_id AND a.talent_id=s.talent_id)
      OR EXISTS(SELECT 1 FROM qihao_accounts q WHERE q.account_id=s.account_id AND q.group_id=s.group_id AND q.talent_id=s.talent_id AND q.enabled=0)
      OR EXISTS(SELECT 1 FROM qihao_source_flags f WHERE f.group_id=s.group_id AND f.talent_id=s.talent_id AND f.source_id=s.source_id AND f.excluded=1)
      OR (NOT EXISTS(SELECT 1 FROM qihao_sources q WHERE q.id=s.source_id)
        AND NOT EXISTS(SELECT 1 FROM qihao_made m WHERE m.video_id=s.source_id)))
  `).run(qihaoBeijingDay(at),qihaoBeijingDay(at)+DAY);
}
function accountPreps(db:LedgerDatabase,actor:UserRow,now:number,slotId?:string,includeTomorrow=false,signOriginal?:(key:string)=>string|null,autoOnly=false){
  const day=qihaoBeijingDay(now);
  const rows=readAccounts(db,now,undefined,actor.demo).filter(a=>isAccountUser(db,a.id,actor.id));
  const accounts=new Map(rows.map(a=>[a.id,a]));
  const violations=violationUntil(db,rows,now),sources=new Map<string,Map<string,Source>>(),configs=new Map<string,Settings>();
  const prepared=db.prepare(`SELECT s.video_id id FROM source_files s JOIN videos v ON v.id=s.video_id
    WHERE s.user_id=? AND json_extract(CASE WHEN json_valid(s.source_json) THEN s.source_json END,'$.qihao.slotId')=? AND v.status='ready'`);
  const pending=db.prepare('SELECT 1 FROM publish_items p WHERE p.qihao_slot_id=? AND ('+openPublishItem+') LIMIT 1');
  const slots=db.prepare("SELECT * FROM qihao_slots WHERE day BETWEEN ? AND ? AND status='planned'"+(slotId?' AND id=?':'')+" ORDER BY day,period,id")
    .all(day,day+(includeTomorrow?DAY:0),...(slotId?[slotId]:[])) as Slot[];
  return slots.flatMap(slot=>{
    const a=accounts.get(slot.account_id);
    if(!a||(autoOnly&&(a.user_id!==actor.id||a.auto_publish!==1||!qihaoAutoAllowed(db,a.id,day)))||a.group_id!==slot.group_id||a.talent_id!==slot.talent_id||pending.get(slot.id))return [];
    if(!configs.has(a.group_id))configs.set(a.group_id,settings(db,a.group_id));
    const c=configs.get(a.group_id)!;
    if(!enabled(a,c)||graduated(a,c)||pauseDays(a,c,violations,Math.max(now,slot.day))>0)return [];
    if(!sources.has(key(a)))sources.set(key(a),new Map(sourceRows(db,a,c).map(s=>[s.id,s])));
    const source=sources.get(key(a))!.get(slot.source_id);
    if(!source||source.bad||source.excluded||(source.status!=='ready'||(!source.madeBy&&!source.objectKey)||!!source.reason)||(source.madeBy&&source.madeBy!==actor.id))return [];
    const ready=prepared.get(actor.id,slot.id) as {id:string}|undefined;
    const originalUrl=source.objectKey&&signOriginal?.(source.objectKey);
    return [{id:slot.id,sourceId:source.id,accountId:a.id,day:slot.day,scheduledAt:slot.scheduled_at,coverUrl:source.coverUrl,
      ...(originalUrl?{originalUrl}:{}),
      title:source.title.slice(0,100),description:(source.description.trim()||source.title).slice(0,2000),
      madeVideoId:source.madeVideoId,videoId:ready?.id??null}] satisfies QihaoPreparation[];
  });
}
export function assertQihaoRegistration(db:LedgerDatabase,actor:UserRow,now:number,registration:{slotId:string;sourceId:string}){
  const slot=accountPreps(db,actor,now,registration.slotId,true).find(s=>s.sourceId===registration.sourceId);
  if(!slot)throw new ApiError(409,'QIHAO_SLOT','这条起号排片已变化，请重新打开发布页');
  return slot;
}
export function qihaoAutoAllowed(db:LedgerDatabase,accountId:string,day:number){
  return !db.prepare(`SELECT 1 FROM publish_items p JOIN qihao_slots s ON s.id=p.qihao_slot_id
    WHERE p.account_id=? AND s.day=? AND p.qihao_auto=1 AND p.result='failed' AND COALESCE(p.message,'')<>'要扫码'
    LIMIT 1 OFFSET 1`).get(accountId,day);
}
export function checkQihaoPublish(db:LedgerDatabase,actor:UserRow,now:number,item:{videoId:string;accountId:string;scheduledAt:number|null},auto=false){
  const source=db.prepare(`SELECT json_extract(source_json,'$.qihao.slotId') slotId,json_extract(source_json,'$.qihao.sourceId') sourceId
    FROM source_files WHERE video_id=? AND json_valid(source_json)`).get(item.videoId) as {slotId:string|null;sourceId:string}|undefined;
  if(!source?.slotId)return null;
  const slot=assertQihaoRegistration(db,actor,now,{slotId:source.slotId,sourceId:source.sourceId});
  if(slot.day!==qihaoBeijingDay(now)||slot.videoId!==item.videoId||slot.accountId!==item.accountId)throw new ApiError(409,'QIHAO_SLOT','起号片只能发给原来排到的号');
  if(auto&&(!db.prepare('SELECT 1 FROM qihao_accounts q JOIN accounts a ON a.id=q.account_id WHERE q.account_id=? AND a.user_id=? AND q.enabled=1 AND q.auto_publish=1').get(slot.accountId,actor.id)
    ||!qihaoAutoAllowed(db,slot.accountId,slot.day)))throw new ApiError(409,'QIHAO_AUTO_OFF','这个号这轮不自动发');
  item.scheduledAt=qihaoScheduleMode(slot.scheduledAt,now)==='sched'?slot.scheduledAt:null;
  return slot.id;
}
function madeGroup(db:LedgerDatabase,actor:UserRow,now:number,talentId:string){
  const group=actor.group_id;
  if(!group||!readAccounts(db,now,group,actor.demo).some(a=>a.talent_id===talentId&&isAccountUser(db,a.id,actor.id)))
    throw new ApiError(403,'QIHAO_MADE_SCOPE','只能给自己名下视频号的达人提交起号片信息');
  return group;
}
export function registerQihaoMade(db:LedgerDatabase,actor:UserRow,now:number,videoId:string,talentId:string){
  const group=madeGroup(db,actor,now,talentId);
  db.prepare('INSERT OR IGNORE INTO qihao_made VALUES(?,?,?,?,?)').run(videoId,group,talentId,actor.id,now);
}
export function recordQihaoMadeReport(db:LedgerDatabase,actor:UserRow,now:number,report:QihaoMadeReport){
  db.transaction(()=>{
    if(db.prepare('SELECT 1 FROM qihao_made_reports WHERE user_id=? AND report_id=?').get(actor.id,report.id))return;
    const group=madeGroup(db,actor,now,report.talentId);
    if(report.videoId&&!db.prepare('SELECT 1 FROM qihao_made WHERE video_id=? AND user_id=? AND group_id=? AND talent_id=?')
      .get(report.videoId,actor.id,group,report.talentId))
      throw new ApiError(403,'QIHAO_MADE_VIDEO','这条起号片和回报对不上');
    db.prepare('INSERT INTO qihao_made_reports(user_id,report_id,group_id,talent_id,payload_json,received_at) VALUES(?,?,?,?,?,?)')
      .run(actor.id,report.id,group,report.talentId,JSON.stringify(report),now);
    if(report.status==='made')planQihao(db,now,new Set([group]));
  }).immediate();
}


type TalentContext = {groupId:string;talentId:string};
export const qihaoPreparations=accountPreps;
export function updateQihaoTalent(db:LedgerDatabase,actor:UserRow,at:number,input:TalentContext&{selected:string[];autoPublish?:string[]}){
  db.transaction(()=>{
    const accounts=scopedTalent(db,actor,at,input.groupId,input.talentId),chosen=new Set(input.selected);
    if([...chosen].some(id=>!accounts.some(a=>a.id===id)))throw new ApiError(403,'QIHAO_SCOPE','不能选择不在管理范围内的号');
    const auto=input.autoPublish&&new Set(input.autoPublish);
    if(auto&&[...auto].some(id=>!chosen.has(id)))throw new ApiError(400,'QIHAO_AUTO_ACCOUNT','先勾选要起号的小号');
    for(const a of accounts)chooseAccount(db,a,chosen.has(a.id),auto?.has(a.id));
    planQihao(db,at,new Set([input.groupId]));
  }).immediate();
}
// The fan gate is one value per group: it also changes other 小组长 teams and the 组长's own accounts.
function assertQihaoGroupEditor(actor:UserRow,group:string){
  if(actor.role!=='admin'&&!(actor.role==='leader'&&actor.group_id===group))
    throw new ApiError(403,'QIHAO_GROUP_SCOPE','全组的带货门槛只有组长和管理员能改');
}
export function updateQihaoGate(db:LedgerDatabase,actor:UserRow,at:number,id:string,gate:number){
  db.transaction(()=>{
    assertQihaoGroupEditor(actor,id);
    const accounts=visible(db,actor,at).filter(a=>a.group_id===id);
    if(!accounts.length)throw new ApiError(403,'QIHAO_SCOPE','不能修改这个组的门槛');
    const previous=settings(db,id);
    for(const a of accounts)if(a.enabled===null&&enabled(a,previous))chooseAccount(db,a,true);
    db.prepare('UPDATE qihao_settings SET fan_gate=? WHERE group_id=?').run(gate,id);
    planQihao(db,at,new Set([id]));
  }).immediate();
}
export function excludeQihaoSource(db:LedgerDatabase,actor:UserRow,at:number,input:TalentContext&{sourceId:string}){
  db.transaction(()=>{
    const [a]=scopedTalent(db,actor,at,input.groupId,input.talentId);
    const source=sourceRows(db,a,settings(db,a.group_id)).find(s=>s.id===input.sourceId);
    if(!source)throw new ApiError(404,'QIHAO_SOURCE','这条片源已不存在');
    db.prepare('INSERT OR REPLACE INTO qihao_source_flags VALUES(?,?,?,?,1)').run(input.groupId,input.talentId,input.sourceId,source.workKey);
    planQihao(db,at,new Set([input.groupId]));
  }).immediate();
}
export function removeQihaoAccount(db:LedgerDatabase,actor:UserRow,at:number,id:string){
  db.transaction(()=>{
    const a=visible(db,actor,at).find(a=>a.id===id);
    if(!a)throw new ApiError(403,'QIHAO_SCOPE','不能修改这个号的起号设置');
    chooseAccount(db,a,false);
    planQihao(db,at,new Set([a.group_id]));
  }).immediate();
}

export function qihaoMainCandidates(db:LedgerDatabase,actor:UserRow,now:number,talentId:string){
  const group=actor.group_id;
  if(!group)return [];
  const account=readAccounts(db,now,group,actor.demo).find(a=>a.talent_id===talentId&&isAccountUser(db,a.id,actor.id));
  if(!account)return [];
  // The disabled second layer keeps its original benchmark lookup, separate from publishing stock.
  return db.prepare(`
    SELECT b.id,COALESCE(json_extract(b.current_stats,'$.likes.value'),json_extract(b.current_stats,'$.likes.count'),
      CASE WHEN json_type(b.current_stats,'$.likes') IN ('integer','real') THEN json_extract(b.current_stats,'$.likes') END) likes
    FROM qihao_talents t JOIN benchmarks b ON b.author=t.author AND b.demo=? AND b.deleted_at IS NULL
    WHERE t.group_id=? AND t.talent_id=? AND t.author<>'' AND likes IS NOT NULL
      AND (b.platform='file' OR b.platform='wechat' AND b.share_url<>'')
      AND NOT EXISTS(SELECT 1 FROM qihao_source_flags f WHERE f.group_id=t.group_id AND f.talent_id=t.talent_id AND f.excluded=1
        AND (f.source_id=b.id OR f.source_key='benchmark:'||COALESCE(NULLIF(b.dedup_key,''),NULLIF(b.share_url,''),b.id)))
      AND (SELECT COUNT(DISTINCT COALESCE(am.new_id,r.account_id)) FROM qihao_ranks r LEFT JOIN account_merges am ON am.old_id=r.account_id
        WHERE r.group_id=t.group_id AND r.source_id=b.id AND r.bad=1)<?
    ORDER BY likes DESC,b.created_at DESC,b.id
  `).all(actor.demo,group,talentId,settings(db,group).bottom_accounts) as {id:string}[];
}

export function qihaoMadeNeeds(db:LedgerDatabase,actor:UserRow,now:number){
  if(!actor.group_id)return {dailyLimit:0,items:[]};
  const c=settings(db,actor.group_id);
  const accounts=readAccounts(db,now,actor.group_id,actor.demo).filter(a=>enabled(a,c)&&!graduated(a,c)&&isAccountUser(db,a.id,actor.id));
  const deficits=new Map<string,number>(),forecast:Slot[]=[];
  for(const offset of [1,2,3]){
    for(const [id,n] of allocateQihao(db,accounts,now,qihaoBeijingDay(now)+offset*DAY,forecast))deficits.set(id,(deficits.get(id)||0)+n);
  }
  return {dailyLimit:c.made_daily_limit,items:[...groupBy(accounts,key)].map(([id,[a]])=>({
    talentId:a.talent_id,talent:a.talent,missing:deficits.get(id)||0
  }))};
}
