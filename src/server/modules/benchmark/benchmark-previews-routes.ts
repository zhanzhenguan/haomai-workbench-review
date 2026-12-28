import {permissionFlags} from '../../auth/permission-flags.js';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import {ApiError,audit} from '../../auth/auth.js';
import {videoPreviewEnabled,type Config} from '../../infra/config.js';
import {benchmarkRow} from './benchmark-domain.js';
import {newVideoPreviewKey,signCos,signVideoPlay,signPreviewTicket,validPreviewTicket,videoPreviewKey,VIDEO_PREVIEW_LIMIT} from '../video/video-preview-storage.js';
import {putVerified,stagingKey,uploadedBytes,validMp4} from '../media/verified-upload.js';

type Guard=(r:FastifyRequest)=>Promise<void>;
const uuid=z.string().uuid(),bytes=z.number().int().positive().max(VIDEO_PREVIEW_LIMIT);
const sha256=z.string().regex(/^[a-f0-9]{64}$/);
const quality=z.object({width:z.number().int().min(1).max(8192),height:z.number().int().min(1).max(8192),videoKbps:z.number().int().positive().max(100000)}).strict();
const ticketSchema=z.object({kind:z.literal('benchmark'),id:uuid,actor:uuid,key:z.string().regex(videoPreviewKey),bytes,quality:quality.optional(),expires:z.number().int(),sha256:sha256.optional()}).strict();
export function registerBenchmarkPreviews(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,native:Guard,admin:Guard){
  const existing=(id:string)=>db.prepare('SELECT object_key FROM benchmark_previews WHERE benchmark_id=?').get(id) as {object_key:string}|undefined;
  const allowed=(req:FastifyRequest,id:string)=>benchmarkRow(db,id,req.auth!.user);
  const enabled=(req:FastifyRequest)=>videoPreviewEnabled(config,req.auth!.user.phone);
  const savePreview=(t:z.infer<typeof ticketSchema>,key:string)=>{
    const result=db.prepare('INSERT INTO benchmark_previews VALUES(?,?,?,?,?) ON CONFLICT(benchmark_id) DO NOTHING').run(t.id,key,t.bytes,t.actor,now());
    if(result.changes&&t.quality)db.prepare('INSERT INTO qihao_preview_quality VALUES(?,?,?,?,?)').run(t.id,key,t.quality.width,t.quality.height,t.quality.videoKbps);
  };
  const sourceIdentity=(row:{platform:string;dedup_key:string|null;share_url:string})=>JSON.stringify([row.platform,row.dedup_key,row.share_url]);
  const verifiedSource=(req:FastifyRequest,id:string)=>{
    const row=allowed(req,id),actor=req.auth!.user;
    if(!db.prepare('SELECT 1 FROM benchmark_collectors WHERE benchmark_id=? AND user_id=?').get(id,actor.id))
      throw new ApiError(403,'BENCHMARK_PREVIEW_SCOPE','请由收录过这条对标的同事上传');
    const proof=db.prepare('SELECT sha256 FROM benchmark_preview_sources WHERE benchmark_id=? AND source=?').get(id,sourceIdentity(row)) as {sha256:string}|undefined;
    return {row,proof};
  };
  // This checksum comes from an independently verified copy, never from the uploader's ticket.
  if(permissionFlags.freezeUploads)app.put('/api/admin/benchmarks/:id/preview-source',{preHandler:admin},async req=>{
    const id=uuid.parse((req.params as {id:string}).id),row=allowed(req,id);
    const input=z.object({source:z.string().min(1).max(4000),sha256}).strict().parse(req.body);
    const sources=row.platform==='file'?[id]:[row.dedup_key,row.share_url];
    if(!sources.includes(input.source))throw new ApiError(409,'BENCHMARK_PREVIEW_SOURCE','来源和这条对标对不上');
    db.transaction(()=>{
      db.prepare(`INSERT INTO benchmark_preview_sources VALUES(?,?,?,?,?) ON CONFLICT(benchmark_id) DO UPDATE
        SET source=excluded.source,sha256=excluded.sha256,verified_by=excluded.verified_by,verified_at=excluded.verified_at`)
        .run(id,sourceIdentity(row),input.sha256,req.auth!.user.id,now());
      audit(db,req.auth!.user,'verify_benchmark_preview_source',id,{sha256:input.sha256},now());
    })();
    return {ok:true};
  });
  app.get('/api/benchmarks/:id/preview',{preHandler:auth},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const id=uuid.parse((req.params as any).id),row=allowed(req,id),preview=existing(id);
    if(!enabled(req))return {capability:1,state:'disabled',shareUrl:row.share_url};
    return preview?{capability:1,state:'ready',url:signVideoPlay(config.videoStorage!,preview.object_key,now()),shareUrl:row.share_url}:{capability:1,state:'missing',shareUrl:row.share_url};
  });
  app.post('/api/benchmarks/:id/preview/prepare',{preHandler:native},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const id=uuid.parse((req.params as any).id),input=z.object({bytes,quality:quality.optional()}).strict().parse(req.body);
    const row=allowed(req,id);
    if(!enabled(req))return {state:'disabled'};
    if(existing(id))return {state:'complete'};
    const proof=permissionFlags.freezeUploads?verifiedSource(req,id).proof:undefined;
    // The older preview uploader expects a URL for every state except disabled and complete.
    if(permissionFlags.freezeUploads&&!proof)return {state:input.quality?'missing':'disabled'};
    const key=newVideoPreviewKey(row.first_group_id||'benchmark',now());
    const body=Buffer.from(JSON.stringify({kind:'benchmark',id,actor:req.auth!.user.id,key,bytes:input.bytes,
      expires:now()+600000,...(proof?{sha256:proof.sha256}:{}),...(row.platform==='file'&&input.quality?{quality:input.quality}:{})})).toString('base64url');
    return {state:'upload',...signCos(config.videoStorage!,'PUT',permissionFlags.freezeUploads?stagingKey(key):key,now(),input.bytes),ticket:body+'.'+signPreviewTicket(config.sessionSecret,body)};
  });
  app.post('/api/benchmarks/:id/preview/finish',{preHandler:native},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const id=uuid.parse((req.params as any).id);allowed(req,id);
    if(!enabled(req))return {state:'disabled'};
    const input=z.object({ticket:z.string().min(1).max(2048)}).strict().parse(req.body),[body,signature,...extra]=input.ticket.split('.');
    if(!body||!signature||extra.length||!validPreviewTicket(config.sessionSecret,body,signature))throw new ApiError(400,'PREVIEW_TICKET','上传凭证无效');
    let t:z.infer<typeof ticketSchema>;
    try{t=ticketSchema.parse(JSON.parse(Buffer.from(body,'base64url').toString('utf8')));}catch{throw new ApiError(400,'PREVIEW_TICKET','上传凭证无效');}
    if(t.id!==id||t.actor!==req.auth!.user.id)throw new ApiError(403,'FORBIDDEN','这不是你的上传凭证');
    if(existing(id))return {state:'complete'};
    if(t.expires<=now())throw new ApiError(409,'PREVIEW_TICKET_EXPIRED','请重新取上传凭证');
    if(!permissionFlags.freezeUploads){
      const response=await fetch(signCos(config.videoStorage!,'HEAD',t.key,now()).url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(10000)}).catch(()=>null);
      if(!response?.ok||response.headers.get('content-type')!=='video/mp4'||Number(response.headers.get('content-length'))!==t.bytes)throw new ApiError(409,'PREVIEW_OBJECT','上传的片子大小或类型不符合要求');
      allowed(req,id);
      if(!enabled(req))return {state:'disabled'};
      db.transaction(()=>savePreview(t,t.key))();
      return {state:'complete'};
    }
    const assertSource=()=>{
      const {row,proof}=verifiedSource(req,id);
      if(!proof||proof.sha256!==t.sha256)throw new ApiError(409,'BENCHMARK_PREVIEW_SOURCE','对标来源要重新核对');
      return row;
    };
    const row=assertSource(),storage=config.videoStorage!;
    const data=await uploadedBytes(storage,stagingKey(t.key),t.bytes,'video/mp4',now());
    if(!validMp4(data)||createHash('sha256').update(data).digest('hex')!==t.sha256)
      throw new ApiError(409,'BENCHMARK_PREVIEW_SOURCE','上传的片子和核过的对标原片不一致');
    const finalKey=newVideoPreviewKey(row.first_group_id||'benchmark',now());
    await putVerified(storage,finalKey,data,data.length,'video/mp4',now());
    db.transaction(()=>{
      assertSource();
      savePreview(t,finalKey);
    }).immediate();
    return {state:'complete'};
  });
}
