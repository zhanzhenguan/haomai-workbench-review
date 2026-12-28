import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {ApiError,audit,type UserRow} from '../../auth/auth.js';
import type {Config,WorkflowStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {authenticateEditingAgent,touchEditingAgentKey} from '../editing/editing-agent.js';
import {isTeamLead} from '../../auth/team-access.js';
import {WORKFLOW_MIME,WORKFLOW_OBJECT_LIMIT,headWorkflowObject,newWorkflowKey,signWorkflowPlay,signWorkflowUpload,workflowGroupEnabled,workflowKeyKind,workflowReviewEnabled} from './review-workflow-cos.js';
import {WORKFLOW_NOTE_LIMIT,workflowRejectReasonLabel,workflowRejectReasons,workflowReviewStatuses,workflowReviewStatusLabel,
  type WorkflowRejectReason,type WorkflowReviewItem,type WorkflowReviewPage,type WorkflowReviewStatus} from '../../../shared/editing/workflow-review.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
type Reader=(req:FastifyRequest)=>{id:string;demo:number;created_by:string;groupIds:string[]};
type Machine={demo:number;groupIds:string[];source:string;name:string};
type Row=Record<string,any>;

const DAY=86_400_000;
const groupId=z.string().trim().min(1).max(200).optional();
const uuid=z.string().uuid();
const line=(max:number)=>z.string().trim().min(1).max(max).refine(v=>!/[\u0000-\u001f\u007f]/.test(v),'不能有换行或控制字符');
const cloudKey=(kind:'preview'|'final')=>z.string().max(400).refine(key=>workflowKeyKind(key)===kind,`只能是 ${kind}/ 下面由好麦发的对象名`);
const prepareInput=z.object({groupId,kind:z.enum(['preview','final']),bytes:z.number().int().positive(),
  sha256:z.string().regex(/^[a-f0-9]{64}$/),mime:z.literal(WORKFLOW_MIME).default(WORKFLOW_MIME)}).strict()
  .refine(v=>v.bytes<=WORKFLOW_OBJECT_LIMIT[v.kind],{path:['bytes'],message:'文件太大：小样最多 50MB，成片最多 1GB'});
const registerInput=z.object({groupId,previewKey:cloudKey('preview'),finalKey:cloudKey('final').optional(),
  taskId:line(200),title:line(200),talent:line(60),durationSec:z.number().positive().max(36_000).optional(),
  videoId:uuid.optional(),submitterUserId:uuid.optional(),
  /** 重剪换了任务号时写：这条顶替哪个被打回的旧任务。 */
  replacesTaskId:line(200).nullable().optional()}).strict();
const feedbackQuery=z.object({groupId,since:z.coerce.number().int().nonnegative().optional(),limit:z.coerce.number().int().min(1).max(200).default(50)}).strict();
const listQuery=z.object({status:z.enum([...workflowReviewStatuses,'all']).default('pending_review'),talent:z.string().max(60).optional(),
  userId:uuid.optional(),groupId,page:z.coerce.number().int().min(1).max(10_000).default(1),pageSize:z.coerce.number().int().min(1).max(50).default(20)}).strict();
const expected=z.enum(workflowReviewStatuses).optional();
const approveInput=z.object({expected}).strict();
const rejectInput=z.object({expected,reason:z.enum(workflowRejectReasons.map(([code])=>code) as [WorkflowRejectReason,...WorkflowRejectReason[]],{message:'先选一个打回原因'}),
  atSec:z.number().nonnegative().max(36_000).nullable().optional(),note:z.string().trim().max(WORKFLOW_NOTE_LIMIT,`备注最多 ${WORKFLOW_NOTE_LIMIT} 个字`).default('')}).strict()
  .refine(v=>v.reason!=='other'||!!v.note,{path:['note'],message:'选了“其他”，备注里写一句哪里不对'});

const disabled=()=>new ApiError(404,'WORKFLOW_REVIEW_DISABLED','云审片还没开');

export function registerWorkflowReviews(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,queueGuard:Guard,queueReader:Reader){
  const machines=new WeakMap<FastifyRequest,Machine>();
  // 剪辑机沿用现有两种钥匙：队列对账钥匙，或 HmAgent 监工钥匙（只管自己那一组）。
  const machineGuard:Guard=async req=>{
    if(/^Bearer hma_/.test(req.headers.authorization??'')){
      const agent=authenticateEditingAgent(db,config,req.headers.authorization,req.headers['x-hm-agent-id']);
      touchEditingAgentKey(db,agent.keyId,now());
      machines.set(req,{demo:agent.demo,groupIds:[agent.group.id],source:'agent:'+agent.keyId,name:'剪辑机 '+agent.machineId});
      return;
    }
    await queueGuard(req);
    const reader=queueReader(req);
    if(config.production&&reader.demo)throw new ApiError(401,'QUEUE_READER_KEY','队列对账员钥匙失效，请联系管理员');
    machines.set(req,{demo:reader.demo,groupIds:reader.groupIds,source:'queue:'+reader.id,name:'剪辑机'});
  };
  const storage=():WorkflowStorage=>{if(!config.workflowStorage)throw disabled();return config.workflowStorage;};
  const machineGroup=(req:FastifyRequest,wanted?:string)=>{
    const machine=machines.get(req)!;
    storage();
    const id=wanted??(machine.groupIds.length===1?machine.groupIds[0]:undefined);
    if(!id)throw new ApiError(400,'WORKFLOW_GROUP_REQUIRED','这把钥匙管好几个组，要写明 groupId');
    const group=machine.groupIds.includes(id)?db.prepare('SELECT id,name FROM groups WHERE id=? AND demo=?').get(id,machine.demo) as {id:string;name:string}|undefined:undefined;
    if(!group)throw new ApiError(403,'WORKFLOW_GROUP_FORBIDDEN','这把钥匙不管这个组');
    if(!workflowGroupEnabled(config,id))throw new ApiError(403,'WORKFLOW_GROUP_OFF','这个组还没开云审片');
    return {machine,group};
  };
  const event=(reviewId:string,action:'registered'|'approved'|'rejected'|'superseded',actor:{id:string|null;name:string},at:number,detail:{reason?:string;atSec?:number|null;note?:string}={})=>
    db.prepare('INSERT INTO workflow_cloud_review_events(review_id,action,actor_id,actor_name,reason,at_sec,note,at) VALUES(?,?,?,?,?,?,?,?)')
      .run(reviewId,action,actor.id,actor.name,detail.reason??null,detail.atSec??null,detail.note||null,at);

  // ---- 重剪换了任务号：新任务顶替旧任务 ----
  const replacedBy=(demo:number,group:string,taskId:string)=>
    db.prepare('SELECT new_task_id FROM workflow_cloud_replacements WHERE demo=? AND group_id=? AND old_task_id=?').pluck().get(demo,group,taskId) as string|undefined;
  const replaces=(demo:number,group:string,taskId:string)=>
    db.prepare('SELECT old_task_id FROM workflow_cloud_replacements WHERE demo=? AND group_id=? AND new_task_id=?').pluck().get(demo,group,taskId) as string|undefined;
  /** 同一条片用过的任务号，从早到晚。 */
  const lineage=(demo:number,group:string,taskId:string)=>{
    const tasks=[taskId];let next:string|undefined;
    while((next=replaces(demo,group,tasks[0]))&&!tasks.includes(next))tasks.unshift(next);
    while((next=replacedBy(demo,group,tasks[tasks.length-1]))&&!tasks.includes(next))tasks.push(next);
    return tasks;
  };
  /** 同一条片的全部版本，从早到晚；排第几就是第几版。 */
  const versionsOf=(r:Row)=>lineage(r.demo,r.group_id,r.task_id).flatMap(task=>
    db.prepare('SELECT * FROM workflow_cloud_reviews WHERE demo=? AND group_id=? AND task_id=? ORDER BY revision').all(r.demo,r.group_id,task) as Row[]);
  const versionOf=(r:Row)=>versionsOf(r).findIndex(v=>v.id===r.id)+1;
  const supersede=(id:string,machine:Machine,at:number,note?:string)=>{
    db.prepare('UPDATE workflow_cloud_reviews SET superseded_at=?,updated_at=? WHERE id=?').run(at,at,id);
    event(id,'superseded',{id:null,name:machine.name},at,{note});
  };
  /** 登记“新任务顶替旧任务”。只认本组、同环境、最新一版正被打回、还没被顶替的旧任务；已经登记过同一对就不再动。要在事务里叫。 */
  const replace=(machine:Machine,group:string,taskId:string,oldTaskId:string,reviewId:string,at:number)=>{
    if(oldTaskId===taskId)throw new ApiError(400,'WORKFLOW_REPLACE_SELF','新片和旧片是同一个任务号，不用写顶替，直接登记就是下一版');
    const mine=replaces(machine.demo,group,taskId);
    if(mine===oldTaskId)return;
    if(mine)throw new ApiError(409,'WORKFLOW_REPLACE_OTHER',`这条片已经登记为顶替任务 ${mine}，不能再改`);
    const old=db.prepare('SELECT * FROM workflow_cloud_reviews WHERE demo=? AND group_id=? AND task_id=? ORDER BY revision DESC LIMIT 1').get(machine.demo,group,oldTaskId) as Row|undefined;
    if(!old)throw new ApiError(404,'WORKFLOW_REPLACE_MISSING',`本组没有任务 ${oldTaskId} 的审片记录，不能顶替`);
    const taken=replacedBy(machine.demo,group,oldTaskId);
    if(taken)throw new ApiError(409,'WORKFLOW_REPLACE_TAKEN',`任务 ${oldTaskId} 已经被任务 ${taken} 顶替，不能再顶一次`);
    if(old.status!=='rejected')throw new ApiError(409,'WORKFLOW_REPLACE_NOT_REJECTED',`任务 ${oldTaskId} 现在是“${workflowReviewStatusLabel[old.status as WorkflowReviewStatus]}”，没被打回，不能顶替`);
    if(lineage(machine.demo,group,taskId).includes(oldTaskId))throw new ApiError(409,'WORKFLOW_REPLACE_LOOP',`任务 ${oldTaskId} 本来就是这条片后来的一版，新旧写反了`);
    db.prepare(`INSERT INTO workflow_cloud_replacements(demo,group_id,old_task_id,old_review_id,new_task_id,new_review_id,source,actor_name,at) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(machine.demo,group,oldTaskId,old.id,taskId,reviewId,machine.source,machine.name,at);
    supersede(old.id,machine,at,`由任务 ${taskId} 重剪顶替`);
  };

  app.post('/api/editing/cloud-delivery/upload-prepare',{preHandler:machineGuard},async(req,reply)=>{
    const input=prepareInput.parse(req.body),{machine,group}=machineGroup(req,input.groupId),at=now();
    const key=newWorkflowKey(input.kind,group.id,at),signed=signWorkflowUpload(storage(),key,at,input.bytes),assetId=randomUUID();
    db.transaction(()=>{
      // 领了上传地址却一直没登记的记录留 7 天；桶里的文件由桶自己的生命周期清。
      db.prepare('DELETE FROM workflow_cloud_assets WHERE review_id IS NULL AND expires_at<?').run(at-7*DAY);
      db.prepare('INSERT INTO workflow_cloud_assets(id,demo,group_id,kind,object_key,sha256,bytes,source,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(assetId,machine.demo,group.id,input.kind,key,input.sha256,input.bytes,machine.source,at,signed.expiresAt);
    }).immediate();
    reply.header('cache-control','no-store');
    return {assetId,key,url:signed.url,method:signed.method,headers:signed.headers,expiresAt:signed.expiresAt};
  });

  /** 这条片在工作台里是谁的：先认剪辑机给的 videoId，没有再按任务号找；同一任务号对到不同人就不猜。 */
  const ledgerVideo=(machine:Machine,group:string,videoId:string|undefined,taskId:string)=>{
    if(videoId){
      const video=db.prepare('SELECT v.id,v.user_id,u.group_id FROM videos v JOIN users u ON u.id=v.user_id WHERE v.id=? AND v.demo=? AND v.merged_into_video_id IS NULL').get(videoId,machine.demo) as Row|undefined;
      if(!video)throw new ApiError(404,'WORKFLOW_VIDEO_MISSING','工作台里找不到这条片');
      if(video.group_id!==group)throw new ApiError(403,'WORKFLOW_GROUP_FORBIDDEN','这条片不是这个组的');
      return video;
    }
    const found=db.prepare(`SELECT v.id,v.user_id FROM users u JOIN videos v ON v.user_id=u.id JOIN source_files s ON s.video_id=v.id
      WHERE u.group_id=? AND v.demo=? AND v.merged_into_video_id IS NULL AND json_extract(s.source_json,'$.taskId')=?
      ORDER BY v.submitted_at DESC,v.id LIMIT 20`).all(group,machine.demo,taskId) as Row[];
    return new Set(found.map(v=>v.user_id)).size===1?found[0]:undefined;
  };
  app.post('/api/editing/cloud-delivery/register',{preHandler:machineGuard},async(req,reply)=>{
    const input=registerInput.parse(req.body),{machine,group}=machineGroup(req,input.groupId);
    reply.header('cache-control','no-store');
    const asset=(key:string)=>{
      const row=db.prepare('SELECT * FROM workflow_cloud_assets WHERE object_key=? AND demo=? AND group_id=?').get(key,machine.demo,group.id) as Row|undefined;
      if(!row)throw new ApiError(404,'WORKFLOW_ASSET_MISSING','没有这张上传单，请重新申请上传地址');
      return row;
    };
    const preview=asset(input.previewKey),final=input.finalKey?asset(input.finalKey):undefined;
    // 上次登记成功、回执丢了：原样再交一次只回原来那条，不多出一版。
    const repeated=()=>{
      const id=db.prepare('SELECT review_id FROM workflow_cloud_assets WHERE id=?').pluck().get(preview.id) as string|null;
      if(!id)return;
      const review=db.prepare('SELECT * FROM workflow_cloud_reviews WHERE id=?').get(id) as Row;
      if(review.task_id!==input.taskId||review.final_key!==(input.finalKey??null))throw new ApiError(409,'WORKFLOW_ASSET_USED','这个文件已经登记给别的片子了');
      // 登记时没写、后来才指定的，拿同一个文件再登记一次就能补上“顶替谁”。
      if(input.replacesTaskId)replace(machine,group.id,input.taskId,input.replacesTaskId,review.id,now());
      return receipt(review,true);
    };
    const receipt=(review:Row,repeated:boolean)=>{
      const replacesTaskId=replaces(machine.demo,group.id,input.taskId);
      return {reviewId:review.id as string,status:review.status as WorkflowReviewStatus,revision:versionOf(review),videoId:review.video_id as string|null,
        submitterUserId:review.submitter_user_id as string|null,...(replacesTaskId?{replacesTaskId}:{}),repeated};
    };
    const done=db.transaction(repeated).immediate();if(done)return done;
    if(final?.review_id)throw new ApiError(409,'WORKFLOW_ASSET_USED','这个文件已经登记给别的片子了');
    for(const item of final?[preview,final]:[preview]){
      const state=await headWorkflowObject(storage(),item.object_key,now(),{bytes:item.bytes});
      if(state==='unavailable')throw new ApiError(503,'WORKFLOW_STORAGE_BUSY','云端存储暂时连不上，过一会再登记');
      if(state==='missing')throw new ApiError(409,'WORKFLOW_UPLOAD_INCOMPLETE',(item.kind==='final'?'成片':'小样')+'没传完整，或大小、类型和申请时不一样，请重传');
    }
    return db.transaction(()=>{
      const again=repeated();if(again)return again;
      if(final&&db.prepare('SELECT review_id FROM workflow_cloud_assets WHERE id=?').pluck().get(final.id))throw new ApiError(409,'WORKFLOW_ASSET_USED','这个文件已经登记给别的片子了');
      const taken=replacedBy(machine.demo,group.id,input.taskId);
      if(taken)throw new ApiError(409,'WORKFLOW_TASK_REPLACED',`这个任务已经被任务 ${taken} 顶替，不能再交新版`);
      const at=now(),id=randomUUID(),video=ledgerVideo(machine,group.id,input.videoId,input.taskId);
      const submitter=video?.user_id??input.submitterUserId??null;
      if(submitter&&!db.prepare("SELECT 1 FROM users WHERE id=? AND demo=? AND group_id=?").get(submitter,machine.demo,group.id))
        throw new ApiError(403,'WORKFLOW_SUBMITTER_GROUP','提交人不在这个组');
      const older=db.prepare('SELECT id,revision,superseded_at FROM workflow_cloud_reviews WHERE demo=? AND group_id=? AND task_id=? ORDER BY revision DESC').all(machine.demo,group.id,input.taskId) as Row[];
      const revision=(older[0]?.revision??0)+1,main=final??preview;
      db.prepare(`INSERT INTO workflow_cloud_reviews(id,demo,group_id,task_id,revision,video_id,submitter_user_id,talent,title,preview_key,final_key,sha256,bytes,duration_sec,registered_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,machine.demo,group.id,input.taskId,revision,video?.id??null,submitter,input.talent,input.title,
        preview.object_key,final?.object_key??null,main.sha256,main.bytes,input.durationSec??null,at,at);
      for(const item of final?[preview,final]:[preview])db.prepare('UPDATE workflow_cloud_assets SET review_id=?,verified_at=? WHERE id=?').run(id,at,item.id);
      event(id,'registered',{id:null,name:machine.name},at);
      for(const old of older)if(old.superseded_at===null)supersede(old.id,machine,at);
      if(input.replacesTaskId)replace(machine,group.id,input.taskId,input.replacesTaskId,id,at);
      return receipt(db.prepare('SELECT * FROM workflow_cloud_reviews WHERE id=?').get(id) as Row,false);
    }).immediate();
  });

  app.get('/api/editing/cloud-delivery/feedback',{preHandler:machineGuard},async(req,reply)=>{
    const query=feedbackQuery.parse(req.query),{machine,group}=machineGroup(req,query.groupId);
    const rows=db.prepare(`SELECT * FROM workflow_cloud_reviews WHERE demo=? AND group_id=? AND status='rejected' AND superseded_at IS NULL AND decided_at>?
      ORDER BY decided_at DESC,id LIMIT ?`).all(machine.demo,group.id,query.since??-1,query.limit) as Row[];
    reply.header('cache-control','no-store');
    return {now:now(),groupId:group.id,items:rows.map(r=>({reviewId:r.id,taskId:r.task_id,revision:versionOf(r),videoId:r.video_id,submitterUserId:r.submitter_user_id,
      talent:r.talent,title:r.title,reason:r.reject_reason,reasonLabel:workflowRejectReasonLabel(r.reject_reason),atSec:r.reject_at_sec,note:r.reject_note??'',
      reviewer:r.decided_by_name,rejectedAt:r.decided_at,recut:true}))};
  });

  const user=(req:FastifyRequest)=>{
    const actor=req.auth!.user;
    if(!workflowReviewEnabled(config,actor))throw disabled();
    return actor;
  };
  // 演示数据和真实数据永远分开；管理员看全公司，组长看全组，小组长多看自己带的人，组员看自己的和本组没认出提交人的。
  const visible=(u:UserRow):{sql:string;params:(string|number|null)[]}=>
    u.role==='admin'?{sql:'r.demo=?',params:[u.demo]}:
    u.role==='leader'?{sql:'r.demo=? AND r.group_id=?',params:[u.demo,u.group_id]}:
    {sql:`r.demo=? AND r.group_id=? AND (r.submitter_user_id IS NULL OR r.submitter_user_id=?${isTeamLead(u)?" OR r.submitter_user_id IN (SELECT id FROM users WHERE team_lead_id=? AND group_id=? AND demo=? AND role='member' AND status='active')":''})`,
      params:[u.demo,u.group_id,u.id,...(isTeamLead(u)?[u.id,u.group_id,u.demo]:[])]};
  const mayDecide=(u:UserRow,r:Row)=>u.role==='admin'||r.group_id===u.group_id&&(u.role==='leader'||r.submitter_user_id===null||r.submitter_user_id===u.id);
  const select=`SELECT r.*,g.name group_name,s.name submitter_name FROM workflow_cloud_reviews r JOIN groups g ON g.id=r.group_id LEFT JOIN users s ON s.id=r.submitter_user_id`;
  const dto=(u:UserRow,r:Row):WorkflowReviewItem=>{
    const play=signWorkflowPlay(storage(),r.preview_key,now()),chain=versionsOf(r),scoped=visible(u);
    const versions=chain.length<2?[]:chain.map((v,index)=>({row:v,revision:index+1}))
      .filter(({row})=>db.prepare('SELECT 1 FROM workflow_cloud_reviews r WHERE r.id=? AND '+scoped.sql).get(row.id,...scoped.params))
      .map(({row,revision})=>({id:row.id,revision,status:row.status,registeredAt:row.registered_at,
        reject:row.status==='rejected'?{label:workflowRejectReasonLabel(row.reject_reason),atSec:row.reject_at_sec,note:row.reject_note??''}:null}));
    return {id:r.id,status:r.status,groupId:r.group_id,groupName:r.group_name,taskId:r.task_id,revision:chain.findIndex(v=>v.id===r.id)+1,versions,superseded:r.superseded_at!==null,videoId:r.video_id,
      talent:r.talent,title:r.title,submitterId:r.submitter_user_id,submitterName:r.submitter_name,durationSec:r.duration_sec,bytes:r.bytes,hasFinal:r.final_key!==null,
      registeredAt:r.registered_at,decidedAt:r.decided_at,decidedBy:r.decided_by_name,
      reject:r.status==='rejected'?{reason:r.reject_reason,label:workflowRejectReasonLabel(r.reject_reason),atSec:r.reject_at_sec,note:r.reject_note??''}:null,
      canDecide:r.superseded_at===null&&mayDecide(u,r),previewUrl:play.url,previewExpiresAt:play.expiresAt};
  };
  const review=(u:UserRow,id:string)=>{
    const row=db.prepare(select+' WHERE r.id=? AND r.demo=?').get(id,u.demo) as Row|undefined;
    if(!row)throw new ApiError(404,'WORKFLOW_REVIEW_MISSING','找不到这条审片记录');
    const scoped=visible(u);
    if(!db.prepare('SELECT 1 FROM workflow_cloud_reviews r WHERE r.id=? AND '+scoped.sql).get(id,...scoped.params))throw new ApiError(403,'FORBIDDEN','不能看其他人的片子');
    return row;
  };

  app.get('/api/workflow/reviews',{preHandler:auth},async(req):Promise<WorkflowReviewPage>=>{
    const u=user(req),query=listQuery.parse(req.query);
    if(query.groupId&&u.role!=='admin'&&query.groupId!==u.group_id)throw new ApiError(403,'FORBIDDEN','不能看其他组的片子');
    const scoped=visible(u);
    // 待审里不算已经被新一版顶掉的：审了也没用。
    const live="NOT(r.status='pending_review' AND r.superseded_at IS NOT NULL)";
    const build=(skip:'status'|'talent'|'userId'|null)=>{
      const sql=[scoped.sql,live],params:(string|number|null)[]=[...scoped.params];
      const add=(clause:string,value:string)=>{sql.push(clause);params.push(value);};
      if(query.groupId)add('r.group_id=?',query.groupId);
      if(query.status!=='all'&&skip!=='status')add('r.status=?',query.status);
      if(query.talent&&skip!=='talent')add('r.talent=?',query.talent);
      if(query.userId&&skip!=='userId')add('r.submitter_user_id=?',query.userId);
      return {sql:sql.join(' AND '),params};
    };
    const where=build(null),byStatus=build('status'),byTalent=build('talent'),byUser=build('userId');
    const order=query.status==='pending_review'?'r.registered_at,r.id':query.status==='all'?'r.registered_at DESC,r.id':'r.decided_at DESC,r.id';
    return db.transaction(()=>{
      const counts:Record<WorkflowReviewStatus,number>={pending_review:0,approved:0,rejected:0};
      for(const row of db.prepare(`SELECT r.status,count(*) n FROM workflow_cloud_reviews r WHERE ${byStatus.sql} GROUP BY r.status`).all(...byStatus.params) as {status:WorkflowReviewStatus;n:number}[])counts[row.status]=row.n;
      const total=query.status==='all'?counts.pending_review+counts.approved+counts.rejected:counts[query.status];
      const rows=db.prepare(`${select} WHERE ${where.sql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...where.params,query.pageSize,(query.page-1)*query.pageSize) as Row[];
      return {now:now(),items:rows.map(r=>dto(u,r)),page:query.page,pageSize:query.pageSize,total,counts,
        talents:db.prepare(`SELECT r.talent name,count(*) count FROM workflow_cloud_reviews r WHERE ${byTalent.sql} GROUP BY r.talent ORDER BY count DESC,r.talent LIMIT 200`).all(...byTalent.params) as WorkflowReviewPage['talents'],
        submitters:u.role==='member'&&!isTeamLead(u)?[]:db.prepare(`SELECT s.id,s.name,count(*) count FROM workflow_cloud_reviews r JOIN users s ON s.id=r.submitter_user_id WHERE ${byUser.sql} GROUP BY s.id ORDER BY count DESC,s.name LIMIT 200`).all(...byUser.params) as WorkflowReviewPage['submitters'],
        groups:u.role==='admin'?db.prepare('SELECT id,name FROM groups WHERE demo=? ORDER BY id').all(u.demo).filter((g:any)=>workflowGroupEnabled(config,g.id)) as WorkflowReviewPage['groups']:[]};
    })();
  });
  app.get('/api/workflow/reviews/:id',{preHandler:auth},async req=>{
    const u=user(req),{id}=z.object({id:uuid}).parse(req.params);
    return {now:now(),item:dto(u,review(u,id))};
  });

  const decide=(u:UserRow,id:string,target:'approved'|'rejected',seen:WorkflowReviewStatus|undefined,detail?:{reason:WorkflowRejectReason;atSec:number|null;note:string})=>db.transaction(()=>{
    const row=review(u,id),at=now();
    if(!mayDecide(u,row))throw new ApiError(403,'FORBIDDEN','这条由提交人、组长或管理员来审');
    if(row.superseded_at!==null)throw new ApiError(409,'WORKFLOW_REVIEW_SUPERSEDED','这条已经有新的一版，请审新版');
    const same=row.status===target&&(target==='approved'||row.reject_reason===detail!.reason&&row.reject_at_sec===detail!.atSec&&(row.reject_note??'')===detail!.note);
    if(same)return {changed:false,workspaceReturned:false,item:dto(u,row)};
    // 页面停久了，别人已经先审过：不悄悄盖掉别人的决定，让他看清楚再点。
    if(seen&&row.status!==seen)throw new ApiError(409,'WORKFLOW_REVIEW_CHANGED',`这条刚被${row.decided_by_name??'别人'}改成${workflowReviewStatusLabel[row.status as WorkflowReviewStatus]}，看一眼再决定`);
    if(detail?.atSec!=null&&row.duration_sec!==null&&detail.atSec>row.duration_sec+1)throw new ApiError(400,'WORKFLOW_REVIEW_TIME','时间点超出了片长');
    db.prepare(`UPDATE workflow_cloud_reviews SET status=?,decided_by=?,decided_by_name=?,decided_at=?,reject_reason=?,reject_at_sec=?,reject_note=?,updated_at=? WHERE id=?`)
      .run(target,u.id,u.name,at,detail?.reason??null,detail?.atSec??null,detail?.note||null,at,id);
    event(id,target,{id:u.id,name:u.name},at,detail);
    // 打回的片不能还躺在工作台“已审”里等着发：撤掉已审标记，回到“可以发”。已经定时、正在发的不动。
    const workspaceReturned=target==='rejected'&&!!row.video_id&&db.prepare(`DELETE FROM workspace_review_marks WHERE video_id=?
      AND EXISTS(SELECT 1 FROM videos v WHERE v.id=workspace_review_marks.video_id AND v.status='ready')
      AND NOT EXISTS(SELECT 1 FROM publish_items p WHERE p.video_id=workspace_review_marks.video_id AND p.result IN ('pending','scheduled','uncertain','stalled'))`).run(row.video_id).changes>0;
    audit(db,u,target==='approved'?'workflow_review_approve':'workflow_review_reject',id,{from:row.status,taskId:row.task_id,revision:row.revision,...(detail??{}),...(workspaceReturned?{workspaceReturned}:{})},at);
    return {changed:true,workspaceReturned,item:dto(u,review(u,id))};
  }).immediate();
  app.post('/api/workflow/reviews/:id/approve',{preHandler:auth},async req=>{
    const u=user(req),{id}=z.object({id:uuid}).parse(req.params),input=approveInput.parse(req.body??{});
    return decide(u,id,'approved',input.expected);
  });
  app.post('/api/workflow/reviews/:id/reject',{preHandler:auth},async req=>{
    const u=user(req),{id}=z.object({id:uuid}).parse(req.params),input=rejectInput.parse(req.body??{});
    return decide(u,id,'rejected',input.expected,{reason:input.reason,atSec:input.atSec==null?null:Math.round(input.atSec*10)/10,note:input.note});
  });
}
