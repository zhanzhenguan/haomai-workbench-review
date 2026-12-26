import {permissionFlags} from '../../auth/permission-flags.js';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError, audit, DAY, type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {Hot} from '../../../shared/core/dashboard.js';
import {namedVideos} from '../video/video-names.js';
import {videoPreviewLookup} from '../video/video-preview-storage.js';
import {videoPreviewEnabled,type Config} from '../../infra/config.js';
import {beijingDay} from '../../utils/video-data-time.js';
import {workspaceRevisionReader} from '../workspace/workspace-revisions.js';

const KEY = 'hot-ranking-v1';
const input = z.object({sharesThreshold: z.number().int().min(0).max(100000)}).strict();
export function hotThreshold(db: LedgerDatabase): number {
  const row = db.prepare('SELECT value_json FROM settings WHERE key=?').get(KEY) as {value_json:string}|undefined;
  if (row) {
    try { const parsed = input.safeParse(JSON.parse(row.value_json)); if (parsed.success) return parsed.data.sharesThreshold; } catch {}
  }
  return 5;
}

// One definition for every visible ranking and for cross-group read permission.
// Reads never enqueue previews; only an opened ranking requests its first 30.
type RankingRow = {
  account_id:string; external_id:string; videoId:string; ownerId:string; groupId:string;
  groupName:string; person:string; accountName:string; product:string; copy:string;
  cover_path:string|null; preview_path:string|null; traffic:number; published_at:number;
  shares:number; plays:number; likes:number; duration:number; videoDuration:number;
};

function rankingRows(db:LedgerDatabase,now:number,groupId?:string,latestIds?:string[],viewerId:string|null='') {
  const threshold=hotThreshold(db);
  // A ranked latest snapshot must itself be in this window and above threshold.
  // Enumerate only those possible work keys, then seek the actual latest row
  // (including cold/demo/unlinked corrections). Never rank an old hot capture.
  // A group workspace already has an indexed roster and one head per work.
  // Only a head newer than the requested clock needs a historical lookup.
  const useGroupHeads=groupId&&!latestIds;
  const groupHeads=`FROM users au CROSS JOIN accounts a ON a.user_id=au.id
    CROSS JOIN account_stat_heads h ON h.account_id=a.id
    CROSS JOIN account_stats s ON s.id=CASE WHEN h.captured_at<=? THEN h.stat_id ELSE (
      SELECT id FROM account_stats WHERE account_id=h.account_id AND external_id=h.external_id
        AND captured_at<=? ORDER BY captured_at DESC LIMIT 1) END`;
  const from=latestIds?'FROM json_each(?) l JOIN account_stats s ON s.id=l.value':groupId?groupHeads:`FROM (
    SELECT DISTINCT account_id,external_id FROM account_stats INDEXED BY stats_hot_window
    WHERE demo=0 AND video_id IS NOT NULL AND shares>0 AND published_at>=? AND published_at<=? AND captured_at<=? AND shares>?
  ) l JOIN account_stats s ON s.rowid=(SELECT rowid FROM account_stats
    WHERE account_id=l.account_id AND external_id=l.external_id AND captured_at<=? ORDER BY captured_at DESC LIMIT 1)`;
  return db.prepare(`
    SELECT s.account_id,s.external_id,s.published_at,s.shares,s.plays,s.likes,s.duration,
      v.id AS videoId,v.product,v.copy,v.duration AS videoDuration,v.cover_path,v.preview_path,
      u.id AS ownerId,u.name AS person,u.group_id AS groupId,g.name AS groupName,a.name AS accountName,
      EXISTS(SELECT 1 FROM source_files sf WHERE sf.video_id=v.id AND json_type(sf.source_json,'$.traffic')='true') AS traffic
    ${from}
    JOIN videos v ON v.id=s.video_id JOIN users u ON u.id=v.user_id
    JOIN groups g ON g.id=u.group_id
    ${useGroupHeads?'':'JOIN accounts a ON a.id=s.account_id JOIN users au ON au.id=a.user_id'}
    WHERE s.published_at>=? AND s.published_at<=? AND s.shares>?
      AND s.demo=0 AND v.demo=0 AND u.demo=0 AND g.demo=0 AND a.demo=0 AND au.demo=0
      AND NOT EXISTS(SELECT 1 FROM hot_list_removals hr WHERE hr.video_id=v.id AND (hr.scope='company' OR (hr.scope='mine' AND hr.viewer_id=?)))
      ${groupId ? 'AND u.group_id=? AND au.group_id=?' : ''}
      ${latestIds?'':'ORDER BY s.account_id,s.external_id'}
  `).all(...(latestIds?[JSON.stringify(latestIds)]:groupId?[now,now]:[now-7*DAY,now,now,threshold,now]),now-7*DAY,now,threshold,viewerId,...(groupId ? [groupId,groupId] : [])) as RankingRow[];
}
function sortedCandidates(rows:RankingRow[]) {
  const best = new Map<string,RankingRow>();
  for (const row of rows) {
    const old=best.get(row.videoId);
    if (!old || row.shares>old.shares || row.shares===old.shares && row.plays>old.plays) best.set(row.videoId,row);
  }
  return [...best.values()].sort((a,b)=>b.shares-a.shares || b.plays-a.plays || a.videoId.localeCompare(b.videoId));
}

const rankingTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
function displayRanking(db:LedgerDatabase,rows:RankingRow[]): (Hot & {text:string})[] {
  const benchmark=db.prepare('SELECT benchmark_id FROM benchmark_videos WHERE video_id=?').pluck();
  return namedVideos(db,rows.map(r=>({...r,id:r.videoId}))).map((r,k)=>({
    id:r.videoId,n:k+1,ownerId:r.ownerId,groupId:r.groupId,group:r.groupName,img:r.cover_path||'',video:r.preview_path||'',
    traffic:r.traffic===1,product:r.product,title:r.title,displayName:r.displayName,account:r.accountName||'未登记号',person:r.person,shares:r.shares,plays:r.plays,likes:r.likes,
    benchmarkId:benchmark.get(r.videoId) as string|undefined,
    dur:Math.floor((r.videoDuration||r.duration)/60)+':'+String(Math.round((r.videoDuration||r.duration)%60)).padStart(2,'0'),
    when:rankingTime.format(r.published_at),
    open:r.copy.split(/[。！!?？\n]/)[0]||'未提供文案',text:r.copy,
  }));
}
export function hotRanking(db: LedgerDatabase, now: number, groupId?: string,latestIds?:string[],viewerId='') {
  return displayRanking(db,sortedCandidates(rankingRows(db,now,groupId,latestIds,viewerId)).slice(0,30));
}

type GroupRanking={revision:string; at:number; next:number; expiresAt:number; rows:RankingRow[]};
const groupRankings=new WeakMap<LedgerDatabase,Map<string,GroupRanking>>();
function groupCandidates(db:LedgerDatabase,groupId:string,now:number) {
  const calculate=()=>sortedCandidates(rankingRows(db,now,groupId,undefined,null));
  // A cache entry must only describe committed data. A rollback can reuse a revision.
  if(db.inTransaction)return calculate();
  let groups=groupRankings.get(db);
  if(!groups){groups=new Map();groupRankings.set(db,groups);}
  // Match the workbench's shared and group dependencies. Personal removals
  // advance only the viewer's revision and are applied before slicing the top 30.
  const revision=workspaceRevisionReader(db)(JSON.stringify([['shared',''],['group',groupId]]));
  const old=groups.get(groupId);
  if(old&&old.revision===revision&&now>=old.at&&now<old.next&&now<=old.expiresAt)return old.rows;
  const rows=calculate();
  // A future correction with zero shares or no linked video can still displace a hot read.
  const capture=db.prepare('SELECT MIN(captured_at) FROM account_stats WHERE captured_at>?').pluck().get(now) as number|null;
  const publish=db.prepare('SELECT MIN(published_at) FROM account_stats WHERE published_at>?').pluck().get(now) as number|null;
  const next=Math.min(beijingDay(now)+DAY,capture??Infinity,publish??Infinity);
  const expiresAt=rows.reduce((first,row)=>Math.min(first,row.published_at+7*DAY),Infinity);
  groups.delete(groupId);
  if(groups.size>=128)groups.delete(groups.keys().next().value!);
  groups.set(groupId,{revision,at:now,next,expiresAt,rows});
  return rows;
}

export function groupHotRanking(db:LedgerDatabase,user:UserRow,now:number) {
  if((permissionFlags.isolateDemo&&user.demo)||!user.group_id)return [];
  const candidates=groupCandidates(db,user.group_id,now);
  if(!candidates.length)return [];
  const removed=new Set(db.prepare("SELECT video_id FROM hot_list_removals WHERE scope='mine' AND viewer_id=?").pluck().all(user.id));
  const visible:RankingRow[]=[];
  for(const row of candidates){
    if(removed.has(row.videoId))continue;
    visible.push(row);
    if(visible.length===30)break;
  }
  return displayRanking(db,visible);
}
export function visibleHot(db:LedgerDatabase,user:UserRow,now:number,videoId:string) {
  if(permissionFlags.isolateDemo&&user.demo)return undefined;
  return groupHotRanking(db,user,now).find(v=>v.id===videoId) || hotRanking(db,now).find(v=>v.id===videoId);
}
/** Only consider work keys from the same current, non-demo ranking scope.
 * Callers must authorize the video against that ranking before returning a URL. */
export function hotPreviewLookup(db:LedgerDatabase,now:number,groupId?:string){
  const lookup=videoPreviewLookup(db);
  let works:Map<string,{account_id:string;external_id:string}[]>|undefined;
  return (videoId:string)=>{
    const direct=lookup(videoId,'','');if(direct)return direct;
    // Do not repeat the ranking query when a videoId object is already ready.
    if(!works){
      works=new Map();
      const rows=rankingRows(db,now,groupId).sort((a,b)=>b.shares-a.shares||b.plays-a.plays||a.account_id.localeCompare(b.account_id)||a.external_id.localeCompare(b.external_id));
      for(const row of rows){const linked=works.get(row.videoId)||[];linked.push(row);works.set(row.videoId,linked);}
    }
    const linked=works.get(videoId);if(!linked)return;
    for(const work of linked){const key=lookup(null,work.account_id,work.external_id);if(key)return key;}
  };
}
export function requestHotPreviews(db:LedgerDatabase,items:readonly Hot[],now:number,actor:UserRow,config?:Config) {
  // Read permission is the union of group and company rankings. The supplied
  // items already carry that grant; any current ranked work of that video can serve it.
  const lookup=config?.videoStorage&&videoPreviewEnabled(config,actor.phone)?hotPreviewLookup(db,now):undefined;
  const update=db.prepare("UPDATE videos SET preview_requested_at=? WHERE id=? AND preview_requested_at IS NULL AND (preview_path IS NULL OR preview_path='')");
  db.transaction(()=>{
    for(const v of items.slice(0,30)) {
      if(lookup)v.previewAvailable=!!lookup(v.id);
      if(v.video||v.previewAvailable)continue;
      const changed=update.run(now,v.id);
      if(changed.changes && actor.role==='admin') audit(db,actor,'request_preview',v.id,{},now);
    }
  })();
}
export function registerHotSettings(app:FastifyInstance,db:LedgerDatabase,now:()=>number,admin:(req:FastifyRequest)=>Promise<void>) {
  app.get('/api/admin/hot-settings',{preHandler:admin},async()=>({sharesThreshold:hotThreshold(db)}));
  app.put('/api/admin/hot-settings',{preHandler:admin},async req=>{
    const value=input.parse(req.body);
    if(req.auth!.user.role!=='admin') throw new ApiError(403,'FORBIDDEN','只有管理员可以改爆款门槛');
    db.transaction(()=>{
      db.prepare('INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at').run(KEY,JSON.stringify(value),now());
      audit(db,req.auth!.user,'hot_settings',KEY,value,now());
    })();
    return value;
  });
}
