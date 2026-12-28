import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {ApiError} from '../../auth/auth.js';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {signCos} from '../video/video-preview-storage.js';
import {uuid} from '../../../shared/workspace/workspace.js';
import {scopedTalent,planQihao,invalidateQihaoStock} from './qihao.js';
import {coverCache} from '../media/cover-cache.js';
import {qihaoCoverKey,qihaoCoverReader} from './qihao-covers.js';
import {entries,missingQihaoSource,ownedQihaoSource,prepareQihaoSource,proof,requireQihaoStorage,qihaoSourceItems,qihaoSourceRow} from './qihao-sources.js';

export function registerQihaoSources(app:FastifyInstance,db:LedgerDatabase,now:()=>number,
  auth:(req:FastifyRequest)=>Promise<void>,native:(req:FastifyRequest)=>Promise<void>,
  storage:VideoStorage|undefined,douyinEnabled:boolean){
  const smallCover=qihaoCoverReader(db,now);
  const owned=(req:FastifyRequest)=>ownedQihaoSource(db,req.auth!.user,now(),z.object({id:uuid}).parse(req.params).id);
  const store=()=>requireQihaoStorage(storage);
  app.post('/api/qihao/sources',{preHandler:native,bodyLimit:2*1024*1024},async req=>{
    const u=req.auth!.user,at=now(),input=entries.parse(req.body);
    scopedTalent(db,u,at,input.groupId,input.talentId);
    const items=qihaoSourceItems(input.items,douyinEnabled);
    db.transaction(()=>{
      const insert=db.prepare(`INSERT INTO qihao_sources(id,group_id,talent_id,demo,platform,original_url,title,added_by,created_at,updated_at,status,reason)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      for(const item of items)insert.run(item.id,input.groupId,input.talentId,u.demo,item.platform,item.url,item.title,u.id,at,at,
        item.blocked?'failed':'downloading',item.blocked?'抖音原片水印还在核验，暂未开放':'');
    }).immediate();
    invalidateQihaoStock(db,new Set([input.groupId]));
    return {items:items.map(({id,blocked})=>({id,blocked}))};
  });
  app.post('/api/qihao/sources/:id/prepare',{preHandler:native},async req=>{
    const s=owned(req),input=proof.parse(req.body),at=now();
    if(s.status!=='downloading'||s.dedup_key||s.platform==='douyin'&&!douyinEnabled)throw missingQihaoSource();
    const config=store(),base='qihao-sources/'+s.id;
    const keys={video:base+'.mp4',cover:qihaoCoverKey(s.id)};
    const duplicate=prepareQihaoSource(db,s,input,keys,at);
    if(duplicate)return {duplicate:true};
    const put=(key:string,bytes:number,mime:string)=>signCos(config,'PUT',key,at,bytes,mime,undefined,undefined,{}, {'x-cos-forbid-overwrite':'true'});
    return {video:put(keys.video,input.videoBytes,'video/mp4'),cover:put(keys.cover,input.coverBytes,'image/jpeg')};
  });
  app.post('/api/qihao/sources/:id/finish',{preHandler:native},async req=>{
    const s=owned(req),config=store();
    if(s.status==='ready')return {ok:true};
    if(s.status!=='downloading'||!s.dedup_key||!s.cover_key)throw missingQihaoSource();
    async function verify(key:string,bytes:number,mime:string){
      const response=await fetch(signCos(config,'HEAD',key,now()).url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok||Number(response.headers.get('content-length'))!==bytes||response.headers.get('content-type')?.split(';')[0]!==mime)
        throw new ApiError(409,'QIHAO_UPLOAD','片源文件还没传完整，请重新加片');
    }
    await verify(s.cover_key,s.cover_bytes,'image/jpeg');
    if(s.object_key)await verify(s.object_key,s.video_bytes,'video/mp4');
    db.transaction(()=>{
      const result=db.prepare("UPDATE qihao_sources SET status='ready',updated_at=? WHERE id=? AND status='downloading'").run(now(),s.id);
      if(result.changes)planQihao(db,now(),new Set([s.group_id]));
    }).immediate();
    return {ok:true};
  });
  app.post('/api/qihao/sources/:id/fail',{preHandler:native},async req=>{
    const s=owned(req),{reason}=z.object({reason:z.string().trim().min(1).max(300)}).strict().parse(req.body);
    db.prepare("UPDATE qihao_sources SET status='failed',reason=?,updated_at=? WHERE id=? AND status='downloading'").run(reason,now(),s.id);
    return {ok:true};
  });
  app.get('/api/qihao/sources/:id/cover',{preHandler:auth},async(req,reply)=>{
    const s=qihaoSourceRow(db,z.object({id:uuid}).parse(req.params).id),u=req.auth!.user;
    if(!s||s.demo!==u.demo||s.status!=='ready'||!s.cover_key)throw missingQihaoSource();
    scopedTalent(db,u,now(),s.group_id,s.talent_id);
    const cover=await smallCover(store(),s.id,s.cover_key,s.cover_bytes);
    return coverCache(reply,'private, max-age=300').type('image/jpeg').send(cover);
  });
}