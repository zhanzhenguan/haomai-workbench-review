import {Readable} from 'node:stream';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {readIntroObject} from './intro-object.js';
import {registerIntroUploads} from './intro-uploads-routes.js';
import {beginIntroUpload,confirmIntroReady,deleteIntro,introLibrary,introPreviewTarget,patchIntro,requireIntroStorage,restoreIntro} from './intro-service.js';
import {introListQuery,introPatchInput,introPreviewQuery,introUploadInput,introUuid} from './intro-schema.js';

export function registerIntros(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:(req:FastifyRequest)=>Promise<void>){
  registerIntroUploads(app,db,()=>requireIntroStorage(config),now,auth);
  app.get('/api/library/intros/:id/preview',async(req,reply)=>{
    const id=introUuid.parse((req.params as any).id);
    const query=introPreviewQuery.safeParse(req.query);
    if(!query.success)return reply.code(404).send();
    const target=await introPreviewTarget(db,config,id,query.data,now);
    if(!target)return reply.code(404).send();
    if(target.kind==='redirect')return reply.header('cache-control','private, max-age='+target.maxAge).redirect(target.url);
    const upstream=await readIntroObject(config.videoStorage!,'GET',target.object,target.checkedAt,req.headers.range);
    if(!upstream)return reply.code(404).send();
    for(const field of ['accept-ranges','content-range','content-length','content-type']){
      const value=upstream.headers.get(field);if(value)reply.header(field,value);
    }
    reply.header('cache-control','private, max-age=3600');
    return reply.code(upstream.status).send(upstream.body?Readable.fromWeb(upstream.body as any):undefined);
  });
  app.get('/api/library/intros',{preHandler:auth},async (req,reply)=>{
    const payload=introLibrary(db,config,req.auth!.user,introListQuery.parse(req.query),now());
    reply.header('cache-control','private, no-store');
    return payload;
  });
  app.post('/api/library/intros/uploads',{preHandler:auth},async req=>{
    const input=introUploadInput.parse(req.body);
    return beginIntroUpload(db,config,req.auth!.user,input,now());
  });
  app.post('/api/library/intros/:id/ready',{preHandler:auth},async req=>{
    const id=introUuid.parse((req.params as any).id);
    return confirmIntroReady(db,config,req.auth!.user,id,now);
  });
  app.patch('/api/library/intros/:id',{preHandler:auth},async req=>{
    const id=introUuid.parse((req.params as any).id);
    return patchIntro(db,req.auth!.user,id,introPatchInput.parse(req.body),now);
  });
  app.delete('/api/library/intros/:id',{preHandler:auth},async req=>{
    const id=introUuid.parse((req.params as any).id);
    return deleteIntro(db,req.auth!.user,id,now);
  });
  app.post('/api/library/intros/:id/restore',{preHandler:auth},async req=>{
    const id=introUuid.parse((req.params as any).id);
    return restoreIntro(db,req.auth!.user,id,now);
  });
}