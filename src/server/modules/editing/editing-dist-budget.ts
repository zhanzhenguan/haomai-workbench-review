import {ApiError,DAY} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';

type Rejection='disk'|'capacity';
// Quotas use a day number as their bucket. Rejection scopes include the UTC day,
// leaving the bucket free for the exact instant at the rolling 24-hour boundary.
const rejectionScope=(kind:Rejection,at:number)=>`reject:${kind}:${Math.floor(at/DAY)}`;
export function recordEditingRejection(db:LedgerDatabase,kind:Rejection,at:number){
  db.prepare(`INSERT INTO editing_dist_budgets(scope,bucket,count,bytes) VALUES(?,?,1,0)
    ON CONFLICT(scope,bucket) DO UPDATE SET count=count+1`).run(rejectionScope(kind,at),at);
}
export function readEditingRejections(db:LedgerDatabase,at:number){
  const start=at-DAY;
  const sums=db.prepare<[string,string,number,number],{n:number}>(`SELECT coalesce(sum(count),0) n FROM editing_dist_budgets
    WHERE scope IN (?,?) AND bucket>? AND bucket<=?`);
  const total=(kind:Rejection)=>sums.get(rejectionScope(kind,start),rejectionScope(kind,at),start,at)!.n;
  return {disk:total('disk'),capacity:total('capacity')};
}
export function pruneEditingBudgets(db:LedgerDatabase,at:number){
  db.prepare(`DELETE FROM editing_dist_budgets WHERE (scope GLOB 'reject:*' AND bucket<=?)
    OR (scope NOT GLOB 'reject:*' AND bucket<?)`).run(at-DAY,Math.floor(at/DAY));
}

export function chargeEditingBudget(db:LedgerDatabase,scope:string,at:number,count:number,bytes:number,
  countLimit:number,byteLimit:number){
  const day=Math.floor(at/DAY);
  const result=db.prepare(`INSERT INTO editing_dist_budgets VALUES(?,?,?,?)
    ON CONFLICT(scope,bucket) DO UPDATE SET count=count+excluded.count,bytes=bytes+excluded.bytes
    WHERE count+excluded.count<=? AND bytes+excluded.bytes<=?`)
    .run(scope,day,count,bytes,countLimit,byteLimit);
  if(!result.changes||count>countLimit||bytes>byteLimit)
    throw new ApiError(429,'EDITING_CAPACITY','剪辑上报或上传已到今日上限，稍后再试',
      {retryAfter:Math.ceil(((day+1)*DAY-at)/1000)});
}
