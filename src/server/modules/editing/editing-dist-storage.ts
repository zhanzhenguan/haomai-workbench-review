import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ApiError,DAY} from '../../auth/auth.js';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {packName,versionName,type EditingGroup} from './editing-dist-config.js';
import type {EditingPackName,EditingRelease} from '../../../shared/editing/editing-dist-ui.js';
import {signCos} from '../video/video-preview-storage.js';
import {chargeEditingBudget} from './editing-dist-budget.js';
import {disjointEditingPaths,maxPackBytes,verifyEditingPack,windowsPath} from './editing-dist-archive.js';
import {inspectContent,privatePath} from '../../../shared/editing/editing-dist-credentials.mjs';
import {Readable} from 'node:stream';

export const downloadLifetime=6*3600_000;
export const logLimit=20*1024*1024;
const packageLimit=maxPackBytes;
const ruleLimit=20*1024*1024;
const objectRoot='editing-dist';
const sha256=z.string().regex(/^[a-f0-9]{64}$/);
const groupId=z.string().min(1).max(200);
const relativePath=z.string().min(1).max(512).refine(path=>windowsPath(path)&&!privatePath(path));
const uploadFile=(max:number)=>z.object({bytes:z.number().int().positive().max(max),sha256});
const distinctPaths=(files:{path:string}[])=>disjointEditingPaths(files.map(file=>file.path));
const manifestEntry=z.union([
  z.object({path:relativePath,sha256,size:z.number().int().nonnegative().max(packageLimit)}).strict(),
  z.object({path:relativePath,writable:z.literal(true),sha256:z.null(),size:z.null()}).strict(),
]);
const manifest=z.array(manifestEntry).min(1).max(20_000).refine(distinctPaths).refine(files=>{
  const paths=new Set(files.map(file=>file.path.toLowerCase()));
  return files.every(file=>{
    const path=file.path.toLowerCase();
    if(path==='manifest.json'||path.startsWith('manifest.json/')||path.startsWith('version/')||
      path==='version'&&'writable' in file)return false;
    for(let i=path.indexOf('/');i>=0;i=path.indexOf('/',i+1)){
      if(paths.has(path.slice(0,i)))return false;
    }
    return true;
  });
});
const manifestV05=z.object({restartWindows:z.boolean(),files:manifest}).strict();
const rulePath=relativePath.refine(path=>!/^styles$/i.test(path)&&!/^(?:styles\/(?:styles\.json|assets)|sync\.json|delivery\.json)(?:\/|$)/i.test(path));
const ruleFiles=z.array(z.object({path:rulePath,sha256,bytes:z.number().int().nonnegative().max(ruleLimit)}).strict())
  .min(1).max(100).refine(distinctPaths);
export const preparePackInput=uploadFile(packageLimit).extend({
  pack:packName,version:versionName,manifest:z.union([manifest,manifestV05]),restartWindows:z.boolean().optional(),
}).strict().refine(input=>Array.isArray(input.manifest)||input.restartWindows===undefined||input.restartWindows===input.manifest.restartWindows)
  .transform(input=>Array.isArray(input.manifest)?{...input,manifest:input.manifest}:
    {...input,manifest:input.manifest.files,restartWindows:input.manifest.restartWindows})
  .refine(input=>input.manifest.every(entry=>!('writable' in entry)||input.pack==='v5'&&entry.path==='cache'))
  .refine(input=>input.manifest.reduce((sum,entry)=>sum+(entry.size??0),0)<=packageLimit);
export const prepareRulesInput=z.object({
  groupId:groupId.nullish(),version:z.number().int().positive().optional(),files:ruleFiles,
}).strict();
export const prepareLogInput=uploadFile(logLimit).extend({eventId:z.uuid().transform(id=>id.toLowerCase())}).strict();

export type UploadActor={demo:number;owner:string;by:string};
type UploadInput=
  | ({kind:'pack'}&z.infer<typeof preparePackInput>)
  | ({kind:'rules'}&z.infer<typeof prepareRulesInput>)
  | ({kind:'log';groupId:string}&z.infer<typeof prepareLogInput>);
type UploadKind=UploadInput['kind'];
type UploadRow={id:string;demo:number;owner:string;kind:UploadKind;input_json:string;expires_at:number;result_json:string|null};
type StoredFile={object_key:string;sha256:string;bytes:number};
type LogRow=StoredFile&{id:string;event_id:string;completed_at:number};
type UploadResult={pack:string;version:string}|{version:number}|{uploadId:string;eventId:string};

const fileMime=(kind:UploadKind)=>kind==='rules'?'application/octet-stream':'application/zip';
const filesFor=(input:UploadInput)=>input.kind==='rules'?input.files:[input];
const stageKey=(id:string,index:number)=>`${objectRoot}/staging/${id}/${index}`;
const finalizedKey=(kind:UploadKind,demo:number,index:number)=>
  `${objectRoot}/${demo}/${kind}/${randomUUID()}/${index}${kind==='rules'?'':'.zip'}`;
const uploadMissing=()=>new ApiError(404,'EDITING_UPLOAD_MISSING','找不到这次上传');
const uploadInvalid=()=>new ApiError(400,'EDITING_UPLOAD_INVALID','文件没传完整，或大小、校验值不对');
const versionConflict=()=>new ApiError(409,'EDITING_VERSION_EXISTS','这个版本已经发布或版本已变，请重新读取');
const storageFailed=()=>new ApiError(503,'EDITING_STORAGE_FAILED','文件暂时存不上，请重试');
const unavailable=()=>new ApiError(503,'EDITING_STORAGE_DISABLED','剪辑分发文件存储还没开');
const uploadsBusy=()=>new ApiError(429,'EDITING_UPLOAD_BUSY','剪辑文件正在核对，请稍后再试');
const validKey=(key:string)=>/^editing-dist\/[01]\/(?:pack|rules|log)\/[a-f\d-]{36}\/\d{1,3}(?:\.zip)?$/u.test(key);

export const signedEditingDownload=(storage:VideoStorage|undefined,key:string,at:number)=>{
  if(!storage)throw unavailable();
  if(!validKey(key))throw storageFailed();
  return signCos(storage,'GET',key,at,undefined,undefined,undefined,at+downloadLifetime).url;
};

function nextRulesVersion(db:LedgerDatabase,demo:number){
  return (db.prepare('SELECT coalesce(max(version),0)+1 next FROM editing_dist_rule_releases WHERE demo=?')
    .get(demo) as {next:number}).next;
}

function checkUploadTarget(db:LedgerDatabase,actor:UploadActor,input:UploadInput){
  if(input.kind==='pack'){
    const pack=db.prepare('SELECT 1 FROM editing_dist_packs WHERE demo=? AND name=? AND version=?').get(actor.demo,input.pack,input.version);
    if(pack)throw versionConflict();
  }else if(input.kind==='rules'){
    if(input.groupId&&!db.prepare('SELECT 1 FROM groups WHERE demo=? AND id=?').get(actor.demo,input.groupId))
      throw new ApiError(404,'EDITING_GROUP_MISSING','找不到这个组');
    if(input.version!==undefined&&input.version!==nextRulesVersion(db,actor.demo))throw versionConflict();
    const relevant=db.prepare(`SELECT DISTINCT f.path FROM editing_dist_rules f
      JOIN editing_dist_rule_releases r ON f.demo=r.demo AND f.version=r.version
      WHERE f.demo=? AND (r.group_id IS NULL OR r.group_id=? OR ? IS NULL)`)
      .all(actor.demo,input.groupId??null,input.groupId??null) as {path:string}[];
    const canonical=(path:string)=>path.normalize('NFC').toLowerCase();
    for(const file of input.files){
      const name=canonical(file.path);
      if(relevant.some(old=>{
        const path=canonical(old.path);
        return path.startsWith(name+'/')||name.startsWith(path+'/')||name===path&&
          old.path.toLowerCase()!==file.path.toLowerCase();
      }))throw new ApiError(409,'EDITING_RULE_PATH_CONFLICT','规则文件与已发布的路径冲突');
    }
  }else{
    if(!db.prepare(`SELECT 1 FROM editing_dist_events e JOIN editing_dist_event_ids ids USING(demo,group_id,event_id)
      WHERE e.demo=? AND e.event_id=? AND e.group_id=? AND ids.reporter=?`)
      .get(actor.demo,input.eventId,input.groupId,actor.owner))
      throw new ApiError(404,'EDITING_EVENT_MISSING','找不到这条剪辑上报');
  }
}

export function prepareEditingUpload(db:LedgerDatabase,storage:VideoStorage|undefined,actor:UploadActor,input:UploadInput,at:number){
  if(!storage)throw unavailable();
  const mime=fileMime(input.kind),encoded=JSON.stringify(input);
  const target=input.kind==='log'?JSON.stringify([input.groupId,input.eventId]):null;
  const prepared=db.transaction(()=>{
    checkUploadTarget(db,actor,input);
    if(target){
      if(input.kind!=='log')throw new Error('Expected a log upload');
      const log=readLog(db,actor.demo,input.groupId,input.eventId);
      if(log){
        if(log.sha256!==input.sha256||log.bytes!==input.bytes)
          throw new ApiError(409,'EDITING_LOG_EXISTS','这条上报已经有日志包');
        return {id:log.id,finished:true};
      }
      const prior=db.prepare(`SELECT id,input_json FROM editing_dist_uploads
        WHERE demo=? AND owner=? AND kind='log' AND target=? AND expires_at>? AND result_json IS NULL ORDER BY expires_at DESC LIMIT 1`)
        .get(actor.demo,actor.owner,target,at) as {id:string;input_json:string}|undefined;
      if(prior){
        if(prior.input_json!==encoded)throw new ApiError(409,'EDITING_UPLOAD_PENDING','这条日志已经有待完成上传');
        db.prepare('UPDATE editing_dist_uploads SET expires_at=? WHERE id=?').run(at+DAY,prior.id);
        return {id:prior.id,finished:false};
      }
    }
    const total=filesFor(input).reduce((sum,file)=>sum+file.bytes,0),mib=1024**2;
    if(input.kind==='log'){
      chargeEditingBudget(db,'logs:group:'+input.groupId,at,1,total,100,256*mib);
      chargeEditingBudget(db,'logs:all',at,1,total,500,1024*mib);
    }else{
      chargeEditingBudget(db,'publish:all',at,1,total,24,8*1024*mib);
    }
    const uploadId=randomUUID();
    db.prepare(`INSERT INTO editing_dist_uploads(id,demo,owner,kind,input_json,expires_at,target)
      VALUES(?,?,?,?,?,?,?)`).run(uploadId,actor.demo,actor.owner,input.kind,encoded,at+DAY,target);
    return {id:uploadId,finished:false};
  }).immediate();
  const {id:uploadId,finished}=prepared;
  if(finished)return {uploadId,finished:true as const};
  const signed=filesFor(input).map((file,index)=>signCos(storage,'PUT',stageKey(uploadId,index),at,file.bytes,mime));
  if(input.kind==='rules')return {uploadId,files:input.files.map((file,index)=>({path:file.path,...signed[index],method:'PUT'}))};
  return {uploadId,...signed[0],method:'PUT'};
}

async function deleteObject(storage:VideoStorage,key:string,at:number,deadline?:AbortSignal){
  const timeout=AbortSignal.timeout(15_000);
  const signal=deadline?AbortSignal.any([deadline,timeout]):timeout;
  const response=await fetch(signCos(storage,'DELETE',key,at).url,{method:'DELETE',redirect:'error',signal})
    .catch(()=>null);
  return !!response&&(response.ok||response.status===404);
}

async function copyAndVerify(storage:VideoStorage,source:string,destination:string,file:{bytes:number;sha256:string},now:()=>number,
  input:UploadInput,dataDir:string,deadline:AbortSignal){
  const timeout=(ms:number)=>AbortSignal.any([deadline,AbortSignal.timeout(ms)]);
  const head=await fetch(signCos(storage,'HEAD',source,now()).url,{method:'HEAD',redirect:'error',signal:timeout(20_000)})
    .catch(()=>null);
  if(!head||head.status>=500)throw storageFailed();
  if(!head.ok||Number(head.headers.get('content-length'))!==file.bytes)throw uploadInvalid();

  // Signed uploads can be replayed until expiry. Verify the server-only copy before making it visible.
  const copy=signCos(storage,'PUT',destination,now(),0,'application/octet-stream',undefined,undefined,{},{
    'x-cos-copy-source':new URL(storage.cosOrigin).host+'/'+source,
  });
  const result=await fetch(copy.url,{method:'PUT',headers:copy.headers,body:'',redirect:'error',signal:timeout(120_000)})
    .catch(()=>null);
  if(!result?.ok||!/<CopyObjectResult(?:[\s>])/.test(await result.text().catch(()=>'')))throw storageFailed();
  const signal=timeout(360_000);
  const response=await fetch(signCos(storage,'GET',destination,now()).url,{redirect:'error',signal})
    .catch(()=>null);
  if(!response?.ok||!response.body)throw storageFailed();
  if(input.kind==='pack'){
    try{await verifyEditingPack(response,input,dataDir,signal);}
    catch(error){if(error instanceof ApiError)throw error;throw storageFailed();}
    finally{await response.body.cancel().catch(()=>{});}
    return;
  }
  const hash=createHash('sha256');
  let size=0;
  try{
    const body=Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>);
    async function* checked(){
      for await(const chunk of body as AsyncIterable<Buffer>){
        size+=chunk.length;
        if(size>file.bytes)throw uploadInvalid();
        hash.update(chunk);
        yield chunk;
      }
    }
    const stream=checked();
    if(input.kind==='rules'){
      if(await inspectContent(stream))throw new ApiError(400,'EDITING_CREDENTIAL_FILE','检测到疑似本机凭据，文件不能发布');
    }else for await(const _chunk of stream){ /* Hash the opaque log archive. */ }
  }catch(error){
    if(error instanceof ApiError)throw error;
    throw storageFailed();
  }finally{
    await response.body.cancel().catch(()=>{});
  }
  if(size!==file.bytes||hash.digest('hex')!==file.sha256)throw uploadInvalid();
}

function registerUpload(db:LedgerDatabase,actor:UploadActor,input:UploadInput,id:string,keys:string[],at:number):UploadResult {
  if(input.kind==='pack'){
    const manifest={files:input.manifest,restartWindows:input.restartWindows};
    db.prepare('INSERT INTO editing_dist_packs VALUES(?,?,?,?,?,?,?,?,?)')
      .run(actor.demo,input.pack,input.version,keys[0],input.sha256,input.bytes,JSON.stringify(manifest),at,actor.by);
    return {pack:input.pack,version:input.version};
  }
  if(input.kind==='log'){
    db.prepare('INSERT INTO editing_dist_logs VALUES(?,?,?,?,?,?,?,?)')
      .run(id,actor.demo,input.eventId,input.groupId,keys[0],input.sha256,input.bytes,at);
    return {uploadId:id,eventId:input.eventId};
  }
  const version=nextRulesVersion(db,actor.demo);
  db.prepare('INSERT INTO editing_dist_rule_releases VALUES(?,?,?,?,?)').run(actor.demo,version,input.groupId??null,at,actor.by);
  const insert=db.prepare('INSERT INTO editing_dist_rules VALUES(?,?,?,?,?,?)');
  input.files.forEach((file,index)=>insert.run(actor.demo,version,file.path,keys[index],file.sha256,file.bytes));
  return {version};
}

const finishing=new WeakMap<LedgerDatabase,Map<string,{kind:UploadKind;result:Promise<UploadResult>}>>();

export async function finishEditingUpload(db:LedgerDatabase,storage:VideoStorage|undefined,actor:UploadActor,
  id:string,kind:UploadKind,now:()=>number,dataDir:string,groupId?:string){
  if(!storage)throw unavailable();
  const lookup=()=>{
    const row=db.prepare('SELECT * FROM editing_dist_uploads WHERE id=? AND demo=? AND owner=? AND kind=?')
      .get(id,actor.demo,actor.owner,kind) as UploadRow|undefined;
    if(!row)throw uploadMissing();
    const input=JSON.parse(row.input_json) as UploadInput;
    if(input.kind==='log'&&input.groupId!==groupId)throw uploadMissing();
    return {row,input};
  };
  const {row,input}=lookup();
  if(row.result_json)return JSON.parse(row.result_json) as UploadResult;
  if(row.expires_at<=now())throw uploadMissing();
  checkUploadTarget(db,actor,input);
  const running=finishing.get(db)??new Map();
  finishing.set(db,running);
  const existing=running.get(id);
  if(existing)return existing.result;
  if(running.size>=4||kind==='pack'&&[...running.values()].some(upload=>upload.kind==='pack'))throw uploadsBusy();
  const result=finish();
  running.set(id,{kind,result});
  try{return await result;}finally{running.delete(id);}

  async function finish(){
    const keys:string[]=[];
    const deadline=AbortSignal.timeout(360_000);
    const retain=db.prepare('INSERT INTO editing_dist_upload_garbage VALUES(?,?)');
    const release=db.prepare('DELETE FROM editing_dist_upload_garbage WHERE object_key=?');
    let stored=false;
    try{
      for(const [index,file] of filesFor(input).entries()){
        const key=finalizedKey(kind,actor.demo,index);
        keys.push(key);
        retain.run(key,now());
        await copyAndVerify(storage!,stageKey(id,index),key,file,now,input,dataDir,deadline);
      }
      const completed=db.transaction(()=>{
        const latest=lookup().row;
        if(latest.result_json)return {result:JSON.parse(latest.result_json) as UploadResult,stored:false};
        if(latest.expires_at<=now())throw uploadMissing();
        checkUploadTarget(db,actor,input);
        if(input.kind==='log'&&readLog(db,actor.demo,input.groupId,input.eventId))
          throw new ApiError(409,'EDITING_LOG_EXISTS','这条上报已经有日志包');
        const result=registerUpload(db,actor,input,id,keys,now());
        db.prepare('UPDATE editing_dist_uploads SET result_json=? WHERE id=?').run(JSON.stringify(result),id);
        for(const key of keys)release.run(key);
        return {result,stored:true};
      }).immediate();
      stored=completed.stored;
      return completed.result;
    }finally{
      if(!stored)await Promise.all(keys.map(async key=>{
        if(await deleteObject(storage!,key,now()))release.run(key);
      }));
    }
  }
}

export function statePacks(db:LedgerDatabase,storage:VideoStorage|undefined,groupId:string,at:number){
  const rows=db.prepare(`SELECT p.* FROM editing_dist_targets t JOIN editing_dist_packs p
    ON p.demo=t.demo AND p.name=t.name AND p.version=t.version WHERE t.group_id=? ORDER BY p.name`)
    .all(groupId) as (StoredFile&{name:string;version:string;manifest_json:string})[];
  return Object.fromEntries(rows.map(row=>{
    const {files,restartWindows}=JSON.parse(row.manifest_json) as {files:z.infer<typeof manifest>;restartWindows?:boolean};
    return [row.name,{version:row.version,url:signedEditingDownload(storage,row.object_key,at),
      sha256:row.sha256,bytes:row.bytes,manifest:files,...(restartWindows===undefined?{}:{restartWindows})}];
  }));
}

export function editingReleases(db:LedgerDatabase,group:EditingGroup,requested:readonly [EditingPackName,string][]):EditingRelease[]{
  const read=db.prepare(`SELECT p.published_at,
    EXISTS(SELECT 1 FROM editing_dist_targets t WHERE t.group_id=@groupId AND t.demo=p.demo AND t.name=p.name AND t.version=p.version)
      AND NOT EXISTS(SELECT 1 FROM editing_dist_targets t WHERE t.group_id<>@groupId AND t.demo=p.demo AND t.name=p.name AND t.version=p.version) own_only
    FROM editing_dist_packs p WHERE p.demo=@demo AND p.name=@pack AND p.version=@version AND (
      EXISTS(SELECT 1 FROM editing_dist_targets t WHERE t.group_id=@groupId AND t.demo=p.demo AND t.name=p.name AND t.version=p.version)
      OR EXISTS(SELECT 1 FROM editing_dist_target_history h
        JOIN json_each(h.after_json) versions ON versions.key=p.name AND versions.value=p.version
        WHERE h.group_id=@groupId)
    )`);
  const result:EditingRelease[]=[];
  for(const [pack,version] of requested){
    const row=read.get({groupId:group.id,demo:group.demo,pack,version}) as {published_at:number;own_only:number}|undefined;
    if(row)result.push({pack,version,publishedAt:new Date(row.published_at).toISOString(),ownGroupOnly:!!row.own_only});
  }
  return result;
}

export function stateRules(db:LedgerDatabase,storage:VideoStorage|undefined,demo:number,groupId:string,at:number){
  const {version}=db.prepare(`SELECT coalesce(max(version),0) version FROM editing_dist_rule_releases
    WHERE demo=? AND (group_id IS NULL OR group_id=?)`).get(demo,groupId) as {version:number};
  const rows=db.prepare(`SELECT path,object_key,sha256,bytes FROM (
    SELECT f.*,row_number() OVER(PARTITION BY lower(f.path) ORDER BY r.group_id IS NOT NULL DESC,r.version DESC) ordinal
    FROM editing_dist_rules f JOIN editing_dist_rule_releases r ON r.demo=f.demo AND r.version=f.version
      WHERE r.demo=? AND (r.group_id IS NULL OR r.group_id=?)
        AND lower(f.path)<>'delivery.json' AND lower(f.path) NOT LIKE 'delivery.json/%'
  ) WHERE ordinal=1 ORDER BY path`).all(demo,groupId) as (StoredFile&{path:string})[];
  return {version,files:rows.map(row=>({path:row.path,sha256:row.sha256,bytes:row.bytes,url:signedEditingDownload(storage,row.object_key,at)}))};
}

export function readLog(db:LedgerDatabase,demo:number,groupId:string,eventId:string){
  return db.prepare('SELECT * FROM editing_dist_logs WHERE demo=? AND group_id=? AND event_id=?').get(demo,groupId,eventId) as LogRow|undefined;
}

export async function pruneEditingUploads(db:LedgerDatabase,storage:VideoStorage|undefined,at:number){
  if(!storage)return 0;
  const deadline=AbortSignal.timeout(30_000);
  const garbage=db.prepare('SELECT object_key FROM editing_dist_upload_garbage WHERE created_at<? ORDER BY created_at LIMIT 100')
    .all(at-60*60_000) as {object_key:string}[];
  const removeGarbage=db.prepare('DELETE FROM editing_dist_upload_garbage WHERE object_key=?');
  for(const {object_key:key} of garbage){
    if(deadline.aborted)break;
    if(validKey(key)&&await deleteObject(storage,key,Date.now(),deadline))removeGarbage.run(key);
  }
  const expired=db.prepare('SELECT id,input_json FROM editing_dist_uploads WHERE expires_at<=? ORDER BY expires_at LIMIT 600')
    .all(at) as {id:string;input_json:string}[];
  const remove=db.prepare('DELETE FROM editing_dist_uploads WHERE id=? AND expires_at<=?');
  let removed=0;
  for(const row of expired){
    if(deadline.aborted)break;
    if(finishing.get(db)?.has(row.id))continue;
    const files=filesFor(JSON.parse(row.input_json) as UploadInput);
    const deleted=await Promise.all(files.map((_,index)=>deleteObject(storage,stageKey(row.id,index),Date.now(),deadline)));
    if(deleted.every(Boolean))removed+=remove.run(row.id,at).changes;
  }
  const oldLogs=db.prepare('SELECT id,object_key FROM editing_dist_logs WHERE completed_at<? ORDER BY completed_at LIMIT 600')
    .all(at-30*DAY) as {id:string;object_key:string}[];
  const removeLog=db.prepare('DELETE FROM editing_dist_logs WHERE id=?');
  for(const log of oldLogs){
    if(deadline.aborted)break;
    if(validKey(log.object_key)&&await deleteObject(storage,log.object_key,Date.now(),deadline))removeLog.run(log.id);
  }
  return removed;
}
