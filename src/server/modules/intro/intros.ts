import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {introObjectVersion,readIntroObject,signIntroObject,verifyIntroObject,type IntroObject} from './intro-object.js';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config,VideoStorage} from '../../infra/config.js';
import {ApiError,audit,type UserRow} from '../../auth/auth.js';
import {signCos,signStableImage,signPreviewTicket,signVideoPlay,validPreviewTicket} from '../video/video-preview-storage.js';
import {introProductCatalog} from './intro-products.js';
import {INTRO_PART_BYTES,initiateIntroUpload,registerIntroUploads,abortIntroUpload} from './intro-uploads.js';
import {INTRO_MAX_BYTES,INTRO_ACCOUNT_HEAVY,INTRO_TODAY_HEAVY,supportsIntro,type Intro,type IntroKind,type IntroTalent} from '../../../shared/intro.js';
import {introAllowed,introTalentError,introTalentResolver} from './intro-talent.js';
import {publishingAccount} from '../publish/publish-accounts.js';
import {resolveAccountId} from '../../auth/account-identity.js';

const DAY=86400000,SIX_HOURS=6*3600000;
const uuid=z.string().uuid();
const previewQuery=z.object({until:z.coerce.number().int(),proof:z.string().max(64),via:z.string().optional()});
const talentUuid=uuid.transform(id=>id.toLowerCase());
const kindSchema=z.enum(['general','talent']);
const introTypeFields={kind:kindSchema.optional(),talentId:talentUuid.nullable().optional()};
type IntroType={kind:IntroKind;talentId:string|null};
type IntroRow=IntroType & {id:string;talentName:string|null;deleted_at:number|null;purged_at:number|null};

function validateIntroType(db:LedgerDatabase,demo:number,{kind,talentId}:IntroType){
  if(kind==='general'&&talentId)throw new ApiError(400,'INTRO_TALENT_UNEXPECTED','通用开头不用选达人');
  if(kind==='talent'&&!talentId)throw new ApiError(400,'INTRO_TALENT_REQUIRED','专属开头请先选达人');
  if(talentId&&!db.prepare('SELECT 1 FROM library_talents WHERE id=? AND demo=? AND deleted_at IS NULL').get(talentId,demo))
    throw new ApiError(400,'INTRO_TALENT_UNKNOWN','达人没找到，请从角色库重新选');
}
export function introClientVersion(db:LedgerDatabase,req:FastifyRequest){
  // A request belongs to one device: never borrow another computer's newer version.
  const device=req.auth!.session.device_id;
  return device?(db.prepare('SELECT version FROM clients WHERE user_id=? AND device_id=?').get(req.auth!.user.id,device) as {version:string}|undefined)?.version:null;
}
export const introEnabled=(db:LedgerDatabase,req:FastifyRequest)=>supportsIntro(introClientVersion(db,req));
export function introProduct(db:LedgerDatabase,user:UserRow,filename:string){
  return introProductCatalog(db,user.demo).forGroup(user.group_id)(filename,true);
}
export function findIntro(db:LedgerDatabase,id:string,demo:number){
  return db.prepare(`SELECT i.id,i.kind,i.talent_id talentId,i.deleted_at,i.purged_at,t.name talentName FROM intros i
    LEFT JOIN library_talents t ON t.id=i.talent_id AND t.demo=i.demo
    WHERE i.id=? AND i.demo=? AND i.ready_at IS NOT NULL`).get(id,demo) as IntroRow|undefined;
}
export function requireIntro(db:LedgerDatabase,id:string,demo:number){
  const row=findIntro(db,id,demo);
  if(!row)throw new ApiError(404,'INTRO_NOT_FOUND','开头没找到');return row;
}
export function requireSelectableIntro(db:LedgerDatabase,demo:number,introId:string,videoId:string,accountId:string|null){
  const intro=requireIntro(db,introId,demo);
  if(intro.kind==='general')return;
  const message=introTalentError(intro,introTalentResolver(db,demo).forVideo(videoId,accountId));
  if(message)throw new ApiError(409,'INTRO_TALENT_MISMATCH',message);
}
export function introPayload(db:LedgerDatabase,config:Config,id:string|null,at:number){
  if(!id)return null;
  const row=db.prepare('SELECT * FROM intros WHERE id=?').get(id) as any;
  if(!row)return null;
  const expires=at+SIX_HOURS;
  return {id:row.id,name:row.name,sha256:row.sha256,bytes:row.bytes,durationMs:row.duration_ms,
    url:row.deleted_at===null&&row.purged_at===null&&config.videoStorage?signIntroObject(config.videoStorage,'GET',row,at,expires):null,etag:row.object_etag??undefined,expiresAt:new Date(expires).toISOString()};
}
function introPreviewUrl(config:Config,id:string,at:number){
  const until=Math.floor(at/3600000)*3600000+2*3600000;
  const proof=signPreviewTicket(config.sessionSecret,'intro:'+id+':'+until);
  return '/api/library/intros/'+id+'/preview?until='+until+'&proof='+proof;
}
const introPortraitJoin=`LEFT JOIN library_outfits o ON o.id=COALESCE(
  (SELECT id FROM library_outfits WHERE id=t.default_outfit_id AND deleted_at IS NULL AND talent_id=t.id),
  (SELECT id FROM library_outfits WHERE talent_id=t.id AND deleted_at IS NULL ORDER BY sort,created_at,id LIMIT 1))`;
export function introTalentPortrait(db:LedgerDatabase,config:Config,demo:number,id:string,at:number):IntroTalent|null {
  const row=db.prepare(`SELECT t.id,t.name,COALESCE(o.avatar_key,o.thumb_key) image
    FROM library_talents t ${introPortraitJoin} WHERE t.id=? AND t.demo=? AND t.deleted_at IS NULL`).get(id,demo) as {id:string;name:string;image:string|null}|undefined;
  return row?{id:row.id,name:row.name,avatarUrl:row.image&&config.videoStorage?signStableImage(config.videoStorage,row.image,at):null}:null;
}
export function introList(db:LedgerDatabase,config:Config,demo:number,at:number,accountId='',includeArchived=false,filter?:{kind:IntroKind;talentId?:string},catalog=introProductCatalog(db,demo)):Intro[]{
  const start=Math.floor((at+8*3600000)/DAY)*DAY-8*3600000;
  const rows=db.prepare(`SELECT i.*,u.name uploaded_name,d.name deleted_name,t.name talent_name,COALESCE(o.avatar_key,o.thumb_key) talent_image,
    COALESCE(c.total,0) total,COALESCE(c.today,0) today,COALESCE(c.account,0) account
    FROM intros i JOIN users u ON u.id=i.uploaded_by LEFT JOIN users d ON d.id=i.deleted_by
    LEFT JOIN library_talents t ON t.id=i.talent_id AND t.demo=i.demo
    ${introPortraitJoin}
    LEFT JOIN (SELECT intro_id,COUNT(*) total,SUM(published_at>=? AND published_at<?) today,SUM(account_id=?) account FROM intro_uses GROUP BY intro_id) c ON c.intro_id=i.id
    WHERE i.demo=? AND i.ready_at IS NOT NULL AND (? OR (i.purged_at IS NULL AND (i.deleted_at IS NULL OR i.deleted_at>?)))
      AND (? IS NULL OR i.kind=?) AND (? IS NULL OR i.talent_id=?)
    ORDER BY i.created_at DESC,i.id`).all(start,start+DAY,accountId,demo,includeArchived?1:0,at-7*DAY,
      filter?.kind??null,filter?.kind??null,filter?.talentId??null,filter?.talentId??null) as any[];
  return rows.map(r=>{
    const product=catalog.forGroup(r.group_id)(r.product);
    return {id:r.id,name:r.name,product:product||r.product,legacyProduct:!!r.product&&!product,productGuessed:!!r.product_guessed,groupId:r.group_id,uploadedBy:r.uploaded_by,uploadedName:r.uploaded_name,createdAt:r.created_at,
    kind:r.kind,talentId:r.talent_id,talentName:r.talent_name,talentGuessed:!!r.talent_guessed,talentAvatarUrl:r.talent_image&&config.videoStorage?signStableImage(config.videoStorage,r.talent_image,at):null,
    bytes:r.bytes,sha256:r.sha256,durationMs:r.duration_ms,width:r.width,height:r.height,
    url:r.deleted_at===null&&r.purged_at===null&&config.videoStorage?introPreviewUrl(config,r.id,at):null,
    coverUrl:config.videoStorage&&!r.purged_at?signStableImage(config.videoStorage,r.cover_key,at):null,
    totalUses:r.total,todayUses:r.today,accountUses:r.account,heavy:r.account>=INTRO_ACCOUNT_HEAVY||r.today>=INTRO_TODAY_HEAVY,deletedAt:r.deleted_at,deletedName:r.deleted_name};
  });
}
export function rankIntroChoices(items:Intro[],talentId:string|null,product:string){
  const rank=(i:Intro)=>{
    const sameProduct=!!product&&!i.legacyProduct&&i.product===product;
    if(i.kind==='talent')return sameProduct?0:1;
    return sameProduct?2:!i.product?3:4;
  };
  return items.filter(i=>!i.deletedAt&&introAllowed(i,talentId)).sort((a,b)=>
    rank(a)-rank(b)||a.accountUses-b.accountUses||a.todayUses-b.todayUses||b.createdAt-a.createdAt||a.id.localeCompare(b.id));
}
export function suggestIntro(items:Intro[],groupId:string,product:string,talentId:string|null=null){
  return rankIntroChoices(items,talentId,product).find(i=>!i.legacyProduct&&(i.product===product||!i.product)&&(i.kind==='talent'||i.groupId===groupId))??null;
}
export function recordIntroUse(db:LedgerDatabase,p:{publication_id:string;intro_id:string|null;account_id:string},at:number){
  if(p.intro_id)db.prepare(`INSERT INTO intro_uses VALUES(?,?,?,?)
    ON CONFLICT(publication_id) DO UPDATE SET published_at=excluded.published_at
    WHERE published_at<>excluded.published_at`).run(p.publication_id,p.intro_id,p.account_id,at);
}
async function prefix(response:Response,limit:number){
  const reader=response.body?.getReader();if(!reader)throw new ApiError(400,'INTRO_UPLOAD_INVALID','文件没传完整');
  const chunks:Buffer[]=[];let n=0;
  try{while(n<limit){const r=await reader.read();if(r.done)break;const part=Buffer.from(r.value).subarray(0,limit-n);chunks.push(part);n+=part.length;}}finally{await reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks);
}
export async function cleanupIntros(db:LedgerDatabase,storage:VideoStorage|undefined,at:number){
  if(!storage)return {removed:0};let removed=0;
  const rows=db.prepare('SELECT * FROM intros WHERE (purged_at IS NULL OR purged_at=-1) AND ((deleted_at IS NOT NULL AND deleted_at<=?) OR (ready_at IS NULL AND created_at<=?))').all(at-7*DAY,at-DAY) as any[];
  for(const row of rows){
    // Claim before remote I/O so restore cannot race a nightly deletion.
    if(!db.prepare('UPDATE intros SET purged_at=? WHERE id=? AND (purged_at IS NULL OR purged_at=-1) AND ((deleted_at IS NOT NULL AND deleted_at<=?) OR (ready_at IS NULL AND created_at<=?))').run(-1,row.id,at-7*DAY,at-DAY).changes)continue;
    try{if(!row.ready_at)await abortIntroUpload(db,storage,row,at);
      for(const key of [row.object_key,row.cover_key]){const r=await fetch(signCos(storage,'DELETE',key,at).url,{method:'DELETE',signal:AbortSignal.timeout(30000)});if(!r.ok&&r.status!==404)throw new Error('开头清理失败');}
      db.prepare('UPDATE intros SET purged_at=? WHERE id=?').run(at,row.id);removed++;
    }catch(e){db.prepare('UPDATE intros SET purged_at=NULL WHERE id=? AND purged_at=-1').run(row.id);throw e;}
  }return {removed};
}
export function registerIntros(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>){
  const storage=()=>{if(!config.videoStorage)throw new ApiError(503,'INTRO_STORAGE_UNAVAILABLE','开头暂时传不了');return config.videoStorage;};
  registerIntroUploads(app,db,storage,now,auth);
  app.get('/api/library/intros/:id/preview',async(req,reply)=>{
    const id=uuid.parse((req.params as any).id),at=now();
    const query=previewQuery.safeParse(req.query);
    const storage=config.videoStorage;
    if(!storage||!query.success)return reply.code(404).send();
    const {until,proof,via}=query.data;
    if(until<=at||!validPreviewTicket(config.sessionSecret,'intro:'+id+':'+until,proof))return reply.code(404).send();
    const row=db.prepare('SELECT * FROM intros WHERE id=? AND ready_at IS NOT NULL AND deleted_at IS NULL AND purged_at IS NULL').get(id) as IntroObject|undefined;
    const object=row&&await verifyIntroObject(db,storage,row,at);
    if(!object)return reply.code(404).send();
    if(!db.prepare('SELECT 1 FROM intros WHERE id=? AND deleted_at IS NULL AND purged_at IS NULL').get(id))return reply.code(404).send();
    const checkedAt=now();
    if(until<=checkedAt)return reply.code(404).send();
    if(via!=='proxy'){
      const expiresAt=Math.min(until,checkedAt+3600000);
      const maxAge=Math.max(0,Math.floor(expiresAt/1000)-Math.ceil(checkedAt/1000)-5);
      return reply.header('cache-control','private, max-age='+maxAge)
        .redirect(signVideoPlay(storage,object.object_key,checkedAt,{until:expiresAt,versionId:object.object_version}));
    }
    const upstream=await readIntroObject(storage,'GET',object,checkedAt,req.headers.range);
    if(!upstream)return reply.code(404).send();
    for(const field of ['accept-ranges','content-range','content-length','content-type']){
      const value=upstream.headers.get(field);if(value)reply.header(field,value);
    }
    reply.header('cache-control','private, max-age=3600');
    return reply.code(upstream.status).send(upstream.body?Readable.fromWeb(upstream.body as any):undefined);
  });
  app.get('/api/library/intros',{preHandler:auth},async (req,reply)=>{
    const u=req.auth!.user,query=z.object({accountId:uuid.optional(),kind:z.enum(['all','general','talent']).optional(),talentId:talentUuid.optional()}).parse(req.query);
    const kind=query.kind??(query.talentId?'talent':'general');
    if(kind==='talent'&&!query.talentId)throw new ApiError(400,'INTRO_TALENT_REQUIRED','请先选达人');
    if(kind!=='talent'&&query.talentId)throw new ApiError(400,'INTRO_TALENT_UNEXPECTED','按达人筛选时请选择专属开头');
    // The old picker shares this endpoint with the library and has no video ID.
    const accountId=query.accountId?resolveAccountId(db,query.accountId):undefined;
    if(accountId)publishingAccount(db,u,accountId);
    const catalog=introProductCatalog(db,u.demo);
    const items=introList(db,config,u.demo,now(),accountId,false,kind==='all'?undefined:{kind,talentId:query.talentId},catalog);
    reply.header('cache-control','private, no-store');
    const groups=(db.prepare('SELECT id,name FROM groups WHERE demo=? ORDER BY created_at,id').all(u.demo) as any[]).map(g=>({...g,count:items.filter(i=>!i.deletedAt&&i.groupId===g.id).length}));
    const people=(db.prepare('SELECT id,name,group_id groupId,team_lead teamLead,team_lead_id teamLeadId FROM users WHERE demo=? ORDER BY name,id').all(u.demo) as any[]).map(p=>({...p,teamLead:!!p.teamLead,count:items.filter(i=>!i.deletedAt&&i.uploadedBy===p.id).length}));
    return {items:items.filter(i=>!i.deletedAt),deleted:items.filter(i=>i.deletedAt),groups,people,products:catalog.names,ownGroupId:u.group_id};
  });
  const upload=z.object({filename:z.string().trim().min(1).max(250),mime:z.enum(['video/mp4','video/quicktime','video/webm','video/x-matroska','video/x-msvideo','video/mpeg']),bytes:z.number().int().positive().max(INTRO_MAX_BYTES),sha256:z.string().regex(/^[a-f0-9]{64}$/),durationMs:z.number().int().positive().safe(),width:z.number().int().positive().safe(),height:z.number().int().positive().safe(),coverBytes:z.number().int().positive().max(5*1024*1024),guessTalent:z.boolean().optional(),...introTypeFields}).strict();
  app.post('/api/library/intros/uploads',{preHandler:auth},async req=>{
    const input=upload.parse(req.body),u=req.auth!.user,s=storage(),id=randomUUID(),at=now();
    if(!u.group_id)throw new ApiError(400,'INTRO_GROUP_REQUIRED','请先归到一个组');
    const guessedTalent=introTalentResolver(db,u.demo).guess(input.filename);
    const guessed=input.guessTalent&&input.kind===undefined&&input.talentId===undefined?guessedTalent:null;
    const type:IntroType=guessed?{kind:'talent',talentId:guessed.id}:{kind:input.kind??'general',talentId:input.talentId??null};
    validateIntroType(db,u.demo,type);
    const key='intros/'+u.group_id+'/'+id,product=introProduct(db,u,input.filename),name=input.filename.replace(/\.[^.]+$/u,'');
    db.prepare(`INSERT INTO intros(id,group_id,uploaded_by,name,product,product_guessed,object_key,cover_key,sha256,bytes,mime,duration_ms,width,height,cover_bytes,created_at,demo,kind,talent_id,talent_guessed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,u.group_id,u.id,name||input.filename,product,product?1:0,key+'/video',key+'/cover.jpg',input.sha256,input.bytes,input.mime,input.durationMs,input.width,input.height,input.coverBytes,at,u.demo,type.kind,type.talentId,guessed?1:0);
    await initiateIntroUpload(db,s,id,key+'/video',input.mime,at);
    return {id,product,...type,guessedTalent,talentGuessed:!!guessed,partBytes:INTRO_PART_BYTES};
  });
  app.post('/api/library/intros/:id/ready',{preHandler:auth},async req=>{
    const id=uuid.parse((req.params as any).id),u=req.auth!.user,row=db.prepare('SELECT * FROM intros WHERE id=? AND uploaded_by=? AND demo=?').get(id,u.id,u.demo) as any,s=storage();
    if(!row)throw new ApiError(404,'INTRO_NOT_FOUND','开头没找到');
    if(row.ready_at)return {ok:true};
    if(row.purged_at||row.created_at+SIX_HOURS<=now())throw new ApiError(409,'INTRO_UPLOAD_EXPIRED','上传过期了，请重新传');
    if((db.prepare('SELECT state FROM intro_uploads WHERE intro_id=?').get(id) as any)?.state!=='completed')throw new ApiError(409,'INTRO_PART_MISSING','文件没传完整');
    let objectEtag:string|null=null,objectVersion:string|null=null;
    for(const [key,bytes,mime] of [[row.object_key,row.bytes,row.mime],[row.cover_key,row.cover_bytes,'image/jpeg']] as [string,number,string][]){
      const head=await fetch(signCos(s,'HEAD',key,now()).url,{method:'HEAD',signal:AbortSignal.timeout(30000)});
      if(!head.ok||Number(head.headers.get('content-length'))!==bytes||head.headers.get('content-type')?.split(';')[0]!==mime)throw new ApiError(400,'INTRO_UPLOAD_INVALID','文件没传完整，或类型、大小不对');
      const etag=head.headers.get('etag'),version=introObjectVersion(head);
      if(key===row.object_key){objectEtag=etag;objectVersion=version;}
      const object={...row,object_key:key,object_etag:etag,object_version:version};
      const response=await readIntroObject(s,'GET',object,now(),'bytes=0-31');
      if(!response?.ok)throw new ApiError(400,'INTRO_UPLOAD_INVALID','文件没传完整');
      const b=await prefix(response,32),hex=b.subarray(0,4).toString('hex');
      const valid=mime==='image/jpeg'?hex.startsWith('ffd8ff'):['video/mp4','video/quicktime'].includes(mime)?b.toString('ascii',4,8)==='ftyp':['video/webm','video/x-matroska'].includes(mime)?hex==='1a45dfa3':mime==='video/x-msvideo'?b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='AVI ':hex.startsWith('000001');
      if(!valid)throw new ApiError(400,'INTRO_UPLOAD_INVALID','文件类型不对');
    }
    if(!db.prepare("UPDATE intros SET ready_at=?,object_etag=?,object_version=? WHERE id=? AND ready_at IS NULL AND purged_at IS NULL AND EXISTS(SELECT 1 FROM intro_uploads WHERE intro_id=intros.id AND state='completed')").run(now(),objectEtag,objectVersion,id).changes)throw new ApiError(409,'INTRO_UPLOAD_EXPIRED','上传过期了，请重新传');
    audit(db,u,'intro_uploaded',id,{},now());return {ok:true};
  });
  app.patch('/api/library/intros/:id',{preHandler:auth},async req=>{
    const u=req.auth!.user,id=uuid.parse((req.params as any).id);
    const input=z.object({product:z.string().max(200).optional(),...introTypeFields}).strict()
      .refine(i=>i.product!==undefined||i.kind!==undefined||i.talentId!==undefined).parse(req.body);
    db.transaction(()=>{
      const row=requireIntro(db,id,u.demo);
      if(row.deleted_at)throw new ApiError(409,'INTRO_DELETED','这个开头已经删了');
      if(input.product!==undefined){
        if(input.product&&!db.prepare('SELECT 1 FROM library_products WHERE name=? AND deleted_at IS NULL AND demo=?').get(input.product,u.demo))
          throw new ApiError(400,'INTRO_PRODUCT_UNKNOWN','产品库里没有这个名字，请重新选产品');
        db.prepare('UPDATE intros SET product=?,product_guessed=0 WHERE id=?').run(input.product,id);
        audit(db,u,'intro_product_changed',id,{product:input.product},now());
      }
      if(input.kind!==undefined||input.talentId!==undefined){
        const kind=input.kind??row.kind;
        const talentId=input.talentId!==undefined?input.talentId:kind==='general'?null:row.talentId;
        validateIntroType(db,u.demo,{kind,talentId});
        db.prepare('UPDATE intros SET kind=?,talent_id=?,talent_guessed=0 WHERE id=?').run(kind,talentId,id);
        audit(db,u,'intro_talent_changed',id,{kind,talentId},now());
      }
    }).immediate();
    return {ok:true};
  });
  app.delete('/api/library/intros/:id',{preHandler:auth},async req=>{
    const u=req.auth!.user,row=requireIntro(db,uuid.parse((req.params as any).id),u.demo);
    db.prepare('UPDATE intros SET deleted_at=?,deleted_by=? WHERE id=? AND deleted_at IS NULL').run(now(),u.id,row.id);audit(db,u,'intro_deleted',row.id,{},now());return {ok:true};
  });
  app.post('/api/library/intros/:id/restore',{preHandler:auth},async req=>{
    const u=req.auth!.user,row=requireIntro(db,uuid.parse((req.params as any).id),u.demo);
    if(row.purged_at||row.deleted_at!==null&&row.deleted_at<=now()-7*DAY)throw new ApiError(409,'INTRO_RESTORE_EXPIRED','已经过了 7 天，恢复不了了');
    db.prepare('UPDATE intros SET deleted_at=NULL,deleted_by=NULL WHERE id=?').run(row.id);audit(db,u,'intro_restored',row.id,{},now());return {ok:true};
  });
}
