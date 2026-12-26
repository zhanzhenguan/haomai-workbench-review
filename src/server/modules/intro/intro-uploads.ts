import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {} from '@fastify/multipart';
import type {LedgerDatabase} from '../../db.js';
import type {VideoStorage} from '../../infra/config.js';
import {ApiError} from '../../auth/auth.js';
import {signCos} from '../video/video-preview-storage.js';

export const INTRO_PART_BYTES=16*1024*1024;
const SIX_HOURS=6*3600000;
type Part={number:number;bytes:number;etag:string};
const xml=(s:string)=>s.replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]!));
const unxml=(s:string)=>s.replace(/&(lt|gt|amp|quot|apos);/g,(_,key:string)=>({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'"}[key]!));
function uploadError(){return new ApiError(502,'INTRO_UPLOAD_FAILED','没传完整，请重新传');}

async function cos(storage:VideoStorage,method:'POST'|'PUT'|'DELETE',key:string,at:number,query:Record<string,string>,body?:Buffer,mime='application/xml'){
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
async function readFile(req:FastifyRequest,bytes:number){
  const file=await req.file({limits:{files:1,fields:0,parts:1,fileSize:bytes}});
  if(!file)throw new ApiError(400,'INTRO_UPLOAD_INVALID','文件没传完整');
  let data:Buffer;
  try{data=await file.toBuffer();}catch{throw new ApiError(413,'INTRO_UPLOAD_INVALID','文件大小不对');}
  if(file.file.truncated||data.length!==bytes)throw new ApiError(400,'INTRO_UPLOAD_INVALID','文件大小不对');
  return data;
}
export function registerIntroUploads(app:FastifyInstance,db:LedgerDatabase,storage:()=>VideoStorage,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>){
  // A node process relays at most one part for a given upload at a time. Only a
  // single <=16MB part is buffered; neither the video nor its parts touch disk.
  const busy=new Set<string>();
  function own(req:FastifyRequest,active=true){
    const u=req.auth!.user,id=(req.params as any).id;
    const row=db.prepare('SELECT i.*,s.upload_id,s.state,s.parts_json FROM intros i JOIN intro_uploads s ON s.intro_id=i.id WHERE i.id=? AND i.uploaded_by=? AND i.demo=?').get(id,u.id,u.demo) as any;
    if(!row)throw new ApiError(404,'INTRO_NOT_FOUND','开头没找到');
    if(active&&(row.purged_at||row.state==='aborted'||row.created_at+SIX_HOURS<=now()))throw new ApiError(409,'INTRO_UPLOAD_EXPIRED','上传过期了，请重新传');
    return row;
  }
  async function exclusive(req:FastifyRequest,fn:(row:any)=>Promise<unknown>){
    const row=own(req);
    if(row.ready_at)throw new ApiError(409,'INTRO_UPLOAD_CLOSED','这次上传已经完成');
    if(busy.has(row.id))throw new ApiError(409,'INTRO_UPLOAD_BUSY','这一块还没传完');
    busy.add(row.id);try{return await fn(row);}finally{busy.delete(row.id);}
  }
  app.get('/api/library/intros/uploads/:id',{preHandler:auth},async req=>{
    const row=own(req);return {nextPart:JSON.parse(row.parts_json).length+1,completed:row.state==='completed'};
  });
  app.post('/api/library/intros/uploads/:id/parts/:n',{preHandler:auth,bodyLimit:INTRO_PART_BYTES+65536},req=>exclusive(req,async row=>{
    const n=Number((req.params as any).n),parts:Part[]=JSON.parse(row.parts_json),count=Math.ceil(row.bytes/INTRO_PART_BYTES);
    if(row.state!=='uploading'||!Number.isInteger(n)||n<1||n>count||n!==parts.length+1)throw new ApiError(409,'INTRO_PART_ORDER','分块顺序不对');
    const bytes=Math.min(INTRO_PART_BYTES,row.bytes-(n-1)*INTRO_PART_BYTES),data=await readFile(req,bytes);
    const response=await cos(storage(),'PUT',row.object_key,now(),{partNumber:String(n),uploadId:row.upload_id},data,row.mime);
    const etag=response.headers.get('etag');
    if(!response.ok||!etag)throw uploadError();
    parts.push({number:n,bytes,etag});
    if(!db.prepare("UPDATE intro_uploads SET parts_json=? WHERE intro_id=? AND state='uploading'").run(JSON.stringify(parts),row.id).changes)throw new ApiError(409,'INTRO_UPLOAD_EXPIRED','上传过期了，请重新传');
    return {ok:true,nextPart:n+1};
  }));
  app.post('/api/library/intros/uploads/:id/complete',{preHandler:auth},req=>exclusive(req,async row=>{
    if(row.state==='completed')return {ok:true};
    const parts:Part[]=JSON.parse(row.parts_json);
    if(parts.length!==Math.ceil(row.bytes/INTRO_PART_BYTES)||parts.some((p,i)=>p.number!==i+1)||parts.reduce((n,p)=>n+p.bytes,0)!==row.bytes)throw new ApiError(409,'INTRO_PART_MISSING','文件没传完整');
    const body=Buffer.from('<CompleteMultipartUpload>'+parts.map(p=>'<Part><PartNumber>'+p.number+'</PartNumber><ETag>'+xml(p.etag)+'</ETag></Part>').join('')+'</CompleteMultipartUpload>');
    const response=await cos(storage(),'POST',row.object_key,now(),{uploadId:row.upload_id},body);
    const result=await response.text();
    if(!response.ok||!/<CompleteMultipartUploadResult[\s>]/.test(result)){
      // If COS completed but its acknowledgement was lost, completing again
      // returns NoSuchUpload. Confirm the finished object before accepting it.
      const head=await fetch(signCos(storage(),'HEAD',row.object_key,now()).url,{method:'HEAD',signal:AbortSignal.timeout(30000)});
      if(!head.ok||Number(head.headers.get('content-length'))!==row.bytes||head.headers.get('content-type')?.split(';')[0]!==row.mime)throw uploadError();
    }
    if(!db.prepare("UPDATE intro_uploads SET state='completed' WHERE intro_id=? AND state='uploading'").run(row.id).changes)throw new ApiError(409,'INTRO_UPLOAD_EXPIRED','上传过期了，请重新传');
    return {ok:true};
  }));
  app.post('/api/library/intros/uploads/:id/cover',{preHandler:auth,bodyLimit:5*1024*1024+65536},req=>exclusive(req,async row=>{
    const data=await readFile(req,row.cover_bytes);
    const response=await cos(storage(),'PUT',row.cover_key,now(),{},data,'image/jpeg');
    if(!response.ok)throw uploadError();return {ok:true};
  }));
  app.post('/api/library/intros/uploads/:id/abort',{preHandler:auth},async req=>{
    const row=own(req,false);
    // A late pagehide must not invalidate an intro already admitted to the library.
    if(!row.ready_at)await abortIntroUpload(db,storage(),row,now());
    return {ok:true};
  });
}
