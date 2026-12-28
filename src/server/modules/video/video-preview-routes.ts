import type {FastifyInstance,FastifyRequest} from 'fastify';
import {videoPreviewEnabled,type Config} from '../../infra/config.js';
import type {UserRow} from '../../auth/auth.js';
import type {LedgerDatabase} from '../../db.js';
import {managePeriodFields} from '../library/library-manage.js';
import {previewDisabled,previewFinishBody,previewPrepareBody,previewStatusBody,previewTargetsBody,previewWantedBody,previewWork} from './video-schema.js';
import {
  assertManagedPreview,
  createVideoPreviews,
  finishPreviewUpload,
  mediaBackfillCapabilities,
  preparePreviewUpload,
  previewStatusView,
  previewTargetsView,
  previewWantedView,
} from './video-service.js';

type Guard=(req:FastifyRequest)=>Promise<void>;

export function registerVideoPreviews(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,tokenOnly:Guard,
  ownedVideo:(actor:UserRow,id:string)=>{user_id:string;demo:number}){
  const storage=config.videoStorage;
  const previews=createVideoPreviews(db,storage,ownedVideo);
  const enabled=(phone:string)=>!!storage&&videoPreviewEnabled(config,phone);
  // 管理页的预览读带页面时段，权限按管理口径核对。
  const managePreviewWork=previewWork.extend(managePeriodFields);

  app.get('/api/ingest/video-preview/enabled',{preHandler:tokenOnly},async req=>videoPreviewEnabled(config,req.auth!.user.phone)?{state:'enabled',capabilities:mediaBackfillCapabilities}:previewDisabled);
  app.post('/api/ingest/video-preview/targets',{preHandler:tokenOnly},async req=>{
    if(!enabled(req.auth!.user.phone))return previewDisabled;
    return previewTargetsView(db,req.auth!.user,now(),previewTargetsBody.parse(req.body),previews);
  });
  app.post('/api/ingest/video-preview/wanted',{preHandler:tokenOnly,bodyLimit:512*1024},async req=>{
    if(!enabled(req.auth!.user.phone))return previewDisabled;
    return previewWantedView(db,req.auth!.user,now(),previewWantedBody.parse(req.body),previews);
  });

  // Values are a closed vocabulary: never upload vendor URLs, credentials or exception text.
  app.post('/api/ingest/video-preview/status',{preHandler:tokenOnly},async req=>{
    if(!enabled(req.auth!.user.phone))return previewDisabled;
    return previewStatusView(db,req.auth!.user,now(),previewStatusBody.parse(req.body),previews);
  });

  app.post('/api/ingest/video-preview/prepare',{preHandler:tokenOnly},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!enabled(req.auth!.user.phone))return previewDisabled;
    return preparePreviewUpload(config,storage!,req.auth!.user,now(),previewPrepareBody.parse(req.body),previews);
  });

  app.post('/api/ingest/video-preview/finish',{preHandler:tokenOnly},async req=>{
    if(!enabled(req.auth!.user.phone))return previewDisabled;
    return finishPreviewUpload(db,config,storage!,req.auth!.user,now,previewFinishBody.parse(req.body),previews);
  });

  app.post('/api/video-data/preview',{preHandler:auth},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!enabled(req.auth!.user.phone))return previewDisabled;
    return previews.read(req.auth!.user,previewWork.parse(req.body),now(),false);
  });
  app.post('/api/manage/preview',{preHandler:auth},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const input=managePreviewWork.parse(req.body);
    assertManagedPreview(db,req.auth!.user,now,input);
    if(!enabled(req.auth!.user.phone))return previewDisabled;
    return previews.read(req.auth!.user,{accountId:input.accountId,externalId:input.externalId},now(),true);
  });
}