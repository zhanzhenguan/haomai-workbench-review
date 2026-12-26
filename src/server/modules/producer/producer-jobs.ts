import {permissionFlags,isolatedSql,isolatedParams} from '../../auth/permission-flags.js';
import {fixedIntroEvidence} from '../../../shared/intro.js';
import {categories} from '../benchmark/benchmark-domain.js';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import sharp from 'sharp';
import {ApiError,audit,digest,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {isAccountUser,resolveAccountId} from '../../auth/account-identity.js';
import {producerInput,producerProgress,producerSettings,wordSubtitles} from '../../../shared/editing/producer.js';
import {putVerified,stagingKey,uploadedBytes,freezeUpload} from '../media/verified-upload.js';
import {signCos,signVideoPlay} from '../video/video-preview-storage.js';
import {applyClonePrice,unpricedCloneQuoteWarning,validateCloneFacts,validateClonePrice,verifiedProductFacts} from '../clone/clone-facts.js';
import {readClonePriceReview,verifyClonePriceReview} from '../clone/clone-price-review.js';
import {producerCard} from '../../utils/producer-card.js';
import {producerVideoDuration} from '../../utils/producer-video-duration.js';
import {libraryProduct,libraryTalent,libraryOutfit,librarySnapshot,taskLibrary,approvedImages} from '../library/library-domain.js';
import {visibleHot} from '../hot/hot-ranking.js';
import {videoDataRewriteSource} from '../video/video-data.js';

type Row=Record<string,any>;
type Guard=(req:FastifyRequest)=>Promise<void>;
const jobPrice=(j:Row):number|null=>JSON.parse(j.input_json).librarySnapshot?.product?.price??null;
// This is server-owned history, not an extra field in the worker protocol.
const failedProgress=(next:Row,previous:Row)=>{
 const failedStage=previous.failedStage||(['拆原片','写台词','等确认','出画面','合成'].includes(previous.stage)?previous.stage:undefined);
 return {...next,shotCount:previous.shotCount??next.shotCount,currentShot:previous.currentShot??next.currentShot,...(failedStage?{failedStage}:{})};
};
export const PRODUCER_LEASE=30*60_000;
const GENERATION_RECOVERY='生成结果不明，请核对原节点后接续';
// The clone picker uses only library standard names; daily workspace/benchmark catalogs retain their legacy sources.
function cloneProductCatalog(db:LedgerDatabase,demo:number){
 return (db.prepare('SELECT name FROM library_products WHERE deleted_at IS NULL AND demo=? ORDER BY name').all(demo) as {name:string}[]).map(p=>p.name);
}
const sha256=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const contentHash=z.string().regex(/^[0-9a-f]{64}$/);
const deliveryBuild=z.object({hashes:z.object({video:contentHash,subtitles:contentHash,burned:contentHash.optional()}).strict(),
 durationSeconds:z.number().finite().positive()}).strict();
const deliveryPath=(build:string,hash:string,extension:string)=>'delivery/'+build+'/'+hash+'.'+extension;
const lineVersion=(lines:Row[])=>sha256(JSON.stringify(lines.map(l=>[l.index,l.sourceLine,l.original,l.text])));
const visibleRevision=({lease_expires_at:_,...job}:Row)=>job;
const id=z.string().uuid(),lease=z.string().min(40).max(100);
// Keep in sync with the scheduler's isProducerRelativePath: ASCII segments, no traversal or empty segments.
const relative=z.string().min(1).max(220).refine(p=>! /[^A-Za-z0-9_./-]/.test(p)&&!p.split('/').some(x=>x==='..'||x==='.'||!x));
export const STAGE_THUMBNAIL_LIMIT=30*1024;
const uploadInput=z.object({kind:z.enum(['source','product','step','checkpoint','video','subtitles','cover','comparison','burned','stage-thumb']),relativePath:relative,
 mime:z.enum(['video/mp4','image/jpeg','image/png','application/json','application/octet-stream','text/plain']),bytes:z.number().int().positive().max(1024*1024*1024)}).strict();
export const producerFailures={source_download:'原片下不下来，请换一条原片再试',product_unclear:'产品图不清楚，请换清晰的产品图',generation_failed:'生成一直失败，请稍后再做一次',other:'这条没做成，请联系管理员',no_response:'出片一直没回音'};
const producerSettingsKey=(demo:number)=>permissionFlags.isolateDemo&&demo?'producer-settings-demo':'producer-settings';
export function producerConfig(db:LedgerDatabase,demo=0){const row=db.prepare("SELECT value_json FROM settings WHERE key=?").get(producerSettingsKey(demo)) as Row|undefined;return producerSettings.parse(row?JSON.parse(row.value_json):{});}
export function sweepProducerLeases(db:LedgerDatabase,at:number){
 db.transaction(()=>{for(const j of db.prepare("SELECT j.* FROM make_jobs j LEFT JOIN make_workers w ON w.id=j.worker_id WHERE j.status='running' AND (j.lease_expires_at<=? OR w.revoked_at IS NOT NULL "+isolatedSql('OR w.demo<>j.demo ')+")").all(at) as Row[]){
  if(j.generation_risk){
   db.prepare("UPDATE make_jobs SET status='queued',generation_recovery=1,blocked_reason=?,worker_id=NULL,lease_token=NULL,lease_expires_at=NULL,claim_request_id=NULL,updated_at=? WHERE id=?").run(GENERATION_RECOVERY,at,j.id);
   continue;
  }
  const fail=j.reclaim_count>=2;
  db.prepare("UPDATE make_jobs SET status=?,reclaim_count=reclaim_count+1,worker_id=NULL,lease_token=NULL,lease_expires_at=NULL,claim_request_id=NULL,failure_code=?,failure_reason=?,completed_at=?,updated_at=? WHERE id=?")
   .run(fail?'failed':'queued',fail?'no_response':null,fail?producerFailures.no_response:null,fail?at:null,at,j.id);
 }})();
}
export function producerBlockedText(reason:string){
 if(reason===GENERATION_RECOVERY)return {title:'出片需要核对',sub:'请用原任务号查询原生成节点'};
 if(/交件|退回|验收|deliver|reject|contract|schema|subtitle|字幕|校验|validation/i.test(reason))return {title:'交件被服务器退回',sub:'请核对交件要求，修好后再接着做'};
 if(/产品|素材|product|asset|资料|image|图/i.test(reason))return {title:'缺产品资料',sub:'补齐产品资料后，再接着做'};
 return {title:'出片中途停了',sub:'请先看详情，处理后可以接着做或取消'};
}
export function producerNotices(db:LedgerDatabase,at:number,demo?:number){
 const offline=db.prepare('SELECT id,name,COALESCE(heartbeat_at,created_at) at FROM make_workers WHERE revoked_at IS NULL AND COALESCE(heartbeat_at,created_at)<? '+isolatedSql('AND (? IS NULL OR demo=?)')).all(at-PRODUCER_LEASE,...isolatedParams(demo??null,demo??null)) as Row[];
 const blocked=(db.prepare("SELECT id,talent,blocked_reason,updated_at,user_id,group_id,demo FROM make_jobs WHERE status='queued' AND blocked_reason IS NOT NULL AND blocked_reason<>'assets_pending'").all() as Row[]).filter(j=>!permissionFlags.isolateDemo||demo===undefined||j.demo===demo);
 return [...offline.map(w=>({key:'producer-offline:'+w.id,at:w.at,title:'出片员 '+w.name+' 超过 30 分钟没报到',sub:'请核对中枢调度是否在运行',jobId:undefined as string|undefined,details:undefined as string|undefined,targetId:undefined as string|undefined,groupId:undefined as string|undefined})),
  ...blocked.map(j=>({key:'producer-blocked:'+j.id,at:j.updated_at,...producerBlockedText(j.blocked_reason),jobId:j.id as string,details:j.blocked_reason as string,targetId:j.user_id as string,groupId:j.group_id as string}))];
}
export function registerProducerJobs(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,admin:Guard){
 const eligibleQueue="FROM make_jobs j JOIN users u ON u.id=j.user_id WHERE j.status='queued' AND j.assets_ready=1 AND j.blocked_reason IS NULL AND u.status='active' AND u.group_id=j.group_id "+isolatedSql("AND u.demo=j.demo");
 const get=(jobId:string)=>{const j=db.prepare('SELECT * FROM make_jobs WHERE id=?').get(jobId) as Row|undefined;if(!j)throw new ApiError(404,'MAKE_NOT_FOUND','找不到这条出片任务');return j;};
 const readable=(u:UserRow,j:Row)=>{if(u.demo!==j.demo)throw new ApiError(404,'MAKE_NOT_FOUND','找不到这条出片任务');};
 const writable=(u:UserRow,j:Row)=>{readable(u,j);if(!(u.id===j.user_id||u.role==='admin'||u.role==='leader'&&u.group_id===j.group_id))throw new ApiError(403,'MAKE_READ_ONLY',u.group_id===j.group_id?'同组同事的出片只能看，要改请找发起人或组长':'别组的出片只能看，拿来用会另开一条');};
 const storage=()=>{if(!config.videoStorage)throw new ApiError(503,'MAKE_STORAGE_DISABLED','出片存储还没开，请联系管理员');return config.videoStorage;};
 const storedKey=db.prepare('SELECT stored_key FROM make_uploads WHERE object_key=? AND uploaded_at IS NOT NULL');
 const physicalKey=(key:string)=>(storedKey.get(key) as {stored_key:string|null}|undefined)?.stored_key||key;
 const link=(key:string)=>signVideoPlay(storage(),physicalKey(key),now()); // 和看片一样：VIDEO_PLAY_VIA=cos 时给存储桶直链，否则 CDN
 const assets=(j:Row):Row[]=>{
  const own=db.prepare('SELECT * FROM make_uploads WHERE job_id=? AND uploaded_at IS NOT NULL').all(j.id) as Row[];
  const data=JSON.parse(j.input_json),parent=data.assetSourceJobId;
  const inherited=parent?db.prepare("SELECT * FROM make_uploads WHERE job_id=? AND uploaded_at IS NOT NULL AND kind IN ('source','product')").all(parent) as Row[]:[];
  const reference=data.referenceJobId?get(data.referenceJobId):undefined;
  if(reference){
   inherited.push(...assets(reference).filter(a=>a.kind==='source'));
   inherited.push(...(db.prepare("SELECT * FROM make_uploads WHERE job_id=? AND uploaded_at IS NOT NULL AND kind='checkpoint'").all(reference.id) as Row[]).map(a=>({...a,relative_path:'reference/'+a.relative_path})));
  }
  return [...inherited.filter((a,i,all)=>!own.some(b=>a.kind===b.kind&&a.relative_path===b.relative_path)&&all.findIndex(b=>a.object_key===b.object_key)===i),...own];
 };
 const progress=(j:Row)=>{
  const p=JSON.parse(j.progress_json);if(!p.stage)return p;
  const url=(v:string|null)=>v?link(v):null;
  return {...p,coverUrl:url(p.coverUrl),shots:p.shots.map((s:Row)=>({...s,originalFrameUrl:url(s.originalFrameUrl),frameUrl:url(s.frameUrl),previewUrl:url(s.previewUrl)}))};
 };
 const metadata=(j:Row)=>{
  let origin=j;for(let n=0;origin.source_type==='job'&&origin.source_id&&n<20;n++){origin=get(origin.source_id);}
  const b=origin.source_type==='benchmark'?db.prepare('SELECT title,cover_id,duration FROM benchmarks WHERE id=?').get(origin.source_id) as Row|undefined:undefined;
  const v=origin.source_type==='video'?db.prepare('SELECT product,copy,cover_path,(SELECT duration FROM account_stats WHERE video_id=videos.id ORDER BY captured_at DESC LIMIT 1) duration FROM videos WHERE id=?').get(origin.source_id) as Row|undefined:undefined;
  const account=j.account_id?db.prepare('SELECT name,user_id FROM accounts WHERE id=?').get(j.account_id) as Row|undefined:undefined;
  return {sourceTitle:b?.title||v?.copy?.split(/[。！？\n]/u)[0]||v?.product||'原片',sourceDuration:b?.duration||v?.duration||0,sourceCoverUrl:b?.cover_id?'/api/benchmark-covers/'+b.cover_id:v?.cover_path||'',accountName:account?.name||'',userName:(db.prepare('SELECT name FROM users WHERE id=?').get(j.user_id) as Row|undefined)?.name||'',originalSource:{type:origin.source_type,id:origin.source_id}};
 };
 const registration=(j:Row,u:UserRow)=>u.id===j.user_id?{registered:!!db.prepare('SELECT 1 FROM make_registrations WHERE job_id=?').get(j.id)}:{};
 const view=(j:Row,u:UserRow)=>{
  const productPrice=jobPrice(j),jobProgress=progress(j);
  const priceWarning=j.kind==='clone'&&productPrice===null&&(u.role==='admin'||u.role==='leader'&&u.group_id===j.group_id)
   ?unpricedCloneQuoteWarning(jobProgress.lines??[]):undefined;
  return {...metadata(j),id:j.id,userId:j.user_id,groupId:j.group_id,kind:j.kind,mode:j.mode,source:{type:j.source_type,id:j.source_id,groupId:j.source_group_id},
  parentJobId:j.parent_job_id,reusedFromJobId:j.reused_from_job_id,batchId:j.batch_id,variant:j.variant,count:j.count,product:j.product,accountId:j.account_id,talent:j.talent,
  productId:j.product_id,productPrice,talentId:j.talent_id,outfitId:j.outfit_id,sourceRange:j.source_range_json?JSON.parse(j.source_range_json):null,
  resolution:resolution(j),contentType:j.content_type,instruction:j.instruction,status:j.status,phase:j.phase,progress:jobProgress,progressVersion:j.progress_version,
  ...(priceWarning?{priceWarning}:{}),
  generationRecovery:!!j.generation_recovery,blockedReason:j.blocked_reason,assetsReady:!!j.assets_ready,failureCode:j.failure_code,failureReason:j.failure_reason,
  createdAt:j.created_at,updatedAt:j.updated_at,startedAt:j.started_at,completedAt:j.completed_at,confirmedAt:j.confirmed_at,
  confirmedLines:JSON.parse(j.confirmed_lines_json),scriptConfirmedBy:j.script_confirmed_by,scriptConfirmedAt:j.script_confirmed_at,
  ...(u.role==='admin'?{estimatedPoints:j.estimated_points,elapsedMs:j.elapsed_ms}:{}),
  delivery:j.status==='completed'?{...registration(j,u),subtitleBurned:!!JSON.parse(j.result_json||'{}').burnedKey,video:{subtitleBurned:false},subtitles:{format:'haomai.word-subtitles@1'},downloadPath:'/api/make/jobs/'+j.id+'/download'}:null};
 };
 // A handler that sent the 304 here must return reply: an async handler resolving with nothing lets Fastify send again
 // when the 304 has not finished going out (11-10 live: the leader's attention list answered 500).
 const etag=(req:FastifyRequest,reply:any,value:unknown)=>{
  reply.header('X-Haomai-Media-Expires-At',String(now()+3600000));
  const tag='"make-'+createHash('sha256').update(JSON.stringify([value,Math.floor(now()/3000000)])).digest('hex')+'"';
  reply.header('ETag',tag);if(String(req.headers['if-none-match']||'').split(',').map(x=>x.trim().replace(/^W\//,'')).some(x=>x===tag||x==='*')){reply.code(304).send();return true;}return false;
 };
 const summary=(j:Row,u:UserRow)=>{
  const p=JSON.parse(j.progress_json),r=JSON.parse(j.result_json||'{}');
  const card=producerCard(j.status,p,link,j.mode);
  return {...metadata(j),id:j.id,userId:j.user_id,groupId:j.group_id,kind:j.kind,mode:j.mode,source:{type:j.source_type,id:j.source_id,groupId:j.source_group_id},
   resolution:resolution(j),title:j.product||'流量视频',product:j.product,accountId:j.account_id,talent:j.talent,status:j.status,phase:j.phase,progressVersion:j.progress_version,
   progress:{stage:p.stage,...(p.failedStage?{failedStage:p.failedStage}:{}),shotCount:p.shotCount,currentShot:p.currentShot,coverUrl:p.coverUrl?link(p.coverUrl):null,...(card?{card}:{})},
   generationRecovery:!!j.generation_recovery,blockedReason:j.blocked_reason,assetsReady:!!j.assets_ready,failureReason:j.failure_reason,createdAt:j.created_at,startedAt:j.started_at,completedAt:j.completed_at,
   delivery:j.status==='completed'?{...registration(j,u),subtitleBurned:!!r.burnedKey}:null,
   queueAhead:j.status==='queued'?(db.prepare('SELECT count(*) n '+eligibleQueue+' AND (j.created_at<? OR (j.created_at=? AND j.id<?))').get(j.created_at,j.created_at,j.id) as Row).n:0,
   ...(u.role==='admin'?{estimatedPoints:j.estimated_points,elapsedMs:j.elapsed_ms}:{})};
 };
 const source=(input:z.infer<typeof producerInput>,u:UserRow)=>{
  const s=input.source;if(s.type==='none')return {sourceId:null,sourceGroup:null,sourceKey:null};
  let row:Row|undefined;
  if(s.type==='benchmark')row=db.prepare('SELECT *,first_group_id group_id FROM benchmarks WHERE id=? AND deleted_at IS NULL AND demo=?').get(s.id!,u.demo) as Row|undefined;
  if(s.type==='video'){
   row=db.prepare('SELECT v.*,u.group_id FROM videos v JOIN users u ON u.id=v.user_id WHERE v.id=? AND v.demo=?').get(s.id!,u.demo) as Row|undefined;
   if(row&&u.id!==row.user_id&&u.role!=='admin'&&!(u.role==='leader'&&u.group_id===row.group_id)&&
    !visibleHot(db,u,now(),row.id)&&!videoDataRewriteSource(db,u,now(),row.id))
     throw new ApiError(403,'MAKE_SOURCE_SCOPE','只能使用自己权限内或已共享的原片');
  }
  if(s.type==='job'){row=get(s.id!);readable(u,row);if(row.status!=='completed')throw new ApiError(409,'MAKE_SOURCE_NOT_DONE','这条出片还没做好');}
  if(!row)throw new ApiError(404,'MAKE_SOURCE_MISSING','找不到原片来源');
  return {sourceId:s.id!,sourceGroup:row.group_id,sourceKey:s.type==='job'?row.source_key||'job:'+row.id:s.type+':'+s.id};
 };
 const requestJobs=(u:UserRow,requestId:string)=>db.prepare('SELECT * FROM make_jobs WHERE user_id=? AND demo=? AND request_id=? ORDER BY variant').all(u.id,u.demo,requestId) as Row[];
 const replacement=(u:UserRow,requestId:string)=>(db.prepare('SELECT replacement_id FROM make_submission_replacements WHERE user_id=? AND request_id=?').get(u.id,requestId) as Row|undefined)?.replacement_id as string|undefined;
 const draftMessage='这条已经在另一台电脑改过稿了';
 const draftReplayMessage=draftMessage+'。如果是要另做一份，请刷新网页再交';
 const checkReplaced=(job:Row,u:UserRow)=>{
  if(job.status==='cancelled'&&replacement(u,job.request_id))throw new ApiError(409,'MAKE_SUBMISSION_REPLACED',draftMessage);
 };
 // Record the web submission before the bridge can queue an offline replay.
 // This is an intent receipt only: it never makes a job eligible for a worker.
 const draftAction='make_source_draft';
 const draftEventId=(u:UserRow,requestId:string)=>draftAction+':'+u.id+':'+requestId;
 const draftSource=(u:UserRow,requestId:string)=>{
  const event=draftEventId(u,requestId);
  return db.prepare('SELECT target_id FROM audit_logs WHERE id IN (?,?) ORDER BY id DESC LIMIT 1').pluck().get(event,event+':performer') as string|undefined;
 };
 const draftScope=(sourceKey:string,input:z.infer<typeof producerInput>)=>{
  const performer=input.talentId?'talent:'+input.talentId:input.accountId?'account:'+resolveAccountId(db,input.accountId):'name:'+input.talent.trim();
  return {sourceKey,performer,key:sourceKey+'|'+performer};
 };
 // Legacy account submissions can have a talentId filled in by create(). Only an
 // explicitly selected library talent is also frozen in the talent snapshot.
 const jobPerformer=`COALESCE('talent:'||json_extract(j.input_json,'$.librarySnapshot.talent.id'),
   'account:'||json_extract(j.input_json,'$.accountId'),'talent:'||json_extract(j.input_json,'$.talentId'),
   'name:'||trim(COALESCE(json_extract(j.input_json,'$.talent'),'')))`;
 type DraftScope=ReturnType<typeof draftScope>;
 const jobDraftKey=(job:Row)=>db.prepare(`SELECT j.source_key||'|'||${jobPerformer} FROM make_jobs j WHERE j.id=?`).pluck().get(job.id) as string|null;
 const draftReceipt=(u:UserRow,scope:DraftScope,requestId?:string)=>db.prepare(`SELECT json_extract(a.changes_json,'$.contentHash') contentHash FROM audit_logs a
   WHERE a.actor_id=? AND a.action=? AND (a.target_id=? OR (a.target_id=? AND EXISTS(
     SELECT 1 FROM make_jobs j WHERE j.user_id=a.actor_id AND j.request_id=json_extract(a.changes_json,'$.requestId') AND ${jobPerformer}=?)))
   AND (? IS NULL OR json_extract(a.changes_json,'$.requestId')=?)
   ORDER BY a.created_at DESC,a.rowid DESC LIMIT 1`).get(u.id,draftAction,scope.key,scope.sourceKey,scope.performer,requestId??null,requestId??null) as {contentHash:string|null}|undefined;
 type ActiveDraft={prior:string;submittedAt:number};
 const activeSourceDraft=(u:UserRow,scope:DraftScope)=>{
  const open=db.prepare(`SELECT json_extract(a.changes_json,'$.requestId') prior,a.created_at submittedAt FROM audit_logs a
    WHERE a.actor_id=? AND a.target_id=? AND a.action=?
    AND NOT EXISTS(SELECT 1 FROM make_submission_replacements r WHERE r.user_id=a.actor_id AND r.request_id=json_extract(a.changes_json,'$.requestId'))
    AND NOT EXISTS(SELECT 1 FROM make_jobs j WHERE j.user_id=a.actor_id AND j.request_id=json_extract(a.changes_json,'$.requestId')
      AND j.status IN ('cancelled','failed','completed')) ORDER BY a.rowid DESC LIMIT 1`).get(u.id,scope.key,draftAction) as ActiveDraft|undefined;
  if(open)return open;
  // Drafts that an older page submitted before source receipts existed.
  return db.prepare(`SELECT request_id prior,created_at submittedAt FROM make_jobs j WHERE user_id=? AND demo=? AND source_key=? AND kind='clone' AND ${jobPerformer}=?
    AND (parent_job_id IS NULL OR reused_from_job_id IS NOT NULL) AND status IN ('queued','running','awaiting_confirmation')
    ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(u.id,u.demo,scope.sourceKey,scope.performer) as ActiveDraft|undefined;
 };
 // A source-only receipt with no job has no stored performer. Bind it on its
 // original replay, after checking the saved content and any intervening draft.
 const bindLegacyDraft=(u:UserRow,scope:DraftScope,requestId:string,contentHash:string)=>{
  if(draftSource(u,requestId)!==scope.sourceKey)return;
  const old=db.prepare(`SELECT json_extract(changes_json,'$.contentHash') hash,created_at submittedAt FROM audit_logs
   WHERE actor_id=? AND target_id=? AND action=? AND json_extract(changes_json,'$.requestId')=? ORDER BY rowid DESC LIMIT 1`)
   .get(u.id,scope.sourceKey,draftAction,requestId) as {hash:string|null;submittedAt:number};
  if(old.hash&&old.hash!==contentHash||!draftReceipt(u,scope,requestId)&&
    (requestJobs(u,requestId).length||draftReceipt(u,scope)||activeSourceDraft(u,scope)))throw new ApiError(409,'MAKE_SOURCE_DRAFT',draftReplayMessage);
  audit(db,u,draftAction,scope.key,{requestId,contentHash},old.submittedAt,draftEventId(u,requestId)+':performer');
 };
 const create=(input:z.infer<typeof producerInput>,u:UserRow,parent?:Row,reuse=false,retryOperator?:UserRow)=>{
  if(!u.group_id)throw new ApiError(400,'MAKE_GROUP_REQUIRED','发起人需要有所属组');
  const accountId=input.accountId?resolveAccountId(db,input.accountId):null,account=accountId?db.prepare('SELECT * FROM accounts WHERE id=?').get(accountId) as Row|undefined:undefined;
  const managedRetry=!!retryOperator&&!!parent&&parent.user_id===u.id&&parent.group_id===u.group_id&&parent.account_id===accountId&&(retryOperator.role==='admin'||retryOperator.role==='leader'&&retryOperator.group_id===parent.group_id);
  if(retryOperator&&!managedRetry)throw new ApiError(403,'MAKE_READ_ONLY','不能重试这条出片');
  if(accountId&&(!account||account.retired_at!=null||account.group_id!==u.group_id||account.demo!==u.demo||!managedRetry&&!isAccountUser(db,accountId,u.id)))throw new ApiError(403,'MAKE_ACCOUNT_SCOPE','请使用自己或共同使用的视频号');
  const src=source(input,u),hash=createHash('sha256').update(JSON.stringify({input,parent:parent?.id,reuse,...(retryOperator?{retryOperatorId:retryOperator.id}:{})})).digest('hex');
  // Fence replaced requests and freeze the reviewed price in the same transaction as job creation.
  return db.transaction(()=>{
  if(replacement(u,input.requestId))throw new ApiError(409,'MAKE_SUBMISSION_REPLACED',draftReplayMessage);
  const old=requestJobs(u,input.requestId);
  if(old.length){if(old[0].payload_hash!==hash)throw new ApiError(409,'MAKE_REQUEST_CONFLICT','同一个交任务编号不能换内容');return old;}
  const parentInput=parent&&!reuse?JSON.parse(parent.input_json):undefined;
  const frozenProduct=parentInput?.librarySnapshot?.product;
  const p=input.traffic?undefined:frozenProduct??libraryProduct(db,input.productId||input.product,u.demo,!!input.productId);
  if(!input.traffic&&!p)throw new ApiError(400,'LIBRARY_PRODUCT_MISSING','产品库里没有这个产品，请组长先加');
  const talentId=input.talentId||account?.talent_id,t=talentId?libraryTalent(db,talentId,u.demo):undefined;
  const outfitId=input.outfitId||(t?.id===account?.talent_id?account?.outfit_id:null)||t?.default_outfit_id,o=outfitId&&t?libraryOutfit(db,outfitId,t.id):undefined;
  const taskPrice=parentInput?frozenProduct?.price??null:p?.price_cents==null?null:p.price_cents/100;
  if(!parentInput)verifyClonePriceReview(db,u.id,input.requestId,p?.id??null,p?.price_cents??null,now());
  const lines=applyClonePrice(input.lines,taskPrice);
  validateCloneFacts(lines,verifiedProductFacts(db,u.id,p?.name||input.product));
  if(input.kind==='clone'&&(!parent||reuse)&&src.sourceKey){
   const scope=draftScope(src.sourceKey,input),contentHash=sha256(JSON.stringify(input));
   bindLegacyDraft(u,scope,input.requestId,contentHash);
   const receipt=draftReceipt(u,scope,input.requestId);
   if(receipt?.contentHash&&receipt.contentHash!==contentHash||!receipt&&(draftReceipt(u,scope)||activeSourceDraft(u,scope)||draftSource(u,input.requestId)))
    throw new ApiError(409,'MAKE_SOURCE_DRAFT',draftReplayMessage);
  }
  if(!accountId&&!t)throw new ApiError(400,'MAKE_TALENT_REQUIRED','请从角色库选择出镜达人');
  const snapshotTalent=t&&(!accountId||input.talentId)?t:undefined;
  const snapshot=parentInput?parentInput.librarySnapshot:p||snapshotTalent?librarySnapshot(db,p,snapshotTalent,snapshotTalent?o:undefined,input.facts):undefined;
  const settings=producerConfig(db,u.demo),batch=randomUUID(),at=now(),rows:Row[]=[],needsConfirmation=settings.confirmLines&&input.mode!=='rewrite';
  for(let n=1;n<=input.count;n++){
   const jobId=randomUUID(),data={...input,lines,accountId,product:p?.name||'',productId:p?.id||null,talent:t?.name||input.talent,talentId:t?.id||null,outfitId:o?.id||null,
    librarySnapshot:snapshot,...(retryOperator?{retryOperatorId:retryOperator.id}:{}),assetSourceJobId:parent&&!reuse?(JSON.parse(parent.input_json).assetSourceJobId||parent.id):undefined,
    // Retry/revise of a reused task keeps its reference: the source video and project files live on the other group's task.
    referenceJobId:reuse?parent!.id:parent?JSON.parse(parent.input_json).referenceJobId:undefined};
   const cols={id:jobId,user_id:u.id,group_id:u.group_id,demo:u.demo,request_id:input.requestId,payload_hash:hash,batch_id:batch,variant:n,count:input.count,
    kind:input.kind,mode:input.kind==='clone'?input.mode||'remake':null,source_type:input.source.type,source_id:src.sourceId,source_group_id:src.sourceGroup,source_key:src.sourceKey,
    parent_job_id:parent?.id||null,reused_from_job_id:reuse?parent!.id:null,product:data.product,account_id:accountId,talent:data.talent,
    product_id:p?.id||null,talent_id:t?.id||null,outfit_id:o?.id||null,source_range_json:input.sourceRange?JSON.stringify(input.sourceRange):null,
    content_type:input.contentType,instruction:input.instruction,input_json:JSON.stringify(data),status:'queued',phase:needsConfirmation?'plan':'full',needs_confirmation:needsConfirmation?1:0,
    confirmed_lines_json:JSON.stringify(lines),script_confirmed_by:lines.length?u.id:null,script_confirmed_at:lines.length?at:null,
    progress_json:JSON.stringify({stage:'拆原片',shotCount:0,currentShot:0,shots:[],lines:lines.map((l,index)=>({index:index+1,...l})),coverUrl:null}),
    blocked_reason:parent&&!reuse?null:'assets_pending',assets_ready:parent&&!reuse?1:0,created_at:at,updated_at:at};
   const names=Object.keys(cols);db.prepare('INSERT INTO make_jobs('+names.join(',')+') VALUES ('+names.map(k=>'@'+k).join(',')+')').run(cols);rows.push(get(jobId));
  }
  audit(db,retryOperator||u,retryOperator?'make_retry':reuse?'make_reuse':'make_create',batch,{count:input.count,parentId:parent?.id||null,ownerId:u.id},at);
  return rows;
  }).immediate();
 };
 const worker:Guard=async req=>{
  const key=/^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(req.headers.authorization||'')?.[1];
  const w=key?db.prepare('SELECT * FROM make_workers WHERE key_hash=? AND revoked_at IS NULL').get(digest(config,key)) as Row|undefined:undefined;
  if(!w||permissionFlags.isolateDemo&&(w.demo===2||config.production&&w.demo!==0))throw new ApiError(401,'MAKE_WORKER_KEY','出片员钥匙失效，请联系管理员');
  (req as any).producer=w;sweepProducerLeases(db,now());
 };
 const workerInfo=(req:FastifyRequest)=>(req as FastifyRequest&{producer:{id:string;demo:number}}).producer;
 const workerId=(req:FastifyRequest)=>workerInfo(req).id;
 const ownedLease=(req:FastifyRequest,jobId:string,token:string)=>{
  const j=get(jobId);if(permissionFlags.isolateDemo&&j.demo!==workerInfo(req).demo||j.status!=='running'||j.worker_id!==workerId(req)||j.lease_token!==token||j.lease_expires_at<=now())throw new ApiError(409,'MAKE_LEASE_LOST','这条任务的租期已经失效，停止本次制作');return j;
 };
 const pathId=(req:FastifyRequest)=>id.parse((req.params as Row).id);
 const resolution=(j:Row)=>JSON.parse(j.input_json).resolution??'720P';
 const task=(j:Row)=>{
  const confirmedLines=JSON.parse(j.confirmed_lines_json),input=JSON.parse(j.input_json);
  const approved=j.phase==='render'&&confirmedLines.length>0;
  return {id:j.id,kind:j.kind,mode:j.mode,resolution:resolution(j),phase:j.phase,leaseToken:j.lease_token,leaseExpiresAt:j.lease_expires_at,variant:j.variant,count:j.count,
  sourceRange:j.source_range_json?JSON.parse(j.source_range_json):null,
  ...(JSON.parse(j.input_json).librarySnapshot?{library:taskLibrary(db,JSON.parse(j.input_json),link)}:{}),
  generationProtocol:j.generation_protocol,generationRecovery:!!j.generation_recovery,
  ...(j.generation_protocol===1?{generationReceipts:db.prepare('SELECT job_id jobId,segment,attempt,node_name nodeName,signature,reserved_points reservedPoints,node_key nodeKey FROM make_generation_receipts WHERE job_id=? ORDER BY segment,attempt').all(j.id)}:{}),
  deliveryProtocol:1,
  ...(approved?{confirmedLines,confirmedLinesVersion:lineVersion(confirmedLines)}:{}),
  input:{...input,...(approved?{lines:confirmedLines}:{}),resolution:resolution(j),accountId:j.account_id},progress:JSON.parse(j.progress_json),progressVersion:j.progress_version,
  assets:assets(j).map(a=>({id:a.id,kind:a.kind,relativePath:a.relative_path,objectKey:a.object_key,mime:a.mime,bytes:a.bytes,url:link(a.object_key)})),
  sourceJob:(reference=>reference?{id:reference,progress:progress(get(reference))}:null)(j.reused_from_job_id||input.referenceJobId)};
 };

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
 const prepareUpload=async(req:FastifyRequest,isWorker:boolean)=>{
  const raw=req.body as Row,input=uploadInput.parse(isWorker?((({leaseToken:_,...rest})=>rest)(raw)):raw),j=isWorker?ownedLease(req,pathId(req),lease.parse(raw.leaseToken)):get(pathId(req));
  if(!isWorker){
   writable(req.auth!.user,j);
   checkReplaced(j,req.auth!.user);
   if(!['source','product'].includes(input.kind)||j.status==='cancelled')throw new ApiError(403,'MAKE_UPLOAD_SCOPE','这里只能上传未开工的原片和产品图');
  }
  if(isWorker&&['source','product'].includes(input.kind))throw new ApiError(403,'MAKE_UPLOAD_SCOPE','出片员不能改原始素材');
  const expected={source:'video/mp4',product:input.mime==='image/png'?'image/png':'image/jpeg',video:'video/mp4',subtitles:'application/json',cover:'image/jpeg',comparison:'video/mp4',burned:'video/mp4','stage-thumb':'image/jpeg'};
  if(input.kind in expected&&input.mime!==expected[input.kind as keyof typeof expected])throw new ApiError(400,'MAKE_UPLOAD_TYPE','文件类型不对');
  const limit=input.kind==='stage-thumb'?STAGE_THUMBNAIL_LIMIT:['product','step','cover','subtitles','checkpoint'].includes(input.kind)?20*1024*1024:1024*1024*1024;
  if(input.bytes>limit)throw new ApiError(400,'MAKE_UPLOAD_SIZE','这个文件太大');
  if(input.kind==='stage-thumb'&&!/\.jpe?g$/.test(input.relativePath))throw new ApiError(400,'MAKE_UPLOAD_TYPE','阶段小图请用 JPG');
  if(input.kind==='subtitles'&&input.bytes>1024*1024)throw new ApiError(400,'MAKE_UPLOAD_SIZE','字幕文件最多 1MB');
  const existing=db.prepare('SELECT * FROM make_uploads WHERE job_id=? AND kind=? AND relative_path=?').get(j.id,input.kind,input.relativePath) as Row|undefined;
  if(!isWorker&&(j.assets_ready||j.status!=='queued'||j.started_at)&&!existing?.uploaded_at)
   throw new ApiError(403,'MAKE_UPLOAD_SCOPE','这里只能上传未开工的原片和产品图');
  const cacheControl=input.kind==='stage-thumb'?'private, max-age=3600, immutable':undefined;
  if(existing){if(existing.bytes!==input.bytes||existing.mime!==input.mime)throw new ApiError(409,'MAKE_UPLOAD_CONFLICT','同名产物内容变了，请换版本文件名');return {uploadId:existing.id,objectKey:existing.object_key,uploaded:!!existing.uploaded_at,...(!existing.uploaded_at?signCos(storage(),'PUT',permissionFlags.freezeUploads?stagingKey(existing.object_key):existing.object_key,now(),input.bytes,input.mime,cacheControl):{}),expiresAt:now()+600_000};}
  const uploadId=randomUUID(),folder=input.kind==='stage-thumb'?'thumbs/':['step','checkpoint'].includes(input.kind)?'steps/':'';
  // Only a short extension from the final segment may enter the opaque object key. The full restore path stays in DB.
  const extension=/\.([a-z0-9]{1,8})$/i.exec(input.relativePath.split('/').at(-1)!)?.[1]||'bin';
  const key='make/'+j.id+'/'+folder+uploadId+'.'+extension;
  const signed=signCos(storage(),'PUT',permissionFlags.freezeUploads?stagingKey(key):key,now(),input.bytes,input.mime,cacheControl);
  db.prepare('INSERT INTO make_uploads(id,job_id,kind,relative_path,object_key,mime,bytes,created_at) VALUES(?,?,?,?,?,?,?,?)').run(uploadId,j.id,input.kind,input.relativePath,key,input.mime,input.bytes,now());
  return {uploadId,objectKey:key,...signed,expiresAt:now()+600_000};
 };
 const finishUpload=async(req:FastifyRequest,isWorker:boolean)=>{
  const body=z.object({uploadId:id,leaseToken:lease.optional()}).strict().parse(req.body),j=isWorker?ownedLease(req,pathId(req),lease.parse(body.leaseToken)):get(pathId(req));
  if(!isWorker){writable(req.auth!.user,j);checkReplaced(j,req.auth!.user);if(j.status==='cancelled')throw new ApiError(409,'MAKE_STATE','任务已取消');}
  const a=db.prepare('SELECT * FROM make_uploads WHERE id=? AND job_id=?').get(body.uploadId,j.id) as Row|undefined;if(!a)throw new ApiError(404,'MAKE_UPLOAD_MISSING','找不到上传记录');
  if(isWorker&&['source','product'].includes(a.kind)||!isWorker&&!['source','product'].includes(a.kind))throw new ApiError(403,'MAKE_UPLOAD_SCOPE','不能确认这个文件');
  if(a.uploaded_at)return {objectKey:a.object_key};
  if(!isWorker&&(j.assets_ready||j.status!=='queued'||j.started_at))throw new ApiError(409,'MAKE_STATE','任务已开始');
  const uploadAlreadyFinished=()=>{
   if(isWorker){ownedLease(req,j.id,lease.parse(body.leaseToken));return false;}
   const current=get(j.id);
   checkReplaced(current,req.auth!.user);
   if(current.status==='cancelled')throw new ApiError(409,'MAKE_STATE','任务已取消');
   if((db.prepare('SELECT uploaded_at FROM make_uploads WHERE id=?').get(a.id) as Row)?.uploaded_at)return true;
   if(current.assets_ready||current.status!=='queued'||current.started_at)throw new ApiError(409,'MAKE_STATE','任务已开始');
   return false;
  };
  if(!permissionFlags.freezeUploads){
   const response=await fetch(signCos(storage(),'HEAD',a.object_key,now()).url,{method:'HEAD',signal:AbortSignal.timeout(15000),redirect:'error'});
   if(!response.ok||Number(response.headers.get('content-length'))!==a.bytes||response.headers.get('content-type')?.split(';')[0]!==a.mime)throw new ApiError(400,'MAKE_UPLOAD_INVALID','文件没传完整或类型不对');
   if(a.kind==='stage-thumb'){
    // Decode the bounded upload, rather than trusting a declared MIME or width.
    if(a.bytes>STAGE_THUMBNAIL_LIMIT)throw new ApiError(400,'MAKE_UPLOAD_SIZE','阶段小图最多 30KB');
    const image=await fetch(signCos(storage(),'GET',a.object_key,now()).url,{signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!image.ok||Number(image.headers.get('content-length'))!==a.bytes)throw new ApiError(400,'MAKE_UPLOAD_INVALID','阶段小图没传完整');
    const chunks:Uint8Array[]=[];let size=0;const reader=image.body!.getReader();
    try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>STAGE_THUMBNAIL_LIMIT){await reader.cancel();throw new ApiError(400,'MAKE_UPLOAD_SIZE','阶段小图最多 30KB');}chunks.push(value);}}finally{reader.releaseLock();}
    try{const bytes=Buffer.concat(chunks);if(size!==a.bytes)throw Error('size');const decoder=sharp(bytes,{limitInputPixels:240*960}),meta=await decoder.metadata();if(meta.format!=='jpeg'||meta.width!==240||!meta.height||meta.height>960)throw Error('dimensions');await decoder.raw().toBuffer();}
    catch{throw new ApiError(400,'MAKE_THUMBNAIL_INVALID','阶段小图须为宽 240px、高不超过 960px 的完整 JPG');}
   }
   if(uploadAlreadyFinished())return {objectKey:a.object_key};
   db.prepare('UPDATE make_uploads SET uploaded_at=? WHERE id=?').run(now(),a.id);return {objectKey:a.object_key};
  }
  const finalKey='make/'+j.id+'/verified/'+randomUUID()+'/'+a.object_key.slice(('make/'+j.id+'/').length);
  try{
   if(a.kind==='stage-thumb'){
    if(a.bytes>STAGE_THUMBNAIL_LIMIT)throw new ApiError(400,'MAKE_UPLOAD_SIZE','阶段小图最多 30KB');
    const data=await uploadedBytes(storage(),stagingKey(a.object_key),a.bytes,a.mime,now());
    try{
     const decoder=sharp(data,{limitInputPixels:240*960}),meta=await decoder.metadata();
     if(meta.format!=='jpeg'||meta.width!==240||!meta.height||meta.height>960)throw Error('dimensions');
     await decoder.raw().toBuffer();
    }catch{throw new ApiError(400,'MAKE_THUMBNAIL_INVALID','阶段小图须为宽 240px、高不超过 960px 的完整 JPG');}
    await putVerified(storage(),finalKey,data,data.length,a.mime,now(),'private, max-age=3600, immutable');
   }else if(a.mime==='image/jpeg'||a.mime==='image/png'){
    const data=await uploadedBytes(storage(),stagingKey(a.object_key),a.bytes,a.mime,now());
    try{
     const image=sharp(data,{limitInputPixels:40_000_000}),meta=await image.metadata();
     if(meta.format!==(a.mime==='image/png'?'png':'jpeg')||(meta.pages??1)>1)throw Error('image format');
     await image.resize({width:128,height:128,fit:'inside',withoutEnlargement:true}).toBuffer();
    }catch{throw new ApiError(400,'MAKE_UPLOAD_INVALID','图片损坏或类型不对');}
    await putVerified(storage(),finalKey,data,data.length,a.mime,now());
   }else await freezeUpload(storage(),stagingKey(a.object_key),finalKey,a.bytes,a.mime,now);
  }catch(error){
   if(error instanceof ApiError&&error.code==='PREVIEW_OBJECT')throw new ApiError(400,'MAKE_UPLOAD_INVALID','文件没传完整或类型不对');
   throw error;
  }
  if(uploadAlreadyFinished())return {objectKey:a.object_key};
  db.prepare('UPDATE make_uploads SET uploaded_at=?,stored_key=? WHERE id=? AND uploaded_at IS NULL').run(now(),finalKey,a.id);return {objectKey:a.object_key};
 };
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
