import {permissionFlags} from '../../auth/permission-flags.js';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';
import sharp from 'sharp';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {ApiError,digest} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {RELAY_BODY_LIMIT} from '../library/library-routes.js';
import {signCos,signStableImage,signVideoPlay} from '../video/video-preview-storage.js';
import {freezeUpload,stagingKey} from '../media/media-verified-upload.js';
import {mergeStyle,object,styleRows,type StyleCard} from '../../../shared/workspace/talent-style.js';
import {iso,parseCard,styleManager,styleGroup,styleTalent,styleLayer,layerCard,talentNames,ensureStyleNames,bumpStyleVersion,cancelStyleSamples,sweepStyleLeases,editStyle,changedRows,importMatches,splitStyleCard,readyStyleIntro,publishedTalentStyle,styleDraftId,styleGroups,talentStyleDraft,type Row} from './review-talent-style-domain.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
type Reader=(req:FastifyRequest)=>{id:string;demo:number;created_by:string};
const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/),lease=z.string().min(40).max(100),text=z.string().min(1).max(100);
const jsonCard=z.object({schema:z.literal(1)}).passthrough();
const isoTime=z.string().datetime({offset:true});
const fileInput=z.object({sha256:hash,bytes:z.number().int().positive().max(50*1024*1024)}).strict();
const uploadInvalid=()=>new ApiError(400,'STYLE_UPLOAD_INVALID','文件没传完整，或大小、类型不对');
const frameInvalid=()=>new ApiError(400,'STYLE_FRAME_INVALID','真帧小图须为 270×480 的完整 JPG，最多 30KB、12 张');
const LEASE=15*60_000;
const SAMPLE_WORKER_FRESH_MS=90_000;

function styleWithIntro(db:LedgerDatabase,config:Config,demo:number,card:StyleCard,at:number):StyleCard {
 const result=structuredClone(card),intro=result.intro;
 if(object(intro)&&intro.file){
  const asset=db.prepare("SELECT * FROM style_uploads WHERE demo=? AND kind='intro' AND file=? AND sha256=? AND completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT 1").get(demo,intro.file,intro.asset?.sha256??'') as Row|undefined;
  if(asset){
   if(!config.videoStorage)throw new ApiError(503,'STYLE_STORAGE_DISABLED','风格文件存储还没开');
   const expires=at+6*3600_000;
   intro.asset={...(intro.asset??{}),url:signCos(config.videoStorage,'GET',asset.object_key,at,undefined,undefined,undefined,expires).url,sha256:asset.sha256,bytes:asset.bytes,expiresAt:iso(expires)};
  }
 }
 return result;
}

export function editingStyles(db:LedgerDatabase,config:Config,demo:number,at:number,groupId?:string){
 const version=db.prepare('SELECT version,updated_at FROM style_versions WHERE demo=?').get(demo) as {version:number;updated_at:number}|undefined;
 const groups=db.prepare('SELECT id,name FROM groups WHERE demo=?'+(groupId===undefined?'':' AND id=?'))
  .all(demo,...(groupId===undefined?[]:[groupId])) as {id:string;name:string}[];
 if(groupId!==undefined&&!groups.length)throw new ApiError(404,'STYLE_GROUP_MISSING','找不到这个组');
 const withIntro=(card:StyleCard)=>styleWithIntro(db,config,demo,card,at);
 const talents: [string,StyleCard][]=[];
 for(const row of db.prepare(`SELECT s.*,t.name,t.id FROM style_layers s JOIN library_talents t ON t.id=s.layer_id AND t.demo=s.demo
  WHERE s.demo=? AND s.layer='talent' AND s.active_json IS NOT NULL AND t.deleted_at IS NULL
  ${groupId===undefined?'':'AND EXISTS(SELECT 1 FROM accounts a WHERE a.talent_id=t.id AND a.demo=t.demo AND a.group_id=? AND a.retired_at IS NULL)'}
  ORDER BY t.name,t.id`).all(demo,...(groupId===undefined?[]:[groupId])) as Row[]){
  const card=JSON.parse(row.active_json);
  if(!publishedTalentStyle(db,demo,row.id,card))continue;
  const outgoing=withIntro(card);delete outgoing.draft;
  talents.push([card.talent??row.name,{...outgoing,names:talentNames(row,card),enabled:true,since:iso(row.active_at)}]);
 }
 return {schema:1,version:version?.version??0,updatedAt:iso(version?.updated_at??0),
  global:withIntro(layerCard(db,demo,'global')),
  groups:Object.fromEntries(groups.map(group=>[group.name,withIntro(layerCard(db,demo,'group',group.id))])),
  talents:Object.fromEntries(talents)};
}

export function registerTalentStyles(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,guard:Guard,reader:Reader){
 // The editing protocol has a deliberately small error envelope, including validation errors.
 app.addHook('preSerialization',async(req,reply,payload)=>{
  if(!req.url.startsWith('/api/editing/styles')&&!req.url.startsWith('/api/editing/style-samples'))return payload;
  reply.header('cache-control','no-store');
  if(reply.statusCode>=400&&payload&&typeof payload==='object'&&'code' in payload){const p=payload as Row;return {code:p.code,message:p.code==='VALIDATION'?'请求字段不对，请核对接口格式':p.message};}return payload;
 });
 const user=(req:FastifyRequest)=>req.auth!.user;
 const pathId=(req:FastifyRequest)=>uuid.parse((req.params as Row).id);
 const storage=()=>{if(!config.videoStorage)throw new ApiError(503,'STYLE_STORAGE_DISABLED','风格文件存储还没开');return config.videoStorage;};
 const link=(key:string|null)=>key?signVideoPlay(storage(),key,now()):null;
 const withIntro=(demo:number,card:StyleCard)=>styleWithIntro(db,config,demo,card,now());
 const lastSampleWorkerSeen=new Map<number,number>();
 const sampleWorkerAvailable=(demo:number,job?:Row)=>{
  const lastSeen=lastSampleWorkerSeen.get(demo)??-Infinity;
  const runningAt=job?.status==='running'?job.updated_at:-Infinity;
  return now()-Math.max(lastSeen,runningAt)<SAMPLE_WORKER_FRESH_MS;
 };
 const record=(demo:number,layer:string,id:string,card:StyleCard,at:number,by:string,sample:string|null=null)=>{
  db.prepare('INSERT INTO style_activations VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),demo,layer,id,JSON.stringify(card),at,by,sample);
 };
 const getJob=(demo:number,id:string)=>{const j=db.prepare('SELECT * FROM style_samples WHERE id=? AND demo=?').get(id,demo) as Row|undefined;if(!j)throw new ApiError(404,'STYLE_SAMPLE_MISSING','找不到这张样片单');return j;};
 const owned=(req:FastifyRequest,id:string,token:string)=>{
  const r=reader(req);sweepStyleLeases(db,r.demo,now());const j=getJob(r.demo,id);
  if(j.status==='cancelled')throw new ApiError(409,'STYLE_SAMPLE_CANCELLED','这张样片单已作废，请停下');
  if(j.status!=='running'||j.reader_id!==r.id||j.lease_hash!==digest(config,token)||j.lease_expires_at<=now())throw new ApiError(409,'STYLE_SAMPLE_LEASE_LOST','样片单租约已失效，请停下');return j;
 };
 // Overview and mutation responses contain a count only. The progress endpoint returns just the requested tail.
 const jobDto=(j:Row,framesFrom?:number)=>{const frames=JSON.parse(j.frames_json) as string[];return {id:j.id,talentId:j.talent_id,groupId:j.group_id,status:j.status,draftVersion:j.draft_version,step:j.step,percent:j.percent,elapsedSec:j.elapsed_sec,etaSec:j.eta_sec,
  source:parseCard(j.source_json),frameCount:frames.length,...(framesFrom===undefined?{}:{framesFrom,frames:frames.slice(framesFrom)}),beforeUrl:link(j.before_key),afterUrl:link(j.after_key),diffs:JSON.parse(j.diffs_json),checks:parseCard(j.checks_json),reason:j.failure_reason,createdAt:iso(j.created_at),updatedAt:iso(j.updated_at),workerAvailable:sampleWorkerAvailable(j.demo,j)};};
 const latestJob=(demo:number,id:string,groupId:string)=>db.prepare("SELECT * FROM style_samples WHERE demo=? AND talent_id=? AND group_id=? AND status<>'cancelled' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(demo,id,groupId) as Row|undefined;
 const canActivate=(u:ReturnType<typeof user>,t:Row)=>u.role==='admin'||styleGroups(db,u.demo,t.id).length<=1;
 // Old imports also wrote a history row for cards that were only drafts.
 const activationHistory=`a.demo=? AND a.layer='talent' AND a.layer_id=?
  AND NOT (a.activated_by='导入' AND json_type(a.content_json,'$.enabled') IS NOT 'true')`;
 const recent=(demo:number,id:string,groupId:string,since:number|null)=>db.prepare(`SELECT v.id,v.cover_path,v.ready_at FROM videos v JOIN accounts a ON a.id=v.account_id
  WHERE a.talent_id=? AND a.demo=? AND a.group_id=? AND a.retired_at IS NULL AND v.demo=? AND v.status IN ('ready','published') AND v.ready_at>=? AND v.merged_into_video_id IS NULL
  ORDER BY v.ready_at DESC,v.id DESC LIMIT 3`).all(id,demo,groupId,demo,since??0) as Row[];
 const dto=(u:ReturnType<typeof user>,t:Row,groupId:string)=>{
  const row=styleLayer(db,u.demo,'talent',t.id),active=parseCard(row?.active_json??null),draftRow=talentStyleDraft(db,u.demo,t.id,groupId),draft=parseCard(draftRow?.draft_json??null),names=talentNames(t,draft??active??{});
  const card=draft??active??{};
  const lower=mergeStyle(layerCard(db,u.demo,'global'),layerCard(db,u.demo,'group',groupId)),shown=mergeStyle(lower,card);
  const outfit=db.prepare('SELECT avatar_key,thumb_key FROM library_outfits WHERE talent_id=? AND deleted_at IS NULL ORDER BY (id=?) DESC,sort,created_at LIMIT 1').get(t.id,t.default_outfit_id) as Row|undefined;
  const avatar=outfit?.avatar_key??outfit?.thumb_key;
  const intro=shown.intro,hasIntro=object(intro)&&!!intro.file;
  const introUpload=db.prepare(`SELECT * FROM style_uploads WHERE demo=? AND talent_id=? AND kind='intro' AND completed_at IS NOT NULL
   ${hasIntro?'AND file=? AND sha256=?':''} ORDER BY completed_at DESC,rowid DESC LIMIT 1`)
   .get(u.demo,t.id,...(hasIntro?[intro.file,intro.asset?.sha256??'']:[])) as Row|undefined;
  const history=db.prepare(`SELECT a.id,a.activated_at,a.activated_by,CASE WHEN s.group_id=? THEN a.sample_id END sample_id
   FROM style_activations a LEFT JOIN style_samples s ON s.id=a.sample_id AND s.demo=a.demo
   WHERE ${activationHistory} ORDER BY a.activated_at DESC,a.rowid DESC LIMIT 3`).all(groupId,u.demo,t.id) as Row[];
  const job=latestJob(u.demo,t.id,groupId);
  return {id:t.id,name:t.name,names,avatarUrl:avatar?signStableImage(storage(),avatar,now()):null,active:active?withIntro(u.demo,active):null,draft:draft?withIntro(u.demo,draft):null,
   lower:withIntro(u.demo,lower),shown:withIntro(u.demo,shown),draftVersion:draftRow?.draft_version??0,changed:draft?changedRows(active,draft,lower,names,shown):[],
   overrides:changedRows(null,card,lower,names,shown),since:row?.active_at?iso(row.active_at):null,
   history:active?history.map(r=>({id:r.id,at:iso(r.activated_at),by:r.activated_by,sampleId:r.sample_id})):[],recent:recent(u.demo,t.id,groupId,row?.active_at).map(v=>({id:v.id,url:v.cover_path||null,readyAt:iso(v.ready_at)})),
   intro:introUpload?{file:introUpload.file,transition:'推近',asset:{sha256:introUpload.sha256,bytes:introUpload.bytes},seconds:introUpload.seconds,url:link(introUpload.object_key)}:null,
   sample:job?jobDto(job):null,canActivate:canActivate(u,t),sampleWorkerAvailable:sampleWorkerAvailable(u.demo,job)};
 };
 const prepare=(demo:number,kind:string,talentId:string|null,by:string,input:{bytes:number;sha256:string},extra:{jobId?:string;leaseHash?:string;folder?:string;file?:string;imported?:boolean;seconds?:number}={})=>{
  const id=randomUUID(),uploadKey='styles/'+demo+'/uploads/'+id+'.mp4';
  const key=permissionFlags.freezeUploads?stagingKey(uploadKey):uploadKey,file=kind==='intro'?'开头_'+input.sha256.slice(0,8)+'.mp4':null;
  const signed=signCos(storage(),'PUT',key,now(),input.bytes,'video/mp4');
  db.prepare(`INSERT INTO style_uploads(id,demo,kind,talent_id,job_id,folder,file,object_key,bytes,mime,sha256,uploaded_by,lease_hash,imported,seconds,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,'video/mp4',?,?,?,?,?,?,?)`)
   .run(id,demo,kind,talentId,extra.jobId??null,extra.folder??null,file,key,input.bytes,input.sha256,by,extra.leaseHash??null,extra.imported?1:0,extra.seconds??null,now(),now()+600_000);
  return {uploadId:id,url:signed.url,method:'PUT' as const,headers:signed.headers};
 };
 const verifyHead=async(a:Row)=>{
  const response=await fetch(signCos(storage(),'HEAD',a.object_key,now()).url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(20000)}).catch(()=>null);
  if(!response?.ok||Number(response.headers.get('content-length'))!==a.bytes||response.headers.get('content-type')?.split(';')[0].trim()!==a.mime)throw uploadInvalid();
 };
 const uploadRow=(demo:number,id:string)=>{const a=db.prepare('SELECT * FROM style_uploads WHERE id=? AND demo=?').get(id,demo) as Row|undefined;if(!a)throw uploadInvalid();return a;};
 const put=async(key:string,data:Buffer,mime:string,timeoutMs=55000)=>{
  const signed=signCos(storage(),'PUT',key,now(),data.length,mime);
  const response=await fetch(signed.url,{method:'PUT',headers:signed.headers,body:new Uint8Array(data),redirect:'error',signal:AbortSignal.timeout(timeoutMs)}).catch(()=>null);
  if(!response?.ok)throw new ApiError(503,'STYLE_STORE_FAILED','开头片暂时存不上，请重试');
 };
 const finishIntro=async(a:Row)=>{
  if(a.completed_at)return;
  // 一次性导入的开头片：PUT 链接 10 分钟过期，但片子已经在存储桶里、下面还会核对大小和 sha256，24 小时内都允许 finish（11-18 山野日记卡在存不上，修好后要原 uploadId 再 finish）。
  if((a.imported?a.created_at+86_400_000:a.expires_at)<=now())throw uploadInvalid();await verifyHead(a);
  const response=await fetch(signCos(storage(),'GET',a.object_key,now()).url,{redirect:'error',signal:AbortSignal.timeout(30000)}).catch(()=>null);
  if(!response?.ok||!response.body)throw uploadInvalid();
  const chunks:Buffer[]=[];let size=0;const body=response.body.getReader();
  try{for(;;){const part=await body.read();if(part.done)break;size+=part.value.length;if(size>a.bytes||size>50*1024*1024)throw uploadInvalid();chunks.push(Buffer.from(part.value));}}finally{await body.cancel().catch(()=>{});}
  const data=Buffer.concat(chunks);if(size!==a.bytes||createHash('sha256').update(data).digest('hex')!==a.sha256||data.toString('ascii',4,8)!=='ftyp')throw uploadInvalid();
  // 存储桶对象名只用英文：带中文（开头_xxx.mp4）时 COS 签名对不上、回 403 SignatureDoesNotMatch。片名照旧存在 file 里。
  const key='styles/'+a.demo+'/intros/'+a.id+'/intro_'+a.sha256.slice(0,8)+'.mp4';await put(key,data,'video/mp4',30000);
  db.transaction(()=>{const latest=uploadRow(a.demo,a.id);if(latest.completed_at)return;db.prepare('UPDATE style_uploads SET object_key=?,completed_at=? WHERE id=?').run(key,now(),a.id);if(a.imported)bumpStyleVersion(db,a.demo,now());})();
 };

 app.get('/api/editing/styles',{preHandler:guard},async(req,reply)=>{
  const demo=reader(req).demo,v=db.prepare('SELECT * FROM style_versions WHERE demo=?').get(demo) as Row|undefined,version=v?.version??0;
  const {groupId,at}=z.object({groupId:text.optional(),at:z.coerce.number().int().nonnegative().optional()}).parse(req.query);
  const clock=now();
  if(groupId!==undefined&&at!==undefined&&(at>clock||at+6*3600_000<=clock))
   throw new ApiError(400,'STYLE_SIGN_TIME','风格文件时间已过期，请重新读取');
  const scoped=groupId===undefined?undefined:editingStyles(db,config,demo,at??clock,groupId);
  const tag='"'+(scoped?createHash('sha256').update(JSON.stringify(scoped)).digest('hex'):version)+'"';
  reply.header('cache-control','no-store').header('etag',tag);
  if(req.headers['if-none-match']?.split(',').map(t=>t.trim().replace(/^W\//,'')).some(t=>t===tag||t==='*'))return reply.code(304).send();
  return scoped??editingStyles(db,config,demo,clock);
 });
 app.post('/api/editing/style-samples/claim',{preHandler:guard},async req=>{
  const input=z.object({worker:text}).strict().parse(req.body),r=reader(req);
  const result=db.transaction(()=>{
   sweepStyleLeases(db,r.demo,now());const j=db.prepare("SELECT * FROM style_samples WHERE demo=? AND status='queued' ORDER BY created_at,id LIMIT 1").get(r.demo) as Row|undefined;
   if(!j)return {job:null,retryAfterSec:30};const token=randomBytes(32).toString('base64url'),expires=now()+LEASE;
   db.prepare("UPDATE style_samples SET status='running',worker=?,reader_id=?,lease_hash=?,lease_expires_at=?,updated_at=? WHERE id=? AND status='queued'").run(input.worker,r.id,digest(config,token),expires,now(),j.id);
   const talent=db.prepare('SELECT id,name FROM library_talents WHERE id=?').get(j.talent_id) as Row,group=db.prepare('SELECT id,name FROM groups WHERE id=?').get(j.group_id) as Row,layers=JSON.parse(j.layers_json);
   for(const k of ['global','group','talent'])layers[k]=withIntro(r.demo,layers[k]);
   return {job:{id:j.id,leaseToken:token,leaseExpiresAt:iso(expires),talent:{...talent,names:talentNames(talent,layers.talent)},group,layers,createdAt:iso(j.created_at),createdBy:j.created_by}};
  }).immediate();
  lastSampleWorkerSeen.set(r.demo,now());return result;
 });
 app.post('/api/editing/style-samples/:id/progress',{preHandler:guard},async req=>{
  const b=z.object({leaseToken:lease,step:z.number().int().min(1).max(5),percent:z.number().int().min(0).max(100).optional(),elapsedSec:z.number().int().nonnegative(),etaSec:z.number().int().nonnegative().optional(),source:z.object({title:z.string().min(1).max(300),deliveredAt:isoTime}).strict().optional(),frame:z.object({jpegBase64:z.string().max(42_000)}).strict().optional()}).strict().parse(req.body);
  const id=pathId(req);owned(req,id,b.leaseToken);let frame:string|undefined;
  if(b.frame){const raw=b.frame.jpegBase64;if(!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)||raw.length%4!==0)throw frameInvalid();const bytes=Buffer.from(raw,'base64');if(bytes.length>30*1024)throw frameInvalid();
   try{const decoder=sharp(bytes,{limitInputPixels:270*480,failOn:'warning'}),meta=await decoder.metadata();if(meta.format!=='jpeg'||meta.width!==270||meta.height!==480||(meta.pages??1)>1)throw frameInvalid();await decoder.raw().toBuffer();}catch{throw frameInvalid();}frame='data:image/jpeg;base64,'+raw;
  }
  const result=db.transaction(()=>{const j=owned(req,id,b.leaseToken),frames=JSON.parse(j.frames_json);if(frame){if(frames.length>=12)throw frameInvalid();frames.push(frame);}const expires=now()+LEASE;
   db.prepare('UPDATE style_samples SET step=?,percent=?,elapsed_sec=?,eta_sec=?,source_json=?,frames_json=?,lease_expires_at=?,updated_at=? WHERE id=?').run(b.step,b.percent??0,b.elapsedSec,b.etaSec??null,b.source?JSON.stringify(b.source):j.source_json,JSON.stringify(frames),expires,now(),id);
   return {ok:true,leaseExpiresAt:iso(expires)};
  })();
  lastSampleWorkerSeen.set(reader(req).demo,now());return result;
 });
 app.post('/api/editing/style-samples/:id/uploads/prepare',{preHandler:guard},async req=>{
  const b=z.object({leaseToken:lease,kind:z.enum(['before','after']),bytes:z.number().int().positive().max(200*1024*1024),sha256:hash,mime:z.literal('video/mp4')}).strict().parse(req.body),j=owned(req,pathId(req),b.leaseToken);
  return prepare(j.demo,b.kind,j.talent_id,reader(req).id,b,{jobId:j.id,leaseHash:j.lease_hash});
 });
 app.post('/api/editing/style-samples/:id/uploads/finish',{preHandler:guard},async req=>{
  const b=z.object({leaseToken:lease,uploadId:uuid}).strict().parse(req.body),j=owned(req,pathId(req),b.leaseToken),a=uploadRow(j.demo,b.uploadId);
  if(a.job_id!==j.id||a.lease_hash!==j.lease_hash||!['before','after'].includes(a.kind))throw uploadInvalid();
  if(!permissionFlags.freezeUploads&&!a.object_key.startsWith(stagingKey(''))){
   if(!a.completed_at){if(a.expires_at<=now())throw uploadInvalid();await verifyHead(a);}
   db.transaction(()=>{owned(req,j.id,b.leaseToken);db.prepare('UPDATE style_uploads SET completed_at=COALESCE(completed_at,?) WHERE id=?').run(now(),a.id);db.prepare('UPDATE style_samples SET '+(a.kind==='before'?'before_key':'after_key')+'=?,updated_at=? WHERE id=?').run(a.object_key,now(),j.id);})();return {ok:true};
  }
  if(a.completed_at)return {ok:true};
  if(a.expires_at<=now())throw uploadInvalid();
  const key='styles/'+j.demo+'/samples/'+j.id+'/'+randomUUID()+'.mp4';
  try{await freezeUpload(storage(),a.object_key,key,a.bytes,a.mime,now,a.sha256);}
  catch(error){if(error instanceof ApiError&&error.code==='PREVIEW_OBJECT')throw uploadInvalid();throw error;}
  db.transaction(()=>{
   owned(req,j.id,b.leaseToken);
   if(db.prepare('UPDATE style_uploads SET object_key=?,completed_at=? WHERE id=? AND completed_at IS NULL').run(key,now(),a.id).changes)
    db.prepare('UPDATE style_samples SET '+(a.kind==='before'?'before_key':'after_key')+'=?,updated_at=? WHERE id=?').run(key,now(),j.id);
  }).immediate();return {ok:true};
 });
 app.post('/api/editing/style-samples/:id/finish',{preHandler:guard},async req=>{
  const b=z.object({leaseToken:lease,diffs:z.array(z.string().max(20)).max(8),checks:z.object({passed:z.boolean(),notes:z.array(z.string().max(30)).max(20)}).strict()}).strict().parse(req.body);
  return db.transaction(()=>{const j=owned(req,pathId(req),b.leaseToken);if(!j.before_key||!j.after_key)throw new ApiError(409,'STYLE_SAMPLE_UPLOADS_MISSING','原来和新样子两条片子都传完才能交单');
   db.prepare("UPDATE style_samples SET status='ready',step=5,percent=100,diffs_json=?,checks_json=?,updated_at=?,completed_at=? WHERE id=?").run(JSON.stringify(b.diffs),JSON.stringify(b.checks),now(),now(),j.id);return {ok:true};})();
 });
 app.post('/api/editing/style-samples/:id/fail',{preHandler:guard},async req=>{
  const b=z.object({leaseToken:lease,reason:z.string().min(1).max(40)}).strict().parse(req.body);
  return db.transaction(()=>{const j=owned(req,pathId(req),b.leaseToken);db.prepare("UPDATE style_samples SET status='failed',failure_reason=?,updated_at=?,completed_at=? WHERE id=?").run(b.reason,now(),now(),j.id);return {ok:true};})();
 });

 app.post('/api/editing/styles/import',{preHandler:guard},async req=>{
  const b=z.object({dryRun:z.boolean(),global:jsonCard,groups:z.record(z.string(),jsonCard),talents:z.array(z.object({folder:text,card:jsonCard,since:isoTime.optional(),files:z.record(z.string(),fileInput)}).strict()).max(1000)}).strict().parse(req.body),r=reader(req);
  const match=importMatches(db,r.demo,b.talents),exists=!!db.prepare('SELECT 1 FROM style_layers WHERE demo=? LIMIT 1').get(r.demo);
  if(b.dryRun)return {...match,exists};if(exists)throw new ApiError(409,'STYLE_IMPORT_EXISTS','服务器已经有风格数据，不能再次导入');
  if(match.unmatched.length)throw new ApiError(400,'STYLE_IMPORT_UNMATCHED','有达人对不上，请先核对名字');
  return db.transaction(()=>{
   if(db.prepare('SELECT 1 FROM style_layers WHERE demo=? LIMIT 1').get(r.demo))throw new ApiError(409,'STYLE_IMPORT_EXISTS','服务器已经有风格数据，不能再次导入');
   const putLayer=(layer:string,id:string,active:StyleCard|null,draft:StyleCard|null,at:number)=>{
    db.prepare('INSERT INTO style_layers(demo,layer,layer_id,active_json,draft_json,active_at,active_by,draft_at,draft_by,draft_version) VALUES(?,?,?,?,?,?,?,?,?,?)').run(r.demo,layer,id,active?JSON.stringify(active):null,draft?JSON.stringify(draft):null,active?at:null,active?'导入':null,draft?now():null,draft?'导入':null,draft?1:0);
    if(active){record(r.demo,layer,id,active,at,'导入');bumpStyleVersion(db,r.demo,now());}
   };
   putLayer('global','',b.global,null,now());for(const [name,card] of Object.entries(b.groups)){
    const group=db.prepare('SELECT id FROM groups WHERE name=? AND demo=?').get(name,r.demo) as Row|undefined;if(!group)throw new ApiError(400,'STYLE_GROUP_MISSING','找不到组：'+name);putLayer('group',group.id,card,null,now());
   }
   const uploads:Row[]=[];
   for(const item of b.talents){const found=match.talents.find(t=>t.folder===item.folder)!,t=db.prepare('SELECT * FROM library_talents WHERE id=?').get(found.talentId) as Row;
    const parts=splitStyleCard(item.card),assets=new Map<string,StyleCard>();
    for(const [file,input] of Object.entries(item.files)){if(!/^[^\\/]+\.mp4$/i.test(file))throw uploadInvalid();const {method,...ticket}=prepare(r.demo,'intro',t.id,r.id,input,{folder:item.folder,file,imported:true});uploads.push({folder:item.folder,file,...ticket});assets.set(file,{file:'开头_'+input.sha256.slice(0,8)+'.mp4',asset:{sha256:input.sha256,bytes:input.bytes}});}
    for(const card of [parts.active,parts.draft])if(card&&object(card.intro)&&card.intro.file){const asset=assets.get(card.intro.file);if(!asset)throw new ApiError(400,'STYLE_UPLOAD_INVALID','开头片缺少上传文件');card.intro={...card.intro,...asset};}
    if(parts.active)ensureStyleNames(db,r.demo,t,parts.active);putLayer('talent',t.id,parts.active,parts.draft,item.since?Date.parse(item.since):now());
    const groups=styleGroups(db,r.demo,t.id);
    if(parts.draft&&groups.length===1)db.prepare(`INSERT INTO style_layers(demo,layer,layer_id,draft_json,draft_at,draft_by,draft_version)
     VALUES(?,'talent',?,?,?,'导入',1)`).run(r.demo,styleDraftId(t.id,groups[0].group_id),JSON.stringify(parts.draft),now());
   }return {uploads};
  }).immediate();
 });
 app.post('/api/editing/styles/import/files/:uploadId/finish',{preHandler:guard},async req=>{
  const r=reader(req),a=uploadRow(r.demo,uuid.parse((req.params as Row).uploadId));if(!a.imported||a.kind!=='intro')throw uploadInvalid();await finishIntro(a);return {ok:true};
 });

 app.get('/api/library/styles',{preHandler:auth},async(req,reply)=>{
  const u=user(req);styleManager(u);const q=z.object({groupId:text.optional()}).strict().parse(req.query);
  const groups=db.prepare('SELECT id,name FROM groups WHERE demo=? ORDER BY created_at,id').all(u.demo) as Row[],defaultGroup=groups.find(g=>g.name==='爆发组')??groups[0],group=styleGroup(db,u,q.groupId??(u.role==='admin'?defaultGroup?.id:undefined));
  sweepStyleLeases(db,u.demo,now());reply.header('cache-control','no-store');
  const talents=db.prepare(`SELECT DISTINCT t.* FROM library_talents t JOIN accounts a ON a.talent_id=t.id AND a.demo=t.demo WHERE t.demo=? AND t.deleted_at IS NULL AND a.group_id=? AND a.retired_at IS NULL ORDER BY t.name,t.id`).all(u.demo,group.id) as Row[];
  return {group:{id:group.id,name:group.name},groups:u.role==='admin'?groups:[{id:group.id,name:group.name}],defaults:withIntro(u.demo,mergeStyle(layerCard(db,u.demo,'global'),layerCard(db,u.demo,'group',group.id))),talents:talents.map(t=>dto(u,t,group.id))};
 });
 app.patch('/api/library/styles/talents/:id',{preHandler:auth},async req=>{
  const b=z.object({groupId:text,key:z.enum(styleRows.map(r=>r.key) as [typeof styleRows[number]['key'],...typeof styleRows[number]['key'][]]),value:z.string().max(30),draftVersion:z.number().int().nonnegative().optional(),introUploadId:uuid.optional()}).strict().parse(req.body),u=user(req),t=styleTalent(db,u,pathId(req),b.groupId);
  if(!styleRows.find(r=>r.key===b.key)!.options.some(o=>o[0]===b.value))throw new ApiError(400,'STYLE_OPTION_INVALID','这个选项不对');let intro:StyleCard|undefined;
  if(b.key==='intro'&&b.value==='clip'){
   const a=b.introUploadId?uploadRow(u.demo,b.introUploadId):db.prepare("SELECT * FROM style_uploads WHERE demo=? AND talent_id=? AND kind='intro' AND completed_at IS NOT NULL ORDER BY completed_at DESC,rowid DESC LIMIT 1").get(u.demo,t.id) as Row|undefined;
   if(!a||a.talent_id!==t.id||a.kind!=='intro'||!a.completed_at)throw uploadInvalid();intro={file:a.file,transition:'推近',asset:{sha256:a.sha256,bytes:a.bytes}};
  }
  editStyle(db,u,t,b.groupId,b.key,b.value,now(),intro,b.draftVersion);return dto(u,t,b.groupId);
 });
 app.post('/api/library/styles/talents/:id/intro/prepare',{preHandler:auth},async req=>{
  const b=fileInput.extend({bytes:z.number().int().positive().max(20*1024*1024),mime:z.literal('video/mp4'),seconds:z.number().positive().max(3600)}).strict().parse(req.body),u=user(req),t=styleTalent(db,u,pathId(req));return prepare(u.demo,'intro',t.id,u.id,b,{seconds:b.seconds});
 });
 // The website has no bucket CORS: relay the multipart body to the prepare ticket's staging key.
 app.post('/api/library/styles/talents/:id/intro/file',{preHandler:auth,bodyLimit:RELAY_BODY_LIMIT},async req=>{
  const u=user(req),t=styleTalent(db,u,pathId(req)),q=z.object({uploadId:uuid}).strict().parse(req.query),a=uploadRow(u.demo,q.uploadId);
  if(a.kind!=='intro'||a.talent_id!==t.id||a.imported)throw uploadInvalid();
  if(a.uploaded_by!==u.id)throw new ApiError(403,'STYLE_UPLOAD_OWNER','请由上传者传文件');
  if(a.completed_at)throw new ApiError(409,'STYLE_UPLOAD_DONE','这次上传已经用过，请重新选文件');
  if(a.expires_at<=now())throw new ApiError(409,'STYLE_UPLOAD_EXPIRED','上传已过期，请重新上传');
  if(a.bytes>20*1024*1024)throw uploadInvalid();
  const tooLarge=()=>new ApiError(413,'STYLE_UPLOAD_TOO_LARGE','开头片比选的时候大，请重新选');
  const part=await req.file({limits:{files:1,fields:0,parts:1,fileSize:a.bytes}});if(!part||part.mimetype!=='video/mp4')throw uploadInvalid();
  let data:Buffer;try{data=await part.toBuffer();}catch{throw tooLarge();}if(part.file.truncated)throw tooLarge();if(data.length!==a.bytes)throw uploadInvalid();
  await put(a.object_key,data,a.mime);return {ok:true};
 });
 app.post('/api/library/styles/talents/:id/intro/finish',{preHandler:auth},async req=>{
  const b=z.object({uploadId:uuid}).strict().parse(req.body),u=user(req),t=styleTalent(db,u,pathId(req)),a=uploadRow(u.demo,b.uploadId);
  if(a.kind!=='intro'||a.talent_id!==t.id||a.uploaded_by!==u.id||a.imported)throw uploadInvalid();await finishIntro(a);styleTalent(db,u,t.id);return {ok:true};
 });
 app.post('/api/library/styles/talents/:id/sample',{preHandler:auth},async req=>{
  const b=z.object({groupId:text,draftVersion:z.number().int().nonnegative()}).strict().parse(req.body),u=user(req),t=styleTalent(db,u,pathId(req),b.groupId);
  return db.transaction(()=>{const row=talentStyleDraft(db,u.demo,t.id,b.groupId);if(!row?.draft_json)throw new ApiError(409,'STYLE_DRAFT_MISSING','先改一样，再出样片');if(row.draft_version!==b.draftVersion)throw new ApiError(409,'STYLE_DRAFT_CHANGED','草稿已经变了，请重新读取');
   const card=JSON.parse(row.draft_json);card.enabled=true;delete card.draft;if(!readyStyleIntro(db,u.demo,card.intro))throw uploadInvalid();cancelStyleSamples(db,u.demo,t.id,b.groupId,now());
   const id=randomUUID(),layers={global:layerCard(db,u.demo,'global'),group:layerCard(db,u.demo,'group',b.groupId),talent:card};
   db.prepare("INSERT INTO style_samples(id,demo,talent_id,group_id,layers_json,draft_version,status,created_at,created_by,updated_at) VALUES(?,?,?,?,?,?,'queued',?,?,?)").run(id,u.demo,t.id,b.groupId,JSON.stringify(layers),row.draft_version,now(),u.name,now());return jobDto(getJob(u.demo,id));})();
 });
 app.get('/api/library/styles/samples/:id',{preHandler:auth},async(req,reply)=>{const u=user(req);styleManager(u);const q=z.object({framesFrom:z.coerce.number().int().min(0).max(12).default(0)}).strict().parse(req.query);sweepStyleLeases(db,u.demo,now());const j=getJob(u.demo,pathId(req));styleTalent(db,u,j.talent_id,j.group_id);reply.header('cache-control','no-store');return jobDto(j,q.framesFrom);});
 function applyTalentStyle(u:ReturnType<typeof user>,t:Row,card:StyleCard,at:number,sampleId:string|null=null){
  ensureStyleNames(db,u.demo,t,card);
  if(!publishedTalentStyle(db,u.demo,t.id,card))throw uploadInvalid();
  db.prepare(`INSERT INTO style_layers(demo,layer,layer_id,active_json,active_at,active_by) VALUES(?,'talent',?,?,?,?)
   ON CONFLICT(demo,layer,layer_id) DO UPDATE SET active_json=excluded.active_json,active_at=excluded.active_at,active_by=excluded.active_by`)
   .run(u.demo,t.id,JSON.stringify(card),at,u.name);
  record(u.demo,'talent',t.id,card,at,u.name,sampleId);
  bumpStyleVersion(db,u.demo,at);
 }
 app.post('/api/library/styles/talents/:id/activate',{preHandler:auth},async req=>{
  const b=z.object({sampleId:uuid.optional(),groupId:text,draftVersion:z.number().int().nonnegative().optional()}).strict().parse(req.body),u=user(req),id=pathId(req);
  const t=db.transaction(()=>{
   const t=styleTalent(db,u,id,b.groupId);
   if(!canActivate(u,t))throw new ApiError(403,'STYLE_COMPANY_ACTIVATION','跨组共用达人请由管理员确认生效');
   const row=talentStyleDraft(db,u.demo,t.id,b.groupId);
   if(b.sampleId){
    const j=getJob(u.demo,b.sampleId);
    if(j.talent_id!==t.id||j.group_id!==b.groupId||j.status!=='ready'||!row?.draft_json||row.draft_version!==j.draft_version)
     throw new ApiError(409,'STYLE_SAMPLE_NOT_READY','请用当前草稿出好样片，再点生效');
   }
   if(!row?.draft_json)throw new ApiError(409,'STYLE_DRAFT_MISSING','这张卡没有待生效的草稿');
   if(b.draftVersion!==undefined&&b.draftVersion!==row.draft_version)throw new ApiError(409,'STYLE_DRAFT_CHANGED','草稿已经变了，请重新读取');
   const card=JSON.parse(row.draft_json),at=now(),previous=styleLayer(db,u.demo,'talent',t.id);
   card.enabled=true;delete card.draft;
   if(!previous?.active_json)record(u.demo,'talent',t.id,{schema:1},at,'跟默认');
   applyTalentStyle(u,t,card,at,b.sampleId);
   clearDraft(u.demo,t.id,b.groupId,row.draft_version+1);
   cancelStyleSamples(db,u.demo,t.id,b.groupId,at);
   return t;
  }).immediate();
  return dto(u,t,b.groupId);
 });
 app.post('/api/library/styles/talents/:id/rollback',{preHandler:auth},async req=>{
  const b=z.object({activationId:uuid,groupId:text}).strict().parse(req.body),u=user(req),id=pathId(req);
  const t=db.transaction(()=>{
   const t=styleTalent(db,u,id,b.groupId);
   if(!canActivate(u,t))throw new ApiError(403,'STYLE_COMPANY_ACTIVATION','跨组共用达人请由管理员确认退回');
   const target=db.prepare(`SELECT a.content_json FROM style_activations a WHERE ${activationHistory} AND a.id=?`)
    .get(u.demo,t.id,b.activationId) as Row|undefined;
   if(!target)throw new ApiError(404,'STYLE_ACTIVATION_MISSING','找不到这个达人的风格版本');
   const at=now();
   applyTalentStyle(u,t,JSON.parse(target.content_json),at);
   // The active card is shared. Invalidate drafts from every group and the legacy unscoped draft.
   db.prepare(`UPDATE style_layers SET draft_json=NULL,draft_at=NULL,draft_by=NULL,draft_version=draft_version+1,retained_json='{}'
    WHERE demo=? AND layer='talent' AND (layer_id=? OR layer_id GLOB ?)`)
    .run(u.demo,t.id,t.id+'/*');
   cancelStyleSamples(db,u.demo,t.id,null,at);
   return t;
  }).immediate();
  return dto(u,t,b.groupId);
 });
 function clearDraft(demo:number,talentId:string,groupId:string,version:number){
  db.prepare(`INSERT INTO style_layers(demo,layer,layer_id,draft_version) VALUES(?,'talent',?,?)
    ON CONFLICT(demo,layer,layer_id) DO UPDATE SET draft_json=NULL,draft_at=NULL,draft_by=NULL,draft_version=excluded.draft_version`)
    .run(demo,styleDraftId(talentId,groupId),version);
 }
 for(const action of ['discard','edit'])app.post('/api/library/styles/talents/:id/'+action,{preHandler:auth},async req=>{
  const b=z.object({groupId:text,draftVersion:z.number().int().nonnegative()}).strict().parse(req.body),u=user(req),t=styleTalent(db,u,pathId(req),b.groupId);
  return db.transaction(()=>{const row=talentStyleDraft(db,u.demo,t.id,b.groupId);if((row?.draft_version??0)!==b.draftVersion)throw new ApiError(409,'STYLE_DRAFT_CHANGED','草稿已经变了，请重新读取');
   if(action==='discard')clearDraft(u.demo,t.id,b.groupId,b.draftVersion+1);
   cancelStyleSamples(db,u.demo,t.id,b.groupId,now());return dto(u,t,b.groupId);})();
 });
}
