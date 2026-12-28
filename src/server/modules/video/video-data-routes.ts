import type {FastifyInstance,FastifyRequest} from 'fastify';
import {ApiError,type UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {videoDataQuery} from './video-schema.js';
import {riseSettings,saveRiseSettings,talentRanking,videoDataResponse,workbenchReadSummary} from './video-service.js';

export function registerRiseSettings(app:FastifyInstance,db:LedgerDatabase,now:()=>number,admin:(req:FastifyRequest)=>Promise<void>){
  app.get('/api/admin/rise-settings',{preHandler:admin},async()=>riseSettings(db));
  app.put('/api/admin/rise-settings',{preHandler:admin},async req=>{
    if(req.auth!.user.role!=='admin')throw new ApiError(403,'FORBIDDEN','只有管理员可以改起量标准');
    return saveRiseSettings(db,now,req.auth!.user,req.body);
  });
}

export function registerVideoData(app:FastifyInstance,db:LedgerDatabase,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>,previews:(actor:UserRow)=>boolean=()=>false,talentPhoto:(key:string|null)=>string|null=()=>null){
  app.get('/api/video-data/read-summary',{preHandler:auth},async req=>workbenchReadSummary(db,req.auth!.user,now()));
  app.get('/api/video-data/talents',{preHandler:auth},async req=>{
    // Revision triggers and exact source/window boundaries govern shared results.
    return talentRanking(db,req.auth!.user.demo,now(),talentPhoto);
  });
  app.get('/api/video-data',{preHandler:auth},async req=>{
    const {talent,...input}=videoDataQuery.parse(req.query);
    return videoDataResponse(db,req.auth!.user,now(),{...input,talentId:talent},{previews,photo:talentPhoto});
  });
}