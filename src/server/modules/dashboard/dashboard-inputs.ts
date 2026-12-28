import type {LedgerDatabase} from '../../db.js';
import {DAY} from '../../auth/auth.js';
import {backlogFromInputs,readBacklogInputs,QUEUE_MAX_AGE} from '../review/review-backlog.js';
import {workspaceScopeVersions} from '../workspace/workspace-revisions.js';

function readOwner(db:LedgerDatabase,id:string) {
  const videos=db.prepare(`SELECT rowid AS sequence,id,user_id,line,status,stuck_reason,submitted_at,ready_at,
    imported_at,updated_at,published_at,product,cover_path FROM videos INDEXED BY videos_dashboard_owner
    WHERE user_id=? AND merged_into_video_id IS NULL ORDER BY rowid`).all(id) as any[];
  const expiryIds=videos.filter(v=>(v.status==='ready'||v.status==='in_jianying')&&v.published_at==null).map(v=>v.id);
  const makingIds=videos.filter(v=>v.status==='making').map(v=>v.id);
  const publications=db.prepare(`SELECT p.video_id,p.account_id,p.published_at FROM videos v INDEXED BY videos_scope
    CROSS JOIN publications p INDEXED BY publications_video_result_time ON p.video_id=v.id
    WHERE v.user_id=? AND v.merged_into_video_id IS NULL AND p.result='published'`).all(id) as {video_id:string;account_id:string;published_at:number|null}[];
  return {videos,publications,backlog:readBacklogInputs(db,expiryIds,makingIds)};
}

type Input=ReturnType<typeof readOwner>;
type Entry={version:number;input:Input;derived?:{at:number;next:number;stuckHours:number}};
const inputs=new WeakMap<LedgerDatabase,Map<string,Entry>>();

function deriveOwner(entry:Entry,now:number,stuckHours:number) {
  const {input,derived}=entry;
  if(derived&&now>=derived.at&&now<derived.next&&stuckHours===derived.stuckHours)return;
  const evidence=input.backlog;
  const backlog=backlogFromInputs(evidence,now);
  let next=Infinity;
  const boundary=(time:number)=>{if(time>=now)next=Math.min(next,time);};
  for(const video of input.videos){
    video.expired=backlog.expired(video);
    video.backlog=null;
    if(video.status==='making'){
      const classification=backlog.classify(video);
      const stuckAt=video.submitted_at+stuckHours*3600_000;
      if(classification.state==='returned'||classification.state==='awaiting_receipt'||video.submitted_at<now-stuckHours*3600_000)
        video.backlog=classification;
      boundary(stuckAt);
      const snapshot=evidence.snapshots.get(video.id);
      if(snapshot){
        boundary(Math.max(snapshot.observed_at,snapshot.received_at));
        boundary(Math.min(snapshot.observed_at,snapshot.received_at)+QUEUE_MAX_AGE);
      }
    }else if(!video.expired&&(video.status==='ready'||video.status==='in_jianying')&&video.published_at==null){
      boundary(Math.max(video.submitted_at,video.ready_at??0,video.imported_at??0,video.updated_at??0,evidence.restores.get(video.id)??0)+7*DAY);
    }
  }
  entry.derived={at:now,next,stuckHours};
}

export function dashboardInputs(db:LedgerDatabase,ids:ReadonlySet<string>,now:number,stuckHours:number) {
  const owners=[...ids],versions=workspaceScopeVersions(db,'person',owners);
  // A readonly transaction is pinned to a committed WAL snapshot. A writable
  // transaction can still roll back and reuse the same revision.
  const cacheable=db.readonly||!db.inTransaction;
  let cache=inputs.get(db);
  if(!cache&&cacheable){cache=new Map();inputs.set(db,cache);}
  const videos:any[]=[],publications:Input['publications']=[];
  for(const [i,id] of owners.entries()){
    const previous=cacheable?cache?.get(id):undefined;
    const entry=previous?.version===versions[i]?previous:{version:versions[i],input:readOwner(db,id)};
    if(cacheable&&cache&&entry!==previous){
      if(cache.size>=512)cache.delete(cache.keys().next().value!);
      cache.set(id,entry);
    }
    deriveOwner(entry,now,stuckHours);
    for(const video of entry.input.videos)videos.push(video);
    for(const publication of entry.input.publications)publications.push(publication);
  }
  // Older callers present expired films in SQLite rowid order across owners.
  videos.sort((a,b)=>a.sequence-b.sequence);
  return {videos,publications};
}
