import {randomUUID} from 'node:crypto';
import type {LedgerDatabase} from '../../db.js';
import type {VideoStorage} from '../../infra/config.js';
import {signCos} from '../video/video-preview-storage.js';
import {makeOutfitAvatar} from './media-outfit-avatar.js';

export function missingOutfitAvatars(db:LedgerDatabase,limit=10000){
 return db.prepare(`SELECT o.id,o.image_key,o.thumb_key FROM library_outfits o
 JOIN library_talents t ON t.id=o.talent_id AND t.deleted_at IS NULL
 WHERE o.deleted_at IS NULL AND o.avatar_key IS NULL AND (o.image_key IS NOT NULL OR o.thumb_key IS NOT NULL)
 ORDER BY o.id LIMIT ?`).all(limit) as {id:string;image_key:string|null;thumb_key:string|null}[];
}
async function readImage(storage:VideoStorage,key:string,now:number){
 const response=await fetch(signCos(storage,'GET',key,now).url,{redirect:'error',signal:AbortSignal.timeout(20000)});
 if(!response.ok){await response.body?.cancel();throw new Error('source unavailable');}
 const reader=response.body?.getReader();if(!reader)throw new Error('empty source');
 const parts:Buffer[]=[];let bytes=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>20*1024*1024)throw new Error('source too large');parts.push(Buffer.from(value));}}
 finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(parts);
}
export async function backfillOutfitAvatars(db:LedgerDatabase,storage:VideoStorage,options:{limit?:number;now?:()=>number;onResult?:(id:string,state:'generated'|'changed'|'failed')=>void}={}){
 const rows=missingOutfitAvatars(db,options.limit),now=options.now||Date.now;
 const result={scanned:rows.length,generated:0,changed:0,failed:0};
 for(const row of rows){
  try{
   let portrait:Awaited<ReturnType<typeof makeOutfitAvatar>>|undefined;
   for(const source of [...new Set([row.image_key,row.thumb_key].filter((k):k is string=>!!k))]){
    try{portrait=await makeOutfitAvatar(await readImage(storage,source,now()));break;}catch{/* Try the existing thumbnail if the original is unavailable. */}
   }
   if(!portrait)throw new Error('no readable source');
   const key='library/outfit/'+row.id+'/'+randomUUID()+'-avatar-240.jpg';
   const signed=signCos(storage,'PUT',key,now(),portrait.jpeg.length,'image/jpeg','private, max-age=3600, immutable');
   const response=await fetch(signed.url,{method:'PUT',headers:signed.headers,body:new Uint8Array(portrait.jpeg),redirect:'error',signal:AbortSignal.timeout(20000)});
   if(!response.ok)throw new Error('store failed');
   // A concurrent image replacement must keep its own portrait. Never overwrite it.
   const saved=db.prepare(`UPDATE library_outfits SET avatar_key=? WHERE id=? AND avatar_key IS NULL
    AND image_key IS ? AND thumb_key IS ? AND deleted_at IS NULL
    AND EXISTS(SELECT 1 FROM library_talents t WHERE t.id=library_outfits.talent_id AND t.deleted_at IS NULL)`)
    .run(key,row.id,row.image_key,row.thumb_key).changes;
   const state=saved?'generated':'changed';result[state]++;options.onResult?.(row.id,state);
  }catch{result.failed++;options.onResult?.(row.id,'failed');}
 }
 return result;
}
