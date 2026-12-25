import {z} from 'zod';
import type {LedgerDatabase} from '../../db.js';

const text=(limit:number)=>z.string().refine(value=>Array.from(value).length<=limit);
const windowInput=z.object({
  name:z.string().min(1).max(200),heartbeat:z.enum(['ACTIVE','PAUSED','unknown']),
  pauseReason:text(200).nullable(),stopped:z.boolean(),busy:z.boolean(),taskId:z.string().min(1).max(200).nullable(),
});
export const patrolInput=z.object({
  from:z.literal('hub'),working:z.boolean(),intakePaused:z.boolean(),
  pauseSource:z.enum(['upgrade','server']).nullable(),pauseReason:text(50).nullable(),
  windows:z.array(windowInput).max(8).refine(rows=>new Set(rows.map(w=>w.name)).size===rows.length),
  queuedOldestMinutes:z.number().int().nonnegative().nullable(),
  lastThreadFailure:z.object({at:z.iso.datetime({offset:true}),reason:text(200)}).nullable(),
  snapshotError:text(200).nullable(),
});
export type PatrolExtra=z.infer<typeof patrolInput>;

export function saveHubPatrol(db:LedgerDatabase,groupId:string,at:number,receivedAt:number,extra:PatrolExtra){
  db.prepare(`INSERT INTO editing_dist_hub_patrols(group_id,received_at,at,extra) VALUES(?,?,?,?)
    ON CONFLICT(group_id) DO UPDATE SET received_at=excluded.received_at,at=excluded.at,extra=excluded.extra
    WHERE excluded.at>=editing_dist_hub_patrols.at`).run(groupId,receivedAt,at,JSON.stringify(extra));
}

export function readHubPatrol(db:LedgerDatabase,groupId:string){
  const row=db.prepare<[string],{received_at:number;at:number;extra:string}>(
    'SELECT received_at,at,extra FROM editing_dist_hub_patrols WHERE group_id=?').get(groupId);
  if(!row)return null;
  const {from:_,...fields}=JSON.parse(row.extra) as PatrolExtra;
  return {receivedAt:new Date(row.received_at).toISOString(),at:new Date(row.at).toISOString(),...fields};
}
