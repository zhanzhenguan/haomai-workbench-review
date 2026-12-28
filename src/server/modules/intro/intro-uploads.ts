import type {LedgerDatabase} from '../../db.js';
import type {VideoStorage} from '../../infra/config.js';
import {ApiError} from '../../auth/auth.js';
import {signCos} from '../video/video-preview-storage.js';

export const INTRO_PART_BYTES=16*1024*1024;
export type Part={number:number;bytes:number;etag:string};
const unxml=(s:string)=>s.replace(/&(lt|gt|amp|quot|apos);/g,(_,key:string)=>({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'"}[key]!));
export function uploadError(){return new ApiError(502,'INTRO_UPLOAD_FAILED','没传完整，请重新传');}

export async function cos(storage:VideoStorage,method:'POST'|'PUT'|'DELETE',key:string,at:number,query:Record<string,string>,body?:Buffer,mime='application/xml'){
  const signed=signCos(storage,method,key,at,body?.length,mime,undefined,at+10*60000,query);
  const payload=body?new Uint8Array(body.buffer as ArrayBuffer,body.byteOffset,body.byteLength):undefined;
  return fetch(signed.url,{method,headers:signed.headers,body:payload,signal:AbortSignal.timeout(method==='POST'?180000:55000)});
}
export async function initiateIntroUpload(db:LedgerDatabase,storage:VideoStorage,id:string,key:string,mime:string,at:number){
  const response=await cos(storage,'POST',key,at,{uploads:''},undefined,mime);
  if(!response.ok)throw uploadError();
  const value=/<UploadId>([^<]+)<\/UploadId>/.exec(await response.text());
  if(!value)throw uploadError();
  db.prepare("INSERT INTO intro_uploads(intro_id,upload_id,state) VALUES(?,?,'uploading')").run(id,unxml(value[1]));
}
export async function abortIntroUpload(db:LedgerDatabase,storage:VideoStorage,row:{id:string;object_key:string},at:number){
  const session=db.prepare('SELECT * FROM intro_uploads WHERE intro_id=?').get(row.id) as any;
  if(!session)return;
  // Fence ready/parts first, including while a remote request is still in flight.
  db.prepare("UPDATE intro_uploads SET state='aborted' WHERE intro_id=?").run(row.id);
  if(session.state==='completed')return;
  const response=await cos(storage,'DELETE',row.object_key,at,{uploadId:session.upload_id});
  if(!response.ok&&response.status!==404)throw uploadError();
}