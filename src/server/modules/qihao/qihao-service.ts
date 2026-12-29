import {randomUUID} from 'node:crypto';
import {ApiError,type UserRow} from '../../auth/auth.js';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {shareLinks} from '../../../shared/extract.js';
import {qihaoPreviewQuality} from '../../../shared/core/qihao.js';
import {scopedTalent,planQihao,invalidateQihaoStock} from './qihao-domain.js';
import {qihaoCoverKey} from './qihao-covers.js';
import {signCos} from '../video/video-preview-storage.js';
import {createQihaoSourcesRepository,type QihaoSourcesRepository,type UploadRow} from './qihao-repository.js';
import type {EntriesInput,ProofInput,SourceItems} from './qihao-schema.js';

export type {UploadRow};

const repositories=new WeakMap<LedgerDatabase,QihaoSourcesRepository>();
function repository(db:LedgerDatabase){
  let repo=repositories.get(db);
  if(!repo){repo=createQihaoSourcesRepository(db);repositories.set(db,repo);}
  return repo;
}

export const missingQihaoSource=()=>new ApiError(404,'QIHAO_SOURCE','找不到这条起号片源');
export const requireQihaoStorage=(storage:VideoStorage|undefined)=>{
  if(!storage)throw new ApiError(503,'QIHAO_STORAGE','片库存储暂不可用');
  return storage;
};

export const qihaoSourceRow=(db:LedgerDatabase,id:string)=>repository(db).row(id);

/** Only the person who added the source may drive it, and only inside their own group's talent scope. */
export function ownedQihaoSource(db:LedgerDatabase,actor:UserRow,at:number,id:string){
  const source=qihaoSourceRow(db,id);
  if(!source||source.added_by!==actor.id||source.demo!==actor.demo)throw missingQihaoSource();
  scopedTalent(db,actor,at,source.group_id,source.talent_id);
  return source;
}

export function qihaoSourceItems(items:SourceItems,douyinEnabled:boolean){
  return items.map(item=>{
    let link='';
    if('url' in item){
      const parsed=shareLinks(item.url)[0];
      if(!parsed||parsed.platform!==item.platform)throw new ApiError(400,'QIHAO_LINK','请粘贴抖音或视频号的分享链接');
      const url=new URL(parsed.url),id=url.searchParams.get('id');
      url.search='';
      if(url.hostname==='channels.weixin.qq.com'&&id&&/^[a-zA-Z0-9_-]{1,200}$/.test(id))url.searchParams.set('id',id);
      link=url.toString();
    }
    const blocked=item.platform==='douyin'&&!douyinEnabled;
    return {id:randomUUID(),platform:item.platform,url:link,title:'title' in item?item.title:link,blocked};
  });
}

/** Records the downloaded proof and drops the previous copy of the same source. Returns true when the new row is a duplicate. */
export function prepareQihaoSource(db:LedgerDatabase,source:UploadRow,input:ProofInput,keys:{video:string;cover:string},at:number){
  const repo=repository(db);
  return db.transaction(()=>{
    const existing=repo.existingDedup(source,input.dedupKey);
    if(existing){
      if(existing.status==='ready'||existing.status==='downloading'&&at-existing.updated_at<24*60*60_000){
        repo.remove(source.id);
        return true;
      }
      repo.clearDedupKey(existing.id);
    }
    repo.saveProof(source,input,keys,at,qihaoPreviewQuality(input)?'':'画质不够，不排');
    return false;
  }).immediate();
}

/* ---------- 路由用例 ---------- */

export function createQihaoSources(db:LedgerDatabase,actor:UserRow,at:number,input:EntriesInput,douyinEnabled:boolean){
  scopedTalent(db,actor,at,input.groupId,input.talentId);
  const items=qihaoSourceItems(input.items,douyinEnabled),repo=repository(db);
  db.transaction(()=>{
    for(const item of items)repo.insert({id:item.id,groupId:input.groupId,talentId:input.talentId,demo:actor.demo,
      platform:item.platform,url:item.url,title:item.title,addedBy:actor.id,at,status:item.blocked?'failed':'downloading',
      reason:item.blocked?'抖音原片水印还在核验，暂未开放':''});
  }).immediate();
  invalidateQihaoStock(db,new Set([input.groupId]));
  return {items:items.map(({id,blocked})=>({id,blocked}))};
}

export function prepareQihaoSourceUpload(db:LedgerDatabase,actor:UserRow,now:()=>number,id:string,input:ProofInput,
  storage:VideoStorage|undefined,douyinEnabled:boolean){
  const source=ownedQihaoSource(db,actor,now(),id),at=now();
  if(source.status!=='downloading'||source.dedup_key||source.platform==='douyin'&&!douyinEnabled)throw missingQihaoSource();
  const config=requireQihaoStorage(storage),base='qihao-sources/'+source.id;
  const keys={video:base+'.mp4',cover:qihaoCoverKey(source.id)};
  const duplicate=prepareQihaoSource(db,source,input,keys,at);
  if(duplicate)return {duplicate:true};
  const put=(key:string,bytes:number,mime:string)=>signCos(config,'PUT',key,at,bytes,mime,undefined,undefined,{}, {'x-cos-forbid-overwrite':'true'});
  return {video:put(keys.video,input.videoBytes,'video/mp4'),cover:put(keys.cover,input.coverBytes,'image/jpeg')};
}

export async function finishQihaoSource(db:LedgerDatabase,actor:UserRow,now:()=>number,id:string,storage:VideoStorage|undefined){
  const source=ownedQihaoSource(db,actor,now(),id),config=requireQihaoStorage(storage);
  if(source.status==='ready')return {ok:true};
  if(source.status!=='downloading'||!source.dedup_key||!source.cover_key)throw missingQihaoSource();
  async function verify(key:string,bytes:number,mime:string){
    const response=await fetch(signCos(config,'HEAD',key,now()).url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok||Number(response.headers.get('content-length'))!==bytes||response.headers.get('content-type')?.split(';')[0]!==mime)
      throw new ApiError(409,'QIHAO_UPLOAD','片源文件还没传完整，请重新加片');
  }
  await verify(source.cover_key,source.cover_bytes,'image/jpeg');
  if(source.object_key)await verify(source.object_key,source.video_bytes,'video/mp4');
  const repo=repository(db);
  db.transaction(()=>{
    if(repo.markReady(source.id,now()))planQihao(db,now(),new Set([source.group_id]));
  }).immediate();
  return {ok:true};
}

export function failQihaoSource(db:LedgerDatabase,actor:UserRow,now:()=>number,id:string,reason:string){
  const source=ownedQihaoSource(db,actor,now(),id);
  repository(db).markFailed(source.id,reason,now());
  return {ok:true};
}

export async function qihaoSourceCover(db:LedgerDatabase,actor:UserRow,now:()=>number,id:string,storage:VideoStorage|undefined,
  reader:(storage:VideoStorage,id:string,key:string,bytes:number)=>Promise<Buffer>){
  const source=qihaoSourceRow(db,id);
  if(!source||source.demo!==actor.demo||source.status!=='ready'||!source.cover_key)throw missingQihaoSource();
  scopedTalent(db,actor,now(),source.group_id,source.talent_id);
  return reader(requireQihaoStorage(storage),source.id,source.cover_key,source.cover_bytes);
}