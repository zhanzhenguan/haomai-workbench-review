import {createHash} from 'node:crypto';
import type {LedgerDatabase} from '../../db.js';
import type {VideoStorage} from '../../infra/config.js';
import {ApiError} from '../../auth/auth.js';
import {signCos} from '../video/video-preview-storage.js';

export type IntroObject={id:string;object_key:string;sha256:string;bytes:number;object_etag:string|null;object_version:string|null};
const etagOf=(response:Response)=>response.headers.get('etag');
export const introObjectVersion=(response:Response)=>{
  const version=response.headers.get('x-cos-version-id');
  return version&&version!=='null'?version:null;
};
const queryFor=(version:string|null):Record<string,string>=>version?{versionId:version}:{};
export function signIntroObject(storage:VideoStorage,method:'GET'|'HEAD',object:IntroObject,at:number,until?:number){
  return signCos(storage,method,object.object_key,at,undefined,undefined,undefined,until,queryFor(object.object_version)).url;
}

export async function readIntroObject(storage:VideoStorage,method:'GET'|'HEAD',object:IntroObject,at:number,range?:string){
  const response=await fetch(signIntroObject(storage,method,object,at),{method,redirect:'error',signal:AbortSignal.timeout(method==='HEAD'?5000:120000),
    headers:{...(object.object_etag?{'if-match':object.object_etag}:{}),...(range?{range}:{})}});
  if([404,412].includes(response.status)){await response.body?.cancel();return null;}
  if(!response.ok&&response.status!==416){
    await response.body?.cancel();
    throw new ApiError(503,'INTRO_STORAGE_UNAVAILABLE','开头暂时打不开，请稍后再试');
  }
  if(object.object_etag&&response.ok&&etagOf(response)!==object.object_etag){
    await response.body?.cancel();
    return null;
  }
  return response;
}

// Old rows predate the stored object identity. Prove their SHA once before adopting an ETag.
export async function verifyIntroObject(db:LedgerDatabase,storage:VideoStorage|undefined,object:IntroObject,at:number){
  if(!storage)return null;
  const head=await readIntroObject(storage,'HEAD',object,at);
  const etag=head&&etagOf(head);
  if(!head||!etag||Number(head.headers.get('content-length'))!==object.bytes)return null;
  if(object.object_etag)return object;
  const pinned={...object,object_etag:etag,object_version:introObjectVersion(head)};
  const response=await readIntroObject(storage,'GET',pinned,at);
  if(!response?.body)return null;
  const hash=createHash('sha256');
  let bytes=0;
  const reader=response.body.getReader();
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.length;
      if(bytes>object.bytes)return null;
      hash.update(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  if(bytes!==object.bytes||hash.digest('hex')!==object.sha256.toLowerCase())return null;
  db.prepare('UPDATE intros SET object_etag=?,object_version=? WHERE id=? AND object_etag IS NULL').run(etag,pinned.object_version,object.id);
  const actual=db.prepare('SELECT object_etag,object_version FROM intros WHERE id=?').get(object.id) as Pick<IntroObject,'object_etag'|'object_version'>|undefined;
  return actual?.object_etag===etag&&actual.object_version===pinned.object_version?pinned:null;
}
