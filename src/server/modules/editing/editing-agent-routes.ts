import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError} from '../../auth/auth.js';
import type {Config} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import type {EditingGroup} from './editing-dist-config.js';
import {editingDiskFreeBytes} from './editing-dist-alerts.js';
import {
  EDITING_AGENT_HEARTBEAT_LIMIT,
  EDITING_AGENT_RESULT_LIMIT,
  authenticateEditingAgent,
  buildEditingAgentInstaller,
  createEditingAgentCommand,
  createEditingAgentKey,
  getEditingAgentCommand,
  ingestEditingAgentHeartbeat,
  listEditingAgentCommands,
  listEditingAgentKeys,
  revokeEditingAgentKey,
  submitEditingAgentCommandResult,
} from './editing-agent.js';
import {EDITING_AGENT_HEARTBEAT_DISK_MIN_BYTES} from '../../../shared/editing/editing-agent.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
type ManagedGroup=(req:FastifyRequest)=>EditingGroup;

const idParam=z.string().min(1).max(120);
const commandsLimitQuery=z.object({
  limit:z.coerce.number().int().min(1).max(100).default(30),
}).strict();

export function registerEditingAgentRoutes(
  app:FastifyInstance,
  db:LedgerDatabase,
  config:Config,
  now:()=>number,
  auth:Guard,
  managedGroup:ManagedGroup,
){
  const groupsBase='/api/editing/dist/groups/:groupId';

  app.get(groupsBase+'/agent-keys',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    return {keys:listEditingAgentKeys(db,group)};
  });

  app.post(groupsBase+'/agent-keys',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    const origin=config.publicOrigin||`${req.protocol}://${req.host}`;
    return createEditingAgentKey(db,group,req.auth!.user,req.body,origin,now());
  });

  app.post(groupsBase+'/agent-installer',{preHandler:auth},async(req,reply)=>{
    const group=managedGroup(req);
    const origin=config.publicOrigin||`${req.protocol}://${req.host}`;
    const pkg=buildEditingAgentInstaller(db,group,req.auth!.user,req.body,origin,now());
    return reply
      .header('Content-Type','application/zip')
      .header('Content-Disposition',`attachment; filename="${pkg.asciiFilename}"; filename*=UTF-8''${encodeURIComponent(pkg.utf8Filename)}`)
      .header('Cache-Control','no-store')
      .header('X-Content-Type-Options','nosniff')
      .header('X-Hm-Agent-Key-Id',pkg.keyId)
      .header('X-Hm-Agent-Key-Prefix',pkg.keyPrefix)
      .send(pkg.zipBuffer);
  });

  app.post(groupsBase+'/agent-keys/:keyId/revoke',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    const {keyId}=z.object({keyId:idParam}).parse(req.params);
    return revokeEditingAgentKey(db,group,req.auth!.user,keyId,now());
  });

  app.post(groupsBase+'/agent-commands',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    return createEditingAgentCommand(db,group,req.auth!.user,req.body,now());
  });

  app.get(groupsBase+'/agent-commands',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    const {limit}=commandsLimitQuery.parse(req.query);
    return {commands:listEditingAgentCommands(db,group,limit,now())};
  });

  app.get(groupsBase+'/agent-commands/:commandId',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    const {commandId}=z.object({commandId:idParam}).parse(req.params);
    return getEditingAgentCommand(db,group,commandId,now());
  });

  app.post('/api/editing/agent/heartbeat',{
    bodyLimit:EDITING_AGENT_HEARTBEAT_LIMIT,
    config:{rateLimit:{max:60,timeWindow:60_000}},
  },async req=>{
    const agent=authenticateEditingAgent(db,config,req.headers.authorization,req.headers['x-hm-agent-id']);
    if(await editingDiskFreeBytes(config.dataDir)<EDITING_AGENT_HEARTBEAT_DISK_MIN_BYTES){
      throw new ApiError(503,'EDITING_DISK_LOW','服务器磁盘空间严重不足，暂缓接收心跳');
    }
    return ingestEditingAgentHeartbeat(db,agent,req.body,now());
  });

  app.post('/api/editing/agent/commands/:commandId/result',{
    bodyLimit:EDITING_AGENT_RESULT_LIMIT,
    config:{rateLimit:{max:60,timeWindow:60_000}},
  },async req=>{
    const agent=authenticateEditingAgent(db,config,req.headers.authorization,req.headers['x-hm-agent-id']);
    const {commandId}=z.object({commandId:idParam}).parse(req.params);
    return submitEditingAgentCommandResult(db,agent,commandId,req.body,now());
  });
}
