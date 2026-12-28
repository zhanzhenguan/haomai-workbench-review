import {permissionFlags,isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {fixedIntroEvidence} from '../../../shared/intro.js';
import {categories} from '../benchmark/benchmark-service.js';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {ApiError,audit,digest,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {producerInput,producerProgress,producerSettings,wordSubtitles} from '../../../shared/editing/producer.js';
import {libraryProduct,libraryTalent,libraryOutfit,librarySnapshot,approvedImages} from '../library/library-domain.js';
import {signCos} from '../video/video-preview-storage.js';
import {validateClonePrice} from '../clone/clone-facts.js';
import {readClonePriceReview} from '../clone/clone-price-review.js';
import {producerVideoDuration} from '../../utils/producer-video-duration.js';
import {
  GENERATION_RECOVERY,
  PRODUCER_LEASE,
  cloneProductCatalog,
  createProducerJobs,
  deliveryBuild,
  deliveryPath,
  failedProgress,
  id,
  jobPrice,
  lease,
  producerConfig,
  producerFailures,
  producerNotices,
  producerSettingsKey,
  sha256,
  sweepProducerLeases,
  visibleRevision,
  type Row,
} from './producer-jobs.js';

type Guard=(req:FastifyRequest)=>Promise<void>;

export function registerProducerJobs(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,admin:Guard){
 const {
  eligibleQueue,get,readable,writable,storage,physicalKey,link,assets,progress,metadata,registration,view,etag,summary,
  source,create,requestJobs,replacement,draftMessage,draftReplayMessage,checkReplaced,draftAction,draftEventId,draftSource,
  draftScope,jobDraftKey,draftReceipt,activeSourceDraft,bindLegacyDraft,worker,workerInfo,workerId,ownedLease,pathId,
  resolution,task,prepareUpload,finishUpload,
 }=createProducerJobs(db,config,now);
 app.get('/api/make/enabled',{preHandler:auth},async req=>({enabled:!!config.videoStorage,version:2,libraryVersion:1,submissionRecovery:1,sourceDrafts:1,defaultMode:'remake',delivery:'clean-video-and-word-subtitles',
  groups:db.prepare('SELECT id,name FROM groups'+isolatedSql(' WHERE demo=?')+' ORDER BY rowid').all(...isolatedParams(req.auth!.user.demo)),products:cloneProductCatalog(db,req.auth!.user.demo),categories:categories(db),
  recent:db.prepare('SELECT v.product,v.account_id accountId,v.submitted_at submittedAt,v.published_at publishedAt FROM videos v WHERE v.user_id=? ORDER BY COALESCE(v.published_at,v.submitted_at) DESC LIMIT 100').all(req.auth!.user.id),
  accounts:db.prepare('SELECT a.id,a.name,a.user_id userId,u.name talent FROM accounts a JOIN users u ON u.id=a.user_id WHERE a.retired_at IS NULL AND a.group_id=? AND a.demo=? AND (a.user_id=? OR EXISTS(SELECT 1 FROM account_users au WHERE au.account_id=a.id AND au.user_id=?)) ORDER BY a.rowid').all(req.auth!.user.group_id,req.auth!.user.demo,req.auth!.user.id,req.auth!.user.id)
 }));
 app.post('/api/make/jobs',{preHandler:auth},async req=>({jobs:create(producerInput.parse(req.body),req.auth!.user).map(j=>view(j,req.auth!.user))}));
 app.post('/api/make/submissions/:id/reserve',{preHandler:auth},async req=>{
  const u=req.auth!.user,requestId=pathId(req);
  const input=z.object({draft:producerInput,
   choice:z.object({prior:id,action:z.enum(['replace','separate'])}).strict().optional()}).strict().parse(req.body);
  if(requestId!==input.draft.requestId||input.draft.kind!=='clone')throw new ApiError(400,'MAKE_SOURCE_DRAFT','请重新打开复刻');
  const scope=draftScope(source(input.draft,u).sourceKey!,input.draft),contentHash=sha256(JSON.stringify(input.draft));
  return db.transaction(()=>{
   if(replacement(u,requestId))throw new ApiError(409,'MAKE_SUBMISSION_REPLACED',draftMessage);
   bindLegacyDraft(u,scope,requestId,contentHash);
   const savedSource=draftSource(u,requestId);
   if(savedSource&&savedSource!==scope.key)throw new ApiError(409,'MAKE_REQUEST_CONFLICT','同一个交任务编号不能换原片或达人');
   const receipt=draftReceipt(u,scope,requestId);
   if(receipt){
    if(receipt.contentHash&&receipt.contentHash!==contentHash)throw new ApiError(409,'MAKE_REQUEST_CONFLICT','同一个交任务编号不能换内容');
    if(!receipt.contentHash)audit(db,u,draftAction,scope.key,{requestId,contentHash},now());
    return {ok:true};
   }
   const existing=requestJobs(u,requestId);
   if(existing.length){
    if(jobDraftKey(existing[0])!==scope.key)throw new ApiError(409,'MAKE_REQUEST_CONFLICT','同一个交任务编号不能换原片或达人');
    audit(db,u,draftAction,scope.key,{requestId,contentHash},now(),draftEventId(u,requestId));return {ok:true};
   }
   const active=activeSourceDraft(u,scope);
   if(input.choice&&input.choice.prior!==active?.prior)throw new ApiError(409,'MAKE_DRAFT_CHANGED','上一单状态变了，请重新核对');
   if(active){
    const {prior,submittedAt}=active;
    const jobs=requestJobs(u,prior);
    const canReplace=jobs.every(j=>j.status==='queued'&&!j.assets_ready&&j.started_at===null);
    if(input.choice?.prior!==prior||input.choice.action==='replace'&&!canReplace)return {conflict:{prior,canReplace,submittedAt}};
    if(input.choice.action==='replace'){
     readClonePriceReview(db,u.id,requestId,now());
     if(db.prepare('SELECT 1 FROM make_submission_replacements WHERE user_id=? AND replacement_id=?').get(u.id,requestId))
      throw new ApiError(409,'MAKE_REQUEST_CONFLICT','这个编号已经换过稿，请重新打开复刻');
     db.prepare('INSERT INTO make_submission_replacements(user_id,request_id,replacement_id) VALUES(?,?,?)').run(u.id,prior,requestId);
     db.prepare("UPDATE make_jobs SET status='cancelled',completed_at=?,updated_at=? WHERE user_id=? AND request_id=? AND status='queued'").run(now(),now(),u.id,prior);
    }
   }
   audit(db,u,draftAction,scope.key,{requestId,contentHash,...input.choice},now(),draftEventId(u,requestId));
   return {ok:true};
  }).immediate();
 });
 app.get('/api/make/submissions/:id',{preHandler:auth},async req=>{
  const u=req.auth!.user,requestId=pathId(req);
  return {jobs:requestJobs(u,requestId).map(j=>view(j,u)),replacementId:replacement(u,requestId)};
 });
 app.post('/api/make/submissions/:id/replace',{preHandler:auth},async req=>{
  const u=req.auth!.user,requestId=pathId(req);
  const {reviewedReplacementId}=z.object({reviewedReplacementId:id.optional()}).strict().parse(req.body??{});
  return db.transaction(()=>{
   const successor=replacement(u,requestId);
   // A different editor already replaced this entry. Follow it before allowing another submit.
   if(successor)return {jobs:[],replacementId:successor,alreadyReplaced:true};
   const jobs=requestJobs(u,requestId);
   if(jobs.some(j=>j.assets_ready||j.started_at!==null))return {jobs:jobs.map(j=>view(j,u))};
   const at=now();
   if(reviewedReplacementId&&(
    reviewedReplacementId===requestId||!readClonePriceReview(db,u.id,reviewedReplacementId,at)||
    replacement(u,reviewedReplacementId)||requestJobs(u,reviewedReplacementId).length||draftSource(u,reviewedReplacementId)||
    db.prepare('SELECT 1 FROM make_submission_replacements WHERE user_id=? AND replacement_id=?').get(u.id,reviewedReplacementId)
   ))throw new ApiError(409,'MAKE_REPLACEMENT_REVIEW','请重新核对到手价再交');
   const replacementId=reviewedReplacementId??randomUUID();
   db.prepare('INSERT INTO make_submission_replacements(user_id,request_id,replacement_id) VALUES(?,?,?)').run(u.id,requestId,replacementId);
   const key=jobs[0]?jobDraftKey(jobs[0]):draftSource(u,requestId);
   if(key)audit(db,u,draftAction,key,{requestId:replacementId,prior:requestId},at,draftEventId(u,replacementId));
   db.prepare("UPDATE make_jobs SET status='cancelled',completed_at=?,updated_at=? WHERE user_id=? AND demo=? AND request_id=? AND status='queued'").run(at,at,u.id,u.demo,requestId);
   return {jobs:[],replacementId};
  }).immediate();
 });
 app.get('/api/make/source-count',{preHandler:auth},async req=>{
  const q=z.object({type:z.enum(['benchmark','video','job']),id}).strict().parse(req.query),u=req.auth!.user;
  const src=source({source:q} as z.infer<typeof producerInput>,u);
  return {count:(db.prepare("SELECT count(*) n FROM make_jobs WHERE source_key=? AND demo=? AND status='completed'").get(src.sourceKey,u.demo) as Row).n,defaultMode:'remake'};
 });
 app.get('/api/make/jobs',{preHandler:auth},async(req,reply)=>{
  sweepProducerLeases(db,now());const u=req.auth!.user,q=z.object({scope:z.enum(['mine','group','all']).default('group'),groupId:z.string().max(50).optional(),attention:z.enum(['1']).optional(),status:z.enum(['queued','running','awaiting_confirmation','completed','failed','cancelled']).optional(),offset:z.coerce.number().int().min(0).default(0),limit:z.coerce.number().int().min(1).max(100).default(50)}).strict().parse(req.query);
  if(q.scope==='all'&&u.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员能看全部合计');
  const rows=db.prepare("SELECT * FROM make_jobs WHERE "+(q.attention?"status IN ('failed','awaiting_confirmation') AND ":'')+'demo=? AND (? IS NULL OR user_id=?) AND (? IS NULL OR group_id=?) AND (? IS NULL OR status=?) ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?')
   .all(u.demo,q.scope==='mine'?u.id:null,u.id,q.groupId||(q.scope==='group'?u.group_id:null),q.groupId||u.group_id,q.status||null,q.status||null,q.limit,q.offset) as Row[];
  if(etag(req,reply,[u.role,q,rows.map(visibleRevision),db.prepare('SELECT j.id,j.created_at '+eligibleQueue+' ORDER BY j.id').all(),rows.map(j=>[metadata(j),j.status==='completed'?registration(j,u):null])]))return reply;
  return {items:rows.map(j=>summary(j,u)),offset:q.offset,limit:q.limit};
 });
 app.get('/api/make/jobs/:id',{preHandler:auth},async(req,reply)=>{sweepProducerLeases(db,now());const j=get(pathId(req));readable(req.auth!.user,j);if(etag(req,reply,[req.auth!.user.role,visibleRevision(j),metadata(j),j.status==='completed'?registration(j,req.auth!.user):null]))return reply;return view(j,req.auth!.user);});
 app.post('/api/make/jobs/:id/submit',{preHandler:auth},async req=>{
  const j=get(pathId(req)),u=req.auth!.user;writable(u,j);
  checkReplaced(j,u);
  if(j.assets_ready&&j.status!=='cancelled')return view(j,u);
  if(j.status!=='queued')throw new ApiError(409,'MAKE_STATE','这条任务已开始');
  const a=assets(j),input=JSON.parse(j.input_json);
  const p=j.product_id?libraryProduct(db,j.product_id,j.demo,true):undefined,t=j.talent_id?libraryTalent(db,j.talent_id,j.demo):undefined,o=j.outfit_id&&t?libraryOutfit(db,j.outfit_id,t.id):undefined;
  const frozenProduct=input.librarySnapshot?.product;
  const imgs:{kind:string}[]=p?approvedImages(db,p.id):frozenProduct?.images??[];
  if(j.kind==='clone'&&!a.some(x=>x.kind==='source')||!input.traffic&&(!['front','back','detail'].every(k=>imgs.some(i=>i.kind===k))&&a.filter(x=>x.kind==='product').length<3))throw new ApiError(409,'MAKE_ASSETS_MISSING','请先上传原片，并补齐产品库三视图');
  if(!j.account_id&&(!t?.voice_key||!o?.image_key))throw new ApiError(409,'MAKE_TALENT_ASSETS_MISSING','请先给达人补齐声音和形象图');
  if(input.librarySnapshot){
   const refreshed=librarySnapshot(db,p,input.librarySnapshot.talent?t:undefined,o,input.facts);
   input.librarySnapshot={...refreshed,product:refreshed.product?{...refreshed.product,price:frozenProduct?.price??null}:frozenProduct??null};
  }
  const ready=db.prepare("UPDATE make_jobs SET assets_ready=1,blocked_reason=NULL,input_json=?,updated_at=? WHERE id=? AND status='queued' AND assets_ready=0").run(JSON.stringify(input),now(),j.id);
  const current=get(j.id);
  checkReplaced(current,u);
  if(!ready.changes&&!current.assets_ready)throw new ApiError(409,'MAKE_STATE','这条任务已结束');
  return view(current,u);
 });
 for(const action of ['retry','revise','reuse'] as const)app.post('/api/make/jobs/:id/'+action,{preHandler:auth},async req=>{
  const u=req.auth!.user,j=get(pathId(req));readable(u,j);if(action!=='reuse')writable(u,j);
  if(action==='retry'&&j.status!=='failed'&&!j.generation_recovery||action==='revise'&&j.status!=='completed'||action==='reuse'&&(j.status!=='completed'||j.group_id===u.group_id))throw new ApiError(409,'MAKE_STATE','当前不能执行这个操作');
  if(action==='retry'&&j.generation_recovery&&j.status!=='failed')return {jobs:[view(j,u)]};
  if(action==='reuse'){
   const input=producerInput.parse(req.body);if(input.source.type!=='job'||input.source.id!==j.id)throw new ApiError(400,'MAKE_SOURCE_MISMATCH','拿来用需要带原任务号');
   return {jobs:create({...input,mode:input.kind==='clone'?(input.mode||'remake'):undefined},u,j,true).map(x=>view(x,u))};
  }
  const input=z.object({requestId:id,feedback:z.string().trim().max(2000).default('')}).strict().parse(req.body);
  if(action==='revise'&&!input.feedback)throw new ApiError(400,'MAKE_FEEDBACK_REQUIRED','请写一句哪里不好');
  if(action==='retry'&&j.generation_risk){
   db.prepare("UPDATE make_jobs SET status='queued',generation_recovery=1,blocked_reason=?,worker_id=NULL,lease_token=NULL,lease_expires_at=NULL,claim_request_id=NULL,failure_code=NULL,failure_reason=NULL,completed_at=NULL,updated_at=? WHERE id=?").run(GENERATION_RECOVERY,now(),j.id);
   return {jobs:[view(get(j.id),u)]};
  }
  const {assetSourceJobId:_,referenceJobId:__,retryOperatorId:___,librarySnapshot:____,...previous}=JSON.parse(j.input_json);
  // 组长/管理员替人重试或换一版：新单仍记在原发起人名下、用原来的号（managedRetry 核过操作人）。
  const retryOwner=u.id!==j.user_id?db.prepare('SELECT * FROM users WHERE id=?').get(j.user_id) as UserRow|undefined:undefined;
  if(u.id!==j.user_id&&!retryOwner)throw new ApiError(409,'MAKE_OWNER_MISSING',action==='retry'?'原发起人不存在，不能重试':'原发起人不存在，不能换一版');
  return {jobs:create(producerInput.parse({...previous,requestId:input.requestId,count:1,instruction:action==='revise'?input.feedback:previous.instruction}),retryOwner||u,j,false,retryOwner?u:undefined).map(x=>view(x,u))};
 });
 app.post('/api/make/jobs/:id/cancel',{preHandler:auth},async req=>{
  // A job the producer stopped is queued with a reason and no worker; its owner may drop it instead of waiting for an administrator.
  const j=get(pathId(req));writable(req.auth!.user,j);const stopped=!!j.blocked_reason&&j.blocked_reason!=='assets_pending';
  if(j.status!=='queued'||j.started_at!==null&&!stopped)throw new ApiError(409,'MAKE_ALREADY_STARTED','只有还没开始、或已经停下的任务能取消');
  // Recheck in the write: a resumed job may have been claimed meanwhile.
  const changed=db.prepare("UPDATE make_jobs SET status='cancelled',completed_at=?,updated_at=? WHERE id=? AND status='queued' AND (started_at IS NULL OR (blocked_reason IS NOT NULL AND blocked_reason<>'assets_pending'))").run(now(),now(),j.id).changes;
  if(!changed)throw new ApiError(409,'MAKE_ALREADY_STARTED','只有还没开始、或已经停下的任务能取消');return {ok:true};
 });
 app.post('/api/make/jobs/:id/confirm-lines',{preHandler:auth},async req=>{
  const j=get(pathId(req)),u=req.auth!.user;readable(u,j);
  if(u.id===j.user_id||!(u.role==='admin'||u.role==='leader'&&u.group_id===j.group_id))throw new ApiError(403,'MAKE_CONFIRM_SCOPE','请由本组组长或管理员确认，发起人不能确认自己的台词');
  if(j.status!=='awaiting_confirmation')throw new ApiError(409,'MAKE_STATE','这条任务不在等确认');
  validateClonePrice(JSON.parse(j.progress_json).lines??[],jobPrice(j));
  db.prepare("UPDATE make_jobs SET status='queued',phase='render',confirmed_lines_json=json_extract(progress_json,'$.lines'),confirmed_by=?,confirmed_at=?,updated_at=? WHERE id=?").run(u.id,now(),now(),j.id);return view(get(j.id),u);
 });
 app.get('/api/make/jobs/:id/download',{preHandler:auth},async req=>{
  const j=get(pathId(req)),u=req.auth!.user;readable(u,j);if(u.id!==j.user_id&&u.role!=='admin'&&(!u.group_id||u.group_id!==j.group_id))throw new ApiError(403,'MAKE_DOWNLOAD_SCOPE','别组的成片请先拿来用');if(j.status!=='completed')throw new ApiError(409,'MAKE_NOT_DONE','这条片子还没做好');
  const r=JSON.parse(j.result_json);return {jobId:j.id,expiresAt:now()+3600_000,
   video:{url:link(r.videoKey),filename:'clean.mp4',subtitleBurned:false},subtitles:{url:link(r.subtitlesKey),filename:'subtitles.json',format:'haomai.word-subtitles@1'},cover:{url:link(r.coverKey)},...(r.burnedKey?{burned:{url:link(r.burnedKey),filename:'burned.mp4',subtitleBurned:true}}:{})};
 });
 app.post('/api/make/jobs/:id/uploads/prepare',{preHandler:auth},req=>prepareUpload(req,false));
 app.post('/api/make/jobs/:id/uploads/finish',{preHandler:auth},req=>finishUpload(req,false));
 app.post('/api/producer/jobs/:id/uploads/prepare',{preHandler:worker},req=>prepareUpload(req,true));
 app.post('/api/producer/jobs/:id/uploads/finish',{preHandler:worker},req=>finishUpload(req,true));
 app.post('/api/producer/heartbeat',{preHandler:worker},async req=>{
  const input=z.object({version:z.string().max(100)}).strict().parse(req.body),{id:wid,demo}=workerInfo(req),at=now();
  const runningWhere=" WHERE worker_id=?"+isolatedSql(' AND demo=?')+" AND status='running'",scope=[wid,...isolatedParams(demo)];
  const active=(db.prepare('SELECT count(*) n FROM make_jobs'+runningWhere).get(...scope) as Row).n;
  db.transaction(()=>{
   db.prepare('UPDATE make_jobs SET lease_expires_at=MAX(lease_expires_at,?)'+runningWhere+' AND lease_expires_at>?').run(at+PRODUCER_LEASE,...scope,at);
   db.prepare('UPDATE make_workers SET heartbeat_at=?,version=?,active_jobs=? WHERE id=?').run(at,input.version,active,wid);
  })();
  return {generationProtocol:1,settings:producerConfig(db,demo),jobs:(db.prepare('SELECT * FROM make_jobs'+runningWhere).all(...scope) as Row[]).map(task)};
 });
 app.post('/api/producer/claim',{preHandler:worker},async req=>{
  storage();const input=z.object({requestId:id,generationProtocol:z.literal(1).optional()}).strict().parse(req.body),{id:wid,demo}=workerInfo(req),protocol=input.generationProtocol??0;
  return db.transaction(()=>{
   const old=db.prepare("SELECT * FROM make_jobs WHERE worker_id=?"+isolatedSql(' AND demo=?')+" AND claim_request_id=?").get(wid,...isolatedParams(demo),input.requestId) as Row|undefined;if(old)return {job:old.status==='running'?task(old):null,settings:producerConfig(db,demo)};
   const settings=producerConfig(db,demo),active=(db.prepare("SELECT count(*) n FROM make_jobs WHERE status='running'"+isolatedSql(' AND demo=?')).get(...isolatedParams(demo)) as Row).n;
   if(active>=settings.concurrency)return {job:null,settings};
   const j=db.prepare('SELECT j.* '+eligibleQueue+isolatedSql(' AND j.demo=?')+' AND (j.generation_recovery=0 OR ?=1) ORDER BY j.created_at,j.id LIMIT 1').get(...isolatedParams(demo),protocol) as Row|undefined;
   if(!j)return {job:null,settings};
   db.prepare("UPDATE make_jobs SET status='running',worker_id=?,lease_token=?,lease_expires_at=?,claim_request_id=?,progress_version=0,started_at=COALESCE(started_at,?),updated_at=?,generation_protocol=?,generation_risk=MAX(generation_risk,?) WHERE id=?")
    .run(wid,randomBytes(32).toString('base64url'),now()+PRODUCER_LEASE,input.requestId,now(),now(),protocol,Number(protocol===0&&j.phase!=='plan'),j.id);
   return {job:task(get(j.id)),settings};
  })();
 });
 app.post('/api/producer/jobs/:id/generation-receipt',{preHandler:worker},async req=>{
  const input=z.object({leaseToken:lease,jobId:id,segment:z.string().min(1).max(100),attempt:z.number().int().min(1).max(4),
   nodeName:z.string().regex(/^hm_[0-9a-f]{16}_[0-9a-f]{16}_a[1-4]$/),signature:z.string().regex(/^[0-9a-f]{64}$/),
   reservedPoints:z.number().int().positive().max(1200),nodeKey:z.string().regex(/^[a-zA-Z0-9_.:-]{1,200}$/).optional()}).strict().parse(req.body);
  return db.transaction(()=>{
   const j=ownedLease(req,pathId(req),input.leaseToken);
   if(j.id!==input.jobId||j.phase==='plan'||j.generation_protocol!==1||j.generation_recovery)
    throw new ApiError(409,'MAKE_GENERATION_CHECK','只可查询原任务的生成节点');
   const part=(value:string)=>createHash('sha256').update(value).digest('hex').slice(0,16);
   if(input.nodeName!==['hm',part(j.id),part(input.segment),'a'+input.attempt].join('_'))
    throw new ApiError(409,'MAKE_GENERATION_CHECK','节点名与原任务或段号不符');
   const old=db.prepare('SELECT * FROM make_generation_receipts WHERE job_id=? AND segment=? AND attempt=?').get(j.id,input.segment,input.attempt) as Row|undefined;
   if(input.nodeKey){
    if(!old||old.node_name!==input.nodeName||old.signature!==input.signature||old.reserved_points!==input.reservedPoints)
     throw new ApiError(409,'MAKE_GENERATION_CHECK','原节点回执对不上');
    if(old.node_key)return {granted:false};
    db.prepare('UPDATE make_generation_receipts SET node_key=? WHERE job_id=? AND segment=? AND attempt=?').run(input.nodeKey,j.id,input.segment,input.attempt);
   }else{
    if(old)return {granted:false};
    db.prepare('INSERT INTO make_generation_receipts VALUES(?,?,?,?,?,?,NULL)').run(j.id,input.segment,input.attempt,input.nodeName,input.signature,input.reservedPoints);
   }
   db.prepare('UPDATE make_jobs SET generation_risk=1 WHERE id=?').run(j.id);
   return {granted:true};
  })();
 });
 app.post('/api/producer/jobs/:id/progress',{preHandler:worker},async req=>{
  const input=z.object({leaseToken:lease,sequence:z.number().int().positive(),progress:producerProgress}).strict().parse(req.body),j=ownedLease(req,pathId(req),input.leaseToken);
  if(input.sequence<=j.progress_version)return {ok:true,sequence:j.progress_version,leaseExpiresAt:j.lease_expires_at};
  if(j.phase==='plan'&&['出画面','合成','做好'].includes(input.progress.stage))throw new ApiError(409,'MAKE_CONFIRM_REQUIRED','台词还没确认');
  const confirmed=JSON.parse(j.confirmed_lines_json);
  if(input.progress.stage!=='没做成')validateClonePrice(input.progress.lines,jobPrice(j));
  if(confirmed.length&&JSON.stringify(input.progress.lines)!==JSON.stringify(confirmed.map((l:Row,index:number)=>({index:index+1,sourceLine:l.sourceLine,original:l.original,text:l.text}))))throw new ApiError(409,'MAKE_LINES_CHANGED','仿写必须使用发起人确认的逐句台词');
  if(['出画面','合成','做好'].includes(input.progress.stage)&&input.progress.shots.some(s=>!s.kit.trim()||!s.prompt.trim()))throw new ApiError(400,'MAKE_PROMPT_REQUIRED','每镜请带 Kit 档位和完整提示词');
  const jobAssets=assets(j),keys=new Set(jobAssets.map(a=>a.object_key));
  for(const key of [input.progress.coverUrl,...input.progress.shots.flatMap(s=>[s.originalFrameUrl,s.frameUrl,s.previewUrl])])if(key&&!keys.has(key))throw new ApiError(400,'MAKE_PROGRESS_ASSET','进度只能引用本任务已上传的产物');
  const thumbs=input.progress.thumbnails;
  if(thumbs){const allowed=new Set(jobAssets.filter(a=>a.job_id===j.id&&a.kind==='stage-thumb').map(a=>a.object_key));for(const key of [thumbs.coverKey,...thumbs.original.map(s=>s.key),...thumbs.rendered.map(s=>s.key)])if(key&&!allowed.has(key))throw new ApiError(400,'MAKE_PROGRESS_ASSET','小图只能引用本任务已核验的阶段小图');
   const composing=input.progress.stage==='合成'||input.progress.stage==='没做成'&&JSON.parse(j.progress_json).stage==='合成';
   if([...thumbs.original,...thumbs.rendered].some(s=>s.index>input.progress.shotCount)||thumbs.rendered.length>(composing?input.progress.shotCount:input.progress.currentShot))throw new ApiError(400,'MAKE_PROGRESS_ASSET','小图和真实镜头数不一致');
  }
  const nextProgress=input.progress.stage==='没做成'?failedProgress(input.progress,JSON.parse(j.progress_json)):input.progress;
  db.prepare('UPDATE make_jobs SET progress_json=?,progress_version=?,lease_expires_at=?,updated_at=? WHERE id=?').run(JSON.stringify(nextProgress),input.sequence,now()+PRODUCER_LEASE,now(),j.id);
  return {ok:true,sequence:input.sequence,leaseExpiresAt:now()+PRODUCER_LEASE};
 });
 app.post('/api/producer/jobs/:id/wait-lines',{preHandler:worker},async req=>{
  const input=z.object({leaseToken:lease}).strict().parse(req.body),j=ownedLease(req,pathId(req),input.leaseToken),p=JSON.parse(j.progress_json);
  if(j.phase!=='plan'||!p.lines?.length||!assets(j).some(a=>a.kind==='checkpoint'))throw new ApiError(409,'MAKE_PLAN_INCOMPLETE','请先交台词和可恢复的工程文件');
  validateClonePrice(p.lines,jobPrice(j));
  // Confirmation was switched off while this task was writing lines: release it the way the switch released tasks already waiting.
  if(!producerConfig(db,j.demo).confirmLines){db.prepare("UPDATE make_jobs SET status='queued',phase='render',needs_confirmation=0,worker_id=NULL,lease_token=NULL,lease_expires_at=NULL,claim_request_id=NULL,updated_at=? WHERE id=?").run(now(),j.id);return {ok:true};}
  db.prepare("UPDATE make_jobs SET status='awaiting_confirmation',worker_id=NULL,lease_token=NULL,lease_expires_at=NULL,claim_request_id=NULL,progress_json=json_set(progress_json,'$.stage','等确认'),updated_at=? WHERE id=?").run(now(),j.id);return {ok:true};
 });
 app.post('/api/producer/jobs/:id/blocked',{preHandler:worker},async req=>{
  const input=z.object({leaseToken:lease,reason:z.string().trim().min(1).max(200)}).strict().parse(req.body),j=ownedLease(req,pathId(req),input.leaseToken);
  db.prepare("UPDATE make_jobs SET status='queued',blocked_reason=?,generation_recovery=MAX(generation_recovery,generation_risk),worker_id=NULL,lease_token=NULL,lease_expires_at=NULL,claim_request_id=NULL,updated_at=? WHERE id=?").run(input.reason,now(),j.id);return {ok:true};
 });
 app.post('/api/producer/jobs/:id/finish',{preHandler:worker},async req=>{
  const input=z.object({leaseToken:lease,videoKey:z.string().max(500),subtitlesKey:z.string().max(500),coverKey:z.string().max(500),estimatedPoints:z.number().nonnegative(),actualPoints:z.number().nonnegative().nullable(),elapsedMs:z.number().int().nonnegative(),subtitleBurned:z.literal(false),burnedKey:z.string().max(500).optional(),burnInfo:z.object({hiddenLines:z.array(z.union([z.string().max(2000),z.number().int().positive()])).max(300),needsReview:z.array(z.union([z.string().max(2000),z.number().int().positive()])).max(300),wordList:z.enum(['临时','新增','已有']),error:z.string().max(2000).optional()}).strict().optional(),fixedIntro:fixedIntroEvidence.optional(),quality:z.record(z.string(),z.unknown()),retries:z.record(z.string(),z.number().int().min(0).max(2))}).strict().parse(req.body);
  const j=get(pathId(req));
  if(j.status==='completed'&&(!permissionFlags.isolateDemo||j.demo===workerInfo(req).demo)&&j.worker_id===workerId(req)&&j.lease_token===input.leaseToken)return {ok:true};
  ownedLease(req,j.id,input.leaseToken);if(j.phase==='plan')throw new ApiError(409,'MAKE_CONFIRM_REQUIRED','台词还没确认');
  const a=assets(j);for(const [kind,key] of [['video',input.videoKey],['subtitles',input.subtitlesKey],['cover',input.coverKey]])if(!a.some(x=>x.kind===kind&&x.object_key===key))throw new ApiError(400,'MAKE_RESULT_ASSET','需要已上传的无字幕主片、逐字字幕和封面');
  if(input.burnedKey&&!a.some(x=>x.kind==='burned'&&x.object_key===input.burnedKey))throw new ApiError(400,'MAKE_RESULT_ASSET','需要已上传的烧好字幕版');
  const selected=a.filter(x=>[input.videoKey,input.subtitlesKey,input.burnedKey].includes(x.object_key));
  let verifiedDuration:number|undefined;
  let build:z.infer<typeof deliveryBuild>|undefined;
  if(input.quality.deliveryBuild!==undefined||selected.some(x=>x.relative_path.startsWith('delivery/'))){
   const parsed=deliveryBuild.safeParse(input.quality.deliveryBuild);
   if(!parsed.success)throw new ApiError(400,'MAKE_RESULT_ASSET','成片缺少本次构建的文件版本和片长');
   build=parsed.data;const hashes=build.hashes,revision=sha256([hashes.video,hashes.subtitles,hashes.burned,build.durationSeconds].join(':'));
   const matches=(key:string,hash:string,ext:string)=>selected.some(x=>x.object_key===key&&x.relative_path===deliveryPath(revision,hash,ext));
   if(!matches(input.videoKey,hashes.video,'mp4')||!matches(input.subtitlesKey,hashes.subtitles,'json')||
      (!!input.burnedKey!==!!hashes.burned)||input.burnedKey&&!matches(input.burnedKey,hashes.burned!,'mp4'))
    throw new ApiError(400,'MAKE_RESULT_ASSET','无字幕主片、逐字字幕和烧好字幕版要来自同一次构建');
   const video=selected.find(x=>x.object_key===input.videoKey)!;
   try{verifiedDuration=await producerVideoDuration(signCos(storage(),'GET',physicalKey(input.videoKey),now()).url,video.bytes);}
   catch{throw new ApiError(400,'MAKE_RESULT_ASSET','读不到这版无字幕主片的片长');}
   if(build.durationSeconds>verifiedDuration+0.002)throw new ApiError(400,'MAKE_RESULT_ASSET','交件片长与这版无字幕主片对不上');
  }
  const sub=await fetch(signCos(storage(),'GET',physicalKey(input.subtitlesKey),now()).url,{signal:AbortSignal.timeout(15000),redirect:'error'});if(!sub.ok)throw new ApiError(400,'MAKE_SUBTITLES_INVALID','字幕文件读不到');
  const bytes=Buffer.from(await sub.arrayBuffer());
  if(bytes.length>1024*1024)throw new ApiError(400,'MAKE_SUBTITLES_INVALID','字幕文件太大');
  if(build&&sha256(bytes)!==build.hashes.subtitles)throw new ApiError(400,'MAKE_RESULT_ASSET','逐字字幕和本次构建的版本对不上');
  let captions:z.infer<typeof wordSubtitles>;
  try{captions=wordSubtitles.parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')));}catch{throw new ApiError(400,'MAKE_SUBTITLES_INVALID','字幕需要台词及有序逐字时间');}
  if(build){
   const duration=Math.min(build.durationSeconds,verifiedDuration!);
   const outside=captions.lines.findIndex(line=>line.end>duration+0.000001);
   if(outside!==-1)throw new ApiError(400,'MAKE_SUBTITLES_INVALID','第 '+(outside+1)+' 行字幕超出成片时长');
  }
  validateClonePrice([captions],jobPrice(j));
  const expected=JSON.parse(j.confirmed_lines_json).length?JSON.parse(j.confirmed_lines_json):JSON.parse(j.progress_json).lines;
  // 11-10: the captions are aligned from the voice and punctuate it their own way (ded3b2ec: ，for 。); compare
  // the words, so a changed script is still refused but a different comma is not.
  const spoken=(text:string)=>text.replace(/[^\p{L}\p{N}]/gu,'');
  if(expected?.length&&spoken(captions.text)!==spoken(expected.map((l:Row)=>l.text).join('')))throw new ApiError(409,'MAKE_LINES_CHANGED','字幕全文与已确认台词不一致');
  // Recheck after network I/O: an expired lease cannot complete a task reclaimed by another worker.
  ownedLease(req,j.id,input.leaseToken);
  const {leaseToken:_,...result}=input;
  for(const name of ['videoKey','subtitlesKey','coverKey','burnedKey'] as const)if(result[name])result[name]=physicalKey(result[name]);
  db.prepare("UPDATE make_jobs SET status='completed',result_json=?,estimated_points=?,elapsed_ms=?,lease_expires_at=NULL,completed_at=?,updated_at=?,progress_json=json_set(progress_json,'$.stage','做好','$.coverUrl',?) WHERE id=?")
   .run(JSON.stringify(result),input.estimatedPoints,input.elapsedMs,now(),now(),result.coverKey,j.id);return {ok:true};
 });
 app.post('/api/producer/jobs/:id/fail',{preHandler:worker},async req=>{
  const input=z.object({leaseToken:lease,code:z.enum(['source_download','product_unclear','generation_failed','other']),estimatedPoints:z.number().nonnegative().nullable().default(null),elapsedMs:z.number().int().nonnegative().default(0)}).strict().parse(req.body),j=ownedLease(req,pathId(req),input.leaseToken);
  const previous=JSON.parse(j.progress_json),nextProgress=failedProgress({...previous,stage:'没做成'},previous);
  db.prepare("UPDATE make_jobs SET status='failed',failure_code=?,failure_reason=?,estimated_points=?,elapsed_ms=?,completed_at=?,updated_at=?,lease_expires_at=NULL,progress_json=? WHERE id=?")
   .run(input.code,producerFailures[input.code],input.estimatedPoints,input.elapsedMs,now(),now(),JSON.stringify(nextProgress),j.id);return {ok:true};
 });
 app.post('/api/admin/producer/workers',{preHandler:admin},async req=>{
  const input=z.object({name:z.string().trim().min(1).max(100)}).strict().parse(req.body),wid=randomUUID(),key=randomBytes(32).toString('base64url');
  db.transaction(()=>{
   db.prepare('INSERT INTO make_workers(id,name,key_hash,created_at,demo) VALUES(?,?,?,?,?)').run(wid,input.name,digest(config,key),now(),req.auth!.user.demo);
   audit(db,req.auth!.user,'make_worker_issue',wid,{name:input.name},now());
  })();return {id:wid,key};
 });
 app.delete('/api/admin/producer/workers/:id',{preHandler:admin},async req=>{const wid=pathId(req);const changed=db.prepare('UPDATE make_workers SET revoked_at=? WHERE id=?'+isolatedSql(' AND demo=?')).run(now(),wid,...isolatedParams(req.auth!.user.demo)).changes;if(permissionFlags.isolateDemo&&!changed)throw new ApiError(404,'MAKE_WORKER_MISSING','找不到这个出片员');sweepProducerLeases(db,now());audit(db,req.auth!.user,'make_worker_revoke',wid,{},now());return {ok:true};});
 app.get('/api/admin/producer/status',{preHandler:admin},async req=>{
  const {demo}=req.auth!.user;
  sweepProducerLeases(db,now());return {settings:producerConfig(db,demo),queue:db.prepare('SELECT status,count(*) count FROM make_jobs'+isolatedSql(' WHERE demo=?')+' GROUP BY status').all(...isolatedParams(demo)),
   workers:(db.prepare('SELECT id,name,created_at,revoked_at,heartbeat_at,version FROM make_workers'+isolatedSql(' WHERE demo=?')).all(...isolatedParams(demo)) as Row[]).map(w=>({...w,online:!w.revoked_at&&w.heartbeat_at!==null&&now()-w.heartbeat_at<=90_000,activeJobs:(db.prepare("SELECT count(*) n FROM make_jobs WHERE worker_id=?"+isolatedSql(' AND demo=?')+" AND status='running'").get(w.id,...isolatedParams(demo)) as Row).n})),needsAttention:producerNotices(db,now(),demo)};
 });
 app.get('/api/admin/producer/settings',{preHandler:admin},async req=>producerConfig(db,req.auth!.user.demo));
 app.put('/api/admin/producer/settings',{preHandler:admin},async req=>{const value=producerSettings.parse(req.body),{demo}=req.auth!.user;db.transaction(()=>{db.prepare("INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(producerSettingsKey(demo),JSON.stringify(value),now());
  if(!value.confirmLines){db.prepare("UPDATE make_jobs SET status='queued',phase='render',needs_confirmation=0,updated_at=? WHERE "+isolatedSql('demo=? AND ')+"status='awaiting_confirmation'").run(now(),...isolatedParams(demo));db.prepare("UPDATE make_jobs SET phase='full',needs_confirmation=0 WHERE "+isolatedSql('demo=? AND ')+"status='queued' AND phase='plan'").run(...isolatedParams(demo));}
  audit(db,req.auth!.user,'producer_settings',null,value,now());})();return value;});
 app.post('/api/admin/producer/jobs/:id/unblock',{preHandler:admin},async req=>{const j=get(pathId(req));if(permissionFlags.isolateDemo)readable(req.auth!.user,j);if(j.status!=='queued')throw new ApiError(409,'MAKE_STATE','任务不在队列里');db.prepare('UPDATE make_jobs SET blocked_reason=NULL WHERE id=?').run(j.id);return {ok:true};});
 app.get('/api/admin/producer/monthly',{preHandler:admin},async req=>{
  const q=z.object({month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).default(new Date(now()+8*3600000).toISOString().slice(0,7))}).strict().parse(req.query);
  const start=Date.parse(q.month+'-01T00:00:00+08:00'),date=new Date(start+8*3600000),end=Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1)-8*3600000;
  const rows=db.prepare('SELECT * FROM make_jobs WHERE '+isolatedSql('demo=? AND ')+'created_at>=? AND created_at<?').all(...isolatedParams(req.auth!.user.demo),start,end) as Row[];
  const sum=(field:string)=>{const map=new Map<string,Row>();for(const j of rows){const key=j[field],r=map.get(key)||{id:key,count:0,estimatedPoints:0,elapsedMs:0,reusedByOtherGroups:0};r.count++;r.estimatedPoints+=j.estimated_points||0;r.elapsedMs+=j.elapsed_ms;map.set(key,r);}
   for(const j of rows.filter(x=>x.reused_from_job_id)){const parent=get(j.reused_from_job_id);if((!permissionFlags.isolateDemo||parent.demo===j.demo)&&parent.group_id!==j.group_id){const key=parent[field],r=map.get(key)||{id:key,count:0,estimatedPoints:0,elapsedMs:0,reusedByOtherGroups:0};r.reusedByOtherGroups++;map.set(key,r);}}return [...map.values()].map(r=>({...r,name:(db.prepare(field==='user_id'?'SELECT name FROM users WHERE id=?':'SELECT name FROM groups WHERE id=?').get(r.id) as Row|undefined)?.name||r.id}));};
  return {month:q.month,byPerson:sum('user_id'),byGroup:sum('group_id')};
 });
}
