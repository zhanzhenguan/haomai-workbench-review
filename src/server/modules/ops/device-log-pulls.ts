import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {lstat,mkdir,open,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {crc32} from 'node:zlib';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {fromBuffer,type Entry,type ZipFile} from 'yauzl';
import {uuidPattern} from '../../../shared/core/device-diagnostics.js';
import {logPullMaxBytes,logPullVersion,type DeviceLogPull,type LogArchive} from '../../../shared/core/device-log-pull.js';
import {z} from '../../../shared/core/zod.js';
import {ApiError,DAY,audit,equalDigest,getUser,type UserRow} from '../../auth/auth.js';
import type {Config} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {requireDeviceScope,requireReportingDevice,scope} from './device-diagnostics.js';

const MAX_AGE=7*DAY, CLAIM_WINDOW=30*60_000, SWEEP_INTERVAL=60*60_000;
const DOWNLOAD_RATE=192*1024, DOWNLOAD_CHUNK=16*1024, TICKET_MS=30_000;
const downloadCookie='haomai_log_download';
const downloadBusy=()=>new ApiError(429,'LOG_PULL_DOWNLOAD_BUSY','有人在下，稍后再点');
const ticketExpired=()=>new ApiError(401,'LOG_PULL_TICKET','下载已失效，请回看板再点一次');
const ticketHash=(value:string)=>createHash('sha256').update(value).digest('hex');
const archiveMime='application/vnd.haomai.device-logs+zip';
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
const deviceParams=z.object({id:z.string().regex(uuidPattern)});
const downloadParams=deviceParams.extend({requestId:z.string().regex(uuidPattern)});
const inactive=()=>new ApiError(409,'LOG_PULL_INACTIVE','这次取日志已经结束，请重新点取日志');
const missing=()=>new ApiError(404,'LOG_PULL_MISSING','这份日志不存在或已清理');
type RequestRow={id:string;state:'waiting'|'uploading'|'received'|'expired'|'failed';requested_at:number;
  claimed_at:number|null;received_at:number|null;bytes:number|null;archive_key:string|null};
type CheckedZip=ZipFile&{
  eachEntry():AsyncIterable<Entry&{fileNameRaw:Buffer}>;
  readLocalFileHeaderPromise(entry:Entry):Promise<{
    fileName:Buffer;generalPurposeBitFlag:number;compressionMethod:number;crc32:number;uncompressedSize:number;compressedSize:number;
  }>;
  openReadStreamPromise(entry:Entry):Promise<Readable>;
};
type DownloadSlot=
  | {kind:'ticket';hash:string;sessionId:string;clientId:string;requestId:string;expiresAt:number}
  | {kind:'stream'};

async function validArchive(bytes:Buffer){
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

function status(row:RequestRow|undefined,supported:number,at:number,archive:LogArchive|undefined):DeviceLogPull{
  const saved=archive?{archive}:{};
  if(!supported)return {state:'unsupported',...saved};
  if(!row)return {state:'idle',...saved};
  if(row.state==='waiting'&&row.requested_at<=at-DAY)return {state:'expired',...saved};
  if(row.state==='uploading'&&row.claimed_at!<=at-CLAIM_WINDOW)return {state:'failed',...saved};
  if(row.state==='received')return archive?{state:'received',...archive}:{state:'idle'};
  return {state:row.state,...saved};
}

async function* pacedDownload(source:Readable,signal:AbortSignal){
  for await(const chunk of source as AsyncIterable<Buffer>){
    await delay(Math.ceil(chunk.length*1000/DOWNLOAD_RATE),undefined,{signal});
    yield chunk;
  }
}

export function registerDeviceLogPulls(app:FastifyInstance,db:LedgerDatabase,directory:string,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>,config:Pick<Config,'cookieSecure'|'production'>){
  const active=db.prepare("SELECT * FROM device_log_pulls WHERE client_id=? AND state IN ('waiting','uploading')");
  const own=db.prepare('SELECT * FROM device_log_pulls WHERE id=? AND client_id=?');
  const latestArchive=db.prepare("SELECT id,received_at AS receivedAt,bytes FROM device_log_pulls WHERE client_id=? AND state='received' AND received_at>? ORDER BY received_at DESC,rowid DESC LIMIT 1");
  const statusFor=(id:string,row:RequestRow|undefined,supported:number,at:number)=>
    status(row,supported,at,latestArchive.get(id,at-MAX_AGE) as LogArchive|undefined);
  const expire=db.prepare("UPDATE device_log_pulls SET state=CASE state WHEN 'waiting' THEN 'expired' ELSE 'failed' END WHERE client_id=? AND ((state='waiting' AND requested_at<=?) OR (state='uploading' AND claimed_at<=?))");
  const archivePath=(key:string)=>join(directory,key+'.zip');
  const remove=(key:string)=>rm(archivePath(key),{force:true}).catch(()=>app.log.warn('取日志的旧压缩包稍后再清理'));
  const prune=db.prepare("DELETE FROM device_log_pulls WHERE client_id=? AND state='received' AND id NOT IN (SELECT id FROM device_log_pulls WHERE client_id=? AND state='received' ORDER BY received_at DESC,rowid DESC LIMIT 3) RETURNING archive_key");

  let sweeping:Promise<void>|undefined;
  const sweep=()=>{
    if(sweeping)return sweeping;
    const at=now();
    sweeping=(async()=>{
      const retired=db.prepare("DELETE FROM device_log_pulls WHERE coalesce(received_at,requested_at)<=? RETURNING archive_key").all(at-MAX_AGE) as {archive_key:string|null}[];
      for(const {archive_key} of retired)if(archive_key)await remove(archive_key);
      // Recover files left by an interrupted upload, a deleted account or an interrupted cleanup.
      const names=await readdir(directory).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
      const exists=db.prepare('SELECT 1 FROM device_log_pulls WHERE archive_key=?');
      for(const name of names){
        const key=name.slice(0,-4);
        if(!name.endsWith('.zip')||!uuidPattern.test(key)||exists.get(key))continue;
        const file=await lstat(join(directory,name)).catch(()=>null);
        if(file?.isFile()&&file.mtimeMs<=at-SWEEP_INTERVAL&&!exists.get(key))await remove(key);
      }
    })().catch(()=>app.log.warn('取日志的压缩包清理稍后重试')).finally(()=>{sweeping=undefined;});
    return sweeping;
  };
  app.addHook('onReady',async()=>{await sweep();});
  const timer=setInterval(sweep,SWEEP_INTERVAL);timer.unref();
  app.addHook('preClose',async()=>{clearInterval(timer);await sweeping;});

  const base='/api/manage/device-health';
  const manage=base+'/:id/log-pull';
  app.get(base+'/log-pulls',{preHandler:auth},async(req,reply)=>{
    const {sql,args}=scope(req.auth!.user),at=now();
    const rows=db.prepare('SELECT c.id AS device_key,c.log_pull,r.* FROM clients c JOIN users u ON u.id=c.user_id LEFT JOIN device_log_pulls r ON r.id=(SELECT id FROM device_log_pulls WHERE client_id=c.id ORDER BY requested_at DESC,rowid DESC LIMIT 1) WHERE '+sql)
      .all(...args) as (RequestRow & {device_key:string;log_pull:number})[];
    reply.header('Cache-Control','no-store');
    return Object.fromEntries(rows.map(row=>[row.device_key,statusFor(row.device_key,row.id?row:undefined,row.log_pull,at)]));
  });
  app.post(manage,{preHandler:auth},async req=>{
    const actor=req.auth!.user,id=deviceParams.parse(req.params).id;
    const device=requireDeviceScope(db,actor,id),at=now();
    if(!device.log_pull)throw new ApiError(409,'LOG_PULL_UNSUPPORTED','这台好麦要升级到 '+logPullVersion+' 才能取日志');
    return db.transaction(()=>{
      expire.run(id,at-DAY,at-CLAIM_WINDOW);
      const previous=active.get(id) as RequestRow|undefined;
      if(previous)return statusFor(id,previous,1,at);
      const requestId=randomUUID();
      const waiting=db.prepare("INSERT INTO device_log_pulls (id,client_id,requested_by,requested_at,state) VALUES (?,?,?,?,'waiting') RETURNING *")
        .get(requestId,id,actor.id,at) as RequestRow;
      audit(db,actor,'device_log_pull_requested',id,{requestId},at);
      return statusFor(id,waiting,1,at);
    }).immediate();
  });
  let downloadSlot:DownloadSlot|undefined;
  const downloadPath=(id:string,requestId:string)=>base+'/'+id+'/log-pull/'+requestId+'/download';
  const downloadRow=(actor:UserRow,id:string,requestId:string,at:number)=>{
    requireDeviceScope(db,actor,id);
    const row=own.get(requestId,id) as RequestRow|undefined;
    if(row?.state!=='received'||!row.archive_key||row.received_at!<=at-MAX_AGE)throw missing();
    return {key:row.archive_key,bytes:row.bytes!};
  };
  const currentDownload=(at:number)=>{
    if(downloadSlot?.kind==='ticket'&&downloadSlot.expiresAt<=at)downloadSlot=undefined;
    return downloadSlot;
  };
  app.post(manage+'/:requestId/download-ticket',{preHandler:auth},async(req,reply)=>{
    const {id,requestId}=downloadParams.parse(req.params),{user,session}=req.auth!,at=now();
    downloadRow(user,id,requestId,at);
    if(currentDownload(at))throw downloadBusy();
    const ticket=randomBytes(32).toString('base64url');
    downloadSlot={kind:'ticket',hash:ticketHash(ticket),sessionId:session.id,clientId:id,requestId,expiresAt:at+TICKET_MS};
    reply.setCookie(downloadCookie,ticket,{
      path:downloadPath(id,requestId),maxAge:TICKET_MS/1000,sameSite:'strict',httpOnly:true,secure:config.cookieSecure,
    });
    return {ok:true};
  });
  const sessionOwner=db.prepare('SELECT user_id FROM sessions WHERE id=? AND revoked_at IS NULL AND expires_at>?');
  app.get(manage+'/:requestId/download',{exposeHeadRoute:false},async(req,reply)=>{
    const {id,requestId}=downloadParams.parse(req.params),at=now(),slot=currentDownload(at);
    const cookie=req.cookies[downloadCookie];
    if(slot?.kind!=='ticket'||slot.clientId!==id||slot.requestId!==requestId||!cookie||
      cookie.length!==43||!equalDigest(slot.hash,ticketHash(cookie)))throw ticketExpired();
    const streaming:DownloadSlot={kind:'stream'};
    downloadSlot=streaming;
    reply.clearCookie(downloadCookie,{path:downloadPath(id,requestId),httpOnly:true,sameSite:'strict',secure:config.cookieSecure});
    const controller=new AbortController();
    const release=()=>{
      if(downloadSlot===streaming)downloadSlot=undefined;
      controller.abort();
    };
    reply.raw.once('finish',release);
    reply.raw.once('close',release);
    try{
      const session=sessionOwner.get(slot.sessionId,at) as {user_id:string}|undefined;
      const actor=session&&getUser(db,session.user_id);
      if(!actor||actor.status!=='active'||actor.must_change_password||(config.production&&actor.demo))throw ticketExpired();
      const row=downloadRow(actor,id,requestId,at);
      const file=await open(archivePath(row.key),'r').catch(error=>{if(error.code==='ENOENT')throw missing();throw error;});
      if(controller.signal.aborted){await file.close();return;}
      try{audit(db,actor,'device_log_pull_downloaded',id,{requestId},at);}
      catch(error){await file.close();throw error;}
      const source=file.createReadStream({highWaterMark:DOWNLOAD_CHUNK,signal:controller.signal});
      return reply.type('application/zip').header('Cache-Control','private, no-store')
        .header('Content-Disposition','attachment; filename="haomai-logs-'+requestId+'.zip"')
        .header('X-Accel-Buffering','no').header('Content-Length',row.bytes)
        .send(Readable.from(pacedDownload(source,controller.signal),{objectMode:false,highWaterMark:DOWNLOAD_CHUNK}));
    }catch(error){release();throw error;}
  });

  const device='/api/device-log-pulls';
  app.get(device+'/next',{preHandler:auth},async(req,reply)=>{
    const {id}=requireReportingDevice(db,req),at=now();
    const claim=db.prepare("UPDATE device_log_pulls SET state='uploading',claimed_at=? WHERE client_id=? AND state='waiting' AND requested_at>? RETURNING id").get(at,id,at-DAY);
    reply.header('Cache-Control','no-store');
    return claim??reply.code(204).send();
  });
  const claimed=(id:string,clientId:string,at:number)=>{
    const row=own.get(id,clientId) as RequestRow|undefined;
    if(!row)throw new ApiError(403,'LOG_PULL_DEVICE','这次取日志没有发给这台电脑');
    if(row.state==='received'&&row.received_at!>at-MAX_AGE)return row;
    if(row.state!=='uploading'||row.claimed_at!<=at-CLAIM_WINDOW)throw inactive();
    return row;
  };
  app.post(device+'/:id/fail',{onRequest:auth},async(req,reply)=>{
    const {id:clientId}=requireReportingDevice(db,req),{id}=deviceParams.parse(req.params);
    if(claimed(id,clientId,now()).state==='uploading')db.prepare("UPDATE device_log_pulls SET state='failed' WHERE id=?").run(id);
    return reply.code(204).send();
  });

  app.addContentTypeParser(archiveMime,{parseAs:'buffer',bodyLimit:logPullMaxBytes},(_req,body,done)=>done(null,body));
  const uploads=new Set<string>();
  const admitted=new WeakMap<FastifyRequest,{id:string;clientId:string}>();
  const release=async(req:FastifyRequest)=>{const upload=admitted.get(req);if(upload)uploads.delete(upload.id);admitted.delete(req);};
  app.post(device+'/:id/upload',{
    bodyLimit:logPullMaxBytes,onResponse:release,onRequestAbort:release,onTimeout:release,
    onRequest:async(req,reply)=>{
      await auth(req);
      const {id:clientId}=requireReportingDevice(db,req),{id}=deviceParams.parse(req.params);
      const row=claimed(id,clientId,now());
      if(Number(req.headers['content-length'])>logPullMaxBytes)throw new ApiError(413,'LOG_PULL_SIZE','日志压缩包不能超过 10 MiB');
      if(req.headers['content-type']!==archiveMime)throw new ApiError(415,'LOG_PULL_FORMAT','只收 ZIP 日志包');
      if(row.state==='received'){reply.code(204).send();return;}
      if(uploads.size>=4||uploads.has(id))throw new ApiError(429,'LOG_PULL_BUSY','日志正在上传，请稍后重试');
      uploads.add(id);admitted.set(req,{id,clientId});
    },
  },async(req,reply)=>{
    const {id,clientId}=admitted.get(req)!,bytes=req.body;
    if(!Buffer.isBuffer(bytes)||!await validArchive(bytes).catch(()=>false))
      throw new ApiError(400,'LOG_PULL_FORMAT','日志压缩包不完整');
    const key=randomUUID();
    let saved=false;
    try{
      await mkdir(directory,{recursive:true,mode:0o700});
      await writeFile(archivePath(key),bytes,{flag:'wx',mode:0o600});
      const at=now();
      const retired=db.transaction(()=>{
        const row=claimed(id,clientId,at);
        if(row.state==='received')return null;
        db.prepare("UPDATE device_log_pulls SET state='received',received_at=?,bytes=?,archive_key=? WHERE id=?").run(at,bytes.length,key,id);
        return prune.all(clientId,clientId) as {archive_key:string}[];
      }).immediate();
      saved=retired!==null;
      if(retired)await Promise.all(retired.map(({archive_key})=>remove(archive_key)));
      return reply.code(204).send();
    }finally{if(!saved)await remove(key);}
  });
}
