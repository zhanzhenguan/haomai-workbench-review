import {Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {crc32} from 'node:zlib';
import {fromBuffer,type Entry,type ZipFile} from 'yauzl';
import type {LogArchive} from '../../../shared/core/device-log-pull.js';
import {DAY} from '../../auth/auth.js';

export const MAX_AGE=7*DAY, CLAIM_WINDOW=30*60_000, SWEEP_INTERVAL=60*60_000;
export const DOWNLOAD_RATE=192*1024, DOWNLOAD_CHUNK=16*1024, TICKET_MS=30_000;
const allowedLogs=new Set([
  'logs/publish-run.jsonl','logs/workflow-background.jsonl','logs/main-stall.jsonl','logs/last-quit.json','logs/lifecycle.log',
  'logs/resource-security.jsonl','logs/device-diagnostics.jsonl','logs/comment-selection.jsonl','logs/documents.jsonl',
  'logs/local-actions.jsonl','logs/make.jsonl','logs/update.jsonl','digital-human/a2e-recovery.jsonl',
  'digital-human/a2e-connect.jsonl','digital-human/stuck-alerts.jsonl','digital-human/hifly-poll.jsonl','digital-human/hifly-submit.jsonl',
]);
const salesEvidenceName=/^sales-(?:\d+-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|success-\d{4}-\d{2}-\d{2}-[a-f0-9]{64})\.json$/;
const maxSalesFiles=5;
// Snapshot, the old logs and their .1 files, extras, the read log and its .1, and sales evidence.
const maxArchiveEntries=1+allowedLogs.size*2+1+2+maxSalesFiles;
export type RequestRow={id:string;state:'waiting'|'uploading'|'received'|'expired'|'failed';requested_at:number;
  claimed_at:number|null;received_at:number|null;bytes:number|null;archive_key:string|null};
export type CheckedZip=ZipFile&{
  eachEntry():AsyncIterable<Entry&{fileNameRaw:Buffer}>;
  readLocalFileHeaderPromise(entry:Entry):Promise<{
    fileName:Buffer;generalPurposeBitFlag:number;compressionMethod:number;crc32:number;uncompressedSize:number;compressedSize:number;
  }>;
  openReadStreamPromise(entry:Entry):Promise<Readable>;
};

export async function validArchive(bytes:Buffer){
  const zip=await new Promise<CheckedZip>((resolve,reject)=>fromBuffer(bytes,{
    autoClose:false,lazyEntries:true,strictFileNames:true,validateEntrySizes:true,
  },(error,value)=>error?reject(error):resolve(value as CheckedZip)));
  const seen=new Set<string>();
  let salesCount=0;
  try{
    if(zip.entryCount>maxArchiveEntries)return false;
    for await(const entry of zip.eachEntry()){
      const name=entry.fileName;
      const fileType=(entry.externalFileAttributes>>>16)&0o170000;
      const isSales=salesEvidenceName.test(name);
      if(isSales)salesCount++;
      const allowed=name==='snapshot.json'?entry.uncompressedSize<=16_384:
        entry.uncompressedSize<=5*1024*1024&&
        (name==='video-data-account-extras.jsonl'||name==='video-data-read.jsonl'||name==='video-data-read.jsonl.1'||
          isSales||allowedLogs.has(name.replace(/\.1$/u,'')));
      if(!allowed||salesCount>maxSalesFiles||seen.has(name)||entry.isEncrypted()||(fileType!==0&&fileType!==0o100000)||
        (entry.externalFileAttributes&0x400)||(entry.generalPurposeBitFlag&8)||
        entry.extraFields.some(field=>field.id===0x7075)||![0,8].includes(entry.compressionMethod))return false;
      const local=await zip.readLocalFileHeaderPromise(entry);
      if(!local.fileName.equals(entry.fileNameRaw)||local.crc32!==entry.crc32||
        local.compressedSize!==entry.compressedSize||local.uncompressedSize!==entry.uncompressedSize||
        local.generalPurposeBitFlag!==entry.generalPurposeBitFlag||local.compressionMethod!==entry.compressionMethod)return false;
      let crc=0,size=0;
      const stream=await zip.openReadStreamPromise(entry);
      for await(const chunk of stream as AsyncIterable<Buffer>){
        size+=chunk.length;
        crc=crc32(chunk,crc);
      }
      if(size!==entry.uncompressedSize||crc!==entry.crc32)return false;
      seen.add(name);
    }
    return seen.has('snapshot.json');
  }finally{zip.close();}
}

export function logPullStatus(row:RequestRow|undefined,supported:number,at:number,archive:LogArchive|undefined){
  const saved=archive?{archive}:{};
  if(!supported)return {state:'unsupported',...saved};
  if(!row)return {state:'idle',...saved};
  if(row.state==='waiting'&&row.requested_at<=at-DAY)return {state:'expired',...saved};
  if(row.state==='uploading'&&row.claimed_at!<=at-CLAIM_WINDOW)return {state:'failed',...saved};
  if(row.state==='received')return archive?{state:'received',...archive}:{state:'idle'};
  return {state:row.state,...saved};
}

export async function* pacedDownload(source:Readable,signal:AbortSignal){
  for await(const chunk of source as AsyncIterable<Buffer>){
    await delay(Math.ceil(chunk.length*1000/DOWNLOAD_RATE),undefined,{signal});
    yield chunk;
  }
}