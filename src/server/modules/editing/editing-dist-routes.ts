import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError,type UserRow} from '../../auth/auth.js';
import type {Config} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {checkLeaderTargets,controlInput,editingHeartbeatTimeout,groupConfigInput,packName,readControl,readEditingSetup,readGroupConfig,saveEditingSetup,saveGroupConfig,setTargets,targetHistory,targetInput,
  targetVersions,type EditingGroup} from './editing-dist-config.js';
import {closeEditingHelp,editingAlertGroups,editingBatchLimit,editingEventLimit,editingHelp,editingIssues,editingOverview,ingestEditingEvents,isoAt,scanEditingStalls} from './editing-dist-events.js';
import {reconcileEditingTaskIssues} from './editing-dist-outcomes.js';
import {downloadLifetime,finishEditingUpload,prepareEditingUpload,prepareLogInput,preparePackInput,prepareRulesInput,
  editingReleases,readLog,signedEditingDownload,statePacks,stateRules,type UploadActor} from './editing-dist-storage.js';
import {editingStyles} from '../review/review-talent-style-routes.js';
import {changeEditingRollback,saveEditingMachine} from './editing-dist-machines.js';
import {editingHealthSchema,editingHelpReasonLimit} from '../../../shared/editing/editing-dist-ui.js';
import {versionName} from './editing-dist-config.js';
import {readQueueSnapshots} from './editing-dist-snapshots.js';
import {changeDelivery,deliveryChange,deliveryFile,deliverySettings,downloadDelivery} from './editing-dist-delivery.js';
import {editingSetupInput} from '../../../shared/editing/editing-setup.js';
import {closeStaleEditingHelp,editingDiskFreeBytes,editingServerStatus} from './editing-dist-alerts.js';
import {recordEditingRejection} from './editing-dist-budget.js';
import {expireEditingAgentCommands} from './editing-agent.js';
import {registerEditingAgentRoutes} from './editing-agent-routes.js';

const base='/api/editing/dist';
const groupIdInput=z.object({groupId:z.string().min(1).max(200)});
const helpCloseInput=z.object({reason:z.string().trim().refine(value=>[...value].length<=editingHelpReasonLimit,
  '关闭原因最多 200 字').nullish()}).strict();
const pageLimit=z.coerce.number().int().min(1).max(200).default(50);
const releaseQuery=z.templateLiteral([packName,':',versionName]);
const gateError=()=>new ApiError(403,'EDITING_FORBIDDEN','只有本组组长或管理员能管理剪辑分发');
const missingGroup=()=>new ApiError(404,'EDITING_GROUP_MISSING','找不到这个组');
const expiredStyle=()=>new ApiError(409,'EDITING_STATE_CHANGED','风格文件已更新，请重新读取剪辑状态');
const hash=(data:string)=>createHash('sha256').update(data).digest('hex');
type Guard=(req:FastifyRequest)=>Promise<void>;
type Reader=(req:FastifyRequest)=>{id:string;demo:number};

export function registerEditingDist(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,
  auth:Guard,guard:Guard,reader:Reader){
  const user=(req:FastifyRequest)=>req.auth!.user;
  const findGroup=(actor:UserRow,id:string|null)=>{
    if(!id)throw new ApiError(403,'EDITING_NO_GROUP','当前登录账号还没分组');
    const group=db.prepare('SELECT id,name,demo FROM groups WHERE demo=? AND id=?').get(actor.demo,id) as EditingGroup|undefined;
    if(!group)throw missingGroup();
    return group;
  };
  const ownGroup=(req:FastifyRequest)=>findGroup(user(req),user(req).group_id);
  const managedGroup=(req:FastifyRequest)=>{
    const actor=user(req),{groupId}=groupIdInput.parse(req.params);
    if(actor.role!=='admin'&&(actor.role!=='leader'||actor.group_id!==groupId))throw gateError();
    return findGroup(actor,groupId);
  };
  const managedGroups=(actor:UserRow)=>{
    if(actor.role==='leader')return [findGroup(actor,actor.group_id)];
    if(actor.role!=='admin')throw gateError();
    return db.prepare('SELECT id,name,demo FROM groups WHERE demo=? ORDER BY name,id').all(actor.demo) as EditingGroup[];
  };
  const sessionActor=(req:FastifyRequest):UploadActor=>({demo:user(req).demo,owner:'user:'+user(req).id,by:user(req).name});
  const native=async(req:FastifyRequest)=>{
    await auth(req);
    const session=req.auth!.session;
    if(session.kind!=='token'||!session.device_id)throw new ApiError(403,'EDITING_DEVICE_REQUIRED','请从好麦上报剪辑数据');
  };
  const publisher=async(req:FastifyRequest)=>{
    try{await auth(req);}catch(error){
      if(!(error instanceof ApiError)||error.status!==401||!req.headers.authorization)throw error;
      await guard(req);
      if(config.production&&reader(req).demo)throw new ApiError(403,'EDITING_FORBIDDEN','请用正式剪辑电脑的钥匙');
      return;
    }
    if(user(req).role!=='admin')throw new ApiError(403,'EDITING_FORBIDDEN','只有管理员或剪辑电脑能发版');
  };
  const publishingActor=(req:FastifyRequest):UploadActor=>{
    if(req.auth)return sessionActor(req);
    const record=reader(req);
    return {demo:record.demo,owner:'reader:'+record.id,by:'剪辑电脑 '+record.id};
  };
  const groupStyles=(group:EditingGroup,at:number)=>JSON.stringify(editingStyles(db,config,group.demo,at,group.id));
  const storage=config.videoStorage;
  // The ingest/upload transaction has already rolled back here. Count the HTTP rejection once.
  app.addHook('onError',async (req,_reply,error)=>{
    if(!(error instanceof ApiError))return;
    const reason=error.code==='EDITING_DISK_LOW'?'disk':error.code==='EDITING_CAPACITY'?'capacity':null;
    if(reason){
      try{recordEditingRejection(db,reason,now());}
      catch{req.log.warn('剪辑拒收次数写入失败');}
    }
  });
  let scanTimer:ReturnType<typeof setInterval>|undefined;
  app.addHook('onReady',async()=>{
    const at=now();
    db.transaction(()=>{
      const groups=db.prepare<[],{group_id:string}>('SELECT DISTINCT group_id FROM editing_dist_issues WHERE closed_at IS NULL').all();
      for(const group of groups)reconcileEditingTaskIssues(db,group.group_id,at);
    }).immediate();
    scanTimer=setInterval(()=>{
      try{
        const tick=now();
        scanEditingStalls(db,tick);
        expireEditingAgentCommands(db,tick);
      }catch(err){app.log.error({err},'editing stall scan failed');}
    },60_000);
    scanTimer.unref();
  });
  app.addHook('onClose',async()=>{clearInterval(scanTimer);});

  app.get(base+'/state',{preHandler:auth},async(req,reply)=>{
    const group=ownGroup(req);
    const query=z.object({v:z.string().max(150).optional()}).strict().parse(req.query);
    const clock=now();
    const previous=query.v&&/^(\d{1,16})\.[a-f0-9]{64}$/.exec(query.v);
    const oldAt=previous?Number(previous[1]):null;
    const state=(at:number)=>{
      const styles=groupStyles(group,at),sha256=hash(styles);
      const origin=config.publicOrigin||`${req.protocol}://${req.host}`;
      const url=new URL(base+'/styles',origin);
      url.search=new URLSearchParams({at:String(at),sha256}).toString();
      const rules=stateRules(db,storage,group.demo,group.id,at);
      const delivery=deliveryFile(db,group.id,origin,config.sessionSecret,at);
      const body={
        group:{id:group.id,name:group.name},config:readGroupConfig(db,group.id),control:readControl(db,group.id),
        capabilities:{queueSnapshot:1},
        packs:statePacks(db,storage,group.id,at),
        rules:{version:rules.version+delivery.revision,files:[...rules.files,
          {path:'styles/styles.json',sha256,bytes:Buffer.byteLength(styles),url:url.href},delivery.file]},
      };
      return {stateVersion:`${at}.${hash(JSON.stringify(body))}`,...body};
    };
    if(oldAt!==null&&oldAt<=clock&&oldAt+downloadLifetime>clock&&state(oldAt).stateVersion===query.v)
      return reply.code(304).send();
    return state(clock);
  });
  app.get(base+'/delivery',async(req,reply)=>reply.type('application/json; charset=utf-8')
    .send(downloadDelivery(db,config.sessionSecret,req.query,now())));
  app.get(base+'/styles',{preHandler:auth},async(req,reply)=>{
    const group=ownGroup(req);
    const query=z.object({at:z.coerce.number().int().nonnegative(),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(req.query);
    const clock=now();
    if(query.at>clock||query.at+downloadLifetime<=clock)throw expiredStyle();
    const styles=groupStyles(group,query.at);
    if(hash(styles)!==query.sha256)throw expiredStyle();
    return reply.type('application/json; charset=utf-8').send(styles);
  });
  app.get(base+'/activity',{preHandler:auth},async req=>{
    const group=ownGroup(req);
    const {release}=z.object({release:z.preprocess(value=>typeof value==='string'?[value]:value,
      z.array(releaseQuery).max(20)).optional()}).strict().parse(req.query);
    const row=db.prepare('SELECT count(*) n FROM editing_dist_windows WHERE group_id=? AND busy=1 AND heartbeat_at>=?')
      .get(group.id,now()-editingHeartbeatTimeout) as {n:number};
    const releases=release&&editingReleases(db,group,[...new Set(release)].map(key=>{
      const [pack,version]=key.split(':');
      return [packName.parse(pack),version];
    }));
    return {busyCount:row.n,...(releases?{releases}:{})};
  });

  app.post(base+'/events',{onRequest:native,config:{rateLimit:{max:120,timeWindow:60_000}},
    bodyLimit:(editingEventLimit+5)*editingBatchLimit+1024},async req=>{
    const group=ownGroup(req);
    const {events}=z.object({events:z.array(z.unknown()).max(editingBatchLimit)}).strict().parse(req.body);
    if(await editingDiskFreeBytes(config.dataDir)<4*1024**3)throw new ApiError(503,'EDITING_DISK_LOW','服务器磁盘空间不足，上报稍后再传');
    return ingestEditingEvents(db,group,sessionActor(req).owner,events,now());
  });
  app.post(base+'/machine',{onRequest:native,bodyLimit:32*1024,config:{rateLimit:{max:60,timeWindow:60_000}}},async req=>{
    const group=ownGroup(req),session=req.auth!.session;
    saveEditingMachine(db,group.id,session.device_id!,editingHealthSchema.parse(req.body),now());
    return {ok:true};
  });
  app.post(base+'/logs/prepare',{onRequest:native,bodyLimit:2048,config:{rateLimit:{max:120,timeWindow:60_000}}},async req=>{
    const group=ownGroup(req);
    const input=prepareLogInput.parse(req.body);
    return prepareEditingUpload(db,storage,sessionActor(req),{kind:'log',groupId:group.id,...input},now());
  });
  app.post(base+'/logs/:uploadId/finish',{onRequest:native,bodyLimit:1024},async req=>{
    const group=ownGroup(req),{uploadId}=z.object({uploadId:z.uuid()}).parse(req.params);
    return finishEditingUpload(db,storage,sessionActor(req),uploadId,'log',now,config.dataDir,group.id);
  });

  app.get(base+'/overview',{preHandler:auth},async req=>{
    const at=now();
    const groups=managedGroups(user(req));
    const view=(req.query as {view?:string}).view;
    if(view==='stuck-alerts')return {at:isoAt(at),groups:editingAlertGroups(db,groups)};
    const server=await editingServerStatus(db,config.dataDir,at);
    return {at:isoAt(at),groups:groups.map(group=>editingOverview(db,group,at,server)),server};
  });
  app.get(base+'/issues',{preHandler:auth},async req=>{
    const groups=managedGroups(user(req));
    const q=z.object({status:z.enum(['open','closed']).default('open'),offset:z.coerce.number().int().nonnegative().default(0),
      closedSince:z.iso.datetime({offset:true}).optional(),limit:pageLimit}).strict().parse(req.query);
    const rows=editingIssues(db,groups.map(group=>group.id),q.status,q.offset,q.limit+1,
      q.status==='closed'&&q.closedSince?Date.parse(q.closedSince):undefined);
    const samples=db.prepare('SELECT * FROM editing_dist_issue_samples WHERE issue_id=? ORDER BY at DESC,event_id DESC');
    const at=now();
    return {nextOffset:rows.length>q.limit?q.offset+q.limit:null,issues:rows.slice(0,q.limit).map(row=>({
      id:row.id,group:{id:row.group_id,name:row.group_name},errorCode:row.error_code,stage:row.stage,stepName:row.step_name,firstLine:row.first_line,
      firstAt:isoAt(row.first_at),lastAt:isoAt(row.last_at),count:row.count,status:q.status,
      closedAt:isoAt(row.closed_at),closedBy:row.closed_by,closedWindow:row.closed_window,closedTitle:row.closed_title,
      recent:(samples.all(row.id) as {task_id:string|null;event_id:string;at:number;window:string|null;title:string|null}[]).map(sample=>{
        const log=readLog(db,row.demo,row.group_id,sample.event_id);
        return {taskId:sample.task_id,eventId:sample.event_id,at:isoAt(sample.at),window:sample.window,title:sample.title,log:log?{
          uploadId:log.id,sha256:log.sha256,bytes:log.bytes,url:storage?signedEditingDownload(storage,log.object_key,at):null,
        }:null};
      }),
    }))};
  });
  app.post(base+'/issues/:issueId/close',{preHandler:auth},async req=>{
    const actor=user(req);
    const {issueId}=z.object({issueId:z.uuid()}).parse(req.params);
    if(actor.role!=='admin'&&actor.role!=='leader')throw gateError();
    const row=db.prepare(`SELECT i.group_id FROM editing_dist_issues i JOIN groups g ON g.id=i.group_id
      WHERE i.id=? AND g.demo=? AND (? OR i.group_id=?)`).get(issueId,actor.demo,actor.role==='admin'?1:0,actor.group_id) as
      {group_id:string}|undefined;
    if(!row)throw new ApiError(404,'EDITING_ISSUE_MISSING','找不到这张问题单');
    db.prepare('UPDATE editing_dist_issues SET closed_at=?,closed_by=? WHERE id=? AND closed_at IS NULL').run(now(),actor.name,issueId);
    return {id:issueId,status:'closed'};
  });

  app.get(base+'/help',{preHandler:auth},async req=>{
    const groups=managedGroups(user(req));
    const q=z.object({status:z.enum(['open','closed']).default('open'),groupId:groupIdInput.shape.groupId.optional(),
      offset:z.coerce.number().int().nonnegative().default(0),limit:pageLimit}).strict().parse(req.query);
    return editingHelp(db,groups.filter(group=>!q.groupId||group.id===q.groupId).map(group=>group.id),q.status,q.offset,q.limit);
  });
  app.post(base+'/help/:eventId/close',{preHandler:auth},async req=>{
    const actor=user(req),groups=managedGroups(actor);
    const {eventId}=z.object({eventId:z.uuid().transform(id=>id.toLowerCase())}).parse(req.params);
    const {groupId}=groupIdInput.partial().strict().parse(req.query);
    const {reason}=helpCloseInput.parse(req.body??{});
    const closed=closeEditingHelp(db,groups.filter(group=>!groupId||group.id===groupId).map(group=>group.id),
      actor.demo,eventId,actor.name,now(),reason||null);
    if(!closed)throw new ApiError(404,'EDITING_HELP_MISSING','找不到这条求助');
    return closed;
  });
  app.post(base+'/groups/:groupId/help/close-stale',{preHandler:auth},async req=>{
    const group=managedGroup(req),{reason}=helpCloseInput.parse(req.body??{});
    return closeStaleEditingHelp(db,group,user(req).name,now(),reason||null);
  });

  const groups=base+'/groups/:groupId';
  app.get(groups+'/queue-snapshots',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    return {group:{id:group.id,name:group.name},...readQueueSnapshots(db,group.id,now())};
  });
  app.get(groups+'/config',{preHandler:auth},async req=>readGroupConfig(db,managedGroup(req).id));
  app.get(groups+'/delivery',{preHandler:auth},async req=>deliverySettings(db,managedGroup(req)));
  app.patch(groups+'/delivery',{preHandler:auth},async req=>changeDelivery(db,managedGroup(req),deliveryChange.parse(req.body)));
  app.put(groups+'/config',{preHandler:auth},async req=>saveGroupConfig(db,managedGroup(req),groupConfigInput.parse(req.body)));
  // 12-01：剪辑页“本组设置”，组长改自己组、管理员改任何组；整份配置由服务器按默认值拼。
  app.get(groups+'/setup',{preHandler:auth},async req=>readEditingSetup(db,managedGroup(req)));
  app.put(groups+'/setup',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    return saveEditingSetup(db,group,user(req),editingSetupInput.parse(req.body),now());
  });
  app.get(groups+'/control',{preHandler:auth},async req=>readControl(db,managedGroup(req).id));
  app.patch(groups+'/control',{preHandler:auth},async req=>{
    const actor=user(req),group=managedGroup(req),{paused,reason}=controlInput.parse(req.body);
    db.prepare(`INSERT INTO editing_dist_controls VALUES(?,?,?,?,?) ON CONFLICT(group_id) DO UPDATE SET
      paused=excluded.paused,reason=excluded.reason,by_name=excluded.by_name,at=excluded.at`)
      .run(group.id,Number(paused),reason||null,actor.name,now());
    return readControl(db,group.id);
  });
  app.get(groups+'/packs',{preHandler:auth},async req=>{
    const group=managedGroup(req);
    const {before,limit}=z.object({before:z.coerce.number().int().positive().default(Number.MAX_SAFE_INTEGER),
      limit:pageLimit}).strict().parse(req.query);
    const history=targetHistory(db,group.id,before,limit+1);
    return {packs:targetVersions(db,group.id),history:history.slice(0,limit),nextBefore:history.length>limit?history[limit-1].id:null};
  });
  app.put(groups+'/packs',{preHandler:auth},async req=>{
    const group=managedGroup(req),actor=user(req),at=now();
    if(req.body&&typeof req.body==='object'&&'rollback' in req.body){
      const input=z.discriminatedUnion('rollback',[
        z.object({rollback:z.literal('start'),app:versionName}).strict(),
        z.object({rollback:z.literal('cancel')}).strict(),
      ]).parse(req.body);
      return {packs:changeEditingRollback(db,group,input.rollback,input.rollback==='start'?input.app:undefined,actor.name,at)};
    }
    return {packs:db.transaction(()=>{
      const input=targetInput.parse(req.body);
      if(actor.role==='leader')checkLeaderTargets(db,group,input);
      const packs=setTargets(db,group,input,actor.name,at);
      db.prepare('DELETE FROM editing_dist_rollbacks WHERE group_id=? AND to_version IS NOT ?').run(group.id,packs.app??null);
      return packs;
    }).immediate()};
  });
  app.post(base+'/packs/prepare',{onRequest:publisher,bodyLimit:4*1024*1024},async req=>
    prepareEditingUpload(db,storage,publishingActor(req),{kind:'pack',...preparePackInput.parse(req.body)},now()));
  app.post(base+'/rules/prepare',{onRequest:publisher,bodyLimit:64*1024},async req=>
    prepareEditingUpload(db,storage,publishingActor(req),{kind:'rules',...prepareRulesInput.parse(req.body)},now()));
  for(const [path,kind] of [['packs','pack'],['rules','rules']] as const){
    app.post(`${base}/${path}/:uploadId/finish`,{onRequest:publisher,bodyLimit:1024},async req=>{
      const {uploadId}=z.object({uploadId:z.uuid()}).parse(req.params);
      return finishEditingUpload(db,storage,publishingActor(req),uploadId,kind,now,config.dataDir);
    });
  }
  registerEditingAgentRoutes(app,db,config,now,auth,managedGroup);
}
