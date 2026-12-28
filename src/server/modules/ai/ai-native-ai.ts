import {createHash,randomUUID} from 'node:crypto';
import type {FastifyRequest} from 'fastify';
import {ApiError} from '../../auth/auth.js';
import {AiSettingsStore} from './ai-settings.js';
import {canonicalAiValue,NATIVE_AI_HEADER,NATIVE_AI_HEADER_VALUE,nativeAiMessages,type AiModelRequest,type NeedModel} from '../../../shared/native-ai.js';
import {TRANSCRIBE} from './ai-editorial-prompts.js';

const TTL=10*60*1000;
const REMIX_PLAN_TTL=20*60*1000;
const hash=(value:unknown)=>createHash('sha256').update(canonicalAiValue(value)).digest('hex');
export interface AiActor {userId:string;deviceId:string}
export interface NativeAiOperation extends AiActor {
  id:string;kind:string;subjectId:string;contextHash:string;input:any;resultPath:string;
  settingsRevision:string;expiresAt:number;cursor:number;cached?:any;
}
export class NativeModelRequired extends Error {
  constructor(readonly needModel:NeedModel){super('MODEL_REQUIRED');}
}
/** A parse callback throws this when it can say what to fix; the next attempt tells the model instead of "format wrong". */
export class AiRetryHint extends Error {}
export function requireNativeAiRequest(req:FastifyRequest):AiActor {
  const {session,user}=req.auth!;
  // Sec-* is forbidden to renderer fetch/XHR. This intent check supplements
  // device-token authentication; it is not a replacement for authentication.
  // https://fetch.spec.whatwg.org/#forbidden-request-header
  if(session.kind!=='token'||!session.device_id||req.headers[NATIVE_AI_HEADER]!==NATIVE_AI_HEADER_VALUE||req.headers.origin||
    req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='none')
    throw new ApiError(403,'NATIVE_REQUIRED','请在好麦里打开');
  return {userId:user.id,deviceId:session.device_id};
}
export function requireAiBridge(req:FastifyRequest):AiActor {
  const {session,user}=req.auth!;
  if(session.kind!=='token'||!session.device_id||req.headers['x-haomai-ai-bridge']!=='1'&&req.headers[NATIVE_AI_HEADER]!==NATIVE_AI_HEADER_VALUE)
    throw new ApiError(403,'AI_NATIVE_REQUIRED','请在好麦里打开，旧版好麦请先更新');
  return {userId:user.id,deviceId:session.device_id};
}
export function nativeAiFailure(code:string){
  const safe=Object.hasOwn(nativeAiMessages,code)?code:'AI_UNAVAILABLE';
  return new ApiError(502,safe,nativeAiMessages[safe]);
}

export class NativeAiJobs {
  readonly db;
  constructor(readonly settings:AiSettingsStore){this.db=settings.db;}
  private now(){return this.settings.now();}
  purge(){
    const now=this.now();
    this.db.transaction(()=>{
      const expired=this.db.prepare('SELECT j.usage_id,j.created_at FROM native_ai_jobs j WHERE j.expires_at<=? AND j.finished_at IS NULL').all(now) as any[];
      for(const job of expired)this.settings.finish(job.usage_id,now-job.created_at,false);
      const receipts=this.db.prepare('SELECT * FROM native_ai_usage_receipts WHERE expires_at<=? AND completed_at IS NULL').all(now) as any[];
      for(const r of receipts)if(r.usage_id)this.db.prepare('UPDATE ai_usage SET elapsed_ms=?,success=0,finished=1 WHERE id=? AND finished=0').run(Math.max(0,now-r.created_at),r.usage_id);
      this.db.prepare('DELETE FROM native_ai_operations WHERE expires_at<=?').run(now);
      // Stable usage IDs contain no credentials or model text. Keep their
      // receipts alongside the existing usage rows for delayed outbox retries.
    })();
  }
  begin(actor:AiActor,kind:string,subjectId:string,contextHash:string,input:unknown,resultPath:string):NativeAiOperation {
    this.purge();
    if(!this.settings.ready())throw new ApiError(503,'AI_NOT_READY','模型还没准备好，请找管理员');
    const json=JSON.stringify(input);
    if(Buffer.byteLength(json,'utf8')>32*1024*1024)throw new ApiError(413,'AI_INPUT_TOO_LARGE','这次给的内容太多了，请分开再试');
    const id=randomUUID(),at=this.now(),expiresAt=at+(kind==='remix-plan'?REMIX_PLAN_TTL:TTL),revision=this.settings.read().revision;
    this.db.prepare('INSERT INTO native_ai_operations(id,user_id,device_id,kind,subject_id,context_hash,input_json,result_path,settings_revision,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,actor.userId,actor.deviceId,kind,subjectId,contextHash,json,resultPath,revision,at,expiresAt);
    return {id,...actor,kind,subjectId,contextHash,input,resultPath,settingsRevision:revision,expiresAt,cursor:0};
  }
  operation(actor:AiActor,id:string):NativeAiOperation {
    const row=this.db.prepare('SELECT * FROM native_ai_operations WHERE id=? AND user_id=? AND device_id=?').get(id,actor.userId,actor.deviceId) as any;
    if(!row)throw new ApiError(404,'AI_JOB_NOT_FOUND','这次请求没找到，请重新点一次');
    if(row.expires_at<=this.now())throw new ApiError(410,'AI_JOB_EXPIRED','这次请求过期了，请重新点一次');
    if(!row.completed_at&&(row.settings_revision!==this.settings.read().revision||!this.settings.ready()))throw new ApiError(409,'SETTINGS_CHANGED','设置刚换过，请重新点一次');
    return {id:row.id,...actor,kind:row.kind,subjectId:row.subject_id,contextHash:row.context_hash,input:row.input_json?JSON.parse(row.input_json):null,resultPath:row.result_path,settingsRevision:row.settings_revision,expiresAt:row.expires_at,cursor:0,...(row.completed_at?{cached:JSON.parse(row.result_json)}:{})};
  }
  private ownedJob(actor:AiActor,id:string){
    const row=this.db.prepare('SELECT j.*,o.user_id,o.device_id,o.completed_at AS operation_completed,o.settings_revision FROM native_ai_jobs j JOIN native_ai_operations o ON o.id=j.operation_id WHERE j.id=? AND o.user_id=? AND o.device_id=?').get(id,actor.userId,actor.deviceId) as any;
    if(!row)throw new ApiError(404,'AI_JOB_NOT_FOUND','这次请求没找到，请重新点一次');
    if(row.expires_at<=this.now())throw new ApiError(410,'AI_JOB_EXPIRED','这次请求过期了，请重新点一次');
    return row;
  }
  claim(actor:AiActor,id:string,requestHash:string){
    return this.db.transaction(()=>{
      const row=this.ownedJob(actor,id);
      if(row.request_hash!==requestHash)throw new ApiError(409,'AI_REQUEST_CHANGED','这次请求的内容变了，请重新点一次');
      if(row.settings_revision!==this.settings.read().revision||!this.settings.ready())throw new ApiError(409,'SETTINGS_CHANGED','设置刚换过，请重新点一次');
      const changed=this.db.prepare("UPDATE native_ai_jobs SET status='claimed',claimed_at=? WHERE id=? AND status='pending'").run(this.now(),id);
      if(!changed.changes)throw new ApiError(409,'AI_JOB_CLAIMED','这次请求已经处理过，请勿重复发送');
      return {jobId:id,request:JSON.parse(row.request_json) as AiModelRequest,requestHash:row.request_hash,settingsRevision:row.settings_revision,expiresAt:row.expires_at};
    })();
  }
  private redact(value:unknown){
    let json=JSON.stringify(value);if(typeof json!=='string'||Buffer.byteLength(json,'utf8')>2*1024*1024)throw new ApiError(413,'AI_RESULT_TOO_LARGE','这次返回的内容太多了，请再试一次');
    const stored=this.settings.read();
    for(const [set,field] of [[!!stored.key,'key'],[!!stored.sph.token,'sph']] as const){
      if(!set)continue;const secret=this.settings.secret(field);
      for(const text of new Set([secret,JSON.stringify(secret).slice(1,-1)]))if(text.length>=8)json=json.split(text).join('[已隐藏]');
    }
    return json;
  }
  acceptResult(actor:AiActor,id:string,raw:unknown,errorCode?:string,expected?:{kind:string;subjectId:string}):NativeAiOperation {
    const row=this.ownedJob(actor,id),op=this.operation(actor,row.operation_id);
    if(expected&&(op.kind!==expected.kind||op.subjectId!==expected.subjectId))throw new ApiError(404,'AI_JOB_NOT_FOUND','这次请求没找到');
    const code=errorCode?(Object.hasOwn(nativeAiMessages,errorCode)?errorCode:'AI_UNAVAILABLE'):'';
    const json=code?JSON.stringify({error:code}):this.redact(raw),rawHash=hash(JSON.parse(json));
    if(row.raw_hash){if(row.raw_hash!==rawHash)throw new ApiError(409,'AI_RESULT_CONFLICT','同一次请求的结果不能改');return op;}
    if(row.status!=='claimed')throw new ApiError(409,'AI_JOB_NOT_CLAIMED','请先在好麦里完成这次请求');
    this.db.prepare("UPDATE native_ai_jobs SET status='returned',raw_json=?,raw_hash=?,error_code=? WHERE id=? AND status='claimed'").run(code?null:json,rawHash,code,id);
    return op;
  }
  complete(op:NativeAiOperation,result:unknown){
    const json=JSON.stringify(result);
    this.db.transaction(()=>{
      this.db.prepare('UPDATE native_ai_operations SET completed_at=?,result_json=?,input_json=\'\' WHERE id=? AND completed_at IS NULL').run(this.now(),json,op.id);
      this.db.prepare("UPDATE native_ai_jobs SET request_json='',raw_json=NULL,status='consumed' WHERE operation_id=?").run(op.id);
    })();
    return result;
  }
  discard(op:NativeAiOperation){
    this.db.transaction(()=>{
      const jobs=this.db.prepare('SELECT * FROM native_ai_jobs WHERE operation_id=? AND finished_at IS NULL').all(op.id) as any[];
      for(const job of jobs)this.settings.finish(job.usage_id,this.now()-job.created_at,false);
      this.db.prepare('DELETE FROM native_ai_operations WHERE id=?').run(op.id);
    })();
  }
  private finishJob(job:any,ok:boolean){
    const changed=this.db.prepare('UPDATE native_ai_jobs SET finished_at=?,status=? WHERE id=? AND finished_at IS NULL').run(this.now(),ok?'parsed':'failed',job.id);
    if(changed.changes)this.settings.finish(job.usage_id,this.now()-(job.claimed_at??job.created_at),ok);
    return changed.changes>0;
  }
  private job(op:NativeAiOperation,step:number,attempt:number,action:string,request:AiModelRequest){
    const requestHash=hash(request);
    let job=this.db.prepare('SELECT * FROM native_ai_jobs WHERE operation_id=? AND step=? AND attempt=?').get(op.id,step,attempt) as any;
    if(job){if(job.request_hash!==requestHash)throw new ApiError(409,'AI_REQUEST_CHANGED','这次请求的内容变了，请重新点一次');return job;}
    this.db.transaction(()=>{
      const id=randomUUID(),usage=this.settings.reserve(op.userId,action,request.model,op.kind==='benchmark-background');
      this.db.prepare("INSERT INTO native_ai_jobs(id,operation_id,step,attempt,action,model,request_hash,request_json,usage_id,status,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?)")
        .run(id,op.id,step,attempt,action,request.model,requestHash,JSON.stringify(request),usage,this.now(),op.expiresAt);
      job=this.db.prepare('SELECT * FROM native_ai_jobs WHERE id=?').get(id);
    })();return job;
  }
  async chatContent<T>(op:NativeAiOperation,action:string,messages:unknown[],parse:(content:string)=>T,options?:{maxAttempts?:number}):Promise<T>{
    if(op.expiresAt<=this.now())throw new ApiError(410,'AI_JOB_EXPIRED','这次请求过期了，请重新点一次');
    if(op.settingsRevision!==this.settings.read().revision)throw new ApiError(409,'SETTINGS_CHANGED','设置刚换过，请重新点一次');
    const step=op.cursor++;if(step>=8)throw new ApiError(400,'AI_STEP_LIMIT','这次要做的事太多了，请分开再试');
    const maxAttempts=options?.maxAttempts??2;
    // 11-10 real test: a 逐句仿写 draft that broke a rule was retried with only "format wrong", so the second draft
    // broke it again. A hint from the last reply says what to fix; it comes from stored replies, so replay repeats it.
    let hint:string|undefined;
    for(let attempt=0;attempt<maxAttempts;attempt++){
      const retry=attempt?[{role:'user',content:hint?'刚才那版没通过检查：'+hint+'。其余照原来的要求，严格只输出 JSON。':'刚才格式不对，请严格按要求只输出 JSON。'}]:[];
      const request:AiModelRequest={model:this.settings.read().model,messages:[...messages,...retry],stream:false};
      if(Buffer.byteLength(JSON.stringify(request),'utf8')>32*1024*1024)throw new ApiError(413,'AI_INPUT_TOO_LARGE','这次给的内容太多了，请分开再试');
      const job=this.job(op,step,attempt,action,request);
      if(job.error_code){this.finishJob(job,false);throw nativeAiFailure(job.error_code);}
      if(!job.raw_json){
        if(job.status==='claimed')throw new ApiError(409,'AI_JOB_RUNNING','这次正在处理，请稍等');
        throw new NativeModelRequired({jobId:job.id,request,requestHash:job.request_hash,expiresAt:job.expires_at,resultPath:op.resultPath});
      }
      let result:T;
      try{
        const raw=JSON.parse(job.raw_json),content=raw?.choices?.[0]?.message?.content;
        if(typeof content!=='string'||content.length>100000)throw Error('format');
        result=parse(content.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
      }catch(e){
        hint=e instanceof AiRetryHint?e.message.slice(0,1000):undefined;
        // Logged once, when the reply is first turned down (replays re-read it). The reason only, never the reply.
        if(this.finishJob(job,false))console.warn(JSON.stringify({msg:'native ai reply rejected',action,attempt,reason:e instanceof AiRetryHint?'rule: '+hint:e instanceof SyntaxError?'not json':'format: '+String((e as any)?.message||'').slice(0,300)}));
        if(attempt===maxAttempts-1)throw new ApiError(502,'AI_FORMAT','这次没写出来，再点一次');continue;}
      this.finishJob(job,true);return result;
    }
    throw new ApiError(502,'AI_FORMAT','这次没写出来，再点一次');
  }
  async chat<T>(op:NativeAiOperation,action:string,messages:unknown[],parse:(value:any)=>T,options?:{maxAttempts?:number}){return this.chatContent(op,action,messages,content=>parse(JSON.parse(content)),options);}
  async completeJson(op:NativeAiOperation,messages:unknown[]){return this.chatContent(op,'混剪排句',messages,content=>{JSON.parse(content);return {raw:content,modelName:this.settings.read().model};});}

  reserveUsage(actor:AiActor,id:string,kind:'transcribe'|'sph'|'test-model'|'test-sph',input:{duration?:number;bytes?:number}={}){
    this.purge();
    const signature=hash({kind,...input}),r=this.settings.read(),revision=kind==='sph'||kind==='test-sph'?r.sph.revision:r.revision;
    const model=kind==='transcribe'?r.transcribeModel:kind==='test-model'?r.model:'';
    return this.db.transaction(()=>{
      const old=this.db.prepare('SELECT * FROM native_ai_usage_receipts WHERE id=?').get(id) as any;
      if(old){if(old.user_id!==actor.userId||old.device_id!==actor.deviceId||old.input_hash!==signature)throw new ApiError(409,'AI_USAGE_CONFLICT','同一次用量编号不能改内容');throw new ApiError(409,'AI_USAGE_RESERVED','这次请求已经处理过，请勿重复发送');}
      if(kind==='transcribe'&&!this.settings.ready())throw new ApiError(503,'AI_NOT_READY','听写还没准备好，请找管理员');
      if((kind==='sph'||kind==='test-sph')&&!r.sph.token)throw new ApiError(503,'SPH_UNAVAILABLE','视频号这条暂时拿不到，过一会儿再试');
      if(kind==='test-model'&&!r.key)throw new ApiError(503,'AI_NOT_CONFIGURED','先贴钥匙');
      const usage=kind==='transcribe'||kind==='test-model'?this.settings.reserve(actor.userId,kind==='transcribe'?'听写':'试一下',model):null;
      if(kind==='sph')this.db.prepare('INSERT INTO sph_usage(id,user_id,started_at) VALUES(?,?,?)').run(id,actor.userId,this.now());
      const expiresAt=this.now()+TTL;
      this.db.prepare('INSERT INTO native_ai_usage_receipts(id,user_id,device_id,kind,model,settings_revision,input_hash,duration,bytes,usage_id,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id,actor.userId,actor.deviceId,kind,model,revision,signature,input.duration||0,input.bytes||0,usage,this.now(),expiresAt);
      return {id,kind,model,settingsRevision:revision,expiresAt,request:kind==='transcribe'?{model,language:'zh',response_format:'verbose_json',prompt:TRANSCRIBE}:kind==='test-model'?{model,messages:[{role:'user',content:'只回复一个字：好'}],max_tokens:8,stream:false}:{}};
    })();
  }
  usage(actor:AiActor,id:string){
    const row=this.db.prepare('SELECT * FROM native_ai_usage_receipts WHERE id=? AND user_id=? AND device_id=?').get(id,actor.userId,actor.deviceId) as any;
    if(!row)throw new ApiError(404,'AI_USAGE_NOT_FOUND','这次用量编号没找到');return row;
  }
  completeUsage(actor:AiActor,id:string,result:{ok:boolean;ms:number;errorCode?:string}){
    const row=this.usage(actor,id),code=result.ok?'':Object.hasOwn(nativeAiMessages,result.errorCode||'')?result.errorCode!:'AI_UNAVAILABLE';
    const ms=Math.min(10*60*1000,Math.max(0,Math.round(result.ms))),signature=hash({ok:result.ok,ms,errorCode:code});
    if(row.receipt_hash){if(row.receipt_hash!==signature)throw new ApiError(409,'AI_USAGE_CONFLICT','同一次用量结果不能改');return {ok:!!row.success,ms:row.elapsed_ms,message:row.success?`通了 · ${(row.elapsed_ms/1000).toFixed(1)} 秒`:nativeAiMessages[row.error_code]||nativeAiMessages.AI_UNAVAILABLE};}
    const r=this.settings.read(),isTest=row.kind==='test-model'||row.kind==='test-sph';
    if(isTest&&row.expires_at<=this.now())throw new ApiError(410,'AI_JOB_EXPIRED','这次请求过期了，请重新点一次');
    if(isTest&&(row.kind==='test-model'?r.revision:r.sph.revision)!==row.settings_revision)throw new ApiError(409,'SETTINGS_CHANGED','设置刚换过，请再试一下');
    this.db.transaction(()=>{
      this.db.prepare('UPDATE native_ai_usage_receipts SET completed_at=?,receipt_hash=?,success=?,elapsed_ms=?,error_code=? WHERE id=? AND completed_at IS NULL').run(this.now(),signature,result.ok?1:0,ms,code,id);
      if(row.usage_id)this.settings.finish(row.usage_id,ms,result.ok);
      if(row.kind==='sph')this.db.prepare('UPDATE sph_usage SET elapsed_ms=?,success=? WHERE id=?').run(ms,result.ok?1:0,id);
      if(isTest)this.settings.tested(row.kind==='test-model'?'model':'sph',row.settings_revision,result.ok,ms);
    })();
    return {ok:result.ok,ms,message:result.ok?`通了 · ${(ms/1000).toFixed(1)} 秒`:nativeAiMessages[code]};
  }
}

// A module supplies its own context hash, original business input and result
// endpoint. Both chat and future remix workflows use the same one-use jobs.
export async function runNativeAiAction<T>(jobs:NativeAiJobs,actor:AiActor,options:{
  kind:string;subjectId:string;contextHash:string;input:unknown;resultPath:string;
  result?:{jobId:string;raw?:unknown;error?:{code:string}};
},work:(operation:NativeAiOperation)=>Promise<T>):Promise<T|{needModel:NeedModel}>{
  const result=options.result;
  const operation=result?jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:options.kind,subjectId:options.subjectId}):jobs.begin(actor,options.kind,options.subjectId,options.contextHash,options.input,options.resultPath);
  if(operation.cached!==undefined)return operation.cached;
  if(operation.contextHash!==options.contextHash){jobs.discard(operation);throw new ApiError(409,'AI_CONTEXT_CHANGED','内容刚变过，请重新点一次');}
  try{const value=await work(operation);jobs.complete(operation,value);return value;}
  catch(e){if(e instanceof NativeModelRequired)return {needModel:e.needModel};jobs.discard(operation);throw e;}
}
