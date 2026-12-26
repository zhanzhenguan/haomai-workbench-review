import {z} from 'zod';
import {DAY} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {EditingGroup} from './editing-dist-config.js';
import {completionInput,makingQueueItems,QUEUE_MAX_AGE,saveEditingQueueItems,type EditingSnapshot,type MakingQueueItem} from './editing-queue-snapshot.js';

import {chinaDay,firstDay} from './editing-dist-retention.js';
export {pruneQueueDaily} from './editing-dist-retention.js';
export const queueRootKey=(root:string)=>root.trim().replaceAll('\\','/').replace(/\/+$/u,'').toLowerCase();
const count=z.number().int().nonnegative();
const taskInput=z.object({
  taskId:z.string().min(1).max(200),batchId:z.string().min(1).max(200).nullable(),
  status:z.enum(['queued','editing','delivering','unmatched','failed','cancelled','completed','unknown']),
  updatedAt:z.iso.datetime({offset:true}),claimedAt:z.iso.datetime({offset:true}).optional(),
  reason:z.string().max(500).optional(),completion:z.unknown().optional(),
});
const rootInput=z.object({
  root:z.string().min(1).max(4096).refine(root=>root===queueRootKey(root),'根路径须小写、使用正斜杠且去掉末尾分隔符'),
  held:count,queued:count,returned:count,withdrawn:count,delivered:count,
  overdue:z.array(z.string().refine(id=>id.trim().length>0,'任务号不能为空')).max(20),
  tasks:z.array(taskInput).max(500).optional(),
});
export const queueSnapshotInput=z.object({
  tasksOnly:z.literal(true).optional(),
  snapshotAt:z.iso.datetime({offset:true}).refine(value=>Date.parse(value)%60_000===0&&!/\.\d*[1-9]/u.test(value),
    '快照时刻须取整到分钟'),
  roots:z.array(rootInput).min(1)
    .refine(roots=>new Set(roots.map(root=>root.root)).size===roots.length,'根路径不能重复')
    .refine(roots=>roots.reduce((n,r)=>n+(r.tasks?.length??0),0)<=500,'快照最多 500 条任务'),
});
export type QueueSnapshot=z.infer<typeof queueSnapshotInput>;
type DailyCounts=Omit<z.infer<typeof rootInput>,'root'|'overdue'|'tasks'>;

// Called inside the same transaction as the event receipt and aggregate counts.
function applyTasks(db:LedgerDatabase,group:EditingGroup,snapshot:QueueSnapshot,observedAt:number,now:number) {
  const tasks=snapshot.roots.flatMap(root=>root.tasks??[]);
  if(!tasks.length||observedAt>now||observedAt<now-QUEUE_MAX_AGE)return;
  const inventory=makingQueueItems(db,group.demo,[group.id],null);
  const byTask=new Map<string,MakingQueueItem|null>();
  for(const v of inventory)if(v.taskId)byTask.set(v.taskId,byTask.has(v.taskId)?null:v);
  const seen=new Set<string>(),duplicates=new Set<string>();
  for(const t of tasks){if(seen.has(t.taskId))duplicates.add(t.taskId);seen.add(t.taskId);}
  const items:EditingSnapshot['items']=[];
  for(const t of tasks) {
    const v=byTask.get(t.taskId);
    if(!v||duplicates.has(t.taskId))continue;
    const batch=v.batchId??/^([a-f0-9-]{36})\.\d+$/i.exec(t.taskId)?.[1]??null;
    if(batch!==t.batchId)continue;
    const updated=Date.parse(t.updatedAt),claimed=t.claimedAt?Date.parse(t.claimedAt):0;
    // snapshotAt is the start of the sampling minute. Updates in that minute can belong to this observation.
    if(Math.max(updated,claimed)>Math.min(now,observedAt+59_999))continue;
    const active=t.status==='queued'||t.status==='editing'||t.status==='delivering';
    if(!active&&(updated<observedAt-2*DAY||updated<v.submittedAt))continue;
    let state:EditingSnapshot['items'][number]['state'];
    switch(t.status) {
      case 'queued': case 'editing': case 'delivering':
        state=t.status==='queued'&&!t.claimedAt?'queued':Math.max(updated,claimed)>=observedAt-QUEUE_MAX_AGE?'running':'unknown';
        break;
      case 'unmatched': state='returned'; break;
      default: state=t.status;
    }
    const completion=state==='completed'?completionInput.safeParse(t.completion):undefined;
    if(completion&&!completion.success)continue;
    items.push({videoId:v.videoId,taskId:v.taskId,batchId:v.batchId,submittedAt:v.submittedAt,
      updatedAt:v.updatedAt,state,reason:t.reason??'',completion:completion?.data});
  }
  saveEditingQueueItems(db,inventory,{observedAt,items},now,true);
}

export function saveQueueSnapshot(db:LedgerDatabase,group:EditingGroup,windowKey:string,eventId:string,snapshot:QueueSnapshot,now:number){
  const groupId=group.id;
  const at=Date.parse(snapshot.snapshotAt),day=chinaDay(at);
  applyTasks(db,group,snapshot,at,now);
  if(snapshot.tasksOnly)return;
  const roots=snapshot.roots.map(({tasks:_,...counts})=>counts);
  db.prepare(`INSERT INTO editing_dist_queue_snapshots VALUES(?,?,?,?,?) ON CONFLICT(group_id,window_key) DO UPDATE SET
    event_id=excluded.event_id,snapshot_at=excluded.snapshot_at,json=excluded.json
    WHERE (excluded.snapshot_at,excluded.event_id)>(editing_dist_queue_snapshots.snapshot_at,editing_dist_queue_snapshots.event_id)`)
    .run(groupId,windowKey,eventId,at,JSON.stringify({snapshotAt:snapshot.snapshotAt,roots}));
  if(day<firstDay(now)||day>chinaDay(now))return;
  const save=db.prepare(`INSERT INTO editing_dist_queue_daily VALUES(?,?,?,?,?,?,?) ON CONFLICT(group_id,day,root) DO UPDATE SET
    window_key=excluded.window_key,event_id=excluded.event_id,snapshot_at=excluded.snapshot_at,json=excluded.json
    WHERE (excluded.snapshot_at,excluded.event_id)>(editing_dist_queue_daily.snapshot_at,editing_dist_queue_daily.event_id)`);
  for(const {root,overdue:_,...counts} of roots)
    save.run(groupId,day,root,windowKey,eventId,at,JSON.stringify(counts));
}

export function readQueueSnapshots(db:LedgerDatabase,groupId:string,now:number){
  const latest=db.prepare(`SELECT window_key,event_id,json FROM editing_dist_queue_snapshots
    WHERE group_id=? ORDER BY window_key`).all(groupId) as {window_key:string;event_id:string;json:string}[];
  const daily=db.prepare(`SELECT day,root,window_key,snapshot_at,json FROM editing_dist_queue_daily
    WHERE group_id=? AND day BETWEEN ? AND ? ORDER BY day DESC,root`).all(groupId,firstDay(now),chinaDay(now)) as
    {day:string;root:string;window_key:string;snapshot_at:number;json:string}[];
  return {
    latest:latest.map(row=>({window:row.window_key,eventId:row.event_id,...JSON.parse(row.json) as QueueSnapshot})),
    daily:daily.map(row=>({day:row.day,root:row.root,window:row.window_key,snapshotAt:new Date(row.snapshot_at).toISOString(),
      ...JSON.parse(row.json) as DailyCounts})),
  };
}

export function readQueueSummary(db:LedgerDatabase,groupId:string){
  const latest=db.prepare<[string],{json:string}>(`SELECT json FROM editing_dist_queue_snapshots
    WHERE group_id=? ORDER BY snapshot_at DESC,event_id DESC,window_key LIMIT 1`).get(groupId);
  if(!latest)return null;
  const {snapshotAt,roots}=JSON.parse(latest.json) as QueueSnapshot;
  return roots.reduce((summary,root)=>{
    summary.queued+=root.queued;
    summary.held+=root.held;
    summary.delivered+=root.delivered;
    summary.returned+=root.returned;
    summary.withdrawn+=root.withdrawn;
    summary.overdue+=root.overdue.length;
    return summary;
  },{snapshotAt,queued:0,held:0,delivered:0,returned:0,withdrawn:0,overdue:0});
}
