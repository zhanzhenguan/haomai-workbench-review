import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ApiError,type UserRow} from '../../auth/auth.js';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {uuid} from '../../../shared/workspace/workspace.js';
import {shareLinks} from '../../../shared/extract.js';
import {QIHAO_COVER_MAX_BYTES,qihaoPreviewQuality} from '../../../shared/core/qihao.js';
import {scopedTalent} from './qihao.js';

export const context=z.object({groupId:z.string().min(1).max(100),talentId:uuid});
export const entries=context.extend({items:z.array(z.discriminatedUnion('platform',[
  z.object({platform:z.enum(['douyin','wechat']),url:z.string().max(16384)}).strict(),
  z.object({platform:z.literal('file'),title:z.string().trim().min(1).max(200)}).strict(),
])).min(1).max(100)}).strict();
export const proof=z.object({
  dedupKey:z.string().trim().min(1).max(512),title:z.string().trim().min(1).max(2000),caption:z.string().max(12000),
  likes:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  width:z.number().int().min(1).max(8192),height:z.number().int().min(1).max(8192),
  videoKbps:z.number().int().nonnegative().max(10_000_000),duration:z.number().positive().max(86400),
  videoBytes:z.number().int().positive().max(2*1024**3),coverBytes:z.number().int().positive().max(QIHAO_COVER_MAX_BYTES),
}).strict();
export type UploadRow={id:string;group_id:string;talent_id:string;demo:number;added_by:string;platform:string;status:string;
  dedup_key:string|null;object_key:string|null;cover_key:string|null;video_bytes:number;cover_bytes:number};
export const missingQihaoSource=()=>new ApiError(404,'QIHAO_SOURCE','找不到这条起号片源');
export const requireQihaoStorage=(storage:VideoStorage|undefined)=>{
  if(!storage)throw new ApiError(503,'QIHAO_STORAGE','片库存储暂不可用');
  return storage;
};

export const qihaoSourceRow=(db:LedgerDatabase,id:string)=>db.prepare('SELECT * FROM qihao_sources WHERE id=?').get(id) as UploadRow|undefined;

/** Only the person who added the source may drive it, and only inside their own group's talent scope. */
export function ownedQihaoSource(db:LedgerDatabase,actor:UserRow,at:number,id:string){
  const source=qihaoSourceRow(db,id);
  if(!source||source.added_by!==actor.id||source.demo!==actor.demo)throw missingQihaoSource();
  scopedTalent(db,actor,at,source.group_id,source.talent_id);
  return source;
}

export function qihaoSourceItems(items:z.infer<typeof entries>['items'],douyinEnabled:boolean){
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
export function prepareQihaoSource(db:LedgerDatabase,source:UploadRow,input:z.infer<typeof proof>,keys:{video:string;cover:string},at:number){
  return db.transaction(()=>{
    const existing=db.prepare(`SELECT id,status,updated_at,object_key FROM qihao_sources
      WHERE group_id=? AND talent_id=? AND demo=? AND platform=? AND dedup_key=?`)
      .get(source.group_id,source.talent_id,source.demo,source.platform,input.dedupKey) as {id:string;status:string;updated_at:number;object_key:string|null}|undefined;
    if(existing){
      if(existing.status==='ready'||existing.status==='downloading'&&at-existing.updated_at<24*60*60_000){
        db.prepare('DELETE FROM qihao_sources WHERE id=?').run(source.id);
        return true;
      }
      db.prepare('UPDATE qihao_sources SET dedup_key=NULL WHERE id=?').run(existing.id);
    }
    db.prepare(`UPDATE qihao_sources SET dedup_key=?,title=?,caption=?,likes=?,width=?,height=?,video_kbps=?,duration=?,
      object_key=?,cover_key=?,video_bytes=?,cover_bytes=?,updated_at=?,reason=? WHERE id=?`)
      .run(input.dedupKey,input.title,input.caption,source.platform==='file'?null:input.likes,
        input.width,input.height,input.videoKbps,input.duration,keys.video,keys.cover,input.videoBytes,input.coverBytes,at,
        qihaoPreviewQuality(input)?'':'画质不够，不排',source.id);
    return false;
  }).immediate();
}