import type {FastifyInstance,FastifyRequest} from 'fastify';
import {createReadStream} from 'node:fs';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import type {UserRow} from '../../auth/auth.js';
import {coverCache,missingCover} from '../media/media-cover-cache.js';
import {managePeriodFields} from '../library/library-manage.js';
import {statsCoverQuery,statsCoverReadQuery,statsCoverVersion} from './video-schema.js';
import {saveStatsCover,statsCoverFile,statsCoverUploadStart} from './video-service.js';

type Guard=(req:FastifyRequest)=>Promise<void>;

export function registerStatsCovers(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,tokenOnly:Guard,statsAccount:(actor:UserRow,id:string)=>void){
  const manageStatsCoverReadQuery=statsCoverQuery.extend({...statsCoverVersion,...managePeriodFields});
  app.post('/api/ingest/stats-cover',{preHandler:tokenOnly,bodyLimit:24*1024},async req=>{
    const input=statsCoverQuery.parse(req.query),target=statsCoverUploadStart(db,req.auth!.user,input,statsAccount);
    if(target.existing)return {accepted:false,alreadyUploaded:true,url:target.url};
    return saveStatsCover(db,config,now,req.auth!.user,target,statsAccount,
      ()=>req.file({limits:{fileSize:20*1024,files:1,fields:0,parts:1}}));
  });
  for(const management of [false,true])app.get(management?'/api/manage/stats-covers/:accountId':'/api/stats-covers/:accountId',{preHandler:auth},async(req,reply)=>{
    const input=(management?manageStatsCoverReadQuery:statsCoverReadQuery).parse({...req.params as object,...req.query as object});
    const {file,cache}=statsCoverFile(db,config,req.auth!.user,now(),input,management,()=>missingCover(reply));
    return coverCache(reply,cache).type('image/jpeg').send(createReadStream(file));
  });
}