import {resolveAccountId} from '../../auth/account-identity.js';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {createReadStream,existsSync,lstatSync,mkdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import sharp from 'sharp';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {ApiError,type UserRow} from '../../auth/auth.js';
import {assertVideoAccountRead} from './video-data.js';
import {isTalentBoardFilm} from '../../auth/talent-board-access.js';
import {coverCache,missingCover} from '../media/cover-cache.js';
import {assertManageAccount,managePeriod,managePeriodFields} from '../library/manage.js';
type Guard=(req:FastifyRequest)=>Promise<void>;
const query=z.object({accountId:z.string().uuid(),externalId:z.string().min(1).max(200)}).strict();
export function registerStatsCovers(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,tokenOnly:Guard,statsAccount:(actor:UserRow,id:string)=>void){
  app.post('/api/ingest/stats-cover',{preHandler:tokenOnly,bodyLimit:24*1024},async req=>{
    const input=query.parse(req.query),requestedId=input.accountId;input.accountId=resolveAccountId(db,input.accountId);statsAccount(req.auth!.user,input.accountId);
    const existing=()=>db.prepare('SELECT filename FROM stats_covers WHERE account_id=? AND external_id=?').get(input.accountId,input.externalId) as {filename:string}|undefined;
    const url='/api/stats-covers/'+requestedId+'?externalId='+encodeURIComponent(input.externalId);
    if(existing())return {accepted:false,alreadyUploaded:true,url};
    const part=await req.file({limits:{fileSize:20*1024,files:1,fields:0,parts:1}});
    if(!part||part.mimetype!=='image/jpeg')throw new ApiError(400,'COVER_IMAGE','封面只收 JPEG 小图');
    let buffer:Buffer;
    try{buffer=await part.toBuffer();}catch{throw new ApiError(413,'COVER_LIMIT','封面小图最多 20KB');}
    if(part.file.truncated||buffer.length>20*1024)throw new ApiError(413,'COVER_LIMIT','封面小图最多 20KB');
    try{const m=await sharp(buffer,{limitInputPixels:160*4096,failOn:'error'}).metadata();if(m.format!=='jpeg'||!m.width||m.width>160||m.pages&&m.pages>1)throw Error();await sharp(buffer,{limitInputPixels:160*4096,failOn:'error'}).raw().toBuffer();}
    catch{throw new ApiError(400,'COVER_IMAGE','封面要是宽度不超过 160 的 JPEG');}
    statsAccount(req.auth!.user,input.accountId);
    const dir=resolve(config.dataDir,'media');mkdirSync(dir,{recursive:true});if(lstatSync(dir).isSymbolicLink())throw new ApiError(503,'MEDIA_PATH','媒体目录暂时不可用，请找管理员');
    if(existing())return {accepted:false,alreadyUploaded:true,url};
    const filename=randomUUID()+'.jpg',file=resolve(dir,filename);writeFileSync(file,buffer,{flag:'wx'});
    try{db.prepare('INSERT INTO stats_covers(account_id,external_id,filename,bytes,created_at) VALUES (?,?,?,?,?)').run(input.accountId,input.externalId,filename,buffer.length,now());}
    catch(e){unlinkSync(file);throw e;}
    return {accepted:true,alreadyUploaded:false,url};
  });
  for(const management of [false,true])app.get(management?'/api/manage/stats-covers/:accountId':'/api/stats-covers/:accountId',{preHandler:auth},async(req,reply)=>{
    const input=(management?query.extend({v:z.string().regex(/^[a-f0-9-]{36}\.jpg$/).optional(),...managePeriodFields}):query.extend({v:z.string().regex(/^[a-f0-9-]{36}\.jpg$/).optional()})).parse({...req.params as object,...req.query as object}),accountId=resolveAccountId(db,input.accountId),externalId=input.externalId;
    if(management)assertManageAccount(db,req.auth!.user,now(),accountId,managePeriod(input as {period?:'day'|'week'|'month'|'today';day?:string}));
    else if(!isTalentBoardFilm(db,req.auth!.user,now(),accountId,externalId))assertVideoAccountRead(db,req.auth!.user,accountId);
    const row=db.prepare('SELECT filename FROM stats_covers WHERE account_id=? AND external_id=?').get(accountId,externalId) as {filename:string}|undefined;
    const missing=()=>{missingCover(reply);throw new ApiError(404,'NOT_FOUND','封面没找到');};
    if(!row||!/^[a-f0-9-]{36}\.jpg$/.test(row.filename)||input.v&&input.v!==row.filename)return missing();
    const file=resolve(config.dataDir,'media',row.filename);if(!existsSync(file)||lstatSync(file).isSymbolicLink()||!lstatSync(file).isFile())return missing();
    return coverCache(reply,input.v?undefined:'private, no-cache').type('image/jpeg').send(createReadStream(file));
  });
}
