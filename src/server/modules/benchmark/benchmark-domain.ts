import {createHash} from 'node:crypto';
import {Solar,Lunar} from 'lunar-javascript';
import type {LedgerDatabase} from '../../db.js';
import {DAY,type UserRow,ApiError} from '../../auth/auth.js';
import {hotThreshold} from '../hot/hot-ranking.js';
import {namedVideos} from '../video/video-names.js';
import {workspaceRevisionReader} from '../workspace/workspace-revisions.js';
import {beijingDay} from '../../utils/video-data-time.js';

export const normalizedCopy=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\p{S}\s]/gu,'');
export function copyDice(a:string,b:string){
  a=normalizedCopy(a);b=normalizedCopy(b);if(!a||!b)return 0;if(a===b)return 1;if(a.length<2||b.length<2)return 0;
  const pairs=new Map<string,number>();for(let i=0;i<a.length-1;i++){const p=a.slice(i,i+2);pairs.set(p,(pairs.get(p)||0)+1);}
  let hits=0;for(let i=0;i<b.length-1;i++){const p=b.slice(i,i+2),n=pairs.get(p)||0;if(n){hits++;pairs.set(p,n-1);}}
  return 2*hits/(a.length+b.length-2);
}
function copyProfile(text:string){
  const value=normalizedCopy(text),pairs=new Map<string,number>();
  for(let i=0;i<value.length-1;i++){const p=value.slice(i,i+2);pairs.set(p,(pairs.get(p)||0)+1);}
  return {value,pairs};
}
function profileDice(a:ReturnType<typeof copyProfile>,b:ReturnType<typeof copyProfile>){
  if(!a.value||!b.value)return 0;if(a.value===b.value)return 1;if(a.value.length<2||b.value.length<2)return 0;
  let hits=0;for(const [pair,n]of a.pairs)hits+=Math.min(n,b.pairs.get(pair)||0);
  return 2*hits/(a.value.length+b.value.length-2);
}
export const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function readSetting(db:LedgerDatabase,key:string,fallback:any=null){const row=db.prepare('SELECT value_json FROM settings WHERE key=?').get(key) as any;return row?JSON.parse(row.value_json):fallback;}
export function writeSetting(db:LedgerDatabase,key:string,value:unknown,at:number){db.prepare('INSERT INTO settings VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at').run(key,JSON.stringify(value),at);}
export function productCatalog(db:LedgerDatabase,at:number){
  return (db.prepare(`SELECT DISTINCT product FROM videos WHERE submitted_at>=? AND product<>'' AND demo=0
    UNION SELECT p.alias AS product FROM product_aliases p JOIN groups g ON g.id=p.group_id WHERE g.demo=0 AND p.demo=0
    UNION SELECT name AS product FROM library_products WHERE deleted_at IS NULL AND demo=0
    UNION SELECT a.alias AS product FROM library_product_aliases a JOIN library_products p ON p.id=a.product_id WHERE p.deleted_at IS NULL AND p.demo=0
    ORDER BY product`).all(at-90*DAY) as {product:string}[]).map(p=>p.product);
}
export function categories(db:LedgerDatabase){return readSetting(db,'product-categories-v1',{categories:[]}).categories as {name:string;products:string[]}[];}
export function benchmarkRow(db:LedgerDatabase,id:string,user?:UserRow){const row=db.prepare('SELECT * FROM benchmarks WHERE id=? AND deleted_at IS NULL').get(id) as any;if(!row||user&&row.demo!==user.demo)throw new ApiError(404,'BENCHMARK_NOT_FOUND','这条对标已经删掉了');return row;}
export function mayEdit(db:LedgerDatabase,user:UserRow,row:any){return user.role==='admin'||user.role==='leader'||!!db.prepare('SELECT 1 FROM benchmark_collectors WHERE benchmark_id=? AND user_id=?').get(row.id,user.id);}
export function findDuplicate(db:LedgerDatabase,input:{dedupKey?:string|null;shareUrl?:string;text?:string},demo=0){
  let row:any;if(input.dedupKey)row=db.prepare('SELECT * FROM benchmarks WHERE dedup_key=? AND deleted_at IS NULL AND demo=?').get(input.dedupKey,demo);
  if(!row&&input.shareUrl)row=db.prepare('SELECT * FROM benchmarks WHERE share_url=? AND deleted_at IS NULL AND demo=?').get(input.shareUrl,demo);
  if(!row&&input.text){let best=.9;for(const candidate of db.prepare('SELECT * FROM benchmarks WHERE deleted_at IS NULL AND demo=?').all(demo) as any[]){const score=copyDice(input.text,candidate.text);if(score>=best){row=candidate;best=score;}}}
  return row;
}
const reconciledInputs=new WeakMap<LedgerDatabase,{revision:string;at:number;next:number}>();
const reconcileKeys=JSON.stringify([['benchmark-reconcile','']]);
export function reconcileBenchmarkVideos(db:LedgerDatabase,at:number){
  const cacheable=!db.inTransaction;
  const revision=()=>workspaceRevisionReader(db)(reconcileKeys);
  const current=revision(),last=reconciledInputs.get(db);
  if(cacheable&&last&&last.revision===current&&at>=last.at&&at<last.next)return;
  const reconciled=db.transaction(()=>{
    // Preserve the legacy rowid tie order when a time index supplies candidates.
    const chats=db.prepare('SELECT id,user_id,benchmark_id,state_json FROM conversations WHERE benchmark_id IS NOT NULL AND created_at>=? ORDER BY rowid').all(at-30*DAY) as any[];
    const scriptsByUser=new Map<string,any[]>();
    for(const c of chats){
      const texts=(JSON.parse(c.state_json).cards||[]).flatMap((d:any)=>d.versions||[]);
      if(!texts.length)continue;
      const scripts=scriptsByUser.get(c.user_id)||[];
      scripts.push({...c,texts});scriptsByUser.set(c.user_id,scripts);
    }
    // Invocation-local profiles: no stale drafts survive a revision/rollback.
    // The same script/version is normalized and counted once for every video.
    const profiles=new Map<string,ReturnType<typeof copyProfile>>();
    const profile=(text:string)=>{let p=profiles.get(text);if(!p){p=copyProfile(text);profiles.set(text,p);}return p;};
    // Remember an observed qualifying snapshot, so falling out of the seven-day
    // ranking later does not erase credit for a previously successful imitation.
    // hotThreshold is nonnegative. The redundant shares>0 predicate permits the
    // partial covering index to skip zero-share history before any roster joins.
    // Credit is permanent: skip credited video IDs before joining the roster
    // and grouping the remaining snapshots for their first qualifying capture.
    db.prepare(`INSERT OR IGNORE INTO benchmark_hot_entries(video_id,entered_at)
      SELECT s.video_id,MIN(s.captured_at) FROM account_stats s INDEXED BY stats_hot_capture JOIN videos v ON v.id=s.video_id
      JOIN users u ON u.id=v.user_id JOIN accounts a ON a.id=s.account_id JOIN users au ON au.id=a.user_id
      JOIN groups g ON g.id=u.group_id WHERE s.demo=0 AND v.demo=0 AND u.demo=0 AND a.demo=0 AND au.demo=0 AND g.demo=0
      AND s.video_id IS NOT NULL AND s.shares>0
      AND s.published_at<=s.captured_at AND s.captured_at<=s.published_at+? AND s.captured_at<=? AND s.shares>?
      AND NOT EXISTS(SELECT 1 FROM benchmark_hot_entries h WHERE h.video_id=s.video_id)
      GROUP BY s.video_id`).run(7*DAY,at,hotThreshold(db));
    const save=db.prepare('INSERT INTO benchmark_videos VALUES(?,?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET benchmark_id=excluded.benchmark_id,conversation_id=excluded.conversation_id,similarity=excluded.similarity,matched_at=excluded.matched_at');
    const remove=db.prepare('DELETE FROM benchmark_videos WHERE video_id=?');
    // Seek the two small candidate sets first. Sorting the row IDs preserves
    // the legacy video order without scanning and sorting the whole company.
    const earliest=at-30*DAY;
    const candidates=db.prepare(`WITH targets(rowid) AS (
      SELECT v.rowid FROM json_each(?) owner CROSS JOIN videos v ON v.user_id=owner.value WHERE v.updated_at>=?
      UNION SELECT v.rowid FROM benchmark_videos b CROSS JOIN videos v ON v.id=b.video_id WHERE v.updated_at>=?
    ) SELECT v.id,v.user_id,v.copy FROM targets CROSS JOIN videos v ON v.rowid=targets.rowid
      WHERE v.copy<>'' ORDER BY v.rowid`).all(JSON.stringify([...scriptsByUser.keys()]),earliest,earliest) as any[];
    for(const video of candidates){
      let match:any,score=.8,videoProfile:ReturnType<typeof copyProfile>|undefined;
      for(const c of scriptsByUser.get(video.user_id)||[])for(const text of c.texts){const n=profileDice(videoProfile??=copyProfile(video.copy),profile(text));if(n>=score){score=n;match=c;}}
      if(match)save.run(video.id,match.benchmark_id,match.id,score,at);
      else remove.run(video.id);
    }
    // Capture the fence in the same snapshot as every input and projection write.
    // A different writer can commit as soon as this transaction releases its lock.
    const expires=(db.prepare(`SELECT MIN(created_at)+? at FROM conversations WHERE benchmark_id IS NOT NULL
      AND created_at>=?`).get(30*DAY,earliest) as {at:number|null}).at;
    const future=(db.prepare(`SELECT MIN(s.captured_at) at FROM account_stats s INDEXED BY stats_captured
      WHERE s.captured_at>? AND s.demo=0 AND s.video_id IS NOT NULL AND s.shares>0
      AND NOT EXISTS(SELECT 1 FROM benchmark_hot_entries h WHERE h.video_id=s.video_id)`).get(at) as {at:number|null}).at;
    return {revision:revision(),at,next:Math.min(beijingDay(at)+DAY,expires??Infinity,future??Infinity)};
  }).immediate();
  // Keep the fence after our projection writes. Time can add hot evidence
  // or leave a still-recent video without its matching conversation.
  if(cacheable)reconciledInputs.set(db,reconciled);
  else reconciledInputs.delete(db); // Never retain an uncommitted revision that a rollback can reuse.
}
export function benchmarkMetrics(db:LedgerDatabase,id:string,at:number){
  // Start from this benchmark's links. SQLite could otherwise walk every video
  // even for a benchmark with no imitations. Keep the attribution insertion order.
  const videos=db.prepare(`SELECT v.id,v.status,v.published_at,v.product,v.copy,u.name,a.name account,h.video_id IS NOT NULL hot,
    COALESCE((SELECT s.plays FROM account_stats s WHERE s.video_id=v.id AND s.captured_at<=? ORDER BY s.captured_at DESC,s.id DESC LIMIT 1),0) plays
    FROM benchmark_videos b INDEXED BY benchmark_videos_benchmark
    CROSS JOIN videos v ON v.id=b.video_id JOIN users u ON u.id=v.user_id LEFT JOIN accounts a ON a.id=v.account_id
    LEFT JOIN benchmark_hot_entries h ON h.video_id=b.video_id WHERE b.benchmark_id=? ORDER BY b.rowid`).all(at,id) as any[];
  // This attribution is company-wide. It needs names and progress, never the
  // private drafts, messages and product facts stored in conversation state.
  const chats=db.prepare('SELECT c.id,c.product,c.benchmark_first_generated_at,u.name FROM conversations c JOIN users u ON u.id=c.user_id WHERE c.benchmark_id=? AND c.benchmark_first_generated_at IS NOT NULL').all(id) as any[];
  const publicVideos=namedVideos(db,videos).map(v=>({id:v.id,status:v.status,published_at:v.published_at,product:v.product,name:v.name,account:v.account,plays:v.plays,title:v.title,displayName:v.displayName,hot:!!v.hot}));
  const linked=db.prepare('SELECT 1 FROM benchmark_videos WHERE conversation_id=? LIMIT 1');
  return {imitations:chats.length,hits:videos.filter(v=>v.status==='published'&&v.hot).length,bestPlays:Math.max(0,...videos.filter(v=>v.status==='published').map(v=>v.plays)),videos:publicVideos,unpublished:chats.filter(c=>!linked.get(c.id))};
}
export function benchmarkDto(db:LedgerDatabase,row:any,user:UserRow,at:number,detail=false){
  const collectors=db.prepare('SELECT u.id,u.name,g.name groupName,c.created_at collectedAt FROM benchmark_collectors c JOIN users u ON u.id=c.user_id LEFT JOIN groups g ON g.id=c.group_id WHERE c.benchmark_id=? ORDER BY c.created_at,u.id').all(row.id) as any[];
  const metrics=benchmarkMetrics(db,row.id,at),first=db.prepare('SELECT u.name,g.name groupName FROM users u LEFT JOIN groups g ON g.id=? WHERE u.id=?').get(row.first_group_id,row.first_user_id) as any;
  return {id:row.id,platform:row.platform,dedupKey:row.dedup_key,shareUrl:row.share_url,shortUri:row.short_uri,title:row.title,author:row.author,duration:row.duration,coverUrl:row.cover_id?'/api/benchmark-covers/'+row.cover_id:'',text:row.text,category:row.category,categorySource:row.category_source,why:row.why,initialStats:JSON.parse(row.initial_stats),currentStats:JSON.parse(row.current_stats),statsAt:row.stats_at,refreshAt:row.refresh_at,refreshStatus:row.refresh_status,firstUserId:row.first_user_id,firstUser:first?.name||'',firstGroup:first?.groupName||'',createdAt:row.created_at,collectorCount:collectors.length,collected:collectors.some(c=>c.id===user.id),canEdit:mayEdit(db,user,row),canDelete:user.role!=='member'||collectors.some(c=>c.id===user.id),deleteLabel:user.role==='member'&&collectors.length>1?'不收了':'删掉',imitations:metrics.imitations,hits:metrics.hits,bestPlays:metrics.bestPlays,...(detail?{collectors,videos:metrics.videos,unpublished:metrics.unpublished}:{})};
}
const dateCache=new Map<string,any>();
export function festivalDate(rule:string,year:number){const key=year+':'+rule;if(dateCache.has(key))return dateCache.get(key);const value=calculateFestivalDate(rule,year);if(dateCache.size>2000)dateCache.clear();dateCache.set(key,value);return value;}
function calculateFestivalDate(rule:string,year:number){
  const [type,arg]=rule.split(':'),ns=arg?.split('-').map(Number);
  if(type==='fixed')return Solar.fromYmd(year,...ns);
  if(type==='lunar')return arg==='eve'?Lunar.fromYmd(year,1,1).getSolar().next(-1):Lunar.fromYmd(year,...ns).getSolar();
  if(type==='nth'){const [m,n,w]=ns,first=Solar.fromYmd(year,m,1),delta=(w-first.getWeek()+7)%7+(n-1)*7,result=first.next(delta);if(result.getMonth()!==m)throw new ApiError(400,'FESTIVAL_RULE','那个月没有第五个这一天');return result;}
  if(type==='term'||type==='fu'){
    const terms=Solar.fromYmd(year,7,1).getLunar().getJieQiTable();
    // The table starts at the previous winter solstice. DONG_ZHI is this year's.
    const term=terms[type==='fu'?'夏至':arg==='冬至'?'DONG_ZHI':arg];
    if(term&&typeof term.getYear==='function'&&term.getYear()===year){
      const day=Solar.fromYmd(year,term.getMonth(),term.getDay());
      if(type==='term'&&day.getLunar().getJieQi()===arg)return day;
      // 初伏 starts on the third 庚 day counted from 夏至 (庚 has index 6).
      if(type==='fu')return day.next(20+(6-term.getLunar().getDayGanIndex()+10)%10);
    }
  }
  throw new ApiError(400,'FESTIVAL_RULE','这个日子算不了，请检查月份和日期');
}
export function festivalList(db:LedgerDatabase,at:number){
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(at),year=Number(today.slice(0,4));
  return (db.prepare('SELECT * FROM festivals').all() as any[]).map(f=>{
    // Lunar month 12 can extend into this Gregorian year. Stop at the first valid occurrence.
    let day;
    for(let y=year-1;y<=year+5;y++){
      try{const candidate=festivalDate(f.rule,y);if(candidate.toYmd()>=today){day=candidate;break;}}
      catch{/* Some months have no fifth occurrence of a weekday. */}
    }
    if(!day)throw new ApiError(400,'FESTIVAL_RULE','这个日子算不了，请检查月份和日期');
    const date=day.toYmd(),left=Math.round((Date.parse(date+'T00:00:00+08:00')-Date.parse(today+'T00:00:00+08:00'))/DAY),products=JSON.parse(f.products_json);
    return {id:f.id,name:f.name,kind:f.kind,rule:f.rule,lead:f.lead,remind:!!f.remind,theme:f.theme,products,source:f.product_source,builtin:!!f.builtin,date,left,weekday:day.getWeek(),soon:!!f.remind&&left>0&&left<=f.lead};
  }).sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
}
export function benchmarkWorkspace(db:LedgerDatabase,user:UserRow,at:number){
  const festivals=festivalList(db,at),assigned=db.prepare(`SELECT a.id assignmentId,a.created_at assignedAt,a.note,b.* FROM benchmark_assignments a JOIN benchmarks b ON b.id=a.benchmark_id WHERE a.assignee_id=? AND a.removed_at IS NULL AND a.created_at>? AND b.deleted_at IS NULL ORDER BY a.created_at DESC,a.id`).all(user.id,at-14*DAY) as any[];
  return {festivals:festivals.filter(f=>f.left<=60).slice(0,7),reminders:festivals.filter(f=>f.soon&&f.products.length).map(f=>({...f,count:(db.prepare('SELECT category FROM benchmarks WHERE deleted_at IS NULL AND demo=?').all(user.demo) as any[]).filter(b=>f.products.includes(b.category)).length})),assigned:assigned.map(b=>({...benchmarkDto(db,b,user,at),assignmentId:b.assignmentId,assignedAt:b.assignedAt,note:b.note})),categories:categories(db),refreshAvailable:!!db.prepare("SELECT 1 FROM benchmarks WHERE demo=? AND platform='wechat' AND refresh_status IN ('auto','missed') AND deleted_at IS NULL LIMIT 1").get(user.demo)};
}
