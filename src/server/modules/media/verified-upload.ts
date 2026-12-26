import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdtemp,open,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {VideoStorage} from '../../infra/config.js';
import {ApiError} from '../../auth/auth.js';
import {signCos} from '../video/video-preview-storage.js';

export const stagingKey=(key:string)=>'temporary/'+key;

const invalid=()=>new ApiError(409,'PREVIEW_OBJECT','上传的文件不完整，或格式不符合要求');
const unavailable=()=>new ApiError(503,'UPLOAD_STORE_FAILED','已验收的文件暂时存不上，请重试');

async function staged(storage:VideoStorage,key:string,bytes:number,mime:string,now:number,timeout:number){
  const response=await fetch(signCos(storage,'GET',key,now).url,{redirect:'error',signal:AbortSignal.timeout(timeout)}).catch(()=>null);
  if(!response?.ok||!response.body||Number(response.headers.get('content-length'))!==bytes||
    response.headers.get('content-type')?.split(';')[0].trim()!==mime||response.headers.has('content-encoding')){
    await response?.body?.cancel().catch(()=>{});
    throw invalid();
  }
  return response.body;
}

export async function uploadedBytes(storage:VideoStorage,key:string,bytes:number,mime:string,now:number){
  const body=(await staged(storage,key,bytes,mime,now,30_000)).getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await body.read();
      if(done)break;
      size+=value.length;
      if(size>bytes)throw invalid();
      chunks.push(value);
    }
    if(size!==bytes)throw invalid();
    return Buffer.concat(chunks,size);
  }finally{await body.cancel().catch(()=>{});}
}

export async function putVerified(storage:VideoStorage,key:string,data:Uint8Array|Readable,bytes:number,mime:string,now:number,cacheControl?:string){
  const signed=signCos(storage,'PUT',key,now,bytes,mime,cacheControl);
  const request:RequestInit&{duplex?:'half'}={method:'PUT',headers:signed.headers,body:data as BodyInit,redirect:'error',signal:AbortSignal.timeout(180_000)};
  if(data instanceof Readable)request.duplex='half';
  const response=await fetch(signed.url,request).catch(()=>null);
  await response?.body?.cancel().catch(()=>{});
  if(!response?.ok)throw unavailable();
}

// Read the top-level ISO BMFF boxes. This also detects truncation after a valid ftyp.
function mp4Box(header:Buffer,available:number){
  if(header.length<8)return;
  const type=header.toString('ascii',4,8);
  let size=header.readUInt32BE(0),headerSize=8;
  if(size===1){
    if(header.length<16)return;
    size=Number(header.readBigUInt64BE(8));
    headerSize=16;
  }else if(size===0)size=available;
  if(!Number.isSafeInteger(size)||size<headerSize||size>available)return;
  return {type,size,headerSize};
}
const requiredBoxes=(found:Set<string>)=>found.has('ftyp')&&found.has('moov')&&found.has('mdat');
export function validMp4(data:Buffer){
  const found=new Set<string>();
  for(let offset=0;offset<data.length;){
    const box=mp4Box(data.subarray(offset,offset+16),data.length-offset);
    if(!box)return false;
    if(box.size>box.headerSize)found.add(box.type);
    offset+=box.size;
  }
  return requiredBoxes(found);
}

async function validMp4File(path:string,bytes:number){
  const file=await open(path,'r'),header=Buffer.alloc(16),found=new Set<string>();
  try{
    for(let offset=0,count=0;offset<bytes;count++){
      if(count>=100_000)return false;
      const {bytesRead}=await file.read(header,0,header.length,offset);
      const box=mp4Box(header.subarray(0,bytesRead),bytes-offset);
      if(!box)return false;
      if(box.size>box.headerSize)found.add(box.type);
      offset+=box.size;
    }
    return requiredBoxes(found);
  }finally{await file.close();}
}

export async function freezeUpload(storage:VideoStorage,source:string,target:string,bytes:number,mime:string,now:()=>number,sha256?:string){
  // Long clips can be up to 1 GiB. Validate and upload one local copy with bounded memory.
  const dir=await mkdtemp(join(tmpdir(),'haomai-upload-')),path=join(dir,'upload');
  try{
    const body=await staged(storage,source,bytes,mime,now(),180_000);
    const hash=sha256?createHash('sha256'):undefined;
    let size=0;
    const meter=new Transform({transform(chunk:Buffer,_encoding,done){
      size+=chunk.length;
      if(size>bytes){done(invalid());return;}
      hash?.update(chunk);
      done(null,chunk);
    }});
    await pipeline(Readable.fromWeb(body as import('node:stream/web').ReadableStream),meter,createWriteStream(path,{flags:'wx'}));
    if(size!==bytes||hash?.digest('hex')!==sha256||mime==='video/mp4'&&!await validMp4File(path,bytes))throw invalid();
    await putVerified(storage,target,createReadStream(path),bytes,mime,now());
  }finally{
    await unlink(path).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;});
    await rmdir(dir);
  }
}
