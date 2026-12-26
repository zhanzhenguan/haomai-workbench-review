import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {addAbortSignal,Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {open,type Entry,type ZipFile} from 'yauzl';
import {ApiError} from '../../auth/auth.js';
import {editingDiskFreeBytes} from './editing-dist-alerts.js';
import {credentialIn,privatePath} from '../../../shared/editing/editing-dist-credentials.mjs';

const mib=1024**2;
export const maxPackBytes=4*1024**3;
type ManifestEntry={path:string;sha256:string|null;size:number|null;writable?:true};
type Expected={pack:string;version:string;manifest:ManifestEntry[];restartWindows?:boolean;bytes:number;sha256:string};
type ReleaseZip=ZipFile&{
  eachEntry():AsyncIterable<Entry&{fileNameRaw:Buffer}>;
  readLocalFileHeaderPromise(entry:Entry):Promise<{fileName:Buffer;generalPurposeBitFlag:number;compressionMethod:number}>;
};
export const windowsPath=(name:string)=>name.length<=512&&name.split('/').every(part=>
  part.length>0&&part.length<=255&&part!=='.'&&part!=='..'&&!/[\\:\x00-\x1f<>|"?*]/u.test(part)&&!/[. ]$/.test(part)
    &&!/^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/iu.test(part));
const key=(name:string)=>name.normalize('NFC').toLowerCase();
export function disjointEditingPaths(names:string[]){
  const paths=new Set(names.map(key));
  return paths.size===names.length&&[...paths].every(name=>{
    for(let i=name.indexOf('/');i>=0;i=name.indexOf('/',i+1))if(paths.has(name.slice(0,i)))return false;
    return true;
  });
}
const invalid=()=>new ApiError(400,'EDITING_ARCHIVE_INVALID','剪辑包的文件、路径或清单不符合要求');
const credentials=()=>new ApiError(400,'EDITING_CREDENTIAL_FILE','检测到疑似本机凭据，文件不能发布');

async function verifyArchive(file:string,expected:Expected,signal:AbortSignal){
  const zip=await new Promise<ReleaseZip>((resolve,reject)=>open(file,{
    autoClose:false,lazyEntries:true,strictFileNames:true,validateEntrySizes:true,
  },(error,value)=>error?reject(error):resolve(value as ReleaseZip)));
  const manifest=new Map(expected.manifest.map(entry=>[entry.path,entry]));
  const seen=new Set<string>(),files=new Set<string>(),dirs=new Map<string,string>();
  let total=0,embedded:unknown;
  try{
    if(zip.entryCount>40_000)throw invalid();
    for await(const entry of zip.eachEntry()){
      signal.throwIfAborted();
      const raw=entry.fileName,directory=raw.endsWith('/'),name=directory?raw.slice(0,-1):raw,normalized=key(name);
      const local=await zip.readLocalFileHeaderPromise(entry);
      const mode=(entry.externalFileAttributes>>>16)&0o170000;
      if(!windowsPath(name)||seen.has(normalized)||!local.fileName.equals(entry.fileNameRaw)||
        local.generalPurposeBitFlag!==entry.generalPurposeBitFlag||local.compressionMethod!==entry.compressionMethod||
        (entry.extraFields.some(field=>field.id===0x7075))||
        (mode!==0&&mode!==(directory?0o040000:0o100000))||(entry.externalFileAttributes&0x400)||
        entry.isEncrypted()||directory&&entry.uncompressedSize!==0)throw invalid();
      if(privatePath(name))throw credentials();
      seen.add(normalized);
      const parts=name.split('/');
      for(let i=1;i<=parts.length-(directory?0:1);i++){
        const parent=parts.slice(0,i).join('/'),parentKey=key(parent);
        if(files.has(parentKey)||dirs.has(parentKey)&&dirs.get(parentKey)!==parent)throw invalid();
        dirs.set(parentKey,parent);
      }
      if(directory)continue;
      if(dirs.has(normalized))throw invalid();
      files.add(normalized);
      const declared=manifest.get(name),metadata=name==='VERSION'||name==='manifest.json';
      if(!metadata&&(!declared||declared.writable)||declared&&declared.size!==entry.uncompressedSize||
        name==='VERSION'&&entry.uncompressedSize>256||name==='manifest.json'&&entry.uncompressedSize>4*mib)throw invalid();
      total+=entry.uncompressedSize;
      if(total>maxPackBytes)throw invalid();
      const stream=await new Promise<Readable>((resolve,reject)=>zip.openReadStream(entry,(error,value)=>
        error?reject(error):resolve(value)));
      addAbortSignal(signal,stream);
      const chunks:Buffer[]=[],hash=createHash('sha256');
      let tail='';
      for await(const chunk of stream as AsyncIterable<Buffer>){
        const text=tail+chunk.toString('latin1');
        if(credentialIn(text))throw credentials();
        tail=text.slice(-512);
        hash.update(chunk);
        if(metadata)chunks.push(chunk);
      }
      if(declared&&hash.digest('hex')!==declared.sha256)throw invalid();
      if(name==='VERSION'&&Buffer.concat(chunks).toString('utf8').trim()!==expected.version)throw invalid();
      if(name==='manifest.json')embedded=JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,''));
    }
    if(!files.has('version')||!files.has('manifest.json')||
      expected.manifest.some(entry=>!entry.writable&&!files.has(key(entry.path))))throw invalid();
    const list=Array.isArray(embedded)?embedded:
      embedded&&typeof embedded==='object'&&'files' in embedded?embedded.files:null;
    if(!Array.isArray(list)||!Array.isArray(embedded)&&(!embedded||typeof embedded!=='object'||
      !('restartWindows' in embedded)||typeof embedded.restartWindows!=='boolean'||
      expected.restartWindows!==undefined&&expected.restartWindows!==embedded.restartWindows))throw invalid();
    const embeddedPaths=new Set<string>();
    for(const entry of list){
      const declared=entry&&typeof entry.path==='string'&&manifest.get(entry.path);
      if(!declared||embeddedPaths.has(entry.path)||declared.size!==entry.size||declared.sha256!==entry.sha256||
        (declared.writable??false)!==(entry.writable??false))throw invalid();
      embeddedPaths.add(entry.path);
    }
    if(embeddedPaths.size!==manifest.size)throw invalid();
  }catch(error){
    if(error instanceof ApiError)throw error;
    throw invalid();
  }finally{zip.close();}
}

export async function verifyEditingPack(response:Response,expected:Expected,dataDir:string,signal:AbortSignal){
  if(await editingDiskFreeBytes(dataDir)-expected.bytes<5*1024**3)
    throw new ApiError(503,'EDITING_DISK_LOW','服务器盘空间不足，暂时不能核对剪辑包');
  const scratch=await mkdtemp(join(dataDir,'.editing-dist-verify-'));
  const file=join(scratch,'package.zip');
  try{
    const hash=createHash('sha256');
    let bytes=0;
    await pipeline(Readable.fromWeb(response.body! as import('node:stream/web').ReadableStream<Uint8Array>),
      new Transform({transform(chunk:Buffer,_encoding,callback){
        bytes+=chunk.length;
        if(bytes>expected.bytes)return callback(invalid());
        hash.update(chunk);
        callback(null,chunk);
      }}),createWriteStream(file,{flags:'wx',mode:0o600}),{signal});
    if(bytes!==expected.bytes||hash.digest('hex')!==expected.sha256)throw invalid();
    await verifyArchive(file,expected,signal).catch(error=>{throw error instanceof ApiError?error:invalid();});
  }finally{await rm(scratch,{force:true,recursive:true});}
}
