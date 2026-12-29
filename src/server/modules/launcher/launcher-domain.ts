import {createHash,createHmac} from 'node:crypto';
import type {FastifyRequest} from 'fastify';
import {ApiError,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {permissionFlags,isolatedParams} from '../../auth/permission-flags.js';
import {isTeamLead} from '../../auth/team-access.js';
import {adDate} from '../ads/ads-ad-data.js';
import type {LauncherControl,LauncherStatus,LauncherTalent} from '../../../shared/core/launcher.js';

export const MINUTE=60000,LEASE=120000;
export type Machine={id:string;group_id:string;name:string;key_hash:string|null;code_hash:string|null;code_expires_at:number|null;paired_at:number|null;revoked_at:number|null;last_seen_at:number|null;state:string;running_talents_json:string};
type Talent={id:string;name:string};
export const hash=(kind:string,value:string)=>createHash('sha256').update('haomai-launcher:'+kind+':'+value).digest('hex');
// Re-derive an unpaired code for authorized status reads without persisting it.
export const codeFor=(secret:string,id:string,expires:number)=>String(Number(BigInt('0x'+createHmac('sha256',secret).update('launcher-pair:'+id+':'+expires).digest('hex'))%1000000n)).padStart(6,'0');
export const forbidden=()=>{throw new ApiError(403,'FORBIDDEN','只有管理员、爆发组组长和小组长能看，小组长只能看');};
export function createLauncher(db:LedgerDatabase,config:Config,now:()=>number){
 function groupFor(actor:UserRow,write=false){
  if(actor.status!=='active'||(actor.role!=='admin'&&actor.role!=='leader'&&!isTeamLead(actor))||(write&&actor.role!=='admin'&&actor.role!=='leader'))return forbidden();
  const g=db.prepare(permissionFlags.isolateDemo?"SELECT id FROM groups WHERE demo=? AND (name='爆发组' OR demo=1 AND name='爆发组（演示）')":"SELECT id FROM groups WHERE name='爆发组' AND demo=?").get(actor.demo) as {id:string}|undefined;
  if(!g||(actor.role!=='admin'&&actor.group_id!==g.id))return forbidden();return g.id;
 }
 function machine(req:FastifyRequest){
  const bearer=req.headers.authorization;
  const m=typeof bearer==='string'&&/^Bearer [A-Za-z0-9_-]{43}$/.test(bearer)?db.prepare(permissionFlags.isolateDemo?'SELECT m.* FROM launcher_machines m JOIN groups g ON g.id=m.group_id WHERE m.key_hash=? AND (g.demo=0 OR ?=0)':'SELECT * FROM launcher_machines WHERE key_hash=?').get(hash('key',bearer.slice(7)),...isolatedParams(Number(config.production))) as Machine|undefined:undefined;
  if(!m||m.revoked_at!==null)throw new ApiError(401,'LAUNCHER_REVOKED','这台电脑已被停用，请重新配对');return m;
 }
 const expire=(at:number)=>db.prepare("UPDATE launcher_plans SET state='unknown',result_at=? WHERE state='reserved' AND created_at<=?").run(at,at-15*MINUTE);
 function control(group:string):LauncherControl{const c=db.prepare('SELECT * FROM launcher_controls WHERE group_id=?').get(group) as {paused:number;paused_by:string|null;paused_at:number|null}|undefined;return {paused:!!c?.paused,pausedBy:c?.paused_by??null,pausedAt:c?.paused_at??null};}
 const catalog=(group:string)=>db.prepare('SELECT id,name FROM library_talents WHERE deleted_at IS NULL AND demo=(SELECT demo FROM groups WHERE id=?) ORDER BY name,id').all(group) as Talent[];
 function resolveTalents(group:string,values:string[]){const all=catalog(group),unknown=[...new Set(values.filter(n=>!all.some(t=>t.name===n)))];if(unknown.length)throw new ApiError(422,'TALENT_UNKNOWN','达人名没有对上角色库',{unknown});return [...new Set(values)].map(n=>all.find(t=>t.name===n)!);}
 function row(group:string,t:Talent,at:number):LauncherTalent{
  const limit=db.prepare('SELECT limit_fen FROM launcher_limits WHERE group_id=? AND talent_id=?').pluck().get(group,t.id) as number|undefined;
  const sums=db.prepare("SELECT COALESCE(SUM(budget_fen),0) builtFen,COALESCE(SUM(state='unknown'),0) unknownCount FROM launcher_plans WHERE group_id=? AND talent_id=? AND day=? AND state!='not_submitted'").get(group,t.id,adDate(at)) as {builtFen:number;unknownCount:number};
  return {talentId:t.id,name:t.name,limitFen:limit??0,...sums};
 }
 function assertLease(m:Machine,t:Talent,leaseId:string,at:number){
  if(!db.prepare('SELECT 1 FROM launcher_leases WHERE talent_id=? AND machine_id=? AND lease_id=? AND expires_at>?').get(t.id,m.id,leaseId,at))throw new ApiError(409,'LEASE_LOST','锁已失效，请重新借');
 }
 function assertBudget({name,builtFen,limitFen}:LauncherTalent,added:bigint){
  if(limitFen===0)throw new ApiError(422,'NO_LIMIT','还没设上限');
  if(BigInt(builtFen)+added>BigInt(limitFen))throw new ApiError(409,'DAILY_LIMIT','今天到上限了',{name,builtFen,limitFen});
 }
 function status(actor:UserRow,at:number):LauncherStatus{
  const group=groupFor(actor);expire(at);const all=catalog(group),talents=all.map(t=>row(group,t,at));
  const ms=db.prepare('SELECT * FROM launcher_machines WHERE group_id=? AND revoked_at IS NULL ORDER BY created_at,id').all(group) as Machine[];
  const unknownNames=[...new Set(ms.flatMap(m=>JSON.parse(m.running_talents_json) as string[]).filter(n=>!all.some(t=>t.name===n)))];
  return {...control(group),machines:ms.map(m=>({id:m.id,name:m.name,online:m.paired_at!==null&&m.last_seen_at!==null&&m.last_seen_at>at-90000,lastSeenAt:m.last_seen_at,state:m.state,
   runningTalents:(db.prepare('SELECT t.name FROM launcher_leases l JOIN library_talents t ON t.id=l.talent_id WHERE l.machine_id=? AND l.expires_at>? AND t.deleted_at IS NULL ORDER BY t.name').all(m.id,at) as {name:string}[]).map(t=>t.name),
   pendingCode:actor.role!=='member'&&m.code_hash&&m.code_expires_at!==null&&m.code_expires_at>at?codeFor(config.sessionSecret,m.id,m.code_expires_at):null,codeExpiresAt:m.code_expires_at})),talents,
   totals:{builtFen:talents.reduce((s,t)=>s+t.builtFen,0),limitFen:talents.reduce((s,t)=>s+t.limitFen,0)},unknownNames};
 }
 function worker<T>(req:FastifyRequest,work:(m:Machine,at:number)=>T){return db.transaction(()=>{const m=machine(req);return work(m,now());}).immediate();}
 return {groupFor,expire,control,catalog,resolveTalents,row,assertLease,assertBudget,status,worker};
}