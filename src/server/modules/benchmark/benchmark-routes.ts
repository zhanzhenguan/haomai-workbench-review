import {createReadStream} from 'node:fs';
import {coverCache,missingCover} from '../media/media-cover-cache.js';
import {registerBenchmarkPreviews} from './benchmark-previews-routes.js';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import {ApiError} from '../../auth/auth.js';
import type {RelayClient} from '../ai/ai-client.js';
import {requireAiBridge,requireNativeAiRequest} from '../ai/ai-native-ai.js';
import {modelResultAction} from '../../../shared/workspace/workspace.js';
import {
  assignBenchmark,backgroundTask,benchmarkRanking,benchmarkWorkspace,checkBenchmarks,claimBenchmarkRefresh,collectBenchmark,
  createFestival,deleteBenchmark,getBenchmark,identifyBenchmark,listBenchmarks,listFestivals,patchFestival,reconcileBenchmarkVideos,
  rematchFestivals,removeFestival,runBenchmarkBackground,saveBenchmarkCapabilities,saveBenchmarkCover,saveBenchmarkRefreshResult,
  updateBenchmark,benchmarkCoverFile,
} from './benchmark-service.js';
import {
  benchmarkAssignInput,benchmarkCapabilitiesInput,benchmarkCheckInput,benchmarkCollectInput,benchmarkIdentifyInput,
  benchmarkListQuery,benchmarkPatchInput,benchmarkRankingQuery,benchmarkRefreshClaimInput,benchmarkRefreshResultInput,benchmarkUuid,
  festivalId,festivalInput,festivalPatchInput,
} from './benchmark-schema.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
declare module 'fastify' {
  interface FastifyInstance {
    /** The benchmark blocks /api/workspace carries (added by the hook below), for its 304 tag. */
    benchmarkWorkspaceBlocks?:(req:FastifyRequest)=>Record<string,unknown>;
    reconcileWorkspaceBenchmarks?:(at:number)=>void;
  }
}
export {backgroundTask} from './benchmark-service.js';

export function registerBenchmarks(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,admin:Guard,ai:RelayClient){
  reconcileBenchmarkVideos(db,now());
  const native:Guard=async req=>{await auth(req);requireNativeAiRequest(req);if(req.auth!.user.role!=='member')throw new ApiError(403,'COLLECT_NATIVE','请由同事在好麦里收进来');};
  const device:Guard=async req=>{await auth(req);requireAiBridge(req);if(req.auth!.user.role!=='member')throw new ApiError(403,'COLLECT_NATIVE','请由同事在好麦里收进来');};
  registerBenchmarkPreviews(app,db,config,now,auth,native,admin);
  const workspaceBlocks=(req:FastifyRequest)=>({benchmark:benchmarkWorkspace(db,req.auth!.user,now()),benchmarkBackground:req.auth!.session.kind==='token'&&req.auth!.user.role==='member'?backgroundTask(db,now(),ai.settings.ready()):null});
  // 11-09: /api/workspace counts these two blocks in its 304 tag (workspace.ts). Before, a new 组长派的 benchmark or
  // background task changed nothing the tag saw, so open 好麦 kept getting 304 and the old blocks.
  app.decorate('benchmarkWorkspaceBlocks',workspaceBlocks);
  app.decorate('reconcileWorkspaceBenchmarks',(at:number)=>reconcileBenchmarkVideos(db,at));
  app.addHook('preSerialization',async(req,_reply,payload)=>{
    if(req.auth&&req.url.startsWith('/api/')){
      if(!['GET','HEAD'].includes(req.method))reconcileBenchmarkVideos(db,now());
      if(req.url.split('?')[0]==='/api/workspace'&&payload&&typeof payload==='object'){
        reconcileBenchmarkVideos(db,now());
        Object.assign(payload,workspaceBlocks(req));
      }
    }
    return payload;
  });
  app.get('/api/benchmarks',{preHandler:auth},async req=>
    listBenchmarks(db,req.auth!.user,benchmarkListQuery.parse(req.query),now()));
  app.get('/api/benchmarks/ranking',{preHandler:auth},async req=>
    benchmarkRanking(db,req.auth!.user,benchmarkRankingQuery.parse(req.query),now()));
  app.post('/api/benchmarks/check',{preHandler:device},async req=>
    checkBenchmarks(db,req.auth!.user,benchmarkCheckInput.parse(req.body),now()));
  app.post('/api/benchmarks',{preHandler:device,bodyLimit:500000},async req=>
    collectBenchmark(db,req.auth!.user,benchmarkCollectInput.parse(req.body),now));
  app.get('/api/benchmarks/:id',{preHandler:auth},async req=>
    getBenchmark(db,req.auth!.user,benchmarkUuid.parse((req.params as any).id),now()));
  app.patch('/api/benchmarks/:id',{preHandler:auth},async req=>
    updateBenchmark(db,req.auth!.user,benchmarkUuid.parse((req.params as any).id),benchmarkPatchInput.parse(req.body),now));
  app.delete('/api/benchmarks/:id',{preHandler:auth},async req=>
    deleteBenchmark(db,req.auth!.user,benchmarkUuid.parse((req.params as any).id),now));
  app.post('/api/benchmarks/:id/assign',{preHandler:auth},async req=>
    assignBenchmark(db,req.auth!.user,benchmarkUuid.parse((req.params as any).id),benchmarkAssignInput.parse(req.body),now));
  app.post('/api/workspace/benchmark-cover',{preHandler:native,bodyLimit:4*1024*1024},async req=>{
    const part=await req.file({limits:{files:1,parts:1,fields:0,fileSize:3*1024*1024}});
    if(!part||!['image/jpeg','image/png'].includes(part.mimetype))throw new ApiError(400,'COVER_IMAGE','封面只收 JPG 或 PNG');
    const bytes=await part.toBuffer();
    if(part.file.truncated)throw new ApiError(413,'COVER_LIMIT','封面最多3MB');
    return saveBenchmarkCover(db,config,req.auth!.user,bytes,now);
  });
  app.get('/api/benchmark-covers/:id',{preHandler:auth},async(req,reply)=>{
    const file=benchmarkCoverFile(db,config,req.auth!.user,benchmarkUuid.parse((req.params as any).id));
    if(!file){missingCover(reply);throw new ApiError(404,'NOT_FOUND','封面没找到');}
    return coverCache(reply).type('image/jpeg').send(createReadStream(file));
  });
  app.get('/api/admin/festivals',{preHandler:admin},async()=>listFestivals(db,now()));
  app.post('/api/admin/festivals',{preHandler:admin},async req=>
    createFestival(db,req.auth!.user,festivalInput.parse(req.body),now));
  app.patch('/api/admin/festivals/:id',{preHandler:admin},async req=>
    patchFestival(db,req.auth!.user,festivalId.parse((req.params as any).id),festivalPatchInput.parse(req.body),now));
  app.delete('/api/admin/festivals/:id',{preHandler:admin},async req=>
    removeFestival(db,festivalId.parse((req.params as any).id)));
  app.post('/api/admin/festivals/rematch',{preHandler:admin},async()=>rematchFestivals(db,now));
  app.post('/api/workspace/benchmark-identify',{preHandler:device},async req=>{
    const actor=requireAiBridge(req),result=(req.body as any)?.action==='modelResult'?modelResultAction.parse(req.body):undefined;
    return identifyBenchmark(db,ai,actor,result,result?null:benchmarkIdentifyInput.parse(req.body));
  });
  app.post('/api/workspace/benchmark-background',{preHandler:native},async req=>{
    const actor=requireNativeAiRequest(req),result=(req.body as any)?.action==='modelResult'?modelResultAction.parse(req.body):undefined;
    return runBenchmarkBackground(db,ai,actor,result,now);
  });
  app.post('/api/workspace/benchmark-capabilities',{preHandler:native},async req=>
    saveBenchmarkCapabilities(db,benchmarkCapabilitiesInput.parse(req.body),now));
  app.post('/api/workspace/benchmark-refresh/claim',{preHandler:native},async req=>{
    const {publishing}=benchmarkRefreshClaimInput.parse(req.body);
    return claimBenchmarkRefresh(db,req.auth!.user,req.auth!.session.device_id!,publishing,now);
  });
  app.post('/api/workspace/benchmark-refresh/result',{preHandler:native},async req=>
    saveBenchmarkRefreshResult(db,req.auth!.user,req.auth!.session.device_id!,benchmarkRefreshResultInput.parse(req.body),now));
}