import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {VideoStorage} from '../../infra/config.js';
import type {LedgerDatabase} from '../../db.js';
import {coverCache} from '../media/media-cover-cache.js';
import {qihaoCoverReader} from './qihao-covers.js';
import {createQihaoSources,failQihaoSource,finishQihaoSource,prepareQihaoSourceUpload,qihaoSourceCover} from './qihao-service.js';
import {entries,proof,sourceFailureInput,sourceIdParams} from './qihao-schema.js';

export function registerQihaoSources(app:FastifyInstance,db:LedgerDatabase,now:()=>number,
  auth:(req:FastifyRequest)=>Promise<void>,native:(req:FastifyRequest)=>Promise<void>,
  storage:VideoStorage|undefined,douyinEnabled:boolean){
  const smallCover=qihaoCoverReader(db,now);
  app.post('/api/qihao/sources',{preHandler:native,bodyLimit:2*1024*1024},async req=>
    createQihaoSources(db,req.auth!.user,now(),entries.parse(req.body),douyinEnabled));
  app.post('/api/qihao/sources/:id/prepare',{preHandler:native},async req=>
    prepareQihaoSourceUpload(db,req.auth!.user,now,sourceIdParams.parse(req.params).id,proof.parse(req.body),storage,douyinEnabled));
  app.post('/api/qihao/sources/:id/finish',{preHandler:native},async req=>
    finishQihaoSource(db,req.auth!.user,now,sourceIdParams.parse(req.params).id,storage));
  app.post('/api/qihao/sources/:id/fail',{preHandler:native},async req=>{
    const id=sourceIdParams.parse(req.params).id;
    return failQihaoSource(db,req.auth!.user,now,id,sourceFailureInput.parse(req.body).reason);
  });
  app.get('/api/qihao/sources/:id/cover',{preHandler:auth},async(req,reply)=>{
    const cover=await qihaoSourceCover(db,req.auth!.user,now,sourceIdParams.parse(req.params).id,storage,smallCover);
    return coverCache(reply,'private, max-age=300').type('image/jpeg').send(cover);
  });
}