import sharp from 'sharp';
import {QIHAO_COVER_MAX_BYTES,QIHAO_COVER_SHORT_EDGE} from '../../../shared/core/qihao.js';
import {ApiError} from '../../auth/auth.js';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {signCos} from '../video/video-preview-storage.js';

const jpeg='image/jpeg',legacyLimit=300*1024;
export const qihaoCoverKey=(id:string)=>`qihao-sources/${id}-${QIHAO_COVER_SHORT_EDGE}.jpg`;
const missingQihaoCover=()=>new ApiError(404,'QIHAO_SOURCE','找不到这条起号片源');

async function readCover(storage:VideoStorage,key:string,now:number,limit:number,expected?:number):Promise<Buffer|null>{
  const response=await fetch(signCos(storage,'GET',key,now).url,{redirect:'error',signal:AbortSignal.timeout(15000)});
  const bytes=Number(response.headers.get('content-length'));
  if(!response.ok||!response.body||response.headers.get('content-type')?.split(';')[0].trim()!==jpeg||
    !Number.isSafeInteger(bytes)||bytes<=0||bytes>limit||(expected!==undefined&&bytes!==expected)){
    await response.body?.cancel().catch(()=>{});
    if(response.status===404)return null;
    throw missingQihaoCover();
  }
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>bytes)throw missingQihaoCover();
      chunks.push(value);
    }
    if(size!==bytes)throw missingQihaoCover();
    return Buffer.concat(chunks,size);
  }finally{await reader.cancel().catch(()=>{});}
}

async function downsize(bytes:Buffer){
  try{
    const image=sharp(bytes,{limitInputPixels:24_000_000,failOn:'error'});
    const {format,autoOrient}=await image.metadata();
    if(format!=='jpeg')throw missingQihaoCover();
    const portrait=autoOrient.width<=autoOrient.height;
    for(const edge of [QIHAO_COVER_SHORT_EDGE,240,160]){
      const resized=image.clone().autoOrient().resize({width:portrait?edge:edge*2,height:portrait?edge*2:edge,fit:'inside',withoutEnlargement:true});
      for(const quality of [80,65,50,35]){
        const result=await resized.clone().jpeg({quality,mozjpeg:true}).toBuffer();
        if(result.length<=QIHAO_COVER_MAX_BYTES)return result;
      }
    }
  }catch{throw missingQihaoCover();}
  throw missingQihaoCover();
}

export function qihaoCoverReader(db:LedgerDatabase,now:()=>number){
  const upgrading=new Map<string,Promise<Buffer>>();
  let queue=Promise.resolve();
  const promote=db.prepare(`UPDATE qihao_sources SET cover_key=?,cover_bytes=?
    WHERE id=? AND status='ready' AND cover_key=? AND cover_bytes=?`);

  async function upgrade(storage:VideoStorage,id:string,oldKey:string,oldBytes:number){
    const key=qihaoCoverKey(id);
    // Recover a stored thumbnail even if the previous writer stopped before updating SQLite.
    let cover=await readCover(storage,key,now(),QIHAO_COVER_MAX_BYTES);
    if(!cover){
      const old=await readCover(storage,oldKey,now(),legacyLimit,oldBytes);
      if(!old)throw missingQihaoCover();
      cover=await downsize(old);
      const target=signCos(storage,'PUT',key,now(),cover.length,jpeg,undefined,undefined,{}, {'x-cos-forbid-overwrite':'true'});
      const stored=await fetch(target.url,{method:'PUT',headers:target.headers,body:new Uint8Array(cover),redirect:'error',signal:AbortSignal.timeout(15000)});
      await stored.body?.cancel().catch(()=>{});
      if(!stored.ok){
        cover=await readCover(storage,key,now(),QIHAO_COVER_MAX_BYTES);
        if(!cover)throw new ApiError(503,'QIHAO_COVER_STORAGE','小封面暂时存不上，请稍后重试');
      }
    }
    promote.run(key,cover.length,id,oldKey,oldBytes);
    return cover;
  }

  return async (storage:VideoStorage,id:string,key:string,bytes:number)=>{
    if(key===qihaoCoverKey(id)){
      const cover=await readCover(storage,key,now(),QIHAO_COVER_MAX_BYTES,bytes);
      if(!cover)throw missingQihaoCover();
      return cover;
    }
    const running=upgrading.get(id);
    if(running)return running;
    // A cold page of older films should not convert all its covers at once.
    const pending=queue.then(()=>upgrade(storage,id,key,bytes));
    queue=pending.then(()=>{},()=>{});
    upgrading.set(id,pending);
    try{return await pending;}finally{upgrading.delete(id);}
  };
}
