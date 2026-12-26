import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ApiError,audit,type UserRow} from '../../auth/auth.js';
import type {Config} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import type {EditingGroup} from './editing-dist-config.js';
import {editingHelpReasonLimit} from '../../../shared/editing/editing-dist-ui.js';
import {buildUtf8Zip,readHmAgentAssetEntries} from './editing-agent-zip.js';
import {
  EDITING_AGENT_COMMAND_TTL_MS,
  EDITING_AGENT_OFFLINE_AFTER_MS,
  editingAgentAutomationStatuses,
  editingAgentCommandKinds,
  type AgentHeartbeatSnapshot,
  type EditingAgentCommandItem,
  type EditingAgentCommandKind,
  type EditingAgentCommandStatus,
  type EditingAgentGroupOverview,
  type EditingAgentKeyCreated,
  type EditingAgentKeyItem,
} from '../../../shared/editing/editing-agent.js';

const MINUTE=60_000;
const AGENT_TOKEN_RE=/^hma_[a-f0-9]{64}$/;
export const AGENT_MACHINE_ID_RE=/^[a-zA-Z0-9._-]{1,120}$/;
export const EDITING_AGENT_HEARTBEAT_LIMIT=64*1024;
export const EDITING_AGENT_RESULT_LIMIT=300*1024;

const iso=(at:number)=>new Date(at).toISOString();
const isoOrNull=(at:number|null)=>at===null?null:iso(at);
export const hashAgentToken=(token:string)=>createHash('sha256').update(token).digest('hex');

const charsMax=(limit:number,label='文本')=>
  z.string().refine(value=>[...value].length<=limit,`${label}最多 ${limit} 字`);
const pathText=z.string().max(1000);
const shortText=charsMax(240);
const nestedTime=z.string().max(64).nullable().optional();
const automationStatus=z.enum(editingAgentAutomationStatuses);

const shareProbeSchema=z.object({
  path:pathText,
  reachable:z.boolean(),
  latencyMs:z.number().min(0).max(3_600_000).nullable().optional(),
  error:shortText.nullable().optional(),
}).passthrough();

export const agentHeartbeatSchema=z.object({
  schemaVersion:z.literal(1),
  agentVersion:z.string().min(1).max(80),
  machineId:z.string().regex(AGENT_MACHINE_ID_RE,'machineId 格式不对'),
  hostName:z.string().min(1).max(200),
  at:z.iso.datetime({offset:true}),
  uptimeSeconds:z.number().min(0).max(1e12).nullable().optional(),
  packRoot:pathText.nullable().optional(),
  appVersion:z.string().max(80).nullable().optional(),
  resVersions:z.object({
    v5:z.string().max(80).nullable().optional(),
    render:z.string().max(80).nullable().optional(),
    ocr:z.string().max(80).nullable().optional(),
    asr:z.string().max(80).nullable().optional(),
  }).passthrough().nullable().optional(),
  disks:z.object({
    packFreeBytes:z.number().min(0).nullable().optional(),
    systemFreeBytes:z.number().min(0).nullable().optional(),
  }).passthrough().nullable().optional(),
  share:z.object({
    queueRoots:z.array(shareProbeSchema).max(16).default([]),
    hubDir:shareProbeSchema.nullable().optional(),
  }).passthrough().nullable().optional(),
  haomaiHost:z.object({
    running:z.boolean().nullable().optional(),
    pidCount:z.number().int().min(0).max(1000).nullable().optional(),
    outboxPendingLines:z.number().int().min(0).nullable().optional(),
    outboxDeadLetterLines:z.number().int().min(0).nullable().optional(),
    lastDeadLetterReason:shortText.nullable().optional(),
    lastSentAt:nestedTime,
    controlPaused:z.boolean().nullable().optional(),
    controlSource:z.string().max(80).nullable().optional(),
    controlReason:shortText.nullable().optional(),
    upgradeStuckMinutes:z.number().min(0).max(1e9).nullable().optional(),
  }).passthrough().nullable().optional(),
  roguePacks:z.array(z.object({
    path:pathText,
    version:z.string().max(80).nullable().optional(),
    reason:shortText.nullable().optional(),
  }).passthrough()).max(10).default([]),
  codex:z.object({
    processRunning:z.boolean().nullable().optional(),
    approvalConfigured:z.boolean().nullable().optional(),
    missingApprovalTools:z.array(z.string().max(120)).max(20).default([]),
    quotaUsedPercent:z.number().min(0).max(200).nullable().optional(),
    quotaExhausted:z.boolean().nullable().optional(),
    recentHttpErrors:z.number().int().min(0).default(0),
    recentApprovalDenied:z.number().int().min(0).default(0),
    lastErrorSnippet:shortText.nullable().optional(),
    hubAutomation:z.object({
      status:automationStatus,
      id:z.string().max(120).nullable().optional(),
      threadId:z.string().max(120).nullable().optional(),
      lastActivityAt:nestedTime,
    }).passthrough().nullable().optional(),
    windows:z.array(z.object({
      name:z.string().min(1).max(80),
      automationStatus:automationStatus,
      automationId:z.string().max(120).nullable().optional(),
      threadId:z.string().max(120).nullable().optional(),
      lastSessionActivityAt:nestedTime,
      checkpointBusy:z.boolean().nullable().optional(),
      checkpointTaskId:z.string().max(200).nullable().optional(),
      checkpointStage:shortText.nullable().optional(),
      checkpointUpdatedAt:nestedTime,
      lastIssue:shortText.nullable().optional(),
    }).passthrough()).max(16).default([]),
  }).passthrough().nullable().optional(),
  hub:z.object({
    working:z.boolean().nullable().optional(),
    stoppedWindows:z.array(z.string().max(80)).max(16).default([]),
    unansweredQuestions:z.array(z.object({
      window:z.string().min(1).max(80),
      since:nestedTime,
      excerpt:shortText.nullable().optional(),
    }).passthrough()).max(20).default([]),
    recentTodos:z.array(z.object({
      at:nestedTime,
      tag:z.string().max(80).nullable().optional(),
      line:shortText,
    }).passthrough()).max(10).default([]),
    lastFeedbackAt:nestedTime,
  }).passthrough().nullable().optional(),
  queue:z.object({
    queued:z.number().int().min(0).default(0),
    held:z.number().int().min(0).default(0),
    deliveredToday:z.number().int().min(0).nullable().optional(),
    returnedToday:z.number().int().min(0).nullable().optional(),
    oldestQueuedMinutes:z.number().min(0).nullable().optional(),
    activeClaims:z.array(z.object({
      window:z.string().min(1).max(80),
      taskId:z.string().max(200).nullable().optional(),
      title:shortText.nullable().optional(),
      claimedAt:nestedTime,
      idleMinutes:z.number().min(0).nullable().optional(),
    }).passthrough()).max(20).default([]),
    scanError:shortText.nullable().optional(),
  }).passthrough().nullable().optional(),
}).passthrough();

export const agentKeyCreateInput=z.object({
  label:z.string().trim().refine(value=>[...value].length<=80,'密钥名称最多 80 字').optional(),
}).strict();

export const agentInstallerInput=z.object({
  label:z.string().trim().refine(value=>[...value].length<=80,'密钥名称最多 80 字').optional(),
  packRoot:z.string().trim().max(400).transform(value=>value||null).nullable().optional(),
}).strict();

const emptyPayload=z.object({}).strict().default({});
const fetchDiagPayload=z.object({
  tailLines:z.number().int().min(10).max(500).default(200),
}).strict().default({tailLines:200});
const replyHubPayload=z.object({
  text:z.string().trim().min(1,'回复内容不能为空').refine(value=>[...value].length<=1000,'回复内容最多 1000 字'),
  targetWindow:z.string().trim().max(80).transform(value=>value||null).nullable().optional(),
  helpEventId:z.uuid().transform(value=>value.toLowerCase()).nullable().optional(),
}).strict();

export const agentCommandCreateInput=z.object({
  machineId:z.string().regex(AGENT_MACHINE_ID_RE,'machineId 格式不对').nullable().optional(),
  kind:z.enum(editingAgentCommandKinds),
  payload:z.record(z.string(),z.unknown()).optional(),
}).strict();

export const agentCommandResultInput=z.object({
  status:z.enum(['done','failed']),
  result:z.record(z.string(),z.unknown()).nullable().optional(),
  errorText:z.string().max(4000).nullable().optional(),
}).strict();

export type AuthenticatedEditingAgent={
  keyId:string;
  demo:number;
  group:EditingGroup;
  machineId:string;
};

type KeyRow={
  id:string;
  demo:number;
  group_id:string;
  label:string;
  token_prefix:string;
  created_at:number;
  created_by:string;
  revoked_at:number|null;
  revoked_by:string|null;
  last_seen_at:number|null;
};

type MachineRow={
  machine_id:string;
  host_name:string;
  agent_version:string;
  received_at:number;
  reported_at:number;
  snapshot_json:string;
};

type CommandRow={
  id:string;
  demo:number;
  group_id:string;
  machine_id:string|null;
  kind:EditingAgentCommandKind;
  payload_json:string;
  status:EditingAgentCommandStatus;
  created_at:number;
  created_by:string;
  delivered_at:number|null;
  completed_at:number|null;
  result_json:string|null;
  error_text:string|null;
};

const unauthorized=()=>new ApiError(401,'EDITING_AGENT_UNAUTHORIZED','监工机器凭证无效');
const revoked=()=>new ApiError(401,'EDITING_AGENT_REVOKED','监工机器凭证已吊销');

export function authenticateEditingAgent(
  db:LedgerDatabase,
  config:Config,
  authorization:string|undefined,
  machineIdHeader:string|string[]|undefined,
):AuthenticatedEditingAgent{
  if(typeof authorization!=='string'||!authorization.startsWith('Bearer '))throw unauthorized();
  const token=authorization.slice(7);
  if(!AGENT_TOKEN_RE.test(token))throw unauthorized();
  const row=db.prepare<[string],{
    id:string;demo:number;group_id:string;revoked_at:number|null;group_name:string;group_demo:number;
  }>(`SELECT k.id,k.demo,k.group_id,k.revoked_at,g.name AS group_name,g.demo AS group_demo
    FROM editing_agent_keys k JOIN groups g ON g.id=k.group_id
    WHERE k.token_hash=?`).get(hashAgentToken(token));
  if(!row||row.demo!==row.group_demo||(config.production&&(row.demo!==0||row.group_demo!==0)))throw unauthorized();
  if(row.revoked_at!==null)throw revoked();
  if(typeof machineIdHeader!=='string'||!AGENT_MACHINE_ID_RE.test(machineIdHeader))throw unauthorized();
  return {
    keyId:row.id,
    demo:row.demo,
    group:{id:row.group_id,name:row.group_name,demo:row.demo},
    machineId:machineIdHeader,
  };
}

export function touchEditingAgentKey(db:LedgerDatabase,keyId:string,now:number){
  db.prepare('UPDATE editing_agent_keys SET last_seen_at=? WHERE id=?').run(now,keyId);
}

export function expireEditingAgentCommands(db:LedgerDatabase,now:number,groupId?:string){
  const cutoff=now-EDITING_AGENT_COMMAND_TTL_MS;
  if(groupId){
    return db.prepare(`UPDATE editing_agent_commands SET status='expired'
      WHERE group_id=? AND status IN ('pending','delivered') AND created_at<=?`).run(groupId,cutoff).changes;
  }
  return db.prepare(`UPDATE editing_agent_commands SET status='expired'
    WHERE status IN ('pending','delivered') AND created_at<=?`).run(cutoff).changes;
}

export function listEditingAgentKeys(db:LedgerDatabase,group:EditingGroup):EditingAgentKeyItem[]{
  const rows=db.prepare<[string,number],KeyRow>(`SELECT id,demo,group_id,label,token_prefix,created_at,created_by,revoked_at,revoked_by,last_seen_at
    FROM editing_agent_keys WHERE group_id=? AND demo=? ORDER BY created_at DESC,id DESC`).all(group.id,group.demo);
  return rows.map(row=>({
    id:row.id,
    label:row.label,
    tokenPrefix:row.token_prefix,
    createdAt:iso(row.created_at),
    createdBy:row.created_by,
    revokedAt:isoOrNull(row.revoked_at),
    revokedBy:row.revoked_by,
    lastSeenAt:isoOrNull(row.last_seen_at),
  }));
}

export function createEditingAgentKey(
  db:LedgerDatabase,
  group:EditingGroup,
  actor:Pick<UserRow,'id'|'name'|'demo'>,
  rawBody:unknown,
  serverOrigin:string,
  now:number,
):EditingAgentKeyCreated{
  const parsed=agentKeyCreateInput.parse(rawBody??{});
  const defaultLabel=[...(group.name+'剪辑电脑')].slice(0,80).join('');
  const label=parsed.label||defaultLabel;
  const id=randomUUID();
  const token='hma_'+randomBytes(32).toString('hex');
  const tokenHash=hashAgentToken(token);
  const tokenPrefix=token.slice(0,12);
  db.transaction(()=>{
    db.prepare(`INSERT INTO editing_agent_keys(id,demo,group_id,label,token_hash,token_prefix,created_at,created_by)
      VALUES(?,?,?,?,?,?,?,?)`).run(id,group.demo,group.id,label,tokenHash,tokenPrefix,now,actor.name);
    audit(db,actor,'create_editing_agent_key',group.id,{group:group.name,keyId:id,label,tokenPrefix},now);
  }).immediate();
  return {
    id,
    label,
    token,
    tokenPrefix,
    createdAt:iso(now),
    group:{id:group.id,name:group.name},
    serverOrigin,
  };
}

export function buildEditingAgentInstaller(
  db:LedgerDatabase,
  group:EditingGroup,
  actor:Pick<UserRow,'id'|'name'|'demo'>,
  rawBody:unknown,
  serverOrigin:string,
  now:number,
){
  const parsed=agentInstallerInput.parse(rawBody??{});
  const defaultLabel=[...(group.name+'一键安装包')].slice(0,80).join('');
  const assetEntries=readHmAgentAssetEntries();
  const created=createEditingAgentKey(db,group,actor,{label:parsed.label||defaultLabel},serverOrigin,now);
  const installConfig={
    schemaVersion:1,
    serverOrigin:created.serverOrigin,
    token:created.token,
    groupId:group.id,
    groupName:group.name,
    packRoot:parsed.packRoot??null,
  };
  const zipBuffer=buildUtf8Zip([
    ...assetEntries,
    {name:'install-config.json',data:JSON.stringify(installConfig,null,2)+'\n'},
  ],now);
  const asciiGroupId=group.id.replace(/[^A-Za-z0-9._-]/g,'_')||'group';
  const safeName=group.name.replace(/[\\/:*?"<>|\r\n\u0000-\u001f]/gu,'_').trim()||asciiGroupId;
  const asciiFilename=`HmAgent-${asciiGroupId}-setup.zip`;
  const utf8Filename=`好麦剪辑监工_${safeName}_双击安装.zip`;
  return {
    zipBuffer,
    keyId:created.id,
    keyPrefix:created.tokenPrefix,
    asciiFilename,
    utf8Filename,
  };
}

export function revokeEditingAgentKey(
  db:LedgerDatabase,
  group:EditingGroup,
  actor:Pick<UserRow,'id'|'name'|'demo'>,
  keyId:string,
  now:number,
){
  return db.transaction(()=>{
    const row=db.prepare<[string,string,number],{id:string;label:string;token_prefix:string;revoked_at:number|null}>(`
      SELECT id,label,token_prefix,revoked_at FROM editing_agent_keys
      WHERE id=? AND group_id=? AND demo=?`).get(keyId,group.id,group.demo);
    if(!row)throw new ApiError(404,'EDITING_AGENT_KEY_MISSING','找不到这把监工密钥');
    const revokedAt=row.revoked_at??now;
    if(row.revoked_at===null){
      db.prepare('UPDATE editing_agent_keys SET revoked_at=?,revoked_by=? WHERE id=?').run(revokedAt,actor.name,row.id);
      audit(db,actor,'revoke_editing_agent_key',group.id,{group:group.name,keyId:row.id,label:row.label,tokenPrefix:row.token_prefix},now);
    }
    return {id:row.id,revokedAt:iso(revokedAt)};
  }).immediate();
}

export function ingestEditingAgentHeartbeat(
  db:LedgerDatabase,
  auth:AuthenticatedEditingAgent,
  rawBody:unknown,
  now:number,
){
  const snapshot=agentHeartbeatSchema.parse(rawBody) as AgentHeartbeatSnapshot;
  if(snapshot.machineId!==auth.machineId){
    throw new ApiError(400,'VALIDATION','请求头 X-Hm-Agent-Id 与正文 machineId 不一致');
  }
  const reportedAt=Date.parse(snapshot.at);
  return db.transaction(()=>{
    expireEditingAgentCommands(db,now,auth.group.id);
    db.prepare('UPDATE editing_agent_keys SET last_seen_at=? WHERE id=?').run(now,auth.keyId);
    db.prepare(`INSERT INTO editing_agent_machines(group_id,machine_id,demo,key_id,host_name,agent_version,received_at,reported_at,snapshot_json)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(group_id,machine_id) DO UPDATE SET
        demo=excluded.demo,key_id=excluded.key_id,host_name=excluded.host_name,
        agent_version=excluded.agent_version,received_at=excluded.received_at,
        reported_at=excluded.reported_at,snapshot_json=excluded.snapshot_json`)
      .run(auth.group.id,auth.machineId,auth.demo,auth.keyId,snapshot.hostName,snapshot.agentVersion,now,reportedAt,JSON.stringify(snapshot));
    const cutoff=now-EDITING_AGENT_COMMAND_TTL_MS;
    const rows=db.prepare<[string,number,number,string],{
      id:string;kind:EditingAgentCommandKind;payload_json:string;status:EditingAgentCommandStatus;created_at:number;
    }>(`SELECT id,kind,payload_json,status,created_at FROM editing_agent_commands
      WHERE group_id=? AND demo=? AND status IN ('pending','delivered') AND created_at>?
        AND (machine_id IS NULL OR machine_id=?)
      ORDER BY created_at ASC,rowid ASC LIMIT 5`).all(auth.group.id,auth.demo,cutoff,auth.machineId);
    const markDelivered=db.prepare(`UPDATE editing_agent_commands SET status='delivered',delivered_at=? WHERE id=? AND status='pending'`);
    for(const row of rows){
      if(row.status==='pending')markDelivered.run(now,row.id);
    }
    return {
      ok:true as const,
      serverTime:iso(now),
      group:{id:auth.group.id,name:auth.group.name},
      heartbeatIntervalSec:60,
      commands:rows.map(row=>({
        id:row.id,
        kind:row.kind,
        payload:JSON.parse(row.payload_json) as Record<string,unknown>,
        createdAt:iso(row.created_at),
      })),
    };
  }).immediate();
}

function formatCommand(row:CommandRow):EditingAgentCommandItem{
  return {
    id:row.id,
    groupId:row.group_id,
    machineId:row.machine_id,
    kind:row.kind,
    payload:JSON.parse(row.payload_json) as Record<string,unknown>,
    status:row.status,
    createdAt:iso(row.created_at),
    createdBy:row.created_by,
    deliveredAt:isoOrNull(row.delivered_at),
    completedAt:isoOrNull(row.completed_at),
    result:row.result_json===null?null:(JSON.parse(row.result_json) as Record<string,unknown>),
    errorText:row.error_text,
  };
}

export function createEditingAgentCommand(
  db:LedgerDatabase,
  group:EditingGroup,
  actor:Pick<UserRow,'id'|'name'|'demo'>,
  rawBody:unknown,
  now:number,
){
  const input=agentCommandCreateInput.parse(rawBody);
  const machineId=input.machineId??null;
  let storedPayload:Record<string,unknown>;
  let helpEventId:string|null=null;
  let replyText:string|null=null;

  if(input.kind==='fetch_diag'){
    storedPayload=fetchDiagPayload.parse(input.payload??{});
  }else if(input.kind==='reply_hub'){
    const parsed=replyHubPayload.parse(input.payload??{});
    helpEventId=parsed.helpEventId??null;
    replyText=parsed.text;
    storedPayload={
      text:parsed.text,
      targetWindow:parsed.targetWindow??null,
      helpEventId,
      author:actor.name,
    };
  }else{
    storedPayload=emptyPayload.parse(input.payload??{});
  }

  return db.transaction(()=>{
    expireEditingAgentCommands(db,now,group.id);
    const id=randomUUID();
    db.prepare(`INSERT INTO editing_agent_commands(id,demo,group_id,machine_id,kind,payload_json,status,created_at,created_by)
      VALUES(?,?,?,?,?,?,'pending',?,?)`).run(id,group.demo,group.id,machineId,input.kind,JSON.stringify(storedPayload),now,actor.name);
    if(input.kind==='reply_hub'&&helpEventId&&replyText){
      const openHelp=db.prepare<[number,string,string],{ok:number}>(`
        SELECT 1 AS ok FROM editing_dist_events
        WHERE demo=? AND group_id=? AND event_id=? AND event='question'`).get(group.demo,group.id,helpEventId);
      if(openHelp){
        const reason=[...replyText].slice(0,editingHelpReasonLimit).join('');
        db.prepare(`INSERT INTO editing_dist_help_closures(demo,group_id,event_id,closed_at,closed_by,reason)
          VALUES(?,?,?,?,?,?) ON CONFLICT(demo,group_id,event_id) DO NOTHING`)
          .run(group.demo,group.id,helpEventId,now,actor.name,reason);
      }
    }
    audit(db,actor,'create_editing_agent_command',group.id,{
      group:group.name,commandId:id,machineId,kind:input.kind,...(helpEventId?{helpEventId}:{}),
    },now);
    return {
      id,
      groupId:group.id,
      machineId,
      kind:input.kind,
      status:'pending' as const,
      createdAt:iso(now),
      createdBy:actor.name,
    };
  }).immediate();
}

export function listEditingAgentCommands(db:LedgerDatabase,group:EditingGroup,limit:number,now:number):EditingAgentCommandItem[]{
  expireEditingAgentCommands(db,now,group.id);
  const rows=db.prepare<[string,number,number],CommandRow>(`SELECT * FROM editing_agent_commands
    WHERE group_id=? AND demo=? ORDER BY created_at DESC,rowid DESC LIMIT ?`).all(group.id,group.demo,limit);
  return rows.map(formatCommand);
}

export function getEditingAgentCommand(db:LedgerDatabase,group:EditingGroup,commandId:string,now:number):EditingAgentCommandItem{
  expireEditingAgentCommands(db,now,group.id);
  const row=db.prepare<[string,string,number],CommandRow>(`SELECT * FROM editing_agent_commands
    WHERE id=? AND group_id=? AND demo=?`).get(commandId,group.id,group.demo);
  if(!row)throw new ApiError(404,'EDITING_AGENT_COMMAND_MISSING','找不到这条远程指令');
  return formatCommand(row);
}

export function submitEditingAgentCommandResult(
  db:LedgerDatabase,
  auth:AuthenticatedEditingAgent,
  commandId:string,
  rawBody:unknown,
  now:number,
){
  const input=agentCommandResultInput.parse(rawBody);
  return db.transaction(()=>{
    expireEditingAgentCommands(db,now,auth.group.id);
    db.prepare('UPDATE editing_agent_keys SET last_seen_at=? WHERE id=?').run(now,auth.keyId);
    const row=db.prepare<[string,number],CommandRow>(`SELECT * FROM editing_agent_commands WHERE id=? AND demo=?`)
      .get(commandId,auth.demo);
    if(!row)throw new ApiError(404,'EDITING_AGENT_COMMAND_MISSING','找不到这条远程指令');
    if(row.group_id!==auth.group.id)throw new ApiError(403,'EDITING_AGENT_FORBIDDEN','指令不属于当前组');
    if(row.machine_id!==null&&row.machine_id!==auth.machineId)throw new ApiError(403,'EDITING_AGENT_FORBIDDEN','指令指定了其他剪辑电脑');
    if(row.status==='done'||row.status==='failed'){
      return {ok:true as const,alreadyFinal:true as const};
    }
    if(row.status==='expired'){
      throw new ApiError(409,'EDITING_AGENT_COMMAND_EXPIRED','指令已超过 24 小时过期');
    }
    const resultJson=input.result==null?null:JSON.stringify(input.result);
    const errorText=input.errorText??null;
    db.prepare(`UPDATE editing_agent_commands
      SET status=?,machine_id=coalesce(machine_id,?),delivered_at=coalesce(delivered_at,?),
          completed_at=?,result_json=?,error_text=?
      WHERE id=?`).run(input.status,auth.machineId,now,now,resultJson,errorText,row.id);
    return {ok:true as const,alreadyFinal:false as const};
  }).immediate();
}

export function readEditingAgentOverview(db:LedgerDatabase,group:EditingGroup,now:number):EditingAgentGroupOverview|null{
  const keyCount=(db.prepare<[string,number],{n:number}>(
    'SELECT COUNT(*) AS n FROM editing_agent_keys WHERE group_id=? AND demo=? AND revoked_at IS NULL',
  ).get(group.id,group.demo)??{n:0}).n;
  const rows=db.prepare<[string,number],MachineRow>(`SELECT machine_id,host_name,agent_version,received_at,reported_at,snapshot_json
    FROM editing_agent_machines WHERE group_id=? AND demo=? ORDER BY received_at DESC,machine_id ASC`).all(group.id,group.demo);
  if(keyCount===0&&rows.length===0)return null;
  const machines=rows.map(row=>{
    const ageMs=Math.max(0,now-row.received_at);
    const online=now-row.received_at<=EDITING_AGENT_OFFLINE_AFTER_MS;
    const offlineMinutes=online?0:Math.floor(ageMs/MINUTE);
    const snapshot=JSON.parse(row.snapshot_json) as AgentHeartbeatSnapshot;
    return {
      machineId:row.machine_id,
      hostName:row.host_name,
      agentVersion:row.agent_version,
      receivedAt:iso(row.received_at),
      reportedAt:iso(row.reported_at),
      online,
      offlineMinutes,
      snapshot,
    };
  });
  const pendingCommands=(db.prepare<[string,number,number],{n:number}>(`
    SELECT COUNT(*) AS n FROM editing_agent_commands
    WHERE group_id=? AND demo=? AND status IN ('pending','delivered') AND created_at>?`)
    .get(group.id,group.demo,now-EDITING_AGENT_COMMAND_TTL_MS)??{n:0}).n;
  return {
    keyCount,
    machines,
    onlineCount:machines.filter(m=>m.online).length,
    latestReceivedAt:machines.length?machines[0].receivedAt:null,
    pendingCommands,
  };
}
