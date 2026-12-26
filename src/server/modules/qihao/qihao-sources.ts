import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {ApiError} from '../../auth/auth.js';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {signCos} from '../video/video-preview-storage.js';
import {uuid} from '../../../shared/workspace/workspace.js';
import {shareLinks} from '../../../shared/extract.js';
import {QIHAO_COVER_MAX_BYTES,qihaoPreviewQuality} from '../../../shared/core/qihao.js';
import {scopedTalent,planQihao,invalidateQihaoStock} from './qihao.js';
import {coverCache} from '../media/cover-cache.js';
import {qihaoCoverKey,qihaoCoverReader} from './qihao-covers.js';

const context=z.object({groupId:z.string().min(1).max(100),talentId:uuid});
const entries=context.extend({items:z.array(z.discriminatedUnion('platform',[
  z.object({platform:z.enum(['douyin','wechat']),url:z.string().max(16384)}).strict(),
  z.object({platform:z.literal('file'),title:z.string().trim().min(1).max(200)}).strict(),
])).min(1).max(100)}).strict();
const proof=z.object({
  dedupKey:z.string().trim().min(1).max(512),title:z.string().trim().min(1).max(2000),caption:z.string().max(12000),
  likes:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  width:z.number().int().min(1).max(8192),height:z.number().int().min(1).max(8192),
  videoKbps:z.number().int().nonnegative().max(10_000_000),duration:z.number().positive().max(86400),
  videoBytes:z.number().int().positive().max(2*1024**3),coverBytes:z.number().int().positive().max(QIHAO_COVER_MAX_BYTES),
}).strict();
type UploadRow={id:string;group_id:string;talent_id:string;demo:number;added_by:string;platform:string;status:string;
  dedup_key:string|null;object_key:string|null;cover_key:string|null;video_bytes:number;cover_bytes:number};
const missing=()=>new ApiError(404,'QIHAO_SOURCE','找不到这条起号片源');

export function registerQihaoSources(app:FastifyInstance,db:LedgerDatabase,now:()=>number,
  auth:(req:FastifyRequest)=>Promise<void>,native:(req:FastifyRequest)=>Promise<void>,
  storage:VideoStorage|undefined,douyinEnabled:boolean){
  const smallCover=qihaoCoverReader(db,now);
  const row=(id:string)=>db.prepare('SELECT * FROM qihao_sources WHERE id=?').get(id) as UploadRow|undefined;
  const owned=(req:FastifyRequest)=>{
    const id=z.object({id:uuid}).parse(req.params).id,s=row(id),u=req.auth!.user;
    if(!s||s.added_by!==u.id||s.demo!==u.demo)throw missing();
    scopedTalent(db,u,now(),s.group_id,s.talent_id);
    return s;
  };
  const store=()=>{if(!storage)throw new ApiError(503,'QIHAO_STORAGE','片库存储暂不可用');return storage;};
  app.post('/api/qihao/sources',{preHandler:native,bodyLimit:2*1024*1024},async req=>{
    const u=req.auth!.user,at=now(),input=entries.parse(req.body);
    scopedTalent(db,u,at,input.groupId,input.talentId);
    const items=input.items.map(item=>{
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
    if(s.status!=='downloading'||s.dedup_key||s.platform==='douyin'&&!douyinEnabled)throw missing();
    const config=store(),good=qihaoPreviewQuality(input),base='qihao-sources/'+s.id;
    const keys={video:base+'.mp4',cover:qihaoCoverKey(s.id)};
    const duplicate=db.transaction(()=>{
      const existing=db.prepare(`SELECT id,status,updated_at,object_key FROM qihao_sources
        WHERE group_id=? AND talent_id=? AND demo=? AND platform=? AND dedup_key=?`)
        .get(s.group_id,s.talent_id,s.demo,s.platform,input.dedupKey) as {id:string;status:string;updated_at:number;object_key:string|null}|undefined;
      if(existing){
        if(existing.status==='ready'||existing.status==='downloading'&&at-existing.updated_at<24*60*60_000){
          db.prepare('DELETE FROM qihao_sources WHERE id=?').run(s.id);
          return true;
        }
        db.prepare('UPDATE qihao_sources SET dedup_key=NULL WHERE id=?').run(existing.id);
      }
      db.prepare(`UPDATE qihao_sources SET dedup_key=?,title=?,caption=?,likes=?,width=?,height=?,video_kbps=?,duration=?,
        object_key=?,cover_key=?,video_bytes=?,cover_bytes=?,updated_at=?,reason=? WHERE id=?`)
        .run(input.dedupKey,input.title,input.caption,s.platform==='file'?null:input.likes,
          input.width,input.height,input.videoKbps,input.duration,keys.video,keys.cover,input.videoBytes,input.coverBytes,at,
          good?'':'画质不够，不排',s.id);
      return false;
    }).immediate();
    if(duplicate)return {duplicate:true};
    const put=(key:string,bytes:number,mime:string)=>signCos(config,'PUT',key,at,bytes,mime,undefined,undefined,{}, {'x-cos-forbid-overwrite':'true'});
    return {video:put(keys.video,input.videoBytes,'video/mp4'),cover:put(keys.cover,input.coverBytes,'image/jpeg')};
  });
  app.post('/api/qihao/sources/:id/finish',{preHandler:native},async req=>{
    const s=owned(req),config=store();
    if(s.status==='ready')return {ok:true};
    if(s.status!=='downloading'||!s.dedup_key||!s.cover_key)throw missing();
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
    const s=row(z.object({id:uuid}).parse(req.params).id),u=req.auth!.user;
    if(!s||s.demo!==u.demo||s.status!=='ready'||!s.cover_key)throw missing();
    scopedTalent(db,u,now(),s.group_id,s.talent_id);
    const cover=await smallCover(store(),s.id,s.cover_key,s.cover_bytes);
    return coverCache(reply,'private, max-age=300').type('image/jpeg').send(cover);
  });
}
