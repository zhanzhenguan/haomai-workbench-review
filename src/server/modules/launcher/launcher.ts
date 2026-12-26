import {permissionFlags,isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {isTeamLead} from '../../auth/team-access.js';
import {adDate} from '../ads/ad-data.js';
import type {LauncherControl,LauncherLeaseBusy,LauncherPrecheck,LauncherStatus,LauncherTalent} from '../../../shared/core/launcher.js';

const MINUTE=60000,LEASE=120000;
type Machine={id:string;group_id:string;name:string;key_hash:string|null;code_hash:string|null;code_expires_at:number|null;paired_at:number|null;revoked_at:number|null;last_seen_at:number|null;state:string;running_talents_json:string};
type Talent={id:string;name:string};
const text=z.string().max(200),names=z.array(text.min(1)).max(200);
const fen=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const pair=z.object({code:z.string().regex(/^\d{6}$/),hostname:text,version:text}).strict();
const heartbeat=z.object({version:text,state:z.enum(['idle','running','paused','error']),runningTalents:names,message:z.string().max(1000).nullish()}).strict();
const lease=z.discriminatedUnion('action',[
 z.object({action:z.literal('acquire'),talents:names.min(1)}).strict(),
 z.object({action:z.literal('renew'),leaseId:z.string().uuid()}).strict(),
 z.object({action:z.literal('release'),leaseId:z.string().uuid()}).strict()
]);
const precheck=z.object({leaseId:z.string().uuid(),talent:text.min(1),budgetFen:fen.positive()}).strict();
const reserve=z.object({leaseId:z.string().uuid(),plans:z.array(z.object({eventId:z.string().uuid(),talent:text.min(1),budgetFen:fen.positive(),planType:text.min(1),scheduledAt:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable()}).strict()).min(1).max(200)}).strict();
const result=z.object({results:z.array(z.object({eventId:z.string().uuid(),result:z.enum(['confirmed','not_submitted','unknown'])}).strict()).min(1).max(200)}).strict();
const hash=(kind:string,value:string)=>createHash('sha256').update('haomai-launcher:'+kind+':'+value).digest('hex');
// Re-derive an unpaired code for authorized status reads without persisting it.
const codeFor=(secret:string,id:string,expires:number)=>String(Number(BigInt('0x'+createHmac('sha256',secret).update('launcher-pair:'+id+':'+expires).digest('hex'))%1000000n)).padStart(6,'0');
const forbidden=()=>{throw new ApiError(403,'FORBIDDEN','只有管理员、爆发组组长和小组长能看，小组长只能看');};
export function registerLauncher(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>){
 const attempts=new Map<string,number[]>();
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
 app.post('/api/launcher/pair',async req=>{
  const at=now();for(const [ip,times]of attempts)if(!times.some(t=>t>at-MINUTE))attempts.delete(ip);
  const times=(attempts.get(req.ip)||[]).filter(t=>t>at-MINUTE);attempts.set(req.ip,times);
  if(times.length>=10)throw new ApiError(400,'CODE_INVALID','码不对，或者已经过期了');times.push(at);
  const parsed=pair.safeParse(req.body);if(!parsed.success)throw new ApiError(400,'CODE_INVALID','码不对，或者已经过期了');
  return db.transaction(()=>{const p=parsed.data,m=db.prepare(permissionFlags.isolateDemo?'SELECT m.* FROM launcher_machines m JOIN groups g ON g.id=m.group_id WHERE m.code_hash=? AND m.code_expires_at>? AND m.paired_at IS NULL AND m.revoked_at IS NULL AND (g.demo=0 OR ?=0)':'SELECT * FROM launcher_machines WHERE code_hash=? AND code_expires_at>? AND paired_at IS NULL AND revoked_at IS NULL').get(hash('code',p.code),at,...isolatedParams(Number(config.production))) as Machine|undefined;
   if(!m)throw new ApiError(400,'CODE_INVALID','码不对，或者已经过期了');const key=randomBytes(32).toString('base64url');
   db.prepare('UPDATE launcher_machines SET key_hash=?,code_hash=NULL,code_expires_at=NULL,paired_at=?,hostname=?,version=?,last_seen_at=? WHERE id=?').run(hash('key',key),at,p.hostname,p.version,at,m.id);
   return {machineId:m.id,name:m.name,key};
  }).immediate();
 });
 app.post('/api/launcher/heartbeat',async req=>worker(req,(m,at)=>{
  const p=heartbeat.parse(req.body);expire(at);db.prepare('UPDATE launcher_machines SET version=?,state=?,running_talents_json=?,message=?,last_seen_at=? WHERE id=?').run(p.version,p.state,JSON.stringify(p.runningTalents),p.message??'',at,m.id);
  return {serverTime:at,name:m.name,...control(m.group_id),talents:catalog(m.group_id).filter(t=>p.runningTalents.includes(t.name)).map(t=>{const r=row(m.group_id,t,at);return {name:r.name,builtFen:r.builtFen,limitFen:r.limitFen};})};
 }));
 app.post('/api/launcher/lease',async req=>worker(req,(m,at)=>{
  const p=lease.parse(req.body);
  if(p.action==='release'){db.prepare('DELETE FROM launcher_leases WHERE machine_id=? AND lease_id=?').run(m.id,p.leaseId);return {released:true};}
  if(p.action==='renew'){
   const rows=db.prepare('SELECT expires_at,lease_size FROM launcher_leases WHERE machine_id=? AND lease_id=?').all(m.id,p.leaseId) as {expires_at:number;lease_size:number}[];
   if(!rows.length||rows.length!==rows[0].lease_size||rows.some(r=>r.expires_at<=at))throw new ApiError(409,'LEASE_LOST','锁已失效，请重新借');
   db.prepare('UPDATE launcher_leases SET expires_at=? WHERE machine_id=? AND lease_id=?').run(at+LEASE,m.id,p.leaseId);return {expiresAt:at+LEASE};
  }
  if(control(m.group_id).paused)throw new ApiError(423,'LAUNCHER_PAUSED','已全停');
  const ts=resolveTalents(m.group_id,p.talents),busy=ts.flatMap(t=>{const other=db.prepare('SELECT m.name FROM launcher_leases l JOIN launcher_machines m ON m.id=l.machine_id WHERE l.talent_id=? AND l.machine_id!=? AND l.expires_at>? AND m.revoked_at IS NULL').get(t.id,m.id,at) as {name:string}|undefined;return other?[{name:t.name,machineName:other.name}]:[];});
  if(busy.length)throw new ApiError(409,'TALENT_BUSY','别的电脑正在投',{busy});
  const loginBusy=db.prepare(`SELECT t.name,m.name AS machineName FROM launcher_leases l
   JOIN launcher_machines m ON m.id=l.machine_id JOIN library_talents t ON t.id=l.talent_id
   WHERE m.group_id=? AND m.id!=? AND m.revoked_at IS NULL AND l.expires_at>?
   ORDER BY m.id,t.name`).all(m.group_id,m.id,at) as LauncherLeaseBusy[];
  if(loginBusy.length)throw new ApiError(409,'LOGIN_BUSY','同组的另一台电脑正在投',{busy:loginBusy});
  const leaseId=randomUUID();for(const t of ts)db.prepare('INSERT INTO launcher_leases VALUES(?,?,?,?,?) ON CONFLICT(talent_id) DO UPDATE SET machine_id=excluded.machine_id,lease_id=excluded.lease_id,expires_at=excluded.expires_at,lease_size=excluded.lease_size').run(t.id,m.id,leaseId,at+LEASE,ts.length);
  return {leaseId,expiresAt:at+LEASE};
 }));
 app.post('/api/launcher/precheck',async req=>worker(req,(m,at):LauncherPrecheck=>{
  const p=precheck.parse(req.body);
  if(control(m.group_id).paused)throw new ApiError(423,'LAUNCHER_PAUSED','已全停');
  const [t]=resolveTalents(m.group_id,[p.talent]);
  assertLease(m,t,p.leaseId,at);
  const current=row(m.group_id,t,at);
  assertBudget(current,BigInt(p.budgetFen));
  return {allowed:true,day:adDate(at),builtFen:current.builtFen,limitFen:current.limitFen};
 }));
 app.post('/api/launcher/reserve',async req=>worker(req,(m,at)=>{
  const p=reserve.parse(req.body);expire(at);
  if(new Set(p.plans.map(p=>p.eventId)).size!==p.plans.length)throw new ApiError(400,'VALIDATION','同一批不能重复 eventId');
  const existing=p.plans.map(plan=>db.prepare('SELECT * FROM launcher_plans WHERE event_id=?').get(plan.eventId) as {machine_id:string;response_json:string}|undefined);
  if(existing.some(e=>e&&e.machine_id!==m.id))throw new ApiError(409,'LEASE_LOST','这笔预占属于别的电脑');
  // An accepted retry returns its original receipt even after midnight, pause or lease expiry.
  if(existing.every(Boolean))return JSON.parse(existing[0]!.response_json);
  if(control(m.group_id).paused)throw new ApiError(423,'LAUNCHER_PAUSED','已全停');
  const ts=resolveTalents(m.group_id,p.plans.map(p=>p.talent));
  for(const t of ts)assertLease(m,t,p.leaseId,at);
  const added=new Map<string,bigint>();for(const [i,plan]of p.plans.entries())if(!existing[i])added.set(plan.talent,(added.get(plan.talent)||0n)+BigInt(plan.budgetFen));
  const rows=ts.map(t=>row(m.group_id,t,at));for(const r of rows)assertBudget(r,added.get(r.name)||0n);
  const response={allowed:true,day:adDate(at),talents:rows.map(r=>({name:r.name,builtFen:r.builtFen+Number(added.get(r.name)||0n),limitFen:r.limitFen}))};
  for(const [i,plan]of p.plans.entries())if(!existing[i])db.prepare("INSERT INTO launcher_plans VALUES(?,?,?,?,?,?,?,?, 'reserved',?,NULL,?)").run(plan.eventId,m.id,m.group_id,ts.find(t=>t.name===plan.talent)!.id,response.day,plan.budgetFen,plan.planType,plan.scheduledAt,at,JSON.stringify(response));
  return response;
 }));
 app.post('/api/launcher/result',async req=>worker(req,(m,at)=>{const p=result.parse(req.body);expire(at);for(const r of p.results)db.prepare("UPDATE launcher_plans SET state=?,result_at=? WHERE event_id=? AND machine_id=? AND state='reserved'").run(r.result,at,r.eventId,m.id);return {ok:true};}));
 app.get('/api/launcher/status',{preHandler:auth},async req=>db.transaction(()=>status(req.auth!.user,now())).immediate());
 app.put('/api/launcher/control',{preHandler:auth},async req=>db.transaction(()=>{const actor=req.auth!.user,group=groupFor(actor,true),p=z.object({paused:z.boolean()}).strict().parse(req.body),at=now();db.prepare('INSERT INTO launcher_controls VALUES(?,?,?,?) ON CONFLICT(group_id) DO UPDATE SET paused=excluded.paused,paused_by=excluded.paused_by,paused_at=excluded.paused_at').run(group,+p.paused,actor.name,at);return control(group);}).immediate());
 app.put('/api/launcher/talents/:talentId/limit',{preHandler:auth},async req=>db.transaction(()=>{const group=groupFor(req.auth!.user,true),p=z.object({limitFen:fen}).strict().parse(req.body),id=(req.params as {talentId:string}).talentId,t=catalog(group).find(t=>t.id===id);if(!t)throw new ApiError(422,'TALENT_UNKNOWN','达人名没有对上角色库',{unknown:[id]});db.prepare('INSERT INTO launcher_limits VALUES(?,?,?) ON CONFLICT(group_id,talent_id) DO UPDATE SET limit_fen=excluded.limit_fen').run(group,id,p.limitFen);const at=now();expire(at);return row(group,t,at);}).immediate());
 app.post('/api/launcher/machines',{preHandler:auth},async req=>db.transaction(()=>{const group=groupFor(req.auth!.user,true),p=z.object({name:text.optional()}).strict().parse(req.body),at=now(),codeExpiresAt=at+10*MINUTE;let id:string,code:string;
  do{id=randomUUID();code=codeFor(config.sessionSecret,id,codeExpiresAt);}while(db.prepare('SELECT 1 FROM launcher_machines WHERE code_hash=?').get(hash('code',code)));
  const count=db.prepare('SELECT COUNT(*) FROM launcher_machines WHERE group_id=?').pluck().get(group) as number,name=p.name?.trim()||'投放电脑 '+(count+1);
  db.prepare('INSERT INTO launcher_machines(id,group_id,name,code_hash,code_expires_at,created_at) VALUES(?,?,?,?,?,?)').run(id,group,name,hash('code',code),codeExpiresAt,at);return {id,name,code,codeExpiresAt};
 }).immediate());
 app.delete('/api/launcher/machines/:id',{preHandler:auth},async req=>db.transaction(()=>{const group=groupFor(req.auth!.user,true),id=(req.params as {id:string}).id,m=db.prepare('SELECT * FROM launcher_machines WHERE id=? AND group_id=?').get(id,group) as Machine|undefined;if(!m)return forbidden();const revokedAt=m.revoked_at??now();db.prepare('UPDATE launcher_machines SET revoked_at=?,code_hash=NULL,code_expires_at=NULL WHERE id=?').run(revokedAt,id);db.prepare('DELETE FROM launcher_leases WHERE machine_id=?').run(id);return {revokedAt};}).immediate());
}
