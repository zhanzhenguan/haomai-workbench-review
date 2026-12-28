// A job the producer stopped stays "queued" on the server with a reason: it waits for an administrator, not for the queue.
// assets_pending only means the uploads are still arriving, so that job is still in line.
export const cloneBlocked=(j:any)=>j?.status==='queued'&&!!j.blockedReason&&j.blockedReason!=='assets_pending';
export const BLOCKED_LABEL='停下了';
const BLOCKED_WAIT='等管理员处理';
// Administrators can resume or cancel it, so they see the producer's own reason; everyone else sees what happens next.
export const blockedNote=(j:any,user:any)=>user?.role==='admin'?String(j.blockedReason):j.generationRecovery?'核对原生成节点':BLOCKED_WAIT;
export const blockedLine=(j:any,user:any)=>user?.role==='admin'?BLOCKED_LABEL+'：'+String(j.blockedReason):BLOCKED_LABEL+'，'+blockedNote(j,user);
// Same rule as the server: a job not started yet, or stopped and waiting, may be cancelled by its owner, a leader of its
// group or an administrator. A job being worked on cannot.
export const cloneCancellable=(j:any,user:any)=>j?.status==='queued'&&(!j.startedAt||cloneBlocked(j))&&
 (j.userId===user?.id||user?.role==='admin'||user?.role==='leader'&&j.groupId===user?.groupId);
