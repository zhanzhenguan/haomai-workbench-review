import type {FastifyInstance,FastifyRequest} from 'fastify';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import sharp from 'sharp';
import {Converter} from 'opencc-js/t2cn';
import {ApiError} from '../../auth/auth.js';
import {AiSettingsStore,RELAY_BASE} from './ai-settings.js';
import {RelayClient,memberAiFailure} from './ai-client.js';
import {shotsOutput,withImages} from './ai-relay-editorial.js';
import {NativeModelRequired,requireAiBridge,requireNativeAiRequest} from './ai-native-ai.js';
import {uuid,modelResultAction} from '../../../shared/workspace/workspace.js';
import * as P from './ai-editorial-prompts.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
const simplify=Converter({from:'t',to:'cn'});
const usageResult=z.object({id:uuid,ok:z.boolean(),ms:z.number().finite().min(0).max(600000),errorCode:z.string().max(80).optional()}).strict();
export function registerAiRoutes(app:FastifyInstance,settings:AiSettingsStore,client:RelayClient,auth:Guard,admin:Guard){
  const jobs=client.jobs;
  const device:Guard=async req=>{await auth(req);if(req.auth!.session.kind!=='token')throw new ApiError(403,'DEVICE_REQUIRED','请在好麦里打开');};
  const native:Guard=async req=>{await auth(req);requireNativeAiRequest(req);};
  app.get('/api/device/ai-credentials',{preHandler:native},async(req,reply)=>{
    jobs.purge();const r=settings.read();
    reply.header('Cache-Control','no-store').header('Pragma','no-cache').header('Vary','Sec-Haomai-Native, Sec-Fetch-Site, Origin').header('Cross-Origin-Resource-Policy','same-origin');
    return {relayBase:RELAY_BASE,key:r.key?settings.secret('key'):'',model:r.model,transcribeModel:r.transcribeModel,settingsRevision:r.revision,
      sph:{url:r.sph.url,token:r.sph.token?settings.secret('sph'):'',settingsRevision:r.sph.revision},expiresAt:settings.now()+330_000,remixReasoning:'low'};
  });
  app.post('/api/device/ai-jobs/:id/claim',{preHandler:native},async req=>{
    const actor=requireNativeAiRequest(req),id=uuid.parse((req.params as any).id);
    const {requestHash}=z.object({requestHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(req.body);
    return jobs.claim(actor,id,requestHash);
  });
  app.post('/api/device/ai-usage',{preHandler:native},async req=>{
    const actor=requireNativeAiRequest(req),body=req.body as any;
    if(body?.phase==='reserve'){
      const input=z.object({phase:z.literal('reserve'),id:uuid,kind:z.enum(['transcribe','sph']),duration:z.number().finite().positive().max(600.1).optional(),bytes:z.number().int().positive().max(25*1024*1024).optional()}).strict().parse(body);
      if(input.kind==='transcribe'&&(input.duration===undefined||input.bytes===undefined))throw new ApiError(400,'AUDIO_METADATA_REQUIRED','声音信息不完整，请重新试一次');
      return jobs.reserveUsage(actor,input.id,input.kind,input.kind==='transcribe'?{duration:input.duration,bytes:input.bytes}:{});
    }
    const {phase,...result}=usageResult.extend({phase:z.literal('complete')}).strict().parse(body);
    const row=jobs.usage(actor,result.id);if(!['transcribe','sph'].includes(row.kind))throw new ApiError(403,'AI_USAGE_KIND','这次用量类型不对');
    return jobs.completeUsage(actor,result.id,result);
  });
  app.get('/api/admin/ai-settings',{preHandler:admin},async()=>settings.public());
  app.put('/api/admin/ai-settings',{preHandler:admin},async req=>settings.update(req.body));
  app.get('/api/admin/ai-settings/models',{preHandler:admin},async()=>({models:[...new Set([settings.read().model,settings.read().transcribeModel])],fallback:true,message:'请在好麦里打开设置页获取模型列表'}));
  app.post('/api/admin/ai-settings/test',{preHandler:admin},async req=>{
    const {kind}=z.object({kind:z.enum(['model','sph'])}).strict().parse(req.body);
    let actor;try{actor=requireNativeAiRequest(req);}catch{return {nativeRequired:true,message:'请在好麦里打开设置页再试'};}
    return {nativeTest:jobs.reserveUsage(actor,randomUUID(),kind==='model'?'test-model':'test-sph')};
  });
  app.post('/api/admin/ai-settings/test-result',{preHandler:admin},async req=>{
    const actor=requireNativeAiRequest(req),result=usageResult.parse(req.body),row=jobs.usage(actor,result.id);
    if(!['test-model','test-sph'].includes(row.kind))throw new ApiError(403,'AI_USAGE_KIND','这次测试类型不对');
    return jobs.completeUsage(actor,result.id,result);
  });
  app.post('/api/workspace/hot-source/transcribe',{preHandler:native,bodyLimit:2*1024*1024},async req=>{
    if(!String(req.headers['content-type']||'').startsWith('application/json'))throw new ApiError(410,'TRANSCRIBE_MOVED_TO_HOST','听写已改在好麦里处理，请更新好麦');
    const input=z.object({usageId:uuid,duration:z.number().finite().positive().max(600.1),text:z.string().trim().min(1).max(100000),segments:z.array(z.object({start:z.number().finite().nonnegative(),end:z.number().finite().positive(),text:z.string().max(12000)}).strict()).min(1).max(10000)}).strict().parse(req.body);
    const row=jobs.usage(requireNativeAiRequest(req),input.usageId);
    if(row.kind!=='transcribe'||!row.completed_at||!row.success)throw new ApiError(409,'TRANSCRIBE_NOT_REPORTED','先在好麦里完成这次听写');
    if(Math.abs(row.duration-input.duration)>0.1)throw new ApiError(409,'TRANSCRIBE_CHANGED','这次声音信息变了，请重新识别');
    const segments=input.segments.map(s=>{if(s.end<=s.start||s.end>input.duration+1)throw new ApiError(400,'TRANSCRIBE_TIME','口播时间轴没对上，再识别一次');return {...s,text:simplify(s.text).trim()};});
    return {text:simplify(input.text).replace(/([。！？!?])\s*/g,'$1\n').trim(),segments};
  });
  const runShots=async(operation:ReturnType<typeof jobs.begin>)=>{
    try{const value=await client.forOperation(operation).chat(operation.userId,'读截图',operation.input.messages,v=>shotsOutput.parse(v));jobs.complete(operation,value);return value;}
    catch(e){if(e instanceof NativeModelRequired)return {needModel:e.needModel};jobs.discard(operation);return memberAiFailure(e,'这次截图没读出来，请再试一次，或者找管理员');}
  };
  app.post('/api/workspace/hot-source/read-shots',{preHandler:device,bodyLimit:10*1024*1024},async req=>{
    const actor=requireAiBridge(req);if(!settings.ready())throw new ApiError(503,'AI_NOT_READY','读截图还没准备好，请找管理员');
    const images:string[]=[];
    try{for await(const part of req.parts({limits:{files:3,fields:0,parts:3,fileSize:3*1024*1024}})){
      if(part.type!=='file'||!['image/jpeg','image/png'].includes(part.mimetype))throw new ApiError(400,'BAD_IMAGE','截图只能是 JPG 或 PNG');
      const bytes=await part.toBuffer();if(part.file.truncated)throw new ApiError(413,'SHOT_TOO_LARGE','每张截图最多 3MB');
      let clean:Buffer;try{clean=await sharp(bytes,{limitInputPixels:24000000,failOn:'error'}).rotate().jpeg({quality:92}).toBuffer();}catch{throw new ApiError(400,'BAD_IMAGE','截图读不了，请换一张 JPG 或 PNG');}
      images.push('data:image/jpeg;base64,'+clean.toString('base64'));
    }}catch(e){if(e instanceof ApiError)throw e;throw new ApiError(400,'SHOT_LIMIT','一次最多 3 张截图，每张最多 3MB');}
    if(!images.length)throw new ApiError(400,'SHOTS_REQUIRED','先给 1 到 3 张截图');
    const input={messages:[{role:'user',content:withImages(P.SHOTS,images)}]};
    const operation=jobs.begin(actor,'read-shots',actor.userId,'read-shots',input,'/workspace/hot-source/model-result');
    return runShots(operation);
  });
  app.post('/api/workspace/hot-source/model-result',{preHandler:device,bodyLimit:3*1024*1024},async req=>{
    const actor=requireAiBridge(req),result=modelResultAction.parse(req.body);
    const operation=jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'read-shots',subjectId:actor.userId});
    return operation.cached!==undefined?operation.cached:runShots(operation);
  });
  app.post('/api/workspace/sph-resolve',{preHandler:device},async()=>{throw new ApiError(410,'SPH_MOVED_TO_HOST','视频号解析已改在好麦里处理，请更新好麦');});
}
