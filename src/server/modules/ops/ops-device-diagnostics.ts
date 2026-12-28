import type {FastifyRequest} from 'fastify';
import type {HealthList,HealthRow} from '../../../shared/workspace/device-health-view.js';
import {ApiError,DAY,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {compareClientVersions,latestReleaseVersion} from '../perf/perf-store.js';
import {deviceLimits,type DeviceSignal} from './ops-device-diagnostic-store.js';

const forbidden=()=>new ApiError(403,'DEVICE_SCOPE','只有管理员和本组组长能看同事电脑健康');
export function scope(actor:UserRow){
  if(actor.role==='admin')return {sql:'u.demo=? AND c.demo=u.demo',args:[actor.demo]};
  if(actor.role==='leader'&&actor.group_id)return {sql:'u.demo=? AND c.demo=u.demo AND u.group_id=?',args:[actor.demo,actor.group_id]};
  throw forbidden();
}
export function requireDeviceScope(db:LedgerDatabase,actor:UserRow,id:string){
  const {sql,args}=scope(actor);
  const client=db.prepare('SELECT c.id,c.log_pull FROM clients c JOIN users u ON u.id=c.user_id WHERE c.id=? AND '+sql).get(id,...args) as {id:string;log_pull:number}|undefined;
  if(!client)throw forbidden();
  return client;
}
export function requireReportingDevice(db:LedgerDatabase,req:FastifyRequest){
  const {session,user}=req.auth!;
  const deviceId=session.device_id;
  if(session.kind!=='token'||!deviceId||req.headers['x-device-id']!==deviceId)throw new ApiError(403,'DEVICE_REQUIRED','请用已登录的好麦设备上报');
  const client=db.prepare('SELECT id FROM clients WHERE user_id=? AND device_id=? AND demo=?').get(user.id,deviceId,user.demo) as {id:string}|undefined;
  if(!client)throw new ApiError(403,'DEVICE_UNKNOWN','设备未登记');
  return {id:client.id,deviceId};
}
type DeviceRow={id:string;name:string;user_name:string;version:string|null;heartbeat_at:number|null;user_id:string};
export function deviceRows(db:LedgerDatabase,actor:UserRow){
  const {sql,args}=scope(actor);
  return db.prepare('SELECT c.id,c.name,c.user_id,u.name user_name,c.version,c.heartbeat_at FROM clients c JOIN users u ON u.id=c.user_id WHERE '+sql).all(...args) as DeviceRow[];
}
export function deviceHealthList(db:LedgerDatabase,actor:UserRow,at:number,minVersion:string,signals:DeviceSignal[],machines=deviceRows(db,actor)):HealthList{
  const {sql,args}=scope(actor),cutoff=at-deviceLimits.days*DAY;
  const latest=latestReleaseVersion([minVersion,...machines.map(c=>c.version??'')])??null;
  // A ready event identifies the reporting computer. Older hosts can use verified queue evidence of the same task.
  const receipt=db.prepare(`SELECT e.received_at - coalesce(
      CASE WHEN json_type(e.payload_json,'$.data.completedAt')='text'
        THEN round((julianday(json_extract(e.payload_json,'$.data.completedAt'))-2440587.5)*86400000) END,
      q.completed_at) AS ms
    FROM video_events e JOIN videos v ON v.id=e.video_id AND v.user_id=e.user_id
    LEFT JOIN source_files s ON s.video_id=e.video_id AND s.user_id=e.user_id
    LEFT JOIN editing_queue_completions q ON q.video_id=e.video_id AND q.user_id=e.user_id
      AND q.task_id=json_extract(s.source_json,'$.taskId') AND q.making_since=v.submitted_at
    WHERE e.user_id=? AND e.client_id=? AND e.type='ready' AND e.occurred_at>=? AND e.received_at>=? AND e.occurred_at>=v.submitted_at
      AND ms IS NOT NULL AND ms>=0 ORDER BY e.received_at DESC LIMIT 1`);
  // Attribute a missing receipt to the actual submitting computer, never every device of its owner.
  const overdue=db.prepare(`SELECT sent.client_id id,count(*) n FROM editing_queue_completions q
    JOIN videos v ON v.id=q.video_id AND v.user_id=q.user_id AND v.status='making' AND v.submitted_at=q.making_since AND v.merged_into_video_id IS NULL
    JOIN source_files s ON s.video_id=v.id AND s.user_id=v.user_id AND json_extract(s.source_json,'$.taskId')=q.task_id
    JOIN video_events sent ON sent.rowid=(SELECT e.rowid FROM video_events e WHERE e.video_id=v.id AND e.user_id=v.user_id AND e.type='submitted'
      AND e.occurred_at>=q.making_since ORDER BY e.occurred_at DESC,e.rowid DESC LIMIT 1)
    JOIN clients c ON c.id=sent.client_id JOIN users u ON u.id=c.user_id AND u.id=v.user_id
    WHERE `+sql+` AND q.completed_at<=? AND NOT EXISTS(SELECT 1 FROM video_events e WHERE e.video_id=v.id AND e.user_id=v.user_id
      AND e.type IN ('ready','imported','exported','discarded') AND e.occurred_at>=q.making_since) GROUP BY sent.client_id`).all(...args,at-30*60000) as {id:string;n:number}[];
  const waiting=new Map(overdue.map(r=>[r.id,r.n]));
  const byDevice=new Map(signals.map(signal=>[signal.id,signal]));
  const devices=machines.map((c):HealthRow=>{
    const signal=byDevice.get(c.id);
    const health=signal?.at===c.heartbeat_at?signal?.health??null:null;
    const old=!!latest&&!!c.version&&compareClientVersions(c.version,latest)<0||['available','downloading','ready','installing','download-failed','install-failed'].includes(health?.updater??'');
    const failures=signal?.failures??0,overdue=waiting.get(c.id)??0,issues:string[]=[];
    if(overdue)issues.push('交件超半小时未收');
    if(signal?.consecutive)issues.push('A2E 连续失败');
    if(health?.stuck)issues.push('本机任务卡住');
    if(health?.updater.endsWith('-failed'))issues.push('更新失败');
    if(old)issues.push('版本落后');
    return {clientId:c.id,userName:c.user_name,deviceName:c.name,version:c.version,heartbeatAt:c.heartbeat_at,health,
      receiptMs:(receipt.get(c.user_id,c.id,cutoff,cutoff) as {ms:number}|undefined)?.ms??null,overdue,a2eFailures:failures,issues,old};
  });
  devices.sort((a,b)=>Number(!!b.issues.length)-Number(!!a.issues.length)||b.overdue-a.overdue||b.issues.length-a.issues.length||a.userName.localeCompare(b.userName,'zh-CN'));
  return {devices,at,latest};
}
