import {z} from 'zod';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {ApiError, audit, DAY, getUser} from '../../auth/auth.js';
import {assertScope} from '../../auth/access.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {queueReason,problemReason,missingVideoDeliveryReason} from '../../../shared/queue-reason.js';
import {registerQueueReaders} from './queue-readers.js';
import {editingSnapshotInput,makingQueueItems,saveEditingQueueItems,ungroupedReaderGroup,QUEUE_MAX_AGE} from '../editing/editing-queue-snapshot.js';
export {makingQueueItems,QUEUE_MAX_AGE} from '../editing/editing-queue-snapshot.js';
import {registerTalentStyles} from './talent-style-routes.js';
import {registerEditingDist} from '../editing/editing-dist-routes.js';
import {registerWorkflowReviews} from './workflow-review-routes.js';

export type BacklogState = 'queued'|'awaiting_import'|'awaiting_receipt'|'awaiting_reconcile'|'stuck'|'running'|'returned'|'cancelled'|'failed';
export function readBacklogInputs(db:LedgerDatabase,expiryIds?:string[],queueIds=expiryIds,at?:number) {
  const scope=(ids:string[]|undefined,column='video_id')=>ids===undefined?'':` AND ${column} IN (SELECT value FROM json_each(?))`;
  const expiryArgs=expiryIds===undefined?[]:[JSON.stringify(expiryIds)];
  const queueArgs=queueIds===undefined?[]:[JSON.stringify(queueIds)];
  const restores = new Map((db.prepare('SELECT video_id,restored_at FROM video_publish_restores WHERE 1=1'+scope(expiryIds)).all(...expiryArgs) as any[]).map(r => [r.video_id,r.restored_at]));
  const published = new Set((db.prepare("SELECT DISTINCT video_id FROM publications WHERE result='published'"+scope(expiryIds)).all(...expiryArgs) as any[]).map(r => r.video_id));
  const scheduled = new Set((db.prepare("SELECT DISTINCT video_id FROM publish_items WHERE result IN ('pending','scheduled','uncertain','stalled')"+scope(expiryIds)).all(...expiryArgs) as any[]).map(r => r.video_id));
  const times=at===undefined?[]:[at-QUEUE_MAX_AGE,at,at-QUEUE_MAX_AGE,at];
  const snapshots = new Map((db.prepare(`SELECT q.*,c.kind delivery_kind,c.requested_at,
      CASE WHEN c.kind='video' AND q.state='awaiting_import' THEN (SELECT max(e.occurred_at) FROM video_events e WHERE e.video_id=q.video_id AND e.user_id=c.user_id AND e.type='submitted') END local_submitted_at
    FROM editing_queue_snapshots q LEFT JOIN source_files s ON s.video_id=q.video_id
    LEFT JOIN editing_queue_completions c ON c.video_id=q.video_id AND c.task_id=q.task_id AND c.user_id=s.user_id
      AND c.batch_id=coalesce(q.batch_id,substr(q.task_id,1,instr(q.task_id,'.')-1)) AND c.making_since=q.making_since
    WHERE ${times.length?'q.observed_at>=? AND q.observed_at<=? AND q.received_at>=? AND q.received_at<=? AND ':''}
      q.task_id IS json_extract(s.source_json,'$.taskId') AND q.batch_id IS json_extract(s.source_json,'$.batchId')${scope(queueIds,'q.video_id')}`).all(...times,...queueArgs) as any[]).map(r => [r.video_id,r]));
  // Seek only the latest problem per scoped video through the partial index;
  // never copy the company's event history into a workspace/dashboard request.
  const targets = queueIds === undefined
    ? "SELECT DISTINCT video_id FROM video_events WHERE type='problem'"
    : 'SELECT value video_id FROM json_each(?)';
  const problems = new Map((db.prepare(`WITH targets AS (${targets})
    SELECT p.video_id,p.user_id,p.occurred_at,json_extract(p.payload_json,'$.data.kind') kind,
      json_extract(p.payload_json,'$.data.reason') reason,
      (SELECT MAX(e.occurred_at) FROM video_events e WHERE e.video_id=p.video_id AND e.user_id=p.user_id AND e.type='submitted') submitted_at
    FROM targets t JOIN video_events p ON p.rowid=(SELECT e.rowid FROM video_events e INDEXED BY events_problem_video_time
      WHERE e.video_id=t.video_id AND e.type='problem' ORDER BY e.occurred_at DESC,e.client_event_id DESC LIMIT 1)
    WHERE p.id IS NOT NULL
    `).all(...queueArgs) as any[]).map(p=>[p.video_id,p]));
  return {restores,published,scheduled,snapshots,problems};
}

export function backlogFromInputs({restores,published,scheduled,snapshots,problems}:ReturnType<typeof readBacklogInputs>,now:number) {
  return {
    expired(v: any) {
      if (!['ready','in_jianying'].includes(v.status) || v.published_at != null || published.has(v.id) || scheduled.has(v.id)) return false;
      const touched = Math.max(v.submitted_at, v.ready_at ?? 0, v.imported_at ?? 0, v.updated_at ?? 0, restores.get(v.id) ?? 0);
      return touched < now - 7 * DAY;
    },
    classify(v: any): {state: BacklogState; reason: string; requestedAt?:number; localSubmittedAt?:number} {
      const s = snapshots.get(v.id);
      const p=problems.get(v.id);
      const submitted=Math.max(v.submitted_at??0,v.making_since??0,p?.submitted_at??0);
      const currentProblem=v.status==='making'&&p?.user_id===v.user_id&&p.occurred_at>submitted;
      // A completed queue item can already have lost its delivery files.
      if(currentProblem&&p.kind==='returned'&&p.reason===missingVideoDeliveryReason)
        return {state:'returned',reason:missingVideoDeliveryReason};
      if (!s || s.observed_at<now-QUEUE_MAX_AGE || s.observed_at>now || s.received_at<now-QUEUE_MAX_AGE || s.received_at>now ||
        s.making_since !== v.submitted_at || s.observed_at < v.updated_at || s.state==='unknown'||(s.state==='awaiting_import'&&!s.delivery_kind)) {
        // Preserve explicit returns, but a problem event alone is not queue evidence of a stuck task.
        if(currentProblem) {
          const problem=problemReason(p.kind,p.reason);
          if(problem.state==='returned')return problem;
        }
        return {state:'awaiting_reconcile',reason:'还没有对账数据，等队列对账，不用你处理'};
      }
      if (s.state==='queued') return {state:'queued',reason:'剪辑还在排队'};
      if (s.state==='running') return {state:'running',reason:'剪辑正在处理'};
      if (s.state==='awaiting_import' && s.delivery_kind==='video') return {state:'awaiting_receipt',reason:'剪辑已完成，等原电脑收件',requestedAt:s.requested_at,localSubmittedAt:s.local_submitted_at??undefined};
      if (s.state==='awaiting_import') return {state:'awaiting_import',reason:'剪辑已经做好，等同事导入剪映'};
      if (s.state==='returned') return {state:'returned',reason:queueReason('returned',s.reason)};
      if (s.state==='cancelled') return {state:'cancelled',reason:queueReason('cancelled','')};
      if(s.state==='failed'||s.state==='missing')return {state:'stuck',reason:queueReason(s.state,s.reason)};
      return {state:'awaiting_reconcile',reason:'还没有对账数据，等队列对账，不用你处理'};
    },
  };
}
export function backlogContext(db: LedgerDatabase, now: number, expiryIds?:string[], queueIds=expiryIds) {
  return backlogFromInputs(readBacklogInputs(db,expiryIds,queueIds,now),now);
}
export function registerBacklog(app: FastifyInstance, db: LedgerDatabase, now: ()=>number,
  auth: (req: FastifyRequest)=>Promise<void>, admin: (req: FastifyRequest)=>Promise<void>, config?:Config) {
  app.get('/api/admin/editing-queue/making',{preHandler:admin},async req=>({observedAt:now(),items:makingQueueItems(db,req.auth!.user.demo)}));
  const saveSnapshot=(req:FastifyRequest,demo:number,actor:NonNullable<ReturnType<typeof getUser>>,readerId?:string,groupIds?:string[])=>{
    const input=editingSnapshotInput.parse(req.body);
    const at=now();
    if(input.observedAt>at || input.observedAt<at-QUEUE_MAX_AGE)throw new ApiError(400,'STALE_QUEUE','对账已超过两小时，请重新读取队列');
    return db.transaction(()=>{
      const inventory=makingQueueItems(db,demo,groupIds);
      const {saved,skipped}=saveEditingQueueItems(db,inventory,input,at,groupIds!==undefined);
      if(readerId)db.prepare('UPDATE editing_queue_readers SET reported_at=? WHERE id=?').run(at,readerId);
      audit(db,actor,'editing_queue_snapshot',readerId??null,{observedAt:input.observedAt,saved,skipped},at);
      return {saved,skipped};
    }).immediate();
  };
  app.post('/api/admin/editing-queue/snapshot',{preHandler:admin},async req=>saveSnapshot(req,req.auth!.user.demo,req.auth!.user));
  if(config){
    const {guard,reader}=registerQueueReaders(app,db,config,now,admin);
    registerTalentStyles(app,db,config,now,auth,guard,reader);
    registerEditingDist(app,db,config,now,auth,guard,reader);
    registerWorkflowReviews(app,db,config,now,auth,guard,reader);
    app.get('/api/editing-queue/making',{preHandler:guard},async(req,reply)=>{
      const r=reader(req);
      const fallbackGroup=ungroupedReaderGroup(db,r.demo);
      const items=makingQueueItems(db,r.demo,r.groupIds,fallbackGroup);
      // The reader's --group filter uses the group responsible for scanning this task.
      for(const item of items)item.groupId??=fallbackGroup;
      reply.header('cache-control','no-store');return {observedAt:now(),items};
    });
    app.post('/api/editing-queue/snapshot',{preHandler:guard},async req=>{
      const r=reader(req);return saveSnapshot(req,r.demo,getUser(db,r.created_by)!,r.id,r.groupIds);
    });
  }
  app.post('/api/videos/:id/restore-publishing',{preHandler:auth},async req=>{
    const {id}=z.object({id:z.string().uuid()}).parse(req.params),actor=req.auth!.user;
    return db.transaction(()=>{
      const video=db.prepare('SELECT * FROM videos WHERE id=? AND merged_into_video_id IS NULL').get(id) as any;
      if(!video || video.demo!==actor.demo)throw new ApiError(404,'VIDEO_NOT_FOUND','找不到这条片子');
      assertScope(actor,getUser(db,video.user_id));
      if(!backlogContext(db,now(),[id],[]).expired(video))throw new ApiError(409,'VIDEO_NOT_EXPIRED','这条片子没有过期');
      db.prepare('INSERT INTO video_publish_restores(video_id,restored_at,actor_id) VALUES(?,?,?) ON CONFLICT(video_id) DO UPDATE SET restored_at=excluded.restored_at,actor_id=excluded.actor_id').run(id,now(),actor.id);
      audit(db,actor,'restore_publishing',id,{restoredAt:now()},now());
      return {ok:true};
    })();
  });
}
