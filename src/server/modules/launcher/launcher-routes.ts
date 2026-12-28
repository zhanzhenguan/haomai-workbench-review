import {randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {permissionFlags,isolatedParams} from '../../auth/permission-flags.js';
import {adDate} from '../ads/ads-ad-data.js';
import type {LauncherLeaseBusy,LauncherPrecheck} from '../../../shared/core/launcher.js';
import {LEASE,MINUTE,codeFor,createLauncher,forbidden,hash,type Machine} from './launcher-launcher.js';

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
export function registerLauncher(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>){
 const {groupFor,expire,control,catalog,resolveTalents,row,assertLease,assertBudget,status,worker}=createLauncher(db,config,now);
 const attempts=new Map<string,number[]>();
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