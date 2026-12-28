import {z} from 'zod';
import {ApiError,getUser} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {queueReason} from '../../../shared/queue-reason.js';
import {appendWorkspaceEvent} from '../workspace/workspace-workspace.js';
import {reconcileEditingTaskIssues} from './editing-dist-outcomes.js';

export const QUEUE_MAX_AGE=2*3600_000;
export interface MakingQueueItem {
  videoId:string;userId:string;userName:string;groupId:string|null;product:string;
  submittedAt:number;updatedAt:number;taskId:string|null;batchId:string|null;
}
export function ungroupedReaderGroup(db:LedgerDatabase,demo:number) {
  return demo && db.prepare("SELECT 1 FROM groups WHERE id='demo-g1' AND demo=1").get() ? 'demo-g1' : 'g1';
}

// Null keeps membership strict for a hub. Reader scopes inherit unassigned tasks from the original queue.
export function makingQueueItems(db:LedgerDatabase,demo:number,groupIds?:string[],
  ungroupedGroupId:string|null=groupIds===undefined?null:ungroupedReaderGroup(db,demo)) {
  const includeUngrouped=ungroupedGroupId!==null && groupIds?.includes(ungroupedGroupId);
  const groupFilter=groupIds===undefined?'':` AND (u.group_id IN (SELECT value FROM json_each(?))${includeUngrouped?' OR u.group_id IS NULL':''})`;
  return db.prepare<unknown[],MakingQueueItem>(`SELECT v.id videoId,v.user_id userId,u.name userName,u.group_id groupId,v.product,v.submitted_at submittedAt,v.updated_at updatedAt,
    json_extract(s.source_json,'$.taskId') taskId,json_extract(s.source_json,'$.batchId') batchId
    FROM videos v JOIN users u ON u.id=v.user_id LEFT JOIN source_files s ON s.video_id=v.id
    WHERE v.status='making' AND v.merged_into_video_id IS NULL AND v.demo=?${groupFilter} ORDER BY v.id`).all(demo,...(groupIds===undefined?[]:[JSON.stringify(groupIds)]));
}
export const completionInput=z.object({kind:z.enum(['video','draft']),batchId:z.string().min(1).max(200),userId:z.string().min(1).max(200),
  requestedAt:z.number().int().nonnegative(),completedAt:z.number().int().nonnegative(),
  runId:z.string().min(1).max(200),manifestSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const editingSnapshotInput=z.object({observedAt:z.number().int().nonnegative(),items:z.array(z.object({
      videoId:z.string().uuid(),taskId:z.string().max(200).nullable(),batchId:z.string().max(200).nullable(),
      state:z.enum(['queued','running','awaiting_import','returned','failed','cancelled','missing','unknown','completed']),
      completion:completionInput.optional(),
      reason:z.string().max(500).default(''),submittedAt:z.number().int(),updatedAt:z.number().int(),
    }).strict()).max(20000)}).strict();
export type EditingSnapshot=z.infer<typeof editingSnapshotInput>;

// The caller reads the inventory and applies its observations in one write transaction.
export function saveEditingQueueItems(db:LedgerDatabase,inventory:MakingQueueItem[],input:EditingSnapshot,at:number,scoped:boolean) {
  const seen=new Set<string>();
  const items=new Map(inventory.map(v=>[v.videoId,v]));
  const taskCounts=new Map<string,number>();
  const deliveredGroups=new Set<string>();
  for(const item of items.values())if(item.taskId)taskCounts.set(item.taskId,(taskCounts.get(item.taskId)??0)+1);
  const previous=db.prepare('SELECT * FROM editing_queue_completions WHERE video_id=?');
  const hasReceipt=db.prepare("SELECT 1 FROM video_events WHERE video_id=? AND user_id=? AND type IN ('ready','imported','exported') AND occurred_at>=? LIMIT 1");
  const saveCompletion=db.prepare(`INSERT OR REPLACE INTO editing_queue_completions
    (video_id,task_id,batch_id,user_id,making_since,kind,requested_at,completed_at,run_id,manifest_sha256) VALUES(?,?,?,?,?,?,?,?,?,?)`);
  const upsert=db.prepare(`INSERT INTO editing_queue_snapshots(video_id,task_id,batch_id,state,reason,observed_at,received_at,making_since) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(video_id) DO UPDATE SET task_id=excluded.task_id,batch_id=excluded.batch_id,state=excluded.state,reason=excluded.reason,observed_at=excluded.observed_at,received_at=excluded.received_at,making_since=excluded.making_since
    WHERE excluded.observed_at>editing_queue_snapshots.observed_at`);
  let saved=0,skipped=0;
  for(const s of input.items){
    if(scoped&&!items.has(s.videoId)){skipped++;continue;}
    if(seen.has(s.videoId)&&s.state==='completed'){skipped++;continue;}
    if(seen.has(s.videoId))throw new ApiError(400,'DUPLICATE_QUEUE_VIDEO','对账清单里有重复片子');
    seen.add(s.videoId);
    const v=items.get(s.videoId);
    if(!v || v.submittedAt!==s.submittedAt || v.updatedAt!==s.updatedAt || (v.taskId??null)!==s.taskId || (v.batchId??null)!==s.batchId){skipped++;continue;}
    const c=s.completion;
    if((s.state==='completed')!==!!c || input.observedAt<v.updatedAt){skipped++;continue;}
    let changedCompletion=false;
    if(c){
      // Both supported hosts may supply only <batch UUID>.<item> on the original card.
      const taskBatch=/^([a-f0-9-]{36})\.\d+$/i.exec(v.taskId??'')?.[1];
      const batch=v.batchId ?? taskBatch;
      if(!v.taskId || taskCounts.get(v.taskId)!==1 || c.batchId!==batch || (taskBatch && taskBatch!==batch) || c.userId!==v.userId ||
          c.completedAt<c.requestedAt || c.completedAt<v.submittedAt || c.completedAt>input.observedAt ||
          hasReceipt.get(v.videoId,v.userId,v.submittedAt)){skipped++;continue;}
      const old=previous.get(s.videoId) as any;
      const sameTask=old?.task_id===v.taskId && old.batch_id===batch && old.making_since===v.submittedAt;
      if(sameTask && (old.requested_at!==c.requestedAt || old.completed_at>c.completedAt ||
          old.completed_at===c.completedAt && (old.run_id!==c.runId || old.manifest_sha256!==c.manifestSha256 || old.kind!==c.kind))){skipped++;continue;}
      changedCompletion=!sameTask || old.completed_at!==c.completedAt;
    }
    // An older scanner's undifferentiated "awaiting_import" is not a delivery receipt.
    const state=c?'awaiting_import':s.state==='awaiting_import'?'unknown':s.state;
    const result=upsert.run(s.videoId,s.taskId,s.batchId,state,queueReason(state,s.reason),input.observedAt,at,s.submittedAt);
    if(!result.changes){skipped++;continue;}
    if(c&&changedCompletion){
      saveCompletion.run(s.videoId,v.taskId,c.batchId,c.userId,s.submittedAt,c.kind,c.requestedAt,c.completedAt,c.runId,c.manifestSha256);
      if(v.groupId)deliveredGroups.add(v.groupId);
    }
    saved++;
    if(s.state==='cancelled'&&s.taskId){
      const owner=getUser(db,v.userId)!;
      appendWorkspaceEvent(db,owner,v.videoId,'discarded',{reason:'editing_withdrawn'},input.observedAt);
    }
  }
  for(const groupId of deliveredGroups)reconcileEditingTaskIssues(db,groupId,at);
  return {saved,skipped};
}
