import {permissionFlags} from '../../auth/permission-flags.js';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {benchmarkPreviewState,finishBenchmarkPreview,prepareBenchmarkPreview,verifyBenchmarkPreviewSource} from './benchmark-service.js';
import {benchmarkUuid,previewFinishInput,previewPrepareInput,previewSourceInput} from './benchmark-schema.js';

type Guard=(r:FastifyRequest)=>Promise<void>;

export function registerBenchmarkPreviews(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,native:Guard,admin:Guard){
  if(permissionFlags.freezeUploads)app.put('/api/admin/benchmarks/:id/preview-source',{preHandler:admin},async req=>
    verifyBenchmarkPreviewSource(db,req.auth!.user,benchmarkUuid.parse((req.params as {id:string}).id),previewSourceInput.parse(req.body),now));
  app.get('/api/benchmarks/:id/preview',{preHandler:auth},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    return benchmarkPreviewState(db,config,req.auth!.user,benchmarkUuid.parse((req.params as any).id),now());
  });
  app.post('/api/benchmarks/:id/preview/prepare',{preHandler:native},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    return prepareBenchmarkPreview(db,config,req.auth!.user,benchmarkUuid.parse((req.params as any).id),previewPrepareInput.parse(req.body),now);
  });
  app.post('/api/benchmarks/:id/preview/finish',{preHandler:native},async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    return finishBenchmarkPreview(db,config,req.auth!.user,benchmarkUuid.parse((req.params as any).id),previewFinishInput.parse(req.body),now);
  });
}