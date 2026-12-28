import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import {videoPreviewEnabled,type Config} from '../../infra/config.js';
import {videoShareBody} from './video-schema.js';
import {acceptVideoShare} from './video-service.js';

/** 读回任务回传分享链接：只做 HTTP 边界，读数与归属校验由同域能力文件承担。 */
export function registerVideoShares(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,tokenOnly:(req:FastifyRequest)=>Promise<void>){
  app.post('/api/ingest/video-share',{preHandler:tokenOnly},async req=>{
    if(!videoPreviewEnabled(config,req.auth!.user.phone))return {state:'disabled'};
    return acceptVideoShare(db,req.auth!.user,now,videoShareBody.parse(req.body));
  });
}