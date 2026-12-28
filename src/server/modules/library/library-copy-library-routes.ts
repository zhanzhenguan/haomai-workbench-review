import {z} from 'zod';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {LedgerDatabase} from '../../db.js';
import type {Config} from '../../infra/config.js';
import type {RelayClient} from '../ai/ai-client.js';
import {ApiError} from '../../auth/auth.js';
import {CopyLibrary} from './library-copy-library.js';
import {fingerprint} from '../benchmark/benchmark-service.js';
import {NativeModelRequired,requireAiBridge,type NativeAiOperation} from '../ai/ai-native-ai.js';
import {RelayEditorialProvider} from '../ai/ai-relay-editorial.js';
import {modelResultAction} from '../../../shared/workspace/workspace.js';
import {signStableImage} from '../video/video-preview-storage.js';

type Guard=(req:FastifyRequest)=>Promise<void>;
const query=z.object({talentId:z.string().max(100).default(''),category:z.string().max(100).default(''),sort:z.enum(['talents','plays','recent']).default('talents'),pin:z.string().max(100).default('')});
const source=z.object({kind:z.enum(['ours','benchmark']),id:z.string().min(1).max(100)});
export function registerCopyLibrary(app:FastifyInstance,db:LedgerDatabase,config:Config,now:()=>number,auth:Guard,ai:RelayClient){
  const library=new CopyLibrary(db,key=>key&&config.videoStorage?signStableImage(config.videoStorage,key,now()):'');
  app.get('/api/workspace/copy-library',{preHandler:auth},async req=>{
    const q=query.parse(req.query),s=await library.snapshot(req.auth!.user.demo),talentId=s.talents.some(t=>t.id===q.talentId)?q.talentId:s.talents[0]?.id||'';
    return {talents:library.roster(s),categories:s.categories,totalOurs:s.groups.size,talentId,category:q.category,product:library.product(s,talentId,q.category),
      tiers:{own:library.page(s,talentId,q.category,q.sort,'own'),company:library.page(s,talentId,q.category,q.sort,'company'),benchmark:library.page(s,talentId,q.category,q.sort,'benchmark',0,q.pin)}};
  });
  app.get('/api/workspace/copy-library/page',{preHandler:auth},async req=>{
    const q=query.extend({tier:z.enum(['own','company','benchmark']),cursor:z.coerce.number().int().min(0).max(1000000)}).parse(req.query),s=await library.snapshot(req.auth!.user.demo);
    return library.page(s,q.talentId,q.category,q.sort,q.tier,q.cursor,q.pin);
  });
  app.get('/api/workspace/copy-library/detail',{preHandler:auth},async req=>{
    const q=source.extend({talentId:z.string().max(100).default(''),category:z.string().max(100).default('')}).parse(req.query),demo=req.auth!.user.demo,s=await library.snapshot(demo);
    return {...library.detail(s,q.kind,q.id,demo),rewriteProduct:library.product(s,q.talentId,q.category,library.source(s,q.kind,q.id))};
  });
  const rewrite=source.extend({talentId:z.string().min(1).max(100),category:z.string().max(100)}).strict();
  const run=async(op:NativeAiOperation)=>{
    const input=op.input as {source:string;product:string;talent:string};
    try{
      const provider=new RelayEditorialProvider(ai.forOperation(op),op.userId,{source:input.source,facts:[],rewriteProduct:input.product,talent:input.talent});
      const cards=await provider.generate({source:input.source,sourceProduct:input.product,product:input.product,talent:input.talent,mode:'rewrite'});
      return ai.jobs.complete(op,{cards,product:input.product});
    }catch(e){
      if(e instanceof NativeModelRequired){
        // This is the actual outstanding native step, including repair and retry rounds.
        const repair=e.needModel.request.messages.some((m:any)=>typeof m.content==='string'&&m.content.startsWith('只修下面列出的稿件'));
        return {needModel:{...e.needModel,progress:repair?'在补字数':'在写'}};
      }
      ai.jobs.discard(op);throw e;
    }
  };
  app.post('/api/workspace/copy-library/rewrite',{preHandler:auth,bodyLimit:3*1024*1024},async req=>{
    const actor=requireAiBridge(req);
    if((req.body as any)?.action==='modelResult'){
      const result=modelResultAction.parse(req.body),op=ai.jobs.acceptResult(actor,result.jobId,result.raw,result.error?.code,{kind:'copy-library-rewrite',subjectId:actor.userId});
      return op.cached!==undefined?op.cached:run(op);
    }
    const q=rewrite.parse(req.body),s=await library.snapshot(req.auth!.user.demo),original=library.source(s,q.kind,q.id),talent=s.talents.find(t=>t.id===q.talentId);
    if(!talent)throw new ApiError(400,'COPY_TALENT','先选要写的达人');
    const product=library.product(s,q.talentId,q.category,original);
    if(!product)throw new ApiError(400,'COPY_PRODUCT','这个品类还没找到能用的产品全名');
    const input={source:original.text,product,talent:talent.name};
    return run(ai.jobs.begin(actor,'copy-library-rewrite',actor.userId,fingerprint(input),input,'/workspace/copy-library/rewrite'));
  });
  return library;
}
